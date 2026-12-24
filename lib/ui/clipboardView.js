import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { prettifyAppName } from '../clipboardManager.js';
import {
    formatColorAs,
    getEmojiCount,
    parseCssColor,
    parseEmail,
    parsePhoneNumber,
} from '../contentUtils.js';
import { canEncodeQr } from '../qrCode.js';
import { BoardContextMenu, BoardDropdown } from './dropdown.js';
import {
    clearThumbnailCache,
    createImageContentFromBytes,
    createImageContentFromFile,
    createSvgContent,
    evictThumbnailByPrefix,
} from './imageUtils.js';
import {
    attachSearchActivate,
    attachSearchClearIcon,
    buildEmptyState,
    formatBytes,
    formatRelativeTime,
    handleDropdownTriggerKey,
    isReturnKey,
    scrollActorIntoViewVertically,
} from './viewUtils.js';

const N_ = s => s;
const INITIAL_SYNC_CARDS = 24;
const IDLE_CHUNK_CARDS = 16;

const FILTERS = [
    { id: 'all', iconName: 'view-grid-symbolic', labelKey: N_('All') },
    { id: 'pinned', iconName: 'view-pin-symbolic', labelKey: N_('Pinned') },
    { id: 'text', iconName: 'text-x-generic-symbolic', labelKey: N_('Text') },
    { id: 'image', iconName: 'image-x-generic-symbolic', labelKey: N_('Images') },
    { id: 'file', iconName: 'folder-symbolic', labelKey: N_('Files') },
    { id: 'link', iconName: 'insert-link-symbolic', labelKey: N_('Links') },
];

const EMPTY_STATES = {
    all: {
        icon: 'edit-paste-symbolic',
        title: N_('Your clipboard is empty'),
        subtitle: N_('Copy text, images, files, or file paths to see them here.'),
    },
    pinned: {
        icon: 'view-pin-symbolic',
        title: N_('No pinned items'),
        subtitle: N_('Pin important items to keep them here.'),
    },
    text: {
        icon: 'text-x-generic-symbolic',
        title: N_('No text items'),
        subtitle: N_('Copied text, code, colors, and emojis will appear here.'),
    },
    image: {
        icon: 'image-x-generic-symbolic',
        title: N_('No images'),
        subtitle: N_('Copied screenshots and images will appear here.'),
    },
    file: {
        icon: 'folder-symbolic',
        title: N_('No files'),
        subtitle: N_('Copied files and file paths will appear here.'),
    },
    link: {
        icon: 'insert-link-symbolic',
        title: N_('No links'),
        subtitle: N_('Copied web links will appear here.'),
    },
};

