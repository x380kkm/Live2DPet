'use strict';

const sharp = require('sharp');

// All crop coordinates are fractions of the unscaled, correctly oriented game frame.
async function encodeFrame(buffer, { region, width = 960 } = {}) {
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 12 * 1024 * 1024) {
        throw new Error('Invalid frame size');
    }
    const image = sharp(buffer, { limitInputPixels: 20_000_000, failOn: 'error' });
    const meta = await image.metadata();
    if (!['png', 'jpeg'].includes(meta.format) || (meta.orientation && meta.orientation !== 1)) {
        throw new Error('Expected an upright PNG or JPEG');
    }
    const source = { width: meta.width, height: meta.height };
    let crop = { left: 0, top: 0, ...source };
    if (region) {
        const { x, y, w, h } = region;
        if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
            x + w > 1.00000001 || y + h > 1.00000001) throw new Error('Crop outside frame');
        const left = Math.min(meta.width - 1, Math.floor(x * meta.width));
        const top = Math.min(meta.height - 1, Math.floor(y * meta.height));
        const right = Math.min(meta.width, Math.ceil((x + w) * meta.width));
        const bottom = Math.min(meta.height, Math.ceil((y + h) * meta.height));
        crop = { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
        image.extract(crop);
    }
    const { data, info } = await image.resize({ width, height: 1600, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82, mozjpeg: false }).toBuffer({ resolveWithObject: true });
    return { source, crop, width: info.width, height: info.height, mimeType: 'image/jpeg', data };
}

module.exports = { encodeFrame };
