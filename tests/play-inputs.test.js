'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { watchInputs } = require('../runtime/play/inputs');

function stand() {
    let time = 0;
    const timers = new Set(), seen = [], sent = [];
    const clock = {
        now: () => time,
        setTimeout: (run, ms) => { const timer = { run, at: time + ms }; timers.add(timer); return timer; },
        clearTimeout: timer => timers.delete(timer)
    };
    const pass = ms => {
        time += ms;
        for (const timer of [...timers]) if (timer.at <= time && timers.delete(timer)) timer.run();
    };
    const inner = { perform: async action => { sent.push(action); return { sent: true }; }, hold: async state => { sent.push(state); }, release: async () => { sent.push('release'); }, view: () => 'view' };
    return { hands: watchInputs(inner, state => seen.push(state), clock), seen, sent, pass, last: () => seen.at(-1) };
}

test('viewers see the keys that a game uses and which of them are down', async () => {
    const { hands, sent, pass, last } = stand();
    assert.deepEqual(last(), { move: null, keys: [], down: [] });
    assert.equal(hands.view(), 'view');
    // One key of a group brings the whole group, whatever the key was called.
    await hands.hold({ keys: ['W'] });
    assert.deepEqual(last(), { move: 'wasd', keys: [], down: ['w'] });
    await hands.hold({ keys: ['w', 'D', ' '] });
    assert.deepEqual(last(), { move: 'wasd', keys: ['space'], down: ['d', 'space', 'w'] });
    // A tap stays visible for a moment, a long press ends at once.
    pass(50);
    await hands.hold({ keys: ['w'] });
    assert.deepEqual(last().down, ['d', 'space', 'w']);
    pass(200);
    assert.deepEqual(last().down, ['w']);
    await hands.release();
    assert.deepEqual(last(), { move: 'wasd', keys: ['space'], down: [] });
    assert.deepEqual(sent.at(-1), 'release');
});

test('only the keys of late stay, and the mouse shows what it does', async () => {
    const { hands, seen, pass, last } = stand();
    for (const key of 'erfqgxz') {
        await hands.perform({ do: 'key', key });
        pass(1000);
    }
    assert.deepEqual(last(), { move: null, keys: ['r', 'f', 'q', 'g', 'x', 'z'], down: [] });
    await hands.perform({ do: 'key', key: 'ArrowUp+e' });
    assert.deepEqual([last().move, last().keys, last().down], ['arrows', ['f', 'q', 'g', 'x', 'z', 'e'], ['e', 'up']]);
    pass(1000);
    for (const [action, name] of [['click', 'click'], ['swipe', 'drag'], ['scroll', 'scroll'], ['type', 'type']]) {
        await hands.perform({ do: action, at: { x: 0.5, y: 0.5 } });
        assert.deepEqual(last().down, [name]);
        pass(1000);
        assert.deepEqual(last().down, []);
    }
    await hands.hold({ down: true });
    await hands.hold({ at: { x: 0.2, y: 0.2 } });
    assert.deepEqual(last().down, ['click', 'drag']);
    pass(1000);
    const count = seen.length;
    // Moving on changes nothing that is worth a message.
    for (let i = 0; i < 20; i++) await hands.hold({ at: { x: 0.2 + i / 100, y: 0.2 } });
    assert.equal(seen.length, count);
    await hands.hold({ down: false });
    pass(1000);
    assert.deepEqual(last().down, []);
});

test('a key that the hands refuse does not stay on show', async () => {
    const seen = [];
    const refuse = async ({ keys, do: kind, key }) => { if ([...(keys ?? []), ...(kind ? [key] : [])].includes('KeyE')) throw new Error('不支持按键 KeyE'); };
    const hands = watchInputs({ perform: refuse, hold: refuse, release: async () => {} }, state => seen.push(state), { now: () => 0, setTimeout: () => ({}), clearTimeout() {} });
    await hands.hold({ keys: ['w', 'space'] });
    await assert.rejects(hands.hold({ keys: ['w', 'space', 'KeyE'] }), /KeyE/);
    assert.deepEqual(seen.at(-1), { move: 'wasd', keys: ['space'], down: ['space', 'w'] });
    await assert.rejects(hands.perform({ do: 'key', key: 'KeyE' }), /KeyE/);
    assert.deepEqual(seen.at(-1).keys, ['space']);
});
