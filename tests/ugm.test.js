'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ugmConfig, ugmActions, createUgm } = require('../adapters/ugm');
const { launchSpec, validateTools } = require('../adapters/ugm/client');
const { config: fixture } = require('../profiles/universal.json');

const windowTarget = { type: 'window', title: 'Test Client', process: 'Test.exe' };
const windowConfig = {
    target: windowTarget,
    allowPointer: true,
    actions: [{ id: 'pause', label: '暂停', type: 'key', key: 'space' }]
};
const match = {
    found: true,
    window: {
        hwnd: 12, pid: 7, title: 'Test Client', process_name: 'test.exe',
        is_minimized: false, is_focused: true, client_width: 800, client_height: 600
    }
};
const baseline = { capture_id: `cap_${'a'.repeat(32)}`, verification_baseline_available: true };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const frame = { ...baseline, width: 1, height: 1, image_base64: png };
const label = { text: 'Gold: 15', confidence: 0.91, bbox_normalized: { x: 0.1, y: 0.2, width: 0.2, height: 0.3 } };
const unchanged = { verified: false, diff_ratio: 0, details: { visual_change: false } };
const changed = { verified: true, diff_ratio: 0.5, details: { visual_change: true } };

// All window tests use an in-memory transport. Only the opt-in test below starts the pinned
// server, with its static fixture and dry-run protections both enabled.
function mockClient(config, mode, overrides = {}) {
    const calls = [];
    let opened;
    let closed = 0;
    const replies = {
        get_game_window: () => match,
        capture_screen: () => frame,
        read_text: () => ({ items: [label] }),
        verify_state: () => unchanged,
        click_target: args => ({
            status: 'success', dry_run: args.dry_run, executed: !args.dry_run, evidence: { simulation_accepted: args.dry_run }
        }),
        press_keys: args => ({ dry_run: args.dry_run, success: true }),
        ...overrides
    };
    const adapter = createUgm(config, { mode }, async options => {
        opened = options;
        return {
            async call(name, args, signal) {
                signal.throwIfAborted();
                calls.push({ name, args });
                return replies[name](args);
            },
            async close() { closed++; }
        };
    });
    return { adapter, calls, options: () => opened, closes: () => closed };
}

test('UGM requires a specific target, rejects executable configuration and never grants pointer access implicitly', () => {
    assert.equal(ugmConfig.parse({ target: windowTarget }).allowPointer, false);
    assert.deepEqual(ugmActions({ target: windowTarget }), []);
    assert.deepEqual(ugmActions(fixture).map(item => item.id), ['practice_pause']);
    assert.deepEqual(ugmActions(windowConfig).map(item => item.id), ['pause', 'tap']);
    for (const extra of [
        { command: 'anything' }, { args: ['--no-safety'] }, { server: 'arbitrary' }, { home: 'anywhere' },
        { target: { type: 'fixture', path: 'local.png' } },
        { target: { type: 'fixture' }, allowPointer: true },
        { target: { ...windowTarget, title: '' } },
        { target: { ...windowTarget, process: '../sample.exe' } },
        { target: { type: 'foreground' } },
        { roi: { x: 0.9, y: 0.1, w: 0.2, h: 0.4 } },
        { ocr: false, roi: { x: 0, y: 0, w: 0.8, h: 0.2 } },
        { actions: [{ ...fixture.actions[0], x: -1 }] },
        { actions: [{ ...fixture.actions[0], id: 'tap' }] },
        { actions: [{ ...fixture.actions[0], id: 'toString' }] },
        { actions: [fixture.actions[0], fixture.actions[0]] },
        { actions: [{ ...windowConfig.actions[0], key: 'ctrl+q' }] },
        { actions: [{ ...windowConfig.actions[0], key: 'win' }] },
        { actions: [{ ...windowConfig.actions[0], dry_run: false }] }
    ]) assert.equal(ugmConfig.safeParse({ ...windowConfig, ...extra }).success, false, JSON.stringify(extra));
});

test('missing UGM installation provides the setup command without falling back to the system interpreter', async t => {
    const previous = process.env.ALICEVTB_UGM_HOME;
    process.env.ALICEVTB_UGM_HOME = 'not-an-absolute-installation';
    t.after(() => {
        if (previous === undefined) delete process.env.ALICEVTB_UGM_HOME;
        else process.env.ALICEVTB_UGM_HOME = previous;
    });
    await assert.rejects(createUgm(fixture).connect(), /scripts\/setup-ugm\.ps1/);
    assert.throws(() => validateTools([{ name: 'get_game_window', inputSchema: { properties: { window_title: {} } } }]),
        /get_game_window/);
});

