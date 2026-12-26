'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const sharp = require('sharp');
const { createPlay } = require('../runtime/play');
const { renderPicture } = require('../runtime/play/picture');
const { explain } = require('../runtime/play/steps');

const { box, problem, fakeClock, tick, fakeWindow, fakeStage, quick, listed, ready } = require('./fixtures/play');

const lines = { before: '先领掉', hit: '拿到了', miss: '没反应' };
const click = (extra = {}) => ({ target: { n: 1 }, do: 'click', ...extra });
const claim = (extra = {}) => click({ expect: { appear: '已领取', within: 60 }, say: lines, ...extra });
const claimed = (_, state) => { state.texts = ['已领取']; };

test('a step looks, finds its target, speaks, acts and only then reports what it saw', async t => {
    const window = fakeWindow({ onInput: claimed });
    const { play, stage, seen } = await ready(t, { window });
    assert.deepEqual([seen.v, seen.grant.mode, seen.window, seen.frame], [2, 'play', { title: '测试窗口', width: 800, height: 600 }, 'f1']);
    assert.deepEqual(seen.items, [{ n: 1, text: '领取', at: [0.25, 0.325] }]);
    let aim;
    window.place = target => { aim = target; };
    const order = [];
    window.during.perform = () => { order.push(...stage.spoken()); };
    const reply = await play.act({ v: 2, frame: 'f1', steps: [claim({ thought: '先拿奖励' })] });
    assert.deepEqual(reply, { v: 2, heard: [], results: [{ step: 1, do: 'click', result: 'hit' }],
        frame: 'f3', items: [{ n: 1, text: '已领取', at: [0.25, 0.325] }] });
    assert.deepEqual(aim, { frame: 'f1', n: 1 });
    assert.deepEqual(window.calls, ['view', 'changed', 'locate', 'perform', 'find 已领取', 'view']);
    assert.deepEqual(window.inputs, [{ do: 'click', at: { x: 0.25, y: 0.325 } }]);
    assert.deepEqual(order, ['thought: 先拿奖励', 'before: 先领掉']);
    assert.deepEqual(stage.spoken(), [...order, 'hit: 拿到了']);
    const [[, prepared]] = stage.events.filter(([name]) => name === 'prepare');
    assert.deepEqual(prepared.map(({ cue }) => cue.text), ['先领掉', '拿到了', '没反应']);
    const [[, dropped]] = stage.events.filter(([name]) => name === 'discard');
    assert.deepEqual(dropped, [prepared[2].id]);
});

test('every kind of input reaches the hands in window coordinates, and a wait sends nothing', async t => {
    const { play, window } = await ready(t, { window: fakeWindow({ texts: ['领取', '背包'] }) });
    window.moved = true;
    const reply = await play.act({ v: 2, frame: 'f1', steps: [
        { do: 'double', target: { text: '背包' } }, { do: 'swipe', target: { box }, to: { x: 0.5, y: 0.1 } },
        { do: 'key', key: 'Enter' }, { do: 'type', text: '你好' }, { do: 'wait', expect: { appear: '背包', within: 20 } }
    ] });
    assert.deepEqual(reply.results.map(item => item.result), ['changed', 'changed', 'changed', 'changed', 'hit']);
    const at = { x: 0.25, y: 0.325 };
    assert.deepEqual(window.inputs, [{ do: 'double', at }, { do: 'swipe', at, to: { x: 0.5, y: 0.1 }, ms: 300 },
        { do: 'key', key: 'Enter' }, { do: 'type', text: '你好' }]);
    assert.deepEqual(window.region, { x: 0, y: 0, w: 1, h: 1 });
});

test('100 changes of mind at random moments leave no input of the old plan behind', async t => {
    const window = fakeWindow({ onInput: (_, state) => { state.texts = [...state.texts, '已领取']; } });
    const { play } = await ready(t, { window });
    const phases = new Map();
    let caught = 0;
    for (let round = 0; round < 100; round++) {
        window.texts = ['领取'];
        const { v, frame } = await play.look();
        const acting = play.act({ v, frame, steps: Array.from({ length: 5 }, () => claim()) });
        // Counting calls instead of time hits every phase, however busy the computer is.
        const goal = window.calls.length + 1 + Math.floor(Math.random() * 22);
        let ended = false;
        void acting.then(() => { ended = true; });
        while (window.calls.length < goal && !ended) await tick();
        const phase = window.calls.at(-1);
        const { busy } = play.status();
        const released = window.released;
        const performed = window.calls.filter(name => name === 'perform').length;
        const sent = window.inputs.length;
        const { v: next } = play.tell({ text: `第 ${round} 次改口` });
        if (busy) {
            caught++;
            phases.set(phase, (phases.get(phase) ?? 0) + 1);
            assert.equal(window.released, released + 1, 'the keys are released in the same tick');
        }
        const reply = await acting;
        for (let i = 0; i < 4; i++) await tick();
        assert.equal(window.calls.filter(name => name === 'perform').length, performed);
        assert.equal(window.inputs.length, sent);
        assert.equal(reply.v, next);
        assert.equal(reply.heard.at(-1).text, `第 ${round} 次改口`);
        if (busy) assert.equal(reply.outdated, true);
        // The plan that was made before the user spoke stays dead.
        const stale = await play.act({ v, frame, steps: [click()] });
        assert.deepEqual([stale.outdated, stale.results], [true, []]);
        assert.equal(window.inputs.length, sent);
        play.say({ v: next, text: '好' });
    }
    assert(caught >= 80, `only ${caught} rounds interrupted a running plan`);
    assert(phases.size >= 4, `interruptions only hit ${[...phases.keys()]}`);
});

test('an interruption during any phase of a step voids that step and the rest', async t => {
    for (const [phase, first] of [
        ['view', { result: 'not_sent', reason: 'outdated' }], ['locate', { result: 'not_sent', reason: 'outdated' }],
        ['changed', { result: 'not_sent', reason: 'outdated' }], ['perform', { result: 'not_sent', reason: 'outdated' }],
        ['find 已领取', { result: 'unknown', sent: true }]
    ]) {
        const { play, window, stage } = await ready(t);
        const steps = [phase === 'changed' ? click({ expect: { change: true }, say: lines }) : claim(), claim()];
        window.during[phase] = () => {
            window.during = {};
            play.tell({ text: '等等' });
            assert.equal(window.released, 1);
        };
        const reply = await play.act({ v: 2, frame: 'f1', steps });
        assert.deepEqual(reply.results, [{ step: 1, do: 'click', ...first }], phase);
        assert.equal(reply.outdated, true);
        assert.equal(window.inputs.length, phase === 'find 已领取' ? 1 : 0, phase);
        assert(stage.spoken().every(line => line.startsWith('before')), phase);
        assert.equal(reply.frame, `f${window.frames}`, 'the reply carries the latest picture');
    }
});

