import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');

const HISTORY_FILES = [
    'clipboard.json',
    'emoji-history.json',
    'emoticon-history.json',
    'symbol-history.json',
    'emoji-pinned.json',
    'emoticon-pinned.json',
    'symbol-pinned.json',
];

export async function loadJsonFile(path) {
    const [contents] = await Gio.File.new_for_path(path).load_contents_async(null);
    return JSON.parse(new TextDecoder().decode(contents));
}

export class StorageManager {
    constructor(settings) {
        this._settings = settings;
        this._dataDir = GLib.build_filenamev([GLib.get_user_data_dir(), 'motherboard']);
        this._imagesDir = GLib.build_filenamev([this._dataDir, 'images']);
        // Images that are not on disk (yet): all of them while persistence is off
        this._memoryImages = new Map();
    }

    get _persistEnabled() {
        return this._settings.get_boolean('persist-history');
    }

    _imagePath(filename) {
        return GLib.build_filenamev([this._imagesDir, filename]);
    }

    _listImages() {
        const dir = Gio.File.new_for_path(this._imagesDir);
        if (!dir.query_exists(null))
            return [];
        return [...dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null)]
            .map(info => info.get_name());
    }

    async _write(path, bytes) {
        GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
        try {
            await Gio.File.new_for_path(path).replace_contents_bytes_async(
                bytes, null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
                null
            );
            return true;
        } catch (e) {
            console.error(`[Motherboard] Failed to save ${path}: ${e.message}`);
            return false;
        }
    }

    async _writeImage(filename, bytes) {
        const written = await this._write(this._imagePath(filename), bytes);
        if (written && this._persistEnabled)
            this._memoryImages.delete(filename);
    }

    async loadHistory(filename) {
        if (!this._persistEnabled)
            return [];
        try {
            return await loadJsonFile(GLib.build_filenamev([this._dataDir, filename]));
        } catch (e) {
            if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)))
                console.error(`[Motherboard] Failed to read ${filename}: ${e.message}`);
            return [];
        }
    }

    saveHistory(filename, items) {
        if (!this._persistEnabled)
            return;
        const bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify(items)));
        this._write(GLib.build_filenamev([this._dataDir, filename]), bytes);
    }

    hasImage(filename) {
        return GLib.file_test(this._imagePath(filename), GLib.FileTest.EXISTS);
    }

    saveImage(filename, bytes) {
        this._memoryImages.set(filename, bytes);
        if (this._persistEnabled)
            this._writeImage(filename, bytes);
    }

    async getImageBytes(filename) {
        if (this._memoryImages.has(filename))
            return this._memoryImages.get(filename);
        try {
            const [contents] = await Gio.File.new_for_path(this._imagePath(filename)).load_contents_async(null);
            return new GLib.Bytes(contents);
        } catch (e) {
            console.error(`[Motherboard] Failed to load image ${filename}: ${e.message}`);
            return null;
        }
    }

    pruneImages(activeFilenames) {
        for (const name of this._memoryImages.keys()) {
            if (!activeFilenames.has(name))
                this._memoryImages.delete(name);
        }
        for (const name of this._listImages()) {
            if (!activeFilenames.has(name))
                GLib.unlink(this._imagePath(name));
        }
    }

    // Persistence was turned on: write out the images that only lived in memory
    flushImages() {
        for (const [name, bytes] of this._memoryImages)
            this._writeImage(name, bytes);
    }

    // Persistence was turned off: remove everything from disk but keep this session's images usable
    wipe() {
        for (const name of HISTORY_FILES)
            GLib.unlink(GLib.build_filenamev([this._dataDir, name]));
        for (const name of this._listImages()) {
            const [, contents] = GLib.file_get_contents(this._imagePath(name));
            this._memoryImages.set(name, new GLib.Bytes(contents));
            GLib.unlink(this._imagePath(name));
        }
    }
}
