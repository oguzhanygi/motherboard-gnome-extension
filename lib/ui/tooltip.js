import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SHOW_DELAY_MS = 320;
const SCREEN_MARGIN = 8;
const ACTOR_GAP = 6;

export class TooltipManager {
    constructor(overlayLayer) {
        this._showTimerId = 0;
        this._label = new St.Label({ style_class: 'board-tooltip', visible: false });
        overlayLayer.add_child(this._label);
    }

    // getText is called whenever the tooltip is about to be shown; it may return null for no tooltip
    attach(actor, getText) {
        actor.connect('enter-event', () => this._scheduleShow(actor, getText));
        actor.connect('leave-event', () => this.hide());
        actor.connect('button-press-event', () => this.hide());
        // The actor may be hidden or destroyed while the pointer is over it
        actor.connect('notify::mapped', () => {
            if (this._target === actor)
                this.hide();
        });
    }

    _scheduleShow(actor, getText) {
        this.hide();
        this._target = actor;
        this._showTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SHOW_DELAY_MS, () => {
            this._showTimerId = 0;
            const text = getText();
            if (text)
                this._show(actor, text);
            return GLib.SOURCE_REMOVE;
        });
    }

    _show(actor, text) {
        this._label.text = text;
        this._label.visible = true;

        const [actorX, actorY] = actor.get_transformed_position();
        const [actorWidth, actorHeight] = actor.get_transformed_size();
        const [width, height] = this._label.get_size();
        const monitor = Main.layoutManager.findMonitorForActor(actor);

        const x = Math.clamp(
            actorX + (actorWidth - width) / 2,
            monitor.x + SCREEN_MARGIN,
            monitor.x + monitor.width - width - SCREEN_MARGIN
        );
        let y = actorY + actorHeight + ACTOR_GAP;
        if (y + height + SCREEN_MARGIN > monitor.y + monitor.height)
            y = actorY - height - ACTOR_GAP;

        this._label.set_position(Math.round(x), Math.round(y));
    }

    hide() {
        if (this._showTimerId)
            GLib.Source.remove(this._showTimerId);
        this._showTimerId = 0;
        this._target = null;
        this._label.visible = false;
    }
}
