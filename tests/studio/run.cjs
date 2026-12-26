'use strict';

const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const sharp = require('sharp');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const output = process.env.ALICEVTB_CHECK_DIR;
const home = fs.mkdtempSync(path.join(output, 'character-'));
const root = path.resolve(__dirname, '../..');
const progress = path.join(home, 'progress.json');
fs.copyFileSync(path.join(root, 'examples/data/progress.json'), progress);
app.setPath('userData', home);
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('force-device-scale-factor', process.env.ALICEVTB_CHECK_DPI || '1');
const { boot } = require(process.env.ALICEVTB_TEST_ASAR ?
    path.join(process.env.ALICEVTB_TEST_ASAR, 'studio', 'main.js') : '../../studio/main');
const faults = [];
app.on('web-contents-created', (_event, web) => {
    web.on('console-message', event => { if (event.level === 'error') faults.push(event.message); });
    web.on('render-process-gone', (_event, detail) => faults.push(detail.reason));
    web.on('preload-error', (_event, _file, error) => faults.push(error.message));
});

async function cli(...args) {
    const { stdout, stderr } = await execFile('node', [path.join(home, 'bin', 'alice.cjs'), '--home', home, ...args], {
        windowsHide: true, timeout: 15000, encoding: 'utf8'
    });
    assert.equal(stderr, '');
    return JSON.parse(stdout);
}

