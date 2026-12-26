'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { t } = require('../../i18n');

const PING_MS = 5000;
// What a program hears about its own mistakes. The gaps are filled in where the mistake is found.
const words = () => Object.fromEntries(['unknown', 'none', 'inside', 'insideLine', 'repair', 'syntax', 'endless']
    .map(name => [name, t(`script.${name}`, '{0}', '{1}', '{2}')]));

/**
 * Runs a small program written by the AI in a thread of its own. `calls` are the only things it can do.
 * Returns the function that ends it. `onEnd` is called exactly once with the way it ended.
 */
function startScript({ code, args = {}, tools = {}, calls, limitMs, onLog, onEnd }) {
    const worker = new Worker(path.join(__dirname, 'script-worker.js'), {
        workerData: { code, args: JSON.stringify(args), tools, words: words() }, env: {}, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 64 }
    });
    let over = false;
    let silent = 0;
    const limit = setTimeout(() => end({ state: 'timeout' }), limitMs);
    // A loop that never waits would occupy a processor until the time is up.
    const watch = setInterval(() => {
        if (++silent > 2) return end({ state: 'failed', error: t('script.stuck') });
        worker.postMessage('ping');
    }, PING_MS);
    limit.unref();
    watch.unref();

    function end(outcome) {
        if (over) return;
        over = true;
        clearTimeout(limit);
        clearInterval(watch);
        void worker.terminate();
        onEnd(outcome);
    }
    async function answer({ id, name, args }) {
        if (name === 'log') return onLog(args.text);
        if (name === 'done') return end({ state: 'done', ...args });
        if (name === 'failed') return end({ state: 'failed', ...args, ...(args.line ? { error: t('script.line', args.line, args.error) } : {}) });
        let reply;
        try { reply = { id, value: await calls[name](args) }; }
        catch (error) { reply = { id, error: error.message }; }
        if (!over) worker.postMessage(JSON.stringify(reply));
    }
    worker.on('message', lines => {
        silent = 0;
        if (lines === 'pong') return;
        for (const line of lines.split('\n')) if (!over) void answer(JSON.parse(line));
    });
    worker.once('error', error => end({ state: 'failed', error: t(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'script.memory' : 'script.broken') }));
    worker.once('exit', () => end({ state: 'failed', error: t('script.crashed') }));
    return end;
}

module.exports = { startScript };
