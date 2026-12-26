'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { createPanels } = require('../runtime/panels');
const { GameSession } = require('../runtime/session');
const { parseProfile } = require('../runtime/profiles');
const { presetFor } = require('../runtime/modes');
const question = require('../examples/panels/coach.json');
const menu = require('../examples/panels/toolbox.json');
const patch = require('../examples/panels/progress.json');

function setup(t) {
    const profile = parseProfile(require('../profiles/general.json'));
    const session = new GameSession({ profile });
    const published = [];
    const panels = createPanels(session, value => published.push(structuredClone(value)));
    t.after(async () => { panels.close(); await session.disconnect(); });
    return { session, panels, published, profile };
}

test('one-shot choices reject duplicate or stale input and retain the offered and current observations', async t => {
    const { session, panels, published, profile } = setup(t);
    await session.connect(profile);
    const shown = await session.share({ text: '拱桥' });
    const item = panels.perform(question);
    const pending = session.waitForEvents({ after: item.latest, interactionsOnly: true, waitMs: 3000 });
    const next = await session.share({ text: '营地' });
    assert.equal(session.waiters.size, 1);
    assert(!panels.click(item.id, item.revision, 'missing'));
    assert(panels.click(item.id, item.revision, 'hint'));
    assert(!panels.click(item.id, item.revision, 'hint'));
    const response = await pending;
    assert.equal(response.events.length, 1);
    const [event] = response.events;
    assert.equal(event.type, 'panel_action');
    assert.equal(event.presentedObservationId, shown.observationId);
    assert.equal(event.observationId, next.observationId);
    assert.equal(event.buttonId, 'hint');
    assert.equal(event.source, 'desktop');
    assert.deepEqual(published.at(-1), []);
    assert.equal(session.status().control, false);
    assert.deepEqual(session.events(0, 32, true).events, []);
});

test('patches preserve unmodified content, buttons and theme values, and menus work repeatedly', t => {
    const { panels, session } = setup(t);
    const original = panels.perform(menu);
    const next = panels.perform({ ...patch, ifRevision: original.revision });
    assert.equal(panels.list()[0].theme.accent, patch.theme.accent);
    assert.equal(panels.list()[0].theme.position, menu.theme.position);
    assert.equal(panels.list()[0].css, menu.css);
    assert.equal(panels.list()[0].buttons.length, menu.buttons.length);
    assert.throws(() => panels.perform({ ...patch, ifRevision: original.revision }), { code: 'STALE_PANEL' });
    assert.throws(() => panels.perform({ op: 'remove', id: menu.id, ifRevision: original.revision }), { code: 'STALE_PANEL' });
    assert.equal(panels.click(menu.id, original.revision, 'hint'), false);
    assert.equal(panels.dismiss(menu.id, original.revision), false);
    for (const id of ['plan', 'progress', 'plan']) assert(panels.click(menu.id, next.revision, id));
    assert.equal(panels.list().length, 1);
    assert(panels.dismiss(menu.id, next.revision));
    assert.deepEqual(session.events(original.latest, 12, false, true).events.map(e => e.buttonId || e.reason),
        ['plan', 'progress', 'plan', 'dismissed']);
    assert.throws(() => panels.perform(patch), { code: 'NO_PANEL' });
});

test('a live patch never replaces the event cursor, and a burst of clicks pages without skips', t => {
    const { panels, session } = setup(t);
    const item = panels.perform(menu);
    for (let count = 0; count < 5; count++) assert(panels.click(item.id, item.revision, 'hint'));
    const updated = panels.perform(patch);
    assert(!Object.hasOwn(updated, 'latest'));
    assert(!Object.hasOwn(panels.perform({ op: 'list' }), 'latest'));
    assert(panels.click(item.id, updated.revision, 'plan'));
    let cursor = item.latest;
    const inputs = [];
    let page;
    do {
        page = session.events(cursor, 2, false, true);
        assert(!page.truncated);
        inputs.push(...page.events);
        cursor = page.latest;
    } while (page.hasMore);
    assert.deepEqual(inputs.map(item => item.buttonId), ['hint', 'hint', 'hint', 'hint', 'hint', 'plan']);
    assert.equal(cursor, session.sequence);
    assert.deepEqual(session.events(cursor, 2, false, true).events, []);
    assert.deepEqual(session.events(undefined, 2, false, true).events, inputs.slice(-2));
});

test('invalid markup, active styles and unregistered commands cannot replace the last valid panel', t => {
    const { panels } = setup(t);
    const initial = panels.perform(question);
    for (const input of [
        { html: '<iframe src="file:///x"></iframe>' }, { html: '<script>go()</script>' },
        { html: '<b onclick="x()">Text</b>' }, { css: '.x {background: url(https://example.invalid/x)}' },
        { css: '@import "https://example.invalid"' }, { css: ':host {display:none}' },
        { buttons: [{ id: 'x', label: 'run', command: 'execute' }] }, { buttons: [] },
        { buttons: [question.buttons[0], question.buttons[0]] }, { theme: { width: 2000 } }
    ]) assert.throws(() => panels.perform({ op: 'patch', id: initial.id, ...input }));
    assert.equal(panels.list()[0].revision, initial.revision);
    const disabled = panels.perform({ op: 'patch', id: initial.id, buttons: [{ ...question.buttons[0], disabled: true }] });
    assert.equal(panels.click(initial.id, disabled.revision, 'hint'), false);
    assert.equal(panels.list().length, 1);
});

test('retired timers do not close newer panels, and switching or pausing removes old choices', async t => {
    const { session, panels, profile } = setup(t);
    panels.perform({ ...menu, ttlMs: 10 });
    panels.perform({ ...patch, ttlMs: 0 });
    await wait(28);
    assert.equal(panels.list().length, 1);
    const prompt = panels.perform({ ...question, ttlMs: 12 });
    const { events } = await session.waitForEvents({ after: prompt.latest, interactionsOnly: true, waitMs: 800 });
    assert.equal(events[0].reason, 'expired');
    assert(!panels.click(question.id, prompt.revision, 'hint'));
    session.configure(profile, presetFor('coach'));
    assert.deepEqual(panels.list(), []);
    await session.connect(profile);
    panels.perform(menu);
    session.pause();
    assert.deepEqual(panels.list(), []);
    for (let n = 0; n < 4; n++) panels.perform({ op: 'set', id: `card${n}`, kind: 'card', title: `标题 ${n}` });
    assert.throws(() => panels.perform(menu), { code: 'PANELS_FULL' });
    assert.deepEqual(panels.perform({ op: 'clear' }), { panels: [] });
});
