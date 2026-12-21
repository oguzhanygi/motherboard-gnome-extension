import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

const BMS_UUID = 'blur-my-shell@aunetx';
const BMS_ROOT_SCHEMA = 'org.gnome.shell.extensions.blur-my-shell';
const BMS_POPUP_SCHEMA = 'org.gnome.shell.extensions.blur-my-shell.popup';
const BMS_PANEL_SCHEMA = 'org.gnome.shell.extensions.blur-my-shell.panel';

const BMS_OPT_IN_CLASS = 'bms-popup-blur-target';
const BMS_SKIP_CLASS = 'bms-popup-blur-skip';
const BMS_APPLIED_CLASS = 'bms-popup-blurred';

const DEFAULT_CSS_RADIUS = 18.0;
const CORNER_AA = 0.75;
const DEFAULT_BLUR_RADIUS = 50;
const DEFAULT_BLUR_BRIGHTNESS = 0.60;
const DEFAULT_BLUR_BRIGHTNESS_LIGHT = 0.92;

const ROUNDED_CORNER_DECLARATIONS = `
uniform vec2 u_size;
uniform float u_radius;
uniform float u_aa;
`;

const ROUNDED_CORNER_POST = `
vec2 half_size = u_size * 0.5;
vec2 p = cogl_tex_coord0_in.st * u_size - half_size;
vec2 inset = max(half_size - vec2(u_radius + 0.5), vec2(0.0));
vec2 q = abs(p) - inset;
float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;
float alpha = 1.0 - smoothstep(-u_aa, u_aa, dist);
cogl_color_out *= alpha;
`;

const RoundedCornerEffect = GObject.registerClass(
class BoardRoundedCornerEffect extends Clutter.ShaderEffect {
    _init(getRadiusFn) {
        super._init();
        this._getRadiusFn = getRadiusFn;
        this._width = 1;
        this._height = 1;
        this._radius = DEFAULT_CSS_RADIUS;
    }

    setGeometry(width, height, radius) {
        this._width = Math.max(1, width);
        this._height = Math.max(1, height);
        this._radius = Math.max(0, Math.min(radius, Math.min(this._width, this._height) * 0.5));
        this.queue_repaint();
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(
            Cogl.SnippetHook.FRAGMENT,
            ROUNDED_CORNER_DECLARATIONS,
            ROUNDED_CORNER_POST
        );
    }

    vfunc_paint_target(node, paintContext) {
        const actor = this.get_actor();
        const w = Math.max(1, actor ? actor.width : this._width);
        const h = Math.max(1, actor ? actor.height : this._height);
        const liveRadius = this._getRadiusFn ? this._getRadiusFn() : this._radius;
        const r = Math.max(0, Math.min(liveRadius, Math.min(w, h) * 0.5));

        this.set_uniform_float('u_size', 2, [w, h]);
        this.set_uniform_float('u_radius', 1, [r]);
        this.set_uniform_float('u_aa', 1, [CORNER_AA]);

        super.vfunc_paint_target(node, paintContext);
    }
});

export class BlurController {
    constructor(settings, blurActor, drawerActor) {
        this._settings = settings;
        this._blurActor = blurActor;
        this._drawerActor = drawerActor;

        this._blurInner = null;
        this._blurClone = null;
        this._blurEffect = null;
        this._cornerEffect = null;
        this._isActive = false;
        this._inSync = false;
        this._isLightTheme = false;

        this._width = 360;
        this._height = 360;
        this._posXSignalId = 0;
        this._posYSignalId = 0;

        this._shellSettings = null;
        this._bmsRootSettings = null;
        this._bmsPopupSettings = null;
        this._bmsRootKeys = [];
        this._bmsPopupKeys = [];
        this._powerMonitor = null;
        this._externalSignals = [];

        this._initExternalWatchers();

        this._modeSignalId = this._settings.connect('changed::background-blur', () => {
            this.sync();
        });

        this._styleChangedId = this._drawerActor.connect('style-changed', () => {
            if (this._inSync)
                return;
            // If Blur my Shell natively attached or detached `bms-popup-blurred`, switch cleanly
            // between BMS's own popup blur layer and our fallback rounded blur pipeline.
            const handledByBms = this._isHandledByBms();
            if (handledByBms && this._blurInner) {
                this._teardownPipeline();
                this._blurActor.visible = false;
            } else if (!handledByBms && this._isActive && !this._blurInner) {
                this.sync();
            } else if (this._cornerEffect) {
                this._cornerEffect.setGeometry(this._width, this._height, this._getDrawerCornerRadius());
            }
        });

        this.sync();
    }

