'use strict';

const { setTimeout: pause } = require('node:timers/promises');
const { t } = require('../../i18n');

const WHOLE = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
const READ_LIMIT_MS = 20_000;
const SEND_LIMIT_MS = 10_000;
const DEFAULT_WITHIN_MS = 2000;
const MAX_AIMS = 3;
// Repeated clicks follow the target at this interval, because a list can shift while it is being used.
const CLICKS_PER_AIM = 10;
const CLICK_GAP_MS = 60;

// Codes such as ENOENT, ERR_INVALID_URL and ABORT_ERR belong to Node.
const FOREIGN = /^E[A-Z0-9]+$|ERR|MODULE_NOT_FOUND/u;

// Only what the hands say about themselves leaves the service. Raw errors can contain paths.
function explain(error, fallback) {
    const { code, message, syscall } = error ?? {};
    const safe = typeof code === 'string' && !FOREIGN.test(code) && !syscall && typeof message === 'string' && message.length <= 200 &&
        !/[a-z]:[\\/]|\\\\|(?:^|[\s'"(])\/[\w.-]+\/|bearer|token/iu.test(message);
    return safe ? message : fallback;
}

// Stops waiting as soon as the signal fires, even when the hands are slow to notice it.
function read(start, signal, limitMs = READ_LIMIT_MS) {
    const limit = AbortSignal.timeout(limitMs);
    const combined = signal ? AbortSignal.any([signal, limit]) : limit;
    return new Promise((resolve, reject) => {
        combined.throwIfAborted();
        const cancel = () => reject(combined.reason);
        combined.addEventListener('abort', cancel, { once: true });
        new Promise(done => done(start(combined))).then(resolve, reject)
            .finally(() => combined.removeEventListener('abort', cancel));
    });
}

// Waits for the outcome of an input. After an interruption the hands get a short time to report whether
// it went out. Hands that never answer must not keep the loop busy forever.
function outcomeOf(sending, signal, { graceMs, limitMs }) {
    return new Promise(resolve => {
        const lost = () => finish({});
        let timer = setTimeout(lost, limitMs);
        const hurry = () => {
            clearTimeout(timer);
            timer = setTimeout(lost, graceMs);
        };
        function finish(error) {
            clearTimeout(timer);
            signal.removeEventListener('abort', hurry);
            resolve(error);
        }
        if (signal.aborted) hurry();
        else signal.addEventListener('abort', hurry, { once: true });
        sending.then(() => finish(), error => finish(error ?? {}));
    });
}

const plain = text => String(text ?? '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const mentions = (items = [], text) => items.filter(item => plain(item.text).includes(plain(text))).length;
const middle = box => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
const wording = text => plain(text).replace(/[\d.,:/%+-]+[kmgt]?/gu, '#');

// Texts that were not there before. Counters tick on their own in many games, so other texts come first.
function newTexts(before = [], after = [], near, limit = 5) {
    const known = new Set(before.map(item => plain(item.text)));
    const worded = new Set(before.map(item => wording(item.text)));
    const far = near ? ({ box }) => box ? Math.hypot(middle(box).x - middle(near).x, middle(box).y - middle(near).y) : 1 : () => 0;
    const list = after.filter(item => !known.has(plain(item.text)))
        .map(item => ({ text: item.text, fresh: !worded.has(wording(item.text)), far: far(item) }))
        .sort((a, b) => b.fresh - a.fresh || a.far - b.far);
    return { texts: list.slice(0, limit).map(item => item.text), fresh: list.some(item => item.fresh) };
}

const sameRow = (a, b) => Math.abs(middle(a).y - middle(b).y) < Math.max(a.h, b.h) / 2;
// From top to bottom, and from left to right within a row.
const inReadingOrder = boxes => boxes.toSorted((a, b) => sameRow(a, b) ? middle(a).x - middle(b).x : middle(a).y - middle(b).y);
// A single uncertain place is no choice between several.
const placesIn = ({ status, box, boxes = [] }) => status === 'found' ? [box] : status === 'ambiguous' && boxes.length > 1 ? inReadingOrder(boxes) : [];

function around(box) {
    if (!box) return WHOLE;
    const dx = Math.max(box.w / 2, 0.02);
    const dy = Math.max(box.h / 2, 0.02);
    const x = Math.max(0, box.x - dx);
    const y = Math.max(0, box.y - dy);
    return { x, y, w: Math.min(1, box.x + box.w + dx) - x, h: Math.min(1, box.y + box.h + dy) - y };
}

function actionFor(step, box) {
    const button = step.button ? { button: step.button } : {}, answer = step.answer ? { answer: step.answer } : {};
    switch (step.do) {
    case 'swipe': return { do: 'swipe', at: middle(box), ...(step.path ? { path: step.path } : { to: step.to }), ms: step.ms ?? 300, ...button };
    case 'scroll': return { do: 'scroll', at: middle(box), by: step.by };
    case 'key': return { do: 'key', key: step.key, ...(step.ms ? { ms: step.ms } : {}), ...answer };
    case 'type': return { do: 'type', text: step.text, ...(step.replace ? { replace: true } : {}) };
    default: return { do: step.do, at: middle(box), ...(step.ms ? { ms: step.ms } : {}), ...button, ...answer };
    }
}

const noted = (outcome, note) => note ? { ...outcome, note } : outcome;
const refused = (reason, note) => noted({ result: 'not_sent', reason }, note);

/**
 * Runs one step and reports what is known about it.
 *
 * `denied` returns the reason why input may no longer be sent, or nothing. It is synchronous.
 * `speak` hands a line to the character and returns at once.
 */
async function takeStep(step, context) {
    const progress = { clicks: 0 };
    const outcome = await attempt(step, context, progress);
    // What was really under the pointer explains why nothing expected happened.
    return { ...outcome, ...(step.times > 1 ? { clicks: progress.clicks } : {}), ...(progress.on && outcome.result !== 'hit' ? { on: progress.on } : {}) };
}

async function attempt(step, { hands, frame, signal, denied, speak, pace }, progress) {
    const { expect, target } = step;
    const sends = step.do !== 'wait';
    const text = expect?.appear ?? expect?.gone;
    const view = () => read(inner => hands.view({ signal: inner }), signal);
    const locate = aim => read(inner => hands.locate(aim, { signal: inner }), signal);
    const changed = region => read(inner => hands.changed(region, before.frame, { signal: inner }), signal);
    async function aim() {
        const { nth, row, ...wanted } = target;
        const answer = await locate(target.text ? wanted : { frame, ...wanted });
        const all = placesIn(answer);
        const places = row && all.length ? await beside(row, all) : all;
        const chosen = nth ? places[nth - 1] : places.length === 1 && places[0];
        if (chosen) return chosen;
        const nowhere = answer.status !== 'ambiguous' || (all.length && !places.length);
        throw Object.assign(new Error(answer.status), { refusal: nowhere ? refused('missing', all.length ? t('step.notInRow', row) : undefined)
            : refused('ambiguous', places.length ? t('step.several', places.length) : undefined) });
    }
    // The places that stand in one row with another text.
    async function beside(row, places) {
        const lines = placesIn(await locate({ text: row }));
        return places.filter(place => lines.some(line => sameRow(line, place)));
    }
    async function sightings() {
        const { status, boxes } = await locate({ text });
        return status === 'found' ? 1 : status === 'ambiguous' ? Math.max(2, boxes?.length ?? 0) : 0;
    }

    let before, box;
    // Whatever is already true before the input proves nothing about the step.
    let already = 0;
    let restless = false;
    // In a window with its own animation only the surroundings of the target tell whether it reacted.
    let lively = false;
    const reach = () => lively && box ? around(box) : WHOLE;
    try {
        const reason = denied();
        if (reason) return refused(reason);
        before = await view();
        if (sends && text && mentions(before.items, text)) already = expect.gone ? mentions(before.items, text) : await sightings();
        if (sends && !expect?.change) {
            await pause(pace.pollMs, undefined, { signal });
            lively = await changed(WHOLE);
        }
        if (target) box = await aim();
        if (sends && expect?.change) {
            restless = await changed(around(box));
            // The target may have moved during the comparison. Only the input may follow the last look for it.
            if (target) box = await aim();
        }
    } catch (error) {
        return error?.refusal ?? blind(error);
    }

    const reason = denied();
    if (reason) return refused(reason);
    speak('thought');
    speak('before');
    if (sends) {
        const failure = await send();
        if (failure) return failure;
    }

    // Returns nothing once every input is out, otherwise what is known about them.
    async function send() {
        const { times = 1 } = step;
        while (progress.clicks < times) {
            if (progress.clicks) {
                try {
                    await pause(CLICK_GAP_MS, undefined, { signal });
                    if (progress.clicks % CLICKS_PER_AIM === 0) box = await aim();
                } catch (error) {
                    // A button may vanish after it has been used often enough. What it did is still checked.
                    if (error?.refusal) return;
                    return { result: 'unknown', sent: true };
                }
            }
            const failure = await sendOnce(progress.clicks + 1 < times);
            if (failure) return progress.clicks ? { ...failure, result: 'unknown', reason: undefined, sent: true } : failure;
            progress.clicks++;
        }
    }

    // With `burst` more clicks follow, so the hands need not wait for the receipt of this one.
    async function sendOnce(burst) {
        for (let aims = 1; ; aims++) {
            // Nothing may be awaited between this check and the call. An interruption either comes first and
            // blocks the input, or aborts the signal that the hands already hold.
            const late = denied();
            if (late) return refused(late);
            const sending = (async () => hands.perform({ ...actionFor(step, box), ...(burst ? { burst } : {}) }, { signal }))();
            sending.then(done => { progress.on = done?.on; progress.writing = done?.writing; }, () => {});
            const error = await outcomeOf(sending, signal, { graceMs: pace.graceMs, limitMs: SEND_LIMIT_MS + (step.ms ?? 0) });
            if (!error) return;
            if (error.code !== 'NOT_SENT') return noted({ result: 'unknown' }, explain(error));
            const cause = denied();
            if (cause) return refused(cause);
            if (error.reason === 'window_gone') return refused('window_gone', explain(error));
            if (!target || aims === MAX_AIMS) return refused('failed', explain(error));
            // Nothing went out, for example because the target had moved on. That makes another try safe.
            try { box = await aim(); }
            catch (missed) { return missed?.refusal ?? blind(missed); }
        }
    }

    async function fulfilled() {
        // A field that waits for text shows nothing but a cursor.
        if (!expect) return progress.writing || changed(reach());
        if (expect.change) return !restless && changed(around(box));
        if (expect.appear) {
            if (await sightings() <= already) return false;
            // The hands prefer exact matches. Losing the only exact one can uncover several partial ones.
            return !already || mentions((await view()).items, text) > mentions(before.items, text);
        }
        if ((sends && !already) || await sightings()) return false;
        // A text that moves or blinks can be hard to find. Only a second look at the whole window proves its absence.
        await pause(pace.pollMs, undefined, { signal });
        return !mentions((await view()).items, text);
    }
    try {
        const deadline = performance.now() + (expect?.within ?? DEFAULT_WITHIN_MS);
        // Without an expectation any movement counts, so give the window time to react first.
        if (!expect) await pause(pace.settleMs, undefined, { signal });
        // Resting on something is done to read its hint, which can open anywhere around it.
        while (step.do === 'hover' && !expect) {
            const { texts, fresh } = newTexts(before.items, (await view()).items, box, 12);
            if (fresh || performance.now() >= deadline) return { result: fresh ? 'changed' : 'none', ...(texts.length ? { appeared: texts } : {}) };
            await pause(pace.pollMs, undefined, { signal });
        }
        for (;;) {
            if (await fulfilled()) return { result: expect ? 'hit' : 'changed' };
            const left = deadline - performance.now();
            if (left <= 0) break;
            await pause(Math.min(left, pace.pollMs), undefined, { signal });
        }
        // Without any input nothing in the window can be the result of this step.
        if (!sends) return { result: 'none' };
        // New texts anywhere in the window show a reaction that the surroundings of the target may not.
        const { texts: appeared } = expect ? newTexts(before.items, (await view()).items, step.do === 'hover' ? box : undefined) : { texts: [] };
        const moved = appeared.length > 0 || !!expect && await changed(reach());
        return noted({ result: moved ? 'changed' : 'none', ...(appeared.length ? { appeared } : {}) }, doubt(moved));
    } catch (error) {
        // Nothing is left of the page to compare with, for example after it was loaded again.
        if (sends && error?.code === 'FRAME_GONE') return { result: 'changed' };
        return sends ? { result: 'unknown', sent: true } : blind(error);
    }

    // The step ended before any input, either because it was called off or because the window cannot be seen.
    function blind(error) {
        const cause = denied();
        if (cause) return refused(cause);
        if (error?.name === 'TimeoutError') return refused('failed', t('step.slow'));
        return refused(error?.code === 'NO_PICTURE' ? 'failed' : 'window_gone', explain(error));
    }

    function doubt(moved) {
        if (restless) return t('step.restless');
        if (lively && !box) return t('step.lively');
        if (lively && !moved) return t('step.elsewhere');
        if (expect?.appear && already) return t('step.already');
        if (expect?.gone && !already) return t('step.absent');
    }
}

module.exports = { takeStep, read, explain };
