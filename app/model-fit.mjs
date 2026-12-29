// 「按这台电脑推荐模型」：读本机硬件（显卡、显存、内存、硬盘），对精选清单（app/defaults/model-catalog.json）里每个模型的
// 每个量化版本判断「流畅 / 能跑 / 跑不动」和原因，挑推荐的量化，估速度；Civitai 搜索结果也用同一套判断。
// 规则和阈值的来由见 docs/model-fit.md。这里的判断函数都是纯函数（硬件、清单都从参数进来），tests/model-fit.test.mjs 测。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS } from './datadir.mjs';
import { detectGpu } from './hw-detect.mjs';

const GB = 2 ** 30;
export const USES = { anime: '动漫', real: '写实', pixel: '像素', edit: '改图', video: '视频' };
// 显存里先扣掉的：Windows 桌面、CUDA 上下文、ComfyUI 自己（约 1 GB）
export const VRAM_RESERVE = 1 * GB;
// 内存里先扣掉的：系统、浏览器、ComfyUI 和 ArtLoom 自己（约 8 GB）
export const RAM_RESERVE = 8 * GB;
// 主模型放内存的比例：不超过这个还算流畅（ComfyUI 分块加载，慢得不明显）；超过 OFFLOAD_MAX 就跑不动（慢到没法用）
export const OFFLOAD_SMOOTH = 0.1;
export const OFFLOAD_MAX = 0.75;
// 推荐量化时画质的底线：Q4_K_S（0.88）以下的画质掉得多，有更好的能跑就不推荐它们
export const QUALITY_FLOOR = 0.88;
// 速度估计：速度倍数为 1 的显卡（下表的基准，中端卡）上每十亿参数、每步、每单位工作量（1MP 一张图）约 0.27 秒（用 SDXL 28 步一张约 20 秒校的）
export const SEC_PER_B_STEP = 0.27;
const GPU_SPEED = [ // 相对基准显卡（中端卡 = 1）的速度，粗略按公开的出图基准排；认不出的显卡按 1 算
  [/5090/, 4.5], [/5080/, 2.7], [/5070 ?ti/i, 2.1], [/5070/, 1.8], [/5060 ?ti/i, 1.2], [/5060/, 1.0],
  [/4090/, 3.3], [/4080/, 2.4], [/4070 ?ti/i, 1.9], [/4070/, 1.5], [/4060 ?ti/i, 1.1], [/4060/, 0.9],
  [/3090/, 2.0], [/3080/, 1.8], [/3070 ?ti/i, 1.3], [/3070/, 1.2], [/3060 ?ti/i, 1.0], [/3060/, 0.8], [/2080/, 0.9], [/2070|2060/, 0.6],
];
export const gpuSpeed = name => (GPU_SPEED.find(([re]) => re.test(String(name || ''))) || [null, 1])[1];

// 量化 → 画质（1 = 原版）。认不出的按 FP16 算
export function quantQuality(label) {
  const s = String(label || '').toUpperCase();
  if (/F32|FP32|F16|FP16|BF16/.test(s)) return 1;
  if (/Q8|FP8|INT8/.test(s)) return 0.97;
  if (/Q6/.test(s)) return 0.95;
  if (/Q5_K_M/.test(s)) return 0.93;
  if (/Q5/.test(s)) return 0.92;
  if (/Q4_K_M|NVFP4/.test(s)) return 0.9;
  if (/Q4/.test(s)) return 0.88;
  if (/Q3/.test(s)) return 0.8;
  if (/Q2/.test(s)) return 0.65;
  return 1;
}

// 清单：默认的 + 数据文件夹的 model-catalog.json（同 id 的整条换掉，hidden: true 去掉）
export function loadCatalog(data, defaultsDir = DEFAULTS) {
  const read = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
  const base = read(path.join(defaultsDir, 'model-catalog.json')) || { models: [], archs: {} };
  const mine = data ? read(path.join(data, 'model-catalog.json')) : null;
  const byId = new Map(base.models.map(m => [m.id, m]));
  for (const m of mine?.models || []) if (m?.id) byId.set(m.id, { ...m, _from: 'data' });
  return { checked: base.checked, models: [...byId.values()].filter(m => !m.hidden), archs: { ...base.archs, ...(mine?.archs || {}) } };
}

