import { $, call, icon, on, busy, toast, report } from './view.js';

const fields = ['character', 'persona', 'petSize', 'followCursor', 'captions', 'inputs', 'background', 'provider', 'voice', 'rate', 'volume'];
const { t, setLanguage } = window.aliceText;
const voiceChoices = new Map();
const avatar = new window.AliceAvatar($('preview'));
let saved, petVisible, current, modelKey, fellBack = false, voiceRequest = 0;

function petState(visible) {
    petVisible = Boolean(visible);
    const button = $('toggle-pet');
    button.setAttribute('aria-pressed', String(petVisible));
    button.querySelector('.icon').replaceWith(icon(petVisible ? 'eye-off' : 'eye'));
    button.querySelector('span').textContent = t(petVisible ? 'pet.hide' : 'pet.show');
}

function trialButton() {
    const button = $('trial');
    button.title = t(current ? 'voice.stopHint' : 'voice.playHint');
    button.classList.toggle('playing', !!current);
    button.replaceChildren(icon(current ? 'stop' : 'play'), t(current ? 'voice.stop' : 'voice.play'));
}

function trialState(event) {
    current = event;
    trialButton();
    avatar.cue(event?.cue || {});
    avatar.setMouth(0);
    if (!event) document.body.dataset.speaking = 'false';
}

function updateValues() {
    $('rate-label').textContent = `${Number($('rate').value).toFixed(2)}×`;
    $('volume-label').textContent = `${$('volume').value}%`;
    for (const key of ['rate', 'volume']) {
        const input = $(key);
        input.style.setProperty('--progress', `${(input.value - input.min) / (input.max - input.min) * 100}%`);
    }
    $('counter').textContent = `${$('persona').value.length} / 1200`;
    const name = $('character').value.trim() || 'Alice';
    // Chinese keeps a space between its own characters and Latin ones.
    const spaced = window.aliceText.language === 'zh' && /^[a-z0-9]/i.test(name) ? ` ${name}` : name;
    $('trial-text').placeholder = $('provider').value === 'voicevox' ? 'こんにちは、今日もよろしくね。' : t('voice.hello', spaced);
}

function nameModel() {
    const name = $('model-name');
    name.textContent = fellBack ? t('avatar.fallback') : saved.modelUrl ? saved.modelName : t('avatar.builtin');
    name.title = name.textContent;
}

async function preview(settings) {
    const key = JSON.stringify([settings.modelUrl, settings.modelRevision]);
    if (key === modelKey) return;
    modelKey = key;
    fellBack = false;
    nameModel();
    $('default-model').disabled = !settings.modelUrl;
    const result = await avatar.load(settings.modelUrl);
    if (key !== modelKey) return;
    $('preview').dataset.model = result.type;
    if (result.error) {
        fellBack = true;
        nameModel();
        report(result.error);
    }
}

async function loadVoices() {
    const request = ++voiceRequest;
    const provider = $('provider').value;
    const muted = provider === 'mute';
    const field = $('voice');
    const hint = $('voice-hint');
    const retry = $('retry-voices');
    retry.hidden = true;
    hint.textContent = '';
    hint.title = '';
    field.disabled = true;
    field.replaceChildren(new Option(t(muted ? 'voice.muted' : 'voice.loading'), ''));
    $('rate').disabled = $('volume').disabled = muted;
    updateValues();
    if (muted) return;
    try {
        const list = await call('voices', provider);
        if (request !== voiceRequest) return;
        const selected = voiceChoices.get(provider) || '';
        field.replaceChildren(new Option(t('voice.auto'), ''));
        for (const voice of list) {
            const name = provider === 'system' ? voice.name.replace(/^Microsoft (.+) Desktop$/, '$1') : voice.name;
            const option = new Option(voice.lang ? `${name} · ${voice.lang}` : name, voice.id);
            option.title = voice.name;
            field.add(option);
        }
        if (selected && !list.some(item => String(item.id) === selected)) {
            field.add(new Option(t('voice.missing'), selected));
        }
        field.value = selected;
        field.title = field.selectedOptions[0].title || field.selectedOptions[0].textContent;
        field.disabled = false;
        if (provider === 'voicevox') hint.textContent = t('voice.credit');
        else if (!list.some(voice => voice.lang?.startsWith(`${saved.uiLanguage}-`))) hint.textContent = t('voice.noneHere');
    } catch (error) {
        if (request !== voiceRequest) return;
        hint.textContent = t(provider === 'voicevox' ? 'voice.noVoicevox' : 'voice.noSystem');
        hint.title = error.message;
        retry.hidden = false;
        field.replaceChildren(new Option(t('voice.none'), ''));
        field.title = hint.textContent;
    }
}

