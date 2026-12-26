'use strict';

const { t } = require('../../i18n');

// Shows a calculated table as a floating panel, so that viewers can follow the plan.
const MOST_ROWS = 10;
const escape = text => String(text).replace(/[&<>]/gu, sign => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[sign]));
const steps = Array.from({ length: 11 }, (_, index) => index * 10);
const css = `
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; padding: 4px 7px; font-size: 11px; font-weight: 600; color: #7a7f9c; border-bottom: 1px solid #d9dcec; white-space: nowrap; }
td { padding: 5px 7px; border-bottom: 1px solid #eceef7; vertical-align: top; }
.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.new { font-weight: 700; color: #c2417c; }
.off { color: #b3b7cc; }
.focus { background-color: #fdeff6; font-weight: 600; }
.note { margin-top: 8px; padding: 7px 9px; border-radius: 8px; background-color: #f1f2fb; color: #3d4265; }
${steps.map(step => `.p${step} { background-image: linear-gradient(90deg, #cfe9dc ${step}%, transparent ${step}%); }`).join('\n')}`;

function boardPanel({ name, columns, rows, note, focus, every }, previous) {
    const list = Object.entries(rows);
    // A record is read from its end, a plan from its beginning.
    const chosen = every ? list.slice(-MOST_ROWS) : list.slice(0, MOST_ROWS);
    const cell = (value, row, column) => {
        const classes = [];
        const text = String(value);
        const percent = /^(\d+(?:\.\d+)?)%$/u.exec(text)?.[1];
        if (typeof value === 'number' || percent) classes.push('n');
        if (percent) classes.push(`p${steps[Math.min(10, Math.round(Number(percent) / 10))]}`);
        if (/^#[A-Z/0!?]+[!?A]$/u.test(text)) classes.push('off');
        else if (previous?.name === name && previous.rows[row] && previous.rows[row][column] !== value) classes.push('new');
        return `<td${classes.length ? ` class="${classes.join(' ')}"` : ''}>${classes.includes('off') ? '…' : escape(text)}</td>`;
    };
    const body = chosen.map(([row, values]) => `<tr${Number(row) === focus ? ' class="focus"' : ''}>${values.map((value, column) => cell(value, row, column)).join('')}</tr>`);
    const html = `<table><thead><tr>${columns.map(column => `<th>${escape(column)}</th>`).join('')}</tr></thead><tbody>${body.join('')}</tbody></table>` +
        (note ? `<p class="note">${escape(note)}</p>` : '');
    return { kind: 'card', title: list.length > chosen.length ? t('panel.rows', name, chosen.length, list.length) : name, html, css,
        theme: { palette: 'light', accent: '#c2417c', width: Math.min(620, Math.max(300, 90 + columns.length * 88)) } };
}

// Uses the panels of the desktop. A board that the user closed stays closed until the AI shows one again.
function createBoard(panels) {
    let previous;
    return board => {
        const open = panels.list().some(({ id }) => id === 'board');
        if (!board) {
            previous = undefined;
            if (open) panels.perform({ op: 'remove', id: 'board' });
            return;
        }
        const again = previous?.name === board.name;
        if (again && !open) return;
        panels.perform({ op: 'set', id: 'board', ...boardPanel(board, previous) });
        previous = board;
    };
}

module.exports = { createBoard, boardPanel };
