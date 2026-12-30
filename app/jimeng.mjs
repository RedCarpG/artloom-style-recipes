// 即梦登录、在线工具余额（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { listTools } from './tools.mjs';
import { APP_DIR, DATA } from './paths.mjs';

// ---- 即梦登录（页面上的「登录即梦」）----
// ArtLoom 在 Claude 外面跑（双击 启动 ArtLoom.cmd）：Claude 会话里登录的即梦，凭据跟着 Claude 的 MSIX 虚拟化走，这里看不到，
// 所以由 ArtLoom 自己发起登录：auth login 在默认浏览器打开授权页，后台 auth wait 等用户确认（最多 5 分钟），凭据存在这边。
// 测试用 RECIPE_JIMENG_CLI 指向一个假的 .mjs 脚本
const JIMENG_CLI = process.env.RECIPE_JIMENG_CLI || (p => fs.existsSync(p) ? p : 'dreamina-canvas')(path.join(APP_DIR, '..', '.local', 'bin', 'dreamina-canvas.exe'));
function jimengCli(args, timeout = 30000) {
  const env = { ...process.env, DREAMINA_CANVAS_STATE_DIR: process.env.DREAMINA_CANVAS_STATE_DIR || path.join(APP_DIR, '..', 'tmp', 'jimeng-state') };
  const [exe, pre] = /\.m?js$/i.test(JIMENG_CLI) ? [process.execPath, [JIMENG_CLI]] : [JIMENG_CLI, []];
  return new Promise(resolve => execFile(exe, [...pre, ...args, '--format', 'json', '--non-interactive'], { env, windowsHide: true, timeout, maxBuffer: 8 << 20 }, (err, out, errOut) => {
    const line = `${out || ''}\n${errOut || ''}`.trim().split(/\r?\n/).reverse().find(l => l.startsWith('{'));
    let json = null; try { json = JSON.parse(line); } catch { /* 没有 JSON */ }
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, json, missing: err?.code === 'ENOENT' });
  }));
}
let jimengLogin = null; // { state: waiting|done|failed, url, userCode, error, at }
const loginView = () => jimengLogin && { state: jimengLogin.state, url: jimengLogin.url, userCode: jimengLogin.userCode, error: jimengLogin.error };
const cliError = r => r.missing ? '未找到即梦 CLI：先双击 安装作图环境.cmd' : r.json?.error ? `${r.json.error.message || ''}${r.json.error.reason ? '（' + r.json.error.reason + '）' : ''}` : '即梦 CLI 无响应';
// 即梦 CLI 每次要 1.5～5 秒（auth status 约 3 秒）：结果记一会儿，页面打开时先在后台问，点按钮时就不用等。
// 登上了记 10 分钟，没登录记 30 秒（用户可能在别处登录）；?fresh=1 强制重问；同时来的几个请求共用一次 CLI 调用
let authCache = null, authAsking = null; // { loggedIn, expiresAt, error, at }
export async function jimengAuth(fresh = false) {
  if (jimengLogin?.state === 'waiting') return { loggedIn: false, login: loginView() };
  const ttl = authCache?.loggedIn ? 600e3 : 30e3;
  if (!fresh && authCache && Date.now() - authCache.at < ttl) return { ...authCache, login: loginView() };
  authAsking ||= jimengCli(['auth', 'status']).then(r => {
    authCache = r.missing ? { loggedIn: false, error: cliError(r), at: Date.now() }
      : { loggedIn: !!r.json?.data?.loggedIn, expiresAt: r.json?.data?.expiresAt || null, at: Date.now() };
  }).finally(() => { authAsking = null; });
  await authAsking;
  return { ...authCache, login: loginView() };
}
// ---- 在线工具还剩多少积分（顶栏「模型与服务」菜单、「模型」页）----
// 工具清单里写了 balance（查余额的引擎名）的才查，现在只有 jimeng；别的（Midjourney 这类）没有命令行能查，页面上写「去网站看」。
// 查一次要 5～7 秒：记着上次的结果和时间，先给旧的，过了 5 分钟就在后台再查（下次打开就是新的）；?fresh=1 等这次查完。
// 出图、报价结束时（startDrawJob 的 close）标成过期。出错也记着，1 分钟内不重查
const CREDIT_TTL = 5 * 60e3, CREDIT_ERR_TTL = 60e3;
// 即梦给的时间可能是秒、毫秒或日期字符串
const toMs = v => typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : v ? Date.parse(v) || null : null;
const BALANCE_ENGINES = {
  async jimeng() {
    const r = await jimengCli(['auth', 'account']);
    if (r.missing) return { state: 'nocli', error: '未安装即梦 CLI：双击 安装作图环境.cmd，选上即梦' };
    const d = r.json?.ok ? r.json.data : null;
    // 即梦 CLI 给的数字是字符串（"available":"412"），先转成数
    const num = v => (v === '' || v == null ? NaN : Number(v));
    const available = d ? num(d.credits?.available ?? d.availableCredits) : NaN;
    if (!Number.isFinite(available)) {
      const a = await jimengAuth(true).catch(() => null); // 分清是没登录还是别的错
      if (a && !a.loggedIn && !a.error) return { state: 'login', error: 'ArtLoom 的即梦未登录' };
      return { state: 'error', error: '查不到积分：' + cliError(r) };
    }
    // 最早过期的那一笔，7 天内过期就提示
    const soon = (d.credits?.details || []).map(x => ({ credits: num(x.available), at: toMs(x.expiresAt) }))
      .filter(x => x.at && x.credits > 0 && x.at - Date.now() < 7 * 86400e3).sort((a, b) => a.at - b.at)[0] || null;
    return { state: 'ok', available, expiring: soon, vip: !!d.isVip };
  },
};
const creditCache = new Map(); // 引擎 → { value, at, stale, p }
function creditRefresh(engine) {
  const c = creditCache.get(engine) || {};
  creditCache.set(engine, c);
  return c.p ||= BALANCE_ENGINES[engine]().catch(e => ({ state: 'error', error: '查不到积分：' + e.message }))
    .then(v => { Object.assign(c, { value: v, at: Date.now(), stale: false, p: null }); return v; });
}
async function creditOf(engine, fresh) {
  const c = creditCache.get(engine);
  if (fresh || !c?.value) await creditRefresh(engine);
  else if (c.stale || Date.now() - c.at > (c.value.state === 'ok' ? CREDIT_TTL : CREDIT_ERR_TTL)
    || (c.value.state === 'login' && engine === 'jimeng' && authCache?.loggedIn)) creditRefresh(engine); // 刚在页面上登录了即梦：马上重查

  const now = creditCache.get(engine);
  return { ...now.value, checkedAt: now.at, refreshing: !!now.p };
}
export const creditsStale = () => { for (const c of creditCache.values()) c.stale = true; };
// [{ id, name, site, state: ok|login|nocli|error|site, available, expiring: { credits, at }, checkedAt, refreshing, error }]
export async function credits(only, fresh) {
  const tools = listTools(DATA).filter(t => t.kind === 'online' && (!only || t.id === only));
  return Promise.all(tools.map(async t => {
    const base = { id: t.id, name: t.name, site: /^https?:\/\//i.test(t.site || '') ? t.site : null };
    if (!BALANCE_ENGINES[t.balance]) return { ...base, state: 'site' }; // 没法自动查：去网站看
    return { ...base, ...await creditOf(t.balance, fresh) };
  }));
}

// 记着「已登录」但其实过期了：出图会报「没登录」，页面给「登录即梦」，点了 auth login 会重新要授权，不用另外清
export async function startJimengLogin() {
  if (jimengLogin?.state === 'waiting') return { loggedIn: false, login: loginView() };
  // --no-browser：CLI 自己开浏览器要多等，而且开在哪个浏览器说不准；页面点按钮时已经开了一个新标签页，拿到链接就跳过去
  const r = await jimengCli(['auth', 'login', '--no-browser']);
  const d = r.json?.data;
  if (!r.json?.ok || !d) throw new Error('即梦登录启动失败：' + cliError(r));
  if (d.status === 'reused' || d.status === 'logged_in') { jimengLogin = { state: 'done', at: Date.now() }; authCache = { loggedIn: true, at: Date.now() }; return { loggedIn: true, login: loginView() }; }
  const ch = d.challenge || {};
  if (!ch.deviceCode) throw new Error('即梦未返回授权链接');
  jimengLogin = { state: 'waiting', url: ch.verificationUriComplete || ch.verificationUri || '', userCode: ch.userCode || '', at: Date.now() };
  const me = jimengLogin;
  // 等用户在浏览器里确认；只等这一个，不并发、不重发 login（40011 单次等完、40014 链接过期 → 页面上再点一次）
  jimengCli(['auth', 'wait', '--device-code', ch.deviceCode, '--timeout', '5m'], 330000).then(w => {
    if (jimengLogin !== me) return;
    if (w.json?.ok && w.json.data?.status === 'logged_in') { me.state = 'done'; authCache = { loggedIn: true, at: Date.now() }; }
    else { me.state = 'failed'; me.error = w.json?.error?.code === 40014 ? '授权链接过期了，再点一次「登录即梦」' : w.json?.error?.code === 40011 ? '5 分钟内未在浏览器中确认，请重新点击「登录即梦」' : '登录失败：' + cliError(w); }
  });
  return { loggedIn: false, login: loginView() };
}
