// 在线工具还剩多少积分（GET /api/credits）：即梦用假的 CLI（RECIPE_JIMENG_CLI），不跑真的即梦、不花积分。
// 查过的记着，先给旧的、过期了后台重查；出图、报价结束后标成过期；没登录、没装、查不到分开说；没查余额办法的工具给「去网站看」
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'credits-test-'));
const mode = path.join(tmp, 'mode'), calls = path.join(tmp, 'calls.log');
// 假即梦 CLI：mode 文件写 ok / notlogged / broken；auth account 要 300 毫秒；每次调用记一行
const fakeCli = path.join(tmp, 'fake-cli.mjs');
fs.writeFileSync(fakeCli, `
import fs from 'node:fs';
const a = process.argv.slice(2), m = fs.readFileSync(${JSON.stringify(mode)}, 'utf8').trim();
fs.appendFileSync(${JSON.stringify(calls)}, a.slice(0, 2).join(' ') + '\\n');
const out = (o, code = 0) => { console.log(JSON.stringify(o)); process.exit(code); };
if (a[0] === 'auth' && a[1] === 'status') out({ ok: true, data: { loggedIn: m !== 'notlogged' } });
if (a[0] === 'auth' && a[1] === 'account') {
  // 假 CLI 故意慢 2 秒：下面「用记着的」「不等重查」只要求 1 秒内回，测试一起跑、机器忙时也分得清是不是等了 CLI
  await new Promise(r => setTimeout(r, 2000));
  // 和真的即梦 CLI 一样：数字是字符串，过期时间是 ISO 字符串（实测 dreamina-canvas auth account）
  const iso = days => new Date(Date.now() + days * 86400e3).toISOString().replace(/\.\d+Z$/, 'Z');
  if (m === 'ok') out({ schemaVersion: '2', ok: true, data: { availableCredits: '418', credits: { available: '418', details: [
    { available: '300', expiresAt: iso(30) },
    { available: '18', expiresAt: iso(3) } ] }, isVip: true, vipLevel: 'artisan' } });
  if (m === 'notlogged') out({ ok: false, error: { message: 'not logged in' } }, 1);
  out({ ok: false, error: { message: 'server busy' } }, 1);
}
out({ ok: false, error: { message: 'unknown' } }, 1);
`);
// 假出图脚本：马上报一个价（只为了让出图任务结束一次）
const fakeDraw = path.join(tmp, 'fake-draw.mjs');
fs.writeFileSync(fakeDraw, `console.log(JSON.stringify({ ok: true, needsApproval: true, quote: { engine: 'jimeng', credits: 8 }, resume: 's1' }));`);
const settings = path.join(tmp, 'settings.json');
fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
const accountCalls = () => { try { return fs.readFileSync(calls, 'utf8').split('\n').filter(l => l === 'auth account').length; } catch { return 0; } };

let srv;
before(async () => {
  fs.writeFileSync(mode, 'ok');
  srv = await startServer({ RECIPE_JIMENG_CLI: fakeCli, RECIPE_DRAW: fakeDraw, RECIPE_SETTINGS: settings, RECIPE_JIMENG_MODELS: path.join(tmp, 'none.json') });
});
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
const credits = async q => (await srv.api('GET', '/api/credits' + (q || ''))).json.tools;
const byId = (list, id) => list.find(t => t.id === id);

test('即梦给余额和快过期的积分；Midjourney 说去网站看', async () => {
  const list = await credits();
  const jm = byId(list, 'jimeng');
  assert.equal(jm.state, 'ok');
  assert.equal(jm.available, 418);
  assert.equal(jm.expiring.credits, 18, '7 天内过期的那一笔');
  assert.ok(jm.expiring.at > Date.now() && jm.checkedAt <= Date.now());
  const mj = byId(list, 'midjourney');
  assert.equal(mj.state, 'site');
  assert.equal(mj.site, 'https://www.midjourney.com');
  assert.equal(mj.available, undefined, '不编数字');
  assert.equal(byId(list, 'comfyui'), undefined, '本地工具不列');
});

test('记着上次的：再问不跑 CLI；出图、报价结束后先给旧的、后台重查', async () => {
  const n = accountCalls();
  const t0 = performance.now();
  assert.equal(byId(await credits('?tool=jimeng'), 'jimeng').available, 418);
  assert.ok(performance.now() - t0 < 1000, '用记着的');
  assert.equal(accountCalls(), n);
  // 出一次图（假的，马上报价结束）
  const job = (await srv.api('POST', '/api/draw', { resume: 's0', maxCredits: 0 })).json.job;
  for (let i = 0; i < 50 && (await srv.api('GET', '/api/draw/jobs/' + job)).json.state === 'running'; i++) await new Promise(r => setTimeout(r, 50));
  const t1 = performance.now();
  const stale = byId(await credits('?tool=jimeng'), 'jimeng');
  assert.ok(performance.now() - t1 < 1000, '不等重查');
  assert.equal(stale.available, 418);
  assert.equal(stale.refreshing, true);
  // 等后台重查完（测试一起跑时机器忙，假 CLI 可能要好几秒）
  let done = null;
  for (let i = 0; i < 100 && !done; i++) {
    await new Promise(r => setTimeout(r, 100));
    const now = byId(await credits('?tool=jimeng'), 'jimeng');
    if (!now.refreshing) done = now;
  }
  assert.ok(done, '10 秒内重查完了');
  assert.ok(done.checkedAt > stale.checkedAt, '是新查的');
  assert.equal(accountCalls(), n + 1, '后台只重查了一次');
});

test('没登录、查不到分开说', async () => {
  fs.writeFileSync(mode, 'notlogged');
  const a = byId(await credits('?tool=jimeng&fresh=1'), 'jimeng');
  assert.equal(a.state, 'login');
  assert.match(a.error, /没登录/);
  assert.equal(a.available, undefined);
  fs.writeFileSync(mode, 'broken');
  const b = byId(await credits('?tool=jimeng&fresh=1'), 'jimeng');
  assert.equal(b.state, 'error');
  assert.match(b.error, /查不到积分.*server busy/);
  fs.writeFileSync(mode, 'ok');
});

test('没装即梦 CLI', async () => {
  const s = await startServer({ RECIPE_JIMENG_CLI: path.join(tmp, 'no-such-cli.exe'), RECIPE_SETTINGS: settings, RECIPE_JIMENG_MODELS: path.join(tmp, 'none.json') });
  try {
    const jm = byId((await s.api('GET', '/api/credits?tool=jimeng')).json.tools, 'jimeng');
    assert.equal(jm.state, 'nocli');
    assert.match(jm.error, /没装即梦 CLI/);
  } finally { await s.stop(); }
});
