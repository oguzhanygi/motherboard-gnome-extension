import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { getIcon, isReducedMotionEnabled } from './viewUtils.js';

const COPY_SHAKE_STEPS = [
    { angle: -22, scale: 1.22, duration: 90, mode: Clutter.AnimationMode.EASE_OUT_QUAD },
    { angle: 22, scale: 1.22, duration: 115, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD },
    { angle: -14, scale: 1.14, duration: 105, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD },
    { angle: 10, scale: 1.08, duration: 95, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD },
    { angle: 0, scale: 1.0, duration: 95, mode: Clutter.AnimationMode.EASE_OUT_QUAD },
];

export const BoardPanelIndicator = GObject.registerClass(
class BoardPanelIndicator extends PanelMenu.Button {
    constructor({ settings, clipboard, drawer, gettext: _, onOpenPrefs }) {
        // No default menu, as it would open on left click
        super(0.5, 'Motherboard', true);
        this._settings = settings;
        this._clipboard = clipboard;
        this._drawer = drawer;

        this.add_style_class_name('board-panel-button');
        // Clicking the icon must not take the keyboard focus from the active window
        this.can_focus = false;

        this._icon = new St.Icon({
            style_class: 'system-status-icon board-panel-icon',
            y_align: Clutter.ActorAlign.CENTER,
            pivot_point: new Graphene.Point({ x: 0.5, y: 0.5 }),
        });
        this.add_child(this._icon);

        this._contextMenu = new PopupMenu.PopupMenu(this, 0.5, St.Side.TOP);
        this._contextMenu.actor.add_style_class_name('panel-menu');
        this._contextMenu.actor.hide();
        this._contextMenu.addAction(_('Preferences'), onOpenPrefs, 'emblem-system-symbolic');
        this._contextMenu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen)
                this.add_style_pseudo_class('active');
            else
                this.remove_style_pseudo_class('active');
        });
        Main.uiGroup.add_child(this._contextMenu.actor);
        Main.panel.menuManager.addMenu(this._contextMenu);

        this.connect('button-press-event', (_actor, event) => this._onButtonPress(event.get_button()));
        this._settings.connectObject('changed::incognito-mode', () => this._syncIcon(), this);
        this._clipboard.connectObject('captured', () => this._playCopyAnimation(), this);
        this._syncIcon();
    }

    _onButtonPress(button) {
        switch (button) {
        case Clutter.BUTTON_PRIMARY:
            this._contextMenu.close();
            this._drawer.toggle();
            return Clutter.EVENT_STOP;
        case Clutter.BUTTON_SECONDARY:
            this._drawer.close({ immediate: true });
            this._contextMenu.toggle();
            return Clutter.EVENT_STOP;
        case Clutter.BUTTON_MIDDLE:
            this._clipboard.toggleIncognito();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _syncIcon() {
        this._icon.gicon = getIcon(this._clipboard.incognito ? 'board-panel-incognito-symbolic.svg' : 'board-symbolic.svg');
    }

    _playCopyAnimation() {
        if (!this._settings.get_boolean('animate-panel-indicator') || isReducedMotionEnabled())
            return;

        this._icon.remove_all_transitions();
        this._icon.set({ rotation_angle_z: 0, scale_x: 1, scale_y: 1 });
        this._shake(COPY_SHAKE_STEPS);
    }

    _shake([step, ...remaining]) {
        this._icon.ease({
            rotation_angle_z: step.angle,
            scale_x: step.scale,
            scale_y: step.scale,
            duration: step.duration,
            mode: step.mode,
            onComplete: () => {
                if (remaining.length > 0)
                    this._shake(remaining);
            },
        });
    }

    destroy() {
        this._settings.disconnectObject(this);
        this._clipboard.disconnectObject(this);
        this._contextMenu.destroy();
        super.destroy();
    }
});
