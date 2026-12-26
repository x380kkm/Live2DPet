'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createToolServer } = require('../runtime/tools');
const { GameSession } = require('../runtime/session');
const { createWorkspace } = require('../runtime/workspace');
const { parseProfile } = require('../runtime/profiles');
const { presetFor } = require('../runtime/modes');
const { stripHeader } = require('../runtime/guidance');

async function fixture(t) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-workspace-'));
    const profile = parseProfile({ ...require('../profiles/general.json'), queryFacts: { stock: ['bag.count'] } });
    const other = parseProfile({ id: 'second', name: '其他游戏', adapter: 'manual' });
    const session = new GameSession({ profile, home, preset: presetFor('coach') });
    const workspace = createWorkspace(home, session);
    const { guidance } = workspace;
    const client = new Client({ name: 'workspace-test', version: '1.0' });
    const server = createToolServer(session, undefined, workspace);
    const [front, back] = InMemoryTransport.createLinkedPair();
    t.after(async () => {
        await client.close();
        await server.close();
        await session.disconnect();
        await workspace.close();
        assert.equal(path.dirname(await fs.realpath(home)), await fs.realpath(os.tmpdir()));
        assert(path.basename(home).startsWith('alice-workspace-'));
        await fs.rm(home, { force: true, recursive: true });
    });
    await server.connect(back);
    await client.connect(front);
    async function call(name, args = {}, expectedError) {
        const response = await client.callTool({ name, arguments: args });
        if (expectedError) assert.equal(response.structuredContent.code, expectedError);
        else assert(!response.isError, JSON.stringify(response.content));
        return response.structuredContent;
    }
    return { home, profile, other, session, workspace, guidance, call };
}

test('a draft is scoped by game and role, remains inert until local review, and preserves its goal', async t => {
    const { profile, other, session, guidance, call } = await fixture(t);
    const hint = { title: '图鉴', kind: 'game', hint: '首选物品详情', version: '1.0' };
    await guidance.saveSources(profile, [hint]);
    assert.deepEqual((await call('game_context')).sources, [hint]);
    assert.deepEqual((await call('game_context', { includeSources: false })).sources, []);
    const task = { goal: '核对存量 < 5 时的任务。', when: '问进度时!', steps: ['核对已分享的木材数'], stopWhen: '无法核对。' };
    const draft = await call('skill_draft', task);
    assert.equal(draft.status, 'pending-local-review');
    assert.match(draft.content, /首选物品详情/u);
    assert.doesNotMatch(draft.content, /[。!]\./u);
    assert.match(draft.content, /木材数\n\n保持只读/u);
    assert.equal((await call('game_context')).pendingSkill.id, draft.id);
    assert.equal((await call('skill_read')).active, false);
    await call('skill_draft', { goal: '竞争写入' }, 'DRAFT_PENDING');
    await assert.rejects(fs.stat(guidance.directory), { code: 'ENOENT' });
    session.configure(profile, presetFor('player'));
    assert.equal((await call('game_context')).pendingSkill, null);
    session.configure(other, presetFor('coach'));
    assert.equal((await call('game_context')).pendingSkill, null);
    session.configure(profile, presetFor('coach'));
    const approved = { ...draft, draftId: draft.id, content: stripHeader(draft.content) };
    await guidance.save(profile, session.preset, approved);
    const saved = await call('skill_read');
    assert.equal(saved.goal, task.goal);
    assert.equal(saved.content, draft.content);
    assert.equal((await call('game_context')).pendingSkill, null);
    await assert.rejects(guidance.save(profile, session.preset, approved), { code: 'STALE_SKILL' });
    const update = { goal: task.goal, content: '核对当前库存', base: saved.revision };
    const attempts = await Promise.allSettled([guidance.save(profile, session.preset, update),
        guidance.save(profile, session.preset, { ...update, content: '过期稿' })]);
    assert.equal(attempts[0].status, 'fulfilled');
    assert.equal(attempts[1].reason.code, 'STALE_SKILL');
    assert.equal(stripHeader((await call('skill_read')).content), update.content);
    session.configure(profile, presetFor('coach', { capabilities: { guidance: false } }));
    const context = await call('game_context');
    assert.deepEqual([context.skill, context.sources, context.pendingSkill], [null, [], null]);
    await call('skill_read', {}, 'DISABLED');
    await call('skill_draft', task, 'DISABLED');
});

