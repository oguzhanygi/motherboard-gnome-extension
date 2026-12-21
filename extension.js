import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Screenshot from 'resource:///org/gnome/shell/ui/screenshot.js';

import { ClipboardManager } from './lib/clipboardManager.js';
import { formatColorAs } from './lib/contentUtils.js';
import { RecentHistory } from './lib/recentHistory.js';
import { StorageManager } from './lib/storage.js';
import { BoardDrawer } from './lib/ui/boardDrawer.js';
import { BoardPanelIndicator } from './lib/ui/panelIndicator.js';

export default class BoardExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._ = text => this.gettext(text);

        this._storage = new StorageManager(this._settings);
        this._clipboard = new ClipboardManager(this._settings, this._storage);
        this._emojiHistory = new RecentHistory({
            settings: this._settings,
            storage: this._storage,
            filename: 'emoji-history.json',
            sizeKey: 'emoji-history-size',
            valueKey: 'char',
        });
        this._emoticonHistory = new RecentHistory({
            settings: this._settings,
            storage: this._storage,
            filename: 'emoticon-history.json',
            sizeKey: 'emoticon-history-size',
            valueKey: 'text',
        });
        this._symbolHistory = new RecentHistory({
            settings: this._settings,
            storage: this._storage,
            filename: 'symbol-history.json',
            sizeKey: 'symbol-history-size',
            valueKey: 'char',
        });

        this._pickingColor = false;
        this._pickDelayId = 0;
        this._activePickPixel = null;

        this._drawer = new BoardDrawer({
            extensionPath: this.path,
            settings: this._settings,
            storage: this._storage,
            clipboardManager: this._clipboard,
            emojiHistory: this._emojiHistory,
            emoticonHistory: this._emoticonHistory,
            symbolHistory: this._symbolHistory,
            gettext: this._,
            onOpenPrefs: () => this.openPreferences(),
            onCopyColor: () => this._pickScreenColor(),
        });

        this._indicator = null;
        this._syncPanelIndicator();

        this._indicatorSignalId = this._settings.connect('changed::show-panel-indicator', () => {
            this._syncPanelIndicator();
        });

        this._persistSignalId = this._settings.connect('changed::persist-history', () => {
            if (this._settings.get_boolean('persist-history')) {
                this._storage.flushAllToDisk(
                    this._clipboard.items,
                    this._emojiHistory.items,
                    this._emoticonHistory.items,
                    this._symbolHistory.items
                );
            } else {
                this._storage.wipePersistentData();
            }
        });

        this._registerShortcuts();
    }

    _syncPanelIndicator() {
        const shouldShow = this._settings.get_boolean('show-panel-indicator');
        if (shouldShow && !this._indicator) {
            this._indicator = new BoardPanelIndicator({
                extensionPath: this.path,
                clipboardManager: this._clipboard,
                drawer: this._drawer,
                gettext: this._,
                onOpenPrefs: () => this.openPreferences(),
            });
            Main.panel.addToStatusArea(this.uuid, this._indicator, 1, 'right');
        } else if (!shouldShow && this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }

    _registerShortcuts() {
        const mode = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
        const bindings = [
            ['shortcut-toggle-board', () => this._drawer?.toggle('clipboard')],
            ['shortcut-open-emoji', () => this._drawer?.toggle('emoji')],
            ['shortcut-open-emoticon', () => this._drawer?.toggle('emoticon')],
            ['shortcut-open-symbol', () => this._drawer?.toggle('symbol')],
            ['shortcut-toggle-incognito', () => {
                if (!this._clipboard)
                    return;
                const active = this._clipboard.toggleIncognito();
                if (this._drawer?.isOpen)
                    this._drawer.showToast(active ? this._('Incognito On') : this._('Incognito Off'));
                else
                    Main.notify('Motherboard', active ? this._('Incognito mode enabled — clipboard paused') : this._('Incognito mode disabled — clipboard active'));
            }],
            ['shortcut-copy-color', () => {
                if (this._settings?.get_boolean('enable-copy-color'))
                    this._pickScreenColor();
            }],
        ];

        this._registeredShortcuts = [];
        for (const [key, handler] of bindings) {
            Main.wm.addKeybinding(key, this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, mode, handler);
            this._registeredShortcuts.push(key);
        }
    }

    _unregisterShortcuts() {
        for (const key of (this._registeredShortcuts || []))
            Main.wm.removeKeybinding(key);
        this._registeredShortcuts = [];
    }

    _pickScreenColor() {
        if (this._pickingColor || this._pickDelayId)
            return;

        if (this._drawer?.isOpen)
            this._drawer.close({ immediate: true });

        // Wait briefly so the drawer unmaps before PickPixel samples under the pointer
        this._pickDelayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            this._pickDelayId = 0;
            if (!this._settings || !this._clipboard)
                return GLib.SOURCE_REMOVE;

            this._pickingColor = true;
            try {
                const screenshot = new Shell.Screenshot();
                const pickPixel = new Screenshot.PickPixel(screenshot);
                this._activePickPixel = pickPixel;

                pickPixel.pickAsync().then(color => {
                    this._pickingColor = false;
                    this._activePickPixel = null;
                    if (!color || !this._clipboard || !this._settings)
                        return;
                    const fmt = this._settings.get_string('color-copy-format') || 'hex';
                    const formatted = formatColorAs({ r: color.red, g: color.green, b: color.blue, a: 1 }, fmt);
                    if (!formatted)
                        return;
                    this._clipboard.copyCapturedText(formatted);
                    Main.notify('Motherboard', this._('Copied %s').replace('%s', formatted));
                }).catch(e => {
                    this._pickingColor = false;
                    this._activePickPixel = null;
                    console.debug(`[Motherboard] Copy Color cancelled or failed: ${e.message}`);
                });
            } catch (e) {
                this._pickingColor = false;
                this._activePickPixel = null;
                console.warn(`[Motherboard] Copy Color failed: ${e.message}`);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        if (this._pickDelayId) {
            GLib.source_remove(this._pickDelayId);
            this._pickDelayId = 0;
        }
        if (this._activePickPixel) {
            try {
                this._activePickPixel._grabHelper?.ungrab();
                this._activePickPixel.destroy?.();
            } catch {
            }
            this._activePickPixel = null;
        }
        this._pickingColor = false;

        this._unregisterShortcuts();

        if (this._indicatorSignalId && this._settings) {
            this._settings.disconnect(this._indicatorSignalId);
            this._indicatorSignalId = 0;
        }
        if (this._persistSignalId && this._settings) {
            this._settings.disconnect(this._persistSignalId);
            this._persistSignalId = 0;
        }

        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }

        if (this._drawer) {
            this._drawer.destroy();
            this._drawer = null;
        }

        if (this._symbolHistory) {
            this._symbolHistory.destroy();
            this._symbolHistory = null;
        }

        if (this._emoticonHistory) {
            this._emoticonHistory.destroy();
            this._emoticonHistory = null;
        }

        if (this._emojiHistory) {
            this._emojiHistory.destroy();
            this._emojiHistory = null;
        }

        if (this._clipboard) {
            this._clipboard.destroy();
            this._clipboard = null;
        }

        if (this._storage) {
            this._storage.destroy();
            this._storage = null;
        }

        this._settings = null;
        this._ = null;
    }
}
