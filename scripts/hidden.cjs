'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const electron = require('electron');

const output = path.resolve(__dirname, '..', '.local', 'checks');

// Runs a check from tests/studio in Electron. The check itself keeps every window hidden and muted.
function runHidden(file, minutes) {
    fs.mkdirSync(output, { recursive: true });
    const env = { ...process.env, ALICEVTB_CHECK_DIR: output };
    // Without this a Claude Code started by the check would take itself for a part of the one that runs this script.
    for (const name of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_CODE_|ELECTRON_RUN_AS_NODE$)/.test(name)) delete env[name];
    const child = spawnSync(electron, [path.resolve(__dirname, '..', 'tests', 'studio', file), ...process.argv.slice(2)], {
        windowsHide: true, stdio: 'inherit', env, timeout: minutes * 60_000
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
}

module.exports = { runHidden };
