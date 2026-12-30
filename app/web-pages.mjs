// 「网页」标签（顶栏「模型与服务」→ ComfyUI 旁边）：用户自己加的外部网页（Civitai、即梦……），嵌进 ArtLoom 看，嵌不进来的在 Edge 应用窗口开。
// 列表记在 app/settings.local.json 的 webPages（这台电脑的设置，不进 git）：
//   [{ id, name, url, mode: 'auto'|'frame'|'window', check: { frame: true|false|null, why, at } }]
// mode：auto 按检查结果（判断不了就先嵌进来试），frame / window 是用户自己切的。
// 检查（checkFrame）：后台请求一次网址，看响应头的 X-Frame-Options 和 CSP 的 frame-ancestors。只看得出「网站明说不让嵌」，
// 首页能嵌、登录页不让嵌的（Civitai：首页随便嵌，/login 和 Google、Discord 登录页都是 X-Frame-Options: DENY）嵌着永远登录不上，
// 所以再看一眼常见的登录页（loginVerdict），不让嵌就记 check.login = false，「自动」时开窗口。
// 页面里的防嵌脚本、登录要第三方 Cookie 这类还是看不出来，所以用户随时能切换「嵌进来 / 开窗口」。
// 只开列表里的网址：页面只传 id，不传网址（和 /api/open-site 一样）。
import { readSettings, updateSettings } from './paths.mjs';

const MODES = new Set(['auto', 'frame', 'window']);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/i;
// 已知要登录、嵌着登录不上的网站：旧设置里没查过登录页（check.login 没写）的也按这个开窗口
const LOGIN_HOSTS = /(^|\.)civitai\.(com|green)$/i;
const LOGIN_PATHS = ['/login', '/signin', '/sign-in'];

export const listPages = () => (Array.isArray(readSettings().webPages) ? readSettings().webPages : []).filter(p => p && p.id && p.url);
function savePages(pages) {
  updateSettings(s => { s.webPages = pages; });
}
const hostOf = url => { try { return new URL(url).hostname; } catch { return ''; } };
// 嵌着登录不上：查过登录页不让嵌，或者没查过、是已知要登录的网站
export const loginBlocked = p => p.check?.login === false || (p.check?.login === undefined && LOGIN_HOSTS.test(hostOf(p.url)));
// 这一页为什么开窗口：'blocked' 网站不让嵌，'login' 要登录（嵌着登录不上），'user' 用户自己选的；嵌进来的是 null
export function pageOpenWhy(p) {
  if (p.mode === 'frame') return null;
  if (p.check?.frame === false) return 'blocked';
  if (loginBlocked(p)) return 'login';
  return p.mode === 'window' ? 'user' : null;
}
// 这一页现在怎么开：'frame' 嵌进来，'window' 新窗口
export const pageOpenAs = p => p.mode === 'frame' || p.mode === 'window' ? p.mode : pageOpenWhy(p) ? 'window' : 'frame';
const view = p => ({ ...p, mode: MODES.has(p.mode) ? p.mode : 'auto', openAs: pageOpenAs(p), openWhy: pageOpenAs(p) === 'window' ? pageOpenWhy(p) || 'user' : null });

