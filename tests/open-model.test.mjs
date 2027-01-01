// 用外部软件打开 3D 模型：只传编号；只开作品、角色里的 .glb / .vrm；路径是单独一个参数；原文件不动。
// 查看软件用 node 充当：NODE_OPTIONS 让它一启动就把收到的参数写下来
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { ROOT, startServer, waitFor } from './helpers.mjs';
import { viewerArgs } from '../app/open-file.mjs';
import { makeGlb, makeVrm } from './glb.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
// 文件夹名带空格和中文，模型的路径也就带着
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-open3d-')), settings = path.join(tmp, 'settings.json'), out = path.join(tmp, 'got.jsonl'), spy = path.join(tmp, 'spy.cjs');
const app = path.join(tmp, process.platform === 'win32' ? 'my viewer.exe' : 'my viewer'), DIR = 'drafts/我的 项目/2027-01-01';
const OPEN = '/api/models3d/open', SET = '/api/model-viewer';
let srv, n = 0;
const at = rel => path.join(srv.data, ...rel.split('/'));
const put = (rel, buf) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), buf); };
const got = () => { try { return fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const next = async () => { n++; await waitFor(() => got().length >= n, { what: '查看软件启动' }); return got()[n - 1]; };
const works = async () => (await srv.api('GET', '/api/drafts')).json.groups.flatMap(g => g.items);
const idOf = async rel => (await works()).find(x => x.file === rel).openId;

before(async () => {
  try { fs.linkSync(process.execPath, app); } catch { fs.copyFileSync(process.execPath, app); }
  fs.writeFileSync(spy, `if (process.execPath.includes('my viewer')) { require('fs').appendFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(1)) + '\\n'); process.exit(0); }`);
  fs.writeFileSync(settings, JSON.stringify({ models: [] }));
  const disk = path.join(tmp, 'disk');
  for (const d of ['Blender Foundation/Blender 5.9', 'Blender Foundation/Blender 5.10', 'Steam/steamapps/common/Blender', 'Tools/blender-4.5']) { fs.mkdirSync(path.join(disk, d), { recursive: true }); fs.writeFileSync(path.join(disk, d, 'blender.exe'), ''); }
  srv = await startServer({ RECIPE_APP_ROOTS: disk, RECIPE_DEFAULT_APP: 'none', RECIPE_PICK_PROGRAM: app, RECIPE_SETTINGS: settings, NODE_OPTIONS: `--require ${JSON.stringify(spy)}` });
  put(`${DIR}/头 部 v1.glb`, makeGlb()); put(`${DIR}/body.VRM`, makeVrm()); put(`${DIR}/a.obj`, 'v 0 0 0\n');
  put(`${DIR}/fake.glb`, '<html>'); put('outside.glb', makeGlb());
  const card = at('characters/Cirra/character.json'), c = JSON.parse(fs.readFileSync(card, 'utf8'));
  put('characters/Cirra/models/head.glb', makeGlb());
  fs.writeFileSync(card, JSON.stringify({ ...c, models: [{ file: 'models/head.glb' }, { file: '../../outside.glb' }] }));
});
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('设置：只收存在的程序；打开请求里带的程序、路径不算数', async () => {
  assert.equal((await srv.api('GET', SET)).json.path, '');
  for (const p of ['blender', path.join(tmp, 'none.exe')]) assert.equal((await srv.api('POST', SET, { path: p })).status, 400);
  if (process.platform === 'win32') assert.equal((await srv.api('POST', SET, { path: spy })).status, 400);
  assert.equal((await srv.api('POST', SET, { path: app })).json.name, 'my viewer');
  const r = await srv.api('POST', OPEN, { id: await idOf(`${DIR}/头 部 v1.glb`), path: settings, file: settings, viewer: process.execPath });
  assert.deepEqual([r.status, r.json], [200, { viewer: 'my viewer' }]);
  assert.deepEqual(await next(), [fs.realpathSync(at(`${DIR}/头 部 v1.glb`))]);
});

test('作品和角色定稿都能开，原文件不动；不认识的编号说清楚', async () => {
  const rel = `${DIR}/body.VRM`, before = fs.readFileSync(at(rel)), mtime = fs.statSync(at(rel)).mtimeMs;
  assert.equal((await srv.api('POST', OPEN, { id: await idOf(rel) })).status, 200);
  assert.deepEqual(await next(), [fs.realpathSync(at(rel))]);
  assert.ok(fs.readFileSync(at(rel)).equals(before) && fs.statSync(at(rel)).mtimeMs === mtime);
  const ms = (await srv.api('GET', '/api/library')).json.characters.find(c => c.id === 'Cirra').models;
  assert.equal((await srv.api('POST', OPEN, { id: ms[0]._openId })).status, 200);
  assert.deepEqual(await next(), [fs.realpathSync(at('characters/Cirra/models/head.glb'))]);
  assert.ok(!fs.readFileSync(at('characters/Cirra/character.json'), 'utf8').includes('_openId'));
  // 卡片里写着跑出去的路径、不是模型、别的格式、直接给路径：都不开
  assert.equal((await srv.api('POST', OPEN, { id: ms[1]._openId })).status, 400);
  assert.equal((await srv.api('POST', OPEN, { id: await idOf(`${DIR}/fake.glb`) })).status, 400);
  assert.equal(await idOf(`${DIR}/a.obj`), '');
  for (const id of ['', undefined, rel, at(rel), '0'.repeat(20)]) assert.equal((await srv.api('POST', OPEN, { id })).status, 404, String(id));
});

test('选的软件不见了、系统没有默认程序：不启动，返回原因让页面去选', async () => {
  const was = fs.readFileSync(settings, 'utf8'), id = await idOf(`${DIR}/body.VRM`), open = async () => (await srv.api('POST', OPEN, { id })).json;
  fs.writeFileSync(settings, JSON.stringify({ models: [], modelViewer: path.join(tmp, 'gone.exe') }));
  assert.match((await open()).choose, /已不存在/);
  fs.writeFileSync(settings, JSON.stringify({ models: [] }));
  assert.match((await open()).choose, /VRM 默认程序/);
  fs.writeFileSync(settings, was);
  assert.equal(got().length, n);
});

test('装在别的盘、Steam 里的也列出来，同名的分得清', async () => {
  const { found } = (await srv.api('GET', SET)).json;
  assert.deepEqual(found.map(x => x.name), ['Blender 5.10', 'Blender（Steam）', 'Blender 4.5']);
  assert.ok(found.every(x => fs.existsSync(x.path)));
});

test('系统默认程序的检查：有的认得，没有的说没有', { skip: process.platform === 'win32' ? false : '只有 Windows 有' }, async () => {
  // 不用 spawnSync：要好几秒，卡住期间后台关了空闲的连接这边不知道，下一个请求就报 ECONNRESET
  const ask = ext => new Promise(done => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'app', 'default-app.ps1'), '-Ext', ext], { encoding: 'utf8' }, (_e, stdout, stderr) => done({ stdout, stderr })));
  const a = await ask('.txt'), b = await ask('.artloom-none');
  assert.deepEqual([a.stdout.trim(), b.stdout.trim()], ['ok', 'none'], a.stderr + b.stderr);
});

