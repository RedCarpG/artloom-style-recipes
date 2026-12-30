// 连别家官方的 MCP 服务（Streamable HTTP + OAuth 登录）：给「用会员积分、不发 key」的在线服务用，第一家是 Tripo 会员（tripo-studio.mjs）。
// 档案写 mcp（服务地址）和 oauth（登录服务地址）就是这一类；别的在线接口用 key，不走这里。
//
// 登录：用户在「模型」页点「登录」，浏览器打开那家自己的登录页，同意后跳回 http://127.0.0.1:<端口>/oauth/callback（server.mjs）。
//   ArtLoom 看不到账号密码，只拿到一份授权，存本机设置的 providerLogins.<接口 id>：不进 git、不回给页面、不写进日志。
//   标准流程：动态注册客户端（RFC 7591，没有写死的 client id）→ 授权码 + PKCE S256 → 刷新。照 Tripo 官方指南 2026-12 的说明写，只用假服务器测过。
// 刷新令牌多半用一次就作废：后台和出图命令是两个进程，刷新时用锁文件排队，不会互相顶掉。
import crypto from 'node:crypto';
import fs from 'node:fs';
import { readSettingsFile, updateSettingsFile } from './settings-file.mjs';
import { failure, NOT_SENT, readBody } from './remote-jobs.mjs';

const loginOf = (p, file) => readSettingsFile(file).providerLogins?.[p.id] || {};
function saveLogin(p, file, change) {
  return updateSettingsFile(file, s => {
    const next = { ...s.providerLogins?.[p.id], ...change };
    for (const k of Object.keys(next)) if (next[k] == null) delete next[k];
    s.providerLogins = { ...s.providerLogins, [p.id]: next };
    if (change.access && Array.isArray(s.models) && !s.models.includes(p.id)) s.models = [...s.models, p.id]; // 登录好了顺手启用，和填 key 一样
  }).providerLogins[p.id];
}
const NO_TOKEN = { access: null, refresh: null, expiresAt: null };
const form = (url, o, fetch) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(o).toString(), redirect: 'error', signal: AbortSignal.timeout(60e3) });
const oauthWords = (j, res) => String(j.error_description || (typeof j.error === 'string' ? j.error : j.error?.message) || `HTTP ${res.status}`).slice(0, 200);

// 登录服务自己公布的几个地址：只认同一个网站上的，免得把授权码送到别处
async function discover(p, fetch) {
  const base = new URL(p.oauth);
  let res, j;
  try { res = await fetch(base.origin + '/.well-known/oauth-authorization-server', { signal: AbortSignal.timeout(30e3) }); j = await readBody(res); } catch (e) { throw failure(`连不上${p.name}的登录服务：${e.cause?.message || e.message}`, { retry: true }); }
  if (!res.ok) throw failure(`${p.name}的登录服务暂时不可用（${res.status}）`, { retry: true });
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint']) if (j[k] && new URL(j[k]).origin !== base.origin) throw new Error(`${p.name}的登录服务给出了其他网站的地址，已停止登录`);
  if (!j.authorization_endpoint || !j.token_endpoint) throw new Error(`${p.name}的登录服务没有给出登录地址`);
  return j;
}

