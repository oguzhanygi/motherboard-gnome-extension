import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import { EventEmitter } from 'resource:///org/gnome/shell/misc/signals.js';

import { classifyText, stripTextFormatting, trimText } from './contentUtils.js';

Gio._promisify(Meta.Selection.prototype, 'transfer_async');

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;

const AUTO_PASTE_BLOCKING_MODS =
    Clutter.ModifierType.SHIFT_MASK |
    Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.MOD1_MASK |
    Clutter.ModifierType.MOD4_MASK;

const FILE_MIMETYPES = ['x-special/gnome-copied-files', 'text/uri-list'];

// In order of preference
const IMAGE_EXTENSIONS = {
    'image/gif': 'gif',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/jpeg': 'jpg',
    'image/bmp': 'bmp',
    'image/tiff': 'tiff',
};

const MAX_DETECTED_PATHS = 20;

// Matched as substrings of the window class; these paste with Ctrl+Shift+V
const TERMINAL_WM_CLASSES = [
    'gnome-terminal',
    'org.gnome.terminal',
    'org.gnome.console',
    'ptyxis',
    'kgx',
    'alacritty',
    'kitty',
    'wezterm',
    'foot',
    'konsole',
    'tilix',
    'terminator',
    'ghostty',
    'xterm',
    'urxvt',
    'blackbox',
    'warp',
    'guake',
    'yakuake',
    'sakura',
    'st-256color',
    'rio',
    'contour',
    'hyper',
    'tabby',
    'zutty',
];

function sha256(text) {
    return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, text, -1);
}

function getImageSize(bytes) {
    try {
        const loader = new GdkPixbuf.PixbufLoader();
        loader.write_bytes(bytes);
        loader.close();
        const pixbuf = loader.get_pixbuf();
        return { width: pixbuf.get_width(), height: pixbuf.get_height() };
    } catch {
        return { width: 0, height: 0 };
    }
}

export class ClipboardManager extends EventEmitter {
    constructor(settings, storage) {
        super();
        this._settings = settings;
        this._storage = storage;
        this._clipboard = St.Clipboard.get_default();
        this._selection = global.display.get_selection();
        this._cancellable = new Gio.Cancellable();

        this.items = [];
        this._isSelfCopy = false;
        this._captureTimerId = 0;
        this._incognitoTimerId = 0;
        this._expiryTimerId = 0;
        this._pasteTimerId = 0;
        this._virtualKeyboard = null;

        this._settings.connectObject(
            'changed::history-size', () => this._commit(),
            'changed::incognito-mode', () => this._syncIncognitoTimer(),
            'changed::incognito-timeout-minutes', () => this._syncIncognitoTimer(),
            'changed::auto-clear-hours', () => {
                this._commit();
                this._syncExpiryTimer();
            },
            this
        );
        this._syncIncognitoTimer();
        this._syncExpiryTimer();
        this._load();
    }

    get incognito() {
        return this._settings.get_boolean('incognito-mode');
    }

    toggleIncognito() {
        this._settings.set_boolean('incognito-mode', !this.incognito);
        return this.incognito;
    }

    async _load() {
        const items = await this._storage.loadHistory('clipboard.json');
        if (this._cancellable.is_cancelled())
            return;

        this.items = items.filter(i => i.type !== 'image' || this._storage.hasImage(i.imageFile));
        if (this._applyLimits())
            this.save();
        this.emit('changed');

        this._selection.connectObject('owner-changed', (_selection, type) => {
            if (type === CLIPBOARD && !this._isSelfCopy)
                this._queueCapture();
        }, this);
    }

    save() {
        this._storage.saveHistory('clipboard.json', this.items);
        this._storage.pruneImages(new Set(this.items.map(i => i.imageFile)));
    }

