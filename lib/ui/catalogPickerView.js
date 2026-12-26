import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { applySkinTone, EMOJI_SKIN_TONES } from '../emojiData.js';
import { BoardView, buildEmptyState } from './boardView.js';
import { ContextMenu } from './popups.js';
import { setStyleClass } from './viewUtils.js';

const INITIAL_ROWS = 10;
const ROWS_PER_IDLE = 6;

export class CatalogPickerView extends BoardView {
    constructor({
        clipboard,
        history,
        pins,
        catalog,
        onItemActivated,
        onToast,
        cellWidth,
        minCols,
        isWide = false, // cells share the row width and ellipsize their text
        buttonStyleClass,
        labelStyleClass,
        skinToneSettings = null, // set for emojis only
        strings,
        ...viewParams
    }) {
        super(viewParams);
        this._clipboard = clipboard;
        this._history = history;
        this._pins = pins;
        this._catalog = catalog;
        this._onItemActivated = onItemActivated;
        this._onToast = onToast;
        this._filters = viewParams.filters;
        this._cellWidth = cellWidth;
        this._minCols = minCols;
        this._isWide = isWide;
        this._buttonStyleClass = buttonStyleClass;
        this._labelStyleClass = labelStyleClass;
        this._skinToneSettings = skinToneSettings;
        this._strings = strings;

        this._cols = minCols;
        this._items = [];
        this._renderIdleId = 0;

        this._contextMenu = new ContextMenu(viewParams.overlayLayer);
        this.popups.push(this._contextMenu);

        this._gridBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-picker-grid',
            x_expand: true,
        });
        this._scrollView.child = this._gridBox;

        const statusBar = new St.BoxLayout({ x_expand: true });
        this._statusLabel = new St.Label({
            style_class: 'board-picker-status',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        statusBar.add_child(this._statusLabel);
        if (this._skinToneSettings)
            statusBar.add_child(this._buildSkinToneBar());
        this.actor.add_child(statusBar);

        this._history.connectObject('changed', () => {
            if (this._isRecentView)
                this._invalidate();
        }, this);
        this._pins.connectObject('changed', () => this._invalidate(), this);
    }

    get _isPinnedView() {
        return this._activeFilter === 'pinned' && !this._searchQuery;
    }

    get _isRecentView() {
        return this._activeFilter === 'recent' && !this._searchQuery;
    }

    _buildSkinToneBar() {
        const _ = this._;
        const bar = new St.BoxLayout({
            style_class: 'board-skin-tone-bar',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const buttons = EMOJI_SKIN_TONES.map(({ id, color, labelKey }) => {
            const button = new St.Button({
                style_class: 'board-skin-tone-btn',
                can_focus: true,
                accessible_name: _(labelKey),
                child: new St.Widget({
                    style_class: 'board-skin-tone-swatch',
                    style: `background-color: ${color};`,
                }),
            });
            button.connect('clicked', () => this._skinToneSettings.set_string('emoji-skin-tone', id));
            this._tooltips.attach(button, () => `${_('Skin tone')}: ${_(labelKey)}`);
            bar.add_child(button);
            return button;
        });

        const syncButtons = () => {
            const tone = this._skinToneSettings.get_string('emoji-skin-tone');
            buttons.forEach((button, i) => {
                setStyleClass(button, 'board-skin-tone-btn-active', EMOJI_SKIN_TONES[i].id === tone);
            });
        };
        syncButtons();
        this._skinToneSettings.connectObject('changed::emoji-skin-tone', () => {
            syncButtons();
            this._invalidate();
        }, this);
        return bar;
    }

    // Searching covers all categories, so picking a category ends the search
    _onFilterSelected() {
        this._searchQuery = '';
        this._searchEntry.text = '';
    }

    setLayout(_isHorizontal, width) {
        const cols = Math.max(this._minCols, Math.floor((width - 26) / this._cellWidth));
        if (cols === this._cols)
            return;
        this._cols = cols;
        this._invalidate();
    }

    _stopRendering() {
        if (this._renderIdleId)
            GLib.Source.remove(this._renderIdleId);
        this._renderIdleId = 0;
    }

    _getItems() {
        // Recent and pinned emojis are stored with their skin tone
        if (this._isRecentView)
            return this._history.items;
        if (this._isPinnedView)
            return this._pins.items;

        let entries = this._searchQuery
            ? this._catalog.search(this._searchQuery)
            : this._catalog.getEntries(this._activeFilter);
        const tone = this._skinToneSettings?.get_string('emoji-skin-tone');
        if (tone)
            entries = entries.map(({ value, name }) => ({ value: applySkinTone(value, tone), name }));
        return this._pins.sortFirst(entries);
    }

    refresh() {
        const _ = this._;
        const hadFocus = this._isItemFocused();
        const requiredCount = this._getRequiredCount();
        this._stopRendering();
        this._contextMenu.close();
        this._isDirty = false;
        this._gridBox.destroy_all_children();
        this._buttons = [];

        if (!this._catalog.isLoaded) {
            this._gridBox.add_child(buildEmptyState('emoji-recent-symbolic', _('Loading…')));
            return;
        }

        this._items = this._getItems();
        this._selectedIndex = Math.clamp(this._selectedIndex, 0, Math.max(0, this._items.length - 1));
        this._syncStatus();

        if (this._items.length === 0) {
            if (hadFocus)
                this.focusSearch();
            this._gridBox.add_child(this._buildEmptyState());
            return;
        }

        this._appendRows(Math.max(INITIAL_ROWS, Math.ceil(requiredCount / this._cols)));
        this._renderRemaining();
        if (hadFocus)
            this._focusSelected();
    }

    _buildEmptyState() {
        const _ = this._;
        if (this._isRecentView)
            return buildEmptyState('emoji-recent-symbolic', this._strings.emptyRecentTitle, this._strings.emptyRecentSubtitle);
        if (this._isPinnedView)
            return buildEmptyState('view-pin-symbolic', _('No pinned items'), _('Pin important items to keep them here.'));
        return buildEmptyState('system-search-symbolic', this._strings.emptySearchTitle, _('Try another keyword.'));
    }

    _syncStatus() {
        const _ = this._;
        if (this._searchQuery) {
            this._statusLabel.text = _('%d results across all categories').replace('%d', this._items.length);
            return;
        }
        const category = this._filters.find(f => f.id === this._activeFilter).label;
        this._statusLabel.text = this._items.length > 0 ? `${category}  ·  ${this._strings.clickHint}` : category;
    }

    _renderRemaining() {
        if (this._renderIdleId || this._buttons.length === this._items.length)
            return;
        this._renderIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._appendRows(ROWS_PER_IDLE);
            if (this._buttons.length < this._items.length)
                return GLib.SOURCE_CONTINUE;
            this._renderIdleId = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _appendRows(count) {
        for (let i = 0; i < count && this._buttons.length < this._items.length; i++) {
            const row = new St.BoxLayout({ style_class: 'board-picker-row', x_expand: true });
            row.layout_manager.homogeneous = this._isWide;

            const start = this._buttons.length;
            for (const item of this._items.slice(start, start + this._cols))
                row.add_child(this._buildButton(item, row));
            // Keep the cells of an incomplete last row aligned with those above
            while (this._isWide && row.get_n_children() < this._cols)
                row.add_child(new St.Widget({ x_expand: true }));
            this._gridBox.add_child(row);
        }
    }

    _buildButton(item, row) {
        const index = this._buttons.length;

        const label = new St.Label({
            text: item.value,
            style_class: this._labelStyleClass,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (this._isWide)
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        const button = new St.Button({
            style_class: this._buttonStyleClass,
            can_focus: true,
            x_expand: this._isWide,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
            accessible_name: item.name,
            child: label,
        });
        setStyleClass(button, 'board-picker-btn-pinned', this._pins.has(item.value));

        const showName = () => {
            this._statusLabel.text = `${item.value}  ·  ${item.name}`;
        };
        button.connect('enter-event', showName);
        button.connect('key-focus-in', () => {
            this._selectedIndex = index;
            showName();
            this._scrollToRow(row);
        });
        button.connect('clicked', (_button, mouseButton) => {
            this._selectedIndex = index;
            if (mouseButton === Clutter.BUTTON_SECONDARY) {
                const [x, y] = global.get_pointer();
                this._openContextMenu(item, x, y);
            } else {
                this._activateItem(item);
            }
        });
        // Menu key or Shift+F10
        button.connect('popup-menu', () => {
            const [x, y] = button.get_transformed_position();
            const [width, height] = button.get_transformed_size();
            this._openContextMenu(item, x + width / 2, y + height / 2);
        });

        this._buttons.push(button);
        return button;
    }

    _openContextMenu(item, x, y) {
        const _ = this._;
        this._tooltips.hide();

        const sections = [[{
            icon: 'view-pin-symbolic',
            label: this._pins.has(item.value) ? _('Unpin') : _('Pin'),
            shortcut: 'Ctrl+P',
            onActivate: () => this._togglePin(item),
        }]];
        if (this._isRecentView) {
            sections.push([{
                icon: 'user-trash-symbolic',
                label: _('Remove item from Recent'),
                shortcut: 'Del',
                danger: true,
                onActivate: () => this._history.remove(item.value),
            }]);
        }
        this._contextMenu.open(x, y, sections, () => this._focusSelected());
    }

    _togglePin(item) {
        const isPinned = this._pins.toggle(item);
        this._onToast(isPinned ? this._('Pinned') : this._('Unpinned'));
    }

    _scrollToRow(row) {
        const { y1, y2 } = row.get_allocation_box();
        const adjustment = this._scrollView.vadjustment;
        adjustment.value = Math.clamp(adjustment.value, y2 - adjustment.page_size + 8, y1 - 8);
    }

    _activateItem(item) {
        this._clipboard.copyText(item.value);
        this._history.record(item.value, item.name);
        this._onItemActivated();
    }

    _activateSelected() {
        this._activateItem(this._items[this._selectedIndex]);
    }

    _handleItemKeyPress(symbol, state) {
        const index = this._selectedIndex;
        const last = this._buttons.length - 1;
        switch (symbol) {
        case Clutter.KEY_Right:
            this._buttons[Math.min(last, index + 1)].grab_key_focus();
            return true;
        case Clutter.KEY_Left:
            this._buttons[Math.max(0, index - 1)].grab_key_focus();
            return true;
        case Clutter.KEY_Down:
            this._buttons[Math.min(last, index + this._cols)].grab_key_focus();
            return true;
        case Clutter.KEY_Up:
            if (index < this._cols)
                this.focusSearch();
            else
                this._buttons[index - this._cols].grab_key_focus();
            return true;
        case Clutter.KEY_Delete:
        case Clutter.KEY_BackSpace:
            if (this._isRecentView)
                this._history.remove(this._items[index].value);
            return this._isRecentView;
        case Clutter.KEY_p:
        case Clutter.KEY_P:
            if (!(state & Clutter.ModifierType.CONTROL_MASK))
                return false;
            this._togglePin(this._items[index]);
            return true;
        }
        return false;
    }

    onShown() {
        super.onShown();
        this._renderRemaining();
        if (!this._catalog.isLoaded)
            this._catalog.load().then(() => this._invalidate()).catch(logError);
    }

    onHidden() {
        super.onHidden();
        this._stopRendering();
    }

    destroy() {
        this._stopRendering();
        this._history.disconnectObject(this);
        this._pins.disconnectObject(this);
        this._skinToneSettings?.disconnectObject(this);
        super.destroy();
    }
}
