'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createDataStore, DataError } = require('../runtime/data');

async function fixture(t) {
    const base = await fs.realpath(os.tmpdir());
    const directory = await fs.mkdtemp(path.join(base, 'alice-data-'));
    t.after(async () => {
        const target = await fs.realpath(directory);
        assert.equal(path.dirname(target), base);
        assert.match(path.basename(target), /^alice-data-[A-Za-z0-9_-]+$/);
        await fs.rm(target, { recursive: true, force: true });
    });
    const home = path.join(directory, '本机设置');
    const store = createDataStore(home);
    const write = async (name, content) => {
        const file = path.join(directory, name);
        await fs.writeFile(file, content, 'utf8');
        return file;
    };
    return { directory, home, store, write };
}

function rejected(code) {
    return error => error instanceof DataError && error.code === code;
}

test('the shipped save and log examples expose only the player-selected fields', async t => {
    const { home, store } = await fixture(t);
    const file = path.resolve(__dirname, '../examples/data/progress.json');
    const bytes = await fs.readFile(file);
    const preview = await store.preview({ file });
    assert.deepEqual(preview, { format: 'json', fields: ['save.slot', 'save.checkpoint', 'save.elapsedMinutes',
        'goal.name', 'goal.requiredWood', 'inventory.wood', 'inventory.stone', 'profile.note'], truncated: false });
    assert(!JSON.stringify(preview).includes('木桥'));
    const binding = await store.bind('sample', {
        file, label: '任务进度', fields: ['goal.name', 'goal.requiredWood', 'inventory.wood']
    });
    assert.deepEqual(Object.keys(binding).sort(), ['fields', 'format', 'id', 'label']);
    assert(!JSON.stringify(binding).includes(file));
    const reopened = createDataStore(home);
    assert.deepEqual(await reopened.list('sample'), [binding]);
    assert.deepEqual(await reopened.list('other'), []);
    await assert.rejects(reopened.read('other', binding.id), rejected('SOURCE_NOT_FOUND'));
    await assert.rejects(reopened.read('sample', binding.id, { fields: ['profile.note'] }), rejected('FIELD_DENIED'));
    const first = await reopened.read('sample', binding.id);
    assert.deepEqual(first.data, { 'goal.name': '修理木桥', 'goal.requiredWood': 12, 'inventory.wood': 7 });
    assert.equal(first.data['goal.requiredWood'] - first.data['inventory.wood'], 5);
    assert.match(first.revision, /^[a-f0-9]{32}$/);
    assert(Number.isInteger(first.updatedAt));
    assert(!JSON.stringify(first).includes('东侧营地'));
    const next = await reopened.read('sample', binding.id, { after: first.revision });
    assert.equal(next.unchanged, true);
    assert(!Object.hasOwn(next, 'data'));
    const subset = await reopened.read('sample', binding.id, { fields: ['inventory.wood'], after: first.revision });
    assert.deepEqual(subset.data, { 'inventory.wood': 7 });
    assert.equal(subset.baselineAvailable, false);
    assert.equal(await reopened.unbind('other', binding.id), false);
    assert.equal(await reopened.unbind('sample', binding.id), true);
    assert.equal(await reopened.unbind('sample', binding.id), false);
    await assert.rejects(reopened.read('sample', binding.id), rejected('SOURCE_NOT_FOUND'));
    assert.deepEqual(await fs.readFile(file), bytes);
    const log = await reopened.bind('sample', { file: path.resolve(__dirname, '../examples/data/actions.jsonl'),
        label: '合成记录', fields: ['turn', 'wood'] });
    const timeline = await reopened.read('sample', log.id, { limit: 2 });
    assert.deepEqual(timeline.data, [{ turn: 2, wood: 5 }, { turn: 3, wood: 7 }]);
    assert.equal(timeline.truncated, true);
});

test('the source registry stays local, never shares unselected data and replaces prior grants', async t => {
    const { store, write } = await fixture(t);
    const file = await write('slot.sav', '{"area":"harbor","hp":40,"name":"private"}');
    const first = await store.bind('sample', { file, label: '元数据' });
    assert.equal(first.format, 'json');
    const empty = await store.read('sample', first.id);
    assert.equal(empty.data, null);
    assert(!JSON.stringify(empty).includes('harbor'));
    const second = await store.bind('sample', { file, label: '当前区域', fields: ['area'] });
    assert.notEqual(first.id, second.id);
    assert.deepEqual(await store.list('sample'), [second]);
    await assert.rejects(store.read('sample', first.id), rejected('SOURCE_NOT_FOUND'));
    assert.deepEqual((await store.read('sample', second.id)).data, { area: 'harbor' });
    assert.deepEqual((await store.read('sample', second.id, { fields: [] })).data, null);
    const third = await store.bind('another', { file, label: '血量', fields: ['hp'] });
    await store.unbind('sample', second.id);
    assert.deepEqual((await store.read('another', third.id)).data, { hp: 40 });
});

