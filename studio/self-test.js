'use strict';

const { app } = require('electron');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const sharp = require('sharp');
const { encodeFrame } = require('../runtime/frames');
const { control, mcp } = require('../bin/alice-client.cjs');

async function check(desktop) {
    const { main, pet, library, listener, service } = desktop;
    const js = (win, code) => win.webContents.executeJavaScript(code);
    for (let i = 0; i < 100 && !await js(main, 'document.body.dataset.ready === "true"'); i++) await wait(60);
    assert.equal(await js(main, 'document.body.dataset.ready'), 'true');
    assert.equal(await js(pet.window(), 'document.body.dataset.model'), 'fallback');
    assert.equal(main.isVisible() || pet.window().isVisible(), false);
    assert.equal(listener.state().state, 'stopped');
    assert.equal(service.session.status().control, false);
    assert.equal(service.session.status().phase, 'offline');
    assert.equal(library.profiles.get('general').adapter, 'manual');
    assert.deepEqual(library.issues, []);
    const { tools } = await mcp(service.home, 'tools/list');
    assert.equal((await control(service.home, 'avatar.get')).character, 'Alice');
    for (const name of ['game_context', 'game_session', 'game_answer', 'vtb_avatar', 'voice_input', 'vtb_panel']) {
        assert(tools.some(tool => tool.name === name));
    }
    const panel = await mcp(service.home, 'tools/call', {
        name: 'vtb_panel', arguments: { op: 'set', id: 'check', kind: 'choice', title: '检查互动', buttons: [{ id: 'ok', label: '确认' }] }
    });
    assert(!panel.isError);
    const overlay = desktop.panels.window('check');
    const action = 'document.getElementById("surface")?.shadowRoot?.querySelector("button[data-action=ok]")';
    for (let i = 0; i < 100 && !await js(overlay, `!!${action}`); i++) await wait(60);
    assert.equal(overlay.isVisible(), false);
    assert.equal(await js(overlay, `${action}.innerText`), '确认');
    await js(overlay, `${action}.click()`);
    for (let i = 0; i < 100 && desktop.panels.window('check'); i++) await wait(40);
    assert.equal(service.session.journal.at(-1).type, 'panel_action');
    assert.equal(service.session.journal.at(-1).buttonId, 'ok');
    const logo = fs.readFileSync(path.join(__dirname, '..', 'assets', 'app-icon.png'));
    const frame = await encodeFrame(logo, { width: 128 });
    assert.equal(frame.mimeType, 'image/jpeg');
    return { version: app.getVersion(), packaged: app.isPackaged, profiles: library.profiles.size,
        classicTools: tools.length, frameWidth: frame.width, readOnly: true, choice: true };
}

// The tools that an AI gets by default, and the native parts that a package could have lost.
async function checkPlay({ service }) {
    const { tools } = await mcp(service.home, 'tools/list');
    const seen = await mcp(service.home, 'tools/call', { name: 'look', arguments: {} });
    assert.equal(seen.structuredContent.grant.mode, 'none');
    let recognized;
    if (process.platform === 'win32') {
        const text = { text: '<span foreground="white">领取奖励</span>', font: 'Microsoft YaHei UI 18', rgba: true, dpi: 96 };
        const label = await sharp({ text }).png().toBuffer();
        const picture = await sharp({ create: { width: 800, height: 450, channels: 3, background: '#26304a' } })
            .composite([{ input: label, left: 120, top: 90 }]).png().toBuffer();
        const engine = await require('../adapters/maa/engine').openEngine();
        try { recognized = (await engine.read(picture)).map(item => item.text).join(' '); }
        finally { await engine.close(); }
    }
    return { tools: tools.map(tool => tool.name).sort(), recognized };
}

function run(boot) {
    // A diagnostic run never reads the user's settings, registers a tray icon or opens a game.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'alicevtb-check-'));
    app.setPath('userData', home);
    app.commandLine.appendSwitch('mute-audio');
    const finish = report => {
        fs.writeFileSync(path.join(home, 'self-test.json'), JSON.stringify(report), { flag: 'wx' });
        console.log(JSON.stringify(report));
        app.exit(report.error ? 1 : 0);
    };
    setTimeout(() => finish({ error: 'Startup timed out' }), 45000).unref();
    async function once(options, inspect) {
        const desktop = await boot({ home, show: false, withTray: false, ...options });
        try { return await inspect(desktop); }
        finally { await desktop.close(); }
    }
    (async () => ({ ...await once({}, check), ...await once({ tools: 'play' }, checkPlay) }))()
        .then(finish, error => finish({ error: error.message }));
}

module.exports = { run };