test('even a change of mind while the opening line is handed over stops the input', async t => {
    let play;
    const stage = fakeStage({ perform: ({ kind }) => { if (kind === 'before') play.tell({ text: '别点' }); } });
    const setup = await ready(t, { stage });
    play = setup.play;
    const { results } = await play.act({ v: 2, frame: 'f1', steps: [claim()] });
    assert.deepEqual(results, [{ step: 1, do: 'click', result: 'not_sent', reason: 'outdated' }]);
    assert(!setup.window.calls.includes('perform'));
});

test('stop releases the keys and silences the character at once, and only the user can end it', async t => {
    const { play, window, stage } = await ready(t);
    const holding = Promise.withResolvers();
    window.during.perform = async signal => {
        holding.resolve();
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    };
    const acting = play.act({ v: 2, frame: 'f1', steps: [claim(), claim()] });
    await holding.promise;
    const stopping = play.stop();
    assert.equal(window.released, 1);
    assert.equal(stage.events.at(-1)[0], 'stop');
    assert.deepEqual(await stopping, { v: 3, stopped: true });
    const reply = await acting;
    assert.deepEqual([reply.v, reply.stopped, reply.outdated], [3, true, true]);
    assert.deepEqual(reply.results, [{ step: 1, do: 'click', result: 'not_sent', reason: 'outdated' }]);
    assert.equal(window.inputs.length, 0);
    window.during = {};
    const next = await play.look();
    assert.deepEqual([next.stopped, next.grant.mode], [true, 'play']);
    const step = click({ expect: { gone: '领取', within: 10 } });
    for (let i = 0; i < 3; i++) {
        const refused = await play.act({ v: 3, frame: next.frame, steps: [step] });
        assert.deepEqual(refused.results, [{ step: 1, do: 'click', result: 'not_sent', reason: 'stopped' }]);
        assert.equal(refused.stopped, true);
    }
    assert.equal(window.inputs.length, 0);
    const { v } = play.tell({ text: '继续' });
    const resumed = await play.act({ v, frame: next.frame, steps: [step] });
    assert.equal(resumed.stopped, undefined);
    assert.equal(window.inputs.length, 1);
});

test('in an animated window a button without any reaction is reported as such', async t => {
    const { play, window } = await ready(t);
    window.hands.changed = async region => region.w === 1;
    const { results } = await play.act({ v: 2, frame: 'f1', steps: [claim()] });
    assert.equal(results[0].result, 'none');
    // It may still have worked elsewhere, so the AI must not simply click again.
    assert.match(results[0].note, /可能已经生效/);
});

test('an unexpected reaction elsewhere in the window is reported with its new texts', async t => {
    const window = fakeWindow({ onInput: (_, state) => { state.texts = ['领取', '材料 3/3']; } });
    const { play } = await ready(t, { window });
    const { results } = await play.act({ v: 2, frame: 'f1', steps: [claim()] });
    assert.deepEqual(results, [{ step: 1, do: 'click', result: 'changed', appeared: ['材料 3/3'] }]);
});

test('resting on a target lists its hint first and ticking counters last', async t => {
    const window = fakeWindow({ texts: ['小屋', '木材 1.5/200'], onInput: (_, state) => { state.texts = ['小屋', '木材 1.7/200', '木材 1.7/5']; } });
    const { play } = await ready(t, { window });
    const { results } = await play.act({ v: 2, frame: 'f1', steps: [{ do: 'hover', target: { n: 1 } }] });
    assert.deepEqual(window.inputs, [{ do: 'hover', at: { x: 0.25, y: 0.325 } }]);
    // Only the numbers differ, which proves nothing about a hint.
    assert.deepEqual(results, [{ step: 1, do: 'hover', result: 'none', appeared: ['木材 1.7/200', '木材 1.7/5'] }]);
    window.texts = ['小屋', '木材 1.9/200'];
    window.hands.perform = async () => { window.texts = ['木材 2.1/200', '给猫猫住的地方', '小屋']; };
    const again = await play.act({ v: 2, frame: 'f1', steps: [{ do: 'hover', target: { n: 1 } }] });
    assert.deepEqual(again.results, [{ step: 1, do: 'hover', result: 'changed', appeared: ['给猫猫住的地方', '木材 2.1/200'] }]);
});

test('repeated clicks follow the target, count what went out and end at once when the user speaks', async t => {
    const window = fakeWindow({ onInput: (_, state) => { state.texts = ['领取', `份数 ${state.inputs.length}`]; } });
    const { play } = await ready(t, { window });
    const step = { do: 'click', target: { n: 1 }, times: 25, expect: { appear: '份数 25', within: 60 } };
    const { results } = await play.act({ v: 2, frame: 'f1', steps: [step] });
    assert.deepEqual(results, [{ step: 1, do: 'click', result: 'hit', clicks: 25 }]);
    assert.equal(window.inputs.length, 25);
    assert.equal(window.calls.filter(name => name === 'locate').length, 3);

    window.during.perform = () => { if (window.inputs.length === 32) play.tell({ text: '够了' }); };
    const cut = await play.act({ v: 2, frame: 'f1', steps: [step, claim()] });
    assert.deepEqual([cut.outdated, cut.results.length, cut.results[0].result, cut.results[0].clicks], [true, 1, 'unknown', 7]);
    assert.equal(window.inputs.length, 32);

    // The button is gone after some clicks. Nothing else is clicked in its place.
    window.during = {};
    const { v } = play.status();
    const first = window.inputs.length;
    window.place = () => window.inputs.length >= first + 10 ? { status: 'missing' } : { status: 'found', box };
    const short = await play.act({ v, frame: 'f1', steps: [{ ...step, expect: undefined }] });
    assert.equal(short.results[0].clicks, 10);
    assert.equal(window.inputs.length, first + 10);
});