async function run() {
    // The checks of the performance need an instance of their own and run at the same time.
    const performing = execFile(process.execPath, [path.join(__dirname, 'performance.cjs')], { windowsHide: true, timeout: 90000 });
    performing.catch(() => {});
    const desktop = await boot({ home, show: false, withTray: false });
    const { main, pet, panels, service } = desktop;
    const js = (code, win = main) => win.webContents.executeJavaScript(code);
    const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
    async function poll(condition, label) {
        for (let i = 0; i < 140; i++) {
            if (await condition()) return;
            await wait(80);
        }
        throw new Error(`Timed out at ${label}. ${faults.join(', ')}`);
    }
    const until = (code, win) => poll(() => js(code, win), code);
    async function shot(name, win = main) {
        await wait(170);
        await win.webContents.capturePage();
        await wait(110);
        const image = await win.webContents.capturePage();
        assert(!image.isEmpty());
        fs.writeFileSync(path.join(output, name + '.png'), image.toPNG());
    }
    const client = new Client({ name: 'alice-presentation-test', version: '1.0.0' });
    async function tool(name, args = {}, expectedError) {
        const reply = await client.callTool({ name, arguments: args });
        if (expectedError) assert.equal(reply.structuredContent.code, expectedError);
        else assert(!reply.isError, JSON.stringify(reply.content));
        return reply.structuredContent;
    }
    const surface = 'document.querySelector("#surface").shadowRoot';
    async function panelReady(id, revision) {
        await poll(() => !!panels.window(id), `window ${id}`);
        const win = panels.window(id);
        await until(`document.body?.dataset.revision === '${revision}'`, win);
        await poll(() => win.getBounds().height > 80, 'measured panel');
        return win;
    }
    try {
        await until('document.body.dataset.ready === "true"');
        assert.equal(await js('typeof require'), 'undefined');
        assert.equal(await js('typeof window.alice', pet.window()), 'undefined');
        assert.equal(await js('document.querySelectorAll("#game,#profiles,#mic,#question,#mcp,#data,#notebook,[data-role]").length'), 0);
        const state = await js('window.alice.invoke("state")');
        assert.deepEqual(Object.keys(state).sort(), ['modelWarning', 'pet', 'settings', 'version']);
        assert(!JSON.stringify(state).includes('profileId'));
        for (const name of ['connect', 'ask', 'listen', 'saveProfile', 'checkMcp', 'saveConnector', 'bindData']) {
            assert.equal(await js(`window.alice.invoke('${name}').then(()=>false,()=>true)`), true);
        }
        assert.equal(desktop.listener.state().state, 'stopped');
        await until('document.querySelector("#preview").dataset.model === "fallback"');
        await until('document.body.dataset.model === "fallback"', pet.window());
        await until('!document.getElementById("voice").disabled');
        await shot('settings');
        await shot('pet', pet.window());
        await client.connect(new StdioClientTransport(service.clientConfig.mcpServers.alicevtb));
        const config = await cli('config');
        assert.deepEqual(config, service.clientConfig);
        assert.equal((await tool('game_context')).status.control, false);
        await tool('game_session', { action: 'select', preset: 'player' }, 'LOCAL_ONLY');
        await tool('voice_input', { action: 'start' }, 'MIC_DISABLED');
        assert.equal((await cli('mode', 'coach')).role, 'coach');
        const data = await cli('data', 'bind', progress, '--label', '修桥进度', '--fields', 'goal.name,goal.requiredWood,inventory.wood');
        const view = await tool('game_read', { id: data.id });
        assert.equal((await tool('game_history', { ids: [view.historyId] })).entries[0].sourceId, data.id);
        const needed = view.data['goal.requiredWood'] - view.data['inventory.wood'];
        assert.equal(needed, 5);
        const draft = await tool('skill_draft', { goal: '核对修桥进度', steps: ['根据木材缺口给出一步建议'] });
        assert.equal((await cli('skill', 'pending')).id, draft.id);
        assert.equal((await tool('skill_read')).active, false);
        await cli('skill', 'approve', draft.id);
        assert.equal((await tool('skill_read')).goal, draft.goal);
        assert.equal((await tool('game_context')).pendingSkill, null);
        const pending = tool('game_events', { after: (await tool('game_status')).event, interactionsOnly: true, waitMs: 5000 });
        const question = await cli('ask', '修桥还差几份木材？');
        assert.equal((await pending).events[0].question.id, question.id);
        await tool('vtb_say', { text: `仓库里有 7 份木材，还差 ${needed} 份就够修桥了。`,
            intent: '核对修桥材料', emotion: 'focused', replyTo: question.id });
        await until('document.body.dataset.speaking === "true"');
        await poll(() => pet.bubble() && js('document.getElementById("message-text")?.textContent.includes("修桥")', pet.bubble()), 'bubble');
        await shot('bubble', pet.bubble());
        await shot('talking', pet.window());
        // Viewers may see the keys in use, but only once the user switched that on.
        pet.send('input', { move: 'wasd', keys: ['space'], down: ['click', 'w'] });
        const keyboard = 'getComputedStyle(document.getElementById("keys")).display';
        await until('document.querySelectorAll("#keys kbd.on").length === 1', pet.window());
        assert.equal(await js(keyboard, pet.window()), 'none');
        await cli('avatar', 'set', '{"inputs":true}');
        await until(`${keyboard} === "flex"`, pet.window());
        await shot('keys', pet.window());
        await cli('avatar', 'set', '{"inputs":false}');
        await until(`${keyboard} === "none"`, pet.window());
        await cli('avatar', 'stop');
        await poll(() => !pet.bubble(), 'bubble closed');
        assert.equal((await tool('game_status')).pendingQuestions, 0);
        const selected = await cli('panel', '@' + path.join(root, 'examples/panels/coach.json'));
        assert.equal(selected.display, 'desktop');
        const choice = await panelReady('coach', selected.revision);
        assert.equal(await js('typeof window.alice', choice), 'undefined');
        assert.equal(await js('typeof require', choice), 'undefined');
        assert.equal(await js(`${surface}.querySelectorAll('button').length`, choice), 3);
        await shot('choice', choice);
        const menu = await tool('vtb_panel', require('../../examples/panels/toolbox.json'));
        const toolbox = await panelReady('toolbox', menu.revision);
        assert.equal(await js(`${surface}.querySelectorAll('button').length`, toolbox), 3);
        assert.equal(await js(`getComputedStyle(${surface}.querySelector('.pair')).display`, toolbox), 'grid');
        assert.equal(await js(`${surface}.querySelector('.route h3').innerText`, toolbox), '修理东侧的木桥');
        await shot('toolbox', toolbox);
        const clicked = tool('game_events', { after: menu.latest, interactionsOnly: true, waitMs: 5000 });
        await js(`${surface}.querySelector('[data-action=hint]').click()`, choice);
        const event = (await clicked).events[0];
        assert.equal(event.panelId, 'coach');
        assert.equal(event.buttonId, 'hint');
        assert.equal(event.type, 'panel_action');
        await poll(() => !panels.window('coach'), 'choice closed');
        await js(`${surface}.querySelector('[data-action=progress]').click()`, toolbox);
        await poll(() => service.session.journal.at(-1).buttonId === 'progress', 'menu input received');
        const patch = await tool('vtb_panel', { ...require('../../examples/panels/progress.json'), ifRevision: menu.revision });
        assert.equal(await panelReady('toolbox', patch.revision), toolbox);
        assert.equal(await js(`${surface}.querySelector('.route h3').innerText`, toolbox), '还差 2 份木材');
        assert.equal(await js(`${surface}.querySelectorAll('button').length`, toolbox), 3);
        await shot('toolbox-updated', toolbox);
        await js(`${surface}.querySelector('[data-action=plan]').click()`, toolbox);
        await poll(() => service.session.journal.at(-1).buttonId === 'plan', 'second menu interaction');
        assert.equal((await tool('game_status')).control, false);
        await tool('vtb_panel', { op: 'patch', id: 'toolbox', ifRevision: menu.revision, text: '过期更新' }, 'STALE_PANEL');
        await tool('vtb_panel', { op: 'patch', id: 'toolbox', html: '<img src="https://example.invalid/x">' }, 'UNSAFE_PANEL');
        const safe = await tool('vtb_panel', { op: 'patch', id: 'toolbox', html: '<section class="test"><button data-action="unknown">NO</button><div data-other="bad">纯文本</div></section>', css: '.test {position:fixed; display:flex; color:#123456; white-space:pre-wrap}' });
        await panelReady('toolbox', safe.revision);
        assert.equal(await js(`${surface}.querySelector('[data-other]') === null`, toolbox), true);
        assert.equal(await js(`getComputedStyle(${surface}.querySelector('.test')).position`, toolbox), 'static');
        assert.equal(await js(`getComputedStyle(${surface}.querySelector('.test')).whiteSpace`, toolbox), 'pre-wrap');
        assert.equal(await js(`${surface}.querySelectorAll('button').length`, toolbox), 3);
        await js('document.getElementById("fold").click()', toolbox);
        await wait(280);
        await shot('folded', toolbox);
        const folded = await js(`[document.getElementById('viewport').hidden, document.getElementById('panel').offsetHeight,innerHeight]`, toolbox);
        assert(folded[0] && folded[1] <= 42 && toolbox.getBounds().height <= 84,
            JSON.stringify({ folded, bounds: toolbox.getBounds(), minimum: toolbox.getMinimumSize() }));
        await js('document.getElementById("fold").click()', toolbox);
        await poll(() => toolbox.getBounds().height > 96, 'expanded menu');
        await js('document.getElementById("dismiss").click()', toolbox);
        await poll(() => !panels.window('toolbox'), 'menu dismissed');
        assert.equal(service.session.journal.at(-1).type, 'panel_closed');
        await cli('avatar', 'set', JSON.stringify({ character: '测试角色', petSize: 400, volume: 33 }));
        await until('document.querySelector("#character").value === "测试角色"');
        assert.equal((await tool('vtb_avatar', { action: 'get' })).volume, 33);
        await tool('vtb_avatar', { action: 'set', settings: { character: 'Alice', petSize: 300, volume: 80 } });
        await until('document.querySelector("#character").value === "Alice"');
        await js('document.querySelector("#persona").value = "只说可核对的结果。"');
        await click('#save-settings');
        await poll(() => service.character.get().persona.startsWith('只说'), 'save character');
        // Another language counts at once in every window. What the user wrote stays as it is.
        const speak = async (language, tag) => {
            await js(`(() => { const field = document.getElementById('uiLanguage'); field.value = '${language}'; field.dispatchEvent(new Event('change')); })()`);
            for (const win of [main, pet.window()]) await until(`document.documentElement.lang === '${tag}'`, win);
        };
        await speak('ja', 'ja-JP');
        assert.deepEqual(await js('["#save-settings", "#toggle-pet", "#trial"].map(name => document.querySelector(name).innerText.trim())'), ['設定を保存', 'キャラクターを隠す', '試聴']);
        assert.equal(await js('document.getElementById("btn-close").title', pet.window()), 'キャラクターを隠す');
        assert.equal(main.getTitle(), 'AliceVTB · 設定');
        assert((await js('document.getElementById("persona").value')).startsWith('只说'));
        await speak('zh', 'zh-CN');
        assert.equal(await js('document.getElementById("save-settings").innerText.trim()'), '保存设置');
        await click('#toggle-pet');
        await poll(() => !pet.visible(), 'hide pet');
        await cli('avatar', 'show');
        await poll(() => pet.visible(), 'show pet');
        // Both have terms of their own, so they are only here if the developer got them, see docs/avatar.md.
        const sample = path.join(root, '.local/avatar/Hiyori/Hiyori.model3.json'), parts = path.join(root, '.local/live2d');
        if (fs.existsSync(sample) && fs.existsSync(parts)) {
            await cli('avatar', 'set', JSON.stringify({ modelFile: sample }));
            await until('document.querySelector("#model-name").textContent.includes("回退")');
            assert.equal(await js('document.body.dataset.model', pet.window()), 'fallback');
            await cli('avatar', 'set', '{"modelFile":null}');
            fs.cpSync(parts, path.join(service.home, 'live2d'), { recursive: true });
            await cli('avatar', 'set', JSON.stringify({ modelFile: sample }));
            await until('document.body.dataset.model === "live2d"', pet.window());
            await until('document.querySelector("#preview").dataset.model === "live2d"');
            await shot('live2d', pet.window());
            await click('#default-model');
            await until('document.body.dataset.model === "fallback"', pet.window());
        }
        // A character made of three small pictures.
        const folder = path.join(output, 'puppet');
        fs.mkdirSync(folder, { recursive: true });
        for (const [name, color] of [['body', '#e5b45a'], ['shut', '#40303a'], ['open', '#d05050']]) {
            await sharp({ create: { width: name === 'body' ? 80 : 20, height: name === 'body' ? 80 : 10, channels: 4, background: color } }).png().toFile(path.join(folder, `${name}.png`));
        }
        const puppet = path.join(folder, 'square.pngtuber.json');
        fs.writeFileSync(puppet, JSON.stringify({ version: 1, view: { x: 0, y: 0, w: 100, h: 100 }, layers: ['body', 'mouth'], rest: { body: 'plain' }, faces: { neutral: { mouth: ['shut', 'open'] } },
            parts: { body: { plain: { file: 'body.png', x: 10, y: 20 } }, mouth: { shut: { file: 'shut.png', x: 40, y: 60 }, open: { file: 'open.png', x: 40, y: 60 } } } }));
        await cli('avatar', 'set', JSON.stringify({ modelFile: puppet }));
        await until('document.body.dataset.model === "pngtuber"', pet.window());
        await shot('pngtuber', pet.window());
        await click('#default-model');
        await until('document.body.dataset.model === "fallback"', pet.window());
        main.setSize(380, 490);
        await shot('compact');
        assert.equal(await js(`document.querySelector('main').scrollWidth>document.querySelector('main').clientWidth+1`), false);
        assert.deepEqual(faults, []);
        console.log('Role-only settings, desktop character, captions, live editable panels, CLI, skills and MCP passed.');
        console.log((await performing).stdout.trim());
    } finally {
        performing.child.kill();
        await client.close();
        await desktop.close();
    }
}
run().then(() => app.exit(0)).catch(error => { console.error(error, faults); app.exit(1); });
