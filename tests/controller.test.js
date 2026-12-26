'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startService } = require('../runtime/service');
const { mcp, control } = require('../bin/alice-client.cjs');

async function fixture(t) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-operator-'));
    let current;
    const microphone = { state: 'stopped', starts: 0 };
    function listenFactory({ onText }) {
        return {
            state: () => ({ state: microphone.state }),
            start({ language }) {
                microphone.starts++;
                microphone.state = 'listening';
                onText({ text: `合成问题 ${language}`, confidence: 0.83 });
            },
            stop() { microphone.state = 'stopped'; }
        };
    }
    const start = async () => {
        current = await startService({ home, listenFactory });
        return current;
    };
    t.after(async () => {
        await current?.close();
        assert.equal(path.dirname(await fs.realpath(home)), await fs.realpath(os.tmpdir()));
        assert(path.basename(home).startsWith('alice-operator-'));
        await fs.rm(home, { recursive: true, force: true });
    });
    const service = await start();
    const local = (operation, args) => control(home, operation, args);
    async function tool(name, args = {}, error) {
        const response = await mcp(home, 'tools/call', { name, arguments: args });
        if (error) {
            assert(response.isError);
            if (error !== true) assert.equal(response.structuredContent.code, error);
        } else assert(!response.isError, JSON.stringify(response.content));
        return response.structuredContent;
    }
    return { home, local, tool, service, start, microphone };
}

test('local authority, transient player control, independent preset limits and pause survive MCP role switches', async t => {
    const { local, tool, service, start } = await fixture(t);
    assert.equal((await local('status')).control, false);
    const catalog = await tool('game_session', { action: 'catalog' });
    assert.equal(catalog.profiles.length, 4);
    assert(catalog.profiles.every(item => !item.target && !item.config));
    const { id } = await local('presets.set', { preset: { role: 'coach', title: '只看局面', capabilities: { files: false } } });
    await local('session.select', { preset: id });
    await tool('game_session', { action: 'select', preset: 'assistant' });
    assert.equal((await tool('game_context')).preset.capabilities.files, false);
    await tool('game_session', { action: 'select', preset: 'player' }, 'LOCAL_ONLY');
    await local('session.select', { preset: 'player' });
    assert.equal((await tool('game_status')).control, true);
    await tool('game_session', { action: 'connect' });
    await tool('game_pause');
    for (const action of ['select', 'connect', 'disconnect']) {
        await tool('game_session', { action, id: 'general' }, 'PAUSED');
    }
    await local('session.resume');
    await tool('game_session', { action: 'select', id: 'universal' });
    assert.equal((await local('status')).control, false);
    await local('session.select', { id: 'general', preset: 'player' });
    await service.close();
    await start();
    assert.equal((await local('status')).role, 'assistant');
    await local('presets.remove', { id });
    assert(!Object.hasOwn(await local('presets.list'), id));
});

test('voice capture needs a local grant, stops on switch, and input sources do not grant control', async t => {
    const { local, tool, microphone } = await fixture(t);
    await tool('voice_input', { action: 'start' }, 'MIC_DISABLED');
    await tool('voice_input', { action: 'allow' }, true);
    assert.equal(microphone.starts, 0);
    await local('input.mic', { action: 'allow' });
    const hearing = await tool('voice_input', { action: 'once', language: 'zh-CN' });
    assert(hearing.allowedForAgent);
    const pending = (await tool('game_context')).questions[0];
    assert.equal(pending.text, '合成问题 zh-CN');
    assert.equal(pending.source, 'voice');
    assert.equal(pending.confidence, 0.83);
    await tool('game_answer', { replyTo: pending.id, text: '核对过了' });
    await local('input.mic', { action: 'deny' });
    assert.equal(microphone.state, 'stopped');
    await tool('voice_input', { action: 'start' }, 'MIC_DISABLED');
    await local('input.mic', { action: 'once' });
    assert.equal(microphone.starts, 2);
    await tool('game_session', { action: 'select', preset: 'coach' });
    assert.equal(microphone.state, 'stopped');
    const question = await tool('game_ask', { text: '请帮我操作游戏' });
    assert.equal(question.source, 'client');
    assert.equal((await tool('game_status')).control, false);
});

test('headless CLI and agent share panel revisions, and neither button input nor role settings touch gameplay', async t => {
    const { local, tool } = await fixture(t);
    const initial = await local('avatar.set', { character: '铃', provider: 'mute', rate: 1.3, followCursor: false });
    const updated = await tool('vtb_avatar', { action: 'set', settings: { character: 'Alice' } });
    assert.deepEqual(updated, { ...initial, character: 'Alice' });
    assert(!Object.hasOwn(updated, 'modelFile') && !Object.hasOwn(updated, 'profileId'));
    await tool('vtb_avatar', { action: 'set', settings: { modelFile: 'C:/untrusted' } }, true);
    await tool('vtb_avatar', { action: 'show' }, 'NO_DESKTOP');
    const item = await tool('vtb_panel', require('../examples/panels/coach.json'));
    assert.equal(item.display, 'events');
    const answer = { id: item.id, revision: item.revision, buttonId: 'hint' };
    await local('panel.choose', answer);
    const event = (await tool('game_events', { after: item.latest, interactionsOnly: true })).events[0];
    assert.equal(event.source, 'cli');
    assert.equal(event.buttonId, 'hint');
    await assert.rejects(local('panel.choose', answer), { code: 'STALE_PANEL' });
    assert.equal((await tool('game_context')).stage.panels.length, 0);
    assert.equal((await local('status')).phase, 'offline');
});

test('local profile import, sources, manual sharing, skills and notebook management are scoped to the selected game', async t => {
    const { local, tool } = await fixture(t);
    const profile = { id: 'testGame', name: '新配置', adapter: 'manual' };
    await local('profiles.import', { profile });
    assert.deepEqual(await local('profiles.show', { id: profile.id }), profile);
    await local('session.select', { id: profile.id, preset: 'coach' });
    const sources = [{ title: '图鉴', hint: '查物品说明', kind: 'game' }];
    await local('sources.set', { sources });
    assert.deepEqual((await tool('game_context')).sources, sources);
    await local('input.share', { text: '正在查看背包' });
    assert.equal((await tool('game_observe')).state.description, '正在查看背包');
    await assert.rejects(local('profiles.import', { profile }), { code: 'ALREADY_CONNECTED' });
    await local('session.disconnect');
    const draft = await tool('skill_draft', { goal: '查提示' });
    await assert.rejects(local('skill.approve', { id: 'stale' }), { code: 'STALE_SKILL' });
    await local('skill.discard', { id: draft.id });
    await local('skill.import', { goal: '给一步提示', content: '只查图鉴' });
    assert.equal((await tool('skill_read')).goal, '给一步提示');
    assert((await tool('game_history')).entries.length);
    await assert.rejects(local('notebook.clear', { id: 'general' }), { code: 'WRONG_PROFILE' });
    await local('notebook.clear', { id: profile.id });
    assert.deepEqual((await tool('game_history')).entries, []);
    await tool('game_session', { action: 'select', id: 'general' });
    assert.equal((await tool('skill_read')).active, false);
});