// 网址要是 http(s)，不能是 ArtLoom 自己（嵌进来的网页和 ArtLoom 同源就能碰到它的接口）
export function cleanUrl(raw, appPort) {
  let s = String(raw || '').trim();
  if (s && !/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s; // 只写了 civitai.com
  let u;
  try { u = new URL(s); } catch { throw new Error('网址写得不对：' + (raw || '（空的）')); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('只能加 http、https 的网址');
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (LOOPBACK.test(u.hostname) && appPort && port === Number(appPort)) throw new Error('这是 ArtLoom 自己的网址，不能嵌进来');
  return u.href;
}

// 响应头 → 能不能嵌：{ frame: true|false, why }。CSP 的 frame-ancestors 优先（浏览器也是这样），没写才看 X-Frame-Options
export function frameVerdict(headers) {
  const get = k => typeof headers.get === 'function' ? headers.get(k) : headers[k.toLowerCase()];
  const csp = String(get('content-security-policy') || '');
  const fa = csp.split(/[,;]/).map(d => d.trim()).find(d => /^frame-ancestors\b/i.test(d));
  if (fa) {
    const src = fa.split(/\s+/).slice(1).map(s => s.toLowerCase());
    const ok = src.some(s => s === '*' || s === 'http:' || /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(s));
    return ok ? { frame: true, why: '网站允许嵌入其他页面' } : { frame: false, why: `网站不允许嵌入其他页面（CSP ${fa}）` };
  }
  const xfo = String(get('x-frame-options') || '').trim().toUpperCase();
  if (xfo === 'DENY' || xfo === 'SAMEORIGIN') return { frame: false, why: `网站不允许嵌入其他页面（X-Frame-Options: ${xfo}）` };
  return { frame: true, why: '网站未限制嵌入' };
}

// 请求一次网址看响应头。先 HEAD，网站不认 HEAD（405、501）再 GET（只读头，不读正文）。连不上 → frame: null（判断不了）
export async function checkFrame(url, { fetchImpl = fetch, timeout = 8000 } = {}) {
  const at = Date.now();
  const once = async method => {
    const r = await fetchImpl(url, { method, redirect: 'follow', headers: { 'User-Agent': UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(timeout) });
    try { await r.body?.cancel(); } catch { /* 读不读都行 */ }
    return r;
  };
  let r;
  try {
    r = await once('HEAD');
    if ([403, 405, 501].includes(r.status)) r = await once('GET');
  } catch (e) {
    return { frame: null, why: '连不上，判断不了：' + (e.cause?.code || e.name === 'TimeoutError' ? (e.cause?.code || '超时') : e.message), at };
  }
  const v = frameVerdict(r.headers);
  // 网站拦了机器请求（403 这类）又没写不让嵌：说不准，先嵌进来试
  if (v.frame && r.status >= 400) return { frame: null, why: `网站回了 ${r.status}，判断不了`, at };
  if (v.frame === false) return { ...v, at };
  const login = await loginVerdict(r.url || url, { fetchImpl, timeout });
  return login ? { ...v, ...login, at } : { ...v, login: true, at };
}

// 首页能嵌，再看常见的登录页（/login、/signin、/sign-in，一起问）：有一个存在又不让嵌 → { login: false, why }；都没有、连不上 → null（不知道）
export async function loginVerdict(url, { fetchImpl = fetch, timeout = 8000 } = {}) {
  let origin;
  try { origin = new URL(url).origin; } catch { return null; }
  const one = async p => {
    try {
      const r = await fetchImpl(origin + p, { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(timeout) });
      try { await r.body?.cancel(); } catch { /* 读不读都行 */ }
      // 跳转（307 到带回跳参数的登录页）也算有这一页：Civitai 的 /login 就是 307 + DENY
      if (r.status >= 400 && r.status !== 401 && r.status !== 403) return null;
      const v = frameVerdict(r.headers);
      return v.frame === false ? { login: false, why: `首页能嵌，登录页（${p}）不让嵌：嵌着登录不上，要在窗口里登录` } : null;
    } catch { return null; }
  };
  return (await Promise.all(LOGIN_PATHS.map(one))).find(Boolean) || null;
}

const newId = (name, pages) => {
  const base = (String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'page').slice(0, 24);
  let id = base;
  for (let k = 2; pages.some(p => p.id === id) || id === 'comfy'; k++) id = `${base}-${k}`;
  return id;
};

// 接口（routes.mjs 接进路由表）。check 换成假的给测试用（RECIPE_WEBPAGE_CHECK=frame|login|window|unknown：不真去请求网站）
const hostPort = req => String(req.headers.host || '').match(/:(\d+)$/)?.[1];
// body 是 http.mjs 的读请求体，由 routes.mjs 传进来：这个文件不导入 http.mjs，测试直接导入它也不会拖着别的模块不退出
export function webPageRoutes({ body, check = checkFrame }) {
  const fake = process.env.RECIPE_WEBPAGE_CHECK;
  // login：首页能嵌、登录页不让嵌
  if (fake) check = async () => ({ frame: fake === 'frame' || fake === 'login' ? true : fake === 'window' ? false : null, ...(fake === 'frame' || fake === 'login' ? { login: fake !== 'login' } : {}), why: '测试：没去请求网站', at: Date.now() });
  const find = id => {
    const pages = listPages(), p = pages.find(p => p.id === id);
    if (!p) throw new Error('没有这个网页：' + id);
    return { pages, p };
  };
  return {
    'GET /api/web-pages': async () => ({ pages: listPages().map(view) }),
    // 加一个：{ url, name? }。加的时候查一次能不能嵌（最多等几秒）
    'POST /api/web-pages': async (req) => {
      const b = await body(req);
      const url = cleanUrl(b.url, hostPort(req));
      const pages = listPages();
      if (pages.some(p => p.url === url)) throw new Error('这个网址已经加过了');
      const host = new URL(url).hostname.replace(/^www\./, '');
      const name = String(b.name || '').trim().slice(0, 30) || host;
      const page = { id: newId(/[a-z0-9]/i.test(name) ? name : host, pages), name, url, mode: 'auto', check: await check(url) };
      savePages([...pages, page]);
      return view(page);
    },
    // 改名字、切换嵌入方式：{ name?, mode? }
    'POST /api/web-pages/:id': async (req, { id }) => {
      const b = await body(req);
      const { pages, p } = find(id);
      if (b.mode != null) { if (!MODES.has(b.mode)) throw new Error('嵌入方式只能是 auto、frame、window'); p.mode = b.mode; }
      if (b.name != null) p.name = String(b.name).trim().slice(0, 30) || p.name;
      savePages(pages);
      return view(p);
    },
    'POST /api/web-pages/:id/check': async (req, { id }) => {
      const { pages, p } = find(id);
      p.check = await check(p.url);
      savePages(pages);
      return view(p);
    },
    'DELETE /api/web-pages/:id': async (req, { id }) => {
      const { pages } = find(id);
      savePages(pages.filter(p => p.id !== id));
      return { ok: true };
    },
  };
}
