'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { StageDirector } = require('../studio/director');
const { createVoices } = require('../runtime/speech/prepare');

const flush = () => new Promise(resolve => setImmediate(resolve));

// A silent WAV that remembers which line it belongs to.
function recording(text, seconds = 1) {
    const wav = Buffer.alloc(44 + 8000 * seconds);
    wav.write('RIFF');
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(4000, 24);
    wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(8000 * seconds, 40);
    return Object.assign(wav, { text });
}

function setup(t, { provider = 'system', speak } = {}) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const settings = { provider, voice: '3', rate: 1, volume: 70 };
    const events = [];
    const played = [];
    const spoken = [];
    const warmed = [];
    const director = new StageDirector({
        settings: () => settings, broadcast: (type, data) => events.push({ type, ...data }),
        play: ({ sequence, wav }) => played.push({ sequence, text: wav.text }),
        speak: speak ?? (async text => { spoken.push(text); return recording(text); }), warm: ({ provider }) => warmed.push(provider)
    });
    t.after(() => director.stop());
    const lines = () => events.filter(event => event.type === 'cue').map(event => event.cue.text);
    const last = type => events.findLast(event => event.type === type);
    return { director, settings, events, played, spoken, warmed, lines, last,
        perform: (kind, text, rest) => director.perform({ kind, cue: { text }, ...rest }),
        finish: () => director.finish(director.current.sequence) };
}

test('a plan or result that nobody heard yet gives way to a newer one, and an answer goes first', t => {
    const { director, perform, lines, finish, events } = setup(t);
    for (const [kind, text] of [['before', '先点这个'], ['hit', '拿到了'], ['miss', '没反应'], ['reply', '听到了'], ['reply', '换一个']]) {
        perform(kind, text);
        assert.equal(lines().at(-1), text);
    }
    perform('say', '晚点再聊');
    perform('hit', '完成了');
    perform('say', '最后再聊');
    assert.equal(lines().at(-1), '换一个');
    assert.deepEqual(director.waiting.map(line => line.cue.text), ['晚点再聊', '完成了', '最后再聊']);
    for (let i = 0; i < 3; i++) finish();
    assert.deepEqual(lines().slice(-4), ['换一个', '完成了', '晚点再聊', '最后再聊']);
    assert.equal(events.some(event => event.type === 'ended'), false);
});

test('a line that can be heard is finished unless the user gets an answer', async t => {
    const { director, perform, lines, finish } = setup(t, { speak: async text => recording(text, 6) });
    perform('say', '两座矿井回本要两分钟, 扩仓库要十分钟');
    perform('before', '先开矿井');
    assert.deepEqual(lines(), ['两座矿井回本要两分钟, 扩仓库要十分钟']);
    await flush();
    assert.equal(director.remaining(), 6000 + '先开矿井'.length * 215);
    t.mock.timers.tick(1000);
    perform('hit', '开好了');
    assert.deepEqual(director.waiting.map(line => line.cue.text), ['开好了']);
    assert.equal(director.remaining(), 5000 + '开好了'.length * 215);
    for (const text of ['第一段', '第二段', '第三段']) perform('say', text);
    assert.deepEqual(director.waiting.map(line => line.cue.text), ['开好了', '第二段', '第三段']);
    finish();
    assert.equal(lines().at(-1), '开好了');
    await flush();
    // What was waiting belongs to the plan that the user just changed.
    perform('reply', '马上回答你');
    assert.equal(lines().at(-1), '马上回答你');
    assert.deepEqual(director.waiting, []);
});

test('the time that a line still needs is right for English as well, where a letter is short', async t => {
    const { director, perform } = setup(t, { speak: async text => recording(text, 6) });
    perform('say', '先看看');
    await flush();
    // The English voice of Windows takes 4.4 seconds for this.
    perform('say', 'Two mines pay for themselves in two minutes, a bigger store takes ten.');
    const ms = director.remaining() - 6000;
    assert(ms > 4000 && ms < 5400, String(ms));
});

