import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { getIcon, setStyleClass } from './viewUtils.js';

const SCREEN_MARGIN = 8;

// Something shown above the drawer that is dismissed by clicking anywhere else
class Popup {
    constructor(overlayLayer, actor, catcherStyleClass = null) {
        this.isOpen = false;
        this._actor = actor;
        this._actor.visible = false;

        this._catcher = new St.Widget({
            style_class: catcherStyleClass,
            reactive: true,
            visible: false,
            constraints: new Clutter.BindConstraint({
                source: overlayLayer,
                coordinate: Clutter.BindCoordinate.SIZE,
            }),
        });
        this._catcher.connect('button-press-event', () => {
            this.close(true);
            return Clutter.EVENT_STOP;
        });

        overlayLayer.add_child(this._catcher);
        overlayLayer.add_child(this._actor);
    }

    _show(restoreFocus) {
        this.isOpen = true;
        this._restoreFocus = restoreFocus;
        this._catcher.visible = true;
        this._actor.visible = true;
    }

    close(restoreFocus = false) {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        this._catcher.visible = false;
        this._actor.visible = false;
        if (restoreFocus)
            this._restoreFocus();
    }
}

class MenuPopup extends Popup {
    constructor(overlayLayer) {
        const listBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-dropdown-list',
            x_expand: true,
        });
        const scrollView = new St.ScrollView({
            style_class: 'board-dropdown-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
            child: listBox,
        });
        super(overlayLayer, new St.Bin({
            style_class: 'board-dropdown-popover',
            reactive: true,
            child: scrollView,
        }));
        this._listBox = listBox;
        this._buttons = [];
    }

    _clearItems() {
        this._listBox.destroy_all_children();
        this._buttons = [];
    }

    _addItem({ icon, label, suffix = null, styleClass = '', onActivate }) {
        const row = new St.BoxLayout({ style_class: 'board-dropdown-item-row', x_expand: true });
        row.add_child(new St.Icon({
            gicon: getIcon(icon),
            icon_size: 14,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        row.add_child(new St.Label({
            text: label,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        if (suffix)
            row.add_child(suffix);

        const button = new St.Button({
            style_class: `board-dropdown-item ${styleClass}`,
            can_focus: true,
            x_expand: true,
            child: row,
        });
        button.connect('clicked', onActivate);
        this._buttons.push(button);
        this._listBox.add_child(button);
    }

    _fitSize(minWidth, maxWidth, maxHeight) {
        this._actor.set_size(-1, -1);
        const [, naturalWidth] = this._actor.get_preferred_width(-1);
        const width = Math.clamp(Math.ceil(naturalWidth), minWidth, maxWidth);
        const [, naturalHeight] = this._actor.get_preferred_height(width);
        const height = Math.min(Math.ceil(naturalHeight), maxHeight);
        this._actor.set_size(width, height);
        return [width, height];
    }

    // Moves to x, y; if the menu would leave the monitor at the bottom, to flippedY instead
    _place(x, y, flippedY, monitor) {
        const { width, height } = this._actor;
        const right = monitor.x + monitor.width - SCREEN_MARGIN;
        const bottom = monitor.y + monitor.height - SCREEN_MARGIN;
        this._actor.set_position(
            Math.round(Math.clamp(x, monitor.x + SCREEN_MARGIN, right - width)),
            Math.round(Math.max(monitor.y + SCREEN_MARGIN, y + height > bottom ? flippedY : y))
        );
    }

    // Enter and Space are handled by the focused button itself
    handleKeyPress(symbol) {
        const count = this._buttons.length;
        const index = this._buttons.indexOf(global.stage.get_key_focus());
        switch (symbol) {
        case Clutter.KEY_Down:
            this._buttons[(index + 1) % count].grab_key_focus();
            break;
        case Clutter.KEY_Up:
            this._buttons[(index - 1 + count) % count].grab_key_focus();
            break;
        case Clutter.KEY_Escape:
        case Clutter.KEY_Tab:
        case Clutter.KEY_ISO_Left_Tab:
            this.close(true);
            break;
        }
    }
}

// A button showing the selected item, which opens a menu to pick another one
export class Dropdown extends MenuPopup {
    constructor(overlayLayer, items, onSelect) {
        super(overlayLayer);
        this._items = items; // [{ id, icon, label }]
        this._onSelect = onSelect;

        this._icon = new St.Icon({ icon_size: 14, y_align: Clutter.ActorAlign.CENTER });
        this._label = new St.Label({ y_align: Clutter.ActorAlign.CENTER });
        const content = new St.BoxLayout({
            style_class: 'board-dropdown-btn-content',
            y_align: Clutter.ActorAlign.CENTER,
        });
        content.add_child(this._icon);
        content.add_child(this._label);
        content.add_child(new St.Icon({
            icon_name: 'pan-down-symbolic',
            icon_size: 13,
            style_class: 'board-dropdown-chevron',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        this.button = new St.Button({ style_class: 'board-dropdown-btn', can_focus: true, child: content });
        this.button.connect('clicked', () => this.open());
        this.select(items[0].id);
    }

    select(id) {
        this._selected = this._items.find(i => i.id === id);
        this._icon.gicon = getIcon(this._selected.icon);
        this._label.text = this._selected.label;
        this.button.accessible_name = this._selected.label;
    }

    open() {
        this._clearItems();
        for (const item of this._items) {
            const isSelected = item === this._selected;
            this._addItem({
                ...item,
                styleClass: isSelected ? 'board-dropdown-item-selected' : '',
                suffix: new St.Icon({
                    icon_name: 'object-select-symbolic',
                    icon_size: 13,
                    style_class: 'board-dropdown-check',
                    opacity: isSelected ? 255 : 0,
                    y_align: Clutter.ActorAlign.CENTER,
                }),
                onActivate: () => {
                    this.close(true);
                    this.select(item.id);
                    this._onSelect(item.id);
                },
            });
        }

        this._show(() => this.button.grab_key_focus());
        setStyleClass(this.button, 'board-dropdown-btn-open', true);

        const [buttonX, buttonY] = this.button.get_transformed_position();
        const [buttonWidth, buttonHeight] = this.button.get_transformed_size();
        const [width, height] = this._fitSize(Math.max(168, Math.ceil(buttonWidth)), 240, 340);
        this._place(
            buttonX + buttonWidth - width,
            buttonY + buttonHeight + 4,
            buttonY - height - 4,
            Main.layoutManager.findMonitorForActor(this.button)
        );
        this._buttons[this._items.indexOf(this._selected)].grab_key_focus();
    }

    close(restoreFocus = false) {
        super.close(restoreFocus);
        setStyleClass(this.button, 'board-dropdown-btn-open', false);
    }
}

export class ContextMenu extends MenuPopup {
    // sections is a list of lists of { icon, label, shortcut?, danger?, onActivate }
    open(x, y, sections, restoreFocus) {
        this._clearItems();
        sections.forEach((items, i) => {
            if (i > 0)
                this._listBox.add_child(new St.Widget({ style_class: 'board-menu-separator', x_expand: true }));
            for (const { shortcut, danger, onActivate, ...item } of items) {
                this._addItem({
                    ...item,
                    styleClass: danger ? 'board-dropdown-item-danger' : '',
                    suffix: shortcut && new St.Label({
                        text: shortcut,
                        style_class: 'board-menu-shortcut',
                        y_align: Clutter.ActorAlign.CENTER,
                    }),
                    onActivate: () => {
                        this.close(true);
                        onActivate();
                    },
                });
            }
        });

        this._show(restoreFocus);
        const monitor = Main.layoutManager.findMonitorForPoint(x, y);
        const [width, height] = this._fitSize(196, 360, monitor.height - 2 * SCREEN_MARGIN);
        const fitsRight = x + width + SCREEN_MARGIN <= monitor.x + monitor.width;
        this._place(fitsRight ? x : x - width, y, y - height, monitor);
        this._buttons[0].grab_key_focus();
    }
}

// A titled box in the middle of the screen
export class Dialog extends Popup {
    constructor(overlayLayer, { icon, title, closeLabel, styleClass = '' }) {
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: `board-shortcuts-dialog ${styleClass}`,
            reactive: true,
        });
        super(overlayLayer, box, 'board-shortcuts-catcher');

        const header = new St.BoxLayout({ style_class: 'board-shortcuts-header', x_expand: true });
        header.add_child(new St.Icon({
            gicon: getIcon(icon),
            icon_size: 16,
            style_class: 'board-shortcuts-header-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        header.add_child(new St.Label({
            text: title,
            style_class: 'board-shortcuts-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._closeButton = new St.Button({
            style_class: 'board-circle-btn',
            can_focus: true,
            accessible_name: closeLabel,
            child: new St.Icon({ icon_name: 'window-close-symbolic', icon_size: 14 }),
        });
        this._closeButton.connect('clicked', () => this.close(true));
        header.add_child(this._closeButton);
        box.add_child(header);
    }

    _present(width, restoreFocus) {
        this._show(restoreFocus);

        const monitor = Main.layoutManager.currentMonitor;
        this._actor.set_size(-1, -1);
        const [, naturalHeight] = this._actor.get_preferred_height(width);
        const height = Math.min(Math.ceil(naturalHeight), monitor.height - 72);
        this._actor.set_size(width, height);
        this._actor.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2),
            Math.round(monitor.y + (monitor.height - height) / 2)
        );
        this._closeButton.grab_key_focus();
    }

    // Enter and Space are handled by the close button itself
    handleKeyPress(symbol) {
        if (symbol === Clutter.KEY_Escape)
            this.close(true);
    }
}
