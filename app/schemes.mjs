// 模型分两层：
//   模型文件（model-files/<id>.json）：底模、LoRA、VAE、文本编码器……每个文件一份档案，列一次
//   出图方案（models/<id>.json，就是原来的模型档案，id 不变）：用哪个底模（comfy.checkpoint）、挂哪几个 LoRA（comfy.loras）、哪份工作流
// 两层都是默认的在 app/defaults，数据文件夹同名的优先（layeredFiles）。出图时 schemeStack 把方案翻成 buildGraph 要的
// { checkpoint: 文件名, loras: [{ name: 文件名, strength, clip, modelOnly }] }，LoRA 由 app/comfy.mjs 的 injectLoras 接进通用工作流。
// 在线模型（即梦这些）没有本机文件，只有方案这一层。
// 这里放 server.mjs、tools/draw.mjs、tools/setup.ps1（命令行 --needs）共用的东西。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { layeredFiles, DEFAULTS } from './datadir.mjs';
import { findWorkflow, comfyModelsDir, modelFolderDirs } from './comfy.mjs';

// 文件类型：页面上的叫法、放进 ComfyUI/models 的哪个文件夹
export const FILE_TYPES = {
  checkpoint: { name: '底模', folder: 'checkpoints' },
  diffusion: { name: '画图部分', folder: 'diffusion_models' },
  'text-encoder': { name: '文本编码器', folder: 'text_encoders' },
  vae: { name: 'VAE', folder: 'vae' },
  lora: { name: 'LoRA', folder: 'loras' },
  ipadapter: { name: 'IP-Adapter', folder: 'ipadapter' },
  'clip-vision': { name: '图像编码器', folder: 'clip_vision' },
  upscale: { name: '放大', folder: 'upscale_models' },
};
// 工作流里读文件的输入 → 文件类型（扫工作流认组成用）
const LOADER_INPUTS = { ckpt_name: 'checkpoint', unet_name: 'diffusion', clip_name: 'text-encoder', clip_name1: 'text-encoder', clip_name2: 'text-encoder', vae_name: 'vae', lora_name: 'lora', ipadapter_file: 'ipadapter', model_name: 'upscale' };
const MODEL_EXT = /\.(safetensors|ckpt|pt|pth|bin|gguf|sft)$/i;

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));
const fileKey = s => String(s || '').split(/[\\/]/).pop().toLowerCase();
const stem = s => fileKey(s).replace(MODEL_EXT, '');

// [{ id, name, short, type, arch, file, folder, ..., _from }]；读不出来的带 _error
export function listModelFiles(data) {
  const out = [];
  for (const { name: n, file, from } of layeredFiles(data || DEFAULTS, 'model-files')) {
    const id = path.basename(n, '.json');
    try { const f = readJson(file); out.push({ id, ...f, folder: f.folder || FILE_TYPES[f.type]?.folder || '', _from: from }); }
    catch (e) { out.push({ id, name: id, _from: from, _error: `${n} 读不出来：${e.message}` }); }
  }
  return out;
}
// 方案里写的文件：模型文件 id，或者直接写文件名
export const fileByRef = (ref, files) => {
  if (!ref) return null;
  const k = String(ref).toLowerCase();
  return files.find(f => f.id.toLowerCase() === k) || files.find(f => f.file && fileKey(f.file) === fileKey(ref)) || null;
};
export const shortName = f => f?.short || f?.name || f?.id || '';

// 方案继承（basedOn，只一层）：没写的栏从那个方案拿；实测结果（strengths、limits、status）和名字、id 不继承
const NO_INHERIT = new Set(['name', 'aliases', 'status', 'strengths', 'limits', 'basedOn', 'checked', 'note', 'id', '_from', '_error', '_kind']);
export function withBase(models) {
  const byId = new Map(models.map(m => [m.id, m]));
  return models.map(m => {
    const b = m.basedOn && byId.get(m.basedOn);
    if (!b || b === m) return m;
    const out = { ...m, _inherited: [] };
    for (const [k, v] of Object.entries(b)) if (!NO_INHERIT.has(k) && !k.startsWith('_') && !(k in m)) { out[k] = v; out._inherited.push(k); }
    return out;
  });
}

