#!/usr/bin/env node
'use strict';

const { parseArgs } = require('node:util');
const { loadProfiles, readProfile } = require('../runtime/profiles');
const { defaultHome, startService } = require('../runtime/service');
const { GameSession } = require('../runtime/session');
const { presetFor } = require('../runtime/modes');
const { closest, t } = require('../i18n');
const { systemLanguage } = require('./alice-texts.cjs');

async function run() {
    const { values } = parseArgs({ options: {
        profile: { type: 'string' }, file: { type: 'string' }, list: { type: 'boolean' },
        port: { type: 'string' }, mode: { type: 'string' },
        'allow-mic': { type: 'boolean' }, classic: { type: 'boolean' }, help: { type: 'boolean' }
    } });
    if (values.help) {
        console.log('node bin/service.cjs [--port PORT] [--allow-mic] [--classic [--list] [--profile ID | --file PROFILE.json] [--mode assistant|coach|player|commentator]]');
        return;
    }
    if (values.profile && values.file) throw new Error('请只使用 --profile 或 --file 其中一项');
    const { classic } = values;
    if (!classic && ['list', 'profile', 'file', 'mode'].some(name => values[name] !== undefined)) {
        throw new Error('游戏配置和工作方式只用于旧工具, 请加上 --classic');
    }
    const home = defaultHome();
    const { profiles, issues } = await loadProfiles(home);
    for (const issue of issues) console.error(issue);
    if (values.list) {
        for (const { id, name, adapter } of profiles.values()) console.log(`${id}\t${adapter}\t${name}`);
        return;
    }
    const profile = values.file ? await readProfile(values.file) : profiles.get(values.profile);
    if (values.profile && !profile) throw new Error('没有找到该配置, 请用 --list 检查');
    const session = new GameSession({ home, preset: presetFor(values.mode ?? 'assistant'), profile: profile || profiles.get('general') });
    const print = event => process.stdout.write(JSON.stringify(event) + '\n');
    session.on('event', print);
    // There is no character here. Its lines go to the event stream for whoever wants to present them.
    const presentation = classic ? {} : {
        perform: line => print({ type: 'perform', ...line }), heard: input => print({ type: 'heard', ...input }),
        ai: state => print({ type: 'ai', state }), stop: () => print({ type: 'stop' })
    };
    let readline;
    const service = await startService({ home, session, presentation, tools: classic ? undefined : 'play',
        allowMic: !!values['allow-mic'], systemLanguage: () => closest(systemLanguage()),
        onQuit() { readline?.close(); void close(); },
        port: values.port === undefined ? 0 : Number(values.port) });
    let closing;
    const close = () => closing ??= service.close();
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    if (process.stdin.isTTY) {
        readline = require('node:readline').createInterface({ input: process.stdin });
        const { play } = service;
        const commands = play ? { tell: text => play.tell({ text }), stop: () => play.stop(), release: () => play.release() }
            : { ask: text => session.postInput(text), pause: () => session.pause(), resume: () => session.resume() };
        readline.on('line', async line => {
            const [, name, text] = /^\s*(\S*)\s*(.*)$/u.exec(line);
            try {
                if (name === 'quit') { readline.close(); await close(); }
                else if (Object.hasOwn(commands, name)) await commands[name](text);
            } catch (error) { console.error(error.message); }
        });
        readline.once('SIGINT', () => { readline.close(); void close(); });
        readline.once('close', () => { void close(); });
        console.error(play ? t('service.keys')
            : '输入 ask 问题, pause 暂停, resume 恢复, quit 退出.');
    }
    console.error(`AliceVTB MCP · ${service.url}\n${JSON.stringify(service.clientConfig)}`);
    try {
        if (profile) await session.connect(profile);
    } catch (error) {
        readline?.close();
        await close();
        throw error;
    }
}

run().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
