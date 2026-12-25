import GLib from 'gi://GLib';

import { loadJsonFile } from './storage.js';

const KEYWORD_LOCALES = ['tr', 'de', 'fr', 'es', 'ja', 'pt', 'zh', 'ru', 'it', 'ko', 'pl', 'uk', 'nl', 'ar'];

function normalizeSearchText(text) {
    return text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f\u064B-\u065F\u0670]/g, '')
        .replace(/ı/g, 'i')
        .replace(/ł/g, 'l')
        .replace(/ß/g, 'ss')
        .replace(/œ/g, 'oe')
        .replace(/æ/g, 'ae')
        .replace(/[أإآ]/g, 'ا');
}

// Loads the English search keywords plus those of the user's languages
function loadKeywords(dir) {
    const languages = GLib.get_language_names().map(name => name.split(/[-_.@]/)[0]);
    const locales = ['en', ...KEYWORD_LOCALES.filter(l => languages.includes(l))];
    return Promise.all(locales.map(l => loadJsonFile(`${dir}/${l}.json`)));
}

// A searchable set of { value, name } entries (emojis, emoticons or symbols) grouped by category
export class Catalog {
    // loadEntries returns { category: [[value, name], ...] }, directly or as a promise
    constructor(keywordsDir, loadEntries) {
        this._keywordsDir = keywordsDir;
        this._loadEntries = loadEntries;
        this._byCategory = null;
        this._all = null;
    }

    get isLoaded() {
        return this._all !== null;
    }

    load() {
        this._loading ??= this._load();
        return this._loading;
    }

    async _load() {
        const [rawEntries, keywordMaps] = await Promise.all([
            this._loadEntries(),
            loadKeywords(this._keywordsDir),
        ]);

        const all = new Map();
        this._byCategory = {};
        for (const [category, entries] of Object.entries(rawEntries)) {
            this._byCategory[category] = entries.map(([value, name]) => {
                const keywords = keywordMaps.map(map => map[value] ?? '').join(' ');
                return { value, name, searchText: normalizeSearchText(`${value} ${name} ${keywords}`) };
            });
            for (const entry of this._byCategory[category]) {
                if (!all.has(entry.value))
                    all.set(entry.value, entry);
            }
        }
        this._all = [...all.values()];
    }

    getEntries(category) {
        return category === 'all' ? this._all : this._byCategory[category];
    }

    search(query) {
        const tokens = normalizeSearchText(query).split(/\s+/);
        return this._all.filter(entry => tokens.every(t => entry.searchText.includes(t)));
    }
}
