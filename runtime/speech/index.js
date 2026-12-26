'use strict';

const windows = require('./windows');
const voicevox = require('./voicevox');
const { t } = require('../../i18n');

function engine(provider = 'system') {
    if (provider === 'system') return windows;
    if (provider === 'voicevox') return voicevox;
    throw new TypeError('Unknown voice engine');
}

function deadline(signal, timeoutMs) {
    const timer = AbortSignal.timeout(timeoutMs);
    if (!signal) return timer;
    signal.throwIfAborted();
    return AbortSignal.any([signal, timer]);
}

// Returns the length in milliseconds, or undefined when the buffer holds no playable audio.
function waveDuration(buffer) {
    if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' ||
        buffer.toString('ascii', 8, 12) !== 'WAVE' || buffer.readUInt32LE(4) + 8 !== buffer.length) return;
    let bytesPerSecond = 0;
    for (let offset = 12; offset + 8 <= buffer.length;) {
        const tag = buffer.toString('ascii', offset, offset + 4);
        const length = buffer.readUInt32LE(offset + 4);
        offset += 8;
        if (offset + length > buffer.length) return;
        if (tag === 'fmt ' && length >= 16) bytesPerSecond = buffer.readUInt32LE(offset + 8);
        if (tag === 'data' && bytesPerSecond > 0 && length > 0) return length / bytesPerSecond * 1000;
        offset += length + (length % 2);
    }
}

function checkWave(buffer) {
    if (!waveDuration(buffer)) throw new Error(t('voice.noSound'));
    return buffer;
}

async function listVoices({ provider, signal } = {}) {
    return engine(provider).listVoices(deadline(signal, 8_000));
}

// `emotion` colours the voice as far as the engine can do that.
async function synthesize(text, { provider, voice = '', rate = 1, emotion, signal } = {}) {
    if (typeof text !== 'string' || !text.trim() || text.length > 500 || text.includes('\0')) {
        throw new TypeError(t('voice.badText'));
    }
    if (typeof voice !== 'string' || voice.length > 200 || /[\x00-\x1f]/u.test(voice)) {
        throw new TypeError(t('voice.badVoice'));
    }
    if (!Number.isFinite(rate) || rate < 0.5 || rate > 2) {
        throw new RangeError(t('voice.badRate'));
    }
    const wav = await engine(provider).synthesize(text.trim(), voice, rate, deadline(signal, 30_000), emotion);
    return checkWave(wav);
}

// An HTTP engine is already running. Only the Windows helper has to be started ahead of the first line.
function warmUp({ provider }) {
    if (provider === 'system' && process.platform === 'win32') windows.warmUp();
}

module.exports = { listVoices, synthesize, waveDuration, warmUp };
