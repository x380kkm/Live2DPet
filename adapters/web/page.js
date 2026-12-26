'use strict';

const { setTimeout: wait } = require('node:timers/promises');
const { fail } = require('../maa/engine');
const reader = require('./reader');
const { createCamera } = require('./camera');

const CALL_LIMIT_MS = 15_000;
// 读取失败可以重试, 不必像输入那样久等.
const READ_LIMIT_MS = 8000;
const FIRST_LIMIT_MS = 45_000;
// 断线时读取最多等这么久就如实报告. 重连在背后继续.
const OFFLINE_LIMIT_MS = 10_000;
// 写好的回答只留给紧接着弹出的那个框.
const ANSWER_LIMIT_MS = 5000;

async function listPages(endpoint) {
    const reply = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(10_000) });
    return (await reply.json()).filter(item => item.type === 'page' && /^https?:/.test(item.url));
}

function openSocket(url) {
    const socket = new WebSocket(url);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { socket.close(); reject(new Error('连接浏览器页面超时')); }, 10_000);
        socket.addEventListener('open', () => { clearTimeout(timer); resolve(socket); }, { once: true });
        socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('无法连接浏览器页面')); }, { once: true });
    });
}

/**
 * 通过调试协议使用浏览器中的一个页面, 不写 target 时用第一个. 只连接本机端口, 远端浏览器先经 SSH 转发过来.
 * 连接断开时一直重连同一个页面. 读取会稍等并重试, 输入直接失败, 绝不补发.
 */
