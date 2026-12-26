'use strict';

const { crop, clip, grow, shapeOf, hasShape, countChanged } = require('./picture');

const SAME = 0.97; // 几乎逐像素一样.
const ALIKE = 0.85; // 样子一样, 允许背景透出或颜色略变.
const STILL_PIXELS = 12; // 变化不超过这么多像素就算没有变. 截图是无损的, 静止画面的差别为 0.
const SURROUND = { x: 300, y: 60 };
const REACH_PER_MS = 0.5; // 就近寻找的范围按每秒 500 像素估计.
const MAX_SPEED = 0.42; // 每毫秒移动更多像素的目标点不准, 宁可当作找不到. 估计值本身有约两成误差.
const LAG_MS = 20; // 目标画出新位置到能被截到, 大约慢一帧.
const STEADY_MS = 150; // 两个位置相隔更久时目标可能已经掉过头, 要再看一次才能估计速度.

const plain = text => text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const middle = box => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
const distance = (a, b) => Math.hypot(middle(a).x - middle(b).x, middle(a).y - middle(b).y);
const holds = (box, item) => {
    const { x, y } = middle(item);
    return x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
};
// until 之前位置可靠. 静止的目标没有期限.
const found = (box, until = Infinity) => ({ status: 'found', box, until });
const missing = { status: 'missing' };
const ambiguous = boxes => ({ status: 'ambiguous', boxes });

// 目标连同一圈边缘. 左右各多半个字, 用来区分 "领取" 和 "已领取". 再宽就容易带进按钮外面的背景.
const rimOf = (box, picture) => clip(grow(box, box.h * 0.5, box.h * 0.15), picture);

// 在 picture 的 area 内寻找 past 里 box 那一块, 最像的排在前面.
async function search(tools, past, box, picture, area) {
    const range = clip(area ?? { x: 0, y: 0, w: picture.width, h: picture.height }, picture);
    const patch = clip(box, past);
    if (patch.w > range.w || patch.h > range.h) return [];
    const [image, part] = await Promise.all([area ? crop(picture, range) : picture.png, crop(past, patch)]);
    return (await tools.match(image, part)).map(item => ({ ...item, x: item.x + range.x, y: item.y + range.y }))
        .sort((a, b) => b.score - a.score);
}

async function wordsIn(picture, box) {
    return (await picture.read()).filter(item => holds(box, item)).map(item => plain(item.text)).join(' ');
}

// 画面里所有和目标一样的东西. 有文字的按文字找, 其余按图像找. 要比较四周时, 位置须和目标的图案逐像素对齐.
async function lookalikes(tools, { past, box, text, likeness }, picture, align = false) {
    if (!text) {
        const list = [];
        for (const item of await search(tools, past, box, picture)) {
            if (item.score < likeness) break;
            if (item.score >= SAME || await wordsIn(picture, item) === await wordsIn(past, box)) list.push(item);
        }
        return list;
    }
    // 字号相差一半以上的不是同一个东西. 不能要求图案相似, 忽明忽暗的按钮前后差别很大.
    const items = (await picture.read()).filter(item => plain(item.text) === text && item.h < box.h * 1.5 && box.h < item.h * 1.5);
    if (items.length < 2 && !align) return items;
    const matches = await Promise.all(items.map(async item => (await search(tools, past, box, picture, grow(item, 12)))[0]));
    // 标签和按钮可以写着同样的字, 样子不同就不算相似. 都不像时可能只是换了颜色, 仍按文字算.
    const alike = matches.filter(match => match?.score >= ALIKE);
    return alike.length ? alike : items;
}

// 自身分不出来的候选, 只凭四周的内容判断哪个是原来那个, 不凭位置猜. 四周也一样就放弃.
function bySurroundings({ past, box }, picture, seen, twins) {
    function difference(other, item) {
        const shift = { x: Math.round(item.x - box.x), y: Math.round(item.y - box.y) };
        const left = Math.max(box.x - SURROUND.x, 0, -shift.x);
        const top = Math.max(box.y - SURROUND.y, 0, -shift.y);
        const right = Math.min(box.x + box.w + SURROUND.x, past.width, other.width - shift.x);
        const bottom = Math.min(box.y + box.h + SURROUND.y, past.height, other.height - shift.y);
        return countChanged(past, other, clip({ x: left, y: top, w: right - left, h: bottom - top }, past), shift);
    }
    const [best, next] = [...seen.map(item => ({ item, count: difference(picture, item) })),
        ...twins.map(item => ({ count: difference(past, item) }))].sort((a, b) => a.count - b.count);
    const clear = next.count >= STILL_PIXELS * 2 && best.count * 4 <= next.count;
    return best.item && clear ? found(best.item) : ambiguous(seen);
}

