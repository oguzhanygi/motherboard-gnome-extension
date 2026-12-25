import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import St from 'gi://St';

const MAX_CACHED = 64;
const SMALL_SVG_SIZE = 72;

const cache = new Map();

export function clearThumbnailCache() {
    cache.clear();
}

export function getCachedThumbnail(key) {
    const thumbnail = cache.get(key);
    if (thumbnail) {
        // Move to the end, so that the least recently used one is evicted first
        cache.delete(key);
        cache.set(key, thumbnail);
    }
    return thumbnail ?? null;
}

// getScale returns the scale factor for an image of the given original size
function createThumbnail(key, loadBytes, getScale) {
    const cached = getCachedThumbnail(key);
    if (cached)
        return cached;

    try {
        const thumbnail = {};
        const loader = new GdkPixbuf.PixbufLoader();
        loader.connect('size-prepared', (_loader, width, height) => {
            thumbnail.originalWidth = width;
            thumbnail.originalHeight = height;
            const scale = getScale(width, height);
            loader.set_size(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
        });
        loader.write_bytes(loadBytes());
        loader.close();

        const pixbuf = loader.get_pixbuf();
        thumbnail.width = pixbuf.get_width();
        thumbnail.height = pixbuf.get_height();
        thumbnail.content = St.ImageContent.new_with_preferred_size(thumbnail.width, thumbnail.height);
        thumbnail.content.set_bytes(
            global.stage.context.get_backend().get_cogl_context(),
            pixbuf.read_pixel_bytes(),
            pixbuf.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
            thumbnail.width,
            thumbnail.height,
            pixbuf.get_rowstride()
        );

        if (cache.size >= MAX_CACHED)
            cache.delete(cache.keys().next().value);
        cache.set(key, thumbnail);
        return thumbnail;
    } catch (e) {
        console.debug(`[Motherboard] Failed to create thumbnail: ${e.message}`);
        return null;
    }
}

export function createImageThumbnail(key, loadBytes, maxWidth, maxHeight) {
    return createThumbnail(key, loadBytes, (width, height) => Math.min(maxWidth / width, maxHeight / height, 1));
}

export function createSvgThumbnail(key, svg, maxWidth, maxHeight, foreground) {
    const loadBytes = () => new TextEncoder().encode(svg.replace(/\bcurrentColor\b/gi, foreground));
    return createThumbnail(key, loadBytes, (width, height) => {
        // Enlarge icons a bit, but don't blow them up to the full card
        const isSmall = width < SMALL_SVG_SIZE && height < SMALL_SVG_SIZE;
        const limit = isSmall ? SMALL_SVG_SIZE : Infinity;
        return Math.min(Math.min(maxWidth, limit) / width, Math.min(maxHeight, limit) / height);
    });
}
