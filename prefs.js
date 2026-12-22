import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { GLOBAL_SHORTCUTS, IN_DRAWER_SHORTCUTS } from './lib/shortcutsData.js';

export default class BoardPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const _ = text => this.gettext(text);
        const signalIds = [];

        window.set_default_size(660, 640);
        window.set_search_enabled(true);

        window.add(this._buildGeneralPage(settings, signalIds, _));
        window.add(this._buildHistoryPage(settings, _));
        window.add(this._buildPrivacyPage(settings, window, signalIds, _));
        window.add(this._buildShortcutsPage(settings, window, signalIds, _));

        window.connect('close-request', () => {
            for (const id of signalIds)
                settings.disconnect(id);
            signalIds.length = 0;
            return false;
        });
    }

    _addSwitchRow(group, settings, key, title, subtitle = '') {
        const props = { title, use_markup: false };
        if (subtitle)
            props.subtitle = subtitle;
        const row = new Adw.SwitchRow(props);
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
        return row;
    }

    _addSpinRow(group, settings, key, { title, subtitle = '', lower, upper, step, page }) {
        const props = {
            title,
            use_markup: false,
            adjustment: new Gtk.Adjustment({
                lower,
                upper,
                step_increment: step,
                page_increment: page,
                value: settings.get_int(key),
            }),
        };
        if (subtitle)
            props.subtitle = subtitle;
        const row = new Adw.SpinRow(props);
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
        return row;
    }

    _addComboRow(group, settings, key, { title, subtitle = '', options, isInt = false }) {
        const props = {
            title,
            use_markup: false,
            model: Gtk.StringList.new(options.map(o => o.label)),
        };
        if (subtitle)
            props.subtitle = subtitle;

        const row = new Adw.ComboRow(props);
        const current = isInt ? settings.get_int(key) : settings.get_string(key);
        row.selected = Math.max(0, options.findIndex(o => o.value === current));
        row.connect('notify::selected', () => {
            const opt = options[row.selected];
            if (!opt)
                return;
            if (isInt)
                settings.set_int(key, opt.value);
            else
                settings.set_string(key, opt.value);
        });
        group.add(row);
        return row;
    }

    _buildGeneralPage(settings, signalIds, _) {
        const page = new Adw.PreferencesPage({
            title: _('General'),
            icon_name: 'preferences-system-symbolic',
        });

        const layoutGroup = new Adw.PreferencesGroup({
            title: _('Layout'),
        });

        this._addComboRow(layoutGroup, settings, 'dock-position', {
            title: _('Position'),
            subtitle: _('Drag an edge to resize'),
            options: [
                { value: 'bottom', label: _('Bottom') },
                { value: 'top', label: _('Top') },
                { value: 'left', label: _('Left') },
                { value: 'right', label: _('Right') },
                { value: 'floating', label: _('Floating') },
            ],
        });

        const edgeMarginRow = this._addSpinRow(layoutGroup, settings, 'edge-margin', {
            title: _('Edge Margin'),
            subtitle: _('Space around the window in pixels (0 sticks to edges)'),
            lower: 0,
            upper: 48,
            step: 2,
            page: 8,
        });
        const syncEdgeMarginSensitivity = () => {
            edgeMarginRow.sensitive = settings.get_string('dock-position') !== 'floating';
        };
        syncEdgeMarginSensitivity();
        signalIds.push(settings.connect('changed::dock-position', syncEdgeMarginSensitivity));

        this._addSwitchRow(
            layoutGroup,
            settings,
            'show-panel-indicator',
            _('Show Top Bar Icon')
        );

        const animateIndicatorRow = this._addSwitchRow(
            layoutGroup,
            settings,
            'animate-panel-indicator',
            _('Animate Top Bar Icon'),
            _('Shake the top bar icon when copying')
        );
        settings.bind('show-panel-indicator', animateIndicatorRow, 'sensitive', Gio.SettingsBindFlags.GET);

        this._addSwitchRow(
            layoutGroup,
            settings,
            'remember-state',
            _('Remember State'),
            _('Keep tab, search, and filters when reopening')
        );

        this._addComboRow(layoutGroup, settings, 'background-blur', {
            title: _('Background Blur'),
            options: [
                { value: 'auto', label: _('Follow Blur my Shell') },
                { value: 'always', label: _('Always On') },
                { value: 'off', label: _('Off') },
            ],
        });

        page.add(layoutGroup);

        const behaviorGroup = new Adw.PreferencesGroup({ title: _('Clipboard') });

        this._addSwitchRow(
            behaviorGroup,
            settings,
            'auto-paste',
            _('Paste on Selection'),
            _('Paste into the active window on click or Enter')
        );

        this._addComboRow(behaviorGroup, settings, 'file-default-paste', {
            title: _('File Paste Action'),
            subtitle: _('Default action on click or Enter'),
            options: [
                { value: 'path', label: _('Paste as Path') },
                { value: 'file', label: _('Paste as File') },
            ],
        });

        this._addComboRow(behaviorGroup, settings, 'text-alternate-action', {
            title: _('Alternate Text Action'),
            subtitle: _('Action on Shift+Click or Shift+Enter'),
            options: [
                { value: 'plain', label: _('Paste Without Formatting') },
                { value: 'trim', label: _('Paste Trimmed') },
            ],
        });

        page.add(behaviorGroup);

        const colorGroup = new Adw.PreferencesGroup({ title: _('Copy Color') });

        this._addSwitchRow(
            colorGroup,
            settings,
            'enable-copy-color',
            _('Enable'),
            _('Pick any color from the screen')
        );

        const colorFormatRow = this._addComboRow(colorGroup, settings, 'color-copy-format', {
            title: _('Format'),
            options: [
                { value: 'hex', label: 'HEX (#rrggbb)' },
                { value: 'rgb', label: 'RGB (rgb(r, g, b))' },
                { value: 'hsl', label: 'HSL (hsl(h, s%, l%))' },
            ],
        });
        settings.bind('enable-copy-color', colorFormatRow, 'sensitive', Gio.SettingsBindFlags.GET);

        page.add(colorGroup);
        return page;
    }

    _buildHistoryPage(settings, _) {
        const page = new Adw.PreferencesPage({
            title: _('History'),
            icon_name: 'document-open-recent-symbolic',
        });

        const limitsGroup = new Adw.PreferencesGroup({ title: _('Limits') });

        this._addSpinRow(limitsGroup, settings, 'history-size', {
            title: _('Clipboard'),
            subtitle: _('Max unpinned items'),
            lower: 10, upper: 500, step: 5, page: 25,
        });

        this._addSpinRow(limitsGroup, settings, 'emoji-history-size', {
            title: _('Emoji'),
            lower: 8, upper: 200, step: 4, page: 16,
        });

        this._addSpinRow(limitsGroup, settings, 'emoticon-history-size', {
            title: _('Emoticons'),
            lower: 8, upper: 200, step: 4, page: 16,
        });

        this._addSpinRow(limitsGroup, settings, 'symbol-history-size', {
            title: _('Symbols'),
            lower: 8, upper: 200, step: 4, page: 16,
        });

        this._addSpinRow(limitsGroup, settings, 'max-image-size-mb', {
            title: _('Max Image Size (MB)'),
            lower: 1, upper: 50, step: 1, page: 5,
        });

        page.add(limitsGroup);

        const storageGroup = new Adw.PreferencesGroup({ title: _('Storage') });

        this._addSwitchRow(
            storageGroup,
            settings,
            'persist-history',
            _('Save History'),
            _('Store in ~/.local/share/motherboard across restarts')
        );

        page.add(storageGroup);
        return page;
    }

    _buildPrivacyPage(settings, window, signalIds, _) {
        const page = new Adw.PreferencesPage({
            title: _('Privacy'),
            icon_name: 'security-high-symbolic',
        });

        const recordingGroup = new Adw.PreferencesGroup({ title: _('Recording') });

        this._addSwitchRow(
            recordingGroup,
            settings,
            'incognito-mode',
            _('Incognito Mode'),
            _('Pause clipboard recording')
        );

        this._addComboRow(recordingGroup, settings, 'incognito-timeout-minutes', {
            title: _('Incognito Timer'),
            isInt: true,
            options: [
                { value: 0, label: _('Off (Manual)') },
                { value: 5, label: _('5 minutes') },
                { value: 15, label: _('15 minutes') },
                { value: 30, label: _('30 minutes') },
                { value: 60, label: _('1 hour') },
            ],
        });

        this._addComboRow(recordingGroup, settings, 'auto-clear-hours', {
            title: _('Auto-Expire Items'),
            isInt: true,
            options: [
                { value: 0, label: _('Never') },
                { value: 1, label: _('1 hour') },
                { value: 6, label: _('6 hours') },
                { value: 24, label: _('24 hours') },
                { value: 168, label: _('7 days') },
            ],
        });

        this._addSwitchRow(
            recordingGroup,
            settings,
            'track-source-app',
            _('Track Source App'),
            _('Show which app each item was copied from')
        );

        page.add(recordingGroup);

        const exclGroup = new Adw.PreferencesGroup({
            title: _('Excluded Apps'),
            description: _('Match by app name or window class.'),
        });

        const resetBtn = new Gtk.Button({ label: _('Restore Defaults'), valign: Gtk.Align.CENTER });
        resetBtn.add_css_class('flat');
        resetBtn.connect('clicked', () => {
            settings.reset('excluded-apps');
            window.add_toast(new Adw.Toast({ title: _('Default exclusions restored') }));
        });
        exclGroup.set_header_suffix(resetBtn);

        this._addSwitchRow(
            exclGroup,
            settings,
            'enable-app-exclusions',
            _('Enable')
        );

        const addRow = new Adw.EntryRow({
            title: _('Add app name or class…'),
            show_apply_button: true,
        });
        addRow.connect('apply', () => {
            const name = addRow.get_text().trim();
            if (!name)
                return;
            const current = settings.get_strv('excluded-apps');
            if (!current.some(item => item.toLowerCase() === name.toLowerCase())) {
                current.push(name);
                settings.set_strv('excluded-apps', current);
            }
            addRow.set_text('');
        });
        exclGroup.add(addRow);

        let appRows = [];
        const rebuildExcludedRows = () => {
            for (const r of appRows)
                exclGroup.remove(r);
            appRows = [];

            const enabled = settings.get_boolean('enable-app-exclusions');
            addRow.sensitive = enabled;

            const apps = settings.get_strv('excluded-apps');
            if (apps.length === 0) {
                const emptyRow = new Adw.ActionRow({
                    title: _('No excluded apps'),
                    use_markup: false,
                    sensitive: false,
                });
                exclGroup.add(emptyRow);
                appRows.push(emptyRow);
                return;
            }

            for (const appName of apps) {
                const row = new Adw.ActionRow({
                    title: appName,
                    use_markup: false,
                    sensitive: enabled,
                });
                const removeBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    tooltip_text: _('Remove'),
                    valign: Gtk.Align.CENTER,
                });
                removeBtn.add_css_class('flat');
                removeBtn.connect('clicked', () => {
                    const updated = settings.get_strv('excluded-apps').filter(a => a !== appName);
                    settings.set_strv('excluded-apps', updated);
                });
                row.add_suffix(removeBtn);
                exclGroup.add(row);
                appRows.push(row);
            }
        };

        rebuildExcludedRows();
        signalIds.push(
            settings.connect('changed::excluded-apps', rebuildExcludedRows),
            settings.connect('changed::enable-app-exclusions', rebuildExcludedRows)
        );

        page.add(exclGroup);
        return page;
    }

    _buildShortcutsPage(settings, window, signalIds, _) {
        const page = new Adw.PreferencesPage({
            title: _('Shortcuts'),
            icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        });

        const group = new Adw.PreferencesGroup({
            title: _('Global'),
            description: _('Click a shortcut to change it, or press Backspace to disable.'),
        });

        for (const sc of GLOBAL_SHORTCUTS) {
            const title = _(sc.labelKey);
            const row = new Adw.ActionRow({
                title,
                use_markup: false,
            });

            const shortcutLabel = new Gtk.ShortcutLabel({
                disabled_text: _('Disabled'),
                valign: Gtk.Align.CENTER,
            });

            const syncLabel = () => {
                const arr = settings.get_strv(sc.key);
                shortcutLabel.set_accelerator(arr.length > 0 ? arr[0] : '');
            };
            syncLabel();
            signalIds.push(settings.connect(`changed::${sc.key}`, syncLabel));

            const editBtn = new Gtk.Button({ child: shortcutLabel, valign: Gtk.Align.CENTER });
            editBtn.add_css_class('flat');
            editBtn.connect('clicked', () => this._promptShortcut(window, settings, sc.key, title, _));

            const resetBtn = new Gtk.Button({
                icon_name: 'edit-undo-symbolic',
                tooltip_text: _('Reset to default'),
                valign: Gtk.Align.CENTER,
            });
            resetBtn.add_css_class('flat');
            resetBtn.connect('clicked', () => settings.reset(sc.key));

            row.add_suffix(editBtn);
            row.add_suffix(resetBtn);
            row.set_activatable_widget(editBtn);
            if (sc.toggleKey)
                settings.bind(sc.toggleKey, row, 'sensitive', Gio.SettingsBindFlags.GET);
            group.add(row);
        }

        page.add(group);

        for (const section of IN_DRAWER_SHORTCUTS) {
            const secGroup = new Adw.PreferencesGroup({
                title: _(section.titleKey),
            });
            for (const item of section.items) {
                const row = new Adw.ActionRow({
                    title: _(item.labelKey),
                    use_markup: false,
                });
                const keysBox = new Gtk.Box({
                    orientation: Gtk.Orientation.HORIZONTAL,
                    spacing: 4,
                    valign: Gtk.Align.CENTER,
                });
                for (const key of item.keys) {
                    keysBox.append(new Gtk.Label({
                        label: key,
                        css_classes: ['keycap'],
                        valign: Gtk.Align.CENTER,
                    }));
                }
                row.add_suffix(keysBox);
                secGroup.add(row);
            }
            page.add(secGroup);
        }

        return page;
    }

    _promptShortcut(parentWindow, settings, key, title, _) {
        const dialog = new Gtk.Window({
            title,
            transient_for: parentWindow,
            modal: true,
            resizable: false,
            default_width: 380,
            default_height: 170,
        });

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 24,
            margin_bottom: 24,
            margin_start: 24,
            margin_end: 24,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });

        box.append(new Gtk.Label({ label: _('Press a new key combination…'), css_classes: ['title-3'] }));
        box.append(new Gtk.Label({ label: _('Press Escape to cancel, or Backspace to disable.'), css_classes: ['dim-label'] }));
        dialog.set_child(box);

        const controller = new Gtk.EventControllerKey();
        controller.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
            const mask = state & Gtk.accelerator_get_default_mod_mask();

            if (keyval === Gdk.KEY_Escape && mask === 0) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if ((keyval === Gdk.KEY_BackSpace || keyval === Gdk.KEY_Delete) && mask === 0) {
                settings.set_strv(key, []);
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (
                keyval === Gdk.KEY_Shift_L || keyval === Gdk.KEY_Shift_R ||
                keyval === Gdk.KEY_Control_L || keyval === Gdk.KEY_Control_R ||
                keyval === Gdk.KEY_Alt_L || keyval === Gdk.KEY_Alt_R ||
                keyval === Gdk.KEY_Super_L || keyval === Gdk.KEY_Super_R ||
                keyval === Gdk.KEY_Meta_L || keyval === Gdk.KEY_Meta_R
            ) {
                return Gdk.EVENT_PROPAGATE;
            }

            if (!Gtk.accelerator_valid(keyval, mask) || mask === 0)
                return Gdk.EVENT_STOP;

            const accel = Gtk.accelerator_name(keyval, mask);
            if (accel) {
                settings.set_strv(key, [accel]);
                dialog.close();
            }
            return Gdk.EVENT_STOP;
        });

        dialog.add_controller(controller);
        dialog.present();
    }
}