export class ClipboardView {
    constructor({
        settings,
        clipboardManager,
        storage,
        overlayLayer,
        tooltipManager,
        qrGicon,
        gettext,
        onItemActivated,
        onCloseDrawer,
        onStatusToast,
        onShowQr,
    }) {
        this._settings = settings;
        this._clipboard = clipboardManager;
        this._storage = storage;
        this._overlayLayer = overlayLayer;
        this._tooltips = tooltipManager;
        this._qrGicon = qrGicon;
        this._ = gettext;
        this._onItemActivated = onItemActivated;
        this._onCloseDrawer = onCloseDrawer;
        this._onStatusToast = onStatusToast;
        this._onShowQr = onShowQr;

        this._isHorizontal = true;
        this._contentWidth = 960;
        this._contentHeight = 320;
        this._cols = 1;
        this._rows = 1;
        this._activeFilter = 'all';
        this._searchQuery = '';
        this._selectedIndex = 0;
        this._cards = [];
        this._timeLabels = [];
        this._filteredItems = [];
        this._isLightTheme = false;
        this._dirty = true;
        this._renderIdleId = 0;
        this._restoreScrollIdleId = 0;
        this._renderedCount = 0;
        this._renderGeneration = 0;
        this._activationGeneration = 0;

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-view-root',
            x_expand: true,
            y_expand: true,
        });

        this._contextMenu = new BoardContextMenu(this._overlayLayer);
        this._buildSearchAndFilter();
        this._buildScrollArea();

        const markDirtyAndRefresh = () => {
            this._dirty = true;
            if (this.actor.visible)
                this.refresh();
        };

        this._unsubChanged = this._clipboard.onChanged(markDirtyAndRefresh);
        this._settingsSignalIds = [
            this._settings.connect('changed::file-default-paste', markDirtyAndRefresh),
            this._settings.connect('changed::track-source-app', markDirtyAndRefresh),
        ];
    }

    _buildSearchAndFilter() {
        const _ = this._;

        this._controlsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-top-row',
            x_expand: true,
        });

        this.searchEntry = new St.Entry({
            style_class: 'board-search-entry',
            hint_text: _('Search clipboard history…'),
            can_focus: true,
            x_expand: true,
        });
        this.searchEntry.set_primary_icon(new St.Icon({
            icon_name: 'system-search-symbolic',
            style_class: 'board-search-icon',
        }));
        this._detachSearchClear = attachSearchClearIcon(this.searchEntry);

        this._searchChangedId = this.searchEntry.clutter_text.connect('text-changed', () => {
            if (this._suppressSearch)
                return;
            this._searchQuery = this.searchEntry.get_text().trim().toLowerCase();
            this._selectedIndex = 0;
            this._dirty = true;
            this.refresh({ resetScroll: true });
        });

        this._detachSearchActivate = attachSearchActivate(this.searchEntry, shiftHeld => {
            if (this._filteredItems.length === 0)
                return;
            const item = this._filteredItems[this._selectedIndex] || this._filteredItems[0];
            this._triggerCardAction(item, shiftHeld);
        });

        this._controlsBox.add_child(this.searchEntry);

        this._filterDropdown = new BoardDropdown({
            overlayLayer: this._overlayLayer,
            tooltipManager: this._tooltips,
            tooltipText: _('Filter clipboard items'),
            items: FILTERS.map(f => ({
                id: f.id,
                iconName: f.iconName,
                label: _(f.labelKey),
            })),
            selectedId: this._activeFilter,
            onSelect: id => {
                if (this._activeFilter === id)
                    return;
                this._activeFilter = id;
                this._selectedIndex = 0;
                this._dirty = true;
                this.refresh({ resetScroll: true });
            },
        });
        this._controlsBox.add_child(this._filterDropdown.button);
        this.actor.add_child(this._controlsBox);
    }

    _buildScrollArea() {
        this._scrollView = new St.ScrollView({
            style_class: 'board-scrollview',
            overlay_scrollbars: false,
            enable_mouse_scrolling: true,
            clip_to_allocation: true,
            x_expand: true,
            y_expand: true,
        });

        this._railBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-rail-horizontal',
            x_expand: true,
            y_expand: true,
        });

        this._scrollView.set_child(this._railBox);
        this.actor.add_child(this._scrollView);

        this._scrollEventId = this._scrollView.connect('scroll-event', (_actor, event) => {
            if (!this._isHorizontal)
                return Clutter.EVENT_PROPAGATE;

            const hadj = this._scrollView.hadjustment;
            if (!hadj)
                return Clutter.EVENT_PROPAGATE;

            const dir = event.get_scroll_direction();
            const step = 130;
            if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.LEFT) {
                hadj.value = Math.max(hadj.lower, hadj.value - step);
                return Clutter.EVENT_STOP;
            }
            if (dir === Clutter.ScrollDirection.DOWN || dir === Clutter.ScrollDirection.RIGHT) {
                hadj.value = Math.min(hadj.upper - hadj.page_size, hadj.value + step);
                return Clutter.EVENT_STOP;
            }
            if (dir === Clutter.ScrollDirection.SMOOTH) {
                const [dx, dy] = event.get_scroll_delta();
                const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
                if (delta !== 0) {
                    const next = hadj.value + delta * 48;
                    hadj.value = Math.max(hadj.lower, Math.min(hadj.upper - hadj.page_size, next));
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _computeVerticalColumns() {
        if (this._isHorizontal)
            return 1;
        const availW = Math.max(240, this._contentWidth - 28);
        return Math.max(1, Math.floor((availW + 8) / 280));
    }

    _computeHorizontalRows() {
        if (!this._isHorizontal)
            return 1;
        const availH = Math.max(140, this._contentHeight - 124);
        return Math.max(1, Math.floor((availH + 8) / 215));
    }

    _getVerticalColumnInnerWidth() {
        const availW = Math.max(220, this._contentWidth - 30);
        const cols = this._cols || 1;
        const colW = Math.floor((availW - (cols - 1) * 8) / cols);
        return Math.max(120, colW - 32);
    }

    _getHorizontalRowHeight() {
        const availH = Math.max(140, this._contentHeight - 124);
        const rows = this._rows || 1;
        return Math.max(120, Math.floor((availH - (rows - 1) * 8) / rows));
    }

    _getHorizontalRowBodyHeight() {
        return Math.max(56, this._getHorizontalRowHeight() - 78);
    }

    _getHorizontalRowImageHeight() {
        return Math.min(160, this._getHorizontalRowBodyHeight());
    }

    _getPreviewMaxLines(isCode) {
        if (!this._isHorizontal)
            return 7;
        const bodyH = this._getHorizontalRowBodyHeight();
        const lineH = isCode ? 18 : 19;
        const pad = isCode ? 14 : 4;
        return Math.max(2, Math.min(18, Math.floor((bodyH - pad) / lineH)));
    }

    setLightTheme(isLight) {
        const next = Boolean(isLight);
        if (this._isLightTheme === next)
            return;
        this._isLightTheme = next;
        this._dirty = true;
        if (this.actor.visible)
            this.refresh();
    }

    setLayout(isHorizontal, contentWidth, contentHeight = 0) {
        const orientChanged = this._isHorizontal !== isHorizontal;
        const widthChanged = !isHorizontal && contentWidth > 0 && Math.abs(this._contentWidth - contentWidth) > 12;
        const heightChanged = isHorizontal && contentHeight > 0 && Math.abs(this._contentHeight - contentHeight) > 4;

        this._isHorizontal = isHorizontal;
        if (contentWidth > 0)
            this._contentWidth = contentWidth;
        if (contentHeight > 0)
            this._contentHeight = contentHeight;

        const nextCols = this._computeVerticalColumns();
        const nextRows = this._computeHorizontalRows();
        const gridChanged = nextCols !== this._cols || nextRows !== this._rows;
        this._cols = nextCols;
        this._rows = nextRows;

        this._railBox.orientation = isHorizontal
            ? Clutter.Orientation.HORIZONTAL
            : Clutter.Orientation.VERTICAL;

        this._railBox.style_class = isHorizontal
            ? 'board-rail-horizontal'
            : 'board-rail-vertical';

        this._syncScrollPolicy();

        if (!isHorizontal && this._scrollView.hadjustment)
            this._scrollView.hadjustment.value = 0;

        if (orientChanged || widthChanged || heightChanged || gridChanged) {
            this._dirty = true;
            if (this.actor.visible)
                this.refresh();
        }
    }

    _syncScrollPolicy() {
        if (!this._isHorizontal) {
            this._railBox.x_expand = true;
            this._railBox.y_expand = false;
            this._scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
            return;
        }

        const count = this._filteredItems.length;
        if (count === 0) {
            this._railBox.x_expand = true;
            this._railBox.y_expand = true;
            this._scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.NEVER);
            if (this._scrollView.hadjustment)
                this._scrollView.hadjustment.value = 0;
            return;
        }

        const cols = Math.ceil(count / (this._rows || 1));
        const neededW = cols * 248 + Math.max(0, cols - 1) * 10 + 4;
        const needsScroll = neededW > this._contentWidth;
        this._railBox.x_expand = false;
        this._railBox.y_expand = true;
        this._scrollView.set_policy(
            needsScroll ? St.PolicyType.AUTOMATIC : St.PolicyType.NEVER,
            St.PolicyType.NEVER
        );
        if (!needsScroll && this._scrollView.hadjustment)
            this._scrollView.hadjustment.value = 0;
    }

    _getFilteredItems() {
        const all = this._clipboard.items;
        const q = this._searchQuery;

        const ordered = [...all].sort((a, b) => {
            if (a.pinned !== b.pinned)
                return a.pinned ? -1 : 1;
            return (b.timestamp || 0) - (a.timestamp || 0);
        });

        return ordered.filter(item => {
            const subtype = item.subtype || 'text';
            if (this._activeFilter === 'pinned' && !item.pinned)
                return false;
            if (this._activeFilter === 'text' && item.type !== 'text')
                return false;
            if (this._activeFilter === 'image' && item.type !== 'image' && subtype !== 'svg' && !(item.type === 'file' && item.isImage))
                return false;
            if (this._activeFilter === 'file' && item.type !== 'file')
                return false;
            if (this._activeFilter === 'link' && subtype !== 'link')
                return false;

            if (!q)
                return true;

            const appName = (prettifyAppName(item.sourceApp) || '').toLowerCase();
            if (item.type === 'text') {
                return (item.text || '').toLowerCase().includes(q) ||
                    (item.domain || '').toLowerCase().includes(q) ||
                    appName.includes(q) ||
                    subtype.includes(q);
            }
            if (item.type === 'file') {
                return (item.displayName || '').toLowerCase().includes(q) ||
                    (item.paths || []).some(p => p.toLowerCase().includes(q)) ||
                    (item.contentType || '').toLowerCase().includes(q) ||
                    appName.includes(q);
            }
            if (item.type === 'image') {
                return subtype.toLowerCase().includes(q) ||
                    (item.mimeType || '').toLowerCase().includes(q) ||
                    appName.includes(q) ||
                    `${item.width}x${item.height}`.includes(q);
            }
            return false;
        });
    }

    _updateRelativeTimes() {
        const _ = this._;
        for (const [label, ts] of this._timeLabels)
            label.set_text(formatRelativeTime(ts, _));
    }

    _cancelPendingRender() {
        if (this._renderIdleId) {
            GLib.Source.remove(this._renderIdleId);
            this._renderIdleId = 0;
        }
        if (this._restoreScrollIdleId) {
            GLib.Source.remove(this._restoreScrollIdleId);
            this._restoreScrollIdleId = 0;
        }
    }

    refresh({ resetScroll = false } = {}) {
        this._renderGeneration++;
        this._dirty = false;
        this._cancelPendingRender();
        const activeAdj = this._isHorizontal
            ? this._scrollView.hadjustment
            : this._scrollView.vadjustment;
        const prevScroll = resetScroll ? 0 : (activeAdj ? activeAdj.value : 0);

        this._contextMenu.close(false);
        const wasCardFocused = this.isItemFocused(global.stage.get_key_focus());
        this._railBox.destroy_all_children();
        this._cards = [];
        this._timeLabels = [];
        this._renderedCount = 0;
        this._filteredItems = this._getFilteredItems();

        if (this._filteredItems.length === 0) {
            this._selectedIndex = 0;
            this._syncScrollPolicy();
            this._renderEmptyState();
            return;
        }

        if (this._selectedIndex >= this._filteredItems.length)
            this._selectedIndex = this._filteredItems.length - 1;
        if (this._selectedIndex < 0)
            this._selectedIndex = 0;

        this._cols = this._computeVerticalColumns();
        this._rows = this._computeHorizontalRows();
        this._syncScrollPolicy();

        const approxCardsPerPx = this._isHorizontal
            ? ((this._rows || 1) / 258)
            : ((this._cols || 1) / 140);
        const minForScroll = prevScroll > 0
            ? Math.ceil((prevScroll + 600) * approxCardsPerPx)
            : 0;
        this._populateCards(minForScroll);

        if (!this._isHorizontal && this._scrollView.hadjustment)
            this._scrollView.hadjustment.value = 0;

        // Avoid calling _scrollCardIntoView on unallocated fresh cards; preserve scroll offset cleanly
        this._inRefresh = true;
        try {
            this._updateSelectionHighlight(wasCardFocused, { scrollIntoView: false });
        } finally {
            this._inRefresh = false;
        }

        if (this._restoreScrollIdleId) {
            GLib.Source.remove(this._restoreScrollIdleId);
            this._restoreScrollIdleId = 0;
        }
        this._restoreScrollIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._restoreScrollIdleId = 0;
            const adj = this._isHorizontal
                ? this._scrollView.hadjustment
                : this._scrollView.vadjustment;
            if (adj) {
                const maxVal = Math.max(adj.lower, adj.upper - adj.page_size);
                adj.value = Math.max(adj.lower, Math.min(maxVal, prevScroll));
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _renderCardsUpTo(targetCount) {
        const items = this._filteredItems;
        const start = this._renderedCount;
        if (start >= items.length)
            return;

        const groupSize = this._isHorizontal ? this._rows : this._cols;
        if (groupSize > 1) {
            const horiz = this._isHorizontal;
            const end = Math.min(items.length, Math.ceil(targetCount / groupSize) * groupSize);
            for (let i = start; i < end; i += groupSize) {
                const group = new St.BoxLayout({
                    orientation: horiz ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
                    style_class: horiz ? 'board-grid-col' : 'board-grid-row',
                    x_expand: !horiz,
                    y_expand: horiz,
                    clip_to_allocation: true,
                });
                group.layout_manager.homogeneous = true;

                for (let k = 0; k < groupSize; k++) {
                    const idx = i + k;
                    if (idx < items.length) {
                        const card = this._buildCard(items[idx], idx);
                        this._cards.push(card);
                        group.add_child(card);
                    } else {
                        group.add_child(new St.Widget(horiz ? { y_expand: true } : { x_expand: true }));
                    }
                }
                this._railBox.add_child(group);
            }
            this._renderedCount = end;
            return;
        }

        const end = Math.min(items.length, targetCount);
        for (let idx = start; idx < end; idx++) {
            const card = this._buildCard(items[idx], idx);
            this._cards.push(card);
            this._railBox.add_child(card);
        }
        this._renderedCount = end;
    }

    _scheduleIdleRender() {
        if (this._renderIdleId || this._renderedCount >= this._filteredItems.length)
            return;

        this._renderIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._renderedCount >= this._filteredItems.length) {
                this._renderIdleId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._renderCardsUpTo(this._renderedCount + IDLE_CHUNK_CARDS);
            if (this._renderedCount >= this._filteredItems.length) {
                this._renderIdleId = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _ensureCardRendered(index) {
        if (index < this._cards.length || this._renderedCount >= this._filteredItems.length)
            return;
        this._renderCardsUpTo(index + 1);
        if (this._renderedCount >= this._filteredItems.length)
            this._cancelPendingRender();
    }

    _populateCards(minForScroll = 0) {
        const syncTarget = Math.max(INITIAL_SYNC_CARDS, this._selectedIndex + 1, minForScroll);
        this._renderCardsUpTo(syncTarget);
        this._scheduleIdleRender();
    }

    _renderEmptyState() {
        const _ = this._;
        const spec = this._searchQuery
            ? {
                icon: 'system-search-symbolic',
                title: _('No matching clipboard items'),
                subtitle: _('Try a different search term or filter.'),
            }
            : (() => {
                const s = EMPTY_STATES[this._activeFilter] || EMPTY_STATES.all;
                return { icon: s.icon, title: _(s.title), subtitle: _(s.subtitle) };
            })();

        this._railBox.add_child(buildEmptyState({
            iconName: spec.icon,
            title: spec.title,
            subtitle: spec.subtitle,
        }));
    }

    _createActionButton({ iconName, tooltip, extraClass = '', onClick }) {
        const btn = new St.Button({
            style_class: extraClass ? `board-card-action-btn ${extraClass}` : 'board-card-action-btn',
            child: new St.Icon({ icon_name: iconName, icon_size: 13 }),
            accessible_name: tooltip,
        });
        btn.connect('clicked', onClick);
        if (this._tooltips)
            this._tooltips.attach(btn, tooltip);
        return btn;
    }

    _createIconTile(iconName, iconSize) {
        return new St.Bin({
            style_class: 'board-icon-tile',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({ icon_name: iconName, icon_size: iconSize }),
        });
    }

    _createImageFrame(preview, { yExpand = false, fixedHeight = 0 } = {}) {
        const frame = new St.Bin({
            style_class: 'board-image-frame',
            x_expand: true,
            y_expand: yExpand,
            clip_to_allocation: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (fixedHeight > 0)
            frame.set_height(fixedHeight);
        frame.set_child(preview
            ? new Clutter.Actor({
                content: preview.content,
                width: preview.width,
                height: preview.height,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            })
            : new St.Icon({
                icon_name: 'image-missing-symbolic',
                icon_size: 36,
            }));
        return frame;
    }

    _createMiniPill(label, tooltip, onClick) {
        const pill = new St.Button({
            label,
            style_class: 'board-card-mini-pill',
        });
        pill.connect('clicked', onClick);
        if (this._tooltips && tooltip)
            this._tooltips.attach(pill, tooltip);
        return pill;
    }

    _copyRawAndActivate(text) {
        const ok = this._clipboard.copyRawText(text);
        if (ok && this._onItemActivated)
            this._onItemActivated();
    }

    _buildCard(item, index) {
        const _ = this._;
        const subtype = item.subtype || 'text';
        const horiz = this._isHorizontal;

        // Parse subtype metadata once per card and share across header, body, and footer
        const ctx = {
            subtype,
            parsedEmail: subtype === 'email' ? parseEmail(item.text) : null,
            parsedPhone: subtype === 'phone' ? parsePhoneNumber(item.text) : null,
            parsedColor: subtype === 'color'
                ? parseCssColor(item.colorValue || item.text, this._isLightTheme ? 255 : 42)
                : null,
            svgPreview: subtype === 'svg'
                ? createSvgContent(
                    item.text,
                    horiz ? 216 : this._getVerticalColumnInnerWidth(),
                    horiz ? this._getHorizontalRowImageHeight() : 120,
                    item.id,
                    this._isLightTheme
                )
                : null,
        };

        const card = new St.Button({
            style_class: `board-card${horiz ? ' board-card-horizontal' : ''}${item.pinned ? ' board-card-pinned' : ''}`,
            can_focus: true,
            x_expand: !horiz,
            y_expand: horiz,
            clip_to_allocation: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
        });
        if (horiz)
            card.set_height(this._getHorizontalRowHeight());

        const inner = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-card-inner',
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.FILL,
        });

        const header = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-card-header',
            x_expand: true,
        });

        const { label: badgeLabel, cls: badgeCls } = this._getBadgeMeta(item, subtype);
        header.add_child(new St.Label({
            text: badgeLabel,
            style_class: `board-type-badge ${badgeCls}`,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        if (index < 9) {
            header.add_child(new St.Label({
                text: String(index + 1),
                style_class: 'board-card-index',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        const timeLabel = new St.Label({
            text: formatRelativeTime(item.timestamp, _),
            style_class: 'board-card-time',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this._timeLabels.push([timeLabel, item.timestamp]);
        header.add_child(timeLabel);

        const actions = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-card-actions',
        });

        if (subtype === 'link') {
            const url = (item.text || '').trim();
            actions.add_child(this._createActionButton({
                iconName: 'web-browser-symbolic',
                tooltip: _('Open in browser'),
                onClick: () => this._openUri(url, _('Could not open link')),
            }));
        } else if (ctx.parsedEmail) {
            actions.add_child(this._createActionButton({
                iconName: 'mail-send-symbolic',
                tooltip: _('Compose email'),
                onClick: () => this._openUri(ctx.parsedEmail.mailto, _('Could not open mail app')),
            }));
        } else if (ctx.parsedPhone) {
            actions.add_child(this._createActionButton({
                iconName: 'call-start-symbolic',
                tooltip: _('Call number'),
                onClick: () => this._openUri(ctx.parsedPhone.telUri, _('Could not open phone app')),
            }));
        }

        actions.add_child(this._createActionButton({
            iconName: 'view-pin-symbolic',
            tooltip: item.pinned ? _('Unpin') : _('Pin'),
            extraClass: item.pinned ? 'board-card-action-pinned' : 'board-card-action-unpinned',
            onClick: () => this._togglePin(item),
        }));

        actions.add_child(this._createActionButton({
            iconName: 'user-trash-symbolic',
            tooltip: _('Delete'),
            extraClass: 'board-card-action-delete',
            onClick: () => this._deleteItem(item),
        }));

        header.add_child(actions);
        inner.add_child(header);

        const body = this._buildCardBody(item, ctx);
        const bodyFill = item.type === 'image' || subtype === 'svg' || subtype === 'color';
        if (horiz) {
            body.y_expand = bodyFill;
            body.y_align = bodyFill ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER;
            inner.add_child(new St.Bin({
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                y_align: Clutter.ActorAlign.FILL,
                clip_to_allocation: true,
                height: this._getHorizontalRowBodyHeight(),
                child: body,
            }));
        } else {
            body.y_expand = true;
            if (!bodyFill)
                body.y_align = Clutter.ActorAlign.CENTER;
            inner.add_child(body);
        }
        inner.add_child(this._buildCardFooter(item, ctx));

        card.set_child(inner);

        card.connect('clicked', (_btn, clickedButton) => {
            this._selectedIndex = index;
            this._updateSelectionHighlight(false);
            if (clickedButton === Clutter.BUTTON_SECONDARY) {
                const [px, py] = global.get_pointer();
                this._openCardContextMenu(item, card, px, py);
                return;
            }
            const shiftHeld = (global.get_pointer()[2] & Clutter.ModifierType.SHIFT_MASK) !== 0;
            this._triggerCardAction(item, shiftHeld);
        });

        card.connect('key-focus-in', () => {
            this._selectedIndex = index;
            this._updateSelectionHighlight(false, { scrollIntoView: !this._inRefresh });
        });

        return card;
    }

    _getBadgeMeta(item, subtype) {
        const _ = this._;
        if (item.type === 'image')
            return { label: item.subtype || _('IMAGE'), cls: 'board-badge-image' };
        if (item.type === 'file') {
            const count = item.paths?.length || 1;
            const text = count > 1
                ? _('%d FILES').replace('%d', String(count))
                : (item.isDirectory ? _('FOLDER') : _('FILE'));
            return { label: text, cls: 'board-badge-file' };
        }
        if (subtype === 'emoji')
            return { label: _('EMOJI'), cls: 'board-badge-emoji' };
        if (subtype === 'color')
            return { label: _('COLOR'), cls: 'board-badge-color' };
        if (subtype === 'link')
            return { label: _('LINK'), cls: 'board-badge-link' };
        if (subtype === 'email')
            return { label: _('EMAIL'), cls: 'board-badge-email' };
        if (subtype === 'phone')
            return { label: _('PHONE'), cls: 'board-badge-phone' };
        if (subtype === 'svg')
            return { label: 'SVG', cls: 'board-badge-image' };
        if (subtype === 'code')
            return { label: _('CODE'), cls: '' };
        return { label: _('TEXT'), cls: '' };
    }

    _buildImageBody(item, horiz) {
        const maxW = horiz ? 216 : this._getVerticalColumnInnerWidth();
        const maxH = horiz ? this._getHorizontalRowImageHeight() : 140;
        const cached = this._storage.getCachedImageBytes(item.imageFile);
        if (cached) {
            const decoded = createImageContentFromBytes(cached, maxW, maxH, item.imageFile);
            return this._createImageFrame(decoded, {
                yExpand: horiz,
                fixedHeight: horiz ? 0 : (decoded ? decoded.height + 8 : 64),
            });
        }

        let estimatedH = 64;
        if (!horiz && item.width > 0 && item.height > 0) {
            const scale = Math.min(maxW / item.width, maxH / item.height, 1);
            estimatedH = Math.max(1, Math.round(item.height * scale)) + 8;
        }
        const frame = this._createImageFrame(null, {
            yExpand: horiz,
            fixedHeight: horiz ? 0 : estimatedH,
        });
        frame.set_child(new St.Icon({
            icon_name: 'image-x-generic-symbolic',
            icon_size: 36,
        }));

        const gen = this._renderGeneration;
        this._storage.getImageBytesAsync(item.imageFile).then(bytes => {
            if (gen !== this._renderGeneration)
                return;
            const decoded = bytes
                ? createImageContentFromBytes(bytes, maxW, maxH, item.imageFile)
                : null;
            if (decoded) {
                frame.set_child(new Clutter.Actor({
                    content: decoded.content,
                    width: decoded.width,
                    height: decoded.height,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
                if (!horiz)
                    frame.set_height(decoded.height + 8);
            } else {
                frame.set_child(new St.Icon({
                    icon_name: 'image-missing-symbolic',
                    icon_size: 36,
                }));
            }
        });

        return frame;
    }

    _buildFileBody(item, horiz) {
        const _ = this._;
        const primaryPath = item.paths?.[0] || '';
        const exists = primaryPath && Gio.File.new_for_path(primaryPath).query_exists(null);

        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-card-row',
            x_expand: true,
            y_expand: horiz,
        });

        if (item.isImage && exists && item.paths.length === 1) {
            const thumb = createImageContentFromFile(
                primaryPath,
                horiz ? 216 : this._getVerticalColumnInnerWidth(),
                horiz ? 82 : 104
            );
            if (thumb)
                box.add_child(this._createImageFrame(thumb, { fixedHeight: thumb.height + 8 }));
        }

        const row = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-card-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        row.add_child(this._createIconTile(
            item.iconName || (item.isDirectory ? 'folder-symbolic' : 'text-x-generic-symbolic'),
            26
        ));

        const metaCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const nameLabel = new St.Label({
            text: item.paths.length > 1
                ? `${item.displayName} (+${item.paths.length - 1})`
                : item.displayName,
            style_class: 'board-file-name',
        });
        nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        metaCol.add_child(nameLabel);

        const pathLabel = new St.Label({
            text: item.parentDir || primaryPath,
            style_class: 'board-file-path',
        });
        pathLabel.clutter_text.ellipsize = Pango.EllipsizeMode.START;
        metaCol.add_child(pathLabel);

        if (!exists) {
            metaCol.add_child(new St.Label({
                text: _('File moved or deleted'),
                style_class: 'board-file-missing',
            }));
        }

        row.add_child(metaCol);
        box.add_child(row);
        return box;
    }

    _buildCardBody(item, { subtype, parsedEmail, parsedPhone, parsedColor, svgPreview }) {
        const _ = this._;
        const horiz = this._isHorizontal;

        if (item.type === 'image')
            return this._buildImageBody(item, horiz);

        if (item.type === 'file')
            return this._buildFileBody(item, horiz);

        if (subtype === 'emoji') {
            const trimmed = (item.text || '').trim();
            const count = getEmojiCount(trimmed);
            const sizeCls = count <= 2
                ? 'board-card-emoji-xl'
                : (count <= 5 ? 'board-card-emoji-lg' : 'board-card-emoji-md');

            return new St.Bin({
                style_class: 'board-card-emoji-box',
                x_expand: true,
                y_expand: horiz,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                child: new St.Label({
                    text: trimmed,
                    style_class: sizeCls,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                }),
            });
        }

        if (subtype === 'color') {
            const raw = (item.colorValue || item.text || '').trim();
            const bgStyle = parsedColor
                ? `background-color: ${parsedColor.cssBg}; border-color: ${parsedColor.cssBorder};`
                : '';
            const fgStyle = parsedColor ? `color: ${parsedColor.cssFg};` : '';

            return new St.Bin({
                style_class: 'board-color-chip',
                style: bgStyle,
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                y_align: Clutter.ActorAlign.FILL,
                child: new St.Label({
                    text: raw,
                    style_class: 'board-color-chip-label',
                    style: fgStyle,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                }),
            });
        }

        if (subtype === 'svg' && svgPreview) {
            return this._createImageFrame(svgPreview, {
                yExpand: horiz,
                fixedHeight: horiz ? 0 : Math.max(52, svgPreview.height + 12),
            });
        }

        if (parsedEmail) {
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'board-card-row',
                x_expand: true,
                y_expand: horiz,
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(this._createIconTile('mail-unread-symbolic', 22));
            const col = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const localLabel = new St.Label({
                text: parsedEmail.local,
                style_class: 'board-contact-primary',
            });
            localLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            col.add_child(localLabel);

            const domainLabel = new St.Label({
                text: `@${parsedEmail.domain}`,
                style_class: 'board-contact-email-domain',
            });
            domainLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            col.add_child(domainLabel);

            row.add_child(col);
            return row;
        }

        if (parsedPhone) {
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'board-card-row',
                x_expand: true,
                y_expand: horiz,
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(this._createIconTile('call-start-symbolic', 22));
            const phoneLabel = new St.Label({
                text: parsedPhone.display,
                style_class: 'board-phone-number',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            phoneLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            row.add_child(phoneLabel);
            return row;
        }

        if (subtype === 'link') {
            const box = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'board-card-inner',
                x_expand: true,
                y_expand: horiz,
            });

            const domainLabel = new St.Label({
                text: item.domain || _('Web Link'),
                style_class: 'board-card-link-domain',
            });
            domainLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            box.add_child(domainLabel);

            const rawUrl = (item.text || '').trim();
            const urlText = rawUrl.length > 110 ? `${rawUrl.slice(0, 110)}…` : rawUrl;
            const urlLabel = new St.Label({
                text: urlText,
                style_class: 'board-card-link-url',
                clip_to_allocation: true,
                x_expand: true,
            });
            urlLabel.clutter_text.line_wrap = true;
            urlLabel.clutter_text.line_wrap_mode = Pango.WrapMode.CHAR;
            urlLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            box.add_child(urlLabel);
            return box;
        }

        const maxPreviewLines = this._getPreviewMaxLines(subtype === 'code');
        const rawLines = (item.text || '').split(/\r?\n/);
        let firstNonEmpty = rawLines.findIndex(l => l.trim().length > 0);
        if (firstNonEmpty < 0)
            firstNonEmpty = 0;
        const visibleLines = rawLines.slice(firstNonEmpty, firstNonEmpty + maxPreviewLines);
        const hasMoreLines = rawLines.length > firstNonEmpty + maxPreviewLines;

        // Multi-line code: render each visible line individually so long lines ellipsize
        // cleanly at the card edge instead of wrapping and pushing later lines out of view.
        if (subtype === 'code' && visibleLines.length > 1) {
            const codeBox = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'board-card-code',
                clip_to_allocation: true,
                x_expand: true,
            });

            visibleLines.forEach((rawLine, i) => {
                let line = rawLine.replace(/\t/g, '  ');
                if (i === visibleLines.length - 1 && hasMoreLines)
                    line = line.trimEnd().length > 0 ? `${line.trimEnd()} …` : '…';
                const lineLabel = new St.Label({
                    text: line.length > 0 ? line : ' ',
                    x_expand: true,
                });
                lineLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                codeBox.add_child(lineLabel);
            });
            return codeBox;
        }

        const joined = visibleLines.map(l => l.replace(/\t/g, '  ')).join('\n');
        const charsPerLine = horiz ? 30 : 48;
        const maxChars = Math.max(120, maxPreviewLines * charsPerLine);
        let previewText = joined.slice(0, maxChars);
        if (hasMoreLines || joined.length > maxChars)
            previewText = `${previewText.trimEnd()}…`;

        const label = new St.Label({
            text: previewText,
            style_class: subtype === 'code' ? 'board-card-code' : 'board-card-text',
            clip_to_allocation: true,
            x_expand: true,
        });
        label.clutter_text.line_wrap = true;
        label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        return label;
    }

    _buildCardFooter(item, { subtype, parsedPhone, parsedColor, svgPreview }) {
        const _ = this._;
        const footer = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-card-footer',
            x_expand: true,
        });

        let metaText = '';
        if (item.type === 'image') {
            const dims = item.width && item.height ? `${item.width}×${item.height} · ` : '';
            metaText = `${dims}${formatBytes(item.byteSize)}`;
        } else if (item.type === 'file') {
            metaText = item.isDirectory ? _('Directory') : formatBytes(item.fileSize);
        } else if (subtype === 'svg') {
            const dims = svgPreview?.origWidth && svgPreview?.origHeight
                ? `${svgPreview.origWidth}×${svgPreview.origHeight} · `
                : '';
            metaText = `${dims}${formatBytes(item.charCount || (item.text || '').length)}`;
        } else if (subtype === 'email') {
            metaText = _('Email');
        } else if (subtype === 'phone' && parsedPhone) {
            metaText = _('%d digits').replace('%d', String(parsedPhone.digits.length));
        } else if (subtype === 'color') {
            metaText = '';
        } else if (subtype === 'emoji') {
            const count = getEmojiCount(item.text);
            metaText = count > 1 ? _('%d emojis').replace('%d', String(count)) : _('Emoji');
        } else {
            metaText = item.lineCount > 1
                ? _('%d lines · %d chars')
                    .replace('%d', String(item.lineCount))
                    .replace('%d', String(item.charCount))
                : _('%d chars').replace('%d', String(item.charCount));
        }

        if (subtype === 'color' && parsedColor) {
            const fmtBox = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'board-color-formats',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            for (const [fmt, label] of [['hex', 'HEX'], ['rgb', 'RGB'], ['hsl', 'HSL']]) {
                const formatted = formatColorAs(parsedColor, fmt);
                if (!formatted)
                    continue;
                fmtBox.add_child(this._createMiniPill(
                    label,
                    `${_('Copy')}: ${formatted}`,
                    () => this._copyRawAndActivate(formatted)
                ));
            }
            footer.add_child(fmtBox);
        } else {
            footer.add_child(new St.Label({
                text: metaText,
                style_class: 'board-card-meta',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        if (item.type === 'file') {
            const defaultIsPath = this._settings.get_string('file-default-paste') === 'path';
            footer.add_child(this._createMiniPill(
                defaultIsPath ? _('Paste as File') : _('Paste as Path'),
                defaultIsPath
                    ? _('Paste the file itself (default click pastes path)')
                    : _('Paste the file path as text (default click pastes file)'),
                () => this._activateItem(item, { asPath: !defaultIsPath })
            ));
        } else if (subtype === 'phone' && parsedPhone?.hasFormatting) {
            footer.add_child(this._createMiniPill(
                _('Copy Digits'),
                `${_('Copy')}: ${parsedPhone.digits}`,
                () => this._copyRawAndActivate(parsedPhone.digits)
            ));
        } else if (item.sourceApp && this._settings.get_boolean('track-source-app')) {
            const prettyApp = prettifyAppName(item.sourceApp);
            if (prettyApp) {
                const appLabel = new St.Label({
                    text: prettyApp,
                    style_class: 'board-card-meta',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                appLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                footer.add_child(appLabel);
            }
        }

        return footer;
    }

    _resolveFileAsPath(item, useAlternate) {
        if (item.type !== 'file')
            return false;
        const defaultIsPath = this._settings.get_string('file-default-paste') === 'path';
        return useAlternate ? !defaultIsPath : defaultIsPath;
    }

    _togglePin(item) {
        this._clipboard.togglePin(item.id);
        if (this._onStatusToast)
            this._onStatusToast(item.pinned ? this._('Pinned') : this._('Unpinned'));
    }

    _deleteItem(item) {
        if (item.type === 'image' && item.imageFile)
            evictThumbnailByPrefix(`b:${item.imageFile}:`);
        else if (item.type === 'text')
            evictThumbnailByPrefix(`svg:${item.id}:`);
        this._clipboard.deleteItem(item.id);
    }

    _openUri(uri, errorMessage) {
        if (!uri || !/^(?:https?:\/\/|mailto:|tel:)/i.test(uri))
            return;
        try {
            Gio.AppInfo.launch_default_for_uri(uri, null);
            if (this._onCloseDrawer)
                this._onCloseDrawer();
        } catch (e) {
            console.warn(`[Motherboard] Failed to open URI: ${e.message}`);
            if (this._onStatusToast)
                this._onStatusToast(errorMessage || this._('Could not open link'));
        }
    }

    _triggerCardAction(item, useAlternate) {
        if (item.type === 'file') {
            this._activateItem(item, { asPath: this._resolveFileAsPath(item, useAlternate) });
            return;
        }
        const subtype = item.subtype || 'text';
        if (useAlternate) {
            if (subtype === 'link') {
                this._openUri((item.text || '').trim(), this._('Could not open link'));
                return;
            }
            if (subtype === 'email') {
                const parsed = parseEmail(item.text);
                if (parsed) {
                    this._openUri(parsed.mailto, this._('Could not open mail app'));
                    return;
                }
            }
            if (subtype === 'phone') {
                const parsed = parsePhoneNumber(item.text);
                if (parsed) {
                    this._openUri(parsed.telUri, this._('Could not open phone app'));
                    return;
                }
            }
            if (item.type === 'text') {
                const textTransform = this._settings.get_string('text-alternate-action') || 'plain';
                this._activateItem(item, { textTransform });
                return;
            }
        }
        this._activateItem(item);
    }

    async _activateItem(item, { asPath = false, textTransform = null } = {}) {
        const gen = ++this._activationGeneration;
        const ok = await this._clipboard.copyItem(item, { asPath, textTransform });
        if (ok && gen === this._activationGeneration && this._onItemActivated)
            this._onItemActivated();
    }

    _updateSelectionHighlight(grabFocus, { scrollIntoView = true } = {}) {
        this._ensureCardRendered(this._selectedIndex);
        this._cards.forEach((card, i) => {
            if (i === this._selectedIndex)
                card.add_style_class_name('board-card-selected');
            else
                card.remove_style_class_name('board-card-selected');
        });

        const selectedCard = this._cards[this._selectedIndex];
        if (selectedCard) {
            if (grabFocus)
                selectedCard.grab_key_focus();
            if (scrollIntoView)
                this._scrollCardIntoView(selectedCard);
        }
    }

    _scrollCardIntoView(card) {
        if (this._isHorizontal) {
            const target = this._rows > 1 ? (card.get_parent() || card) : card;
            const box = target.get_allocation_box();
            if (box.x2 <= box.x1)
                return;
            const hadj = this._scrollView.hadjustment;
            if (!hadj)
                return;
            if (box.x1 < hadj.value)
                hadj.value = Math.max(hadj.lower, box.x1 - 12);
            else if (box.x2 > hadj.value + hadj.page_size)
                hadj.value = Math.max(hadj.lower, Math.min(hadj.upper - hadj.page_size, box.x2 - hadj.page_size + 12));
        } else {
            const target = this._cols > 1 ? (card.get_parent() || card) : card;
            scrollActorIntoViewVertically(this._scrollView, target, 12);
        }
    }

    _openCardContextMenu(item, card, x, y) {
        const _ = this._;
        this._tooltips.hide();
        this._filterDropdown.close(false);

        const subtype = item.subtype || 'text';
        const autoPaste = this._settings.get_boolean('auto-paste');
        const primaryVerb = autoPaste ? _('Paste') : _('Copy');
        const items = [];

        if (item.type === 'file') {
            const defaultIsPath = this._settings.get_string('file-default-paste') === 'path';
            items.push({
                iconName: defaultIsPath ? 'text-x-generic-symbolic' : 'document-send-symbolic',
                label: defaultIsPath ? _('Paste as Path') : _('Paste as File'),
                shortcut: 'Enter',
                onActivate: () => this._activateItem(item, { asPath: defaultIsPath }),
            });
            items.push({
                iconName: defaultIsPath ? 'document-send-symbolic' : 'text-x-generic-symbolic',
                label: defaultIsPath ? _('Paste as File') : _('Paste as Path'),
                shortcut: 'Shift+Enter',
                onActivate: () => this._activateItem(item, { asPath: !defaultIsPath }),
            });
        } else {
            items.push({
                iconName: autoPaste ? 'edit-paste-symbolic' : 'edit-copy-symbolic',
                label: primaryVerb,
                shortcut: 'Enter',
                onActivate: () => this._activateItem(item),
            });

            if (subtype === 'link') {
                const url = (item.text || '').trim();
                items.push({
                    iconName: 'web-browser-symbolic',
                    label: _('Open in browser'),
                    shortcut: 'Shift+Enter',
                    onActivate: () => this._openUri(url, _('Could not open link')),
                });
            } else if (subtype === 'email') {
                const parsed = parseEmail(item.text);
                if (parsed) {
                    items.push({
                        iconName: 'mail-send-symbolic',
                        label: _('Compose email'),
                        shortcut: 'Shift+Enter',
                        onActivate: () => this._openUri(parsed.mailto, _('Could not open mail app')),
                    });
                }
            } else if (subtype === 'phone') {
                const parsed = parsePhoneNumber(item.text);
                if (parsed) {
                    items.push({
                        iconName: 'call-start-symbolic',
                        label: _('Call number'),
                        shortcut: 'Shift+Enter',
                        onActivate: () => this._openUri(parsed.telUri, _('Could not open phone app')),
                    });
                    if (parsed.hasFormatting) {
                        items.push({
                            iconName: 'edit-copy-symbolic',
                            label: _('Copy Digits'),
                            onActivate: () => this._copyRawAndActivate(parsed.digits),
                        });
                    }
                }
            } else if (subtype === 'color') {
                const parsed = parseCssColor(item.colorValue || item.text, this._isLightTheme ? 255 : 42);
                if (parsed) {
                    for (const [fmt, label] of [['hex', 'HEX'], ['rgb', 'RGB'], ['hsl', 'HSL']]) {
                        const formatted = formatColorAs(parsed, fmt);
                        if (!formatted)
                            continue;
                        items.push({
                            iconName: 'color-select-symbolic',
                            label: `${_('Copy')} ${label}`,
                            onActivate: () => this._copyRawAndActivate(formatted),
                        });
                    }
                }
            } else if (item.type === 'text' && subtype !== 'emoji') {
                const defaultAlt = this._settings.get_string('text-alternate-action') || 'plain';
                const plainAction = {
                    iconName: 'format-text-plaintext-symbolic',
                    label: autoPaste ? _('Paste Without Formatting') : _('Copy Without Formatting'),
                    shortcut: defaultAlt === 'plain' ? 'Shift+Enter' : null,
                    onActivate: () => this._activateItem(item, { textTransform: 'plain' }),
                };
                const trimAction = {
                    iconName: 'edit-clear-symbolic',
                    label: autoPaste ? _('Paste Trimmed') : _('Copy Trimmed'),
                    shortcut: defaultAlt === 'trim' ? 'Shift+Enter' : null,
                    onActivate: () => this._activateItem(item, { textTransform: 'trim' }),
                };
                items.push(...(defaultAlt === 'trim' ? [trimAction, plainAction] : [plainAction, trimAction]));
            }
        }

        if (item.type === 'text' && subtype !== 'svg' && this._onShowQr) {
            const qrText = (subtype === 'link' || subtype === 'email' || subtype === 'phone')
                ? item.text.trim()
                : item.text;
            if (canEncodeQr(qrText)) {
                items.push({
                    gicon: this._qrGicon,
                    label: _('Show QR Code'),
                    onActivate: () => this._onShowQr(qrText, () => {
                        if (card && card.get_stage())
                            card.grab_key_focus();
                        else
                            this.focusItems();
                    }),
                });
            }
        }

        items.push({ separator: true });
        items.push({
            iconName: 'view-pin-symbolic',
            label: item.pinned ? _('Unpin') : _('Pin'),
            shortcut: 'Ctrl+P',
            onActivate: () => this._togglePin(item),
        });
        items.push({
            iconName: 'user-trash-symbolic',
            label: _('Delete'),
            shortcut: 'Del',
            danger: true,
            onActivate: () => this._deleteItem(item),
        });

        this._contextMenu.open({
            x,
            y,
            items,
            onCloseFocus: () => {
                if (card && card.get_stage())
                    card.grab_key_focus();
                else
                    this.focusItems();
            },
        });
    }

    handleDropdownKeyPress(symbol) {
        if (this._contextMenu.isOpen)
            return this._contextMenu.handleKeyPress(symbol);
        if (this._filterDropdown.isOpen)
            return this._filterDropdown.handleKeyPress(symbol);
        return false;
    }

    isSearchFocused(actor) {
        return actor === this.searchEntry || actor === this.searchEntry.clutter_text;
    }

    clearSearchIfFocused() {
        const focused = global.stage.get_key_focus();
        if (this.isSearchFocused(focused) && this.searchEntry.get_text().length > 0) {
            this.searchEntry.set_text('');
            return true;
        }
        return false;
    }

    isSubTabFocused(actor) {
        return actor === this._filterDropdown.button;
    }

    focusSubTabs() {
        this._filterDropdown.button.grab_key_focus();
    }

    hasItems() {
        return this._cards.length > 0;
    }

    isItemFocused(actor) {
        return this._cards.includes(actor);
    }

    focusItems() {
        if (this._cards.length > 0)
            this._updateSelectionHighlight(true);
    }

    handleKeyPress(symbol, state) {
        const focused = global.stage.get_key_focus();
        const shiftHeld = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;
        const ctrlHeld = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;

        // Quick-paste Ctrl+1..Ctrl+9 works from anywhere inside the Clipboard tab
        if (ctrlHeld) {
            let quickIdx = -1;
            if (symbol >= Clutter.KEY_1 && symbol <= Clutter.KEY_9)
                quickIdx = symbol - Clutter.KEY_1;
            else if (symbol >= Clutter.KEY_KP_1 && symbol <= Clutter.KEY_KP_9)
                quickIdx = symbol - Clutter.KEY_KP_1;
            if (quickIdx >= 0 && quickIdx < this._filteredItems.length) {
                const item = this._filteredItems[quickIdx];
                this._triggerCardAction(item, shiftHeld);
                return true;
            }
        }

        if (focused === this._filterDropdown.button)
            return handleDropdownTriggerKey(symbol, this._filterDropdown, () => this.focusSearch());

        if (this.isSearchFocused(focused)) {
            if (symbol === Clutter.KEY_Down) {
                if (this._cards.length > 0)
                    this.focusItems();
                else
                    this.focusSubTabs();
                return true;
            }
            return false;
        }

        if (this._filteredItems.length === 0 || !this.isItemFocused(focused))
            return false;

        const step = this._stepSelection(symbol);
        if (step) {
            if (step === 'focusSearch') {
                this.focusSearch();
            } else {
                this._selectedIndex = step.index;
                this._updateSelectionHighlight(true);
            }
            return true;
        }

        if (symbol === Clutter.KEY_Home) {
            this._selectedIndex = 0;
            this._updateSelectionHighlight(true);
            return true;
        }
        if (symbol === Clutter.KEY_End) {
            this._selectedIndex = this._filteredItems.length - 1;
            this._updateSelectionHighlight(true);
            return true;
        }
        if (isReturnKey(symbol) || symbol === Clutter.KEY_space) {
            const item = this._filteredItems[this._selectedIndex];
            if (item) {
                this._triggerCardAction(item, shiftHeld);
                return true;
            }
        }
        if (symbol === Clutter.KEY_Delete || symbol === Clutter.KEY_BackSpace) {
            const item = this._filteredItems[this._selectedIndex];
            if (item) {
                this._deleteItem(item);
                return true;
            }
        }
        if (ctrlHeld && (symbol === Clutter.KEY_p || symbol === Clutter.KEY_P)) {
            const item = this._filteredItems[this._selectedIndex];
            if (item) {
                this._togglePin(item);
                return true;
            }
        }
        if (symbol === Clutter.KEY_Menu || (shiftHeld && symbol === Clutter.KEY_F10)) {
            const item = this._filteredItems[this._selectedIndex];
            const card = this._cards[this._selectedIndex];
            if (item && card) {
                const [cx, cy] = card.get_transformed_position();
                const [cw, ch] = card.get_transformed_size();
                this._openCardContextMenu(item, card, cx + Math.round(cw * 0.5), cy + Math.round(ch * 0.5));
                return true;
            }
        }

        return false;
    }

    _stepSelection(symbol) {
        const last = this._filteredItems.length - 1;
        const idx = this._selectedIndex;

        if (!this._isHorizontal && this._cols > 1) {
            if (symbol === Clutter.KEY_Right)
                return { index: Math.min(last, idx + 1) };
            if (symbol === Clutter.KEY_Left)
                return { index: Math.max(0, idx - 1) };
            if (symbol === Clutter.KEY_Down)
                return { index: Math.min(last, idx + this._cols) };
            if (symbol === Clutter.KEY_Up)
                return idx < this._cols ? 'focusSearch' : { index: idx - this._cols };
            return null;
        }

        if (this._isHorizontal && this._rows > 1) {
            if (symbol === Clutter.KEY_Right)
                return { index: Math.min(last, idx + this._rows) };
            if (symbol === Clutter.KEY_Left)
                return { index: Math.max(0, idx - this._rows) };
            if (symbol === Clutter.KEY_Down)
                return { index: Math.min(last, idx + 1) };
            if (symbol === Clutter.KEY_Up)
                return idx % this._rows === 0 ? 'focusSearch' : { index: idx - 1 };
            return null;
        }

        const prevKey = this._isHorizontal ? Clutter.KEY_Left : Clutter.KEY_Up;
        const nextKey = this._isHorizontal ? Clutter.KEY_Right : Clutter.KEY_Down;

        if (symbol === nextKey)
            return { index: Math.min(last, idx + 1) };
        if (symbol === prevKey)
            return idx === 0 && !this._isHorizontal ? 'focusSearch' : { index: Math.max(0, idx - 1) };
        if (this._isHorizontal && symbol === Clutter.KEY_Up)
            return 'focusSearch';

        return null;
    }

    focusSearch() {
        this.searchEntry.grab_key_focus();
    }

    resetState() {
        let changed = false;
        if (this._searchQuery || this.searchEntry.get_text().length > 0) {
            this._searchQuery = '';
            this._suppressSearch = true;
            this.searchEntry.set_text('');
            this._suppressSearch = false;
            changed = true;
        }
        if (this._activeFilter !== 'all') {
            this._activeFilter = 'all';
            this._filterDropdown.setSelectedId('all');
            changed = true;
        }
        this._selectedIndex = 0;
        if (this._scrollView.hadjustment)
            this._scrollView.hadjustment.value = 0;
        if (this._scrollView.vadjustment)
            this._scrollView.vadjustment.value = 0;
        if (changed)
            this._dirty = true;
        else if (this._cards.length > 0)
            this._updateSelectionHighlight(false);
    }

    onShown() {
        if (this._dirty) {
            this.refresh();
        } else {
            this._updateRelativeTimes();
            this._scheduleIdleRender();
        }
    }

    closePopups() {
        this._contextMenu.close(false);
        this._filterDropdown.close(false);
    }

    onHidden() {
        this._activationGeneration++;
        this._cancelPendingRender();
        this.closePopups();
    }

    destroy() {
        this._renderGeneration++;
        this._activationGeneration++;
        this._onItemActivated = null;
        this._cancelPendingRender();
        this._contextMenu.destroy();
        if (this._unsubChanged) {
            this._unsubChanged();
            this._unsubChanged = null;
        }
        for (const id of this._settingsSignalIds)
            this._settings.disconnect(id);
        this._settingsSignalIds = [];
        if (this._searchChangedId) {
            this.searchEntry.clutter_text.disconnect(this._searchChangedId);
            this._searchChangedId = 0;
        }
        if (this._detachSearchActivate) {
            this._detachSearchActivate();
            this._detachSearchActivate = null;
        }
        if (this._detachSearchClear) {
            this._detachSearchClear();
            this._detachSearchClear = null;
        }
        if (this._scrollEventId) {
            this._scrollView.disconnect(this._scrollEventId);
            this._scrollEventId = 0;
        }
        this._filterDropdown.destroy();
        this._cards = [];
        this._timeLabels = [];
        clearThumbnailCache();
        this.actor.destroy();
    }
}
