'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const output = path.join(root, '.local', 'checks');
fs.mkdirSync(output, { recursive: true });
const temp = fs.mkdtempSync(path.join(output, 'portable-'));
const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp };
delete env.ELECTRON_RUN_AS_NODE;
const source = process.argv.includes('--source');
const exe = source ? require('electron') : path.join(root, 'dist', 'AliceVTB.exe');
const args = source ? [root, '--self-test'] : ['--self-test'];
const child = spawnSync(exe, args, { env, windowsHide: true, stdio: 'inherit', timeout: 100000 });
if (child.error) throw child.error;
const reports = fs.readdirSync(temp).filter(name => name.startsWith('alicevtb-check-'));
assert.equal(reports.length, 1, `No unique diagnostic directory in ${temp} (exit ${child.status})`);
const home = path.join(temp, reports[0]);
const report = JSON.parse(fs.readFileSync(path.join(home, 'self-test.json'), 'utf8'));
assert(!report.error, report.error);
assert.equal(child.status, 0);
assert.equal(report.packaged, !source);
assert.equal(report.version, require('../package.json').version);
assert(report.readOnly && report.choice && report.frameWidth === 128 && report.profiles >= 4 && report.classicTools >= 21);
assert.deepEqual(report.tools, ['act', 'look', 'say', 'script', 'table']);
if (process.platform === 'win32') assert.equal(report.recognized, '领取奖励');
for (const name of ['runtime.json', 'control.json']) {
    assert(!fs.existsSync(path.join(home, name)), 'Service did not release its credentials');
}
console.log(`Verified ${path.basename(exe)} entry, renderer, text recognition, ${report.tools.length} MCP tools, ${report.classicTools} classic ones and clean shutdown.`);
