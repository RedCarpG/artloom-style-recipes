// 生成 3D 模型（tools/draw.mjs 的 --kind 3d、POST /api/draw 的 kind: '3d'、创作页、作品页的预览和导入）：先报价不发请求；同意才交单，一单只交一次；
// 断了只取回；成品和预览图进作品。接口用本机假服务器（照 Tripo 的说法），不连外网、不花钱
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { startServer, ROOT, FIXTURE, waitFor, tray } from './helpers.mjs';
import { makeGlb } from './glb.mjs';
import { createTask, importPath, sniffModel } from '../app/draft-tasks.mjs';
import { deleteDrafts, draftFile, listDrafts, savePoster } from '../app/drafts.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'model3d-draw-test-'));
const settings = path.join(tmp, 'settings.json'), quick = path.join(tmp, 'quick'), pending = path.join(quick, 'pending');
const KEY = 'test-key-0123456789', REL = 'characters/Cirra/refs/cirra_shared_portrait-front.png', ID = 'fake3d:m1', GLB = makeGlb();
const PNG = fs.readFileSync(path.join(FIXTURE, REL));
let posts, uploads, how, fake, srv, seq = 0;
beforeEach(() => { posts = []; uploads = 0; how = {}; });
before(async () => {
  fs.writeFileSync(settings, JSON.stringify({ models: ['fake3d'], providerKeys: { fake3d: KEY } }));
  fake = http.createServer((req, res) => {
    const parts = [];
    req.on('data', d => parts.push(d)).on('end', () => {
      const at = `http://127.0.0.1:${fake.address().port}`, out = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.url === '/v3/files') { uploads++; return how.noUpload ? out(400, { code: 1, message: 'bad image' }) : out(200, { code: 0, data: { file_token: 'tok' + uploads } }); }
      if (req.method === 'POST') { posts.push({ url: req.url, ...JSON.parse(Buffer.concat(parts)) }); if (how.cut) return req.socket.destroy(); return how.poor ? out(200, { code: 2010, message: `no credit ${KEY}` }) : out(200, { code: 0, data: { task_id: 't' + ++seq } }); }
      if (req.url === '/m.glb') { res.writeHead(200); return res.end(how.html ? '<html>这不是模型，请先登录</html>' : GLB); }
      if (req.url === '/m.png') { res.writeHead(how.noPoster ? 404 : 200); return res.end(PNG); }
      if (how.gone) return out(404, { message: 'gone' });
      if (how.failed) return out(200, { code: 0, data: { status: 'failed', error_message: 'too dark' } });
      out(200, { code: 0, data: { status: 'success', progress: 100, cost_amount: '0.40', currency: 'USD', output: { model_url: at + '/m.glb', rendered_image_url: at + '/m.png' } } });
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '', RECIPE_API_POLL_MS: '30', RECIPE_DRAW_RETRY_MS: '100' });
  fs.mkdirSync(path.join(srv.data, 'providers'), { recursive: true });
  fs.writeFileSync(path.join(srv.data, 'providers', 'fake3d.json'), JSON.stringify({ name: '假 3D', baseUrl: `http://127.0.0.1:${fake.address().port}/v3`, keyEnv: 'FAKE3D_KEY', modelProtocol: 'tripo-v3', note: '测试用',
    models3d: [{ id: 'm1', name: 'M1', text: true, maxRefs: 4, views: 'named', textures: { none: { texture: false }, standard: { texture: true } }, faces: { min: 1000, max: 50000 }, price: { unit: 'model', byTexture: { none: 0.3, standard: 0.4 }, currency: 'USD', checked: '2026-12-30' } },
      ...[['h1', 'hd', 'detailed'], ['h2', 'hd', 'detailed'], ['s1', 'smart_mesh', 'standard']].map(([id, family, top]) => ({ id, name: id.toUpperCase(), family, text: true, maxRefs: 4, views: 'named', textures: { standard: { texture: true }, [top]: { texture: true } }, faces: { min: 1000, max: family === 'hd' ? 2000000 : 20000 } }))] }));
});
after(async () => { await srv?.stop(); fake?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const start = async b => { const r = await srv.api('POST', '/api/draw', b); assert.equal(r.status, 200, r.text); return r.json.job; };
const waitJob = id => waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + id)).json, { until: j => j.state !== 'running', what: '3D 任务', detail: srv.log });
const draw = async b => waitJob(await start(b));
const cli = (...a) => new Promise(ok => {
  const c = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...a, '--json', '--from', 'test'], { env: { ...process.env, RECIPE_DATA: srv.data, RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '', RECIPE_API_POLL_MS: '20' } });
  let out = '', err = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
  c.on('close', code => ok({ code, err, out, json: JSON.parse(out.trim().split('\n').pop()) }));
});
const REF = () => path.join(srv.data, REL), BASE = ['--kind', '3d', '--model', ID];
const quote = async (...x) => { const q = await cli(...BASE, '--ref', REF(), ...x); assert.equal(q.code, 10, q.out + q.err); return q.json.resume; };