    // Drops expired and surplus unpinned items; returns whether anything was removed
    _applyLimits() {
        const hours = this._settings.get_int('auto-clear-hours');
        const cutoff = hours > 0 ? Date.now() - hours * 3600 * 1000 : 0;
        const maxUnpinned = this._settings.get_int('history-size');
        const previousCount = this.items.length;
        let unpinned = 0;

        this.items = this.items.filter(i => i.pinned || (i.timestamp >= cutoff && ++unpinned <= maxUnpinned));
        return this.items.length !== previousCount;
    }

    _commit() {
        this._applyLimits();
        this.save();
        this.emit('changed');
    }

    _syncIncognitoTimer() {
        if (this._incognitoTimerId)
            GLib.Source.remove(this._incognitoTimerId);
        this._incognitoTimerId = 0;

        const minutes = this._settings.get_int('incognito-timeout-minutes');
        if (!this.incognito || minutes === 0)
            return;

        this._incognitoTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, minutes * 60, () => {
            this._incognitoTimerId = 0;
            this._settings.set_boolean('incognito-mode', false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncExpiryTimer() {
        if (this._expiryTimerId)
            GLib.Source.remove(this._expiryTimerId);
        this._expiryTimerId = 0;

        if (this._settings.get_int('auto-clear-hours') === 0)
            return;

        this._expiryTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 300, () => {
            if (this._applyLimits())
                this._commit();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _cancelCapture() {
        if (this._captureTimerId)
            GLib.Source.remove(this._captureTimerId);
        this._captureTimerId = 0;
    }

    // Apps often claim the selection several times per copy, so wait until it settles
    _queueCapture() {
        this._cancelCapture();
        this._captureTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 65, () => {
            this._captureTimerId = 0;
            this._capture().catch(e => console.debug(`[Motherboard] Clipboard capture skipped: ${e.message}`));
            return GLib.SOURCE_REMOVE;
        });
    }

    async _capture() {
        if (this.incognito || this._isFocusedAppExcluded())
            return;

        const mimetypes = this._selection.get_mimetypes(CLIPBOARD);

        const fileMimetype = FILE_MIMETYPES.find(m => mimetypes.includes(m));
        if (fileMimetype) {
            const bytes = await this._readSelection(fileMimetype);
            const files = new TextDecoder().decode(bytes.get_data())
                .split('\n')
                .map(line => Gio.File.new_for_uri(line.trim()))
                .filter(file => file.get_path()); // also skips comments and the "copy"/"cut" header
            if (files.length > 0)
                this._addFiles(files);
            return;
        }

        const imageMimetype = Object.keys(IMAGE_EXTENSIONS).find(m => mimetypes.includes(m)) ??
            mimetypes.find(m => m.startsWith('image/') && !m.includes('svg'));
        if (imageMimetype) {
            this._addImage(imageMimetype, await this._readSelection(imageMimetype));
            return;
        }

        this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => {
            if (text?.trim() && !this._cancellable.is_cancelled())
                this._addText(text, this._getFocusedAppName());
        });
    }

    async _readSelection(mimetype) {
        const stream = Gio.MemoryOutputStream.new_resizable();
        await this._selection.transfer_async(CLIPBOARD, mimetype, -1, stream, this._cancellable);
        stream.close(null);
        return stream.steal_as_bytes();
    }

    _addImage(mimeType, bytes) {
        const byteSize = bytes.get_size();
        if (byteSize === 0 || byteSize > this._settings.get_int('max-image-size-mb') * 1024 * 1024)
            return;

        const digest = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
        const extension = IMAGE_EXTENSIONS[mimeType] ?? 'png';
        const imageFile = `${digest}.${extension}`;
        this._storage.saveImage(imageFile, bytes);

        this._insert({
            hash: `image:${digest}`,
            type: 'image',
            subtype: extension.toUpperCase(),
            mimeType,
            imageFile,
            ...getImageSize(bytes),
            byteSize,
            sourceApp: this._getFocusedAppName(),
        });
    }

    _addText(text, sourceApp) {
        const files = this._settings.get_boolean('detect-file-paths') ? this._parseFilePaths(text) : [];
        if (files.length > 0) {
            this._addFiles(files);
            return;
        }

        this._insert({
            hash: `text:${sha256(text)}`,
            type: 'text',
            subtype: classifyText(text),
            text,
            charCount: text.length,
            lineCount: text.split('\n').length,
            sourceApp,
        });
    }

    // Returns the files if every line of the text is the path or URI of an existing local file
    _parseFilePaths(text) {
        const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
        if (lines.length > MAX_DETECTED_PATHS)
            return [];

        const files = [];
        for (const line of lines) {
            const path = line.replace(/^(["'])(.*)\1$/, '$2');
            let file;
            if (path.startsWith('file://'))
                file = Gio.File.new_for_uri(path);
            else if (/^~?\/(?!\/)/.test(path))
                file = Gio.File.new_for_path(path.replace(/^~/, GLib.get_home_dir()));

            if (!file?.query_exists(null))
                return [];
            files.push(file);
        }
        return files;
    }

    _addFiles(files) {
        const [primary] = files;
        let info = null;
        try {
            info = primary.query_info(
                'standard::display-name,standard::size,standard::type,standard::content-type,standard::icon',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
        } catch {
            // Copied file no longer exists
        }

        const uris = files.map(f => f.get_uri());
        const isDirectory = info?.get_file_type() === Gio.FileType.DIRECTORY;
        const contentType = info?.get_content_type() ?? 'application/octet-stream';

        this._insert({
            hash: `file:${sha256([...uris].sort().join('\n'))}`,
            type: 'file',
            uris,
            paths: files.map(f => f.get_path()),
            displayName: info?.get_display_name() ?? primary.get_basename(),
            parentDir: GLib.path_get_dirname(primary.get_path()),
            fileSize: info?.get_size() ?? 0,
            isDirectory,
            contentType,
            iconName: info?.get_icon().get_names()[0] ?? 'text-x-generic-symbolic',
            isImage: contentType.startsWith('image/') && !contentType.includes('svg'),
            sourceApp: this._getFocusedAppName(),
        });
    }

    _insert(item) {
        const existing = this.items.find(i => i.hash === item.hash);
        item.pinned = existing?.pinned ?? false;
        this._moveToTop(item, existing);
        this.emit('captured');
    }

    _moveToTop(item, replaced = item) {
        item.timestamp = Date.now();
        this.items = [item, ...this.items.filter(i => i !== replaced)];
        this._commit();
    }

    _isFocusedAppExcluded() {
        const win = global.display.focus_window;
        if (!win || !this._settings.get_boolean('enable-app-exclusions'))
            return false;

        const app = Shell.WindowTracker.get_default().get_window_app(win);
        const identifiers = [app?.get_name(), app?.get_id(), win.get_wm_class(), win.get_wm_class_instance()]
            .filter(Boolean)
            .map(s => s.toLowerCase());

        return this._settings.get_strv('excluded-apps')
            .some(name => identifiers.some(id => id.includes(name.toLowerCase())));
    }

    _getFocusedAppName() {
        const win = global.display.focus_window;
        if (!win || !this._settings.get_boolean('track-source-app'))
            return null;

        const app = Shell.WindowTracker.get_default().get_window_app(win);
        const name = app?.get_name() ?? win.get_wm_class();
        // Windows without a .desktop file only have an ID like com.example.App
        return name?.replace(/^[\w-]+(?:\.[\w-]+)+\.([\w-]+)$/, '$1') ?? null;
    }

    // Runs a function that sets the clipboard, without capturing the result as a new item.
    // Mutter emits owner-changed synchronously, so a flag is enough.
    _selfCopy(setClipboard) {
        this._cancelCapture();
        this._isSelfCopy = true;
        setClipboard();
        this._isSelfCopy = false;
    }

    copyText(text) {
        this._selfCopy(() => this._clipboard.set_text(St.ClipboardType.CLIPBOARD, text));
    }

    _copyBytes(mimetype, bytes) {
        this._selfCopy(() => this._clipboard.set_content(St.ClipboardType.CLIPBOARD, mimetype, bytes));
    }

    // Copies text that did not come from the history and records it there
    copyAndRecordText(text) {
        this.copyText(text);
        if (!this.incognito)
            this._addText(text, null);
    }

    async copyItem(item, { asPath = false, textTransform = null } = {}) {
        if (item.type === 'image') {
            const bytes = await this._storage.getImageBytes(item.imageFile);
            if (!bytes || this._cancellable.is_cancelled())
                return false;
            this._copyBytes(item.mimeType, bytes);
        } else if (item.type === 'file') {
            if (asPath)
                this.copyText(item.paths.join('\n'));
            else
                this._copyBytes('text/uri-list', new TextEncoder().encode(`${item.uris.join('\r\n')}\r\n`));
        } else if (textTransform === 'plain') {
            this.copyText(stripTextFormatting(item.text));
        } else if (textTransform === 'trim') {
            this.copyText(trimText(item.text));
        } else {
            this.copyText(item.text);
        }

        if (this.items.indexOf(item) > 0)
            this._moveToTop(item);
        return true;
    }

    togglePin(item) {
        item.pinned = !item.pinned;
        this._commit();
    }

    deleteItem(item) {
        this.items = this.items.filter(i => i !== item);
        this._commit();
    }

    clear() {
        this.items = this.items.filter(i => i.pinned);
        this._commit();
    }

    _schedulePasteStep(delayMs, step) {
        if (this._pasteTimerId)
            GLib.Source.remove(this._pasteTimerId);
        this._pasteTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._pasteTimerId = 0;
            step();
            return GLib.SOURCE_REMOVE;
        });
    }

    triggerAutoPaste() {
        if (!this._settings.get_boolean('auto-paste'))
            return;

        // Give the focus change and the new selection time to reach the app, then wait for held
        // modifiers (e.g. from Shift+Enter or Ctrl+1) to be released so it receives a clean Ctrl+V.
        const deadline = GLib.get_monotonic_time() + 1200 * 1000;
        const attemptPaste = () => {
            const [, , mods] = global.get_pointer();
            if ((mods & AUTO_PASTE_BLOCKING_MODS) && GLib.get_monotonic_time() < deadline)
                this._schedulePasteStep(25, attemptPaste);
            else
                this._sendPasteShortcut();
        };
        this._schedulePasteStep(140, attemptPaste);
    }

    _sendPasteShortcut() {
        this._virtualKeyboard ??= global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

        const send = (state, ...keyvals) => {
            for (const keyval of keyvals)
                this._virtualKeyboard.notify_keyval(GLib.get_monotonic_time(), keyval, state);
        };
        const { PRESSED, RELEASED } = Clutter.KeyState;
        const modifiers = this._isTerminalFocused()
            ? [Clutter.KEY_Control_L, Clutter.KEY_Shift_L]
            : [Clutter.KEY_Control_L];

        // Staggered so that the app sees the modifiers before the key
        send(PRESSED, ...modifiers);
        this._schedulePasteStep(24, () => {
            send(PRESSED, Clutter.KEY_v);
            this._schedulePasteStep(28, () => {
                send(RELEASED, Clutter.KEY_v);
                this._schedulePasteStep(20, () => send(RELEASED, ...modifiers.reverse()));
            });
        });
    }

    _isTerminalFocused() {
        const win = global.display.focus_window;
        const ids = `${win?.get_wm_class()} ${win?.get_wm_class_instance()}`.toLowerCase();
        return TERMINAL_WM_CLASSES.some(t => ids.includes(t));
    }

    destroy() {
        this._cancellable.cancel();
        this._settings.disconnectObject(this);
        this._selection.disconnectObject(this);

        this._cancelCapture();
        for (const id of [this._incognitoTimerId, this._expiryTimerId, this._pasteTimerId]) {
            if (id)
                GLib.Source.remove(id);
        }
        this._virtualKeyboard = null;
    }
}
