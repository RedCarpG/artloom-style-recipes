// 进度第二轮：即梦报价也报进度；ComfyUI 用 websocket 拿真实步数（连不上照样靠 /history 出图）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { startServer, FIXTURE, ROOT, waitFor, fakeListener } from './helpers.mjs';
import { comfyRun, parseComfyMessage } from '../app/comfy.mjs';
// 实时步数靠全局 WebSocket（Node 22 才默认有；Node 20 没有时 ArtLoom 退回成按以前耗时估算）：没有就跳过这几个
const NO_WS = typeof WebSocket !== 'function' && 'Node 没有全局 WebSocket（要 Node 22 以上）';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comfy-progress-test-'));
const PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
const WF = 'qwen-image-2.1-turbo';
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ---- 假的 ComfyUI：/prompt、/history、/view、/upload/image、/object_info，外加手写的最小 websocket（握手 + 文本帧）----
// ws: false 时不接 websocket 升级（Node 会直接断开），模拟连不上。hold：收到第 3 步之后等它 resolve 再往下跑
function frame(text, opcode = 1) {
  const p = Buffer.from(text);
  const head = p.length < 126 ? Buffer.from([0x80 | opcode, p.length]) : Buffer.from([0x80 | opcode, 126, p.length >> 8, p.length & 255]);
  return Buffer.concat([head, p]);
}
async function fakeComfy({ ws = true, hold = null, steps = 8 } = {}) {
  const st = { prompts: [], sockets: new Map(), wsOpened: 0, wsClosed: 0, finished: new Set() };
  const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'workflows', WF + '.json'), 'utf8'));
  const info = Object.fromEntries(Object.values(graph).map(n => [n.class_type, { input: { required: {} } }]));
  const sendWs = (cid, o) => { const s = st.sockets.get(cid); if (s && !s.destroyed) s.write(frame(typeof o === 'string' ? o : JSON.stringify(o))); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function run(id, cid) {
    await wait(30);
    sendWs(cid, { type: 'execution_start', data: { prompt_id: id } });
    sendWs(cid, { type: 'executing', data: { node: '3', prompt_id: id } });
    st.sockets.get(cid)?.write(frame('binary preview', 2)); // 预览图是二进制帧，不管
    sendWs(cid, { type: 'progress', data: { value: 7, max: 9, prompt_id: 'someone-else' } }); // 别人的不算
    for (let v = 1; v <= steps; v++) {
      sendWs(cid, { type: 'progress', data: { value: v, max: steps, prompt_id: id, node: '3' } });
      await wait(5);
      if (v === 3 && hold) await hold;
    }
    st.finished.add(id);
    sendWs(cid, { type: 'executing', data: { node: null, prompt_id: id } });
  }
  const srv = http.createServer(async (req, res) => {
    const send = (o, code = 200) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    const body = async () => { let b = ''; for await (const c of req) b += c; return b; };
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    if (req.url === '/object_info') return send(info);
    if (req.url === '/queue') return send({ queue_running: [], queue_pending: [] });
    if (req.url.startsWith('/upload/image')) { await body(); return send({ name: 'up.png' }); }
    if (req.method === 'POST' && req.url === '/prompt') {
      const b = JSON.parse(await body());
      const id = 'p' + (st.prompts.length + 1);
      st.prompts.push({ id, client_id: b.client_id });
      send({ prompt_id: id });
      run(id, b.client_id);
      return;
    }
    if (req.url.startsWith('/history/')) {
      const id = req.url.slice(9);
      return send(st.finished.has(id) ? { [id]: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } } : {});
    }
    if (req.url.startsWith('/history')) return send({});
    if (req.url.startsWith('/view')) { res.setHeader('content-type', 'image/png'); return res.end(PNG); }
    if (req.url === '/free') return send({});
    send({ error: 'not found' }, 404);
  });
  if (ws) srv.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const cid = new URL(req.url, 'http://x').searchParams.get('clientId');
    st.sockets.set(cid, socket);
    st.wsOpened++;
    socket.write(frame(JSON.stringify({ type: 'status', data: { status: { exec_info: { queue_remaining: 0 } }, sid: cid } })));
    socket.on('data', buf => { if ((buf[0] & 0x0f) === 8) { st.wsClosed++; socket.end(Buffer.from([0x88, 0])); } }); // 客户端说关：回一个关闭帧
    socket.on('error', () => {});
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { st, url: `http://127.0.0.1:${srv.address().port}`, close: () => { for (const s of st.sockets.values()) s.destroy(); srv.close(); } };
}