test('后台：先报价不发请求；同意后交一次单；模型和预览图进作品，预览图不单独算一张', async () => {
  const m = (await srv.api('GET', '/api/draw/3d-models')).json.find(x => x.id === ID);
  assert.deepEqual([m.media, m.caps.defaultTexture, m.caps.views, m.caps.faces.max], ['3d', 'standard', 'named', 50000]);
  assert.ok(!(await srv.api('GET', '/api/draw/models')).json.some(x => x.id === ID), '不混进出图模型');
  const req = { kind: '3d', model: ID, texture: 'standard', faces: 5000, refs: [REL], views: ['front'], origin: { kind: 'create', character: 'Cirra' } };
  assert.match((await srv.api('POST', '/api/draw', req)).text, /先报价/);
  assert.match((await srv.api('POST', '/api/draw', { ...req, refs: [], quote: true })).text, /图片或文字/);
  assert.equal((await srv.api('POST', '/api/draw', { ...req, refs: ['../x.png'], quote: true })).status, 400);
  const q = await draw({ ...req, quote: true });
  assert.equal(q.state, 'quote', JSON.stringify(q));
  assert.deepEqual([q.result.quote.kind, q.result.quote.total, posts.length, uploads], ['3d', 0.4, 0, 0]);
  const resume = q.result.resume;
  assert.match((await srv.api('POST', '/api/draw', { resume })).text, /同意/);
  const d = await draw({ resume, approve: true });
  assert.equal(d.state, 'done', JSON.stringify(d));
  const file = d.result.files[0];
  assert.match(file, /\.glb$/);
  assert.deepEqual([posts.length, uploads, posts[0].input, posts[0].face_limit], [1, 1, 'tok1', 5000]);
  assert.deepEqual(fs.readFileSync(path.join(srv.data, file)), GLB);
  const meta = JSON.parse(fs.readFileSync(path.join(srv.data, file.replace(/\.glb$/, '.json')), 'utf8'));
  assert.deepEqual([meta.kind, meta.model, meta.texture, meta.faces, meta.api.cost.amount, meta.characters], ['3d', ID, 'standard', 5000, 0.4, ['Cirra']]);
  assert.ok(!JSON.stringify(meta).includes(KEY) && !fs.readFileSync(path.join(srv.data, 'drafts', 'log.jsonl'), 'utf8').includes(KEY));
  const items = (await srv.api('GET', '/api/drafts')).json.groups.flatMap(g => g.items).filter(it => it.file.startsWith(file.replace(/\.glb$/, '')));
  assert.deepEqual(items.map(it => [it.type, it.poster, it.texture, it.faces]), [['3d', file.replace(/\.glb$/, '.poster.png'), 'standard', 5000]]);
  const raw = await fetch(`${srv.base}/data/${file}`);
  assert.equal(raw.headers.get('content-type'), 'model/gltf-binary');
  assert.equal((await draw({ resume, approve: true })).state, 'failed');
  assert.equal(posts.length, 1, '没再交一次');
  assert.deepEqual(fs.readdirSync(pending).filter(f => f.startsWith(resume)), []);
});

test('命令行：没同意不交；几张图写明哪一面；写错的先说；只写文字也行', async () => {
  const id = await quote();
  assert.match((await cli('--resume', id)).json.error, /--approve/);
  assert.match((await cli(...BASE)).json.error, /提示词/);
  assert.match((await cli('木屋', ...BASE, '--ratio', '1:1')).json.error, /--ratio 不能用在 3D/);
  assert.match((await cli('木屋', '--model', ID, '--ratio', '1:1')).json.error, /--kind 3d/);
  assert.match((await cli('木屋', ...BASE, '--faces', '10')).json.error, /1000～50000/);
  assert.match((await cli('木屋', ...BASE, '--texture', 'extreme')).json.error, /能选：none/);
  assert.match((await cli('木屋', '--model', ID, '--ratio', '1:1', '--faces', '5000')).json.error, /--kind 3d/);
  assert.match((await cli(...BASE, '--ref', REF(), '--ref', REF(), '--views', 'left,back')).json.error, /正面/);
  assert.equal(posts.length, 0);
  let r = await cli(...BASE, '--ref', REF(), '--ref', REF(), '--views', '正面,back');
  r = await cli('--resume', r.json.resume, '--approve');
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(posts[0].inputs, [{ front: 'tok1' }, { back: 'tok2' }]);
  r = await cli('木屋', ...BASE);
  assert.equal((await cli('--resume', r.json.resume, '--approve')).code, 0);
  assert.deepEqual([posts[1].url, posts[1].prompt], ['/v3/generation/text-to-model', '木屋']);
});

