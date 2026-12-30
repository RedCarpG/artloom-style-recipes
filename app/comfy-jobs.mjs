// 本机 ComfyUI：出图任务、工作流、模型文件扫描、启动关闭、空闲释放（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { DEFAULT_URL as COMFY_URL, FIELDS as WF_FIELDS, comfyStatus, comfyUpload, comfyRun, readWorkflow, listWorkflows, saveWorkflow, workflowId, mappingCandidates, buildGraph, objectInfo, samplerChoices, checkWorkflow, comfyLayout, problemText, detectComfyHome, findWorkflow } from './comfy.mjs';
import { listModelFiles, schemeStack, fileByRef, parseLoraOverrides, scanModels } from './schemes.mjs';
import { comfyDefaults, genSettings, seedFor, promptChangeText, runMismatch } from './comfy-overrides.mjs';
import { OPERATIONS } from './operations.mjs';
import { nextVersionId, today } from './convert.mjs';
import { layeredPath, DEFAULTS } from './datadir.mjs';
import { APP_DIR, DATA, SETTINGS, inside, readJson, readSettings, writeJsonAtomic } from './paths.mjs';
import { comfyUrl, comfyLaunchArgs, explainComfyExit, prepareComfyPort, urlPort } from './comfy-port.mjs';
import { gpuBusyText, launchReserve } from './gpu-load.mjs';
import { attachGen, listModels, safeName } from './cards.mjs';
import { nextRunId, recipePath, runFolder } from './recipes.mjs';
import { resolveModelRef } from './model-caps.mjs';
import { body } from './http.mjs';