// 目标可能还在移动. 接着找它的下一个位置, 直到能估计出按下时它会在哪里.
// moving 表示跟到了但估计不准. fast 表示太快, 不必再试, 否则只会等到它掉头那一刻, 那时最容易估错.
async function follow(tools, picture, box, area, limit) {
    const patch = await crop(picture, area);
    let last = { ...area, at: picture.at };
    let pace = 60;
    for (let attempt = 0; attempt < 4 && performance.now() < tools.deadline; attempt++) {
        const start = performance.now();
        const reach = Math.max(40, (start - last.at + pace) * REACH_PER_MS);
        const next = await tools.track(patch, clip(grow(last, reach), picture));
        pace = performance.now() - start;
        const near = next.found.filter(item => item.score >= limit).sort((a, b) => distance(a, last) - distance(b, last));
        if (!near.length) return missing;
        const [item] = near;
        const place = ({ x, y }) => ({ ...box, x: box.x + x - area.x, y: box.y + y - area.y });
        if (distance(item, last) < 2) return found(place(item));
        // 正在移动又有相同的东西在旁边, 分不清跟的是哪一个.
        if (near.length > 1) return ambiguous(near.map(place));
        const elapsed = next.at - last.at;
        const speed = { x: (item.x - last.x) / elapsed, y: (item.y - last.y) / elapsed };
        if (Math.hypot(speed.x, speed.y) > MAX_SPEED) return { ...missing, moving: true, fast: true };
        // 目标可能正好掉头, 那时误差是预计位移的两倍. 所以只在位移不超过三分之一个目标的时间内有效, 来不及就用更新的画面再试.
        const until = next.at + Math.min(box.w / Math.abs(speed.x), box.h / Math.abs(speed.y)) / 3;
        const arrival = performance.now() + tools.pressMs + LAG_MS;
        if ((attempt > 0 || elapsed <= STEADY_MS) && arrival <= until) {
            return found(place({ x: item.x + speed.x * (arrival - next.at), y: item.y + speed.y * (arrival - next.at) }), until);
        }
        last = { ...item, at: next.at };
    }
    return { ...missing, moving: true };
}

// 一行里只有一段符合时, 按字宽估计那一段的位置. 汉字按两倍宽计算.
function parts(item, wanted) {
    const text = plain(item.text);
    const width = part => [...part].reduce((sum, char) => sum + (char.codePointAt(0) > 0x2e7f ? 2 : 1), 0);
    const unit = item.w / width(text);
    const boxes = [];
    for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
        boxes.push({ x: item.x + unit * width(text.slice(0, at)), y: item.y, w: unit * width(wanted), h: item.h });
    }
    return boxes;
}

// 优先整行相同, 没有时才接受一行中的一段.
async function byText(text, picture) {
    const wanted = plain(text);
    if (!wanted) return missing;
    const items = await picture.read();
    const exact = items.filter(item => plain(item.text) === wanted);
    const boxes = exact.length ? exact : items.flatMap(item => parts(item, wanted));
    return boxes.length === 1 ? found(boxes[0]) : boxes.length ? ambiguous(boxes) : missing;
}

// 只读 box 附近, 看同样的文字是否还在原处. 比认完整个画面快得多.
async function readsAt(tools, box, text, picture) {
    const area = clip(grow(box, box.h, box.h / 2), picture);
    const items = (await tools.read(await crop(picture, area))).map(item => ({ ...item, x: item.x + area.x, y: item.y + area.y }));
    const item = items.find(other => plain(other.text) === text);
    return item && distance(item, box) < box.h / 4 ? found(item) : missing;
}

async function identify(tools, target, twins, picture) {
    const seen = await lookalikes(tools, target, picture, twins.length > 0);
    if (!seen.length) return missing;
    // 只有一个候选, 旧画面里也没有相同的东西, 才能直接认定.
    return seen.length === 1 && !twins.length ? found(seen[0]) : bySurroundings(target, picture, seen, twins);
}

