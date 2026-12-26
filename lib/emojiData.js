const N_ = s => s;

export const EMOJI_CATEGORIES = [
    { id: 'all', icon: 'view-grid-symbolic', labelKey: N_('All') },
    { id: 'pinned', icon: 'view-pin-symbolic', labelKey: N_('Pinned') },
    { id: 'recent', icon: 'emoji-recent-symbolic', labelKey: N_('Recent') },
    { id: 'smileys', icon: 'emoji-people-symbolic', labelKey: N_('Smileys') },
    { id: 'people', icon: 'emoji-body-symbolic', labelKey: N_('People') },
    { id: 'animals', icon: 'emoji-nature-symbolic', labelKey: N_('Nature') },
    { id: 'food', icon: 'emoji-food-symbolic', labelKey: N_('Food') },
    { id: 'travel', icon: 'emoji-travel-symbolic', labelKey: N_('Travel') },
    { id: 'activities', icon: 'emoji-activities-symbolic', labelKey: N_('Activities') },
    { id: 'objects', icon: 'emoji-objects-symbolic', labelKey: N_('Objects') },
    { id: 'symbols', icon: 'emoji-symbols-symbolic', labelKey: N_('Symbols') },
    { id: 'flags', icon: 'emoji-flags-symbolic', labelKey: N_('Flags') },
];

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
    if (!tone)
        return char;
    if (COUPLE_ZWJ_RE.test(char))
        return char.replace(COUPLE_ZWJ_RE, `$1${tone}$2$3${tone}`);
    if (char.match(MODIFIER_BASE_RE)?.length === 1)
        return char.replace(SKIN_TONE_BASE_RE, `$1${tone}`);
    return char;
}