test('解析 ComfyUI 的 websocket 消息：步数、跑完、出错；别的 prompt 和认不出的不算', () => {
  const j = o => JSON.stringify(o);
  assert.deepEqual(parseComfyMessage(j({ type: 'progress', data: { value: 3, max: 8, prompt_id: 'a', node: '5' } }), 'a'), { value: 3, max: 8, node: '5' });
  assert.equal(parseComfyMessage(j({ type: 'progress', data: { value: 3, max: 8, prompt_id: 'b' } }), 'a'), null);
  assert.deepEqual(parseComfyMessage(j({ type: 'progress', data: { value: 1, max: 4 } }), 'a'), { value: 1, max: 4, node: null }, '没写 prompt_id 的也认');
  assert.deepEqual(parseComfyMessage(j({ type: 'executing', data: { node: null, prompt_id: 'a' } }), 'a'), { done: true });
  assert.deepEqual(parseComfyMessage(j({ type: 'executing', data: { node: '7', prompt_id: 'a' } }), 'a'), { node: '7' });
  assert.deepEqual(parseComfyMessage(j({ type: 'execution_error', data: { prompt_id: 'a' } }), 'a'), { error: true });
  assert.deepEqual(parseComfyMessage(j({ type: 'progress_state', data: { prompt_id: 'a', nodes: { 3: { state: 'running', value: 2, max: 8, node_id: '3' }, 4: { state: 'finished', value: 1, max: 1 } } } }), 'a'), { value: 2, max: 8, node: '3' });
  assert.equal(parseComfyMessage(j({ type: 'status', data: { status: {} } }), 'a'), null);
  assert.equal(parseComfyMessage('不是 JSON', 'a'), null);
  assert.equal(parseComfyMessage(new ArrayBuffer(4), 'a'), null, '预览图这种二进制帧不管');
});