    _isHandledByBms() {
        return this._drawerActor.has_style_class_name(BMS_APPLIED_CLASS);
    }

    _getScaleFactor() {
        try {
            return St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        } catch {
            return 1;
        }
    }

    _getDrawerCornerRadius() {
        try {
            if (this._drawerActor && this._drawerActor.get_stage()) {
                const node = this._drawerActor.get_theme_node();
                const r = node.get_border_radius(St.Corner.TOPLEFT);
                if (r >= 0)
                    return r;
            }
        } catch {
            // Fallback below
        }
        return DEFAULT_CSS_RADIUS * this._getScaleFactor();
    }

    _watchExternal(target, signal) {
        this._externalSignals.push({
            target,
            id: target.connect(signal, () => this.sync()),
        });
    }

    _initExternalWatchers() {
        try {
            this._shellSettings = new Gio.Settings({ schema_id: 'org.gnome.shell' });
            this._watchExternal(this._shellSettings, 'changed::enabled-extensions');
            this._watchExternal(this._shellSettings, 'changed::disable-user-extensions');
        } catch {
            this._shellSettings = null;
        }

        const { root, popup } = this._loadBlurMyShellSettings();
        this._bmsRootSettings = root;
        this._bmsPopupSettings = popup;

        if (this._bmsRootSettings) {
            this._bmsRootKeys = this._bmsRootSettings.settings_schema.list_keys();
            this._watchExternal(this._bmsRootSettings, 'changed');
        }
        if (this._bmsPopupSettings) {
            this._bmsPopupKeys = this._bmsPopupSettings.settings_schema.list_keys();
            this._watchExternal(this._bmsPopupSettings, 'changed');
        }

        try {
            this._powerMonitor = Gio.PowerProfileMonitor.dup_default();
            this._watchExternal(this._powerMonitor, 'notify::power-saver-enabled');
        } catch {
            this._powerMonitor = null;
        }
    }

    _loadBlurMyShellSettings() {
        const schemaDirs = [
            GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', BMS_UUID, 'schemas']),
            `/usr/share/gnome-shell/extensions/${BMS_UUID}/schemas`,
            `/usr/local/share/gnome-shell/extensions/${BMS_UUID}/schemas`,
        ];

        const lookupFromSource = source => {
            if (!source)
                return null;
            const rootSchema = source.lookup(BMS_ROOT_SCHEMA, true);
            const popupSchema = source.lookup(BMS_POPUP_SCHEMA, true) || source.lookup(BMS_PANEL_SCHEMA, true);
            if (!rootSchema && !popupSchema)
                return null;
            return {
                root: rootSchema ? new Gio.Settings({ settings_schema: rootSchema }) : null,
                popup: popupSchema ? new Gio.Settings({ settings_schema: popupSchema }) : null,
            };
        };

        for (const dir of schemaDirs) {
            if (!GLib.file_test(GLib.build_filenamev([dir, 'gschemas.compiled']), GLib.FileTest.EXISTS))
                continue;
            try {
                const source = Gio.SettingsSchemaSource.new_from_directory(
                    dir,
                    Gio.SettingsSchemaSource.get_default(),
                    false
                );
                const found = lookupFromSource(source);
                if (found)
                    return found;
            } catch {
                // Try next path
            }
        }

        try {
            const found = lookupFromSource(Gio.SettingsSchemaSource.get_default());
            if (found)
                return found;
        } catch {
            // Not installed
        }

        return { root: null, popup: null };
    }

    _isBlurMyShellEnabled() {
        if (global.blur_my_shell)
            return true;

        if (!this._shellSettings)
            return false;

        try {
            if (this._shellSettings.get_boolean('disable-user-extensions'))
                return false;
            const enabled = this._shellSettings.get_strv('enabled-extensions') || [];
            return enabled.includes(BMS_UUID);
        } catch {
            return false;
        }
    }

    _isBlurMyShellPausedByPowerSaver() {
        if (!this._powerMonitor?.power_saver_enabled)
            return false;

        // Check BMS's own power-saver toggle if available; defaults to true (BMS v77+ default)
        if (this._bmsRootSettings) {
            try {
                const psKey = this._bmsRootKeys.find(k => /power[-_]?saver/i.test(k));
                if (psKey) {
                    const val = this._bmsRootSettings.get_value(psKey);
                    if (val.get_type_string() === 'b')
                        return val.get_boolean();
                }
            } catch {
                // Fall through to default true
            }
        }
        return true;
    }

