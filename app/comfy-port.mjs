// 本机 ComfyUI 用哪个端口、启动前查端口能不能用（ArtLoom 的 comfy-jobs.mjs 和出图命令 tools/draw.mjs 都用）。
// 不依赖 paths.mjs（那里一导入就去找数据文件夹）。
//
// 为什么要查：Windows 的 winnat（Hyper-V、WSL、Docker 用的）会动态预留成段的 TCP 端口，每次开机可能不一样。
// ComfyUI 默认的 8188 落进预留段时，启动报 PermissionError: [WinError 10013]，以前只把这段 Python 报错原样给用户。
// 预留段只读地查：netsh int ipv4 show excludedportrange protocol=tcp（不改系统设置）。
//
// 连哪个地址（优先级从高到低）：
//   1. 本机设置的 comfyPort（app/settings.local.json；「模型」页的 ComfyUI 端口，或启动时自动换的）：
//      模型档案没写 comfy.url、或写的是本机地址（127.0.0.1 / localhost）时，换成 http://127.0.0.1:<comfyPort>；
//      档案写的是别的电脑上的 ComfyUI 就照档案（那台不归 ArtLoom 启动）
//   2. 模型档案的 comfy.url
//   3. 默认 http://127.0.0.1:8188（comfy.mjs 的 DEFAULT_URL）
// 启动 ComfyUI 时加 --port <端口>，和连的地址一致。
//
// 端口被预留时自动换：先试几个不太会被预留的端口（15000 以上），找到能用的就记进 comfyPort、这次就用它，
// 页面的进度和日志里说一句；一个都不行才报错，说清楚怎么办（管理员 net stop winnat / net start winnat、重启电脑、换端口）。
import fs from 'node:fs';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { explainComfyError } from './comfy-errors.mjs';
import { updateSettingsFile } from './settings-file.mjs';

export const DEFAULT_COMFY_PORT = 8188;
// 自动换端口时依次试的：15000 以上（很多电脑的动态端口和 winnat 预留在 49152 以上或 1024–15000），末尾都带 188 好认
export const FALLBACK_PORTS = [18188, 28188, 38188, 18189, 18190, 28189, 28190];

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i;
export const isLoopbackUrl = u => { try { return LOOPBACK.test(new URL(u).hostname); } catch { return false; } };
export const urlPort = u => { const x = new URL(u); return Number(x.port || (x.protocol === 'https:' ? 443 : 80)); };
export const localUrl = port => `http://127.0.0.1:${port}`;
export const validPort = p => Number.isInteger(p) && p >= 1024 && p <= 65535;

// 连哪个地址：见文件开头的优先级。profileUrl 是模型档案的 comfy.url（可以没有）
export function comfyUrl({ settings = {}, profileUrl = '', defaultUrl = localUrl(DEFAULT_COMFY_PORT) } = {}) {
  const port = Number(settings.comfyPort);
  if (validPort(port) && (!profileUrl || isLoopbackUrl(profileUrl))) return localUrl(port);
  return profileUrl || defaultUrl;
}

// netsh int ipv4 show excludedportrange protocol=tcp 的输出 → [{ start, end }]。
// 英文、中文系统的表头不一样，只认「两个数字（后面可能带 *）」的行
export function parseExcludedRanges(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\d{1,5})\s+(\d{1,5})(\s+\*)?\s*$/.exec(line);
    if (m) out.push({ start: Number(m[1]), end: Number(m[2]) });
  }
  return out;
}
export const rangeOf = (port, ranges) => (ranges || []).find(r => port >= r.start && port <= r.end) || null;

// 这台电脑现在预留了哪些 TCP 端口段（只读）；不是 Windows、查不到都返回 []。
// 测试用 RECIPE_NETSH_OUTPUT 指一个假的输出文件，不去跑 netsh
export function excludedRanges() {
  if (process.env.RECIPE_NETSH_OUTPUT) return Promise.resolve(parseExcludedRanges(fs.readFileSync(process.env.RECIPE_NETSH_OUTPUT, 'utf8')));
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise(resolve => execFile('netsh', ['int', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'], { windowsHide: true, timeout: 5000 },
    (err, out) => resolve(err ? [] : parseExcludedRanges(out))));
}

// 试着在这个端口上听一下，马上关掉：{ ok, code }。EACCES = 被系统拦了（Windows 上多半是预留段），EADDRINUSE = 别的程序占着
export function tryListen(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once('error', e => resolve({ ok: false, code: e.code || 'ERR' }));
    s.listen({ port, host, exclusive: true }, () => s.close(() => resolve({ ok: true, code: null })));
  });
}

