'use strict';

// Lays out the pictures of docs/images. They come from hidden windows with the built-in character, never from the desktop.
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { runHidden } = require('./hidden.cjs');

const WIDE = 2048, HIGH = 1024, BAR = 46;
const input = path.resolve(__dirname, '..', '.local', 'checks', 'preview');
const output = path.resolve(__dirname, '..', 'docs', 'images');
const svg = (width, height, body) => Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`);

async function part(name, width) {
    const { data, info } = await sharp(path.join(input, `${name}.png`)).resize({ width }).png().toBuffer({ resolveWithObject: true });
    return { data, width, height: info.height };
}

// The page gets the frame of a browser window.
async function framed({ data, width, height }) {
    const all = height + BAR;
    const mask = svg(width, all, `<rect width="${width}" height="${all}" rx="16" fill="#fff"/>`);
    const bar = svg(width, all, `<rect width="${width}" height="${all}" fill="#fff"/><rect width="${width}" height="${BAR}" fill="#e9ebf4"/>
        <circle cx="26" cy="23" r="7" fill="#e8796d"/><circle cx="50" cy="23" r="7" fill="#e9bb5a"/><circle cx="74" cy="23" r="7" fill="#7dbb7a"/>`);
    const picture = await sharp(bar).composite([{ input: data, left: 0, top: BAR }, { input: mask, blend: 'dest-in' }]).png().toBuffer();
    return { data: picture, width, height: all };
}

async function render() {
    const [game, code, board, pet, bubble] = [await framed(await part('game', 800)), await part('code', 630), await part('board', 400), await part('pet', 620), await part('bubble', 560)];
    const background = svg(WIDE, HIGH, `<defs>
          <linearGradient id="sky" x2="1" y2="1"><stop stop-color="#e6ecf9"/><stop offset=".55" stop-color="#eeeafd"/><stop offset="1" stop-color="#d6eaee"/></linearGradient>
          <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="16"/></filter>
        </defs><rect width="${WIDE}" height="${HIGH}" fill="url(#sky)"/>
        <rect x="56" y="70" width="${game.width}" height="${game.height}" rx="16" fill="#3a3f63" opacity=".28" filter="url(#soft)"/>`);
    await fs.mkdir(output, { recursive: true });
    await sharp(background).composite([
        { input: game.data, left: 56, top: 60 },
        { input: board.data, left: 262, top: HIGH - board.height - 34 },
        { input: code.data, left: 800, top: 150 },
        { input: pet.data, left: WIDE - pet.width - 6, top: HIGH - pet.height },
        { input: bubble.data, left: WIDE - bubble.width - 34, top: HIGH - pet.height - bubble.height + 14 }
    ]).png({ palette: true, quality: 92 }).toFile(path.join(output, 'play.png'));
    await sharp(path.join(input, 'settings.png')).resize({ width: 687 }).png({ palette: true, quality: 92 }).toFile(path.join(output, 'settings.png'));
}

runHidden('preview.cjs', 2);
if (!process.exitCode) render().catch(error => { console.error(error); process.exitCode = 1; });