test('hints are read one after the other, and an unexpected click tells what it hit', async t => {
    const window = fakeWindow({ texts: ['小屋', '图书馆'] });
    const { play } = await ready(t, { window });
    const hints = { 1: '木材 5', 2: undefined };
    let count = 0;
    window.hands.perform = async ({ do: kind }) => {
        const hint = hints[++count];
        window.texts = ['小屋', '图书馆', ...(kind === 'hover' && hint ? [hint] : [])];
        return { sent: true, on: '清除' };
    };
    window.hands.notices = () => count === 3 ? ['网页弹出了确认框 "全部清除?", 已自动取消'] : [];
    const seen = await play.act({ v: 2, frame: 'f1', steps: [2, 2, 1].map(n => ({ do: 'hover', target: { n } })).slice(0, 2) });
    assert.deepEqual(seen.results.map(item => item.result), ['changed', 'none'], 'the second one still ran');
    const { results, note } = await play.act({ v: 2, frame: 'f1', steps: [claim()] });
    assert.deepEqual([results[0].result, results[0].on], ['none', '清除']);
    assert.match(note, /全部清除.*已自动取消/);
});

test('waiting for a text that never comes is no change, even in an animated window', async t => {
    const { play } = await ready(t, { window: Object.assign(fakeWindow(), { moved: true }) });
    const { results } = await play.act({ v: 2, frame: 'f1', steps: [{ do: 'wait', expect: { appear: '不会出现', within: 20 } }] });
    assert.deepEqual(results, [{ step: 1, do: 'wait', result: 'none' }]);
});

test('words that arrive while the window is being read are not hidden behind an idle reply', async t => {
    const { play, window } = await ready(t);
    window.during.view = () => { window.during = {}; play.tell({ text: '在吗' }); };
    const reply = await play.look({ wait: 0.02 });
    assert.deepEqual([reply.idle, reply.heard.map(item => item.text)], [undefined, ['在吗']]);
});

test('a window that could not be read in time is not reported as closed', async t => {
    const { play, window } = await ready(t);
    window.hands.view = async () => { throw new DOMException('slow', 'TimeoutError'); };
    const seen = await play.look();
    assert.equal(seen.unseen, true);
    assert.match(seen.note, /太忙/);
    const { results } = await play.act({ v: 2, frame: 'f1', steps: [claim()] });
    assert.deepEqual([results[0].result, results[0].reason], ['not_sent', 'failed']);
});

test('hands that ignore an interruption cannot keep the loop busy', async t => {
    const { play, window } = await ready(t);
    for (const [phase, expected] of [['view', 'not_sent'], ['perform', 'unknown']]) {
        const entered = Promise.withResolvers();
        window.during[phase] = () => {
            window.during = {};
            entered.resolve();
            return new Promise(() => {});
        };
        const { v } = play.tell({ text: '继续' });
        const acting = play.act({ v, frame: 'f1', steps: [click()] });
        await entered.promise;
        const started = performance.now();
        await play.stop();
        const { results } = await acting;
        assert.equal(results[0].result, expected);
        assert(performance.now() - started < 1000);
        assert.equal(play.status().busy, false);
    }
    window.hands.release = () => new Promise(() => {});
    const started = performance.now();
    await play.stop();
    assert(performance.now() - started < 3000);
});

test('one of several equal texts can be chosen by its place, and an uncertain match can not', async t => {
    const at = (x, y) => ({ x, y, w: 0.05, h: 0.03 });
    const places = [at(0.6, 0.3), at(0.4, 0.105), at(0.1, 0.1)];
    const window = fakeWindow({ texts: ['科学', '科学', '科学'] });
    const { locate } = window.hands;
    let boxes = places;
    window.hands.locate = async (target, options) => target.text ? { status: 'ambiguous', boxes } : locate(target, options);
    const { play, seen } = await ready(t, { window });
    const press = target => play.act({ v: seen.v, steps: [{ do: 'click', target: { text: '科学', ...target }, expect: { appear: '农业', within: 0 } }] });
    const { results: [refused] } = await press();
    assert.deepEqual([refused.result, refused.reason], ['not_sent', 'ambiguous']);
    assert.match(refused.note, /3 处.*nth/);
    for (const [nth, { x, y }] of [[1, places[2]], [2, places[1]], [3, places[0]]]) {
        await press({ nth });
        assert.deepEqual(window.inputs.at(-1).at, { x: x + 0.025, y: y + 0.015 });
    }
    assert.equal((await press({ nth: 4 })).results[0].reason, 'ambiguous');
    boxes = [places[0]];
    assert.equal((await press({ nth: 1 })).results[0].result, 'not_sent');
    assert.equal(window.inputs.length, 3);
});

test('a button that every row has is chosen by the text of its row', async t => {
    const at = (x, y) => ({ x, y, w: 0.05, h: 0.04 });
    const texts = { '[–]': [at(0.6, 0.2), at(0.6, 0.4)], 农民: [at(0.2, 0.2)], 学者: [at(0.21, 0.405), at(0.8, 0.9)], 矿工: [at(0.2, 0.6)], '[+]': [at(0.5, 0.2)] };
    const window = fakeWindow();
    window.hands.locate = async ({ text }) => {
        const boxes = texts[text] ?? [];
        return boxes.length > 1 ? { status: 'ambiguous', boxes } : boxes.length ? { status: 'found', box: boxes[0] } : { status: 'missing' };
    };
    const { play, seen } = await ready(t, { window });
    const press = async target => (await play.act({ v: seen.v, steps: [{ do: 'click', target, expect: { appear: '好了', within: 0 } }] })).results[0];
    // The other place with the name of the row, for example a hint, has no such button beside it.
    for (const [row, y] of [['农民', 0.22], ['学者', 0.42]]) {
        await press({ text: '[–]', row });
        assert.equal(window.inputs.at(-1).at.y.toFixed(3), y.toFixed(3));
    }
    for (const target of [{ text: '[–]', row: '矿工' }, { text: '[+]', row: '学者' }]) {
        const { result, reason, note } = await press(target);
        assert.deepEqual([result, reason], ['not_sent', 'missing']);
        assert.match(note, /那一行没有/);
    }
    assert.equal(window.inputs.length, 2);
});

test('the AI hears how long the character still speaks, and which lines had no voice', async t => {
    let speakingMs = 0;
    const stage = fakeStage();
    stage.presentation.status = () => ({ audio: 'voicevox', language: '日语', speakingMs });
    const { play, seen } = await ready(t, { stage, window: fakeWindow({ onInput: (_, state) => { state.texts = ['开好了']; } }) });
    assert.equal(seen.speaking, undefined);
    speakingMs = 6400;
    const silent = play.say({ text: '先开矿井' });
    assert.equal(silent.speaking, 6);
    assert.match(silent.note, /日语.*speech/);
    assert.equal((await play.look()).note, undefined);
    assert.equal(play.say({ text: '先开矿井', speech: 'まず鉱山から' }).note, undefined);
    const { note, results } = await play.act({ v: seen.v, steps: [{ do: 'click', target: { text: '领取' }, expect: { appear: '开好了' }, say: { hit: '开好了' } }] });
    assert.equal(results[0].result, 'hit');
    assert.match(note, /speech/);
});

