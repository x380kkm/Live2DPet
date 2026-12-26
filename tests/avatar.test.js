'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { AliceAvatar, checkModelUrl, prepareSettings, fitPortrait, portraitBounds, parameterDriver } =
    require('../studio/avatar/avatar.js');
const { gestures, findAct, motionNames } = require('../studio/avatar/acting.js');
const { choose, shapeFor } = require('../studio/avatar/puppet.js');
const { modelManifest, modelResponse } = require('../runtime/model-files');
const { parsePuppet } = require('../runtime/puppet');
const { build } = require('../scripts/build-pngtuber.cjs');
const { fetchSample, files } = require('../scripts/fetch-avatar.cjs');

const url = 'alice-model://current/Hiyori.model3.json';
const manifest = () => ({
    Version: 3,
    FileReferences: {
        Moc: '角色.moc3',
        Textures: ['Textures/主图 1.png'],
        Physics: 'physics/normal.physics3.json',
        Motions: { Idle: [{ File: 'idle.motion3.json', Sound: 'voice.wav' }] },
        Expressions: [{ Name: 'Smile', File: 'smile.exp3.json' }]
    }
});

test('the only model entry point is a local manifest served by the current model protocol', () => {
    assert.equal(checkModelUrl(url), url);
    assert.equal(checkModelUrl('alice-model://current/我的 模型.model3.json'),
        'alice-model://current/%E6%88%91%E7%9A%84%20%E6%A8%A1%E5%9E%8B.model3.json');
    for (const invalid of [
        'https://example.com/game.model3.json', 'file:///private/model.model3.json', 'data:text/plain,test',
        'alice-model://elsewhere/game.model3.json', 'alice-model://current/dir/model.model3.json',
        'alice-model://current/a%2fb.model3.json', 'alice-model://current/user.moc3', `${url}?asset=1`
    ]) assert.throws(() => checkModelUrl(invalid));
});

test('relative motion references work and the model cannot override the stage voice or base URL', () => {
    const settings = prepareSettings({ ...manifest(), url: 'https://example.com/' }, url);
    assert.equal(settings.url, url);
    assert.deepEqual(settings.FileReferences.Motions.Idle, [{ File: 'idle.motion3.json' }]);
    assert.match(settings.FileReferences.Textures[0], /^Textures\/主图 1\.png\?avatar=\d+$/);
    assert.notEqual(settings.FileReferences.Textures[0], prepareSettings(manifest(), url).FileReferences.Textures[0]);
});

test('all resource kinds including lazy motions are checked before the SDK receives the manifest', () => {
    const attempts = [
        ref => { ref.Moc = 'C:\\game.moc3'; },
        ref => { ref.Textures.push('/absolute.png'); },
        ref => { ref.Physics = '../other/physics.json'; },
        ref => { ref.Pose = 'https://example.org/pose.json'; },
        ref => { ref.DisplayInfo = 'data:a'; },
        ref => { ref.UserData = 'dir/%2E%2E/file.json'; },
        ref => { ref.Motions.Idle[0].File = '//server/other.motion3.json'; },
        ref => { ref.Motions.Idle[0].Sound = 'audio.wav?track=2'; },
        ref => { ref.Expressions[0].File = 'dir/.. /smile.exp3.json'; },
        ref => { ref.Motions.constructor = []; }
    ];
    for (const attempt of attempts) {
        const input = manifest();
        attempt(input.FileReferences);
        assert.throws(() => prepareSettings(input, url));
    }
    assert.throws(() => prepareSettings({}, url));
    assert.throws(() => prepareSettings({ Version: 3, FileReferences: { Textures: [] } }, url));
});

test('portrait framing ignores transparent padding, hidden meshes and window aspect ratio', () => {
    const internal = {
        width: 1000, height: 1600,
        coreModel: { getDrawableCount: () => 3, getDrawableOpacity: i => i ? 1 : 0 },
        localTransform: { a: 1, d: 1, tx: -10, ty: 5 },
        getDrawableBounds: i => [
            { x: 0, y: 0, width: 1000, height: 1600 },
            { x: 300, y: 100, width: 200, height: 800 },
            { x: 480, y: 200, width: 220, height: 1300 }
        ][i]
    };
    const box = portraitBounds(internal);
    assert.deepEqual(box, { x: 290, y: 105, width: 400, height: 1400 });
    for (const [width, height] of [[280, 520], [640, 240], [400, 400]]) {
        const { scale, x, y } = fitPortrait(box, width, height);
        assert.ok(Math.abs(x + (box.x + box.width / 2) * scale - width / 2) < 0.01);
        assert.ok(x + box.x * scale >= 0);
        assert.ok(y + box.y * scale >= 0);
        assert.ok(y + (box.y + box.height) * scale >= height);
    }
});

