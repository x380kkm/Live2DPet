'use strict';

(() => {
    const allowedTags = new Set(('div section article header footer h1 h2 h3 h4 p span em strong b i u s small mark ' +
        'br hr ul ol li code pre time table thead tbody tr td th figure figcaption blockquote sub sup kbd').split(' '));
    // A style sheet lists only longhands. Current browsers split `white-space` into two of them.
    const styles = new Set(('display flex flex-flow flex-wrap flex-direction flex-grow flex-shrink flex-basis ' +
        'grid-template-columns grid-template-rows grid-column grid-row align-items align-self align-content justify-content ' +
        'justify-items justify-self place-items gap row-gap column-gap padding padding-inline padding-block padding-top ' +
        'padding-bottom padding-left padding-right margin margin-inline margin-block margin-top margin-bottom margin-left ' +
        'margin-right width min-width max-width height max-height min-height box-sizing color background background-color ' +
        'background-image background-size background-position border border-top border-bottom border-left border-right ' +
        'border-color border-width border-style border-radius border-top-left-radius border-top-right-radius ' +
        'border-bottom-left-radius border-bottom-right-radius box-shadow font-size font-style font-weight font-family ' +
        'line-height letter-spacing white-space white-space-collapse text-wrap-mode word-break overflow-wrap text-align text-decoration text-transform text-shadow ' +
        'list-style-type vertical-align opacity font-variant-numeric').split(' '));

    function element(tag, value, className) {
        const node = document.createElement(tag);
        if (value !== undefined) node.textContent = value;
        if (className) node.className = className;
        return node;
    }

    function blockNode(block) {
        if (block.type === 'divider') return element('hr');
        if (block.type === 'text') return element('p', block.text, 'text');
        if (block.type === 'heading') return element('h3', block.text, 'heading');
        if (block.type === 'list') {
            const list = element('ul', undefined, 'list');
            list.append(...block.items.map(item => element('li', item)));
            return list;
        }
        const container = element('section', undefined, block.type);
        const label = element('div', undefined, 'row');
        const isBar = block.type === 'progress';
        label.append(element('span', block.label), element('strong', isBar ? `${block.value} / ${block.max}` : block.value));
        container.append(label);
        if (isBar) {
            const progress = element('progress');
            progress.max = block.max;
            progress.value = Math.min(block.max, block.value);
            container.append(progress);
        } else if (block.detail) container.append(element('small', block.detail));
        return container;
    }

    function safeContent(html, buttonFor) {
        // Parse in an inert template. Rebuild the tree from scratch, copying no URL, event or style attributes.
        const template = document.createElement('template');
        template.innerHTML = html;
        let budget = 400;
        function copy(source, depth) {
            if (--budget < 0 || depth > 14) return;
            if (source.nodeType === Node.TEXT_NODE) return document.createTextNode(source.textContent);
            if (source.namespaceURI !== 'http://www.w3.org/1999/xhtml') return;
            const tag = source.localName;
            if (tag === 'button') {
                const node = buttonFor(source.getAttribute('data-action'));
                if (node && /^[a-zA-Z0-9_ -]{1,128}$/u.test(source.className)) node.className += ' ' + source.className;
                return node;
            }
            if (!allowedTags.has(tag)) return;
            const node = element(tag);
            if (/^[a-zA-Z0-9_ -]{1,128}$/u.test(source.className)) node.className = source.className;
            for (const child of source.childNodes) {
                if (budget <= 0) break;
                const safe = copy(child, depth + 1);
                if (safe) node.append(safe);
            }
            return node;
        }
        const content = element('div', undefined, 'custom');
        for (const node of template.content.childNodes) {
            const safe = copy(node, 0);
            if (safe) content.append(safe);
            if (budget <= 0) break;
        }
        return content;
    }

    function safeSheet(css) {
        const output = new CSSStyleSheet();
        if (!css || /[@\\]|\/\*|:host|::|url\s*\(/iu.test(css)) return output;
        const source = new CSSStyleSheet();
        source.replaceSync(css);
        for (const rule of [...source.cssRules].slice(0, 64)) {
            if (!(rule instanceof CSSStyleRule) || !/^[\w\s.,>+~:()#*-]{1,200}$/u.test(rule.selectorText) ||
                /:(?!hover\b|active\b|disabled\b|first-child\b|last-child\b|nth-child\(\d{1,3}\))/iu.test(rule.selectorText)) continue;
            const index = output.insertRule(`${rule.selectorText} {}`, output.cssRules.length);
            const declarations = output.cssRules[index].style;
            for (const name of rule.style) {
                const value = rule.style.getPropertyValue(name);
                const border = /^border-(?:left|right|top|bottom)-(?:color|width|style)$/u.test(name);
                if ((!styles.has(name) && !border) || value.length > 420 || /[;{}@\\]|(?:url|image-set|attr|element|paint|expression)\s*\(/iu.test(value)) continue;
                if (/\d{5,}|(?:^|[^\w])\d+e[+-]?\d|\brepeat\s*\(/iu.test(value)) continue;
                declarations.setProperty(name, value);
            }
        }
        return output;
    }

    function renderContent(panel, click) {
        const root = element('div', undefined, 'content');
        root.append(element('h2', panel.title, 'title'));
        if (panel.text) root.append(element('p', panel.text, 'description'));
        for (const block of panel.blocks) root.append(blockNode(block));
        const available = new Map(panel.buttons.map(item => [item.id, item]));
        function buttonFor(id) {
            const item = available.get(id);
            if (!item) return;
            available.delete(id);
            const node = element('button', undefined, `action ${item.style}`);
            node.type = 'button';
            node.dataset.action = id;
            node.disabled = item.disabled;
            node.append(element('span', item.label));
            if (item.hint) node.append(element('small', item.hint));
            node.addEventListener('click', () => {
                if (panel.kind === 'choice') root.querySelectorAll('button').forEach(control => { control.disabled = true; });
                click(panel.revision, id);
            });
            return node;
        }
        if (panel.html) root.append(safeContent(panel.html, buttonFor));
        if (available.size) {
            const group = element('div', undefined, 'actions');
            for (const id of [...available.keys()]) group.append(buttonFor(id));
            root.append(group);
        }
        return root;
    }
    window.panelContent = { safeSheet, renderContent };
})();