test('comfyRun：从 websocket 拿到真实步数，每次用不同的 clientId，出完关掉 websocket', { skip: NO_WS }, async () => {
  const c = await fakeComfy();
  // 看历史的间隔调成 60 秒：只有 websocket 说「跑完了」时马上去取图，才能在期限内出完。
  // 以前比的是「1.5 秒内出完」，全套并行跑、机器忙时连 websocket 都可能超过 1.5 秒，偶尔误报。
  // 连 websocket 的等待也放宽（默认 1.5 秒就不等了，不等它的话进度会漏掉前几步）
  const env = { poll: process.env.RECIPE_COMFY_POLL_MS, ws: process.env.RECIPE_COMFY_WS_MS };
  process.env.RECIPE_COMFY_POLL_MS = '60000';
  process.env.RECIPE_COMFY_WS_MS = '30000';
  try {
    const seen = [];
    const t0 = Date.now();
    const out = await comfyRun(c.url, { 1: { class_type: 'X', inputs: {} } }, { onProgress: p => seen.push(p) });
    assert.ok(Date.now() - t0 < 30000, 'websocket 说跑完了就马上取图，不用等一轮看历史：用了 ' + (Date.now() - t0) + 'ms');
    assert.equal(out.length, 1);
    assert.ok(out[0].buf.equals(PNG));
    assert.deepEqual(seen.map(p => p.value), [1, 2, 3, 4, 5, 6, 7, 8], '别的 prompt 的进度不算');
    assert.ok(seen.every(p => p.max === 8 && p.node === '3'));
    await comfyRun(c.url, { 1: { class_type: 'X', inputs: {} } });
    const [a, b] = c.st.prompts.map(p => p.client_id);
    assert.ok(a && b && a !== b, '两次的 clientId 不一样');
    assert.ok(c.st.sockets.has(a), '/prompt 带的 client_id 和连 websocket 的一样');
    await waitFor(() => c.st.wsClosed >= 2, { every: 20, what: '出完关掉 websocket' });
    assert.equal(c.st.wsClosed, 2, '出完关掉 websocket');
  } finally {
    for (const [k, v] of [['RECIPE_COMFY_POLL_MS', env.poll], ['RECIPE_COMFY_WS_MS', env.ws]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    c.close();
  }
});

test('comfyRun：websocket 连不上照样靠 /history 出图，只是没有步数', async () => {
  const c = await fakeComfy({ ws: false });
  try {
    const seen = [];
    const out = await comfyRun(c.url, { 1: { class_type: 'X', inputs: {} } }, { onProgress: p => seen.push(p) });
    assert.equal(out.length, 1);
    assert.deepEqual(seen, []);
    assert.equal(c.st.wsOpened, 0);
  } finally { c.close(); }
});

// 出图命令用 ComfyUI：数据文件夹里放一份模型档案指到假的 ComfyUI（不碰这台电脑真开着的 8188）
function comfyData(url, name) {
  const data = path.join(tmp, name);
  fs.cpSync(FIXTURE, data, { recursive: true });
  const prof = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', WF + '.json'), 'utf8'));
  prof.comfy = { ...prof.comfy, url, home: tmp };
  fs.mkdirSync(path.join(data, 'models'), { recursive: true });
  fs.writeFileSync(path.join(data, 'models', WF + '.json'), JSON.stringify(prof));
  return data;
}

test('出图命令：ComfyUI 先报「读模型、准备中」（按以前一张多少秒估），再按真实步数报，第几张也带上', { skip: NO_WS }, async () => {
  const c = await fakeComfy({ steps: 4 });
  try {
    const data = comfyData(c.url, 'draw-data'), quick = path.join(tmp, 'quick-comfy'), settings = path.join(tmp, 'comfy-settings.json');
    fs.writeFileSync(settings, JSON.stringify({ models: [WF] }));
    fs.mkdirSync(path.join(data, 'drafts'), { recursive: true });
    // 以前：一单 2 张 100 秒（一张 50）、一单 1 张 40 秒、一单 1 张 60 秒 → 一张 50 秒（出图记录在数据文件夹的 drafts/log.jsonl）
    fs.writeFileSync(path.join(data, 'drafts', 'log.jsonl'), [[100, 2], [40, 1], [60, 1]].map(([s, n]) => JSON.stringify({ status: 'done', model: WF, seconds: s, count: n })).join('\n') + '\n');
    const r = await new Promise(resolve => {
      const p = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '一只猫', '--model', WF, '--ratio', '1:1', '--count', '2', '--json'],
        { env: { ...process.env, RECIPE_QUICK: quick, RECIPE_DATA: data, RECIPE_SETTINGS: settings } });
      let stdout = '', stderr = '';
      p.stdout.on('data', d => stdout += d); p.stderr.on('data', d => stderr += d);
      p.on('close', status => resolve({ status, stdout, stderr }));
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(JSON.parse(r.stdout.trim().split('\n').pop()).files.length, 2);
    const prog = r.stderr.split(/\r?\n/).filter(l => l.startsWith('@progress ')).map(l => JSON.parse(l.slice(10)));
    const loading = prog.filter(p => p.stage === 'loading');
    assert.equal(loading.length, 2, '每张开始都报一次读模型');
    assert.equal(loading[0].estimate, 50);
    assert.deepEqual(loading.map(p => [p.done, p.total]), [[0, 2], [1, 2]]);
    assert.match(loading[1].label, /第 2\/2 张/);
    const steps = prog.filter(p => p.stage === 'steps');
    assert.deepEqual(steps.map(p => `${p.done}:${p.value}/${p.max}`), ['0:1/4', '0:2/4', '0:3/4', '0:4/4', '1:1/4', '1:2/4', '1:3/4', '1:4/4']);
    assert.ok(steps.every(p => Number.isInteger(p.stepsAt) && p.startedAt > 0));
  } finally { c.close(); }
});

test('接口：工作流试跑的任务带 ComfyUI 的真实步数（/api/comfy/jobs 的 progress，加上已经多少秒）', { skip: NO_WS }, async () => {
  let release;
  const c = await fakeComfy({ hold: new Promise(r => { release = r; }) });
  const settings = path.join(tmp, 'try-settings.json');
  fs.writeFileSync(settings, JSON.stringify({ models: [WF], comfyIdleFreeMinutes: 0 }));
  const ear = await fakeListener(tmp);
  const srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_JIMENG_MODELS: path.join(tmp, 'none.json'), ...ear.env });
  try {
    const prof = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', WF + '.json'), 'utf8'));
    prof.comfy = { ...prof.comfy, url: c.url, home: tmp };
    fs.writeFileSync(path.join(srv.data, 'models', WF + '.json'), JSON.stringify(prof));
    const post = await srv.api('POST', `/api/workflows/${WF}/try`, { prompt: '一只猫' });
    assert.equal(post.status, 200, post.text);
    const id = post.json.id;
    const job = async () => (await srv.api('GET', '/api/comfy/jobs')).json.find(j => j.id === id);
    let j = await waitFor(job, { until: x => x?.progress?.value === 3, every: 20, what: '试跑走到第 3 步', detail: srv.log });
    assert.equal(j.state, 'running', JSON.stringify(j));
    assert.deepEqual([j.progress.stage, j.progress.value, j.progress.max], ['steps', 3, 8]);
    assert.equal(j.progress.label, '试跑');
    assert.equal(typeof j.progress.elapsed, 'number');
    assert.equal(j.progress.estimate, 60, '还没出过：一张按 60 秒估');
    release();
    j = await waitFor(job, { until: x => x.state !== 'running', every: 20, what: '试跑出完', detail: srv.log });
    assert.equal(j.state, 'done', JSON.stringify(j));
    assert.equal(j.progress, null, '出完就没有进度了');
    assert.equal(j.files.length, 1);
    // 做完告诉登记过的软件（app/job-announce.mjs）
    await waitFor(() => ear.got.length, { what: '收到完成通知' });
    assert.deepEqual(ear.got.map(x => [x.job.id, x.job.state]), [['comfy:' + id, 'done']]);
  } finally { await srv.stop(); c.close(); ear.close(); }
});

