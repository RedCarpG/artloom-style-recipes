// Tripo 会员（app/tripo-studio.mjs、app/mcp.mjs）：登录、刷新、先报参考积分、同意才交单、断了用 idempotency_key 查而不重交。
// 假服务器同时扮演登录服务、MCP 和存文件的网站，不连外网、不花积分
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readSettingsFile, updateSettingsFile } from '../app/settings-file.mjs';
import { startServer, ROOT, waitFor } from './helpers.mjs';
import { makeGlb } from './glb.mjs';
import { argsProblem, loginToken } from '../app/mcp.mjs';
import { saveH2 } from '../app/remote-jobs.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-studio-test-')), settings = path.join(tmp, 'settings.json'), quick = path.join(tmp, 'quick');
const GLB = makeGlb(), REL = 'characters/Cirra/refs/cirra_shared_portrait-front.png', ID = 'fakestudio:hd1';
let fake, at, srv, how, calls, regs, refreshes, seq = 0, good = new Set(), refresh = '', codes = new Map(), tasks = new Map(), puts;
beforeEach(() => { how = {}; calls = []; regs = 0; refreshes = 0; puts = []; });
const S = (props, required) => ({ type: 'object', properties: Object.fromEntries(props.map(k => [k, { type: { texture: 'boolean', pbr: 'boolean', face_limit: 'integer', size_bytes: 'integer' }[k] || 'string' }])), required });
const GEN = ['family', 'model_version', 'texture', 'pbr', 'texture_quality', 'face_limit', 'idempotency_key'], NEED = ['family', 'model_version', 'texture', 'idempotency_key'];
const tools = () => [
  { name: 'tripo_text_to_model', inputSchema: S(['prompt_text', ...GEN], ['prompt_text', ...NEED]) }, { name: 'tripo_image_to_model', inputSchema: S(['image_key', 'image_id', ...GEN, ...(how.changed ? ['consent'] : [])], [...NEED, ...(how.changed ? ['consent'] : [])]) },
  { name: 'tripo_multiview_to_model', inputSchema: S(['front', 'left', 'back', 'right', ...GEN], ['front', ...NEED]) }, { name: 'tripo_create_image_upload_grant', inputSchema: S(['content_type', 'size_bytes'], []) },
  ...['tripo_get_model_task', 'tripo_get_model_asset', 'tripo_get_model_task_by_idempotency_key', 'tripo_export_model', 'tripo_get_model_export'].map(name => ({ name, inputSchema: { type: 'object' } }))];