test('链接到外面的文件不开', async t => {
  const rel = `${DIR}/link.glb`;
  try { fs.symlinkSync(at('outside.glb'), at(rel)); } catch { return t.skip('这台电脑不能建符号链接'); }
  const r = await srv.api('POST', OPEN, { id: await idOf(rel) });
  assert.equal(r.status, 400); assert.match(r.json.error, /不在作品或角色文件夹/);
});

test('别的网页、别的地址发来的不收', async () => {
  const id = await idOf(`${DIR}/头 部 v1.glb`), post = origin => fetch(srv.base + OPEN, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify({ id }) });
  for (const o of ['https://example.com', 'null', '']) assert.equal((await post(o)).status, 403, o);
  assert.equal((await fetch(`${srv.base}${OPEN}?id=${id}`)).status, 404);
});

test('Blender 用导入，路径仍是单独的参数', () => {
  assert.deepEqual(viewerArgs(path.join('x', 'f3d.exe'), 'a b.glb'), ['a b.glb']);
  const a = viewerArgs(path.join('x', 'blender.exe'), "a'b.glb");
  assert.deepEqual([a.at(-2), a.at(-1), a.slice(0, -1).join().includes("a'b")], ['--', "a'b.glb", false]);
});

test('页面：作品详情、角色页的「打开」；设置里能换', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const shot = (p, name) => process.env.SHOT && p.screenshot({ path: path.join(process.env.SHOT, name + '.png') });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(Number(process.env.PW_MS) || 30000);
    await page.goto(`${srv.base}/#/drafts`);
    // 提示只显示 2 秒，机器忙时会错过：把出现过的都记下来再查
    await page.evaluate(() => { const show = toast; window.toasts = []; toast = m => { window.toasts.push(m); show(m); }; });
    await page.locator(`[data-draft="${DIR}/头 部 v1.glb"] .draft-3d`).click();
    const btn = page.locator('.draft-info [data-open3d]');
    await btn.click();
    await page.waitForFunction(() => window.toasts.includes('已用my viewer打开'));
    assert.deepEqual(await next(), [fs.realpathSync(at(`${DIR}/头 部 v1.glb`))]);
    await shot(page, 'works');
    await page.setViewportSize({ width: 390, height: 844 }); await btn.scrollIntoViewIfNeeded(); await shot(page, 'works-m');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.draft-info [data-close]').click();
    await page.goto(`${srv.base}/#/character/Cirra`);
    await page.locator('#sec-models [data-open3d]').first().click();
    assert.deepEqual(await next(), [fs.realpathSync(at('characters/Cirra/models/head.glb'))]);
    await page.locator('#sec-models').scrollIntoViewIfNeeded(); await shot(page, 'char');
    await page.evaluate(() => settingsDialog());
    await page.locator('#set-viewer3d', { hasText: 'my viewer' }).waitFor();
    await page.locator('#set-viewer3d').scrollIntoViewIfNeeded(); await shot(page, 'setting');
    await page.locator('#set-viewer3d [data-editor]').click();
    await shot(page, 'pick');
    await page.locator('dialog[open] select[name=pick]').last().selectOption('');
    await page.locator('dialog[open] button[value=ok]').last().click();
    await page.locator('#set-viewer3d', { hasText: '系统默认' }).waitFor();
    await page.locator('#modal [data-close]').click();
    // 系统默认打不开：当场选，选好接着打开
    await page.locator('#sec-models [data-open3d]').first().click();
    const form = page.locator('dialog[open] form', { hasText: '没有可用的 GLB 默认程序' });
    await form.waitFor(); await shot(page, 'choose');
    await form.locator('select[name=pick]').selectOption('own');
    await form.locator('select[name=pick] option:checked', { hasText: 'my viewer' }).waitFor({ state: 'attached' });
    assert.equal(await form.locator('input[name=path]').isVisible(), false);
    await shot(page, 'choose-own');
    await form.locator('button[value=ok]').click();
    assert.deepEqual(await next(), [fs.realpathSync(at('characters/Cirra/models/head.glb'))]);
  } finally { await browser.close(); }
});
