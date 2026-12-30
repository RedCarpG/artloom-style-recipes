// Tripo 会员：通过 Tripo 官方的 Studio MCP 生成 3D 模型，扣的是网站会员的积分（tripo.json 那条接口用的是另外充值的余额）。
// model3d-providers.mjs 的 'tripo-mcp' 用这里；登录、怎么调工具在 mcp.mjs。
// 依据（2026-12-30）：https://www.tripo3d.ai/product-doc/studio/mcp/mcp-guide （允许自己写的客户端连接）、
//   https://github.com/Tripo-Developer/Tripo-Studio-MCP （流程、参考积分）。参数的完整说明要登录后才看得到，所以交单前先拿 tools/list 对一遍（argsProblem）。
//   只用假服务器测过，没有真调过。
// 只交一次：每单带一个固定的 idempotency_key，说不准交没交成时用它去查（findTask），查到就接着取，不会再交。
import { failure } from './remote-jobs.mjs';
import { argsProblem, mcpCall, mcpTools } from './mcp.mjs';

const TASK = 'tripo_get_model_task', ASSET = 'tripo_get_model_asset', FIND = 'tripo_get_model_task_by_idempotency_key', GRANT = 'tripo_create_image_upload_grant';
const toolFor = n => (!n ? 'tripo_text_to_model' : n === 1 ? 'tripo_image_to_model' : 'tripo_multiview_to_model');
const idKey = id => 'artloom-' + id;
const taskOf = v => (v?.task && typeof v.task === 'object' ? v.task : v) || {};
// 工具报错里写的下一步（action）：在哪一层没写死，找一遍
function actionOf(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 4) return '';
  if (typeof v.action === 'string') return v.action;
  for (const x of Object.values(v)) { const a = actionOf(x, depth + 1); if (a) return a; }
  return '';
}

function argsFor(m, job, tex, keys, id) {
  const base = { family: m.family, model_version: m.id, ...tex, ...(job.faces ? { face_limit: job.faces } : {}), idempotency_key: idKey(id) };
  if (!keys.length) return { prompt_text: job.prompt, ...base };
  return keys.length === 1 ? { image_key: keys[0], ...base } : { ...Object.fromEntries(keys.map((k, i) => [job.views[i], k])), ...base };
}
async function upload(p, r, x) {
  const mime = r.mime || 'image/png', v = await mcpCall(p, GRANT, { content_type: mime, size_bytes: r.data.length }, x), g = v?.upload_grant || v;
  if (!g?.upload_url || !g.object_key || !/^https:|^http:\/\/127\.0\.0\.1[:/]/.test(g.upload_url)) throw new Error('没有给出可用的上传地址');
  const extra = Object.fromEntries(Object.entries(g.required_headers || {}).filter(([k]) => !/^(host|content-length)$/i.test(k)).map(([k, v]) => [k.toLowerCase(), String(v)]));
  // 上传地址是临时签名的，只带它要的那几个头，不带登录信息，也不跟着跳转
  const res = await x.fetch(g.upload_url, { method: 'PUT', headers: { 'content-type': mime, ...extra }, body: r.data, redirect: 'error', signal: AbortSignal.timeout(180e3) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return g.object_key;
}

// 这一单在不在：查到返回单号，没有返回 null；连不上照样抛错
export async function findTask(p, m, job, { key, id, fetch = globalThis.fetch }) {
  const v = await mcpCall(p, FIND, { creation_tool: toolFor(job.refs.length), idempotency_key: idKey(id) }, { key, fetch }), t = taskOf(v);
  return v?.found !== false && t.task_id ? { id: t.task_id } : null;
}
export async function submitTask(p, m, job, tex, { key, id, fetch = globalThis.fetch }) {
  const x = { key, fetch }, name = toolFor(job.refs.length);
  let args;
  try {
    const tools = new Map((await mcpTools(p, x)).map(t => [t.name, t])), lost = [name, TASK, ASSET, FIND, ...(job.refs.length ? [GRANT] : [])].filter(n => !tools.has(n));
    const why = lost.length ? '缺少 ' + lost.join('、') : argsProblem(tools.get(name), argsFor(m, job, tex, job.refs.map(() => 'key'), id));
    if (why) throw new Error(`${p.name}的接口和 ArtLoom 不一致（${why}），需要更新 ArtLoom。可先用「在网站完成」生成`);
    const keys = [];
    for (const r of job.refs) try { keys.push(await upload(p, r, x)); } catch (e) { throw new Error(`图片上传失败：${e.cause?.message || e.message}`); }
    args = argsFor(m, job, tex, keys, id);
  } catch (e) { throw failure(e.message, { sent: 'no' }); } // 到这里都还没交单
  let err;
  try {
    const t = taskOf(await mcpCall(p, name, args, x));
    if (t.task_id) return { id: t.task_id };
  } catch (e) {
    const act = actionOf(e.tool);
    if (e.sent === 'no' || (e.tool !== undefined && act && act !== 'recover_task')) throw failure(e.message, { sent: 'no' });
    err = e;
  }
  const found = await findTask(p, m, job, { key, id, fetch }).catch(() => null);
  if (found) return found;
  throw failure(err?.message || `${p.name}没有返回单号`, { sent: 'maybe' });
}
const PENDING = { accept: 'queued', admitting: 'queued', submit: 'queued', queued: 'queued' }, BAD = { fail: '生成失败', failed: '生成失败', expire: '任务已过期', cancel: '任务已取消' };
export async function checkTask(p, remote, { key, fetch = globalThis.fetch }) {
  // 工具报错（isError）多半是临时的，任务还在：过一会儿再问
  const ask = (n, a) => mcpCall(p, n, a, { key, fetch }).catch(e => { throw failure(e.message, { retry: !!e.retry || e.tool !== undefined }); });
  const state = t => (t.status === 'success' ? 'done' : BAD[t.status] ? 'failed' : PENDING[t.status] || 'running'), why = t => [t.error, t.safe_error, t].map(e => (typeof e === 'string' ? e : e?.message)).find(Boolean) || BAD[t.status];
  const t = taskOf(await ask(TASK, { task_id: remote.id })), s = state(t);
  if (s === 'failed') return { state: s, error: why(t) };
  if (s !== 'done') return { state: s };
  const mid = t.model_ids?.[0] || t.model_id;
  if (!mid) throw failure(`${p.name}说做完了，但没有给出 3D 模型`, {});
  const v = await ask(ASSET, { model_id: mid }), a = v?.asset || v?.model || v || {}, preview = [a.preview_url, a.thumbnail_url, a.rendered_image_url].find(u => typeof u === 'string');
  if (a.model_url) return { state: 'done', url: a.model_url, ...(preview ? { preview } : {}) };
  // 没有现成的下载地址：导出一份 GLB。不扣积分（官方规则，部分会员档位每月有次数）；同一个 idempotency_key，问几次都是同一份
  const e = taskOf(await ask('tripo_export_model', { source_model_id: mid, format: 'glb', idempotency_key: idKey('export-' + remote.id) })), es = state(e);
  if (es === 'failed') throw failure(`3D 模型已生成，但导出失败：${why(e)}`, {});
  if (es !== 'done') return { state: 'running' };
  const f = await ask('tripo_get_model_export', { export_id: e.export_id }), url = (f?.export || f?.model_export || f)?.download_url;
  if (!url) throw failure(`${p.name}已导出 3D 模型，但没有给出下载地址`, {});
  return { state: 'done', url, ...(preview ? { preview } : {}) };
}