test('revisions only reflect the selected view and numeric deltas survive atomic replacement', async t => {
    const { home, store, write } = await fixture(t);
    const file = await write('test.json', '{"coins":11,"map":"营地","private":"a","quest":"step 1"}');
    const { id } = await store.bind('sample', { file, label: '资源', fields: ['coins', 'map', 'quest'] });
    const first = await store.read('sample', id);
    await write('test.json', '{"coins":11,"map":"营地","private":"b","quest":"step 1"}');
    assert.equal((await store.read('sample', id, { after: first.revision })).unchanged, true);
    const replacement = await write('next.tmp', '{"coins":17,"map":"山道","quest":{"nested":"secret"}}');
    await fs.rename(replacement, file);
    const result = await store.read('sample', id, { after: first.revision });
    assert.deepEqual(result.changes, [
        { field: 'coins', before: 11, after: 17, delta: 6 },
        { field: 'map', before: '营地', after: '山道' },
        { field: 'quest', before: 'step 1' }
    ]);
    assert.deepEqual(result.missing, ['quest']);
    assert(!JSON.stringify(result).includes('secret'));
    const restarted = await createDataStore(home).read('sample', id, { after: first.revision });
    assert.equal(restarted.baselineAvailable, false);
    assert(!Object.hasOwn(restarted, 'changes'));
});

test('UTF-8 JSON supports arrays, dotted keys and large exact identifiers, without object expansion', async t => {
    const { store, write } = await fixture(t);
    const file = await write('test.json', '\uFEFF{"units":[{"pow":5}],"id":9007199254740993,"p.q":"value",' +
        '"p":{"q":1},"p~1q":"literal","__proto__":{"hidden":1},"account":null}');
    const fields = ['units.0.pow', 'id', 'p~1q', 'p.q', 'p~01q', 'account'];
    const result = await store.preview({ file });
    assert.deepEqual(result.fields, fields);
    const { id } = await store.bind('sample', { file, label: '测试', fields });
    assert.deepEqual((await store.read('sample', id)).data, {
        'units.0.pow': 5, id: '9007199254740993', 'p~1q': 'value', 'p.q': 1, 'p~01q': 'literal', account: null
    });
    await assert.rejects(store.bind('sample', { file, label: '测试', fields: ['units'] }), rejected('UNKNOWN_FIELD'));
    await assert.rejects(store.bind('sample', { file, label: '测试', fields: ['__proto__.hidden'] }), rejected('INVALID_DATA'));
    assert.equal({}.hidden, undefined);
});

test('INI handles comments and preserves all text to the right of the first equals sign', async t => {
    const { store, write } = await fixture(t);
    const file = await write('progress.ini', '; heading\nplayer=local\n[Bag]\n# note\nValue=12\nTag=camp=first\n');
    const { id } = await store.bind('sample', { file, label: '任务进度', fields: ['Bag.Value', 'Bag.Tag'] });
    const first = await store.read('sample', id);
    assert.deepEqual(first.data, { 'Bag.Value': '12', 'Bag.Tag': 'camp=first' });
    await write('progress.ini', '[Bag]\nValue=8\nTag=camp=first\n');
    const next = await store.read('sample', id, { after: first.revision });
    assert.deepEqual(next.changes, [{ field: 'Bag.Value', before: '12', after: '8', delta: -4 }]);
    await write('progress.ini', '[Bag]\nRank=4\nRank=7\n');
    await assert.rejects(store.read('sample', id), rejected('INVALID_DATA'));
});

