import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { QrCode } from 'resource:///org/gnome/shell/ui/qrCode.js';

import { Dialog } from './popups.js';

const MAX_QR_BYTES = 1000;

export function canEncodeQr(text) {
    return text.trim() !== '' && new TextEncoder().encode(text).length <= MAX_QR_BYTES;
}

export class QrDialog extends Dialog {
    constructor(overlayLayer, _) {
        super(overlayLayer, {
            icon: 'board-qr-symbolic.svg',
            title: _('QR Code'),
            closeLabel: _('Close'),
            styleClass: 'board-qr-dialog',
        });

        this._preview = new St.Label({
            style_class: 'board-qr-preview',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this._preview.clutter_text.set({
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
        });
        this._actor.add_child(this._preview);

        this._actor.add_child(new St.Label({
            text: _('Scan with your phone'),
            style_class: 'board-qr-hint',
            x_align: Clutter.ActorAlign.CENTER,
        }));
    }

    open(text, restoreFocus) {
        const { width, height } = Main.layoutManager.currentMonitor;
        const size = Math.min(text.length > 100 ? 340 : 248, width - 96, height - 200);
        this._qrCode?.destroy();
        this._qrCode = new QrCode({
            text,
            styleClass: 'board-qr-code',
            width: size,
            height: size,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._actor.insert_child_below(this._qrCode, this._preview);

        const preview = text.replace(/\s+/g, ' ').trim();
        this._preview.text = preview.length > 140 ? `${preview.slice(0, 140)}…` : preview;
        this._present(size + 36, restoreFocus);
    }
}