const sum = (xs, role) => xs.filter(x => x.role === role).reduce((a, x) => a + (Number(x.bytes) || 0), 0);
const gb = b => (b / GB).toFixed(b >= 10 * GB ? 0 : 1);
// 算图时显卡里要留的（激活值、VAE 解码）：图默认 1 GB，视频默认 3 GB；清单可以写 act（GB）
const actOf = e => (e.act ?? (e.unit === '段' ? 3 : 1)) * GB;

// 判断一个量化版本：hw = { vram, ram, diskFree }（字节，不知道的写 null）；installed = { main: bool, extras: [bool] }（不知道就不传）
// 返回 { status: 'smooth' | 'runs' | 'no' | 'unknown', reasons: [短句], offload: 主模型放内存的比例, need: { vram, total }, download: 还要下的字节 }
export function judge(e, q, hw, installed) {
  const extras = e.extras || [];
  const copies = q.copies || 1;
  // 打包的底模（SDXL 的 checkpoint 自带文本编码器、VAE）：画图部分约占 72%，文本编码器约 25%，ComfyUI 分开放
  const bundled = !!(e.bundled ?? q.bundled);
  // 加载后的大小：一般就是文件大小；FP32 的文件 ComfyUI 按半精度加载，q.loadBytes 写一半（fitCivitaiFile 填）。下载、占硬盘仍按 q.bytes
  const load = q.loadBytes || q.bytes;
  const mainVram = bundled ? load * 0.72 : load;
  const te = sum(extras, 'te') + (bundled ? load * 0.25 : 0), vae = sum(extras, 'vae'), lora = sum(extras, 'lora'), other = sum(extras, 'other');
  const total = load * copies + (te - (bundled ? load * 0.25 : 0)) + vae + lora + other; // 都缓存在内存里时要多少（打包的不重复算）
  const inVram = mainVram + lora + other + actOf(e); // 出图那一刻显卡里要有的
  const files = [q.bytes * copies, ...extras.map(x => Number(x.bytes) || 0)];
  const have = [installed?.main, ...(installed?.extras || [])];
  const download = files.reduce((a, b, i) => a + (have[i] ? 0 : b), 0);
  const out = { status: 'smooth', reasons: [], offload: 0, need: { vram: inVram, total }, download };
  if (hw?.shared && !hw.vram) return { ...out, status: 'no', reasons: ['没有独立显存（核显）'] };
  if (!hw?.vram) return { ...out, status: 'unknown', reasons: ['不知道显存：点「手动填写…」'] };
  const vramU = hw.vram - VRAM_RESERVE, ramU = Math.max(0, (hw.ram || 0) - RAM_RESERVE);
  const no = r => ({ ...out, status: 'no', reasons: [r] });
  if (q.gpu && hw.gpu && !gpuMatches(q.gpu, hw.gpu)) return no(`只有 ${q.gpu} 系显卡能用`);
  if (e.minVramGB && hw.vram < e.minVramGB * GB * 0.97) return no(`显存至少要 ${e.minVramGB} GB`);
  if (actOf(e) > vramU * 0.8) return no(`显存太小：光算${e.unit === '段' ? '视频' : '图'}就要约 ${gb(actOf(e))} GB`);
  if (hw.ram && total > vramU + ramU) return no(`显存和内存都不够（模型一共 ${gb(total)} GB）`);
  const off = Math.max(0, inVram - vramU);
  out.offload = mainVram ? Math.min(1, off / mainVram) : 0;
  if (out.offload > OFFLOAD_MAX) return { ...no(`主模型大半（约 ${gb(off)} GB）要放内存，太慢`), offload: out.offload };
  const slow = [];
  if (out.offload > OFFLOAD_SMOOTH) slow.push(`主模型约 ${gb(off)} GB 放入内存，速度较慢`);
  else if (off > 0) out.reasons.push(`主模型少量放内存`);
  if (te > vramU) slow.push('文本编码器放入内存（更换提示词时较慢）');
  if (hw.ram && total > ramU) slow.push('内存不足以容纳全部文件，每次需从硬盘重新读取');
  if (slow.length) { out.status = 'runs'; out.reasons.unshift(...slow); }
  if (q.loadBytes && q.loadBytes < q.bytes) out.reasons.push('FP32 文件，按半精度加载算');
  if (hw.diskFree != null && download > hw.diskFree) out.reasons.push(`硬盘不够：要 ${gb(download)} GB，剩 ${gb(hw.diskFree)} GB`);
  return out;
}

