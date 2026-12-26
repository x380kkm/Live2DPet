'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { listVoices, synthesize, waveDuration } = require('../runtime/speech');
const { trimSilence } = require('../runtime/speech/windows');
const voicevox = require('../runtime/speech/voicevox');
const { setLanguage } = require('../i18n');

function wave() {
    const wav = Buffer.alloc(48);
    wav.write('RIFF');
    wav.writeUInt32LE(40, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(24_000, 24);
    wav.writeUInt32LE(48_000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(4, 40);
    wav.writeInt16LE(3276, 44);
    return wav;
}

test('speech rejects invalid input and cancelled work before accessing an engine', async t => {
    const calls = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network call'); });
    await assert.rejects(listVoices({ provider: 'remote' }), TypeError);
    for (const text of ['', ' \t ', 'abc\0def', 'a'.repeat(501), 123]) {
        await assert.rejects(synthesize(text), TypeError);
    }
    for (const rate of [NaN, Infinity, '1', 0.49, 2.01]) {
        await assert.rejects(synthesize('测试', { rate }), RangeError);
    }
    await assert.rejects(synthesize('测试', { voice: 'bad\nid' }), TypeError);
    await assert.rejects(synthesize('テスト', { provider: 'voicevox', voice: '1&other=2' }), TypeError);
    const signal = AbortSignal.abort();
    await assert.rejects(synthesize('测试', { signal }), { name: 'AbortError' });
    await assert.rejects(listVoices({ provider: 'voicevox', signal }), { name: 'AbortError' });
    assert.equal(calls.mock.callCount(), 0);
});

test('VOICEVOX supports both regular and streaming speech styles, including ID zero', async t => {
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, 'http://127.0.0.1:50021/speakers');
        assert.equal(options.redirect, 'error');
        return Response.json([{ name: '声', styles: [
            { name: '甲', id: 0, type: 'talk' },
            { name: '乙', id: 3, type: 'streaming_talk' },
            { name: '丙', id: 7 },
            { name: '丁', id: 8, type: 'sing' }
        ] }]);
    });
    assert.deepEqual(await listVoices({ provider: 'voicevox' }), [
        { id: '0', name: '声 (甲)', lang: 'ja-JP' },
        { id: '3', name: '声 (乙)', lang: 'ja-JP' },
        { id: '7', name: '声 (丙)', lang: 'ja-JP' }
    ]);
});

test('VOICEVOX sends one plain-text query, preserves engine fields and applies rate', async t => {
    const text = '地図 & 2? #🗺️ こんにちは\n"quoted"';
    const seen = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const request = new URL(url);
        seen.push(request.pathname);
        assert.equal(request.origin, 'http://127.0.0.1:50021');
        assert.equal(request.searchParams.get('speaker'), '0');
        assert.equal(options.method, 'POST');
        assert.equal(options.redirect, 'error');
        if (request.pathname === '/audio_query') {
            assert.equal(request.searchParams.get('text'), text);
            return Response.json({ speedScale: 1, kana: 'テスト' });
        }
        assert.deepEqual(JSON.parse(options.body), { speedScale: 1.25, kana: 'テスト' });
        return new Response(wave());
    });
    const result = await synthesize(text, { provider: 'voicevox', voice: '0', rate: 1.25 });
    assert.deepEqual(result, wave());
    assert.deepEqual(seen, ['/audio_query', '/synthesis']);
});

test('a mood colours the voice of VOICEVOX, and the length of a line is known before it is made', async t => {
    const query = { speedScale: 1, pitchScale: 0.01, intonationScale: 1, volumeScale: 1, prePhonemeLength: 0.1, postPhonemeLength: 0.1,
        accent_phrases: [{ moras: [{ consonant_length: 0.1, vowel_length: 0.2 }, { consonant_length: null, vowel_length: 0.3 }], pause_mora: { consonant_length: null, vowel_length: 0.4 } }] };
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (url, { body }) => {
        if (url.includes('/audio_query?')) return Response.json(query);
        bodies.push(JSON.parse(body));
        return new Response(wave());
    });
    for (const emotion of ['surprised', 'sad']) await synthesize('猫だ', { provider: 'voicevox', voice: '8', rate: 1.1, emotion });
    const [surprised, sad] = bodies;
    assert.ok(surprised.speedScale > 1.1 && sad.speedScale < 1.1);
    assert.ok(surprised.pitchScale > 0.01 && sad.pitchScale < 0.01);
    assert.ok(surprised.intonationScale > sad.intonationScale);
    assert.equal(surprised.volumeScale, 1);
    const { audio } = await voicevox.prepare('猫だ', '8', 1.2, AbortSignal.timeout(1000));
    assert.ok(Math.abs(voicevox.duration(audio) - 1.2 / 1.2) < 1e-9);
});

