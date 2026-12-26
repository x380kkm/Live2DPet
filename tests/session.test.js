'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { GameSession } = require('../runtime/session');
const { presetFor } = require('../runtime/modes');
const { parseProfile, validateParams } = require('../runtime/profiles');
const { StageDirector } = require('../studio/director');
const sharp = require('sharp');

function fixture(role = 'player', capabilities = {}) {
    const profile = parseProfile({ ...require('../profiles/cartpole.json'), cacheMs: 100, pollMs: 100, maxAgeMs: 3000 });
    const probe = { count: 0, reads: 0, revision: 0, now: 0 };
    const adapter = {
        async connect() {},
        async observe() {
            probe.reads++;
            return { scene: 'test', summary: String(probe.revision), state: { v: probe.revision },
                revision: String(probe.revision), actions: ['left', 'disabled'] };
        },
        async act() { probe.count++; probe.revision++; return { summary: 'ack' }; },
        async close() { probe.closed = true; }
    };
    const session = new GameSession({ profile, preset: presetFor(role, { capabilities }), now: () => probe.now, adapterFactory: () => adapter });
    return { profile, session, adapter, probe };
}

function command(observation, extra = {}) {
    return { requestId: randomUUID(), action: 'left', params: {}, observationId: observation.observationId, ...extra };
}

test('concurrent identical requests dispatch once and never repeat narration', async () => {
    const { session, profile, probe } = fixture();
    const before = await session.connect(profile);
    assert.deepEqual(before.actions.map(action => action.id), ['left']);
    const input = command(before, { commentary: { text: '先确认这个按钮。' } });
    const first = session.act(input);
    const duplicate = session.act(structuredClone(input));
    assert.throws(() => session.act(command(before)), { code: 'BUSY' });
    assert.throws(() => session.act({ ...input, action: 'right' }), { code: 'REQUEST_CONFLICT' });
    const [one, two] = await Promise.all([first, duplicate]);
    assert.equal(one.observation.state.v, 1);
    assert.deepEqual(two, one);
    assert.equal(probe.count, 1);
    assert.equal(session.events().events.filter(e => e.type === 'commentary').length, 1);
    assert.throws(() => session.act(command(before)), { code: 'STALE' });
    await session.disconnect();
    assert(probe.closed);
});

test('the mode and capability gate applies to cached tools as well as direct calls', async () => {
    for (const role of ['assistant', 'coach', 'commentator']) {
        const { session, profile, probe } = fixture(role, { frames: false, questions: false, narration: false, queries: false });
        const snapshot = await session.connect(profile);
        assert.deepEqual(snapshot.actions, []);
        assert.throws(() => session.act(command(snapshot)), { code: 'READ_ONLY' });
        await assert.rejects(session.frame(), { code: 'DISABLED' });
        await assert.rejects(session.query('any', {}), { code: 'DISABLED' });
        assert.throws(() => session.postInput('question'), { code: 'DISABLED' });
        assert.throws(() => session.say({ text: 'blocked' }), { code: 'DISABLED' });
        assert.equal(probe.count, 0);
        await session.disconnect();
    }
});

test('actions must match the current allowlist, typed parameters and age', async () => {
    const { session, profile, probe } = fixture();
    const snapshot = await session.connect(profile);
    assert.throws(() => session.act(command(snapshot, { action: 'right' })), { code: 'ACTION_UNAVAILABLE' });
    assert.throws(() => session.act(command(snapshot, { params: { extra: 1 } })), { code: 'INVALID_PARAMS' });
    const spec = { params: { count: { type: 'integer', min: 1, max: 4 }, term: { type: 'string', maxLength: 4 } } };
    assert(validateParams(spec, { count: 2, term: '原木' }));
    for (const patch of [{ count: 0 }, { count: 2.1 }, { count: Infinity }, { term: '' }, { term: 'log\n' }, { term: 'length' }]) {
        assert(!validateParams(spec, { count: 2, term: '原木', ...patch }));
    }
    probe.now = 3001;
    assert.throws(() => session.act(command(snapshot)), { code: 'STALE' });
    const renewed = await session.observe({ fresh: true });
    assert.notEqual(renewed.observationId, snapshot.observationId);
    assert.throws(() => session.act(command(snapshot)), { code: 'STALE' });
    assert.equal(session.events().events.filter(event => event.type === 'observed').length, 1);
    assert.equal(probe.count, 0);
});

test('pausing between validation and dispatch revokes queued input and invalidates old observations', async () => {
    const { session, profile, probe } = fixture();
    const before = await session.connect(profile);
    const task = session.act(command(before));
    session.pause();
    await assert.rejects(task, { code: 'INTERRUPTED' });
    assert.equal(probe.count, 0);
    await assert.rejects(session.observe(), { code: 'PAUSED' });
    const after = await session.resume();
    assert.notEqual(after.observationId, before.observationId);
    assert.throws(() => session.act(command(before)), { code: 'STALE' });
});

