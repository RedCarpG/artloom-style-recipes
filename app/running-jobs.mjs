// 正在出的图（和刚出完一会儿的）：把几种后台任务合成一张表，给页面角落的「出图中」小卡（app/public/draw-card.js）用。
// 只读内存里现有的任务，不另存东西：
// - 出图命令的任务（draw-jobs.mjs 的 drawJobs）：页面发 POST /api/draw 时带 origin（从哪发起），转换配方单张转由 convertRun 带上；
//   只报价的、没带 origin 的（批量重转里一张张跑的，算在那一批上）不列
// - 本机 ComfyUI 的任务（comfy-jobs.mjs 的 comfyJobs）：配方页出图、修手修脸、局部重绘（kind: 'region'）、模型页试跑工作流
// - 批量重转（convert-jobs.mjs 的 convertBatches）
// - 其他工具直接跑出图命令的（tool-jobs.mjs 的 listToolJobs，kind: 'tool'）：已经是这里的样子，多 from（项目名）、prompt、files、quote、fetchable，
//   state 多 quoting 报价中、quote 等工具那边确认；结束了的留 24 小时，创作页的「其他工具」列
// 每项：{ id, kind, recipe?, version?, variant?, character?, op?, label?, model, count, done, state, step, progress, error, href, doneHref, dialog, startedAt, endedAt }
//   kind：recipe 配方页出图 · fix 修手修脸 · region 局部重绘 · try 试跑工作流 · sheet 设定图「生成…」· outfit「生成新造型…」· convert 转换配方 · batch 批量重转
//         · chat「问 AI」对话里的出图卡片（origin.ctx 是对话所在的页面：recipe:<id>、style:<id>、character:<id>、home；点了回到那一页、打开对话框，chat: true）
//         · create「创作」页（选了配方的带 recipe，进度仍回创作页看）
//   state：running 在出 · wait 等确认（批量重转报了价）· done 出好了 · failed 没出成
//   href：跳回发起的地方；doneHref：出好了去哪看图（对话框里出的设定图、在线模型的局部重绘在「作品」页）；
//   dialog：进度只在对话框里（设定图、局部重绘），对话框关了发起页上就看不到
// 不导入别的模块：几张表由 routes-ai.mjs 传进来（测试直接传假的）

export const RECENT_MS = 10 * 60e3; // 出完多久以内还列（页面只在看到过它在出时才显示「出好了」）
export const ORIGIN_KINDS = ['recipe', 'sheet', 'outfit', 'region', 'fix', 'convert', 'chat', 'create'];
const DIALOG_KINDS = new Set(['sheet', 'outfit', 'region', 'fix']);
const s = (v, n = 200) => v == null || v === '' ? undefined : String(v).slice(0, n);
// 页面传来的 origin 只留认得的字段
export function cleanOrigin(o) {
  if (!o || typeof o !== 'object' || !ORIGIN_KINDS.includes(o.kind)) return null;
  const out = { kind: o.kind };
  for (const k of ['recipe', 'version', 'variant', 'character', ...(o.kind === 'fix' ? ['op'] : [])]) if (s(o[k])) out[k] = s(o[k]);
  if (o.kind === 'chat') out.ctx = /^(recipe|style|character):[^\n]{1,200}$|^home$/.test(String(o.ctx || '')) ? String(o.ctx) : 'home';
  if (s(o.label, 60)) out.label = s(o.label, 60);
  return out;
}
const enc = encodeURIComponent;
export function hrefOf(x) {
  if (x.kind === 'try') return '#/models';
  if (x.kind === 'create') return '#/create'; // 「创作」页：进度和出好的图都在那一页
  if (x.kind === 'chat') { const [k, id] = String(x.ctx || 'home').split(/:(.*)/s); return id ? `#/${k}/${enc(id)}` : '#/'; }
  if (x.recipe) return `#/recipe/${enc(x.recipe)}`;
  if (x.character) return `#/character/${enc(x.character)}`;
  return '#/drafts';
}
const progressView = p => p ? { ...p, elapsed: Math.round((Date.now() - p.startedAt) / 1000) } : null;
const recent = (x, now) => x.state === 'running' || x.state === 'wait' || !x.endedAt || now - x.endedAt < RECENT_MS;
const pick = (o, ks) => Object.fromEntries(ks.filter(k => o[k] != null && o[k] !== '').map(k => [k, o[k]]));

