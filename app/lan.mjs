// 局域网访问：手机、平板在同一个网络里看图、挑图、打分、收藏。默认关，设置里开。
//
// 单独一个监听（默认端口 17569），不是把主后台放到局域网上：主后台能改设置、出图花钱、启动程序，仍然只认本机。
// 这边只有一张小页面（app/lan/）和下面 handle() 里列出来的几个接口，没列的一律没有。
//   · 要口令（6 位数字，每台电脑自己生成）；输错 5 次锁一分钟，再错翻倍，最长一小时
//   · 登录记在 cookie 里（HttpOnly、SameSite=Strict），值由 secret 算出；换口令时 secret 一起换，登录过的设备都退出
//   · 只收内网地址来的请求；Host 只认本机的 IP（防 DNS 重绑定）；写操作的 Origin 必须是这个地址
// 局域网里走的是 http，没有加密：界面上写明只在自己家的网络里开。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { APP_DIR, IMAGE_EXT, PUBLIC, readSettings, updateSettings } from './paths.mjs';
import { resolveData } from './cards.mjs';
import { library } from './recipes.mjs';
import { body, send, sendFile, sendThumb } from './http.mjs';
import { routes } from './routes.mjs';

export const LAN_PORT = 17569; // 17567 是主后台，17568 是 npm run dev
const COOKIE = 'artloom_lan', PAGE = path.join(APP_DIR, 'lan');
const FILES = { '/': [PAGE, 'index.html'], '/lan.js': [PAGE, 'lan.js'], '/lan.css': [PAGE, 'lan.css'], '/icon.png': [PUBLIC, 'icon.png'] };

// ---- 地址 ----
const v4 = a => String(a || '').replace(/^::ffff:/, '');
// 内网地址：10.*、172.16–31.*、192.168.*、169.254.*、100.64–127.*（Tailscale 这类）、本机
export function isPrivate(addr) {
  const p = v4(addr).split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return addr === '::1';
  const [a, b] = p;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}
// 手机能打开的地址，最像家里路由器那个排前面；虚拟网卡（WSL、Docker、虚拟机）手机连不上，不列
export function lanAddresses(ifs = os.networkInterfaces()) {
  const rank = a => a.startsWith('192.168.') ? 0 : a.startsWith('10.') ? 1 : a.startsWith('172.') ? 2 : 3;
  return Object.entries(ifs).filter(([n]) => !/vEthernet|WSL|docker|br-|veth|virtualbox|vmware|vmnet|hyper-v/i.test(n))
    .flatMap(([, list]) => (list || []).filter(x => (x.family === 'IPv4' || x.family === 4) && !x.internal && isPrivate(x.address) && !x.address.startsWith('169.254.')).map(x => x.address))
    .sort((a, b) => rank(a) - rank(b));
}
const ownHosts = port => new Set(['127.0.0.1', ...Object.values(os.networkInterfaces()).flat().filter(x => x.family === 'IPv4' || x.family === 4).map(x => x.address)].map(a => `${a}:${port}`));

// ---- 口令 ----
const newCode = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');
const conf = () => { const l = readSettings().lan; return l && typeof l === 'object' ? l : {}; };
const token = secret => crypto.createHmac('sha256', String(secret)).update('artloom-lan').digest('hex');
const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
const fails = { n: 0, until: 0 };
function authed(req) {
  const { secret } = conf();
  const c = String(req.headers.cookie || '').split(/;\s*/).find(s => s.startsWith(COOKIE + '='));
  return !!secret && !!c && same(c.slice(COOKIE.length + 1), token(secret));
}
function login(res, code) {
  const { code: want, secret } = conf(), left = Math.ceil((fails.until - Date.now()) / 1000);
  if (left > 0) return send(res, 429, { error: `输错次数过多，请 ${left > 90 ? Math.ceil(left / 60) + ' 分钟' : left + ' 秒'}后再试` });
  if (!want || !secret || !same(String(code || '').trim(), want)) {
    if (++fails.n >= 5) fails.until = Date.now() + Math.min(3600e3, 60e3 * 2 ** (fails.n - 5));
    return send(res, 401, { error: '口令不正确' });
  }
  fails.n = 0; fails.until = 0;
  res.setHeader('Set-Cookie', `${COOKIE}=${token(secret)}; Path=/; Max-Age=${30 * 86400}; HttpOnly; SameSite=Strict`);
  send(res, 200, { ok: true });
}