// 量化写了要哪代显卡（如 NVFP4 要 "RTX 50"）：显卡名里有 RTX 50x0 才算
export const gpuMatches = (want, name) => { const m = /(\d{2})$/.exec(String(want)); return m ? new RegExp(`(^|\\D)${m[1]}\\d0`).test(String(name)) : true; };

const RANK = { smooth: 2, runs: 1, no: 0, unknown: 0 };
// 推荐哪个量化：先看能不能跑（流畅 > 能跑），再看画质减去放内存的拖慢；画质底线以下的只在别的都跑不动时才推荐。返回下标
// 不知道硬件（全是 unknown）返回 -1：不推荐
export function pickQuant(e, fits) {
  if (fits.every(f => f.status === 'unknown')) return -1;
  const score = (q, f) => RANK[f.status] * 10 + quantQuality(q.label) - f.offload;
  const idx = e.quants.map((q, i) => i);
  const ok = idx.filter(i => quantQuality(e.quants[i].label) >= QUALITY_FLOOR && RANK[fits[i].status] > 0);
  // 都跑不动：推荐最小的那个（最接近能跑）
  if (!idx.some(i => RANK[fits[i].status] > 0)) return idx.reduce((a, i) => (e.quants[i].bytes < e.quants[a].bytes ? i : a), 0);
  const pool = ok.length ? ok : idx.filter(i => RANK[fits[i].status] > 0);
  return pool.reduce((best, i) => (best < 0 || score(e.quants[i], fits[i]) > score(e.quants[best], fits[best]) ? i : best), -1);
}

// 估速度（秒 / 张，视频是 秒 / 段）：参数量 × 步数 × 工作量 × 每步时间 ÷ 显卡速度，放内存的越多越慢（每放 10% 慢约 15%），文本编码器在 CPU 上多 15 秒
export function estimate(e, f, gpuName) {
  if (!e.params || f.status === 'no' || f.status === 'unknown') return null;
  let s = e.params * (e.steps || 20) * (e.work || 1) * SEC_PER_B_STEP / gpuSpeed(gpuName);
  s *= 1 + 1.5 * (f.offload || 0);
  if (f.reasons.some(r => r.startsWith('文本编码器'))) s += 15;
  return Math.max(1, Math.round(s));
}

// 出图记录里的实际耗时：drafts/log.jsonl 里出好的单子，按方案 id 算每张的秒数，取最近 20 单的中位数 → { 方案 id: { secs, n } }
export function measuredSpeeds(rows) {
  const by = {};
  for (const r of rows) {
    if (r?.status !== 'done' || !(r.seconds > 0) || !r.model) continue;
    (by[r.model] ||= []).push(r.seconds / Math.max(1, r.kept?.length || r.count || 1));
  }
  const out = {};
  for (const [k, xs] of Object.entries(by)) {
    const last = xs.slice(-20).sort((a, b) => a - b);
    out[k] = { secs: Math.round(last[Math.floor(last.length / 2)]), n: last.length };
  }
  return out;
}
export function readLog(data) {
  try {
    return fs.readFileSync(path.join(data, 'drafts', 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } });
  } catch { return []; }
}

// 一整条：每个量化的判断、推荐哪个、估速度、装没装
// names：本机 ComfyUI models 里扫到的文件名（小写，Set），不知道传 null
export function rateModel(e, hw, { names = null, measured = {} } = {}) {
  const has = f => (names && f ? names.has(String(f).toLowerCase()) : names ? false : null);
  const extrasHave = (e.extras || []).map(x => has(x.file));
  const quants = e.quants.map(q => {
    const installed = has(q.file);
    const fit = judge(e, q, hw, { main: installed, extras: extrasHave });
    return { ...q, quality: quantQuality(q.label), installed, fit };
  });
  const rec = pickQuant(e, quants.map(q => q.fit));
  const real = (e.schemes || []).map(s => measured[s]).filter(Boolean).sort((a, b) => b.n - a.n)[0];
  for (const q of quants) q.secs = real && q.installed ? real.secs : estimate(e, q.fit, hw?.gpu);
  const inst = quants.findIndex(q => q.installed);
  return {
    ...e, quants, rec, extras: (e.extras || []).map((x, i) => ({ ...x, installed: extrasHave[i] })),
    status: quants[Math.max(0, rec)]?.fit.status || 'unknown', installed: inst >= 0 ? quants[inst].label : null,
    missingExtras: inst >= 0 ? extrasHave.filter(x => x === false).length : 0,
    measured: real || null,
  };
}