test('unknown action results invalidate observations and can never trigger an automatic resend', async () => {
    const { session, profile, adapter, probe } = fixture();
    adapter.act = async () => { probe.count++; throw new Error('lost acknowledgement'); };
    const before = await session.connect(profile);
    const input = command(before);
    await assert.rejects(session.act(input), { code: 'OUTCOME_UNKNOWN' });
    await assert.rejects(session.act(input), { code: 'OUTCOME_UNKNOWN' });
    assert.equal(probe.count, 1);
    assert.throws(() => session.act(command(before)), { code: 'STALE' });
    const after = await session.observe();
    assert.equal(after.lastAction.outcome, 'unknown');
    assert.notEqual(after.observationId, before.observationId);
});

test('a failed post-action observation preserves the receipt, not a claim of success', async () => {
    const { session, profile, adapter } = fixture();
    const previous = await session.connect(profile);
    adapter.observe = async () => { throw new Error('no snapshot'); };
    const result = await session.act(command(previous));
    assert.equal(result.observationPending, true);
    assert.equal(result.receipt.outcome, 'acknowledged');
    assert(!session.status().observationId);
});

test('parallel observers share a single capture, cancelling one does not starve the others', async () => {
    const { session, profile, probe, adapter } = fixture();
    const before = await session.connect(profile);
    await session.observe();
    assert.equal(probe.reads, 1);
    const gate = Promise.withResolvers();
    const read = adapter.observe;
    adapter.observe = async () => { await gate.promise; return read(); };
    const abort = new AbortController();
    const first = session.observe({ fresh: true }, abort.signal);
    const second = session.observe({ fresh: true });
    abort.abort();
    await assert.rejects(first, { code: 'INTERRUPTED' });
    gate.resolve();
    assert.equal((await second).observationId, before.observationId);
    assert.equal(probe.reads, 2);
    probe.revision++;
    const after = await session.observe({ after: before.observationId, waitMs: 20 });
    assert.equal(after.state.v, 1);
    assert.equal((await session.observe({ after: after.observationId })).unchanged, true);
});

test('question waits ignore other events and cannot cross into another game configuration', async () => {
    const { session, profile } = fixture('coach');
    const question = session.waitForEvents({ questionsOnly: true, waitMs: 2000 });
    session.record('interaction');
    const message = session.postInput('哪里可以采集木材？', 'voice', 0.77);
    const { events, latest } = await question;
    assert.deepEqual(events.map(item => item.question.id), [message.id]);
    const pending = session.waitForEvents({ after: latest, questionsOnly: true, waitMs: 5000 });
    session.say({ text: '先看图鉴。', replyTo: message.id });
    assert.equal(session.inbox.length, 0);
    assert.throws(() => session.say({ text: '重复', replyTo: message.id }), { code: 'QUESTION_GONE' });
    session.configure(profile, presetFor('assistant'));
    await assert.rejects(pending, { code: 'INTERRUPTED' });
    assert.equal(session.waiters.size, 0);
    assert(!JSON.stringify(session.events()).includes('木材'));
});

test('a text-only coach can resolve an inbox item once without a public cue or game input', () => {
    const { session, probe } = fixture('coach', { narration: false });
    const { id } = session.postInput('只给我一个提示');
    assert.throws(() => session.say({ text: '不会外放', replyTo: id }), { code: 'DISABLED' });
    assert.equal(session.status().pendingQuestions, 1);
    const receipt = session.answer({ text: '先核对任务目标', replyTo: id });
    assert.equal(session.status().pendingQuestions, 0);
    assert.equal(receipt.sequence, 2);
    assert.deepEqual(session.events().events.map(item => item.type), ['question', 'answer']);
    assert.throws(() => session.answer({ text: '重复', replyTo: id }), { code: 'QUESTION_GONE' });
    assert.equal(probe.count, 0);
});

test('manual sharing accepts only a user supplied frame and revokes it on replacement', async () => {
    const profile = parseProfile(require('../profiles/general.json'));
    const session = new GameSession({ profile });
    await session.connect(profile);
    await assert.rejects(session.frame(), { code: 'NO_FRAME' });
    const bytes = await sharp({ create: { width: 150, height: 90, channels: 3, background: 'green' } }).png().toBuffer();
    await session.share({ text: '静态截图', bytes });
    const result = await session.frame({ region: { x: 0, y: 0, w: 0.5, h: 0.5 } });
    assert.deepEqual([result.width, result.height], [75, 45]);
    assert.equal(result.mimeType, 'image/jpeg');
    await session.share({ text: '更新为文字' });
    await assert.rejects(session.frame(), { code: 'NO_FRAME' });
    await session.disconnect();
});

test('dual-language speech uses separate spoken text and a cancelled voice cannot replay', async () => {
    const voices = [];
    const audio = [];
    const resolve = Promise.withResolvers();
    const director = new StageDirector({
        settings: () => ({ provider: 'voicevox', volume: 70 }), broadcast() {},
        play: entry => audio.push(entry), speak: text => { voices.push(text); return resolve.promise; }
    });
    director.enqueue({ sequence: 1, cue: { text: '开始吧', speechText: '始めよう' } });
    assert.deepEqual(voices, ['始めよう']);
    director.stop();
    resolve.resolve(Buffer.alloc(8));
    await resolve.promise;
    assert.equal(audio.length, 0);
});
