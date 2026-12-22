import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { classifyText, parseEmail, stripTextFormatting, trimText } from './contentUtils.js';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8');
const AUTO_PASTE_BLOCKING_MODS =
    Clutter.ModifierType.SHIFT_MASK |
    Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.MOD1_MASK |
    Clutter.ModifierType.MOD4_MASK;

const IMAGE_MIME_PRIORITY = [
    'image/gif',
    'image/png',
    'image/webp',
    'image/jpeg',
    'image/bmp',
    'image/tiff',
];

const MIME_TO_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/tiff': 'tiff',
};

const TERMINAL_WM_CLASSES = [
    'gnome-terminal',
    'org.gnome.terminal',
    'org.gnome.console',
    'org.gnome.ptyxis',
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
    'com.mitchellh.ghostty',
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

const _appNameCache = new Map();

export function prettifyAppName(rawName) {
    if (!rawName || typeof rawName !== 'string')
        return null;

    const trimmed = rawName.trim();
    if (!trimmed)
        return null;

    if (_appNameCache.has(trimmed))
        return _appNameCache.get(trimmed);

    let resolved = trimmed;

    // Try resolving via GNOME Shell's AppSystem (turns e.g. com.microsoft.VSCode into "Visual Studio Code")
    const appSystem = Shell.AppSystem.get_default();
    const candidates = [
        `${trimmed}.desktop`,
        `${trimmed.toLowerCase()}.desktop`,
    ];
    let found = null;
    for (const id of candidates) {
        const app = appSystem.lookup_app(id);
        if (app) {
            const pretty = app.get_name();
            if (pretty) {
                found = pretty;
                break;
            }
        }
    }
    if (!found) {
        const byWm = appSystem.lookup_startup_wmclass(trimmed);
        if (byWm)
            found = byWm.get_name();
    }
    if (found)
        resolved = found;

    // Fallback for reverse-DNS package IDs (e.g. com.microsoft.VSCode -> VSCode)
    if (resolved === trimmed && /^[a-z0-9_-]+(\.[a-z0-9_-]+){2,}$/i.test(trimmed)) {
        const last = trimmed.split('.').pop();
        if (last)
            resolved = last;
    }

    if (_appNameCache.size > 128)
        _appNameCache.clear();
    _appNameCache.set(trimmed, resolved);
    return resolved;
}

export class ClipboardManager {
    constructor(settings, storage) {
        this._settings = settings;
        this._storage = storage;
        this._clipboard = St.Clipboard.get_default();
        this._selection = global.display.get_selection();
        this._cancellable = new Gio.Cancellable();

        this._items = [];
        this._pendingLoad = true;
        this._listeners = new Set();
        this._capturedListeners = new Set();
        this._incognitoListeners = new Set();

        this._ignoreSelfCopy = false;
        this._ignoreResetId = 0;
        this._debounceId = 0;
        this._incognitoTimerId = 0;
        this._autoClearTimerId = 0;
        this._pasteTimerIds = new Set();
        this._virtualKeyboard = null;

        this._loadFromStorage();
        this._syncIncognitoTimer();
        this._syncAutoClearTimer();

        this._ownerChangedId = this._selection.connect(
            'owner-changed',
            this._onOwnerChanged.bind(this)
        );

        this._settingsSignalIds = [
            this._settings.connect('changed::history-size', () => {
                this._trimHistory();
                this._saveToStorage();
                this._emitChanged();
            }),
            this._settings.connect('changed::incognito-mode', () => {
                const state = this.incognito;
                this._syncIncognitoTimer();
                for (const cb of this._incognitoListeners)
                    cb(state);
            }),
            this._settings.connect('changed::incognito-timeout-minutes', () => {
                this._syncIncognitoTimer();
            }),
            this._settings.connect('changed::auto-clear-hours', () => {
                this.pruneExpired();
                this._syncAutoClearTimer();
            }),
        ];
    }

    get items() {
        return this._items;
    }

    get incognito() {
        return this._settings.get_boolean('incognito-mode');
    }

    set incognito(value) {
        this._settings.set_boolean('incognito-mode', Boolean(value));
    }

    toggleIncognito() {
        this.incognito = !this.incognito;
        return this.incognito;
    }

    onChanged(callback) {
        this._listeners.add(callback);
        return () => this._listeners.delete(callback);
    }

    onCaptured(callback) {
        this._capturedListeners.add(callback);
        return () => this._capturedListeners.delete(callback);
    }

    onIncognitoChanged(callback) {
        this._incognitoListeners.add(callback);
        return () => this._incognitoListeners.delete(callback);
    }

    _emitChanged() {
        for (const cb of this._listeners)
            cb(this._items);
    }

    async _loadFromStorage() {
        const loaded = await this._storage.loadJsonAsync('clipboard.json', []);
        if (!this._pendingLoad || this._cancellable.is_cancelled() || !Array.isArray(loaded)) {
            this._pendingLoad = false;
            return;
        }
        this._pendingLoad = false;

        // Validate entries, drop broken image references, and backfill text subtypes once
        const validLoaded = loaded.filter(item => {
            if (!item || typeof item !== 'object' || !item.id || !item.type)
                return false;
            if (item.type === 'image') {
                const path = this._storage.getImagePath(item.imageFile);
                return Boolean(path && Gio.File.new_for_path(path).query_exists(null));
            }
            if (item.type === 'text' && (!item.subtype || item.subtype === 'text') && typeof item.text === 'string') {
                const subtype = classifyText(item.text);
                if (subtype !== 'text') {
                    const trimmed = item.text.trim();
                    item.subtype = subtype;
                    if (!item.domain)
                        item.domain = this._extractDomain(subtype, trimmed);
                    if (subtype === 'color' && !item.colorValue)
                        item.colorValue = trimmed;
                }
            }
            return true;
        });

        const hadLocalItems = this._items.length > 0;
        const existingHashes = new Set(this._items.map(i => i.hash));
        this._items = this._items.concat(validLoaded.filter(i => !existingHashes.has(i.hash)));
        this._trimHistory();
        this.pruneExpired(false);
        if (hadLocalItems)
            this._saveToStorage();
        this._emitChanged();
    }

    _syncIncognitoTimer() {
        if (this._incognitoTimerId) {
            GLib.Source.remove(this._incognitoTimerId);
            this._incognitoTimerId = 0;
        }
        if (!this.incognito)
            return;

        const mins = this._settings.get_int('incognito-timeout-minutes');
        if (mins <= 0)
            return;

        this._incognitoTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, mins * 60, () => {
            this._incognitoTimerId = 0;
            if (this.incognito)
                this.incognito = false;
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncAutoClearTimer() {
        if (this._autoClearTimerId) {
            GLib.Source.remove(this._autoClearTimerId);
            this._autoClearTimerId = 0;
        }
        const hours = this._settings.get_int('auto-clear-hours');
        if (hours <= 0)
            return;

        this._autoClearTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 300, () => {
            this.pruneExpired();
            return GLib.SOURCE_CONTINUE;
        });
    }

    pruneExpired(emit = true) {
        const hours = this._settings.get_int('auto-clear-hours');
        if (hours <= 0)
            return;

        const cutoff = Date.now() - hours * 3600 * 1000;
        let removed = false;
        const kept = [];

        for (const item of this._items) {
            if (item.pinned || (item.timestamp || 0) >= cutoff) {
                kept.push(item);
            } else {
                removed = true;
                if (item.type === 'image' && item.imageFile)
                    this._storage.deleteImage(item.imageFile);
            }
        }

        if (removed) {
            this._items = kept;
            this._saveToStorage();
            if (emit)
                this._emitChanged();
        }
    }

    _saveToStorage() {
        if (this._pendingLoad)
            return;
        this._storage.saveJsonAsync('clipboard.json', this._items);
        const activeImages = this._items
            .filter(i => i.type === 'image' && i.imageFile)
            .map(i => i.imageFile);
        this._storage.pruneOrphanImages(activeImages);
    }

    _onOwnerChanged(_selection, selectionType, _source) {
        if (selectionType !== Meta.SelectionType.SELECTION_CLIPBOARD)
            return;

        if (this.incognito)
            return;

        if (this._ignoreSelfCopy)
            return;

        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = 0;
        }

        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 65, () => {
            this._debounceId = 0;
            this._captureClipboard();
            return GLib.SOURCE_REMOVE;
        });
    }

    _captureClipboard() {
        if (this.incognito || this._ignoreSelfCopy)
            return;

        if (this._isFocusedAppExcluded())
            return;

        const mimetypes = this._selection.get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD) || [];
        if (mimetypes.length === 0)
            return;

        // 1. Check for file copies first
        if (mimetypes.includes('x-special/gnome-copied-files')) {
            this._transferBytes('x-special/gnome-copied-files', bytes => {
                if (bytes)
                    this._handleUriPayload(TEXT_DECODER.decode(bytes.get_data()), true);
            });
            return;
        }

        if (mimetypes.includes('text/uri-list')) {
            this._transferBytes('text/uri-list', bytes => {
                if (bytes)
                    this._handleUriPayload(TEXT_DECODER.decode(bytes.get_data()), false);
            });
            return;
        }

        // 2. Check for images
        const imageMime = IMAGE_MIME_PRIORITY.find(m => mimetypes.includes(m))
            ?? mimetypes.find(m => m.startsWith('image/') && !m.includes('svg'));

        if (imageMime) {
            this._transferBytes(imageMime, bytes => {
                if (bytes)
                    this._handleImagePayload(imageMime, bytes);
            });
            return;
        }

        // 3. Fallback to plain text
        const hasText = mimetypes.some(m =>
            m === 'text/plain;charset=utf-8' ||
            m === 'text/plain' ||
            m === 'UTF8_STRING' ||
            m === 'STRING'
        );

        if (hasText) {
            this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                if (this.incognito || this._ignoreSelfCopy)
                    return;
                if (text && text.length > 0)
                    this._handleTextPayload(text);
            });
        }
    }

    _transferBytes(mimetype, callback) {
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            this._selection.transfer_async(
                Meta.SelectionType.SELECTION_CLIPBOARD,
                mimetype,
                -1,
                stream,
                this._cancellable,
                (sel, res) => {
                    try {
                        sel.transfer_finish(res);
                        stream.close(null);
                        const bytes = stream.steal_as_bytes();
                        if (bytes && bytes.get_size() > 0)
                            callback(bytes);
                    } catch (e) {
                        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                            console.debug(`[Motherboard] Clipboard transfer (${mimetype}) skipped: ${e.message}`);
                    }
                }
            );
        } catch (e) {
            console.debug(`[Motherboard] Failed to start transfer (${mimetype}): ${e.message}`);
        }
    }

    _handleUriPayload(rawText, isGnomeCopiedFiles) {
        if (!rawText)
            return;

        const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        let startIndex = 0;
        if (isGnomeCopiedFiles && lines.length > 0 && (lines[0] === 'copy' || lines[0] === 'cut'))
            startIndex = 1;

        const uris = [];
        const paths = [];

        for (let i = startIndex; i < lines.length; i++) {
            const line = lines[i];
            if (line.startsWith('#'))
                continue;
            try {
                const file = Gio.File.new_for_uri(line);
                const path = file.get_path();
                if (path) {
                    uris.push(file.get_uri());
                    paths.push(path);
                }
            } catch {
                // Skip invalid URI lines
            }
        }

        if (uris.length === 0)
            return;

        this._addFileEntry(uris, paths, false);
    }

    _handleImagePayload(mimeType, bytes) {
        const maxBytes = this._settings.get_int('max-image-size-mb') * 1024 * 1024;
        const size = bytes.get_size();
        if (size === 0 || size > maxBytes)
            return;

        const digest = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
        const ext = MIME_TO_EXT[mimeType] ?? 'png';
        const imageFile = `${digest}.${ext}`;

        const { width, height } = this._decodeImageDimensions(mimeType, bytes);

        this._storage.saveImage(imageFile, bytes);

        const hash = `image:${digest}`;
        const entry = {
            id: this._makeId(),
            hash,
            type: 'image',
            subtype: ext.toUpperCase(),
            mimeType,
            imageFile,
            width,
            height,
            byteSize: size,
            timestamp: Date.now(),
            pinned: false,
            sourceApp: this._getFocusedAppName(),
        };

        this._insertEntry(entry);
    }

    _handleTextPayload(text, sourceApp = undefined) {
        if (!text || text.trim().length === 0)
            return;

        // Detect copied local file paths if enabled
        if (this._settings.get_boolean('detect-file-paths')) {
            const detectedFiles = this._detectLocalFilePaths(text);
            if (detectedFiles) {
                this._addFileEntry(detectedFiles.uris, detectedFiles.paths, true);
                return;
            }
        }

        const subtype = classifyText(text);
        const trimmed = text.trim();
        const domain = this._extractDomain(subtype, trimmed);

        const digest = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, text, -1);
        const hash = `text:${digest}`;

        const entry = {
            id: this._makeId(),
            hash,
            type: 'text',
            subtype,
            text,
            domain,
            colorValue: subtype === 'color' ? trimmed : null,
            charCount: text.length,
            lineCount: text.split(/\r?\n/).length,
            timestamp: Date.now(),
            pinned: false,
            sourceApp: sourceApp !== undefined ? sourceApp : this._getFocusedAppName(),
        };

        this._insertEntry(entry);
    }

    _detectLocalFilePaths(text) {
        const rawLines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (rawLines.length === 0 || rawLines.length > 20)
            return null;

        const homeDir = GLib.get_home_dir();
        const uris = [];
        const paths = [];

        for (let line of rawLines) {
            // Strip matching surrounding quotes (e.g., copied from terminals)
            if ((line.startsWith('"') && line.endsWith('"')) ||
                (line.startsWith("'") && line.endsWith("'"))) {
                line = line.slice(1, -1);
            }

            if (!line || line.length > 1024)
                return null;

            let file = null;
            if (line.startsWith('file://')) {
                try {
                    file = Gio.File.new_for_uri(line);
                } catch {
                    return null;
                }
            } else if (line.startsWith('~/')) {
                const expanded = GLib.build_filenamev([homeDir, line.slice(2)]);
                file = Gio.File.new_for_path(expanded);
            } else if (line.startsWith('/') && !line.startsWith('//')) {
                file = Gio.File.new_for_path(line);
            } else {
                return null;
            }

            const resolvedPath = file.get_path();
            if (!resolvedPath || !file.query_exists(null))
                return null;

            uris.push(file.get_uri());
            paths.push(resolvedPath);
        }

        return { uris, paths };
    }

    _addFileEntry(uris, paths, fromPathText) {
        const primaryPath = paths[0];
        const primaryFile = Gio.File.new_for_path(primaryPath);
        let displayName = GLib.path_get_basename(primaryPath);
        let parentDir = GLib.path_get_dirname(primaryPath);
        let fileSize = 0;
        let isDirectory = false;
        let contentType = 'application/octet-stream';
        let iconName = 'text-x-generic-symbolic';
        let isImage = false;

        try {
            if (primaryFile.query_exists(null)) {
                const info = primaryFile.query_info(
                    'standard::display-name,standard::size,standard::type,standard::content-type,standard::icon',
                    Gio.FileQueryInfoFlags.NONE,
                    null
                );
                displayName = info.get_display_name() || displayName;
                fileSize = info.get_size();
                isDirectory = info.get_file_type() === Gio.FileType.DIRECTORY;
                contentType = info.get_content_type() || contentType;
                isImage = !isDirectory && contentType.startsWith('image/') && !contentType.includes('svg');
                const icon = info.get_icon();
                if (icon instanceof Gio.ThemedIcon) {
                    const names = icon.get_names();
                    if (names && names.length > 0)
                        iconName = names[0];
                } else if (isDirectory) {
                    iconName = 'folder-symbolic';
                }
            }
        } catch {
            // Fall back to basename
        }

        const keyMaterial = uris.slice().sort().join('\n');
        const digest = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, keyMaterial, -1);

        const entry = {
            id: this._makeId(),
            hash: `file:${digest}`,
            type: 'file',
            subtype: isDirectory ? 'folder' : (isImage ? 'image-file' : 'file'),
            uris,
            paths,
            displayName,
            parentDir,
            fileSize,
            isDirectory,
            contentType,
            iconName,
            isImage,
            fromPathText,
            timestamp: Date.now(),
            pinned: false,
            sourceApp: this._getFocusedAppName(),
        };

        this._insertEntry(entry);
    }

    _decodeImageDimensions(mimeType, bytes) {
        const loaders = [
            () => GdkPixbuf.PixbufLoader.new_with_mime_type(mimeType),
            () => new GdkPixbuf.PixbufLoader(),
        ];
        for (const makeLoader of loaders) {
            try {
                const loader = makeLoader();
                loader.write_bytes(bytes);
                loader.close();
                const pixbuf = loader.get_pixbuf();
                if (pixbuf)
                    return { width: pixbuf.get_width(), height: pixbuf.get_height() };
            } catch {
                // Try fallback loader
            }
        }
        return { width: 0, height: 0 };
    }

    _extractDomain(subtype, trimmed) {
        if (subtype === 'link') {
            const match = trimmed.match(/^https?:\/\/([^/?#]+)/i);
            return match ? match[1] : null;
        }
        if (subtype === 'email')
            return parseEmail(trimmed)?.domain || null;
        return null;
    }

    _isFocusedAppExcluded() {
        if (!this._settings.get_boolean('enable-app-exclusions'))
            return false;

        const excluded = this._settings.get_strv('excluded-apps')
            .map(s => s.trim().toLowerCase())
            .filter(Boolean);
        if (excluded.length === 0)
            return false;

        const win = global.display.focus_window;
        if (!win)
            return false;

        const identifiers = [];
        const app = Shell.WindowTracker.get_default().get_window_app(win);
        if (app) {
            if (app.get_name())
                identifiers.push(app.get_name().toLowerCase());
            if (app.get_id())
                identifiers.push(app.get_id().toLowerCase());
        }
        if (win.get_wm_class())
            identifiers.push(win.get_wm_class().toLowerCase());
        if (win.get_wm_class_instance())
            identifiers.push(win.get_wm_class_instance().toLowerCase());

        return excluded.some(pattern =>
            identifiers.some(id => id.includes(pattern))
        );
    }

    _getFocusedAppName() {
        if (!this._settings.get_boolean('track-source-app'))
            return null;

        const win = global.display.focus_window;
        if (!win)
            return null;

        const app = Shell.WindowTracker.get_default().get_window_app(win);
        if (app) {
            const name = app.get_name();
            if (name)
                return name;
        }

        const wmClass = win.get_wm_class();
        if (wmClass)
            return prettifyAppName(wmClass);

        return win.get_title() || null;
    }

    _makeId() {
        return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }

    _insertEntry(entry) {
        const existingIndex = this._items.findIndex(i => i.hash === entry.hash);
        if (existingIndex !== -1) {
            const existing = this._items[existingIndex];
            entry.pinned = existing.pinned;
            entry.id = existing.id;
            this._items.splice(existingIndex, 1);
        }

        this._items.unshift(entry);
        this._trimHistory();
        this._saveToStorage();
        this._emitChanged();
        for (const cb of this._capturedListeners)
            cb(entry);
    }

    _trimHistory() {
        const maxUnpinned = this._settings.get_int('history-size');
        let unpinnedCount = 0;
        const kept = [];

        for (const item of this._items) {
            if (item.pinned) {
                kept.push(item);
            } else {
                unpinnedCount++;
                if (unpinnedCount <= maxUnpinned) {
                    kept.push(item);
                } else if (item.type === 'image' && item.imageFile) {
                    this._storage.deleteImage(item.imageFile);
                }
            }
        }
        this._items = kept;
    }

    _armSelfCopyGuard() {
        this._ignoreSelfCopy = true;
        if (this._ignoreResetId) {
            GLib.Source.remove(this._ignoreResetId);
            this._ignoreResetId = 0;
        }
        this._ignoreResetId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 450, () => {
            this._ignoreResetId = 0;
            this._ignoreSelfCopy = false;
            return GLib.SOURCE_REMOVE;
        });
    }

    async copyItem(item, options = {}) {
        const { asPath = false, textTransform = null, moveToTop = true } = options;
        if (!item)
            return false;

        if (item.type === 'text') {
            this._armSelfCopyGuard();
            let payload = item.text;
            if (textTransform === 'plain')
                payload = stripTextFormatting(item.text || '');
            else if (textTransform === 'trim')
                payload = trimText(item.text || '');
            this._clipboard.set_text(St.ClipboardType.CLIPBOARD, payload);
        } else if (item.type === 'file') {
            this._armSelfCopyGuard();
            if (asPath) {
                this._clipboard.set_text(St.ClipboardType.CLIPBOARD, item.paths.join('\n'));
            } else {
                const payload = `${item.uris.join('\r\n')}\r\n`;
                this._clipboard.set_content(
                    St.ClipboardType.CLIPBOARD,
                    'text/uri-list',
                    new GLib.Bytes(TEXT_ENCODER.encode(payload))
                );
            }
        } else if (item.type === 'image') {
            let bytes = this._storage.getCachedImageBytes(item.imageFile);
            if (!bytes)
                bytes = await this._storage.getImageBytesAsync(item.imageFile);
            if (!bytes || this._cancellable.is_cancelled())
                return false;
            this._armSelfCopyGuard();
            this._clipboard.set_content(
                St.ClipboardType.CLIPBOARD,
                item.mimeType || 'image/png',
                bytes
            );
        }

        if (moveToTop) {
            const idx = this._items.findIndex(i => i.id === item.id);
            if (idx > 0) {
                const [found] = this._items.splice(idx, 1);
                found.timestamp = Date.now();
                this._items.unshift(found);
                this._saveToStorage();
                this._emitChanged();
            }
        }

        return true;
    }

    copyRawText(text) {
        if (!text)
            return false;
        this._armSelfCopyGuard();
        this._clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
        return true;
    }

    copyCapturedText(text) {
        if (!text)
            return false;
        const ok = this.copyRawText(text);
        if (ok && !this.incognito)
            this._handleTextPayload(text, null);
        return ok;
    }

    _clearPasteTimers() {
        for (const id of this._pasteTimerIds)
            GLib.Source.remove(id);
        this._pasteTimerIds.clear();
    }

    _schedulePasteStep(delayMs, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._pasteTimerIds.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._pasteTimerIds.add(id);
    }

    triggerAutoPaste(targetWindow = null) {
        if (!this._settings.get_boolean('auto-paste'))
            return;

        this._clearPasteTimers();

        // Wait for Wayland focus (wl_keyboard.enter) + clipboard selection offer to settle,
        // and wait until any held trigger modifier (e.g. Shift from Shift+Enter or Ctrl from Ctrl+1..9)
        // is released so the target app receives a clean Ctrl+V instead of Ctrl+Shift+V.
        const deadline = GLib.get_monotonic_time() + 1200 * 1000;
        const attemptPaste = () => {
            const [, , mods] = global.get_pointer();
            if ((mods & AUTO_PASTE_BLOCKING_MODS) !== 0 && GLib.get_monotonic_time() < deadline) {
                this._schedulePasteStep(25, attemptPaste);
                return;
            }
            this._synthesizePasteKeystroke(targetWindow);
        };

        this._schedulePasteStep(140, attemptPaste);
    }

    _synthesizePasteKeystroke(targetWindow = null) {
        try {
            if (!this._virtualKeyboard) {
                const seat = global.stage.context.get_backend().get_default_seat();
                if (!seat) {
                    console.warn('[Motherboard] Auto-paste unavailable: could not get Clutter seat');
                    return;
                }
                this._virtualKeyboard = seat.create_virtual_device(
                    Clutter.InputDeviceType.KEYBOARD_DEVICE
                );
            }

            // Guarantee no Shell actor is still holding stage key focus
            if (global.stage.get_key_focus() !== null)
                global.stage.set_key_focus(null);

            const targetAlive = targetWindow && targetWindow.get_compositor_private();
            const win = targetAlive ? targetWindow : global.display.focus_window;
            if (win && win.get_compositor_private() && !win.has_focus())
                win.activate(global.display.get_current_time_roundtrip());

            const isTerminal = this._isWindowTerminal(win);
            const vk = this._virtualKeyboard;

            // Use Clutter.VirtualInputDevice.notify_keyval with staggered microsecond timestamps
            // so Mutter translates keysyms via the active keymap and flushes wl_keyboard.modifiers
            vk.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
            if (isTerminal)
                vk.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);

            this._schedulePasteStep(24, () => {
                if (!this._virtualKeyboard)
                    return;
                this._virtualKeyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_v, Clutter.KeyState.PRESSED);

                this._schedulePasteStep(28, () => {
                    if (!this._virtualKeyboard)
                        return;
                    this._virtualKeyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_v, Clutter.KeyState.RELEASED);

                    this._schedulePasteStep(20, () => {
                        if (!this._virtualKeyboard)
                            return;
                        if (isTerminal)
                            this._virtualKeyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
                        this._virtualKeyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
                    });
                });
            });
        } catch (e) {
            console.warn(`[Motherboard] Auto-paste failed: ${e.message}`);
        }
    }

    _isWindowTerminal(win) {
        const target = win || global.display.focus_window;
        if (!target)
            return false;
        const wmClass = (target.get_wm_class() || '').toLowerCase();
        const wmInstance = (target.get_wm_class_instance() || '').toLowerCase();
        return TERMINAL_WM_CLASSES.some(t => wmClass.includes(t) || wmInstance.includes(t));
    }

    togglePin(id) {
        const item = this._items.find(i => i.id === id);
        if (!item)
            return;
        item.pinned = !item.pinned;
        this._saveToStorage();
        this._emitChanged();
    }

    deleteItem(id) {
        const idx = this._items.findIndex(i => i.id === id);
        if (idx === -1)
            return;
        const [removed] = this._items.splice(idx, 1);
        if (removed.type === 'image' && removed.imageFile)
            this._storage.deleteImage(removed.imageFile);
        this._saveToStorage();
        this._emitChanged();
    }

    clearUnpinned() {
        this._pendingLoad = false;
        const kept = [];
        for (const item of this._items) {
            if (item.pinned) {
                kept.push(item);
            } else if (item.type === 'image' && item.imageFile) {
                this._storage.deleteImage(item.imageFile);
            }
        }
        this._items = kept;
        this._saveToStorage();
        this._emitChanged();
    }

    destroy() {
        this._cancellable.cancel();

        if (this._ownerChangedId) {
            this._selection.disconnect(this._ownerChangedId);
            this._ownerChangedId = 0;
        }
        for (const id of this._settingsSignalIds)
            this._settings.disconnect(id);
        this._settingsSignalIds = [];
        if (this._incognitoTimerId) {
            GLib.Source.remove(this._incognitoTimerId);
            this._incognitoTimerId = 0;
        }
        if (this._autoClearTimerId) {
            GLib.Source.remove(this._autoClearTimerId);
            this._autoClearTimerId = 0;
        }
        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = 0;
        }
        if (this._ignoreResetId) {
            GLib.Source.remove(this._ignoreResetId);
            this._ignoreResetId = 0;
        }
        this._clearPasteTimers();

        this._virtualKeyboard = null;
        this._listeners.clear();
        this._capturedListeners.clear();
        this._incognitoListeners.clear();
        _appNameCache.clear();
    }
}
