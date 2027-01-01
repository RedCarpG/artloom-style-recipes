// 生成做完了，主动告诉登记过的软件（格式见 docs/jobs-api.md 的「做完时收通知」）。没有软件登记就什么都不做。
// 登记 = 在 ~/.artloom/listeners/ 放一份 <名字>.json：{ schema: 1, name, url: 'http://127.0.0.1:端口/…', token, pid? }。只读，不删别人的文件。
//
// 各发一次：页面发起的、本机 ComfyUI、批量转换由后台在结束时发（jobEnded）；其他工具跑出图命令的，由那个命令退出前自己发（announceOnExit）。
// 只发完成和失败：报价、等确认、用户自己停下的不发。
// 不能耽误出图：几个软件一起发、最多等 1 秒、不重试，出什么错都不管。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export const WAIT_MS = 1000;
const MAX = 10; // 最多告诉几个
const listenersDir = () => process.env.RECIPE_LISTENERS || path.join(os.homedir(), '.artloom', 'listeners'); // 测试换成临时文件夹
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export function readListeners(dir = listenersDir()) {
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort(); } catch { return []; }
  return names.flatMap(n => {
    try {
      const x = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8').replace(/^\uFEFF/, ''));
      // 只发给这台电脑上的；口令要能放进请求头
      if (x.schema !== 1 || !/^http:\/\/127\.0\.0\.1:\d{1,5}\//.test(x.url) || !/^[\x21-\x7e]{1,500}$/.test(x.token)) return [];
      if (x.pid != null && !(Number.isInteger(x.pid) && x.pid > 0 && alive(x.pid))) return [];
      return [{ url: new URL(x.url).href, token: x.token }];
    } catch { return []; }
  }).slice(0, MAX);
}

// 发出去的内容，照 GET /api/jobs 的一项挑：不带提示词
const KEYS = ['id', 'kind', 'state', 'title', 'link', 'from', 'media', 'count', 'done', 'files', 'error', 'startedAt', 'endedAt'];
export function finishedEvent(x) {
  const job = Object.fromEntries(KEYS.filter(k => x[k] != null && x[k] !== '').map(k => [k, x[k]]));
  if (job.error) {
    const text = String(job.error), prompt = String(x.prompt || '').trim();
    job.error = (prompt ? text.replaceAll(prompt, '…') : text).split(/\r?\n/)[0].slice(0, 200);
  }
  return { schema: 1, event: 'job.finished', job };
}

// 用 http 不用 fetch：不跟跳转、不走代理、不带 Origin
function post({ url, token }, body, ms) {
  return new Promise(ok => {
    const t = setTimeout(() => { req.destroy(); ok(false); }, ms);
    const end = v => { clearTimeout(t); ok(v); };
    const req = http.request(url, { method: 'POST', agent: new http.Agent(), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
      res => { end(res.statusCode >= 200 && res.statusCode < 300); res.destroy(); });
    req.on('error', () => end(false));
    req.end(body);
  });
}
const sendAll = (to, body, ms = WAIT_MS) => Promise.all(to.map(x => post(x, body, ms)));
const finished = x => x?.state === 'done' || x?.state === 'failed';

// ---- 后台 ----
let source = null; // 现在的任务表（routes-ai.mjs 给）：不在这里导入那几张表，免得互相导入
export const setJobSource = f => { source = f; };
// 一个任务结束了。表里没有的（只报价的、批量里的一张）不发
export function jobEnded(id) {
  try {
    const to = source ? readListeners() : [];
    if (!to.length) return;
    const x = source().find(y => y.id === id);
    if (finished(x)) sendAll(to, JSON.stringify(finishedEvent(x))).catch(() => {});
  } catch { /* 不管 */ }
}

// ---- 出图命令 ----
// 命令处处用 process.exit 结束，等不了异步的：在 exit 里另开一个线程去发，这边停住等它，最多 WAIT_MS
// 结果这时已经写到标准输出，退出码也定了。get()：这一单（GET /api/jobs 的样子）
export function announceOnExit(get) {
  process.once('exit', () => {
    try {
      const to = readListeners();
      if (!to.length) return;
      const x = get();
      if (!finished(x)) return;
      const flag = new Int32Array(new SharedArrayBuffer(4));
      const w = new Worker(new URL(import.meta.url), { workerData: { announce: { to, body: JSON.stringify(finishedEvent(x)), flag } }, execArgv: [], stdout: true, stderr: true });
      w.on('error', () => {});
      Atomics.wait(flag, 0, 0, WAIT_MS);
    } catch { /* 不管 */ }
  });
}
if (!isMainThread && workerData?.announce && parentPort) {
  const { to, body, flag } = workerData.announce;
  sendAll(to, body).finally(() => { Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); });
}
