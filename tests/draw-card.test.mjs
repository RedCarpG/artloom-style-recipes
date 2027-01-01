// 「出图中」小卡：后台 GET /api/jobs（app/running-jobs.mjs）把几种出图任务合成一张表；页面 app/public/draw-card.js 在别的页面显示、点了跳回去。
// 出图命令用假的（RECIPE_DRAW），ComfyUI 和批量重转的任务直接往内存里的表放一条看怎么列；页面脚本用 node:vm 跑，document、location 给假的
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { startServer, ROOT, waitFor } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'draw-card-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ---------- 接口 ----------
test('接口：设定图的出图任务带上从哪发起；只报价的不列，接着出的照报价那一单；出完变 done、记出完的时间；没出成带原因', async () => {
  const flag = path.join(tmp, 'go'), fake = path.join(tmp, 'fake-draw.mjs');
  const cliModels = path.join(tmp, 'jm.json'), settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(cliModels, JSON.stringify({ ok: true, data: { items: [{ type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5',
    modes: [{ name: 'i2i', flags: [{ flag: '--ratio', values: ['1:1'] }, { flag: '--resolution', values: ['2K'], defaultValue: '2K' }, { flag: '--count', min: 1, max: 4 }], references: { min: 1, max: 10 } }] }] } }));
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
  // 报价：马上回 resume；--resume R1：等 flag 文件出现再回出好的图；--resume BOOM：没出成
  fs.writeFileSync(fake, `
import fs from 'node:fs';
const a = process.argv.slice(2);
// 不用 process.exit：Windows 上输出到管道还没写完就退出，会丢
if (a[1] === 'BOOM') { console.log(JSON.stringify({ ok: false, error: '显存不够' })); process.exitCode = 1; }
else if (a.includes('--quote')) console.log(JSON.stringify({ ok: true, needsApproval: true, quote: { engine: 'jimeng', credits: 2 }, resume: 'R1' }));
else {
  console.error('@progress ' + JSON.stringify({ startedAt: Date.now() - 5000, stage: 'running', label: '即梦生成中', estimate: 60 }));
  const t = setInterval(() => { if (!fs.existsSync(${JSON.stringify(flag)})) return; clearInterval(t);
    console.log(JSON.stringify({ ok: true, kept: [] })); }, 20);
}
`);
  const srv = await startServer({ RECIPE_DRAW: fake, RECIPE_QUICK: path.join(tmp, 'quick'), RECIPE_JIMENG_MODELS: cliModels, RECIPE_SETTINGS: settings });
  try {
    const jobs = async () => (await srv.api('GET', '/api/jobs')).json.jobs;
    assert.deepEqual(await jobs(), [], '没有任务');
    const origin = { kind: 'sheet', character: 'Cirra', label: '全身三视图', evil: 'x' };
    const q = await srv.api('POST', '/api/draw', { prompt: 'x', model: 'jimeng:seedream_5.5', ratio: '1:1', count: 2, quote: true, origin });
    assert.equal(q.status, 200, q.text);
    await waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + q.json.job)).json, { until: j => j.state === 'quote', what: '报好价', detail: srv.log });
    assert.deepEqual(await jobs(), [], '只报价的不算在出图');

    const go = await srv.api('POST', '/api/draw', { resume: 'R1', maxCredits: 2 });
    assert.equal(go.status, 200, go.text);
    let [x] = await waitFor(jobs, { until: l => l[0]?.progress, what: '出图任务列出来、带进度', detail: srv.log });
    assert.equal(x.id, 'draw:' + go.json.job);
    assert.deepEqual([x.kind, x.character, x.label, x.state, x.count], ['sheet', 'Cirra', '全身三视图', 'running', 2], '照报价那一单');
    assert.equal(x.evil, undefined, '认不得的字段不留');
    assert.match(x.model, /Seedream 5\.5/);
    assert.doesNotMatch(x.model, /花积分/, '模型名不带括号里的说明');
    assert.equal(x.href, '#/character/Cirra');
    assert.equal(x.doneHref, '#/drafts', '对话框里出的设定图：出好了去草稿页看');
    assert.equal(x.dialog, true);
    assert.ok(x.progress.elapsed >= 5, JSON.stringify(x.progress));
    assert.ok(x.startedAt > 0 && !x.endedAt);
    fs.writeFileSync(flag, '');
    [x] = await waitFor(jobs, { until: l => l[0]?.state !== 'running', what: '出完', detail: srv.log });
    assert.equal(x.state, 'done');
    assert.equal(x.progress, null);
    assert.ok(x.endedAt >= x.startedAt);

    // 认不得的 kind：不记 origin，不列；没出成的配方出图带原因
    const bad = await srv.api('POST', '/api/draw', { prompt: 'x', model: 'jimeng:seedream_5.5', ratio: '1:1', quote: true, origin: { kind: 'hack', recipe: 'r' } });
    assert.equal(bad.status, 200, bad.text);
    const boom = await srv.api('POST', '/api/draw', { resume: 'BOOM', maxCredits: 1, origin: { kind: 'recipe', recipe: 'a b', version: 'v2' } });
    assert.equal(boom.status, 200, boom.text);
    const f = await waitFor(jobs, { until: l => l.find(y => y.id === 'draw:' + boom.json.job)?.state === 'failed', what: '没出成', detail: srv.log });
    assert.equal(f.length, 2, '认不得 kind 的只报价单不列');
    const y = f.find(z => z.id === 'draw:' + boom.json.job);
    assert.deepEqual([y.kind, y.error, y.href, y.dialog], ['recipe', '显存不够', '#/recipe/a%20b', false]);
  } finally { await srv.stop(); }
});