test('a talk keeps its order and its pauses while a result slips in between', async t => {
    const { director, lines, finish, last, spoken, perform } = setup(t, { speak: async text => { spoken.push(text); return recording(text, 2); } });
    const talk = (name, texts) => texts.forEach(([text, pause], index) => director.perform({ id: `${name}-${index}`, kind: 'say', cue: { text }, talk: name, pause }));
    talk('a', [['图书馆 25 根木头'], ['第三间小屋 31 根'], ['知识比房子便宜', 0.8]]);
    assert.deepEqual(lines(), ['图书馆 25 根木头']);
    await flush();
    assert.equal(director.remaining(), 2000 + 280 + '第三间小屋 31 根'.length * 215 + 800 + '知识比房子便宜'.length * 215);
    finish();
    // The breath before the next sentence.
    assert.equal(last('quiet').sequence, director.current.sequence);
    assert.equal(lines().length, 1);
    t.mock.timers.tick(280);
    assert.equal(lines().at(-1), '第三间小屋 31 根');
    await flush();
    perform('hit', '猫来了');
    finish();
    assert.equal(lines().at(-1), '猫来了');
    await flush();
    // Longer than a line may usually wait. The rest of the talk had to wait for the voice before it.
    t.mock.timers.tick(3900);
    finish();
    assert.equal(lines().at(-1), '知识比房子便宜');
});

test('new talks wait for the one that has begun, and an answer ends it', async t => {
    const { director, lines, finish, perform } = setup(t);
    const talk = (name, texts) => texts.forEach((text, index) => director.perform({ id: `${name}-${index}`, kind: 'say', cue: { text }, talk: name }));
    talk('a', ['一', '二', '三']);
    for (const name of ['b', 'c', 'd']) talk(name, [`${name}1`, `${name}2`]);
    assert.deepEqual(director.waiting.map(line => line.cue.text), ['二', '三', 'c1', 'c2', 'd1', 'd2']);
    await flush();
    finish();
    // Nothing that is less important may use the breath of a talk.
    perform('say', '插队');
    assert.deepEqual(lines(), ['一']);
    t.mock.timers.tick(280);
    assert.equal(lines().at(-1), '二');
    await flush();
    director.perform({ id: 'r-0', kind: 'reply', cue: { text: '听到了' }, talk: 'r' });
    director.perform({ id: 'r-1', kind: 'reply', cue: { text: '马上改' }, talk: 'r' });
    assert.equal(lines().at(-1), '听到了');
    assert.deepEqual(director.waiting.map(line => line.cue.text), ['马上改']);
});

test('the voice gets the mood that was written, and a prepared result is not made again', async t => {
    const requests = [];
    const { director, perform } = setup(t, { speak: async (text, { emotion }) => { requests.push([text, emotion]); return recording(text); } });
    director.prepare([{ id: 'a', cue: { text: '盖好了' } }]);
    perform('hit', '盖好了', { id: 'a' });
    await flush();
    director.perform({ kind: 'reply', cue: { text: '什么', emotion: 'surprised' } });
    await flush();
    assert.deepEqual(requests, [['盖好了', undefined], ['什么', 'surprised']]);
});

test('a Japanese voice stays silent for lines without Japanese words', async t => {
    const { director, spoken, perform, last, lines } = setup(t, { provider: 'voicevox' });
    director.prepare([{ id: 'a', cue: { text: '开矿井' } }]);
    perform('hit', '开矿井', { id: 'a' });
    await flush();
    assert.deepEqual([spoken, lines()], [[], ['开矿井']]);
    t.mock.timers.tick(2500);
    assert.ok(last('ended'));
    director.perform({ kind: 'hit', cue: { text: '开矿井', speech: '鉱山を開くよ' } });
    await flush();
    assert.deepEqual(spoken, ['鉱山を開くよ']);
});

test('a result removes the plan nobody heard and outdated lines are not spoken later', t => {
    const { director, perform, lines, finish } = setup(t);
    perform('reply', '好的');
    perform('before', '先点左边');
    perform('hit', '打开了');
    assert.deepEqual(director.waiting.map(line => line.cue.text), ['打开了']);
    t.mock.timers.tick(9500);
    finish();
    assert.deepEqual(lines(), ['好的']);
    perform('reply', '再说一次');
    perform('before', '再点右边');
    perform('say', '今天手气不错');
    t.mock.timers.tick(2000);
    finish();
    assert.deepEqual(lines(), ['好的', '再说一次', '今天手气不错']);
    perform('reply', '最后一次');
    perform('miss', '没有打开');
    t.mock.timers.tick(9000);
    finish();
    assert.equal(lines().at(-1), '没有打开');
    // The news still counts when a long sentence comes to its end.
    perform('reply', '等一下, 我先把这句说完');
    perform('hit', '盖好了');
    t.mock.timers.tick(7000);
    finish();
    assert.equal(lines().at(-1), '盖好了');
});