function fromDraw(id, j) {
  const o = j.origin;
  const state = j.state === 'running' ? 'running' : j.state === 'done' ? 'done' : 'failed';
  const x = { id: 'draw:' + id, ...pick(o, ['kind', 'recipe', 'version', 'variant', 'character', 'label', 'ctx', 'op']), model: j.model || '', count: j.count || 1, ...(j.media ? { media: j.media } : {}),
    done: state === 'done' ? (j.result?.files?.length || 1) : 0, state, step: '', progress: state === 'running' ? progressView(j.progress) : null,
    error: state === 'failed' ? (j.error || '出图失败') : null, startedAt: j.startedAt || null, endedAt: j.endedAt || null,
    ...(state === 'done' && j.result?.files?.length ? { files: j.result.files } : {}) };
  x.href = hrefOf(x);
  // 对话框里出的（设定图、新造型、在线模型的修手修脸和局部重绘）：图在草稿里，对话框关了就去作品页看；没能记进配方的也是
  x.doneHref = DIALOG_KINDS.has(x.kind) || j.result?.saveError ? '#/drafts' : x.href;
  x.dialog = DIALOG_KINDS.has(x.kind);
  if (x.kind === 'chat') x.chat = true;
  return x;
}
function fromComfy(j) {
  const kind = j.kind === 'region' ? 'region' : j.try ? 'try' : j.op ? 'fix' : j.origin?.kind === 'chat' ? 'chat' : 'recipe';
  const state = j.state === 'running' ? 'running' : j.state === 'done' ? 'done' : 'failed';
  const x = { id: 'comfy:' + j.id, kind, ...pick(j, ['recipe', 'version', 'variant', 'character', 'op']), ...(j.try ? { label: j.model } : {}),
    model: j.model || '', count: j.count || 1, done: j.done || 0, state, step: j.step || '', progress: state === 'running' ? progressView(j.progress) : null,
    error: state === 'failed' ? (j.error || '出图失败') : null, startedAt: j.startedAt || null, endedAt: j.endedAt || null };
  if (j.runs?.length) x.runs = j.runs; // 出图编号，job-feed.mjs 换成文件
  if (kind === 'chat') { x.ctx = j.origin.ctx; x.chat = true; }
  x.href = x.doneHref = hrefOf(x);
  x.dialog = kind === 'region';
  return x;
}
function fromBatch(id, b, drawJobs) {
  const state = b.state === 'quote' ? 'wait' : ['running', 'quoting'].includes(b.state) ? 'running' : b.state === 'failed' ? 'failed' : 'done';
  const done = b.items.filter(x => x.state === 'done').length, failed = b.items.filter(x => x.state === 'failed').length;
  const j = b.job && drawJobs.get(b.job);
  const x = { id: 'batch:' + id, kind: 'batch', recipe: b.rid, version: b.version, model: b.model || b.engine, count: b.items.length, done,
    state: state === 'done' && failed && !done ? 'failed' : state, step: b.state === 'quoting' ? '报价' : '',
    progress: j?.state === 'running' ? progressView(j.progress) : null,
    error: b.error || (failed ? `${failed} 张转换失败` : null), startedAt: b.startedAt || null, endedAt: b.endedAt || null };
  x.href = x.doneHref = hrefOf(x);
  x.dialog = false;
  return x;
}

// { drawJobs: Map, comfyJobs: [], convertBatches: Map }（draw-jobs.mjs、comfy-jobs.mjs、convert-jobs.mjs 里的那几张）
export function runningJobs({ drawJobs = new Map(), comfyJobs = [], convertBatches = new Map(), toolJobs = [] } = {}, now = Date.now()) {
  const list = [
    ...[...drawJobs.entries()].filter(([, j]) => j.origin && !j.quoteOnly && j.state !== 'quote').map(([id, j]) => fromDraw(id, j)),
    ...comfyJobs.map(fromComfy),
    ...[...convertBatches.entries()].map(([id, b]) => fromBatch(id, b, drawJobs)),
  ].filter(x => recent(x, now)).concat(toolJobs);
  return list.sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
}
