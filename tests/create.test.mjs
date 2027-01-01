// 「创作」页（app/public/create.js）：直接生成、先报价再出、建网站任务，选配方只换画面；导航四项。
// 出图用假脚本（RECIPE_DRAW），不连即梦和 ComfyUI
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, FIXTURE, RECIPE, paneOpen, tray } from './helpers.mjs';
import { cleanOrigin, hrefOf } from '../app/running-jobs.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const PNG = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'create-test-'));
const at = n => path.join(tmp, n);
const mode = { name: 'i2i', references: { max: 10 }, flags: [{ flag: '--ratio', values: ['1:1', '16:9'] }, { flag: '--resolution', values: ['1.5K', '2K'], defaultValue: '2K' }, { flag: '--count', min: 1, max: 8 }] };
fs.writeFileSync(at('models.json'), JSON.stringify({ ok: true, data: { items: [{ type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [mode] }] } }));
fs.writeFileSync(at('settings.json'), JSON.stringify({ models: ['jimeng'] }));
fs.writeFileSync(at('draw.mjs'), `
import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(at('args.jsonl'))}, JSON.stringify(a) + '\\n');
if (a.includes('--quote')) { console.log(JSON.stringify({ ok: true, needsApproval: true, quote: { engine: 'jimeng', credits: 8, balance: 100 }, resume: 'sub-9' })); process.exit(0); }
const dir = path.join(process.env.RECIPE_DATA, 'drafts', 'ArtLoom', 'day'), f = path.join(dir, 'x.png'); fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(${JSON.stringify(PNG)}, f);
console.log(JSON.stringify({ ok: true, files: [f], kept: [f] }));
`);
fs.writeFileSync(at('cli.mjs'), 'console.log(JSON.stringify({ ok: true, data: { loggedIn: true } }))');
let srv;
before(async () => { srv = await startServer({ RECIPE_DRAW: at('draw.mjs'), RECIPE_QUICK: at('quick'), RECIPE_JIMENG_MODELS: at('models.json'), RECIPE_SETTINGS: at('settings.json'), RECIPE_JIMENG_CLI: at('cli.mjs') }); });
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
const calls = () => { try { return fs.readFileSync(at('args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
const val = (a, f) => a[a.indexOf(f) + 1];

test('接口：配方预览只换画面；不认识的配方报错；网站任务能带参考图，数据文件夹外的不收', async () => {
  const p = (await srv.api('POST', '/api/create/plan', { recipe: RECIPE, scene: '在海边看书' })).json;
  assert.equal(p.scenable, true);
  assert.match(p.prompt, /画面：在海边看书/);
  assert.match(p.prompt, /角色（严格保持/);
  assert.ok(p.refs.length);
  assert.equal((await srv.api('POST', '/api/create/plan', { recipe: 'nope' })).status, 400);
  const t = await srv.api('POST', '/api/drafts/tasks', { site: 'midjourney', prompt: 'x', refs: ['characters/Cirra/refs/cirra_shared_portrait-front.png'] });
  assert.equal(t.status, 200, t.text);
  const got = (await srv.api('GET', '/api/drafts')).json.tasks[0];
  assert.equal(got.refs[0].rel, 'characters/Cirra/refs/cirra_shared_portrait-front.png');
  for (const bad of ['../x.png', 'characters/Cirra/character.json']) assert.equal((await srv.api('POST', '/api/drafts/tasks', { site: 'midjourney', prompt: 'x', refs: [bad] })).status, 400);
  await srv.api('POST', '/api/drafts/tasks/' + t.json.id, { status: 'cancelled' });
  assert.equal(hrefOf(cleanOrigin({ kind: 'create', recipe: RECIPE, version: 'v2' })), '#/create', '选了配方，进度也回创作页看');
});

test('页面：描述 → 报价 → 确认后才出图；刷新后报价还在；按配方出；没填视频接口的 key 时视频只建网站任务；导航四项', { skip }, async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage(), errors = [];
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    await paneOpen(p);
    await p.goto(srv.base);
    assert.deepEqual(await p.locator('header nav a').allTextContents(), ['创作', '作品', '配方', '角色与风格']);
    const go = p.locator('[data-creatego]');
    await go.filter({ hasText: '获取报价' }).waitFor();
    assert.equal(await go.isDisabled(), true, '没写描述不能报价');
    await p.fill('[data-createtext]', '海边 <b>日落</b>');
    await p.selectOption('[data-createwho]', 'Cirra');
    await p.locator('.create-ref img').waitFor();
    await go.click();
    const item = p.locator('[data-citem]').first();
    await tray(p);
    await item.locator('[data-ci=approve]').waitFor();
    assert.match(await item.textContent(), /海边 <b>日落<\/b>/);
    let c = calls();
    assert.equal(c.length, 1);
    assert.ok(c[0].includes('--quote'));
    assert.match(c[0][0], /^海边[^]*角色：外貌以图1为准/);
    assert.equal(val(c[0], '--character'), 'Cirra');
    await p.reload();
    await tray(p);
    await item.locator('[data-ci=approve]').click();
    await tray(p);
    await item.locator('.create-done img').waitFor();
    c = calls();
    assert.equal(c.length, 2);
    assert.equal(val(c[1], '--max-credits'), '8');
    // 按配方出：交给出图命令的是配方和画面，不是拼好的提示词
    await p.selectOption('[data-createrecipe]', RECIPE);
    await p.waitForFunction(() => createUi.plan);
    await p.fill('[data-createtext]', '在窗边看书');
    await go.click();
    await tray(p);
    await item.locator('[data-ci=approve]').waitFor();
    c = calls().at(-1);
    assert.equal(val(c, '--recipe'), RECIPE);
    assert.equal(val(c, '--scene'), '在窗边看书');
    await tray(p);
    await item.locator('[data-ci=drop]').click(); // 不出：不花钱
    // 视频：没填 key，没有能直接生成的模型，只建任务
    await p.click('[data-createkind=video]');
    assert.equal(await p.locator('[data-createuse] option:not([value^="site:"])').count(), 0);
    await p.selectOption('[data-createuse]', 'site:midjourney');
    await go.filter({ hasText: '创建任务' }).click();
    await p.locator('.task-row[data-task]', { hasText: 'Midjourney' }).waitFor();
    assert.equal((await srv.api('GET', '/api/drafts')).json.tasks.find(t => t.status === 'open').kind, 'video');
    assert.equal(calls().filter(a => a.includes('--resume')).length, 1, '只有确认过的那一次真的出图');
    // 角色 / 风格、作品 / 收藏切换
    await p.click('header [data-nav=cards]'); await p.click('.page-tabs a:text-is("风格")');
    await p.waitForFunction(() => location.hash === '#/styles' && document.querySelector('[data-nav=cards]').classList.contains('on'));
    await p.click('header [data-nav=drafts]'); await p.click('.page-tabs a:text-is("收藏")');
    await p.waitForFunction(() => location.hash === '#/favorites' && document.querySelector('[data-nav=drafts]').classList.contains('on'));
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});

test('页面：刷新后填的内容、设置还在；两个窗口的待处理互相同步；重新编辑填回原来的设置；配方预览跟着描述走；图片能带去做视频、3D', { skip }, async () => {
  const b = await chromium.launch();
  try {
    const c = await b.newContext(), errors = [];
    const open = async () => { const p = await c.newPage(); p.setDefaultTimeout(20000); p.on('pageerror', e => errors.push(e.message)); await paneOpen(p); await p.goto(srv.base); await p.waitForFunction(() => createUi.ready); return p; };
    const p = await open(), row = (q, t) => q.locator('[data-citem]', { hasText: t }), form = q => q.evaluate(() => [createUi.text, createUi.bar.ratio, createUi.bar.count]);
    await p.fill('[data-createtext]', '甲');
    await p.selectOption('[data-dbratio]', '1:1');
    await p.selectOption('[data-dbcount]', '3');
    await p.reload();
    await p.waitForFunction(() => createUi.ready);
    assert.deepEqual(await form(p), ['甲', '1:1', 3], '刷新后还在');
    assert.equal(await p.inputValue('[data-createtext]'), '甲');
    await p.press('[data-createtext]', 'Control+Enter');
    await tray(p);
    await row(p, '甲').locator('[data-ci=approve]').waitFor();
    // 另一个窗口：看得到甲；它报的价，这边也看得到，不互相盖掉
    const q = await open();
    await tray(q);
    await row(q, '甲').waitFor();
    await q.fill('[data-createtext]', '乙');
    await q.click('[data-creatego]');
    await tray(p);
    await row(p, '乙').locator('[data-ci=approve]').waitFor();
    await p.fill('[data-createtext]', '丙');
    await p.click('[data-creatego]');
    await tray(p);
    await row(p, '丙').locator('[data-ci=approve]').waitFor();
    assert.deepEqual(await p.evaluate(() => JSON.parse(localStorage['artloom.create']).slice(0, 3).map(x => x.text)), ['丙', '乙', '甲']);
    const before = calls().filter(a => a.includes('--resume')).length;
    await tray(p);
    await row(p, '甲').locator('[data-ci=approve]').click();
    await tray(q);
    await row(q, '甲').locator('.create-done img').waitFor();
    assert.equal(calls().filter(a => a.includes('--resume')).length, before + 1, '两个窗口都开着也只交一次');
    await tray(q);
    await row(q, '乙').locator('[data-ci=drop]').click();
    await row(p, '乙').waitFor({ state: 'detached' });
    // 重新编辑：填回甲的描述和张数；原来写着的能撤销
    await p.selectOption('[data-dbcount]', '2');
    await tray(p);
    await row(p, '甲').locator('[data-ci=edit]').click();
    await p.waitForFunction(() => createUi.text === '甲');
    assert.deepEqual(await form(p), ['甲', '1:1', 3]);
    await p.click('.toast-act');
    await p.waitForFunction(() => createUi.text === '丙');
    assert.equal((await form(p))[2], 2);
    // 配方预览：先写描述再展开，看到的是现在写的
    await p.selectOption('[data-createrecipe]', RECIPE);
    await p.waitForFunction(() => createUi.plan);
    await p.fill('[data-createtext]', '在雪地散步');
    await p.click('.create-preview summary');
    await p.waitForFunction(() => /画面：在雪地散步/.test(document.querySelector('[data-createprompt]').textContent));
    // 图片菜单「用于创作…」
    const to = async k => { await tray(p); const im = row(p, '甲').locator('.create-done img').first(); await im.scrollIntoViewIfNeeded(); await p.waitForTimeout(200); await im.click({ button: 'right' }); await p.click('[data-menu=create]'); await p.click(`.imgmenu-pop [data-to="${k}"]`); };
    // 菜单开着时别处滚动、页面在后台重画，菜单不关；图被滚走才关
    await tray(p);
    await row(p, '甲').locator('.create-done img').first().click({ button: 'right' });
    const menuAfter = js => p.evaluate(async f => { eval(f); await new Promise(r => setTimeout(r, 200)); return imgMenu.matches(':popover-open'); }, js);
    assert.equal(await menuAfter("document.querySelector('.pane-body').scrollTop = 0; document.querySelector('.pane-body').scrollTop = 30"), true, '设置面板滚动');
    assert.equal(await menuAfter("const t = document.querySelector('#create-tray'); t.style.maxHeight = '120px'; t.scrollTop = t.scrollTop ? 0 : 40"), false, '图所在的列表滚动');
    await row(p, '甲').locator('.create-done img').first().click({ button: 'right' });
    assert.equal(await menuAfter('createPaint()'), true, '后台重画');
    await p.keyboard.press('Escape');
    await to('video');
    await p.waitForFunction(() => createUi.kind === 'video' && createUi.refs.length === 1 && document.querySelector('.create-ref img'));
    await to('3d');
    await p.waitForFunction(() => createUi.kind === '3d' && createUi.refs.length === 1);
    // 存着的图删掉了：刷新后去掉
    await p.evaluate(() => { createUi.refs.push('drafts/ArtLoom/day/gone.png'); createPaintGo(); });
    await p.reload();
    await p.waitForFunction(() => createUi.ready);
    assert.deepEqual(await p.evaluate(() => [createUi.kind, createUi.refs.length]), ['3d', 1]);
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});

// 一秒的小视频：前半红、后半蓝
const WEBM = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMXEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEeTbuMU6uEHFO7a1OsggLv7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAxV0GNTGF2ZjYwLjE2LjEwMUSJiECPQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYjIkLV9zOCwrJyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAX14QDgibCBQLqBJJqBAhJUw2f8c3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2MC4xNi4xMDFzc9ZjwItjxYjIkLV9zOCwrGfIoUWjh0VOQ09ERVJEh5RMYXZjNjAuMzEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDEuMDAwMDAwMDAwAB9DtnVBSueBAKPCgQAAgJADAJ0BKkAAJAAARwiFhYiFhIgCAgJ1qgP4A/oCBzt54s8zHl4A/v1u8//jmTcwxP+Obf/xYTwOKMj/8VEAo5aBAGQA0QEAARAQABgAGFgv9AAIjAAAo5aBAMgA0QEAARAQABgAGFgv9AAIjAAAo5aBASwA0QEAARAQABgAGFgv9AAIjAAAo5aBAZAA0QEAARAQABgAGFgv9AAIjAAAo8GBAfSAUAMAnQEqQAAkAABHCIWFiIWEiAICAnWqA/gCBwjVZ5mPN9IA/v9NEv/8WFfxYV/FhX/xYV/8/M7txfzmAKOWgQJYANEBAAEQEAAYABhYL/QACIwAAKOWgQK8ANEBAAEQEAAYABhYL/QACIwAAKOWgQMgANEBAAEQEAAYABhYL/QACIwAAKOWgQOEANEBAAEQEAAYABhYL/QACIwAABxTu2uju4+zgQC3iveBAfGCAZ/wgQO7kLOCAfS3iveBAfGCAZ/wgac=';
test('页面：作品「重新编辑」把提示词、参考图、设置填回创作页；视频「从最后一帧续作」截的是最后一帧', { skip }, async () => {
  const dir = path.join(srv.data, 'drafts', 'ArtLoom', 'redo'), put = (n, buf, meta) => { fs.writeFileSync(path.join(dir, n), buf); fs.writeFileSync(path.join(dir, n.replace(/\.\w+$/, '.json')), JSON.stringify({ createdAt: new Date().toISOString(), from: 'ArtLoom', ...meta })); };
  fs.mkdirSync(dir, { recursive: true });
  const ref = path.join(srv.data, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
  put('a.png', fs.readFileSync(PNG), { prompt: '窗边看书', model: 'jimeng', jimengModel: 'seedream_5.5', ratio: '1:1', resolution: '1.5K', count: 3, refs: [ref, '/别处/x.png'] });
  put('b.png', fs.readFileSync(PNG), { prompt: '雨夜街道', model: 'gone:model', ratio: '16:9', refs: [] });
  put('c.png', fs.readFileSync(PNG), { prompt: '像素画', model: 'local', convert: 'x@v1', refs: [] });
  // 修手的：裁块用完就删，不能照着重来，参考图也不当成还在
  put('d.png', fs.readFileSync(PNG), { prompt: '只修这只手', model: 'x', refs: [path.join(srv.data, '.chat', 'patches', 'gone.png')] });
  put('v.webm', Buffer.from(WEBM, 'base64'), { prompt: '推近', kind: 'video', model: 'vid:x', ratio: '16:9', duration: 4, frames: [ref], refs: [ref] });
  const b = await chromium.launch();
  try {
    const p = await b.newPage(), errors = [];
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    const open = async n => { await p.evaluate(() => { location.hash = '#/drafts'; }); await p.waitForFunction(f => typeof draftItemOf === 'function' && location.hash === '#/drafts' && draftItemOf(f)?.it, 'drafts/ArtLoom/redo/' + n); await p.evaluate(f => draftInfo(f), 'drafts/ArtLoom/redo/' + n); };
    await p.goto(srv.base);
    await p.waitForFunction(() => createUi.ready);
    await p.fill('[data-createtext]', '原来写的');
    await open('a.png');
    await p.click('[data-redo]');
    await p.waitForFunction(() => location.hash === '#/create' && document.querySelector('[data-createtext]')?.value === '窗边看书' && !createUi.barKeep);
    assert.deepEqual(await p.evaluate(() => [createUi.use, createUi.refs, createUi.who, createUi.bar.ratio, createUi.bar.resolution, Number(createUi.bar.count), createUi.swapped]),
      ['jimeng:seedream_5.5', ['characters/Cirra/refs/cirra_shared_portrait-front.png'], '', '1:1', '1.5K', 3, false]);
    assert.match(await p.locator('#toast').textContent(), /1 张参考图不在/);
    await p.click('.toast-act');
    await p.waitForFunction(() => document.querySelector('[data-createtext]')?.value === '原来写的');
    // 当时的模型没启用：换成能用的并说明；转换配方出的没有这个按钮
    await open('b.png');
    await p.click('[data-redo]');
    await p.locator('text=原来使用的模型在本机未启用').waitFor();
    assert.equal(await p.evaluate(() => createUi.use), 'jimeng:seedream_5.5');
    await open('c.png');
    assert.equal(await p.locator('[data-redo]').count(), 0);
    await open('d.png');
    assert.deepEqual([await p.locator('[data-redo]').count(), await p.locator('.draft-info .refs img').count()], [0, 0]);
    assert.match(await p.locator('.draft-info').innerText(), /gone\.png（文件已不在）/);
    // 最后一帧是蓝的
    await open('v.webm');
    await p.click('[data-lastframe]');
    await p.waitForFunction(() => location.hash === '#/create' && createUi.kind === 'video' && createUi.refs.length === 1);
    const px = await p.evaluate(async () => { const im = new Image(); im.src = dataUrl(createUi.refs[0]); await im.decode(); const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; const g = c.getContext('2d'); g.drawImage(im, 0, 0); return [im.naturalWidth, ...g.getImageData(9, 9, 1, 1).data]; });
    assert.equal(px[0], 64);
    assert.ok(px[3] > 180 && px[1] < 60, String(px));
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
