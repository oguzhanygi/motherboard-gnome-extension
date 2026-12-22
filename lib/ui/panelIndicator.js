import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { isReducedMotionEnabled, loadExtensionIcon } from './viewUtils.js';

const COPY_SHAKE_STEPS = [
    { angle: -22, scale: 1.22, duration: 90, mode: Clutter.AnimationMode.EASE_OUT_QUAD },
    { angle: 22, scale: 1.22, duration: 115, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD },
    { angle: -14, scale: 1.14, duration: 105, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD },
    { angle: 10, scale: 1.08, duration: 95, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD },
    { angle: 0, scale: 1.0, duration: 95, mode: Clutter.AnimationMode.EASE_OUT_QUAD },
];

export const BoardPanelIndicator = GObject.registerClass(
class BoardPanelIndicator extends PanelMenu.Button {
    constructor({ extensionPath, settings, clipboardManager, drawer, gettext, onOpenPrefs }) {
        // Pass dontCreateMenu = true so GNOME 51's built-in left-click menu gesture doesn't hijack left clicks
        super(0.5, 'Motherboard', true);

        this._settings = settings;
        this._clipboard = clipboardManager;
        this._drawer = drawer;
        this._ = gettext;
        this._onOpenPrefs = onOpenPrefs;

        this.add_style_class_name('board-panel-button');
        this.reactive = true;
        // Keep can_focus false so clicking the top bar icon never steals stage.key_focus from the active app!
        this.can_focus = false;
        this.track_hover = true;

        this._normalIcon = loadExtensionIcon(extensionPath, 'board-symbolic.svg');
        this._incognitoIcon = loadExtensionIcon(extensionPath, 'board-panel-incognito-symbolic.svg');

        this._icon = new St.Icon({
            gicon: this._normalIcon,
            style_class: 'system-status-icon board-panel-icon',
            y_align: Clutter.ActorAlign.CENTER,
            pivot_point: new Graphene.Point({ x: 0.5, y: 0.5 }),
        });
        this._shakeGeneration = 0;
        this.add_child(this._icon);

        this._buildContextMenu();
        this._syncIncognitoState(this._clipboard.incognito);

        this._buttonPressId = this.connect('button-press-event', (_actor, event) => {
            const button = event.get_button();
            if (button === Clutter.BUTTON_PRIMARY) {
                this._contextMenu.close({ animate: false });
                this._drawer.toggle();
                return Clutter.EVENT_STOP;
            }
            if (button === Clutter.BUTTON_SECONDARY) {
                this._drawer.close({ immediate: true });
                this._contextMenu.toggle();
                return Clutter.EVENT_STOP;
            }
            if (button === Clutter.BUTTON_MIDDLE) {
                this._clipboard.toggleIncognito();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._unsubIncognito = this._clipboard.onIncognitoChanged(active => {
            this._syncIncognitoState(active);
        });
        this._unsubCaptured = this._clipboard.onCaptured(() => {
            this._playCopyAnimation();
        });
    }

    _buildContextMenu() {
        const _ = this._;

        this._contextMenu = new PopupMenu.PopupMenu(this, 0.5, St.Side.TOP);
        this._contextMenu.actor.add_style_class_name('panel-menu');
        this._contextMenu.actor.hide();
        Main.uiGroup.add_child(this._contextMenu.actor);
        Main.panel.menuManager.addMenu(this._contextMenu);

        this._menuOpenStateId = this._contextMenu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen)
                this.add_style_pseudo_class('active');
            else
                this.remove_style_pseudo_class('active');
        });

        const prefsItem = new PopupMenu.PopupImageMenuItem(_('Preferences'), 'emblem-system-symbolic');
        prefsItem.connect('activate', () => {
            if (this._onOpenPrefs)
                this._onOpenPrefs();
        });
        this._contextMenu.addMenuItem(prefsItem);
    }

    _syncIncognitoState(active) {
        this._icon.gicon = active ? this._incognitoIcon : this._normalIcon;
    }

    _playCopyAnimation() {
        if (!this._settings.get_boolean('animate-panel-indicator') ||
            !this.visible || !this._icon.get_stage() || isReducedMotionEnabled())
            return;

        const gen = ++this._shakeGeneration;
        this._icon.remove_all_transitions();
        this._icon.rotation_angle_z = 0;
        this._icon.scale_x = 1;
        this._icon.scale_y = 1;

        const runStep = idx => {
            if (gen !== this._shakeGeneration || idx >= COPY_SHAKE_STEPS.length)
                return;
            const step = COPY_SHAKE_STEPS[idx];
            this._icon.ease({
                rotation_angle_z: step.angle,
                scale_x: step.scale,
                scale_y: step.scale,
                duration: step.duration,
                mode: step.mode,
                onComplete: () => runStep(idx + 1),
            });
        };
        runStep(0);
    }

    destroy() {
        this._shakeGeneration++;
        this._icon.remove_all_transitions();
        if (this._buttonPressId) {
            this.disconnect(this._buttonPressId);
            this._buttonPressId = 0;
        }
        if (this._unsubIncognito) {
            this._unsubIncognito();
            this._unsubIncognito = null;
        }
        if (this._unsubCaptured) {
            this._unsubCaptured();
            this._unsubCaptured = null;
        }
        if (this._menuOpenStateId && this._contextMenu) {
            this._contextMenu.disconnect(this._menuOpenStateId);
            this._menuOpenStateId = 0;
        }
        if (this._contextMenu) {
            Main.panel.menuManager.removeMenu(this._contextMenu);
            this._contextMenu.destroy();
            this._contextMenu = null;
        }
        this._settings = null;
        super.destroy();
    }
});
