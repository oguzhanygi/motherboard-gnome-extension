import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const TEXT_DECODER = new TextDecoder('utf-8');
const SUPPORTED_KEYWORD_LOCALES = new Set([
    'tr', 'de', 'fr', 'es', 'ja', 'pt', 'zh', 'ru', 'it', 'ko', 'pl', 'uk', 'nl', 'ar',
]);

function detectActiveLocales() {
    const locales = ['en'];
    for (const name of GLib.get_language_names()) {
        const base = name.split(/[-_.@]/)[0].toLowerCase();
        if (SUPPORTED_KEYWORD_LOCALES.has(base) && !locales.includes(base))
            locales.push(base);
    }
    return locales;
}

export function loadJsonFileAsync(path, cancellable) {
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

export async function loadLocaleKeywords(dirPath, cancellable) {
    const locales = detectActiveLocales();
    const maps = await Promise.all(
        locales.map(loc => loadJsonFileAsync(GLib.build_filenamev([dirPath, `${loc}.json`]), cancellable))
    );
    if (cancellable?.is_cancelled())
        return null;

    const merged = {};
    for (const map of maps) {
        if (!map || typeof map !== 'object')
            continue;
        for (const [key, text] of Object.entries(map)) {
            if (!text)
                continue;
            merged[key] = merged[key] ? `${merged[key]} ${text}` : text;
        }
    }
    return merged;
}

let _pickerKeywords = null;
let _pickerKeywordsPromise = null;
let _pickerKeywordsCancellable = null;

export function loadPickerKeywords(extensionPath) {
    if (_pickerKeywords)
        return Promise.resolve(_pickerKeywords);
    if (_pickerKeywordsPromise)
        return _pickerKeywordsPromise;

    const cancellable = new Gio.Cancellable();
    _pickerKeywordsCancellable = cancellable;
    const dirPath = GLib.build_filenamev([extensionPath, 'data', 'picker-keywords']);

    _pickerKeywordsPromise = loadLocaleKeywords(dirPath, cancellable).then(merged => {
        if (cancellable.is_cancelled() || !merged)
            return null;
        _pickerKeywords = merged;
        return merged;
    }).catch(e => {
        if (cancellable.is_cancelled() ||
            (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)))
            return null;
        console.error(`[Motherboard] Failed to load picker keywords: ${e.message}`);
        return {};
    }).finally(() => {
        if (_pickerKeywordsCancellable === cancellable) {
            _pickerKeywordsCancellable = null;
            _pickerKeywordsPromise = null;
        }
    });

    return _pickerKeywordsPromise;
}

export function clearPickerKeywords() {
    if (_pickerKeywordsCancellable) {
        _pickerKeywordsCancellable.cancel();
        _pickerKeywordsCancellable = null;
    }
    _pickerKeywordsPromise = null;
    _pickerKeywords = null;
}

const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const CODE_KEYWORDS_RE = /^\s*(import|export|const|let|var|function|class|def|fn|pub|struct|interface|package|SELECT|FROM)\b/m;

const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_RE = /^rgba?\(\s*([^\s,]+)\s*[,\s]\s*([^\s,]+)\s*[,\s]\s*([^\s,/]+)(?:\s*[,/]\s*([^\s)]+))?\s*\)$/i;
const HSL_RE = /^hsla?\(\s*([^\s,]+)\s*[,\s]\s*([^\s,]+)\s*[,\s]\s*([^\s,/]+)(?:\s*[,/]\s*([^\s)]+))?\s*\)$/i;

const EMOJI_BASE =
    '\\p{Extended_Pictographic}(?:\\uFE0F|\\uFE0E)?(?:[\\u{1F3FB}-\\u{1F3FF}])?';
const EMOJI_SINGLE =
    '(?:\\u{1F3F4}[\\u{E0020}-\\u{E007E}]+\\u{E007F})|(?:\\p{Regional_Indicator}{2})|' +
    `(?:[#*0-9]\\uFE0F?\\u20E3)|(?:${EMOJI_BASE}(?:\\u200D${EMOJI_BASE})*)`;
