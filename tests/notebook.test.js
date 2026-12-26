'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { createNotebook, NotebookError } = require('../runtime/notebook');
const { startService } = require('../runtime/service');
const { GameSession } = require('../runtime/session');
const { presetFor } = require('../runtime/modes');
const { parseProfile } = require('../runtime/profiles');

const profile = 'trial';
const blank = { plan: null, notes: [], recent: [] };
const start = { goal: '核对工坊材料', steps: [{ text: '盘点', status: 'active' }, { text: '验证来源' }] };
const observed = { type: 'observed', scene: '工坊', summary: '当前拥有 3 份材料' };

async function setup(t, options) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-notebook-'));
    const directory = path.join(home, 'notebooks');
    const book = createNotebook(home, options);
    t.after(async () => {
        await book.flush();
        assert.equal(path.dirname(await fs.realpath(home)), await fs.realpath(os.tmpdir()));
        assert(path.basename(home).startsWith('alice-notebook-'));
        await fs.rm(home, { recursive: true, force: true });
    });
    return { home, directory, book, file: path.join(directory, Buffer.from(profile).toString('hex') + '.json') };
}

function expectCode(code) {
    return error => error instanceof NotebookError && error.code === code;
}

test('notebook starts without prior knowledge and recalls evidence and progress in another Node process', async t => {
    const { home, directory, book } = await setup(t);
    assert.deepEqual(await book.context(profile), blank);
    await assert.rejects(fs.stat(directory), { code: 'ENOENT' });
    const first = await book.note(profile, { text: '这片区域也许能反复采集' });
    assert.equal(first.status, 'hypothesis');
    const evidence = await book.append(profile, observed);
    const verified = await book.note(profile, {
        text: first.text, status: 'verified', evidence: [evidence.id], id: first.id, revision: first.revision
    });
    const plan = await book.plan(profile, start);
    assert.deepEqual(plan.steps.map(step => step.status), ['active', 'todo']);
    const script = `
        const book = require(process.argv[1]).createNotebook(process.argv[2]);
        book.context(process.argv[3]).then(obj => process.stdout.write(JSON.stringify(obj)));
    `;
    const { stdout } = await promisify(execFile)(process.execPath,
        ['-e', script, require.resolve('../runtime/notebook'), home, profile], { windowsHide: true });
    const restored = JSON.parse(stdout);
    assert.deepEqual(restored.plan, plan);
    assert.deepEqual(restored.notes, [verified]);
    assert.deepEqual(restored.recent.map(entry => entry.kind), ['plan', 'note', 'observed', 'note']);
    assert.deepEqual((await book.history(profile, { ids: verified.evidence })).entries, [evidence]);
    const progress = await book.plan(profile, {
        revision: plan.revision, goal: plan.goal,
        steps: [{ text: '盘点', status: 'done' }, { text: '验证来源', status: 'blocked' }]
    });
    assert.equal(progress.revision, 2);
    assert.equal(progress.id, plan.id);
    assert.equal((await book.context(profile)).plan.steps[1].status, 'blocked');
});

test('a receipt alone, an invented id, another profile or a model note cannot verify a claim', async t => {
    const { book } = await setup(t);
    const receipt = await book.append(profile, {
        type: 'receipt', action: 'open', outcome: 'acknowledged', summary: '已输入指令'
    });
    const dryRun = await book.append(profile, {
        type: 'receipt', action: 'open', outcome: 'dry-run', summary: '仅演练'
    });
    assert.equal(dryRun.outcome, 'dry-run');
    const emptyQuery = await book.append(profile, { type: 'query', source: 'catalog', summary: '读取了物品目录' });
    const checked = await book.append(profile, observed);
    const other = await book.append('other', observed);
    const initial = await book.note(profile, { text: '需要补充材料' });
    const noteEntry = (await book.history(profile, { kind: 'note' })).entries[0];
    for (const evidence of [[], [receipt.id], [dryRun.id, checked.id], [emptyQuery.id], [randomUUID()],
        [other.id], [initial.id], [noteEntry.id]]) {
        await assert.rejects(book.note(profile, { text: '已打开', status: 'verified', evidence }),
            expectCode('INVALID_EVIDENCE'));
    }
    const missing = await book.append(profile, {
        type: 'query', source: 'catalog', summary: '这里尚未解锁', facts: { unlocked: false }
    });
    const refuted = await book.note(profile, {
        id: initial.id, revision: 1, text: initial.text, status: 'refuted', evidence: [receipt.id, missing.id]
    });
    assert.equal(refuted.status, 'refuted');
    const correction = await book.note(profile, { id: initial.id, revision: 2, text: '可能有额外解锁条件' });
    assert.equal(correction.status, 'hypothesis');
    assert.deepEqual(correction.evidence, []);
    const prior = await book.history(profile, { kind: 'note' });
    assert.deepEqual(prior.entries.map(item => item.status), ['hypothesis', 'refuted', 'hypothesis']);
    assert.deepEqual((await book.context('other')).notes, []);
});

