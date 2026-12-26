'use strict';

const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

async function writeAtomic(file, bytes) {
    const temp = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    try { await fs.rename(temp, file); }
    finally { await fs.rm(temp, { force: true }); }
}

module.exports = { writeAtomic };
