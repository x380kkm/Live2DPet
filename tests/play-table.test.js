'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { calculate, Fault } = require('../runtime/play/formula');
const { Readings } = require('../runtime/play/readings');
const { boardPanel, createBoard } = require('../runtime/play/board');
const { createEditor, editorPanel } = require('../runtime/play/editor');
const { createPanels } = require('../runtime/panels');
const { fakeWindow, fakeStage, fakeClock, ready } = require('./fixtures/play');

const grid = [['图书馆', 25, 16.3, 0.09], ['小屋', 5, 8, 0.09], ['科学', 30, '', undefined]];
const sheet = {
    size: () => 4,
    cell(table, column, row) { if (table && table !== '计划') throw new Fault('#REF!'); return grid[row - 2]?.[column]; },
    extra: { SCREEN(name) { if (name === '木材') return 16.3; throw new Fault('#N/A'); } }
};
const value = formula => {
    const result = calculate(formula, sheet);
    return result instanceof Fault ? result.code : typeof result === 'number' ? Math.round(result * 1e4) / 1e4 : result;
};

test('formulas follow the habits of a spreadsheet, including its mistakes', () => {
    for (const [formula, expected] of [
        ['1+2*3', 7], ['-2^2', 4], ['50%*10', 5], ['(B2-C2)/D2', 96.6667], ['SUM(B2:B9)', 60], ['AVERAGE(D2:D4)', 0.09], ['ROUND(1.005,2)', 1.01],
        ['IF(C2>=B2,"够了",ROUNDUP((B2-C2)/D2,0))', 97], ['IF（C3>=B3，"够了"，"等"）', '够了'], ['A2&": "&ROUND(100*C2/B2,0)&"%"', '图书馆: 65%'],
        ['INDEX(A2:A4,MATCH(MIN(B2:B4),B2:B4,0))', '小屋'], ['RANK(B2,B2:B4,1)', 2], ['计划!B2+1', 26], ['SCREEN("木材")*2', 32.6], ['OR(1>2,C3>=B3)', true],
        ['1/0', '#DIV/0!'], ['IFERROR(1/0,"没有")', '没有'], ['A2+1', '#VALUE!'], ['别的!B2', '#REF!'], ['FOO(1)', '#NAME?'], ['1+', '#ERROR!'], ['SCREEN("铁")', '#N/A'], ['constructor(1)', '#NAME?']
    ]) assert.equal(value(formula), expected, formula);
});

test('numbers are read next to the right name, in one text or in a row of texts', () => {
    let now = 0;
    const readings = new Readings(() => now);
    readings.follow(['猫薄荷', '金币', '木材']);
    const box = (x, y = 0.1) => ({ x, y, w: 0.05, h: 0.02 });
    for (const amount of [10, 14, 18, 5, 9, 13]) {
        readings.take([{ text: '猫薄荷田 (8)' }, { text: `猫薄荷 ${amount} /5000 +0.75/秒` }, { text: '木材 1.2K /5K' },
            { text: '金币', box: box(0.1) }, { text: '3,450', box: box(0.2) }, { text: '99', box: box(0.2, 0.5) }]);
        now += 4000;
    }
    assert.deepEqual([1, 2, 3].map(index => readings.value('猫薄荷', index)), [13, 5000, 0.75]);
    assert.equal(readings.rate('猫薄荷'), 1, 'spending 13 at once does not distort the rate');
    assert.deepEqual([readings.value('木材'), readings.value('金币'), readings.value('没有'), readings.rate('没有')], [1200, 3450, undefined, undefined]);
    readings.take([{ text: '科技' }]);
    assert.equal(readings.value('猫薄荷'), 13, 'the last value counts while another page is open');
    // Large numbers as Chinese, English and Japanese games write them.
    readings.follow(['人口', 'Gold', 'Wood', 'コイン', '予算']);
    readings.take([{ text: '人口 1.2亿' }, { text: 'Gold 1.5B' }, { text: 'Wood 5 goblins' }, { text: 'コイン 3億' }, { text: '予算 2兆' }, { text: '材料 3 B级' }, { text: 'スコア 85 Bランク' }]);
    assert.deepEqual(['人口', 'Gold', 'Wood', 'コイン', '予算'].map(name => readings.value(name)), [1.2e8, 1.5e9, 5, 3e8, 2e12]);
    assert.deepEqual([readings.value('材料'), readings.value('スコア')], [3, 85], 'B is a grade as well');
});