function formValues() {
    return Object.fromEntries(fields.map(key => {
        const input = $(key);
        if (key === 'voice' && input.disabled) return [key, voiceChoices.get($('provider').value) || ''];
        if (input.type === 'checkbox') return [key, input.checked];
        if (input.type === 'range' || key === 'petSize') return [key, Number(input.value)];
        return [key, input.value];
    }));
}

function settingsChanged(patch) {
    // A tray action or a pet resize may arrive while the user is editing a different field.
    const values = saved && formValues();
    const edited = key => values && values[key] !== saved[key];
    const next = { ...saved, ...patch };
    const syncVoice = !edited('provider') && !edited('voice') &&
        (!saved || next.provider !== saved.provider || next.voice !== saved.voice);
    for (const key of fields) {
        if (key === 'voice' || edited(key)) continue;
        const field = $(key);
        if (field.type === 'checkbox') field.checked = next[key];
        else if (field.value !== String(next[key])) field.value = next[key];
    }
    saved = next;
    const changed = setLanguage(next.uiLanguage);
    $('uiLanguage').value = next.uiLanguage;
    if (syncVoice) voiceChoices.set(next.provider, next.voice);
    if (syncVoice || changed) void loadVoices();
    if (changed) {
        // What this script has written itself is renewed here, everything else in setLanguage.
        petState(petVisible);
        trialButton();
        nameModel();
    }
    updateValues();
    void preview(next).catch(report);
}

async function save() {
    const input = formValues();
    const patch = { ...input, character: input.character.trim(), persona: input.persona.trim() };
    if (!patch.character) {
        $('character').focus();
        throw new Error(t('avatar.noName'));
    }
    const result = await call('preferences', patch);
    settingsChanged({ ...patch, ...result });
    for (const key of ['character', 'persona']) {
        if ($(key).value === input[key]) $(key).value = saved[key];
    }
    updateValues();
}

async function chooseModel(command) {
    $('pick-model').disabled = $('default-model').disabled = true;
    try {
        const next = await call(command);
        if (next) settingsChanged(next);
    } finally {
        $('pick-model').disabled = false;
        $('default-model').disabled = !saved.modelUrl;
    }
}

function bind() {
    for (const key of ['character', 'persona', 'volume', 'rate']) on(key, updateValues, 'input');
    on('uiLanguage', async () => {
        try { settingsChanged(await call('preferences', { uiLanguage: $('uiLanguage').value })); }
        finally { $('uiLanguage').value = saved.uiLanguage; }
    }, 'change');
    on('provider', loadVoices, 'change');
    on('retry-voices', loadVoices);
    on('voice', () => {
        voiceChoices.set($('provider').value, $('voice').value);
        const chosen = $('voice').selectedOptions[0];
        $('voice').title = chosen.title || chosen.textContent;
    }, 'change');
    on('pick-model', () => chooseModel('pickModel'));
    on('default-model', () => chooseModel('resetModel'));
    on('toggle-pet', () => busy($('toggle-pet'), async () => {
        const visible = await call('showPet', !petVisible);
        if (typeof visible === 'boolean') petState(visible);
    }));
    on('settings', event => {
        event.preventDefault();
        return busy($('save-settings'), async () => { await save(); toast(t('app.saved')); });
    }, 'submit');
    on('trial', () => busy($('trial'), async () => {
        if (current) return call('stop');
        await save();
        if (!petVisible) await call('showPet', true);
        await call('say', { text: $('trial-text').value.trim() || $('trial-text').placeholder, emotion: 'happy' });
    }));
    on('trial-text', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        $('trial').click();
    }, 'keydown');
    on(document, event => {
        if (event.isComposing) return;
        if (event.key === 'Escape') return call('hide');
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            $('settings').requestSubmit();
        }
    }, 'keydown');
    window.addEventListener('speech-play', () => { document.body.dataset.speaking = 'true'; });
    window.addEventListener('speech-failed', () => report(t('voice.noDevice')));
    window.addEventListener('pagehide', () => avatar.destroy());
}

function receive(type, data) {
    if (type === 'settings') settingsChanged(data);
    if (type === 'pet') petState(data);
    if (type === 'cue') trialState(data);
    if (type === 'ended' && current?.sequence === data.sequence) trialState(null);
    if (type === 'warning' || type === 'speech-error') report(data);
}

async function start() {
    document.querySelectorAll('i[data-icon]').forEach(node => node.replaceWith(icon(node.dataset.icon)));
    document.querySelectorAll('[data-cmd]').forEach(node => on(node, () => call(node.dataset.cmd)));
    for (const [language, texts] of Object.entries(window.I18N)) $('uiLanguage').add(new Option(texts['lang.name'], language));
    trialButton();
    const state = await call('state');
    settingsChanged(state.settings);
    petState(state.pet);
    bind();
    window.alice.listen(receive);
    if (state.modelWarning) report(state.modelWarning);
    document.body.dataset.ready = 'true';
}

start().catch(report);
