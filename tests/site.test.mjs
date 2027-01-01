// GitHub Pages 网站（tools/build-site.mjs）和前端的演示模式（core.js 的 DEMO）。
// 1. 演示模式：在 vm 里跑 core.js，假的 document 和 fetch：写的、出图的不发请求、报「演示版不能用」；读的改读 demo/api/*.json；
//    没有 data-demo 时（本机正常运行）api() 和 fetch 跟以前一模一样。
// 2. 构建：生成一份网站，放在子路径下用静态服务器打开，页面引用的文件都能拿到，读的接口和图片都在，没有写死从根开始的地址。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, PAGE_SCRIPTS } from './helpers.mjs';
import { buildSite, referencedImages, assembleDemoData } from '../tools/build-site.mjs';
import { serveSite } from '../tools/serve-site.mjs';
import { placeholderPng, isPlaceholderPng } from '../tools/placeholder-png.mjs';

const CORE = fs.readFileSync(path.join(ROOT, 'app', 'public', 'core.js'), 'utf8');
const DEMO_MSG = '演示版不能用，下载到本机运行';
const plain = x => JSON.parse(JSON.stringify(x)); // vm 里的对象、数组和这里的不是同一个原型，比之前先转一下

// 在 vm 里跑 core.js：demo 决定 <html> 上有没有 data-demo；files 是演示网站上有的文件（相对 app/）
function loadCore({ demo, files = {} }) {
  const calls = [], inserted = [];
  const el = () => ({ classList: { add() {}, remove() {} }, textContent: '', innerHTML: '', offsetHeight: 40, querySelector: () => null, insertAdjacentHTML: (pos, h) => inserted.push(h) });
  const toastEl = el();
  const document = {
    addEventListener() {},
    documentElement: { hasAttribute: n => demo && n === 'data-demo', style: { setProperty() {} } },
    getElementById: id => (id === 'toast' ? toastEl : el()),
    querySelector: () => el(),
  };
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    const body = files[String(url)];
    return new Response(body == null ? 'not found' : JSON.stringify(body), { status: body == null ? 404 : 200 });
  };
  const ctx = vm.createContext({ document, fetch, Response, URL, setTimeout, clearTimeout, console, navigator: {}, Set, Map, Promise, JSON, String, Object, Error, encodeURIComponent, decodeURIComponent });
  ctx.window = ctx; // 浏览器里 window 就是全局对象：core.js 换掉 window.fetch，页面里的 fetch(…) 也跟着换
  // core.js 是普通脚本：顶层的 const/let/function 留在 vm 的全局里，结尾把要查的东西交出来
  vm.runInContext(CORE + '\n;globalThis.__t = { api, DEMO, dataUrl, thumbOf, libraryText, demoRequest };', ctx);
  return { t: ctx.__t, calls, inserted, toastEl, ctx };
}

test('演示模式：写的、出图、问 AI 都不发请求，报「演示版不能用」', async () => {
  const { t, calls, toastEl, ctx } = loadCore({ demo: true });
  assert.equal(t.DEMO, true);
  for (const [m, u] of [['POST', '/api/draw'], ['PATCH', '/api/recipes/x/runs/r1'], ['DELETE', '/api/recipes/x/runs/r1'], ['POST', '/api/favorites'], ['POST', '/api/civitai/install'], ['DELETE', '/api/recipes/x/sources/k']]) {
    await assert.rejects(t.api(m, u, { a: 1 }), new RegExp(DEMO_MSG), `${m} ${u}`);
  }
  assert.equal(toastEl.textContent, DEMO_MSG, '写操作出提示');
  // 页面里直接 fetch('/api/…') 的几处（问 AI、导出训练集）也被接住，不发到后台
  const r = await ctx.window.fetch('/api/chat', { method: 'POST', body: '{}' });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, DEMO_MSG);
  assert.ok(!calls.some(c => c.url.startsWith('/api/')), '一个请求都没发到 /api/：' + JSON.stringify(calls));
});

