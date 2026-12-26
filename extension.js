import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { PickPixel } from 'resource:///org/gnome/shell/ui/screenshot.js';

import { ClipboardManager } from './lib/clipboardManager.js';
import { formatColorAs } from './lib/contentUtils.js';
import { PinnedItems } from './lib/pinnedItems.js';
import { RecentHistory } from './lib/recentHistory.js';
import { StorageManager } from './lib/storage.js';
import { BoardDrawer } from './lib/ui/boardDrawer.js';
import { BoardPanelIndicator } from './lib/ui/panelIndicator.js';

export default class BoardExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._gettext = text => this.gettext(text);

        this._storage = new StorageManager(this._settings);
        this._clipboard = new ClipboardManager(this._settings, this._storage);
        this._histories = {
            emoji: new RecentHistory('emoji', this._settings, this._storage),
            emoticon: new RecentHistory('emoticon', this._settings, this._storage),
            symbol: new RecentHistory('symbol', this._settings, this._storage),
        };
        this._pins = {
            emoji: new PinnedItems('emoji', this._storage),
            emoticon: new PinnedItems('emoticon', this._storage),
            symbol: new PinnedItems('symbol', this._storage),
        };

        this._drawer = new BoardDrawer({
            settings: this._settings,
            storage: this._storage,
            clipboard: this._clipboard,
            histories: this._histories,
            pins: this._pins,
            gettext: this._gettext,
            onOpenPrefs: () => this.openPreferences(),
            onCopyColor: () => this._pickColor(),
        });

        this._indicator = null;
        this._syncPanelIndicator();
        this._settings.connectObject(
            'changed::show-panel-indicator', () => this._syncPanelIndicator(),
            'changed::persist-history', () => this._syncPersistence(),
            this
        );

        this._pickDelayId = 0;
        this._pickPixel = null;
        this._shortcuts = {
            'shortcut-toggle-board': () => this._drawer.toggle('clipboard'),
            'shortcut-open-emoji': () => this._drawer.toggle('emoji'),
            'shortcut-open-emoticon': () => this._drawer.toggle('emoticon'),
            'shortcut-open-symbol': () => this._drawer.toggle('symbol'),
            'shortcut-toggle-incognito': () => this._toggleIncognito(),
            'shortcut-copy-color': () => {
                if (this._settings.get_boolean('enable-copy-color'))
                    this._pickColor();
            },
        };
        const mode = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
        for (const [key, handler] of Object.entries(this._shortcuts))
            Main.wm.addKeybinding(key, this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, mode, handler);
    }

    disable() {
        for (const key of Object.keys(this._shortcuts))
            Main.wm.removeKeybinding(key);
        this._shortcuts = null;

        if (this._pickDelayId)
            GLib.Source.remove(this._pickDelayId);
        this._pickDelayId = 0;
        this._pickPixel?._grabHelper.ungrab();
        this._pickPixel = null;

        this._settings.disconnectObject(this);
        this._indicator?.destroy();
        this._indicator = null;
        this._drawer.destroy();
        this._drawer = null;
        for (const history of Object.values(this._histories))
            history.destroy();
        this._histories = null;
        this._pins = null;
        this._clipboard.destroy();
        this._clipboard = null;
        this._storage = null;
        this._settings = null;
        this._gettext = null;
    }

    _syncPanelIndicator() {
        const shouldShow = this._settings.get_boolean('show-panel-indicator');
        if (shouldShow && !this._indicator) {
            this._indicator = new BoardPanelIndicator({
                settings: this._settings,
                clipboard: this._clipboard,
                drawer: this._drawer,
                gettext: this._gettext,
                onOpenPrefs: () => this.openPreferences(),
            });
            Main.panel.addToStatusArea(this.uuid, this._indicator, 1, 'right');
        } else if (!shouldShow) {
            this._indicator?.destroy();
            this._indicator = null;
        }
    }

    _syncPersistence() {
        if (!this._settings.get_boolean('persist-history')) {
            this._storage.wipe();
            return;
        }
        this._storage.flushImages();
        this._clipboard.save();
        for (const history of Object.values(this._histories))
            history.save();
        for (const pins of Object.values(this._pins))
            pins.save();
    }

    _toggleIncognito() {
        const active = this._clipboard.toggleIncognito();
        if (this._drawer.isOpen) {
            this._drawer.showToast(active ? this.gettext('Incognito On') : this.gettext('Incognito Off'));
        } else {
            Main.notify('Motherboard', active
                ? this.gettext('Incognito mode enabled — clipboard paused')
                : this.gettext('Incognito mode disabled — clipboard active'));
        }
    }

    _pickColor() {
        if (this._pickDelayId || this._pickPixel)
            return;

        // Wait until the drawer is no longer on the screen
        this._drawer.close({ immediate: true });
        this._pickDelayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            this._pickDelayId = 0;
            this._copyPickedColor().catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _copyPickedColor() {
        this._pickPixel = new PickPixel(new Shell.Screenshot());
        const color = await this._pickPixel.pickAsync();
        this._pickPixel = null;
        // Cancelled by the user or by disable()
        if (!color || !this._settings)
            return;

        const text = formatColorAs(
            { r: color.red, g: color.green, b: color.blue },
            this._settings.get_string('color-copy-format')
        );
        this._clipboard.copyAndRecordText(text);
        Main.notify('Motherboard', this.gettext('Copied %s').replace('%s', text));
    }
}