test('lip sync respects model-specific parameters and ignores missing expression controls', () => {
    const values = [];
    const ids = ['LipA', 'LipB', 'ParamMouthForm', 'ParamBrowLY'];
    const model = {
        settings: { getLipSyncParameters: () => ['LipA', 'LipB'] },
        coreModel: {
            getParameterCount: () => ids.length,
            getParameterIndex: id => ids.includes(id) ? ids.indexOf(id) : ids.length,
            setParameterValueByIndex: (index, value) => { values[index] = value; }
        }
    };
    const avatar = { emotion: 'happy', mouth: 0.7 };
    const drive = parameterDriver(model, avatar);
    drive();
    assert.deepEqual(values.slice(0, 2), [0.7, 0.7]);
    assert.equal(values.length, ids.length);
    assert.ok(values[2] > 0);
    avatar.mouth = 0;
    avatar.emotion = 'sad';
    drive();
    assert.deepEqual(values.slice(0, 2), [0, 0]);
    assert.ok(values[2] < 0);
});

test('the built-in character accepts bounded lip movement and only supported emotion names', () => {
    const avatar = Object.create(AliceAvatar.prototype);
    let shape;
    avatar.root = { dataset: {} };
    avatar.lips = { setAttribute: (_, value) => { shape = value; } };
    avatar.cue({ emotion: 'happy', text: '<svg onload=alert() />' });
    const closed = shape;
    avatar.setMouth(5);
    assert.notEqual(shape, closed);
    assert.equal(avatar.mouth, 1);
    avatar.setMouth(NaN);
    assert.equal(shape, closed);
    avatar.cue({ emotion: '__proto__' });
    assert.deepEqual(avatar.root.dataset, { emotion: 'neutral' });
});

test('a cue may name a motion group, one of its motions, a motion file or an expression', () => {
    const files = {
        motions: { Idle: [{ File: 'motions/idle_01.motion3.json' }], TapBody: [{ File: 'a.motion3.json' }, { File: 'wave.motion3.json' }] },
        expressions: [{ Name: '星星眼', File: 'expressions/star.exp3.json' }]
    };
    assert.deepEqual(findAct(files, 'tapbody'), { group: 'TapBody' });
    assert.deepEqual(findAct(files, 'TapBody:1'), { group: 'TapBody', index: 1 });
    assert.deepEqual(findAct(files, 'Wave'), { group: 'TapBody', index: 1 });
    assert.deepEqual(findAct(files, ' 星星眼 '), { expression: '星星眼' });
    for (const unknown of ['TapBody:2', 'nod', 'constructor', 'constructor:0', '__proto__', '', undefined, null, 3]) {
        assert.equal(findAct(files, unknown), null);
    }
    const names = motionNames({ FileReferences: { Motions: files.motions, Expressions: files.expressions } });
    for (const name of ['nod', 'TapBody', '星星眼', 'wave']) assert.ok(names.includes(name));
    assert.deepEqual(motionNames(), Object.keys(gestures));
});

test('motions and expressions of the model are played and missing ones fall back to a gesture or the emotion', () => {
    const calls = [];
    const expressionManager = {
        defaultExpression: 'rest', currentExpression: 'rest',
        setExpression(name) { calls.push(['expression', name]); this.currentExpression = name; },
        resetExpression() { calls.push(['reset']); }
    };
    const avatar = Object.create(AliceAvatar.prototype);
    avatar.root = { dataset: {} };
    avatar.gesture = name => calls.push(['gesture', name]);
    avatar.model = {
        internalModel: { motionManager: { expressionManager }, settings: {
            motions: { TapBody: [{ File: 'tap.motion3.json' }] },
            expressions: [{ Name: 'Smile', File: 'smile.exp3.json' }, { Name: '生气', File: 'angry.exp3.json' }]
        } },
        motion: async (...args) => { calls.push(['motion', ...args]); return true; }
    };
    const act = cue => { calls.length = 0; avatar.cue(cue); return calls; };
    assert.deepEqual(act({ motion: 'TapBody', emotion: 'focused' }), [['motion', 'TapBody', undefined, 3]]);
    assert.equal(avatar.emotion, 'focused');
    assert.deepEqual(act({ motion: '生气' }), [['expression', '生气']]);
    assert.deepEqual(act({ emotion: 'happy' }), [['expression', 'Smile']]);
    assert.deepEqual(act({}), [['reset']]);
    assert.equal(expressionManager.currentExpression, 'rest');
    assert.deepEqual(act({ emotion: 'happy' }), [['expression', 'Smile']]);
    assert.deepEqual(act({ motion: 'nod' }), [['reset'], ['gesture', 'nod']]);
    assert.deepEqual(act({ motion: '不存在的动作', emotion: 'sad' }), []);
    assert.equal(avatar.emotion, 'sad');
});