// 端口能不能给 ComfyUI 用：{ ok, reason: 'reserved' | 'in-use' | 'denied' | null, range }
export async function checkPort(port, { ranges = [], listen = tryListen } = {}) {
  const range = rangeOf(port, ranges);
  if (range) return { ok: false, reason: 'reserved', range };
  const r = await listen(port);
  if (r.ok) return { ok: true, reason: null, range: null };
  return { ok: false, reason: r.code === 'EADDRINUSE' ? 'in-use' : 'denied', range: null };
}

// 找一个能用的端口（不在预留段里、试着能听）；都不行返回 null
export async function pickFreePort({ ranges = [], listen = tryListen, candidates = FALLBACK_PORTS, avoid = [] } = {}) {
  for (const p of candidates) {
    if (avoid.includes(p)) continue;
    if ((await checkPort(p, { ranges, listen })).ok) return p;
  }
  return null;
}

const FIXES = '可以：用管理员身份运行 net stop winnat 再 net start winnat（会断一下网），或者重启电脑，或者在「模型」页的 ComfyUI 端口换一个';
// 端口用不了的人话
export function portProblemText(port, chk) {
  if (chk.reason === 'reserved') return `ComfyUI 的端口 ${port} 被 Windows 预留了（这台电脑现在预留了 ${chk.range.start}–${chk.range.end}，winnat 每次开机可能不一样），ComfyUI 开不起来。${FIXES}`;
  if (chk.reason === 'in-use') return `ComfyUI 的端口 ${port} 被其他程序占用（不是 ComfyUI），ComfyUI 无法启动。请关闭该程序，或在「模型」页更换 ComfyUI 端口`;
  return `ComfyUI 的端口 ${port} 系统不让用（多半是被 Windows 预留了），ComfyUI 开不起来。${FIXES}`;
}

// ComfyUI 自己退出了：日志末尾是 WinError 10013 / 10048 这类端口问题就换成人话，别的原样
export function explainComfyExit(tail, port) {
  if (/WinError 10013|EACCES|permission denied/i.test(tail)) return portProblemText(port, { reason: 'denied' });
  if (/WinError 10048|address already in use|EADDRINUSE/i.test(tail)) return portProblemText(port, { reason: 'in-use' });
  return explainComfyError(tail);
}

// 启动 ComfyUI 前查端口：能用就原样返回 url；被预留（或系统不让用）就换一个能用的端口、记进本机设置的 comfyPort，
// 返回新的 url；被别的程序占着、或换不了就抛错（人话）。别的电脑上的 ComfyUI（不是本机地址）不查。
// settingsFile 不给就不记（只这一次用新端口）。onSwitch(old, new) 给页面进度、日志说一句
export async function prepareComfyPort(url, { settingsFile, onSwitch, ranges, listen = tryListen } = {}) {
  if (!isLoopbackUrl(url)) return url;
  const port = urlPort(url);
  ranges ??= await excludedRanges();
  const chk = await checkPort(port, { ranges, listen });
  if (chk.ok) return url;
  if (chk.reason === 'in-use') throw new Error(portProblemText(port, chk));
  const alt = await pickFreePort({ ranges, listen, avoid: [port] });
  if (!alt) throw new Error(portProblemText(port, chk));
  if (settingsFile) {
    try { updateSettingsFile(settingsFile, s => { s.comfyPort = alt; }); }
    catch (e) { throw new Error(portProblemText(port, chk) + `（想自动换成 ${alt}，可是 ${e.message}）`); }
  }
  onSwitch?.(port, alt);
  const u = new URL(url); u.port = String(alt);
  return u.origin;
}

// 启动 ComfyUI 便携版的参数：本机地址就加 --port，和连的地址一致。
// --disable-auto-launch：--windows-standalone-build 会让 ComfyUI 开好后自己在默认浏览器里弹出网页；ArtLoom 里有「ComfyUI」页，不用它弹
export function comfyLaunchArgs(main, url, extra = []) {
  const args = ['-s', main, '--windows-standalone-build', '--disable-auto-launch'];
  if (isLoopbackUrl(url)) args.push('--port', String(urlPort(url)));
  return [...args, ...extra]; // extra：给别的程序留显存（gpu-load.mjs 的 launchReserve）
}
