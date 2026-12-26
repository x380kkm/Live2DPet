'use strict';

const { keyName } = require('../../adapters/maa/keys');

// What viewers get to see of the hands: the keys that this game uses, which of them are down, and what the mouse does.
// Only the common keys are shown. A game brings its own set by using them, so nobody has to set anything up.
const GROUPS = { wasd: ['w', 'a', 's', 'd'], arrows: ['up', 'left', 'down', 'right'] };
const MOST_KEYS = 6;
// A tap ends sooner than anybody could notice it.
const LEAST_MS = 140;

const groupOf = key => Object.keys(GROUPS).find(name => GROUPS[name].includes(key));

// `show` receives { move, keys, down }: the group of keys for walking that was used last, other keys in the order of
// their first use, and everything that is active, which besides keys can be click, rclick, mclick, drag, scroll and type.
function createInputs(show, { setTimeout: later = setTimeout, clearTimeout: forget = clearTimeout, now = () => performance.now() } = {}) {
    const keys = [], used = new Map(), active = new Map();
    let move = null, shown = '';

    function publish() {
        const state = { move, keys: [...keys], down: [...active.keys()].sort() };
        const text = JSON.stringify(state);
        if (text === shown) return;
        shown = text;
        show(state);
    }
    function learn(key) {
        used.set(key, now());
        const group = groupOf(key);
        if (group) move = group;
        if (group || keys.includes(key)) return;
        // The key that rested for the longest time makes room.
        if (keys.length === MOST_KEYS) keys.splice(keys.indexOf(keys.toSorted((a, b) => used.get(a) - used.get(b))[0]), 1);
        keys.push(key);
    }
    function on(name) {
        forget(active.get(name)?.timer);
        active.set(name, { since: now() });
    }
    function off(name) {
        const entry = active.get(name);
        if (!entry || entry.timer) return;
        const left = LEAST_MS - (now() - entry.since);
        if (left <= 0) { active.delete(name); return; }
        entry.timer = later(() => { active.delete(name); publish(); }, left);
        entry.timer?.unref?.();
    }
    return {
        // Returns the keys that this game had not used before.
        begin(names, isKey) {
            const fresh = isKey ? names.filter(name => !groupOf(name) && !keys.includes(name)) : [];
            for (const name of names) { if (isKey) learn(name); on(name); }
            publish();
            return fresh;
        },
        // The hands refused these keys, so the game never got them.
        drop(names) {
            for (const name of names) {
                forget(active.get(name)?.timer);
                active.delete(name);
                used.delete(name);
                if (keys.includes(name)) keys.splice(keys.indexOf(name), 1);
            }
            publish();
        },
        end(names) {
            for (const name of names) off(name);
            publish();
        },
        held: () => [...active].filter(([, { timer }]) => !timer).map(([name]) => name),
        publish
    };
}

const MOUSE = { click: 'click', double: 'click', swipe: 'drag', scroll: 'scroll', type: 'type' };
const BUTTONS = { left: 'click', right: 'rclick', middle: 'mclick' };

// Passes everything on to the hands at once and tells `show` about it.
function watchInputs(hands, show, clock) {
    const inputs = createInputs(show, clock);
    let pressed = [], down = false;
    inputs.publish();
    return Object.assign(Object.create(hands), {
        perform(action, request) {
            const { do: kind, key, button } = action, isKey = kind === 'key';
            const names = isKey ? (String(key).length > 1 ? String(key).split('+') : [key]).map(keyName) : button ? [BUTTONS[button], ...(kind === 'swipe' ? ['drag'] : [])] : MOUSE[kind] ? [MOUSE[kind]] : [];
            const fresh = inputs.begin(names, isKey), sending = hands.perform(action, request);
            sending.then(() => inputs.end(names), () => { inputs.drop(fresh); inputs.end(names); });
            return sending;
        },
        ...(hands.hold ? { hold(state, request) {
            let fresh = [];
            if (state.keys) {
                const wanted = state.keys.map(keyName);
                inputs.end(pressed.filter(key => !wanted.includes(key)));
                fresh = inputs.begin(wanted.filter(key => !pressed.includes(key)), true);
                pressed = wanted;
            }
            if (state.down !== undefined && state.down !== down) {
                down = state.down;
                if (down) inputs.begin([BUTTONS[state.button ?? 'left']]); else inputs.end([...Object.values(BUTTONS), 'drag']);
            } else if (down && (state.at || state.by)) inputs.begin(['drag']);
            const sending = hands.hold(state, request);
            if (fresh.length) sending.catch(() => {
                pressed = pressed.filter(key => !fresh.includes(key));
                inputs.drop(fresh);
            });
            return sending;
        } } : {}),
        release() {
            inputs.end(inputs.held());
            pressed = [];
            down = false;
            return hands.release();
        }
    });
}

module.exports = { watchInputs };
