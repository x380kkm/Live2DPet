'use strict';

// A page where nothing works without looking and correcting many times in a second, and programs that can do it.
const page = `<!doctype html><meta charset="utf-8"><title>练手</title><style>
    body { margin: 0; font: 16px sans-serif } #lot { position: absolute; left: 0; top: 0; width: 640px; height: 480px; background: #ddd }
    #lot > div { position: absolute } #car { width: 26px; height: 46px; background: #c22 } #slot { width: 84px; height: 52px; background: #fff; border: 2px solid #444; box-sizing: border-box }
    .wall { background: #555 } #ball { position: absolute; left: 660px; top: 0 } #rail { position: absolute; left: 660px; top: 260px; width: 280px; height: 10px; background: #bbb }
    #knob { position: absolute; top: -10px; width: 30px; height: 30px; background: #27c } #card { position: absolute; left: 660px; top: 330px; width: 60px; height: 40px; background: #fa0 } #bin { position: absolute; left: 860px; top: 320px; width: 80px; height: 60px; background: #9d9 }
    #deep { position: absolute; left: 100px; top: 1400px; width: 200px; height: 200px; background: #8a2be2 }
    #name { position: absolute; left: 660px; top: 410px } #log { position: absolute; left: 0; top: 485px } #log p { margin: 3px 0 }
</style><div id="lot"><div id="slot" style="left:500px;top:74px"></div><div class="wall" style="left:230px;top:200px;width:30px;height:280px"></div><div class="wall" style="left:440px;top:170px;width:200px;height:24px"></div><div id="car"></div></div>
<div id="deep"></div><canvas id="ball" width="280" height="240"></canvas><div id="rail"><div id="knob"></div></div><div id="card" draggable="true"></div><div id="bin"></div><input id="name">
<div id="log"><p>停车: <span id="park">还没停好</span></p><p>撞墙: <span id="crash">0</span></p><p>接球: <span id="caught">0</span></p><p>滑块: <span id="value">0</span></p><p>卡片: <span id="drop">没放</span></p><p>按键: <span id="typed">0</span></p><p>右键: <span id="other">0</span></p><p>触摸: <span id="touched">0</span></p></div>
<script>
    // A busy computer looks less often, so there the car may be slower.
    const pace = Number(new URLSearchParams(location.search).get('pace') ?? 1);
    const $ = id => document.getElementById(id), down = new Set();
    let car, still = 0, crashes = 0, ball = { x: 40, y: 60, vx: 95, vy: 70 }, caught = 0, sliding = false, typed = 0, before = performance.now();
    const reset = () => { car = { x: 90, y: 400, angle: 0, v: 0 }; };
    reset();
    addEventListener('keydown', event => { if (event.key.startsWith('Arrow')) event.preventDefault(); down.add(event.key); if (event.target === $('name')) $('typed').textContent = ++typed; });
    addEventListener('keyup', event => down.delete(event.key));
    let other = 0;
    $('bin').addEventListener('mousedown', event => { if (event.button === 2) $('other').textContent = ++other; });
    $('bin').addEventListener('touchstart', event => { $('touched').textContent = event.touches.length; });
    addEventListener('mousedown', event => { if (event.target === $('knob')) sliding = true; });
    addEventListener('mouseup', () => { sliding = false; });
    addEventListener('mousemove', event => { if (sliding) { const at = Math.max(0, Math.min(250, event.clientX - 675)); $('knob').style.left = at + 'px'; $('value').textContent = Math.round(at / 2.5); } });
    $('ball').addEventListener('mousedown', event => { if (Math.hypot(event.offsetX - ball.x, event.offsetY - ball.y) < 16) $('caught').textContent = ++caught; });
    $('card').addEventListener('dragstart', event => event.dataTransfer.setData('text/plain', '卡片'));
    $('bin').addEventListener('dragover', event => event.preventDefault());
    $('bin').addEventListener('drop', event => { event.preventDefault(); $('drop').textContent = '放好了' + event.dataTransfer.getData('text/plain'); });
    const context = $('ball').getContext('2d');
    setInterval(() => {
        const now = performance.now(), dt = Math.min(0.05, (now - before) / 1000) * pace;
        before = now;
        const push = (down.has('ArrowUp') ? 1 : 0) - (down.has('ArrowDown') ? 1 : 0), turn = (down.has('ArrowRight') ? 1 : 0) - (down.has('ArrowLeft') ? 1 : 0);
        car.v = Math.max(-60, Math.min(130, car.v + push * 170 * dt)) * (push ? 1 : 1 - 1.6 * dt);
        car.angle += turn * car.v * 1.05 * dt;
        car.x += Math.sin(car.angle * Math.PI / 180) * car.v * dt; car.y -= Math.cos(car.angle * Math.PI / 180) * car.v * dt;
        $('car').style.transform = 'translate(' + (car.x - 13) + 'px,' + (car.y - 23) + 'px) rotate(' + car.angle + 'deg)';
        const hit = [...document.querySelectorAll('.wall')].some(wall => { const w = wall.getBoundingClientRect(), c = $('car').getBoundingClientRect(); return c.right > w.left && c.left < w.right && c.bottom > w.top && c.top < w.bottom; });
        if (hit || car.x < 0 || car.x > 640 || car.y < 0 || car.y > 480) { $('crash').textContent = ++crashes; reset(); }
        const inside = Math.abs(car.x - 542) < 18 && Math.abs(car.y - 100) < 13 && Math.abs(car.angle - 90) < 13 && Math.abs(car.v) < 6;
        still = inside ? still + dt : 0;
        if (still > 0.6) $('park').textContent = '停好了';
        ball.x += ball.vx * dt; ball.y += ball.vy * dt;
        if (ball.x < 14 || ball.x > 266) ball.vx = Math.sign(140 - ball.x) * Math.abs(ball.vx);
        if (ball.y < 14 || ball.y > 226) ball.vy = Math.sign(120 - ball.y) * Math.abs(ball.vy);
        context.fillStyle = '#eef'; context.fillRect(0, 0, 280, 240);
        context.fillStyle = '#e01010'; context.beginPath(); context.arc(ball.x, ball.y, 14, 0, 7); context.fill();
    }, 8);
</script>`;