test('records only safe summaries, typed numeric changes and locally generated identifiers', async t => {
    const { book, file } = await setup(t);
    const sample = { delta: [{ field: 'inventory.herb', from: 1, to: 3 }], observationId: randomUUID() };
    const record = await book.append(profile, {
        ...observed, ...sample, state: { inventory: 'raw-state' }, requestId: 'raw-request',
        params: 'raw-params', absolutePath: 'C:\\saves\\source', cue: { text: 'private-dialogue' },
        audio: 'raw-audio', screenshot: 'raw-image', prompt: 'raw-prompt', source: 'save',
        at: 20, id: 'client-chosen-id'
    });
    assert.deepEqual(record, {
        id: record.id, at: 20, kind: observed.type, summary: observed.summary,
        scene: observed.scene, ...sample, source: 'save'
    });
    for (const type of ['action', 'commentary', 'voice', 'error', 'input', 'plan', 'note', 'unknown']) {
        assert.equal(await book.append(profile, { type, summary: 'excluded' }), null);
    }
    for (const text of [
        'C:\\Users\\Alice\\session.json', 'D:/Home/test.ini', 'file:///home/a', '/private/slot',
        'https://example.test/foo?q=42', 'token=sample', 'Access_key:1234', 'password:sample',
        'API KEY: foo', 'sk-fakecredential1234', 'system prompt: example', 'a@b.example'
    ]) {
        assert.equal(await book.append(profile, { ...observed, summary: text }), null);
        await assert.rejects(book.note(profile, { text }), expectCode('INVALID_INPUT'));
    }
    const data = await book.append(profile, { type: 'data', summary: '战斗胜场有变动',
        delta: [{ field: 'password', from: 4, to: 2 }] });
    assert.equal(data.delta, undefined);
    const ordinaryText = 'Secret passage · 采集两枚令牌后兑换 2 tokens';
    assert.equal((await book.append(profile, { ...observed, summary: ordinaryText })).summary, ordinaryText);
    assert.doesNotMatch(await fs.readFile(file, 'utf8'), /client-chosen|excluded|private|raw-|password|[A-Z]:\\/u);
});

test('schema validation, profile isolation, case differences and UI-only clear', async t => {
    const { book } = await setup(t);
    for (const id of ['..', '../outside', '/absolute', 'a\\b', 'a:b', 'constructor', 'a.'.repeat(3)]) {
        await assert.rejects(book.context(id), expectCode('INVALID_PROFILE'));
        await assert.rejects(book.clear(id), expectCode('INVALID_PROFILE'));
    }
    for (const args of [{ text: '' }, { text: 'a'.repeat(321) }, { text: 'x', id: randomUUID() },
        { text: 'x', revision: 1 }, { text: 'x', operator: 'agent' }, { text: 'x', evidence: [], path: '/foo' }]) {
        await assert.rejects(book.note(profile, args), expectCode('INVALID_INPUT'));
    }
    const active = start.steps[0];
    await assert.rejects(book.plan(profile, { goal: '多个同时进行', steps: [active, active] }), expectCode('INVALID_INPUT'));
    await assert.rejects(book.plan(profile, { goal: '未知', steps: [] }), expectCode('INVALID_INPUT'));
    await assert.rejects(book.history(profile, { limit: 31 }), expectCode('INVALID_INPUT'));
    await assert.rejects(book.history(profile, { ids: [randomUUID()], before: randomUUID() }), expectCode('INVALID_INPUT'));
    await book.append('Trial', observed);
    assert.deepEqual(await book.context(profile), blank);
    await book.note(profile, { text: '保留独立进度' });
    await book.clear('Trial');
    assert.deepEqual(await book.context('Trial'), blank);
    assert.equal((await book.context(profile)).notes[0].text, '保留独立进度');
    assert.deepEqual(await book.clear(profile), { cleared: true });
    assert.deepEqual(await book.context(profile), blank);
});

