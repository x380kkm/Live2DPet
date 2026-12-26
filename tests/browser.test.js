'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createBrowser, programs } = require('../adapters/web/browser');

// Answers like the debugging port of a browser. `tabs` are the pages that it has open.
async function fakeBrowser(t, tabs = []) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-browser-'));
    const own = '/devtools/browser/0a1b', state = { home, tabs, own, launched: [] };
    const server = http.createServer((req, res) => {
        res.end(JSON.stringify(req.url === '/json/version' ? { webSocketDebuggerUrl: `ws://127.0.0.1:1${state.own}` } : state.tabs));
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
        server.closeAllConnections();
        server.close();
        await fs.rm(home, { recursive: true, force: true });
    });
    await fs.mkdir(path.join(home, 'browser'));
    await fs.writeFile(path.join(home, 'browser', 'DevToolsActivePort'), `${server.address().port}\n${own}`);
    return state;
}
const tab = (id, url, title = '') => ({ id, url, title, type: 'page' });

test('pages keep their numbers while others come and go', async t => {
    const state = await fakeBrowser(t, [tab('A', 'https://a.example/play?save=1#top', '甲'), tab('N', 'edge://newtab/')]);
    const browser = createBrowser(state);
    assert.deepEqual(await browser.listWindows(), [{ pid: 1, title: '甲', site: 'a.example/play' }]);
    state.tabs = [tab('B', 'http://b.example/'), ...state.tabs];
    assert.deepEqual((await browser.listWindows()).map(({ pid, title }) => [pid, title]), [[2, 'b.example'], [1, '甲']]);
    assert.deepEqual([browser.has(1), browser.has(2), browser.has(3)], [true, true, false]);
    state.tabs = [];
    assert.deepEqual(await browser.listWindows(), []);
    await assert.rejects(browser.createHands({ window: { pid: 1 } }), { code: 'WINDOW_GONE' });
});

test('an address opens in a profile of its own and answers with the new page', async t => {
    const state = await fakeBrowser(t, [tab('A', 'https://a.example/')]);
    const browser = createBrowser({ ...state, launch: async args => {
        state.launched.push(args);
        state.tabs = [tab('B', args.at(-1)), ...state.tabs];
    } });
    assert.deepEqual(await browser.open('https://b.example/x y'), { pid: 2, title: 'b.example', site: 'b.example/x%20y' });
    const [args] = state.launched;
    assert(args.includes(`--user-data-dir=${path.join(state.home, 'browser')}`));
    assert.equal(args.at(-1), 'https://b.example/x%20y');
    // The browser of the AI must not carry the identity of the user.
    assert(args.includes('--disable-features=msImplicitSignin'));
    for (const address of ['', 'b.example', 'file:///c:/x', 'javascript:alert(1)', '--headless', undefined]) {
        await assert.rejects(browser.open(address), { code: 'BAD_ADDRESS' });
    }
    assert.equal(state.launched.length, 1);
});

test('a port that now belongs to another program is not mistaken for the browser', async t => {
    const state = await fakeBrowser(t, [tab('A', 'https://a.example/')]);
    state.own = '/devtools/browser/other';
    assert.deepEqual(await createBrowser(state).listWindows(), []);
    await fs.rm(path.join(state.home, 'browser'), { recursive: true });
    assert.deepEqual(await createBrowser(state).listWindows(), []);
});

test('Edge is tried before Chrome on Windows, and only usual places are searched', () => {
    const env = { 'ProgramFiles(x86)': 'C:/x86', ProgramFiles: 'C:/64', LOCALAPPDATA: undefined };
    const names = programs({ platform: 'win32', env }).map(file => file.replaceAll('\\', '/'));
    assert.deepEqual([names[0], names.at(-1), names.length], ['C:/x86/Microsoft/Edge/Application/msedge.exe', 'C:/64/Google/Chrome/Application/chrome.exe', 4]);
    for (const platform of ['darwin', 'linux']) assert(programs({ platform }).every(file => file.startsWith('/')));
});
