'use strict';

// 整个函数在网页里运行, 位于独立的脚本环境, 不接触游戏自己的变量.
// 它读取真正看得见的文字和位置, 并记住最近几次的元素, 布局移动后仍能找到同一个目标.
function install() {
    const KEPT_FRAMES = 12;
    const DISABLED = '.disabled, [disabled], [aria-disabled="true"]';
    const LINK = 'a, button, [role="button"]';
    const frames = new Map();
    const session = Math.random().toString(16).slice(2, 8);
    let count = 0;
    // 右键菜单是浏览器自己的窗口, 打开后会挡住后面的操作. 游戏自己仍然收得到右键.
    addEventListener('contextmenu', event => event.preventDefault());

    const tidy = text => text.replace(/\s+/gu, ' ').trim();
    const plain = text => text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
    // 数量和价格会变, 去掉数字后仍相同的才是同一个按钮.
    const wording = text => plain(text).replace(/[\d.,:/%+-]+[kmgt]?/gu, '#');
    const join = (a, b) => a ? {
        left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom)
    } : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };

    function share({ left, top, right, bottom }) {
        const x = Math.max(0, left / innerWidth), y = Math.max(0, top / innerHeight);
        return { x, y, w: Math.min(1, right / innerWidth) - x, h: Math.min(1, bottom / innerHeight) - y };
    }
    function inView({ left, top, right, bottom, width, height }) {
        const w = Math.min(right, innerWidth) - Math.max(left, 0), h = Math.min(bottom, innerHeight) - Math.max(top, 0);
        return w > 0 && h > 0 && w * h >= width * height / 2;
    }

    // 滚动到了容器外面. 绝对定位的元素只受它所依附的那一层裁剪, 中间的容器不算.
    function clipped(element, x, y) {
        let { position } = getComputedStyle(element);
        for (let at = element.parentElement; at && at !== document.body && position !== 'fixed'; at = at.parentElement) {
            const style = getComputedStyle(at);
            if (position === 'absolute' && style.position === 'static') continue;
            const { left, top, right, bottom } = at.getBoundingClientRect();
            if (style.overflow !== 'visible' && (x < left || x > right || y < top || y > bottom)) return true;
            position = style.position;
        }
        return false;
    }
    function hidden(element, x, y) {
        // 不接收鼠标的提示框查不到, 只能看它有没有被裁掉.
        if (getComputedStyle(element).pointerEvents === 'none') return clipped(element, x, y);
        const top = document.elementFromPoint(x, y);
        if (top && element.contains(top)) return false;
        return !top || !top.contains(element) || clipped(element, x, y);
    }
    const pressable = element => element.closest(`${LINK}, [onclick], .btn`);

    // 整个可以点的元素算一项. 其他文字按所在的那一行合并, 例如名称, 数量和上限.
    function unitOf(element, line) {
        let button = pressable(element);
        for (let at = button ? null : element; at && at !== document.body; at = at.parentElement) {
            if (getComputedStyle(at).cursor === 'pointer') button = at;
            else if (button) break;
        }
        if (button) {
            const { width, height } = button.getBoundingClientRect();
            if (width * height < innerWidth * innerHeight / 5) return { unit: button, button: true };
        }
        let unit = element;
        for (let at = element.parentElement; at && at !== document.body; at = at.parentElement) {
            const { width, height } = at.getBoundingClientRect();
            if (height > line * 1.9 || width > innerWidth * 0.45) break;
            unit = at;
        }
        // 一段里有好几行时, 名称和它后面的数字常在不同的元素里, 要按看得见的那一行合在一起.
        let flow = element;
        while (['inline', 'contents'].includes(getComputedStyle(flow).display) && flow.parentElement) flow = flow.parentElement;
        return flow.getBoundingClientRect().height > line * 1.9 ? { unit: flow, lines: true } : { unit };
    }

    function read() {
        const units = new Map(), items = [];
        const range = document.createRange();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = tidy(node.data);
            const element = node.parentElement;
            if (!text || !element || element.closest('script, style, noscript, select, textarea')) continue;
            // 单独的符号大多是分隔线, 除非是单位, 或者是按钮上的加减号.
            if (!/[\p{L}\p{N}\p{Sc}%‰°]/u.test(text) && !pressable(element)) continue;
            range.selectNodeContents(node);
            const [first] = range.getClientRects();
            const place = range.getBoundingClientRect();
            if (!first || !inView(place) || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
            if (hidden(element, first.left + first.width / 2, first.top + first.height / 2)) continue;
            const { unit, button, lines } = unitOf(element, first.height);
            const middle = first.top + first.height / 2;
            if (!units.has(unit)) units.set(unit, []);
            let item = units.get(unit).find(known => !lines || Math.abs(known.middle - middle) < first.height * 0.6);
            if (!item) {
                item = { element: unit, button, middle, parts: [] };
                units.get(unit).push(item);
                items.push(item);
            }
            item.parts.push(text);
            item.place = join(item.place, place);
        }
        return items.map(({ element, button, parts, place }) => ({
            element, text: parts.join(' ').slice(0, 160), box: share(button ? element.getBoundingClientRect() : place),
            // 灰色按钮里的小链接有自己的用处, 例如减少一个.
            off: !!(element.matches(LINK) ? element.matches(DISABLED) : element.closest(DISABLED))
        }));
    }

    // 图片, 选中状态和颜色没有文字, 只能从元素的样子看出变化. 画布缩成很小的一张再比.
    const thumb = Object.assign(document.createElement('canvas'), { width: 12, height: 12 }).getContext('2d', { willReadFrequently: true });
    function drawn(canvas) {
        try {
            thumb.clearRect(0, 0, 12, 12);
            thumb.drawImage(canvas, 0, 0, 12, 12);
            return thumb.getImageData(0, 0, 12, 12).data.join();
        } catch { return ''; }
    }
    function looks() {
        const list = [];
        for (const element of document.body.getElementsByTagName('*')) {
            if (list.length === 3000) break;
            const rect = element.getBoundingClientRect();
            if (!inView(rect)) continue;
            const { tagName, className, checked, value } = element;
            const sign = [tagName, className.baseVal ?? className, element.getAttribute('style'), element.currentSrc ?? element.getAttribute('src'), checked, typeof value === 'string' ? value : '', tagName === 'CANVAS' ? drawn(element) : ''];
            list.push({ box: share(rect), sign: sign.join('|') });
        }
        return list;
    }

    // 没有文字的东西: 图片, 画布, 图形和有颜色的方块. 只说在哪里, 多大, 转了多少度. 同一个东西编号不变, 不透露它在网页里叫什么.
    const ids = new WeakMap();
    let things = [], scanned = -Infinity, serial = 0;
    const GRAPHICS = ['path', 'circle', 'rect', 'ellipse', 'polygon', 'polyline', 'line', 'image', 'use'];
    function kindOf(element) {
        const tag = element.tagName.toLowerCase();
        if (tag === 'img' || tag === 'video') return 'image';
        if (tag === 'canvas') return 'canvas';
        if (tag === 'svg' || (element.ownerSVGElement && GRAPHICS.includes(tag))) return 'drawing';
        const { backgroundImage, backgroundColor, borderTopWidth } = getComputedStyle(element);
        if (backgroundImage !== 'none') return 'image';
        return !element.textContent.trim() && (!/^(rgba\(.*, 0\)|transparent)$/.test(backgroundColor) || borderTopWidth !== '0px') ? 'block' : undefined;
    }
    function turned(element) {
        let angle = 0;
        for (let at = element; at && at !== document.body; at = at.parentElement) {
            const { transform, rotate } = getComputedStyle(at);
            const [, a, b] = /^matrix(?:3d)?\(([^,]+),([^,]+)/.exec(transform) ?? [];
            if (a) angle += Math.atan2(Number(b), Number(a));
            if (rotate && rotate !== 'none') angle += parseFloat(rotate) * Math.PI / 180;
        }
        const degrees = angle * 180 / Math.PI;
        return Math.round((degrees - 360 * Math.round(degrees / 360)) * 10) / 10;
    }
    // 整个藏在另一张图片或色块后面的东西, 例如杯子底下的球, 人看不见. 画布和图形常常是透明的, 不算遮挡.
    function covered({ element, rect: { left, top, width, height } }, all) {
        const spots = [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]].map(([x, y]) => [left + x * width, top + y * height]);
        const above = all.filter(({ element: other, kind, rect }) => (kind === 'image' || kind === 'block') && other !== element && !other.contains(element) && !element.contains(other)
            && spots[0][0] > rect.left && spots[0][0] < rect.right && spots[0][1] > rect.top && spots[0][1] < rect.bottom).map(({ element: other }) => other);
        // 每次都要很快, 所以先看有没有重叠, 有才去问浏览器谁在上面.
        return above.length > 0 && getComputedStyle(element).pointerEvents !== 'none' && spots.every(([x, y]) => {
            const stack = document.elementsFromPoint(x, y), at = stack.findIndex(other => element.contains(other));
            return stack.slice(0, at < 0 ? undefined : at).some(other => above.includes(other));
        });
    }
    function shapes() {
        const now = performance.now();
        // 找一遍要看所有元素, 位置却要随时更新, 所以分开做.
        if (now - scanned > 400) {
            scanned = now;
            things = [];
            for (const element of document.body.getElementsByTagName('*')) {
                if (things.length === 200) break;
                const rect = element.getBoundingClientRect(), area = rect.width * rect.height;
                if (area < 16 || area > innerWidth * innerHeight * 0.7 || !inView(rect)) continue;
                const kind = kindOf(element);
                if (!kind || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
                if (!ids.has(element)) ids.set(element, ++serial);
                things.push({ element, kind });
            }
        }
        const digits = value => Math.round(value * 10000) / 10000;
        const placed = things.filter(({ element }) => element.isConnected).map(thing => ({ ...thing, rect: thing.element.getBoundingClientRect() }));
        return { t: Math.round(now), width: innerWidth, height: innerHeight, shapes: placed.filter(thing => !covered(thing, placed)).map(({ element, kind, rect: { left, top, width, height } }) => {
            const angle = turned(element);
            // 转过以后外框会变大, 尺寸按没有转的时候算.
            const [w, h] = angle % 180 && element.offsetWidth ? [element.offsetWidth, element.offsetHeight] : [width, height];
            return { id: ids.get(element), kind, x: digits((left + width / 2) / innerWidth), y: digits((top + height / 2) / innerHeight), w: digits(w / innerWidth), h: digits(h / innerHeight), angle };
        }) };
    }

    const boxOf = item => item.box;
    const within = (box, { x, y, w, h }) => x + w > box.x && x < box.x + box.w && y + h > box.y && y < box.y + box.h;
    function answer(list) {
        if (list.length === 1) return { status: 'found', box: list[0].box };
        return list.length ? { status: 'ambiguous', boxes: list.map(boxOf) } : { status: 'missing' };
    }
    function again(old, now) {
        const same = now.filter(item => item.element === old.element && wording(item.text) === wording(old.text));
        if (same.length === 1) return answer(same);
        return answer(now.filter(item => plain(item.text) === plain(old.text)));
    }

    return {
        shapes,
        view() {
            const items = read();
            const frame = `${session}-${++count}`;
            frames.set(frame, Object.assign([...items], { looks: looks() }));
            if (frames.size > KEPT_FRAMES) frames.delete(frames.keys().next().value);
            return { frame, width: innerWidth, height: innerHeight,
                items: items.map(({ text, box, off }, index) => ({ n: index + 1, text, box, ...(off ? { off } : {}) })) };
        },
        locate({ frame, n, box, text }) {
            const now = read();
            if (typeof text === 'string') {
                const wanted = plain(text);
                const exact = now.filter(item => plain(item.text) === wanted);
                return answer(exact.length || !wanted ? exact : now.filter(item => plain(item.text).includes(wanted)));
            }
            const past = frames.get(frame);
            if (!past) return answer([]);
            if (n !== undefined) return past[n - 1] ? again(past[n - 1], now) : answer([]);
            const inside = past.filter(item => within(box, item.box));
            // 框住整段文字时指的就是那段文字, 只框到其中一处时指的是那一处, 例如图片上的一点.
            const share = item => (Math.min(box.x + box.w, item.box.x + item.box.w) - Math.max(box.x, item.box.x)) * (Math.min(box.y + box.h, item.box.y + item.box.h) - Math.max(box.y, item.box.y)) / (item.box.w * item.box.h);
            if (inside.length === 1 && share(inside[0]) > 0.7) return again(inside[0], now);
            // 原本空白的地方仍然空白才算没变.
            if (!inside.length) return now.some(item => within(box, item.box)) ? answer([]) : { status: 'found', box };
            const places = inside.map(item => again(item, now));
            if (places.some(({ status }) => status !== 'found')) return answer([]);
            // 周围的文字一起挪动时, 这一处跟着挪.
            const [first, ...others] = places.map((place, index) => ({ x: place.box.x - inside[index].box.x, y: place.box.y - inside[index].box.y }));
            if (others.some(move => Math.hypot(move.x - first.x, move.y - first.y) > 0.005)) return answer([]);
            return { status: 'found', box: { ...box, x: box.x + first.x, y: box.y + first.y } };
        },
        // 这个位置上能点的是什么. 空白处是 null, 没有文字的东西是空字符串.
        at({ x, y }) {
            const top = document.elementFromPoint(x * innerWidth, y * innerHeight);
            const text = top && tidy((pressable(top) ?? top).innerText ?? '');
            return !top || top === document.body || top === document.documentElement || text.length > 80 ? null : text;
        },
        // 光标在不在这里的输入框里. 点进输入框之后, 画面上可能只多一个光标.
        writing({ x, y }) {
            const field = document.activeElement;
            if (!field?.matches('input, textarea, [contenteditable]') || /^(?:button|checkbox|color|file|image|radio|range|reset|submit)$/.test(field.type)) return false;
            const { left, top, right, bottom } = field.getBoundingClientRect(), px = x * innerWidth, py = y * innerHeight;
            return px >= left && px <= right && py >= top && py <= bottom;
        },
        // 返回 null 表示用来比较的那次已经太旧.
        changed(region, since) {
            const past = frames.get(since);
            if (!past) return null;
            const at = box => ['x', 'y', 'w', 'h'].map(side => box[side].toFixed(3)).join();
            const sign = items => items.filter(item => within(region, item.box)).map(({ text, box, off }) => [plain(text), off, at(box)].join()).join('\n');
            const look = list => list.filter(item => within(region, item.box)).map(({ sign: how, box }) => `${how} ${at(box)}`).join('\n');
            return sign(past) !== sign(read()) || look(past.looks) !== look(looks());
        }
    };
}

module.exports = { source: `(${install})()` };
