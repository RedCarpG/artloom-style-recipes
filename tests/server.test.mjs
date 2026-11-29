// 配方簿后端的冒烟测试：npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, snapshot, REAL_DATA_DIRS, RECIPE, PAGE_SCRIPTS, ROOT } from './helpers.mjs';

let srv;
const realBefore = REAL_DATA_DIRS.map(snapshot);
const readRecipe = () => JSON.parse(fs.readFileSync(path.join(srv.data, 'recipes', RECIPE, 'recipe.json'), 'utf8'));

before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

test('首页和静态文件能打开', async () => {
  for (const [url, type] of [['/', 'text/html'], ['/app.js', 'javascript'], ['/chat.js', 'javascript'], ['/style.css', 'text/css'], ['/icon.svg', 'image/svg'], ['/icon.png', 'image/png'], ['/icon.ico', 'image/x-icon']]) {
    const r = await srv.api('GET', url);
    assert.equal(r.status, 200, url);
    assert.match(r.res.headers.get('content-type') || '', new RegExp(type), url);
    assert.ok(r.text.length > 100, url + ' 不该是空的');
  }
  const home = await srv.api('GET', '/');
  assert.match(home.text, /<script[^>]+app\.js/);
  // 页面脚本拆成了好几个文件：每个都要能打开、是 JavaScript、浏览器每次问一下变没变（no-cache + ETag）
  for (const f of PAGE_SCRIPTS()) {
    const r = await srv.api('GET', '/' + f);
    assert.equal(r.status, 200, f);
    assert.match(r.res.headers.get('content-type') || '', /javascript/, f);
    assert.equal(r.res.headers.get('cache-control'), 'no-cache', f);
    assert.ok(r.res.headers.get('etag'), f);
  }
});

test('app/public 下的 .js 都在 index.html 里加载，app.js 和 chat.js 排最后', () => {
  const scripts = PAGE_SCRIPTS();
  const files = fs.readdirSync(path.join(ROOT, 'app', 'public')).filter(f => f.endsWith('.js'));
  assert.deepEqual([...scripts].sort(), files.sort(), '有页面脚本没加载，或者加载了不存在的文件');
  assert.deepEqual(scripts.slice(-2), ['app.js', 'chat.js'], 'app.js 里加载时就跑的语句要用到前面所有文件');
});

test('/api/library 列出角色、风格、配方、模型，结构对', async () => {
  const { status, json: lib } = await srv.api('GET', '/api/library');
  assert.equal(status, 200);
  assert.equal(path.resolve(lib.dataDir), path.resolve(srv.data), '用的是临时数据目录');
  for (const k of ['characters', 'styles', 'recipes', 'models', 'views', 'favorites']) assert.ok(Array.isArray(lib[k]), k + ' 是数组');
  assert.equal(typeof lib.operations, 'object');
  // 模型分本地 / 在线两大类：每个模型带 _kind，出图工具清单里即梦是在线的之一，ComfyUI 是本地
  for (const m of lib.models) assert.ok(['local', 'online'].includes(m._kind), m.id + ' 有 _kind');
  assert.equal(lib.models.find(m => m.id === 'seedream-5.5')?._kind, 'online');
  assert.equal(lib.tools.find(t => t.id === 'comfyui')?.kind, 'local');
  assert.ok(lib.tools.filter(t => t.kind === 'online').length >= 2, '在线工具不只即梦');
  assert.equal(lib.kinds.local.name, '本地模型');

  const c = lib.characters.find(x => x.id === 'Cirra');
  assert.ok(c, '有角色 Cirra');
  assert.equal(typeof c.name, 'string');
  assert.ok(Array.isArray(c.refs) && c.refs.length > 0);
  for (const r of c.refs) assert.equal(typeof r.file, 'string');

  const s = lib.styles.find(x => x.id === 'painterly-splash');
  assert.ok(s, '有风格 painterly-splash');
  assert.ok(Array.isArray(s.refs) && s.refs.length > 0);

  const r = lib.recipes.find(x => x.id === RECIPE);
  assert.ok(r, '有配方');
  assert.equal(r.character, 'Cirra');
  assert.equal(r.style, 'painterly-splash');
  assert.ok(r.versions.length >= 1);
  for (const v of r.versions) { assert.equal(typeof v.id, 'string'); assert.equal(typeof v.prompt, 'string'); }
  assert.ok(r.runs.length >= 1);
  for (const x of r.runs) { assert.equal(typeof x.id, 'string'); assert.ok(r.versions.some(v => v.id === x.version), x.id + ' 的版本存在'); }

  const m = lib.models.find(x => x.id === 'seedream-5.5');
  assert.ok(m, '有模型档案 seedream-5.5');
  assert.equal(typeof m.name, 'string');
});

