'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { fail } = require('../maa/engine');
const { connectPage, listPages } = require('./page');
const { pageHands } = require('./index');
const { t } = require('../../i18n');

const OPEN_LIMIT_MS = 30_000;
// 端口由浏览器自己挑, 只对本机开放. 被别的窗口盖住时网页也照常运行.
// 新的数据目录里, Edge 默认会用 Windows 的账号自动登录, 所以要关掉 msImplicitSignin.
const FLAGS = ['--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-features=msImplicitSignin', '--window-size=1300,980',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];

function programs({ platform = process.platform, env = process.env } = {}) {
    if (platform === 'win32') {
        const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
        return ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].flatMap(name => roots.map(root => path.join(root, name)));
    }
    if (platform === 'darwin') return ['Google Chrome', 'Microsoft Edge', 'Chromium'].map(name => `/Applications/${name}.app/Contents/MacOS/${name}`);
    return ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'].map(name => `/usr/bin/${name}`);
}

async function start(args) {
    for (const file of programs()) {
        if (!await fs.stat(file).catch(() => null)) continue;
        const child = spawn(file, args, { detached: true, stdio: 'ignore' });
        await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
        return child.unref();
    }
    throw fail('NO_BROWSER', t('web.noBrowser'));
}

/**
 * 给 AI 单独开的浏览器. 它有自己的数据目录, 看不到用户平时那个浏览器里的登录和历史.
 * 服务退出时不关闭它, 服务重新启动后仍能找到打开着的网页.
 */
function createBrowser({ home, launch = start }) {
    const folder = path.join(home, 'browser');
    // 网页没有进程号, 各给一个不变的编号.
    const numbers = new Map();
    function numbered(id) {
        if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
        return numbers.get(id);
    }

    async function pages() {
        try {
            // 浏览器把端口和自己的编号写在数据目录里. 编号对不上说明它已经关了, 端口归了别的程序.
            const [port, own] = (await fs.readFile(path.join(folder, 'DevToolsActivePort'), 'utf8')).split('\n');
            const endpoint = `http://127.0.0.1:${Number(port)}`;
            const reply = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(3000) });
            if (new URL((await reply.json()).webSocketDebuggerUrl).pathname !== own.trim()) return [];
            return (await listPages(endpoint)).map(({ id, title, url }) => {
                const { host, pathname } = new URL(url);
                return { id, endpoint, window: { pid: numbered(id), title: title || host, site: host + pathname } };
            });
        } catch { return []; }
    }

    return {
        has: pid => [...numbers.values()].includes(pid),
        listWindows: async () => (await pages()).map(({ window }) => window),
        async createHands({ window }) {
            const page = (await pages()).find(item => item.window.pid === window.pid);
            if (!page) throw fail('WINDOW_GONE', t('web.gone'));
            return pageHands(await connectPage(page.endpoint, page.id));
        },
        async open(address) {
            if (!URL.canParse(address) || !/^https?:$/.test(new URL(address).protocol)) throw fail('BAD_ADDRESS', t('web.badAddress'));
            const before = new Set((await pages()).map(({ id }) => id));
            await launch([...FLAGS, `--user-data-dir=${folder}`, new URL(address).href]);
            for (const end = performance.now() + OPEN_LIMIT_MS; performance.now() < end; await wait(250)) {
                const page = (await pages()).find(({ id }) => !before.has(id));
                if (page) return page.window;
            }
            throw fail('NO_BROWSER', t('web.notOpened'));
        }
    };
}

module.exports = { createBrowser, programs, start };
