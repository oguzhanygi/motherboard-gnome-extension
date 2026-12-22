import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export function getMonitorForPoint(px, py) {
    const monitors = Main.layoutManager.monitors || [];
    for (const m of monitors) {
        if (px >= m.x && px < m.x + m.width && py >= m.y && py < m.y + m.height)
            return m;
    }
    return Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
}

export function loadExtensionIcon(extensionPath, filename) {
    return Gio.icon_new_for_string(
        GLib.build_filenamev([extensionPath, 'icons', filename])
    );
}

export function isReturnKey(symbol) {
    return symbol === Clutter.KEY_Return ||
        symbol === Clutter.KEY_KP_Enter ||
        symbol === Clutter.KEY_ISO_Enter;
}

export function buildEmptyState({ iconName = null, gicon = null, title, subtitle = null }) {
    const box = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        style_class: 'board-empty-box',
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        x_expand: true,
        y_expand: true,
    });

    if (gicon || iconName) {
        const iconProps = {
            style_class: 'board-empty-icon',
            x_align: Clutter.ActorAlign.CENTER,
        };
        if (gicon)
            iconProps.gicon = gicon;
        else
            iconProps.icon_name = iconName;
        box.add_child(new St.Icon(iconProps));
    }

    if (title) {
        box.add_child(new St.Label({
            text: title,
            style_class: 'board-empty-title',
            x_align: Clutter.ActorAlign.CENTER,
        }));
    }

    if (subtitle) {
        const label = new St.Label({
            text: subtitle,
            style_class: 'board-empty-subtitle',
            x_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.line_wrap = true;
        box.add_child(label);
    }

    return box;
}

export function handleDropdownTriggerKey(symbol, dropdown, focusSearchFn) {
    if (symbol === Clutter.KEY_Down || isReturnKey(symbol) || symbol === Clutter.KEY_space) {
        dropdown.open();
        return true;
    }
    if (symbol === Clutter.KEY_Left) {
        focusSearchFn();
        return true;
    }
    return false;
}

export function attachSearchClearIcon(entry) {
    const clearIcon = new St.Icon({
        icon_name: 'edit-clear-symbolic',
        style_class: 'board-search-clear-icon',
    });

    const syncIcon = () => {
        const hasText = entry.get_text().length > 0;
        entry.set_secondary_icon(hasText ? clearIcon : null);
    };

    const textId = entry.clutter_text.connect('text-changed', syncIcon);
    const clickId = entry.connect('secondary-icon-clicked', () => {
        entry.set_text('');
        entry.grab_key_focus();
    });
    syncIcon();

    return () => {
        entry.clutter_text.disconnect(textId);
        entry.disconnect(clickId);
        entry.set_secondary_icon(null);
    };
}

export function attachSearchActivate(entry, onActivate) {
    const text = entry.clutter_text;
    text.activatable = false;

    const controller = new Clutter.KeyController();
    const pressId = controller.connect('key-press', () => {
        const [, symbol] = controller.get_key();
        if (isReturnKey(symbol)) {
            const [, pressed, latched, locked] = controller.get_state();
            const shiftHeld = ((pressed | latched | locked) & Clutter.ModifierType.SHIFT_MASK) !== 0;
            onActivate(shiftHeld);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    text.add_action(controller);

    return () => {
        controller.disconnect(pressId);
        text.remove_action(controller);
    };
}

export function formatBytes(bytes) {
    if (!bytes || bytes < 0)
        return '0 B';
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRelativeTime(timestamp, gettext) {
    const _ = gettext;
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (diffSec < 10)
        return _('Just now');
    if (diffSec < 60)
        return _('%ds ago').replace('%d', String(diffSec));
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60)
        return _('%dm ago').replace('%d', String(diffMin));
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24)
        return _('%dh ago').replace('%d', String(diffHr));
    const diffDay = Math.floor(diffHr / 24);
    return _('%dd ago').replace('%d', String(diffDay));
}

export function scrollActorIntoViewVertically(scrollView, actor, padding = 4) {
    const vadj = scrollView.vadjustment;
    if (!vadj)
        return;
    const box = actor.get_allocation_box();
    if (box.y2 <= box.y1)
        return;
    if (box.y1 < vadj.value)
        vadj.value = Math.max(vadj.lower, box.y1 - padding);
    else if (box.y2 > vadj.value + vadj.page_size)
        vadj.value = Math.max(vadj.lower, Math.min(vadj.upper - vadj.page_size, box.y2 - vadj.page_size + padding));
}

export function isReducedMotionEnabled() {
    return St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE;
}
