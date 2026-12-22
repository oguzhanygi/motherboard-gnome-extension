import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { BoardDropdown } from './dropdown.js';
import {
    attachSearchActivate,
    attachSearchClearIcon,
    buildEmptyState,
    handleDropdownTriggerKey,
    isReturnKey,
    scrollActorIntoViewVertically,
} from './viewUtils.js';

const INITIAL_SYNC_ROWS = 10;
const IDLE_CHUNK_ROWS = 6;

export class CatalogPickerView {
    constructor({
        clipboardManager,
        history,
        overlayLayer,
        tooltipManager,
        gettext,
        onItemActivated,
        categories,
        getAll,
        getByCategory,
        search,
        valueKey,
        cellWidth,
        minCols,
        homogeneousRows = false,
        ellipsizeLabel = false,
        btnStyleClass,
        labelStyleClass,
        skinToneSettings = null,
        skinTones = null,
        applySkinTone = null,
        ensureLoaded = null,
        isLoaded = () => true,
        onDestroy = null,
        strings,
    }) {
        this._clipboard = clipboardManager;
        this._history = history;
        this._overlayLayer = overlayLayer;
        this._tooltips = tooltipManager;
        this._ = gettext;
        this._onItemActivated = onItemActivated;

        this._categories = categories;
        this._getAll = getAll;
        this._getByCategory = getByCategory;
        this._search = search;
        this._valueKey = valueKey;
        this._cellWidth = cellWidth;
        this._minCols = minCols;
        this._homogeneousRows = homogeneousRows;
        this._ellipsizeLabel = ellipsizeLabel;
        this._btnStyleClass = btnStyleClass;
        this._labelStyleClass = labelStyleClass;
        this._skinToneSettings = skinToneSettings;
        this._skinTones = skinTones;
        this._applySkinTone = applySkinTone;
        this._ensureLoaded = ensureLoaded;
        this._isLoaded = isLoaded;
        this._onDestroy = onDestroy;
        this._loadGeneration = 0;
        this._skinToneButtons = [];
        this._skinToneSignalId = 0;
        this._strings = strings;

        this._contentWidth = 960;
        this._cols = minCols;
        this._activeCategory = 'all';
        this._searchQuery = '';
        this._itemButtons = [];
        this._currentItems = [];
        this._focusedIndex = 0;
        this._dirty = true;
        this._renderIdleId = 0;

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-view-root',
            x_expand: true,
            y_expand: true,
        });

        this._buildHeader();
        this._buildGrid();
        this._buildStatusBar();

        this._unsubHistory = this._history.onChanged(() => {
            if (this._activeCategory === 'recent' && !this._searchQuery) {
                this._dirty = true;
                if (this.actor.visible)
                    this.refresh();
            }
        });

        if (this._skinToneSettings) {
            this._skinToneSignalId = this._skinToneSettings.connect('changed::emoji-skin-tone', () => {
                this._syncSkinToneButtons();
                this._dirty = true;
                if (this.actor.visible)
                    this.refresh();
            });
        }
    }

    _buildHeader() {
        const _ = this._;

        this._topControls = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-top-row',
            x_expand: true,
        });

        this.searchEntry = new St.Entry({
            style_class: 'board-search-entry',
            hint_text: _(this._strings.searchHint),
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
            this._searchQuery = this.searchEntry.get_text().trim();
            this._focusedIndex = 0;
            this._dirty = true;
            this.refresh();
        });

        this._detachSearchActivate = attachSearchActivate(this.searchEntry, () => {
            if (this._currentItems.length === 0)
                return;
            const idx = Math.min(this._focusedIndex, this._currentItems.length - 1);
            const isRecentView = !this._searchQuery && this._activeCategory === 'recent';
            this._activateItem(this._currentItems[idx] || this._currentItems[0], isRecentView);
        });

        this._topControls.add_child(this.searchEntry);

        this._categoryDropdown = new BoardDropdown({
            overlayLayer: this._overlayLayer,
            tooltipManager: this._tooltips,
            tooltipText: _(this._strings.categoryTooltip),
            items: this._categories.map(c => ({
                id: c.id,
                iconName: c.iconName,
                gicon: c.gicon,
                label: _(c.labelKey),
            })),
            selectedId: this._activeCategory,
            onSelect: id => {
                if (this._activeCategory === id && !this._searchQuery)
                    return;
                this._activeCategory = id;
                this._focusedIndex = 0;
                if (this._searchQuery) {
                    this.searchEntry.set_text('');
                    this._searchQuery = '';
                }
                this._dirty = true;
                this.refresh();
            },
        });

        this._topControls.add_child(this._categoryDropdown.button);
        this.actor.add_child(this._topControls);
    }

    _buildGrid() {
        this._scrollView = new St.ScrollView({
            style_class: 'board-scrollview',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: false,
            enable_mouse_scrolling: true,
            clip_to_allocation: true,
            x_expand: true,
            y_expand: true,
        });

        this._gridBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-picker-grid',
            x_expand: true,
        });

        this._scrollView.set_child(this._gridBox);
        this.actor.add_child(this._scrollView);
    }

    _buildStatusBar() {
        const _ = this._;
        this._statusBar = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });

        this._statusLabel = new St.Label({
            text: _(this._strings.clickHint),
            style_class: 'board-picker-status',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._statusBar.add_child(this._statusLabel);

        if (this._skinToneSettings && this._skinTones) {
            const toneBox = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'board-skin-tone-bar',
                y_align: Clutter.ActorAlign.CENTER,
            });

            for (const tone of this._skinTones) {
                const dot = new St.Widget({
                    style_class: 'board-skin-tone-swatch',
                    style: `background-color: ${tone.color};`,
                });
                const btn = new St.Button({
                    style_class: 'board-skin-tone-btn',
                    can_focus: true,
                    accessible_name: _(tone.labelKey),
                    child: dot,
                });
                btn.connect('clicked', () => {
                    this._skinToneSettings.set_string('emoji-skin-tone', tone.id);
                });
                if (this._tooltips)
                    this._tooltips.attach(btn, `${_('Skin tone')}: ${_(tone.labelKey)}`);
                this._skinToneButtons.push({ id: tone.id, btn });
                toneBox.add_child(btn);
            }

            this._syncSkinToneButtons();
            this._statusBar.add_child(toneBox);
        }

        this.actor.add_child(this._statusBar);
    }

    _syncSkinToneButtons() {
        if (!this._skinToneSettings)
            return;
        const activeTone = this._skinToneSettings.get_string('emoji-skin-tone');
        for (const { id, btn } of this._skinToneButtons) {
            if (id === activeTone)
                btn.add_style_class_name('board-skin-tone-btn-active');
            else
                btn.remove_style_class_name('board-skin-tone-btn-active');
        }
    }

    _formatEntryValue(entry, isRecentView) {
        const raw = entry[this._valueKey];
        if (!isRecentView && this._applySkinTone && this._skinToneSettings) {
            const tone = this._skinToneSettings.get_string('emoji-skin-tone');
            return this._applySkinTone(raw, tone);
        }
        return raw;
    }

    setLayout(_isHorizontal, contentWidth) {
        if (contentWidth > 0)
            this._contentWidth = contentWidth;

        const nextCols = this._computeColumns();
        if (nextCols !== this._cols) {
            this._cols = nextCols;
            this._dirty = true;
            if (this.actor.visible)
                this.refresh();
        }
    }

    _computeColumns() {
        const availWidth = Math.max(220, this._contentWidth - 30);
        return Math.max(this._minCols, Math.floor((availWidth + 4) / this._cellWidth));
    }

    _getActiveCategoryLabel() {
        const cat = this._categories.find(c => c.id === this._activeCategory);
        return cat ? this._(cat.labelKey) : '';
    }

    _cancelPendingRender() {
        if (this._renderIdleId) {
            GLib.Source.remove(this._renderIdleId);
            this._renderIdleId = 0;
        }
    }

    _appendRow(items, startIdx, cols, isRecentView) {
        const _ = this._;
        const valKey = this._valueKey;
        const row = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-picker-row',
            x_expand: true,
        });
        if (this._homogeneousRows)
            row.layout_manager.homogeneous = true;

        const end = Math.min(items.length, startIdx + cols);
        for (let idx = startIdx; idx < end; idx++) {
            const entry = items[idx];
            const val = this._formatEntryValue(entry, isRecentView);

            const label = new St.Label({
                text: val,
                style_class: this._labelStyleClass,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (this._ellipsizeLabel)
                label.clutter_text.ellipsize = Pango.EllipsizeMode.END;

            const btn = new St.Button({
                style_class: this._btnStyleClass,
                can_focus: true,
                x_expand: this._homogeneousRows,
                button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
                accessible_name: entry.name || val,
                child: label,
            });

            const updateHint = () => {
                const hint = isRecentView
                    ? `${val}  ·  ${entry.name}  ·  ${_('Right-click to remove')}`
                    : `${val}  ·  ${entry.name}`;
                this._statusLabel.set_text(hint);
            };

            btn.connect('enter-event', updateHint);
            btn.connect('key-focus-in', () => {
                this._focusedIndex = idx;
                updateHint();
                this._scrollRowIntoView(row);
            });

            btn.connect('clicked', (_b, clickedButton) => {
                if (isRecentView && clickedButton === Clutter.BUTTON_SECONDARY) {
                    this._history.deleteValue(entry[valKey]);
                    return;
                }
                this._activateItem(entry, isRecentView);
            });

            this._itemButtons.push(btn);
            row.add_child(btn);
        }

        if (this._homogeneousRows) {
            for (let pad = end - startIdx; pad < cols; pad++)
                row.add_child(new St.Widget({ x_expand: true }));
        }

        this._gridBox.add_child(row);
    }

    refresh() {
        const _ = this._;
        this._cancelPendingRender();
        this._dirty = false;

        const wasFocused = this.isItemFocused(global.stage.get_key_focus());

        this._gridBox.destroy_all_children();
        this._itemButtons = [];

        if (!this._isLoaded()) {
            this._currentItems = [];
            this._focusedIndex = 0;
            this._gridBox.add_child(buildEmptyState({
                iconName: 'emoji-recent-symbolic',
                title: _('Loading…'),
            }));
            this._statusLabel.set_text('');
            return;
        }

        const isRecentView = !this._searchQuery && this._activeCategory === 'recent';
        let items = [];
        if (this._searchQuery)
            items = this._search(this._searchQuery);
        else if (this._activeCategory === 'all')
            items = this._getAll();
        else if (isRecentView)
            items = this._history.items;
        else
            items = this._getByCategory(this._activeCategory);

        this._currentItems = items;

        if (items.length === 0) {
            this._focusedIndex = 0;
            this._gridBox.add_child(buildEmptyState({
                iconName: this._searchQuery ? 'system-search-symbolic' : 'emoji-recent-symbolic',
                title: isRecentView ? _(this._strings.emptyRecentTitle) : _(this._strings.emptySearchTitle),
                subtitle: isRecentView
                    ? _(this._strings.emptyRecentSubtitle)
                    : _('Try another keyword.'),
            }));
            this._statusLabel.set_text(
                this._searchQuery
                    ? _('%d results across all categories').replace('%d', '0')
                    : this._getActiveCategoryLabel()
            );
            return;
        }

        this._cols = this._computeColumns();
        if (this._focusedIndex >= items.length)
            this._focusedIndex = items.length - 1;

        const syncLimit = Math.min(items.length, INITIAL_SYNC_ROWS * this._cols);
        let cursor = 0;
        while (cursor < syncLimit) {
            this._appendRow(items, cursor, this._cols, isRecentView);
            cursor += this._cols;
        }

        if (cursor < items.length) {
            const cols = this._cols;
            if (this._renderIdleId) {
                GLib.Source.remove(this._renderIdleId);
                this._renderIdleId = 0;
            }
            this._renderIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (!this.actor.visible) {
                    this._renderIdleId = 0;
                    this._dirty = true;
                    return GLib.SOURCE_REMOVE;
                }
                const batchEnd = Math.min(items.length, cursor + IDLE_CHUNK_ROWS * cols);
                while (cursor < batchEnd) {
                    this._appendRow(items, cursor, cols, isRecentView);
                    cursor += cols;
                }
                if (cursor >= items.length) {
                    this._renderIdleId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            });
        }

        if (this._searchQuery) {
            this._statusLabel.set_text(
                _('%d results across all categories').replace('%d', String(items.length))
            );
        } else {
            this._statusLabel.set_text(
                isRecentView
                    ? `${this._getActiveCategoryLabel()}  ·  ${_(this._strings.recentHint)}`
                    : `${this._getActiveCategoryLabel()}  ·  ${_(this._strings.clickHint)}`
            );
        }

        if (wasFocused && this._itemButtons[this._focusedIndex])
            this._itemButtons[this._focusedIndex].grab_key_focus();
    }

    _scrollRowIntoView(row) {
        scrollActorIntoViewVertically(this._scrollView, row, 8);
    }

    _activateItem(entry, isRecentView = false) {
        const val = this._formatEntryValue(entry, isRecentView);
        this._history.record({ ...entry, [this._valueKey]: val });
        const ok = this._clipboard.copyRawText(val);
        if (ok && this._onItemActivated)
            this._onItemActivated();
    }

    handleDropdownKeyPress(symbol) {
        if (this._categoryDropdown.isOpen)
            return this._categoryDropdown.handleKeyPress(symbol);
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
        return actor === this._categoryDropdown.button;
    }

    focusSubTabs() {
        this._categoryDropdown.button.grab_key_focus();
    }

    hasItems() {
        return this._itemButtons.length > 0;
    }

    isItemFocused(actor) {
        return this._itemButtons.includes(actor);
    }

    focusItems() {
        if (this._itemButtons.length > 0) {
            const idx = Math.min(this._focusedIndex, this._itemButtons.length - 1);
            this._itemButtons[idx].grab_key_focus();
        }
    }

    handleKeyPress(symbol) {
        const focused = global.stage.get_key_focus();

        if (focused === this._categoryDropdown.button)
            return handleDropdownTriggerKey(symbol, this._categoryDropdown, () => this.focusSearch());

        if (this.isSearchFocused(focused)) {
            if (symbol === Clutter.KEY_Down) {
                if (this._itemButtons.length > 0)
                    this.focusItems();
                else
                    this.focusSubTabs();
                return true;
            }
            return false;
        }

        const idx = this._itemButtons.indexOf(focused);
        if (idx !== -1) {
            if (symbol === Clutter.KEY_Right) {
                this._itemButtons[Math.min(this._itemButtons.length - 1, idx + 1)].grab_key_focus();
                return true;
            }
            if (symbol === Clutter.KEY_Left) {
                this._itemButtons[Math.max(0, idx - 1)].grab_key_focus();
                return true;
            }
            if (symbol === Clutter.KEY_Down) {
                this._itemButtons[Math.min(this._itemButtons.length - 1, idx + this._cols)].grab_key_focus();
                return true;
            }
            if (symbol === Clutter.KEY_Up) {
                if (idx < this._cols)
                    this.focusSearch();
                else
                    this._itemButtons[idx - this._cols].grab_key_focus();
                return true;
            }
            if (isReturnKey(symbol) || symbol === Clutter.KEY_space) {
                const entry = this._currentItems[idx];
                if (entry) {
                    const isRecentView = !this._searchQuery && this._activeCategory === 'recent';
                    this._activateItem(entry, isRecentView);
                    return true;
                }
            }
            if ((symbol === Clutter.KEY_Delete || symbol === Clutter.KEY_BackSpace) &&
                !this._searchQuery && this._activeCategory === 'recent') {
                const entry = this._currentItems[idx];
                if (entry) {
                    this._history.deleteValue(entry[this._valueKey]);
                    return true;
                }
            }
        }

        return false;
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
        if (this._activeCategory !== 'all') {
            this._activeCategory = 'all';
            this._categoryDropdown.setSelectedId('all');
            changed = true;
        }
        this._focusedIndex = 0;
        if (this._scrollView.vadjustment)
            this._scrollView.vadjustment.value = 0;
        if (changed)
            this._dirty = true;
    }

    onShown() {
        if (!this._isLoaded() && this._ensureLoaded) {
            this.refresh();
            const gen = ++this._loadGeneration;
            this._ensureLoaded().then(() => {
                if (gen !== this._loadGeneration)
                    return;
                this._dirty = true;
                if (this.actor.visible)
                    this.refresh();
            });
            return;
        }
        if (this._dirty)
            this.refresh();
    }

    closePopups() {
        this._categoryDropdown.close(false);
    }

    onHidden() {
        if (this._renderIdleId)
            this._dirty = true;
        this._cancelPendingRender();
        this.closePopups();
    }

    destroy() {
        this._loadGeneration++;
        this._cancelPendingRender();
        if (this._unsubHistory) {
            this._unsubHistory();
            this._unsubHistory = null;
        }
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
        if (this._skinToneSignalId && this._skinToneSettings) {
            this._skinToneSettings.disconnect(this._skinToneSignalId);
            this._skinToneSignalId = 0;
        }
        this._skinToneButtons = [];
        this._categoryDropdown.destroy();
        this._itemButtons = [];
        if (this._onDestroy) {
            this._onDestroy();
            this._onDestroy = null;
        }
        this.actor.destroy();
    }
}
