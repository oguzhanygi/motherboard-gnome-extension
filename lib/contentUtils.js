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
const EMOJI_TOKEN_RE = new RegExp(`^(?:${EMOJI_SINGLE}|[ \\t])+$`, 'u');
const EMOJI_MATCH_RE = new RegExp(EMOJI_SINGLE, 'gu');

// Parses "12" or "12%" (as a fraction of percentBase); NaN if it is neither
function parseNumber(token, percentBase) {
    const n = parseFloat(token);
    return token.endsWith('%') ? n / 100 * percentBase : n;
}

function parseAlpha(token) {
    return token ? Math.clamp(parseNumber(token, 1), 0, 1) : 1;
}

function parseRgbChannel(token) {
    return Math.round(Math.clamp(parseNumber(token, 255), 0, 255));
}

const HUE_UNITS = { turn: 360, grad: 0.9, rad: 180 / Math.PI };

function parseHue(token) {
    const unit = Object.keys(HUE_UNITS).find(u => token.toLowerCase().endsWith(u));
    return (((parseFloat(token) * (HUE_UNITS[unit] ?? 1)) % 360) + 360) % 360;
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
    const a = s * Math.min(l, 1 - l);
    const channel = n => {
        const k = (n + h / 30) % 12;
        return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
    };
    return [channel(0), channel(8), channel(4)];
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

// Picks a text and border color of the same hue that stays readable on the given background
function getTonalColors(r, g, b) {
    const bgLum = relativeLuminance(r, g, b);
    const isLight = bgLum > 0.36;
    const [h, s] = rgbToHsl(r, g, b);
    const fgSat = s >= 0.10 ? Math.clamp(s * 0.82, 0.35, 0.78) : 0;

    // Move away from the background until the contrast is well above the WCAG minimum
    let lightness = isLight ? 0.18 : 0.84;
    let fg = hslToRgb(h, fgSat, lightness);
    for (let i = 0; i < 18 && contrastRatio(bgLum, relativeLuminance(...fg)) < 5.5; i++) {
        lightness = isLight ? Math.max(0.03, lightness - 0.04) : Math.min(0.98, lightness + 0.03);
        fg = hslToRgb(h, i > 10 ? fgSat * 0.5 : fgSat, lightness);
    }

    const borderL = isLight ? lightness + 0.12 : lightness - 0.12;
    return {
        cssFg: `rgb(${fg.join(', ')})`,
        cssBorder: `rgba(${hslToRgb(h, fgSat * 0.5, borderL).join(', ')}, 0.32)`,
    };
}

function parseRgba(text) {
    const hex = text.match(HEX_RE)?.[1];
    if (hex) {
        const digits = hex.length <= 4 ? [...hex].map(d => d + d) : hex.match(/../g);
        const [r, g, b, a = 255] = digits.map(d => parseInt(d, 16));
        return [r, g, b, a / 255];
    }

    const rgb = text.match(RGB_RE);
    if (rgb)
        return [...rgb.slice(1, 4).map(parseRgbChannel), parseAlpha(rgb[4])];

    const hsl = text.match(HSL_RE);
    if (hsl && hsl[2].endsWith('%') && hsl[3].endsWith('%')) {
        const [s, l] = [hsl[2], hsl[3]].map(t => Math.clamp(parseNumber(t, 1), 0, 1));
        return [...hslToRgb(parseHue(hsl[1]), s, l), parseAlpha(hsl[4])];
    }
    return null;
}

// surface is the gray level (0-255) that translucent colors are shown on
export function parseCssColor(raw, surface = 42) {
    const rgba = parseRgba(raw.trim());
    if (!rgba || rgba.some(Number.isNaN))
        return null;

    const [r, g, b, a] = rgba;
    const shown = [r, g, b].map(c => Math.round(c * a + surface * (1 - a)));
    return {
        r, g, b, a,
        cssBg: `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`,
        ...getTonalColors(...shown),
    };
}

export const COLOR_FORMATS = ['hex', 'rgb', 'hsl'];

export function formatColorAs({ r, g, b, a = 1 }, format) {
    const isOpaque = a > 0.999;
    if (format === 'hex') {
        const channels = isOpaque ? [r, g, b] : [r, g, b, Math.round(a * 255)];
        return `#${channels.map(c => c.toString(16).padStart(2, '0')).join('')}`;
    }

    let channels = [r, g, b];
    if (format === 'hsl') {
        const [h, s, l] = rgbToHsl(r, g, b);
        channels = [Math.round(h), `${Math.round(s * 100)}%`, `${Math.round(l * 100)}%`];
    }
    return isOpaque
        ? `${format}(${channels.join(', ')})`
        : `${format}a(${channels.join(', ')}, ${Number(a.toFixed(2))})`;
}

// Returns the number of emojis if the text consists only of emojis, otherwise 0
export function getEmojiCount(raw) {
    const text = raw.trim();
    if (text.length > 64 || !EMOJI_TOKEN_RE.test(text))
        return 0;
    return text.match(EMOJI_MATCH_RE).length;
}

const EMAIL_RE = /^(?:mailto:)?<?([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+)@([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+)>?$/i;

export function parseEmail(raw) {
    const [, local, domain] = raw.trim().match(EMAIL_RE) ?? [];
    if (!local || /^\.|\.$|\.\./.test(local) || local.length + domain.length + 1 > 254)
        return null;
    return { local, domain, uri: `mailto:${local}@${domain}` };
}

const PHONE_CHARS_RE = /^\+?[\d \t\u00A0().-]+$/;
const DATE_LIKE_RE = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$/;
const IPV4_LIKE_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DECIMAL_LIKE_RE = /^\d+\.\d+$/;

export function parsePhoneNumber(raw) {
    const text = raw.trim();
    const display = text.replace(/^tel: */i, '');
    if (display.length > 24 || !PHONE_CHARS_RE.test(display))
        return null;
    if (DATE_LIKE_RE.test(display) || IPV4_LIKE_RE.test(display) || DECIMAL_LIKE_RE.test(display))
        return null;
    // At most one, well-formed pair of parentheses
    if (/[()]/.test(display) && !/^[^()]*\(\d{1,5}\)[^()]*$/.test(display))
        return null;

    const isInternational = display.startsWith('+');
    const digits = display.replace(/\D/g, '');
    if (digits.length < (isInternational ? 8 : 7) || digits.length > 15)
        return null;

    // Require separators so that bare IDs and timestamps aren't mistaken for phone numbers
    if (!isInternational && display === text) {
        const groups = display.split(/[\s().-]+/).filter(Boolean);
        if (groups.length < 2 || groups.some(g => g.length > 7))
            return null;
    }

    return { display, digits, uri: `tel:${isInternational ? '+' : ''}${digits}` };
}

const MAX_SVG_LENGTH = 512 * 1024;
const SVG_PROLOG_RE = /^(?:\s*(?:<\?xml[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<!--[\s\S]*?-->))*\s*/i;
const SVG_TRAILING_RE = /(?:\s*<!--[\s\S]*?-->)*\s*$/i;

function isInlineSvg(raw) {
    if (raw.length > MAX_SVG_LENGTH)
        return false;
    const stripped = raw.replace(SVG_PROLOG_RE, '').replace(SVG_TRAILING_RE, '');
    return /^<svg(?=[\s>])/i.test(stripped) && /<\/svg>$/i.test(stripped);
}

export function trimText(raw) {
    return raw
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

const RICH_HTML_TAG_RE = /<\/?(?:b|i|u|s|em|strong|span|p|div|br|a|h[1-6]|li|ul|ol|code|pre|mark|small|sub|sup|font|blockquote)\b[^>]*>/gi;

export function stripTextFormatting(raw) {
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

export function classifyText(text) {
    const trimmed = text.trim();
    const emojiCount = getEmojiCount(trimmed);
    if (emojiCount >= 1 && emojiCount <= 8)
        return 'emoji';
    if (parseCssColor(trimmed))
        return 'color';
    if (URL_RE.test(trimmed))
        return 'link';
    if (parseEmail(trimmed))
        return 'email';
    if (parsePhoneNumber(trimmed))
        return 'phone';
    if (isInlineSvg(trimmed))
        return 'svg';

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