test('both results are ready in advance and only the real one is played', async t => {
    const { director, played, spoken, perform, last } = setup(t);
    director.prepare([{ id: 'a', cue: { text: '领到了' } }, { id: 'b', cue: { text: '咦', speech: 'あれ' } }]);
    await flush();
    assert.deepEqual(spoken, ['领到了', 'あれ']);
    assert.deepEqual(played, []);
    perform('hit', '领到了', { id: 'a' });
    director.discard(['b', 'unknown']);
    await flush();
    assert.deepEqual(played.map(entry => entry.text), ['领到了']);
    assert.equal(spoken.length, 2);
    assert.equal(last('voice').duration, 1000);
    perform('miss', '咦', { id: 'b' });
    await flush();
    assert.deepEqual(spoken.slice(2), ['咦']);
});

test('an interrupted line that was not synthesized yet does not delay the next one', async t => {
    const started = [];
    const first = Promise.withResolvers();
    const { director, perform, played } = setup(t, { provider: 'system', speak(text) {
        started.push(text);
        return text === '第一句' ? first.promise : Promise.resolve(recording(text));
    } });
    perform('say', '第一句');
    perform('say', '第二句');
    perform('reply', '第三句', { id: 'c' });
    director.discard(['c']);
    first.resolve(recording('第一句'));
    await flush();
    assert.deepEqual(started, ['第一句', '第三句']);
    assert.deepEqual(played.map(entry => entry.text), ['第三句']);
});

test('a prepared line is spoken again after the user picked another voice', async t => {
    const { director, settings, spoken, played, perform } = setup(t);
    director.prepare([{ id: 'a', cue: { text: '走吧' } }]);
    await flush();
    settings.voice = '8';
    perform('before', '走吧', { id: 'a' });
    await flush();
    assert.deepEqual(spoken, ['走吧', '走吧']);
    assert.equal(played.length, 1);
    settings.provider = 'mute';
    director.prepare([{ id: 'c', cue: { text: '静音' } }]);
    perform('hit', '静音', { id: 'c' });
    await flush();
    assert.equal(spoken.length, 2);
    assert.equal(played.length, 1);
});

test('lines are prepared one after another while an urgent line overtakes them', { timeout: 5000 }, async () => {
    const started = [];
    const open = new Map();
    const voices = createVoices({ speak(text) {
        started.push(text);
        const job = Promise.withResolvers();
        open.set(text, job);
        return job.promise;
    } });
    const line = (text, provider = 'voicevox') => ({ text, provider, voice: '', rate: 1 });
    for (const text of ['一', '二', '三']) voices.prepare(text, line(text));
    assert.deepEqual(started, ['一']);
    const urgent = voices.take('三', line('三'));
    assert.deepEqual(started, ['一', '三']);
    voices.discard('二');
    open.get('三').resolve('audio');
    assert.equal(await urgent, 'audio');
    open.get('一').resolve();
    await flush();
    assert.deepEqual(started, ['一', '三']);
    voices.prepare('四', line('四', 'system'));
    const next = voices.take('五', line('五', 'system'));
    assert.deepEqual(started.slice(2), ['四']);
    open.get('四').reject(new Error('busy'));
    await flush();
    assert.deepEqual(started.slice(2), ['四', '五']);
    open.get('五').resolve('later');
    assert.equal(await next, 'later');
    await flush();
    // A line whose preparation failed gets a second chance when it is needed.
    const again = voices.take('四', line('四', 'system'));
    open.get('四').resolve('retried');
    assert.equal(await again, 'retried');
});

test('a thought stays silent and leaves the current line alone', async t => {
    const { director, perform, spoken, events, last } = setup(t);
    perform('say', '先看看背包');
    perform('thought', '木材还差五份');
    perform('thought', '东边的树更近');
    await flush();
    assert.deepEqual(spoken, ['先看看背包']);
    assert.equal(events.filter(event => event.type === 'thought').length, 2);
    assert.equal(director.current.cue.text, '先看看背包');
    t.mock.timers.tick(3300);
    assert.equal(last('forgotten').sequence, last('thought').sequence);
    assert.equal(events.filter(event => event.type === 'forgotten').length, 1);
});