const plan = { name: '计划', columns: ['目标', '需要', '现有', '还差'], rows: [['图书馆', 25, '=SCREEN("木材")', '=B2-C2']], note: '先图书馆' };
const wooden = () => fakeWindow({ texts: ['木材 10/200', '采集'] });
const watched = { pid: 42, scripts: true };
async function until(condition, label) {
    for (const end = performance.now() + 5000; performance.now() < end; await delay(5)) if (condition()) return;
    assert.fail(`timed out: ${label}`);
}
const lively = { pollMs: 4, settleMs: 1, graceMs: 40, launchMs: 400, watchMs: 15 };

test('a plan shows what the window says, keeps itself current and reaches the stage', async t => {
    const stage = fakeStage();
    const boards = [];
    stage.presentation.board = board => boards.push(board);
    const { play, window } = await ready(t, { window: wooden(), stage, grant: watched, pace: lively });
    const { table, tables } = await play.table(plan);
    assert.deepEqual([table.rows, tables], [{ 2: ['图书馆', 25, 10, 15] }, ['计划']]);
    window.texts = ['木材 20/200', '采集'];
    await until(() => boards.at(-1).rows[2][2] === 20, 'the board follows the window');
    assert.deepEqual(boards.at(-1).rows, { 2: ['图书馆', 25, 20, 5] });
    const changed = await play.table({ name: '计划', set: { B2: 30, A1: '目标建筑' }, append: [['小屋', 5, null, '=IF(C2>B3,"够了","不够")']], focus: 3 });
    assert.deepEqual([changed.table.columns[0], changed.table.rows, changed.table.focus],
        ['目标建筑', { 2: ['图书馆', 30, 20, 10], 3: ['小屋', 5, '', '够了'] }, 3]);
    // As texts, formulas keep pointing at the same places when a row above them goes.
    assert.deepEqual((await play.table({ name: '计划', remove: [2] })).table.rows, { 2: ['小屋', 5, '', '不够'] });
    await play.table({ name: '计划', drop: true });
    assert.equal(boards.at(-1), null);
    for (const [input, code] of [[{ name: '没有' }, 'NO_TABLE'], [{ name: '没有', set: { A2: 1 } }, 'NO_TABLE']]) await assert.rejects(play.table(input), { code });
});

test('a name without a number does not borrow the one of the next button', () => {
    const readings = new Readings(() => 0);
    for (const [texts, value] of [[['小屋', '图书馆 (1)'], undefined], [['小屋', '12', '图书馆 (1)'], 12], [['金币', 'x12'], 12], [['战士', 'Lv. 5'], 5], [['木材', '+3.2/秒'], 3.2], [['法师', 'Lv.5'], 5], [['Price', '$ .25'], 0.25]]) {
        readings.clear();
        readings.take(texts.map((text, index) => ({ text, box: { x: index * 0.2, y: 0.5, w: 0.1, h: 0.03 } })));
        assert.equal(readings.value(texts[0]), value, texts.join(' '));
    }
});

test('records keep the numbers of their time', async t => {
    const clock = fakeClock();
    const { play, window } = await ready(t, { window: wooden(), clock, grant: watched, pace: { ...lively, watchMs: 10 } });
    await play.table(plan);
    const first = await play.table({ name: '记录', columns: ['秒', '木材'], record: ['=TIME()', '=SCREEN("木材")'], every: 30 });
    assert.deepEqual([first.table.rows, play.tables.board], [{ 2: [0, 10] }, '计划']);
    window.texts = ['木材 44/200'];
    clock.skip(31_000);
    await until(() => play.tables.read('记录').rows[3], 'the second record');
    assert.deepEqual((await play.table({ name: '记录' })).table.rows, { 2: [0, 10], 3: [31, 44] });
});