test('任务表：配方页出图、修手修脸、局部重绘、试跑、转换配方、批量重转各是什么、跳去哪；出完太久的不列', async () => {
  // running-jobs.mjs 的几张表是传进去的：这里自己造
  const { runningJobs, cleanOrigin, RECENT_MS } = await import('../app/running-jobs.mjs');
  const comfyJobs = [], drawJobs = new Map(), convertBatches = new Map();
  const now = Date.now();
  comfyJobs.push(
    { id: 'c1', recipe: 'r 1', version: 'v3', variant: 'b', model: 'Qwen', count: 2, done: 1, state: 'running', step: '出图', startedAt: now - 9000, progress: { stage: 'steps', value: 3, max: 8, startedAt: now - 4000 } },
    { id: 'c2', recipe: 'r2', version: 'v1', model: 'Qwen', op: '修手', count: 1, done: 0, state: 'error', error: '显存不够', startedAt: now - 8000, endedAt: now - 1000 },
    { id: 'c3', kind: 'region', character: 'Cirra', model: 'SDXL', op: '局部重绘', count: 1, done: 1, state: 'done', startedAt: now - 7000, endedAt: now - 500 },
    { id: 'c4', try: 'sdxl-t2i', model: 'SDXL 出图', count: 1, done: 1, state: 'done', startedAt: now - 6000, endedAt: now - 400 },
    { id: 'old', recipe: 'r3', version: 'v1', model: 'Qwen', count: 1, done: 1, state: 'done', startedAt: now - RECENT_MS - 9000, endedAt: now - RECENT_MS - 1 },
  );
  drawJobs.set('d1', { state: 'running', origin: { kind: 'convert', recipe: 'cv', version: 'v2' }, model: 'jimeng', count: 1, startedAt: now - 5000, log: [] });
  drawJobs.set('d2', { state: 'running', model: 'x', startedAt: now - 5000, log: [] }); // 批量重转里的一张：算在那一批上，不单列
  convertBatches.set('b1', { rid: 'cv', version: 'v2', engine: 'comfyui', state: 'running', startedAt: now - 3000, items: [{ key: 'a', state: 'done' }, { key: 'b', state: 'running' }, { key: 'c', state: 'waiting' }] });
  convertBatches.set('b2', { rid: 'cv2', version: 'v1', engine: 'jimeng', state: 'quote', startedAt: now - 2000, items: [{ key: 'a', state: 'quote' }] });
  const list = runningJobs({ drawJobs, comfyJobs, convertBatches }, now), by = id => list.find(x => x.id === id);
  assert.deepEqual(list.map(x => x.id), ['comfy:c1', 'comfy:c2', 'comfy:c3', 'comfy:c4', 'draw:d1', 'batch:b1', 'batch:b2'], '按开始的先后；出完太久的、没写从哪发起的不列');
  assert.deepEqual(by('comfy:c1'), { id: 'comfy:c1', kind: 'recipe', recipe: 'r 1', version: 'v3', variant: 'b', model: 'Qwen', count: 2, done: 1, state: 'running', step: '出图',
    progress: { ...by('comfy:c1').progress }, error: null, startedAt: now - 9000, endedAt: null, href: '#/recipe/r%201', doneHref: '#/recipe/r%201', dialog: false });
  assert.ok(by('comfy:c1').progress.elapsed >= 4);
  assert.deepEqual([by('comfy:c2').kind, by('comfy:c2').state, by('comfy:c2').error, by('comfy:c2').op], ['fix', 'failed', '显存不够', '修手']);
  assert.deepEqual([by('comfy:c3').kind, by('comfy:c3').href, by('comfy:c3').dialog], ['region', '#/character/Cirra', true]);
  assert.deepEqual([by('comfy:c4').kind, by('comfy:c4').label, by('comfy:c4').href], ['try', 'SDXL 出图', '#/models']);
  assert.deepEqual([by('draw:d1').kind, by('draw:d1').href, by('draw:d1').doneHref, by('draw:d1').dialog], ['convert', '#/recipe/cv', '#/recipe/cv', false]);
  assert.deepEqual([by('batch:b1').kind, by('batch:b1').state, by('batch:b1').done, by('batch:b1').count, by('batch:b1').href], ['batch', 'running', 1, 3, '#/recipe/cv']);
  assert.equal(by('batch:b2').state, 'wait', '批量重转报好价、等确认');
  assert.deepEqual(cleanOrigin({ kind: 'outfit', character: 'C', label: 'x'.repeat(99), foo: 1 }), { kind: 'outfit', character: 'C', label: 'x'.repeat(60) });
  assert.equal(cleanOrigin({ kind: 'nope' }), null);
  assert.equal(cleanOrigin(null), null);
});

