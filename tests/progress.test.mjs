// 出图进度（即梦每几秒问一次状态、ArtLoom 把 @progress 行变成进度条）和 ComfyUI 闲置自动释放
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { startServer, FIXTURE, ROOT, waitFor } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'progress-test-'));
const PNG = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('出图命令：即梦接着出报过价的单，每次问状态都报进度（排队 → 生成中 → 下载），按以前的用时估', () => {
  const quick = path.join(tmp, 'quick'), data = path.join(tmp, 'data');
  fs.cpSync(FIXTURE, data, { recursive: true });
  fs.mkdirSync(path.join(quick, 'pending'), { recursive: true });
  const settings = path.join(tmp, 'draw-settings.json');
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
  // 以前出过三单：50、60、70 秒，估 60 秒；别的模型的不算
  fs.mkdirSync(path.join(data, 'drafts'), { recursive: true });
  fs.writeFileSync(path.join(data, 'drafts', 'log.jsonl'), [50, 60, 70].map(s => JSON.stringify({ status: 'done', model: 'jimeng', jimengModel: 'seedream_5.5', resolution: '2K', seconds: s }))
    .concat(JSON.stringify({ status: 'done', model: 'qwen-image-2.1-turbo', seconds: 5 })).join('\n') + '\n');
  // 报价在以前某天、隔天才点出图：那天的文件夹还没有（报价不建文件夹），出图命令要自己建好再下载。
  // 用固定的过去日期，别用「今天」：过了零点时这条测试才会暴露这个问题。
  // 报价单里记的还是以前的 tmp/quick/<日期>：出好的图照样放进草稿 drafts/<来源>/<报价那天>/
  const out = path.join(data, 'drafts', 'ArtLoom', '2020-01-01');
  fs.writeFileSync(path.join(quick, 'pending', 'sub-1.json'), JSON.stringify({ projectId: 'p1', nodeId: 'n1', submitId: 'sub-1', need: 6,
    job: { model: 'jimeng', engine: 'jimeng', jimengModel: 'seedream_5.5', resolution: '2K', ratio: '1:1', prompt: '测试', refs: [], count: 1, out: path.join(quick, '2020-01-01'), base: 't' },
    record: { id: 't', model: 'jimeng', prompt: '测试', ratio: '1:1' } }));
  // 假的即梦 CLI：问状态第 1 次排队、第 2 次生成中、第 3 次出好；调过的命令记下来
  const calls = path.join(tmp, 'calls.jsonl'), cli = path.join(tmp, 'fake-jimeng.mjs');
  fs.writeFileSync(cli, `
import fs from 'node:fs';
const a = process.argv.slice(2), calls = ${JSON.stringify(calls)};
fs.appendFileSync(calls, JSON.stringify(a) + '\\n');
const say = o => { console.log(JSON.stringify(o)); process.exit(0); };
const cmd = a.slice(0, 2).join(' ');
if (cmd === 'node confirm') say({ ok: true, data: { creditConfirmationToken: 'tok' } });
if (cmd === 'node run') say({ ok: true, data: {} });
if (cmd === 'operation status') {
  const n = fs.readFileSync(calls, 'utf8').split('\\n').filter(l => l.includes('"status"')).length;
  say({ ok: true, data: { state: n === 1 ? 'pending' : n === 2 ? 'running' : 'succeeded',
    resources: n >= 3 ? [{ resourceId: 'r1', state: 'succeeded', width: 1, height: 1, format: 'png' }] : [] } });
}
if (cmd === 'resource download') { fs.copyFileSync(${JSON.stringify(PNG)}, a[a.indexOf('--output') + 1]); say({ ok: true, data: {} }); }
console.log(JSON.stringify({ ok: false, error: { message: '假 CLI 不认识：' + a.join(' ') } })); process.exit(1);
`);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '--resume', 'sub-1', '--max-credits', '6', '--json'], {
    encoding: 'utf8', env: { ...process.env, RECIPE_QUICK: quick, RECIPE_JIMENG: cli, RECIPE_JIMENG_POLL_MS: '10', RECIPE_DATA: data, RECIPE_SETTINGS: settings } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout.trim().split('\n').pop()).ok, true);
  const used = fs.readFileSync(calls, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(used.filter(c => c[0] === 'operation' && c[1] === 'status').length, 3);
  assert.ok(!used.some(c => c[1] === 'wait'), '不再用一直挡着的 operation wait');
  assert.equal(used.filter(c => c[1] === 'run').length, 1, '问状态不会重复提交');
  const prog = r.stderr.split(/\r?\n/).filter(l => l.startsWith('@progress ')).map(l => JSON.parse(l.slice(10)));
  assert.deepEqual(prog.map(p => p.stage), ['pending', 'running', 'download']);
  assert.equal(prog[0].estimate, 60, '按同模型、同分辨率以前出好的中位数估');
  assert.ok(prog.every(p => p.startedAt > 0));
  assert.match(r.stderr, /即梦：排队中/);
  assert.match(r.stderr, /即梦：生成中/);
  assert.ok(fs.existsSync(path.join(out, 't.png')));
});