test('several sentences travel as one talk, each with a face and a pause of its own', async t => {
    const performed = [];
    const stage = fakeStage();
    stage.presentation.status = () => ({ audio: 'voicevox', language: '日语' });
    stage.presentation.perform = line => performed.push(line);
    const { play, seen } = await ready(t, { stage });
    const reply = play.say({ v: seen.v, lines: [{ text: '图书馆比房子便宜', speech: '図書館のほうが安い', emotion: 'focused' }, { text: '猫国重视教育', pause: 0.8, motion: 'grin' }] });
    assert.match(reply.note, /speech/);
    const [first, second] = performed;
    assert.equal(first.talk, second.talk);
    assert.notEqual(first.id, second.id);
    assert.deepEqual([first.kind, first.cue, first.pause], ['say', { text: '图书馆比房子便宜', speech: '図書館のほうが安い', emotion: 'focused' }, undefined]);
    assert.deepEqual([second.cue, second.pause], [{ text: '猫国重视教育', motion: 'grin' }, 0.8]);
    play.say({ text: '只有一句' });
    assert.equal('talk' in performed.at(-1), false);
});

test('on a show the AI is woken before the character falls silent, once for every talk', async t => {
    let speakingMs = 0;
    const stage = fakeStage();
    stage.presentation.status = () => ({ speakingMs });
    const { play } = await ready(t, { stage, pace: { leadMs: 900 } });
    // Without a show silence is nobody's business.
    assert.equal((await play.look({ wait: 0.7 })).idle, true);
    await play.grant({ pid: 42, live: true });
    const { grant } = await play.look();
    assert.equal(grant.live, true);
    speakingMs = 5000;
    play.say({ text: '讲个段子' });
    const waiting = play.look({ wait: 30 });
    await delay(700);
    speakingMs = 800;
    const started = performance.now();
    const soon = await waiting;
    assert.ok(performance.now() - started < 700);
    assert.deepEqual([soon.quiet, soon.idle, soon.speaking], [true, undefined, 1]);
    assert.match(soon.note, /接着聊/);
    // It was told already. Only when it lets the time pass it is told again.
    const again = performance.now();
    assert.equal((await play.look({ wait: 30 })).quiet, true);
    assert.ok(performance.now() - again > 400);
    // Whoever only waits for a program is not woken by the silence.
    await play.grant({ pid: 42, live: true, scripts: true });
    const { v } = await play.look();
    play.say({ text: '看看它跑得怎么样' });
    await play.script({ v, code: 'await sleep(2200); return "好了";', seconds: 20 });
    const { quiet, script } = await play.look({ wait: 20, script: true });
    assert.deepEqual([quiet, script.state, script.value], [undefined, 'done', '好了']);
    speakingMs = 0;
    assert.equal((await play.look()).speaking, 0);
});

test('an AI that is slow to go on is reminded earlier', async t => {
    let speakingMs = 0;
    const stage = fakeStage();
    stage.presentation.status = () => ({ speakingMs });
    const { play } = await ready(t, { stage, pace: { leadMs: 100 } });
    await play.grant({ pid: 42, live: true });
    await play.look();
    const quietAfter = async () => {
        const started = performance.now();
        assert.equal((await play.look({ wait: 1.5 })).quiet ?? false, performance.now() - started < 1400);
        return performance.now() - started;
    };
    speakingMs = 450;
    assert.ok(await quietAfter() > 1400, 'there is still enough to say');
    speakingMs = 0;
    await quietAfter();
    await delay(500);
    play.say({ text: '想了半天' });
    speakingMs = 450;
    assert.ok(await quietAfter() < 1000, 'the last answer took longer than what is left');
});

test('an AI that takes long is told how long its next talk has to be', async t => {
    const stage = fakeStage();
    stage.presentation.status = () => ({ speakingMs: 0 });
    const { play } = await ready(t, { stage, pace: { leadMs: 100 } });
    await play.grant({ pid: 42, live: true });
    await play.look();
    assert.doesNotMatch((await play.look({ wait: 5 })).note, /至少说/);
    play.pauses = [9000, 28_400];
    play.say({ text: '续上了' });
    assert.match((await play.look({ wait: 5 })).note, /28 秒.*至少说/);
});

test('the line for success is never spoken without a verified result', async t => {
    const fail = (code, extra) => async () => { throw problem(code, code, extra); };
    const cases = [
        ['nothing happened', claim(), {}, 'none', true],
        ['something else changed', claim(), { moved: true }, 'changed', true],
        ['the text was there before', claim(), { texts: ['领取', '已领取'], moved: true }, 'changed', true],
        ['the text to disappear was never there', claim({ expect: { gone: '不存在', within: 20 } }), {}, 'none', true],
        ['the area never rests', claim({ expect: { change: true, within: 20 } }), { moved: true }, 'changed', true],
        ['no expectation was written', click({ say: lines }), { moved: true }, 'changed', false],
        ['no expectation and no change', click({ say: lines, expect: undefined }), {}, 'none', true],
        ['the target is gone', claim(), { place: () => ({ status: 'missing' }) }, 'not_sent', false],
        ['two targets look alike', claim(), { place: () => ({ status: 'ambiguous', boxes: [box, box] }) }, 'not_sent', false],
        ['the input was refused', claim(), { perform: fail('NOT_SENT') }, 'not_sent', false],
        ['the input may have gone out', claim(), { perform: fail('UNKNOWN') }, 'unknown', false],
        ['the hands broke', claim(), { perform: fail('EPIPE') }, 'unknown', false]
    ];
    for (const [name, step, { perform, ...change }, expected, missed] of cases) {
        const { play, window, stage } = await ready(t);
        Object.assign(window, change);
        if (perform) window.hands.perform = perform;
        const { results } = await play.act({ v: 2, frame: 'f1', steps: [step, claim()] });
        assert.equal(results[0].result, expected, name);
        if (step.expect || expected !== 'changed') assert.equal(results.length, 1, `${name}: the plan ends here`);
        const said = stage.spoken().filter(line => !line.startsWith('before'));
        assert(!said.some(line => line.startsWith('hit')), name);
        assert.equal(said.length > 0, missed || expected === 'changed', name);
        const prepared = stage.events.find(([event]) => event === 'prepare')[1].map(line => line.id);
        const settled = stage.events.flatMap(([event, value]) => event === 'discard' ? value : event === 'perform' ? value.id : []);
        assert.deepEqual([...settled].sort(), [...prepared].sort(), `${name}: every prepared line is spoken or dropped`);
    }
});