test('shared gestures start and end at rest', () => {
    for (const [name, { ms, pose }] of Object.entries(gestures)) {
        assert.ok(ms > 300 && ms < 2500, name);
        for (const moment of [0, 1]) for (const value of Object.values(pose(moment))) assert.ok(Math.abs(value) < 1e-9, name);
        assert.ok(Object.values(pose(0.2)).some(value => Math.abs(value) > 0.001), name);
    }
});

test('a model expression keeps its own face while a sleeping character closes its eyes', () => {
    const weights = {};
    const ids = ['ParamMouthOpenY', 'ParamMouthForm', 'ParamBrowLY', 'ParamEyeLOpen', 'ParamEyeLSmile'];
    const drive = parameterDriver({
        settings: { getLipSyncParameters: () => undefined, getEyeBlinkParameters: () => ['ParamEyeLOpen'] },
        coreModel: {
            getParameterCount: () => ids.length,
            getParameterIndex: id => ids.includes(id) ? ids.indexOf(id) : ids.length,
            setParameterValueByIndex: (index, value, weight) => { weights[ids[index]] = weight; }
        }
    }, { mouth: 0.4, face: () => ({ brow: 1, angle: 0, smile: 1, eyes: 0, share: 0, asleep: 1 }) });
    drive();
    assert.deepEqual(weights, { ParamMouthOpenY: 1, ParamMouthForm: 0, ParamBrowLY: 0, ParamEyeLSmile: 0, ParamEyeLOpen: 1 });
});

test('motions and expressions next to the manifest are offered without touching the model files', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-model-test-'));
    t.after(() => fs.rm(dir, { recursive: true }));
    const file = path.join(dir, '角色.model3.json');
    const original = JSON.stringify({ Version: 3, FileReferences: { Moc: 'a.moc3', Textures: ['a.png'] } });
    await fs.writeFile(file, original);
    await fs.mkdir(path.join(dir, 'expressions'));
    for (const name of ['Idle.motion3.json', 'expressions/哭.exp3.json', 'expressions/100%.exp3.json', 'notes.json']) {
        await fs.writeFile(path.join(dir, name), '{}');
    }
    const manifest = await modelManifest(file);
    const get = async name => (await modelResponse(manifest, new Request(`alice-model://current/${encodeURIComponent(name)}`)));
    const served = await (await get('角色.model3.json')).json();
    assert.deepEqual(served.FileReferences.Motions, { Default: [{ File: 'Idle.motion3.json' }] });
    assert.deepEqual(served.FileReferences.Expressions, [{ Name: '哭', File: 'expressions/哭.exp3.json' }]);
    assert.equal((await get('expressions/哭.exp3.json')).status, 200);
    assert.equal((await get('notes.json')).status, 404);
    assert.equal(await fs.readFile(file, 'utf8'), original);
    prepareSettings(served, url);
    await fs.writeFile(file, JSON.stringify(manifest.json).replace('a.moc3', '../a.moc3'));
    await assert.rejects(modelManifest(file), /目录之外/);
});

