'use strict';

// Reads a small page in a hidden window with the code that the web hands put into real pages.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { source } = require('../../adapters/web/reader');
const { connectPage } = require('../../adapters/web/page');

const DEBUG_PORT = 9377;
app.setPath('userData', path.join(process.env.ALICEVTB_CHECK_DIR, 'reader'));
app.commandLine.appendSwitch('remote-debugging-port', String(DEBUG_PORT));
// Closing one of the windows is part of the check and must not end it.
app.on('window-all-closed', () => {});
const page = `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; font: 16px sans-serif } .row { display: flex } .row > div { width: 90px }
    .btn { display: block; width: 200px; height: 40px; margin: 6px } .disabled { color: gray }
    #list { height: 60px; overflow: auto } #cover { position: absolute; left: 0; top: 400px; width: 300px; height: 40px; background: #fff }
    #hint { position: absolute; left: 500px; top: 60px; pointer-events: none }
</style>
<div>保存 | <a href="#">选项</a></div>
<div style="width:300px"><div class="row"><div>猫薄荷</div><div>12.5</div><div>/5000</div></div></div>
<div class="btn"><div><span>小屋</span> <span>(1)</span></div></div><div class="btn disabled"><div>图书馆</div></div><div class="btn disabled"><div>学者 (2)</div><a href="#">[–]</a></div>
<div class="row"><div>伐木工 (1)</div><a href="#">+</a><a href="#">–</a></div>
<div id="list"><p>第一行</p><p>第二行</p><p>第三行</p></div>
<div style="overflow:hidden;height:0"><div style="position:absolute;left:500px;top:120px">脱离容器的文字</div><p>折叠起来</p></div>
<div style="display:none">看不见</div><div style="opacity:0">透明</div>
<div style="position:absolute;top:410px">被盖住</div><div id="cover"></div><div id="hint">给猫猫住的地方</div>
<div style="position:absolute;left:600px;top:200px;width:300px"><p>Funds: $ <span>0.00</span><br>Unsold Inventory: <span>12</span><br><button>lower</button> Price: $ <b><span>.25</span></b><br>Demand: <span>32</span>%</p></div>`;