    _isBlurMyShellActive() {
        if (!this._isBlurMyShellEnabled())
            return false;
        if (this._isBlurMyShellPausedByPowerSaver())
            return false;

        if (this._bmsPopupSettings && this._bmsPopupKeys.includes('blur')) {
            try {
                if (!this._bmsPopupSettings.get_boolean('blur'))
                    return false;
            } catch {
            }
        }
        return true;
    }

    setLightTheme(isLight) {
        const next = Boolean(isLight);
        if (this._isLightTheme === next)
            return;
        this._isLightTheme = next;
        if (this._isActive && this._blurEffect) {
            const { radius, brightness } = this._readBlurParams();
            this._blurEffect.radius = radius;
            this._blurEffect.brightness = brightness;
        }
    }

    _readBlurParams() {
        let radius = DEFAULT_BLUR_RADIUS;
        let brightness = this._isLightTheme ? DEFAULT_BLUR_BRIGHTNESS_LIGHT : DEFAULT_BLUR_BRIGHTNESS;

        if (this._bmsRootSettings && this._bmsRootKeys.includes('pipelines')) {
            try {
                let pipelineId = 'pipeline_default';
                let autoMode = false;
                if (this._bmsPopupSettings) {
                    if (this._bmsPopupKeys.includes('pipeline'))
                        pipelineId = this._bmsPopupSettings.get_string('pipeline') || pipelineId;
                    if (this._bmsPopupKeys.includes('pipeline-auto-mode'))
                        autoMode = this._bmsPopupSettings.get_boolean('pipeline-auto-mode');
                }

                const variant = this._bmsRootSettings.get_value('pipelines');
                const pipelines = variant ? variant.recursiveUnpack() : null;
                if (this._isLightTheme && autoMode && pipelines?.pipeline_default_light)
                    pipelineId = 'pipeline_default_light';
                const activePipeline = pipelines?.[pipelineId] || pipelines?.pipeline_default;
                const effects = Array.isArray(activePipeline?.effects) ? activePipeline.effects : [];

                for (const eff of effects) {
                    if (!eff || !eff.params)
                        continue;
                    const params = eff.params;
                    if (typeof params.unscaled_radius === 'number' && params.unscaled_radius > 0)
                        radius = Math.max(12, Math.min(90, Math.round(params.unscaled_radius)));
                    else if (typeof params.radius === 'number' && params.radius > 0)
                        radius = Math.max(12, Math.min(90, Math.round(params.radius)));
                    else if (typeof params.sigma === 'number' && params.sigma > 0)
                        radius = Math.max(12, Math.min(90, Math.round(params.sigma * 2.0)));

                    if (typeof params.brightness === 'number' && params.brightness > 0 && params.brightness <= 1)
                        brightness = Math.max(0.25, Math.min(1.0, params.brightness));
                }
            } catch (e) {
                console.debug(`[Motherboard] Could not parse Blur my Shell pipeline: ${e.message}`);
            }
        }

        return { radius, brightness };
    }

    _syncClonePosition() {
        if (!this._blurClone)
            return;
        const bx = Math.round(this._blurActor.x);
        const by = Math.round(this._blurActor.y);
        this._blurClone.set_position(-bx, -by);
        this._blurClone.set_clip(bx, by, this._width, this._height);
    }

    updateGeometry(width, height) {
        this._width = Math.max(1, Math.round(width));
        this._height = Math.max(1, Math.round(height));

        if (this._blurInner) {
            this._blurInner.set_position(0, 0);
            this._blurInner.set_size(this._width, this._height);
        }
        this._syncClonePosition();

        if (this._cornerEffect) {
            this._cornerEffect.setGeometry(
                this._width,
                this._height,
                this._getDrawerCornerRadius()
            );
        }
    }

    _teardownPipeline() {
        if (this._posXSignalId) {
            this._blurActor.disconnect(this._posXSignalId);
            this._posXSignalId = 0;
        }
        if (this._posYSignalId) {
            this._blurActor.disconnect(this._posYSignalId);
            this._posYSignalId = 0;
        }
        if (this._cornerEffect) {
            try {
                this._blurActor.remove_effect_by_name('board-bg-corner');
            } catch {
            }
            this._cornerEffect = null;
        }
        if (this._blurEffect && this._blurInner) {
            try {
                this._blurInner.remove_effect_by_name('board-bg-blur');
            } catch {
            }
        }
        this._blurEffect = null;
        if (this._blurInner) {
            this._blurInner.destroy();
            this._blurInner = null;
        }
        this._blurClone = null;
    }

