'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const electron = require('electron');

const output = path.resolve(__dirname, '..', '.local', 'checks');
fs.mkdirSync(output, { recursive: true });
const env = { ...process.env, ALICEVTB_CHECK_DIR: output };
if (process.argv.includes('--packaged')) {
    env.ALICEVTB_TEST_ASAR = path.resolve(__dirname, '..', 'dist', 'win-unpacked', 'resources', 'app.asar');
    if (!fs.existsSync(env.ALICEVTB_TEST_ASAR)) throw new Error('Build the application first.');
}
delete env.ELECTRON_RUN_AS_NODE;
for (const name of ['reader.cjs', 'realtime.cjs']) {
    const { status, error } = spawnSync(electron, [path.resolve(__dirname, '..', 'tests', 'studio', name)], { windowsHide: true, stdio: 'inherit', env, timeout: 240000 });
    if (error || status) throw error ?? new Error(`${name} failed`);
}
const child = spawnSync(electron, [path.resolve(__dirname, '..', 'tests', 'studio', 'run.cjs')], {
    windowsHide: true, stdio: 'inherit', env, timeout: 100000
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
