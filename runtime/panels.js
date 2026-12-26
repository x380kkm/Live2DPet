'use strict';

const { z } = require('zod');
const { key } = require('./actions');
const { SessionError } = require('./session');

const text = max => z.string().trim().min(1).max(max).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+$/u);
const color = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u);
const button = z.strictObject({
    id: key, label: text(64), hint: text(140).optional(),
    style: z.enum(['primary', 'normal', 'quiet', 'danger']).default('normal'), disabled: z.boolean().default(false)
});
const block = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('heading'), text: text(120) }),
    z.strictObject({ type: z.literal('text'), text: text(1200) }),
    z.strictObject({ type: z.literal('list'), items: z.array(text(180)).min(1).max(12) }),
    z.strictObject({ type: z.literal('metric'), label: text(80), value: text(100), detail: text(140).optional() }),
    z.strictObject({ type: z.literal('progress'), label: text(80), value: z.number().nonnegative(), max: z.number().positive() }),
    z.strictObject({ type: z.literal('divider') })
]);
const theme = z.strictObject({
    palette: z.enum(['light', 'night', 'mint', 'rose']).optional(),
    accent: color.optional(), background: color.optional(), color: color.optional(), muted: color.optional(),
    button: color.optional(), buttonText: color.optional(),
    font: z.enum(['system', 'serif', 'mono']).optional(), fontSize: z.number().int().min(11).max(24).optional(),
    radius: z.number().int().min(0).max(30).optional(), gap: z.number().int().min(2).max(24).optional(),
    padding: z.number().int().min(6).max(28).optional(), columns: z.number().int().min(1).max(4).optional(),
    width: z.number().int().min(220).max(640).optional(),
    position: z.enum(['auto', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'center']).optional()
});
const content = {
    kind: z.enum(['choice', 'menu', 'card']), title: text(96),
    text: z.string().max(1800), blocks: z.array(block).max(16),
    buttons: z.array(button).max(12), theme,
    html: z.string().max(12000).describe('可选的受限 HTML 正文. 用 <button data-action="选项id"></button> 放置声明过的按钮.'),
    css: z.string().max(8000).describe('可选的浮窗内样式. 禁止加载外部资源、脚本、@ 规则和跨窗口选择器.'),
    ttlMs: z.number().int().min(0).max(86400000)
};
const definition = z.strictObject(content);
const panelInput = definition.partial().extend({
    op: z.enum(['set', 'patch', 'list', 'remove', 'clear']),
    id: key.optional(), ifRevision: z.number().int().positive().optional()
});

function validate(panel) {
    if (!definition.safeParse(panel).success) throw new SessionError('INVALID_PANEL', '请填写浮窗标题和有效内容');
    if (panel.kind !== 'card' && !panel.buttons.length) throw new SessionError('INVALID_PANEL', '选择题和菜单需要至少一个按钮');
    if (new Set(panel.buttons.map(item => item.id)).size !== panel.buttons.length) {
        throw new SessionError('INVALID_PANEL', '同一浮窗的按钮 id 须唯一');
    }
    if (Buffer.byteLength(JSON.stringify(panel)) > 32 * 1024) throw new SessionError('INVALID_PANEL', '一个浮窗不能超过 32 KiB');
    // The renderer also reconstructs an allowlisted DOM and CSS tree. Reject unsupported active content early.
    if (/<\s*(?:script|style|iframe|img|audio|video|object|embed|svg|math|input|a|form|link|meta|base)\b|\s(?:on\w+|style|src|href)\s*=/iu.test(panel.html)
        || /[@\\]|\/\*|(?:url|image-set|expression|paint|element|attr)\s*\(|:host|::slotted/iu.test(panel.css)) {
        throw new SessionError('UNSAFE_PANEL', '仅支持静态排版和声明过的按钮, 请移除脚本、外部资源和不支持的样式');
    }
}

function createPanels(session, publish = () => {}) {
    const items = new Map();
    const timers = new Map();
    let sequence = 0;
    const list = () => [...items.values()];
    const summaries = () => list().map(({ id, kind, title, revision, expiresAt }) => ({ id, kind, title, revision, expiresAt }));
    function remove(id) {
        clearTimeout(timers.get(id));
        timers.delete(id);
        items.delete(id);
    }
    function clear() {
        if (!items.size) return;
        for (const id of items.keys()) remove(id);
        publish([]);
    }
    function dismiss(id, revision, reason = 'dismissed') {
        const item = items.get(id);
        if (!item || item.revision !== revision) return false;
        remove(id);
        publish(list());
        session.record('panel_closed', { panelId: id, revision, reason });
        return true;
    }
    function click(id, revision, buttonId, source = 'desktop') {
        const item = items.get(id);
        if (!item || revision !== item.revision || (item.expiresAt && Date.now() >= item.expiresAt)) return false;
        const selected = item.buttons.find(entry => entry.id === buttonId);
        if (!selected || selected.disabled) return false;
        if (item.kind === 'choice') {
            remove(id);
            publish(list());
        }
        const current = session.target;
        session.record('panel_action', {
            panelId: id, revision, kind: item.kind, buttonId, label: selected.label, source,
            presentedObservationId: item.observationId, observationId: current?.observationId, scene: current?.sample?.scene
        });
        return true;
    }
    function perform(input) {
        const { op, id, ifRevision, ...changes } = panelInput.parse(input);
        if (op === 'list') return { panels: id ? list().filter(item => item.id === id) : list() };
        if (op === 'clear') { clear(); return { panels: [] }; }
        if (!id) throw new SessionError('INVALID_PANEL', '请指定浮窗 id');
        const old = items.get(id);
        if (ifRevision !== undefined && old?.revision !== ifRevision) throw new SessionError('STALE_PANEL', '浮窗已更新, 请重新读取');
        if (op === 'remove') {
            if (old) { remove(id); publish(list()); }
            return { id, removed: !!old };
        }
        if (op === 'patch' && !old) throw new SessionError('NO_PANEL', '待编辑的浮窗已关闭');
        if (!old && items.size >= 4) throw new SessionError('PANELS_FULL', '最多同时打开 4 个浮窗');
        const defaults = { kind: 'menu', text: '', blocks: [], buttons: [], theme: {}, html: '', css: '', ttlMs: 0 };
        const base = op === 'patch' ? Object.fromEntries(Object.keys(content).map(name => [name, old[name]])) : defaults;
        const next = { ...base, ...changes, theme: { ...base.theme, ...changes.theme } };
        validate(next);
        const expiresAt = op === 'patch' && changes.ttlMs === undefined ? old.expiresAt : next.ttlMs ? Date.now() + next.ttlMs : null;
        const revision = ++sequence;
        const panel = { id, ...next, revision, expiresAt, observationId: session.target?.observationId };
        clearTimeout(timers.get(id));
        timers.delete(id);
        items.set(id, panel);
        if (expiresAt) {
            const timer = setTimeout(() => dismiss(id, revision, 'expired'), Math.max(0, expiresAt - Date.now()));
            timers.set(id, timer.unref());
        }
        publish(list());
        session.record('panel', { panelId: id, revision, kind: next.kind, title: next.title });
        return { id, kind: next.kind, revision, expiresAt, ...(!old ? { latest: session.sequence } : {}) };
    }
    function onEvent({ type }) {
        if (['configured', 'disconnected', 'paused'].includes(type)) clear();
    }
    session.on('event', onEvent);
    return { perform, list, summaries, click, dismiss, close() { session.off('event', onEvent); clear(); } };
}

module.exports = { createPanels, panelInput };