// ---- 数据：只给手机页要的，不带本机路径、提示词、模型设置 ----
export function lanLibrary(lib = library()) {
  const nameOf = (list, id) => list.find(x => x.id === id)?.name || id;
  return {
    recipes: lib.recipes.filter(r => !r._error && r.runs?.length).map(r => ({
      id: r.id, name: r.kind === 'convert' ? r.name || r.id : `${nameOf(lib.characters, r.character)} × ${nameOf(lib.styles, r.style)}`, dir: r._dir, cover: r.cover || null,
      runs: r.runs.filter(x => x.file && !x.failed).map(x => ({ id: x.id, file: x.file, version: x.version, variant: x.variant || '', date: x.date || '', score: x.score ?? null, aiScore: x.aiScore ?? null, pick: x.pick || '', notes: x.notes || '' })),
    })).filter(r => r.runs.length).sort((a, b) => (b.runs.at(-1).date || '').localeCompare(a.runs.at(-1).date || '')),
    favorites: (lib.favorites || []).map(f => f.path),
  };
}
// 借用主后台的接口：只放行挑好的几项
const call = (key, params, data) => routes[key](Readable.from([Buffer.from(JSON.stringify(data))]), params);
const pickKeys = (o, keys) => Object.fromEntries(keys.filter(k => o && Object.hasOwn(o, k)).map(k => [k, o[k]]));
// 能看的文件：角色、风格、配方里的图片
const imageRel = rel => /^(characters|styles|recipes)\//.test(rel) && IMAGE_EXT.has(path.extname(rel).toLowerCase()) && !rel.includes('\\') && !rel.split('/').some(s => s === '..' || s === '_deleted' || (s.startsWith('.') && s.length > 1)) ? rel : null;

async function handle(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  try {
    const host = String(req.headers.host || '');
    if (!isPrivate(req.socket.remoteAddress) || !ownHosts(server?.address()?.port).has(host)) return send(res, 403, { error: '仅支持同一局域网内通过 IP 地址访问' });
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (!read && req.headers.origin !== `http://${host}`) return send(res, 403, { error: '请求来源不正确' });
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (read && Object.hasOwn(FILES, p)) return sendFile(res, path.join(...FILES[p]), req);
    if (req.method === 'POST' && p === '/api/login') return login(res, (await body(req, 1000)).code);
    if (!authed(req)) return send(res, 401, { error: '请输入口令' });
    if (read && p === '/api/lan/library') return send(res, 200, lanLibrary());
    const img = read && /^\/(data|thumb)\/(.+)$/.exec(p);
    if (img) {
      const rel = imageRel(img[2]);
      if (!rel) return send(res, 404, { error: '找不到文件' });
      return img[1] === 'thumb' ? await sendThumb(res, req, rel) : sendFile(res, resolveData(rel), req);
    }
    const run = req.method === 'PATCH' && /^\/api\/recipes\/([^/]+)\/runs\/([^/]+)$/.exec(p);
    if (run) {
      await call('PATCH /api/recipes/:id/runs/:run', { id: run[1], run: run[2] }, pickKeys(await body(req, 1e5), ['score', 'pick', 'notes']));
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/favorites') {
      const b = await body(req, 1e4);
      if (!imageRel(String(b.path || ''))) throw new Error('找不到这张图');
      await call('POST /api/favorites', {}, { path: b.path, on: !!b.on });
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: '此操作仅可在电脑上进行' });
  } catch (e) { if (!res.headersSent) send(res, e.code === 404 ? 404 : 400, { error: e.message }); else res.destroy(); }
}

// ---- 开关 ----
let server = null, problem = '';
export async function stopLan() {
  const s = server; server = null;
  if (!s) return;
  s.closeAllConnections?.();
  await new Promise(r => s.close(r));
}
export async function startLan() {
  await stopLan(); problem = '';
  const port = Number(process.env.RECIPE_LAN_PORT ?? conf().port ?? LAN_PORT);
  const s = http.createServer(handle);
  try {
    await new Promise((ok, no) => { s.once('error', no); s.listen(port, '0.0.0.0', ok); });
    s.on('error', e => console.error('局域网访问出错：', e.message));
    server = s;
  } catch (e) {
    problem = e.code === 'EADDRINUSE' ? `端口 ${port} 被其他程序占用` : e.code === 'EACCES' ? `端口 ${port} 被系统预留` : e.message;
  }
}
export function lanView() {
  const c = conf(), port = server?.address()?.port || null;
  return { on: !!c.on, running: !!server, problem, port, code: c.on ? c.code || '' : '', urls: port ? lanAddresses().map(a => `http://${a}:${port}`) : [] };
}
export async function setLan({ on, renew } = {}) {
  updateSettings(s => {
    const l = s.lan && typeof s.lan === 'object' ? s.lan : (s.lan = {});
    if (on != null) l.on = !!on;
    if (renew || !l.code || !l.secret) { l.code = newCode(); l.secret = crypto.randomBytes(32).toString('hex'); }
  });
  if (renew) { fails.n = 0; fails.until = 0; }
  if (on === true && !server) await startLan();
  if (on === false) { await stopLan(); problem = ''; }
  return lanView();
}
// 主后台启动时：上次开着就接着开
export const lanBoot = () => conf().on ? startLan().then(() => { if (problem) console.error('局域网访问未能开启：' + problem); }) : null;

Object.assign(routes, {
  // 局域网访问的状态和开关，只在主后台上（本机才能改）：{ on, running, problem, port, code, urls }；POST { on } / { renew: true }
  'GET /api/lan': () => lanView(),
  'POST /api/lan': async req => { const b = await body(req); return setLan({ on: typeof b.on === 'boolean' ? b.on : undefined, renew: b.renew === true }); },
});
