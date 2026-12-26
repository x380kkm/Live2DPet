'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const messages = {
    unavailable: '无法启动 Windows 离线语音识别, 可改用文字输入',
    language: '缺少所选语言的 Windows 离线识别器, 可改用文字输入',
    wave: '无法识别该 WAV 文件',
    device: '麦克风不可用, 请检查 Windows 输入设备和麦克风权限',
    recognition: '语音识别意外中断, 可重试或改用文字输入'
};

function openEngine(request, { ready, result, end }) {
    if (process.platform !== 'win32') throw new Error(messages.unavailable);
    const modern = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7');
    const legacy = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const hasModern = ['pwsh.exe', 'System.Speech.dll'].every(file => fs.existsSync(path.join(modern, file)));
    const script = fs.readFileSync(path.join(__dirname, 'recognize.ps1'), 'utf8');
    const child = spawn(hasModern ? path.join(modern, 'pwsh.exe') : legacy,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'ignore']
        });

    let closed = false;
    let started = false;
    let pending = '';
    let timer = setTimeout(() => finish('离线识别器启动超时, 可改用文字输入'), 12_000);
    function stop() {
        closed = true;
        clearTimeout(timer);
        child.kill();
    }
    function finish(message) {
        if (closed) return;
        stop();
        end(message ? new Error(message) : null);
    }
    function accept(packet) {
        if (packet.type === 'error') return finish(messages[packet.code] || messages.unavailable);
        if (packet.type === 'done') return finish();
        if (packet.type === 'ready' && !started) {
            started = true;
            clearTimeout(timer);
            if (!request.continuous) {
                timer = setTimeout(() => finish('未能及时识别语音, 请重试'), 25_000);
            }
            ready();
        } else if (packet.type === 'result' && started && typeof packet.text === 'string' &&
            Number.isFinite(packet.confidence)) {
            const text = packet.text.trim();
            if (text) result({ text, confidence: Math.max(0, Math.min(1, packet.confidence)) });
        } else {
            finish(messages.recognition);
        }
    }
    function failed() { finish(started ? messages.recognition : messages.unavailable); }
    child.once('error', failed);
    child.once('close', failed);
    child.stdin.on('error', failed);
    child.stdout.on('error', failed);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
        if (closed) return;
        pending += chunk;
        if (pending.length > 64 * 1024) return failed();
        let boundary;
        while (!closed && (boundary = pending.indexOf('\n')) >= 0) {
            const line = pending.slice(0, boundary);
            pending = pending.slice(boundary + 1);
            let packet;
            try {
                packet = JSON.parse(line);
            } catch {
                return failed();
            }
            accept(packet);
        }
    });
    child.stdin.end(`${JSON.stringify({ ...request, parent: process.pid })}\n`);
    return stop;
}

module.exports = { openEngine };
