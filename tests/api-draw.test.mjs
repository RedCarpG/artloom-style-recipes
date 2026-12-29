// 在线接口（app/providers.mjs）接进出图命令、模型页、出图条：填 key → 勾上 → 报价（不发出图请求）→ 同意了才出 → 图进草稿、能记进配方。
// 接口用本机起的假服务器（数据文件夹的 providers/ 里加一家，地址指过来），不连外网、不花钱
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startServer, FIXTURE, ROOT, waitFor } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'api-draw-test-'));
const settings = path.join(tmp, 'settings.json'), quick = path.join(tmp, 'quick');
const KEY = 'test-key-0123456789', REF = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
const png = fs.readFileSync(REF);
const RID = 'silver-blue__painterly-splash__jimeng';
const calls = []; // 假接口收到的出图请求
let failAt = 0, fake, srv;
before(async () => {
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'], custom: 1 }));
  fake = http.createServer((req, res) => {
    let b = '';
    req.on('data', d => b += d).on('end', () => {
      const out = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.method === 'GET') return out(404, {}); // 查单价：没有，用档案里写的
      calls.push({ url: req.url, key: req.headers.authorization, body: JSON.parse(b) });
      if (failAt && calls.length >= failAt) return out(401, { error: { message: `bad key ${KEY}` } });
      out(200, { data: [{ b64_json: Buffer.concat([png, Buffer.from('n' + calls.length)]).toString('base64'), media_type: 'image/png' }], usage: { cost: 0.03 } });
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, OPENROUTER_API_KEY: '', GEMINI_API_KEY: '', NODE_USE_ENV_PROXY: '',
    RECIPE_JIMENG_MODELS: (f => (fs.writeFileSync(f, JSON.stringify({ ok: true, data: { items: [] } })), f))(path.join(tmp, 'jm.json')) });
  fs.mkdirSync(path.join(srv.data, 'providers'), { recursive: true });
  fs.writeFileSync(path.join(srv.data, 'providers', 'fakehub.json'), JSON.stringify({ name: '假接口', protocol: 'openrouter-images', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, keyEnv: 'FAKEHUB_KEY',
    models: [{ id: 'lab/pic-1', name: 'Pic 1', maxRefs: 2, ratios: ['1:1', '16:9'], resolutions: ['1K', '2K'], single: true, price: { unit: 'image', byResolution: { '1K': 0.03, '2K': 0.05 }, currency: 'USD', approx: true, checked: '2026-12-29' } }, { id: 'lab/pic-2', single: true }] }));
});
after(async () => { await srv?.stop(); fake?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const ID = 'fakehub:lab/pic-1';
const waitJob = id => waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + id)).json, { until: j => j.state !== 'running', what: '出图任务', detail: srv.log });
const draw = async b => { const r = await srv.api('POST', '/api/draw', b); assert.equal(r.status, 200, r.text); return waitJob(r.json.job); };
const cli = (...a) => new Promise(ok => { // 不用 spawnSync：假接口在这个进程里，要能回话
  const c = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...a, '--json', '--from', 'test'], { env: { ...process.env, RECIPE_DATA: srv.data, RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '' } });
  let out = '', err = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
  c.on('close', code => ok({ code, err, out, json: JSON.parse(out.trim().split('\n').pop()) }));
});

test('没填 key：模型页说没填，出图的下拉框里没有；填了就能用，key 不回给页面、别的设置不动', async () => {
  const c0 = (await srv.api('GET', '/api/draw/choices')).json.choices.find(c => c.id === 'fakehub');
  assert.deepEqual([c0.engine, c0.chosen, c0.status.state], ['api', false, 'bad']);
  assert.ok(!(await srv.api('GET', '/api/draw/models')).json.some(m => m.engine === 'api'));
  assert.equal((await srv.api('POST', '/api/providers/fakehub/key', { key: 'a b' })).status, 400);
  assert.equal((await srv.api('POST', '/api/providers/nope/key', { key: KEY })).status, 400);
  const r = await srv.api('POST', '/api/providers/fakehub/key', { key: ` ${KEY} ` });
  assert.equal(r.status, 200, r.text);
  assert.ok(!r.text.includes(KEY), '回答里不带 key');
  const s = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.deepEqual([s.providerKeys.fakehub, s.models, s.custom], [KEY, ['jimeng', 'fakehub'], 1]);
  const m = (await srv.api('GET', '/api/draw/models')).json.find(x => x.id === ID);
  assert.deepEqual([m.name, m.providerName, m.caps.maxRefs, m.caps.count, m.caps.defaultResolution], ['Pic 1', '假接口', 2, [1, 4], '1K']);
  assert.ok(!(await srv.api('GET', '/api/library')).text.includes(KEY));
});