// 出图时临时改 LoRA 强度（不改方案）：出图命令的 --lora 文件=强度（可多个）、配方页出图框的强度框、转换配方 ai 步骤的 loras。
// 收 ["pixel-art-xl-1.5=0.5", …]、"a=0.5,b=0"、{ a: 0.5 } 都行，返回 { 模型文件 id 或文件名: 强度 }；0 = 这次不挂。强度要 -2～2
export function parseLoraOverrides(v) {
  if (v == null || v === '') return {};
  const pairs = Array.isArray(v) ? v.flatMap(x => String(x).split(/[,，]/)) : typeof v === 'object' ? Object.entries(v).map(([k, s]) => `${k}=${s}`) : String(v).split(/[,，]/);
  const out = {};
  for (const p of pairs.map(x => x.trim()).filter(Boolean)) {
    const m = /^(.+?)\s*[=:：]\s*(-?[\d.]+)$/.exec(p);
    if (!m) throw new Error(`LoRA 强度写成「模型文件 id=强度」，比如 pixel-art-xl-1.5=0.5（0 = 这次不挂）：${p}`);
    const s = Number(m[2]);
    if (!Number.isFinite(s) || s < -2 || s > 2) throw new Error(`LoRA ${m[1]} 的强度要写 -2～2（现在是 ${m[2]}）`);
    out[m[1].trim()] = s;
  }
  return out;
}