test('读一个配方的 JSON 和它的出图、参考图', async () => {
  const r = await srv.api('GET', `/data/recipes/${RECIPE}/recipe.json`);
  assert.equal(r.status, 200);
  assert.equal(r.json.id, RECIPE);
  const run = r.json.runs[0];
  const img = await srv.api('GET', `/data/recipes/${RECIPE}/${run.file}`);
  assert.equal(img.status, 200);
  assert.match(img.res.headers.get('content-type') || '', /image\/png/);
  for (const u of r.json.versions[0].uploads) {
    const ref = await srv.api('GET', '/data/' + u.file.split('/').map(encodeURIComponent).join('/'));
    assert.equal(ref.status, 200, u.file);
  }
});

test('不存在的接口和越界路径不会崩', async () => {
  assert.equal((await srv.api('GET', '/data/%2e%2e/%2e%2e/package.json')).status >= 400, true);
  assert.equal((await srv.api('POST', '/api/does-not-exist', {})).status, 404);
  assert.equal((await srv.api('PATCH', `/api/recipes/${RECIPE}/runs/no-such-run`, { score: 5 })).status, 404);
});

test('写操作没有本应用的 Origin 会被拒（403）', async () => {
  const run = readRecipe().runs[0];
  const res = await fetch(`${srv.base}/api/recipes/${RECIPE}/runs/${run.id}`, { method: 'PATCH', body: JSON.stringify({ score: 1 }) });
  assert.equal(res.status, 403);
  assert.equal(readRecipe().runs[0].score, run.score, '分数没变');
});