async function find(tools, target, recent) {
    const { past, box, text, likeness = ALIKE } = target;
    let twins = [];
    let before;
    if (past) {
        twins = (await lookalikes(tools, target, past)).filter(item => !holds(box, item));
        if (recent) {
            const result = await identify(tools, target, twins, recent);
            if (result.status === 'ambiguous') return { ...result, size: recent };
            // 那张画面之后文字可能又变了, 所以连边缘也要对得上.
            const now = result.status === 'found' ? await follow(tools, recent, result.box, rimOf(result.box, recent), SAME) : missing;
            if (now.status === 'found') return { ...now, size: recent };
            if (now.fast) return missing;
            before = now.moving ? undefined : result.box;
        }
    }
    for (let attempt = 0; attempt < 3 && performance.now() < tools.deadline; attempt++) {
        const picture = await tools.capture();
        if (attempt === 0 && before && text) {
            const same = await readsAt(tools, before, text, picture);
            if (same.status === 'found') return { ...same, size: picture };
        }
        const result = past ? await identify(tools, target, twins, picture) : await byText(text, picture);
        if (result.status !== 'found') return { ...result, size: picture };
        // 两次都在同一处认出来, 就算样子一直在变也是它. 半透明和忽明忽暗的按钮都是这样. 来回移动的目标不能这样认.
        if (before && distance(before, result.box) < result.box.h / 4) return { ...result, size: picture };
        const now = await follow(tools, picture, result.box, clip(result.box, picture), likeness);
        if (now.status !== 'missing') return { ...now, size: picture };
        if (now.fast) return missing;
        before = now.moving ? undefined : result.box;
    }
    return missing;
}

// 横竖分别放大到刚好有起伏为止, 以免多带进不相干的东西.
function widen(past, box) {
    const margins = [0, 20, 60, 150];
    for (let x = 0, y = 0; x < margins.length && y < margins.length;) {
        const area = clip(grow(box, margins[x], margins[y]), past);
        const { across, down } = shapeOf(past, area);
        if (across && down) return area;
        if (!across) x++;
        if (!down) y++;
    }
    return null;
}

// 旧画面里的一个框可以靠什么认出来, 按可靠程度排列.
async function anchors(past, box) {
    // 框里有文字就认文字, 尽量选独一无二的. AI 给的框往往偏大, 会带进会动的背景.
    const items = await past.read();
    const inside = items.filter(item => holds(box, item)).sort((a, b) => distance(a, box) - distance(b, box));
    const alone = item => items.every(other => other === item || plain(other.text) !== plain(item.text));
    const word = inside.find(alone) ?? inside[0];
    if (word) return [{ box: word, text: plain(word.text), others: inside.length > 1 }];
    const whole = clip(box, past);
    const core = clip(grow(box, -box.w * 0.2, -box.h * 0.2), past);
    if (hasShape(past, whole)) {
        return [whole, core].filter(area => hasShape(past, area)).map(area => ({ box: area, text: '', likeness: ALIKE }));
    }
    // 空输入框和空白处自己认不出来, 连同周围有内容的部分一起找. 靠四周定位时差一点就会偏, 所以必须几乎完全一样.
    const wide = widen(past, box);
    return wide ? [{ box: wide, text: '', likeness: SAME }] : [];
}

/**
 * 在当前画面里找目标. target 是 { text }, 或旧画面里的一块 { past, box, text }, 坐标为像素, text 可以为空.
 * recent 是刚认过字的画面, 可以没有. tools.deadline 之后不再尝试. 返回值的 size 是坐标所属的画面.
 */
async function locate(tools, { past, box, text }, recent) {
    if (!past) return find(tools, { text });
    const list = text ? [{ box, text }] : await anchors(past, box);
    if (!list.length) return { ...ambiguous([box]), size: past };
    for (const anchor of list) {
        const result = await find(tools, { past, ...anchor }, anchor === list[0] ? recent : undefined);
        if (result.status === 'missing') continue;
        const from = middle(anchor.box);
        const back = item => ({ ...box, x: box.x + middle(item).x - from.x, y: box.y + middle(item).y - from.y });
        if (result.status === 'ambiguous') return { ...result, boxes: result.boxes.map(back) };
        const place = back(result.box);
        // 框里还有别的文字时也要一样, 例如购买按钮上的价格.
        if (anchor.others && await wordsIn(result.size, place) !== await wordsIn(past, box)) return missing;
        return { ...result, box: place };
    }
    return missing;
}

module.exports = { locate, plain };