test('没交成的说未计费；交到一半断了说不确定、不再自动交；两个进程同时来只交一次', async () => {
  for (const h of [{ noUpload: true }, { poor: true }]) {
    const id = await quote(); how = h;
    const r = await cli('--resume', id, '--approve');
    assert.match(r.json.error, /不计费/); assert.ok(!(r.out + r.err).includes(KEY)); how = {};
  }
  posts = [];
  let id = await quote(); how = { cut: true };
  assert.match((await cli('--resume', id, '--approve')).json.error, /不确定是否已提交/);
  how = {};
  assert.match((await cli('--resume', id, '--approve')).json.error, /不确定是否已提交/);
  assert.equal(posts.length, 1);
  posts = []; id = await quote();
  const rs = await Promise.all([1, 2].map(() => cli('--resume', id, '--approve')));
  assert.deepEqual([posts.length, rs.filter(r => r.json.ok).length], [1, 1], rs.map(r => r.out).join('\n'));
});

test('没取回的能再取，不再交单；下到的不是模型不进作品；没有预览图不影响；做失败了说原因', async () => {
  let id = await quote(); how = { gone: true };
  let r = await cli('--resume', id, '--approve');
  assert.deepEqual([r.json.unfinished, r.json.resume], [true, id]);
  how = { html: true }; r = await cli('--resume', id, '--approve');
  assert.match(r.json.error, /不是 3D 模型/); assert.equal(r.json.unfinished, true);
  how = { noPoster: true }; r = await cli('--resume', id, '--approve');
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(posts.length, 1);
  const stem = r.json.files[0].replace(/\.glb$/, '');
  assert.deepEqual(fs.readdirSync(path.dirname(stem)).filter(f => f.startsWith(path.basename(stem))).sort(), ['.glb', '.json'].map(x => path.basename(stem) + x));
  id = await quote(); how = { failed: true };
  r = await cli('--resume', id, '--approve');
  assert.match(r.json.error, /too dark/); assert.ok(!r.json.unfinished);
});

test('导入：认 glb、vrm、fbx、obj、stl；网站任务能是 3D；预览图跟着删；3D 进不了配方和角色', async () => {
  const data = path.join(tmp, 'imp'); fs.cpSync(FIXTURE, data, { recursive: true });
  const put = (name, buf) => { const f = path.join(tmp, name); fs.writeFileSync(f, buf); return f; };
  const stl = Buffer.alloc(84 + 50); stl.writeUInt32LE(1, 80);
  for (const [name, buf, want] of [['a.glb', GLB, '.glb'], ['a.vrm', GLB, '.vrm'], ['a.bin', Buffer.from('Kaydara FBX Binary  \0xxxx'), '.fbx'], ['a.obj', Buffer.from('# cube\nv 1.0 2.0 3.0\n'), '.obj'], ['a.stl', stl, '.stl'],
    ['b.stl', Buffer.from('solid x\n facet normal 0 0 1\n'), '.stl'], ['a.txt', Buffer.from('v 1.0 2.0 3.0 hello'), null], ['c.obj', Buffer.from('<html>not a model</html>'), null]]) assert.equal(sniffModel(put(name, buf), name), want, name);
  const t = createTask(data, { site: { name: 'Some3D' }, kind: '3d', prompt: '木屋' });
  const a = await importPath(data, put('house.glb', GLB), { task: t.id });
  assert.equal(a.type, '3d');
  assert.equal(draftFile(data, a.file), null);
  assert.throws(() => savePoster(data, a.file, Buffer.from('not a png at all')), /PNG/);
  const { poster } = savePoster(data, a.file, PNG);
  const list = () => listDrafts(data).groups.flatMap(g => g.items);
  assert.deepEqual(list().map(it => [it.type, it.poster]), [['3d', poster]]);
  const moved = deleteDrafts(data, [a.file]);
  assert.equal(moved.length, 3, '模型、说明、预览图一起挪');
  assert.ok(!fs.existsSync(path.join(data, poster)) && !list().length);
  await importPath(data, put('x.poster.png', PNG));
  assert.equal(list().length, 1, '名字碰巧像预览图的图片照样列');
});