// ---- Civitai 搜索结果：按底模架构套同一套判断 ----
export function archKey(base) {
  const b = String(base || '').toLowerCase();
  if (/sdxl|pony|illustrious|noobai|animagine/.test(b)) return 'sdxl';
  if (/sd 1\.|sd1/.test(b)) return 'sd15';
  if (/flux/.test(b)) return 'flux';
  if (/qwen/.test(b)) return 'qwen-image';
  if (/z-?image/.test(b)) return 'z-image';
  if (/wan/.test(b)) return 'wan';
  return '';
}
const bitsOf = f => { const s = `${f.fp || ''} ${f.name || ''}`.toLowerCase();
  const q = /q(\d)_/.exec(s); if (q) return Number(q[1]) + 0.5;
  return /fp32/.test(s) ? 32 : /fp8|int8|q8/.test(s) ? 8 : /nf4|fp4/.test(s) ? 4.5 : 16; };
// 一个文件：{ type: Civitai 的模型类型, base: 底模名, file: { bytes, fp, name } } → 判断结果（带 label、arch）或 null（不是模型本体、认不出架构）
export function fitCivitaiFile({ type, base, file }, hw, catalog, opts = {}) {
  const key = archKey(base), a = catalog.archs?.[key];
  if (!a) return null;
  const isLora = /^(LORA|LoCon|DoRA)$/.test(type || '');
  if (isLora) {
    const b = catalog.models.find(m => m.id === a.base);
    if (b) { const r = rateModel(b, hw, opts); const q = r.quants[Math.max(0, r.rec)]; return { ...q.fit, label: q.label, arch: a.name, onBase: b.name, secs: q.secs, unit: b.unit || '张' }; }
  }
  if (type !== 'Checkpoint' && !isLora) return null;
  const bytes = isLora ? a.params * 2e9 : Number(file?.bytes) || 0;
  if (!bytes) return null;
  const e = { id: 'civitai', params: a.params, steps: a.steps, work: a.work, unit: a.unit, bundled: !!a.bundled, extras: a.extras || [], quants: [] };
  const q = { label: String(file?.fp || '').toUpperCase() || (bitsOf(file) === 16 ? 'FP16' : ''), bytes };
  // FP32 底模：ComfyUI 默认按 FP16/BF16 加载，显卡、内存里只占一半；LoRA 上面已经按底模算了
  if (!isLora && bitsOf(file) === 32) { q.loadBytes = bytes / 2; q.label ||= 'FP32'; }
  const fit = judge(e, q, hw, { main: false, extras: (a.extras || []).map(() => !!opts.extrasInstalled) });
  return { ...fit, label: q.label, arch: a.name, onBase: isLora ? a.name : '', unit: a.unit || '张', secs: estimate({ ...e, params: a.bundled ? a.params : Math.min(a.params, bytes * 8 / bitsOf(file) / 1e9) }, fit, hw?.gpu) };
}
// 搜索结果整批标上：每个文件 fit，每个版本 fitBest（最适合这台电脑的文件 id）
export function annotateCivitai(items, hw, catalog) {
  for (const m of items || []) for (const v of m.versions || []) {
    let best = null, bestScore = -1;
    for (const f of v.files || []) {
      f.fit = fitCivitaiFile({ type: m.type, base: v.baseModel, file: f }, hw, catalog);
      if (!f.fit || f.danger || f.pickle) continue;
      const s = RANK[f.fit.status] * 10 + quantQuality(f.fit.label) - f.fit.offload;
      if (s > bestScore) { bestScore = s; best = f.id; }
    }
    v.fitBest = best;
  }
  return items;
}

