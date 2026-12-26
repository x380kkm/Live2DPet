'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { SessionError } = require('./session');
const { writeAtomic } = require('./storage');
const { t } = require('../i18n');

// Live2D does not allow its parts inside a program that is open source and shows any model. So the user reads the terms
// and gets them from their official places. Everything else works without them.
const terms = [
    'https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html',
    'https://www.live2d.com/eula/live2d-open-software-license-agreement_en.html'
];
const parts = {
    'live2dcubismcore.min.js': {
        url: 'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js',
        // Live2D puts newer versions in the same place, so only the heading is known in advance.
        genuine: bytes => /^\/\*\*\s+\* Live2D Cubism Core\s/u.test(bytes.toString('utf8', 0, 200))
    },
    'cubism4.min.js': {
        url: 'https://cdn.jsdelivr.net/npm/pixi-live2d-display@0.4.0/dist/cubism4.min.js',
        genuine: bytes => createHash('sha256').update(bytes).digest('hex') === 'af1267e6d52759b245766c578d905bfa025b532d5c3cc727c370957c4409e21b'
    }
};
const MAX_BYTES = 4 * 1024 * 1024;

const fileOf = (home, name) => path.join(home, 'live2d', name);

async function status(home) {
    const found = await Promise.all(Object.keys(parts).map(name => fs.stat(fileOf(home, name)).then(stat => stat.isFile(), () => false)));
    return { installed: found.every(Boolean), terms };
}

async function install(home, { accept } = {}, fetchPart = fetch) {
    if (accept !== true) throw new SessionError('TERMS', t('live2d.terms'));
    const files = await Promise.all(Object.entries(parts).map(async ([name, { url, genuine }]) => {
        let bytes;
        try {
            const response = await fetchPart(url, { signal: AbortSignal.timeout(60_000) });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            bytes = Buffer.from(await response.arrayBuffer());
        } catch { throw new SessionError('DOWNLOAD', t('live2d.download', name)); }
        if (bytes.length > MAX_BYTES || !genuine(bytes)) throw new SessionError('DOWNLOAD', t('live2d.unexpected', name));
        return [name, bytes];
    }));
    await fs.mkdir(path.join(home, 'live2d'), { recursive: true, mode: 0o700 });
    for (const [name, bytes] of files) await writeAtomic(fileOf(home, name), bytes);
    return status(home);
}

// Answers the pages of the app, which ask for alice-model://live2d/<name>.
async function live2dResponse(home, request) {
    const name = new URL(request.url).pathname.slice(1);
    const bytes = request.method === 'GET' && Object.hasOwn(parts, name) && await fs.readFile(fileOf(home, name)).catch(() => null);
    return bytes ? new Response(bytes, { headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
        : new Response(null, { status: 404 });
}

module.exports = { status, install, live2dResponse, parts, terms };
