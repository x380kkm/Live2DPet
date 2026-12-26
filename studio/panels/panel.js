'use strict';

(() => {
    const api = window.panelHost;
    const { t, setLanguage } = window.aliceText;
    const $ = id => document.getElementById(id);
    const host = $('surface').attachShadow({ mode: 'open' });
    const defaults = new CSSStyleSheet();
    defaults.replaceSync(`
        * { box-sizing: border-box; min-width: 0; margin: 0; }
        .content { display: grid; padding: 3px var(--padding) var(--padding); gap: var(--gap);
            color: var(--color); font: var(--size)/1.55 var(--font); overflow-wrap: anywhere; }
        .title { font-size: 1.3em; line-height: 1.33; font-weight: 700; letter-spacing: -.02em; }
        .heading { font-size: 1.05em; font-weight: 650; }
        .description,.text { white-space: pre-wrap; }
        .description,small { color: var(--muted); }
        ul, ol { padding-left: 1.4em; }
        li::marker,.row strong { color: var(--accent); }
        hr { width: 100%; border: none; height: 1px; background: color-mix(in srgb,var(--muted) 24%,transparent); }
        .row { display: flex; gap: 8px; align-items: baseline; justify-content: space-between; }
        .row strong { font-size: 1.08em; font-variant-numeric: tabular-nums; }
        .progress progress { display: block; width: 100%; appearance: none; border: none; height: 7px;
            margin-top: 7px; border-radius: 10px; overflow: hidden; background: var(--button); }
        progress::-webkit-progress-bar { background: transparent; }
        progress::-webkit-progress-value { border-radius: 10px; background: var(--accent); }
        .actions { display: grid; grid-template-columns: repeat(var(--columns),minmax(0,1fr)); gap: var(--gap); }
        button { cursor: pointer; border: 1px solid transparent; background: var(--button); color: var(--buttonText);
            font: inherit; font-size: .95em; font-weight: 600; min-height: 36px; padding: 8px 11px;
            border-radius: min(12px,var(--radius)); transition: filter .12s; overflow-wrap: anywhere; }
        button small { display: block; font-weight: 400; color: inherit; opacity: .82; margin-top: 2px; }
        button.primary { background: var(--accent); color: #fff; }
        button.quiet { color: var(--muted); background: transparent; border-color: color-mix(in srgb,var(--muted) 24%,transparent); }
        button.danger { background: #ffeaef; color: #99385b; }
        button:hover { filter: brightness(.95); border-color: color-mix(in srgb,var(--accent) 65%,transparent); }
        button:active { transform: translateY(1px); }
        button:disabled { opacity: .48; cursor: default; }
        table { width: 100%; } pre { white-space: pre-wrap; }
    `);
    const palettes = {
        light: ['#ffffff', '#24273c', '#656b83', '#6553ca', '#f0eefc', '#5341ae'],
        night: ['#1c2234', '#f5f6ff', '#aab4ce', '#7763e5', '#303952', '#dae0ff'],
        mint: ['#f7fffc', '#183e39', '#587d75', '#137763', '#daf3e9', '#185d4f'],
        rose: ['#fff9fb', '#512a3f', '#886379', '#b03e70', '#f9e4ef', '#98315f']
    };
    // Chinese and Japanese draw the same characters differently.
    const fontsFor = ([sans, serif]) => ({ system: `"Segoe UI Variable",${sans},sans-serif`, serif: `Georgia,${serif},serif`,
        mono: `Consolas,${sans},monospace` });
    const fonts = { zh: fontsFor(['"Microsoft YaHei UI"', '"SimSun"']), ja: fontsFor(['"Yu Gothic UI"', '"Yu Mincho"']) };
    let revision, current, collapsed = false;
    function measure() {
        if (revision) api.measure(revision, Math.ceil($('panel').getBoundingClientRect().height) + 20);
    }
    function expand() {
        $('viewport').hidden = collapsed;
        $('fold').setAttribute('aria-expanded', String(!collapsed));
        $('collapsed-title').textContent = collapsed ? current.title : '';
        measure();
    }
    $('fold').addEventListener('click', () => { collapsed = !collapsed; expand(); });
    $('dismiss').addEventListener('click', () => api.dismiss(revision));
    const observer = new ResizeObserver(measure);
    observer.observe($('panel'));
    api.listen((panel, maxHeight, language) => {
        setLanguage(language);
        const { theme } = panel;
        if (current?.kind !== panel.kind) collapsed = false;
        current = panel;
        revision = panel.revision;
        const colors = palettes[theme.palette || 'light'];
        const style = $('panel').style;
        ['background', 'color', 'muted', 'accent', 'button', 'buttonText'].forEach((key, i) => {
            style.setProperty(`--${key}`, theme[key] || colors[i]);
        });
        style.setProperty('--font', (fonts[language] ?? fonts.zh)[theme.font || 'system']);
        style.setProperty('--radius', `${theme.radius ?? 17}px`);
        style.setProperty('--padding', `${theme.padding ?? 17}px`);
        style.setProperty('--size', `${theme.fontSize ?? 14}px`);
        style.setProperty('--gap', `${theme.gap ?? 11}px`);
        style.setProperty('--columns', String(theme.columns ?? (panel.buttons.length >= 3 ? 2 : 1)));
        style.setProperty('--max-height', `${Math.max(72, maxHeight - 58)}px`);
        $('kind').textContent = `AliceVTB  ·  ${t(`panel.${panel.kind}`)}`;
        const scroll = $('viewport').scrollTop;
        host.adoptedStyleSheets = [defaults, window.panelContent.safeSheet(panel.css)];
        host.replaceChildren(window.panelContent.renderContent(panel, api.click));
        $('viewport').scrollTop = scroll;
        document.body.dataset.revision = String(revision);
        expand();
    });
})();
