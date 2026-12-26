'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');

// 默认放在屏幕可见范围之外. 只有明确传入 x 和 y 才会出现在屏幕上.
const outside = -6000;

function hostPath() {
    const modern = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe');
    return fs.existsSync(modern) ? modern :
        path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

async function openTestWindow({
    title = 'AliceVTB 测试窗口', log, x = outside, y = outside, animated = true, speed = 1, dpiAware = true, host = hostPath()
} = {}) {
    if (process.platform !== 'win32') throw new Error('测试窗口需要 Windows');
    const file = path.resolve(log || path.join(os.tmpdir(), `alicevtb-window-${randomUUID()}.jsonl`));
    const script = fs.readFileSync(path.join(__dirname, 'window.ps1'), 'utf8');
    const child = spawn(host, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
    });
    let problem = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { problem += chunk; });
    child.stdin.on('error', () => {});
    const exited = new Promise(resolve => child.once('close', resolve).once('error', resolve));

    async function close() {
        // 关闭标准输入即请求窗口自行退出, 日志因此完整.
        child.stdin.end();
        const timer = setTimeout(() => child.kill(), 3000);
        await exited;
        clearTimeout(timer);
    }

    const settings = { source: path.join(__dirname, 'window.cs'), log: file, title, x, y, animated, speed, dpiAware };
    child.stdin.write(`${JSON.stringify(settings)}\n`);
    let timer;
    const line = await Promise.race([
        new Promise(resolve => createInterface({ input: child.stdout }).once('line', resolve)),
        exited.then(() => null),
        new Promise(resolve => { timer = setTimeout(resolve, 30_000, null); })
    ]);
    clearTimeout(timer);
    if (!line) {
        await close();
        throw new Error(`测试窗口没有启动: ${problem.trim().slice(0, 600) || '等待超时'}`);
    }
    return {
        ...JSON.parse(line), log: file, close,
        events: () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(item => JSON.parse(item))
    };
}

module.exports = { openTestWindow };

if (require.main === module) {
    openTestWindow().then(window => {
        console.log(JSON.stringify({ pid: window.pid, title: window.title, log: window.log }));
        process.once('SIGINT', () => window.close());
    }).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