test('speech rejects empty, malformed and oversized engine replies', async t => {
    const stub = t.mock.method(globalThis, 'fetch', async () => new Response('sensitive', { status: 503 }));
    const voicevox = { provider: 'voicevox' };
    await assert.rejects(synthesize('説明', voicevox), /503/);
    stub.mock.mockImplementation(async () => new Response('broken json'));
    await assert.rejects(listVoices(voicevox), /JSON/);
    stub.mock.mockImplementation(async () => new Response(Buffer.alloc(1024 * 1024 + 1)));
    await assert.rejects(listVoices(voicevox), /响应过大/);
    const empty = wave();
    empty.writeUInt32LE(0, 40);
    for (const invalid of [empty, wave().subarray(0, 46), Buffer.alloc(100)]) {
        stub.mock.mockImplementation(async url => url.includes('/audio_query?') ? Response.json({}) : new Response(invalid));
        await assert.rejects(synthesize('説明', voicevox), /WAV/);
    }
});

test('VOICEVOX cancellation interrupts active requests without sending synthesis', async t => {
    const controller = new AbortController();
    const stub = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
        return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            controller.abort();
        });
    });
    await assert.rejects(synthesize('中止', { provider: 'voicevox', signal: controller.signal }), { name: 'AbortError' });
    assert.equal(stub.mock.callCount(), 1);
});

test('trailing silence of the system voice is removed and the header stays valid', () => {
    const samples = 24_000;
    const wav = Buffer.concat([wave().subarray(0, 44), Buffer.alloc(samples * 2)]);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.writeUInt32LE(samples * 2, 40);
    assert.equal(waveDuration(wav), 1000);
    assert.ok(waveDuration(trimSilence(wav)) < 130);
    for (let i = 0; i < samples / 2; i++) wav.writeInt16LE(i % 50 ? 4000 : 0, 44 + i * 2);
    const trimmed = trimSilence(wav);
    assert.ok(waveDuration(trimmed) >= 600 && waveDuration(trimmed) < 640);
    assert.deepEqual(trimmed.subarray(44, 44 + samples), wav.subarray(44, 44 + samples));
    assert.deepEqual(trimSilence(trimmed), trimmed);
    assert.equal(trimSilence(wave()).length, 48);
    assert.equal(waveDuration(Buffer.alloc(8)), undefined);
});

test('Windows synthesizes offline WAVs and recovers from cancellation', {
    skip: process.platform !== 'win32',
    timeout: 30_000
}, async t => {
    const speakers = await listVoices();
    const zh = speakers.find(voice => voice.lang === 'zh-CN');
    const en = speakers.find(voice => voice.lang === 'en-US');
    if (!zh && !en) return t.skip('No zh-CN or en-US system voice installed');
    const text = zh ? '咱们先去左边吧。' : 'Let us take the left path.';
    const options = zh ? {} : { voice: en.id };
    const regular = await synthesize(text, options);
    const faster = await synthesize(text, { ...options, rate: 1.6 });
    assert.ok(regular.length > faster.length && faster.length > 1024);
    assert.ok(regular.subarray(64).some(byte => byte !== 0));
    const cancel = new AbortController();
    const pending = synthesize(text.repeat(10), { ...options, signal: cancel.signal });
    cancel.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    const after = await synthesize(`${text}\n"$example"`, options);
    assert.ok(after.length > 1024);
    await assert.rejects(synthesize(text, { voice: 'missing-voice-id' }), /系统声音/);
    // Whoever chose no voice hears one that speaks the language of the settings.
    t.after(() => setLanguage('zh'));
    for (const [language, voice, line] of [['zh', zh, '左边'], ['en', en, 'left']]) {
        if (!voice) continue;
        setLanguage(language);
        assert.deepEqual(await synthesize(line), await synthesize(line, { voice: voice.id }), language);
    }
});

test('local VOICEVOX Engine integration', { skip: process.env.ALICE_TEST_VOICEVOX !== '1' }, async () => {
    const options = { provider: 'voicevox' };
    const voices = await listVoices(options);
    assert.ok(voices.some(voice => voice.id === '3'));
    const result = await synthesize('準備ができました。', options);
    assert.ok(result.length > 1024 && result.subarray(64).some(byte => byte !== 0));
});
