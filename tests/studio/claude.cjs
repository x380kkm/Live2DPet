'use strict';

// The real Claude Code as the player. It gets the tools of AliceVTB and nothing else.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

function textOf(content) {
    return [].concat(content).map(item => item?.text ?? (typeof item === 'string' ? item : '')).join('');
}

function startClaude({ config, cwd, note, model = 'opus', effort, budget = 12, guide, onTurn = () => {} }) {
    const tools = ['look', 'act', 'say', 'script', 'table'].map(name => `mcp__alicevtb__${name}`).join();
    // The instructions, hooks and servers of the user stay out of this session.
    const args = ['-p', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config',
        '--mcp-config', config, '--tools', '', '--allowedTools', tools, '--setting-sources', '', '--no-session-persistence',
        '--max-budget-usd', String(budget), ...(effort ? ['--effort', effort] : []), ...(guide ? ['--append-system-prompt-file', guide] : [])];
    const child = spawn('claude', args, { cwd, windowsHide: true });
    const state = { pid: child.pid, calls: 0, turns: 0, cost: 0, final: undefined, problem: '', ended: false };
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', text => { state.problem = (state.problem + text).slice(-1500); });
    createInterface({ input: child.stdout }).on('line', line => {
        let event;
        try { event = JSON.parse(line); } catch { return; }
        for (const part of Array.isArray(event.message?.content) ? event.message.content : []) {
            if (part.type === 'tool_use') { state.calls++; note('call', { name: part.name.split('__').at(-1), input: part.input }); }
            if (part.type === 'text' && event.type === 'assistant') note('says', { text: part.text });
            if (part.type === 'tool_result') {
                const text = textOf(part.content);
                let reply;
                try { reply = JSON.parse(text); } catch { reply = { raw: text.slice(0, 300) }; }
                const { v, results, outdated, stopped, idle, unseen, met, heard, note: hint, raw, code, items, script, table } = reply;
                note('reply', { v, results, outdated, stopped, idle, unseen, heard: heard?.map(item => item.text), hint, raw, code, script, met, table,
                    size: text.length, items: items?.split('\n').length });
            }
        }
        if (event.type === 'system' && !['init', 'thinking_tokens'].includes(event.subtype)) note('system', { subtype: event.subtype });
        if (event.type === 'assistant' && event.message?.usage) {
            const { input_tokens: fresh = 0, cache_read_input_tokens: cached = 0, cache_creation_input_tokens: written = 0 } = event.message.usage;
            state.context = fresh + cached + written;
        }
        if (event.type === 'result') {
            state.final = event;
            state.turns += event.num_turns ?? 0;
            state.cost = event.total_cost_usd ?? state.cost;
            note('result', { text: event.result, subtype: event.subtype, turns: event.num_turns, cost: event.total_cost_usd, error: event.is_error });
            onTurn(event);
        }
    });
    state.exited = new Promise(resolve => {
        const end = () => { state.ended = true; resolve(); };
        child.once('close', end).once('error', error => { state.problem = error.message; end(); });
    });
    state.tell = text => child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`);
    state.finish = () => child.stdin.end();
    state.stop = () => child.kill();
    return state;
}

module.exports = { startClaude };