test('CSV/TSV enforce headers, parse multiline quoted values, and never leak hidden columns', async t => {
    const { store, write } = await fixture(t);
    const file = await write('timeline.csv', '回合,物品,private\r\n1,"药,包",secret1\r\n' +
        '2,"一行\r\n和""二行""",secret2\r\n3,,secret3');
    const { id } = await store.bind('sample', { file, label: '回合', fields: ['回合', '物品'] });
    const result = await store.read('sample', id);
    assert.deepEqual(result.data, [
        { 回合: '1', 物品: '药,包' }, { 回合: '2', 物品: '一行\r\n和"二行"' }, { 回合: '3', 物品: '' }
    ]);
    assert(!JSON.stringify(result).includes('secret'));
    await write('timeline.csv', '回合,物品\n5,"未闭合\n');
    await assert.rejects(store.read('sample', id), rejected('INVALID_DATA'));
    for (const text of ['a,a\n1,2\n', 'a,b\n1\n', 'a,,b\n1,2,3\n', 'a,b\n"q"test,2\n']) {
        await write('timeline.csv', text);
        await assert.rejects(store.read('sample', id), rejected('INVALID_DATA'));
    }
    const tsv = await write('moves.tsv', '名称\t数量\n绳子\t4\n木板\t15\n');
    const second = await store.bind('sample', { file: tsv, label: '另一张表', fields: ['数量'] });
    assert.deepEqual((await store.read('sample', second.id, { limit: 1 })).data, [{ 数量: '15' }]);
});

test('JSONL and plain logs support bounded tail reads, incomplete final records and no raw lines by default', async t => {
    const { store, write } = await fixture(t);
    const file = await write('story.ndjson', Array.from({ length: 60 }, (_, turn) =>
        JSON.stringify({ turn, player: { hp: 65 - turn } })).join('\n') + '\n{"turn":');
    const { id } = await store.bind('sample', { file, label: '回合', fields: ['turn', 'player.hp'] });
    const first = await store.read('sample', id, { limit: 2 });
    assert.deepEqual(first.data, [{ turn: 58, 'player.hp': 7 }, { turn: 59, 'player.hp': 6 }]);
    assert.equal(first.truncated, true);
    await fs.appendFile(file, '60,"player":{"hp":4}}\n');
    const second = await store.read('sample', id, { after: first.revision, limit: 2 });
    assert.deepEqual(second.changes, [
        { field: 'turn', before: 59, after: 60, delta: 1 },
        { field: 'player.hp', before: 6, after: 4, delta: -2 }
    ]);
    const log = await write('notes.log', '路标\n'.repeat(700000) + '末行\n');
    const metadataOnly = await store.bind('sample', { file: log, label: '日志' });
    assert.equal((await store.read('sample', metadataOnly.id)).data, null);
    const authorized = await store.bind('sample', { file: log, label: '日志', fields: ['line'] });
    const last = await store.read('sample', authorized.id, { limit: 1 });
    assert.deepEqual(last.data, [{ line: '末行' }]);
    assert.equal(last.truncated, true);
});

test('bounded projection truncates long rows, oversized saves and malformed files fail without excerpts', async t => {
    const { store, write } = await fixture(t);
    const fields = Array.from({ length: 32 }, (_, n) => `field${n}`);
    const row = JSON.stringify(Object.fromEntries(fields.map(name => [name, '测试'.repeat(260)])));
    const file = await write('wide.jsonl', `${row}\n${row}\n${row}`);
    const { id } = await store.bind('sample', { file, label: '轨迹', fields });
    const result = await store.read('sample', id);
    assert(result.truncated);
    assert(Buffer.byteLength(JSON.stringify(result.data)) <= 24 * 1024);
    assert(result.data.at(-1).field0.endsWith('…'));
    await assert.rejects(store.bind('sample', { file, label: '轨迹', fields: [...fields, 'tooMany'] }), rejected('INVALID_DATA'));
    const big = await write('oversized.json', Buffer.alloc(4 * 1024 * 1024 + 1));
    await assert.rejects(store.preview({ file: big }), rejected('DATA_TOO_LARGE'));
    for (const content of ['{"private":"secret",zzz}', '\0\0bad\x1fab', Buffer.from([255, 254, 99, 82])]) {
        const bad = await write('sensitive.json', content);
        await assert.rejects(store.preview({ file: bad }), error => rejected('INVALID_DATA')(error) &&
            !error.message.includes('secret') && !error.message.includes('sensitive.json'));
    }
    await fs.unlink(file);
    await assert.rejects(store.read('sample', id), error => rejected('DATA_UNAVAILABLE')(error) && !error.message.includes(file));
});

test('an absent field in the latest row never revives a previous quest or hidden value', async t => {
    const { store, write } = await fixture(t);
    const file = await write('quests.jsonl', '{"quest":"修桥"}\n');
    const { id } = await store.bind('sample', { file, label: '进度', fields: ['quest'] });
    const first = await store.read('sample', id);
    await fs.appendFile(file, '{"unselected":"已完成"}\n');
    const view = await store.read('sample', id, { after: first.revision });
    assert.deepEqual(view.data, [{ quest: '修桥' }, {}]);
    assert.deepEqual(view.missing, ['quest']);
    assert.deepEqual(view.changes, [{ field: 'quest', before: '修桥' }]);
    assert(!JSON.stringify(view).includes('已完成'));
    await write('quests.jsonl', '{"quest":3}\nbroken\nbroken');
    await assert.rejects(store.read('sample', id), rejected('INVALID_DATA'));
});