test('演示模式：读的接口读 demo/api/*.json，状态接口给「没开」，没存的直接报，不去请求', async () => {
  const files = { 'demo/api/index.json': ['/api/library', '/api/workflows', '/api/workflows/sdxl-t2i'], 'demo/api/workflows.json': { workflows: [{ id: 'sdxl-t2i' }] }, 'demo/api/workflows/sdxl-t2i.json': { id: 'sdxl-t2i' }, 'demo/api/library.json': { recipes: [] } };
  const { t, calls } = loadCore({ demo: true, files });
  assert.deepEqual(plain(await t.api('GET', '/api/workflows')), { workflows: [{ id: 'sdxl-t2i' }] });
  assert.deepEqual(plain(await t.api('GET', '/api/workflows/sdxl-t2i')), { id: 'sdxl-t2i' });
  assert.equal((await t.api('GET', '/api/comfy/status')).local, false);
  assert.deepEqual(plain(await t.api('GET', '/api/comfy/jobs')), []);
  await assert.rejects(t.api('GET', '/api/version'), new RegExp(DEMO_MSG));
  await assert.rejects(t.api('GET', '/api/model-files/scan?fresh=1'), new RegExp(DEMO_MSG));
  assert.equal(await t.libraryText(), JSON.stringify({ recipes: [] }));
  assert.deepEqual(calls.map(c => c.url).sort(), ['demo/api/index.json', 'demo/api/library.json', 'demo/api/workflows.json', 'demo/api/workflows/sdxl-t2i.json'], '只请求存了的文件，地址都是相对的');
  // 图片地址也是相对的，没有缩略图服务
  assert.equal(t.dataUrl('recipes/a b/x.png'), 'demo/data/recipes/a%20b/x.png');
  assert.equal(t.thumbOf(t.dataUrl('recipes/x.png')), 'demo/data/recipes/x.png');
});

test('本机正常运行（没有 data-demo）：api()、fetch、图片地址和以前一样', async () => {
  const { t, calls, inserted, ctx } = loadCore({ demo: false, files: { '/api/library': { recipes: [] } } });
  assert.equal(t.DEMO, false);
  assert.equal(ctx.window.fetch.name, 'fetch', 'fetch 没被换掉');
  assert.deepEqual(inserted, [], '没有演示版说明条');
  await assert.rejects(t.api('POST', '/api/draw', {}), /出错/); // 假后台回 404：照常请求，照常报后台的错
  await t.libraryText();
  assert.deepEqual(calls, [{ url: '/api/draw', method: 'POST' }, { url: '/api/library', method: 'GET' }]);
  assert.equal(t.dataUrl('recipes/x.png'), '/data/recipes/x.png');
  assert.equal(t.thumbOf('/data/recipes/x.png'), '/thumb/recipes/x.png');
});

test('占位图：合法的 PNG，尺寸对，带占位图标记', () => {
  const b = placeholderPng(320, 200, ['momo portrait', 'demo placeholder']);
  assert.equal(b.readUInt32BE(0), 0x89504e47);
  assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [320, 200]);
  assert.ok(isPlaceholderPng(b));
  assert.ok(!isPlaceholderPng(fs.readFileSync(path.join(ROOT, 'app', 'public', 'icon.png'))));
});