// A character of pictures with a mouth, eyes and two hands.
const part = (...names) => Object.fromEntries(names.map(name => [name, { file: `${name}.png`, x: 1, y: 2 }]));
const puppet = () => ({
    version: 1, view: { x: 0, y: 0, w: 100, h: 100 }, layers: ['body', 'eyes', 'mouth', 'hands'],
    parts: { body: part('torso'), eyes: part('front', 'side', 'star', 'shut'), mouth: part('rest', 'small', 'wide'), hands: part('down', 'up', 'chin') },
    rest: { body: 'torso', eyes: 'front', mouth: 'rest', hands: 'down' },
    gaze: [{ x: 0, y: 0, eyes: 'front' }, { x: -1, y: 0, eyes: 'side' }], blink: { eyes: 'shut', from: ['front', 'side'] },
    faces: { neutral: { mouth: ['rest', 'small', 'wide'] }, happy: { eyes: 'star' } }, states: { thinking: { hands: 'chin' } }, poses: { peace: { hands: 'up' } }, moves: { peace: 'cheer' }
});

test('a character of pictures moves its mouth with the voice, blinks and uses its hands', () => {
    const model = parsePuppet(puppet());
    const shown = now => choose(model, { gaze: { x: 0, y: 0 }, ...now });
    assert.deepEqual(shown({}), { body: 'torso', eyes: 'front', mouth: 'rest', hands: 'down' });
    assert.deepEqual([0, 0.2, 0.9].map(level => shown({ speaking: true, level }).mouth), ['rest', 'small', 'wide']);
    // A voice that has ended leaves no open mouth behind.
    assert.equal(shown({ speaking: false, level: 0.9 }).mouth, 'rest');
    assert.equal(shown({ gaze: { x: -0.8, y: 0.1 } }).eyes, 'side');
    assert.equal(shown({ blinking: true }).eyes, 'shut');
    assert.equal(shown({ emotion: 'happy', blinking: true }).eyes, 'star');
    assert.equal(shown({ state: 'thinking' }).hands, 'chin');
    assert.equal(shown({ state: 'thinking', speaking: true }).hands, 'down');
    assert.equal(shown({ state: 'thinking', pose: 'peace' }).hands, 'up');
    assert.equal(shapeFor('rest', 1), 'rest');
    assert.ok(motionNames(model).includes('peace'));
    assert.deepEqual(model.moves, { peace: 'cheer' });
});

test('a description of pictures may only name parts that it has and files next to it', async t => {
    for (const spoil of [json => { json.layers.push('hat'); }, json => { json.faces.happy.eyes = 'closed'; }, json => { json.poses.peace.wings = 'up'; },
        json => { json.gaze[0].eyes = 'none'; }, json => { json.parts.eyes.front.file = 'front.svg'; }, json => { json.version = 2; }]) {
        const json = puppet();
        spoil(json);
        assert.throws(() => parsePuppet(json), /PNGTuber/);
    }
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-puppet-test-'));
    t.after(() => fs.rm(dir, { recursive: true }));
    const file = path.join(dir, '角色.pngtuber.json');
    await fs.writeFile(file, JSON.stringify(puppet()));
    for (const name of ['torso.png', 'secret.png']) await fs.writeFile(path.join(dir, name), 'x');
    const manifest = await modelManifest(file);
    const status = async name => (await modelResponse(manifest, new Request(`alice-model://current/${encodeURIComponent(name)}`))).status;
    assert.deepEqual(await Promise.all(['角色.pngtuber.json', 'torso.png', 'secret.png'].map(status)), [200, 200, 404]);
    const outside = puppet();
    outside.parts.body.torso.file = '../torso.png';
    await fs.writeFile(file, JSON.stringify(outside));
    await assert.rejects(modelManifest(file), /目录之外/);
});

