// 配方页「用 ComfyUI 出图」框里出图前临时改的参数：正向、负向提示词、seed、步数、CFG、参考图强度、参考图起始。
// 只管这一批（方案、配方都不改），这一批实际用的值都记进出图记录的 gen；提示词改过的那一批可以另存成新的一版（server.mjs 的 comfy-save）。

// 工作流里某一项原来写的值（映射指着的节点输入；连线是数组，不算）
export function wfValue(wf, field) {
  const t = wf?.mapping?.[field];
  const x = t && wf.graph?.[t[0]]?.inputs?.[t[1]];
  return x == null || Array.isArray(x) ? undefined : x;
}
const num = v => { const n = parseFloat(String(v ?? '').replace(/[^\d.\-].*$/, '')); return Number.isFinite(n) ? n : undefined; };

// 这一版的值（设置里写的优先，没写照工作流）：出图框预填这些，改了的才算覆盖
// rd = renderFor 的结果（prompt、negative、settings），withRef = 这一批用接参考图的工作流
export function comfyDefaults(rd, wf, withRef) {
  const s = rd.settings || {};
  const steps = num(s['步数']) ?? num(wfValue(wf, 'steps'));
  const cfg = num(s['CFG'] ?? s['cfg']) ?? num(wfValue(wf, 'cfg'));
  const out = { prompt: rd.prompt || '', negative: rd.negative ?? String(wfValue(wf, 'negative') ?? ''), steps: steps != null ? Math.round(steps) : undefined, cfg };
  if (withRef) {
    out.refWeight = num(s['参考图强度']) ?? num(wfValue(wf, 'refWeight'));
    out.refStart = num(s['参考图起始']) ?? num(wfValue(wf, 'refStart'));
  }
  return out;
}

// 设置里写的步数、CFG……→ buildGraph 的参数（没写的是 undefined，照工作流；配方页出图和出图命令 --recipe 都用）
export const genSettings = s => ({ steps: s?.['步数'], cfg: s?.['CFG'] ?? s?.['cfg'], sampler: s?.['采样器'], refWeight: s?.['参考图强度'], refStart: s?.['参考图起始'] });

export const SEED_MAX = Number.MAX_SAFE_INTEGER;
const RANGES = { steps: [1, 150, '步数', true], cfg: [0, 30, 'CFG'], refWeight: [0, 2, '参考图强度'], refStart: [0, 1, '参考图起始'] };
export const FIELD_NAMES = { prompt: '正向提示词', negative: '负向提示词', seed: 'seed', steps: '步数', cfg: 'CFG', refWeight: '参考图强度', refStart: '参考图起始' };

// 请求里的覆盖值 → { prompt?, negative?, seed?, steps?, cfg?, refWeight?, refStart? }，写错了、超范围直接报错。
// 没写（undefined、null）的不算覆盖；负向可以改成空的。参考图两项只在这一批接参考图时能改
export function parseOverrides(b, { withRef } = {}) {
  const o = {};
  if (b.prompt != null) {
    if (typeof b.prompt !== 'string' || !b.prompt.trim()) throw new Error('正向提示词是空的');
    o.prompt = b.prompt;
  }
  if (b.negative != null) {
    if (typeof b.negative !== 'string') throw new Error('负向提示词要是文字');
    o.negative = b.negative;
  }
  if (b.seed != null && b.seed !== '') {
    const n = Number(b.seed);
    if (!Number.isInteger(n) || n < 0 || n > SEED_MAX) throw new Error('seed 要是 0 以上的整数');
    o.seed = n;
  }
  for (const [k, [lo, hi, name, int]] of Object.entries(RANGES)) {
    if (b[k] == null || b[k] === '') continue;
    if (!withRef && (k === 'refWeight' || k === 'refStart')) throw new Error(`这一批不接参考图，${name}用不上`);
    const n = Number(b[k]);
    if (!Number.isFinite(n) || (int && !Number.isInteger(n)) || n < lo || n > hi) throw new Error(`${name}要在 ${lo}～${hi} 之间${int ? '的整数' : ''}`);
    o[k] = n;
  }
  return o;
}

// 和这一版不一样的几项（名字），出图记录里记着，页面上标出来
export function editedFields(o, defaults) {
  const same = (a, b) => typeof a === 'string' ? a.trim() === String(b ?? '').trim() : Number(a) === Number(b);
  return Object.keys(o).filter(k => k !== 'seed' && !same(o[k], defaults[k]));
}

