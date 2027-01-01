// 没开 ArtLoom（或它中途停了）时，ComfyUI 闲着也会自动释放、关闭（tools/comfy-watch.mjs 看守进程）；出图命令的 --comfy status / free / stop。
// ComfyUI 是假的，关闭用 RECIPE_COMFY_STOP_DRYRUN 当作关了，不去杀进程
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { FIXTURE, ROOT, startServer, waitFor } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comfy-watch-test-'));
const kids = [];
after(() => { for (const k of kids) k.kill(); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); });
const ENV = { ...process.env, RECIPE_COMFY_STOP_DRYRUN: '1', RECIPE_COMFY_DETECT: '0', RECIPE_HW_DETECT: '0', RECIPE_COMFY_WATCH_MS: '50' };

// 假的 ComfyUI：队列、最近一单的时间可改，记下 /free
async function fakeComfy() {
  const st = { running: [], lastJob: Date.now(), frees: 0 };
  const srv = http.createServer((req, res) => {
    const send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.url === '/queue') return send({ queue_running: st.running, queue_pending: [] });
    if (req.url.startsWith('/history')) return send({ a: { status: { messages: [['execution_success', { timestamp: st.lastJob }]] } } });
    if (req.url === '/free') { st.frees++; return send({}); }
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    res.statusCode = 404; res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { st, port: srv.address().port, url: `http://127.0.0.1:${srv.address().port}`, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const writeSettings = (name, o) => { const f = path.join(tmp, name); fs.writeFileSync(f, JSON.stringify(o)); return f; };
// 占一个进程号，当作 ComfyUI 的进程
const sleeper = () => { const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' }); kids.push(c); return c; };
function run(args, env = ENV) {
  const c = spawn(process.execPath, args, { env }), r = { code: null, out: '', err: '' };
  kids.push(c);
  c.stdout.on('data', d => { r.out += d; }); c.stderr.on('data', d => { r.err += d; });
  r.done = new Promise(ok => c.on('close', code => { r.code = code; ok(r); }));
  return r;
}
const watch = (url, pid, settings) => run([path.join(ROOT, 'tools', 'comfy-watch.mjs'), url, String(pid), settings]);
const ago = min => Date.now() - min * 60e3;

test('看守：闲够了先释放一次，再闲够了关掉，然后自己退出；正在出图不动', async () => {
  const f = await fakeComfy(), settings = writeSettings('a.json', {});
  try {
    f.st.running = [['x']]; f.st.lastJob = ago(300);
    const w = watch(f.url, sleeper().pid, settings);
    await new Promise(r => setTimeout(r, 1500));
    assert.deepEqual([f.st.frees, w.code], [0, null], '队列里有活');
    // 另一个 ComfyUI：没在出图
    const g = await fakeComfy();
    g.st.lastJob = ago(30);
    const w2 = watch(g.url, sleeper().pid, settings);
    await waitFor(() => g.st.frees, { what: '释放显存' });
    assert.equal(w2.code, null, '闲 30 分钟：只释放，不关');
    g.st.lastJob = ago(61);
    await w2.done;
    assert.equal(w2.code, 0, w2.err);
    assert.equal(g.st.frees, 1);
    assert.match(w2.out, /已自动释放[\s\S]*已自动关掉/);
    g.close();
  } finally { f.close(); }
});

test('看守：ComfyUI 的进程没了就退出；设成 0 不释放、不关', async () => {
  const f = await fakeComfy(), settings = writeSettings('b.json', { comfyIdleFreeMinutes: 0, comfyIdleStopMinutes: 0 });
  try {
    f.st.lastJob = ago(500);
    const p = sleeper(), w = watch(f.url, p.pid, settings);
    await new Promise(r => setTimeout(r, 1500));
    assert.deepEqual([f.st.frees, w.code], [0, null]);
    p.kill();
    await w.done;
    assert.equal(w.code, 0, w.err);
    assert.doesNotMatch(w.out, /自动/);
  } finally { f.close(); }
});

test('--comfy：看状态、释放、关闭；正在出图时不释放、不关；没开就直说', async () => {
  const f = await fakeComfy(), settings = writeSettings('c.json', { comfyPort: f.port });
  const env = { ...ENV, RECIPE_SETTINGS: settings, RECIPE_DATA: FIXTURE };
  const comfy = async (...a) => { const r = await run([path.join(ROOT, 'tools', 'draw.mjs'), '--comfy', ...a, '--json'], env).done; return { code: r.code, ...JSON.parse(r.out.trim().split('\n').pop()) }; };
  try {
    f.st.lastJob = ago(25);
    let r = await comfy('status');
    assert.deepEqual([r.code, r.running, r.queue, r.idleMinutes, r.freeMinutes, r.stopMinutes], [0, true, 0, 25, 10, 60]);
    f.st.running = [['x']];
    assert.match((await comfy('status')).message, /正在出图/);
    for (const act of ['free', 'stop']) { r = await comfy(act); assert.equal(r.code, 1); assert.match(r.error, /正在出图/); }
    assert.equal(f.st.frees, 0);
    f.st.running = [];
    assert.equal((await comfy('free')).freed, true);
    assert.equal(f.st.frees, 1);
    r = await comfy('stop');
    assert.deepEqual([r.code, r.stopped, r.running], [0, true, false]);
    assert.equal((await comfy('kill')).code, 1);
    assert.equal((await comfy('stop', '--quote')).code, 1, '不和别的选项混用');
  } finally { f.close(); }
  assert.deepEqual((({ code, running }) => [code, running])(await comfy('status')), [0, false]);
});

// 装一个假的 ComfyUI（能被真的启动、能出图），返回设置文件和它记下的事。假的 Python 是 shell 脚本，Windows 上造不出 python.exe，跳过
const NO_SH = process.platform === 'win32' && '要用 shell 脚本冒充 Python';
// 先空着、过一会儿才有人听的端口：不能让系统给（listen(0)），放开后可能马上又给了同时在跑的别的测试。这几个测试不在 Windows 上跑，系统自动给的从 32768 起，这里从更小的里挑
async function quietPort() {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 10000), s = http.createServer();
    if (await new Promise(ok => { s.once('error', () => ok(false)); s.listen(port, '127.0.0.1', () => s.close(() => ok(true))); })) return port;
  }
}
async function fakeHome(name) {
  const home = path.join(tmp, name, 'ComfyUI'), state = path.join(tmp, name + '.jsonl');
  fs.mkdirSync(path.join(home, 'comfy'), { recursive: true });
  fs.mkdirSync(path.join(home, 'venv', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, 'main.py'), '');
  fs.writeFileSync(path.join(home, 'fake.mjs'), `
    import http from 'node:http'; import fs from 'node:fs';
    const log = o => fs.appendFileSync(${JSON.stringify(state)}, JSON.stringify(o) + '\\n');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    let last = 0;
    http.createServer((req, res) => {
      const send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
      if (req.url === '/system_stats') return send({ system: {}, devices: [] });
      if (req.url === '/queue') return send({ queue_running: [], queue_pending: [] });
      if (req.url === '/prompt') { last = Date.now(); return send({ prompt_id: 'p' }); }
      if (req.url === '/history/p') return send({ p: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } } } });
      if (req.url.startsWith('/history')) return send(last ? { p: { status: { messages: [['execution_success', { timestamp: last }]] } } } : {});
      if (req.url.startsWith('/view')) return res.end(png);
      if (req.url === '/free') { log({ free: true }); return send({}); }
      res.statusCode = 404; res.end();
    }).listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1', () => log({ pid: process.pid }));
  `);
  const py = path.join(home, 'venv', 'bin', 'python');
  fs.writeFileSync(py, `#!/bin/sh\nexec "${process.execPath}" "${path.join(home, 'fake.mjs')}" "$@"\n`, { mode: 0o755 });
  const port = await quietPort();
  const settings = writeSettings(name + '.json', { comfyPort: port, comfyHome: home, models: ['qwen-image-2.1-turbo'], comfyIdleFreeMinutes: 0.02, comfyIdleStopMinutes: 0 });
  const events = () => { try { return fs.readFileSync(state, 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
  return { settings, events, kill: () => { const pid = events().find(e => e.pid)?.pid; if (pid) process.kill(pid); } };
}

// 关的时候 PowerShell 出错（电脑忙时会超时）：下一次再试，试够 5 次就算了；端口上不是 ComfyUI 的不再试
test('自动关闭没关成：下一次再试，最多 5 次；不是 ComfyUI 的只试一次', { skip: NO_SH }, async () => {
  const { idleCheck, newIdleState } = await import('../app/comfy-idle.mjs');
  const dir = fs.mkdtempSync(path.join(tmp, 'ps-')), log = path.join(dir, 'log'), old = { ...process.env };
  const ps = body => { fs.writeFileSync(log, ''); fs.writeFileSync(path.join(dir, 'powershell'), `#!/bin/sh\necho x >> '${log}'\n${body}\n`, { mode: 0o755 }); };
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
  const f = await fakeComfy();
  f.st.lastJob = ago(61);
  const look = async n => { const state = newIdleState(), got = []; for (let i = 0; i < n; i++) got.push((await idleCheck({ url: f.url, settings: {}, state })).stopped); return got; };
  try {
    delete process.env.RECIPE_COMFY_STOP_DRYRUN; process.env.PATH = dir + path.delimiter + old.PATH;
    ps(`[ $(wc -l < '${log}') -gt 1 ] && echo stopped || exit 1`);
    assert.deepEqual(await look(2), [false, true]);
    ps('exit 1'); await look(7); assert.equal(calls(), 5);
    ps('echo other'); await look(3); assert.equal(calls(), 1);
  } finally { process.env.PATH = old.PATH; if (old.RECIPE_COMFY_STOP_DRYRUN) process.env.RECIPE_COMFY_STOP_DRYRUN = old.RECIPE_COMFY_STOP_DRYRUN; f.close(); }
});

// 从出图命令走一遍：它启动 ComfyUI → 出图 → 退出，看守留下来释放、关闭
test('出图命令启动的 ComfyUI：命令退出后有看守接着看', { skip: NO_SH }, async () => {
  const f = await fakeHome('draw'), data = path.join(tmp, 'data');
  fs.cpSync(FIXTURE, data, { recursive: true });
  try {
    const r = await run([path.join(ROOT, 'tools', 'draw.mjs'), '一只猫', '--model', 'qwen-image-2.1-turbo', '--ratio', '1:1', '--from', 't', '--json'],
      { ...ENV, RECIPE_SETTINGS: f.settings, RECIPE_DATA: data, RECIPE_QUICK: path.join(tmp, 'quick'), RECIPE_COMFY_POLL_MS: '100', RECIPE_COMFY_WS_MS: '100' }).done;
    assert.equal(r.code, 0, r.err + r.out);
    assert.match(JSON.parse(r.out.trim().split('\n').pop()).comfyNote, /仍在运行，空闲 0\.02 分钟后释放显存。立即关闭：--comfy stop/);
    await waitFor(() => f.events().some(e => e.free), { what: '看守释放显存' });
  } finally { f.kill(); }
});

test('ArtLoom 后台启动的 ComfyUI：后台停了有看守接着看', { skip: NO_SH }, async () => {
  const f = await fakeHome('server');
  try {
    // 看守隔 3 秒才看第二次：释放一定发生在后台停掉以后
    const srv = await startServer({ ...ENV, RECIPE_SETTINGS: f.settings, RECIPE_COMFY_WATCH_MS: '3000' });
    let r;
    try { r = await srv.api('POST', '/api/comfy/start'); } finally { await srv.stop(); }
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const before = f.events().filter(e => e.free).length;
    await waitFor(() => f.events().filter(e => e.free).length > before || before, { what: '看守释放显存' });
    assert.equal(before, 0, '后台停之前没到时间');
  } finally { f.kill(); }
});

// Windows 上真关一次：和出图命令一样，由一个马上退出的进程起看守，看守再用 PowerShell 关掉「ComfyUI」（命令行里带 ComfyUI、main.py 的假进程）
test('Windows：起看守的命令退出后，看守真的把 ComfyUI 关掉', { skip: process.platform !== 'win32' && '关闭用的是 PowerShell，只支持 Windows' }, async () => {
  const fake = path.join(tmp, 'win-fake.mjs'), portFile = path.join(tmp, 'win-port');
  fs.writeFileSync(fake, `
    import http from 'node:http'; import fs from 'node:fs';
    const s = http.createServer((req, res) => { res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url === '/queue' ? { queue_running: [], queue_pending: [] } : req.url.startsWith('/history') ? { a: { status: { messages: [['execution_success', { timestamp: Date.now() - 61 * 60e3 }]] } } } : {})); });
    s.listen(0, '127.0.0.1', () => fs.writeFileSync(${JSON.stringify(portFile)}, String(s.address().port)));
  `);
  const c = spawn(process.execPath, [fake, path.join(tmp, 'ComfyUI', 'main.py')], { stdio: 'ignore' });
  kids.push(c);
  let gone = false;
  c.on('exit', () => { gone = true; });
  const port = await waitFor(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8'), { what: '假 ComfyUI 开好' });
  const mod = pathToFileURL(path.join(ROOT, 'app', 'comfy-idle.mjs')).href, env = { ...ENV };
  delete env.RECIPE_COMFY_STOP_DRYRUN;
  const r = await run(['--input-type=module', '-e', `import { startWatch } from ${JSON.stringify(mod)}; startWatch(${JSON.stringify({ url: 'http://127.0.0.1:' + port, pid: c.pid, settingsFile: writeSettings('w.json', {}) })});`], env).done;
  assert.equal(r.code, 0, r.err);
  await waitFor(() => gone, { what: '看守关掉 ComfyUI' });
});
