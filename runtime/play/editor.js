'use strict';

// Shows viewers of a show the program that the AI wrote for itself, and what it says while it runs.
const MOST_LINES = 22;
const MOST_LETTERS = 76;
const LAST_LOGS = 5;
// Long enough to read how it ended.
const STAYS_MS = 9000;

const escape = text => String(text).replace(/[&<>]/gu, sign => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[sign]));
const short = text => { const line = String(text).replace(/\s+/gu, ' ').trim(); return line.length > MOST_LETTERS ? `${line.slice(0, MOST_LETTERS - 1)}…` : line; };
const css = `
.code, .out { font-size: 12.5px; line-height: 1.6; font-family: "Cascadia Mono", Consolas, monospace; white-space: pre-wrap; }
.code div { display: flex; }
.code small { min-width: 24px; margin-right: 10px; text-align: right; color: #5f6390; font-size: 11px; }
.code em { color: #8fa58c; font-style: normal; }
.code .bad { background-color: #a8403a66; }
.out { margin-top: 10px; padding: 8px 10px; border-radius: 8px; background-color: #15162a; color: #b9c0e6; }
.out .bad { color: #ff8d82; }
.out .good { color: #8fd3a6; }`;
const states = { running: '运行中', done: '跑完了', failed: '报错了', timeout: '到时间了', stopped: '停下了' };

function editorPanel({ name, code, state, log = [], error, value }) {
    const source = code.split('\n'), broken = Number(/第 (\d+) 行/u.exec(error ?? '')?.[1]);
    // A mistake far down would not be seen otherwise.
    const from = broken > MOST_LINES - 3 ? Math.min(broken - 8, source.length - MOST_LINES + 1) : 0;
    const lines = source.slice(from, from + MOST_LINES).map((text, index) => {
        const number = from + index + 1, indent = /^ */u.exec(text)[0], [, before, comment = ''] = /^((?:[^/'"`]|\/(?!\/)|'[^']*'|"[^"]*"|`[^`]*`)*)(\/\/.*)?$/u.exec(short(text)) ?? [undefined, short(text)];
        return `<div${number === broken ? ' class="bad"' : ''}><small>${number}</small><span>${indent}${escape(before)}${comment && `<em>${escape(comment)}</em>`}</span></div>`;
    });
    const rest = source.length - from - lines.length;
    const out = [...log.slice(-LAST_LOGS).map(line => `<div>${escape(short(line))}</div>`), ...(error ? [`<div class="bad">${escape(short(error))}</div>`] : []), ...(value !== undefined ? [`<div class="good">→ ${escape(short(value))}</div>`] : [])];
    return {
        kind: 'card', title: `${name} · ${states[state] ?? '停下了'}`, css,
        html: `<div class="code">${lines.join('')}${rest > 0 ? `<div><small></small><span>… 还有 ${rest} 行</span></div>` : ''}</div>${out.length ? `<div class="out">${out.join('')}</div>` : ''}`,
        theme: { palette: 'night', accent: '#eba53a', width: 560 }, ttlMs: state === 'running' ? 0 : STAYS_MS
    };
}

// Only shows need it. A program that the viewer closed stays closed until the next one starts.
function createEditor(panels) {
    let shown;
    return view => {
        const open = panels.list().some(({ id }) => id === 'code');
        if (!view?.live) { if (open && !view) panels.perform({ op: 'remove', id: 'code' }); return; }
        if (shown === view.id && !open) return;
        shown = view.id;
        panels.perform({ op: 'set', id: 'code', ...editorPanel(view) });
    };
}

module.exports = { createEditor, editorPanel };
