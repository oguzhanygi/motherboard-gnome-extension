import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { createCatalog, loadJsonFileAsync, loadLocaleKeywords } from './contentUtils.js';

const N_ = s => s;

export const EMOJI_CATEGORIES = [
    { id: 'all', iconName: 'view-grid-symbolic', labelKey: N_('All') },
    { id: 'recent', iconName: 'emoji-recent-symbolic', labelKey: N_('Recent') },
    { id: 'smileys', iconName: 'emoji-people-symbolic', labelKey: N_('Smileys') },
    { id: 'people', iconName: 'emoji-body-symbolic', labelKey: N_('People') },
    { id: 'animals', iconName: 'emoji-nature-symbolic', labelKey: N_('Nature') },
    { id: 'food', iconName: 'emoji-food-symbolic', labelKey: N_('Food') },
    { id: 'travel', iconName: 'emoji-travel-symbolic', labelKey: N_('Travel') },
    { id: 'activities', iconName: 'emoji-activities-symbolic', labelKey: N_('Activities') },
    { id: 'objects', iconName: 'emoji-objects-symbolic', labelKey: N_('Objects') },
    { id: 'symbols', iconName: 'emoji-symbols-symbolic', labelKey: N_('Symbols') },
    { id: 'flags', iconName: 'emoji-flags-symbolic', labelKey: N_('Flags') },
];

let _catalog = null;
let _loadPromise = null;
let _cancellable = null;

export function isEmojiDataLoaded() {
    return _catalog !== null;
}

export function loadEmojiData(extensionPath) {
    if (_catalog)
        return Promise.resolve();
    if (_loadPromise)
        return _loadPromise;

    const cancellable = new Gio.Cancellable();
    _cancellable = cancellable;

    const dataDir = GLib.build_filenamev([extensionPath, 'data']);
    const catalogPath = GLib.build_filenamev([dataDir, 'emoji-catalog.json']);
    const keywordsDir = GLib.build_filenamev([dataDir, 'emoji-keywords']);

    _loadPromise = Promise.all([
        loadJsonFileAsync(catalogPath, cancellable),
        loadLocaleKeywords(keywordsDir, cancellable),
    ]).then(([rawCatalog, keywords]) => {
        if (cancellable.is_cancelled() || !keywords)
            return;
        _catalog = createCatalog(rawCatalog, 'char', keywords);
    }).catch(e => {
        if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)))
            console.error(`[Motherboard] Failed to load emoji data: ${e.message}`);
    }).finally(() => {
        if (_cancellable === cancellable) {
            _cancellable = null;
            _loadPromise = null;
        }
    });

    return _loadPromise;
}

export function clearEmojiData() {
    if (_cancellable) {
        _cancellable.cancel();
        _cancellable = null;
    }
    _loadPromise = null;
    _catalog = null;
}

export const getAllEmojis = () => (_catalog ? _catalog.getAll() : []);
export const getCategoryEmojis = categoryId => (_catalog ? _catalog.getByCategory(categoryId) : []);
export const searchEmojis = query => (_catalog ? _catalog.search(query) : []);

const MODIFIER_BASE_RE = /\p{Emoji_Modifier_Base}/gu;
const SKIN_TONE_BASE_RE = /^(\p{Emoji_Modifier_Base})\uFE0F?/u;
const COUPLE_ZWJ_RE =
    /^(\p{Emoji_Modifier_Base})\uFE0F?(\u200D(?:\u{1F91D}|\u2764\uFE0F?(?:\u200D\u{1F48B})?)\u200D)(\p{Emoji_Modifier_Base})\uFE0F?$/u;

export const EMOJI_SKIN_TONES = [
    { id: '', color: '#ffcb4c', labelKey: N_('Default') },
    { id: '\u{1F3FB}', color: '#f7d7c4', labelKey: N_('Light') },
    { id: '\u{1F3FC}', color: '#d8b094', labelKey: N_('Medium-Light') },
    { id: '\u{1F3FD}', color: '#bb9167', labelKey: N_('Medium') },
    { id: '\u{1F3FE}', color: '#8e562e', labelKey: N_('Medium-Dark') },
    { id: '\u{1F3FF}', color: '#613d30', labelKey: N_('Dark') },
];

export function applySkinTone(char, tone) {
    if (!tone || !char)
        return char;
    if (COUPLE_ZWJ_RE.test(char))
        return char.replace(COUPLE_ZWJ_RE, `$1${tone}$2$3${tone}`);
    const bases = char.match(MODIFIER_BASE_RE);
    if (bases && bases.length === 1)
        return char.replace(SKIN_TONE_BASE_RE, `$1${tone}`);
    return char;
}
