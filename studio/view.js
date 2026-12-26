export const $ = id => document.getElementById(id);
export const call = (command, data) => window.alice.invoke(command, data);

export function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', `icons.svg#${name}`);
    svg.append(use);
    return svg;
}

let toastTimer;
export function toast(text, bad = false) {
    const box = $('toast');
    box.textContent = text;
    box.classList.toggle('bad', bad);
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.hidden = true; }, bad ? 6000 : 2100);
}

export function report(error) {
    toast(error?.message || String(error), true);
}

export function on(target, listener, event = 'click') {
    const node = typeof target === 'string' ? $(target) : target;
    node.addEventListener(event, async detail => {
        try { await listener(detail); } catch (error) { report(error); }
    });
}

export async function busy(node, operation) {
    if (node.disabled) return;
    node.disabled = true;
    try { return await operation(); } finally { node.disabled = false; }
}