const EMOJI_TOKEN_RE = new RegExp(`^(?:${EMOJI_SINGLE}|\\s)+$`, 'u');
const EMOJI_MATCH_RE = new RegExp(EMOJI_SINGLE, 'gu');

function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
}

function parseAlpha(token) {
    if (token === undefined || token === null || token === '')
        return 1;
    if (token.endsWith('%')) {
        const n = parseFloat(token.slice(0, -1));
        return Number.isFinite(n) ? clamp(n / 100, 0, 1) : null;
    }
    const n = parseFloat(token);
    return Number.isFinite(n) ? clamp(n, 0, 1) : null;
}

function parseRgbChannel(token) {
    if (token.endsWith('%')) {
        const n = parseFloat(token.slice(0, -1));
        return Number.isFinite(n) ? Math.round(clamp(n, 0, 100) * 2.55) : null;
    }
    const n = parseFloat(token);
    return Number.isFinite(n) ? Math.round(clamp(n, 0, 255)) : null;
}

function parseHue(token) {
    let val = token.toLowerCase();
    let mult = 1;
    if (val.endsWith('deg'))
        val = val.slice(0, -3);
    else if (val.endsWith('turn')) {
        val = val.slice(0, -4);
        mult = 360;
    } else if (val.endsWith('rad')) {
        val = val.slice(0, -3);
        mult = 180 / Math.PI;
    } else if (val.endsWith('grad')) {
        val = val.slice(0, -4);
        mult = 0.9;
    }
    const n = parseFloat(val);
    if (!Number.isFinite(n))
        return null;
    return (((n * mult) % 360) + 360) % 360;
}

function rgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;

    if (d !== 0) {
        s = d / (1 - Math.abs(2 * l - 1));
        if (max === rn)
            h = ((gn - bn) / d) % 6;
        else if (max === gn)
            h = (bn - rn) / d + 2;
        else
            h = (rn - gn) / d + 4;
        h = ((h * 60) + 360) % 360;
    }

    return [h, s, l];
}

function hslToRgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r1 = 0, g1 = 0, b1 = 0;

    if (h < 60) {
        r1 = c; g1 = x; b1 = 0;
    } else if (h < 120) {
        r1 = x; g1 = c; b1 = 0;
    } else if (h < 180) {
        r1 = 0; g1 = c; b1 = x;
    } else if (h < 240) {
        r1 = 0; g1 = x; b1 = c;
    } else if (h < 300) {
        r1 = x; g1 = 0; b1 = c;
    } else {
        r1 = c; g1 = 0; b1 = x;
    }

    return [
        Math.round((r1 + m) * 255),
        Math.round((g1 + m) * 255),
        Math.round((b1 + m) * 255),
    ];
}

