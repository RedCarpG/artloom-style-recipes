// 本机 ComfyUI 闲着时自动释放显存、自动关闭，还有手动释放、关闭。ArtLoom 后台（comfy-jobs.mjs）、
// 看守进程（tools/comfy-watch.mjs）、出图命令的 --comfy 共用。不依赖 paths.mjs（那里一导入就去找数据文件夹）。
//
// 谁来看：ArtLoom 开着时它的后台每分钟看一次（用户自己打开的 ComfyUI 也算）；后台没开、或中途停了就没人看，
// 所以后台和出图命令启动 ComfyUI 时都另起一个看守进程，ComfyUI 退出它就退出。两边同时在看也没关系：都按 ComfyUI 自己的队列和历史算闲了多久，
// 释放两次、关一个已经关掉的都没有副作用。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const FREE_DEFAULT = 10, STOP_DEFAULT = 60, STOP_TRIES = 5;
const minutes = (settings, k, d) => { const v = Number(settings?.[k] ?? d); return Number.isFinite(v) && v > 0 ? v : 0; };
export const freeMinutesOf = settings => minutes(settings, 'comfyIdleFreeMinutes', FREE_DEFAULT);
export const stopMinutesOf = settings => minutes(settings, 'comfyIdleStopMinutes', STOP_DEFAULT);
export const newIdleState = () => ({ upSince: 0, busyAt: 0, freedAt: 0, stoppedAt: 0, stopFor: 0, stopTries: 0 });

const getJson = async (url, q) => (await fetch(url + q, { signal: AbortSignal.timeout(3000) })).json();
const queueLen = q => (q.queue_running?.length || 0) + (q.queue_pending?.length || 0);
const lastJobAt = h => Math.max(0, ...Object.values(h || {}).flatMap(x => x?.status?.messages || []).map(m => Number(m?.[1]?.timestamp) || 0));

// 队列里有几单（在出的 + 排队的）；问不到是 null
export async function comfyQueueLen(url) {
  try { return queueLen(await getJson(url, '/queue')); } catch { return null; }
}
// 最近一单什么时候出完的（毫秒）；没出过、问不到是 0
export async function comfyLastJob(url) {
  try { return lastJobAt(await getJson(url, '/history?max_items=1')); } catch { return 0; }
}
// 卸掉模型，不关程序：下次出图重新读，第一张慢一些
export async function freeComfy(url) {
  const r = await fetch(url + '/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error('ComfyUI 释放失败：' + r.status);
}
// 关掉 ComfyUI：只关监听这个端口、而且命令行里确实是 ComfyUI main.py 的那个进程（连带它的子进程）
// 测试里设 RECIPE_COMFY_STOP_DRYRUN=1：不去杀进程，当作关掉了
export function stopComfy(url) {
  if (process.env.RECIPE_COMFY_STOP_DRYRUN) return Promise.resolve({ stopped: true, dryRun: true });
  const port = Number(new URL(url).port || 80);
  const ps = `$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $c) { 'none'; exit }; $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"; if ($p.CommandLine -notmatch 'ComfyUI' -or $p.CommandLine -notmatch 'main\\.py') { 'other'; exit }; Stop-Process -Id $c.OwningProcess -Force; 'stopped'`;
  return new Promise((resolve, reject) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20000 }, (err, out) => {
    if (err) return reject(new Error('关不掉 ComfyUI：' + err.message));
    const r = String(out).trim().split(/\s+/).pop();
    if (r === 'other') return reject(Object.assign(new Error(`端口 ${port} 上运行的不是 ComfyUI，未关闭`), { notComfy: true }));
    resolve({ stopped: r === 'stopped' });
  }));
}

// 看一次：队列里有活，或者最近一单是没多久前出完的，就不动；闲够 comfyIdleFreeMinutes（默认 10，0 = 不自动）卸掉模型；
// 闲够 comfyIdleStopMinutes（默认 60，0 = 不自动）整个关掉（释放了模型，进程闲着还占约 4 GB 内存），关之前再确认一次没活。
// 出图命令、ComfyUI 自己网页上出的图都算。state 由调用方留着（newIdleState）；busy()：调用方自己知道现在正要用它。
// 返回 { freed, stopped, idleSince }：freed / stopped 这一次做了才是 true / false，没做是 null
export async function idleCheck({ url, settings, state, busy = () => false, now = Date.now() }) {
  const min = freeMinutesOf(settings), stopMin = stopMinutesOf(settings);
  const none = { freed: null, stopped: null, idleSince: null };
  let q, h;
  try { q = await getJson(url, '/queue'); h = await getJson(url, '/history?max_items=1'); } catch { state.upSince = 0; return none; } // 没开
  state.upSince ||= now;
  if (busy() || queueLen(q)) { state.busyAt = now; state.idleSince = 0; return none; }
  const since = Math.max(state.busyAt, lastJobAt(h) || state.upSince);
  const idle = now - since, res = { ...none, idleSince: since };
  state.idleSince = since;
  // 闲够了关的时间：直接关（不用先释放）
  if (stopMin && idle >= stopMin * 60e3 && state.stoppedAt < since) {
    try { if (busy() || queueLen(await getJson(url, '/queue'))) { state.busyAt = now; return none; } } catch { return none; }
    if (state.stopFor !== since) { state.stopFor = since; state.stopTries = 0; }
    state.stoppedAt = now; state.stopTries++;
    let again = true;
    try {
      res.stopped = !!(await stopComfy(url)).stopped;
      if (res.stopped) { console.log(`ComfyUI 闲了 ${Math.round(idle / 60e3)} 分钟，已自动关掉`); state.upSince = 0; }
    } catch (e) { console.log('ComfyUI 自动关闭失败：' + e.message); res.stopped = false; again = !e.notComfy; }
    // 没关成（电脑忙时 PowerShell 会超时）：下一次再试，最多 5 次，不然会一直开着
    if (!res.stopped && again && state.stopTries < STOP_TRIES) state.stoppedAt = 0;
    return res;
  }
  if (!min || idle < min * 60e3 || state.freedAt >= since) return res;
  state.freedAt = now;
  try {
    await freeComfy(url);
    console.log(`ComfyUI 闲了 ${Math.round(idle / 60e3)} 分钟，已自动释放显存和内存`);
    res.freed = true;
  } catch { res.freed = false; }
  return res;
}

// 后台或出图命令启动了 ComfyUI（进程号 pid）：另起看守进程，启动它的程序退出后接着看。日志 app/comfy-watch.log。起不来不影响出图
export function startWatch({ url, pid, settingsFile }) {
  if (!pid) return;
  let log;
  try {
    log = fs.openSync(path.join(APP_DIR, 'comfy-watch.log'), 'a');
    const child = spawn(process.execPath, [path.join(APP_DIR, '..', 'tools', 'comfy-watch.mjs'), url, String(pid), path.resolve(settingsFile)],
      { cwd: os.tmpdir(), windowsHide: true, detached: true, stdio: ['ignore', log, log] });
    child.on('error', () => {});
    child.unref();
  } catch { /* 看守起不来：图照样出 */ } finally { if (log != null) fs.closeSync(log); }
}
