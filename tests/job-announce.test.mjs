// 生成做完主动告诉登记过的软件（app/job-announce.mjs）：页面发起的、批量转换、出图命令各发一次；报价、停下的不发；接收端坏了不影响出图。
// 本机 ComfyUI 的在 tests/comfy-progress.test.mjs。在线接口用本机假服务器，不连外网、不花钱
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { finishedEvent, readListeners } from '../app/job-announce.mjs';
import { startServer, fakeListener, FIXTURE, ROOT, waitFor } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'announce-test-'));
const settings = path.join(tmp, 'settings.json'), ID = 'fakehub:lab/pic-1', PROMPT = '戴草帽的橘猫';
const png = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
let bad = false, fake, srv, ear;
before(async () => {
  fs.writeFileSync(settings, JSON.stringify({ models: ['fakehub'], providerKeys: { fakehub: 'test-key-0123456789' } }));
  fake = http.createServer((req, res) => req.resume().on('end', () => {
    const out = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.method === 'GET') return out(404, {});
    return bad ? out(400, { error: { message: `内容不合规：${PROMPT}` } }) : out(200, { data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }], usage: { cost: 0.03 } });
  }));
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  ear = await fakeListener(tmp);
  srv = await startServer({ ...env(), ...ear.env });
  fs.mkdirSync(path.join(srv.data, 'providers'), { recursive: true });
  fs.writeFileSync(path.join(srv.data, 'providers', 'fakehub.json'), JSON.stringify({ name: '假接口', protocol: 'openrouter-images', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, keyEnv: 'FAKEHUB_KEY',
    models: [{ id: 'lab/pic-1', name: 'Pic 1', maxRefs: 2, ratios: ['1:1'], resolutions: ['1K'], price: { unit: 'image', byResolution: { '1K': 0.03 }, currency: 'USD', approx: true, checked: '2026-12-29' } }] }));
});
after(async () => { await srv?.stop(); ear?.close(); fake?.closeAllConnections(); fake?.close(); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
const jm = path.join(tmp, 'jm.json');
fs.writeFileSync(jm, '{"ok":true,"data":{"items":[]}}');
const env = () => ({ RECIPE_SETTINGS: settings, RECIPE_QUICK: path.join(tmp, 'quick'), NODE_USE_ENV_PROXY: '', RECIPE_JIMENG_MODELS: jm });
const run = (args, extra = ear.env) => new Promise(ok => {
  const t = Date.now(), c = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args, '--json', '--from', '桌宠项目'], { env: { ...process.env, RECIPE_DATA: srv.data, ...env(), ...extra } });
  let out = ''; c.stdout.on('data', d => out += d); c.stderr.resume();
  c.on('close', code => ok({ code, out, json: JSON.parse(out), ms: Date.now() - t }));
});
const quote = async extra => (await run([PROMPT, '--model', ID, '--ratio', '1:1'], extra)).json.resume;
const heard = n => waitFor(() => ear.got.length >= n, { what: `收到 ${n} 条`, timeout: 20000, detail: () => JSON.stringify(ear.got) + srv.log() });