// ---------- 页面脚本 ----------
function loadCard({ hash = '#/', modalOpen = false } = {}) {
  const timers = [];
  const el = { hidden: true, innerHTML: '', classList: { toggle() {} } };
  const ctx = {
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    LIB: { recipes: [{ id: 'r1', name: '银蓝水彩' }], characters: [{ id: 'Cirra', name: '希拉' }] },
    recipeName: r => r.name,
    ui: { version: {} },
    modal: { open: modalOpen },
    drawShown: new Map(), // core.js 的：页面上显示着进度的任务 → 哪一页
    location: { hash },
    pageOffView: false, // core.js 的：嵌在别的软件里、切到别的页
    document: { hidden: false }, // 没有 body：不自己起来，测试里直接调函数
    rendered: 0,
    setTimeout: (f, ms) => { timers.push(ms); return timers.length; },
    clearTimeout: () => {},
  };
  ctx.render = () => { ctx.rendered++; };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'draw-card.js'), 'utf8')
    + '\nthis.T = { dc, dcVisible, dcTake, dcHtml, dcPaint, dcGo, dcNext, dcHere, DC_FAST, DC_SLOW, DC_IDLE };', ctx);
  ctx.T.dc.el = el;
  return { ...ctx.T, ctx, el, timers };
}
const recipeJob = (o = {}) => ({ id: 'comfy:1', kind: 'recipe', recipe: 'r1', version: 'v3', model: 'Qwen', count: 1, done: 0, state: 'running', step: '出图',
  progress: null, error: null, href: '#/recipe/r1', doneHref: '#/recipe/r1', dialog: false, ...o });
const sheetJob = (o = {}) => ({ id: 'draw:2', kind: 'sheet', character: 'Cirra', label: '全身三视图', model: '即梦', count: 1, done: 0, state: 'running', step: '',
  progress: null, error: null, href: '#/character/Cirra', doneHref: '#/drafts', dialog: true, ...o });

