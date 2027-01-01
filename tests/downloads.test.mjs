// 网站任务做完、下载到电脑里的成品：认出来、点一下导入（app/downloads.mjs）；3D 模型的网站任务带上图片和哪一面。「下载」文件夹用临时的
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, tray } from './helpers.mjs';
import { makeGlb, meshoptGlb } from './glb.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const REFS = ['characters/Cirra/refs/cirra_shared_portrait-front.png'];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-dl-'));
const put = (name, buf, at = Date.now() + 1000) => { const f = path.join(dir, name); fs.writeFileSync(f, buf); fs.utimesSync(f, at / 1000, at / 1000); return f; };
let srv;
before(async () => { srv = await startServer({ RECIPE_DOWNLOADS: dir, RECIPE_OPEN_DRYRUN: '1' }); });
after(async () => { await srv?.stop?.(); fs.rmSync(dir, { recursive: true, force: true }); });
const api = async (m, u, b) => { const r = await srv.api(m, u, b); return r.json; };
const found = async () => (await api('GET', '/api/drafts/downloads')).found;
const task = b => api('POST', '/api/drafts/tasks', { site: 'tripo', kind: '3d', ...b });

test('打开过网站之后下载的、类型对得上的才算；导入后任务完成，不再提示，原文件不动', async () => {
  put('old.glb', makeGlb(), Date.now() - 3600e3);
  const a = await task({ refs: REFS, views: ['front'] });
  assert.deepEqual([a.site, a.prompt, a.views], [{ id: 'tripo', name: 'Tripo' }, '', ['front']], '有图就可以不写描述');
  assert.match((await task({})).error, /提示词/);
  const f = put('robot.glb', makeGlb([0.9, 0.2, 0.2]));
  assert.deepEqual(await found(), {}, '没打开过网站，不看下载文件夹');
  await api('POST', `/api/drafts/tasks/${a.id}`, { opened: true });
  put('cat.png', Buffer.from('x')); put('参考图1-正面.glb', makeGlb()); put('half.glb.crdownload', makeGlb());
  // Linux 上刚写的文件「出现时间」就是现在，旧文件靠 old.glb 在打开网站之前写好
  assert.deepEqual((await found())[a.id].map(x => x.name), ['robot.glb']);
  for (const name of ['../robot.glb', 'old.glb', 'cat.png']) assert.match((await api('POST', '/api/drafts/downloads', { task: a.id, name })).error, /找不到/);
  // 又打开一个同类的：新文件算它的
  const b = await task({ prompt: '木箱' });
  await new Promise(ok => setTimeout(ok, 20));
  await api('POST', `/api/drafts/tasks/${b.id}`, { opened: true });
  put('box.glb', makeGlb([0.1, 0.2, 0.9]), Date.now() + 5000);
  assert.ok((await found())[b.id].some(x => x.name === 'box.glb'));
  const r = await api('POST', '/api/drafts/downloads', { task: b.id, name: 'box.glb' });
  assert.equal(r.type, '3d');
  assert.ok(fs.existsSync(f) && fs.existsSync(path.join(dir, 'box.glb')));
  const l = await api('GET', '/api/drafts'), t = l.tasks.find(x => x.id === b.id);
  assert.deepEqual([t.status, t.outputs], ['done', [r.file]]);
  assert.ok(!JSON.stringify(await found()).includes('box.glb'), '导入过的不再提示，也不算到别的任务上');
  await api('POST', `/api/drafts/tasks/${a.id}`, { status: 'cancelled' });
  assert.deepEqual(await found(), {});
});

test('页面：3D 的网站任务（带图、哪一面）、下载图片、打开网站、一键导入；拖入的自动对上任务；压缩过的模型能预览', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const b = await chromium.launch({ env: { ...process.env, LC_ALL: 'C.UTF-8' }, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const p = await b.newPage({ viewport: { width: 760, height: 560 }, reducedMotion: 'reduce' }), errors = [];
    p.setDefaultTimeout(60000);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base);
    await p.click('[data-createkind="3d"]');
    await p.click('.sum-all'); // 窄屏：设置收在底部面板里
    const sites = await p.$$eval('[data-createuse] option', l => l.map(o => o.value));
    assert.ok(sites.includes('site:tripo') && !sites.includes('site:midjourney'), '只列能做 3D 的网站');
    await p.selectOption('[data-createuse]', 'site:tripo');
    for (const i of [0, 1]) {
      await p.click('[data-reflib]');
      await p.selectOption('select[name=from]', 'Cirra');
      await p.locator('.pick-lib [data-pick]').nth(i).click();
      await p.click('dialog[open] button.primary');
      await p.waitForFunction(n => document.querySelectorAll('[data-refdrop]').length === n, i + 1);
    }
    await p.locator('[data-view3]').nth(1).selectOption('back');
    await p.click('#create-pane [data-paneclose]');
    await p.click('[data-creatego]');
    const row = p.locator('.task-row[data-task]', { hasText: 'Tripo' });
    await tray(p);
    await row.waitFor();
    assert.match(await row.textContent(), /按 2 张图片生成/);
    const names = [];
    p.on('download', d => names.push(d.suggestedFilename()));
    await row.locator('[data-taskrefs]').click();
    const end = Date.now() + 20000;
    while (names.length < 2 && Date.now() < end) await p.waitForTimeout(100);
    assert.deepEqual(names.sort(), ['参考图1-正面.png', '参考图2-背面.png']);
    await row.locator('[data-taskgo]').filter({ hasText: /^打开网站$/ }).click();
    await p.waitForSelector('[data-taskfound]', { state: 'attached' });
    put('packed.glb', meshoptGlb(), Date.now() + 9000);
    await p.click('[data-foundimport]');
    await row.waitFor({ state: 'detached' });
    // 压缩过的：要有解码器才打得开
    await p.goto(srv.base + '/#/drafts');
    await p.locator('.draft-3d').first().click();
    await p.waitForSelector('[data-view3d=on] model-viewer');
    await p.click('dialog[open] [data-close]');
    // 普通导入：只有一个对得上的任务，先替用户选上
    const t = await task({ prompt: '小船' });
    await p.reload();
    await p.click('.works-tasks > summary'); // 任务平时收成一行
    await p.waitForSelector(`[data-task="${t.id}"]`);
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-draftimport]')]);
    await fc.setFiles([{ name: 'boat.glb', mimeType: '', buffer: makeGlb([0.2, 0.7, 0.4]) }]);
    await p.waitForSelector('dialog[open] select[name=task]');
    assert.equal(await p.inputValue('dialog[open] select[name=task]'), t.id);
    assert.equal(await p.isVisible('dialog[open] [name=prompt]'), false);
    await p.click('dialog[open] button[value=ok]');
    await p.waitForSelector('dialog[open]', { state: 'detached' });
    const done = async () => (await api('GET', '/api/drafts')).tasks.find(x => x.id === t.id);
    const until = Date.now() + 20000;
    while ((await done()).status !== 'done' && Date.now() < until) await p.waitForTimeout(100);
    assert.equal((await done()).status, 'done');
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