test('构建：网站放在子路径下能打开，页面引用的文件、读的接口、图片都在', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-site-test-'));
  const base = '/artloom-style-recipes/pr-preview/pr-1/';
  let server;
  try {
    await buildSite(out, { log: () => {}, images: {}, shots: {} });
    server = await serveSite(out, { base });
    const url = `http://127.0.0.1:${server.address().port}${base}`;
    const get = async p => { const r = await fetch(url + p); assert.equal(r.status, 200, `${p} 打不开`); return r; };

    // 介绍页：截图位置都换成了图，进演示版的入口是相对的
    const intro = await (await get('')).text();
    assert.doesNotMatch(intro, /\{\{shot:/);
    assert.match(intro, /href="app\/"/);
    for (const [, src] of intro.matchAll(/<img src="([^"]+)"/g)) if (!/^https?:/.test(src)) await get(src);

    // 演示版：和 app/public 同一套页面，只多了 data-demo
    const html = await (await get('app/')).text();
    assert.match(html, /<html lang="zh-CN" data-demo>/);
    const src = fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8');
    assert.equal(html.replace(' data-demo', '').replace('ArtLoom 演示版', 'ArtLoom'), src, '演示版的 index.html 只改了 data-demo 和标题');
    assert.doesNotMatch(html, /(src|href)="\//, '页面里没有从根开始的地址');
    for (const f of PAGE_SCRIPTS()) assert.equal(await (await get('app/' + f)).text(), fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8'), `${f} 原样拷过去`);
    await get('app/style.css');

    // 读的接口：列在 index.json 的都在；数据是演示数据，没有本机路径
    const saved = await (await get('app/demo/api/index.json')).json();
    assert.ok(saved.includes('/api/library') && saved.includes('/api/workflows'));
    for (const p of saved) await get('app/demo/api/' + p.replace(/^\/api\//, '') + '.json');
    const lib = await (await get('app/demo/api/library.json')).json();
    assert.equal(lib.dataDir, '');
    assert.equal(lib.pixelTool.found, false);
    assert.deepEqual(lib.characters.map(c => c.id).sort(), ['Cirra', 'Momo']);
    const demoRecipes = fs.readdirSync(path.join(ROOT, 'site', 'demo-data', 'recipes')).sort();
    assert.deepEqual(lib.recipes.map(r => r.id).sort(), demoRecipes);
    assert.ok(lib.recipes.every(r => (r.runs || []).length), '每个演示配方都有出图记录');
    assert.ok(lib.favorites.length >= 1, '有收藏');
    assert.match(intro, /class="demo-bar"/, '介绍页最上面有演示说明条');

    // 能放图的地方都有图：每个角色、每个风格（含内置风格）都有参考图，每个造型都有全身三视图，
    // 每个配方的每一版都有出图，每个模型档案都有记成它的出图
    for (const c of lib.characters) {
      assert.ok((c.refs || []).length, `角色 ${c.id} 有参考图`);
      for (const l of c.looks || []) assert.ok(c.refs.some(f => f.look === l.id), `角色 ${c.id} 的造型 ${l.id} 有图`);
    }
    for (const s of lib.styles) assert.ok((s.refs || []).length, `风格 ${s.id} 有参考图`);
    for (const r of lib.recipes) for (const v of r.versions || []) assert.ok(r.runs.some(x => x.version === v.id), `配方 ${r.id} 的 ${v.id} 有出图`);
    assert.ok(lib.recipes.some(r => r.kind === 'convert'), '有转换配方');
    const norm = t => String(t || '').toLowerCase().replace(/\s+/g, '');
    const usedModels = lib.recipes.flatMap(r => r.runs.map(x => norm(x.model || r.versions.find(v => v.id === x.version)?.settings?.['模型'])));
    for (const m of lib.models) assert.ok([m.id, m.name, ...(m.aliases || [])].some(n => usedModels.includes(norm(n))), `模型 ${m.name} 有出图`);

    // 图片：出图记录、参考图、收藏用到的都在，而且都是占位图
    const imgs = new Set();
    for (const c of lib.characters) for (const x of c.refs) imgs.add(`${c._dir}/${x.file}`);
    for (const s of lib.styles) for (const x of s.refs) imgs.add(`${s._dir}/${x.file}`);
    for (const r of lib.recipes) for (const x of Object.values(r.sources || {})) imgs.add(`${r._dir}/${x.file}`);
    for (const r of lib.recipes) for (const x of r.runs) imgs.add(`${r._dir}/${x.file}`);
    for (const c of lib.characters) for (const x of c.refs || []) imgs.add(`${c._dir}/${x.file}`);
    for (const f of lib.favorites) imgs.add(f.path);
    assert.ok(imgs.size >= 50, `图片位置 ${imgs.size} 个`);
    for (const rel of imgs) {
      const r = await get('app/demo/data/' + rel.split('/').map(encodeURIComponent).join('/'));
      assert.ok(isPlaceholderPng(Buffer.from(await r.arrayBuffer())), `${rel} 是占位图`);
    }
  } finally {
    server?.close();
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('演示数据：引用到的图片路径都能算出来（换真图时按这些路径写 site/demo-images.json）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-demo-data-'));
  try {
    assembleDemoData(tmp);
    const rels = referencedImages(tmp).map(x => x.rel);
    assert.ok(rels.includes('recipes/momo__watercolor-storybook__jimeng/outputs/v2/v2-2.png'));
    assert.ok(rels.includes('characters/Momo/refs/momo_portrait-front.png'));
    assert.ok(rels.every(r => !r.startsWith('/') && !r.includes('..')));
    // demo-images.json 里写的路径都得是演示数据真用到的（写错了就白下载）
    const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'site', 'demo-images.json'), 'utf8'));
    for (const k of Object.keys(map.images || {})) assert.ok(rels.includes(k), `site/demo-images.json 里的 ${k} 演示数据没用到`);
    for (const v of [...Object.values(map.images || {}), ...Object.values(map.screenshots || {})]) assert.match(v, /^https:\/\//);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
