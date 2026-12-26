'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { ugmConfig, ugmActions } = require('./config');
const { openUgm } = require('./client');

const unit = value => Number.isFinite(value) && value >= 0 && value <= 1;
const positive = value => Number.isSafeInteger(value) && value > 0;
const clamp = value => Math.round(Math.min(1, value) * 10000) / 10000;

function labelsFrom(result) {
    if (!Array.isArray(result.items)) throw new Error('UGM 未返回 OCR 标签');
    const labels = [];
    for (const item of result.items) {
        const box = item?.bbox_normalized;
        if (!box || ![box.x, box.y, box.width, box.height, item.confidence].every(unit)) continue;
        const text = typeof item.text === 'string' && item.text.replace(/\s+/gu, ' ').trim().slice(0, 160);
        if (!text) continue;
        labels.push({
            text, confidence: item.confidence,
            x: clamp(box.x + box.width / 2), y: clamp(box.y + box.height / 2)
        });
        if (labels.length === 48) break;
    }
    return labels;
}

function frameBytes(frame) {
    const data = frame.image_base64;
    if (typeof data !== 'string' || data.length > 16 * 1024 * 1024 || !data.startsWith('iVBORw0KGgo') ||
        !positive(frame.width) || !positive(frame.height) || frame.width * frame.height > 20_000_000) {
        throw new Error('UGM 画面格式或尺寸无效');
    }
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length < 24 || bytes.readUInt32BE(16) !== frame.width || bytes.readUInt32BE(20) !== frame.height) {
        throw new Error('UGM 返回的图片与画面尺寸不一致');
    }
    return bytes;
}

function captureTag(result) {
    return result.verification_baseline_available === true && typeof result.capture_id === 'string' &&
        /^cap_[a-f0-9]{32}$/.test(result.capture_id) ? result.capture_id : null;
}

function confirmTarget(target, result) {
    const win = result?.window;
    if (result?.found !== true || !win || !positive(win.hwnd) || !positive(win.pid) ||
        win.process_name?.toLowerCase() !== target.process.toLowerCase() || win.title !== target.title ||
        !positive(win.client_width) || !positive(win.client_height) || !win.is_focused || win.is_minimized !== false) {
        throw new Error('未找到处于前台且与进程名和完整标题匹配的游戏窗口');
    }
}

function resolveAction(config, id, params) {
    const fields = params && typeof params === 'object' && !Array.isArray(params) ? Object.keys(params) : null;
    if (fields && !fields.length) {
        const rule = config.actions.find(item => item.id === id);
        if (rule) return rule;
    }
    if (config.allowPointer && id === 'tap' && fields?.length === 2 && fields.includes('x') && fields.includes('y')
        && unit(params.x) && unit(params.y)) return { type: 'click', label: '点击', x: params.x, y: params.y };
    throw new Error('UGM 动作或参数不在配置允许的范围内');
}

async function compare(client, baseline, signal) {
    if (!baseline) return 'unavailable';
    const result = await client.call('verify_state', { pre_capture_id: baseline, min_diff_ratio: 0.001 }, signal);
    if (result.details?.error || !unit(result.diff_ratio) || typeof result.verified !== 'boolean' ||
        result.details?.visual_change !== result.verified) return 'unavailable';
    return result.verified ? 'changed' : 'unchanged';
}

