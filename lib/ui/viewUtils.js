import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

// Names ending in .svg are icons bundled with the extension, all others come from the icon theme
export function getIcon(name) {
    if (!name.endsWith('.svg'))
        return Gio.ThemedIcon.new_with_default_fallbacks(name);
    const { path } = Extension.lookupByURL(import.meta.url);
    return Gio.icon_new_for_string(GLib.build_filenamev([path, 'icons', name]));
}

export function setStyleClass(widget, styleClass, enabled) {
    if (enabled)
        widget.add_style_class_name(styleClass);
    else
        widget.remove_style_class_name(styleClass);
}

// Returns the digit (1-9) typed with the main keys or the keypad, or 0 for other keys
export function getDigit(symbol) {
    return '123456789'.indexOf(String.fromCodePoint(Clutter.keysym_to_unicode(symbol))) + 1;
}

export function isReducedMotionEnabled() {
    return St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE;
}

export function formatBytes(bytes) {
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRelativeTime(timestamp, _) {
    const seconds = Math.floor((Date.now() - timestamp) / 1000);
    if (seconds < 10)
        return _('Just now');
    if (seconds < 60)
        return _('%ds ago').replace('%d', seconds);
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60)
        return _('%dm ago').replace('%d', minutes);
    const hours = Math.floor(minutes / 60);
    if (hours < 24)
        return _('%dh ago').replace('%d', hours);
    return _('%dd ago').replace('%d', Math.floor(hours / 24));
}
