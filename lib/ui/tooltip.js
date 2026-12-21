import GLib from 'gi://GLib';
import St from 'gi://St';

import { getMonitorForPoint } from './viewUtils.js';

export class TooltipManager {
    constructor(overlayLayer) {
        this._overlayLayer = overlayLayer;
        this._showTimerId = 0;
        this._activeTarget = null;
        this._tracked = new Map();

        this._label = new St.Label({
            style_class: 'board-tooltip',
            visible: false,
            reactive: false,
        });
        this._overlayLayer.add_child(this._label);
    }

    attach(actor, textOrGetter) {
        if (!actor)
            return;

        this.detach(actor);

        const getText = typeof textOrGetter === 'function'
            ? textOrGetter
            : () => textOrGetter;

        const enterId = actor.connect('enter-event', () => {
            this._scheduleShow(actor, getText);
        });
        const leaveId = actor.connect('leave-event', () => {
            if (this._activeTarget === actor)
                this.hide();
        });
        const pressId = actor.connect('button-press-event', () => {
            this.hide();
        });
        const destroyId = actor.connect('destroy', () => {
            this._tracked.delete(actor);
            if (this._activeTarget === actor)
                this.hide();
        });

        this._tracked.set(actor, { enterId, leaveId, pressId, destroyId });
    }

    detach(actor) {
        const entry = this._tracked.get(actor);
        if (!entry)
            return;
        try {
            actor.disconnect(entry.enterId);
            actor.disconnect(entry.leaveId);
            actor.disconnect(entry.pressId);
            actor.disconnect(entry.destroyId);
        } catch {
            // Actor may already be disposed
        }
        this._tracked.delete(actor);
        if (this._activeTarget === actor)
            this.hide();
    }

    _scheduleShow(actor, getText) {
        this.hide();
        this._activeTarget = actor;

        this._showTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 320, () => {
            this._showTimerId = 0;
            if (this._activeTarget !== actor || !actor.visible || !actor.mapped)
                return GLib.SOURCE_REMOVE;

            const text = getText();
            if (!text)
                return GLib.SOURCE_REMOVE;

            this._showForActor(actor, text);
            return GLib.SOURCE_REMOVE;
        });
    }

    _showForActor(actor, text) {
        try {
            this._label.set_text(text);
            this._label.visible = true;

            const [ax, ay] = actor.get_transformed_position();
            const [aw, ah] = actor.get_transformed_size();
            const [, natW] = this._label.get_preferred_width(-1);
            const [, natH] = this._label.get_preferred_height(natW);

            const monitor = getMonitorForPoint(ax + aw * 0.5, ay + ah * 0.5);
            const margin = 8;

            let x = Math.round(ax + (aw - natW) / 2);
            let y = Math.round(ay + ah + 6);

            // Flip above button if it would clip off bottom of monitor
            if (y + natH + margin > monitor.y + monitor.height)
                y = Math.round(ay - natH - 6);

            // Clamp horizontally within monitor bounds
            x = Math.max(monitor.x + margin, Math.min(x, monitor.x + monitor.width - natW - margin));

            this._label.set_position(x, y);
        } catch {
            this._label.visible = false;
        }
    }

    hide() {
        if (this._showTimerId) {
            GLib.source_remove(this._showTimerId);
            this._showTimerId = 0;
        }
        this._activeTarget = null;
        if (this._label)
            this._label.visible = false;
    }

    destroy() {
        this.hide();
        for (const actor of Array.from(this._tracked.keys()))
            this.detach(actor);
        this._tracked.clear();
        if (this._label) {
            this._label.destroy();
            this._label = null;
        }
    }
}