test('review strips imported metadata, and discarded or interrupted drafts cannot reappear', async t => {
    const { profile, session, guidance, call } = await fixture(t);
    await assert.rejects(guidance.draft(profile, session.preset, { goal: '撤销' }, AbortSignal.abort()), { name: 'AbortError' });
    assert.equal(guidance.pending(profile, session.preset), null);
    const draft = await call('skill_draft', { goal: '被丢弃的指导' });
    guidance.discard(profile, session.preset);
    await assert.rejects(guidance.save(profile, session.preset, { ...draft, draftId: draft.id }), { code: 'STALE_SKILL' });
    const imported = '\uFEFF---\r\nname: foreign\r\nallowed-tools: [unsafe]\r\n---\r\n\r\n只查道具说明';
    await guidance.save(profile, session.preset, { goal: '核对说明', content: imported, base: null });
    const saved = await call('skill_read');
    assert.doesNotMatch(saved.content, /foreign|allowed-tools|unsafe/u);
    assert.equal(stripHeader(saved.content), '只查道具说明');
    await assert.rejects(guidance.saveSources(profile, [{ title: 'local', hint: 'file', url: 'file:///x' }]),
        { code: 'INVALID_SOURCES' });
});

test('concurrent same-label saves link exact evidence and suppress unselected or nonnumeric fields', async t => {
    const { home, profile, other, session, workspace, call } = await fixture(t);
    const bound = [];
    for (const count of [4, 10]) {
        const file = path.join(home, `sample-${count}.csv`);
        await fs.writeFile(file, `wood,task,playerId,ignored\n${count},bridge,900,other\n`);
        bound.push(await workspace.data.bind(profile.id, { label: '进度', file, fields: ['wood', 'task', 'playerId'] }));
    }
    const views = await Promise.all(bound.map(({ id }) => call('game_read', { id })));
    const { entries } = await call('game_history', { ids: views.map(view => view.historyId) });
    assert.deepEqual(entries.map(row => row.facts), [{ wood: 4 }, { wood: 10 }]);
    assert.deepEqual(entries.map(row => row.sourceId), bound.map(item => item.id));
    assert.deepEqual(entries.map(row => row.dataRevision), views.map(view => view.revision));
    assert.doesNotMatch(JSON.stringify(entries), /playerId|sample-\d+|bridge|ignored/);
    const id = bound[0].id;
    assert.equal((await call('game_read', { id, fields: ['task'] })).historyId, undefined);
    session.configure(other);
    await call('game_read', { id }, 'SOURCE_NOT_FOUND');
    await call('game_history', { ids: [views[0].historyId] }, 'RECORD_MISSING');
    session.configure(profile, presetFor('assistant', { capabilities: { notebook: false } }));
    const unrecorded = await call('game_read', { id });
    assert.equal(unrecorded.data.at(-1).wood, '4');
    assert.equal(unrecorded.historyId, undefined);
    await call('game_history', {}, 'DISABLED');
});

test('MCP returns evidence only for explicitly selected game query facts, with no dialogue in the notebook', async t => {
    const { profile, session, call } = await fixture(t);
    session.adapterFactory = () => ({
        async connect() {}, async close() {},
        async observe() { return { scene: '仓库', summary: '背包页面', state: {} }; },
        queries: () => ['stock', 'other'].map(id => ({ id, label: '查询数量', params: {} })),
        async query() { return { bag: { count: 7 }, detail: 'unused' }; }
    });
    await session.connect(profile);
    const stock = await call('game_query', { id: 'stock' });
    const { entries: [evidence] } = await call('game_history', { ids: [stock.historyId] });
    assert.deepEqual(evidence.facts, { 'bag.count': 7 });
    assert.equal(evidence.queryId, 'stock');
    assert.equal((await call('game_query', { id: 'other' })).historyId, undefined);
    const pending = session.postInput('不公开的问题');
    await call('game_answer', { replyTo: pending.id, text: '不播报的回复' });
    await call('vtb_say', { replyTo: pending.id, text: '重复答复' }, 'QUESTION_GONE');
    assert.doesNotMatch(JSON.stringify(await call('game_history')), /unused|不公开的问题|不播报的回复/);
});
