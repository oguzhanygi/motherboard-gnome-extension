import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { createCatalog } from './contentUtils.js';

const N_ = s => s;
const TEXT_DECODER = new TextDecoder('utf-8');

const SUPPORTED_LOCALES = new Set([
    'tr', 'de', 'fr', 'es', 'ja', 'pt', 'zh', 'ru', 'it', 'ko', 'pl', 'uk', 'nl', 'ar',
]);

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

function detectActiveLocale() {
    for (const name of GLib.get_language_names()) {
        const base = name.split(/[-_.@]/)[0].toLowerCase();
        if (base === 'en')
            return 'en';
        if (SUPPORTED_LOCALES.has(base))
            return base;
    }
    return 'en';
}

function loadJsonFileAsync(path, cancellable) {
    const file = Gio.File.new_for_path(path);
    return new Promise((resolve, reject) => {
        file.load_contents_async(cancellable, (f, res) => {
            try {
                const [ok, contents] = f.load_contents_finish(res);
                if (!ok || !contents || contents.length === 0) {
                    resolve({});
                    return;
                }
                resolve(JSON.parse(TEXT_DECODER.decode(contents)));
            } catch (e) {
                reject(e);
            }
        });
    });
}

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
    const enPath = GLib.build_filenamev([dataDir, 'emoji-keywords', 'en.json']);
    const locale = detectActiveLocale();
    const localePath = locale !== 'en'
        ? GLib.build_filenamev([dataDir, 'emoji-keywords', `${locale}.json`])
        : null;

    const requests = [
        loadJsonFileAsync(catalogPath, cancellable),
        loadJsonFileAsync(enPath, cancellable),
    ];
    if (localePath)
        requests.push(loadJsonFileAsync(localePath, cancellable));

    _loadPromise = Promise.all(requests).then(([rawCatalog, enKeywords, localeKeywords]) => {
        if (cancellable.is_cancelled())
            return;

        let keywords = enKeywords;
        if (localeKeywords) {
            keywords = { ...enKeywords };
            for (const [char, text] of Object.entries(localeKeywords))
                keywords[char] = keywords[char] ? `${text} ${keywords[char]}` : text;
        }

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
