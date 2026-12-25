import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import { COLOR_FORMATS, formatColorAs, parseCssColor, parseEmail, parsePhoneNumber } from '../contentUtils.js';
import { BoardView, buildEmptyState } from './boardView.js';
import { buildCardContent } from './cardContent.js';
import { ContextMenu } from './popups.js';
import { canEncodeQr } from './qrDialog.js';
import { clearThumbnailCache } from './thumbnails.js';
import { formatRelativeTime, getDigit, setStyleClass } from './viewUtils.js';

const N_ = s => s;

const INITIAL_CARDS = 24;
const CARDS_PER_IDLE = 16;

const FILTERS = [
    {
        id: 'all',
        icon: 'view-grid-symbolic',
        labelKey: N_('All'),
        matches: () => true,
        emptyIcon: 'edit-paste-symbolic',
        emptyTitle: N_('Your clipboard is empty'),
        emptySubtitle: N_('Copy text, images, files, or file paths to see them here.'),
    },
    {
        id: 'pinned',
        icon: 'view-pin-symbolic',
        labelKey: N_('Pinned'),
        matches: item => item.pinned,
        emptyTitle: N_('No pinned items'),
        emptySubtitle: N_('Pin important items to keep them here.'),
    },
    {
        id: 'text',
        icon: 'text-x-generic-symbolic',
        labelKey: N_('Text'),
        matches: item => item.type === 'text',
        emptyTitle: N_('No text items'),
        emptySubtitle: N_('Copied text, code, colors, and emojis will appear here.'),
    },
    {
        id: 'image',
        icon: 'image-x-generic-symbolic',
        labelKey: N_('Images'),
        matches: item => item.type === 'image' || item.subtype === 'svg' || item.isImage,
        emptyTitle: N_('No images'),
        emptySubtitle: N_('Copied screenshots and images will appear here.'),
    },
    {
        id: 'file',
        icon: 'folder-symbolic',
        labelKey: N_('Files'),
        matches: item => item.type === 'file',
        emptyTitle: N_('No files'),
        emptySubtitle: N_('Copied files and file paths will appear here.'),
    },
    {
        id: 'link',
        icon: 'insert-link-symbolic',
        labelKey: N_('Links'),
        matches: item => item.subtype === 'link',
        emptyTitle: N_('No links'),
        emptySubtitle: N_('Copied web links will appear here.'),
    },
];

function getSearchText(item) {
    const fields = {
        text: [item.text, item.subtype],
        file: [item.displayName, ...(item.paths ?? []), item.contentType],
        image: [item.subtype, item.mimeType, `${item.width}x${item.height}`],
    }[item.type];
    return [...fields, item.sourceApp ?? ''].join('\n').toLowerCase();
}

export class ClipboardView extends BoardView {
    constructor({ settings, clipboard, storage, onItemActivated, onUriOpened, onToast, onShowQr, ...viewParams }) {
        const _ = viewParams.gettext;
        super({
            ...viewParams,
            searchHint: _('Search clipboard history…'),
            filterTooltip: _('Filter clipboard items'),
            filters: FILTERS.map(({ id, icon, labelKey }) => ({ id, icon, label: _(labelKey) })),
        });
        this._settings = settings;
        this._clipboard = clipboard;
        this._storage = storage;
        this._onItemActivated = onItemActivated;
        this._onUriOpened = onUriOpened;
        this._onToast = onToast;
        this._onShowQr = onShowQr;

        this._items = [];
        this._timeLabels = [];
        this._layout = {};
        this._isLightTheme = false;
        this._renderIdleId = 0;

        this._contextMenu = new ContextMenu(viewParams.overlayLayer);
        this.popups.push(this._contextMenu);

        this._railBox = new St.BoxLayout({ x_expand: true });
        this._scrollView.child = this._railBox;
        this._scrollView.connect('scroll-event', (_actor, event) => this._onScroll(event));

        this._clipboard.connectObject('changed', () => this._invalidate(), this);
        this._settings.connectObject(
            'changed::file-default-paste', () => this._invalidate(),
            'changed::track-source-app', () => this._invalidate(),
            this
        );
    }

