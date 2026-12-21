import Clutter from 'gi://Clutter';
import St from 'gi://St';

import { getMonitorForPoint, isReturnKey } from './viewUtils.js';

export class BoardDropdown {
    constructor({ overlayLayer, items, selectedId, onSelect, tooltipManager, tooltipText }) {
        this._overlayLayer = overlayLayer;
        this._items = items; // [{ id, label, iconName? }]
        this._selectedId = selectedId;
        this._onSelect = onSelect;
        this._isOpen = false;
        this._menuButtons = [];
        this._focusedMenuIndex = 0;

        this.button = new St.Button({
            style_class: 'board-dropdown-btn',
            can_focus: true,
        });

        const btnContent = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-dropdown-btn-content',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._btnIcon = new St.Icon({
            icon_size: 14,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        btnContent.add_child(this._btnIcon);

        this._btnLabel = new St.Label({
            y_align: Clutter.ActorAlign.CENTER,
        });
        btnContent.add_child(this._btnLabel);

        this._chevron = new St.Icon({
            icon_name: 'pan-down-symbolic',
            icon_size: 13,
            style_class: 'board-dropdown-chevron',
            y_align: Clutter.ActorAlign.CENTER,
        });
        btnContent.add_child(this._chevron);

        this.button.set_child(btnContent);
        this.button.connect('clicked', () => this.toggle());

        if (tooltipManager && tooltipText)
            tooltipManager.attach(this.button, tooltipText);

        // Dismiss catcher + floating Adwaita popover mounted in drawer's overlay layer
        this._catcher = new St.Widget({
            visible: false,
            reactive: true,
        });
        this._catcher.connect('button-press-event', () => {
            this.close(true);
            return Clutter.EVENT_STOP;
        });

        this._popover = new St.Bin({
            style_class: 'board-dropdown-popover',
            visible: false,
            reactive: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });

        this._scrollView = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
            style_class: 'board-dropdown-scroll',
            x_expand: true,
            y_expand: true,
        });

        this._listBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-dropdown-list',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
        });

        this._scrollView.set_child(this._listBox);
        this._popover.set_child(this._scrollView);

        this._overlayLayer.add_child(this._catcher);
        this._overlayLayer.add_child(this._popover);

        this._syncButton();
    }

    get isOpen() {
        return this._isOpen;
    }

    setSelectedId(id) {
        this._selectedId = id;
        this._syncButton();
    }

    _syncButton() {
        const item = this._items.find(i => i.id === this._selectedId) || this._items[0];
        if (!item)
            return;

        if (item.gicon) {
            this._btnIcon.gicon = item.gicon;
            this._btnIcon.visible = true;
        } else if (item.iconName) {
            this._btnIcon.icon_name = item.iconName;
            this._btnIcon.visible = true;
        } else {
            this._btnIcon.visible = false;
        }
        this._btnLabel.set_text(item.label);
        this.button.accessible_name = item.label;
    }

    _rebuildMenu() {
        this._listBox.destroy_all_children();
        this._menuButtons = [];
        this._focusedMenuIndex = 0;

        this._items.forEach((item, idx) => {
            const isSelected = item.id === this._selectedId;
            if (isSelected)
                this._focusedMenuIndex = idx;

            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'board-dropdown-item-row',
                x_expand: true,
            });

            if (item.gicon || item.iconName) {
                const iconProps = {
                    icon_size: 14,
                    y_align: Clutter.ActorAlign.CENTER,
                };
                if (item.gicon)
                    iconProps.gicon = item.gicon;
                else
                    iconProps.icon_name = item.iconName;
                row.add_child(new St.Icon(iconProps));
            }

            row.add_child(new St.Label({
                text: item.label,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));

            row.add_child(new St.Icon({
                icon_name: 'object-select-symbolic',
                icon_size: 13,
                style_class: 'board-dropdown-check',
                opacity: isSelected ? 255 : 0,
                y_align: Clutter.ActorAlign.CENTER,
            }));

            const btn = new St.Button({
                style_class: `board-dropdown-item${isSelected ? ' board-dropdown-item-selected' : ''}`,
                can_focus: true,
                x_expand: true,
                child: row,
            });

            btn.connect('key-focus-in', () => {
                this._focusedMenuIndex = idx;
                this._scrollItemIntoView(btn);
            });

            btn.connect('clicked', () => this._selectItem(item, false));

            this._menuButtons.push(btn);
            this._listBox.add_child(btn);
        });
    }

    _scrollItemIntoView(btn) {
        try {
            const vadj = this._scrollView.vadjustment;
            if (!vadj)
                return;
            const box = btn.get_allocation_box();
            if (box.y1 < vadj.value)
                vadj.value = Math.max(vadj.lower, box.y1 - 4);
            else if (box.y2 > vadj.value + vadj.page_size)
                vadj.value = Math.min(vadj.upper - vadj.page_size, box.y2 - vadj.page_size + 4);
        } catch {
            // Not allocated yet
        }
    }

    open() {
        if (this._isOpen)
            return;

        this._isOpen = true;
        this._rebuildMenu();

        this._catcher.set_position(0, 0);
        this._catcher.set_size(global.stage.width, global.stage.height);
        this._catcher.visible = true;

        this._popover.visible = true;
        this.button.add_style_class_name('board-dropdown-btn-open');

        // Position popover right under (or above if near bottom edge) the trigger button
        try {
            const [bx, by] = this.button.get_transformed_position();
            const [bw, bh] = this.button.get_transformed_size();
            const monitor = getMonitorForPoint(bx + bw * 0.5, by + bh * 0.5);
            const margin = 8;

            this._popover.set_size(-1, -1);
            this._listBox.set_width(-1);

            const [, natW] = this._popover.get_preferred_width(-1);
            const popW = Math.max(Math.round(bw), Math.min(Math.max(Math.round(natW), 168), 240));
            this._listBox.set_width(popW - 12);
            const [, natH] = this._popover.get_preferred_height(popW);
            const popH = Math.min(Math.round(natH), 340);

            this._popover.set_size(popW, popH);

            // Right-align with trigger button so it stays neatly inside the drawer
            let x = Math.round(bx + bw - popW);
            x = Math.max(monitor.x + margin, Math.min(x, monitor.x + monitor.width - popW - margin));

            let y = Math.round(by + bh + 4);
            if (y + popH + margin > monitor.y + monitor.height)
                y = Math.max(monitor.y + margin, Math.round(by - popH - 4));

            this._popover.set_position(x, y);
        } catch {
            // Fallback position
        }

        if (this._menuButtons[this._focusedMenuIndex])
            this._menuButtons[this._focusedMenuIndex].grab_key_focus();
    }

    close(restoreButtonFocus = false) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._catcher.visible = false;
        this._popover.visible = false;
        this.button.remove_style_class_name('board-dropdown-btn-open');

        if (restoreButtonFocus)
            this.button.grab_key_focus();
    }

    toggle() {
        if (this._isOpen)
            this.close(true);
        else
            this.open();
    }

    _selectItem(item, restoreButtonFocus) {
        if (!item)
            return;
        this._selectedId = item.id;
        this._syncButton();
        this.close(restoreButtonFocus);
        if (this._onSelect)
            this._onSelect(item.id);
    }

    handleKeyPress(symbol) {
        if (!this._isOpen)
            return false;

        if (symbol === Clutter.KEY_Escape) {
            this.close(true);
            return true;
        }
        if (symbol === Clutter.KEY_Down) {
            const next = (this._focusedMenuIndex + 1) % this._menuButtons.length;
            this._menuButtons[next]?.grab_key_focus();
            return true;
        }
        if (symbol === Clutter.KEY_Up) {
            const prev = (this._focusedMenuIndex - 1 + this._menuButtons.length) % this._menuButtons.length;
            this._menuButtons[prev]?.grab_key_focus();
            return true;
        }
        if (isReturnKey(symbol) || symbol === Clutter.KEY_space) {
            this._selectItem(this._items[this._focusedMenuIndex], true);
            return true;
        }
        if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
            this.close(true);
            return true;
        }

        return true;
    }

    destroy() {
        this.close(false);
        this._menuButtons = [];
        this._catcher.destroy();
        this._popover.destroy();
        this.button.destroy();
    }
}