// ---- 用本机 ComfyUI 出图：一次一个任务，在后台跑，页面轮询进度 ----
export const comfyJobs = []; // { id, recipe, version, model, count, done, state: 'running'|'done'|'error', error, runs: [], startedAt, step }
export let comfyBusy = null;
export const setComfyBusy = v => { comfyBusy = v; };
// 任务的进度：job.progress，格式和出图命令的 @progress 一样（页面上同一个进度条，/api/comfy/jobs 带上已经多少秒）。
// 检查、上传这种短的只写 job.step（进度清空，页面是来回走的条）；启动 ComfyUI 按 90 秒估；
// 出图先是「读模型、准备中」按这个模型以前一张用多少秒估，websocket 收到采样步数后按真实步数走
export function comfyStep(job, step) { job.step = step; job.progress = null; }
export const comfyStartStep = job => step => {
  job.step = step;
  if (job.progress?.stage !== 'starting') job.progress = { stage: 'starting', label: '正在启动 ComfyUI', estimate: 90, startedAt: Date.now(), limit: '3 分钟' };
};
function comfyTypical(job) {
  const s = comfyJobs.filter(j => j.state === 'done' && j.model === job.model && j.op === job.op && j.try === job.try).flatMap(j => j.secs || []).slice(-20).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 60;
}
export function comfyTrack(job, label, { done = 0, total = 1 } = {}) {
  const base = { stage: 'loading', label, estimate: comfyTypical(job), startedAt: Date.now(), done, total };
  job.progress = base;
  return ({ value, max }) => {
    const stepsAt = job.progress?.stepsAt ?? Math.round((Date.now() - base.startedAt) / 1000);
    job.progress = { ...base, stage: 'steps', value, max, stepsAt };
  };
}
export const comfyJobView = j => ({ ...j, progress: j.state === 'running' && j.progress ? { ...j.progress, elapsed: Math.round((Date.now() - j.progress.startedAt) / 1000) } : null });
export const normModel = t => String(t || '').toLowerCase().replace(/\s+/g, '');
export function findProfile(model) {
  return listModels().find(m => [m.name, m.id, ...(m.aliases || [])].some(a => normModel(a) === normModel(model)));
}
// 一版里给某个模型的那份提示词：主模型就是 prompt + settings，别的在 renders 里
function renderFor(v, model) {
  if (normModel(v.settings?.['模型']) === normModel(model)) return { prompt: v.prompt || '', negative: v.negative, settings: v.settings || {}, main: true };
  const x = (v.renders || []).find(y => normModel(y.model) === normModel(model));
  return x ? { prompt: x.prompt || '', negative: x.negative, settings: x.settings || {}, main: false, model: x.model } : null;
}
// ---- 导入的 ComfyUI 工作流：<名字>.json（Export (API) 导出的）+ <名字>.map.json（映射）----
// 默认的在 app/defaults/workflows；导入的、改过映射的存进数据文件夹的 workflows/，同名的盖过默认的
export const WF_DIR = path.join(DATA, 'workflows');
const WF_DEFAULT = path.join(DEFAULTS, 'workflows');
const wfDirOf = id => fs.existsSync(path.join(WF_DIR, id + '.json')) ? WF_DIR : WF_DEFAULT;
// 找不到就按工作流 map.json 里的 aliases 找（改过名的旧名字，如 noobai-xl-1.1 → sdxl-t2i）
export function loadWorkflow(id) {
  if (!id || workflowId(id) !== id) return null;
  try { return findWorkflow([WF_DIR, WF_DEFAULT], id); } catch { return null; }
}
// 方案某个槽要传给 buildGraph 的底模、LoRA（schemeStack）；写错了（没登记、架构不搭）直接报错
// overrides：这次出图临时改的 LoRA 强度（{ 模型文件 id: 强度 }，0 = 不挂；parseLoraOverrides），不改方案
export function stackFor(prof, slot, wf, overrides) {
  const st = schemeStack(prof, listModelFiles(DATA), { slot, wf, overrides: parseLoraOverrides(overrides) });
  return { checkpoint: st.checkpoint, loras: st.loras };
}
// 出图记录里记的组成：{ scheme, workflow, checkpoint?, loras? }
export const comfyRecord = (prof, wf, st) => ({ scheme: prof.id, workflow: wf.id, ...(st.checkpoint ? { checkpoint: st.checkpoint } : {}), ...(st.loras.length ? { loras: st.loras.map(l => ({ file: l.id, name: l.name, strength: l.strength })) } : {}) });
export function allWorkflows() {
  const seen = new Map();
  for (const dir of [WF_DEFAULT, WF_DIR]) for (const w of listWorkflows(dir)) seen.set(w.id, w);
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}
// 改默认工作流的映射：节点图一起拷进数据文件夹，以后用数据文件夹这份
export function saveWorkflowMeta(id, meta) {
  const graph = wfDirOf(id) === WF_DIR ? null : readWorkflow(WF_DEFAULT, id)?.graph;
  saveWorkflow(WF_DIR, id, graph, meta);
}
// 跑之前查一遍本机有没有这些节点和模型文件；拿不到 /object_info 返回 null（不拦着，跑的时候 ComfyUI 自己会报）
export async function preflight(url, wf, stack) {
  const info = await objectInfo(url);
  if (!info) return null;
  // 按方案接好底模、LoRA 再查，缺 LoRA 文件也查得出来
  const c = checkWorkflow(stack ? buildGraph(wf.graph, wf.mapping, stack) : wf.graph, wf.mapping, info);
  if (!c.ok) throw new Error(`工作流「${wf.name || wf.id}」无法在本机运行：` + problemText(c));
  return info;
}
// 本机 ComfyUI 装在哪：这台电脑的本机设置（app/settings.local.json 的 comfyHome，tools/setup.ps1 -ComfyHome 写的）优先，
// 没有就用模型档案里第一个写了 comfy.home 的（档案跟着数据进 git，换了电脑装的位置可能不一样），
// 都没写就到常见位置找（comfy.mjs 的 detectComfyHome：各盘根目录、用户文件夹下的 ComfyUI 便携版）
// ComfyUI 闲着自动释放：开着不出图，模型一直留在内存和显卡里（Qwen-Image 闲着要占十几 GB 内存、两 GB 显存）。
// 每分钟看一眼：队列里有活，或者最近一单是没多久前出完的，就不动；闲够 settings.local.json 的 comfyIdleFreeMinutes
// （默认 10，写 0 不自动）就让它卸掉模型，和「释放显存」按钮一样，不关程序，下次出图重新读，第一张慢一些。
// ArtLoom、出图命令、ComfyUI 自己网页上出的图都算（看的是 ComfyUI 的队列和历史）
// 第二档：闲够 comfyIdleStopMinutes（默认 60，写 0 不自动关）就整个关掉（释放了模型，进程闲着还占约 4 GB 内存）。
// 关之前再看一次队列和 comfyBusy。关了以后配方页、设定图、修手修脸、出图命令要用时都会自己再启动。
const COMFY_IDLE_DEFAULT = 10, COMFY_STOP_DEFAULT = 60;
export const comfyIdle = { upSince: 0, busyAt: 0, freedAt: 0, stoppedAt: 0 };
const minutesSetting = (k, d) => { const v = Number(readSettings()[k] ?? d); return Number.isFinite(v) && v > 0 ? v : 0; };
export const comfyIdleMinutes = () => minutesSetting('comfyIdleFreeMinutes', COMFY_IDLE_DEFAULT);
export const comfyStopMinutes = () => minutesSetting('comfyIdleStopMinutes', COMFY_STOP_DEFAULT);
// 返回 { freed, stopped, idleSince }：freed / stopped 这一次做了才是 true / false，没做是 null
export async function comfyIdleCheck(now = Date.now()) {
  const min = comfyIdleMinutes(), stopMin = comfyStopMinutes();
  const none = { freed: null, stopped: null, idleSince: null };
  if ((!min && !stopMin) || comfyStarting) return none;
  const { url } = comfyConfig();
  const get = async q => (await fetch(url + q, { signal: AbortSignal.timeout(3000) })).json();
  let q, h;
  const queueBusy = q => !!(q.queue_running?.length || q.queue_pending?.length);
  try { q = await get('/queue'); h = await get('/history?max_items=1'); } catch { comfyIdle.upSince = 0; return none; } // 没开
  comfyIdle.upSince ||= now;
  if (comfyBusy || queueBusy(q)) { comfyIdle.busyAt = now; comfyIdle.idleSince = 0; return none; }
  const lastJob = Math.max(0, ...Object.values(h || {}).flatMap(x => x?.status?.messages || []).map(m => Number(m?.[1]?.timestamp) || 0));
  const since = Math.max(comfyIdle.busyAt, lastJob || comfyIdle.upSince);
  const idle = now - since, res = { ...none, idleSince: since };
  comfyIdle.idleSince = since;
  // 闲够了关的时间：直接关（不用先释放）；关之前再确认一次队列空、ArtLoom 这边没在出
  if (stopMin && idle >= stopMin * 60e3 && comfyIdle.stoppedAt < since) {
    try { if (comfyBusy || comfyStarting || queueBusy(await get('/queue'))) { comfyIdle.busyAt = now; return none; } } catch { return none; }
    comfyIdle.stoppedAt = now;
    try {
      res.stopped = !!(await stopComfy(url)).stopped;
      if (res.stopped) { console.log(`ComfyUI 闲了 ${Math.round(idle / 60e3)} 分钟，已自动关掉`); comfyIdle.upSince = 0; }
    } catch (e) { console.log('ComfyUI 自动关闭失败：' + e.message); res.stopped = false; }
    return res;
  }
  if (!min || idle < min * 60e3 || comfyIdle.freedAt >= since) return res;
  comfyIdle.freedAt = now;
  try {
    const r = await fetch(url + '/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) });
    if (r.ok) console.log(`ComfyUI 闲了 ${Math.round(idle / 60e3)} 分钟，已自动释放显存和内存`);
    res.freed = r.ok;
  } catch { res.freed = false; }
  return res;
}

// ComfyUI 队列里有几单（在出的 + 排队的）；问不到是 null。出图命令、ComfyUI 自己网页上出的图也在这里
export async function comfyQueueLen(url) {
  try { const q = await (await fetch(url + '/queue', { signal: AbortSignal.timeout(2000) })).json(); return (q.queue_running?.length || 0) + (q.queue_pending?.length || 0); } catch { return null; }
}
// 出图前看一眼显卡：正被别的程序占着就报错（gpuBusy），页面问过「继续出图」再带 gpuOk 重发（core.js 的 api）。
// ComfyUI 自己在出图时不看（占着显卡的就是它，新的一单照常排队或报「上一批仍在运行」）；设置里关了（comfyGpuCheck: false）也不看
export async function checkGpuFree(b, url) {
  if (b?.gpuOk === true || comfyBusy || comfyStarting || readSettings().comfyGpuCheck === false) return;
  const queue = await comfyQueueLen(url);
  if (queue) return;
  const text = await gpuBusyText({ comfyUp: queue !== null });
  if (text) throw Object.assign(new Error('显卡正被其他程序占用：' + text), { code: 409, gpuBusy: text });
}
// 连哪个地址：本机设置的 comfyPort → 模型档案的 comfy.url → 默认 8188（优先级细节见 comfy-port.mjs 开头）
export function comfyConfig() {
  const ms = listModels(), p = ms.find(m => m.comfy?.home), s = readSettings();
  return { url: comfyUrl({ settings: s, profileUrl: p?.comfy?.url || ms.find(m => m.comfy?.url)?.comfy?.url, defaultUrl: COMFY_URL }), home: s.comfyHome || p?.comfy?.home || detectComfyHome() };
}
// 某个模型档案出图连哪个地址（档案写了 comfy.url 就从它算，没写用 comfyConfig 的）
export const comfyUrlFor = prof => prof?.comfy?.url ? comfyUrl({ settings: readSettings(), profileUrl: prof.comfy.url }) : comfyConfig().url;
export const comfyHomeFor = prof => readSettings().comfyHome || prof?.comfy?.home || comfyConfig().home;
export const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export function mustWorkflow(wid) {
  const w = loadWorkflow(wid);
  if (!w) throw Object.assign(new Error('没有这个工作流：' + wid), { code: 404 });
  return w;
}
// 能挂工作流的地方：出图，和要裁块改图的操作（修手、修脸、局部重绘……）
export function workflowSlots() {
  return [{ id: 'generate', name: '出图' }, { id: 'img2img', name: '图生图' }, ...Object.entries(OPERATIONS).filter(([, o]) => o.input === 'region' || o.input === 'mask').map(([id, o]) => ({ id, name: o.name }))];
}
// 每个工作流被哪些模型的哪一项用着：{ 工作流: [{ model, modelName, slot, slotName }] }
export function workflowUsers() {
  const out = {}, slots = Object.fromEntries(workflowSlots().map(s => [s.id, s.name]));
  const add = (wf, m, slot) => { if (wf) (out[wf] ||= []).push({ model: m.id, modelName: m.name, slot, slotName: slots[slot] || slot }); };
  for (const m of listModels()) {
    add(m.comfy?.workflow, m, 'generate');
    add(m.img2img?.workflow, m, 'img2img');
    for (const [op, o] of Object.entries(m.operations || {})) add(o?.workflow, m, op);
  }
  return out;
}
export function workflowDetail(wid) {
  const { graph, ...meta } = mustWorkflow(wid);
  return { ...meta, fields: WF_FIELDS, candidates: mappingCandidates(graph), nodes: Object.fromEntries(Object.entries(graph).map(([k, n]) => [k, n.class_type])), usedBy: workflowUsers()[wid] || [] };
}
// 改模型档案：slot 是 generate 就改 comfy.workflow，是操作就改 operations.<操作>.workflow。
// 去掉操作的工作流 = 这个操作改回手动做（ArtLoom 给裁块和提示词，用户自己去别处出图）
export function setModelWorkflow(modelId, slot, wf, remove = false) {
  const src = layeredPath(DATA, 'models', modelId + '.json');
  const p = inside(path.join(DATA, 'models'), modelId + '.json');
  if (!p || !src) throw new Error('没有这个模型档案：' + modelId);
  if (!workflowSlots().some(s => s.id === slot)) throw new Error('不能给「' + slot + '」挂工作流');
  if (wf && !loadWorkflow(wf)) throw new Error('没有这个工作流：' + wf);
  const m = readJson(src); // 默认档案：改好的存进数据文件夹的 models/，代码里的不动
  if (slot === 'generate') {
    m.comfy ||= {};
    if (wf) m.comfy.workflow = wf; else delete m.comfy.workflow;
  } else if (slot === 'img2img') {
    if (wf) m.img2img = { ...(m.img2img || {}), workflow: wf }; else delete m.img2img;
  } else {
    m.operations ||= {};
    const { workflow, ...rest } = m.operations[slot] || {};
    if (remove) delete m.operations[slot]; // 这个模型不做这个操作，配方页不列
    else m.operations[slot] = wf ? { ...rest, workflow: wf } : rest;
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJsonAtomic(p, m);
  return { id: modelId, comfy: m.comfy, img2img: m.img2img, operations: m.operations };
}
// 改出图方案的组成：{ checkpoint?: 模型文件 id（null = 用工作流里的）, loras: [{ file, strength, clip? }] }。
// 先按 schemeStack 查一遍（没登记、不是 LoRA、架构不搭、强度不对都拒绝），再存进数据文件夹的 models/（默认档案不动）
export function setComposition(modelId, b) {
  const src = layeredPath(DATA, 'models', modelId + '.json');
  const p = inside(path.join(DATA, 'models'), modelId + '.json');
  if (!p || !src) throw new Error('没有这个出图方案：' + modelId);
  const m = readJson(src);
  const comfy = { ...(m.comfy || {}) };
  if ('checkpoint' in b) { if (b.checkpoint) comfy.checkpoint = String(b.checkpoint); else delete comfy.checkpoint; }
  if (Array.isArray(b.loras)) comfy.loras = b.loras.map(l => ({ file: String(l.file || ''), strength: Number(l.strength), ...(l.clip != null && l.clip !== '' ? { clip: Number(l.clip) } : {}) }));
  const files = listModelFiles(DATA);
  if (comfy.checkpoint && fileByRef(comfy.checkpoint, files)?.type !== 'checkpoint') throw new Error('底模要选登记过的底模文件');
  const next = { ...m, comfy };
  const base = listModels().find(x => x.id === modelId);
  schemeStack({ ...base, ...next, id: modelId }, files, { wf: loadWorkflow(comfy.workflow) }); // 写错了在这里抛
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJsonAtomic(p, next);
  return { id: modelId, comfy };
}
// 另存为新方案：{ name } → 数据文件夹 models/<新 id>.json，写 basedOn 指回原方案（没写的栏沿用它），组成和工作流照抄
export function saveSchemeAs(modelId, b) {
  const src = layeredPath(DATA, 'models', modelId + '.json');
  if (!src) throw new Error('没有这个出图方案：' + modelId);
  const m = readJson(src);
  const name = String(b.name || '').trim();
  if (!name) throw new Error('给新方案起个名字');
  const all = listModels();
  if (all.some(x => normModel(x.name) === normModel(name))) throw new Error('已经有叫「' + name + '」的方案了');
  const taken = new Set(all.map(x => x.id));
  const want = String(b.id || name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const stem = want.length >= 3 ? want : modelId;
  let id = stem;
  for (let n = 2; taken.has(id); n++) id = stem + '-' + n;
  const out = { name, tool: m.tool, ...(m.family ? { family: m.family } : {}), basedOn: modelId, status: '试验性：新方案，尚未出图',
    comfy: { ...(m.comfy || {}) }, ...(m.img2img ? { img2img: m.img2img } : {}), ...(m.operations ? { operations: m.operations } : {}) };
  // loras：配方页出图组的「存成方案」给的那组 LoRA 和强度（[{ file: 模型文件 id, strength }]），换掉方案里写的
  if (Array.isArray(b.loras)) {
    out.comfy.loras = b.loras.filter(l => l && l.file && Number.isFinite(Number(l.strength))).map(l => ({ file: String(l.file), strength: Number(l.strength) }));
    const base = listModels().find(x => x.id === modelId);
    schemeStack({ ...base, ...out, id }, listModelFiles(DATA), { wf: loadWorkflow(out.comfy.workflow) }); // 写错了（LoRA 没登记）在这里抛
  }
  const p = inside(path.join(DATA, 'models'), id + '.json');
  if (!p) throw new Error('方案名字不对');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJsonAtomic(p, out);
  return { id, ...out };
}
// 本机 ComfyUI models 文件夹扫一遍（异步，结果记着；?fresh=1 重扫）。几个请求一起来只扫一次
export let modelScan = null, modelScanning = null;
export const resetModelScan = () => { modelScan = null; };
export async function scanModelFiles(fresh = false) {
  const home = comfyConfig().home;
  if (!fresh && modelScan && modelScan.home === home) return modelScan;
  modelScanning ||= scanModels(home).then(r => (modelScan = { ...r, home, at: Date.now() })).finally(() => { modelScanning = null; });
  return modelScanning;
}
export const hashCache = new Map(); // 路径|大小|修改时间 → sha256
export const scannedItem = async b => {
  const sc = await scanModelFiles();
  const item = sc.files.find(x => x.folder === b.folder && x.rel === b.rel);
  if (!item) throw new Error('本机 models 里未找到这个文件，请先点「↻」重新扫描');
  return { sc, item };
};
const COMFY_LOG = path.join(APP_DIR, 'comfyui.log');
export let comfyStarting = null; // 正在启动时的 Promise，几个请求一起等它
// 开着就直接返回；没开、又知道装在哪，就在后台（不留黑窗口）启动，等到网页能连上。
// 返回实际连的地址：端口被 Windows 预留时会自动换一个（记进本机设置的 comfyPort，见 comfy-port.mjs），调用的地方之后要用返回的这个
export async function ensureComfy(url, home, onStep) {
  if (await comfyStatus(url)) return url;
  if (!home) throw new Error('ComfyUI 未运行，且未找到其安装位置（本机设置 comfyHome、模型档案 comfy.home 均未填写，常见位置也未找到），无法自动启动：运行 tools\\setup.ps1 -ComfyHome <便携版文件夹>');
  if (!comfyStarting) comfyStarting = (async () => {
    const lay = comfyLayout(home);
    if (!lay) throw new Error('在 ' + home + ' 未找到 ComfyUI：要么是便携版那一层（里面有 python_embeded 和 ComfyUI），要么是有 main.py 和 venv 的那一层');
    const py = lay.python, main = path.join(lay.root, 'main.py');
    // 先查端口：被 Windows 预留就换一个（记进本机设置），被别的程序占着就等一会儿（可能是出图命令刚开的 ComfyUI 还没好），不行就报人话
    try {
      url = await prepareComfyPort(url, { settingsFile: SETTINGS, onSwitch: (a, b) => { const t = `端口 ${a} 被 Windows 预留了，ComfyUI 改用 ${b}（已保存到本机设置）`; console.log(t); onStep?.(t); } });
    } catch (e) {
      if (!/占着/.test(e.message)) throw e;
      for (const t0 = Date.now(); Date.now() - t0 < 15000;) { await new Promise(r => setTimeout(r, 1500)); if (await comfyStatus(url)) return url; }
      throw e;
    }
    if (await comfyStatus(url)) return url; // 换过去的端口上已经开着
    onStep?.('正在启动 ComfyUI');
    const log = fs.openSync(COMFY_LOG, 'w');
    const child = spawn(py, comfyLaunchArgs(main, url, await launchReserve(lay.root, readSettings())), { cwd: home, windowsHide: true, detached: true, stdio: ['ignore', log, log] });
    let exited = null;
    child.on('exit', code => { exited = code; });
    child.unref();
    fs.closeSync(log);
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
      await new Promise(res => setTimeout(res, 1500));
      if (await comfyStatus(url)) return url;
      if (exited !== null) {
        const tail = fs.readFileSync(COMFY_LOG, 'utf8').trim().split('\n').slice(-3).join(' / ');
        throw new Error((explainComfyExit(tail, urlPort(url)) || 'ComfyUI 启动失败：' + tail.slice(0, 300)) + '（完整的在 app/comfyui.log）');
      }
      onStep?.(`正在启动 ComfyUI，已经 ${Math.round((Date.now() - t0) / 1000)} 秒`);
    }
    throw new Error('ComfyUI 启动超过 3 分钟仍未就绪，请查看 app/comfyui.log');
  })().finally(() => { comfyStarting = null; });
  return (await comfyStarting) || url;
}
// 关掉 ComfyUI：只关监听这个端口、而且命令行里确实是 ComfyUI main.py 的那个进程（连带它的子进程）
// 测试里设 RECIPE_COMFY_STOP_DRYRUN=1：不去杀进程，当作关掉了
export function stopComfy(url) {
  if (process.env.RECIPE_COMFY_STOP_DRYRUN) return Promise.resolve({ stopped: true, dryRun: true });
  const port = Number(new URL(url).port || 80);
  const ps = `$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $c) { 'none'; exit }; $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"; if ($p.CommandLine -notmatch 'ComfyUI' -or $p.CommandLine -notmatch 'main\.py') { 'other'; exit }; Stop-Process -Id $c.OwningProcess -Force; 'stopped'`;
  return new Promise((resolve, reject) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20000 }, (err, out) => {
    if (err) return reject(new Error('关不掉 ComfyUI：' + err.message));
    const r = String(out).trim().split(/\s+/).pop();
    if (r === 'other') return reject(new Error(`端口 ${port} 上运行的不是 ComfyUI，未关闭`));
    resolve({ stopped: r === 'stopped' });
  }));
}

