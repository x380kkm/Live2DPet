'use strict';

const sharp = require('sharp');

const LONG_SIDE = 1280;
const COLORS = ['#d70015', '#0040dd', '#1f7a33', '#a05a00', '#8944ab'];
// Digits are drawn as shapes, so the labels do not depend on the fonts of the machine. Each has 5 rows of 3 cells.
const DIGITS = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001',
    '111100111001111', '111100111101111', '111001010010010', '111101111101111', '111101111001111'];

const clamp = (value, max) => Math.max(0, Math.min(max, value));

function digitPath(digit, left, top, cell) {
    return [...DIGITS[digit]].map((on, index) => on === '1'
        ? `M${left + index % 3 * cell} ${top + Math.floor(index / 3) * cell}h${cell}v${cell}h${-cell}z` : '').join('');
}

// Percentages of the whole window, so that a place in the picture can be told in the numbers that a `box` takes.
const STEPS = [10, 5, 2, 1, 0.5, 0.2, 0.1];
function ticks(from, size) {
    const step = STEPS.find(step => size * 100 / step >= 6) ?? STEPS.at(-1);
    const list = [];
    for (let k = Math.ceil(from * 100 / step + 1e-6); k * step < (from + size) * 100 - 1e-6; k++) list.push(Math.round(k * step * 10) / 10);
    return list;
}
const WHOLE = { x: 0, y: 0, w: 1, h: 1 };
function ruler(width, height, area = WHOLE) {
    const cell = Math.max(2, Math.round(width / 480));
    const lines = [], digits = [];
    const label = (value, left, top) => digits.push([...String(value)].map((char, index) => char === '.' ? `M${left + index * cell * 4 + cell} ${top + cell * 4}h${cell}v${cell}h${-cell}z` : digitPath(Number(char), left + index * cell * 4, top, cell)).join(''));
    for (const value of ticks(area.x, area.w)) {
        const x = Math.round((value / 100 - area.x) / area.w * width);
        lines.push(`M${x} 0V${height}`);
        for (const at of [0, 0.25, 0.75]) label(value, x + cell, Math.round(height * at) + cell);
    }
    for (const value of ticks(area.y, area.h)) {
        const y = Math.round((value / 100 - area.y) / area.h * height);
        lines.push(`M0 ${y}H${width}`);
        for (const at of [0, 0.25, 0.75]) label(value, Math.round(width * at) + cell, y + cell);
    }
    return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path d="${lines.join('')}" stroke="#fff" stroke-opacity="0.5" stroke-width="3"/>` +
        `<path d="${lines.join('')}" stroke="#d70015" stroke-opacity="0.55" stroke-width="1"/><path d="${digits.join('')}" fill="#d70015" stroke="#fff" stroke-width="${cell / 2}" paint-order="stroke"/></svg>`);
}

function overlay(items, width, height) {
    const cell = Math.max(2, Math.round(width / 480));
    const marks = items.map(({ n, box }) => {
        const digits = [...String(n)].map(Number);
        const area = { x: Math.round(box.x * width), y: Math.round(box.y * height),
            w: Math.max(1, Math.round(box.w * width)), h: Math.max(1, Math.round(box.h * height)) };
        const label = { w: digits.length * cell * 4 + cell, h: cell * 7 };
        label.x = clamp(area.x, width - label.w);
        // Prefer the space above the item, so that its own text stays readable.
        label.y = area.y >= label.h ? area.y - label.h : clamp(area.y + area.h, height - label.h);
        const path = digits.map((digit, index) =>
            digitPath(digit, label.x + cell + index * cell * 4, label.y + cell, cell)).join('');
        const color = COLORS[n % COLORS.length];
        return {
            frame: `<rect x="${area.x}" y="${area.y}" width="${area.w}" height="${area.h}" fill="none" stroke="${color}" stroke-width="2"/>`,
            label: `<rect x="${label.x}" y="${label.y}" width="${label.w}" height="${label.h}" fill="${color}"/><path d="${path}" fill="#fff"/>`
        };
    });
    return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        marks.map(mark => mark.frame).join('') + marks.map(mark => mark.label).join('') + '</svg>');
}

// The numbers in the picture are the `n` of the items returned with it.
async function renderPicture(image, items = [], grid = false, area) {
    const source = sharp(Buffer.from(image), { limitInputPixels: 40_000_000 });
    const meta = await source.metadata();
    const scale = Math.min(1, LONG_SIDE / Math.max(meta.width, meta.height));
    const width = Math.max(1, Math.round(meta.width * scale));
    const height = Math.max(1, Math.round(meta.height * scale));
    const picture = source.resize({ width, height, fit: 'fill' });
    const layers = [grid && ruler(width, height, area), items.length && overlay(items, width, height)].filter(Boolean);
    if (layers.length) picture.composite(layers.map(input => ({ input, left: 0, top: 0 })));
    const data = await picture.jpeg({ quality: 82, chromaSubsampling: '4:4:4' }).toBuffer();
    return { data, mimeType: 'image/jpeg', width, height };
}

// Several moments in one picture, in reading order. That is how an AI sees something move.
async function renderStrip(images) {
    const columns = images.length > 4 ? 3 : Math.min(2, images.length), width = Math.min(LONG_SIDE, Math.floor((LONG_SIDE + 160) / columns));
    const parts = await Promise.all(images.map(image => sharp(Buffer.from(image), { limitInputPixels: 40_000_000 }).resize({ width }).png().toBuffer({ resolveWithObject: true })));
    const { height } = parts[0].info, cell = 4, rows = Math.ceil(images.length / columns);
    const layers = parts.flatMap(({ data }, index) => {
        const left = index % columns * width, top = Math.floor(index / columns) * height;
        const mark = `<svg xmlns="http://www.w3.org/2000/svg" width="${cell * 5}" height="${cell * 7}"><rect width="100%" height="100%" fill="#d70015"/><path d="${digitPath(index + 1, cell, cell, cell)}" fill="#fff"/></svg>`;
        return [{ input: data, left, top }, { input: Buffer.from(mark), left, top }];
    });
    const data = await sharp({ create: { width: width * columns, height: height * rows, channels: 3, background: '#fff' } }).composite(layers).jpeg({ quality: 80 }).toBuffer();
    return { data, mimeType: 'image/jpeg', width: width * columns, height: height * rows };
}

module.exports = { renderPicture, renderStrip };
