// 其他工具直接跑出图命令时，ArtLoom 看得到进度（app/tool-jobs.mjs → GET /api/jobs → 创作页的「其他工具」、左下角小卡）。
// 在线接口用本机起的假服务器，不连外网、不花钱
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { dismissToolJob, KEEP_MS, listToolJobs, startToolJob } from '../app/tool-jobs.mjs';
import { startServer, FIXTURE, ROOT, waitFor, tray } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-jobs-test-'));
const settings = path.join(tmp, 'settings.json'), quick = path.join(tmp, 'quick'), ID = 'fakehub:lab/pic-1';
const png = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
const waiting = []; // 假接口扣着没回的请求
let fake, srv;
before(async () => {
  fs.writeFileSync(settings, JSON.stringify({ models: ['fakehub'], providerKeys: { fakehub: 'test-key-0123456789' } }));
  fake = http.createServer((req, res) => {
    req.resume().on('end', () => {
      const out = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.method === 'GET') return out(404, {});
      waiting.push({ ok: () => out(200, { data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }], usage: { cost: 0.03 } }), bad: () => out(400, { error: { message: '内容不合规' } }) });
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '', RECIPE_JIMENG_MODELS: (f => (fs.writeFileSync(f, '{"ok":true,"data":{"items":[]}}'), f))(path.join(tmp, 'jm.json')) });
  fs.mkdirSync(path.join(srv.data, 'providers'), { recursive: true });
  fs.writeFileSync(path.join(srv.data, 'providers', 'fakehub.json'), JSON.stringify({ name: '假接口', protocol: 'openrouter-images', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, keyEnv: 'FAKEHUB_KEY',
    models: [{ id: 'lab/pic-1', name: 'Pic 1', maxRefs: 2, ratios: ['1:1'], resolutions: ['1K'], price: { unit: 'image', byResolution: { '1K': 0.03 }, currency: 'USD', approx: true, checked: '2026-12-29' } }] }));
});
after(async () => { await srv?.stop(); fake?.closeAllConnections(); fake?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const run = (...a) => {
  const c = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...a, '--json', '--from', '桌宠项目'], { env: { ...process.env, RECIPE_DATA: srv.data, RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '' } });
  let out = ''; c.stdout.on('data', d => out += d); c.stderr.resume();
  return { c, end: new Promise(ok => c.on('close', code => ok({ code, json: out.trim() ? JSON.parse(out.trim().split('\n').pop()) : null }))) };
};
const tools = async () => (await srv.api('GET', '/api/jobs')).json.jobs.filter(x => x.kind === 'tool');
const until = (ok, what) => waitFor(tools, { until: ok, what, detail: srv.log });
const quote = async () => (await run('一只猫', '--model', ID, '--ratio', '1:1', '--character', 'Cirra').end).json.resume;
const sent = n => waitFor(() => waiting.length >= n, { what: '请求到了假接口' });

test('出图命令：报价 → 生成中（带进度）→ 完成（带成品）一直是同一条；没同意的续跑不动那条报价', async () => {
  const id = await quote();
  let [x] = await until(l => l.length === 1, '报价列出来');
  assert.deepEqual([x.state, x.from, x.character, x.prompt, x.quote.total, x.endedAt > 0], ['quote', '桌宠项目', 'Cirra', '一只猫', 0.03, true]);
  assert.equal((await run('--resume', id).end).code, 1);
  assert.deepEqual((await tools()).map(y => y.state), ['quote']);
  const r = run('--resume', id, '--approve');
  await sent(1);
  [x] = await until(l => l[0].state === 'running' && l[0].progress, '生成中');
  assert.match(x.step, /假接口/);
  assert.ok(x.progress.elapsed >= 0);
  assert.equal((await srv.api('POST', `/api/jobs/${encodeURIComponent(x.id)}/dismiss`)).status, 400, '在做的不能移除');
  waiting[0].ok();
  const { json } = await r.end;
  const l = await tools();
  assert.equal(l.length, 1);
  assert.deepEqual([l[0].state, l[0].files], ['done', json.kept.map(f => path.relative(srv.data, f).split(path.sep).join('/'))]);
  // 给别的软件看的几项；ArtLoom 没开时用命令看到的是同一份
  const f = l[0].files[0];
  assert.deepEqual([l[0].link, l[0].seen], [`#/drafts/${encodeURIComponent(f)}`, false]);
  assert.ok(l[0].title.startsWith(l[0].from) && !l[0].title.includes(l[0].prompt), l[0].title);
  const cli = JSON.parse((await promisify(execFile)(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '--jobs', '--json'], { env: { ...process.env, RECIPE_DATA: srv.data } })).stdout);
  assert.equal(cli.schema, 1);
  assert.deepEqual(cli.jobs, l);
  await srv.api('POST', `/api/jobs/${encodeURIComponent(l[0].id)}/seen`);
  assert.equal((await tools())[0].seen, true);
  assert.equal((await srv.api('POST', `/api/jobs/${encodeURIComponent(l[0].id)}/dismiss`)).status, 200);
  assert.deepEqual(await tools(), []);
  assert.ok(fs.existsSync(json.kept[0]), '只从列表移除，成品不动');
});