test('接口：出图任务带进度（@progress 行不进日志，带上已经多少秒）；出完就没有进度了；/api/busy 数正在出的', async () => {
  const quick = path.join(tmp, 'quick2'), flag = path.join(tmp, 'go'), fake = path.join(tmp, 'fake-draw.mjs');
  const cliModels = path.join(tmp, 'jm.json'), settings = path.join(tmp, 'settings2.json');
  fs.writeFileSync(cliModels, JSON.stringify({ ok: true, data: { items: [{ type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5',
    modes: [{ name: 'i2i', flags: [{ flag: '--ratio', values: ['1:1'] }, { flag: '--resolution', values: ['2K'], defaultValue: '2K' }, { flag: '--count', min: 1, max: 4 }], references: { min: 1, max: 10 } }] }] } }));
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
  fs.writeFileSync(fake, `
import fs from 'node:fs';
console.error('已提交，等即梦出图……');
console.error('@progress ' + JSON.stringify({ startedAt: Date.now() - 12000, stage: 'running', label: '即梦生成中', estimate: 60 }));
const t = setInterval(() => { if (!fs.existsSync(${JSON.stringify(flag)})) return; clearInterval(t);
  console.log(JSON.stringify({ ok: true, needsApproval: true, quote: { engine: 'jimeng', credits: 1 }, resume: 'x' })); }, 20);
`);
  const srv = await startServer({ RECIPE_DRAW: fake, RECIPE_QUICK: quick, RECIPE_JIMENG_MODELS: cliModels, RECIPE_SETTINGS: settings });
  try {
    const post = await srv.api('POST', '/api/draw', { prompt: 'x', model: 'jimeng:seedream_5.5', ratio: '1:1', quote: true });
    assert.equal(post.status, 200, post.text);
    const { job } = post.json;
    const get = async () => (await srv.api('GET', '/api/draw/jobs/' + job)).json;
    let j = await waitFor(get, { until: x => x.progress, what: '出图任务报进度', detail: srv.log });
    assert.equal(j.state, 'running');
    assert.equal(j.progress.label, '即梦生成中');
    assert.ok(j.progress.elapsed >= 12 && j.progress.elapsed < 30, JSON.stringify(j.progress));
    assert.deepEqual(j.log, ['已提交，等即梦出图……'], '进度行不进日志');
    assert.deepEqual((await srv.api('GET', '/api/busy')).json, { draw: 1, comfy: 0, batch: 0, download: 0, plugin: 0, running: 1 }, '重启前问的：有一个图在出');
    fs.writeFileSync(flag, '');
    j = await waitFor(get, { until: x => x.state !== 'running', what: '报价结束', detail: srv.log });
    assert.equal(j.state, 'quote');
    assert.equal(j.progress, null);
    assert.equal((await srv.api('GET', '/api/busy')).json.running, 0, '等报价不算在出图');
  } finally { await srv.stop(); }
});