test('出图命令：完成、失败各发一条，编号和 /api/jobs 一致；只报价不发；内容里没有提示词', async () => {
  ear.got.length = 0;
  const a = await quote();
  assert.equal(ear.got.length, 0, '只报价不发');
  const r = await run(['--resume', a, '--approve']);
  assert.equal(r.code, 0);
  assert.equal(r.out.trim().split('\n').length, 1, '标准输出还是那一份 JSON');
  assert.equal(ear.got.length, 1, '命令退出时已经收到');
  const [g] = ear.got, { jobs } = (await srv.api('GET', '/api/jobs')).json;
  assert.deepEqual([g.method, g.headers.authorization, g.headers['content-type'], g.headers.origin], ['POST', 'Bearer tok-123', 'application/json', undefined]);
  assert.deepEqual([g.schema, g.event, g.job.state, g.job.from, g.job.files.length], [1, 'job.finished', 'done', '桌宠项目', 1]);
  const same = jobs.find(x => x.id === g.job.id);
  for (const k of Object.keys(g.job)) assert.deepEqual(g.job[k], same[k], k);
  bad = true;
  const f = await run(['--resume', await quote(), '--approve']);
  bad = false;
  assert.match(g.job.link, /^#\//);
  assert.equal(f.code, 1);
  assert.equal(ear.got.length, 2);
  assert.equal(ear.got[1].job.state, 'failed');
  assert.match(ear.got[1].job.error, /内容不合规/);
  for (const x of ear.got) assert.ok(!x.body.includes(PROMPT) && !('prompt' in x.job), x.body);
});

test('页面发起的由后台发一条，出图命令不再发一遍；只报价不发；批量转换整批一条', async () => {
  ear.got.length = 0;
  const wait = id => waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + id)).json, { until: j => j.state !== 'running', what: '出完', detail: srv.log });
  const draw = async b => { const r = await srv.api('POST', '/api/draw', { origin: { kind: 'create' }, ...b }); assert.equal(r.status, 200, r.text); return r.json.job; };
  const q = await wait(await draw({ prompt: PROMPT, model: ID, ratio: '1:1', quote: true }));
  const id = await draw({ resume: q.result.resume, approve: true });
  const j = await wait(id);
  assert.equal(j.state, 'done', JSON.stringify(j));
  await heard(1);
  assert.deepEqual(ear.got.map(x => [x.job.id, x.job.kind, x.job.state]), [['draw:' + id, 'create', 'done']]);
  const src = (await srv.api('POST', '/api/recipes/convert__pixel/sources', { filename: 'a.png', dataBase64: png.toString('base64') })).json.key;
  const b = (await srv.api('POST', '/api/recipes/convert__pixel/batch', { sources: [src] })).json;
  await heard(2);
  await new Promise(r => setTimeout(r, 300)); // 有没有多发的
  assert.deepEqual(ear.got.map(x => x.job.id), ['draw:' + id, 'batch:' + b.id]);
  for (const x of ear.got) assert.ok(!x.body.includes(PROMPT), x.body);
});

test('接收端没人听、收了不回：输出和退出码不变，最多晚 1 秒', async () => {
  const none = await run(['--resume', await quote(), '--approve'], {});
  const dead = await fakeListener(tmp); dead.close();
  const slow = await fakeListener(tmp, { hang: true });
  try {
    for (const [what, x] of [['没人听', dead], ['不回', slow]]) {
      const r = await run(['--resume', await quote(), '--approve'], x.env);
      assert.deepEqual([r.code, Object.keys(r.json)], [0, Object.keys(none.json)], what);
      assert.ok(r.ms < none.ms + 3000, `${what}：${r.ms} 毫秒，平常 ${none.ms}`); // 机器忙时留余量
    }
    assert.equal(slow.got.length, 1, '不重试');
  } finally { slow.close(); }
});

test('登记文件：读不懂的、不是这台电脑的、进程不在的跳过，不删；提示词、多行报错不带出去', async () => {
  const x = await fakeListener(tmp);
  try {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    x.put('b', '{坏的'); x.put('c', { url: 'http://example.com:80/' }); x.put('d', { url: 'http://127.0.0.1:80@example.com/' }); x.put('e', { url: 'https://127.0.0.1:5000/' });
    x.put('f', { token: 'a\r\nX: 1' }); x.put('g', { pid: gone }); x.put('h', { schema: 2 }); x.put('i', { pid: undefined, token: 'ok' });
    const n = fs.readdirSync(x.dir).length;
    assert.deepEqual(readListeners(x.dir).map(y => y.token).sort(), ['ok', 'tok-123']);
    assert.equal(fs.readdirSync(x.dir).length, n);
    assert.deepEqual(readListeners(path.join(tmp, '没有')), []);
  } finally { x.close(); }
  const e = finishedEvent({ id: 'a', state: 'failed', prompt: '一只猫', error: '不行：一只猫\n第二行', seen: false, title: '' });
  assert.deepEqual(e.job, { id: 'a', state: 'failed', error: '不行：…' });
});