test('a condition wakes the AI for chances and dangers, and its mistakes are told at once', async t => {
    const { play, window } = await ready(t, { window: wooden(), grant: watched, pace: lively });
    await play.table(plan);
    const waiting = play.look({ wait: 20, until: 'OR(SCREEN("木材")>=25, SCREEN("木材")<5)' });
    await delay(60);
    assert.equal(play.status().ai, 'listening');
    window.texts = ['木材 26/200'];
    const seen = await waiting;
    assert.deepEqual([seen.met, seen.idle, seen.board.rows[2][2]], [true, undefined, 26]);
    assert.equal((await play.look({ wait: 20, until: '计划!C2>=25' })).met, true);
    assert.match((await play.look({ wait: 20, until: 'WOOD>25' })).note, /until 写错了/);
    const missing = await play.look({ wait: 0.05, until: 'SCREEN("铁")>1' });
    assert.equal(missing.idle, true);
    assert.match(missing.note, /还没有 until 里的名字/);
    const cut = play.look({ wait: 20, until: 'SCREEN("木材")>1000' });
    await delay(30);
    play.tell({ text: '在吗' });
    assert.equal((await cut).heard[0].text, '在吗');
});

test('a program works from the plan and stops at a danger, and starts again by its name', async t => {
    const window = Object.assign(fakeWindow({ texts: ['木材 0/50', '采集'], onInput: (_, state) => { state.texts = [`木材 ${state.inputs.length}/50`, '采集']; } }), { moved: true });
    const { play } = await ready(t, { window, grant: watched, pace: lively });
    await play.table({ name: '计划', columns: ['目标', '需要'], rows: [['图书馆', 4]] });
    const code = `for (;;) {
        if (await calc('SCREEN("木材")>=计划!B2')) { await table({ name: '计划', set: { A2: '完成' } }); return await calc('SCREEN("木材")'); }
        await act({ do: 'click', target: { text: '采集' } });
    }`;
    const finish = async input => {
        const { script } = await play.script({ v: 2, seconds: 30, ...input });
        return script.state === 'running' ? (await play.look({ wait: 20 })).script : script;
    };
    assert.deepEqual([(await finish({ name: '攒木材', code })).value, (await play.table({ name: '计划' })).table.rows], ['4', { 2: ['完成', 4] }]);
    await play.table({ name: '计划', set: { B2: 7 } });
    assert.equal((await finish({ name: '攒木材' })).value, '7', 'the same program follows the changed plan');
    assert.equal((await finish({ name: '没用过' })).reason, 'unknown_name');
    assert.equal((await finish({ name: '等', code: 'return [await until(\'SCREEN("木材")>=7\', 5), await until(\'SCREEN("木材")>=99\', 0.05), await calc("1/0")].join()' })).value, 'true,false,');
    assert.match((await finish({ name: '错', code: 'await table({ name: "计划", set: { Z9: 1 } })' })).error, /表格写错了/);
});

test('tables are ordinary files and are there again in the next session', async t => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-tables-'));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const options = { grant: watched, pace: lively, folder: title => path.join(folder, title) };
    const first = await ready(t, { window: wooden(), ...options });
    await first.play.table(plan);
    await first.play.table({ name: '教训', columns: ['当时', '以后'], rows: [['口粮全换了木头', '先留 "过冬" 的, 再换']], show: false });
    await first.play.close();
    assert.deepEqual((await fs.readdir(path.join(folder, '测试窗口'))).sort(), ['tables.json', '教训.csv', '计划.csv'].sort());
    assert.equal(await fs.readFile(path.join(folder, '测试窗口', '教训.csv'), 'utf8'), '\uFEFF当时,以后\r\n口粮全换了木头,"先留 ""过冬"" 的, 再换"\r\n');
    const second = await ready(t, { window: Object.assign(wooden(), { texts: ['木材 12/200'] }), ...options });
    const { table, tables } = await second.play.table({ name: '计划' });
    assert.deepEqual([tables, table.rows, table.note], [['计划', '教训'], { 2: ['图书馆', 25, 12, 13] }, '先图书馆']);
});