const GENERATE = /^tripo_(text|image|multiview)_to_model$/;
function tool(name, a) {
  if (name === 'tripo_create_image_upload_grant') return { upload_grant: { upload_url: `${at}/put/${++seq}`, object_key: 'obj' + seq, required_headers: { 'Content-Type': a.content_type, 'x-sig': 's' } } };
  if (GENERATE.test(name)) {
    if (how.poor) return { isError: true, error: { code: 'insufficient_credits', message: 'Not enough credits', action: 'correct_input' } };
    if (how.lost) return { cut: true };
    const t = tasks.get(a.idempotency_key) || 'task' + ++seq; tasks.set(a.idempotency_key, t);
    return how.cut ? { cut: true } : { task: { task_id: t, status: 'accept' } };
  }
  if (name === 'tripo_get_model_task_by_idempotency_key') { if (how.noFind) return { cut: true }; const t = tasks.get(a.idempotency_key); return t ? { found: true, task: { task_id: t, status: 'admitting' } } : { found: false }; }
  if (name === 'tripo_get_model_task') return { task: how.bad ? { task_id: a.task_id, status: 'fail', error: { message: 'too dark' } } : { task_id: a.task_id, status: 'success', model_ids: ['mod1'], ...(a.task_id.startsWith('exp') ? { export_id: 'e1' } : {}) } };
  if (name === 'tripo_get_model_asset') return { asset: { model_id: a.model_id, ...(how.noUrl ? {} : { model_url: at + '/m.glb?sig=1' }) } };
  if (name === 'tripo_export_model') return { task: { task_id: 'exp1', status: 'success', export_id: 'e1' } };
  if (name === 'tripo_get_model_export') return { export: { download_url: at + '/m.glb?exp=1' } };
}
before(async () => {
  fake = http.createServer((req, res) => {
    const parts = [];
    req.on('data', d => parts.push(d)).on('end', () => {
      const raw = Buffer.concat(parts), u = new URL(req.url, at), out = (code, j, h = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(j)); };
      if (u.pathname === '/.well-known/oauth-authorization-server') return out(200, { issuer: at, authorization_endpoint: at + '/auth', token_endpoint: how.evil ? 'https://evil.example/token' : at + '/token', registration_endpoint: at + '/register', revocation_endpoint: at + '/revoke' });
      if (u.pathname === '/register') { regs++; const j = JSON.parse(raw); return j.redirect_uris.length === 1 && /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/.test(j.redirect_uris[0]) ? out(201, { client_id: 'c' + regs }) : out(400, { error: 'invalid_redirect_uri' }); }
      if (u.pathname === '/auth') { const q = u.searchParams, code = 'code' + ++seq; codes.set(code, q.get('code_challenge')); assert.equal(q.get('code_challenge_method'), 'S256'); assert.equal(q.get('resource'), at + '/mcp');
        const back = new URL(q.get('redirect_uri')); back.searchParams.set('state', q.get('state')); if (how.deny) back.searchParams.set('error', 'access_denied'); else back.searchParams.set('code', code); res.writeHead(302, { Location: back.href }); return res.end(); }
      if (u.pathname === '/token') {
        const q = new URLSearchParams(String(raw)), give = () => { const a = 'acc-secret-' + ++seq; good.add(a); refresh = 'ref-secret-' + seq; return out(200, { access_token: a, refresh_token: refresh, expires_in: 3600 }); };
        if (q.get('grant_type') === 'authorization_code') return codes.get(q.get('code')) === crypto.createHash('sha256').update(q.get('code_verifier')).digest('base64url') ? give() : out(400, { error: 'invalid_grant' });
        refreshes++; return q.get('refresh_token') === refresh ? setTimeout(give, 100) : out(400, { error: 'invalid_grant' });
      }
      if (u.pathname === '/revoke') { calls.push({ name: 'revoke' }); return out(200, {}); }
      if (u.pathname.startsWith('/put/')) { puts.push({ headers: req.headers, size: raw.length }); return out(how.noUpload ? 500 : 200, {}); }
      if (u.pathname === '/m.glb') { assert.ok(!req.headers.authorization, '下载不带登录信息'); res.writeHead(200); return res.end(GLB); }
      if (u.pathname !== '/mcp') return out(404, {});
      if (!good.has(String(req.headers.authorization).replace('Bearer ', ''))) return out(401, { error: 'unauthorized' });
      const j = JSON.parse(raw);
      if (j.method === 'initialize') return out(200, { jsonrpc: '2.0', id: j.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }, { 'Mcp-Session-Id': 'sess' });
      if (req.headers['mcp-session-id'] !== 'sess') return out(400, { error: 'no session' });
      if (j.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
      if (j.method === 'tools/list') return out(200, { jsonrpc: '2.0', id: j.id, result: j.params.cursor ? { tools: tools().slice(4) } : { tools: tools().slice(0, 4), nextCursor: 'n' } });
      calls.push({ name: j.params.name, args: j.params.arguments });
      const { isError, cut, ...v } = tool(j.params.name, j.params.arguments);
      if (cut) return req.socket.destroy();
      // 事件流：先来一条不相干的通知，再来结果
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`event: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress' })}\r\n\r\n`);
      res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: j.id, result: isError ? { isError: true, content: [{ type: 'text', text: JSON.stringify(v) }] } : { structuredContent: v, content: [] } })}\n\n`);
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  at = `http://127.0.0.1:${fake.address().port}`;
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'], custom: 1 }));
  srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, RECIPE_OPEN_DRYRUN: '1', NODE_USE_ENV_PROXY: '', RECIPE_API_POLL_MS: '30', RECIPE_DRAW_RETRY_MS: '100', RECIPE_JIMENG_MODELS: '[]' });
  fs.mkdirSync(path.join(srv.data, 'providers'), { recursive: true });
  const textures = { none: { texture: false }, standard: { texture: true, pbr: true, texture_quality: 'standard' } };
  fs.writeFileSync(path.join(srv.data, 'providers', 'fakestudio.json'), JSON.stringify({ name: '假会员', baseUrl: at + '/mcp', mcp: at + '/mcp', oauth: at, scopes: 'asset:read', modelProtocol: 'tripo-mcp', note: '测试用',
    models3d: [{ id: 'hd1', name: 'HD', family: 'hd', text: true, maxRefs: 4, views: 'named', textures, faces: { min: 500, max: 20000 }, price: { unit: 'model', byTexture: { none: 30, standard: 45 }, text: { none: 35, standard: 50 }, currency: '积分', estimate: true, checked: '2026-12-30' } }] }));
});
after(async () => { await srv?.stop(); fake?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const saved = () => readSettingsFile(settings).providerLogins?.fakestudio || {};
const choice = async () => (await srv.api('GET', '/api/draw/choices')).json.choices.find(c => c.id === 'fakestudio');
async function login() { const r = await srv.api('POST', '/api/providers/fakestudio/login'); assert.equal(r.status, 200, r.text); return fetch(r.json.url); }
const cli = (...a) => new Promise(ok => {
  const c = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...a, '--json', '--from', 'test'], { env: { ...process.env, RECIPE_DATA: srv.data, RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '', RECIPE_API_POLL_MS: '20' } });
  let out = '', err = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
  c.on('close', code => { assert.ok(!/secret/.test(out + err), '令牌不进输出'); ok({ code, err, out, json: JSON.parse(out.trim().split('\n').pop()) }); });
});
const REF = () => path.join(srv.data, REL), quote = async (...x) => { const q = await cli('--kind', '3d', '--model', ID, ...(x.length ? x : ['--ref', REF()])); assert.equal(q.code, 10, q.out + q.err); return q.json; };
const gens = () => calls.filter(c => GENERATE.test(c.name));

