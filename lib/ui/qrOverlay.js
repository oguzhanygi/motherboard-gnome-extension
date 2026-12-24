import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { encodeQr } from '../qrCode.js';
import { getMonitorForPoint, isReturnKey } from './viewUtils.js';

const QUIET_ZONE_MODULES = 4;

export class QrOverlay {
    constructor({ qrGicon, overlayLayer, gettext }) {
        this._qrGicon = qrGicon;
        this._overlayLayer = overlayLayer;
        this._ = gettext;
        this._isOpen = false;
        this._qr = null;
        this._onCloseFocus = null;

        this._catcher = new St.Widget({
            style_class: 'board-shortcuts-catcher',
            visible: false,
            reactive: true,
        });
        this._catcherPressId = this._catcher.connect('button-press-event', () => {
            this.close(true);
            return Clutter.EVENT_STOP;
        });

        this._dialog = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-shortcuts-dialog board-qr-dialog',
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
            gicon: this._qrGicon,
            icon_size: 16,
            style_class: 'board-shortcuts-header-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        header.add_child(new St.Label({
            text: _('QR Code'),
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
        this._closeClickId = this._closeBtn.connect('clicked', () => this.close(true));
        header.add_child(this._closeBtn);
        this._dialog.add_child(header);

        this._canvas = new St.DrawingArea({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._repaintId = this._canvas.connect('repaint', area => this._onRepaint(area));

        this._frame = new St.Bin({
            style_class: 'board-qr-frame',
            x_align: Clutter.ActorAlign.CENTER,
            child: this._canvas,
        });
        this._dialog.add_child(this._frame);

        this._previewLabel = new St.Label({
            style_class: 'board-qr-preview',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this._previewLabel.clutter_text.line_wrap = true;
        this._previewLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._previewLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._dialog.add_child(this._previewLabel);

        this._dialog.add_child(new St.Label({
            text: _('Scan with your phone'),
            style_class: 'board-qr-hint',
            x_align: Clutter.ActorAlign.CENTER,
        }));
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();

        cr.setSourceRGB(1, 1, 1);
        cr.paint();

        if (this._qr) {
            const { size, modules } = this._qr;
            const totalModules = size + QUIET_ZONE_MODULES * 2;
            const avail = Math.min(w, h);
            const cell = avail >= totalModules
                ? Math.floor(avail / totalModules)
                : avail / totalModules;
            const drawSize = cell * size;
            const offsetX = Math.floor((w - drawSize) / 2);
            const offsetY = Math.floor((h - drawSize) / 2);

            cr.setSourceRGB(0.07, 0.07, 0.08);
            for (let y = 0; y < size; y++) {
                const rowOff = y * size;
                for (let x = 0; x < size; x++) {
                    if (modules[rowOff + x])
                        cr.rectangle(offsetX + x * cell, offsetY + y * cell, cell, cell);
                }
            }
            cr.fill();
        }

        cr.$dispose();
    }

    open(text, onCloseFocus = null) {
        const qr = encodeQr(text);
        if (!qr)
            return false;

        this._qr = qr;
        this._onCloseFocus = onCloseFocus;
        this._isOpen = true;

        const [px, py] = global.get_pointer();
        const monitor = getMonitorForPoint(px, py);

        const totalModules = qr.size + QUIET_ZONE_MODULES * 2;
        const maxCanvas = Math.max(180, Math.min(340, monitor.width - 96, monitor.height - 200));
        const targetCanvas = qr.version <= 6 ? Math.min(248, maxCanvas) : maxCanvas;
        const cell = Math.max(1, Math.floor(targetCanvas / totalModules));
        const canvasSize = Math.max(180, Math.min(maxCanvas, cell * totalModules));

        this._canvas.set_size(canvasSize, canvasSize);

        const collapsed = text.replace(/\s+/g, ' ').trim();
        this._previewLabel.set_text(collapsed.length > 140 ? `${collapsed.slice(0, 140)}…` : collapsed);

        this._catcher.set_position(0, 0);
        this._catcher.set_size(global.stage.width, global.stage.height);
        this._catcher.visible = true;
        this._dialog.visible = true;

        this._dialog.set_size(-1, -1);
        const dlgW = Math.min(monitor.width - 48, Math.max(canvasSize + 52, 280));
        const [, natH] = this._dialog.get_preferred_height(dlgW);
        const dlgH = Math.min(Math.round(natH) + 4, Math.max(260, monitor.height - 72));

        this._dialog.set_size(dlgW, dlgH);
        this._dialog.set_position(
            Math.round(monitor.x + (monitor.width - dlgW) / 2),
            Math.round(monitor.y + (monitor.height - dlgH) / 2)
        );

        this._canvas.queue_repaint();
        this._closeBtn.grab_key_focus();
        return true;
    }

    close(restoreFocus = false) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._qr = null;
        this._catcher.visible = false;
        this._dialog.visible = false;

        const focusFn = this._onCloseFocus;
        this._onCloseFocus = null;
        if (restoreFocus && focusFn)
            focusFn();
    }

    handleKeyPress(symbol) {
        if (!this._isOpen)
            return false;

        if (symbol === Clutter.KEY_Escape || isReturnKey(symbol) || symbol === Clutter.KEY_space) {
            this.close(true);
            return true;
        }

        return true;
    }

    destroy() {
        this.close(false);
        if (this._repaintId) {
            this._canvas.disconnect(this._repaintId);
            this._repaintId = 0;
        }
        if (this._catcherPressId) {
            this._catcher.disconnect(this._catcherPressId);
            this._catcherPressId = 0;
        }
        if (this._closeClickId) {
            this._closeBtn.disconnect(this._closeClickId);
            this._closeClickId = 0;
        }
        this._qrGicon = null;
        this._catcher.destroy();
        this._dialog.destroy();
    }
}
