'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createListener, transcribeWav } = require('../runtime/listen');
const { listVoices, synthesize } = require('../runtime/speech');

// No test calls start() on a listener backed by an audio device.
function controlledInput() {
    const hosts = [];
    const states = [];
    const lines = [];
    const listener = createListener({
        onState: value => states.push(value),
        onText: value => lines.push(value)
    }, (request, handlers) => {
        const host = { request, ...handlers, stops: 0 };
        hosts.push(host);
        return () => { host.stops++; };
    });
    return { listener, hosts, states, lines };
}

test('input stays off until explicitly started, then stops after one line by default', async () => {
    const { listener, hosts, states, lines } = controlledInput();
    assert.deepEqual(listener.state(), { state: 'stopped' });
    listener.setMuted(true);
    listener.setMuted(false);
    listener.stop();
    assert.equal(hosts.length, 0);
    const started = listener.start();
    const duplicate = listener.start();
    assert.equal(hosts.length, 1);
    assert.deepEqual(hosts[0].request, { source: 'microphone', language: 'zh-CN', continuous: false });
    assert.equal(listener.state().state, 'starting');
    hosts[0].ready();
    assert.equal((await started).state, 'listening');
    assert.equal((await duplicate).state, 'listening');
    const first = { text: '请打开地图', confidence: 0.48 };
    hosts[0].result(first);
    hosts[0].result({ text: '晚到的结果', confidence: 1 });
    hosts[0].end(new Error('stale error'));
    assert.deepEqual(lines, [first]);
    assert.deepEqual(states.map(item => item.state), ['starting', 'listening', 'stopped']);
    assert.equal(hosts[0].stops, 1);
});

test('muting detaches the source, rejects buffered speech and resumes only an active session', async () => {
    const { listener, hosts, lines } = controlledInput();
    const started = listener.start({ continuous: true, language: 'zh-CN' });
    const first = hosts[0];
    first.ready();
    await started;
    first.result({ text: '左侧', confidence: 0.6 });
    first.result({ text: '继续', confidence: 0.75 });
    listener.setMuted(true);
    listener.setMuted(true);
    assert.equal(first.stops, 1);
    assert.match(listener.state().message, /暂停收音/);
    assert.equal((await listener.start()).state, 'starting');
    first.result({ text: '播报回声', confidence: 1 });
    listener.setMuted(false);
    listener.setMuted(false);
    assert.equal(hosts.length, 2);
    assert.equal(hosts[1].request.continuous, true);
    hosts[1].ready();
    first.result({ text: '恢复后到达的回声', confidence: 1 });
    first.end(new Error('delayed close'));
    hosts[1].result({ text: '返回', confidence: 0.51 });
    assert.deepEqual(lines.map(item => item.text), ['左侧', '继续', '返回']);
    listener.setMuted(true);
    listener.stop();
    listener.setMuted(false);
    assert.equal(hosts[1].stops, 1);
    assert.equal(hosts.length, 2);
    assert.deepEqual(listener.state(), { state: 'stopped' });
});

test('a start request during playback waits for unmute, and stop cancels a pending start', async () => {
    const { listener, hosts, lines } = controlledInput();
    listener.setMuted(true);
    assert.equal((await listener.start()).state, 'starting');
    assert.equal(hosts.length, 0);
    listener.setMuted(false);
    assert.equal(hosts.length, 1);
    listener.stop();
    const second = listener.start();
    listener.stop();
    assert.deepEqual(await second, { state: 'stopped' });
    for (const host of hosts) {
        host.ready();
        host.result({ text: '不应显示', confidence: 0.9 });
        assert.equal(host.stops, 1);
    }
    assert.deepEqual(lines, []);
    assert.equal(listener.state().state, 'stopped');
});

test('startup failure, empty input and device loss report state without silently restarting', async () => {
    const { listener, hosts } = controlledInput();
    const pending = listener.start();
    hosts[0].end(new Error('麦克风不可用'));
    await assert.rejects(pending, /麦克风不可用/);
    assert.deepEqual(listener.state(), { state: 'error', message: '麦克风不可用' });
    const retry = listener.start();
    hosts[1].ready();
    await retry;
    hosts[1].end(null);
    assert.match(listener.state().message, /未听清/);
    const ongoing = listener.start({ continuous: true });
    hosts[2].ready();
    await ongoing;
    hosts[2].end(new Error('输入设备已断开'));
    assert.deepEqual(listener.state(), { state: 'error', message: '输入设备已断开' });
    listener.setMuted(true);
    listener.setMuted(false);
    assert.equal(hosts.length, 3);
    assert.deepEqual(listener.stop(), { state: 'stopped' });
});

test('invalid inputs and aborted WAV requests fail before opening a recognizer', async () => {
    const { listener, hosts } = controlledInput();
    await assert.rejects(listener.start({ language: 'zh-CN\ncommand' }), TypeError);
    await assert.rejects(listener.start({ continuous: 'true' }), TypeError);
    assert.throws(() => listener.setMuted('false'), TypeError);
    assert.equal(hosts.length, 0);
    for (const invalid of [null, 'recording.wav', Buffer.alloc(12), Buffer.alloc(64), Buffer.alloc(4 * 1024 * 1024 + 1)]) {
        await assert.rejects(transcribeWav(invalid), /WAV/);
    }
    await assert.rejects(transcribeWav(null, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('Windows transcribes a synthesized Mandarin WAV entirely in memory', {
    skip: process.platform !== 'win32', timeout: 45_000
}, async t => {
    const voice = (await listVoices()).find(item => item.lang === 'zh-CN');
    if (!voice) return t.skip('No zh-CN system voice is installed');
    const wav = await synthesize('你好，今天的天气怎么样？', { voice: voice.id });
    let answer;
    try {
        answer = await transcribeWav(wav);
    } catch (error) {
        if (error.message.includes('缺少所选语言')) return t.skip('No zh-CN recognizer is installed');
        throw error;
    }
    assert.match(answer.text, /天气/);
    assert.ok(answer.confidence >= 0 && answer.confidence <= 1);
    const control = new AbortController();
    const pending = transcribeWav(wav, { signal: control.signal });
    control.abort();
    await assert.rejects(pending, { name: 'AbortError' });
});