test('stop silences everything at once and late audio cannot come back', async t => {
    const audio = Promise.withResolvers();
    const { director, perform, events, played } = setup(t, { speak: () => audio.promise });
    director.prepare([{ id: 'a', cue: { text: '成功' } }]);
    perform('reply', '马上就好');
    perform('say', '等一下再说');
    perform('thought', '还没想好');
    const before = performance.now();
    director.stop();
    assert.ok(performance.now() - before < 100);
    assert.deepEqual(events.slice(-2).map(event => event.type), ['forgotten', 'ended']);
    assert.equal(director.current, null);
    assert.equal(director.waiting.length, 0);
    const count = events.length;
    audio.resolve(recording('马上就好'));
    await flush();
    t.mock.timers.tick(60000);
    assert.deepEqual(played, []);
    assert.equal(events.length, count);
    director.stop();
    assert.equal(events.length, count);
});

test('the user is acknowledged at once, and honestly while no AI is connected', t => {
    const { director, events, warmed } = setup(t);
    director.ai('listening');
    assert.deepEqual(warmed, []);
    director.heard({ text: '别点那个' });
    assert.deepEqual(events, [{ type: 'ai', state: 'listening' }, { type: 'heard', offline: false }]);
    assert.deepEqual(warmed, ['system']);
    director.ai('offline');
    director.heard({ text: '在吗' });
    assert.equal(events.at(-1).offline, true);
    assert.equal(warmed.length, 1);
    director.ai('thinking');
    director.ai('thinking');
    assert.equal(events.filter(event => event.state === 'thinking').length, 1);
    assert.equal(warmed.length, 2);
});

test('results are acted out by default, while an explicit emotion or motion wins', t => {
    const { director, perform, last } = setup(t);
    perform('hit', '拿到了');
    assert.deepEqual(last('cue').cue, { text: '拿到了', emotion: 'happy', motion: 'cheer' });
    perform('hit', '又拿到了');
    assert.deepEqual(last('cue').cue, { text: '又拿到了', emotion: 'happy', motion: 'nod' });
    director.perform({ kind: 'hit', cue: { text: '侥幸', emotion: 'surprised' } });
    assert.deepEqual(last('cue').cue, { text: '侥幸', emotion: 'surprised' });
    perform('say', '继续');
    assert.equal(last('cue').cue.text, '侥幸');
});

test('a short result stays readable after its voice and any new line may replace it', async t => {
    const { director, perform, last, lines, finish, events } = setup(t);
    perform('hit', '好');
    await flush();
    t.mock.timers.tick(500);
    finish();
    assert.equal(last('quiet').sequence, director.current.sequence);
    assert.equal(last('ended'), undefined);
    t.mock.timers.tick(1200);
    assert.equal(last('ended'), undefined);
    t.mock.timers.tick(200);
    assert.ok(last('ended'));
    perform('hit', '中了');
    await flush();
    finish();
    perform('say', '下一个');
    assert.equal(lines().at(-1), '下一个');
    assert.equal(events.filter(event => event.type === 'ended').length, 1);
});

test('without a working voice engine the caption still appears and ends', async t => {
    const { perform, last, director } = setup(t, { speak: async () => { throw new Error('引擎未启动'); } });
    perform('say', '没有声音也能看到');
    await flush();
    assert.equal(last('speech-error').type, 'speech-error');
    t.mock.timers.tick(2500);
    assert.ok(last('ended'));
    assert.equal(director.current, null);
});

test('a slow engine may be late with an explanation, but not with a result', async t => {
    const audio = new Map();
    const { perform, played, last } = setup(t, { speak: text => new Promise(resolve => audio.set(text, () => resolve(recording(text)))) });
    for (const [kind, text, seconds, heard] of [['say', '先开矿井', 14, true], ['hit', '开好了', 9, false]]) {
        perform(kind, text);
        await flush();
        t.mock.timers.tick(seconds * 1000);
        audio.get(text)();
        await flush();
        assert.equal(played.some(entry => entry.text === text), heard, text);
        // One step for the voice and one for the caption that stays a little longer.
        for (const ms of [4000, 2000]) t.mock.timers.tick(ms);
        assert.ok(last('ended'));
    }
});

test('commentary events are still spoken in order and drop the oldest of a long backlog', t => {
    const { director, lines, finish } = setup(t);
    for (let sequence = 1; sequence <= 5; sequence++) director.enqueue({ sequence, cue: { text: `第${sequence}句` } });
    assert.deepEqual(lines(), ['第1句']);
    for (let i = 0; i < 3; i++) finish();
    assert.deepEqual(lines(), ['第1句', '第3句', '第4句', '第5句']);
});