// 方案 → buildGraph 要的 { checkpoint, loras }，加 { files: 用到的模型文件档案, problems: [] }。
// overrides：parseLoraOverrides 的结果，这次出图临时改：方案里有的改强度（0 = 不挂），没有的加上（照样查登记、架构）
// slot：'generate' | 'img2img' | 操作 id。操作在方案里写了 loras: false 的不挂 LoRA。
// wf：这个槽的工作流（findWorkflow 的结果）：方案没写 comfy.loras、工作流是用写死 LoRA 的旧名字找到的，照旧名字的 LoRA 接（aliasLoras）。
// 写了没登记的文件、LoRA 和底模架构不一样：抛错，说清楚
export function schemeStack(prof, files, { slot = 'generate', wf = null, overrides = null } = {}) {
  const c = prof?.comfy || {};
  const out = { checkpoint: undefined, loras: [], files: [], problems: [] };
  let base = null;
  if (c.checkpoint) {
    base = fileByRef(c.checkpoint, files);
    if (!base) throw new Error(`「${prof.name || prof.id}」的底模 ${c.checkpoint} 没登记（模型文件里没有，先在「模型」页登记）`);
    out.checkpoint = base.file;
    out.files.push(base);
  } else if (wf) base = baseOfGraph(wf.graph, files);
  const off = slot !== 'generate' && slot !== 'img2img' && prof?.operations?.[slot]?.loras === false;
  let list = off ? [] : Array.isArray(c.loras) ? c.loras : (wf?.aliasLoras || []);
  if (overrides && Object.keys(overrides).length) {
    const want = new Map();
    for (const [ref, s] of Object.entries(overrides)) {
      const f = fileByRef(ref, files);
      if (!f) throw new Error(`这次要挂的 LoRA ${ref} 没登记（模型文件里没有，先在「模型」页登记）`);
      want.set(f.id, Number(s));
    }
    const idOf = l => fileByRef(l.file, files)?.id ?? l.file;
    list = [...list.map(l => want.has(idOf(l)) ? { ...l, strength: want.get(idOf(l)), clip: undefined } : l), // 临时改的强度模型、文本编码一起改
      ...[...want].filter(([id]) => !list.some(l => idOf(l) === id)).map(([id, s]) => ({ file: id, strength: s }))]
      .filter(l => Number(l.strength) !== 0); // 0 = 这次不挂
  }
  for (const l of list) {
    const f = fileByRef(l.file, files);
    if (!f) throw new Error(`「${prof.name || prof.id}」的 LoRA ${l.file} 没登记（模型文件里没有，先在「模型」页登记）`);
    if (f.type && f.type !== 'lora') throw new Error(`「${prof.name || prof.id}」挂的 ${shortName(f)} 不是 LoRA（是${FILE_TYPES[f.type]?.name || f.type}）`);
    if (base?.arch && f.arch && base.arch !== f.arch) throw new Error(`「${prof.name || prof.id}」：${shortName(f)} 是 ${f.arch} 的 LoRA，挂不到 ${shortName(base)}（${base.arch}）上`);
    const strength = Number(l.strength ?? f.strength ?? 1);
    if (!Number.isFinite(strength) || strength < -2 || strength > 2) throw new Error(`「${prof.name || prof.id}」的 ${shortName(f)} 强度要写 -2～2（现在是 ${l.strength}）`);
    out.loras.push({ id: f.id, name: f.file, strength, ...(l.clip != null ? { clip: Number(l.clip) } : {}), ...(f.modelOnly ? { modelOnly: true } : {}) });
    out.files.push(f);
  }
  return out;
}
// 出图条「＋ LoRA」能挑的：登记过的 LoRA，和方案的底模同一系（arch 一样；底模没写 arch 的列全部，LoRA 没写 arch 的不列），
// 本机 ComfyUI 里装了的（state：installState 的结果；没找到 ComfyUI 时 state 是 null，装没装看不出来就都列、installed 写 null），
// 方案里已经挂着的不列。默认强度取 LoRA 档案写的（作者建议的），没写 1。
// 返回 { arch: 底模的 arch 或 null, loras: [{ id, name, file, strength, trigger, installed }] }
export function loraChoices(prof, files, state) {
  const c = prof?.comfy || {};
  const base = c.checkpoint ? fileByRef(c.checkpoint, files) : null;
  const inScheme = new Set((Array.isArray(c.loras) ? c.loras : []).map(l => fileByRef(l.file, files)?.id).filter(Boolean));
  const loras = files.filter(f => !f._error && f.type === 'lora' && !inScheme.has(f.id))
    .filter(f => !base?.arch || f.arch === base.arch)
    .filter(f => !state || state[f.id]?.found)
    .map(f => ({ id: f.id, name: shortName(f), file: f.file || '', strength: Number.isFinite(Number(f.strength)) ? Number(f.strength) : 1,
      trigger: Array.isArray(f.trigger) ? f.trigger : [], installed: state ? true : null }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return { arch: base?.arch || null, loras };
}
// 工作流里读底模的那个文件（CheckpointLoader 的 ckpt_name，或 UNETLoader 的 unet_name）对上的模型文件
function baseOfGraph(graph, files) {
  for (const n of Object.values(graph || {})) {
    const v = n.inputs?.ckpt_name ?? n.inputs?.unet_name;
    if (typeof v === 'string') { const f = fileByRef(v, files); if (f) return f; }
  }
  return null;
}

// 方案一个槽真正用到的文件：按方案拼一遍（底模、LoRA 换好），扫所有读文件的输入。
// 返回 [{ input, value: 文件名, type, file: 模型文件档案或 null, from: 'scheme' | 'workflow' }]
export function graphFiles(graph, stack = {}) {
  const fromScheme = new Set([stack.checkpoint, ...(stack.loras || []).map(l => l.name)].filter(Boolean).map(fileKey));
  const out = [], seen = new Set();
  for (const n of Object.values(graph || {})) {
    for (const [k, v] of Object.entries(n.inputs || {})) {
      if (typeof v !== 'string' || !MODEL_EXT.test(v)) continue;
      if (k === 'ckpt_name' && stack.checkpoint) continue; // 方案填的底模下面单独加
      const key = k + '|' + fileKey(v);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ input: k, value: v, type: (n.class_type === 'CLIPVisionLoader' ? 'clip-vision' : LOADER_INPUTS[k]) || null, from: fromScheme.has(fileKey(v)) ? 'scheme' : 'workflow' });
    }
  }
  if (stack.checkpoint) out.unshift({ input: 'ckpt_name', value: stack.checkpoint, type: 'checkpoint', from: 'scheme' });
  for (const l of stack.loras || []) if (!seen.has('lora_name|' + fileKey(l.name))) out.push({ input: 'lora_name', value: l.name, type: 'lora', from: 'scheme', strength: l.strength });
  return out;
}