test('only evidence that is newer than the input counts as a hit', async t => {
    for (const [name, texts, expect, after, expected] of [
        ['a second copy appears', ['已领取'], { appear: '已领取' }, ['已领取', '已领取'], 'hit'],
        ['an exact copy is lost and only longer texts remain', ['领取', '可领取', '不可领取'], { appear: '领取' }, ['已领取', '可领取', '不可领取'], 'changed'],
        ['the text disappears', ['领取'], { gone: '领取' }, [], 'hit'],
        ['one of two copies remains', ['领取', '领取'], { gone: '领取' }, ['领取'], 'none'],
        ['spacing and width differ between looks', ['已 领取'], { appear: '已领取' }, ['已领取'], 'hit']
    ]) {
        const window = fakeWindow({ texts, onInput: (_, state) => { state.texts = after; } });
        const { play } = await ready(t, { window });
        const { results } = await play.act({ v: 2, frame: 'f1', steps: [click({ expect: { ...expect, within: 30 } })] });
        assert.equal(results[0].result, expected, name);
    }
    // A text that the hands cannot follow, for example because it blinks, is not gone.
    const window = fakeWindow();
    const { play } = await ready(t, { window });
    const { locate } = window.hands;
    let checks = 0;
    window.hands.locate = async (target, options) => {
        if (!target.text || !window.inputs.length) return locate(target, options);
        checks++;
        return { status: 'missing' };
    };
    const { results } = await play.act({ v: 2, frame: 'f1', steps: [click({ expect: { gone: '领取', within: 800 } })] });
    assert.equal(results[0].result, 'none');
    assert(checks > 1);
});

test('a visible change counts near the target, provided that this area was still before', async t => {
    const window = fakeWindow({ onInput: (_, state) => { state.moved = true; } });
    const { play } = await ready(t, { window });
    const step = click({ expect: { change: true, within: 30 }, say: lines });
    assert.equal((await play.act({ v: 2, frame: 'f1', steps: [step] })).results[0].result, 'hit');
    const { x, y, w, h } = window.region;
    assert(x < box.x && y < box.y && x + w > box.x + box.w && y + h > box.y + box.h);
    assert(w < 0.25 && h < 0.12, 'an animation elsewhere is no evidence');
    const { results: [second] } = await play.act({ v: 2, frame: 'f1', steps: [step] });
    assert.equal(second.result, 'changed');
    assert.match(second.note, /本来就在变化/);
});

test('nothing but the input follows the last look for a moving target', async t => {
    for (const expect of [undefined, { change: true, within: 20 }, { appear: '已领取', within: 20 }]) {
        const { play, window } = await ready(t);
        let x = 0.1;
        window.place = () => ({ status: 'found', box: { ...box, x: x += 0.1 } });
        await play.act({ v: 2, frame: 'f1', steps: [click({ expect })] });
        assert.equal(window.calls[window.calls.indexOf('perform') - 1], 'locate');
        assert.deepEqual(window.inputs, [{ do: 'click', at: { x: x + 0.05, y: 0.325 } }]);
    }
});

test('an input that certainly was not sent is aimed again, up to three times and never after a change of mind', async t => {
    const refuse = () => { throw problem('NOT_SENT', '刚才的位置已经过时'); };
    for (const [refusals, expected] of [[2, { result: 'hit' }], [3, { result: 'not_sent', reason: 'failed', note: '刚才的位置已经过时' }]]) {
        const window = fakeWindow({ onInput: claimed });
        const { play, stage } = await ready(t, { window });
        let x = 0.1, left = refusals;
        window.place = () => ({ status: 'found', box: { ...box, x: x += 0.1 } });
        window.during.perform = () => { if (left-- > 0) refuse(); };
        const { results } = await play.act({ v: 2, frame: 'f1', steps: [claim()] });
        assert.deepEqual(results, [{ step: 1, do: 'click', ...expected }]);
        assert.equal(window.calls.filter(name => name === 'perform').length, 3);
        assert.deepEqual(window.inputs.map(item => item.at.x), expected.result === 'hit' ? [x + 0.05] : []);
        assert.equal(stage.spoken().filter(line => line.startsWith('before')).length, 1);
    }
    for (const phase of ['locate', 'perform']) {
        const { play, window } = await ready(t);
        window.during.perform = () => {
            window.during = { [phase]: () => { play.tell({ text: '算了' }); if (phase === 'perform') refuse(); } };
            refuse();
        };
        const { results } = await play.act({ v: 2, frame: 'f1', steps: [claim()] });
        assert.deepEqual(results, [{ step: 1, do: 'click', result: 'not_sent', reason: 'outdated' }], phase);
        assert.equal(window.calls.filter(name => name === 'perform').length, phase === 'locate' ? 1 : 2);
        assert.equal(window.inputs.length, 0);
    }
});

test('what the hands say about a failure reaches the AI in any language, the errors of Node do not', () => {
    for (const message of ['目标正在移动', 'The target is moving', '対象が動いている']) assert.equal(explain(problem('NOT_SENT', message)), message);
    for (const code of ['ENOENT', 'EPERM', 'ERR_INVALID_URL', 'ABORT_ERR', 'MODULE_NOT_FOUND', 20, undefined]) assert.equal(explain(problem(code, 'It failed'), 'fallback'), 'fallback', String(code));
    for (const message of ['cannot open C:\\folder\\x', 'cannot open /folder/x', 'Bearer abc']) assert.equal(explain(problem('NOT_SENT', message)), undefined, message);
    assert.equal(explain(problem('UNKNOWN', 'spawn UNKNOWN', { syscall: 'spawn' })), undefined);
});

