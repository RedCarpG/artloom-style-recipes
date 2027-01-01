// 嵌在别的软件的窗口里（iframe）、切到别的页：不用的定时查询停下，回来马上查一次；有任务在出时出图进度照常查。
// 时钟用假的（playwright 的 clock），几分钟的定时一下走完；外面那层网页是另一个来源的，和真的嵌法一样
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, waitFor } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

test('嵌着切走：空闲时一次都不查，回来马上查；有任务在出时只查出图进度；直接打开照常查', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-sight-'));
  const srv = await startServer({ RECIPE_DOWNLOADS: downloads, RECIPE_OPEN_DRYRUN: '1' });
  const host = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(`<body style="margin:0;height:100vh;overflow:hidden"><iframe src="${srv.base}/#/drafts" style="border:0;width:100%;height:100%"></iframe>`); });
  await new Promise(ok => host.listen(0, '127.0.0.1', ok));
  let b;
  try {
    const t = (await srv.api('POST', '/api/drafts/tasks', { site: 'tripo', kind: '3d', prompt: '木箱' })).json;
    await srv.api('POST', `/api/drafts/tasks/${t.id}`, { opened: true });
    b = await chromium.launch();
    for (const embed of [true, false]) {
      const p = await b.newPage({ viewport: { width: 1200, height: 800 } }), errors = [];
      let asked = [], jobs = [];
      p.on('pageerror', e => errors.push(e.message));
      p.on('request', q => { const u = new URL(q.url()); if (u.pathname.startsWith('/api/')) asked.push(u.pathname); });
      await p.route('**/api/jobs', r => r.fulfill({ json: { jobs } }));
      await p.clock.install();
      await p.goto(embed ? `http://localhost:${host.address().port}/` : srv.base + '/#/drafts');
      const f = embed ? await waitFor(() => p.frames()[1], { what: '嵌着的页面' }) : p.mainFrame();
      await f.waitForSelector('[data-taskfound]', { state: 'attached' });
      // 一秒一秒走，每步让请求回来
      const run = async secs => { asked = []; for (let i = 0; i < secs; i++) { await p.clock.runFor(1000); await f.evaluate(() => fetch('data:,')); } return [...new Set(asked)].sort(); };
      const ALL = ['/api/comfy/status', '/api/drafts/downloads', '/api/jobs', '/api/version'];
      assert.deepEqual(await run(65), ALL, '看得见时照常查');
      // 滚过一屏不算看不见：<html> 只有一屏高时也一样（别的样式改成 height: 100% 也不会误判）
      const long = on => f.evaluate(on => { document.documentElement.style.height = on ? '100%' : ''; document.body.style.minHeight = on ? '4000px' : ''; scrollTo(0, on ? 2500 : 0); return scrollY; }, on);
      assert.equal(await long(true), 2500);
      assert.deepEqual(await run(65), ALL, '滚过一屏照常查');
      assert.equal(await f.evaluate('pageOffView'), false);
      await long(false);
      if (!embed) { assert.deepEqual(errors, []); await p.close(); continue; }
      const style = async (css, off) => { asked = []; await p.evaluate(c => { document.querySelector('iframe').style.cssText = 'border:0;width:100%;height:100%;' + c; }, css); await waitFor(() => f.evaluate('pageOffView'), { until: v => v === off, what: '认出切走、回来', timeout: 15000 }); };
      for (const css of ['display:none', 'position:absolute;left:-5000px']) {
        await style(css, true);
        assert.equal(await f.evaluate('document.hidden'), false, '浏览器自己认不出');
        await run(1); // 切走那一下还没回来的
        assert.deepEqual(await run(130), [], css);
        await style('', false);
        await waitFor(() => ALL.every(u => asked.includes(u)), { what: '回来马上查一次', timeout: 15000, detail: () => asked.join() });
      }
      const job = { id: 'draw:1', kind: 'recipe', recipe: 'x', version: 'v1', count: 1, done: 0, state: 'running', href: '#/recipe/x', doneHref: '#/recipe/x' };
      jobs = [job];
      await run(11);
      await style('display:none', true);
      await run(1);
      assert.deepEqual(await run(65), ['/api/jobs'], '在出图：进度照常查');
      jobs = [{ ...job, state: 'done', done: 1 }];
      await run(3);
      assert.deepEqual(await run(30), [], '出完就停');
      await style('', false);
      await f.waitForSelector('#draw-card:not([hidden])');
      assert.match(await f.textContent('#draw-card'), /已完成/, '回来还看得到「已完成」');
      assert.deepEqual(errors, []);
      await p.close();
    }
  } finally { await b?.close(); host.close(); await srv.stop(); fs.rmSync(downloads, { recursive: true, force: true }); }
});
