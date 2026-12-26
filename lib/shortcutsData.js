// Shared keyboard shortcuts catalog used by both the in-drawer Shortcuts overlay and Preferences.

const N_ = s => s;

export const GLOBAL_SHORTCUTS = [
    { key: 'shortcut-toggle-board', labelKey: N_('Toggle Motherboard (Clipboard)') },
    { key: 'shortcut-open-emoji', labelKey: N_('Open Emoji Picker') },
    { key: 'shortcut-open-emoticon', labelKey: N_('Open Emoticon Picker') },
    { key: 'shortcut-open-symbol', labelKey: N_('Open Symbol Picker') },
    { key: 'shortcut-toggle-incognito', labelKey: N_('Toggle Incognito Mode') },
    { key: 'shortcut-copy-color', labelKey: N_('Copy Color'), toggleKey: 'enable-copy-color' },
];

export const IN_DRAWER_SHORTCUTS = [
    {
        titleKey: N_('Navigation'),
        items: [
            { keys: ['Ctrl', 'F'], labelKey: N_('Focus search') },
            { keys: ['Alt', '1–4'], labelKey: N_('Switch tabs') },
            { keys: ['Ctrl', 'Tab'], labelKey: N_('Next tab') },
            { keys: ['Ctrl', 'Shift', 'Tab'], labelKey: N_('Previous tab') },
            { keys: ['Tab'], labelKey: N_('Next section') },
            { keys: ['Shift', 'Tab'], labelKey: N_('Previous section') },
            { keys: ['↑ ↓ ← →'], labelKey: N_('Navigate items') },
            { keys: ['F1'], labelKey: N_('Show keyboard shortcuts') },
            { keys: ['Esc'], labelKey: N_('Clear search or close') },
        ],
    },
    {
        titleKey: N_('Clipboard'),
        items: [
            { keys: ['Enter'], labelKey: N_('Copy or paste selected item') },
            { keys: ['Shift', 'Enter'], labelKey: N_('Alternate action (plain/trimmed, open, file/path)') },
            { keys: ['Ctrl', '1–9'], labelKey: N_('Quick-paste slots 1–9') },
            { keys: ['Menu'], labelKey: N_('Open card context menu') },
            { keys: ['Ctrl', 'P'], labelKey: N_('Pin or unpin item') },
            { keys: ['Home / End'], labelKey: N_('Jump to first or last item') },
            { keys: ['Delete'], labelKey: N_('Delete item') },
        ],
    },
    {
        titleKey: N_('Pickers'),
        items: [
            { keys: ['Enter'], labelKey: N_('Copy or paste selected item') },
            { keys: ['Menu'], labelKey: N_('Open context menu') },
            { keys: ['Ctrl', 'P'], labelKey: N_('Pin or unpin item') },
            { keys: ['Delete'], labelKey: N_('Remove item from Recent') },
        ],
    },
];

const MOD_LABELS = {
    control: 'Ctrl',
    primary: 'Ctrl',
    ctrl: 'Ctrl',
    shift: 'Shift',
    alt: 'Alt',
    mod1: 'Alt',
    super: 'Super',
    meta: 'Meta',
    hyper: 'Hyper',
};

const KEY_LABELS = {
    return: 'Enter',
    kp_enter: 'Enter',
    iso_enter: 'Enter',
    escape: 'Esc',
    backspace: 'Backspace',
    delete: 'Delete',
    space: 'Space',
    tab: 'Tab',
    iso_left_tab: 'Tab',
    up: '↑',
    down: '↓',
    left: '←',
    right: '→',
    page_up: 'PgUp',
    page_down: 'PgDn',
};

// "<Control><Shift>v" → ['Ctrl', 'Shift', 'V']
export function formatAcceleratorKeys(accelerator) {
    const modifiers = [...accelerator.matchAll(/<([^>]+)>/g)].map(([, name]) => MOD_LABELS[name.toLowerCase()] ?? name);
    const key = accelerator.replace(/<[^>]+>/g, '');
    return [...modifiers, KEY_LABELS[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key)];
}
