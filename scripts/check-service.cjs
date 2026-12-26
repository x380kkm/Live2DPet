'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { once } = require('node:events');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const output = path.join(root, '.local', 'checks');

async function run() {
    await fs.mkdir(output, { recursive: true });
    const home = await fs.mkdtemp(path.join(output, 'service-'));
    const env = { ...process.env, ALICEVTB_HOME: home, TEMP: home, TMP: home };
    delete env.ELECTRON_RUN_AS_NODE;
    const source = process.argv.includes('--source');
    const executable = source ? require('electron') : path.join(root, 'dist', 'AliceVTB.exe');
    const service = spawn(executable, [...(source ? [root] : []), '--service', '--classic'], { windowsHide: true, stdio: 'inherit', env });
    const stopped = once(service, 'exit');
    const client = path.join(home, 'bin', 'alice.cjs');
    async function cli(...args) {
        const { stdout, stderr } = await promisify(execFile)(process.execPath, [client, ...args], {
            env, windowsHide: true, timeout: 10000, encoding: 'utf8'
        });
        assert.equal(stderr, '');
        return JSON.parse(stdout);
    }
    try {
        for (let i = 0; i < 400; i++) {
            if (service.exitCode !== null) throw new Error(`Unexpected service exit ${service.exitCode}`);
            if (await fs.stat(client).catch(() => null)) break;
            await wait(100);
        }
        const status = await cli('status');
        assert.equal(status.control, false);
        assert.equal(status.stage.mode, 'events');
        assert.equal(status.input.state, 'stopped');
        assert.equal((await cli('avatar', 'set', '{"character":"Alice Test","provider":"mute"}')).character, 'Alice Test');
        const choice = await cli('panel', '@' + path.join(root, 'examples', 'panels', 'coach.json'));
        assert.equal(choice.display, 'events');
        await cli('choose', 'coach', 'hint', String(choice.revision));
        const events = await cli('events', JSON.stringify({ after: choice.latest, interactionsOnly: true }));
        assert.equal(events.events[0].buttonId, 'hint');
        assert.equal(events.events[0].source, 'cli');
        assert.deepEqual((await cli('panel')).panels, []);
        const answer = await cli('ask', '测试问题');
        await cli('answer', answer.id, '只返回文字');
        assert.equal((await cli('status')).pendingQuestions, 0);
    } finally {
        if (service.exitCode === null) {
            await cli('quit');
            const timeout = setTimeout(() => { if (service.exitCode === null) service.kill(); }, 30000);
            try { assert.equal((await stopped)[0], 0); } finally { clearTimeout(timeout); }
        }
    }
    for (const file of ['runtime.json', 'control.json']) await assert.rejects(fs.stat(path.join(home, file)), { code: 'ENOENT' });
    console.log('Verified headless app entry, standalone CLI, choice and reply events, shutdown and credential removal.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
