'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const release = require('./release.json');
const { t } = require('../../i18n');

// 模型随程序分发. 打包后框架读不了 asar 里的文件, 要用解开的那一份.
const MODEL = path.join(__dirname, 'ocr').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
const CAPTURE_LIMIT_MS = 3000;
const CLOSE_LIMIT_MS = 1000;

const fail = (code, message, extra) => Object.assign(new Error(message), { code }, extra);
const toArrayBuffer = buffer => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length);
const later = (ms, value) => new Promise(resolve => { setTimeout(resolve, ms, value).unref(); });
const succeeded = async job => (await job.wait()).succeeded;

let library;
function loadMaa() {
    if (library) return library;
    const maa = require('@maaxyz/maa-node');
    if (!maa.Win32Controller) throw fail('UNSUPPORTED', t('hands.windowsOnly'));
    // 它默认把错误写到标准输出, 而那里可能正用作 MCP 通信. 画面也不留在磁盘上.
    maa.Global.stdout_level = 'Off';
    maa.Global.save_on_error = false;
    return library = maa;
}

async function checkModel(folder = MODEL, files = release.ocr.files) {
    await Promise.all(Object.entries(files).map(async ([name, digest]) => {
        const data = await fs.readFile(path.join(folder, name)).catch(() => null);
        if (!data || createHash('sha256').update(data).digest('hex') !== digest) throw fail('NOT_INSTALLED', t('hands.noModel'));
    }));
}

/**
 * 对 MaaFramework 的薄封装. 图片都是 PNG. 画面坐标是缩放到短边 720 后的像素, 输入坐标是目标客户区的原始像素.
 * 不给 handle 时只能识别现成的图片.
 */