test('页面：同一家有 HD Model 和 Smart Mesh 时能切换，记得上次选的版本，贴图和面数跟着收到范围里；没有的不显示', { skip }, async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage({ viewport: { width: 390, height: 800 }, reducedMotion: 'reduce' }), errors = [];
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base);
    await p.click('[data-createkind="3d"]');
    const pick = async (sec, v) => { await p.click(`[data-createsum] [data-pane=${sec}]`); await p.click(`[data-createpop] [data-opt="${v}"]`); };
    const now = () => p.evaluate(() => [createUi.use, createBar().texture, createBar().faces]);
    await p.waitForSelector('[data-createsum] [data-pane=tex]');
    assert.equal(await p.locator('[data-pane=mesh]').count(), 0, 'M1 没写是哪种，不显示');
    await pick('use', 'fake3d:h2');
    assert.match(await p.textContent('[data-createsum] [data-pane=mesh]'), /HD Model/);
    await p.evaluate(() => { Object.assign(createBar(), { texture: 'detailed', faces: 1000000 }); createPaintGo(); });
    await pick('mesh', 'smart_mesh');
    assert.deepEqual(await now(), ['fake3d:s1', 'standard', 0]);
    assert.match(await p.textContent('[data-createsum] [data-pane=mesh]'), /Smart Mesh/);
    await pick('mesh', 'hd');
    assert.equal((await now())[0], 'fake3d:h2', '回到上次选的 H2，不是排第一的 H1');
    await p.fill('[data-createtext]', '一把椅子');
    await pick('mesh', 'smart_mesh');
    assert.equal(await p.evaluate(() => createItem().req.model), 'fake3d:s1');
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
test('页面：选图、哪一面、报价、确认、预览；导入的打开预览后有缩略图；作品能送去生成', { skip }, async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    // CI 没有显卡，3D 靠 CPU 画：窗口小一点、不自动旋转，等久一点
    const p = await b.newPage({ viewport: { width: 760, height: 560 }, reducedMotion: 'reduce' }), errors = [];
    p.setDefaultTimeout(60000);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base);
    await p.click('[data-createkind="3d"]');
    await p.click('.sum-all'); // 窄屏：设置收在底部面板里
    await p.waitForSelector('[data-dbtexture]', { state: 'attached' });
    assert.ok(await p.isDisabled('[data-creatego]'));
    await p.click('[data-reflib]');
    await p.selectOption('select[name=from]', 'Cirra');
    await p.click('.pick-lib [data-pick]');
    await p.click('dialog[open] button.primary');
    await p.waitForSelector('[data-refdrop]');
    await p.locator('[data-reflib]').click();
    await p.selectOption('select[name=from]', 'Cirra');
    await p.locator('.pick-lib [data-pick]').nth(1).click();
    await p.click('dialog[open] button.primary');
    await p.waitForSelector('[data-view3]');
    assert.deepEqual(await p.$$eval('[data-view3]', l => l.map(x => x.value)), ['front', 'left']);
    await p.locator('[data-view3]').nth(1).selectOption('front');
    assert.ok(await p.isDisabled('[data-creatego]'), '两张都写正面不能报价');
    await p.locator('[data-view3]').nth(1).selectOption('back');
    await p.click('#create-pane [data-paneclose]');
    await p.click('[data-creatego]');
    await tray(p);
    await p.waitForSelector('[data-ci=approve]');
    assert.match(await p.textContent('[data-ci=approve]'), /生成 3D 模型（约 \$0\.4）/);
    assert.equal(posts.length, 0);
    await p.click('[data-ci=approve]');
    await p.click('[data-ci3d]');
    await p.waitForSelector('[data-view3d=on] model-viewer');
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].inputs.map(x => Object.keys(x)[0]), ['front', 'back']);
    const dl = p.waitForEvent('download');
    await p.click('[data-dl3d]');
    assert.match((await dl).suggestedFilename(), /\.glb$/);
    await p.click('dialog[open] [data-close]');
    await p.waitForSelector('dialog model-viewer', { state: 'detached' }); // 关掉就停
    await p.waitForSelector('.stage-3d'); // 主画面上那个还在
    // 导入的没有预览图：打开一次就有了
    const other = makeGlb([0.8, 0.4, 0.3]);
    const imp = await (await fetch(`${srv.base}/api/drafts/import?name=${encodeURIComponent('box one.glb')}`, { method: 'POST', headers: { Origin: srv.base }, body: other })).json();
    await p.goto(srv.base + '/#/drafts');
    const cell = `[data-draft="${imp.file}"]`;
    await p.waitForSelector(cell + ' .draft-3d svg');
    await p.click(cell + ' .draft-3d');
    await p.waitForSelector('[data-poster=new]').catch(async e => { throw new Error('没有截下预览图：' + await p.evaluate(() => document.querySelector('[data-view3d]')?.outerHTML.slice(0, 400) || '没有预览框') + '\n' + e.message); });
    await p.click('dialog[open] [data-close]');
    await p.waitForSelector(cell + ' .draft-3d img');
    assert.ok(fs.existsSync(path.join(srv.data, imp.file.replace(/\.glb$/, '.poster.png'))));
    // 作品里的图「生成 3D 模型…」：带着图去创作页
    await p.evaluate(f => createFrom('3d', f), REL);
    await p.waitForSelector('[data-dbtexture]', { state: 'attached' });
    assert.equal(await p.getAttribute('[data-refdrop]', 'data-refdrop'), REL);
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