    // Lets a normal mouse wheel scroll the horizontal list
    _onScroll(event) {
        if (!this._layout.isHorizontal)
            return Clutter.EVENT_PROPAGATE;

        const adjustment = this._scrollView.hadjustment;
        switch (event.get_scroll_direction()) {
        case Clutter.ScrollDirection.UP:
        case Clutter.ScrollDirection.LEFT:
            adjustment.value -= 130;
            break;
        case Clutter.ScrollDirection.DOWN:
        case Clutter.ScrollDirection.RIGHT:
            adjustment.value += 130;
            break;
        case Clutter.ScrollDirection.SMOOTH: {
            const [dx, dy] = event.get_scroll_delta();
            adjustment.value += (Math.abs(dx) > Math.abs(dy) ? dx : dy) * 48;
            break;
        }
        }
        return Clutter.EVENT_STOP;
    }

    setLightTheme(isLight) {
        this._isLightTheme = isLight;
        this._invalidate();
    }

    // Cards are laid out in lanes: columns of cards when horizontal, rows of cards when vertical
    setLayout(isHorizontal, width, height) {
        let layout;
        if (isHorizontal) {
            const available = height - 124;
            const laneSize = Math.max(1, Math.floor((available + 8) / 215));
            const cardHeight = Math.floor((available - (laneSize - 1) * 8) / laneSize);
            const bodyHeight = cardHeight - 78;
            layout = { isHorizontal, laneSize, cardHeight, bodyHeight, imageWidth: 216, imageHeight: Math.min(160, bodyHeight) };
        } else {
            const laneSize = Math.max(1, Math.floor((width - 20) / 280));
            const cardWidth = Math.floor((width - 30 - (laneSize - 1) * 8) / laneSize);
            layout = { isHorizontal, laneSize, imageWidth: cardWidth - 32, imageHeight: 140 };
        }
        if (JSON.stringify(layout) === JSON.stringify(this._layout))
            return;

        this._layout = layout;
        this._railBox.orientation = isHorizontal ? Clutter.Orientation.HORIZONTAL : Clutter.Orientation.VERTICAL;
        this._railBox.style_class = isHorizontal ? 'board-rail-horizontal' : 'board-rail-vertical';
        this._scrollView.set_policy(
            isHorizontal ? St.PolicyType.AUTOMATIC : St.PolicyType.NEVER,
            isHorizontal ? St.PolicyType.NEVER : St.PolicyType.AUTOMATIC
        );
        this._invalidate();
    }

    _getItems() {
        const query = this._searchQuery.toLowerCase();
        const { matches } = FILTERS.find(f => f.id === this._activeFilter);
        const items = this._clipboard.items
            .filter(item => matches(item) && (!query || getSearchText(item).includes(query)));
        return [...items.filter(i => i.pinned), ...items.filter(i => !i.pinned)];
    }

    _stopRendering() {
        if (this._renderIdleId)
            GLib.Source.remove(this._renderIdleId);
        this._renderIdleId = 0;
    }

    refresh() {
        const hadFocus = this._isItemFocused();
        const requiredCount = this._getRequiredCount();
        this._stopRendering();
        this._contextMenu.close();
        this._isDirty = false;
        this._railBox.destroy_all_children();
        this._buttons = [];
        this._timeLabels = [];

        this._items = this._getItems();
        this._selectedIndex = Math.clamp(this._selectedIndex, 0, Math.max(0, this._items.length - 1));

        if (this._items.length === 0) {
            this._railBox.add_child(this._buildEmptyState());
            if (hadFocus)
                this.focusSearch();
            return;
        }

        this._renderUpTo(Math.max(INITIAL_CARDS, requiredCount));
        this._renderRemaining();
        this._select(this._selectedIndex);
        if (hadFocus)
            this._focusSelected();
    }

    _buildEmptyState() {
        const _ = this._;
        if (this._searchQuery) {
            return buildEmptyState(
                'system-search-symbolic',
                _('No matching clipboard items'),
                _('Try a different search term or filter.')
            );
        }
        const filter = FILTERS.find(f => f.id === this._activeFilter);
        return buildEmptyState(filter.emptyIcon ?? filter.icon, _(filter.emptyTitle), _(filter.emptySubtitle));
    }

    _renderUpTo(count) {
        const { isHorizontal, laneSize } = this._layout;
        while (this._buttons.length < Math.min(count, this._items.length)) {
            const lane = new St.BoxLayout({
                orientation: isHorizontal ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
                style_class: isHorizontal ? 'board-grid-col' : 'board-grid-row',
                x_expand: !isHorizontal,
                y_expand: isHorizontal,
            });
            lane.layout_manager.homogeneous = true;

            const start = this._buttons.length;
            for (const item of this._items.slice(start, start + laneSize)) {
                const card = this._buildCard(item, this._buttons.length);
                this._buttons.push(card);
                lane.add_child(card);
            }
            // Keep the cards of an incomplete last lane the same size as the others
            while (lane.get_n_children() < laneSize)
                lane.add_child(new St.Widget({ x_expand: !isHorizontal, y_expand: isHorizontal }));
            this._railBox.add_child(lane);
        }
    }