test('a web page keeps its tables although its title counts the days', async t => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-tables-'));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    for (const day of [1, 2]) {
        const hands = { listWindows: async () => [{ pid: 42, title: `猫国 - 第 ${day} 天`, site: 'example.com/web', width: 800, height: 600 }], createHands: async () => wooden().hands };
        const { play } = await ready(t, { grant: watched, hands, folder: game => path.join(folder, game.replace('/', ' ')) });
        if (day === 1) await play.table({ name: '教训', columns: ['以后'], rows: [['先算口粮']] });
        assert.deepEqual((await play.table({ name: '教训' })).table.rows, { 2: ['先算口粮'] });
        await play.close();
    }
    assert.deepEqual(await fs.readdir(folder), ['example.com web']);
});

test('the board escapes texts, marks what changed and stays closed once the user closed it', () => {
    const board = rows => ({ name: '计划', columns: ['目标', '进度'], rows, note: '<b>小心</b>' });
    const { html } = boardPanel(board({ 2: ['<img src=x>', '52%'], 3: ['小屋', '#N/A'] }), board({ 2: ['<img src=x>', '40%'], 3: ['小屋', '#N/A'] }));
    assert(!/<img|<b>/.test(html));
    assert.match(html, /<td class="n p50 new">52%<\/td>/);
    assert.match(html, /<td class="off">…<\/td>/);
    const open = new Map();
    const calls = [];
    const show = createBoard({ list: () => [...open.keys()].map(id => ({ id })), perform({ op, id }) { calls.push(op); if (op === 'set') open.set(id, true); else open.delete(id); } });
    show(board({ 2: ['a', '1%'] }));
    show(board({ 2: ['a', '2%'] }));
    open.clear();
    show(board({ 2: ['a', '3%'] }));
    assert.deepEqual(calls, ['set', 'set']);
    show({ ...board({ 2: ['b', '1%'] }), name: '新计划' });
    show(null);
    assert.deepEqual(calls, ['set', 'set', 'set', 'remove']);
});

test('viewers of a show see the program that is running, where it broke and what it said', () => {
    const code = ['// 数一数 <b>', "const url = 'http://a'; // 不是注释的双斜杠", ...Array.from({ length: 40 }, (_, k) => `    log(${k});`)].join('\n');
    const view = { id: 'a', live: true, name: '数一数', code, state: 'running', log: ['1 < 2'] };
    const { html, title } = editorPanel(view);
    assert.equal(title, '数一数 · 运行中');
    assert.match(html, /<em>\/\/ 数一数 &lt;b&gt;<\/em>/);
    assert.match(html, /const url = 'http:\/\/a'; <em>/);
    assert.match(html, /还有 20 行/);
    assert.match(html, /1 &lt; 2/);
    // The line that broke is always among those shown.
    assert.match(editorPanel({ ...view, state: 'failed', error: '第 30 行: 没有草了', line: 30 }).html, /<div class="bad"><small>30<\/small>/);
    const session = Object.assign(new (require('node:events'))(), { record() {}, sequence: 0 }), panels = createPanels(session), show = createEditor(panels);
    show({ ...view, live: false });
    assert.equal(panels.list().length, 0, 'nobody watches');
    show(view);
    show({ ...view, state: 'done', value: '3' });
    assert.deepEqual(panels.list().map(({ id, title, ttlMs }) => [id, title, ttlMs > 0]), [['code', '数一数 · 跑完了', true]]);
    panels.dismiss('code', panels.list()[0].revision);
    show({ ...view, state: 'running' });
    assert.equal(panels.list().length, 0, 'closed by the viewer');
    show({ ...view, id: 'b' });
    assert.equal(panels.list().length, 1);
    panels.close();
});