test('save and query evidence contains only explicitly projected bounded scalar facts', async t => {
    const { book, file } = await setup(t);
    const facts = {
        'inventory.herb': 3, chapter: '第三章', ready: false, extra: { blocked: true },
        password: 'private', player_id: 334455, path: '/home/user', audio: 'data:audio/wav;base64,x',
        api_key: 'hidden', detail: 'a'.repeat(150), nested: ['omitted']
    };
    for (const type of ['data', 'query']) {
        const event = await book.append(profile, {
            type, summary: '核对所选字段', facts, state: { password: 'private' }, data: { extra: 'outside' }
        });
        assert.deepEqual(event.facts, { 'inventory.herb': 3, chapter: '第三章', ready: false });
        assert.deepEqual((await book.history(profile, { ids: [event.id] })).entries, [event]);
    }
    assert(!Object.hasOwn(await book.append(profile, { ...observed, facts }), 'facts'));
    assert.doesNotMatch(await fs.readFile(file, 'utf8'), /outside|blocked|private|334455|hidden|omitted|audio/);
});

test('serializes readers and writers across clients and refuses stale plan or note revisions', async t => {
    const { home, book } = await setup(t);
    const peer = createNotebook(home);
    const plan = await book.plan(profile, start);
    const one = await book.note(profile, { text: '当前路线未验证' });
    const planWrites = await Promise.allSettled([book, peer].map((client, index) =>
        client.plan(profile, { ...start, revision: plan.revision, goal: `方案 ${index}` })));
    assert.equal(planWrites[0].value.goal, '方案 0');
    assert.equal(planWrites[1].reason.code, 'STALE_PLAN');
    const noteWrites = await Promise.allSettled([peer, book].map((client, index) =>
        client.note(profile, { id: one.id, revision: 1, text: `路线 ${index}` })));
    assert.equal(noteWrites[0].value.revision, 2);
    assert.equal(noteWrites[1].reason.code, 'STALE_NOTE');
    await assert.rejects(book.plan(profile, start), expectCode('STALE_PLAN'));
    const tasks = Array.from({ length: 24 }, (_, index) =>
        (index % 2 ? peer : book).append(profile, { ...observed, summary: `变化 ${index}` }));
    const current = await book.context(profile);
    const records = await Promise.all(tasks);
    assert.equal(current.recent.length, 8);
    assert.equal(current.recent[0].summary, '变化 23');
    assert.deepEqual((await book.history(profile, { limit: 30, kind: 'observed' })).entries, records.reverse());
    assert.equal(current.notes[0].text, '路线 0');
});

test('disabling hides history, drops pending appends and never resumes them when re-enabled', async t => {
    const { book, file } = await setup(t, { enabled: false });
    assert.equal(await book.append(profile, observed), null);
    await assert.rejects(book.note(profile, { text: '不写入' }), expectCode('NOTEBOOK_DISABLED'));
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    book.setEnabled(true);
    const prior = await book.append(profile, observed);
    const pending = book.append(profile, { ...observed, summary: '不应写入' });
    book.setEnabled(false);
    book.setEnabled(true);
    assert.equal(await pending, null);
    await book.flush();
    assert.deepEqual((await book.context(profile)).recent, [prior]);
    book.setEnabled(false);
    assert.deepEqual(await book.context(profile), blank);
    assert.deepEqual(await book.history(profile), { entries: [], nextBefore: null });
    await book.clear(profile);
    book.setEnabled(true);
    assert.deepEqual(await book.context(profile), blank);
});