test('出图命令：即梦报价也报进度（画布 → 上传参考图第几张 → 问积分 → 查余额），按以前报价用了多少秒估', () => {
  const quick = path.join(tmp, 'quick-quote'), state = path.join(tmp, 'jm-state.jsonl'), settings = path.join(tmp, 'quote-settings.json');
  const data = path.join(tmp, 'quote-data'); // 出图记录写进数据文件夹的 drafts/：用一份拷贝，不碰 fixture
  fs.cpSync(FIXTURE, data, { recursive: true });
  fs.mkdirSync(path.join(data, 'drafts'), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
  // 以前报价：8、10、12 秒（同模型同分辨率）→ 估 10 秒；出图的记录不算
  fs.writeFileSync(path.join(data, 'drafts', 'log.jsonl'), [8, 10, 12].map(s => JSON.stringify({ status: 'quote', model: 'jimeng', jimengModel: 'seedream_5.5', resolution: '2K', seconds: s }))
    .concat(JSON.stringify({ status: 'done', model: 'jimeng', jimengModel: 'seedream_5.5', resolution: '2K', seconds: 70 })).join('\n') + '\n');
  const refA = path.join(tmp, 'a.png'), refB = path.join(tmp, 'b.png');
  fs.writeFileSync(refA, PNG); fs.writeFileSync(refB, Buffer.concat([PNG, Buffer.from([0])]));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '一只猫', '--model', 'jimeng', '--ratio', '1:1', '--quote', '--json', '--ref', refA, '--ref', refB], {
    encoding: 'utf8', env: { ...process.env, RECIPE_QUICK: quick, RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'), FAKE_JIMENG_STATE: state, RECIPE_SETTINGS: settings, RECIPE_DATA: data } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout.trim().split('\n').pop()).quote.credits, 6);
  const prog = r.stderr.split(/\r?\n/).filter(l => l.startsWith('@progress ')).map(l => JSON.parse(l.slice(10)));
  assert.deepEqual(prog.map(p => p.label), ['准备即梦画布', '上传参考图 1/2', '上传参考图 2/2', '问即梦要多少积分', '查账户还剩多少积分']);
  assert.ok(prog.every(p => p.estimate === 10 && p.kind === 'quote' && p.startedAt > 0), JSON.stringify(prog));
  assert.ok(!r.stderr.split(/\r?\n/).some(l => l.startsWith('@progress') && l.includes('排队')));
});