// Layers in a folder: a red square, a half transparent green one that covers its lower right corner, and two that tint what is below.
function drawing() {
    const number = (size, value) => { const data = Buffer.alloc(size); data.writeIntBE(value, 0, size); return data; };
    const block = data => Buffer.concat([number(4, data.length), data]);
    const planes = (side, [r, g, b, a]) => [[0, r], [1, g], [2, b], [-1, a]].map(([id, value]) => ({ id, data: Buffer.concat([number(2, 0), Buffer.alloc(side * side, value)]) }));
    const layer = (name, x, side, color, kind, blend = 'norm') => {
        const channels = side ? planes(side, color) : [];
        const unicode = Buffer.from(name, 'utf16le').swap16();
        const extra = [Buffer.from('8BIMluni'), block(Buffer.concat([number(4, name.length), unicode])), ...(kind ? [Buffer.from('8BIMlsct'), block(number(4, kind))] : [])];
        const head = Buffer.concat([number(4, x), number(4, x), number(4, x + side), number(4, x + side), number(2, channels.length),
            ...channels.flatMap(({ id, data }) => [number(2, id), number(4, data.length)]), Buffer.from(`8BIM${blend}`), Buffer.from([255, 0, 0, 0]),
            block(Buffer.concat([number(4, 0), number(4, 0), Buffer.alloc(4), ...extra]))]);
        return { head, body: Buffer.concat(channels.map(({ data }) => data)) };
    };
    const layers = [layer('</Layer group>', 0, 0, [], 3), layer('*red', 1, 2, [255, 0, 0, 255]), layer('!green', 2, 2, [0, 255, 0, 128]),
        layer('shade', 1, 1, [128, 255, 255, 255], undefined, 'mul '), layer('light', 2, 1, [0, 0, 200, 255], undefined, 'lddg'), layer('!face', 0, 0, [], 1)];
    const info = Buffer.concat([number(2, layers.length), ...layers.map(({ head }) => head), ...layers.map(({ body }) => body)]);
    return Buffer.concat([Buffer.from('8BPS'), number(2, 1), Buffer.alloc(6), number(2, 3), number(4, 8), number(4, 8), number(2, 8), number(2, 3), number(4, 0), number(4, 0), block(block(info))]);
}

test('the layers of a drawing become the pictures of a character', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-psd-test-'));
    t.after(() => fs.rm(dir, { recursive: true }));
    const [psd, recipe] = ['a.psd', 'girl.psd.json'].map(name => path.join(dir, name));
    await fs.writeFile(psd, drawing());
    const face = names => ({ view: { x: 0, y: 0, w: 8, h: 8 }, layers: ['face'], rest: { face: 'both' }, parts: { face: { both: names } } });
    await fs.writeFile(recipe, JSON.stringify(face(['face/red', 'face/green'])));
    const file = await build(psd, recipe, path.join(dir, 'out'));
    assert.equal(path.basename(file), 'girl.pngtuber.json');
    const { json: { parts: { face: { both } } } } = await modelManifest(file);
    assert.deepEqual([both.x, both.y], [1, 1]);
    const { data, info } = await sharp(path.join(dir, 'out', both.file)).raw().toBuffer({ resolveWithObject: true });
    const pixel = (x, y) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
    assert.deepEqual([info.width, info.height, pixel(0, 0), pixel(1, 1), pixel(2, 2), pixel(2, 0)], [3, 3, [255, 0, 0, 255], [127, 128, 0, 255], [0, 255, 0, 128], [0, 0, 0, 0]]);
    await fs.writeFile(recipe, JSON.stringify(face(['face/red', 'face/shade', 'face/light'])));
    const { json: { parts: { face: { both: tinted } } } } = await modelManifest(await build(psd, recipe, path.join(dir, 'tinted')));
    assert.deepEqual([...await sharp(path.join(dir, 'tinted', tinted.file)).raw().toBuffer()].slice(0, 4), [128, 0, 0, 255]);
    assert.deepEqual([...await sharp(path.join(dir, 'tinted', tinted.file)).raw().toBuffer()].slice(12), [255, 0, 200, 255]);
    await fs.writeFile(recipe, JSON.stringify(face(['face/blue'])));
    await assert.rejects(build(psd, recipe, path.join(dir, 'out')), /face\/blue/);
});

test('a corrupt or oversized download never publishes an incomplete sample', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-avatar-test-'));
    t.after(() => fs.rmdir(dir));
    await assert.rejects(fetchSample(dir, async () => new Response('bad')), /固定版本/);
    await assert.rejects(fetchSample(dir, async resource => {
        const [, size] = files.find(([name]) => resource.endsWith(`/${name}`));
        return new Response(Buffer.alloc(size + 1));
    }), /长度超出/);
    assert.deepEqual(await fs.readdir(dir), []);
});

test('the sample installer preserves a manually replaced model even when its size matches', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'alice-avatar-test-'));
    const [manifestName, size] = files[0];
    const target = path.join(dir, manifestName);
    const original = Buffer.alloc(size, 10);
    await fs.writeFile(target, original, { flag: 'wx' });
    t.after(async () => { await fs.unlink(target); await fs.rmdir(dir); });
    await assert.rejects(fetchSample(dir, () => assert.fail('unexpected network request')), /固定版本/);
    assert.deepEqual(await fs.readFile(target), original);
});