test('--jobs --json：没有任务也输出空表、退出码 0，不写任何文件（别的软件会每分钟跑一次）', async () => {
  const data = fs.mkdtempSync(path.join(tmp, 'none-')), q = path.join(tmp, 'none-quick');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '--jobs', '--json'], { env: { ...process.env, RECIPE_DATA: data, RECIPE_SETTINGS: settings, RECIPE_QUICK: q }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { ok: true, schema: 1, jobs: [] });
  assert.deepEqual([fs.readdirSync(data), fs.existsSync(q)], [[], false]);
});

test('失败写明原因；命令中途被关掉显示已中断，不一直「生成中」', async () => {
  let n = waiting.length;
  const a = run('--resume', await quote(), '--approve');
  await sent(n + 1); waiting[n].bad(); await a.end;
  let [x] = await tools();
  assert.equal(x.state, 'failed'); assert.match(x.error, /内容不合规/);
  await srv.api('POST', `/api/jobs/${encodeURIComponent(x.id)}/dismiss`);
  n = waiting.length;
  const b = run('--resume', await quote(), '--approve');
  await sent(n + 1);
  await until(l => l[0]?.state === 'running', '生成中');
  b.c.kill('SIGKILL'); await b.end;
  [x] = await until(l => l[0].state !== 'running', '认出中断');
  assert.equal(x.state, 'failed'); assert.match(x.error, /已中断.*不确定是否已计费/); assert.equal(x.progress, null);
  await srv.api('POST', `/api/jobs/${encodeURIComponent(x.id)}/dismiss`);
});

test('ArtLoom 自己发起的不重复列；参数写错的不列', async () => {
  const q = await srv.api('POST', '/api/draw', { prompt: 'x', model: ID, ratio: '1:1', quote: true, origin: { kind: 'create' } });
  await waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + q.json.job)).json, { until: j => j.state === 'quote', what: '报价', detail: srv.log });
  assert.equal((await run('猫', '--model', ID, '--ratio', '7:3').end).code, 1);
  assert.deepEqual(await tools(), []);
});

test('读的时候：进程没了算中断，已提交的能取回；同一单留在做的；太久的不列、下次开始时清掉', () => {
  const data = fs.mkdtempSync(path.join(tmp, 'd-')), dir = path.join(data, 'drafts', '_running'), now = Date.now();
  const put = (id, o) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ pid: process.pid, from: 'p', state: 'running', startedAt: now, beatAt: now, ...o })); };
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  put('a', { pid: gone, online: true, submitted: true, resume: 'R1' });
  put('b', { beatAt: now - 11 * 60e3 }); // 进程号还在，但很久没更新：是别的程序
  put('c', { state: 'quoting', pid: gone });
  put('d', { resume: 'R2' }); put('e', { resume: 'R2', state: 'failed', error: '这一单正在处理', endedAt: now + 5 });
  put('f', { state: 'done', files: [], endedAt: now - KEEP_MS - 1, startedAt: 0, beatAt: now - KEEP_MS - 1 });
  put('g', { state: 'quote', endedAt: now - 3 * 3600e3 });
  const by = Object.fromEntries(listToolJobs(data, now).map(x => [x.id.slice(5), x]));
  assert.deepEqual(Object.keys(by).sort(), ['a', 'b', 'd']);
  assert.deepEqual([by.a.state, by.a.fetchable, by.b.state, by.b.fetchable, by.d.state], ['failed', true, 'failed', false, 'running']);
  assert.throws(() => dismissToolJob(data, 'tool:e'), /正在进行/);
  const j = startToolJob(data, { from: 'p', resume: 'R1' }); // 取回那一单：接着上面中断的
  assert.ok(!fs.existsSync(path.join(dir, 'a.json')) && !fs.existsSync(path.join(dir, 'f.json')) && fs.existsSync(path.join(dir, 'd.json')));
  for (let i = 0; i < 50; i++) j.progress({ startedAt: now, label: '第 ' + i });
  j.end('done', { files: [path.join(data, 'drafts', 'p', 'x.png'), path.join(tmp, 'outside.png')] });
  const r = listToolJobs(data).find(x => x.state === 'done');
  assert.deepEqual([r.files, r.progress], [['drafts/p/x.png'], null]);
});

test('页面：打开 ArtLoom 就看到正在做的；别的页面左下角有小卡；做好了点「查看」打开成品', { skip: !chromium && '没装 playwright' }, async () => {
  const n = waiting.length, r = run('--resume', await quote(), '--approve');
  await sent(n + 1);
  const b = await chromium.launch();
  try {
    const p = await b.newPage({ viewport: { width: 1440, height: 900 } }), errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base);
    const row = p.locator('[data-tooljobs] .task-row');
    await tray(p);
    await row.getByText('生成中').waitFor();
    assert.match(await row.innerText(), /桌宠项目[\s\S]*Pic 1[\s\S]*一只猫/);
    assert.ok(await p.locator('#draw-card').isHidden(), '这一页已经列着，小卡不重复');
    await p.evaluate(() => { location.hash = '#/characters'; });
    await p.locator('#draw-card').getByText('桌宠项目').waitFor();
    await p.locator('#draw-card .dc-go').click();
    await tray(p);
    await row.waitFor();
    waiting[n].ok(); await r.end;
    await row.getByText('已完成').waitFor();
    await row.getByRole('button', { name: '查看' }).click();
    await p.locator('dialog[open]').getByText('一只猫').first().waitFor();
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
