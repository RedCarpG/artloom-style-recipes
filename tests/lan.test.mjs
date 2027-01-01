// 局域网访问（app/lan.mjs）：默认关；要口令；只能看图、挑图、打分、收藏，主后台的别的接口一个都碰不到
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, RECIPE } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

async function start(extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-lan-')), settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ models: [], ...extra }));
  const srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_LAN_PORT: '0' });
  return { srv, settings, read: () => JSON.parse(fs.readFileSync(settings, 'utf8')), stop: async () => { await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); } };
}
// 直接用 http 发：要能改 Host、Origin
function ask(port, method, url, { body, cookie, host = `127.0.0.1:${port}`, origin = `http://${host}` } = {}) {
  const data = body ? JSON.stringify(body) : null;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { Host: host, ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, res => {
      const got = []; res.on('data', c => got.push(c)); res.on('end', () => { const text = Buffer.concat(got).toString(); let json; try { json = JSON.parse(text); } catch { /* 不是 JSON */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    req.on('error', reject); req.end(data ?? undefined); // DELETE 带内容时 node 不会自己写长度，服务器会把它当成下一个请求
  });
}
const login = async (port, code) => (await ask(port, 'POST', '/api/login', { body: { code } })).headers['set-cookie'][0].split(';')[0];

test('默认关；开了才有监听，关了就断；口令、密钥只在本机设置里', async () => {
  const t = await start();
  try {
    let v = (await t.srv.api('GET', '/api/lan')).json;
    assert.deepEqual([v.on, v.running, v.port, v.code], [false, false, null, '']);
    v = (await t.srv.api('POST', '/api/lan', { on: true })).json;
    assert.ok(v.running && v.port, JSON.stringify(v));
    assert.match(v.code, /^\d{6}$/);
    assert.equal(JSON.stringify(v).includes(t.read().lan.secret), false, '密钥不给页面');
    assert.equal((await ask(v.port, 'GET', '/')).status, 200);
    const off = (await t.srv.api('POST', '/api/lan', { on: false })).json;
    assert.equal(off.running, false);
    await assert.rejects(ask(v.port, 'GET', '/'));
  } finally { await t.stop(); }
});

test('没口令什么数据都看不到；登录后只有挑好的几项', async () => {
  const t = await start({ lan: { on: true, code: '123456', secret: 's1' } });
  try {
    const { port } = (await t.srv.api('GET', '/api/lan')).json; // 上次开着，启动时接着开
    assert.ok(port);
    const lib = (await t.srv.api('GET', '/api/library')).json, rec = lib.recipes.find(r => r.id === RECIPE), run = rec.runs[0], img = `/data/${rec._dir}/${run.file}`;
    const patch = `/api/recipes/${RECIPE}/runs/${run.id}`;
    for (const [m, u] of [['GET', '/api/lan/library'], ['GET', img], ['GET', img.replace('/data/', '/thumb/')], ['PATCH', patch], ['POST', '/api/favorites'], ['GET', '/api/library']])
      assert.equal((await ask(port, m, u, m === 'GET' ? {} : { body: {} })).status, 401, `${m} ${u}`);
    assert.equal((await ask(port, 'GET', '/api/lan/library', { cookie: 'artloom_lan=abc' })).status, 401);

    const res = await ask(port, 'POST', '/api/login', { body: { code: '123456' } });
    assert.match(res.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
    const cookie = res.headers['set-cookie'][0].split(';')[0];
    const l = await ask(port, 'GET', '/api/lan/library', { cookie });
    assert.equal(l.status, 200);
    assert.ok(l.json.recipes.find(r => r.id === RECIPE).runs.length);
    assert.ok(!l.text.includes(JSON.stringify(t.srv.data).slice(1, -1)) && !/prompt|refFolder/.test(l.text), '不带本机路径、提示词');
    assert.equal((await ask(port, 'GET', img, { cookie })).status, 200);

    // 主后台的接口、数据里的别的文件
    for (const [m, u] of [['GET', '/api/library'], ['GET', '/api/lan'], ['POST', '/api/lan'], ['POST', '/api/image-editor'], ['POST', '/api/model-viewer'], ['POST', '/api/models3d/open'], ['POST', '/api/pick-program'], ['POST', '/api/restart'], ['POST', '/api/draw/jobs'], ['DELETE', patch], ['POST', '/api/chat'],
      ['GET', `/data/${rec._dir}/recipe.json`], ['GET', '/data/favorites.json'], ['GET', '/data/.chat/x.png'], ['GET', '/data/recipes/%2e%2e/.chat/x.png'], ['GET', '/data/recipes/..%5c.chat%5cx.png'], ['GET', '/app.js'], ['GET', '/..%2flan.mjs']])
      assert.equal((await ask(port, m, u, { cookie, ...(m === 'GET' ? {} : { body: {} }) })).status, 404, `${m} ${u}`);

    // 只收分数、挑选、评价
    assert.equal((await ask(port, 'PATCH', patch, { cookie, body: { score: 7, pick: 'best', model: '改模型', variant: '../x' } })).status, 200);
    const now = JSON.parse(fs.readFileSync(path.join(t.srv.data, rec._dir, 'recipe.json'), 'utf8')).runs.find(x => x.id === run.id);
    assert.deepEqual([now.score, now.pick, now.model, now.variant, now.file], [7, 'best', run.model, run.variant, run.file]);
    assert.equal((await ask(port, 'POST', '/api/favorites', { cookie, body: { path: img.slice(6), on: true } })).status, 200);
    assert.ok((await ask(port, 'GET', '/api/lan/library', { cookie })).json.favorites.includes(img.slice(6)));
    assert.equal((await ask(port, 'POST', '/api/favorites', { cookie, body: { path: 'favorites.json', on: true } })).status, 400);

    // 别的网页冒用、域名指过来（DNS 重绑定）
    assert.equal((await ask(port, 'PATCH', patch, { cookie, body: { score: 1 }, origin: 'http://evil.example' })).status, 403);
    assert.equal((await ask(port, 'PATCH', patch, { cookie, body: { score: 1 }, origin: null })).status, 403);
    assert.equal((await ask(port, 'GET', '/', { host: `evil.example:${port}` })).status, 403);

    // 换口令：登录过的退出，旧口令不能用
    const re = (await t.srv.api('POST', '/api/lan', { renew: true })).json;
    assert.equal((await ask(port, 'GET', '/api/lan/library', { cookie })).status, 401);
    const c2 = await login(port, re.code);
    assert.equal((await ask(port, 'GET', '/api/lan/library', { cookie: c2 })).status, 200);
  } finally { await t.stop(); }
});

test('口令输错 5 次就锁一会儿，对的也先不让进；登录过的不受影响', async () => {
  const t = await start({ lan: { on: true, code: '123456', secret: 's1' } });
  try {
    const { port } = (await t.srv.api('GET', '/api/lan')).json, cookie = await login(port, '123456');
    for (let i = 0; i < 5; i++) assert.equal((await ask(port, 'POST', '/api/login', { body: { code: '000000' } })).status, 401);
    const r = await ask(port, 'POST', '/api/login', { body: { code: '123456' } });
    assert.equal(r.status, 429);
    assert.match(r.json.error, /秒后再试/);
    assert.equal((await ask(port, 'GET', '/api/lan/library', { cookie })).status, 200);
  } finally { await t.stop(); }
});

test('地址：只列内网的，家里路由器的排前面，虚拟网卡不列', async () => {
  // lan.mjs 一导入就要数据文件夹：用子进程跑，指到夹具的临时拷贝
  const { spawnSync } = await import('node:child_process');
  const { ROOT, FIXTURE } = await import('./helpers.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-lan-'));
  try {
    fs.cpSync(FIXTURE, tmp, { recursive: true });
    const code = `const { lanAddresses, isPrivate } = await import(${JSON.stringify(new URL('../app/lan.mjs', import.meta.url).href)});
      const v = a => [{ family: 'IPv4', address: a, internal: false }];
      console.log(JSON.stringify([lanAddresses({ 'vEthernet (WSL)': v('172.20.0.1'), Tail: v('100.80.1.2'), Eth: v('10.0.0.5'), WLAN: v('192.168.1.9'), Pub: v('8.8.8.8') }), ['10.1.1.1', '::ffff:192.168.0.2', '172.32.0.1', '8.8.8.8', '::1', 'fe80::1'].map(isPrivate)])); process.exit(0);`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, RECIPE_DATA: tmp, RECIPE_SETTINGS: path.join(tmp, 's.json') } });
    assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop()), [['192.168.1.9', '10.0.0.5', '100.80.1.2'], [true, true, false, false, true, false]], r.stderr);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('页面：电脑上开启，手机上输口令、挑图、收藏', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const t = await start(), browser = await chromium.launch(), shot = async (p, n) => { if (process.env.SHOT) await p.screenshot({ path: path.join(process.env.SHOT, n + '.png') }); };
  try {
    const pc = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    pc.setDefaultTimeout(Number(process.env.PW_MS) || 30000);
    await pc.goto(t.srv.base);
    await pc.waitForFunction(() => typeof LIB === 'object' && LIB);
    await pc.evaluate(() => settingsDialog());
    await pc.locator('#set-lan [data-lan]:enabled').click();
    await pc.locator('#confirm-dlg button', { hasText: '开启' }).click();
    const code = await pc.locator('.lan-code').textContent();
    await pc.locator('#set-lan').scrollIntoViewIfNeeded();
    await shot(pc, 'lan-setting');
    const { port } = (await t.srv.api('GET', '/api/lan')).json;

    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), ph = await ctx.newPage();
    ph.setDefaultTimeout(Number(process.env.PW_MS) || 30000);
    const errors = []; ph.on('pageerror', e => errors.push(e.message));
    await ph.goto(`http://127.0.0.1:${port}/`);
    await ph.locator('#code').waitFor();
    await shot(ph, 'lan-login');
    const box = await ph.locator('#code').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390, '口令框没有超出屏幕');
    await ph.fill('#code', '000'); await ph.click('.login button');
    await ph.locator('.err', { hasText: '口令不正确' }).waitFor();
    await ph.fill('#code', code); await ph.click('.login button');
    await ph.locator('.card').first().waitFor();
    await shot(ph, 'lan-home');
    await ph.locator(`.card[href="#/r/${RECIPE}"]`).click();
    await ph.locator('.cell').first().waitFor();
    await shot(ph, 'lan-recipe');
    await ph.locator('.cell').first().click();
    await ph.locator('.viewer .top span', { hasText: '1 /' }).waitFor();
    await shot(ph, 'lan-viewer');
    await ph.locator('.viewer [data-p=drop]').click();
    await ph.locator('.viewer .top span', { hasText: '2 /' }).waitFor(); // 挑完自动到下一张
    await ph.locator('.viewer [data-fav]').click();
    await ph.locator('.viewer .fav.on').waitFor();
    await ph.goBack(); // 手机的返回键只关大图
    await ph.locator('.viewer').waitFor({ state: 'detached' });
    await ph.locator('.cell.drop').first().waitFor();
    assert.equal(await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '没有横向滚动');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await t.stop(); }
});