async function connectPage(endpoint, target) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) throw fail('BAD_ENDPOINT', '浏览器地址须为本机端口');
    const pending = new Map();
    let notices = [];
    let reply;
    let dragged;
    let count = 0, socket, world, linking, closed = false, gone = false, reconnects = -1, lostAt = performance.now();
    const offline = () => fail('NO_PICTURE', `连不上浏览器已经 ${Math.round((performance.now() - lostAt) / 1000)} 秒, 正在自动重连, 连上后接着用同一个页面`);

    function drop(reason) {
        for (const { reject, timer } of pending.values()) {
            clearTimeout(timer);
            // 已经交给连接的输入可能生效了, 不能当作没有发出.
            reject(fail('NO_PICTURE', reason, { delivered: true }));
        }
        pending.clear();
    }
    function send(method, params = {}, limitMs = CALL_LIMIT_MS) {
        if (gone || closed) return Promise.reject(fail('WINDOW_GONE', '浏览器页面已经关闭'));
        if (socket?.readyState !== WebSocket.OPEN) return Promise.reject(offline());
        return new Promise((resolve, reject) => {
            const id = ++count;
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(fail('NO_PICTURE', '浏览器没有及时响应, 可能是网络不稳或电脑太忙', { delivered: true }));
            }, limitMs);
            pending.set(id, { resolve, reject, timer });
            socket.send(JSON.stringify({ id, method, params }));
        });
    }
    function onMessage({ data }) {
        const { id, result, error, method, params } = JSON.parse(data);
        // 弹出的对话框会冻结页面, 所以马上处理. 确认框一律取消, 清空存档之类的事因此不会通过.
        if (method === 'Page.javascriptDialogOpening') {
            const { type, message } = params, said = message.replace(/\s+/gu, ' ').slice(0, 120);
            // 只有问一句话, 而且这一步写好了回答, 才会填上去.
            const text = type === 'prompt' && reply?.until > performance.now() ? reply.text : undefined;
            const about = { alert: `网页弹出了提示框 "${said}"`, prompt: `网页弹出框问 "${said}", 已自动取消. 要回答就在这一步写 answer` }[type] ?? `网页弹出了确认框 "${said}", 已自动取消`;
            notices = [...notices, text === undefined ? about : `网页弹出框问 "${said}", 已填 "${text}"`].slice(-3);
            if (text !== undefined) reply = undefined;
            send('Page.handleJavaScriptDialog', text === undefined ? { accept: false } : { accept: true, promptText: text }).catch(() => {});
        }
        // 网页自己的拖放开始了. 之后的移动和松手要用另一套消息.
        if (method === 'Input.dragIntercepted') dragged = params.data;
        const call = pending.get(id);
        if (!call) return;
        pending.delete(id);
        clearTimeout(call.timer);
        if (error) call.reject(new Error(error.message));
        else call.resolve(result);
    }
    async function open() {
        const pages = await listPages(endpoint);
        const page = target ? pages.find(item => item.id === target) : pages[0];
        if (!page) throw fail('WINDOW_GONE', '浏览器中没有打开的页面');
        const url = new URL(page.webSocketDebuggerUrl);
        url.host = new URL(endpoint).host;
        const next = await openSocket(url);
        if (closed) return next.close();
        target = page.id;
        socket = next;
        world = undefined;
        next.addEventListener('message', onMessage);
        next.addEventListener('close', () => {
            if (socket !== next) return;
            lostAt = performance.now();
            drop('与浏览器的连接断了');
            void link();
        });
        void send('Input.setInterceptDrags', { enabled: true }).catch(() => {});
        try { await send('Page.enable'); }
        catch (error) {
            next.close();
            throw error;
        }
    }
    // 浏览器答复没有这个页面才算关闭. 连不上可能只是网络断了, 所以不设期限.
    function link(limitMs = Infinity) {
        return linking ??= (async () => {
            const end = performance.now() + limitMs;
            while (!closed) {
                try { await open(); reconnects++; return; }
                catch (error) {
                    if (error.code === 'WINDOW_GONE' || performance.now() > end) { gone = true; return; }
                }
                await wait(1000);
            }
        })().finally(() => { linking = undefined; });
    }
    async function patiently(run) {
        for (let left = 1; ; left--) {
            try { return await run(); }
            catch (error) {
                if (!left || error.code !== 'NO_PICTURE') throw error;
                await Promise.race([linking, wait(OFFLINE_LIMIT_MS, undefined, { ref: false })]);
                if (linking) throw offline();
            }
        }
    }
    async function evaluate(expression, contextId) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, contextId }, READ_LIMIT_MS);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
    }
    // 读取文字的代码放在独立的脚本环境里. 页面刷新后要重新放一次.
    async function prepare() {
        const { frameTree } = await send('Page.getFrameTree');
        const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'alice' });
        await evaluate(`globalThis.reader = ${reader.source}; 0`, executionContextId);
        return executionContextId;
    }
    const read = (method, ...args) => patiently(() => readOnce(method, ...args));
    async function readOnce(method, ...args) {
        for (let left = 1; ; left--) {
            const mine = world ??= prepare();
            try { return await evaluate(`reader.${method}(${args.map(value => JSON.stringify(value)).join()})`, await mine); }
            catch (error) {
                if (world === mine) world = undefined;
                if (!left || !/context/i.test(error.message)) throw error;
            }
        }
    }
    await link(FIRST_LIMIT_MS);
    const { ratio, ...size } = await patiently(() => evaluate('({ width: innerWidth, height: innerHeight, ratio: devicePixelRatio })'));
    const camera = createCamera({ send, size, ratio });
    return {
        send, read, evaluate: expression => patiently(() => evaluate(expression)), alive: () => !gone && !closed, reconnects: () => reconnects,
        // 发生过的事, 只告诉一次.
        notices() {
            const list = notices;
            notices = [];
            return list;
        },
        // 接下来网页弹出框问一句话时, 填上这个.
        answering(text) { reply = { text, until: performance.now() + ANSWER_LIMIT_MS }; },
        dragging: () => dragged,
        dropped() { dragged = undefined; },
        close() { closed = true; socket?.close(); drop('连接已关闭'); },
        size,
        title: () => patiently(() => evaluate('document.title')),
        address: () => patiently(() => evaluate('location.host + location.pathname')),
        photo: options => patiently(() => camera.photo(options)),
        pixels: (area, columns) => patiently(() => camera.pixels(area, columns))
    };
}

module.exports = { connectPage, listPages };