test('页面：在出的任务在别的页面显示一行「在出什么 + 小标」，在显示它进度的那一页不显示', () => {
  const c = loadCard({ hash: '#/recipe/r1' });
  c.dcTake([recipeJob()]);
  assert.equal(c.dcVisible().length, 1, '页面没在看它的进度（刷新过、没接上）：在发起页也显示');
  c.ctx.drawShown.set('comfy:1', '#/recipe/r1');
  assert.equal(c.dcVisible().length, 0, '在显示进度的那一页不显示');
  c.dcPaint();
  assert.equal(c.el.hidden, true);
  c.ctx.location.hash = '#/characters';
  c.dcPaint();
  assert.equal(c.el.hidden, false);
  assert.match(c.el.innerHTML, /<span class="dc-title">银蓝水彩 · v3<\/span><span class="state-chip" data-state="busy"[^>]*>出图中<\/span>/);
  assert.doesNotMatch(c.el.innerHTML, /data-dcx/, '在出的没有 ✕');
  // 地址里的百分号编码不算不同的页
  c.ctx.location.hash = '#/recipe/' + encodeURIComponent('r1');
  assert.equal(c.dcHere(recipeJob()), true);
});

test('页面：设定图在对话框里出——对话框开着不显示，关了在角色页也显示；点了跳回角色页', () => {
  const c = loadCard({ hash: '#/character/Cirra', modalOpen: true });
  c.ctx.drawShown.set('draw:2', '#/character/Cirra');
  c.dcTake([sheetJob()]);
  assert.equal(c.dcVisible().length, 0);
  c.ctx.modal.open = false;
  c.dcPaint();
  assert.match(c.el.innerHTML, /希拉 · 全身三视图/);
  c.ctx.location.hash = '#/drafts';
  c.dcGo(c.dc.jobs[0]);
  assert.equal(c.ctx.location.hash, '#/character/Cirra', '在出：跳回发起的地方');
  assert.equal(c.dc.gone.has('draw:2'), false, '在出的点了不消失');
});

test('页面：出好了——见过它在出才报「出好了」，点了去看图（配方切到那一版）、之后不再显示；在发起页出完的不报', () => {
  const c = loadCard({ hash: '#/drafts' });
  c.dcTake([recipeJob({ state: 'done', done: 2 })]);
  assert.equal(c.dcVisible().length, 0, '刷新页面后才看到的旧任务不报');
  const c2 = loadCard({ hash: '#/drafts' });
  c2.dcTake([recipeJob()]);
  c2.dcTake([recipeJob({ state: 'done', done: 2 })]);
  c2.dcPaint();
  assert.match(c2.el.innerHTML, /data-state="on"[^>]*>已完成</);
  assert.match(c2.el.innerHTML, /data-dcx="comfy:1"/, '出好了有 ✕');
  c2.dcGo(c2.dc.jobs[0]);
  assert.equal(c2.ctx.location.hash, '#/recipe/r1');
  assert.equal(c2.ctx.ui.version.r1, 'v3', '切到出图的那一版');
  assert.equal(c2.dcVisible().length, 0, '点过就消失');
  // 在发起页出完：页面上已经看到了，去别的页面不再报
  const c3 = loadCard({ hash: '#/recipe/r1' });
  c3.ctx.drawShown.set('comfy:1', '#/recipe/r1');
  c3.dcTake([recipeJob()]);
  c3.dcTake([recipeJob({ state: 'done' })]);
  c3.ctx.location.hash = '#/drafts';
  assert.equal(c3.dcVisible().length, 0);
  // 已经在那一页：不改地址，重画一次
  const c4 = loadCard({ hash: '#/drafts' });
  c4.dcTake([sheetJob()]); c4.dcTake([sheetJob({ state: 'done' })]);
  c4.dcGo(c4.dc.jobs[0]);
  assert.equal(c4.ctx.location.hash, '#/drafts');
  assert.equal(c4.ctx.rendered, 1);
  // 配方页用在线模型出的：后台已经记进配方，页面没接着看（刷新过）也去配方页；没记进去的（后台给的是草稿页）去草稿页
  const c5 = loadCard({ hash: '#/' });
  const jm = o => recipeJob({ id: 'draw:9', ...o });
  c5.dcTake([jm()]); c5.dcTake([jm({ state: 'done' })]);
  c5.dcGo(c5.dc.jobs[0]);
  assert.equal(c5.ctx.location.hash, '#/recipe/r1');
  const c5b = loadCard({ hash: '#/' });
  c5b.dcTake([jm()]); c5b.dcTake([jm({ state: 'done', doneHref: '#/drafts' })]);
  c5b.dcGo(c5b.dc.jobs[0]);
  assert.equal(c5b.ctx.location.hash, '#/drafts');
  const c6 = loadCard({ hash: '#/' });
  c6.ctx.drawShown.set('draw:9', '#/recipe/r1');
  c6.dcTake([jm()]); c6.dcTake([jm({ state: 'done' })]);
  c6.dcGo(c6.dc.jobs[0]);
  assert.equal(c6.ctx.location.hash, '#/recipe/r1');
  // 在出的：回显示进度的那一页（试跑在 #/model/…，不是后台给的 #/models）
  const c7 = loadCard({ hash: '#/' });
  c7.ctx.drawShown.set('comfy:5', '#/model/sdxl');
  c7.dcTake([recipeJob({ id: 'comfy:5', kind: 'try', href: '#/models' })]);
  c7.dcGo(c7.dc.jobs[0]);
  assert.equal(c7.ctx.location.hash, '#/model/sdxl');
});

