'use strict';

// A window, a stage and a clock that tests can control, together with a loop that uses them.
const { createPlay } = require('../../runtime/play');

const box = { x: 0.2, y: 0.3, w: 0.1, h: 0.05 };
const problem = (code, message = code, extra) => Object.assign(new Error(message), { code }, extra);

// Time stands still until a test moves it. `skip` moves it without running timers, like a late timer would.
function fakeClock() {
    let now = 1_000_000;
    const timers = new Set();
    return {
        now: () => now,
        setTimeout(run, ms) {
            const timer = { run, at: now + ms };
            timers.add(timer);
            return timer;
        },
        clearTimeout: timer => { timers.delete(timer); },
        skip(ms) { now += ms; },
        advance(ms) {
            const end = now + ms;
            for (;;) {
                const next = [...timers].filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
                if (!next) break;
                timers.delete(next);
                now = next.at;
                next.run();
            }
            now = end;
        }
    };
}

const tick = () => new Promise(setImmediate);

// A window whose texts are changed by the inputs it receives. `during` runs while a method is at work.
function fakeWindow({ texts = ['领取'], onInput = () => {} } = {}) {
    const state = { texts, moved: false, calls: [], inputs: [], frames: 0, released: 0, closed: 0, during: {} };
    async function work(name, signal, result) {
        state.calls.push(name);
        await tick();
        await state.during[name]?.();
        signal?.throwIfAborted();
        return result();
    }
    state.hands = {
        view: ({ signal } = {}) => work('view', signal, () => ({
            frame: `f${++state.frames}`, width: 800, height: 600, image: state.image,
            items: state.texts.map((text, index) => ({ n: index + 1, text, box }))
        })),
        locate: (target, { signal }) => work(target.text ? `find ${target.text}` : 'locate', signal, () => {
            if (!target.text) return state.place?.(target) ?? { status: 'found', box };
            // Like the real hands, prefer exact matches over texts that merely contain the wanted one.
            const exact = state.texts.filter(text => text === target.text).length;
            const count = exact || state.texts.filter(text => text.includes(target.text)).length;
            return count === 1 ? { status: 'found', box } : count ? { status: 'ambiguous', boxes: Array(count).fill(box) } : { status: 'missing' };
        }),
        changed: (region, _since, { signal }) => work('changed', signal, () => {
            state.region = region;
            return state.moved;
        }),
        async perform(action, { signal }) {
            state.calls.push('perform');
            await tick();
            await state.during.perform?.(signal);
            if (signal.aborted) throw problem('NOT_SENT');
            state.inputs.push(action);
            onInput(action, state);
            return { sent: true };
        },
        async release() { state.released++; },
        async close() { state.closed++; }
    };
    return state;
}

function fakeStage(methods = {}) {
    const events = [];
    const presentation = Object.fromEntries(['prepare', 'perform', 'discard', 'heard', 'ai', 'stop'].map(name => [name, (...args) => {
        events.push([name, ...args]);
        return methods[name]?.(...args);
    }]));
    const spoken = () => events.filter(([name]) => name === 'perform').map(([, line]) => `${line.kind}: ${line.cue.text}`);
    return { events, presentation, spoken, states: () => events.filter(([name]) => name === 'ai').map(([, state]) => state) };
}

const quick = { pollMs: 4, settleMs: 1, graceMs: 40, launchMs: 400 };
const listed = [{ pid: 42, title: '测试窗口', width: 800, height: 600 }];

async function ready(t, { window = fakeWindow(), stage = fakeStage(), clock, grant = { pid: 42 }, ...options } = {}) {
    const play = createPlay({
        hands: { listWindows: async () => listed, createHands: async () => window.hands },
        presentation: stage.presentation, clock, pace: quick, ...options
    });
    t.after(() => play.close());
    if (grant) await play.grant(grant);
    const seen = await play.look();
    window.calls.length = 0;
    return { play, window, stage, seen };
}

module.exports = { box, problem, fakeClock, tick, fakeWindow, fakeStage, quick, listed, ready };
