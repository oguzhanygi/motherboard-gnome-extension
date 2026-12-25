import { EventEmitter } from 'resource:///org/gnome/shell/misc/signals.js';

export class RecentHistory extends EventEmitter {
    constructor(name, settings, storage) {
        super();
        this._settings = settings;
        this._storage = storage;
        this._filename = `${name}-history.json`;
        this._sizeKey = `${name}-history-size`;
        this.items = [];

        this._settings.connectObject(`changed::${this._sizeKey}`, () => this._update(this.items), this);
        this._load();
    }

    async _load() {
        const items = await this._storage.loadHistory(this._filename);
        // Version 1.0 stored the value as "char" or "text"
        this.items = items.map(({ value, char, text, name }) => ({ value: value ?? char ?? text, name }));
        this.emit('changed');
    }

    save() {
        this._storage.saveHistory(this._filename, this.items);
    }

    _update(items) {
        this.items = items.slice(0, this._settings.get_int(this._sizeKey));
        this.save();
        this.emit('changed');
    }

    record(value, name) {
        this._update([{ value, name }, ...this.items.filter(e => e.value !== value)]);
    }

    remove(value) {
        this._update(this.items.filter(e => e.value !== value));
    }

    clear() {
        this._update([]);
    }

    destroy() {
        this._settings.disconnectObject(this);
    }
}