test('not_sent means that nothing went out, everything uncertain is unknown', async t => {
    const cases = {
        missing: [{ place: () => ({ status: 'missing' }) }, { result: 'not_sent', reason: 'missing' }],
        ambiguous: [{ place: () => ({ status: 'ambiguous', boxes: [] }) }, { result: 'not_sent', reason: 'ambiguous' }],
        view: [{ during: { view: () => { throw problem('EIO', 'C:\\secret'); } } }, { result: 'not_sent', reason: 'window_gone' }],
        stuck: [{ during: { locate: () => { throw problem('NO_PICTURE', '目标窗口没有响应'); } } },
            { result: 'not_sent', reason: 'failed', note: '目标窗口没有响应' }],
        closed: [{ during: { perform: () => { throw problem('NOT_SENT', 'C:\\secret', { reason: 'window_gone' }); } } },
            { result: 'not_sent', reason: 'window_gone' }],
        refused: [{ during: { perform: () => { throw problem('NOT_SENT', '窗口不接受后台输入'); } } },
            { result: 'not_sent', reason: 'failed', note: '窗口不接受后台输入' }],
        lost: [{ during: { perform: () => { throw problem('UNKNOWN', '没有收到回执'); } } }, { result: 'unknown', note: '没有收到回执' }],
        raw: [{ during: { perform: () => { throw problem('EPIPE', 'write EPIPE'); } } }, { result: 'unknown' }],
        leaking: [{ during: { perform: () => { throw problem('UNKNOWN', '无法写入 D:\\secret\\pipe'); } } }, { result: 'unknown' }],
        blind: [{ during: { 'find 已领取': () => { throw problem('EIO'); } } }, { result: 'unknown', sent: true }]
    };
    for (const [name, [change, expected]] of Object.entries(cases)) {
        const { play, window } = await ready(t);
        Object.assign(window, change);
        const reply = await play.act({ v: 2, frame: 'f1', steps: [claim(), claim()] });
        assert.deepEqual(reply.results, [{ step: 1, do: 'click', ...expected }], name);
        assert.equal(window.inputs.length, expected.sent ? 1 : 0, name);
        assert(!JSON.stringify(reply).includes('secret'));
    }
});

test('nothing is sent without a grant, after it ran out or while the user only allows watching', async t => {
    const plan = { frame: 'f1', steps: [click({ say: lines }), click()] };
    const none = await ready(t, { grant: null });
    assert.deepEqual([none.seen.v, none.seen.grant, 'frame' in none.seen], [1, { mode: 'none' }, false]);
    const refused = { step: 1, do: 'click', result: 'not_sent', reason: 'no_grant' };
    assert.deepEqual((await none.play.act({ v: 1, ...plan })).results, [refused]);

    const watching = await ready(t, { grant: { pid: 42, watch: true } });
    assert.equal(watching.seen.items.length, 1);
    const reply = await watching.play.act({ v: 2, ...plan });
    assert.deepEqual([reply.results, reply.grant.mode], [[refused], 'watch']);
    assert.equal(watching.window.inputs.length, 0);

    // The clock alone ends a grant, even when its timer is late.
    const clock = fakeClock();
    const { play, window, stage } = await ready(t, { clock, grant: { pid: 42, minutes: 5 } });
    clock.skip(5 * 60_000 - 1);
    assert.equal(play.granted().secondsLeft, 0);
    window.during.locate = () => clock.skip(1);
    const late = await play.act({ v: 2, ...plan });
    assert.deepEqual(late.results, [refused]);
    assert.deepEqual([late.v, late.grant, 'frame' in late], [3, { mode: 'none', ended: 'expired' }, false]);
    assert.deepEqual([window.inputs.length, window.released, window.closed], [0, 1, 1]);
    assert.deepEqual(stage.spoken(), [], 'a plan that lost its grant is not announced');
    assert.equal((await play.act({ v: 3, ...plan })).results[0].reason, 'no_grant');
});

test('a grant ends on time, on request, with the AI, and never comes back by itself', async t => {
    const clock = fakeClock();
    const { play, window, stage } = await ready(t, { clock, grant: { pid: 42, minutes: 10 } });
    const waiting = play.look({ wait: 100 });
    clock.advance(10 * 60_000);
    const ended = await waiting;
    assert.deepEqual([ended.v, ended.grant, ended.idle, ended.items], [3, { mode: 'none', ended: 'expired' }, undefined, undefined]);
    assert.equal(window.closed, 1);

    await play.grant({ pid: 42 });
    assert.equal((await play.release()).grant.ended, 'released');
    assert.equal(window.closed, 2);

    // The AI used this window and then went away.
    await play.grant({ pid: 42 });
    await play.act({ v: (await play.look()).v, steps: [{ do: 'key', key: 'Enter' }] });
    clock.advance(119_999);
    assert.equal(play.status().grant.mode, 'play');
    clock.advance(1);
    assert.deepEqual([play.status().ai, play.status().grant.ended], ['offline', 'offline']);
    await tick();
    assert.equal(window.closed, 3);

    // An AI that has only looked may still prepare what it is going to do.
    await play.grant({ pid: 42 });
    await play.look();
    clock.advance(9 * 60_000);
    assert.deepEqual([play.status().ai, play.status().grant.mode], ['offline', 'play']);

    // A window granted before the AI arrives is still there when it does.
    await play.grant({ pid: 42 });
    clock.advance(9 * 60_000);
    assert.deepEqual([play.status().ai, play.status().grant.mode], ['offline', 'play']);
    assert.equal((await play.look()).grant.mode, 'play');
    assert.equal(stage.states().at(-1), 'thinking');

    // The same holds when the AI asked for it and was silent while the user made up their mind.
    clock.advance(1000);
    await play.grant({ pid: 42 });
    clock.advance(5 * 60_000);
    assert.deepEqual([play.status().ai, play.status().grant.mode], ['offline', 'play']);
});

test('words of the user travel with every reply until the AI answers or acts on them', async t => {
    const { play, window, stage } = await ready(t);
    const first = play.tell({ text: ' 先别点 ' });
    assert.equal(first.v, 3);
    assert.deepEqual(stage.events.at(-1), ['heard', { text: '先别点' }]);
    const second = play.tell({ text: '看看背包', source: 'voice' });
    const texts = reply => reply.heard.map(item => item.text);
    const seen = await play.look();
    assert.deepEqual(seen.heard.map(({ id, v, text, source }) => ({ id, v, text, source })), [
        { id: first.id, v: 3, text: '先别点', source: 'text' }, { id: second.id, v: 4, text: '看看背包', source: 'voice' }]);
    assert.deepEqual(texts(await play.look()), ['先别点', '看看背包']);
    assert.deepEqual(texts(play.say({ text: '嗯' })), ['先别点', '看看背包']);
    assert.deepEqual(texts(play.say({ v: 99, text: '编的版本号' })), ['先别点', '看看背包']);
    assert.deepEqual(texts(play.say({ v: 3, text: '好, 不点' })), ['看看背包']);
    assert.deepEqual(texts(play.say({ reply: second.id, text: '这就看' })), []);
    assert.equal(stage.events.at(-1)[1].kind, 'reply');

    // An act that comes too late still tells which words it has taken into account.
    const third = play.tell({ text: '还是点吧' });
    play.tell({ text: '点第一个' });
    assert.deepEqual(texts(await play.act({ v: third.v, frame: 'f1', steps: [click()] })), ['点第一个']);
    assert.equal(window.inputs.length, 0);

    for (const text of ['', '  ', 'x'.repeat(1001), 5]) assert.throws(() => play.tell({ text }), { code: 'BAD_INPUT' });
    for (let count = play.status().unanswered; count < 64; count++) play.tell({ text: `第 ${count} 句` });
    assert.throws(() => play.tell({ text: '再多一句' }), { code: 'INBOX_FULL' });
});