test('打分和写评价写进临时目录', async () => {
  const run = readRecipe().runs[1];
  const r = await srv.api('PATCH', `/api/recipes/${RECIPE}/runs/${run.id}`, { score: 7, notes: '测试写的评价' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.score, 7);
  const saved = readRecipe().runs.find(x => x.id === run.id);
  assert.equal(saved.score, 7);
  assert.equal(saved.notes, '测试写的评价');
});

test('存一张新出图', async () => {
  const png = fs.readFileSync(path.join(srv.data, 'styles', 'painterly-splash', 'refs', '03-female-portrait-purple.png'));
  const version = readRecipe().versions[0].id;
  const r = await srv.api('POST', `/api/recipes/${RECIPE}/runs`, { version, score: 6, notes: '', filename: 'new.png', dataBase64: png.toString('base64') });
  assert.equal(r.status, 200, r.text);
  const run = r.json.run ?? r.json;
  assert.ok(run.file, '回了出图记录');
  assert.ok(fs.existsSync(path.join(srv.data, 'recipes', RECIPE, run.file)), '图存进了临时目录');
  const again = await srv.api('POST', `/api/recipes/${RECIPE}/runs`, { version, filename: 'other-name.png', dataBase64: png.toString('base64') });
  assert.equal(again.json.duplicate, true, '同样内容不存第二份');
  const bad = await srv.api('POST', `/api/recipes/${RECIPE}/runs`, { version: 'no-such-version', filename: 'x.png', dataBase64: '' });
  assert.equal(bad.status, 400);
});

test('上传角色参考图时能一起选图类', async () => {
  const png = fs.readFileSync(path.join(srv.data, 'styles', 'painterly-splash', 'refs', '03-female-portrait-purple.png'));
  const data = Buffer.concat([png, Buffer.from('view-test')]).toString('base64'); // 内容和已有的图不一样，免得被当成重复
  const r = await srv.api('POST', '/api/characters/Cirra/refs', { filename: 'sheet.png', note: '三视图', view: 'body-turnaround', dataBase64: data });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.view, 'body-turnaround');
  const card = JSON.parse(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'));
  assert.equal(card.refs.find(x => x.file === r.json.file)?.view, 'body-turnaround', '图类写进了角色卡');
  const bad = await srv.api('POST', '/api/characters/Cirra/refs', { filename: 'x.png', view: 'no-such-view', dataBase64: Buffer.concat([png, Buffer.from('bad')]).toString('base64') });
  assert.equal(bad.status, 400, '没有的图类报错');
  assert.ok(!fs.existsSync(path.join(srv.data, 'characters', 'Cirra', 'refs', 'x.png')), '报错时不留下图片');
});

test('删出图是软删除：图移到 outputs/_deleted/，能撤销', async () => {
  const dir = path.join(srv.data, 'recipes', RECIPE);
  const run = readRecipe().runs[2];
  const file = path.join(dir, run.file);
  assert.ok(fs.existsSync(file));
  const r = await srv.api('DELETE', `/api/recipes/${RECIPE}/runs/${run.id}`);
  assert.equal(r.status, 200, r.text);
  assert.ok(!fs.existsSync(file), '原位置没了');
  assert.ok(fs.existsSync(path.join(dir, 'outputs', '_deleted', path.basename(run.file))), '在 _deleted 里');
  assert.ok(!readRecipe().runs.some(x => x.id === run.id), '记录删了');

  const u = await srv.api('POST', '/api/undo', { token: r.json.undo });
  assert.equal(u.status, 200, u.text);
  assert.ok(fs.existsSync(file), '撤销后图回来了');
  assert.ok(readRecipe().runs.some(x => x.id === run.id), '撤销后记录回来了');
});

test('本机才有的功能在缺环境时报清楚的错，不崩', async () => {
  // ComfyUI 没开：status 为 null，不报错
  const c = await srv.api('GET', '/api/comfy/status');
  assert.equal(c.status, 200);
  assert.ok('status' in c.json);
  if (process.platform !== 'win32') {
    const w = await srv.api('GET', '/api/wallpaper');
    assert.equal(w.status, 400);
    assert.match(w.json.error, /Windows/);
  }
  // 服务还活着
  assert.equal((await srv.api('GET', '/api/library')).status, 200);
});

// 读配方簿时只整理动过的配方文件夹（打一个分不用全部再看一遍）：打完分再往出图文件夹里放图，照样记成新出图
test('打完分往出图文件夹放图：读配方簿时照样记成这一版的新出图', async () => {
  const r0 = readRecipe(), x = r0.runs[0], ver = r0.versions.at(-1).id;
  assert.equal((await srv.api('PATCH', `/api/recipes/${RECIPE}/runs/${x.id}`, { score: 7 })).status, 200);
  await srv.api('GET', '/api/library');
  const png = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'), Buffer.from('scoped-tidy-' + Date.now())]);
  const dir = path.join(srv.data, 'recipes', RECIPE, 'outputs', ver);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'dropped-after-score.png'), png);
  let run = null;
  for (let i = 0; i < 40 && !run; i++) { // 等文件变动传到服务器
    const lib = JSON.parse((await srv.api('GET', '/api/library')).text);
    run = lib.recipes.find(y => y.id === RECIPE).runs.find(y => y.file === `outputs/${ver}/dropped-after-score.png`);
    if (!run) await new Promise(res => setTimeout(res, 100));
  }
  assert.ok(run, '放进去的图记成了出图');
  assert.equal(run.version, ver);
  assert.equal(readRecipe().runs.find(y => y.id === x.id).score, 7, '打的分还在');
});

test('没碰用户真实的数据文件夹', { skip: REAL_DATA_DIRS.length ? false : '这台电脑没有真实的数据文件夹（没设 dataDir）' }, () => {
  assert.deepEqual(REAL_DATA_DIRS.map(snapshot), realBefore);
});