function createUgm(input, { home, mode } = {}, connectClient = openUgm) {
    const config = ugmConfig.parse(input);
    const fixture = config.target.type === 'fixture';
    const allowed = mode === 'player' ? ugmActions(config).map(action => action.id) : [];
    const dryRun = fixture || !allowed.length;
    const lifetime = new AbortController();
    const active = signal => signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
    let client;
    let latest;

    async function connect({ signal } = {}) {
        if (client) throw new Error('UGM 已连接');
        const current = active(signal);
        current.throwIfAborted();
        const connection = await connectClient({ home, fixture, dryRun, signal: current });
        try {
            current.throwIfAborted();
            if (!fixture) {
                const { title, process } = config.target;
                const result = await connection.call('get_game_window', {
                    window_title: title, process_name: process
                }, current);
                confirmTarget(config.target, result);
            }
            current.throwIfAborted();
            client = connection;
        } catch (error) {
            await connection.close();
            throw error;
        }
    }

    async function observe({ signal } = {}) {
        const current = active(signal);
        current.throwIfAborted();
        const prior = latest;
        latest = undefined;
        if (prior && await compare(client, prior.baseline, current) === 'unchanged') {
            current.throwIfAborted();
            latest = prior;
            return prior.sample;
        }

        // UGM stores a full verification frame before cropping its response. Request a tiny
        // preview for change detection, and only transfer a full PNG for an explicit capture.
        const start = await client.call('capture_screen', { roi: [0, 0, 0.002, 0.002] }, current);
        const baseline = captureTag(start);
        const roi = config.roi;
        const labels = config.ocr ? labelsFrom(await client.call('read_text', roi
            ? { roi: [roi.x, roi.y, roi.w, roi.h] } : {}, current)) : [];
        const inputMode = !allowed.length ? 'read-only' : fixture ? 'dry-run' : 'player';
        const sample = {
            scene: fixture ? 'UGM 静态测试图' : config.target.title,
            summary: labels.slice(0, 8).map(label => label.text).join(' · ').slice(0, 600) || '未读取到文字, 可按需取图',
            state: { source: config.target.type, inputMode, labels, baselineAvailable: !!baseline },
            actions: baseline ? [...allowed] : [],
            revision: randomUUID()
        };
        current.throwIfAborted();
        latest = { baseline, sample };
        return sample;
    }

    async function capture({ signal } = {}) {
        const current = active(signal);
        current.throwIfAborted();
        const prior = latest;
        const canAssociate = allowed.length && prior?.baseline &&
            await compare(client, prior.baseline, current) === 'unchanged';
        const frame = await client.call('capture_screen', {}, current);
        current.throwIfAborted();
        const bytes = frameBytes(frame);
        // Two 4K BGR frames exceed UGM's 32 MiB baseline cache. Once the previous view
        // is checked, retain the ID of the actual frame sent to the caller.
        if (canAssociate && latest === prior && captureTag(frame)) {
            latest = { ...prior, baseline: captureTag(frame) };
        }
        return bytes;
    }

    async function act(id, params = {}, { revision, signal } = {}) {
        const current = active(signal);
        current.throwIfAborted();
        if (!allowed.includes(id) || !latest?.baseline || revision !== latest.sample.revision) {
            throw new Error('UGM 为只读模式或当前观察已失效');
        }
        const action = resolveAction(config, id, params);
        const { baseline } = latest;
        latest = undefined;
        if (await compare(client, baseline, current) !== 'unchanged') {
            throw new Error('游戏画面或窗口已变化, 未发送动作');
        }
        current.throwIfAborted();
        const click = action.type === 'click';
        const response = click ? await client.call('click_target', {
            x: action.x, y: action.y, button: 'left', clicks: 1, dry_run: dryRun, verify: false
        }, current) : await client.call('press_keys', {
            keys: [action.key], duration_ms: 60, dry_run: dryRun
        }, current);
        const accepted = click ? response.status === 'success' && response.executed === !dryRun &&
            (!dryRun || response.evidence?.simulation_accepted === true) : response.success === true;
        if (!accepted || response.dry_run !== dryRun) throw new Error('UGM 未确认该操作, 请先重新观察');
        let verification = 'skipped';
        if (config.verify) {
            try {
                if (!fixture) await wait(120, undefined, { signal: current });
                verification = await compare(client, baseline, current);
            } catch {
                current.throwIfAborted();
                verification = 'unavailable';
            }
        }
        const description = {
            changed: '观察到画面变化', unchanged: '未观察到画面变化', unavailable: '无法复核画面', skipped: '未启用操作后复核'
        }[verification];
        const dispatch = fixture ? '仅演练, 未发送设备输入' : '已发送';
        return { summary: `${action.label} · ${dispatch} · ${description}`, dryRun, verification };
    }

    async function close() {
        lifetime.abort();
        latest = undefined;
        const connection = client;
        client = undefined;
        await connection?.close();
    }

    return { connect, observe, act, capture, close };
}

module.exports = { ugmConfig, ugmActions, createUgm };