test('登录：没登录先说；取消、过期的跳转、登录服务给别的网站地址都不算；登录后自动启用，令牌不给页面', async () => {
  assert.deepEqual([(await choice()).login, (await choice()).status.text], [true, '未登录']);
  assert.match((await cli('木屋', '--kind', '3d', '--model', ID)).json.error, /启用/);
  assert.match((await srv.api('POST', '/api/providers/fakestudio/key', { key: 'abcdefghijk' })).text, /不用密钥/);
  assert.equal((await srv.api('POST', '/api/providers/tripo/login')).status, 400);
  how = { evil: true };
  assert.match((await srv.api('POST', '/api/providers/fakestudio/login')).text, /其他网站/);
  how = { deny: true };
  const no = await login();
  assert.deepEqual([no.status, /已取消授权/.test(await no.text())], [400, true]);
  assert.match((await srv.api('GET', '/api/providers/fakestudio/login')).json.error, /已取消授权/);
  how = {};
  assert.equal((await fetch(srv.base + '/oauth/callback?state=x&code=y')).status, 400);
  assert.ok(!saved().access);
  const r = await login(), html = await r.text();
  assert.equal(r.status, 200, html); assert.match(html, /已登录假会员/);
  assert.equal(regs, 1, '注册一次就够');
  const c = await srv.api('GET', '/api/draw/choices'), s = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.ok(!/secret/.test(fs.readFileSync(settings, 'utf8')), '登录授权不留在普通设置里');
  assert.ok(!/secret/.test(c.text) && !/secret/.test((await srv.api('GET', '/api/providers/fakestudio/login')).text));
  assert.deepEqual([(await choice()).status.text, s.models, s.custom], ['已登录', ['jimeng', 'fakestudio'], 1]);
});

