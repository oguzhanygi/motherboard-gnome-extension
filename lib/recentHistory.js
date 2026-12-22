export class RecentHistory {
    constructor({ settings, storage, filename, sizeKey, valueKey }) {
        this._settings = settings;
        this._storage = storage;
        this._filename = filename;
        this._sizeKey = sizeKey;
        this._valueKey = valueKey;
        this._listeners = new Set();
        this._items = [];
        this._pendingLoad = true;

        this._load();

        this._sizeSignalId = this._settings.connect(`changed::${sizeKey}`, () => {
            this._trim();
            this._save();
            this._emitChanged();
        });
    }

    get items() {
        return this._items;
    }

    onChanged(callback) {
        this._listeners.add(callback);
        return () => this._listeners.delete(callback);
    }

    _emitChanged() {
        for (const cb of this._listeners)
            cb(this._items);
    }

    async _load() {
        const loaded = await this._storage.loadJsonAsync(this._filename, []);
        if (!this._pendingLoad || !this._settings || !Array.isArray(loaded)) {
            this._pendingLoad = false;
            return;
        }
        this._pendingLoad = false;

        const k = this._valueKey;
        const validLoaded = loaded.filter(e => e && typeof e[k] === 'string' && e[k].length > 0);
        const hadLocalItems = this._items.length > 0;
        const existingValues = new Set(this._items.map(e => e[k]));
        this._items = this._items.concat(validLoaded.filter(e => !existingValues.has(e[k])));
        this._trim();
        if (hadLocalItems)
            this._save();
        this._emitChanged();
    }

    _save() {
        if (this._pendingLoad)
            return;
        this._storage.saveJsonAsync(this._filename, this._items);
    }

    _trim() {
        const limit = this._settings.get_int(this._sizeKey);
        if (this._items.length > limit)
            this._items.length = limit;
    }

    record(entry) {
        const k = this._valueKey;
        if (!entry || !entry[k])
            return;

        const val = entry[k];
        const idx = this._items.findIndex(e => e[k] === val);
        if (idx !== -1)
            this._items.splice(idx, 1);

        this._items.unshift({
            [k]: val,
            name: entry.name || val,
            timestamp: Date.now(),
        });

        this._trim();
        this._save();
        this._emitChanged();
    }

    deleteValue(val) {
        const k = this._valueKey;
        const idx = this._items.findIndex(e => e[k] === val);
        if (idx === -1)
            return;
        this._items.splice(idx, 1);
        this._save();
        this._emitChanged();
    }

    clear() {
        this._pendingLoad = false;
        this._items = [];
        this._save();
        this._emitChanged();
    }

    destroy() {
        if (this._sizeSignalId) {
            this._settings.disconnect(this._sizeSignalId);
            this._sizeSignalId = 0;
        }
        this._settings = null;
        this._listeners.clear();
    }
}
