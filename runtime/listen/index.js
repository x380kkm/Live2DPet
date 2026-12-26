'use strict';

const { openEngine } = require('./windows');
const { t } = require('../../i18n');

function validateLanguage(language) {
    if (typeof language !== 'string' || !/^[a-z]{2,3}(-[a-z0-9]{2,8}){1,2}$/i.test(language)) {
        throw new TypeError(t('mic.badLanguage'));
    }
}

function createListener({ onText = () => {}, onState = () => {} } = {}, open = openEngine) {
    let snapshot = { state: 'stopped' };
    let current = null;
    let muted = false;

    function state() { return { ...snapshot }; }
    function update(value, message) {
        snapshot = message ? { state: value, message } : { state: value };
        onState(state());
    }
    function detach(session) {
        const host = session.host;
        session.host = null;
        host?.stop?.();
    }
    function finish(session, error, message) {
        if (current !== session) return;
        current = null;
        detach(session);
        update(error ? 'error' : 'stopped', error?.message || message);
        if (error) session.pending.reject(error);
        else session.pending.resolve(state());
    }
    function begin(session) {
        const host = {};
        session.host = host;
        const active = () => current === session && session.host === host && !muted;
        update('starting');
        if (!active()) return;
        try {
            host.stop = open({ source: 'microphone', language: session.language, continuous: session.continuous }, {
                ready() {
                    if (!active()) return;
                    update('listening');
                    session.pending.resolve(state());
                },
                result(value) {
                    if (!active()) return;
                    if (!session.continuous) finish(session);
                    onText(value);
                },
                end(error) {
                    if (active()) finish(session, error, t('mic.unclear'));
                }
            });
            if (!active()) host.stop();
        } catch (error) {
            finish(session, error);
        }
    }
    function suspend(session) {
        // Discard the recognizer and its buffered audio before the avatar starts speaking.
        detach(session);
        update('starting', t('mic.paused'));
        session.pending.resolve(state());
    }
    async function start({ language = 'zh-CN', continuous = false } = {}) {
        validateLanguage(language);
        if (typeof continuous !== 'boolean') throw new TypeError('continuous must be a boolean');
        if (current) {
            await current.pending.promise;
            return state();
        }
        const session = { language, continuous, pending: Promise.withResolvers(), host: null };
        current = session;
        if (muted) suspend(session);
        else begin(session);
        return session.pending.promise;
    }
    function stop() {
        if (current) finish(current);
        else if (snapshot.state !== 'stopped') update('stopped');
        return state();
    }
    function setMuted(value) {
        if (typeof value !== 'boolean') throw new TypeError('muted must be a boolean');
        if (muted === value) return;
        muted = value;
        if (!current) return;
        if (muted) suspend(current);
        else begin(current);
    }
    return { start, stop, state, setMuted };
}

async function transcribeWav(wav, { language = 'zh-CN', signal } = {}) {
    validateLanguage(language);
    signal?.throwIfAborted();
    if (!Buffer.isBuffer(wav) || wav.length < 44 || wav.length > 4 * 1024 * 1024 ||
        wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE' ||
        wav.readUInt32LE(4) + 8 !== wav.length) {
        throw new TypeError('A complete WAV buffer of at most 4 MiB is needed');
    }
    return new Promise((resolve, reject) => {
        let transcript = null;
        const stop = openEngine({ source: 'wave', audio: wav.toString('base64'), language, continuous: false }, {
            ready() {},
            result(value) { transcript = value; },
            end(error) {
                signal?.removeEventListener('abort', cancel);
                if (error) reject(error);
                else resolve(transcript);
            }
        });
        function cancel() {
            stop();
            reject(signal.reason);
        }
        signal?.addEventListener('abort', cancel, { once: true });
    });
}

module.exports = { createListener, transcribeWav };