// 方案的组成（模型页、装没装、出图命令 --list 用）：{ base, loras: [{ file, name, strength, from }], others, unknown: [文件名], label, error? }
// loadWf(id) → findWorkflow 的结果。在线模型（没有 comfy）返回 null
export function schemeParts(prof, files, loadWf) {
  if (!prof?.comfy && !prof?.img2img) return null;
  // ref：配方这一版有参考图时换用的文生图工作流（comfy.refWorkflow，接 IP-Adapter）。只有它用到的文件记进 optional（不用参考图就不用装）
  const slots = [['generate', prof.comfy?.workflow], ['ref', prof.comfy?.refWorkflow], ['img2img', prof.img2img?.workflow],
    ...Object.entries(prof.operations || {}).map(([op, o]) => [op, o?.workflow])].filter(([, w]) => w);
  const res = { base: null, loras: [], others: [], unknown: [], optional: [], workflows: {}, label: '' };
  const seen = new Set();
  for (const [slot, wid] of slots) {
    const wf = loadWf(wid);
    res.workflows[slot] = wf ? wf.id : null;
    if (!wf) continue;
    let stack;
    try { stack = schemeStack(prof, files, { slot, wf }); } catch (e) { res.error = e.message; stack = { loras: [] }; }
    const wfLoras = new Set((wf.loras || []).map(l => fileKey(l.name)));
    for (const x of graphFiles(wf.graph, stack)) {
      const k = fileKey(x.value);
      if (seen.has(k)) continue;
      seen.add(k);
      const f = fileByRef(x.value, files);
      if (slot === 'ref') res.optional.push(f ? f.id : x.value);
      if (!f) { res.unknown.push(x.value); continue; }
      const type = f.type || x.type;
      if (type === 'lora') {
        const s = stack.loras.find(l => fileKey(l.name) === k);
        res.loras.push({ file: f, name: f.file, strength: s ? s.strength : (wf.loras || []).find(l => fileKey(l.name) === k)?.strength, from: s && !wfLoras.has(k) ? 'scheme' : 'workflow' });
      } else if (!res.base && (type === 'checkpoint' || type === 'diffusion')) res.base = f;
      else res.others.push(f);
    }
  }
  res.label = schemeLabel(prof, res);
  return res;
}
// 「NoobAI-XL 1.1 + 像素 LoRA 0.75」：底模短名 + 每个 LoRA「短名 强度」；没认出底模就用方案名
export function schemeLabel(prof, parts) {
  if (!parts) return prof?.name || prof?.id || '';
  const base = parts.base ? shortName(parts.base) : String(prof.name || prof.id || '').replace(/[（(]ComfyUI[）)]\s*$/, '').replace(/\s*\+.*$/, '');
  return [base, ...parts.loras.map(l => `${shortName(l.file)}${l.strength != null ? ' ' + l.strength : ''}`)].join(' + ');
}

