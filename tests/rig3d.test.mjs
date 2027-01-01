// 绑定骨骼（tools/draw.mjs 的 --rig、POST /api/draw 的 kind: 'rig'、作品页的「绑定骨骼…」）：先报价不发请求；同意才交，一单只交一次；成品进作品。
// 三家都用本机假接口，不连外网、不花钱。Tripo 会员的工具参数照 2026-12-31 登录后读到的清单
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { startServer, ROOT, waitFor, tray } from './helpers.mjs';
import { makeGlb } from './glb.mjs';
import { glbInfo } from '../app/glb-info.mjs';
import { listProviders } from '../app/providers.mjs';
import { SKELETONS, TOPOLOGIES, problemRig, quoteRig, rigsOf } from '../app/rig3d-providers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rig3d-test-')), settings = path.join(tmp, 'settings.json'), quick = path.join(tmp, 'quick');
const GLB = makeGlb(), RIGGED = makeGlb([0.8, 0.5, 0.3], { bones: 22 }), KEY = 'test-key-0123456789', MID = '00000000-0000-4000-8000-000000000001';
const put = (name, buf) => { const f = path.join(tmp, name); fs.writeFileSync(f, buf); return f; };
let fake, at, srv, how, posts, calls, puts, keys = new Map(), seq = 0;
beforeEach(() => { how = {}; posts = []; calls = []; puts = []; });

const str = { type: 'string' }, obj = (required, properties) => ({ type: 'object', additionalProperties: false, required, properties });
const tools = () => [
  { name: 'tripo_rig_model', inputSchema: obj(['idempotency_key', 'source_model_id', 'topology'], { idempotency_key: str, source_model_id: str, spec: { type: 'string', enum: Object.keys(SKELETONS) }, topology: { type: 'string', enum: Object.keys(TOPOLOGIES) } }) },
  { name: 'tripo_import_model', inputSchema: obj(['idempotency_key', 'resource_key'], { idempotency_key: str, resource_key: str }) },
  ...['tripo_create_model_upload_grant', 'tripo_get_model_task', 'tripo_get_model_asset', 'tripo_get_model_task_by_idempotency_key', 'tripo_export_model', 'tripo_get_model_export'].map(name => ({ name, inputSchema: { type: 'object' } }))];
