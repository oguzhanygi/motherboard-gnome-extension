import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import St from 'gi://St';

const SVG_ENCODER = new TextEncoder();

function getCoglContext() {
    return global.stage.context.get_backend().get_cogl_context();
}

function scalePixbufFit(pixbuf, maxWidth, maxHeight) {
    if (!pixbuf)
        return null;
    const w = pixbuf.get_width();
    const h = pixbuf.get_height();
    if (w <= 0 || h <= 0)
        return pixbuf;

    const scale = Math.min(maxWidth / w, maxHeight / h, 1);
    const targetW = Math.max(1, Math.round(w * scale));
    const targetH = Math.max(1, Math.round(h * scale));

    if (targetW === w && targetH === h)
        return pixbuf;

    return pixbuf.scale_simple(targetW, targetH, GdkPixbuf.InterpType.BILINEAR) || pixbuf;
}

function pixbufToImageResult(pixbuf, extra = null) {
    if (!pixbuf)
        return null;

    try {
        const width = pixbuf.get_width();
        const height = pixbuf.get_height();
        const content = new St.ImageContent({
            preferred_width: width,
            preferred_height: height,
        });
        const ok = content.set_bytes(
            getCoglContext(),
            pixbuf.read_pixel_bytes(),
            pixbuf.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
            width,
            height,
            pixbuf.get_rowstride()
        );
        if (!ok)
            return null;
        return extra ? { content, width, height, ...extra } : { content, width, height };
    } catch (e) {
        console.debug(`[Motherboard] Failed to upload pixbuf to St.ImageContent: ${e.message}`);
        return null;
    }
}

const MAX_THUMB_CACHE = 64;
const _thumbCache = new Map();

function getCachedThumb(key) {
    if (!_thumbCache.has(key))
        return null;
    const val = _thumbCache.get(key);
    _thumbCache.delete(key);
    _thumbCache.set(key, val);
    return val;
}

function putCachedThumb(key, val) {
    if (_thumbCache.size >= MAX_THUMB_CACHE) {
        const oldest = _thumbCache.keys().next().value;
        if (oldest !== undefined)
            _thumbCache.delete(oldest);
    }
    _thumbCache.set(key, val);
}

export function clearThumbnailCache() {
    _thumbCache.clear();
}

export function evictThumbnailByPrefix(prefix) {
    if (!prefix)
        return;
    for (const key of Array.from(_thumbCache.keys())) {
        if (key.startsWith(prefix))
            _thumbCache.delete(key);
    }
}

export function createImageContentFromBytes(bytes, maxWidth, maxHeight, cacheKey = null) {
    if (!bytes)
        return null;

    const fullKey = cacheKey ? `b:${cacheKey}:${maxWidth}x${maxHeight}` : null;
    if (fullKey) {
        const cached = getCachedThumb(fullKey);
        if (cached)
            return cached;
    }

    try {
        const loader = new GdkPixbuf.PixbufLoader();
        loader.write_bytes(bytes);
        loader.close();
        const rawPixbuf = loader.get_pixbuf();
        if (!rawPixbuf)
            return null;

        const result = pixbufToImageResult(scalePixbufFit(rawPixbuf, maxWidth, maxHeight));
        if (!result)
            return null;
        if (fullKey)
            putCachedThumb(fullKey, result);
        return result;
    } catch (e) {
        console.debug(`[Motherboard] Failed to decode image bytes: ${e.message}`);
        return null;
    }
}

export function createSvgContent(svgText, maxWidth, maxHeight, cacheKey = null, isLightTheme = false) {
    if (!svgText || svgText.length > 512 * 1024)
        return null;

    const fullKey = cacheKey
        ? `svg:${cacheKey}:${isLightTheme ? 'L' : 'D'}:${maxWidth}x${maxHeight}`
        : null;
    if (fullKey) {
        const cached = getCachedThumb(fullKey);
        if (cached)
            return cached;
    }

    try {
        const themedSvg = svgText.replace(/\bcurrentColor\b/gi, isLightTheme ? '#1e1e21' : '#eeeeec');
        let origWidth = 0;
        let origHeight = 0;

        const loader = new GdkPixbuf.PixbufLoader();
        loader.connect('size-prepared', (l, w, h) => {
            origWidth = w;
            origHeight = h;
            const safeW = Math.max(1, w);
            const safeH = Math.max(1, h);
            const isSmallIcon = safeW < 72 && safeH < 72;
            const capW = isSmallIcon ? Math.min(maxWidth, 72) : maxWidth;
            const capH = isSmallIcon ? Math.min(maxHeight, 72) : maxHeight;
            const scale = Math.min(capW / safeW, capH / safeH);
            l.set_size(
                Math.max(1, Math.round(safeW * scale)),
                Math.max(1, Math.round(safeH * scale))
            );
        });
        loader.write_bytes(GLib.Bytes.new(SVG_ENCODER.encode(themedSvg)));
        loader.close();

        const result = pixbufToImageResult(loader.get_pixbuf(), { origWidth, origHeight });
        if (!result)
            return null;
        if (fullKey)
            putCachedThumb(fullKey, result);
        return result;
    } catch (e) {
        console.debug(`[Motherboard] Failed to render inline SVG: ${e.message}`);
        return null;
    }
}

export function createImageContentFromFile(filePath, maxWidth, maxHeight) {
    if (!filePath)
        return null;

    const fullKey = `f:${filePath}:${maxWidth}x${maxHeight}`;
    const cached = getCachedThumb(fullKey);
    if (cached)
        return cached;

    try {
        const rawPixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(
            filePath,
            maxWidth,
            maxHeight,
            true
        );
        if (!rawPixbuf)
            return null;

        const result = pixbufToImageResult(rawPixbuf);
        if (!result)
            return null;
        putCachedThumb(fullKey, result);
        return result;
    } catch (e) {
        console.debug(`[Motherboard] Failed to load image thumbnail (${filePath}): ${e.message}`);
        return null;
    }
}