test('one plan runs at a time, and a busy reply still carries what the user said', async t => {
    const { play, window } = await ready(t);
    let nested;
    window.during.locate = async () => {
        window.during = {};
        nested = await play.act({ v: 2, frame: 'f1', steps: [click()] });
    };
    await play.act({ v: 2, frame: 'f1', steps: [claim()] });
    assert.deepEqual([nested.busy, nested.results], [true, []]);
    assert.equal(window.inputs.length, 1);

    const holding = Promise.withResolvers();
    window.during.perform = () => { holding.resolve(); return new Promise(() => {}); };
    const acting = play.act({ v: 2, frame: 'f1', steps: [click()] });
    await holding.promise;
    const { v } = play.tell({ text: '等一下' });
    const busy = await play.act({ v, frame: 'f1', steps: [click()] });
    assert.equal(busy.busy, true);
    await acting;
});

test('an idle wait ends the moment the user speaks, stops or changes the grant, and otherwise on time', async t => {
    const { play } = await ready(t);
    for (const [change, check] of [
        [() => play.tell({ text: '在吗' }), reply => reply.heard[0].text === '在吗'],
        [() => play.stop(), reply => reply.stopped],
        [() => play.release(), reply => reply.grant.ended === 'released'],
        [() => play.grant({ pid: 42, watch: true }), reply => reply.grant.mode === 'watch']
    ]) {
        const waiting = play.look({ wait: 60 });
        await delay(15);
        assert.equal(play.status().ai, 'listening');
        const started = performance.now();
        await change();
        const reply = await waiting;
        assert(performance.now() - started < 1000);
        assert(check(reply), JSON.stringify(reply));
        assert.equal(reply.idle, undefined);
        play.say({ v: reply.v, text: '收到' });
    }
    const started = performance.now();
    const idle = await play.look({ wait: 0.08 });
    assert(performance.now() - started >= 75);
    assert.deepEqual([idle.idle, idle.heard, 'frame' in idle], [true, [], true]);

    // Nothing is lost between two calls: unread words and unseen changes do not wait for another event.
    play.tell({ text: '还没处理' });
    for (let i = 0; i < 2; i++) assert.equal((await play.look({ wait: 60 })).heard.length, 1);
    play.say({ v: play.status().v, text: '处理了' });
    await play.stop();
    const told = await play.look({ wait: 60 });
    assert.deepEqual([told.stopped, told.idle], [true, undefined]);
    assert.equal((await play.look({ wait: 0.02 })).idle, true);
});

test('waits are released when their client leaves, are limited in number and end with the service', async t => {
    const { play } = await ready(t);
    const client = new AbortController();
    const waiting = Array.from({ length: 7 }, () => play.look({ wait: 60 }, client.signal));
    const listening = play.listen({ seconds: 60 }, client.signal);
    await delay(5);
    assert.equal(play.waits.size, 8);
    await assert.rejects(play.look({ wait: 1 }), { code: 'BUSY' });
    client.abort();
    for (const item of [...waiting, listening]) await assert.rejects(item, { code: 'INTERRUPTED' });
    assert.equal(play.waits.size, 0);
    assert.equal(play.status().ai, 'thinking');
    const last = play.look({ wait: 60 });
    const ended = assert.rejects(last, { code: 'INTERRUPTED' });
    await play.close();
    await ended;
});

test('a client that disappears stops its plan, and the results wait for the next look', async t => {
    const { play, window, stage } = await ready(t);
    window.moved = true;
    const client = new AbortController();
    window.during.perform = () => {
        if (!window.inputs.length) return;
        client.abort();
        assert.equal(window.released, 1);
    };
    await assert.rejects(play.act({ v: 2, frame: 'f1', steps: [click(), click(), click()] }, client.signal), { code: 'INTERRUPTED' });
    assert.equal(window.inputs.length, 1);
    const next = await play.look({ wait: 60 });
    assert.equal(next.v, 2);
    assert.deepEqual(next.results, [{ step: 1, do: 'click', result: 'changed' },
        { step: 2, do: 'click', result: 'not_sent', reason: 'cancelled' }]);
    assert.deepEqual((await play.look()).results, []);
    assert.equal(stage.states().at(-1), 'thinking');
});

test('the character learns whether anyone is listening, acting, thinking or gone', async t => {
    const clock = fakeClock();
    const { play, window, stage } = await ready(t, { clock });
    assert.deepEqual(stage.states(), ['offline', 'thinking']);
    window.during.perform = () => { assert.equal(play.status().ai, 'acting'); };
    window.moved = true;
    await play.act({ v: 2, frame: 'f1', steps: [click()] });
    clock.advance(60_000);
    play.say({ text: '想一下' });
    clock.advance(119_999);
    assert.equal(stage.states().at(-1), 'thinking');
    clock.advance(1);
    assert.deepEqual(stage.states(), ['offline', 'thinking', 'acting', 'thinking', 'offline']);

    // The CLI reconnects between bounded requests. That gap is not an absence.
    await assert.doesNotReject(play.listen({ seconds: 0.01 }));
    assert.equal(play.status().ai, 'listening');
    const again = play.listen({ seconds: 60 });
    clock.advance(3000);
    assert.equal(play.status().ai, 'listening');
    assert.equal(play.tell({ text: '回来吧' }).ai, 'listening');
    assert.deepEqual((await again).heard.map(item => item.text), ['回来吧']);
    assert.equal(play.status().ai, 'thinking');
    assert.equal(play.tell({ text: '人呢' }).ai, 'thinking');
    clock.advance(120_000);
    const { ai, note } = play.tell({ text: '还在吗' });
    assert.equal(ai, 'offline');
    assert.match(note, /不在线/);
});