    _renderRemaining() {
        if (this._renderIdleId || this._buttons.length === this._items.length)
            return;
        this._renderIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._renderUpTo(this._buttons.length + CARDS_PER_IDLE);
            if (this._buttons.length < this._items.length)
                return GLib.SOURCE_CONTINUE;
            this._renderIdleId = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _buildCard(item, index) {
        const { isHorizontal, cardHeight, bodyHeight } = this._layout;

        const card = new St.Button({
            style_class: 'board-card',
            can_focus: true,
            x_expand: !isHorizontal,
            y_expand: isHorizontal,
            clip_to_allocation: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
        });
        setStyleClass(card, 'board-card-horizontal', isHorizontal);
        setStyleClass(card, 'board-card-pinned', item.pinned);

        const inner = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-card-inner',
            x_expand: true,
            y_expand: true,
        });
        const { badge, badgeClass = '', body, footer, fillsCard = false } = buildCardContent(item, {
            gettext: this._,
            layout: this._layout,
            isLightTheme: this._isLightTheme,
            showSourceApp: this._settings.get_boolean('track-source-app'),
            pastesPath: this._pastesFilesAsPath(),
            storage: this._storage,
            tooltips: this._tooltips,
            onCopyText: text => this._copyTextAndActivate(text),
            onCopyFile: options => this._copyAndActivate(item, options),
        });
        inner.add_child(this._buildHeader(item, index, new St.Label({
            text: badge,
            style_class: `board-type-badge ${badgeClass}`,
            y_align: Clutter.ActorAlign.CENTER,
        })));

        body.y_expand = fillsCard || !isHorizontal;
        body.y_align = fillsCard ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER;
        if (isHorizontal) {
            card.height = cardHeight;
            inner.add_child(new St.Bin({
                x_expand: true,
                y_expand: true,
                clip_to_allocation: true,
                height: bodyHeight,
                child: body,
            }));
        } else {
            inner.add_child(body);
        }

        const footerBox = new St.BoxLayout({ style_class: 'board-card-footer', x_expand: true });
        for (const actor of footer)
            footerBox.add_child(actor);
        inner.add_child(footerBox);
        card.child = inner;