test('ComfyUI 闲置自动释放：闲够设定的分钟才释放一次；有活、刚出过图、设成 0 都不动', async () => {
  // 假的 ComfyUI：队列、历史可改，记下 /free
  const st = { running: [], lastJob: 0, frees: 0 };
  const fakeComfy = http.createServer((req, res) => {
    const send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.url === '/queue') return send({ queue_running: st.running, queue_pending: [] });
    if (req.url.startsWith('/history')) return send(st.lastJob ? { a: { status: { messages: [['execution_success', { timestamp: st.lastJob }]] } } } : {});
    if (req.url === '/free') { st.frees++; return send({}); }
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    res.statusCode = 404; res.end();
  });
  await new Promise(r => fakeComfy.listen(0, '127.0.0.1', r));
  const settings = path.join(tmp, 'settings3.json');
  fs.writeFileSync(settings, JSON.stringify({ models: ['qwen-image-2.1-turbo'] }));
  const srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_JIMENG_MODELS: path.join(tmp, 'none.json'), RECIPE_COMFY_STOP_DRYRUN: '1' });
  try {
    // 模型档案指到假的 ComfyUI（不碰这台电脑真开着的那个）
    const prof = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', 'qwen-image-2.1-turbo.json'), 'utf8'));
    prof.comfy = { ...prof.comfy, url: `http://127.0.0.1:${fakeComfy.address().port}`, home: tmp };
    fs.writeFileSync(path.join(srv.data, 'models', 'qwen-image-2.1-turbo.json'), JSON.stringify(prof));
    const check = async now => (await srv.api('POST', '/api/comfy/idle-check', { now })).json.freed;
    const T = Date.now();
    st.lastJob = T - 30 * 60e3;
    assert.equal(await check(T), true, '最近一单 30 分钟前：释放');
    assert.equal(st.frees, 1);
    assert.equal(await check(T + 60e3), null, '释放过了、又没新活：不再释放');
    st.lastJob = T + 2 * 60e3;
    assert.equal(await check(T + 10 * 60e3), null, '新出了一单，才闲 8 分钟');
    st.running = [['x']];
    assert.equal(await check(T + 30 * 60e3), null, '队列里有活');
    st.running = [];
    assert.equal(await check(T + 40 * 60e3), null, '刚看到在出图，从那时算才闲 10 分钟');
    assert.equal(await check(T + 51 * 60e3), true);
    assert.equal(st.frees, 2);
    const status = (await srv.api('GET', '/api/comfy/status')).json;
    assert.equal(status.idleFreeMinutes, 20);
    assert.ok(status.autoFreedAt > 0);
    fs.writeFileSync(settings, JSON.stringify({ models: ['qwen-image-2.1-turbo'], comfyIdleFreeMinutes: 0, comfyIdleStopMinutes: 0 }));
    st.lastJob = T + 52 * 60e3;
    assert.equal(await check(T + 200 * 60e3), null, '设成 0 不自动释放');
    assert.equal(st.frees, 2);
  } finally { await srv.stop(); fakeComfy.close(); }
});