test('a character that is missing, broken or stuck does not change what the hands do', async t => {
    const steps = [claim({ thought: '想法' })];
    for (const presentation of [undefined, {}, new Proxy({}, { get: () => () => { throw new Error('stage'); } }),
        new Proxy({}, { get: (_, name) => name === 'then' ? undefined : () => new Promise(() => {}) }),
        new Proxy({}, { get: () => async () => { throw new Error('stage'); } })]) {
        const window = fakeWindow({ onInput: claimed });
        const { play } = await ready(t, { window, stage: { presentation } });
        play.tell({ text: '开始吧' });
        const { results } = await play.act({ v: 3, frame: 'f1', steps });
        assert.equal(results[0].result, 'hit');
        assert.equal((await play.stop()).stopped, true);
    }
    const { play } = await ready(t, { stage: { presentation: {} } });
    assert.match(play.say({ text: '有人吗' }).note, /没有桌面角色/);
});

test('choosing a window needs one match, hides internals and can be withdrawn while it opens', async t => {
    const windows = [...listed, { pid: 42, title: '设置', width: 300, height: 200 }, { pid: process.pid, title: 'Alice', width: 1, height: 1 }];
    const opened = [];
    let open = async window => { opened.push(window); return fakeWindow().hands; };
    const play = createPlay({ hands: { listWindows: async () => windows, createHands: ({ window, signal }) => open(window, signal) } });
    t.after(() => play.close());
    assert.deepEqual((await play.windows()).map(item => item.title), ['测试窗口', '设置']);
    await assert.rejects(play.grant({ pid: 42 }), { code: 'AMBIGUOUS_WINDOW' });
    await assert.rejects(play.grant({ pid: process.pid }), { code: 'NO_WINDOW' });
    await assert.rejects(play.grant({ pid: 42, title: '不存在' }), { code: 'NO_WINDOW' });
    for (const input of [{ pid: 0 }, { pid: 42, minutes: 0 }, { pid: 42, minutes: 481 }, { pid: 42, control: true }]) {
        await assert.rejects(play.grant(input), { name: 'ZodError' });
    }
    assert.deepEqual(opened, []);
    const status = await play.grant({ pid: 42, title: '测试', minutes: 1 });
    assert.deepEqual(opened, [{ pid: 42, title: '测试窗口' }]);
    assert.deepEqual([status.v, status.grant, status.window.title], [2, { mode: 'play', secondsLeft: 60 }, '测试窗口']);

    for (const [error, code, message] of [
        [problem('MODULE_NOT_FOUND', "Cannot find module 'C:\\private\\maa'"), 'NO_HANDS', /组件/],
        [problem('UNSUPPORTED', '这个窗口不接受后台输入'), 'UNSUPPORTED', /不接受后台输入/],
        [problem('ENOENT', 'C:\\private\\model.onnx'), 'WINDOW_UNAVAILABLE', /仍然打开/],
        [new Error('/home/user/private failed'), 'WINDOW_UNAVAILABLE', /仍然打开/]
    ]) {
        open = async () => { throw error; };
        const failure = await play.grant({ pid: 42, title: '设置' }).catch(value => value);
        assert.equal(failure.code, code);
        assert.match(failure.message, message);
        assert(!failure.message.includes('private'));
    }
    assert.deepEqual(play.granted(), { mode: 'none', ended: 'replaced' });

    const opening = Promise.withResolvers();
    const late = fakeWindow();
    open = async () => { await opening.promise; return late.hands; };
    const cancelled = assert.rejects(play.grant({ pid: 42, title: '设置' }), { code: 'INTERRUPTED' });
    await delay(2);
    assert.match((await play.look()).note, /正在选择窗口/);
    await play.release();
    assert.match((await play.look()).note, /alice\.cjs" play/);
    opening.resolve();
    await cancelled;
    assert.deepEqual([late.closed, play.granted().mode], [1, 'none']);
});

test('a picture taken while the user takes the window back never leaves the loop', async t => {
    const { play, window } = await ready(t);
    window.during.view = () => play.release();
    const reply = await play.look();
    assert.deepEqual([reply.grant.mode, 'items' in reply, 'window' in reply], ['none', false, false]);

    const { play: drawing, window: drawn } = await ready(t);
    const { view } = drawn.hands;
    drawn.hands.view = async options => Object.defineProperty(await view(options), 'image', { get() { void drawing.release(); } });
    const late = await drawing.look({ image: 'plain' });
    assert.deepEqual([late.grant.mode, 'items' in late, 'picture' in late], ['none', false, false]);

    const { play: other, window: broken } = await ready(t);
    broken.during.view = () => { throw problem('EIO', 'D:\\private'); };
    other.tell({ text: '还在吗' });
    const blind = await other.look();
    assert.deepEqual([blind.heard[0].text, blind.window, 'frame' in blind], ['还在吗', { title: '测试窗口' }, false]);
    assert.match(blind.note, /看不到选定的窗口/);
});

test('a window full of text stays within what clients accept', async t => {
    const exact = { x: 0.123456, y: 1 / 3, w: 0.05, h: 0.0201 };
    const { play, window } = await ready(t, { window: fakeWindow({ texts: Array.from({ length: 260 }, (_, i) => `第 ${i} 行`) }) });
    const { view } = window.hands;
    window.hands.view = async options => {
        const seen = await view(options);
        return { ...seen, items: seen.items.map(item => ({ ...item, box: exact })) };
    };
    const { items, note } = await play.look();
    assert.deepEqual([items.length, items.at(-1).n], [200, 200]);
    assert.deepEqual(items[0].at, [0.148, 0.343]);
    assert.match(note, /只列出前 200 段/);
});

test('pictures are bounded, and the numbered one marks the items it is returned with', async t => {
    const image = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#808080' } }).png().toBuffer();
    const { play, window } = await ready(t);
    window.image = image;
    assert.equal((await play.look()).picture, undefined);
    const plain = await play.look({ image: 'plain' });
    assert.deepEqual([plain.picture.width, plain.picture.height, plain.picture.mimeType], [1280, 640, 'image/jpeg']);
    const numbered = await play.look({ image: 'numbered' });
    const pixels = async ({ picture: { data } }) => (await sharp(data).stats()).isOpaque && (await sharp(data).stats()).channels[0].stdev;
    assert(await pixels(plain) < 1);
    assert(await pixels(numbered) > 1);
    // Small windows are not enlarged, and labels stay inside at the edges.
    const corner = [{ n: 128, text: '', box: { x: 0.97, y: 0, w: 0.03, h: 0.02 } }];
    const small = await renderPicture(await sharp(image).resize(320, 160).jpeg().toBuffer(), corner);
    assert.deepEqual([small.width, small.height], [320, 160]);
    window.image = Buffer.from('not an image');
    const failed = await play.look({ image: 'plain' });
    assert.deepEqual([failed.picture, failed.items.length], [undefined, 1]);
    assert.match(failed.note, /没有取到图片/);
});
