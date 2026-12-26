'use strict';

// The texts of a page. An element names its text in `data-i18n`, and those of its attributes in `data-i18n-title`,
// `data-i18n-label` (for screen readers) and `data-i18n-ph` (the placeholder).
(() => {
    const parts = {
        'data-i18n': (node, text) => { node.textContent = text; },
        'data-i18n-title': (node, text) => { node.title = text; },
        'data-i18n-label': (node, text) => { node.setAttribute('aria-label', text); },
        'data-i18n-ph': (node, text) => { node.placeholder = text; }
    };
    let language = 'zh';
    const t = (key, ...values) => window.translate(language, key, ...values);

    // Returns whether anything changed, so that the page can renew the texts it has written itself.
    function setLanguage(next) {
        if (next === language || !window.I18N[next]) return false;
        language = next;
        document.documentElement.lang = t('lang.tag');
        for (const [name, write] of Object.entries(parts)) {
            for (const node of document.querySelectorAll(`[${name}]`)) write(node, t(node.getAttribute(name)));
        }
        return true;
    }

    window.aliceText = { t, setLanguage, get language() { return language; } };
})();
