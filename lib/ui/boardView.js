import Clutter from 'gi://Clutter';
import St from 'gi://St';

import { Dropdown } from './popups.js';

export function isReturnKey(symbol) {
    return symbol === Clutter.KEY_Return ||
        symbol === Clutter.KEY_KP_Enter ||
        symbol === Clutter.KEY_ISO_Enter;
}

export function buildEmptyState(iconName, title, subtitle = null) {
    const box = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        style_class: 'board-empty-box',
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        x_expand: true,
        y_expand: true,
    });
    box.add_child(new St.Icon({
        icon_name: iconName,
        style_class: 'board-empty-icon',
        x_align: Clutter.ActorAlign.CENTER,
    }));
    box.add_child(new St.Label({
        text: title,
        style_class: 'board-empty-title',
        x_align: Clutter.ActorAlign.CENTER,
    }));
    if (subtitle) {
        const label = new St.Label({
            text: subtitle,
            style_class: 'board-empty-subtitle',
            x_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.line_wrap = true;
        box.add_child(label);
    }
    return box;
}

// Base of all tabs: a search entry and a filter dropdown above a scrollable list of item buttons.
//
// Subclasses implement refresh(), _activateSelected(shiftHeld) and _handleItemKeyPress(symbol, state),
// and keep the buttons of the shown items in this._buttons.
export class BoardView {
    constructor({ overlayLayer, tooltips, gettext, searchHint, filterTooltip, filters }) {
        this._tooltips = tooltips;
        this._ = gettext;
        this._searchQuery = '';
        this._activeFilter = 'all';
        this._selectedIndex = 0;
        this._buttons = [];
        this._isDirty = true;

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-view-root',
            x_expand: true,
            y_expand: true,
        });

        this._searchEntry = new St.Entry({
            style_class: 'board-search-entry',
            hint_text: searchHint,
            can_focus: true,
            x_expand: true,
            primary_icon: new St.Icon({
                icon_name: 'system-search-symbolic',
                style_class: 'board-search-icon',
            }),
        });
        // Let Enter through to handleKeyPress(), where Shift can be told apart
        this._searchEntry.clutter_text.activatable = false;
        this._searchEntry.clutter_text.connect('text-changed', () => this._onSearchChanged());
        this._searchEntry.connect('secondary-icon-clicked', () => {
            this._searchEntry.text = '';
            this.focusSearch();
        });
        this._clearIcon = new St.Icon({
            icon_name: 'edit-clear-symbolic',
            style_class: 'board-search-clear-icon',
        });

        this._filterDropdown = new Dropdown(overlayLayer, filters, id => {
            this._activeFilter = id;
            this._onFilterSelected();
            this._showFromStart();
        });
        this._tooltips.attach(this._filterDropdown.button, () => filterTooltip);

        const topRow = new St.BoxLayout({ style_class: 'board-top-row', x_expand: true });
        topRow.add_child(this._searchEntry);
        topRow.add_child(this._filterDropdown.button);
        this.actor.add_child(topRow);

        this._scrollView = new St.ScrollView({
            style_class: 'board-scrollview',
            hscrollbar_policy: St.PolicyType.NEVER,
            clip_to_allocation: true,
            x_expand: true,
            y_expand: true,
        });
        this.actor.add_child(this._scrollView);

        this.popups = [this._filterDropdown];

        // Areas that Tab cycles through
        this.focusZones = [
            {
                contains: actor => this._isSearchFocused(actor),
                focus: () => this.focusSearch(),
            },
            {
                contains: actor => actor === this._filterDropdown.button,
                focus: () => this._filterDropdown.button.grab_key_focus(),
            },
            {
                contains: actor => this._buttons.includes(actor),
                focus: () => this._focusSelected(),
                isEmpty: () => this._buttons.length === 0,
            },
        ];
    }

    _onFilterSelected() {}

    _onSearchChanged() {
        const { text } = this._searchEntry;
        this._searchEntry.secondary_icon = text ? this._clearIcon : null;
        if (text.trim() === this._searchQuery)
            return;
        this._searchQuery = text.trim();
        this._showFromStart();
    }

    _showFromStart() {
        this._scrollToStart();
        this.refresh();
    }

    _scrollToStart() {
        this._selectedIndex = 0;
        this._scrollView.hadjustment.value = 0;
        this._scrollView.vadjustment.value = 0;
    }

    // Rebuilds the items now if the tab is visible, otherwise once it is shown
    _invalidate() {
        this._isDirty = true;
        if (this.actor?.mapped)
            this.refresh();
    }

    // How many items refresh() has to build at once to keep the scroll position and the selection
    _getRequiredCount() {
        const isScrolled = this._scrollView.hadjustment.value > 0 || this._scrollView.vadjustment.value > 0;
        return Math.max(isScrolled ? this._buttons.length : 0, this._selectedIndex + 1);
    }

    _isSearchFocused(actor = global.stage.get_key_focus()) {
        return actor === this._searchEntry.clutter_text;
    }

    _isItemFocused() {
        return this._buttons.includes(global.stage.get_key_focus());
    }

    focusSearch() {
        this._searchEntry.grab_key_focus();
    }

    _focusSelected() {
        if (this._buttons.length > 0)
            this._buttons[this._selectedIndex].grab_key_focus();
        else
            this.focusSearch();
    }

    // Returns whether there was a search to clear
    clearFocusedSearch() {
        if (!this._isSearchFocused() || !this._searchEntry.text)
            return false;
        this._searchEntry.text = '';
        return true;
    }

    handleKeyPress(symbol, state) {
        const focused = global.stage.get_key_focus();

        if (focused === this._filterDropdown.button) {
            if (symbol === Clutter.KEY_Down)
                this._filterDropdown.open();
            else if (symbol === Clutter.KEY_Left)
                this.focusSearch();
            else
                return false;
            return true;
        }

        if (this._isSearchFocused(focused)) {
            if (isReturnKey(symbol) && this._buttons.length > 0)
                this._activateSelected((state & Clutter.ModifierType.SHIFT_MASK) !== 0);
            else if (symbol === Clutter.KEY_Down && this._buttons.length > 0)
                this._focusSelected();
            else if (symbol === Clutter.KEY_Down)
                this._filterDropdown.button.grab_key_focus();
            else
                return false;
            return true;
        }

        return this._isItemFocused() && this._handleItemKeyPress(symbol, state);
    }

    resetState() {
        if (this._searchQuery || this._activeFilter !== 'all')
            this._isDirty = true;
        // Already up to date when the text changes, so that the list isn't rebuilt while closing
        this._searchQuery = '';
        this._searchEntry.text = '';
        this._activeFilter = 'all';
        this._filterDropdown.select('all');
        this._scrollToStart();
    }

    closePopups() {
        for (const popup of this.popups)
            popup.close();
    }

    onShown() {
        if (this._isDirty)
            this.refresh();
    }

    onHidden() {
        this.closePopups();
    }

    destroy() {
        this.actor = null;
        this._buttons = [];
    }
}