async function openEngine({ handle } = {}) {
    const maa = loadMaa();
    await checkModel();
    const { Win32Controller, Win32ScreencapMethod, Win32InputMethod } = maa;
    const resource = new maa.Resource();
    const tasker = new maa.Tasker();
    const open = [tasker, resource];
    const busy = new Set();
    let closed = false;
    // 所有对框架的调用都从这里走, 关闭时才知道还有哪些没有结束.
    function run(start) {
        if (closed) return Promise.reject(fail('CLOSED', t('hands.closed')));
        const result = start().finally(() => busy.delete(result));
        busy.add(result);
        return result;
    }
    async function close() {
        closed = true;
        // 仍被占用的对象不能销毁, 宁可留到进程结束.
        const free = await Promise.race([Promise.allSettled([...busy]).then(() => true), later(CLOSE_LIMIT_MS, false)]);
        if (free) for (const item of open.splice(0)) item.destroy();
    }

    // 显卡留给游戏. 小块图片用 CPU 也更快.
    resource.inference_execution_provider = 'CPU';
    if (!await run(() => succeeded(resource.post_ocr_model(MODEL)))) {
        await close();
        throw fail('NOT_INSTALLED', t('hands.noModel'));
    }
    tasker.resource = resource;

    let eyes, fingers;
    if (handle) {
        // FramePool 在画面静止或窗口不可见时每张等 2 秒, 并返回变化之前的旧图, 所以不用.
        eyes = new Win32Controller(handle, Win32ScreencapMethod.PrintWindow, '0', '0');
        // 截图和输入各用一个控制器, 截图卡住时仍然可以松手.
        // PostMessage 被系统拦截时会报告失败. SendMessage 不会, 目标卡住时还会一直等.
        fingers = new Win32Controller(handle, '0', Win32InputMethod.PostMessage, Win32InputMethod.PostMessage);
        open.push(eyes, fingers);
        if (!await run(() => succeeded(eyes.post_connection())) || !await run(() => succeeded(fingers.post_connection()))) {
            await close();
            throw fail('NO_PICTURE', t('hands.noCapture'));
        }
        tasker.controller = eyes;
    }

    const alive = () => !!fingers?.connected;
    // 目标卡住时截图会一直等. 到时先放弃, 那次截图仍在后台等它恢复.
    async function inTime(work) {
        const result = await Promise.race([work, later(CAPTURE_LIMIT_MS)]);
        if (!alive()) throw fail('WINDOW_GONE', t('hands.gone'));
        if (result === undefined) throw fail('NO_PICTURE', t('hands.frozen'));
        return result;
    }

    // 模板名和识别记录由整个 tasker 共用, 只能逐个识别.
    let last = Promise.resolve();
    function recognize(post, patch, signal) {
        const work = last.then(() => run(async () => {
            // 没有人再等的识别不必做. 电脑忙时它们会越积越多, 拖慢后面的每一次.
            signal?.throwIfAborted();
            if (patch) resource.override_image('patch', toArrayBuffer(patch));
            const task = await post().wait().get();
            const found = task?.nodes.length ? tasker.node_detail(task.nodes[0])?.reco?.detail?.all : null;
            tasker.clear_cache();
            return found?.map(({ box: [x, y, w, h], score, text }) => ({ x, y, w, h, score, text }));
        }));
        last = work.catch(() => {});
        return work;
    }
    async function onImage(type, param, image, patch, signal) {
        const found = await recognize(() => tasker.post_recognition(type, param, toArrayBuffer(image)), patch, signal);
        if (!found) throw fail('NO_PICTURE', t('hands.unread'));
        return found;
    }
    const byLook = { template: ['patch'], threshold: [0.5] };

    let shooting;
    let shotMs = 40;
    let pressMs = 25;
    return {
        alive, close,
        // 从决定按下到目标收到按下的时间. 平时是框架固定的两次等待, 电脑很忙时会长得多.
        get pressMs() { return pressMs; },
        read: (image, signal) => onImage('OCR', {}, image, undefined, signal),
        match: (image, patch) => onImage('TemplateMatch', byLook, image, patch),
        // 在一张新画面的 area 里找一小块. 画面不经过 PNG 往返, 比先截图再找快一半.
        async track(patch, { x, y, w, h }) {
            const node = { recognition: 'TemplateMatch', ...byLook, roi: [x, y, w, h], action: 'DoNothing',
                timeout: 0, rate_limit: 0, pre_delay: 0, post_delay: 0 };
            let start;
            const work = recognize(() => {
                // 前面可能还有别的识别在排队, 轮到时才算开始.
                start = performance.now();
                return tasker.post_task('Track', { Track: node });
            }, patch);
            const found = await inTime(work.then(items => items ?? []));
            // 框架不提供截图时刻, 按最近一次单独截图的耗时估计.
            return { found, at: start + Math.min(shotMs, (performance.now() - start) * 0.9) };
        },
        async capture() {
            const start = performance.now();
            shooting ??= run(() => succeeded(eyes.post_screencap())).finally(() => { shooting = undefined; });
            const taken = await inTime(shooting);
            const at = performance.now();
            if (!taken) throw fail('NO_PICTURE', t('hands.noCapture'));
            shotMs = at - start;
            const [width, height] = eyes.resolution;
            return { png: Buffer.from(eyes.cached_image), at, client: { width, height } };
        },
        // 桌面窗口的触点编号就是鼠标键: 0 左键, 1 右键, 2 中键.
        async down(x, y, contact = 0) {
            const start = performance.now();
            const done = await run(() => succeeded(fingers.post_touch_down(contact, x, y, 1)));
            pressMs = Math.max(performance.now() - start, pressMs * 0.7);
            return done;
        },
        move: (x, y, contact = 0) => run(() => succeeded(fingers.post_touch_move(contact, x, y, 1))),
        up: (contact = 0) => run(() => succeeded(fingers.post_touch_up(contact))),
        keyDown: code => run(() => succeeded(fingers.post_key_down(code))),
        keyUp: code => run(() => succeeded(fingers.post_key_up(code))),
        type: text => run(() => succeeded(fingers.post_input_text(text)))
    };
}

module.exports = { openEngine, checkModel, fail };
