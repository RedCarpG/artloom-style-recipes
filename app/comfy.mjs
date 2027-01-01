// 和本机 ComfyUI 打交道：看开没开、上传参考图、提交工作流、等结果、取回图片。
//
// 工作流不在代码里手写，是导入的：workflows/<名字>.json（默认的在 app/defaults/workflows，导入的在数据文件夹）是 ComfyUI 里「Export (API)」导出的节点图，
// 旁边 <名字>.map.json 记着映射（哪个节点的哪个输入是正向提示词、负向、参考图、seed、宽高、步数、CFG、采样器）。
// 导入时 detectMapping 自动认，认不准的列在 unsure 里让用户在「模型」页选；出图时 buildGraph 按映射把值填进去。
// 哪个模型的哪个操作用哪个工作流写在模型档案里：comfy.workflow（出图）、operations.<操作>.workflow（修手、修脸……）。
// 底模和 LoRA 不写死在工作流里：出图方案（模型档案的 comfy.checkpoint、comfy.loras，见 app/schemes.mjs）出图时由 buildGraph 填进去，
// 把 LoraLoader 接在读底模的节点后面（映射的 checkpoint、loraAt，自动认）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { withReason } from './comfy-errors.mjs';

export const DEFAULT_URL = 'http://127.0.0.1:8188';

// ---- 本机 ComfyUI 装在哪、是哪种装法 ----
// 认三种：
//   便携版（Windows）：<home>\python_embeded\python.exe + <home>\ComfyUI\main.py
//   直接装的：<home>/main.py + <home>/venv（或 .venv）里的 Python。自己 git clone 的、Stability Matrix 装的
//   （它的数据文件夹里的 Packages/ComfyUI）都是这样，macOS、Linux 上也是
//   官方桌面版（Comfy Desktop）：<home>\standalone-env\python.exe + <home>\ComfyUI\main.py
// 返回 { kind: 'portable' | 'desktop' | 'venv', root: main.py 所在的文件夹, python }，不是 ComfyUI 返回 null
export function comfyLayout(home) {
  if (!home) return null;
  const has = (...p) => fs.existsSync(path.join(home, ...p));
  if (has('python_embeded', 'python.exe') && has('ComfyUI', 'main.py')) return { kind: 'portable', root: path.join(home, 'ComfyUI'), python: path.join(home, 'python_embeded', 'python.exe') };
  // 官方桌面版 Comfy Desktop 装的每一份：<home>\standalone-env 里带 Python，旁边是 ComfyUI
  for (const py of [['python.exe'], ['bin', 'python3']]) if (has('standalone-env', ...py) && has('ComfyUI', 'main.py')) return { kind: 'desktop', root: path.join(home, 'ComfyUI'), python: path.join(home, 'standalone-env', ...py) };
  if (has('main.py') && has('comfy')) {
    for (const v of ['venv', '.venv']) for (const py of [['Scripts', 'python.exe'], ['bin', 'python'], ['bin', 'python3']]) {
      if (has(v, ...py)) return { kind: 'venv', root: home, python: path.join(home, v, ...py) };
    }
  }
  return null;
}
export const isComfyHome = dir => !!comfyLayout(dir);
// main.py、models、custom_nodes 所在的那一层。认不出装法时按便携版算（报错里的路径和以前一样）
export const comfyRoot = home => comfyLayout(home)?.root || path.join(home, 'ComfyUI');
export const comfyPython = home => comfyLayout(home)?.python || path.join(home, 'python_embeded', 'python.exe');
export const comfyModelsDir = home => path.join(comfyRoot(home), 'models');

