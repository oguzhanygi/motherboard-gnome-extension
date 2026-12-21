import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { formatAcceleratorKeys, GLOBAL_SHORTCUTS, IN_DRAWER_SHORTCUTS } from '../shortcutsData.js';
import { getMonitorForPoint, isReturnKey } from './viewUtils.js';

export class ShortcutsOverlay {
    constructor({ settings, overlayLayer, gettext }) {
        this._settings = settings;
        this._overlayLayer = overlayLayer;
        this._ = gettext;
        this._isOpen = false;
        this._onCloseFocus = null;

        this._catcher = new St.Widget({
            style_class: 'board-shortcuts-catcher',
            visible: false,
            reactive: true,
        });
        this._catcher.connect('button-press-event', () => {
            this.close(true);
            return Clutter.EVENT_STOP;
        });

        this._dialog = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-shortcuts-dialog',
            visible: false,
            reactive: true,
        });

        this._buildChrome();

        this._overlayLayer.add_child(this._catcher);
        this._overlayLayer.add_child(this._dialog);
    }

    get isOpen() {
        return this._isOpen;
    }

    _buildChrome() {
        const _ = this._;

        const header = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-shortcuts-header',
            x_expand: true,
        });

        header.add_child(new St.Icon({
            icon_name: 'emoji-objects-symbolic',
            icon_size: 16,
            style_class: 'board-shortcuts-header-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        header.add_child(new St.Label({
            text: _('Shortcuts'),
            style_class: 'board-shortcuts-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        this._closeBtn = new St.Button({
            style_class: 'board-circle-btn',
            can_focus: true,
            accessible_name: _('Close'),
            child: new St.Icon({
                icon_name: 'window-close-symbolic',
                icon_size: 14,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
        });
        this._closeBtn.connect('clicked', () => this.close(true));
        header.add_child(this._closeBtn);
        this._dialog.add_child(header);

        this._scrollView = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
            x_expand: true,
            y_expand: true,
        });

        this._sectionsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-shortcuts-sections',
            x_expand: true,
        });

        this._scrollView.set_child(this._sectionsBox);
        this._dialog.add_child(this._scrollView);
    }

    _buildSectionGroup(title, rows) {
        const _ = this._;
        const group = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-shortcuts-group',
            x_expand: true,
        });

        group.add_child(new St.Label({
            text: title,
            style_class: 'board-shortcuts-section-title',
        }));

        const card = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-shortcuts-list',
            x_expand: true,
        });

        rows.forEach((item, idx) => {
            if (idx > 0) {
                card.add_child(new St.Widget({
                    style_class: 'board-shortcuts-row-divider',
                    x_expand: true,
                }));
            }

            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'board-shortcuts-row',
                x_expand: true,
            });

            const label = new St.Label({
                text: item.label,
                style_class: 'board-shortcuts-label',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            label.clutter_text.line_wrap = true;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            row.add_child(label);

            const keysBox = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'board-keycaps',
                y_align: Clutter.ActorAlign.CENTER,
            });

            if (item.keys.length > 0) {
                for (const key of item.keys) {
                    keysBox.add_child(new St.Label({
                        text: key,
                        style_class: 'board-keycap',
                        y_align: Clutter.ActorAlign.CENTER,
                    }));
                }
            } else {
                keysBox.add_child(new St.Label({
                    text: _('Disabled'),
                    style_class: 'board-keycap-disabled',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            row.add_child(keysBox);
            card.add_child(row);
        });

        group.add_child(card);
        return group;
    }

    _rebuildSections(twoCol) {
        const _ = this._;
        this._sectionsBox.destroy_all_children();

        const sections = [];
        const globalRows = [];
        for (const sc of GLOBAL_SHORTCUTS) {
            if (sc.toggleKey && !this._settings.get_boolean(sc.toggleKey))
                continue;
            const accels = this._settings.get_strv(sc.key);
            globalRows.push({
                label: _(sc.labelKey),
                keys: accels.length > 0 ? formatAcceleratorKeys(accels[0]) : [],
            });
        }
        if (globalRows.length > 0)
            sections.push({ title: _('Global'), rows: globalRows });

        for (const section of IN_DRAWER_SHORTCUTS) {
            sections.push({
                title: _(section.titleKey),
                rows: section.items.map(item => ({ label: _(item.labelKey), keys: item.keys })),
            });
        }

        if (!twoCol) {
            for (const sec of sections)
                this._sectionsBox.add_child(this._buildSectionGroup(sec.title, sec.rows));
            return;
        }

        const colsRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'board-shortcuts-columns',
            x_expand: true,
        });
        colsRow.layout_manager.homogeneous = true;

        const cols = [0, 1].map(() => new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-shortcuts-sections',
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        }));
        const weights = [0, 0];

        for (const sec of sections) {
            const target = weights[0] <= weights[1] ? 0 : 1;
            cols[target].add_child(this._buildSectionGroup(sec.title, sec.rows));
            weights[target] += sec.rows.length + 2;
        }

        colsRow.add_child(cols[0]);
        colsRow.add_child(cols[1]);
        this._sectionsBox.add_child(colsRow);
    }

    open(onCloseFocus = null) {
        if (this._isOpen)
            return;

        const [px, py] = global.get_pointer();
        const monitor = getMonitorForPoint(px, py);
        const twoCol = !monitor || monitor.width >= 760;

        this._rebuildSections(twoCol);
        this._onCloseFocus = onCloseFocus;
        this._isOpen = true;

        this._catcher.set_position(0, 0);
        this._catcher.set_size(global.stage.width, global.stage.height);
        this._catcher.visible = true;
        this._dialog.visible = true;

        if (this._scrollView.vadjustment)
            this._scrollView.vadjustment.value = 0;

        try {
            this._dialog.set_size(-1, -1);
            const dlgW = twoCol
                ? Math.min(920, Math.max(680, monitor.width - 48))
                : Math.min(480, Math.max(320, monitor.width - 48));
            const [, natH] = this._dialog.get_preferred_height(dlgW);
            const dlgH = Math.min(Math.round(natH) + 8, Math.max(260, monitor.height - 72));

            this._dialog.set_size(dlgW, dlgH);
            this._dialog.set_position(
                Math.round(monitor.x + (monitor.width - dlgW) / 2),
                Math.round(monitor.y + (monitor.height - dlgH) / 2)
            );
        } catch {
            // Fallback
        }

        this._closeBtn.grab_key_focus();
    }

    close(restoreFocus = false) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._catcher.visible = false;
        this._dialog.visible = false;

        const focusFn = this._onCloseFocus;
        this._onCloseFocus = null;
        if (restoreFocus && focusFn)
            focusFn();
    }

    toggle(onCloseFocus = null) {
        if (this._isOpen)
            this.close(true);
        else
            this.open(onCloseFocus);
    }

    handleKeyPress(symbol) {
        if (!this._isOpen)
            return false;

        if (symbol === Clutter.KEY_Escape || symbol === Clutter.KEY_F1 ||
            isReturnKey(symbol) || symbol === Clutter.KEY_space) {
            this.close(true);
            return true;
        }

        const vadj = this._scrollView.vadjustment;
        if (vadj) {
            if (symbol === Clutter.KEY_Down) {
                vadj.value = Math.min(vadj.upper - vadj.page_size, vadj.value + 48);
                return true;
            }
            if (symbol === Clutter.KEY_Up) {
                vadj.value = Math.max(vadj.lower, vadj.value - 48);
                return true;
            }
        }

        return true;
    }

    destroy() {
        this.close(false);
        this._catcher.destroy();
        this._dialog.destroy();
    }
}
