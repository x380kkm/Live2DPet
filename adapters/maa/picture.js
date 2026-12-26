'use strict';

const sharp = require('sharp');

const CHANNELS = 3;
const TOLERANCE = 32;

async function decode(png) {
    const { data, info } = await sharp(png).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
}

const clip = (box, { width, height }) => {
    const x = Math.max(0, Math.min(width - 1, Math.round(box.x)));
    const y = Math.max(0, Math.min(height - 1, Math.round(box.y)));
    return {
        x, y, w: Math.max(1, Math.min(width, Math.round(box.x + box.w)) - x),
        h: Math.max(1, Math.min(height, Math.round(box.y + box.h)) - y)
    };
};
const grow = (box, dx, dy = dx) => ({ x: box.x - dx, y: box.y - dy, w: box.w + dx * 2, h: box.h + dy * 2 });
const toPixels = (box, { width, height }) => ({ x: box.x * width, y: box.y * height, w: box.w * width, h: box.h * height });
const toUnits = (box, { width, height }) => ({ x: box.x / width, y: box.y / height, w: box.w / width, h: box.h / height });

function crop({ data, width, height }, { x, y, w, h }) {
    return sharp(data, { raw: { width, height, channels: CHANNELS } })
        .extract({ left: x, top: y, width: w, height: h }).png({ compressionLevel: 1 }).toBuffer();
}

// 一块图案横竖两个方向有没有起伏. 都有才能认准位置: 纯色到处都一样, 直条沿着自己的方向怎么移都一样.
function shapeOf({ data, width }, { x, y, w, h }) {
    const differs = (one, other) => [0, 1, 2].some(c => Math.abs(data[one + c] - data[other + c]) >= 16);
    let across = false, down = false;
    for (let row = 0; row < h && !(across && down); row++) {
        const start = ((y + row) * width + x) * CHANNELS;
        for (let at = 0; at < w * CHANNELS; at += CHANNELS) {
            across ||= differs(start, start + at);
            down ||= differs((y * width + x) * CHANNELS + at, start + at);
        }
    }
    return { across, down };
}

function hasShape(picture, area) {
    const { across, down } = shapeOf(picture, area);
    return across && down;
}

// before 的 area 与 after 中偏移 shift 后的同一块相比, 明显不同的像素数. 两边都不能超出画面.
function countChanged(before, after, { x, y, w, h }, shift = { x: 0, y: 0 }) {
    let count = 0;
    for (let row = y; row < y + h; row++) {
        const from = (row * before.width + x) * CHANNELS;
        const to = ((row + shift.y) * after.width + x + shift.x) * CHANNELS;
        for (let at = 0; at < w * CHANNELS; at += CHANNELS) {
            for (let c = 0; c < CHANNELS; c++) {
                if (Math.abs(before.data[from + at + c] - after.data[to + at + c]) > TOLERANCE) { count++; break; }
            }
        }
    }
    return count;
}

module.exports = { decode, crop, clip, grow, toPixels, toUnits, shapeOf, hasShape, countChanged };
