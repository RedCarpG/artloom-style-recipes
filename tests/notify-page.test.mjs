// 弹不了系统通知时的提醒卡和设置里的说明，在真浏览器里看：嵌在别的软件的窗口里（另一个来源的 iframe）、浏览器阻止了通知、能弹通知三种。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { startServer, waitFor, RECIPE } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

test('弹不了系统通知：页面里放提醒卡，点了跳过去；设置里写怎么开启', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const srv = await startServer();
  const host = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(`<body style="margin:0"><input id="other"><iframe src="${srv.base}/#/drafts" style="border:0;width:100%;height:800px"></iframe>`); });
  await new Promise(ok => host.listen(0, '127.0.0.1', ok));
  let b;
  try {
    b = await chromium.launch();
    const errors = [];
    const open = async (url, perm) => {
      const p = await b.newPage({ viewport: { width: 1280, height: 860 } });
      p.on('pageerror', e => errors.push(e.message));
      if (perm) await p.addInitScript(v => { window.shown = []; window.Notification = class { static permission = v; static requestPermission = async () => v; constructor(t) { window.shown.push(t); } close() {} }; document.hasFocus = () => false; }, perm);
      await p.goto(url);
      return p;
    };
    const ready = f => f.waitForFunction(() => typeof LIB !== 'undefined' && LIB && typeof notifyDone === 'function');
    const settings = async f => { await f.evaluate(() => settingsDialog()); await f.waitForSelector('#set-notify .set-row'); return f.textContent('#set-notify'); };

    // 嵌着：浏览器自己就报 denied；焦点在外面那层时完成，卡片马上看得到
    const p = await open(`http://localhost:${host.address().port}/`);
    const f = await waitFor(() => p.frames()[1], { what: '嵌着的页面' });
    await ready(f);
    await p.click('#other');
    assert.equal(await f.evaluate('notifyWay()'), 'page');
    await f.evaluate(id => {
      dc.jobs = [{ id: 'draw:9', kind: 'recipe', recipe: id, version: 'v1', count: 1, done: 1, state: 'done', href: '#/', doneHref: '#/' }]; dc.seen.add('draw:9'); dcPaint();
      notifyDone({ ok: true, text: '完成 2 张', where: '<b>甲</b>', recipe: id, version: 'v1', job: 'draw:9' });
      notifyDone({ ok: false, text: '出图失败：显存不够', where: '乙' });
    }, RECIPE);
    assert.equal(await f.locator('#notices .nt-row').count(), 2);
    assert.equal(await f.locator('#draw-card').isVisible(), false, '左下角小卡不再报一遍');
    assert.match(await f.textContent('#notices'), /<b>甲<\/b>/, '名字里的符号照原样显示');
    await f.locator('#notices .nt-x').first().click(); // 最新的在上面：关掉失败那条
    await f.click('#notices .nt-go');
    assert.equal(await f.evaluate('location.hash'), '#/recipe/' + RECIPE);
    assert.equal(await f.locator('#notices').isVisible(), false);
    assert.match(await settings(f), /页面内提醒[\s\S]*嵌在其他软件的窗口中/);
    await f.click('#notify-test');
    await f.waitForSelector('#notice-try', { state: 'visible' });
    await p.close();

    // 浏览器阻止：写出两步
    const q = await open(srv.base + '/#/drafts', 'denied');
    await ready(q);
    assert.match(await settings(q), /settings\/content\/notifications[\s\S]*改为「允许」/);
    // 改成允许以后：换成系统通知，不放卡
    await q.evaluate(() => { Notification.permission = 'granted'; paintNotifySection(); });
    assert.doesNotMatch(await q.textContent('#set-notify'), /开启系统通知/);
    await q.click('#notify-test');
    assert.match(await q.textContent('#set-notify'), /没有看到？/);
    await q.evaluate(() => notifyDone({ text: '完成 1 张' }));
    assert.deepEqual(await q.evaluate('shown'), ['出图完成会这样提醒', '完成 1 张']);
    assert.equal(await q.locator('#notices').count(), 0);
    // 创作页：单件提醒；一组对比等全部结束再提醒一次；取消的不提醒
    assert.deepEqual(await q.evaluate(() => {
      shown.length = 0;
      const mk = (id, state, group) => ({ id, state, group, files: ['a.png'], req: {} });
      const [a, x, y, z] = [mk('a', 'done'), mk('x', 'done', 'g'), mk('y', 'running', 'g'), mk('z', 'done')];
      createUi.items = [a, x, y];
      createTell(a, 'j1'); createTell(x, 'j2'); createTell(z, 'j3');
      y.state = 'failed'; createTell(y, 'j4');
      return shown;
    }), ['已生成 1 张', '对比已完成 1/2']);
    // 其他工具直接跑出图命令做完的：打开页面时已经结束的不报，之后做完的报一次；点了打开那件作品
    assert.deepEqual(await q.evaluate(() => {
      shown.length = 0; dc.told = null;
      const t = (id, state) => ({ id, kind: 'tool', from: '棋枰', state, count: 1, files: state === 'done' ? ['drafts/a.png'] : [] });
      dcTake([t('tool:1', 'done'), t('tool:2', 'running')]);
      dcTake([t('tool:1', 'done'), t('tool:2', 'done')]);
      dcTake([t('tool:2', 'done')]);
      return shown;
    }), ['完成 1 张']);
    // 从别的软件打开：到那一版，地址读完就去掉
    await q.evaluate(id => { modal.close(); location.hash = `#/recipe/${id}/v1-A`; }, RECIPE);
    await q.waitForFunction(id => location.hash === '#/recipe/' + id && ui.version[id] === 'v1-A', RECIPE);
    // 最小化：弹得了通知就接着问，弹不了就停
    assert.deepEqual(await q.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      const on = () => { dcNext(); return !!dc.timer; }, a = on();
      Notification.permission = 'denied';
      return [a, on()];
    }), [true, false]);
    assert.deepEqual(errors, []);
  } finally { await b?.close(); host.close(); await srv.stop(); }
});
