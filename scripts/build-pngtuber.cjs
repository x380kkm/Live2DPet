'use strict';

// Turns a PSD with switchable layers, as they are drawn for PSDTool, into a PNGTuber for the desktop character.
// node scripts/build-pngtuber.cjs FILE.psd RECIPE.json OUT_DIRECTORY
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const sharp = require('sharp');
const { parsePuppet } = require('../runtime/puppet');

const FOLDERS = [1, 2], DIVIDER = 3;
// How a color changes the one below it. Within a part only, because the player simply puts parts on top of each other.
const BLENDS = { 'norm': (_below, color) => color, 'mul ': (below, color) => below * color / 255, 'lddg': (below, color) => Math.min(255, below + color) };
const HIDDEN_FIRST = -1;

function unpack(data, height) {
    const rows = [];
    let at = height * 2;
    for (let row = 0; row < height; row++) {
        const end = at + data.readUInt16BE(row * 2);
        while (at < end) {
            const count = data[at++];
            if (count < 128) rows.push(data.subarray(at, at += count + 1));
            else if (count > 128) rows.push(Buffer.alloc(257 - count, data[at++]));
        }
    }
    return Buffer.concat(rows);
}

// Returns the pictures of all layers by their path, such as "eyes/closed". The marks of PSDTool are left out.
function readLayers(data) {
    let at = 0;
    const u8 = () => data[at++];
    const u16 = () => { at += 2; return data.readUInt16BE(at - 2); };
    const i16 = () => { at += 2; return data.readInt16BE(at - 2); };
    const u32 = () => { at += 4; return data.readUInt32BE(at - 4); };
    const i32 = () => { at += 4; return data.readInt32BE(at - 4); };
    const text = size => { at += size; return data.toString('latin1', at - size, at); };
    const skip = () => { const size = u32(); at += size; };
    if (text(4) !== '8BPS' || u16() !== 1) throw new Error('这不是 PSD 文件');
    at += 6;
    const channels = u16(), height = u32(), width = u32(), depth = u16(), mode = u16();
    if (depth !== 8 || mode !== 3) throw new Error('只支持 8 位 RGB 的 PSD');
    skip();
    skip();
    at += 8;
    const layers = Array.from({ length: Math.abs(i16()) }, () => {
        const layer = { top: i32(), left: i32(), bottom: i32(), right: i32(), kind: 0 };
        layer.channels = Array.from({ length: u16() }, () => ({ id: i16(), length: u32() }));
        text(4);
        Object.assign(layer, { blend: text(4), opacity: u8() });
        at += 3;
        const end = u32() + at;
        skip();
        skip();
        const size = u8();
        layer.name = data.toString('utf8', at, at + size);
        at += size + (3 - size % 4);
        while (at + 12 <= end) {
            text(4);
            const key = text(4), length = u32();
            if (key === 'luni') layer.name = Buffer.from(data.subarray(at + 4, at + 4 + data.readUInt32BE(at) * 2)).swap16().toString('utf16le').replace(/\0+$/, '');
            if (key === 'lsct') layer.kind = data.readUInt32BE(at);
            at += length + length % 2;
        }
        at = end;
        return layer;
    });
    for (const layer of layers) {
        const w = layer.right - layer.left, h = layer.bottom - layer.top;
        layer.planes = {};
        for (const { id, length } of layer.channels) {
            const start = at;
            at += length;
            if (id < HIDDEN_FIRST || w <= 0 || h <= 0) continue;
            const packing = data.readUInt16BE(start), body = data.subarray(start + 2, start + length);
            if (packing > 2) throw new Error('PSD 使用了不支持的压缩方式');
            layer.planes[id] = packing === 1 ? unpack(body, h) : packing === 2 ? zlib.inflateSync(body) : body;
        }
    }
    const found = new Map(), folders = [];
    // The file starts with the lowest layer. Read from the top, a folder comes before its content.
    for (const layer of layers.toReversed()) {
        const name = layer.name.replace(/^[!*]+/, '');
        if (FOLDERS.includes(layer.kind)) folders.push(name);
        else if (layer.kind === DIVIDER) folders.pop();
        else if (!found.has([...folders, name].join('/'))) found.set([...folders, name].join('/'), layer);
    }
    return { width, height, channels, layers: found };
}

// Puts the layers of one part on top of each other and cuts off what is empty.
async function draw({ width, height, layers }, names) {
    const list = names.map(name => {
        const layer = layers.get(name);
        if (!layer) throw new Error(`PSD 中没有图层 ${name}`);
        if (!BLENDS[layer.blend]) throw new Error(`图层 ${name} 使用了不支持的混合模式`);
        return layer;
    });
    const left = Math.max(0, Math.min(...list.map(layer => layer.left))), top = Math.max(0, Math.min(...list.map(layer => layer.top)));
    const w = Math.min(width, Math.max(...list.map(layer => layer.right))) - left, h = Math.min(height, Math.max(...list.map(layer => layer.bottom))) - top;
    const pixels = new Float64Array(w * h * 4);
    for (const layer of list) {
        const wide = layer.right - layer.left, blend = BLENDS[layer.blend];
        for (let y = Math.max(layer.top, top); y < Math.min(layer.bottom, top + h); y++) {
            for (let x = Math.max(layer.left, left); x < Math.min(layer.right, left + w); x++) {
                const from = (y - layer.top) * wide + x - layer.left, to = ((y - top) * w + x - left) * 4;
                const alpha = (layer.planes[-1]?.[from] ?? 255) / 255 * layer.opacity / 255;
                const under = pixels[to + 3];
                if (!alpha) continue;
                // Colors are kept multiplied by their opacity, so that soft edges stay clean.
                for (let channel = 0; channel < 3; channel++) {
                    const color = layer.planes[channel][from], mixed = under ? blend(pixels[to + channel] / under, color) : color;
                    pixels[to + channel] = alpha * ((1 - under) * color + under * mixed) + pixels[to + channel] * (1 - alpha);
                }
                pixels[to + 3] = alpha + under * (1 - alpha);
            }
        }
    }
    const image = Buffer.alloc(w * h * 4);
    for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3];
        if (alpha > 0) for (let channel = 0; channel < 3; channel++) image[i + channel] = Math.round(pixels[i + channel] / alpha);
        image[i + 3] = Math.round(alpha * 255);
    }
    return { x: left, y: top, png: await sharp(image, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer() };
}

async function build(psd, recipeFile, output) {
    const { parts: wanted, ...rest } = JSON.parse(fs.readFileSync(recipeFile, 'utf8'));
    const picture = readLayers(fs.readFileSync(psd));
    fs.mkdirSync(output, { recursive: true });
    const parts = {};
    for (const [slot, options] of Object.entries(wanted)) {
        parts[slot] = {};
        for (const [name, layers] of Object.entries(options)) {
            const { x, y, png } = await draw(picture, layers);
            const file = `${slot}-${name}.png`;
            fs.writeFileSync(path.join(output, file), png);
            parts[slot][name] = { file, x, y };
        }
    }
    const manifest = { version: 1, ...rest, parts };
    parsePuppet(manifest);
    const file = path.join(output, `${path.basename(recipeFile).split('.')[0]}.pngtuber.json`);
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    return file;
}

module.exports = { build, readLayers };

if (require.main === module) {
    const [psd, recipe, output] = process.argv.slice(2);
    if (!output) {
        console.error('node scripts/build-pngtuber.cjs FILE.psd RECIPE.json OUT_DIRECTORY');
        process.exitCode = 2;
    } else build(psd, recipe, output).then(file => console.log(file), error => { console.error(error.message); process.exitCode = 1; });
}