test('UGM is read-only outside player mode, even when the profile lists a pointer and keys', async () => {
    for (const mode of [undefined, 'commentator', 'coach', 'assistant', 'unknown']) {
        const { adapter, calls, options } = mockClient(windowConfig, mode);
        await adapter.connect();
        assert.equal(options().dryRun, true);
        const current = await adapter.observe();
        assert.equal(current.state.inputMode, 'read-only');
        assert.deepEqual(current.actions, []);
        await assert.rejects(adapter.act('tap', { x: 0.5, y: 1 }, current), /只读/);
        await assert.rejects(adapter.act('pause', {}, current), /只读/);
        assert.ok(!calls.some(call => ['click_target', 'press_keys'].includes(call.name)));
        await adapter.close();
    }
    const { adapter, options } = mockClient({ target: windowTarget }, 'player');
    await adapter.connect();
    assert.equal(options().dryRun, true);
    assert.deepEqual((await adapter.observe()).actions, []);
    await adapter.close();
});

test('window binding must match the exact focused game client before the first capture', async () => {
    for (const window of [
        { title: 'Test Client | Browser' }, { process_name: 'TestHelper.exe' }, { is_focused: false },
        { is_minimized: true }, { pid: 0 }, { hwnd: 0 }, { client_width: 0 }, { client_height: -1 }
    ]) {
        const { adapter, calls, closes } = mockClient(windowConfig, 'player', {
            get_game_window: () => ({ found: true, window: { ...match.window, ...window } })
        });
        await assert.rejects(adapter.connect(), /窗口/);
        assert.equal(closes(), 1);
        assert.deepEqual(calls, [{ name: 'get_game_window', args: { process_name: 'Test.exe', window_title: 'Test Client' } }]);
    }
});

test('fixture observations cache OCR after a verified unchanged frame and do not export full images', async () => {
    const config = { ...fixture, roi: { x: 0.05, y: 0.1, w: 0.6, h: 0.7 } };
    const { adapter, calls, options } = mockClient(config, 'player');
    await adapter.connect();
    assert.equal(options().fixture, true);
    assert.equal(options().dryRun, true);
    const first = await adapter.observe();
    assert.equal(first.state.inputMode, 'dry-run');
    assert.deepEqual(first.state.labels, [{ text: 'Gold: 15', confidence: 0.91, x: 0.2, y: 0.35 }]);
    assert.equal(JSON.stringify(first).includes('base64'), false);
    assert.equal((await adapter.observe()).revision, first.revision);
    assert.deepEqual(calls.map(call => call.name), ['capture_screen', 'read_text', 'verify_state']);
    assert.deepEqual(calls[1].args.roi, [0.05, 0.1, 0.6, 0.7]);
    assert.deepEqual(await adapter.capture(), Buffer.from(png, 'base64'));
    assert.deepEqual(calls.at(-1).args, {});
    const receipt = await adapter.act('practice_pause', {}, first);
    assert.equal(receipt.dryRun, true);
    assert.equal(receipt.verification, 'unchanged');
    assert.deepEqual(calls.find(c => c.name === 'click_target').args, {
        x: 0.65, y: 0.91, clicks: 1, button: 'left', dry_run: true, verify: false
    });
    await assert.rejects(adapter.act('practice_pause', {}, first), /失效/);
    assert.ok(!calls.some(c => c.name === 'get_game_window'));
    await adapter.close();
});

test('missing, invalidated and changed baselines prevent dispatch even for a previously permitted action', async () => {
    const missing = mockClient(fixture, 'player', { capture_screen: () => ({ ...frame, verification_baseline_available: false }) });
    await missing.adapter.connect();
    assert.deepEqual((await missing.adapter.observe()).actions, []);
    await missing.adapter.close();
    for (const comparison of [changed, { details: { error: 'invalid_pre_capture_id' } }, { verified: false }]) {
        const { adapter, calls } = mockClient(windowConfig, 'player', { verify_state: () => comparison });
        await adapter.connect();
        const snapshot = await adapter.observe();
        await assert.rejects(adapter.act('pause', {}, { revision: 'stale' }), /失效/);
        await assert.rejects(adapter.act('pause', {}, snapshot), /未发送/);
        assert.ok(!calls.some(c => c.name === 'press_keys'));
        assert.notEqual((await adapter.observe()).revision, snapshot.revision);
        await adapter.close();
    }
});

test('a full preview can evict the earlier UGM baseline without losing the guarded action', async () => {
    let activeId;
    const { adapter, calls } = mockClient(fixture, 'player', {
        capture_screen: args => {
            activeId = args.roi ? baseline.capture_id : `cap_${'b'.repeat(32)}`;
            return { ...frame, capture_id: activeId };
        },
        verify_state: args => args.pre_capture_id === activeId ? unchanged : { details: { error: 'invalid_pre_capture_id' } }
    });
    await adapter.connect();
    const sample = await adapter.observe();
    await adapter.capture();
    const receipt = await adapter.act('practice_pause', {}, sample);
    assert.equal(receipt.verification, 'unchanged');
    assert.deepEqual(calls.filter(c => c.name === 'verify_state').map(c => c.args.pre_capture_id),
        [baseline.capture_id, activeId, activeId]);
    await adapter.close();
});