test('页面：没出成显示原因和 ✕；几个任务合成一行「出图中 2 · 没出成 1」，点开是列表', () => {
  const c = loadCard({ hash: '#/' });
  c.dcTake([recipeJob(), sheetJob(), recipeJob({ id: 'comfy:3', kind: 'fix', op: '修手' })]);
  c.dcTake([recipeJob(), sheetJob(), recipeJob({ id: 'comfy:3', kind: 'fix', op: '修手', state: 'failed', error: '显存不够' })]);
  c.dcPaint();
  assert.match(c.el.innerHTML, /data-dctoggle aria-expanded="false"/);
  assert.match(c.el.innerHTML, /出图中 2 · 出图失败 1/);
  assert.match(c.el.innerHTML, /data-state="bad"[^>]*>3 件/);
  assert.doesNotMatch(c.el.innerHTML, /dc-row/, '收着时不列');
  c.dc.open = true;
  c.dcPaint();
  assert.equal((c.el.innerHTML.match(/class="dc-row"/g) || []).length, 3);
  assert.match(c.el.innerHTML, /银蓝水彩 · 修手/);
  assert.match(c.el.innerHTML, /class="dc-err small"[^>]*>显存不够</);
});

test('页面：轮询——别处有在出的 2 秒；只有发起页上的在出放慢；没有在出的 10 秒问一次（其他工具随时会开始）；页面藏起来停', () => {
  const c = loadCard({ hash: '#/' });
  c.dcTake([recipeJob()]);
  c.dcNext();
  assert.equal(c.timers.at(-1), c.DC_FAST);
  c.ctx.location.hash = '#/recipe/r1';
  c.ctx.drawShown.set('comfy:1', '#/recipe/r1');
  c.dcNext();
  assert.equal(c.timers.at(-1), c.DC_SLOW);
  c.dcTake([]);
  c.dcNext();
  assert.equal(c.timers.at(-1), c.DC_IDLE);
  c.dcTake([recipeJob()]);
  c.ctx.document.hidden = true;
  const n = c.timers.length;
  c.dcNext();
  assert.equal(c.timers.length, n, '页面藏起来：不问');
  // 嵌在别的软件里、切到别的页：有在出的照常问；没有、或只是等用户确认的不问
  c.ctx.document.hidden = false; c.ctx.pageOffView = true; c.ctx.location.hash = '#/styles';
  c.dcNext();
  assert.equal(c.timers.length, n + 1);
  assert.equal(c.timers.at(-1), c.DC_FAST);
  c.dcTake([recipeJob({ state: 'wait' })]); c.dcNext();
  c.dcTake([recipeJob({ state: 'done' })]); c.dcPaint(); c.dcNext();
  assert.equal(c.timers.length, n + 1);
  assert.equal(c.dc.doneAt.size, 0, '切走时不开始数 8 秒');
  c.ctx.pageOffView = false; c.dcPaint();
  assert.equal(c.dc.doneAt.size, 1, '回来才数，「已完成」看得到');
});