function relativeLuminance(r, g, b) {
    const toLinear = ch => {
        const s = ch / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(lum1, lum2) {
    const hi = Math.max(lum1, lum2);
    const lo = Math.min(lum1, lum2);
    return (hi + 0.05) / (lo + 0.05);
}

function computeTonalForeground(bgR, bgG, bgB) {
    const bgLum = relativeLuminance(bgR, bgG, bgB);
    const isLight = bgLum > 0.36;
    const [h, s] = rgbToHsl(bgR, bgG, bgB);

    const isChromatic = s >= 0.10;
    const fgSat = isChromatic ? clamp(s * 0.82, 0.35, 0.78) : 0;

    let targetL = isLight ? 0.18 : 0.84;
    let [fr, fg, fb] = hslToRgb(h, fgSat, targetL);
    let fgLum = relativeLuminance(fr, fg, fb);

    // Guarantee strong WCAG readability (CR >= 5.5) while preserving hue tone as much as possible
    let guard = 0;
    while (contrastRatio(bgLum, fgLum) < 5.5 && guard < 18) {
        targetL = isLight ? Math.max(0.03, targetL - 0.04) : Math.min(0.98, targetL + 0.03);
        const satStep = guard > 10 ? fgSat * 0.5 : fgSat;
        [fr, fg, fb] = hslToRgb(h, satStep, targetL);
        fgLum = relativeLuminance(fr, fg, fb);
        guard++;
    }

    // Also compute a harmonious subtle border tone
    const borderL = isLight ? Math.max(0.08, targetL + 0.12) : Math.min(0.92, targetL - 0.12);
    const [br, bg2, bb] = hslToRgb(h, fgSat * 0.5, borderL);

    return {
        isLight,
        cssFg: `rgb(${fr}, ${fg}, ${fb})`,
        cssBorder: `rgba(${br}, ${bg2}, ${bb}, 0.32)`,
        fgRgb: [fr, fg, fb],
        contrast: contrastRatio(bgLum, fgLum),
    };
}

export function parseCssColor(raw, bgBase = 42) {
    if (!raw || typeof raw !== 'string')
        return null;
    const text = raw.trim();
    if (text.length === 0 || text.length > 64 || text.includes('\n'))
        return null;

    let r, g, b, a = 1;

    const hexMatch = text.match(HEX_RE);
    if (hexMatch) {
        const h = hexMatch[1];
        if (h.length === 3 || h.length === 4) {
            r = parseInt(h[0] + h[0], 16);
            g = parseInt(h[1] + h[1], 16);
            b = parseInt(h[2] + h[2], 16);
            if (h.length === 4)
                a = parseInt(h[3] + h[3], 16) / 255;
        } else {
            r = parseInt(h.slice(0, 2), 16);
            g = parseInt(h.slice(2, 4), 16);
            b = parseInt(h.slice(4, 6), 16);
            if (h.length === 8)
                a = parseInt(h.slice(6, 8), 16) / 255;
        }
    } else {
        const rgbMatch = text.match(RGB_RE);
        if (rgbMatch) {
            r = parseRgbChannel(rgbMatch[1]);
            g = parseRgbChannel(rgbMatch[2]);
            b = parseRgbChannel(rgbMatch[3]);
            a = parseAlpha(rgbMatch[4]);
            if (r === null || g === null || b === null || a === null)
                return null;
        } else {
            const hslMatch = text.match(HSL_RE);
            if (!hslMatch)
                return null;
            const h = parseHue(hslMatch[1]);
            const sRaw = hslMatch[2].endsWith('%') ? parseFloat(hslMatch[2].slice(0, -1)) : NaN;
            const lRaw = hslMatch[3].endsWith('%') ? parseFloat(hslMatch[3].slice(0, -1)) : NaN;
            a = parseAlpha(hslMatch[4]);
            if (h === null || !Number.isFinite(sRaw) || !Number.isFinite(lRaw) || a === null)
                return null;
            [r, g, b] = hslToRgb(h, clamp(sRaw / 100, 0, 1), clamp(lRaw / 100, 0, 1));
        }
    }

    // Composite over active card surface (dark #2a2a2e = 42, light #ffffff = 255) for true perceived luminance
    const effR = Math.round(r * a + bgBase * (1 - a));
    const effG = Math.round(g * a + bgBase * (1 - a));
    const effB = Math.round(b * a + bgBase * (1 - a));

    const tone = computeTonalForeground(effR, effG, effB);

    const cssBg = a < 0.999
        ? `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`
        : `rgb(${r}, ${g}, ${b})`;

    return {
        r, g, b, a,
        cssBg,
        cssFg: tone.cssFg,
        cssBorder: tone.cssBorder,
        isLight: tone.isLight,
        fgRgb: tone.fgRgb,
        contrast: tone.contrast,
    };
}

export function formatColorAs(parsed, format) {
    if (!parsed)
        return null;
    const { r, g, b, a = 1 } = parsed;
    const hasAlpha = a < 0.999;
    const alphaStr = Number(a.toFixed(2));

    if (format === 'hex') {
        const hex2 = n => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
        return hasAlpha
            ? `#${hex2(r)}${hex2(g)}${hex2(b)}${hex2(a * 255)}`
            : `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    }
    if (format === 'rgb') {
        return hasAlpha
            ? `rgba(${r}, ${g}, ${b}, ${alphaStr})`
            : `rgb(${r}, ${g}, ${b})`;
    }
    if (format === 'hsl') {
        const [h, s, l] = rgbToHsl(r, g, b);
        const hDeg = Math.round(h);
        const sPct = Math.round(s * 100);
        const lPct = Math.round(l * 100);
        return hasAlpha
            ? `hsla(${hDeg}, ${sPct}%, ${lPct}%, ${alphaStr})`
            : `hsl(${hDeg}, ${sPct}%, ${lPct}%)`;
    }
    return null;
}

export function getEmojiCount(raw) {
    if (!raw || typeof raw !== 'string')
        return 0;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.length > 64 || trimmed.includes('\n'))
        return 0;
    if (!EMOJI_TOKEN_RE.test(trimmed))
        return 0;
    const matches = trimmed.match(EMOJI_MATCH_RE);
    return matches ? matches.length : 0;
}

function isEmojiOnly(raw) {
    const count = getEmojiCount(raw);
    return count >= 1 && count <= 8;
}

const EMAIL_RE = /^(?:mailto:)?<?([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+)@([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+)>?$/i;

export function parseEmail(raw) {
    if (!raw || typeof raw !== 'string')
        return null;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.length > 264 || trimmed.includes('\n'))
        return null;
    const m = trimmed.match(EMAIL_RE);
    if (!m)
        return null;
    const local = m[1];
    const domain = m[2];
    if (local.startsWith('.') || local.endsWith('.') || local.includes('..') || (local.length + domain.length + 1) > 254)
        return null;
    const address = `${local}@${domain}`;
    return {
        address,
        local,
        domain,
        mailto: `mailto:${address}`,
    };
}

const PHONE_CHARS_RE = /^\+?[\d\s().-]+$/;
const DATE_LIKE_RE = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$/;
const IPV4_LIKE_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DECIMAL_LIKE_RE = /^\d+\.\d+$/;

export function parsePhoneNumber(raw) {
    if (!raw || typeof raw !== 'string')
        return null;
    const trimmed = raw.trim();
    if (trimmed.length < 7 || trimmed.length > 28 || trimmed.includes('\n'))
        return null;

    const hasTelScheme = /^tel:/i.test(trimmed);
    const display = hasTelScheme ? trimmed.slice(4).trim() : trimmed;
    if (!display || display.length > 24 || !PHONE_CHARS_RE.test(display))
        return null;

    if (DATE_LIKE_RE.test(display) || IPV4_LIKE_RE.test(display) || DECIMAL_LIKE_RE.test(display))
        return null;

    // Reject malformed parentheses
    const openParens = (display.match(/\(/g) || []).length;
    const closeParens = (display.match(/\)/g) || []).length;
    if (openParens !== closeParens || openParens > 1)
        return null;
    if (openParens === 1 && !/\(\d{1,5}\)/.test(display))
        return null;

    const hasPlus = display.startsWith('+');
    const digits = display.replace(/\D/g, '');

    if (hasPlus) {
        if (digits.length < 8 || digits.length > 15)
            return null;
    } else if (hasTelScheme) {
        if (digits.length < 7 || digits.length > 15)
            return null;
    } else {
        // Require phone grouping separators so bare IDs/timestamps aren't misclassified
        if (digits.length < 7 || digits.length > 15)
            return null;
        const groups = display.split(/[\s().-]+/).filter(Boolean);
        if (groups.length < 2 || groups.some(g => g.length > 7))
            return null;
    }

    const compact = `${hasPlus ? '+' : ''}${digits}`;
    return {
        display,
        digits,
        compact,
        telUri: `tel:${compact}`,
        hasFormatting: display !== digits,
    };
}

const MAX_SVG_LENGTH = 512 * 1024;
const SVG_PROLOG_RE = /^(?:\s*(?:<\?xml[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<!--[\s\S]*?-->))*\s*/i;
const SVG_TRAILING_RE = /(?:\s*<!--[\s\S]*?-->)*\s*$/i;

function isInlineSvg(raw) {
    if (!raw || typeof raw !== 'string' || raw.length > MAX_SVG_LENGTH)
        return false;
    const stripped = raw.replace(SVG_PROLOG_RE, '').replace(SVG_TRAILING_RE, '');
    return /^<svg(?=[\s>])/i.test(stripped) && /<\/svg>$/i.test(stripped);
}

export function trimText(raw) {
    if (!raw || typeof raw !== 'string')
        return '';
    return raw
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

const RICH_HTML_TAG_RE = /<\/?(?:b|i|u|s|em|strong|span|p|div|br|a|h[1-6]|li|ul|ol|code|pre|mark|small|sub|sup|font|blockquote)\b[^>]*>/gi;

export function stripTextFormatting(raw) {
    if (!raw || typeof raw !== 'string')
        return '';
    return raw
        .replace(/\r\n?/g, '\n')
        .replace(/[\u00A0\u2007\u202F]/g, ' ')
        .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
        .replace(RICH_HTML_TAG_RE, ' ')
        .replace(/^\s*#{1,6}\s+/gm, '')
        .replace(/^\s*(?:>\s*)+/gm, '')
        .replace(/^\s*(?:[-*+•◦▪]|\d+[.)])\s+/gm, '')
        .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
        .replace(/`([^`\n]+)`/g, '$1')
        .replace(/(?<!\w)\*([^*\n]+)\*(?!\w)/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeSearchText(raw) {
    if (!raw || typeof raw !== 'string')
        return '';
    return raw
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

export function classifyText(text) {
    if (!text || typeof text !== 'string')
        return 'text';
    const trimmed = text.trim();
    if (!trimmed)
        return 'text';
    if (isEmojiOnly(trimmed))
        return 'emoji';
    if (parseCssColor(trimmed))
        return 'color';
    if (!trimmed.includes('\n') && URL_RE.test(trimmed))
        return 'link';
    if (parseEmail(trimmed))
        return 'email';
    if (parsePhoneNumber(trimmed))
        return 'phone';
    if (isInlineSvg(trimmed))
        return 'svg';

    // Lightweight code heuristic
    if (
        trimmed.startsWith('#!') ||
        (trimmed.includes('\n') && (
            CODE_KEYWORDS_RE.test(trimmed) ||
            (/[{};]/.test(trimmed) && /^\s{2,}/m.test(trimmed)) ||
            (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
            (trimmed.startsWith('<') && trimmed.endsWith('>'))
        ))
    )
        return 'code';

    return 'text';
}

export function createCatalog(rawMap, valueKey, keywordMap = {}) {
    let byCategory = null;
    let allUnique = null;

    const ensureIndex = () => {
        if (allUnique)
            return;
        byCategory = new Map();
        allUnique = [];
        const globalSeen = new Set();

        for (const [catId, list] of Object.entries(rawMap)) {
            const entries = [];
            const catSeen = new Set();
            for (const [val, name] of list) {
                if (catSeen.has(val))
                    continue;
                catSeen.add(val);
                const entry = {
                    [valueKey]: val,
                    name,
                    category: catId,
                    searchBlob: normalizeSearchText(`${val} ${name} ${keywordMap[val] || ''}`),
                };
                entries.push(entry);
                if (!globalSeen.has(val)) {
                    globalSeen.add(val);
                    allUnique.push(entry);
                }
            }
            byCategory.set(catId, entries);
        }
    };

    return {
        getAll() {
            ensureIndex();
            return allUnique;
        },
        getByCategory(categoryId) {
            ensureIndex();
            return byCategory.get(categoryId) || [];
        },
        search(query) {
            const q = normalizeSearchText(query).trim();
            if (!q)
                return [];
            ensureIndex();
            const tokens = q.split(/\s+/).filter(Boolean);
            return allUnique.filter(item => tokens.every(t => item.searchBlob.includes(t)));
        },
    };
}
