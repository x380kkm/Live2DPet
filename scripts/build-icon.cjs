'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const sharp = require('sharp');

async function render() {
    const assets = path.resolve(__dirname, '..', 'assets');
    const source = path.join(assets, 'mark.svg');
    const sizes = [16, 24, 32, 48, 64, 128, 256];
    const bitmaps = await Promise.all(sizes.map(size => sharp(source).resize(size).png().toBuffer()));
    const header = Buffer.alloc(6 + bitmaps.length * 16);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(bitmaps.length, 4);
    let offset = header.length;
    bitmaps.forEach((bytes, index) => {
        const entry = 6 + index * 16;
        header[entry] = header[entry + 1] = sizes[index] % 256;
        header.writeUInt16LE(1, entry + 4);
        header.writeUInt16LE(32, entry + 6);
        header.writeUInt32LE(bytes.length, entry + 8);
        header.writeUInt32LE(offset, entry + 12);
        offset += bytes.length;
    });
    await fs.writeFile(path.join(assets, 'app-icon.ico'), Buffer.concat([header, ...bitmaps]));
    await fs.writeFile(path.join(assets, 'app-icon.png'), bitmaps.at(-1));
}
render().catch(error => { console.error(error.message); process.exitCode = 1; });
