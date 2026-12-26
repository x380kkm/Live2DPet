'use strict';

const sharp = require('sharp');

// 整窗截图超过这么久算慢. 窗口没有显示出来时, 浏览器大约要等三秒才交出画面.
const SLOW_MS = 1500;
const WHOLE_LIMIT_MS = 5000;
const RETRY_MS = 60_000;
const WHOLE = { x: 0, y: 0, w: 1, h: 1 };

// 从截图里取出一处, 缩放成 `wide` 点宽. `exact` 时不锐化, 免得边上多出原来没有的颜色.
async function cut(bytes, { x, y, w, h }, wide, exact) {
    const image = sharp(bytes), { width, height } = await image.metadata();
    const left = Math.min(width - 1, Math.round(x * width)), top = Math.min(height - 1, Math.round(y * height));
    const region = { left, top, width: Math.max(1, Math.min(width - left, Math.round(w * width))), height: Math.max(1, Math.min(height - top, Math.round(h * height))) };
    return image.extract(region).resize({ width: Math.max(1, Math.round(wide)), kernel: exact ? 'linear' : 'lanczos3' });
}

/**
 * 给浏览器里的网页拍照. 让浏览器只截一处时, 它会临时把窗口里的网页改成那么大: 看直播或录像的人会看到画面缩进角落, 网页静止时还一直停在那里.
 * 所以截下整个窗口, 自己裁. 没有显示出来的窗口和很慢的网络上整窗要好几秒, 连着两次都慢就只截一处.
 */
function createCamera({ send, size, ratio, slowMs = SLOW_MS, retryMs = RETRY_MS }) {
    let slow = 0, tried = 0;

    // 最小化的窗口可能一直不交出画面. 那时没有结果, 由调用的地方换一种截法.
    async function whole() {
        tried = performance.now();
        const late = () => performance.now() - tried > slowMs;
        try {
            const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90 }, WHOLE_LIMIT_MS);
            slow = late() ? slow + 1 : 0;
            return Buffer.from(data, 'base64');
        } catch (error) {
            if (!late()) throw error;
            slow = 2;
        }
    }
    // 浏览器从网页的最上面算起, 所以要加上已经滚过去的部分. `scale` 是一个网页像素画成几个点.
    async function part({ x, y, w, h }, scale, exact) {
        let { cssVisualViewport: { pageX, pageY }, cssLayoutViewport: { clientWidth } } = await send('Page.getLayoutMetrics');
        // 万一上次临时改过的大小没有改回来, 之后的坐标和颜色全是错的.
        if (clientWidth < size.width / 2) {
            await send('Emulation.clearDeviceMetricsOverride');
            ({ cssVisualViewport: { pageX, pageY } } = await send('Page.getLayoutMetrics'));
        }
        const clip = { x: pageX + x * size.width, y: pageY + y * size.height, width: w * size.width, height: h * size.height, scale: scale / ratio };
        const { data } = await send('Page.captureScreenshot', { ...(exact ? { format: 'png', optimizeForSpeed: true } : { format: 'webp', quality: 90 }), clip });
        return Buffer.from(data, 'base64');
    }
    async function shoot(area, scale, { patient, exact } = {}) {
        const wide = scale * area.w * size.width;
        const all = slow < 2 || (patient && performance.now() - tried > retryMs) ? await whole() : undefined;
        if (all) return cut(all, area, wide, exact);
        return cut(await part(area, scale, exact), WHOLE, wide, exact);
    }
    // 一次只拍一张. 同时只截一处两次, 后一次会把前一次临时改过的大小当成原来的.
    let last = Promise.resolve();
    function capture(...input) {
        const job = last.then(() => shoot(...input));
        last = job.catch(() => {});
        return job;
    }
    // 图片大约这么宽时, 一个网页像素画成几个点.
    const fitting = ({ w, h }, wide) => Math.min(wide / (w * size.width), wide / 1.2 / (h * size.height));
    return {
        // 整个窗口按网页的尺寸取, 高分屏也一样, 够看清文字. 只看一处时放大到差不多整张图那么宽, 很小的地方也看得清.
        async photo({ area, wide } = {}) {
            const scale = area ? Math.min(24, fitting(area, wide ?? 1200)) : Math.min(1, fitting(WHOLE, wide ?? size.width));
            return (await capture(area ?? WHOLE, scale, { patient: true })).webp({ quality: wide ? 70 : 90, effort: 1 }).toBuffer();
        },
        // 一小块画面的颜色, 每个点三个数. 只取需要的大小, 一秒可以取好几次.
        async pixels(area, columns) {
            const image = await capture(area, Math.min(1, columns / (area.w * size.width)), { exact: true });
            const { data, info: { width, height } } = await image.removeAlpha().raw().toBuffer({ resolveWithObject: true });
            return { width, height, data };
        }
    };
}

module.exports = { createCamera };