const waiting = new Map(); // state → { p, file, redirect, verifier, meta, at }
const results = new Map(); // 接口 id → 上次登录没成的原因
const LOGIN_MS = 10 * 60e3;
// 开始登录：返回要在浏览器里打开的地址
export async function startLogin(p, { file, redirect, fetch = globalThis.fetch }) {
  results.delete(p.id);
  const meta = await discover(p, fetch);
  let stale = false; // 上次打开了登录页、一直没跳回来：可能是注册信息在那边失效了，重新注册
  for (const [k, w] of waiting) if (Date.now() - w.at > LOGIN_MS) { waiting.delete(k); stale ||= w.p.id === p.id; }
  let me = loginOf(p, file);
  if (!me.clientId || me.redirect !== redirect || me.issuer !== p.oauth || stale) {
    if (!meta.registration_endpoint) throw new Error(`${p.name}目前不接受 ArtLoom 登录`);
    let res, j;
    try {
      res = await fetch(meta.registration_endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60e3), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: 'ArtLoom', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) });
      j = await readBody(res);
    } catch (e) { throw new Error(`连不上${p.name}的登录服务：${e.cause?.message || e.message}`); }
    if (res.status === 429) throw new Error(`${p.name}的登录服务限制了请求次数，请过几分钟再试`);
    if (!res.ok || !j.client_id) throw new Error(`${p.name}未接受 ArtLoom 的登录申请：${oauthWords(j, res)}`);
    me = saveLogin(p, file, { ...NO_TOKEN, clientId: j.client_id, redirect, issuer: p.oauth });
  }
  const state = crypto.randomBytes(24).toString('base64url'), verifier = crypto.randomBytes(48).toString('base64url');
  waiting.set(state, { p, file, redirect, verifier, meta, clientId: me.clientId, at: Date.now() });
  const u = new URL(meta.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: me.clientId, redirect_uri: redirect, ...(p.scopes ? { scope: p.scopes } : {}), resource: p.mcp, state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) u.searchParams.set(k, v);
  return u.href;
}
const tokens = (j, old = {}) => ({ access: j.access_token, refresh: j.refresh_token || old.refresh, expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
// 浏览器跳回来了：返回 { ok, name, error }。state 对不上的不理（别的网页也能让浏览器打开这个地址）
export async function finishLogin(params, { fetch = globalThis.fetch } = {}) {
  const w = waiting.get(params.get('state') || '');
  if (!w || Date.now() - w.at > LOGIN_MS) return { ok: false, error: '此登录页已过期，请回到 ArtLoom 重新点击「登录」' };
  waiting.delete(params.get('state'));
  const { p } = w, no = error => { results.set(p.id, error); return { ok: false, name: p.name, error }; };
  if (params.get('iss') && params.get('iss').replace(/\/$/, '') !== String(w.meta.issuer || p.oauth).replace(/\/$/, '')) return no('登录服务的身份对不上，已停止登录');
  if (params.get('error')) return no(params.get('error') === 'access_denied' ? '已取消授权' : `登录未完成：${String(params.get('error_description') || params.get('error')).slice(0, 200)}`);
  if (!params.get('code')) return no('登录服务没有返回授权');
  try {
    const res = await form(w.meta.token_endpoint, { grant_type: 'authorization_code', code: params.get('code'), redirect_uri: w.redirect, client_id: w.clientId, code_verifier: w.verifier, resource: p.mcp }, fetch), j = await readBody(res);
    if (!res.ok || !j.access_token) {
      if (j.error === 'invalid_client') saveLogin(p, w.file, { clientId: null });
      return no(`登录未完成：${oauthWords(j, res)}`);
    }
    saveLogin(p, w.file, tokens(j));
    return { ok: true, name: p.name };
  } catch (e) { return no(`登录未完成：${e.cause?.message || e.message}`); }
}
export const loginState = (p, file) => ({ on: !!loginOf(p, file).access, error: results.get(p.id) || '' });
export async function logout(p, { file, fetch = globalThis.fetch }) {
  const me = loginOf(p, file);
  saveLogin(p, file, NO_TOKEN); // 注册信息留着，下次登录不用再注册
  results.delete(p.id);
  if (me.refresh || me.access) try { // 顺便让那边也作废；连不上不要紧，本机的已经删了
    const m = await discover(p, fetch);
    if (m.revocation_endpoint) await form(m.revocation_endpoint, { token: me.refresh || me.access, client_id: me.clientId }, fetch);
  } catch { /* 用户还能在那家网站的「已授权应用」里取消 */ }
}

// 现在能用的令牌；快过期了先刷新。没登录、登录过期抛 { login: true }，连不上抛 { retry: true }
export async function loginToken(p, { file, fetch = globalThis.fetch }) {
  const need = () => failure(`还没有登录${p.name}，或登录已过期：请在 ArtLoom「模型」页点击「登录」`, { login: true });
  const fresh = x => x.access && x.expiresAt - Date.now() > 120e3;
  let me = loginOf(p, file);
  if (fresh(me)) return me.access;
  if (!me.access) throw need();
  const lock = `${file}.${p.id}.lock`, until = Date.now() + 90e3;
  for (;;) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EPERM') throw e;
      if (Date.now() > until) throw failure(`正在更新${p.name}的登录状态，请稍后再试`, { retry: true });
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 75e3) fs.rmSync(lock, { force: true }); } catch { /* 刚好放开了 */ }
      await new Promise(r => setTimeout(r, 100));
    }
  }
  try {
    me = loginOf(p, file); // 等锁的时候别人可能已经刷新好了
    if (fresh(me)) return me.access;
    if (!me.access) throw need();
    if (!me.refresh) { saveLogin(p, file, NO_TOKEN); throw need(); }
    const meta = await discover(p, fetch);
    let res, j;
    try { res = await form(meta.token_endpoint, { grant_type: 'refresh_token', refresh_token: me.refresh, client_id: me.clientId, resource: p.mcp }, fetch); j = await readBody(res); } catch (e) { throw failure(`连不上${p.name}的登录服务：${e.cause?.message || e.message}`, { retry: true }); }
    if (res.ok && j.access_token) return saveLogin(p, file, tokens(j, me)).access;
    if (res.status >= 500 || res.status === 429 || res.status === 408) throw failure(`${p.name}的登录服务暂时不可用（${res.status}）`, { retry: true });
    saveLogin(p, file, { ...NO_TOKEN, ...(j.error === 'invalid_client' ? { clientId: null } : {}) });
    throw need();
  } finally { fs.rmSync(lock, { force: true }); }
}

