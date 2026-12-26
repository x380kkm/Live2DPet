'use strict';

const { z } = require('zod');

const roles = Object.freeze({
    assistant: { name: '游戏助手', direction: '玩家操作游戏. 优先回答具体问题, 根据当前局面和已核对的资料给出简短建议.' },
    coach: { name: '协作教练', direction: '和玩家明确目标. 每次给一个可验证的练习或提示, 等玩家操作后复核变化, 根据结果调整计划.' },
    player: { name: '主控主播', direction: '根据用户目标自主选择获准的动作. 一次执行一步并确认结果, 可同时用角色口吻讲解公开意图.' },
    commentator: { name: '旁观解说', direction: '根据已观察到的有意义变化解说. 避免重复播报, 不替玩家操作或替玩家做决定.' }
});
const roleSchema = z.enum(Object.keys(roles));
const switches = z.strictObject({
    frames: z.boolean(), queries: z.boolean(), files: z.boolean(),
    notebook: z.boolean(), questions: z.boolean(), guidance: z.boolean(), narration: z.boolean()
});
const presetSchema = z.strictObject({
    role: roleSchema,
    title: z.string().trim().min(1).max(32),
    direction: z.string().trim().max(1200),
    capabilities: switches
});

function presetFor(role = 'assistant', changes = {}) {
    roleSchema.parse(role);
    return presetSchema.parse({
        role, title: roles[role].name, direction: roles[role].direction, ...changes,
        capabilities: {
            frames: true, queries: true, files: role !== 'commentator', notebook: role !== 'commentator',
            questions: role !== 'commentator', guidance: true, narration: true, ...changes.capabilities
        }
    });
}

function info(preset) {
    return { ...preset, control: preset.role === 'player' };
}

module.exports = { roles, presetSchema, roleSchema, presetFor, info };