// Drives by what it sees. It only knows the way.
const drive = `
    const { shapes: first, width, height } = await shapes();
    const px = s => ({ x: s.x * width, y: s.y * height });
    // The car is whatever moves when the key goes down.
    await keys('up');
    const moved = s => { const old = first.find(o => o.id === s.id); return old && Math.hypot(px(s).x - px(old).x, px(s).y - px(old).y) > 2; };
    let id;
    for (let tries = 0; !id && tries < 50; tries++) { await sleep(50); id = (await shapes()).shapes.find(moved)?.id; }
    const route = [[120, 150], [180, 100], [330, 100], [543, 100]];
    const turnTo = (from, to) => { let e = (to - from) % 360; if (e > 180) e -= 360; if (e < -180) e += 360; return e; };
    let leg = 0, rounds = 0, last, speed = 0;
    const began = now();
    while (now() - began < 50000) {
        rounds++;
        // Whoever looks less often has to drive more slowly.
        const most = Math.min(90, Math.max(22, rounds / (now() - began + 1) * 3500));
        const seen = await shapes(), car = seen.shapes.find(s => s.id === id), at = px(car);
        // It is back at the start after a crash.
        if (last && Math.hypot(at.x - last.x, at.y - last.y) > 60) { log('撞了, 在 ' + Math.round(last.x) + ',' + Math.round(last.y) + ' 第 ' + leg + ' 段'); leg = 0; speed = 0; last = undefined; await keys(); continue; }
        // On the last leg it may have to back up, so the direction counts.
        if (last && seen.t > last.t) speed = speed * 0.7 + 0.3 * (leg === route.length - 1 ? at.x - last.x : Math.hypot(at.x - last.x, at.y - last.y)) / (seen.t - last.t) * 1000;
        last = { ...at, t: seen.t };
        const [tx, ty] = route[leg], left = Math.hypot(tx - at.x, ty - at.y), end = leg === route.length - 1;
        if (!end && left < 30) { leg++; continue; }
        // On the last leg it follows the line instead of the point, so that it arrives straight.
        const aim = end ? 90 + Math.max(-35, Math.min(35, (at.y - ty) * -2.2)) * Math.max(0.35, Math.min(1, Math.abs(tx - at.x) / 90)) : Math.atan2(tx - at.x, at.y - ty) * 180 / Math.PI;
        const error = turnTo(car.angle, aim), rest = end ? tx - at.x : left, want = end ? Math.min(most, Math.max(-25, rest * 0.6)) : most;
        const press = [];
        if (speed < want - 4) press.push('up');
        if (end && speed > want + 4) press.push('down');
        if (Math.abs(error) > 3 && Math.abs(speed) > 5) press.push(error * speed > 0 ? 'right' : 'left');
        await keys(...press);
        if (end && Math.abs(rest) <= 8 && Math.abs(speed) < 6) { await keys(); for (let wait = 0; wait < 30 && !(await look()).items.some(({ text }) => text.includes('停好了')); wait++) await sleep(100); return JSON.stringify({ rounds, seconds: (now() - began) / 1000 }); }
        await sleep(12);
    }
    return '超时';`;

// Holds a key until the car has passed a line.
const forward = `
    const { shapes: first, height } = await shapes();
    const { id, y } = first.find(s => Math.abs(s.w * 1000 - 26) < 2);
    let at = y, rounds = 0;
    const began = now();
    await keys('up');
    while (at * height > 260 && now() - began < 30000) { rounds++; at = (await shapes()).shapes.find(s => s.id === id).y; }
    await keys();
    return JSON.stringify({ from: Math.round(y * height), to: Math.round(at * height), rounds });`;

// Hits a moving ball that is drawn on a canvas.
const juggle = `
    const window = await shapes();
    const view = { x: 660 / window.width, y: 0, w: 280 / window.width, h: 240 / window.height };
    let hits = 0, old;
    const began = now();
    while (hits < 3 && now() - began < 15000) {
        const t = now(), [ball] = (await pixels(view, 90)).blobs([224, 16, 16], 60);
        if (!ball) continue;
        if (old) {
            // It is where it will be once the click arrives.
            const lead = (now() - t) / 2 + 12, dt = t - old.t;
            const x = ball.x + (ball.x - old.x) / dt * lead, y = ball.y + (ball.y - old.y) / dt * lead;
            await mouse({ x, y }); await mouse({ down: true }); await mouse({ down: false });
            hits++;
        }
        old = { ...ball, t };
    }
    return hits;`;

// Moves a slider until the page shows the wanted value.
const slide = `
    const { shapes: all, width, height } = await shapes();
    const knob = all.find(s => Math.abs(s.y * height - 265) < 4 && Math.abs(s.w * width - 30) < 3);
    await mouse({ x: knob.x, y: knob.y }); await mouse({ down: true });
    // Moves on until the page shows the wanted value.
    for (let x = knob.x; x < 0.95; x += 0.004) {
        await mouse({ x, y: knob.y });
        if (await calc('SCREEN("滑块")>=70')) break;
    }
    await mouse({ down: false });`;

module.exports = { page, drive, forward, juggle, slide };