// ---- 本机 ComfyUI 的 models 文件夹：装了哪些、哪些没登记（「模型」页的「模型文件」）----
// 每种文件去哪几个文件夹找（ComfyUI 的老名字 unet、clip 也认）。vae_approx 这类 ComfyUI 自带的预览解码器不列
export const SCAN_FOLDERS = {
  checkpoint: ['checkpoints'], diffusion: ['diffusion_models', 'unet'], 'text-encoder': ['text_encoders', 'clip'], vae: ['vae'],
  lora: ['loras'], ipadapter: ['ipadapter'], 'clip-vision': ['clip_vision'], upscale: ['upscale_models'],
};
// 扫一遍：{ dir, found, files: [{ type, folder, rel: 文件夹里的相对路径（/ 分隔）, name: 文件名, bytes, mtime }] }。异步，不卡后台
export async function scanModels(home) {
  const dir = home ? comfyModelsDir(home) : '';
  if (!dir || !fs.existsSync(dir)) return { dir, found: false, files: [] };
  const files = [];
  const walk = async (type, folder, abs, rel, depth) => {
    let es = [];
    try { es = await fs.promises.readdir(abs, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const p = path.join(abs, e.name), r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (depth < 3) await walk(type, folder, p, r, depth + 1); continue; }
      if (!MODEL_EXT.test(e.name)) continue;
      try { const st = await fs.promises.stat(p); files.push({ type, folder, rel: r, name: e.name, bytes: st.size, mtime: st.mtimeMs }); } catch { /* 刚被删掉 */ }
    }
  };
  // models 里的，加 extra_model_paths.yaml 里写的（放在别处共用的模型，如 Stability Matrix 的）
  for (const [type, folders] of Object.entries(SCAN_FOLDERS)) for (const f of folders) for (const d of modelFolderDirs(home, f)) await walk(type, f, d, '', 0);
  return { dir, found: true, files };
}
// 登记过的文件在不在：{ 模型文件 id: { found, folder, rel, bytes } }；没登记的：扫到的文件里文件名对不上任何档案的
export function installState(files, scan) {
  const state = {};
  for (const f of files) {
    if (!f.file) continue;
    const k = fileKey(f.file);
    const hits = scan.files.filter(x => fileKey(x.name) === k);
    const hit = hits.find(x => x.folder === f.folder) || hits[0];
    state[f.id] = hit ? { found: true, folder: hit.folder, rel: hit.rel, bytes: hit.bytes } : { found: scan.found ? false : null };
  }
  const known = new Set(files.filter(f => f.file).map(f => fileKey(f.file)));
  return { state, extra: scan.files.filter(x => !known.has(fileKey(x.name))) };
}
// sha256（7GB 的底模要十几秒，只在用户点了才算）
export function hashFile(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('error', reject).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex')));
  });
}
// 文件名 → 档案 id：小写英文数字和连字符，和已有的重了加 -2、-3
export function fileIdFor(name, taken) {
  const base = stem(name).replace(/[^a-z0-9.]+/g, '-').replace(/\./g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'model-file';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}
// 登记表单 → 模型文件档案（只留写了的栏）
export function fileEntryFrom(form, scanItem) {
  const type = String(form.type || scanItem?.type || '');
  if (!FILE_TYPES[type]) throw new Error('文件类型不对：' + type);
  const arch = String(form.arch || '').trim();
  if (!arch) throw new Error('要写架构（arch，比如 sdxl、qwen-image）：LoRA 要和底模架构一样才挂得上');
  const name = String(form.name || '').trim() || stem(scanItem?.name || form.file || '');
  const list = v => (Array.isArray(v) ? v : String(v || '').split(/[,，\n]/)).map(x => String(x).trim()).filter(Boolean);
  const e = { name, type, arch, file: scanItem?.rel || String(form.file || ''), folder: scanItem?.folder || FILE_TYPES[type].folder };
  if (String(form.short || '').trim()) e.short = String(form.short).trim();
  if (scanItem?.bytes) e.bytes = scanItem.bytes;
  if (type === 'lora') {
    const t = list(form.trigger);
    if (t.length) e.trigger = t;
    const s = Number(form.strength);
    if (form.strength !== '' && form.strength != null && Number.isFinite(s)) e.strength = s;
    if (form.modelOnly) e.modelOnly = true;
    if (String(form.character || '').trim()) e.character = String(form.character).trim();
  }
  for (const k of ['license', 'note', 'trainedOn']) if (String(form[k] || '').trim()) e[k] = String(form[k]).trim();
  const src = list(form.source);
  if (src.length) e.source = src;
  e.checked = new Date().toISOString().slice(0, 10);
  if (!e.file) throw new Error('没有文件名');
  return e;
}

// 提示词里有没有这个触发词（不分大小写，按逗号、空格、括号分开的词认）
export const hasTrigger = (prompt, t) => new RegExp(`(^|[\\s,，(（\\[])${String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s,，:)）\\]])`, 'i').test(String(prompt || ''));

// 拖进来的 PNG 里读到的底模和 LoRA（genmeta：checkpoint、loras 都是去掉扩展名的文件名）→ 哪个方案。
// 先找底模一样、LoRA 组合一样的方案；没有一样的就找底模一样、LoRA 差得最少的；底模都对不上返回 null
export function matchScheme(gen, models, files, loadWf) {
  if (!gen?.checkpoint) return null;
  const want = stem(gen.checkpoint), wantL = new Set((gen.loras || []).map(l => stem(l.name)));
  let best = null, bestD = Infinity;
  for (const m of models) {
    if (!m.comfy?.workflow && !m.img2img?.workflow) continue;
    const parts = schemeParts(m, files, loadWf);
    const baseFile = parts?.base?.file || (m.comfy?.checkpoint && fileByRef(m.comfy.checkpoint, files)?.file);
    if (!baseFile || stem(baseFile) !== want) continue;
    const have = new Set(parts.loras.map(l => stem(l.name)));
    const d = [...have].filter(x => !wantL.has(x)).length + [...wantL].filter(x => !have.has(x)).length;
    if (d < bestD) { best = m; bestD = d; }
  }
  return best ? { scheme: best, exact: bestD === 0 } : null;
}

// ---- 命令行：tools/setup.ps1 查缺哪些文件 ----
// node app/schemes.mjs --needs <方案 id>… [--data <数据文件夹>] → JSON：
//   [{ id, name, workflows: { 槽: 工作流 id 或 null }, files: [{ name, type, file, folder, source, license }], unknown: [文件名], error? }]
function needs(ids, data) {
  const files = listModelFiles(data);
  const models = withBase(layeredFiles(data || DEFAULTS, 'models').map(({ name, file }) => { try { return { id: name.slice(0, -5), ...readJson(file) }; } catch { return null; } }).filter(Boolean));
  const dirs = [...(data ? [path.join(data, 'workflows')] : []), path.join(DEFAULTS, 'workflows')];
  const loadWf = id => { try { return findWorkflow(dirs, id); } catch { return null; } };
  return ids.map(id => {
    const m = models.find(x => x.id === id);
    if (!m) return { id, error: '没有这个方案' };
    const p = schemeParts(m, files, loadWf);
    if (!p) return { id, name: m.name, workflows: {}, files: [], unknown: [] };
    const fs_ = [p.base, ...p.loras.map(l => l.file), ...p.others].filter(Boolean)
      .map(f => ({ name: f.name, type: FILE_TYPES[f.type]?.name || f.type, file: f.file, folder: f.folder, source: f.source || [], license: f.license || '', ...(p.optional.includes(f.id) ? { optional: '配方用参考图（IP-Adapter）时要' } : {}) }));
    return { id, name: m.name, workflows: p.workflows, files: fs_, unknown: p.unknown.filter(u => !p.optional.includes(u)), optionalUnknown: p.unknown.filter(u => p.optional.includes(u)), ...(p.error ? { error: p.error } : {}) };
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), i = a.indexOf('--needs');
  if (i < 0) { console.error('用法：node app/schemes.mjs --needs <方案 id>… [--data <数据文件夹>]'); process.exit(2); }
  const d = a.indexOf('--data');
  const data = d >= 0 ? a[d + 1] : '';
  const ids = a.slice(i + 1).filter((x, k, arr) => !x.startsWith('--') && arr[k - 1] !== '--data');
  process.stdout.write(JSON.stringify(needs(ids, data)) + '\n');
}