test('the injected window transport only receives a single normalized tap or a preconfigured single key', async () => {
    let check = 0;
    const { adapter, options, calls } = mockClient({ ...windowConfig, ocr: false }, 'player', {
        verify_state: () => (++check % 2 === 1 ? unchanged : changed)
    });
    await adapter.connect();
    assert.equal(options().dryRun, false);
    const snapshot = await adapter.observe();
    for (const params of [{ x: -1, y: 0 }, { x: 0.2, y: NaN }, { x: 0.2 }, { x: 1, y: 1, extra: true }]) {
        await assert.rejects(adapter.act('tap', params, snapshot), /参数/);
    }
    await assert.rejects(adapter.act('pause', { key: 'a' }, snapshot), /参数/);
    const receipt = await adapter.act('tap', { x: 0.1, y: 0.8 }, snapshot);
    assert.equal(receipt.verification, 'changed');
    const fresh = await adapter.observe();
    await adapter.act('pause', {}, fresh);
    assert.ok(!calls.some(c => c.name === 'read_text'));
    assert.deepEqual(calls.filter(c => ['press_keys', 'click_target'].includes(c.name)), [
        { name: 'click_target', args: { x: 0.1, y: 0.8, button: 'left', clicks: 1, dry_run: false, verify: false } },
        { name: 'press_keys', args: { keys: ['space'], duration_ms: 60, dry_run: false } }
    ]);
    await adapter.close();
});

test('a disallowed receipt, cancellation or invalid image never becomes a successful result', async () => {
    const { adapter, calls, closes } = mockClient(fixture, 'player', {
        click_target: () => ({ status: 'success', dry_run: false, executed: true }),
        capture_screen: () => ({ ...frame, width: 44 })
    });
    await adapter.connect();
    const snapshot = await adapter.observe();
    await assert.rejects(adapter.capture(), /尺寸/);
    await assert.rejects(adapter.act('practice_pause', {}, snapshot), /未确认/);
    assert.equal(calls.filter(c => c.name === 'click_target').length, 1);
    await assert.rejects(adapter.observe({ signal: AbortSignal.abort() }), { name: 'AbortError' });
    await adapter.close();
    await adapter.close();
    assert.equal(closes(), 1);
    await assert.rejects(adapter.observe(), { name: 'AbortError' });
});

if (process.env.ALICEVTB_TEST_UGM === '1') {
    test('AliceVTB MCP delegates OCR, cropped frames and an idempotent rehearsal to the installed UGM server',
        { timeout: 100000 }, async () => {
            const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
            const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
            const { GameSession } = require('../runtime/session');
            const { presetFor } = require('../runtime/modes');
            const { parseProfile } = require('../runtime/profiles');
            const { createToolServer } = require('../runtime/tools');
            assert.deepEqual(fixture.target, { type: 'fixture' });
            const spec = await launchSpec({ fixture: true, dryRun: false });
            assert.ok(spec.args.includes('--fixture') && spec.args.includes('--dry-run'));
            const profile = parseProfile(require('../profiles/universal.json'));
            const session = new GameSession({ preset: presetFor('player') });
            const client = new Client({ name: 'alicevtb-offline-test', version: '1.0.0' });
            const server = createToolServer(session);
            const [front, back] = InMemoryTransport.createLinkedPair();
            async function call(name, args = {}) {
                const reply = await client.callTool({ name, arguments: args });
                assert.ok(!reply.isError, `Unexpected ${name} error ${reply.structuredContent?.code}`);
                return reply;
            }
            try {
                await session.connect(profile);
                await server.connect(back);
                await client.connect(front);
                const { structuredContent: first } = await call('game_observe', { fresh: true });
                assert.equal(first.state.source, 'fixture');
                assert.equal(first.state.inputMode, 'dry-run');
                assert.match(first.summary, /GOLD\s*:\s*500/i);
                assert.equal((await call('game_observe', { fresh: true })).structuredContent.observationId, first.observationId);
                const result = await call('game_frame', { width: 640, region: { x: 0, y: 0, w: 1, h: 0.2 } });
                assert.deepEqual(result.structuredContent.source, { width: 900, height: 550 });
                assert.equal(result.structuredContent.crop.height, 110);
                assert.equal(result.content.find(block => block.type === 'image').mimeType, 'image/jpeg');
                const args = {
                    action: 'practice_pause', requestId: 'fixture-pause-1', observationId: first.observationId,
                    commentary: { text: '演练一次暂停按钮。', emotion: 'focused' }
                };
                const { structuredContent: applied } = await call('game_act', args);
                assert.equal(applied.receipt.outcome, 'dry-run');
                assert.equal(applied.receipt.verification, 'unchanged');
                assert.match(applied.receipt.summary, /未发送设备输入/);
                assert.deepEqual((await call('game_act', args)).structuredContent, applied);
                const events = (await call('game_events', { limit: 32 })).structuredContent.events;
                assert.equal(events.filter(event => event.type === 'action').length, 1);
                assert.equal(events.filter(event => event.type === 'commentary').length, 1);
                assert.equal((await call('game_pause')).structuredContent.phase, 'paused');
            } finally {
                await Promise.allSettled([session.disconnect(), server.close(), client.close()]);
            }
        });
}