// ---- 调工具 ----
// 出错时 err.sent：'no' 肯定没做；'maybe' 说不准（没等到回答）。err.retry：可以过一会儿再问。err.tool：工具自己报的错（原样的内容）
const VERSION = '2025-06-18';
let seq = 0;
async function rpc(s, method, params, { note = false, timeoutMs = 120e3 } = {}) {
  const id = note ? undefined : ++seq, { p, key, fetch } = s;
  let res;
  try {
    res = await fetch(p.mcp, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), body: JSON.stringify({ jsonrpc: '2.0', ...(note ? {} : { id }), method, ...(params ? { params } : {}) }),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + key, ...(s.session ? { 'Mcp-Session-Id': s.session } : {}), ...(s.version ? { 'MCP-Protocol-Version': s.version } : {}) } });
    if (!res.ok) {
      const j = await readBody(res), why = typeof j.error === 'string' ? j.error : j.error?.message || j.message || `HTTP ${res.status}`, retry = res.status === 429 || res.status === 408 || res.status >= 500 || (res.status === 404 && !!s.session);
      throw failure(res.status === 401 ? `${p.name}的登录已失效：请在 ArtLoom「模型」页重新登录` : `${p.name}未接受此请求（${res.status}）：${String(why).slice(0, 300)}`, { sent: res.status < 500 && res.status !== 408 ? 'no' : 'maybe', retry, http: res.status });
    }
    if (note) { await res.body?.cancel(); return null; }
    const j = await answer(res, id);
    if (j.error) throw failure(`${p.name}未接受此请求：${String(j.error.message || j.error.code).slice(0, 300)}`, { sent: [-32600, -32601, -32602].includes(j.error.code) ? 'no' : 'maybe' });
    return { result: j.result, session: res.headers.get('mcp-session-id') };
  } catch (e) {
    if (e.sent) throw e;
    throw failure(`连不上${p.name}：${e.cause?.message || e.message}`, { sent: NOT_SENT.has(e.cause?.code) ? 'no' : 'maybe', retry: true });
  }
}
// 回答是普通 JSON，或一段事件流（里面找 id 对得上的那条，找到就不等了）
async function answer(res, id) {
  if (!/event-stream/i.test(res.headers.get('content-type') || '')) { const j = JSON.parse(await res.text()); return Array.isArray(j) ? j.find(x => x.id === id) : j; }
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf = (buf + dec.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
    for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
      const data = buf.slice(0, i).split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
      if (!data) continue;
      const j = JSON.parse(data);
      if (j.id === id && ('result' in j || 'error' in j)) return j;
    }
  }
  throw new Error('连接中断，没有收到结果');
}
const open = new Map(); // 同一个令牌的会话接着用，不用每问一次都重新握手
async function session(p, key, fetch) {
  const k = p.mcp + '\n' + key, had = open.get(k);
  if (had?.fetch === fetch) return had;
  const s = { p, key, fetch };
  const { result, session: sid } = await rpc(s, 'initialize', { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'ArtLoom', version: '1' } });
  s.session = sid; s.version = result?.protocolVersion || VERSION;
  await rpc(s, 'notifications/initialized', undefined, { note: true });
  open.clear(); open.set(k, s);
  return s;
}
// 握手失败时工具还没调，算肯定没做
const ready = (p, key, fetch) => session(p, key, fetch).catch(e => { throw failure(e.message, { ...e, sent: 'no' }); });
export async function mcpTools(p, { key, fetch = globalThis.fetch }) {
  const s = await ready(p, key, fetch), out = [];
  for (let cursor, i = 0; i < 20; i++) { const { result } = await rpc(s, 'tools/list', cursor ? { cursor } : {}); out.push(...(result?.tools || [])); cursor = result?.nextCursor; if (!cursor) break; }
  return out;
}
export async function mcpCall(p, name, args, { key, fetch = globalThis.fetch }) {
  const s = await ready(p, key, fetch);
  let r;
  try { ({ result: r } = await rpc(s, 'tools/call', { name, arguments: args })); } catch (e) { if (e.http === 404 || e.http === 401) open.clear(); throw e; }
  let v = r?.structuredContent;
  if (v === undefined) { v = (r?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n'); try { v = JSON.parse(v); } catch { /* 就是一句话 */ } }
  if (r?.isError) throw failure(`${p.name}：${toolWords(v)}`, { tool: v });
  return v;
}
const toolWords = v => String(typeof v === 'string' ? v : v?.message || (typeof v?.error === 'string' ? v.error : v?.error?.message) || JSON.stringify(v) || '未返回原因').slice(0, 300);
// 工具现在要的参数和我们准备发的对不对得上（不发请求）：对不上返回一句话。那家改了接口时，在花积分之前停下
export function argsProblem(tool, args) {
  const s = tool.inputSchema || {}, props = s.properties || {}, bad = [];
  for (const k of s.required || []) if (!(k in args)) bad.push('缺少 ' + k);
  for (const [k, v] of Object.entries(args)) {
    const d = props[k], types = d && [d.type].flat().filter(Boolean), t = typeof v === 'number' ? 'number' : typeof v;
    if (!d) bad.push('不认识 ' + k);
    else if (types.length && !types.includes(t) && !(t === 'number' && types.includes('integer'))) bad.push(k + ' 的类型不同');
    else if (d.enum && !d.enum.includes(v)) bad.push(`${k} 不接受 ${v}`);
  }
  return bad.join('、');
}