test('后台：报参考积分不联系 Tripo；同意后上传、核对参数、交一次；成品进作品', async () => {
  assert.ok((await srv.api('GET', '/api/draw/3d-models')).json.some(m => m.id === ID));
  const run = async b => { const r = await srv.api('POST', '/api/draw', b); assert.equal(r.status, 200, r.text); return waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + r.json.job)).json, { until: j => j.state !== 'running', what: '3D 任务', detail: srv.log }); };
  const q = await run({ kind: '3d', model: ID, texture: 'standard', faces: 5000, refs: [REL], views: ['front'], quote: true });
  assert.deepEqual([q.state, q.result.quote.total, q.result.quote.currency, calls.length], ['quote', 45, '积分', 0], JSON.stringify(q));
  assert.match(q.result.quote.note, /参考值/);
  const d = await run({ resume: q.result.resume, approve: true });
  assert.equal(d.state, 'done', JSON.stringify(d));
  assert.deepEqual(fs.readFileSync(path.join(srv.data, d.result.files[0])), GLB);
  const [g] = gens();
  assert.equal(gens().length, 1);
  assert.deepEqual({ ...g.args, image_key: g.args.image_key.slice(0, 3) }, { image_key: 'obj', family: 'hd', model_version: 'hd1', texture: true, pbr: true, texture_quality: 'standard', face_limit: 5000, idempotency_key: 'artloom-' + q.result.resume });
  assert.deepEqual([puts.length, puts[0].headers['x-sig'], puts[0].headers.authorization, puts[0].size > 0], [1, 's', undefined, true]);
});

test('文字、几张图；没有现成地址时导出 GLB；做失败了说原因', async () => {
  let q = await quote('木屋', '--texture', 'none');
  assert.equal(q.quote.total, 35);
  how = { noUrl: true };
  assert.equal((await cli('--resume', q.resume, '--approve')).code, 0);
  assert.deepEqual([gens()[0].name, gens()[0].args.prompt_text, gens()[0].args.texture, 'pbr' in gens()[0].args], ['tripo_text_to_model', '木屋', false, false]);
  assert.equal(calls.filter(c => c.name === 'tripo_export_model')[0].args.format, 'glb');
  how = {}; calls = [];
  q = await quote('--ref', REF(), '--ref', REF(), '--views', 'front,back');
  how = { bad: true };
  assert.match((await cli('--resume', q.resume, '--approve')).json.error, /too dark/);
  assert.ok(gens()[0].args.front && gens()[0].args.back && !gens()[0].args.left);
});

test('没交成的说清楚；接口变了在扣积分之前停下；断了用同一个编号查，不重交', async () => {
  for (const [h, re] of [[{ poor: true }, /Not enough credits.*不计费/], [{ noUpload: true }, /上传失败.*不计费/], [{ changed: true }, /不一致（缺少 consent）.*不计费/]]) {
    const q = await quote(); how = h; const r = await cli('--resume', q.resume, '--approve'); how = {};
    assert.match(r.json.error, re);
  }
  // 交出去、回答丢了：当场查到，接着取
  calls = []; let q = await quote(); how = { cut: true };
  assert.equal((await cli('--resume', q.resume, '--approve')).code, 0);
  assert.equal(gens().length, 1);
  // 当场也查不了：下一次运行先查再取
  calls = []; q = await quote(); how = { cut: true, noFind: true };
  assert.match((await cli('--resume', q.resume, '--approve')).json.error, /没有查到这一单/);
  let r = await cli('--resume', q.resume, '--approve');
  assert.deepEqual([r.json.unfinished, r.json.resume], [true, q.resume]);
  how = {}; r = await cli('--resume', q.resume, '--approve');
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(gens().length, 1, '没有再交一次');
  // 那边没有这一单：不自动重交
  calls = []; q = await quote(); how = { lost: true };
  await cli('--resume', q.resume, '--approve'); how = {};
  assert.match((await cli('--resume', q.resume, '--approve')).json.error, /不会自动重新提交/);
  assert.equal(gens().length, 1);
});

test('令牌快过期：两个地方同时要也只刷新一次；作废了请用户重新登录；退出登录删掉并撤销', async () => {
  const age = () => { updateSettingsFile(settings, s => { s.providerLogins.fakestudio.expiresAt = Date.now() + 1000; }); };
  const p = { id: 'fakestudio', name: '假会员', mcp: at + '/mcp', oauth: at };
  age();
  const got = await Promise.all([1, 2, 3].map(() => loginToken(p, { file: settings })));
  assert.deepEqual([new Set(got).size, refreshes], [1, 1]);
  assert.equal(got[0], saved().access);
  age(); refresh = 'gone';
  await assert.rejects(loginToken(p, { file: settings }), /重新登录|登录已过期/);
  assert.equal((await choice()).status.text, '未登录');
  assert.equal((await login()).status, 200);
  const r = await srv.api('POST', '/api/providers/fakestudio/logout');
  assert.equal(r.json.choices.find(c => c.id === 'fakestudio').status.state, 'bad');
  assert.match((await cli('木屋', '--kind', '3d', '--model', ID)).json.error, /点击「登录」/);
  assert.deepEqual([saved().access, saved().refresh, calls.some(c => c.name === 'revoke'), regs], [undefined, undefined, true, 0]);
  assert.ok(!fs.readdirSync(tmp).some(f => f.endsWith('.lock')));
});

