'use strict';

const { z } = require('zod');
const { key } = require('../../runtime/actions');

const unit = z.number().min(0).max(1);
const region = z.strictObject({ x: unit, y: unit, w: unit.positive(), h: unit.positive() })
    .refine(({ x, y, w, h }) => x + w <= 1 && y + h <= 1, 'OCR region outside the game client');
const text = limit => z.string().trim().min(1).max(limit).regex(/^[^\x00-\x1f\x7f]+$/u);
const common = {
    id: key.refine(name => name !== 'tap'),
    label: text(80)
};
const gesture = z.discriminatedUnion('type', [
    z.strictObject({ ...common, type: z.literal('click'), x: unit, y: unit }),
    z.strictObject({
        ...common, type: z.literal('key'),
        key: z.string().regex(/^(?:[a-z0-9]|space|enter|escape|up|down|left|right|tab)$/)
    })
]);
const target = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('fixture') }),
    z.strictObject({
        type: z.literal('window'),
        process: z.string().min(5).max(128).regex(/^[\p{L}\p{N}][\p{L}\p{N} _.-]*\.exe$/iu),
        title: text(160)
    })
]);

const ugmConfig = z.strictObject({
    target,
    ocr: z.boolean().default(true),
    roi: region.optional(),
    verify: z.boolean().default(true),
    allowPointer: z.boolean().default(false),
    actions: z.array(gesture).max(48).default([])
}).refine(config => new Set(config.actions.map(item => item.id)).size === config.actions.length,
    'Duplicate UGM action name')
    .refine(config => !config.allowPointer || config.target.type === 'window', 'Pointer requires a game window')
    .refine(config => config.ocr || !config.roi, 'OCR region without OCR');

const coordinate = { type: 'number', min: 0, max: 1 };
function ugmActions(input) {
    const config = ugmConfig.parse(input);
    const actions = config.actions.map(({ id, label }) => ({ id, label, params: {} }));
    if (config.allowPointer) {
        actions.push({
            id: 'tap', label: '点击游戏窗口',
            description: '仅对当前游戏客户区单击一次. 按完整画面而非裁剪图传入 0 到 1 的坐标, 原点在左上角.',
            params: { x: coordinate, y: coordinate }
        });
    }
    return actions;
}

module.exports = { ugmConfig, ugmActions };
