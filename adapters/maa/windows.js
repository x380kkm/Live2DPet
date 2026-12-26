'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { t } = require('../../i18n');

function shellPath() {
    const modern = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe');
    return fs.existsSync(modern) ? modern :
        path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

// MaaFramework 只给出句柄和标题, 没有进程号, 所以另外查询.
function readWindows(signal) {
    if (process.platform !== 'win32') return Promise.reject(new Error(t('hands.needsWindows')));
    const script = fs.readFileSync(path.join(__dirname, 'windows.ps1'), 'utf8');
    return new Promise((resolve, reject) => {
        execFile(shellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
            windowsHide: true, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024, signal
        }, (error, stdout) => {
            if (signal?.aborted) return reject(signal.reason);
            if (error) return reject(new Error(t('hands.noList'), { cause: error }));
            resolve(JSON.parse(stdout));
        });
    });
}

async function listWindows({ signal } = {}) {
    return (await readWindows(signal)).map(({ pid, title, width, height }) => ({ pid, title, width, height }));
}

function pickWindow(windows, { pid, title } = {}) {
    const matches = windows.filter(item => item.pid === pid && (title === undefined || item.title === title));
    if (matches.length === 1) return matches[0];
    throw Object.assign(new Error(t(matches.length ? 'hands.sameName' : 'hands.notFound')),
        { code: matches.length ? 'WINDOW_AMBIGUOUS' : 'WINDOW_GONE' });
}

const findWindow = async (window, signal) => pickWindow(await readWindows(signal), window);

module.exports = { listWindows, findWindow, pickWindow, shellPath };