test('参数核对、HTTP/2 下载', async () => {
  const t = { inputSchema: { properties: { a: { type: 'string', enum: ['x'] }, n: { type: ['integer', 'null'] } }, required: ['a'] } };
  assert.equal(argsProblem(t, { a: 'x', n: 3 }), '');
  assert.match(argsProblem(t, { a: 'y', n: 'z', q: 1 }), /a 不接受 y、n 的类型不同、不认识 q/);
  const h = http2.createServer(); h.on('stream', (s, q) => { s.respond({ ':status': q[':path'] === '/m?x=1' ? 200 : 404 }); s.end(GLB); });
  await new Promise(r => h.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${h.address().port}`, file = path.join(tmp, 'h2.glb');
  try { await saveH2(base + '/m?x=1', file); assert.deepEqual(fs.readFileSync(file), GLB); await assert.rejects(saveH2(base + '/no', file), /404/); } finally { h.close(); }
});

test('页面：点「登录」打开 Tripo 的页面，回来后显示已登录，能退出', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const b = await chromium.launch();
  try {
    const c = await b.newContext({ viewport: { width: 1100, height: 900 } }), p = await c.newPage(), errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/models');
    await p.click('.ml-name[data-mlrow=off]');
    const pop = c.waitForEvent('page');
    await p.click('[data-svclogin=fakestudio]');
    const w = await pop;
    await w.waitForURL(/oauth\/callback/);
    assert.match(await w.textContent('h1'), /已登录假会员/);
    await p.waitForSelector('[data-svclogout=fakestudio]');
    assert.match(await p.textContent('#ml-use'), /约 30 积分 \/ 个起/);
    if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT, fullPage: true });
    await p.click('[data-svclogout=fakestudio]');
    await p.waitForSelector('[data-svclogout=fakestudio]', { state: 'detached' });
    assert.ok(!saved().access);
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});

test('页面开不了窗口：后台来开；也开不了就给登录链接，照样能登录', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const b = await chromium.launch();
  try {
    for (const opened of [true, false]) {
      const p = await b.newPage({ viewport: { width: 1100, height: 900 } }), errors = [];
      p.on('pageerror', e => errors.push(e.message));
      await p.addInitScript(() => { window.open = () => null; });
      let asked, answer;
      await p.route('**/api/providers/fakestudio/login', async r => {
        if (r.request().method() !== 'POST') return r.continue();
        asked = r.request().postDataJSON();
        const res = await r.fetch(); answer = await res.json();
        await r.fulfill({ json: { ...answer, opened } });
      });
      await p.goto(srv.base + '/#/models');
      await p.click('.ml-name[data-mlrow=off]');
      await p.click('[data-svclogin=fakestudio]');
      const url = await p.inputValue('[data-svcurl]');
      assert.deepEqual([asked, answer.opened, answer.url], [{ open: true }, true, url]);
      await p.getByText(opened ? '已在浏览器窗口中打开登录页' : '登录窗口未能打开').waitFor();
      if (process.env.SHOT_LINK) await p.screenshot({ path: process.env.SHOT_LINK, fullPage: true });
      assert.equal((await fetch(url)).status, 200); // 在别的浏览器里授权
      await p.waitForSelector('[data-svclogout=fakestudio]');
      assert.equal(await p.locator('[data-svcurl]').count(), 0);
      await p.click('[data-svclogout=fakestudio]');
      await p.waitForSelector('[data-svclogout=fakestudio]', { state: 'detached' });
      assert.deepEqual(errors, []);
      await p.close();
    }
  } finally { await b.close(); }
});