function tool(name, a) {
  if (name === 'tripo_create_model_upload_grant') return { upload_grant: { upload_url: at + '/put', object_key: 'obj1', required_headers: {} } };
  if (name === 'tripo_import_model') return { task: { task_id: 'imp1', status: 'accept' } };
  if (name === 'tripo_rig_model') { keys.set(a.idempotency_key, 'rig' + ++seq); return how.cut ? null : { task: { task_id: 'rig' + seq, status: 'accept' } }; }
  if (name === 'tripo_get_model_task_by_idempotency_key') { const t = keys.get(a.idempotency_key); return t && a.creation_tool === 'tripo_rig_model' ? { found: true, task: { task_id: t, status: 'submit' } } : { found: false }; }
  if (name === 'tripo_get_model_task') return { task: a.task_id === 'imp1' && how.badImport ? { task_id: 'imp1', status: 'fail' } : { task_id: a.task_id, status: 'success', model_ids: [a.task_id === 'imp1' ? 'imported' : 'rigged'] } };
  if (name === 'tripo_get_model_asset') return { model: { model_id: a.model_id }, parts_known: false, part_names: null };
  if (name === 'tripo_export_model') return { task: { task_id: 'e', status: 'success', export_id: 'e1' } };
  if (name === 'tripo_get_model_export') return { export: { download_url: at + '/m.glb' } };
}
before(async () => {
  fake = http.createServer((req, res) => {
    const parts = [];
    req.on('data', d => parts.push(d)).on('end', () => {
      const raw = Buffer.concat(parts), out = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.url === '/m.glb') { res.writeHead(200); return res.end(how.bare ? GLB : RIGGED); }
      if (req.url === '/put') { puts.push(raw.length); return out(200, {}); }
      if (req.url === '/mcp') {
        const j = JSON.parse(raw), ok = result => out(200, { jsonrpc: '2.0', id: j.id, result });
        if (j.method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: {} });
        if (j.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
        if (j.method === 'tools/list') return ok({ tools: tools() });
        calls.push({ name: j.params.name, args: j.params.arguments });
        const v = tool(j.params.name, j.params.arguments);
        return v ? ok({ structuredContent: v, content: [] }) : req.socket.destroy();
      }
      if (req.url === '/v3/files') { puts.push(raw.includes('model.glb')); return out(200, { code: 0, data: { file_token: 'tok' } }); }
      if (req.method === 'POST') { posts.push({ url: req.url, ...JSON.parse(raw) }); return req.url.startsWith('/openapi') ? out(202, { result: 'm1' }) : out(200, { code: 0, data: { task_id: req.url.endsWith('check') ? 'check' : 'rig' } }); }
      if (req.url === '/v3/tasks/check') return how.noCheck ? out(500, {}) : out(200, { code: 0, data: { status: 'success', output: { riggable: !how.unfit, rig_type: 'biped' } } });
      if (req.url === '/v3/tasks/rig') return out(200, { code: 0, data: { status: 'success', output: { model_url: at + '/m.glb' } } });
      if (req.url === '/openapi/v1/rigging/m1') return out(200, { status: 'SUCCEEDED', progress: 100, consumed_credits: 5, result: { rigged_character_glb_url: at + '/m.glb' } });
      out(404, {});
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  at = `http://127.0.0.1:${fake.address().port}`;
  fs.writeFileSync(settings, JSON.stringify({ models: ['tripo', 'meshy', 'tripo-studio'], providerKeys: { tripo: KEY, meshy: KEY }, providerLogins: { 'tripo-studio': { access: 'acc-secret', refresh: 'r', expiresAt: Date.now() + 36e5 } } }));
  srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '', RECIPE_API_POLL_MS: '30' });
  // 用真档案，只把地址换成假接口
  fs.mkdirSync(path.join(srv.data, 'providers'), { recursive: true });
  for (const [id, x] of [['tripo', { baseUrl: at + '/v3' }], ['meshy', { baseUrl: at + '/openapi/v2' }], ['tripo-studio', { baseUrl: at + '/mcp', mcp: at + '/mcp', oauth: at }]])
    fs.writeFileSync(path.join(srv.data, 'providers', id + '.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(ROOT, 'app/defaults/providers', id + '.json'), 'utf8')), ...x }));
});
after(async () => { await srv?.stop(); fake?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const cli = (...a) => new Promise(ok => {
  const c = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...a, '--json', '--from', 'test'], { env: { ...process.env, TRIPO_API_KEY: '', MESHY_API_KEY: '', RECIPE_DATA: srv.data, RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '', RECIPE_API_POLL_MS: '20' } });
  let out = '', err = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
  c.on('close', code => ok({ code, err, out, json: JSON.parse(out.trim().split('\n').pop()) }));
});
const quote = async (file, model, ...x) => { const q = await cli('--rig', file, '--model', model, ...x); assert.equal(q.code, 10, q.out + q.err); return q.json; };
const approve = q => cli('--resume', q.resume, '--approve');
const metaOf = r => JSON.parse(fs.readFileSync(r.json.files[0].replace(/\.glb$/, '.json'), 'utf8'));
const named = n => calls.filter(c => c.name === n);

test('看 GLB：面数、骨骼数；档案写得对；绑不了的先说', () => {
  assert.deepEqual(glbInfo(put('a.glb', GLB)), { faces: 12, bones: 0, animations: 0, textured: false, vrm: false });
  assert.equal(glbInfo(put('b.glb', RIGGED)).bones, 22);
  assert.equal(glbInfo(put('c.glb', 'nope')), null);
  assert.equal(glbInfo(put('d.glb', GLB.subarray(0, 60))), null);
  const all = listProviders(null).flatMap(p => rigsOf(p).map(m => [p, m]));
  assert.deepEqual(all.map(([p]) => p.id).sort(), ['meshy', 'tripo', 'tripo-studio']);
  for (const [p, m] of all) { assert.ok(m.topologies.every(t => TOPOLOGIES[t]) && (m.skeletons || []).every(s => SKELETONS[s]), p.id); assert.ok(quoteRig(p, m).total > 0); }
  const m = all.find(([p]) => p.id === 'tripo')[1], me = all.find(([p]) => p.id === 'meshy')[1], ok = { faces: 5000, bones: 0, textured: true }, bi = { topology: 'biped' };
  assert.equal(problemRig({}, m, { ...bi, skeleton: 'vrm' }, ok), '');
  for (const [x, rig, info, re] of [[m, bi, null, /GLB/], [m, bi, { ...ok, bones: 3 }, /已有骨架/], [m, bi, { ...ok, faces: 1500000 }, /150 万面.*10 万面/], [m, { topology: 'quadruped', skeleton: 'vrm' }, ok, /只有两足/],
    [me, { topology: 'avian' }, ok, /不支持这种体型/], [me, bi, { ...ok, textured: false }, /带贴图/], [me, { ...bi, skeleton: 'vrm' }, ok, /不能选择/]]) assert.match(problemRig({}, x, rig, info), re);
});

test('Tripo 会员：外面来的先上传、导入再绑；在那边生成的直接绑；回答丢了用编号查，不重交', async () => {
  const f = put('hero.glb', GLB), q = await quote(f, 'tripo-studio:rig', '--skeleton', 'vrm');
  assert.deepEqual([q.quote.total, q.quote.currency, calls.length], [20, '积分', 0]);
  let r = await approve(q);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual([puts, named('tripo_import_model')[0].args.resource_key], [[GLB.length], 'obj1']);
  assert.deepEqual(named('tripo_rig_model').map(c => c.args), [{ source_model_id: 'imported', topology: 'biped', spec: 'vrm', idempotency_key: 'artloom-' + q.resume }]);
  let m = metaOf(r);
  assert.deepEqual([m.kind, m.rig.bones, m.rig.skeleton, m.api.asset, fs.readFileSync(f).equals(GLB)], ['3d', 22, 'vrm', 'rigged', true]);
  assert.ok(!(r.out + r.err + JSON.stringify(m)).includes('secret'));
  // 旁边的记录写着是这家生成的
  calls = []; puts = [];
  const own = put('own.glb', GLB); fs.writeFileSync(path.join(tmp, 'own.json'), JSON.stringify({ api: { provider: 'tripo-studio', asset: MID }, characters: ['Cirra'] }));
  const q2 = await quote(own, 'tripo-studio:rig', '--topology', 'quadruped'); how = { cut: true };
  r = await approve(q2);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual([puts.length, named('tripo_import_model').length, named('tripo_rig_model').length], [0, 0, 1]);
  assert.deepEqual([named('tripo_rig_model')[0].args.source_model_id, 'spec' in named('tripo_rig_model')[0].args, metaOf(r).characters], [MID, false, ['Cirra']]);
  how = { badImport: true }; calls = [];
  assert.match((await approve(await quote(f, 'tripo-studio:rig'))).json.error, /导入失败.*不计费/);
  assert.equal(named('tripo_rig_model').length, 0);
});

test('Tripo 接口、Meshy：参数对；说绑不了的不交；检查没做成照样绑；没有骨架会说', async () => {
  const f = put('hero.glb', GLB);
  let r = await approve(await quote(f, 'tripo:rig', '--skeleton', 'mixamo'));
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual([puts, posts], [[true], [{ url: '/v3/animations/rig-check', input: 'tok' }, { url: '/v3/animations/rig', input: 'tok', model: 'v3.0-20260909', rig_type: 'biped', spec: 'mixamo', out_format: 'glb' }]]);
  posts = []; how = { unfit: true };
  assert.match((await approve(await quote(f, 'tripo:rig'))).json.error, /不适合绑定骨骼.*不计费/);
  assert.equal(posts.length, 1);
  posts = []; how = { noCheck: true, bare: true };
  r = await approve(await quote(f, 'tripo:rig', '--topology', 'avian'));
  assert.deepEqual([r.code, posts[1].model, 'spec' in posts[1], metaOf(r).rig.bones], [0, 'v2.5-20260210', false, 0]);
  assert.match(r.err, /没有检测到骨架/);
  assert.match((await cli('--rig', f, '--model', 'meshy:rig')).json.error, /带贴图/);
  assert.match((await cli('--rig', f, '--model', 'fal:rig')).json.error, /不能绑定骨骼/);
  assert.match((await cli('木屋', '--rig', f, '--model', 'tripo:rig')).json.error, /不用写提示词/);
  assert.match((await cli('--rig', f, '--model', 'tripo:rig', '--ratio', '1:1')).json.error, /--ratio 不能和 --rig/);
  posts = []; how = {};
  const b = Buffer.from(GLB), tex = JSON.parse(b.toString('utf8', 20, 20 + b.readUInt32LE(12))); tex.images = [{ uri: 'x.png' }];
  const t = Buffer.from(JSON.stringify(tex)), pad = Buffer.concat([t, Buffer.alloc((4 - t.length % 4) % 4, 32)]), h = Buffer.from(b.subarray(0, 20)); h.writeUInt32LE(pad.length, 12);
  r = await approve(await quote(put('tex.glb', Buffer.concat([h, pad, b.subarray(20 + b.readUInt32LE(12))])), 'meshy:rig'));
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual([posts[0].url, posts[0].model_url.slice(0, 30), metaOf(r).api.cost], ['/openapi/v1/rigging', 'data:model/gltf-binary;base64,', { amount: 0.1, currency: 'USD', credits: 5 }]);
});

test('页面：打开作品里的模型，选骨骼命名、报价、确认，成品有骨骼；面数太多的不能报价', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const imp = async (name, body) => (await (await fetch(`${srv.base}/api/drafts/import?name=${name}`, { method: 'POST', headers: { Origin: srv.base }, body })).json()).file;
  const small = await imp('hero.glb', makeGlb([0.2, 0.6, 0.4])), big = await imp('big.glb', makeGlb([0.2, 0.3, 0.4], { faces: 1500000 }));
  assert.match((await srv.api('POST', '/api/draw', { kind: 'rig', file: small, model: 'tripo-studio:rig', topology: 'biped' })).text, /先报价/);
  assert.equal((await srv.api('GET', '/api/draw/rig-models?file=../x.glb')).status, 400);
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const p = await b.newPage({ viewport: { width: 900, height: 760 }, reducedMotion: 'reduce', deviceScaleFactor: process.env.SHOTS ? 2 : 1 }), errors = [];
    const shot = n => process.env.SHOTS && p.screenshot({ path: path.join(process.env.SHOTS, n + '.png') });
    p.setDefaultTimeout(60000); p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/drafts');
    const open = f => p.click(`[data-draft="${f}"] .draft-3d`);
    await open(big); await p.click('[data-rig]');
    await p.waitForSelector('[data-rignote].err');
    assert.match(await p.textContent('[data-rignote]'), /150 万面/);
    assert.ok(await p.isDisabled('dialog[open] form button.primary'));
    await shot('面数超限');
    await p.click('dialog[open] form [data-close]'); await p.click('dialog[open] [data-close]');
    await open(small); await p.waitForSelector('[data-view3d=on]'); await shot('模型详情'); await p.click('[data-rig]');
    await p.selectOption('select[name=model]', 'tripo-studio:rig');
    await p.selectOption('select[name=topology]', 'quadruped');
    assert.ok(await p.isHidden('[data-skel]'));
    await p.selectOption('select[name=topology]', 'biped');
    await p.selectOption('select[name=skeleton]', 'vrm');
    await shot('绑定骨骼');
    await p.click('dialog[open] form button.primary');
    await tray(p);
    await p.waitForSelector('[data-ci=approve]');
    assert.match(await p.textContent('[data-ci=approve]'), /绑定骨骼（约 20 积分）/);
    assert.equal(named('tripo_rig_model').length, 0);
    await shot('待确认报价');
    await p.click('[data-ci=approve]');
    await p.click('[data-ci3d]');
    await p.waitForSelector('[data-view3d=on]');
    assert.equal(named('tripo_rig_model')[0].args.spec, 'vrm');
    assert.match(await p.textContent('dialog[open]'), /VRM · 22 根骨骼/);
    assert.equal(await p.locator('[data-rig]').count(), 0);
    await shot('绑定完成');
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