// 出图记录和这一版对不上的参数 → run._off（只给页面看，不写回文件）
export function withRunChecks(recipes) {
  for (const r of recipes) {
    if (r._error || r.kind === 'convert') continue;
    for (const x of r.runs || []) {
      const off = runMismatch(x, (r.versions || []).find(y => y.id === x.version));
      if (off.length) x._off = off;
    }
  }
  return recipes;
}
// 出图方案现在挂的 LoRA 和强度 [{ file: 模型文件 id, strength }]（文生图那一步）：平均分分组时「这一版设置的那组」用它
// （app/public/model-ref.js 的 versionHowOf）。不是本地方案、方案写坏了、找不到工作流都是 []
export function defaultLoras(prof, files = listModelFiles(DATA)) {
  try {
    const wf = prof?.comfy?.workflow && loadWorkflow(prof.comfy.workflow);
    return wf ? schemeStack(prof, files, { slot: 'generate', wf }).loras.map(l => ({ file: l.id, strength: l.strength })) : [];
  } catch { return []; }
}
// 配方页 ComfyUI 出图要用的：这一版、出图方案、工作流（有参考图、方案有 comfy.refWorkflow 就用接 IP-Adapter 的）、这份提示词、预填的值
export function comfyPlan(id, b) {
  const r = readJson(recipePath(id));
  const v = (r.versions || []).find(x => x.id === b.version);
  if (!v) throw new Error('没有这个版本：' + b.version);
  const prof = findProfile(b.model) || (id => listModels().find(m => m.id === id))(resolveModelRef(b.model, listModels())); // 名字、id，或松一点的写法（去掉「（ComfyUI）」这类）
  if (!prof?.comfy?.workflow) throw new Error('此模型暂不支持用 ComfyUI 出图（模型档案中未填写 comfy.workflow）');
  const withRef = !!((v.uploads || []).length && prof.comfy.refWorkflow);
  const wfKey = withRef ? 'refWorkflow' : 'workflow';
  const wf = loadWorkflow(prof.comfy[wfKey]);
  if (!wf) throw new Error(`找不到工作流 ${prof.comfy[wfKey]}（模型档案 comfy.${wfKey} 写的；数据文件夹 workflows/ 和 app/defaults/workflows 里都没有），去「模型」页重新导入`);
  const stack = stackFor(prof, 'generate', wf);
  // render：用哪一份提示词（'' = 主提示词，别的是 renders 里的模型名）；不写就用给这个模型写的那份（按名字找，再按档案 id 找）
  let rd = b.render != null ? (String(b.render) === '' ? renderFor(v, v.settings?.['模型'] || '') || { prompt: v.prompt || '', negative: v.negative, settings: v.settings || {}, main: true } : renderFor(v, b.render))
    : renderFor(v, b.model) || [v.settings?.['模型'], ...(v.renders || []).map(x => x.model)].filter(Boolean).map(n => resolveModelRef(n, listModels()) === prof.id ? renderFor(v, n) : null).find(Boolean);
  if (!rd || !rd.prompt.trim()) throw new Error('此版本尚无「' + (prof.name || b.model) + '」的提示词');
  // 「其他写法」里的替换段：页面拼好的完整提示词就是这一批的原样（不算改过提示词）
  if (b.variant) {
    if (typeof b.variantPrompt !== 'string' || !b.variantPrompt.trim()) throw new Error('替换段「' + b.variant + '」未能拼出完整提示词');
    rd = { ...rd, prompt: b.variantPrompt };
  }
  return { r, v, prof, wf, stack, rd, withRef, defaults: comfyDefaults(rd, wf, withRef) };
}
// 「另存成新的一版」：见 POST /api/recipes/:id/comfy-save
export function saveComfyBatch(id, b) {
  const { r, v, rd, defaults } = comfyPlan(id, b);
  const mine = (r.runs || []).filter(x => x.version === v.id && x.comfy?.batch === b.batch);
  if (!b.batch || !mine.length) throw new Error('找不到这一批出图');
  const g = mine.find(x => x.gen?.positive != null)?.gen;
  if (!g) throw new Error('本批未保存所用提示词');
  const to = { prompt: g.positive, negative: g.negative ?? '' };
  const fix = promptChangeText(defaults, to);
  if (!fix) throw new Error('这一批的提示词和这一版一样，不用存');
  // 这一版的出图都是这一批的（没照原来的提示词出过）→ 直接改这一版
  const inPlace = (r.runs || []).every(x => x.version !== v.id || x.comfy?.batch === b.batch);
  const summary = String(b.summary ?? '').trim();
  if (b.dry) return { version: inPlace ? v.id : nextVersionId(r), created: !inPlace, summary: inPlace ? (v.summary || '') : `在 ${v.id} 基础上改了提示词`, fix };
  const change = { problem: '出图框里试了改提示词', fix };
  const setPrompt = ver => {
    const t = rd.main ? ver : (ver.renders || []).find(x => normModel(x.model) === normModel(b.model));
    t.prompt = to.prompt;
    // 负向：和原来一样就不动（原来没写的照工作流），改了才写进去
    if (String(to.negative).trim() !== String(defaults.negative).trim()) t.negative = to.negative;
  };
  let target = v;
  if (inPlace) {
    setPrompt(v);
    if (summary) v.summary = summary;
    (v.changes ||= []).push(change);
  } else {
    target = structuredClone(v);
    delete target.draw; // 默认出法是挑这一版的图记的，新的一版重新挑
    Object.assign(target, { id: nextVersionId(r), date: today(), basedOn: v.id, summary: summary || `在 ${v.id} 基础上改了提示词`, changes: [change] });
    setPrompt(target);
    r.versions.push(target);
  }
  for (const x of mine) x.comfy.savedAs = target.id;
  writeJsonAtomic(recipePath(id), r);
  return { version: target.id, created: !inPlace };
}
// 这一批实际用的值，记进每张图的 gen（图片文件里读得到的照留，这里写的盖过它）
function usedGen(ctx, seed) {
  const g = ctx.gen;
  if (!g) return null;
  const loras = (ctx.stack?.loras || []).map(l => ({ name: l.name, weight: l.strength }));
  return { tool: 'ComfyUI', positive: ctx.prompt, negative: ctx.negative ?? g.negative, seed, ...(g.steps != null ? { steps: g.steps } : {}), ...(g.cfg != null ? { cfg: g.cfg } : {}),
    ...(loras.length ? { loras } : {}), ...(g.withRef && g.refWeight != null ? { refWeight: g.refWeight } : {}), ...(g.withRef && g.refStart != null ? { refStart: g.refStart } : {}) };
}
// 出图框改过的步数、CFG、参考图强度和起始（没改的就是这一版的，照样传）
const comfyNums = g => !g ? {} : Object.fromEntries(['steps', 'cfg', 'refWeight', 'refStart'].filter(k => g[k] != null).map(k => [k, g[k]]));
// 停下一批（POST /api/comfy/jobs/:id/cancel）：记一笔 job.cancelled，让 ComfyUI 停掉正在算的那张（/interrupt）。
// runComfyJob 每张开始前看一眼，后面的不再交；出好的几张已经记进出图记录，照样留着。任务最后 state = 'error'、error = 「停下了」
const comfyUrls = new Map(); // 任务 id → 这一批交给的 ComfyUI 地址
export async function cancelComfyJob(id) {
  const job = comfyJobs.find(j => j.id === id);
  if (!job) throw Object.assign(new Error('找不到这个出图任务'), { code: 404 });
  if (job.state !== 'running') return { stopped: false, state: job.state };
  job.cancelled = true;
  job.step = '正在停下';
  let interrupted = false;
  try { interrupted = (await fetch((comfyUrls.get(id) || comfyConfig().url) + '/interrupt', { method: 'POST', signal: AbortSignal.timeout(5000) })).ok; } catch { /* ComfyUI 没开（还在启动）：下一张开始前也会停 */ }
  return { stopped: true, interrupted };
}
const STOPPED = '已停止';
export async function runComfyJob(job, ctx) {
  const { wf, refs, prompt, negative, width, height, resolution, settings, stack = { loras: [] } } = ctx;
  let { url } = ctx;
  comfyUrls.set(job.id, url);
  const stopHere = () => { if (job.cancelled) throw new Error(STOPPED); };
  try {
    url = await ensureComfy(url, ctx.home, comfyStartStep(job)); // 端口被预留时会换
    comfyUrls.set(job.id, url);
    stopHere();
    comfyStep(job, '检查节点和模型文件');
    const info = await preflight(url, wf, stack);
    comfyStep(job, '上传参考图');
    const names = [];
    for (const [i, file] of refs.entries()) names.push(await comfyUpload(url, fs.readFileSync(file), `recipe_${i + 1}_${safeName(path.basename(file))}`));
    for (let i = 0; i < job.count; i++) {
      stopHere();
      const seed = seedFor(ctx.seed, i);
      const t0 = Date.now();
      job.step = `第 ${i + 1}/${job.count} 张`;
      const onProgress = comfyTrack(job, job.count > 1 ? `ComfyUI 出第 ${i + 1}/${job.count} 张` : 'ComfyUI 出图', { done: i, total: job.count });
      const graph = buildGraph(wf.graph, wf.mapping, { ...stack, images: names, prompt, negative: negative === '' ? ' ' : negative, seed, width, height, resolution, ...genSettings(settings), ...comfyNums(ctx.gen) }, { samplers: samplerChoices(info) });
      if (graph._notes.length) job.notes = graph._notes;
      const outs = await comfyRun(url, graph, { onProgress, onTick: () => { job.elapsed = Math.round((Date.now() - t0) / 1000); } });
      stopHere(); // 停下时正好算完的那张（ComfyUI 没来得及停）：不记，和用户看到的一致
      // 存进 outputs/<版本>/ 并记成出图：写文件和改 JSON 在同一段同步代码里，免得读库时把新文件当成手放进来的再记一次
      const p = recipePath(job.recipe);
      const r = readJson(p);
      r.runs ||= [];
      const folder = runFolder(job.version, job.variant || '');
      const outDir = path.join(path.dirname(p), folder);
      fs.mkdirSync(outDir, { recursive: true });
      for (const o of outs) {
        let fname = `comfy-${today()}-${seed}.png`;
        for (let k = 2; fs.existsSync(path.join(outDir, fname)); k++) fname = `comfy-${today()}-${seed}-${k}.png`;
        fs.writeFileSync(path.join(outDir, fname), o.buf);
        const run = { id: nextRunId(r), version: job.version, date: today(), file: `${folder}/${fname}`, score: null, notes: '' };
        // 不是这一版设置里的模型（或用的是给别的模型写的那份）：记上模型名，和以前一样
        if (ctx.modelName != null ? ctx.modelName : !ctx.main) run.model = ctx.modelName || job.model;
        if (job.variant) run.variant = job.variant;
        if (ctx.how) run.how = ctx.how;
        if (ctx.record) run.comfy = ctx.record;
        attachGen(r, run, o.buf);
        const ug = usedGen(ctx, seed);
        if (ug) run.gen = { ...(run.gen || {}), ...ug, ...(ug.loras || !run.gen?.loras ? {} : { loras: run.gen.loras }) };
        r.runs.push(run);
        job.runs.push(run.id);
      }
      writeJsonAtomic(p, r);
      job.done = i + 1;
      job.secs = [...(job.secs || []), Math.round((Date.now() - t0) / 1000)];
    }
    job.state = 'done';
  } catch (e) {
    job.state = 'error';
    job.error = job.cancelled ? STOPPED + (job.done ? `（已完成的 ${job.done} 张已保存）` : '') : e.message;
  } finally {
    job.step = '';
    job.endedAt = Date.now();
    comfyBusy = null;
    comfyUrls.delete(job.id);
  }
}