test('stable cursor pages do not repeat records after new events, and live evidence survives retention', async t => {
    const { book, file } = await setup(t);
    const pinned = await book.append(profile, observed);
    const expired = await book.append(profile, { ...observed, summary: '短期记录' });
    const plain = await book.note(profile, { text: '仍需保留证据', status: 'verified', evidence: [pinned.id] });
    for (let index = 0; index < 260; index++) {
        await book.append(profile, { ...observed, summary: `材料 ${index}` });
    }
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).entries.length, 257);
    const page = await book.history(profile, { limit: 2, kind: 'observed' });
    assert.deepEqual(page.entries.map(item => item.summary), ['材料 259', '材料 258']);
    await book.append(profile, observed);
    const next = await book.history(profile, { limit: 2, kind: 'observed', before: page.nextBefore });
    assert.deepEqual(next.entries.map(item => item.summary), ['材料 257', '材料 256']);
    await assert.rejects(book.history(profile, { before: expired.id }), expectCode('CURSOR_EXPIRED'));
    assert.deepEqual((await book.history(profile, { ids: [pinned.id] })).entries, [pinned]);
    await book.note(profile, { id: plain.id, revision: 1, text: '更换假设' });
    await assert.rejects(book.history(profile, { ids: [pinned.id] }), expectCode('RECORD_MISSING'));
});

test('multilingual summaries at the byte cap drop old unpinned events without losing live evidence', async t => {
    const { book, file } = await setup(t);
    const event = {
        type: 'data', source: '样'.repeat(62), scene: '章'.repeat(99), summary: '数'.repeat(360),
        facts: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`材料${'量'.repeat(42)}${i}`, '册'.repeat(72)])),
        delta: Array.from({ length: 8 }, (_, i) => ({ field: `背包${'中'.repeat(42)}${i}`, from: i, to: i + 1 }))
    };
    const pinned = await book.append(profile, event);
    await book.note(profile, { text: '核对数量', status: 'verified', evidence: [pinned.id] });
    const doc = JSON.parse(await fs.readFile(file, 'utf8'));
    const length = Buffer.byteLength(JSON.stringify(pinned)) + 1;
    const records = Math.floor((1024 * 1024 - Buffer.byteLength(JSON.stringify(doc)) - 1) / length);
    assert(records > 5 && records < 250);
    const copies = Array.from({ length: records }, () => ({ ...pinned, id: randomUUID() }));
    doc.entries.push(...copies);
    await fs.writeFile(file, JSON.stringify(doc));
    const next = await book.append(profile, event);
    const after = JSON.parse(await fs.readFile(file, 'utf8'));
    assert((await fs.stat(file)).size <= 1024 * 1024);
    assert.equal(after.entries[0].id, pinned.id);
    assert(!after.entries.some(item => item.id === doc.entries[1].id));
    assert.equal((await book.context(profile)).recent[0].id, next.id);
});

test('capacity only retires invalidated notes and preserves all active claims', async t => {
    const { book } = await setup(t);
    const notes = await Promise.all(Array.from({ length: 24 }, (_, index) =>
        book.note(profile, { text: `猜想 ${index}` })));
    await assert.rejects(book.note(profile, { text: '超额条目' }), expectCode('NOTES_FULL'));
    await book.note(profile, { id: notes[7].id, revision: 1, text: notes[7].text, status: 'outdated' });
    const newest = await book.note(profile, { text: '新的待验证规则' });
    const context = await book.context(profile);
    assert.equal(context.notes.length, 24);
    assert.equal(context.notes[0].id, newest.id);
    assert(!context.notes.some(item => item.id === notes[7].id));
    assert(context.notes.some(item => item.id === notes[0].id));
});