// ComfyUI 的 extra_model_paths.yaml：模型不放在 models 里、放在别处共用时写在这里（Stability Matrix 的「共用模型」就是往里写一段）。
// 只认它那种简单写法：一段一个名字，里面 base_path 和「文件夹名: 路径」，路径可以用 | 写多行。
// 返回 { 文件夹名（checkpoints、loras……）: [绝对路径] }
export function parseExtraModelPaths(text, cwd = '') {
  const out = {};
  let sec = null, key = null;
  const flush = () => {
    if (!sec) return;
    for (const [k, vals] of Object.entries(sec.keys)) {
      if (k === 'base_path' || k === 'is_default' || k === 'custom_nodes') continue;
      for (const v of vals) { const abs = path.resolve(cwd, sec.base || '', v); (out[k] ||= []).includes(abs) || out[k].push(abs); }
    }
  };
  const clean = v => v.trim().replace(/^(["'])(.*)\1$/, '$2');
  for (const raw of String(text || '').split(/\r?\n/)) {
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    if (!/^\s/.test(raw)) { flush(); sec = /^[^:]+:\s*$/.test(raw) ? { base: '', keys: {} } : null; key = null; continue; }
    if (!sec) continue;
    const m = raw.match(/^\s+([A-Za-z_][\w-]*):\s*(.*)$/);
    if (m && !(key && sec.block > -1 && raw.search(/\S/) > sec.block)) {
      key = m[1]; sec.block = -1;
      const v = clean(m[2]);
      if (v === '|' || v === '>' || v === '') { sec.keys[key] = []; sec.block = raw.search(/\S/); }
      else if (key === 'base_path') sec.base = v;
      else sec.keys[key] = [v];
    } else if (key && sec.block > -1) sec.keys[key].push(clean(raw));
  }
  flush();
  return out;
}
const extraCache = new Map(); // 文件没变就不重读
export function extraModelDirs(home) {
  const root = home ? comfyRoot(home) : '', f = root && path.join(root, 'extra_model_paths.yaml');
  let st;
  try { st = fs.statSync(f); } catch { return {}; }
  const c = extraCache.get(f);
  if (c && c.mtime === st.mtimeMs) return c.dirs;
  let dirs = {};
  try { dirs = parseExtraModelPaths(fs.readFileSync(f, 'utf8'), root); } catch { /* 读不懂就当没有 */ }
  extraCache.set(f, { mtime: st.mtimeMs, dirs });
  return dirs;
}
// 一种模型文件夹（checkpoints、loras……）实际在哪几个地方：models 里的那个，加 extra_model_paths.yaml 里写的
export const modelFolderDirs = (home, folder) => [path.join(comfyModelsDir(home), folder), ...(extraModelDirs(home)[folder] || [])];

let detected;
export function detectComfyHome({ env = process.env } = {}) {
  if (env.RECIPE_COMFY_DETECT === '0' || process.platform !== 'win32') return '';
  if (detected !== undefined) return detected;
  const names = ['ComfyUI', 'ComfyUI_windows_portable'], home = os.homedir();
  const bases = [...'CDEFGHIJ'].map(d => d + ':\\').filter(d => { try { return fs.existsSync(d); } catch { return false; } })
    .concat([home, path.join(home, 'Desktop'), path.join(home, 'Downloads'), path.join(home, 'Documents')]);
  detected = '';
  for (const b of bases) for (const n of names) if (!detected && isComfyHome(path.join(b, n))) detected = path.join(b, n);
  // 官方桌面版默认装在这两处，一份一个文件夹
  for (const d of [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Comfy-Desktop', 'ComfyUI-Installs'), path.join(home, 'ComfyUI-Installs')].filter(Boolean)) {
    if (detected) break;
    try { detected = fs.readdirSync(d).map(n => path.join(d, n)).find(isComfyHome) || ''; } catch { /* 没装 */ }
  }
  return detected;
}

// 映射里能填的项。kind：text 文字、int 整数、number 小数、image 参考图（按顺序几张）
export const FIELDS = [
  { key: 'prompt', label: '正向提示词', kind: 'text' },
  { key: 'negative', label: '负向提示词', kind: 'text' },
  { key: 'images', label: '参考图', kind: 'image' },
  { key: 'seed', label: 'seed', kind: 'int' },
  { key: 'width', label: '宽', kind: 'int' },
  { key: 'height', label: '高', kind: 'int' },
  { key: 'steps', label: '步数', kind: 'int' },
  { key: 'cfg', label: 'CFG', kind: 'number' },
  { key: 'sampler', label: '采样器', kind: 'text' },
  { key: 'resolution', label: '参考图分辨率', kind: 'int' },
  { key: 'denoise', label: '强度（图生图改多少）', kind: 'number' },
  { key: 'refWeight', label: '参考图强度（IP-Adapter）', kind: 'number' },
  { key: 'refStart', label: '参考图从第几成步数起接（IP-Adapter，0～1）', kind: 'number' },
];

const MODEL_EXT = /\.(safetensors|ckpt|pt|pth|bin|gguf|sft|onnx)$/i;
const SAMPLER_RE = /^(KSampler|KSamplerAdvanced|SamplerCustom|SamplerCustomAdvanced)$/;
const isLink = v => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && Number.isInteger(v[1]);

// ---- 工作流文件 ----
export const workflowId = s => String(s || '').trim().replace(/\.json$/i, '').replace(/\.map$/i, '').replace(/[\\/:*?"<>|\x00-\x1f\s]+/g, '-').replace(/^[.\-]+/, '').slice(0, 80);
function wfPath(dir, id, ext = '.json') {
  if (!id || id !== workflowId(id)) throw new Error('工作流名字不对：' + id);
  return path.join(dir, id + ext);
}
export function readWorkflow(dir, id) {
  const p = wfPath(dir, id);
  if (!fs.existsSync(p)) return null;
  const graph = JSON.parse(fs.readFileSync(p, 'utf8'));
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(wfPath(dir, id, '.map.json'), 'utf8')); } catch { /* 没有映射就现认 */ }
  if (!meta.mapping) meta = { ...meta, ...detectMapping(graph) };
  else if (!('loraAt' in meta.mapping) || !('loras' in meta)) {
    // 旧的映射（拆两层以前存的）没有 checkpoint、loraAt，也没记工作流里自带的 LoRA：现认，不写回文件
    const d = detectMapping(graph);
    meta = { ...meta, mapping: { ...meta.mapping }, loras: meta.loras ?? d.loras };
    for (const k of ['checkpoint', 'loraAt']) if (!(k in meta.mapping) && d.mapping[k]) meta.mapping[k] = d.mapping[k];
  }
  return { id, graph, ...meta };
}
// 按名字找工作流：dirs 按优先顺序（数据文件夹在前）。找不到就看各工作流 map.json 的 aliases（改过名的旧名字）。
// 别名可以写成 { id, loras: [{ file, strength }] }：旧名字的工作流是写死了 LoRA 的，用旧名字、又没写 comfy.loras 的方案照这个接
// （app/schemes.mjs 的 schemeStack），旧档案出的图和以前一样。返回 readWorkflow 的结果，用别名找到的多 aliasOf、aliasLoras
export function findWorkflow(dirs, id) {
  if (!id || workflowId(id) !== id) return null;
  for (const d of dirs) { try { if (fs.existsSync(wfPath(d, id))) return readWorkflow(d, id); } catch { /* 看下一个 */ } }
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    for (const n of fs.readdirSync(d).filter(x => x.endsWith('.map.json')).sort()) {
      let meta;
      try { meta = JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')); } catch { continue; }
      const a = (meta.aliases || []).map(x => typeof x === 'string' ? { id: x } : x).find(x => x?.id === id);
      if (!a) continue;
      let w = null;
      try { w = readWorkflow(d, n.slice(0, -'.map.json'.length)); } catch { /* 坏了就当没有 */ }
      if (w) return { ...w, aliasOf: id, ...(a.loras ? { aliasLoras: a.loras } : {}) };
    }
  }
  return null;
}
export function listWorkflows(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(n => n.endsWith('.json') && !n.endsWith('.map.json')).sort().map(n => {
    const id = n.slice(0, -5);
    try { const w = readWorkflow(dir, id); return { id, name: w.name || id, imported: w.imported, nodes: Object.keys(w.graph).length, unsure: w.unsure || [], images: (w.mapping.images || []).length }; }
    catch (e) { return { id, name: id, error: e.message }; }
  });
}
export function saveWorkflow(dir, id, graph, meta) {
  fs.mkdirSync(dir, { recursive: true });
  const write = (p, o) => { fs.writeFileSync(p + '.tmp', JSON.stringify(o, null, 2) + '\n', 'utf8'); fs.renameSync(p + '.tmp', p); };
  if (graph) write(wfPath(dir, id), graph);
  write(wfPath(dir, id, '.map.json'), meta);
}

// 拖进来的 JSON → API 格式的节点图。普通「保存」出来的（有 nodes、links）不收，告诉用户换成 Export (API)
export function parseWorkflowText(text) {
  let j;
  try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { throw new Error('不是 JSON 文件：' + e.message); }
  if (j && Array.isArray(j.nodes) && Array.isArray(j.links)) throw new Error('这是 ComfyUI 普通「保存」出来的格式（界面用的）。请在 ComfyUI 里用菜单「工作流 → 导出 (API)」（Export (API)）再导出一次');
  if (j && j.prompt && typeof j.prompt === 'object' && !j.class_type) j = j.prompt; // 有人把 /prompt 的请求体整个存下来
  const nodes = j && typeof j === 'object' ? Object.entries(j) : [];
  if (!nodes.length || !nodes.every(([, n]) => n && typeof n.class_type === 'string' && n.inputs && typeof n.inputs === 'object'))
    throw new Error('认不出这个文件：API 格式应该是 { "节点编号": { "class_type": …, "inputs": … } }');
  return j;
}

// ---- 自动认映射 ----
// 返回 { mapping: { prompt: [节点, 输入], images: [[节点, 输入], …], … }, unsure: [{ field, why }], notes: [文字] }
export function detectMapping(g) {
  const ids = Object.keys(g).sort((a, b) => (+a || 0) - (+b || 0) || a.localeCompare(b));
  const T = id => g[id]?.class_type || '';
  const src = v => (isLink(v) && g[v[0]]) ? v[0] : null;
  const m = {}, unsure = [], notes = [];
  // 这个节点上（或者顺着连线到上游的 primitive 这类节点上）的值在哪
  const own = (id, keys) => {
    if (!id) return null;
    for (const k of keys) {
      if (!(k in g[id].inputs)) continue;
      const v = g[id].inputs[k];
      if (!isLink(v)) return [id, k];
      const s = src(v);
      if (s) for (const kk of [k, 'value', 'seed', 'noise_seed', 'int', 'float', 'number', 'string', 'text']) if (kk in g[s].inputs && !isLink(g[s].inputs[kk])) return [s, kk];
    }
    return null;
  };
  // 顺着条件（conditioning）往上找写文字的地方
  const textAt = (v, seen = new Set()) => {
    const id = src(v);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    const inp = g[id].inputs;
    // 一个节点同时出正向和负向（TextEncodeQwenImage21：输出 0 正向、1 负向；ControlNetApplyAdvanced 同理）
    if ('prompt' in inp && 'negative_prompt' in inp) return v[1] === 1 ? (isLink(inp.negative_prompt) ? textAt(inp.negative_prompt, seen) : [id, 'negative_prompt']) : (isLink(inp.prompt) ? textAt(inp.prompt, seen) : [id, 'prompt']);
    if ('positive' in inp && 'negative' in inp) return textAt(v[1] === 1 ? inp.negative : inp.positive, seen);
    for (const k of ['text', 'text_g', 'prompt', 'string', 'value', 'text_l']) {
      if (!(k in inp)) continue;
      if (typeof inp[k] === 'string') return [id, k];
      if (isLink(inp[k])) { const r = textAt(inp[k], seen); if (r) return r; }
    }
    for (const k of ['conditioning', 'conditioning_1', 'conditioning_to', 'conditioning_from', 'cond', 'positive']) if (isLink(inp[k])) { const r = textAt(inp[k], seen); if (r) return r; }
    return null;
  };

  let samplers = ids.filter(id => SAMPLER_RE.test(T(id)));
  if (!samplers.length) samplers = ids.filter(id => /Sampler/i.test(T(id)) && !/Select/i.test(T(id)) && (g[id].inputs.positive || g[id].inputs.guider || g[id].inputs.noise));
  if (!samplers.length) unsure.push({ field: 'seed', why: '未找到采样节点（KSampler、SamplerCustomAdvanced 这类），seed、步数、提示词都认不出来，请手动选' });
  // 好几个采样节点（如高清修复的第二遍）：认接着空白画布的那个
  const fromEmpty = id => /Empty.*Latent|EmptyLatent/i.test(T(src(g[id].inputs.latent_image)));
  const ks = samplers.find(fromEmpty) || samplers[0];
  if (samplers.length > 1) notes.push(`有 ${samplers.length} 个采样节点（${samplers.map(i => `#${i} ${T(i)}`).join('、')}），按 #${ks} 认的；别的采样节点的 seed、步数照工作流里写的跑`);
  if (ks) {
    const k = g[ks].inputs;
    m.seed = own(ks, ['seed', 'noise_seed']) || own(src(k.noise), ['noise_seed', 'seed']);
    m.steps = own(ks, ['steps']) || own(src(k.sigmas), ['steps']);
    const guider = src(k.guider);
    m.cfg = own(ks, ['cfg']) || own(guider, ['cfg']);
    m.sampler = own(ks, ['sampler_name']) || own(src(k.sampler), ['sampler_name']);
    const cond = guider ? g[guider].inputs : k;
    m.prompt = textAt(cond.positive ?? cond.conditioning);
    m.negative = textAt(cond.negative);
    if (!m.prompt) unsure.push({ field: 'prompt', why: '顺着采样节点的 positive 未找到写正向提示词的节点，请手动选' });
    if (m.prompt && m.negative && m.prompt.join() === m.negative.join()) { unsure.push({ field: 'negative', why: '正向、负向认成了同一个输入，请手动选负向' }); m.negative = null; }
    if (!m.negative && cond.negative) notes.push('负向那一路没有写文字的地方（可能接的是 ConditioningZeroOut），负向提示词传不进去');
    const lat = src(k.latent_image);
    if (lat && 'width' in g[lat].inputs && 'height' in g[lat].inputs) { m.width = own(lat, ['width']); m.height = own(lat, ['height']); }
    else if (lat) notes.push(`画布接的是 #${lat} ${T(lat)}，不是空白画布，宽高跟着它走，传不进去`);
    // 图生图：画布是 VAEEncode（编码一张图）时，采样节点的 denoise 就是「改多少」；局部重绘的 InpaintModelConditioning、SetLatentNoiseMask 也是
    if (lat && /VAEEncode|InpaintModelConditioning|SetLatentNoiseMask/.test(T(lat)) && own(ks, ['denoise'])) m.denoise = own(ks, ['denoise']);
    // 参考图强度：采样节点的 model 一路往上第一个 IP-Adapter 节点的 weight
    for (let v = k.model, n = 0; isLink(v) && g[v[0]] && n < 50; n++, v = g[v[0]].inputs.model) if (/^IPAdapter/.test(T(v[0])) && own(v[0], ['weight'])) { m.refWeight = own(v[0], ['weight']); if (own(v[0], ['start_at'])) m.refStart = own(v[0], ['start_at']); break; }
    if (!m.steps && k.sigmas) notes.push(`步数由 #${src(k.sigmas)} ${T(src(k.sigmas))} 定，没有「步数」这一项`);
    if (m.prompt) { const r = g[m.prompt[0]].inputs.resolution; if (typeof r === 'number') m.resolution = [m.prompt[0], 'resolution']; }
    // 底模和 LoRA 接在哪：顺着采样节点的 model 往上找到读底模的节点（中间的 LoRA、ModelSampling 这类补丁都跳过）
    const at = loraEntry(g, k.model ?? (guider ? g[guider].inputs.model : undefined), m.prompt && g[m.prompt[0]]?.inputs.clip);
    if (at) {
      m.loraAt = { model: at.model, clip: at.clip };
      if (/CheckpointLoader/.test(T(at.loader)) && typeof g[at.loader].inputs.ckpt_name === 'string') m.checkpoint = [at.loader, 'ckpt_name'];
    } else notes.push('顺着采样节点的 model 未找到读底模的节点：出图方案里的 LoRA 接不进这个工作流');
  }
  // 参考图：LoadImage 节点，按接到的输入名里的编号排（images.image_1、image_2……），没编号的按节点编号
  const loads = ids.filter(id => T(id) === 'LoadImage');
  const slotNo = id => {
    for (const n of Object.values(g)) for (const [kk, v] of Object.entries(n.inputs)) if (isLink(v) && v[0] === id) { const d = kk.match(/(\d+)$/); if (d) return +d[1]; }
    return Infinity;
  };
  const order = loads.map(id => ({ id, no: slotNo(id) })).sort((a, b) => a.no - b.no || (+a.id || 0) - (+b.id || 0));
  m.images = order.map(o => [o.id, 'image']);
  if (loads.length > 1 && order.some(o => o.no === Infinity)) unsure.push({ field: 'images', why: `有 ${loads.length} 个读图节点，接的输入没写编号，先按节点编号排的顺序（${order.map(o => '#' + o.id).join('、')}），对不对请看一眼` });
  for (const f of Object.keys(m)) if (m[f] == null) delete m[f];
  // 工作流里本来就有的 LoRA（用户在 ComfyUI 里搭好导出的）：记下来，可以「交给方案管」（stripLoras），或者留在工作流里
  const loras = ids.filter(id => LORA_RE.test(T(id)) && typeof g[id].inputs.lora_name === 'string').map(id => ({
    node: id, name: g[id].inputs.lora_name, strength: g[id].inputs.strength_model,
    ...(typeof g[id].inputs.strength_clip === 'number' ? { clip: g[id].inputs.strength_clip } : {}) }));
  if (loras.length) notes.push(`工作流里自带 ${loras.length} 个 LoRA（${loras.map(l => '#' + l.node + ' ' + l.name + ' ' + l.strength).join('、')}），出图方案的 LoRA 接在它们后面`);
  return { mapping: m, unsure, notes, loras };
}

// ---- 底模、LoRA ----
const LORA_RE = /^LoraLoader(ModelOnly)?$/;
// modelLink：采样节点（或 CFGGuider）的 model 输入；clipLink：正向提示词节点的 clip 输入。
// 返回 { loader: 读底模的节点, model: LoRA 串从哪接出去, clip: 文本编码从哪接出去 }。
// clip 只有和底模同一个读取节点（CheckpointLoaderSimple 的输出 1）才算；Qwen-Image 这种文本编码器单独读的是 null，LoRA 用 LoraLoaderModelOnly
function loraEntry(g, modelLink, clipLink) {
  const up = []; // 从采样节点往上：[{ id, out }]
  for (let v = modelLink, n = 0; isLink(v) && g[v[0]] && n < 50; n++) {
    up.push({ id: v[0], out: v[1] });
    v = g[v[0]].inputs.model;
  }
  const top = up.at(-1);
  if (!top || isLink(g[top.id].inputs.model) || LORA_RE.test(g[top.id].class_type)) return null;
  // 从读底模的节点往下，已有的 LoRA 连着几个就跳过几个，接在最后一个后面
  let model = [top.id, top.out], last = top.id;
  for (const s of up.slice(0, -1).reverse()) { if (!LORA_RE.test(g[s.id].class_type)) break; model = [s.id, 0]; last = s.id; }
  let clip = null;
  if (isLink(clipLink)) {
    let root = clipLink;
    for (let n = 0; isLink(root) && g[root[0]]?.class_type === 'LoraLoader' && n < 50; n++) root = g[root[0]].inputs.clip;
    if (isLink(root) && root[0] === top.id) clip = g[last].class_type === 'LoraLoader' ? [last, 1] : root;
  }
  return { loader: top.id, model, clip };
}
const sameLink = (a, b) => isLink(a) && isLink(b) && a[0] === b[0] && a[1] === b[1];
const loraKey = s => String(s || '').split(/[\\/]/).pop().toLowerCase();
// 把 LoRA 一个接一个串在 at.model（和 at.clip）后面，原来接在那里的输入都改接到串的最后。
// loras：[{ name: 文件名, strength, clip?: 文本编码强度（不写同 strength）, modelOnly? }]。没有 at.clip 或 modelOnly 的用 LoraLoaderModelOnly。
// 工作流里已经有同一个文件的 LoRA：不重复接，记进返回的 skipped。直接改 g
export function injectLoras(g, at, loras) {
  const have = new Set(Object.values(g).filter(n => LORA_RE.test(n.class_type)).map(n => loraKey(n.inputs.lora_name)));
  const skipped = [], added = new Set();
  let m = at.model, c = at.clip || null;
  let next = Math.max(...Object.keys(g).map(k => +k).filter(Number.isFinite), 0) + 1;
  for (const l of loras) {
    if (have.has(loraKey(l.name))) { skipped.push(l.name); continue; }
    const id = String(next++), strength = Number(l.strength);
    if (!Number.isFinite(strength)) throw new Error(`LoRA ${l.name} 的强度不是数：${l.strength}`);
    if (c && !l.modelOnly) {
      const clip = l.clip == null || l.clip === '' ? strength : Number(l.clip);
      g[id] = { class_type: 'LoraLoader', inputs: { lora_name: l.name, strength_model: strength, strength_clip: Number.isFinite(clip) ? clip : strength, model: m, clip: c } };
      m = [id, 0]; c = [id, 1];
    } else {
      g[id] = { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: l.name, strength_model: strength, model: m } };
      m = [id, 0];
    }
    added.add(id);
    have.add(loraKey(l.name));
  }
  if (!added.size) return { skipped };
  for (const [id, n] of Object.entries(g)) {
    if (added.has(id)) continue;
    for (const [k, v] of Object.entries(n.inputs)) {
      if (sameLink(v, at.model)) n.inputs[k] = m;
      else if (at.clip && sameLink(v, at.clip)) n.inputs[k] = c;
    }
  }
  return { skipped };
}
// 把工作流里自带的 LoRA 拿掉（「交给方案管」）：接在它输出上的改接回它的输入。nodes 不写 = 全部。返回新的图
export function stripLoras(graph, nodes) {
  const g = structuredClone(graph);
  for (const id of nodes || Object.keys(g).filter(k => LORA_RE.test(g[k].class_type))) {
    const n = g[id];
    if (!n || !LORA_RE.test(n.class_type)) continue;
    const back = [n.inputs.model, n.class_type === 'LoraLoader' ? n.inputs.clip : null];
    delete g[id];
    for (const x of Object.values(g)) for (const [k, v] of Object.entries(x.inputs)) if (isLink(v) && v[0] === id && back[v[1]]) x.inputs[k] = back[v[1]];
  }
  return g;
}

// 能选来当映射的输入：{ text: [...], number: [...], image: [...] }，每项 { node, input, class_type, value }
export function mappingCandidates(g) {
  const text = [], number = [], image = [];
  const skip = /((?<!sampler)_name|^device|dtype|^type|filename_prefix|^scheduler|^upload|^image|^method|^mode|^control_after_generate)$/;
  for (const [id, n] of Object.entries(g)) {
    if (n.class_type === 'LoadImage') image.push({ node: id, input: 'image', class_type: n.class_type, value: n.inputs.image });
    for (const [k, v] of Object.entries(n.inputs)) {
      if (typeof v === 'string' && !skip.test(k) && !MODEL_EXT.test(v)) text.push({ node: id, input: k, class_type: n.class_type, value: v.slice(0, 60) });
      if (typeof v === 'number') number.push({ node: id, input: k, class_type: n.class_type, value: v });
    }
  }
  return { text, number, image };
}

// ---- 按映射把值填进去 ----
// 采样器名字：用户写「Euler a」「DPM++ 2M Karras」，ComfyUI 要 euler_ancestral、dpmpp_2m
export function samplerName(v, choices) {
  const raw = String(v || '').trim();
  if (!raw) return null;
  if (choices?.includes(raw)) return raw;
  const s = raw.toLowerCase().replace(/（.*$|\(.*$/, '').replace(/\b(karras|exponential|sgm[_ ]uniform|simple|normal)\b/g, '').trim()
    .replace(/\+\+/g, 'pp').replace(/\s+a$/, ' ancestral').replace(/[\s-]+/g, '_');
  if (choices && !choices.includes(s)) throw new Error(`采样器「${raw}」ComfyUI 里没有，能用的有：${choices.slice(0, 12).join('、')}……`);
  return s;
}
const numOf = v => { const n = parseFloat(String(v ?? '').replace(/[^\d.\-].*$/, '')); return Number.isFinite(n) ? n : null; };

// params：{ prompt, negative, images: [上传后的文件名], seed, width, height, steps, cfg, sampler, resolution,
//           checkpoint: 底模文件名, loras: [{ name, strength, clip?, modelOnly? }]（出图方案的，见 app/schemes.mjs 的 schemeStack）}。
// 先接底模和 LoRA 再填别的（多出来的参考图要复制节点、用新编号，先接 LoRA 编号不会撞）。
// 返回的图上有个不进 JSON 的 _notes：没接的 LoRA（工作流里已经有同一个文件）。
// 没给的（undefined / 空）照工作流里原来写的。参考图比槽少：多的读图节点去掉、连线断开；比槽多：照最后一个槽复制，接到编号 +1 的输入上
export function buildGraph(graph, mapping, p = {}, { samplers } = {}) {
  const g = structuredClone(graph);
  const notes = [];
  Object.defineProperty(g, '_notes', { value: notes, enumerable: false });
  if (p.checkpoint) {
    const t = mapping.checkpoint;
    if (!t || !g[t[0]]) throw new Error('这个工作流认不出底模填在哪（底模不是 CheckpointLoaderSimple 读的），出图方案的 comfy.checkpoint 用不了');
    g[t[0]].inputs[t[1]] = p.checkpoint;
  }
  if (p.loras?.length) {
    const at = mapping.loraAt;
    if (!at?.model || !g[at.model[0]] || (at.clip && !g[at.clip[0]])) throw new Error('这个工作流认不出 LoRA 接在哪（顺着采样节点的 model 找不到读底模的节点），出图方案里的 LoRA 接不进去');
    for (const n of injectLoras(g, at, p.loras).skipped) notes.push(`工作流里已经有 ${n}，没再接`);
  }
  const set = (f, v) => {
    const t = mapping[f];
    if (!t || v == null || v === '') return;
    if (!g[t[0]]) throw new Error(`映射里的节点 #${t[0]}（${f}）在工作流里没有了，去「模型」页重新认一次`);
    g[t[0]].inputs[t[1]] = v;
  };
  set('prompt', p.prompt);
  set('negative', p.negative);
  set('seed', p.seed);
  set('width', numOf(p.width) && Math.round(numOf(p.width)));
  set('height', numOf(p.height) && Math.round(numOf(p.height)));
  set('steps', numOf(p.steps) && Math.round(numOf(p.steps)));
  set('cfg', numOf(p.cfg));
  set('sampler', p.sampler && samplerName(p.sampler, samplers));
  set('resolution', numOf(p.resolution) && Math.round(numOf(p.resolution)));
  set('denoise', numOf(p.denoise));
  set('refWeight', numOf(p.refWeight));
  set('refStart', numOf(p.refStart));
  const slots = (mapping.images || []).filter(([id]) => g[id]);
  const imgs = p.images || [];
  if (imgs.length && !slots.length) throw new Error('这个工作流没有读图节点（LoadImage），接不了参考图');
  imgs.slice(0, slots.length).forEach((name, i) => { g[slots[i][0]].inputs[slots[i][1]] = name; });
  for (const [id] of slots.slice(imgs.length)) { // 用不上的槽
    delete g[id];
    for (const n of Object.values(g)) for (const [k, v] of Object.entries(n.inputs)) if (isLink(v) && v[0] === id) delete n.inputs[k];
  }
  if (imgs.length > slots.length) {
    const [last, key] = slots.at(-1);
    const uses = Object.values(g).flatMap(n => Object.entries(n.inputs).filter(([, v]) => isLink(v) && v[0] === last).map(([k, v]) => ({ n, k, out: v[1] })));
    if (!uses.length || uses.some(u => !/\d+$/.test(u.k))) throw new Error(`这个工作流最多接 ${slots.length} 张参考图，这次有 ${imgs.length} 张`);
    let next = Math.max(...Object.keys(g).map(k => +k).filter(Number.isFinite), 0) + 1;
    for (let i = slots.length; i < imgs.length; i++) {
      const id = String(next++), step = i - slots.length + 1;
      g[id] = structuredClone(graph[last]);
      g[id].inputs[key] = imgs[i];
      for (const u of uses) u.n.inputs[u.k.replace(/\d+$/, d => String(+d + step))] = [id, u.out];
    }
  }
  return g;
}

// ---- 查本机有没有：节点、模型文件 ----
export async function objectInfo(url) {
  try {
    const r = await fetch(url + '/object_info', { signal: timeout(30000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
// 下拉框（combo）的选项：老格式 [[…选项]]，新格式 ["COMBO", { options: […] }]
export function comboOptions(spec) {
  if (!Array.isArray(spec)) return null;
  if (Array.isArray(spec[0])) return spec[0];
  if (spec[0] === 'COMBO' && Array.isArray(spec[1]?.options)) return spec[1].options;
  return null;
}
export const samplerChoices = info => comboOptions(info?.KSamplerSelect?.input?.required?.sampler_name) || comboOptions(info?.KSampler?.input?.required?.sampler_name);
// 本机 models 文件夹里的文件（相对 models 的路径，斜杠统一成 /）。ComfyUI 没开、拿不到 /object_info 时用来查文件
function diskModels(home) {
  const out = [];
  const walk = (d, rel, depth) => { if (depth > 4) return; let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) e.isDirectory() ? walk(path.join(d, e.name), rel + e.name + '/', depth + 1) : out.push(rel + e.name); };
  walk(comfyModelsDir(home), '', 0);
  for (const [folder, dirs] of Object.entries(extraModelDirs(home))) for (const d of dirs) walk(d, folder + '/', 1); // 放在别处共用的
  return out;
}
// 工作流在本机跑不跑得了：{ by: 'object_info' | 'disk' | 'none', missingNodes: [节点类型], missingFiles: [{ node, class_type, input, value }], badOptions: [...], ok }
// 参考图的槽不查（跑的时候换成上传的图）
export function checkWorkflow(graph, mapping, info, home) {
  const skip = new Set((mapping?.images || []).map(([n, k]) => n + '/' + k));
  const missingNodes = new Set(), missingFiles = [], badOptions = [];
  const disk = !info && home ? diskModels(home).map(f => f.toLowerCase()) : null;
  for (const [id, n] of Object.entries(graph)) {
    const def = info?.[n.class_type];
    if (info && !def) { missingNodes.add(n.class_type); continue; }
    for (const [k, v] of Object.entries(n.inputs)) {
      if (typeof v !== 'string' || skip.has(id + '/' + k)) continue;
      const isFile = MODEL_EXT.test(v);
      const item = { node: id, class_type: n.class_type, input: k, value: v };
      if (def) {
        const opts = comboOptions(def.input?.required?.[k] ?? def.input?.optional?.[k]);
        if (opts && !opts.includes(v)) (isFile ? missingFiles : badOptions).push(isFile ? item : { ...item, options: opts.slice(0, 15) });
      } else if (disk && isFile) {
        const want = v.replace(/\\/g, '/').toLowerCase();
        if (!disk.some(f => f === want || f.endsWith('/' + want))) missingFiles.push(item);
      }
    }
  }
  const by = info ? 'object_info' : disk ? 'disk' : 'none';
  return { by, missingNodes: [...missingNodes], missingFiles, badOptions, ok: !missingNodes.size && !missingFiles.length && !badOptions.length };
}
export function problemText(c) {
  const parts = [];
  if (c.missingNodes.length) parts.push('ComfyUI 里缺这些节点：' + c.missingNodes.join('、') + '（先更新 ComfyUI，或装上对应的插件）');
  if (c.missingFiles.length) parts.push('本机没有这些模型文件：' + c.missingFiles.map(f => `${f.value}（#${f.node} ${f.class_type}.${f.input}）`).join('、'));
  if (c.badOptions.length) parts.push('这些选项本机 ComfyUI 不认：' + c.badOptions.map(f => `#${f.node} ${f.class_type}.${f.input} = ${f.value}`).join('、'));
  return parts.join('；');
}

const timeout = ms => AbortSignal.timeout(ms);

// ComfyUI 开着没有：开着返回显卡信息，没开返回 null
export async function comfyStatus(url = DEFAULT_URL) {
  try {
    const r = await fetch(url + '/system_stats', { signal: timeout(3000) });
    if (!r.ok) return null;
    const j = await r.json();
    return { version: j.system?.comfyui_version, device: j.devices?.[0]?.name, vramFree: j.devices?.[0]?.vram_free, vramTotal: j.devices?.[0]?.vram_total };
  } catch { return null; }
}

// 上传一张参考图，返回 ComfyUI 里的文件名。
// 名字前面加内容的校验码：ComfyUI 到真正画那张时才去读文件，两单前后脚传「不同文件夹里的同名图」会把前一单的盖掉、画成别人的参考图
export async function comfyUpload(url, buf, name) {
  name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10) + '_' + name;
  const ext = name.split('.').pop().toLowerCase();
  const type = ext === 'webp' ? 'image/webp' : ext === 'png' ? 'image/png' : 'image/jpeg';
  const fd = new FormData();
  fd.append('image', new Blob([buf], { type }), name);
  fd.append('overwrite', 'true');
  const r = await fetch(url + '/upload/image', { method: 'POST', body: fd, signal: timeout(60000) });
  if (!r.ok) throw new Error('ComfyUI 收参考图失败：' + r.status);
  return (await r.json()).name;
}

// ComfyUI websocket 推来的一条消息 → 进度。只认这个 prompt 的（消息里没写 prompt_id 的也认）：
//   progress        { value, max, node }：采样走到第几步（别的节点如放大、VAE 分块也会报）
//   progress_state  新版 ComfyUI 的 { nodes: { id: { value, max, state } } }：取正在跑的那个
//   executing       node 为 null = 这个 prompt 跑完了 → { done: true }；否则 { node }
//   execution_success → { done: true }；execution_error、execution_interrupted → { error: true }
// 别的（status、预览图这种二进制帧、认不出的）返回 null
export function parseComfyMessage(text, promptId) {
  if (typeof text !== 'string') return null;
  let m;
  try { m = JSON.parse(text); } catch { return null; }
  const d = m?.data;
  if (!d || typeof d !== 'object') return null;
  if (promptId && d.prompt_id && d.prompt_id !== promptId) return null;
  if (m.type === 'progress') return Number.isFinite(d.value) && d.max > 0 ? { value: d.value, max: d.max, node: d.node ?? null } : null;
  if (m.type === 'progress_state' && d.nodes && typeof d.nodes === 'object') {
    const run = Object.entries(d.nodes).find(([, n]) => n?.state === 'running' && n.max > 1);
    return run ? { value: run[1].value, max: run[1].max, node: run[1].display_node_id || run[1].node_id || run[0] } : null;
  }
  if (m.type === 'executing' && 'node' in d) return d.node == null ? (d.prompt_id ? { done: true } : null) : { node: d.node };
  if (m.type === 'execution_success') return { done: true };
  if (m.type === 'execution_error' || m.type === 'execution_interrupted') return { error: true };
  return null;
}

// 连 ComfyUI 的 websocket 收进度。连不上、中途断了都不要紧（照样靠 /history 等结果）；1.5 秒连不上就不等了。
// 返回 { setPrompt(id), close(), wake（收到「跑完了」时 resolve，好马上去取图）}
async function comfySocket(url, clientId, onMsg) {
  let ws = null, promptId = null, wakeUp;
  const wake = new Promise(r => { wakeUp = r; });
  const early = []; // 还不知道 prompt_id 时收到的，知道了再过一遍
  const handle = text => {
    if (!promptId) { if (early.length < 200) early.push(text); return; }
    const p = parseComfyMessage(text, promptId);
    if (!p) return;
    if (p.done || p.error) wakeUp();
    try { onMsg(p); } catch { /* 回调出错不影响出图 */ }
  };
  if (typeof WebSocket === 'function') {
    try {
      ws = new WebSocket(url.replace(/^http/i, 'ws') + '/ws?clientId=' + encodeURIComponent(clientId));
      ws.onmessage = e => handle(e.data);
      await new Promise(res => {
        const t = setTimeout(res, Number(process.env.RECIPE_COMFY_WS_MS) || 1500); // 测试里调短：假的 ComfyUI 不接 websocket，每次都要等满
        const end = () => { clearTimeout(t); res(); };
        ws.onopen = end; ws.onerror = end; ws.onclose = end;
      });
    } catch { ws = null; }
  }
  return {
    wake,
    setPrompt(id) { promptId = id; for (const t of early.splice(0)) handle(t); },
    close() { try { ws?.close(); } catch { /* 已经关了 */ } },
  };
}

// 提交工作流，等它出完，返回 [{ filename, buf }]。
// onProgress({ value, max, node })：采样走到第几步（websocket 收到的真实步数；读模型时没有，连不上 websocket 就一直不调）。
// onTick 每轮看历史时调一次
export async function comfyRun(url, graph, { onTick, onProgress, maxMs = 15 * 60 * 1000 } = {}) {
  // 每次一个新的 clientId：ComfyUI 把进度推给提交这个 prompt 的 client，几单前后脚跑也不会串
  const clientId = 'style-recipes-' + crypto.randomUUID();
  const sock = await comfySocket(url, clientId, p => { if (p.max > 0) onProgress?.({ value: p.value, max: p.max, node: p.node }); });
  try { return await comfyWait(url, graph, clientId, sock, { onTick, maxMs }); }
  finally { sock.close(); }
}
// 取一张出好的图：图已经画好了，一次没取到就再取，最多 3 次
async function fetchImage(u) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(u, { signal: timeout(60000) });
      if (!r.ok) throw new Error('ComfyUI 给图时报错：' + r.status);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { if (i >= 3) throw e; await new Promise(r => setTimeout(r, 500)); }
  }
}
async function comfyWait(url, graph, clientId, sock, { onTick, maxMs }) {
  const r = await fetch(url + '/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: clientId }), signal: timeout(30000) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok || b.error) {
    const why = b.error?.message || b.error || r.status;
    const nodeErr = Object.values(b.node_errors || {}).flatMap(n => (n.errors || []).map(e => `${n.class_type}：${e.message}${e.details ? '（' + e.details + '）' : ''}`)).join('；');
    throw new Error('ComfyUI 不接这个工作流：' + why + (nodeErr ? '。' + nodeErr : ''));
  }
  const id = b.prompt_id, start = Date.now();
  sock.setPrompt(id);
  // 每 2 秒看一次历史；websocket 说跑完了就马上看（只提前这一次，之后照常 2 秒）
  let woke = false, miss = null;
  const wake = sock.wake.then(() => { woke = true; });
  while (Date.now() - start < maxMs) {
    let timer;
    await Promise.race([new Promise(res => { timer = setTimeout(res, Number(process.env.RECIPE_COMFY_POLL_MS) || 2000); }), ...(woke ? [] : [wake])]);
    clearTimeout(timer); // 不然出完了进程还要多等这 2 秒才退出
    onTick?.();
    // ComfyUI 正忙（读大模型、解码）时可能好一会儿不答话：问不到就下一轮再问，图照样在出。
    // 连不上（进程没了）连着 5 次、或不答话满 3 分钟才算出错
    let h;
    try { h = await (await fetch(url + '/history/' + id, { signal: timeout(Number(process.env.RECIPE_COMFY_ASK_MS) || 10000) })).json().catch(() => ({})); miss = null; }
    catch (err) {
      const silent = err.name === 'TimeoutError';
      miss = { since: miss?.since ?? Date.now(), refused: silent ? 0 : (miss?.refused || 0) + 1 };
      if (miss.refused >= 5) throw new Error('ComfyUI 连不上了（可能崩了或被关掉）：' + (err.cause?.code || err.message));
      if (Date.now() - miss.since > 180000) throw new Error('ComfyUI 3 分钟没有回应，已停止');
      continue;
    }
    const e = h[id];
    if (!e) continue;
    if (e.status?.status_str === 'error') {
      const m = (e.status.messages || []).find(x => x[0] === 'execution_error')?.[1];
      throw new Error('ComfyUI 出图出错：' + (m ? withReason(`${m.node_type}：${m.exception_message}`) : '未返回原因'));
    }
    const imgs = Object.values(e.outputs || {}).flatMap(o => o.images || []).filter(i => i.type === 'output');
    if (!imgs.length) continue;
    const out = [];
    for (const im of imgs) {
      const u = `${url}/view?filename=${encodeURIComponent(im.filename)}&subfolder=${encodeURIComponent(im.subfolder)}&type=${im.type}`;
      out.push({ filename: im.filename, buf: await fetchImage(u) });
    }
    return out;
  }
  throw new Error('等了 15 分钟还没出完，已停止');
}
