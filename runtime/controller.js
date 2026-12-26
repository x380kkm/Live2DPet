'use strict';

const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const { SessionError } = require('./session');
const { presetSchema, presetFor } = require('./modes');
const { presets, preferenceSchema } = require('./library');
const { connectorStore } = require('./connectors');
const { createListener } = require('./listen');
const { inspectFile } = require('./data/readers');
const live2d = require('./live2d');
const { t } = require('../i18n');

function fail(code, message) { throw new SessionError(code, message); }

function createController({ library, session, workspace, character, presentation, clientConfig, panels, onQuit,
    listenFactory = createListener, allowMic = false, play, rules }) {
    const { data, book, guidance } = workspace;
    const connectors = connectorStore(library.home);
    let micAllowed = allowMic;
    let switching = false;
    let localCapabilities = session.preset.capabilities;
    let selectedPreset = library.settings.selectedPreset;
    if (presets(library.settings)[selectedPreset]?.role !== session.preset.role) selectedPreset = session.preset.role;

    // The user talks to whichever set of tools the AI is using.
    function hear(text, source, confidence) {
        return play ? play.tell({ text, source }) : session.postInput(text, source, confidence);
    }

    const listener = listenFactory({
        onText({ text, confidence }) {
            if (session.preset.capabilities.questions && text?.trim()) hear(text.slice(0, 1000), 'voice', confidence);
        },
        onState(snapshot) { presentation.inputState?.(snapshot); }
    });

    function onEvent(event) {
        if (['paused', 'configured', 'disconnected'].includes(event.type)) {
            listener.stop();
            presentation.stop?.();
        }
        if (event.type === 'commentary') presentation.say?.(event);
    }
    session.on('event', onEvent);

    async function mic({ action, language }, local) {
        if (action === 'allow' || action === 'deny') {
            if (!local) fail('LOCAL_ONLY', '请由本机用户授权使用麦克风');
            micAllowed = action === 'allow';
            if (!micAllowed) listener.stop();
        } else if (action === 'stop') listener.stop();
        else if (['once', 'start'].includes(action)) {
            session.requireFeature('questions');
            if (!local && !micAllowed) fail('MIC_DISABLED', '本次服务尚未授权 MCP 收音, 请先在本机执行 mic allow');
            if (!local && session.status().phase === 'paused') fail('PAUSED', '请等待用户恢复');
            await listener.start({ language: language || library.settings.inputLanguage, continuous: action === 'start' });
        } else if (action !== 'status') fail('INVALID_INPUT', t('mic.badAction'));
        return { ...listener.state(), allowedForAgent: micAllowed };
    }

    function catalog() {
        return {
            profiles: library.list().map(({ id, name, description, adapter }) => ({ id, name, description, adapter })),
            presets: Object.entries(presets(library.settings)).map(([id, item]) => ({ id, title: item.title, role: item.role })),
            selectedPreset, status: session.status()
        };
    }

    async function exclusive(run) {
        if (switching) fail('BUSY', '正在切换会话, 请稍后重试');
        switching = true;
        try { return await run(); } finally { switching = false; }
    }

    async function select({ id, preset }, local) {
        const profile = id ? library.profiles.get(id) : session.profile;
        if (!profile) fail('NO_PROFILE', '未找到该游戏配置');
        const different = profile !== session.profile;
        const choices = presets(library.settings);
        const key = preset ?? (different && session.preset.role === 'player' ? 'assistant' : selectedPreset);
        if (!Object.hasOwn(choices, key)) fail('NO_PRESET', '未找到指定的工作方式');
        if (!different && key === selectedPreset && (!local || !preset)) return session.status();
        let next = choices[key];
        if (!local) {
            if (next.role === 'player') fail('LOCAL_ONLY', '主控权限须由用户在本机明确授予');
            // A client may narrow its role without reviving a feature the operator switched off.
            const capabilities = Object.fromEntries(Object.entries(next.capabilities)
                .map(([feature, value]) => [feature, value && localCapabilities[feature]]));
            next = { ...next, capabilities };
        }
        if (session.target) await session.disconnect();
        if (local) {
            await library.update({ profileId: profile.id, selectedPreset: next.role === 'player' ? 'assistant' : key });
            localCapabilities = next.capabilities;
        }
        selectedPreset = key;
        session.configure(profile, next);
        return session.status();
    }

    async function sessionAction({ action, id, preset }, local = false) {
        if (action === 'catalog') return catalog();
        // The older words for stopping have to stop the play loop as well.
        if (action === 'pause') await play?.stop();
        if (action === 'disconnect') await play?.release();
        if (action === 'pause') return session.pause();
        if (action === 'disconnect' && session.target?.phase === 'connecting') {
            await session.disconnect();
            return session.status();
        }
        return exclusive(async () => {
            if (!local && session.status().phase === 'paused') fail('PAUSED', '已暂停, 只有本机用户可以恢复');
            if (action === 'resume' && local) return session.resume();
            if (action === 'disconnect') { await session.disconnect(); return session.status(); }
            if (action === 'select') return select({ id, preset }, local);
            if (action === 'connect') {
                if ((id && id !== session.profile.id) || (preset && preset !== selectedPreset)) {
                    await select({ id, preset }, local);
                }
                if (session.status().phase === 'ready') return session.observe();
                return session.connect(session.profile);
            }
            fail('INVALID_INPUT', '不支持的会话操作');
        });
    }

    async function share({ text = '', image }) {
        if (session.profile.adapter !== 'manual') fail('NO_SHARE', '请先选择手动分享配置');
        const scope = session.scope;
        const description = z.string().trim().max(2000).parse(text);
        if (!description && !image) fail('INVALID_INPUT', '请提供当前局面说明或一张截图');
        let bytes;
        if (image) {
            session.requireFeature('frames');
            const { resolved, stat } = await inspectFile(image);
            if (stat.size > 12 * 1024 * 1024) fail('INVALID_INPUT', '截图须小于 12 MiB');
            bytes = await fs.readFile(resolved);
        }
        scope.signal.throwIfAborted();
        if (!session.target) await session.connect(session.profile);
        scope.signal.throwIfAborted();
        return session.share({ text: description, bytes });
    }

    function whenOffline(operation) {
        return exclusive(async () => {
            if (session.target) fail('ALREADY_CONNECTED', '修改连接和预设前请先断开游戏');
            return operation();
        });
    }

    const operations = {
        status: () => ({ ...session.status(), selectedPreset, input: listener.state(),
            stage: { ...presentation.status(), panels: panels.summaries() }, ...(play && { play: play.status() }) }),
        'service.quit': () => {
            // Flush the CLI acknowledgement before closing the loopback server.
            setTimeout(onQuit, 100).unref();
            return { stopping: true };
        },
        'panel.choose': ({ id, revision, buttonId }) => {
            if (!panels.click(id, revision, buttonId, 'cli')) fail('STALE_PANEL', '浮窗或按钮已失效, 请重新获取');
            return { accepted: true, sequence: session.sequence };
        },
        'panel.dismiss': ({ id, revision }) => {
            if (!panels.dismiss(id, revision)) fail('STALE_PANEL', '浮窗已失效, 请重新获取');
            return { removed: true };
        },
        'mcp.config': () => clientConfig,
        'live2d.status': () => live2d.status(library.home),
        'live2d.install': input => live2d.install(library.home, input),
        'rules.get': () => rules.describe(),
        'rules.use': async ({ use }) => {
            const chosen = await rules.use(preferenceSchema.shape.rules.removeDefault().parse(use));
            play?.arrive();
            return chosen;
        },
        'profiles.list': () => ({ profiles: library.list(), issues: library.issues }),
        'profiles.show': ({ id }) => {
            const item = library.sources.get(id);
            if (!item) fail('NO_PROFILE', '配置不存在');
            return JSON.parse(item.text);
        },
        'profiles.import': ({ profile, replace }) => whenOffline(async () => {
            const id = await library.saveProfile({ text: JSON.stringify(profile), originalId: replace === true ? profile.id : undefined });
            if (id === session.profile.id) await select({ id, preset: 'assistant' }, true);
            return { id };
        }),
        'connectors.list': () => connectors.read(),
        'connectors.set': ({ id, target, replace }) => whenOffline(async () => {
            const registry = await connectors.read();
            const operation = replace === true && Object.hasOwn(registry.connectors, id) ? 'edit' : 'add';
            await connectors.save({ id, target, base: registry.revision, operation });
            return { id, operation };
        }),
        'connectors.remove': ({ id }) => whenOffline(async () => {
            const { revision } = await connectors.read();
            await connectors.save({ id, base: revision, operation: 'remove' });
            return { id, removed: true };
        }),
        'presets.list': () => presets(library.settings),
        'presets.set': ({ id, preset }) => whenOffline(async () => {
            const current = library.settings.customPresets;
            if (id && !Object.hasOwn(current, id)) fail('NO_PRESET', '只能编辑已有自定义预设, 新建时省略 id');
            if (!id && Object.keys(current).length >= 32) fail('PRESETS_FULL', '最多保存 32 个自定义预设');
            const key = id || randomUUID();
            const item = presetSchema.parse(presetFor(preset.role, preset));
            await library.update({ customPresets: { ...current, [key]: item } });
            if (id === selectedPreset) await select({ preset: item.role === 'player' ? 'assistant' : key }, true);
            return { id: key, preset: item };
        }),
        'presets.remove': ({ id }) => whenOffline(async () => {
            const customPresets = { ...library.settings.customPresets };
            if (!Object.hasOwn(customPresets, id)) fail('NO_PRESET', '只能移除已有自定义预设');
            delete customPresets[id];
            if (id === selectedPreset) await select({ preset: 'assistant' }, true);
            await library.update({ customPresets });
            return { id, removed: true };
        }),
        'input.ask': ({ text }) => hear(text, 'text'),
        'input.mic': input => mic(input, true),
        'input.share': input => exclusive(() => share(input)),
        'data.list': () => data.list(session.profile.id),
        'data.inspect': input => data.preview(input),
        'data.bind': input => data.bind(session.profile.id, input),
        'data.unbind': async ({ id }) => ({ removed: await data.unbind(session.profile.id, id) }),
        'sources.list': () => guidance.sources(session.profile),
        'sources.set': ({ sources }) => guidance.saveSources(session.profile, sources),
        'skill.pending': () => guidance.pending(session.profile, session.preset),
        'skill.approve': ({ id }) => exclusive(async () => {
            const item = guidance.pending(session.profile, session.preset);
            if (!item || id !== item.id) fail('STALE_SKILL', '草稿不存在或已更新');
            return guidance.save(session.profile, session.preset, { ...item, draftId: id });
        }),
        'skill.discard': ({ id }) => {
            if (!id || id !== guidance.pending(session.profile, session.preset)?.id) fail('STALE_SKILL', '草稿不存在或已更新');
            return { removed: guidance.discard(session.profile, session.preset) };
        },
        'skill.import': ({ goal, content }) => exclusive(async () => {
            const { profile, preset } = session;
            const current = await guidance.read(profile, preset);
            return guidance.save(profile, preset, { goal, content, base: current?.revision || null });
        }),
        'notebook.clear': ({ id }) => {
            if (id !== session.profile.id) fail('WRONG_PROFILE', '请明确指定当前游戏配置的 id');
            return book.clear(id);
        },
        ...(play && {
            'play.windows': async () => ({ windows: await play.windows() }),
            'play.open': ({ url }) => play.open(url),
            'play.grant': (input, signal) => play.grant(input, signal),
            'play.tell': ({ text }) => hear(text, 'text'),
            'play.stop': () => play.stop(),
            'play.release': () => play.release(),
            'play.listen': (input, signal) => play.listen(input, signal)
        })
    };

    async function control(operation, args, signal) {
        try {
            signal?.throwIfAborted();
            if (operation.startsWith('session.')) return await sessionAction({ ...args, action: operation.slice(8) }, true);
            if (operation.startsWith('avatar.')) return await character.perform(operation.slice(7), args, true, signal);
            if (!play && operation.startsWith('play.')) fail('NO_PLAY', t('play.classic'));
            if (!Object.hasOwn(operations, operation)) fail('UNKNOWN_OPERATION', t('control.unknown'));
            return await operations[operation](args, signal);
        } catch (error) {
            if (error instanceof SessionError) throw error;
            if (error.name === 'ZodError') fail('INVALID_INPUT', t('control.invalid', error.issues[0].path.join('.') || 'input'));
            if (error.name === 'AbortError') fail('INTERRUPTED', t('play.cancelled'));
            if (['DataError', 'NotebookError'].includes(error.name)) fail(error.code, error.message);
            fail('CONTROL_FAILED', error.code ? t('control.trouble') : error.message.slice(0, 320));
        }
    }

    return { control, sessionAction, mic: input => mic(input, false), listener, character,
        close() { session.off('event', onEvent); listener.stop(); } };
}

module.exports = { createController };