        card.connect('key-focus-in', () => {
            this._select(index);
            this._scrollToCard(card);
        });
        card.connect('clicked', (_card, button) => {
            this._select(index);
            const [x, y, modifiers] = global.get_pointer();
            if (button === Clutter.BUTTON_SECONDARY)
                this._openContextMenu(item, x, y);
            else
                this._activateItem(item, (modifiers & Clutter.ModifierType.SHIFT_MASK) !== 0);
        });
        // Menu key or Shift+F10
        card.connect('popup-menu', () => {
            const [x, y] = card.get_transformed_position();
            const [width, height] = card.get_transformed_size();
            this._openContextMenu(item, x + width / 2, y + height / 2);
        });
        return card;
    }

    _buildHeader(item, index, badge) {
        const _ = this._;
        const header = new St.BoxLayout({ style_class: 'board-card-header', x_expand: true });
        header.add_child(badge);

        // Number for pasting with Ctrl+1 to Ctrl+9
        if (index < 9) {
            header.add_child(new St.Label({
                text: `${index + 1}`,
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

        const actions = new St.BoxLayout({ style_class: 'board-card-actions' });
        const addAction = (iconName, tooltip, styleClass, onClicked) => {
            const button = new St.Button({
                style_class: `board-card-action-btn ${styleClass}`,
                child: new St.Icon({ icon_name: iconName, icon_size: 13 }),
                accessible_name: tooltip,
            });
            button.connect('clicked', onClicked);
            this._tooltips.attach(button, () => tooltip);
            actions.add_child(button);
        };

        const openAction = this._getOpenAction(item);
        if (openAction)
            addAction(openAction.icon, openAction.label, '', openAction.onActivate);
        addAction(
            'view-pin-symbolic',
            item.pinned ? _('Unpin') : _('Pin'),
            item.pinned ? 'board-card-action-pinned' : 'board-card-action-unpinned',
            () => this._togglePin(item)
        );
        addAction('user-trash-symbolic', _('Delete'), 'board-card-action-delete', () => this._clipboard.deleteItem(item));
        header.add_child(actions);
        return header;
    }

    _select(index) {
        this._selectedIndex = index;
        this._buttons.forEach((card, i) => setStyleClass(card, 'board-card-selected', i === index));
    }

    _scrollToCard(card) {
        const { x1, x2, y1, y2 } = card.get_parent().get_allocation_box();
        const { isHorizontal } = this._layout;
        const [start, end] = isHorizontal ? [x1, x2] : [y1, y2];
        const adjustment = isHorizontal ? this._scrollView.hadjustment : this._scrollView.vadjustment;
        if (start < adjustment.value)
            adjustment.value = start - 12;
        else if (end > adjustment.value + adjustment.page_size)
            adjustment.value = end - adjustment.page_size + 12;
    }

    _pastesFilesAsPath() {
        return this._settings.get_string('file-default-paste') === 'path';
    }

    _togglePin(item) {
        this._clipboard.togglePin(item);
        this._onToast(item.pinned ? this._('Pinned') : this._('Unpinned'));
    }

    _getOpenAction({ text, subtype }) {
        const _ = this._;
        const create = (icon, label, uri, errorMessage) => ({
            icon,
            label,
            onActivate: () => {
                try {
                    Gio.AppInfo.launch_default_for_uri(uri, null);
                    this._onUriOpened();
                } catch (e) {
                    console.warn(`[Motherboard] Failed to open URI: ${e.message}`);
                    this._onToast(errorMessage);
                }
            },
        });
        switch (subtype) {
        case 'link':
            return create('web-browser-symbolic', _('Open in browser'), text.trim(), _('Could not open link'));
        case 'email':
            return create('mail-send-symbolic', _('Compose email'), parseEmail(text).uri, _('Could not open mail app'));
        case 'phone':
            return create('call-start-symbolic', _('Call number'), parsePhoneNumber(text).uri, _('Could not open phone app'));
        }
        return null;
    }

    _activateItem(item, useAlternate = false) {
        const openAction = this._getOpenAction(item);
        if (item.type === 'file')
            this._copyAndActivate(item, { asPath: this._pastesFilesAsPath() !== useAlternate });
        else if (useAlternate && openAction)
            openAction.onActivate();
        else if (useAlternate)
            this._copyAndActivate(item, { textTransform: this._settings.get_string('text-alternate-action') });
        else
            this._copyAndActivate(item);
    }

    _activateSelected(useAlternate) {
        this._activateItem(this._items[this._selectedIndex], useAlternate);
    }

    async _copyAndActivate(item, options) {
        if (await this._clipboard.copyItem(item, options))
            this._onItemActivated();
    }

    _copyTextAndActivate(text) {
        this._clipboard.copyText(text);
        this._onItemActivated();
    }

    _getCopyActions(item) {
        const _ = this._;
        const autoPaste = this._settings.get_boolean('auto-paste');

        if (item.type === 'file') {
            const asPath = {
                icon: 'text-x-generic-symbolic',
                label: _('Paste as Path'),
                onActivate: () => this._copyAndActivate(item, { asPath: true }),
            };
            const asFile = {
                icon: 'document-send-symbolic',
                label: _('Paste as File'),
                onActivate: () => this._copyAndActivate(item),
            };
            const [first, second] = this._pastesFilesAsPath() ? [asPath, asFile] : [asFile, asPath];
            return [{ ...first, shortcut: 'Enter' }, { ...second, shortcut: 'Shift+Enter' }];
        }

        const actions = [{
            icon: autoPaste ? 'edit-paste-symbolic' : 'edit-copy-symbolic',
            label: autoPaste ? _('Paste') : _('Copy'),
            shortcut: 'Enter',
            onActivate: () => this._copyAndActivate(item),
        }];
        const openAction = this._getOpenAction(item);
        if (openAction)
            actions.push({ ...openAction, shortcut: 'Shift+Enter' });

        if (item.subtype === 'phone') {
            const { display, digits } = parsePhoneNumber(item.text);
            if (display !== digits) {
                actions.push({
                    icon: 'edit-copy-symbolic',
                    label: _('Copy Digits'),
                    onActivate: () => this._copyTextAndActivate(digits),
                });
            }
        } else if (item.subtype === 'color') {
            const color = parseCssColor(item.text);
            for (const format of COLOR_FORMATS) {
                actions.push({
                    icon: 'color-select-symbolic',
                    label: `${_('Copy')} ${format.toUpperCase()}`,
                    onActivate: () => this._copyTextAndActivate(formatColorAs(color, format)),
                });
            }
        } else if (item.type === 'text' && !openAction && item.subtype !== 'emoji') {
            const plain = {
                icon: 'format-text-plaintext-symbolic',
                label: autoPaste ? _('Paste Without Formatting') : _('Copy Without Formatting'),
                onActivate: () => this._copyAndActivate(item, { textTransform: 'plain' }),
            };
            const trimmed = {
                icon: 'edit-clear-symbolic',
                label: autoPaste ? _('Paste Trimmed') : _('Copy Trimmed'),
                onActivate: () => this._copyAndActivate(item, { textTransform: 'trim' }),
            };
            const [first, second] = this._settings.get_string('text-alternate-action') === 'trim'
                ? [trimmed, plain]
                : [plain, trimmed];
            actions.push({ ...first, shortcut: 'Shift+Enter' }, second);
        }
        return actions;
    }

    _openContextMenu(item, x, y) {
        const _ = this._;
        this._tooltips.hide();

        const copyActions = this._getCopyActions(item);
        if (item.type === 'text' && item.subtype !== 'svg') {
            const text = this._getOpenAction(item) ? item.text.trim() : item.text;
            if (canEncodeQr(text)) {
                copyActions.push({
                    icon: 'board-qr-symbolic.svg',
                    label: _('Show QR Code'),
                    onActivate: () => this._onShowQr(text, () => this._focusSelected()),
                });
            }
        }

        this._contextMenu.open(x, y, [copyActions, [
            {
                icon: 'view-pin-symbolic',
                label: item.pinned ? _('Unpin') : _('Pin'),
                shortcut: 'Ctrl+P',
                onActivate: () => this._togglePin(item),
            },
            {
                icon: 'user-trash-symbolic',
                label: _('Delete'),
                shortcut: 'Del',
                danger: true,
                onActivate: () => this._clipboard.deleteItem(item),
            },
        ]], () => this._focusSelected());
    }

    handleKeyPress(symbol, state) {
        // Ctrl+1 to Ctrl+9 work wherever the focus is
        if (state & Clutter.ModifierType.CONTROL_MASK) {
            const item = this._items[getDigit(symbol) - 1];
            if (item) {
                this._activateItem(item, (state & Clutter.ModifierType.SHIFT_MASK) !== 0);
                return true;
            }
        }
        return super.handleKeyPress(symbol, state);
    }

    _focusCard(index) {
        this._renderUpTo(index + 1);
        this._buttons[index].grab_key_focus();
    }

    _handleItemKeyPress(symbol, state) {
        const { isHorizontal, laneSize } = this._layout;
        const [prevKey, nextKey, prevLaneKey, nextLaneKey] = isHorizontal
            ? [Clutter.KEY_Up, Clutter.KEY_Down, Clutter.KEY_Left, Clutter.KEY_Right]
            : [Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Up, Clutter.KEY_Down];
        const index = this._selectedIndex;
        const last = this._items.length - 1;

        const isInTopRow = isHorizontal ? index % laneSize === 0 : index < laneSize;
        if (symbol === Clutter.KEY_Up && isInTopRow) {
            this.focusSearch();
            return true;
        }

        switch (symbol) {
        case prevLaneKey:
            this._focusCard(Math.max(0, index - laneSize));
            return true;
        case nextLaneKey:
            this._focusCard(Math.min(last, index + laneSize));
            return true;
        case prevKey:
            if (laneSize > 1)
                this._focusCard(Math.max(0, index - 1));
            return true;
        case nextKey:
            if (laneSize > 1)
                this._focusCard(Math.min(last, index + 1));
            return true;
        case Clutter.KEY_Home:
            this._focusCard(0);
            return true;
        case Clutter.KEY_End:
            this._focusCard(last);
            return true;
        case Clutter.KEY_Delete:
        case Clutter.KEY_BackSpace:
            this._clipboard.deleteItem(this._items[index]);
            return true;
        case Clutter.KEY_p:
        case Clutter.KEY_P:
            if (!(state & Clutter.ModifierType.CONTROL_MASK))
                return false;
            this._togglePin(this._items[index]);
            return true;
        }
        return false;
    }

    resetState() {
        super.resetState();
        this._select(0);
    }

    onShown() {
        if (!this._isDirty) {
            for (const [label, timestamp] of this._timeLabels)
                label.text = formatRelativeTime(timestamp, this._);
        }
        super.onShown();
        this._renderRemaining();
    }

    onHidden() {
        super.onHidden();
        this._stopRendering();
    }

    destroy() {
        this._stopRendering();
        this._clipboard.disconnectObject(this);
        this._settings.disconnectObject(this);
        clearThumbnailCache();
        super.destroy();
    }
}
