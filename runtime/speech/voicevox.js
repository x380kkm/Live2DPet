'use strict';

const { t } = require('../../i18n');

const ENGINE = 'http://127.0.0.1:50021';
// How a mood changes the voice: a factor for the speed, an offset for the pitch and a factor for the melody.
// Most characters only have one style, which sounds flat when somebody talks for a long time. A line without
// a mood keeps what the engine suggests.
const moods = {
    neutral: { speed: 1, pitch: 0, melody: 1.15 },
    happy: { speed: 1.04, pitch: 0.02, melody: 1.35 },
    focused: { speed: 1, pitch: -0.01, melody: 1.05 },
    surprised: { speed: 1.07, pitch: 0.04, melody: 1.5 },
    sad: { speed: 0.92, pitch: -0.03, melody: 0.95 }
};

async function request(path, signal, init = {}, limit = 1024 * 1024) {
    signal.throwIfAborted();
    let response;
    try {
        response = await fetch(`${ENGINE}/${path}`, { ...init, signal, redirect: 'error' });
    } catch {
        signal.throwIfAborted();
        throw new Error(t('voice.engineOff'));
    }
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(t('voice.engineFailed', response.status));
    }
    if (Number(response.headers.get('content-length')) > limit) {
        await response.body.cancel();
        throw new Error(t('voice.engineLong'));
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limit) throw new Error(t('voice.engineLong'));
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

async function requestJson(path, signal, init) {
    const data = await request(path, signal, init);
    try {
        return JSON.parse(data);
    } catch {
        throw new Error(t('voice.engineJson'));
    }
}

async function listVoices(signal) {
    const speakers = await requestJson('speakers', signal);
    return speakers.flatMap(speaker => speaker.styles
        .filter(style => !style.type || style.type === 'talk' || style.type === 'streaming_talk')
        .map(style => ({ id: String(style.id), name: `${speaker.name} (${style.name})`, lang: 'ja-JP' })));
}

// What the engine is going to say and how. `duration` tells how long that takes.
async function prepare(text, voice, rate, signal, emotion) {
    const speaker = voice || '3';
    if (!/^\d{1,10}$/u.test(speaker)) throw new TypeError(t('voice.badStyle'));
    const audio = await requestJson(`audio_query?${new URLSearchParams({ speaker, text })}`, signal, { method: 'POST' });
    if (!Object.hasOwn(moods, emotion ?? '')) return { speaker, audio: { ...audio, speedScale: rate } };
    const { speed, pitch, melody } = moods[emotion];
    return { speaker, audio: { ...audio, speedScale: rate * speed, pitchScale: (audio.pitchScale ?? 0) + pitch, intonationScale: (audio.intonationScale ?? 1) * melody } };
}

// In seconds.
function duration({ prePhonemeLength = 0, postPhonemeLength = 0, accent_phrases: phrases, speedScale }) {
    const sounds = phrases.flatMap(({ moras, pause_mora: pause }) => pause ? [...moras, pause] : moras);
    return sounds.reduce((sum, { consonant_length: consonant, vowel_length: vowel }) => sum + (consonant ?? 0) + vowel, prePhonemeLength + postPhonemeLength) / speedScale;
}

async function synthesize(text, voice, rate, signal, emotion) {
    const { speaker, audio } = await prepare(text, voice, rate, signal, emotion);
    return request(`synthesis?speaker=${speaker}`, signal, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(audio)
    }, 12 * 1024 * 1024);
}

module.exports = { listVoices, synthesize, prepare, duration };