test('报价不发出图请求；没同意不出；同意了出两张、进草稿、能记进配方；同一份报价不能出两次', async () => {
  const req = { prompt: '一只猫', model: ID, ratio: '16:9', resolution: '2K', count: 2, refs: ['characters/Cirra/refs/cirra_shared_portrait-front.png'], name: 'cat' };
  assert.match((await srv.api('POST', '/api/draw', req)).text, /先报价/);
  const q = await draw({ ...req, quote: true });
  assert.equal(q.state, 'quote', JSON.stringify(q));
  const { quote, resume } = q.result;
  assert.deepEqual([quote.engine, quote.total, quote.currency, quote.approx, quote.count], ['api', 0.1, 'USD', true, 2]);
  assert.equal(calls.length, 0, '报价没发出图请求');
  assert.match((await srv.api('POST', '/api/draw', { resume, maxCredits: 99 })).text, /同意了再出/);
  const d = await draw({ resume, approve: true });
  assert.equal(d.state, 'done', JSON.stringify(d));
  assert.equal(d.result.files.length, 2);
  assert.equal(calls.length, 2, '一次一张，问两次');
  assert.deepEqual([calls[0].key, calls[0].body.aspect_ratio, calls[0].body.resolution, calls[0].body.input_references.length, calls[0].body.n], ['Bearer ' + KEY, '16:9', '2K', 1, undefined]);
  const meta = JSON.parse(fs.readFileSync(path.join(srv.data, d.result.files[0].replace(/\.png$/, '.json')), 'utf8'));
  assert.equal(meta.model, ID);
  assert.deepEqual(meta.api.cost, { amount: 0.06, currency: 'USD' });
  const log = fs.readFileSync(path.join(srv.data, 'drafts', 'log.jsonl'), 'utf8');
  assert.ok(!log.includes(KEY) && !JSON.stringify(meta).includes(KEY));
  const again = await draw({ resume, approve: true });
  assert.equal(again.state, 'failed');
  assert.match(again.error, /重新报价/);
  assert.equal(calls.length, 2, '没再花一次钱');
  const how = { model: ID, params: { ratio: '16:9', resolution: '2K' } };
  const v = JSON.parse(fs.readFileSync(path.join(srv.data, 'recipes', RID, 'recipe.json'), 'utf8')).versions.at(-1).id;
  const saved = await srv.api('POST', `/api/recipes/${RID}/runs/from-drafts`, { files: d.result.files, version: v, model: ID, how });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.json[0].how, how);
});

test('命令行：没同意退出码 10；比例、参考图、张数不对先说；没列的模型也能报（价钱不确定）', async () => {
  const q = await cli('猫', '--model', ID, '--ratio', '1:1');
  assert.equal(q.code, 10, q.err);
  assert.match(q.json.error, /约 \$0\.03.*--approve/s);
  assert.match((await cli('--resume', q.json.resume)).json.error, /--approve/);
  assert.match((await cli('猫', '--model', ID, '--ratio', '1:1', '--approve')).json.error, /先报价/);
  assert.match((await cli('猫', '--model', ID, '--ratio', '3:4')).json.error, /没有 3:4/);
  assert.match((await cli('猫', '--model', ID, '--ratio', '1:1', '--count', '5')).json.error, /最多 4 张/);
  assert.match((await cli('猫', '--model', ID, '--ratio', '1:1', '--ref', REF, '--ref', REF, '--ref', REF)).json.error, /最多 2 张/);
  assert.match((await cli('猫', '--model', 'fakehub:lab/new', '--ratio', '1:1', '--quote')).json.message, /价钱不确定/);
  assert.match((await cli('猫', '--model', 'openrouter:x/y', '--ratio', '1:1')).json.error, /没选/);
});

test('第二张没成：第一张照样给；一张都没成报那家的原话，里面不带 key', async () => {
  const quote = async () => (await cli('猫', '--model', ID, '--ratio', '1:1', '--count', '2')).json.resume;
  let id = await quote();
  failAt = calls.length + 2;
  const r = await cli('--resume', id, '--approve');
  assert.equal(r.code, 0, r.out);
  assert.equal(r.json.files.length, 1);
  assert.match(r.err, /只出好 1 张/);
  assert.ok(!(r.err + r.out).includes(KEY));
  id = await quote(); failAt = 1;
  const bad = await cli('--resume', id, '--approve');
  assert.equal(bad.code, 1);
  assert.match(bad.json.error, /401.*bad key/);
  assert.ok(!(bad.err + bad.out).includes(KEY));
  failAt = 0;
});

test('删掉 key：出图的下拉框里就没有了', async () => {
  assert.equal((await srv.api('POST', '/api/providers/fakehub/key', { key: '' })).status, 200);
  assert.ok(!(await srv.api('GET', '/api/draw/models')).json.some(m => m.engine === 'api'));
});