async function run() {
    await app.whenReady();
    const win = new BrowserWindow({ show: false, width: 1000, height: 700, webPreferences: { sandbox: true, backgroundThrottling: false } });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
    const js = code => win.webContents.executeJavaScript(code);
    await js(`globalThis.reader = ${source}; 0`);
    const { frame, items } = await js('reader.view()');
    const texts = items.map(item => item.text);
    for (const text of ['选项', '猫薄荷 12.5 /5000', '小屋 (1)', '图书馆', '+', '–', '第一行', '给猫猫住的地方', '脱离容器的文字',
        // Several lines in one paragraph, with the numbers in elements of their own.
        'Funds: $ 0.00', 'Unsold Inventory: 12', 'lower', 'Price: $ .25', 'Demand: 32 %']) assert(texts.includes(text), `${text} in ${texts.join(' / ')}`);
    for (const text of ['看不见', '透明', '被盖住', '第三行', '折叠起来', '|']) assert(!texts.includes(text), text);
    // The minus inside a grey button still works.
    assert.deepEqual(items.filter(item => item.off).map(item => item.text), ['图书馆', '学者 (2)']);

    const n = text => items.find(item => item.text === text).n;
    const { box } = items.find(item => item.text === '小屋 (1)');
    assert.equal(await js(`reader.at(${JSON.stringify({ x: box.x + box.w / 2, y: box.y + box.h / 2 })})`), '小屋 (1)');
    assert.equal(await js('reader.at({ x: 0.95, y: 0.95 })'), '空白处');
    const locate = target => js(`reader.locate(${JSON.stringify(target)})`);
    const before = await locate({ frame, n: n('小屋 (1)') });
    // Another line above it moves the button and its number goes up. It is still the same one.
    await js(`document.body.prepend(Object.assign(document.createElement('div'), { textContent: '新的一行', style: 'height:50px' }));
        document.querySelectorAll('.btn span')[1].textContent = '(2)'; 0`);
    const after = await locate({ frame, n: n('小屋 (1)') });
    assert.equal(after.status, 'found');
    assert(after.box.y > before.box.y);
    assert.equal(await js(`reader.changed({ x: 0, y: 0, w: 1, h: 1 }, ${JSON.stringify(frame)})`), true);
    assert.equal((await locate({ text: '小屋' })).status, 'found');
    // A different text in the same place is a different target.
    await js(`document.querySelector('.btn div').textContent = '拆掉'; 0`);
    assert.equal((await locate({ frame, n: n('小屋 (1)') })).status, 'missing');
    await js(`document.body.append(Object.assign(document.createElement('div'), { textContent: '图书馆' })); 0`);
    assert.equal((await locate({ text: '图书馆' })).status, 'ambiguous');
    assert.equal(await js(`reader.changed({ x: 0, y: 0, w: 1, h: 1 }, 'gone')`), null);
    // A place inside of a larger text is that place, not the middle of the text. It moves along with the text.
    await js(`document.body.innerHTML = '<div style="height:20px"></div><button id="wide" style="display:block;width:600px;height:200px">我不是机器人</button><i class="tile" style="position:absolute;left:700px;top:100px;width:80px;height:80px"></i>'; 0`);
    const wide = await js('reader.view()'), corner = { x: 0.02, y: 0.05, w: 0.02, h: 0.02 };
    assert.deepEqual((await locate({ frame: wide.frame, box: corner })).box, corner);
    await js(`document.body.firstChild.style.height = '90px'; 0`);
    assert.equal(((await locate({ frame: wide.frame, box: corner })).box.y - corner.y).toFixed(3), (70 / await js('innerHeight')).toFixed(3));
    // Choosing a picture has no text, but it looks different.
    const tile = { x: 0.7, y: 0.14, w: 0.08, h: 0.12 }, { frame: plainly } = await js('reader.view()');
    assert.equal(await js(`reader.changed(${JSON.stringify(tile)}, ${JSON.stringify(plainly)})`), false);
    await js(`document.querySelector('.tile').classList.add('chosen'); 0`);
    assert.equal(await js(`reader.changed(${JSON.stringify(tile)}, ${JSON.stringify(plainly)})`), true);
    // A ball below a cup cannot be seen, however well the page knows where it is. It shows again once the cup is lifted,
    // and neither a clear layer above everything nor the frame around it hides anything.
    await js(`document.body.innerHTML = '<div style="position:absolute;left:80px;top:80px;width:300px;height:300px;background:#eee"><i id="ball" style="position:absolute;left:60px;top:100px;width:40px;height:40px;background:#c33"></i>'
        + '<i id="cup" style="position:absolute;left:40px;top:60px;width:80px;height:120px;background:#33c"></i><i id="free" style="position:absolute;left:200px;top:100px;width:40px;height:40px;background:#3c3"></i></div>'
        + '<div style="position:absolute;inset:0"></div>'; 0`);
    await delay(450);
    const seen = async () => (await js('reader.shapes().shapes')).length;
    assert.equal(await seen(), 3, 'the frame, the cup and the free one');
    await js(`document.querySelector('#cup').style.top = '-30px'; 0`);
    assert.equal(await seen(), 4);
    console.log('Visible texts, symbols on buttons, moved targets, changed labels and covered things passed.');
    win.destroy();
    await survivesOutage();
}

// Reaches the page through a line that can be cut, like one to another computer.
async function survivesOutage() {
    const site = http.createServer((_, reply) => reply.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end('<title>1 年 1 天</title><p>猫薄荷 12</p>')).listen(0, '127.0.0.1');
    await once(site, 'listening');
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, backgroundThrottling: false } });
    await win.loadURL(`http://127.0.0.1:${site.address().port}/game`);
    const sockets = new Set();
    const keep = socket => { sockets.add(socket.on('error', () => {}).once('close', () => sockets.delete(socket))); };
    const line = net.createServer(socket => {
        const far = net.connect(DEBUG_PORT, '127.0.0.1');
        keep(socket);
        keep(far);
        socket.pipe(far).pipe(socket);
    }).listen(0, '127.0.0.1');
    await once(line, 'listening');
    const { port } = line.address();
    const page = await connectPage(`http://127.0.0.1:${port}`);
    assert.equal((await page.read('view')).items[0].text, '猫薄荷 12');
    assert.equal(await page.address(), `127.0.0.1:${site.address().port}/game`);

    const closed = once(line, 'close');
    line.close();
    for (const socket of sockets) socket.destroy();
    await closed;
    await assert.rejects(page.read('view'), { code: 'NO_PICTURE', message: /连不上浏览器已经 \d+ 秒/ });
    assert(page.alive(), 'a lost connection does not mean that the page is closed');
    line.listen(port, '127.0.0.1');
    await once(line, 'listening');
    assert.equal((await page.read('view')).items[0].text, '猫薄荷 12');
    assert.equal(page.reconnects(), 1);

    win.destroy();
    for (const end = performance.now() + 15_000; page.alive() && performance.now() < end;) await new Promise(resolve => setTimeout(resolve, 100));
    await assert.rejects(page.read('view'), { code: 'WINDOW_GONE' });
    page.close();
    line.close();
    site.close();
    console.log('The connection came back after an outage, and only a closed page was reported as closed.');
}

run().then(() => app.exit(0), error => { console.error(error.message); app.exit(1); });
