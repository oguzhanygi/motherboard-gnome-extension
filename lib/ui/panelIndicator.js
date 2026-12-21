import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { loadExtensionIcon } from './viewUtils.js';

export const BoardPanelIndicator = GObject.registerClass(
class BoardPanelIndicator extends PanelMenu.Button {
    _init({ extensionPath, clipboardManager, drawer, gettext, onOpenPrefs }) {
        // Pass dontCreateMenu = true so GNOME 51's built-in left-click menu gesture doesn't hijack left clicks
        super._init(0.5, 'Motherboard', true);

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
        });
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

    destroy() {
        if (this._buttonPressId) {
            this.disconnect(this._buttonPressId);
            this._buttonPressId = 0;
        }
        if (this._unsubIncognito) {
            this._unsubIncognito();
            this._unsubIncognito = null;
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
        super.destroy();
    }
});
