// 手机看大图：双指放大，整张显示时左右划换图；鼠标拖动照旧
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

test('双指放大、放大后拖动是平移、缩回整张后左右划换图', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const srv = await startServer(), b = await chromium.launch();
  try {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), p = await ctx.newPage(), errors = [];
    p.setDefaultTimeout(15000); p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/character/Cirra');
    await p.locator('.refs img[data-zoom]').first().waitFor();
    // 换成够大的图，能放大平移
    await p.evaluate(() => { const pic = c => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1600"><rect width="1600" height="1600" fill="${c}"/></svg>`)}`;
      const items = ['red', 'green', 'blue'].map(c => ({ src: pic(c), caption: c })); showImage(items[1].src, 'green', null, { items, i: 1 }); });
    const ready = c => p.waitForFunction(c => { const i = document.querySelector('.zoom-stage img.big.ready:not(.ghost)'); return i && i.src.includes(c); }, c);
    await ready('green');
    const cdp = await ctx.newCDPSession(p), r = await p.locator('.zoom-stage').boundingBox(), cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const pct = () => p.locator('.zoom-pct').innerText().then(parseFloat), tf = () => p.locator('.zoom-stage img.big').evaluate(e => e.style.transform);
    const fit = await pct();
    await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
    await touch('touchMove', [[cx - 60, cy], [cx + 60, cy]]);
    await touch('touchMove', [[cx - 90, cy], [cx + 90, cy]]);
    await touch('touchEnd', []);
    assert.ok(await pct() > fit * 2, `放大了：${fit} → ${await pct()}`);
    const drag = async dx => { await touch('touchStart', [[cx, cy]]); await touch('touchMove', [[cx + dx / 2, cy]]); await touch('touchMove', [[cx + dx, cy]]); await touch('touchEnd', []); };
    const was = await tf();
    await drag(-80);
    assert.notEqual(await tf(), was); await ready('green'); // 放大着：平移，不换图
    await p.click('[data-zoomfit]');
    await drag(-80); await ready('blue');
    await drag(80); await ready('green');
    assert.deepEqual(errors, []);
  } finally { await b.close(); await srv.stop(); }
});