export class BoardContextMenu {
    constructor(overlayLayer) {
        this._overlayLayer = overlayLayer;
        this._isOpen = false;
        this._entries = [];
        this._focusedIndex = 0;
        this._onCloseFocus = null;

        this._catcher = new St.Widget({
            visible: false,
            reactive: true,
        });
        this._catcher.connect('button-press-event', () => {
            this.close(true);
            return Clutter.EVENT_STOP;
        });

        this._popover = new St.Bin({
            style_class: 'board-dropdown-popover',
            visible: false,
            reactive: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });

        this._listBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-dropdown-list',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
        });
        this._popover.set_child(this._listBox);

        this._overlayLayer.add_child(this._catcher);
        this._overlayLayer.add_child(this._popover);
    }

    get isOpen() {
        return this._isOpen;
    }

    open({ x, y, items, onCloseFocus = null }) {
        if (!items || items.length === 0)
            return;

        this._onCloseFocus = onCloseFocus;
        this._listBox.destroy_all_children();
        this._entries = [];
        this._focusedIndex = 0;

        for (const item of items) {
            if (item.separator) {
                this._listBox.add_child(new St.Widget({
                    style_class: 'board-menu-separator',
                    x_expand: true,
                }));
                continue;
            }

            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'board-dropdown-item-row',
                x_expand: true,
            });

            if (item.iconName) {
                row.add_child(new St.Icon({
                    icon_name: item.iconName,
                    icon_size: 14,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            row.add_child(new St.Label({
                text: item.label,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));

            if (item.shortcut) {
                row.add_child(new St.Label({
                    text: item.shortcut,
                    style_class: 'board-menu-shortcut',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            const idx = this._entries.length;
            const btn = new St.Button({
                style_class: `board-dropdown-item${item.danger ? ' board-dropdown-item-danger' : ''}`,
                can_focus: true,
                x_expand: true,
                child: row,
            });

            btn.connect('key-focus-in', () => {
                this._focusedIndex = idx;
            });

            btn.connect('clicked', () => {
                this.close(false);
                item.onActivate?.();
            });

            this._entries.push({ btn, onActivate: item.onActivate });
            this._listBox.add_child(btn);
        }

        if (this._entries.length === 0)
            return;

        this._isOpen = true;
        this._catcher.set_position(0, 0);
        this._catcher.set_size(global.stage.width, global.stage.height);
        this._catcher.visible = true;
        this._popover.visible = true;

        try {
            const monitor = getMonitorForPoint(x, y);
            const margin = 8;

            this._popover.set_size(-1, -1);
            this._listBox.set_width(-1);

            const [, natW] = this._popover.get_preferred_width(-1);
            const popW = Math.min(Math.max(Math.round(natW) + 12, 196), 360);
            this._listBox.set_width(popW - 12);
            this._popover.set_width(popW);
            const [, natH] = this._popover.get_preferred_height(popW);
            const popH = Math.round(natH);

            let px = Math.round(x);
            if (px + popW + margin > monitor.x + monitor.width)
                px = Math.max(monitor.x + margin, Math.round(x - popW));
            px = Math.max(monitor.x + margin, Math.min(px, monitor.x + monitor.width - popW - margin));

            let py = Math.round(y);
            if (py + popH + margin > monitor.y + monitor.height)
                py = Math.max(monitor.y + margin, Math.round(y - popH));
            py = Math.max(monitor.y + margin, Math.min(py, monitor.y + monitor.height - popH - margin));

            this._popover.set_position(px, py);
        } catch {
            this._popover.set_position(Math.round(x), Math.round(y));
        }

        this._entries[0].btn.grab_key_focus();
    }

    close(restoreFocus = false) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._catcher.visible = false;
        this._popover.visible = false;
        const focusFn = this._onCloseFocus;
        this._onCloseFocus = null;

        if (restoreFocus && focusFn)
            focusFn();
    }

    handleKeyPress(symbol) {
        if (!this._isOpen)
            return false;

        if (symbol === Clutter.KEY_Escape || symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
            this.close(true);
            return true;
        }
        if (symbol === Clutter.KEY_Down) {
            const next = (this._focusedIndex + 1) % this._entries.length;
            this._entries[next]?.btn.grab_key_focus();
            return true;
        }
        if (symbol === Clutter.KEY_Up) {
            const prev = (this._focusedIndex - 1 + this._entries.length) % this._entries.length;
            this._entries[prev]?.btn.grab_key_focus();
            return true;
        }
        if (isReturnKey(symbol) || symbol === Clutter.KEY_space) {
            const entry = this._entries[this._focusedIndex];
            this.close(false);
            entry?.onActivate?.();
            return true;
        }

        return true;
    }

    destroy() {
        this.close(false);
        this._entries = [];
        this._catcher.destroy();
        this._popover.destroy();
    }
}
