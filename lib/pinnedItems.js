import { EventEmitter } from 'resource:///org/gnome/shell/misc/signals.js';

// All skin tones of an emoji share the same key
function getKey(value) {
    return value.replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, '');
}

// Pinned { value, name } entries of a picker, in the order they were pinned
export class PinnedItems extends EventEmitter {
    constructor(name, storage) {
        super();
        this._storage = storage;
        this._filename = `${name}-pinned.json`;
        this._byKey = new Map();
        this._load();
    }

    get items() {
        return [...this._byKey.values()];
    }

    async _load() {
        const items = await this._storage.loadHistory(this._filename);
        this._byKey = new Map(items.map(item => [getKey(item.value), item]));
        this.emit('changed');
    }

    save() {
        this._storage.saveHistory(this._filename, this.items);
    }

    has(value) {
        return this._byKey.has(getKey(value));
    }

    // Moves the pinned ones of the given entries to the front
    sortFirst(entries) {
        const keys = new Set(entries.map(e => getKey(e.value)));
        return [
            ...this.items.filter(item => keys.has(getKey(item.value))),
            ...entries.filter(e => !this.has(e.value)),
        ];
    }

    // Returns whether the entry is pinned now
    toggle({ value, name }) {
        const key = getKey(value);
        const isPinned = !this._byKey.delete(key);
        if (isPinned)
            this._byKey.set(key, { value, name });
        this.save();
        this.emit('changed');
        return isPinned;
    }
}
