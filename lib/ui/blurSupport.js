import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { setStyleClass } from './viewUtils.js';

// Blur my Shell blurs actors with the opt-in class by itself, and marks those it has blurred
const BMS_OPT_IN_CLASS = 'bms-popup-blur-target';
const BMS_OPT_OUT_CLASS = 'bms-popup-blur-skip';
const BMS_BLURRED_CLASS = 'bms-popup-blurred';

const BLUR_RADIUS = 50;
const BRIGHTNESS_DARK = 0.60;
const BRIGHTNESS_LIGHT = 0.92;
const CORNER_AA = 0.75;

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

// Clips an actor to the rounded corners of the drawer
const RoundedCornerEffect = GObject.registerClass(
class BoardRoundedCornerEffect extends Clutter.ShaderEffect {
    constructor(drawer) {
        super();
        this._drawer = drawer;
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(
            Cogl.SnippetHook.FRAGMENT,
            ROUNDED_CORNER_DECLARATIONS,
            ROUNDED_CORNER_POST
        );
    }

    vfunc_paint_target(node, paintContext) {
        const { width, height } = this.get_actor();
        const radius = this._drawer.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
        this.set_uniform_float('u_size', 2, [width, height]);
        this.set_uniform_float('u_radius', 1, [Math.min(radius, width / 2, height / 2)]);
        this.set_uniform_float('u_aa', 1, [CORNER_AA]);
        super.vfunc_paint_target(node, paintContext);
    }
});

// Blurs what is behind the drawer: through Blur my Shell, or in "always" mode without it, by itself
export class BlurController {
    constructor(settings, drawer) {
        this._settings = settings;
        this._drawer = drawer;
        this._brightness = BRIGHTNESS_DARK;
        this._blurEffect = null;

        // Sits below the drawer and follows its geometry and opacity
        this.actor = new Clutter.Actor({ clip_to_allocation: true });
        this.actor.add_constraint(new Clutter.BindConstraint({
            source: drawer,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        drawer.bind_property('opacity', this.actor, 'opacity', GObject.BindingFlags.SYNC_CREATE);
        this.actor.add_effect(new RoundedCornerEffect(drawer));

        this._settings.connectObject('changed::background-blur', () => this._sync(), this);
        drawer.connect('style-changed', () => this._sync());
        drawer.connect('notify::x', () => this._syncClonePosition());
        drawer.connect('notify::y', () => this._syncClonePosition());
        this._sync();
    }

    setLightTheme(isLight) {
        this._brightness = isLight ? BRIGHTNESS_LIGHT : BRIGHTNESS_DARK;
        if (this._blurEffect)
            this._blurEffect.brightness = this._brightness;
    }

    _sync() {
        const mode = this._settings.get_string('background-blur');
        const isBlurredByBms = this._drawer.has_style_class_name(BMS_BLURRED_CLASS);
        const needsOwnBlur = mode === 'always' && !isBlurredByBms;

        if (needsOwnBlur && !this._blurEffect)
            this._createBlur();
        else if (!needsOwnBlur && this._blurEffect)
            this._destroyBlur();

        setStyleClass(this._drawer, BMS_OPT_IN_CLASS, mode !== 'off');
        setStyleClass(this._drawer, BMS_OPT_OUT_CLASS, mode === 'off');
        setStyleClass(this._drawer, 'board-drawer-blurred', needsOwnBlur || (isBlurredByBms && mode !== 'off'));
    }

    _createBlur() {
        this._clone = new Clutter.Clone({ source: global.window_group });
        this._syncClonePosition();

        const blurred = new Clutter.Actor({ clip_to_allocation: true });
        blurred.add_constraint(new Clutter.BindConstraint({
            source: this.actor,
            coordinate: Clutter.BindCoordinate.SIZE,
        }));
        blurred.add_child(this._clone);

        this._blurEffect = new Shell.BlurEffect({
            mode: Shell.BlurMode.ACTOR,
            radius: BLUR_RADIUS,
            brightness: this._brightness,
        });
        blurred.add_effect(this._blurEffect);
        this.actor.add_child(blurred);
    }

    _destroyBlur() {
        this.actor.destroy_all_children();
        this._blurEffect = null;
        this._clone = null;
    }

    // Keeps the windows in the blurred clone aligned with the real ones
    _syncClonePosition() {
        this._clone?.set_position(-this._drawer.x, -this._drawer.y);
    }

    destroy() {
        this._settings.disconnectObject(this);
    }
}