test('corrupted, foreign and oversized files stay byte-for-byte intact on both writes and clear', async t => {
    const { book, file, directory } = await setup(t);
    await book.append(profile, observed);
    const valid = await fs.readFile(file, 'utf8');
    const doc = JSON.parse(valid);
    const malformed = [
        Buffer.from([0x80, 0x80]), '{', JSON.stringify({ ...doc, version: 2 }),
        JSON.stringify({ ...doc, profileId: 'someone' }), JSON.stringify({ ...doc, entries: [...doc.entries, ...doc.entries] }),
        JSON.stringify({ ...doc, entries: [{ ...doc.entries[0], state: 'secret' }] }),
        JSON.stringify({ ...doc, notes: [{ id: randomUUID(), revision: 1, updatedAt: 2, text: 'A',
            status: 'verified', evidence: [randomUUID()] }] }), ' '.repeat(1024 * 1024 + 1)
    ];
    for (const content of malformed) {
        await fs.writeFile(file, content);
        await assert.rejects(book.context(profile), expectCode('NOTEBOOK_INVALID'));
        await assert.rejects(book.append(profile, observed), expectCode('NOTEBOOK_INVALID'));
        await assert.rejects(book.clear(profile), expectCode('NOTEBOOK_INVALID'));
        assert.deepEqual(await fs.readFile(file), Buffer.from(content));
    }
    await fs.writeFile(file, valid);
    const copy = path.join(directory, 'hard-link.json');
    await fs.link(file, copy);
    await assert.rejects(book.append(profile, observed), expectCode('NOTEBOOK_INVALID'));
    await fs.unlink(copy);
    assert.equal((await book.context(profile)).recent.length, 1);
    assert.deepEqual(await fs.readdir(directory), [path.basename(file)]);
});

test('the real stdio connector supports read-only coaching with selected save evidence, revisions and a plan', async t => {
    const { home } = await setup(t);
    const target = parseProfile({ adapter: 'manual', name: '测试数据', id: profile });
    const session = new GameSession({ home, profile: target, preset: presetFor('coach') });
    const service = await startService({ home, session });
    const client = new Client({ name: 'notebook-client', version: '1.0.0' });
    async function call(name, args = {}) {
        const response = await client.callTool({ name, arguments: args });
        assert(!response.isError, JSON.stringify(response.content));
        return response.structuredContent;
    }
    try {
        await client.connect(new StdioClientTransport(service.clientConfig.mcpServers.alicevtb));
        const { tools } = await client.listTools();
        for (const name of ['game_plan', 'game_history', 'game_note']) {
            const { inputSchema } = tools.find(item => item.name === name);
            assert.equal(inputSchema.type, 'object');
            assert.equal(inputSchema.additionalProperties, false);
        }
        assert.deepEqual((await call('game_context')).notebook, blank);
        const file = path.join(home, 'synthetic.json');
        const setCount = count => fs.writeFile(file, JSON.stringify({ bag: { count }, ignored: 'not selected' }));
        await setCount(3);
        const source = await service.workspace.data.bind(profile, {
            file, label: '示例存档', format: 'json', fields: ['bag.count']
        });
        const first = await call('game_read', { id: source.id });
        assert.equal(first.data['bag.count'], 3);
        const guess = await call('game_note', { text: '数量可能会增加' });
        assert.equal(guess.status, 'hypothesis');
        await setCount(5);
        const next = await call('game_read', { id: source.id, after: first.revision });
        const rows = (await call('game_history', { kind: 'data' })).entries;
        assert.deepEqual(rows.map(item => item.id), [next.historyId, first.historyId]);
        assert.deepEqual(rows.map(item => item.dataRevision), [next.revision, first.revision]);
        assert(rows.every(item => item.sourceId === source.id));
        assert.equal((await call('game_read', { id: source.id, after: next.revision })).historyId, undefined);
        assert.deepEqual(rows.map(item => item.facts['bag.count']), [5, 3]);
        assert.deepEqual(rows[0].delta, [{ field: 'bag.count', from: 3, to: 5 }]);
        await call('game_note', {
            id: guess.id, revision: guess.revision, status: 'verified',
            text: '此次数量从 3 增加至 5', evidence: rows.map(item => item.id)
        });
        const plan = await call('game_plan', start);
        const { notebook } = await call('game_context');
        assert.equal(notebook.notes[0].status, 'verified');
        assert.deepEqual(notebook.plan, plan);
        assert.equal(plan.steps[1].status, 'todo');
        assert.doesNotMatch(JSON.stringify(notebook), /not selected|synthetic\.json/);
        const denied = await client.callTool({ name: 'game_act',
            arguments: { requestId: 'trial', action: 'open', observationId: randomUUID() } });
        assert(denied.isError);
        assert.equal(denied.structuredContent.code, 'READ_ONLY');
    } finally {
        await client.close();
        await service.close();
    }
});
