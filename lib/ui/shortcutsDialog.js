import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { formatAcceleratorKeys, GLOBAL_SHORTCUTS, IN_DRAWER_SHORTCUTS } from '../shortcutsData.js';
import { Dialog } from './popups.js';

const SCROLL_STEP = 48;

export class ShortcutsDialog extends Dialog {
    constructor(overlayLayer, settings, _) {
        super(overlayLayer, {
            icon: 'emoji-objects-symbolic',
            title: _('Shortcuts'),
            closeLabel: _('Close'),
        });
        this._settings = settings;
        this._ = _;

        this._scrollView = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this._actor.add_child(this._scrollView);
    }

    _getSections() {
        const _ = this._;
        const globalRows = GLOBAL_SHORTCUTS
            .filter(s => !s.toggleKey || this._settings.get_boolean(s.toggleKey))
            .map(s => {
                const [accelerator] = this._settings.get_strv(s.key);
                return { label: _(s.labelKey), keys: accelerator ? formatAcceleratorKeys(accelerator) : [] };
            });
        return [
            { title: _('Global'), rows: globalRows },
            ...IN_DRAWER_SHORTCUTS.map(({ titleKey, items }) => ({
                title: _(titleKey),
                rows: items.map(({ labelKey, keys }) => ({ label: _(labelKey), keys })),
            })),
        ];
    }

    _buildRow({ label, keys }) {
        const row = new St.BoxLayout({ style_class: 'board-shortcuts-row', x_expand: true });

        const rowLabel = new St.Label({
            text: label,
            style_class: 'board-shortcuts-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        rowLabel.clutter_text.set({ line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE });
        row.add_child(rowLabel);

        const keysBox = new St.BoxLayout({
            style_class: 'board-keycaps',
            y_align: Clutter.ActorAlign.CENTER,
        });
        for (const key of keys)
            keysBox.add_child(new St.Label({ text: key, style_class: 'board-keycap' }));
        if (keys.length === 0)
            keysBox.add_child(new St.Label({ text: this._('Disabled'), style_class: 'board-keycap-disabled' }));
        row.add_child(keysBox);
        return row;
    }

    _buildSection({ title, rows }) {
        const section = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-shortcuts-group',
            x_expand: true,
        });
        section.add_child(new St.Label({ text: title, style_class: 'board-shortcuts-section-title' }));

        const list = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-shortcuts-list',
            x_expand: true,
        });
        rows.forEach((row, i) => {
            if (i > 0)
                list.add_child(new St.Widget({ style_class: 'board-shortcuts-row-divider', x_expand: true }));
            list.add_child(this._buildRow(row));
        });
        section.add_child(list);
        return section;
    }

    toggle(restoreFocus) {
        if (this.isOpen) {
            this.close(true);
            return;
        }

        const { width } = Main.layoutManager.currentMonitor;
        const columnCount = width >= 760 ? 2 : 1;
        const columns = Array.from({ length: columnCount }, () => ({
            box: new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'board-shortcuts-sections',
                x_expand: true,
            }),
            rowCount: 0,
        }));
        for (const section of this._getSections()) {
            const shortest = columns.reduce((a, b) => (b.rowCount < a.rowCount ? b : a));
            shortest.box.add_child(this._buildSection(section));
            shortest.rowCount += section.rows.length + 2;
        }

        const content = new St.BoxLayout({ style_class: 'board-shortcuts-columns', x_expand: true });
        content.layout_manager.homogeneous = true;
        for (const { box } of columns)
            content.add_child(box);
        this._scrollView.child?.destroy();
        this._scrollView.child = content;

        this._present(Math.min(columnCount === 2 ? 920 : 480, width - 48), restoreFocus);
    }

    handleKeyPress(symbol) {
        if (symbol === Clutter.KEY_Down)
            this._scrollView.vadjustment.value += SCROLL_STEP;
        else if (symbol === Clutter.KEY_Up)
            this._scrollView.vadjustment.value -= SCROLL_STEP;
        else
            super.handleKeyPress(symbol);
    }
}
