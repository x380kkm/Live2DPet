'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { t } = require('../../i18n');

const MAX_REPLY = 17 * 1024 * 1024;
// Starting the helper takes about a second, and an AI client often pauses this long between turns.
const WARM_MS = 90_000;
let idle;
let working = 0;

function startHost() {
    if (process.platform !== 'win32') throw new Error(t('voice.windowsOnly'));
    const modern = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7');
    const legacy = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const useModern = ['pwsh.exe', 'System.Speech.dll'].every(file => fs.existsSync(path.join(modern, file)));
    const script = fs.readFileSync(path.join(__dirname, 'windows.ps1'), 'utf8');
    // Only the packaged script reaches the command line. User data is UTF-8 JSON on stdin.
    const child = spawn(useModern ? path.join(modern, 'pwsh.exe') : legacy,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'ignore']
        });
    child.stdout.setEncoding('utf8');
    child.stdin.on('error', () => child.kill());
    child.stdout.on('error', () => child.kill());
    child.once('close', () => {
        if (idle === child) idle = undefined;
        clearTimeout(child.idleTimer);
    });
    return child;
}

function acquire() {
    const child = idle;
    idle = undefined;
    if (!child || child.killed || child.exitCode !== null) return startHost();
    clearTimeout(child.idleTimer);
    for (const handle of [child, child.stdin, child.stdout]) handle.ref();
    return child;
}

// The warm helper never holds the app open.
function release(child) {
    if (idle || child.killed) return child.stdin.end();
    idle = child;
    child.idleTimer = setTimeout(() => {
        if (idle === child) idle = undefined;
        child.stdin.end();
    }, WARM_MS).unref();
    for (const handle of [child, child.stdin, child.stdout]) handle.unref();
}

// Starts the helper ahead of the first request, unless one is already warm or working.
function warmUp() {
    if (idle) return idle.idleTimer.refresh();
    if (working) return;
    const child = startHost();
    child.once('error', () => { if (idle === child) idle = undefined; });
    release(child);
}

function request(message, signal) {
    signal.throwIfAborted();
    const child = acquire();
    working++;
    return new Promise((resolve, reject) => {
        let reply = '';
        function finish(error, result) {
            working--;
            child.off('error', hostFailure);
            child.off('close', hostFailure);
            child.stdout.off('data', receive);
            signal.removeEventListener('abort', abort);
            if (error) {
                child.kill();
                reject(error);
            } else {
                release(child);
                resolve(result);
            }
        }
        function abort() { finish(signal.reason); }
        function hostFailure() { finish(new Error(t('voice.hostFailed'))); }
        function receive(chunk) {
            reply += chunk;
            if (reply.length > MAX_REPLY) return finish(new Error(t('voice.hostLong')));
            if (!reply.endsWith('\n')) return;
            let data;
            try {
                data = JSON.parse(reply);
            } catch {
                return hostFailure();
            }
            if (data.error === 'voice') return finish(new Error(t('voice.notInstalled')));
            if (data.error) return finish(new Error(t('voice.failed')));
            finish(null, data);
        }
        signal.addEventListener('abort', abort, { once: true });
        child.once('error', hostFailure);
        child.once('close', hostFailure);
        child.stdout.on('data', receive);
        child.stdin.write(`${JSON.stringify(message)}\n`);
    });
}

async function listVoices(signal) {
    return (await request({ op: 'list' }, signal)).voices;
}

// System.Speech appends about 0.75 seconds of silence, which would hold back the next line.
function trimSilence(wav) {
    const start = wav.indexOf('data') + 8;
    if (start < 44 || wav.readUInt16LE(34) !== 16 || wav.readUInt32LE(start - 4) !== wav.length - start) return wav;
    const frame = wav.readUInt16LE(32);
    let end = wav.length;
    while (end > start && Math.abs(wav.readInt16LE(end - 2)) < 200) end -= frame;
    end += Math.round(wav.readUInt32LE(24) * 0.12) * frame;
    if (end >= wav.length) return wav;
    const trimmed = Buffer.from(wav.subarray(0, end));
    trimmed.writeUInt32LE(end - 8, 4);
    trimmed.writeUInt32LE(end - start, start - 4);
    return trimmed;
}

async function synthesize(text, voice, rate, signal) {
    const data = await request({ op: 'speak', text, voice, rate, lang: t('lang.tag') }, signal);
    return trimSilence(Buffer.from(data.wav, 'base64'));
}

module.exports = { listVoices, synthesize, trimSilence, warmUp };