// 假的 ComfyUI（队列、历史可改，记下 /free）+ 一个指到它的 ArtLoom。关闭用 RECIPE_COMFY_STOP_DRYRUN 当作关了，不去杀进程
async function fakeComfySetup(name, settingsObj) {
  const st = { running: [], lastJob: 0, frees: 0, queueAsks: 0, busyOnAsk: 0 };
  const fakeComfy = http.createServer((req, res) => {
    const send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.url === '/queue') { st.queueAsks++; return send({ queue_running: st.busyOnAsk && st.queueAsks >= st.busyOnAsk ? [['x']] : st.running, queue_pending: [] }); }
    if (req.url.startsWith('/history')) return send(st.lastJob ? { a: { status: { messages: [['execution_success', { timestamp: st.lastJob }]] } } } : {});
    if (req.url === '/free') { st.frees++; return send({}); }
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    res.statusCode = 404; res.end();
  });
  await new Promise(r => fakeComfy.listen(0, '127.0.0.1', r));
  const settings = path.join(tmp, name);
  const writeSettings = o => fs.writeFileSync(settings, JSON.stringify({ models: ['qwen-image-2.1-turbo'], ...o }));
  writeSettings(settingsObj);
  const srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_JIMENG_MODELS: path.join(tmp, 'none.json'), RECIPE_COMFY_STOP_DRYRUN: '1' });
  const prof = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', 'qwen-image-2.1-turbo.json'), 'utf8'));
  prof.comfy = { ...prof.comfy, url: `http://127.0.0.1:${fakeComfy.address().port}`, home: tmp };
  fs.writeFileSync(path.join(srv.data, 'models', 'qwen-image-2.1-turbo.json'), JSON.stringify(prof));
  const check = async now => (await srv.api('POST', '/api/comfy/idle-check', { now })).json;
  return { st, srv, check, writeSettings, close: async () => { await srv.stop(); fakeComfy.close(); } };
}

test('ComfyUI 闲置自动关闭：闲够 60 分钟关掉；释放过照样关；有活、关之前又来活、设成 0 都不关', async () => {
  const f = await fakeComfySetup('settings-stop.json', {});
  const { st, check } = f;
  try {
    const T = Date.now();
    st.lastJob = T - 30 * 60e3;
    let r = await check(T);
    assert.equal(r.freed, true, '30 分钟：先释放');
    assert.equal(r.stopped, null, '还没到 60 分钟，不关');
    r = await check(T + 29 * 60e3);
    assert.equal(r.stopped, null, '59 分钟：不关');
    r = await check(T + 31 * 60e3);
    assert.equal(r.stopped, true, '61 分钟：刚释放过也照样关');
    assert.equal(r.freed, null, '关了就不再释放');
    let status = (await f.srv.api('GET', '/api/comfy/status')).json;
    assert.equal(status.idleStopMinutes, 60);
    assert.ok(status.autoStoppedAt > 0);
    assert.equal(status.local, true, '选了带工作流的本地模型');
    assert.equal((await check(T + 40 * 60e3)).stopped, null, '关过了、又没新活：不再关');

    // 有活：队列里有，不关；从看到有活的时候重新算
    st.lastJob = T + 50 * 60e3;
    st.running = [['x']];
    assert.equal((await check(T + 200 * 60e3)).stopped, null, '队列里有活');
    st.running = [];
    assert.equal((await check(T + 230 * 60e3)).stopped, null, '刚看到在出图，从那时算才闲 30 分钟');
    // 关之前再看一次队列：这时来了活，不关
    st.busyOnAsk = st.queueAsks + 2;
    assert.equal((await check(T + 270 * 60e3)).stopped, null, '关之前再确认时队列里有活了');
    assert.equal(st.queueAsks, st.busyOnAsk, '确实又问了一次队列');
    st.busyOnAsk = 0;
    assert.equal((await check(T + 300 * 60e3)).stopped, null, '再确认时看到的活也算，从那时重新算');
    assert.equal((await check(T + 331 * 60e3)).stopped, true);

    // 设成 0 不关（释放照样按 20 分钟）
    f.writeSettings({ comfyIdleStopMinutes: 0 });
    st.lastJob = T + 400 * 60e3;
    r = await check(T + 600 * 60e3);
    assert.equal(r.stopped, null, '设成 0 不自动关');
    assert.equal(r.freed, true);
    status = (await f.srv.api('GET', '/api/comfy/status')).json;
    assert.equal(status.idleStopMinutes, 0);
    // 没选带 ComfyUI 工作流的模型：顶栏不显示（local: false）
    f.writeSettings({ models: ['jimeng'] });
    assert.equal((await f.srv.api('GET', '/api/comfy/status')).json.local, false);
  } finally { await f.close(); }
});
