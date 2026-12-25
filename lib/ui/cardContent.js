import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {
    COLOR_FORMATS,
    formatColorAs,
    getEmojiCount,
    parseCssColor,
    parseEmail,
    parsePhoneNumber,
} from '../contentUtils.js';
import { createImageThumbnail, createSvgThumbnail, getCachedThumbnail } from './thumbnails.js';
import { formatBytes } from './viewUtils.js';

function createLabel(text, styleClass, ellipsize = Pango.EllipsizeMode.END) {
    const label = new St.Label({ text, style_class: styleClass });
    label.clutter_text.ellipsize = ellipsize;
    return label;
}

function createWrappedLabel(text, styleClass, wrapMode) {
    const label = createLabel(text, styleClass, Pango.EllipsizeMode.NONE);
    label.set({ clip_to_allocation: true, x_expand: true });
    label.clutter_text.set({ line_wrap: true, line_wrap_mode: wrapMode });
    return label;
}

function createIconTile(iconName, iconSize) {
    return new St.Bin({
        style_class: 'board-icon-tile',
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        child: new St.Icon({ icon_name: iconName, icon_size: iconSize }),
    });
}

function createThumbnailActor({ content, width, height }) {
    return new Clutter.Actor({
        content,
        width,
        height,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
}

function createImageFrame(child, height = -1) {
    return new St.Bin({
        style_class: 'board-image-frame',
        x_expand: true,
        y_expand: height === -1,
        height,
        clip_to_allocation: true,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        child,
    });
}

function createIconRow(icon, lines) {
    const row = new St.BoxLayout({ style_class: 'board-card-row', x_expand: true });
    row.add_child(icon);
    const column = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    for (const line of lines)
        column.add_child(line);
    row.add_child(column);
    return row;
}

// The footer text, followed by the name of the app the item was copied from
function buildFooter(item, text, { showSourceApp }) {
    const footer = [createFooterText(text)];
    if (showSourceApp && item.sourceApp) {
        const label = createLabel(item.sourceApp, 'board-card-meta');
        label.y_align = Clutter.ActorAlign.CENTER;
        footer.push(label);
    }
    return footer;
}

function createFooterText(text) {
    return new St.Label({
        text,
        style_class: 'board-card-meta',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
}

function createPill({ tooltips }, label, tooltip, onClicked) {
    const pill = new St.Button({ label, style_class: 'board-card-mini-pill' });
    pill.connect('clicked', onClicked);
    tooltips.attach(pill, () => tooltip);
    return pill;
}

function buildImageContent(item, context) {
    const { layout, storage } = context;
    const { isHorizontal, imageWidth, imageHeight } = layout;
    const key = `${item.imageFile}:${imageWidth}x${imageHeight}`;
    const scale = Math.min(imageWidth / item.width, imageHeight / item.height, 1);
    // The size is 0 if the image could not be decoded
    const frameHeight = item.width > 0 ? Math.max(1, Math.round(item.height * scale)) + 8 : 64;

    const frame = createImageFrame(null, isHorizontal ? -1 : frameHeight);
    const showThumbnail = thumbnail => {
        frame.child = thumbnail
            ? createThumbnailActor(thumbnail)
            : new St.Icon({ icon_name: 'image-missing-symbolic', icon_size: 36 });
    };

    const cached = getCachedThumbnail(key);
    if (cached) {
        showThumbnail(cached);
    } else {
        frame.child = new St.Icon({ icon_name: 'image-x-generic-symbolic', icon_size: 36 });
        let isDestroyed = false;
        frame.connect('destroy', () => (isDestroyed = true));
        storage.getImageBytes(item.imageFile).then(bytes => {
            if (!isDestroyed)
                showThumbnail(bytes && createImageThumbnail(key, () => bytes, imageWidth, imageHeight));
        }).catch(logError);
    }

    const size = formatBytes(item.byteSize);
    return {
        badge: item.subtype,
        badgeClass: 'board-badge-image',
        body: frame,
        footer: buildFooter(item, item.width > 0 ? `${item.width}×${item.height} · ${size}` : size, context),
        fillsCard: true,
    };
}

function buildFileContent(item, context) {
    const { gettext: _, layout, onCopyFile, pastesPath } = context;
    const { isHorizontal, imageWidth } = layout;
    const [path] = item.paths;
    const count = item.paths.length;
    const exists = GLib.file_test(path, GLib.FileTest.EXISTS);

    const body = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        style_class: 'board-card-row',
        x_expand: true,
    });
    if (item.isImage && exists && count === 1) {
        const maxHeight = isHorizontal ? 82 : 104;
        const thumbnail = createImageThumbnail(
            `${path}:${imageWidth}x${maxHeight}`,
            () => GLib.file_get_contents(path)[1],
            imageWidth,
            maxHeight
        );
        if (thumbnail)
            body.add_child(createImageFrame(createThumbnailActor(thumbnail), thumbnail.height + 8));
    }

    const lines = [
        createLabel(
            count > 1 ? `${item.displayName} (+${count - 1})` : item.displayName,
            'board-file-name',
            Pango.EllipsizeMode.MIDDLE
        ),
        createLabel(item.parentDir, 'board-file-path', Pango.EllipsizeMode.START),
    ];
    if (!exists)
        lines.push(new St.Label({ text: _('File moved or deleted'), style_class: 'board-file-missing' }));
    body.add_child(createIconRow(createIconTile(item.iconName, 26), lines));

    let badge = item.isDirectory ? _('FOLDER') : _('FILE');
    if (count > 1)
        badge = _('%d FILES').replace('%d', count);

    return {
        badge,
        badgeClass: 'board-badge-file',
        body,
        footer: [
            createFooterText(item.isDirectory ? _('Directory') : formatBytes(item.fileSize)),
            createPill(
                context,
                pastesPath ? _('Paste as File') : _('Paste as Path'),
                pastesPath
                    ? _('Paste the file itself (default click pastes path)')
                    : _('Paste the file path as text (default click pastes file)'),
                () => onCopyFile({ asPath: !pastesPath })
            ),
        ],
    };
}

function buildEmojiContent(item, context) {
    const { gettext: _ } = context;
    const count = getEmojiCount(item.text);
    let size = 'md';
    if (count <= 2)
        size = 'xl';
    else if (count <= 5)
        size = 'lg';

    return {
        badge: _('EMOJI'),
        badgeClass: 'board-badge-emoji',
        body: new St.Bin({
            style_class: 'board-card-emoji-box',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            child: new St.Label({ text: item.text.trim(), style_class: `board-card-emoji-${size}` }),
        }),
        footer: buildFooter(item, count > 1 ? _('%d emojis').replace('%d', count) : _('Emoji'), context),
    };
}

function buildColorContent(item, context) {
    const { gettext: _, isLightTheme, onCopyText } = context;
    const color = parseCssColor(item.text, isLightTheme ? 255 : 42);

    const formats = new St.BoxLayout({ style_class: 'board-color-formats', x_expand: true });
    for (const format of COLOR_FORMATS) {
        const formatted = formatColorAs(color, format);
        formats.add_child(createPill(
            context,
            format.toUpperCase(),
            `${_('Copy')}: ${formatted}`,
            () => onCopyText(formatted)
        ));
    }

    const [, ...sourceApp] = buildFooter(item, '', context);
    return {
        badge: _('COLOR'),
        badgeClass: 'board-badge-color',
        body: new St.Bin({
            style_class: 'board-color-chip',
            style: `background-color: ${color.cssBg}; border-color: ${color.cssBorder};`,
            x_expand: true,
            child: new St.Label({
                text: item.text.trim(),
                style_class: 'board-color-chip-label',
                style: `color: ${color.cssFg};`,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
        }),
        footer: [formats, ...sourceApp],
        fillsCard: true,
    };
}

function buildSvgContent(item, context) {
    const { layout, isLightTheme } = context;
    const { isHorizontal, imageWidth, imageHeight } = layout;
    const foreground = isLightTheme ? '#1e1e21' : '#eeeeec';
    const maxHeight = Math.min(imageHeight, isHorizontal ? imageHeight : 120);
    const thumbnail = createSvgThumbnail(
        `${item.hash}:${foreground}:${imageWidth}x${maxHeight}`,
        item.text,
        imageWidth,
        maxHeight,
        foreground
    );
    const size = formatBytes(item.charCount);
    const content = thumbnail ? {
        body: createImageFrame(
            createThumbnailActor(thumbnail),
            isHorizontal ? -1 : Math.max(52, thumbnail.height + 12)
        ),
        footer: buildFooter(item, `${thumbnail.originalWidth}×${thumbnail.originalHeight} · ${size}`, context),
        fillsCard: true,
    } : {
        body: createTextPreview(item, context),
        footer: buildFooter(item, size, context),
    };
    return { badge: 'SVG', badgeClass: 'board-badge-image', ...content };
}

function buildEmailContent(item, context) {
    const { gettext: _ } = context;
    const { local, domain } = parseEmail(item.text);
    return {
        badge: _('EMAIL'),
        badgeClass: 'board-badge-email',
        body: createIconRow(createIconTile('mail-unread-symbolic', 22), [
            createLabel(local, 'board-contact-primary'),
            createLabel(`@${domain}`, 'board-contact-email-domain'),
        ]),
        footer: buildFooter(item, _('Email'), context),
    };
}

function buildPhoneContent(item, context) {
    const { gettext: _, onCopyText } = context;
    const { display, digits } = parsePhoneNumber(item.text);
    const text = _('%d digits').replace('%d', digits.length);
    return {
        badge: _('PHONE'),
        badgeClass: 'board-badge-phone',
        body: createIconRow(createIconTile('call-start-symbolic', 22), [
            createLabel(display, 'board-phone-number'),
        ]),
        footer: display === digits ? buildFooter(item, text, context) : [
            createFooterText(text),
            createPill(context, _('Copy Digits'), `${_('Copy')}: ${digits}`, () => onCopyText(digits)),
        ],
    };
}

function buildLinkContent(item, context) {
    const { gettext: _ } = context;
    const url = item.text.trim();
    const body = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        style_class: 'board-card-inner',
        x_expand: true,
    });
    body.add_child(createLabel(url.split(/[/?#]+/)[1], 'board-card-link-domain'));
    body.add_child(createWrappedLabel(
        url.length > 110 ? `${url.slice(0, 110)}…` : url,
        'board-card-link-url',
        Pango.WrapMode.CHAR
    ));
    return {
        badge: _('LINK'),
        badgeClass: 'board-badge-link',
        body,
        footer: buildFooter(item, getTextStats(item, context), context),
    };
}

function buildTextContent(item, context) {
    const { gettext: _ } = context;
    return {
        badge: item.subtype === 'code' ? _('CODE') : _('TEXT'),
        body: createTextPreview(item, context),
        footer: buildFooter(item, getTextStats(item, context), context),
    };
}

function getTextStats({ lineCount, charCount }, { gettext: _ }) {
    return lineCount > 1
        ? _('%d lines · %d chars').replace('%d', lineCount).replace('%d', charCount)
        : _('%d chars').replace('%d', charCount);
}

function createTextPreview(item, { layout }) {
    const { isHorizontal, bodyHeight } = layout;
    const isCode = item.subtype === 'code';
    let maxLines = 7;
    if (isHorizontal)
        maxLines = Math.clamp(Math.floor(isCode ? (bodyHeight - 14) / 18 : (bodyHeight - 4) / 19), 2, 18);

    const allLines = item.text.replace(/^(?:[^\S\n]*\n)+/, '').replace(/\t/g, '  ').split(/\r?\n/);
    const lines = allLines.slice(0, maxLines);
    const hasMoreLines = allLines.length > maxLines;

    // Lines of code are ellipsized one by one rather than wrapped, to keep their indentation readable
    if (isCode && lines.length > 1) {
        if (hasMoreLines)
            lines.push(`${lines.pop().trimEnd()} …`.trimStart());
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'board-card-code',
            clip_to_allocation: true,
            x_expand: true,
        });
        for (const line of lines)
            box.add_child(createLabel(line || ' ', null));
        return box;
    }

    const text = lines.join('\n');
    const maxChars = Math.max(120, maxLines * (isHorizontal ? 30 : 48));
    return createWrappedLabel(
        hasMoreLines || text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text,
        isCode ? 'board-card-code' : 'board-card-text',
        Pango.WrapMode.WORD_CHAR
    );
}

const BUILDERS = {
    image: buildImageContent,
    file: buildFileContent,
    emoji: buildEmojiContent,
    color: buildColorContent,
    svg: buildSvgContent,
    email: buildEmailContent,
    phone: buildPhoneContent,
    link: buildLinkContent,
};

// Returns the type-specific parts of a card: { badge, badgeClass?, body, footer, fillsCard? }
export function buildCardContent(item, context) {
    const build = BUILDERS[item.type] ?? BUILDERS[item.subtype] ?? buildTextContent;
    return build(item, context);
}