// ---- 读本机硬件 ----
// 先后：手填的（settings.hardware：{ vramGB, ramGB }）> 从系统读到的（hw-detect.mjs：nvidia-smi、注册表、macOS）> ComfyUI /system_stats 读到的 > 上次存下的。
// 读到就存进本机设置 settings.hardwareLast（来源、时间），以后直接用：一天内不重读，fresh（页面的 ↻）强制重读。
// ComfyUI 开着时顺便问一下核对：和系统读到的不一样时以系统的为准，ComfyUI 说的显存记在 comfyVram（悬停里提一句）。
// 内存一律 os.totalmem()（手填的优先）；硬盘看 ComfyUI 的 models 所在的盘。
// 返回 { hw: { gpu, vram, ram, diskFree, diskPath, from, via, at, shared?, unified?, comfyVram? }, last: 要存回 settings.hardwareLast 的（重读了才有） }
// from：'manual' 手填 | 'system' 刚从系统读 | 'comfyui' 刚从 ComfyUI 读 | 'last' 用存下的 | 'none' 都没有；via：读的办法（nvidia-smi / registry / macos / comfyui）
export const REREAD_MS = 864e5;
export const cleanGpu = s => String(s || '').replace(/^cuda:\d+\s*/i, '').replace(/\s*:\s*\S+$/, '').replace(/^NVIDIA\s+(GeForce\s+)?/i, '').trim();
const knownGpu = x => !!(x && (x.vram || x.shared));
export async function readHardware({ url, diskDir, settings = {}, fresh = false, detect = detectGpu, fetchFn = fetch, totalmem = os.totalmem(), statfs = fs.statfsSync, now = Date.now() } = {}) {
  const last = settings.hardwareLast, manual = settings.hardware;
  const hw = { gpu: '', vram: null, ram: totalmem, from: 'none', via: '', at: null, diskFree: null, diskPath: diskDir || '' };
  let save = null;
  // 手填了显存就不去读（手填多半是「换一张卡会怎样」，显卡名对不上了）
  if (manual?.vramGB > 0) Object.assign(hw, { vram: manual.vramGB * GB, from: 'manual' });
  else {
    // 存下的一天以内：直接用，不跑命令（老版本存的没有 via，算没有记录，重读一次）
    const recent = !!last?.via && now - (last.at || 0) < REREAD_MS;
    if (recent && !fresh) Object.assign(hw, pickHw(last), { from: 'last' });
    else {
      const [sys, comfy] = await Promise.all([detect().catch(() => null), url ? readComfy(url, fetchFn) : null]);
      if (knownGpu(sys)) {
        Object.assign(hw, pickHw({ ...sys, gpu: cleanGpu(sys.gpu) }), { from: 'system', at: now });
        if (comfy?.vram && sys.vram && Math.abs(comfy.vram - sys.vram) > 0.05 * sys.vram) hw.comfyVram = comfy.vram;
      } else if (comfy?.vram) Object.assign(hw, pickHw({ ...comfy, via: 'comfyui' }), { from: 'comfyui', at: now });
      else if (knownGpu(last)) Object.assign(hw, pickHw(last), { from: 'last' });
      if (hw.from === 'system' || hw.from === 'comfyui') save = { ...pickHw(hw), at: now };
    }
  }
  if (manual?.ramGB > 0) hw.ram = manual.ramGB * GB;
  if (diskDir) try { const s = statfs(diskDir); hw.diskFree = Number(s.bavail) * Number(s.bsize); } catch { /* 读不到就不判断硬盘 */ }
  return { hw, last: save };
}
const pickHw = x => ({ gpu: x.gpu || '', vram: x.vram || null, via: x.via || '', at: x.at || null, ...(x.shared ? { shared: true } : {}), ...(x.unified ? { unified: true } : {}) });
// ComfyUI 的 /system_stats：开着才有，等 1.5 秒
async function readComfy(url, fetchFn) {
  try {
    const r = await fetchFn(url + '/system_stats', { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return null;
    const j = await r.json();
    const d = (j.devices || []).find(x => x.type === 'cuda') || j.devices?.[0];
    return d?.vram_total ? { gpu: cleanGpu(d.name), vram: d.vram_total } : null;
  } catch { return null; }
}
