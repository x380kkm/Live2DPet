'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const release = require('./release.json');

const installHelp = 'Universal Game MCP 未安装或版本不符. 请在 AliceVTB 源码目录运行 pwsh -File scripts/setup-ugm.ps1';
const toolArguments = {
    get_game_window: ['window_title', 'process_name'],
    read_text: ['roi'],
    capture_screen: ['roi'],
    click_target: ['x', 'y', 'button', 'clicks', 'dry_run', 'verify'],
    press_keys: ['keys', 'duration_ms', 'dry_run'],
    verify_state: ['pre_capture_id', 'min_diff_ratio']
};

async function digest(file, text = true) {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error(installHelp);
    const bytes = await fs.readFile(file);
    return createHash('sha256').update(text ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes).digest('hex');
}

async function launchSpec({ home, fixture, dryRun }) {
    const data = home || process.env.ALICEVTB_HOME || path.join(os.homedir(), '.alicevtb');
    const root = process.env.ALICEVTB_UGM_HOME || path.join(data, 'integrations', 'ugm');
    if (!/^[a-z]:[\\/]/i.test(root) || process.platform !== 'win32') throw new Error(installHelp);
    const python = path.join(root, '.venv', 'Scripts', 'python.exe');
    const image = path.join(root, 'source', 'tests', 'fixtures', 'sim_fixture.png');
    const modulePath = path.join(root, '.venv', 'Lib', 'site-packages', 'ugm', 'server.py');
    const runner = path.join(root, 'alicevtb_window.py');
    try {
        if (!(await fs.stat(python)).isFile() || await digest(modulePath) !== release.serverSha256) {
            throw new Error(installHelp);
        }
        if (fixture) {
            if (await digest(image, false) !== release.fixtureSha256) throw new Error(installHelp);
        } else if (await digest(runner) !== await digest(path.join(__dirname, 'window.py'))) {
            throw new Error(installHelp);
        }
    } catch {
        throw new Error(installHelp);
    }

    // No profile fields can select a program, working directory, fixture path, or command line.
    const args = ['-I', '-B', '-u'];
    if (fixture) args.push('-m', 'ugm.server', '--fixture', path.relative(root, image));
    else args.push(runner);
    if (fixture || dryRun) args.push('--dry-run');
    args.push('--db-path', path.join(root, 'alicevtb.db'));
    return {
        command: python, args, cwd: root,
        env: { UGM_DATASET_COLLECTION: '0', UGM_PROVISIONAL_UI_LEARNING: '0', UGM_SEMANTIC_SELECTOR_LEARNING: '0' },
        // Python MCP includes the PNG in both structuredContent and its text fallback.
        maxBufferSize: 36 * 1024 * 1024, stderr: 'pipe'
    };
}

function validateTools(tools) {
    for (const [name, fields] of Object.entries(toolArguments)) {
        const schema = tools.find(tool => tool.name === name)?.inputSchema?.properties;
        if (!schema || fields.some(field => !Object.hasOwn(schema, field))) {
            throw new Error(`UGM 工具 ${name} 与已验证版本不兼容`);
        }
    }
}

async function openUgm({ home, fixture, dryRun, signal }) {
    const spec = await launchSpec({ home, fixture, dryRun });
    signal?.throwIfAborted();
    const client = new Client({ name: 'alicevtb-ugm', version: '1.0.0' });
    const transport = new StdioClientTransport(spec);
    transport.stderr.resume();
    try {
        await client.connect(transport, { signal, timeout: 45000 });
        const version = client.getServerVersion();
        if (version?.name !== 'universal-game-mcp' || version.version !== release.version) throw new Error(installHelp);
        const { tools } = await client.listTools(undefined, { signal, timeout: 10000 });
        validateTools(tools);
    } catch (error) {
        await client.close().catch(() => {});
        if (signal?.aborted) signal.throwIfAborted();
        throw new Error(`UGM 启动失败. ${installHelp}`, { cause: error });
    }
    return {
        async call(name, args, signal) {
            if (!Object.hasOwn(toolArguments, name) || Object.keys(args).some(k => !toolArguments[name].includes(k))) {
                throw new Error('UGM 工具或参数未开放');
            }
            signal?.throwIfAborted();
            const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 30000 });
            if (result.isError || !result.structuredContent) {
                throw new Error(`UGM ${name} 失败, 请检查游戏窗口、焦点与离线环境`);
            }
            const payload = result.structuredContent.result ?? result.structuredContent;
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('UGM 回执格式无效');
            return payload;
        },
        close: () => client.close()
    };
}

module.exports = { openUgm, launchSpec, validateTools };