// 第 i 张的 seed：固定的那个往上加 1，没固定就随机
export const seedFor = (seed, i) => seed != null ? (seed + i) % (SEED_MAX + 1) : Math.floor(Math.random() * 2 ** 48);

// 提示词改了哪些词：按逗号（中英文）、换行拆成词组比
const tags = t => String(t || '').split(/[,，\n]/).map(x => x.trim()).filter(Boolean);
export function tagDiff(before, after) {
  const a = tags(before), b = tags(after);
  return { added: b.filter(x => !a.includes(x)), removed: a.filter(x => !b.includes(x)) };
}
// 存新版时 changes 里那一条：「正向加了 a, b；去掉 c。负向加了 d」
export function promptChangeText(from, to) {
  const part = (name, x, y) => {
    if (String(x || '').trim() === String(y || '').trim()) return '';
    const d = tagDiff(x, y);
    const bits = [d.added.length && `加了 ${d.added.join(', ')}`, d.removed.length && `去掉 ${d.removed.join(', ')}`].filter(Boolean);
    return `${name}${bits.length ? bits.join('；') : '改了顺序或写法'}`;
  };
  return [part('正向', from.prompt, to.prompt), part('负向', from.negative, to.negative)].filter(Boolean).join('。');
}

// ---- 出图记录和这一版对不上的参数（平均分不算，页面上标出来）----
// 比的是出图记录的 gen（ArtLoom 出图时记的，或拖进来的图里读出来的）和这一版给这个模型的那份提示词、设置。seed 不比（本来就该不一样）。
// LoRA 不比：模型 + LoRA 和强度是平均分分组的依据（app/public/model-ref.js 的 howGroups），加了、改了 LoRA 的图算进它自己那组，
// 不算「和这一版不一样」；在模型页改了方案的 LoRA 强度，以前的图也不会一下子都掉出平均分。
// 只比两边都有的：这一版没写负向、步数这些就不比；分支（variant）出的图正向本来就不一样，不比正向。
// 返回 [{ field, run, version }]，没有就是空的
const normText = t => String(t ?? '').replace(/<lora:[^>]*>/gi, '').replace(/\s+/g, ' ').replace(/[\s,，]+$/, '').trim();
const numDiff = (a, b) => { const x = num(a), y = num(b); return x != null && y != null && Math.abs(x - y) > 1e-6; };
export function renderOf(v, model) {
  const norm = t => String(t || '').toLowerCase().replace(/\s+/g, '');
  if (!model || norm(v.settings?.['模型']) === norm(model)) return { prompt: v.prompt || '', negative: v.negative, settings: v.settings || {} };
  const x = (v.renders || []).find(y => norm(y.model) === norm(model));
  return x ? { prompt: x.prompt || '', negative: x.negative, settings: x.settings || {} } : null;
}
export function runMismatch(x, v) {
  const out = [];
  if (!v || x.from) return out;
  const rd = renderOf(v, x.model || v.settings?.['模型']);
  if (!rd) return out;
  const g = x.gen || {}, s = rd.settings;
  if (g.positive != null && !x.variant && rd.prompt && normText(g.positive) !== normText(rd.prompt)) out.push({ field: '正向提示词', run: g.positive, version: rd.prompt });
  if (g.negative != null && rd.negative && normText(g.negative) !== normText(rd.negative)) out.push({ field: '负向提示词', run: g.negative, version: rd.negative });
  for (const [k, name, sv] of [['steps', '步数', s['步数']], ['cfg', 'CFG', s['CFG'] ?? s['cfg']], ['refWeight', '参考图强度', s['参考图强度']], ['refStart', '参考图起始', s['参考图起始']]])
    if (g[k] != null && sv != null && sv !== '' && numDiff(g[k], sv)) out.push({ field: name, run: g[k], version: num(sv) });
  return out;
}

// 设置里的「尺寸」（如 880×1184、880 x 1184）→ { width, height }；写不出数就是 null，出图用工作流的默认尺寸
export const settingSize = text => {
  const m = String(text ?? '').match(/(\d{3,4})\s*[×xX*]\s*(\d{3,4})/);
  return m ? { width: +m[1], height: +m[2] } : null;
};