test('path, profile and ID injection, private config, bad options and cancellation cannot widen access', async t => {
    const { home, store, directory, write } = await fixture(t);
    const file = await write('s1.json', '{"p":1}');
    const binding = await store.bind('sample', { file, label: '一号槽', fields: ['p'] });
    await fs.writeFile(path.join(home, 'runtime.json'), '{"token":"secret"}');
    await assert.rejects(store.preview({ file: path.join(home, 'runtime.json') }), rejected('PRIVATE_SOURCE'));
    for (const bad of ['../../other', 'C:\\other.json', 'file:///tmp/target', '../', '']) {
        await assert.rejects(store.read('sample', bad), rejected('INVALID_DATA'));
        await assert.rejects(store.list(bad), rejected('INVALID_DATA'));
    }
    await assert.rejects(store.read('sample', randomUUID()), rejected('SOURCE_NOT_FOUND'));
    for (const opt of [{ file }, { query: 'all' }, { fields: ['p', 'p'] }, { limit: 0 }, { limit: 31 }, { after: 'oops' }]) {
        await assert.rejects(store.read('sample', binding.id, opt), rejected('INVALID_DATA'));
    }
    await assert.rejects(store.preview({ file: directory }), rejected('INVALID_DATA'));
    await assert.rejects(store.preview({ file: 'C:relative.json' }), rejected('INVALID_DATA'));
    await assert.rejects(store.read('sample', binding.id, { signal: AbortSignal.abort() }), rejected('INTERRUPTED'));
    const link = path.join(directory, 'replaced.json');
    try { await fs.symlink(file, link, 'file'); }
    catch (error) {
        if (error.code === 'EPERM') {
            t.diagnostic('Windows policy prevents creating file symlinks. Directory junction tested separately.');
            return;
        }
        throw error;
    }
    await assert.rejects(store.preview({ file: link }), rejected('INVALID_DATA'));
});

test('changing the directory into a junction invalidates the binding even under the same filename', async t => {
    const { directory, store, write } = await fixture(t);
    const slot = path.join(directory, 'slot');
    const other = path.join(directory, 'other');
    await fs.mkdir(slot);
    await fs.mkdir(other);
    const file = await write('slot/one.json', '{"coins":10}');
    await write('other/one.json', '{"coins":99}');
    const binding = await store.bind('sample', { file, label: '存档', fields: ['coins'] });
    await fs.rename(slot, path.join(directory, 'moved'));
    await fs.symlink(other, slot, 'junction');
    await assert.rejects(store.read('sample', binding.id), rejected('INVALID_DATA'));
});

test('concurrent registration is serialized, disabled fields stay inaccessible after a policy change', async t => {
    const { store, write } = await fixture(t);
    const files = await Promise.all(Array.from({ length: 6 }, (_, n) => write(`${n}.json`, '{"ok":true}')));
    const bound = await Promise.all(files.map((file, index) => store.bind('sample', {
        file, label: `槽位 ${index}`, fields: ['ok']
    })));
    assert.equal((await store.list('sample')).length, 6);
    const revocation = store.unbind('sample', bound[3].id);
    const read = store.read('sample', bound[3].id);
    assert.equal(await revocation, true);
    await assert.rejects(read, rejected('SOURCE_NOT_FOUND'));
    assert.equal((await store.list('sample')).length, 5);
});

test('invalid replacement fields leave the earlier grant untouched and invalid registry files are never overwritten', async t => {
    const { store, home, write } = await fixture(t);
    const file = await write('profile.json', '{"stats":{"hp":8},"private":"not authorized"}');
    const input = { file, label: '进度', fields: ['stats.hp'] };
    const binding = await store.bind('sample', input);
    await assert.rejects(store.bind('sample', { ...input, fields: ['stats'] }), rejected('UNKNOWN_FIELD'));
    assert.deepEqual(await store.list('sample'), [binding]);
    const registry = path.join(home, 'data-sources.json');
    const damaged = '{"private":"do not expose",invalid}';
    await fs.writeFile(registry, damaged);
    await assert.rejects(store.list('sample'), error => rejected('DATA_UNAVAILABLE')(error) && !error.message.includes('do not expose'));
    await assert.rejects(store.bind('sample', input), rejected('DATA_UNAVAILABLE'));
    assert.equal(await fs.readFile(registry, 'utf8'), damaged);
});
