'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { status, install, live2dResponse, parts } = require('../runtime/live2d');

async function folder(t) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-live2d-'));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    return home;
}
const core = Buffer.from('/**\n * Live2D Cubism Core\n * (C) 2019 Live2D Inc.\n */');
const ask = (home, name, method = 'GET') => live2dResponse(home, { url: `alice-model://live2d/${name}`, method });

test('the parts of Live2D are neither in the program nor fetched before the user accepts the terms', async t => {
    const home = await folder(t);
    for (const name of Object.keys(parts)) await assert.rejects(fs.stat(path.join(__dirname, '..', 'libs', name)), { code: 'ENOENT' });
    const refuse = () => assert.fail('nothing may be fetched');
    for (const answer of [undefined, {}, { accept: 'yes' }]) await assert.rejects(install(home, answer, refuse), { code: 'TERMS' });
    const { installed, terms } = await status(home);
    assert.equal(installed, false);
    assert(terms.length && terms.every(url => url.startsWith('https://www.live2d.com/eula/')));
    assert.equal((await ask(home, 'live2dcubismcore.min.js')).status, 404);
});

test('only genuine files are installed, all of them or none', async t => {
    const home = await folder(t);
    const reply = bytes => ({ ok: true, arrayBuffer: async () => bytes });
    const adapter = Buffer.from('something else');
    await assert.rejects(install(home, { accept: true }, async url => reply(url.includes('cubismcore') ? core : adapter)), { code: 'DOWNLOAD', message: /cubism4/ });
    await assert.rejects(install(home, { accept: true }, async () => reply(Buffer.from('<html>'))), { code: 'DOWNLOAD' });
    await assert.rejects(install(home, { accept: true }, async () => { throw new Error('getaddrinfo ENOTFOUND secret-proxy'); }), { code: 'DOWNLOAD', message: /检查网络/ });
    assert.equal((await status(home)).installed, false);
    await assert.rejects(fs.stat(path.join(home, 'live2d')), { code: 'ENOENT' });
});

test('pages of the app get these two files and nothing else', async t => {
    const home = await folder(t);
    await fs.mkdir(path.join(home, 'live2d'));
    for (const name of [...Object.keys(parts), 'other.js']) await fs.writeFile(path.join(home, 'live2d', name), core);
    await fs.writeFile(path.join(home, 'control.json'), 'secret');
    const good = await ask(home, 'live2dcubismcore.min.js');
    assert.deepEqual([good.status, good.headers.get('content-type')], [200, 'text/javascript']);
    for (const name of ['other.js', '..%2Fcontrol.json', '../control.json', '', 'constructor']) assert.equal((await ask(home, name)).status, 404, name);
    assert.equal((await ask(home, 'cubism4.min.js', 'POST')).status, 404);
    assert.equal((await status(home)).installed, true);
});
