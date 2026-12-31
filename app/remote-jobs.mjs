// 要等几分钟的在线生成（视频 app/video-providers.mjs、3D 模型 app/model3d-providers.mjs）共用的三步：交单、问状态、下载。
// 交单只交一次（花钱的是它）；拿到单号先存盘，之后问状态、下载都不花钱，断了照单号接着来。
// proto（一种「说法」）：remote(json, p) → 存盘用的单号；poll(p, remote, key) → 问状态的请求；
//   refused?(json) → 回答是 200、里面写着没收的，返回原因；
//   read(json, p, remote) → { state: 'queued' | 'running' | 'done' | 'failed', progress?（0～1）, url | b64, cost?, error?, next?（再问一个地址） }
import fs from 'node:fs';
import http2 from 'node:http2';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const join = (base, p) => String(base).replace(/\/+$/, '') + p;
export const bearer = key => ({ Authorization: 'Bearer ' + key });
export const post = (url, headers, body) => ({ url, method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
export const words = e => (typeof e === 'string' ? e : e?.message || (Array.isArray(e) ? e.map(x => x?.msg || x?.message).filter(Boolean).join('；') : ''));

// err.sent：'no' 肯定没交成（那家拒绝了、根本没连上）；'maybe' 说不准（发出去了没等到回答）：不能自动再交
export const NOT_SENT = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
export const failure = (msg, x) => Object.assign(new Error(msg), x);
export async function readBody(res) { const t = await res.text(); try { return JSON.parse(t); } catch { return { error: t.slice(0, 200) }; } }
// 各家的报错多是英文：常见的几种（没钱、key 不对、太频繁）后面补一句中文和怎么办
export function errorHint(status, text = '') {
  if (status === 402 || (status >= 400 && status < 500 && /insufficient|balance|credits?\b|quota|billing|余额|欠费/i.test(text))) return '（账户余额或额度不足，请到该平台充值或查看额度）';
  if (status === 401) return '（密钥无效，请在「模型」页更换密钥）';
  if (status === 403) return '（没有使用权限，请检查该平台账户和密钥的权限）';
  return status === 429 ? '（请求过于频繁，请稍后重试）' : '';
}
export const reason = (j, res) => (words(j?.error ?? j?.detail ?? j?.message) || `HTTP ${res.status}`).slice(0, 300);

// make() 给出请求（只发一次）
export async function submitRemote(p, proto, make, { fetch = globalThis.fetch, timeoutMs = 120e3 } = {}) {
  const r = make();
  let res, j;
  try { res = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body, signal: AbortSignal.timeout(timeoutMs) }); j = await readBody(res); } catch (e) {
    throw failure(`连不上${p.name}：${e.cause?.message || e.message}`, { sent: NOT_SENT.has(e.cause?.code) ? 'no' : 'maybe' });
  }
  if (!res.ok) throw failure(`${p.name}未接受此请求（${res.status}）：${reason(j, res)}${errorHint(res.status, reason(j, res))}`, { sent: res.status < 500 && res.status !== 408 ? 'no' : 'maybe' });
  const no = proto.refused?.(j); // 回答是 200，里面写着没收
  if (no) throw failure(`${p.name}未接受此请求：${String(no).slice(0, 300)}`, { sent: 'no' });
  const remote = proto.remote(j, p);
  if (!remote) throw failure(`${p.name}的回答里没有单号：${JSON.stringify(j).slice(0, 200)}`, { sent: 'maybe' });
  return remote;
}
// 问一次。连不上、那家临时出错抛 { retry: true }；单子查不到了、key 不对抛普通错误
export async function checkRemote(p, proto, remote, { key, fetch = globalThis.fetch, what = '成品' } = {}) {
  let r = proto.poll(p, remote, key);
  for (let i = 0; i < 2; i++) {
    let res, j;
    try { res = await fetch(r.url, { headers: r.headers, signal: AbortSignal.timeout(120e3) }); j = await readBody(res); } catch (e) { throw failure(`连不上${p.name}：${e.cause?.message || e.message}`, { retry: true }); }
    if (!res.ok) throw failure(`${p.name}查询失败（${res.status}）：${reason(j, res)}`, { retry: res.status === 429 || res.status === 408 || res.status >= 500 });
    const s = proto.read(j, p, remote);
    if (!s.next) return s;
    r = { ...r, url: s.next };
  }
  throw failure(`${p.name}说做完了，但没有给出${what}`, {});
}
// 存到 file（边下边写，不整个读进内存）。带 key 的 headers 只发给那一家自己的地址，不跟着跳转、也不给存成品的网站
export async function saveRemote(p, got, file, { headers = {}, fetch = globalThis.fetch, what = '成品', h2 = false } = {}) {
  if (got.b64) return fs.writeFileSync(file, Buffer.from(got.b64, 'base64'));
  if (!got.url) throw new Error(`${p.name}说做完了，但没有给出${what}`);
  // 自己的地址：同一个网址，或它的下级域名（OpenRouter 会给 eu.openrouter.ai）
  const base = new URL(p.baseUrl), own = u => { const x = new URL(u); return x.origin === base.origin || (x.protocol === 'https:' && x.hostname.endsWith('.' + base.hostname)); };
  let url = got.url, res;
  for (let i = 0; ; i++) {
    res = await fetch(url, { headers: own(url) ? headers : {}, redirect: 'manual' });
    if (!(res.status >= 300 && res.status < 400) || !res.headers.get('location') || i >= 5) break;
    url = new URL(res.headers.get('location'), url).href;
  }
  if (res.status === 403 && h2) return saveH2(url, file); // 有的存文件的网站只收 HTTP/2（Tripo 官方说明里写的）
  if (!res.ok || !res.body) throw new Error(`下载失败（${res.status}）`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
}
// 用 HTTP/2 再下一次（Node 的 fetch 只用 HTTP/1.1）。地址是临时签名的，不带任何登录信息
export async function saveH2(url, file) {
  const u = new URL(url), c = http2.connect(u.origin);
  try {
    await new Promise((ok, no) => {
      c.on('error', no);
      const r = c.request({ ':path': u.pathname + u.search });
      r.setTimeout(120e3, () => r.destroy(new Error('下载超时')));
      r.on('error', no);
      r.on('response', h => { if (h[':status'] !== 200) { r.close(); return no(new Error(`下载失败（${h[':status']}）`)); } pipeline(r, fs.createWriteStream(file)).then(ok, no); });
    });
  } finally { c.destroy(); }
}
