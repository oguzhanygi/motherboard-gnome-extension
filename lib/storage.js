import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8');
const MAX_MEMORY_IMAGE_BYTES = 48 * 1024 * 1024;
const HISTORY_FILES = ['clipboard.json', 'emoji-history.json', 'emoticon-history.json', 'symbol-history.json'];

export class StorageManager {
    constructor(settings) {
        this._settings = settings;
        this._cancellable = new Gio.Cancellable();
        this._dataDir = GLib.build_filenamev([GLib.get_user_data_dir(), 'motherboard']);
        this._imagesDir = GLib.build_filenamev([this._dataDir, 'images']);
        this._memoryImages = new Map();
        this._memoryImageBytes = 0;
        this._diskBackedImages = new Set();

        if (this.persistEnabled) {
            this._ensureDir(this._dataDir);
            this._ensureDir(this._imagesDir);
        }
    }

    get persistEnabled() {
        return this._settings.get_boolean('persist-history');
    }

    _ensureDir(path) {
        try {
            GLib.mkdir_with_parents(path, 0o700);
        } catch (e) {
            console.error(`[Motherboard] Failed to create directory ${path}: ${e.message}`);
        }
    }

    loadJsonAsync(filename, fallback) {
        if (!this.persistEnabled)
            return Promise.resolve(fallback);

        const path = GLib.build_filenamev([this._dataDir, filename]);
        const file = Gio.File.new_for_path(path);

        return new Promise(resolve => {
            file.load_contents_async(this._cancellable, (f, res) => {
                try {
                    const [ok, contents] = f.load_contents_finish(res);
                    if (!ok || !contents || contents.length === 0) {
                        resolve(fallback);
                        return;
                    }
                    const parsed = JSON.parse(TEXT_DECODER.decode(contents));
                    resolve(parsed ?? fallback);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) &&
                        !e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                        console.error(`[Motherboard] Failed to read ${filename}: ${e.message}`);
                    }
                    resolve(fallback);
                }
            });
        });
    }

    _writeBytesAsync(file, bytes, label, onSuccess = null) {
        file.replace_contents_bytes_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
            this._cancellable,
            (f, res) => {
                try {
                    f.replace_contents_finish(res);
                    if (onSuccess)
                        onSuccess();
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.error(`[Motherboard] Failed to save ${label}: ${e.message}`);
                }
            }
        );
    }

    _putMemoryImage(filename, bytes) {
        if (!filename || !bytes)
            return;
        const prev = this._memoryImages.get(filename);
        if (prev) {
            this._memoryImageBytes -= prev.get_size();
            this._memoryImages.delete(filename);
        }
        this._memoryImages.set(filename, bytes);
        this._memoryImageBytes += bytes.get_size();
        this._trimMemoryImages();
    }

    _deleteMemoryImage(filename) {
        const prev = this._memoryImages.get(filename);
        if (prev) {
            this._memoryImageBytes = Math.max(0, this._memoryImageBytes - prev.get_size());
            this._memoryImages.delete(filename);
        }
    }

    _trimMemoryImages() {
        if (!this.persistEnabled || this._memoryImageBytes <= MAX_MEMORY_IMAGE_BYTES)
            return;

        for (const [key, bytes] of Array.from(this._memoryImages.entries())) {
            if (this._memoryImageBytes <= MAX_MEMORY_IMAGE_BYTES || this._memoryImages.size <= 1)
                break;
            // Only evict images confirmed written to disk so no unsaved bytes are ever lost
            if (!this._diskBackedImages.has(key))
                continue;
            this._memoryImages.delete(key);
            this._memoryImageBytes = Math.max(0, this._memoryImageBytes - bytes.get_size());
        }
    }

    saveJsonAsync(filename, data) {
        if (!this.persistEnabled)
            return;

        this._ensureDir(this._dataDir);
        const file = Gio.File.new_for_path(GLib.build_filenamev([this._dataDir, filename]));
        const payload = TEXT_ENCODER.encode(JSON.stringify(data));
        this._writeBytesAsync(file, new GLib.Bytes(payload), filename);
    }

    saveImage(filename, bytes) {
        this._putMemoryImage(filename, bytes);

        if (!this.persistEnabled)
            return null;

        this._ensureDir(this._imagesDir);
        const path = GLib.build_filenamev([this._imagesDir, filename]);
        const file = Gio.File.new_for_path(path);

        if (file.query_exists(null)) {
            this._diskBackedImages.add(filename);
            this._trimMemoryImages();
        } else {
            this._writeBytesAsync(file, bytes, `image ${filename}`, () => {
                this._diskBackedImages.add(filename);
                this._trimMemoryImages();
            });
        }
        return path;
    }

    getImagePath(filename) {
        if (!filename)
            return null;
        return GLib.build_filenamev([this._imagesDir, filename]);
    }

    getCachedImageBytes(filename) {
        if (!filename || !this._memoryImages.has(filename))
            return null;

        const cached = this._memoryImages.get(filename);
        this._memoryImages.delete(filename);
        this._memoryImages.set(filename, cached);
        return cached;
    }

    getImageBytesAsync(filename) {
        if (!filename)
            return Promise.resolve(null);

        const cached = this.getCachedImageBytes(filename);
        if (cached)
            return Promise.resolve(cached);

        const path = this.getImagePath(filename);
        const file = Gio.File.new_for_path(path);

        return new Promise(resolve => {
            file.load_contents_async(this._cancellable, (f, res) => {
                try {
                    const [ok, contents] = f.load_contents_finish(res);
                    if (!ok || !contents) {
                        resolve(null);
                        return;
                    }
                    const bytes = new GLib.Bytes(contents);
                    this._diskBackedImages.add(filename);
                    this._putMemoryImage(filename, bytes);
                    resolve(bytes);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) &&
                        !e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                        console.error(`[Motherboard] Failed to load image ${filename}: ${e.message}`);
                    }
                    resolve(null);
                }
            });
        });
    }

    deleteImage(filename) {
        if (!filename)
            return;

        this._deleteMemoryImage(filename);
        this._diskBackedImages.delete(filename);
        const path = this.getImagePath(filename);
        const file = Gio.File.new_for_path(path);
        if (file.query_exists(null)) {
            try {
                file.delete(null);
            } catch (e) {
                console.error(`[Motherboard] Failed to delete image ${filename}: ${e.message}`);
            }
        }
    }

    pruneOrphanImages(activeFilenames) {
        const keep = new Set(activeFilenames);

        for (const key of Array.from(this._memoryImages.keys())) {
            if (!keep.has(key))
                this._deleteMemoryImage(key);
        }
        for (const key of Array.from(this._diskBackedImages)) {
            if (!keep.has(key))
                this._diskBackedImages.delete(key);
        }

        this._deleteFilesInDir(this._imagesDir, name => !keep.has(name));
    }

    flushAllToDisk(clipboardItems, emojiHistory, emoticonHistory, symbolHistory) {
        if (!this.persistEnabled)
            return;

        this._ensureDir(this._dataDir);
        this._ensureDir(this._imagesDir);

        for (const item of clipboardItems) {
            if (item.type === 'image' && item.imageFile && this._memoryImages.has(item.imageFile)) {
                this.saveImage(item.imageFile, this._memoryImages.get(item.imageFile));
            }
        }

        this.saveJsonAsync('clipboard.json', clipboardItems);
        this.saveJsonAsync('emoji-history.json', emojiHistory);
        this.saveJsonAsync('emoticon-history.json', emoticonHistory);
        this.saveJsonAsync('symbol-history.json', symbolHistory);
    }

    wipePersistentData() {
        for (const name of HISTORY_FILES) {
            const file = Gio.File.new_for_path(GLib.build_filenamev([this._dataDir, name]));
            if (file.query_exists(null)) {
                try {
                    file.delete(null);
                } catch {
                }
            }
        }
        this._deleteFilesInDir(this._imagesDir);
        this._diskBackedImages.clear();
    }

    _deleteFilesInDir(dirPath, predicate = null) {
        const dir = Gio.File.new_for_path(dirPath);
        if (!dir.query_exists(null))
            return;

        try {
            const enumerator = dir.enumerate_children(
                'standard::name',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (predicate && !predicate(name))
                    continue;
                try {
                    dir.get_child(name).delete(null);
                } catch {
                }
            }
            enumerator.close(null);
        } catch {
        }
    }

    destroy() {
        this._cancellable.cancel();
        this._memoryImages.clear();
        this._memoryImageBytes = 0;
        this._diskBackedImages.clear();
    }
}
