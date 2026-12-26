'use strict';

// Takes the pictures of the README from real windows, all of them hidden: a program parks the car of the practice page
// through the same loop that an AI uses, while the built-in character talks about it.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { boot } = require('../../studio/main');
const { webHands } = require('../../adapters/web');
const { page } = require('../fixtures/practice');

const drive = `// 沿着几个点开进车位, 偏了就打方向
const route = [[120, 150], [180, 100], [330, 100], [500, 100]];
const { shapes: before, width, height } = await shapes();
await keys('up'); await sleep(300);

// 动了的那个就是车
const moved = s => before.some(o => o.id === s.id && o.y - s.y > 0.01);
const { id } = (await shapes()).shapes.find(moved);

for (const [x, y] of route) {
  for (;;) {
    const car = (await shapes()).shapes.find(s => s.id === id);
    const dx = x - car.x * width, dy = car.y * height - y;
    if (Math.hypot(dx, dy) < 30) break;
    const way = Math.atan2(dx, dy) * 180 / Math.PI;
    const off = (way - car.angle + 540) % 360 - 180;
    await keys('up', off > 3 ? 'right' : off < -3 ? 'left' : 'up');
    await sleep(12);
  }
  log('到', x, y);
}
await keys();
return '停好了';`;

const PORT = 9377;
const output = path.join(process.env.ALICEVTB_CHECK_DIR, 'preview');
fs.rmSync(output, { recursive: true, force: true });
const home = path.join(output, 'home');
fs.mkdirSync(home, { recursive: true });
app.setPath('userData', path.join(home, 'electron'));
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('force-device-scale-factor', '2');
app.commandLine.appendSwitch('remote-debugging-port', String(PORT));
app.on('window-all-closed', () => {});

// The page of the tests, dressed up. Nothing that the program measures moves.
const dress = `
    html { overflow: hidden; } #ball, #rail, #card, #bin, #name, #deep, #log { visibility: hidden; }
    #lot { background: #5d636e radial-gradient(#ffffff14 1px, transparent 1px) 0 0 / 14px 14px !important; }
    #slot { background: #ffffff1f !important; border: 3px dashed #ffffffd0 !important; } .wall { background: #7fae6b !important; border-radius: 8px; box-shadow: inset 0 0 0 3px #6a985a; }
    #car { border-radius: 8px; background: linear-gradient(#e65a45 0 20%, #26303d 20% 38%, #e65a45 38% 76%, #26303d 76% 87%, #c84333 87%) !important; box-shadow: 0 3px 8px #0007; }`;

const silence = seconds => {
    const size = 48000 * seconds, wav = Buffer.alloc(44 + size);
    wav.write('RIFF'); wav.writeUInt32LE(36 + size, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(size, 40);
    return wav;
};

async function shoot(name, win) {
    for (let i = 0; i < 3; i++) { await win.webContents.capturePage(); await wait(90); }
    fs.writeFileSync(path.join(output, `${name}.png`), (await win.webContents.capturePage()).toPNG());
}

async function run() {
    await app.whenReady();
    const game = new BrowserWindow({ show: false, width: 640, height: 480, useContentSize: true, webPreferences: { sandbox: true, backgroundThrottling: false } });
    const server = require('node:http').createServer((_, reply) => reply.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)).listen(0, '127.0.0.1');
    await once(server, 'listening');
    await game.loadURL(`http://127.0.0.1:${server.address().port}/`);
    await game.webContents.insertCSS(dress);
    const desktop = await boot({ home, show: false, withTray: false, tools: 'play', hands: webHands({ endpoint: `http://127.0.0.1:${PORT}` }) });
    const { play, character } = desktop.service, { pet, director, panels } = desktop;
    // Nothing is playing yet, so the settings look the way they do when a user opens them.
    while (await desktop.main.webContents.executeJavaScript('document.getElementById("voice").disabled')) await wait(100);
    await wait(600);
    await shoot('settings', desktop.main);
    await character.set({ inputs: true, petSize: 500 });
    const { createVoices } = require('../../runtime/speech/prepare');
    director.voices = createVoices({ speak: async () => silence(20) });
    await play.grant({ pid: 1, scripts: true, live: true });
    const { v } = await play.look();
    await play.table({ name: '停车', columns: ['段', '目标', '进度'], rows: [['出发', '左上角', '100%'], ['转弯', '对准车位', '70%'], ['停稳', '车位中间', '0%']], note: '上一次拐得太晚, 撞墙了', focus: 3, show: true });
    const { script } = await play.script({ v, name: '停进车位', code: drive, seconds: 60 });
    await play.say({ v, text: '车头正了, 直接开进去.', emotion: 'happy' });
    // Somewhere on the way, where the car is turning.
    for (const end = Date.now() + 40_000; Date.now() < end; await wait(40)) {
        const [x, y] = await game.webContents.executeJavaScript('[car.x, car.y]');
        if (x > 250 && x < 440 && y < 130) break;
    }
    await Promise.all([shoot('game', game), shoot('pet', pet.window()), shoot('bubble', pet.bubble()), shoot('code', panels.window('code')), shoot('board', panels.window('board'))]);
    console.log(script.state, Object.fromEntries(['game', 'pet', 'bubble', 'code', 'board'].map(name => [name, fs.statSync(path.join(output, `${name}.png`)).size])));
    await desktop.close();
    server.close();
}

run().then(() => app.exit(0), error => { console.error(error.stack); app.exit(1); });