    _setupPipeline(radius, brightness) {
        if (this._blurInner && this._blurEffect) {
            this._blurEffect.radius = radius;
            this._blurEffect.brightness = brightness;
            this.updateGeometry(
                this._blurActor.width || this._width,
                this._blurActor.height || this._height
            );
            return true;
        }

        try {
            // Standalone fallback when Blur my Shell v78+ native popup blur is not attached:
            // Clone global.window_group, blur with Shell.BlurEffect (ACTOR mode), and clip
            // cleanly to the drawer's exact scaled border-radius via SDF fragment shader.
            this._blurInner = new Clutter.Actor({
                reactive: false,
                clip_to_allocation: true,
            });
            this._blurClone = new Clutter.Clone({
                source: global.window_group,
                reactive: false,
            });
            this._blurInner.add_child(this._blurClone);

            this._blurEffect = new Shell.BlurEffect({
                mode: Shell.BlurMode.ACTOR,
                radius,
                brightness,
            });
            this._blurInner.add_effect_with_name('board-bg-blur', this._blurEffect);
            this._blurActor.add_child(this._blurInner);

            this._cornerEffect = new RoundedCornerEffect(() => this._getDrawerCornerRadius());
            this._blurActor.add_effect_with_name('board-bg-corner', this._cornerEffect);

            this._posXSignalId = this._blurActor.connect('notify::x', () => this._syncClonePosition());
            this._posYSignalId = this._blurActor.connect('notify::y', () => this._syncClonePosition());

            this.updateGeometry(
                this._blurActor.width || this._width,
                this._blurActor.height || this._height
            );
            return true;
        } catch (e) {
            console.warn(`[Motherboard] Failed to initialize rounded blur pipeline: ${e.message}`);
            this._teardownPipeline();
            return false;
        }
    }

    sync() {
        if (this._inSync)
            return;
        this._inSync = true;
        try {
            const mode = this._settings.get_string('background-blur');
            let shouldBlur = false;

            if (mode === 'always')
                shouldBlur = true;
            else if (mode === 'auto')
                shouldBlur = this._isBlurMyShellActive();

            this._isActive = shouldBlur;

            if (shouldBlur) {
                // Opt into Blur my Shell's official popup blur integration API (BMS v78+)
                this._drawerActor.remove_style_class_name(BMS_SKIP_CLASS);
                this._drawerActor.add_style_class_name(BMS_OPT_IN_CLASS);
                this._drawerActor.add_style_class_name('board-drawer-blurred');

                // If Blur my Shell itself has attached `bms-popup-blurred`, defer completely
                // to BMS's native pipeline (Dual Kawase / Liquid Glass / Vapor Glass / etc.)
                if (this._isHandledByBms()) {
                    this._teardownPipeline();
                    this._blurActor.visible = false;
                    return;
                }

                const { radius, brightness } = this._readBlurParams();
                const ok = this._setupPipeline(radius, brightness);
                if (!ok) {
                    this._isActive = false;
                    this._blurActor.visible = false;
                    this._drawerActor.remove_style_class_name('board-drawer-blurred');
                    return;
                }
                this._blurActor.visible = true;
            } else {
                // Explicitly opt out of Blur my Shell popup blur when user disables blur
                this._drawerActor.remove_style_class_name(BMS_OPT_IN_CLASS);
                this._drawerActor.add_style_class_name(BMS_SKIP_CLASS);
                this._drawerActor.remove_style_class_name('board-drawer-blurred');
                this._teardownPipeline();
                this._blurActor.visible = false;
            }
        } finally {
            this._inSync = false;
        }
    }

    destroy() {
        if (this._modeSignalId) {
            this._settings.disconnect(this._modeSignalId);
            this._modeSignalId = 0;
        }
        if (this._styleChangedId) {
            this._drawerActor.disconnect(this._styleChangedId);
            this._styleChangedId = 0;
        }
        for (const { target, id } of this._externalSignals) {
            try {
                target.disconnect(id);
            } catch {
            }
        }
        this._externalSignals = [];
        this._bmsRootSettings = null;
        this._bmsPopupSettings = null;
        this._bmsRootKeys = [];
        this._bmsPopupKeys = [];
        this._shellSettings = null;
        this._powerMonitor = null;

        this._teardownPipeline();
    }
}
