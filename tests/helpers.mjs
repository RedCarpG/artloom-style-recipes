// 测试用的小工具：把 tests/fixtures/data 拷到临时目录，在随机端口起一个 ArtLoom，跑完关掉、删掉。
// 只用 Node 自带的东西，不装包。
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 测试里做完的任务别通知这台电脑上真登记过的软件（app/job-announce.mjs）；要测的自己换成临时文件夹
process.env.RECIPE_LISTENERS = path.join(os.tmpdir(), 'artloom-no-listeners');
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'data');
// 用户真实的数据文件夹（项目的 data/ 和 app/settings.local.json 的 dataDir，都算；只找不建）：测试前后比一下，证明没碰
import { resolveDataDir } from '../app/datadir.mjs';
export const REAL_DATA_DIRS = [path.join(ROOT, 'data'), (() => { try { return resolveDataDir({ env: { ...process.env, RECIPE_DATA: '', RECIPE_SETTINGS: '' } }); } catch { return null; } })()]
  .filter(Boolean).filter((d, i, a) => a.indexOf(d) === i).filter(d => fs.existsSync(d));
export const RECIPE = 'silver-blue__painterly-splash__jimeng';
// 页面脚本：index.html 按顺序加载的 .js（app.js 拆成了好几个普通脚本，共用全局）
export const PAGE_SCRIPTS = () => [...fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8').matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
// 页面代码全文：按加载顺序拼起来，找「页面上有没有这段」用
export const pageJs = () => PAGE_SCRIPTS().map(f => fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8')).join('\n');

// fetch 不让连的端口（WHATWG fetch 的 bad ports）：系统随机给到这些时换一个，不然测试偶尔报 bad port
const BAD_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

// data/ 下每个文件的 路径+大小+修改时间：跑测试前后比一下，证明没碰用户的真数据。
// 顶层的 .cache（页面格子的缩略图）不算：用户自己的 ArtLoom 开着时会随时重做缩略图，不是测试碰的
export function snapshot(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && d === dir && e.name === '.cache') continue;
      if (e.isDirectory()) walk(p);
      else { const s = fs.statSync(p); out.push(`${path.relative(dir, p)}|${s.size}|${s.mtimeMs}`); }
    }
  })(dir);
  return out.sort();
}

// 等后台做完某件事：每隔 every 毫秒调一次 fn，until(值) 为真（没给 until 就看值本身）就返回这个值；
// 到期限还不成就报错（带上最后一次的值和 detail()）。
// 期限按时间算，不按次数：全套并行跑、机器忙时起一个 node 子进程就要好几秒，「100 次 × 100 毫秒」这种
// 写法会把这几秒也算进去，偶尔不够（以前的偶发失败就是这么来的）。成了马上返回，期限只在真坏了时才等满，
// 所以要比最慢的正常情况宽得多：机器忙时批量转换（即梦 + Python）一次等就要 30 秒左右。
// CI 上每条测试另有 3 分钟的上限（--test-timeout），这里要比它短，好报出是等哪一步
export const WAIT_MS = 120000;
export async function waitFor(fn, { until = Boolean, timeout = WAIT_MS, every = 50, what = '条件', detail } = {}) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    last = await fn();
    if (until(last)) return last;
    if (Date.now() > end) {
      throw new Error(`等了 ${timeout / 1000} 秒，${what}还没成：${JSON.stringify(last)}${detail ? '\n' + detail() : ''}`);
    }
    await new Promise(r => setTimeout(r, every));
  }
}

export async function startServer(env = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-test-'));
  fs.cpSync(FIXTURE, data, { recursive: true });
  // PORT=0：后台自己 listen 时让系统给空端口，从「ArtLoom 已打开：http://localhost:<端口>」读实际端口。
  // 不先在这边找空端口再交给后台：中间那一下可能被别人占了，或者 Windows 正好把它划进预留段（listen EACCES）
  let child, port, log;
  for (;;) {
    child = spawn(process.execPath, [path.join(ROOT, 'app', 'server.mjs')], {
      env: { ...process.env, RECIPE_DATA: data, PORT: '0', RECIPE_WARM: '0', RECIPE_GPU_LOAD: 'none', RECIPE_COMFY_POLL_MS: '100', RECIPE_COMFY_WS_MS: '100', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    log = '';
    child.stdout.on('data', c => log += c);
    child.stderr.on('data', c => log += c);
    const c = child;
    port = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('ArtLoom 10 秒内没起来：\n' + log)), 10000);
      c.stdout.on('data', () => { const m = /ArtLoom 已打开：http:\/\/localhost:(\d+)/.exec(log); if (m) { clearTimeout(t); resolve(Number(m[1])); } });
      c.on('exit', code => { clearTimeout(t); reject(new Error(`ArtLoom 退出了（${code}）：\n` + log)); });
    });
    if (!BAD_PORTS.has(port)) break;
    // 有的电脑临时端口从 1024 开始，可能给到 fetch 不让连的端口：关掉重来
    const gone = new Promise(r => c.once('exit', r)); c.kill(); await gone;
  }
  const base = `http://127.0.0.1:${port}`;
  // 写操作要带本应用的 Origin（server.mjs 的 trusted()）
  const api = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { Origin: base, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, json, text, res };
  };
  const stop = async () => {
    if (child.exitCode == null) {
      const gone = new Promise(r => child.once('exit', r));
      child.kill();
      await gone;
    }
    // Windows 上 server 刚退出时文件可能还被占着一会儿（全套并行跑、负载重时报 EPERM）：多试几次
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  return { base, port, data, api, stop, log: () => log };
}

// 创作页：设置面板平时收着，要直接改面板里的下拉框就先开着；「待处理」收在左上角的按钮里，点开才看得到
export const paneOpen = p => p.addInitScript(() => { try { localStorage['artloom.panel.make'] ??= '1'; } catch { /* 空白页 */ } });
export const tray = async p => { await p.waitForSelector('[data-traybtn]'); if (!await p.evaluate(() => createUi.tray)) await p.click('[data-traybtn]'); };

// 假的接收端：登记在一个临时文件夹里，收生成完成的通知（app/job-announce.mjs）。env 传给 startServer 或出图命令
export async function fakeListener(tmp, { token = 'tok-123', hang = false } = {}) {
  const got = [], dir = fs.mkdtempSync(path.join(tmp, 'listeners-'));
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', c => b += c).on('end', () => { got.push({ method: req.method, headers: req.headers, body: b, ...JSON.parse(b) }); if (!hang) res.end(); });
  });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const put = (name, o = {}) => fs.writeFileSync(path.join(dir, name + '.json'), typeof o === 'string' ? o : JSON.stringify({ schema: 1, name, url, token, pid: process.pid, ...o }));
  put('假软件');
  return { got, dir, url, put, env: { RECIPE_LISTENERS: dir }, close: () => { srv.closeAllConnections(); srv.close(); } };
}
