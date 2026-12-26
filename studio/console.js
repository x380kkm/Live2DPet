import { $, call, icon, on, busy, toast, report } from './view.js';

const fields = ['character', 'persona', 'petSize', 'followCursor', 'captions', 'inputs', 'background', 'provider', 'voice', 'rate', 'volume'];
const voiceChoices = new Map();
const avatar = new window.AliceAvatar($('preview'));
let saved, petVisible, current, modelKey, voiceRequest = 0;

function petState(visible) {
    petVisible = Boolean(visible);
    const button = $('toggle-pet');
    button.setAttribute('aria-pressed', String(petVisible));
    button.querySelector('.icon').replaceWith(icon(petVisible ? 'eye-off' : 'eye'));
    button.querySelector('span').textContent = petVisible ? '隐藏桌宠' : '显示桌宠';
}

function trialState(event) {
    current = event;
    const button = $('trial');
    button.title = event ? '停止播报' : '应用当前设置并试播';
    button.classList.toggle('playing', !!event);
    button.replaceChildren(icon(event ? 'stop' : 'play'), event ? '停止' : '试播');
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
    $('trial-text').placeholder = $('provider').value === 'voicevox' ? 'こんにちは、今日もよろしくね。' :
        `你好，我是${/^[a-z0-9]/i.test(name) ? ' ' : ''}${name}。`;
}

async function preview(settings) {
    const key = JSON.stringify([settings.modelUrl, settings.modelRevision]);
    if (key === modelKey) return;
    modelKey = key;
    const name = $('model-name');
    name.textContent = settings.modelUrl ? settings.modelName : '内置形象';
    name.title = name.textContent;
    $('default-model').disabled = !settings.modelUrl;
    const result = await avatar.load(settings.modelUrl);
    if (key !== modelKey) return;
    $('preview').dataset.model = result.type;
    if (result.error) {
        name.textContent = '已回退到内置形象';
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
    field.replaceChildren(new Option(muted ? '已静音' : '正在读取声音…', ''));
    $('rate').disabled = $('volume').disabled = muted;
    updateValues();
    if (muted) return;
    try {
        const list = await call('voices', provider);
        if (request !== voiceRequest) return;
        const selected = voiceChoices.get(provider) || '';
        field.replaceChildren(new Option('自动选择声音', ''));
        for (const voice of list) {
            const name = provider === 'system' ? voice.name.replace(/^Microsoft (.+) Desktop$/, '$1') : voice.name;
            const option = new Option(voice.lang ? `${name} · ${voice.lang}` : name, voice.id);
            option.title = voice.name;
            field.add(option);
        }
        if (selected && !list.some(item => String(item.id) === selected)) {
            field.add(new Option('已选声音暂不可用', selected));
        }
        field.value = selected;
        field.title = field.selectedOptions[0].title || field.selectedOptions[0].textContent;
        field.disabled = false;
        if (provider === 'voicevox') hint.textContent = '日语台词 · 请按角色要求署名';
    } catch (error) {
        if (request !== voiceRequest) return;
        hint.textContent = provider === 'voicevox' ? '未连接本机 VOICEVOX' : '未能读取系统语音';
        hint.title = error.message;
        retry.hidden = false;
        field.replaceChildren(new Option('暂不可用', ''));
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
    if (syncVoice) {
        voiceChoices.set(next.provider, next.voice);
        void loadVoices();
    }
    updateValues();
    void preview(next).catch(report);
}

async function save() {
    const input = formValues();
    const patch = { ...input, character: input.character.trim(), persona: input.persona.trim() };
    if (!patch.character) {
        $('character').focus();
        throw new Error('请输入角色名');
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
        return busy($('save-settings'), async () => { await save(); toast('设置已保存'); });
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
    window.addEventListener('speech-failed', () => report('当前设备无法播放声音'));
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
    const state = await call('state');
    settingsChanged(state.settings);
    petState(state.pet);
    bind();
    window.alice.listen(receive);
    if (state.modelWarning) report(state.modelWarning);
    document.body.dataset.ready = 'true';
}

start().catch(report);
