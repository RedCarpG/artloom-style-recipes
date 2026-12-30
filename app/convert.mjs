// 转换配方：一串固定步骤（做法），每次放进一张原图，出一张结果。
//
// 存法复用普通配方（recipes/<id>/recipe.json），多 kind: "convert"：
//   - 没有 character、look、target；name 是用户起的
//   - sources：{ <键>: { file: "inputs/<键>.png", name, date, from? } }，原图复制进配方、按内容去重（键是 sha1 前 8 位）
//   - versions[].steps：做法，按顺序跑，上一步的输出是下一步的输入
//   - runs[].source：原图的键；runs[].steps：这次每一步的结果；AI 那一步的中间图在 outputs/<版本>/_steps/
//   - runs[].how：AI 那一步实际用的模型、LoRA、参数（和配方页出图记录同一格式）；以前的没有，读的时候按 steps[0] 和这一版推（model-ref.js 的 runHowOf）。
//     页面出图条上这一次改了模型、LoRA、参数的，AI 那一步还记着 override（aiOverride 的结果），不算这一版的做法（不能被沿用）
//
// 步骤类型写在 STEP_TYPES（像 operations.mjs 的 OPERATIONS），以后加新类型只加一项。
// 这里放 server.mjs 和 tools/draw.mjs --convert 共用的东西：理参数、登记原图、跑本机步骤、把结果记进配方。
// AI 改图那一步（要出图模型、即梦要报价）只在 tools/draw.mjs 里跑：ArtLoom 页面上转换带 AI 步骤的配方时，也是在后台跑它。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULTS } from './datadir.mjs';
import { replaceFile } from './replace-file.mjs';
import { parseLoraOverrides } from './schemes.mjs';

const int = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };
const str = v => String(v ?? '').trim();

// AI 改图用的是不是在线模型：即梦（'jimeng'），或在线接口的「<接口>:<模型>」（app/providers.mjs）。别的是本地模型档案的 id，里面没有冒号
export const apiAiModel = model => /^(?!jimeng:)[a-z][\w-]*:./.test(String(model || ''));
export const onlineAiModel = model => model === 'jimeng' || apiAiModel(model);

// local: true = 本机跑、不花钱、几秒；false = 要出图模型（在线的花积分、本地的占显卡）
export const STEP_TYPES = {
  ai: {
    name: 'AI 改图', local: false,
    hint: '拿出图模型改原图：在线模型（原图是图1，风格参考图接在后面），或本机 ComfyUI 图生图（原图 + 强度）',
    // { model: 'jimeng'、'<接口>:<模型>'（在线接口）或带 img2img 工作流的模型档案 id, jimengModel?（即梦）, resolution?（在线模型）, prompt, negative?,
    //   denoise?（ComfyUI 改多少，0.05～1，越大越不像原图；默认 0.55）, loras?（ComfyUI：{ 模型文件 id: 强度 }，和出图方案不一样的 LoRA 强度，0 = 不挂，方案里没有的是加上的；写在版本里）, refs: 'style'（风格卡的参考图，默认）| [数据文件夹里的路径] | [] }
    norm(p) {
      const model = str(p.model);
      if (!model) throw new Error('AI 改图要写用哪个模型（model）');
      const prompt = str(p.prompt);
      if (!prompt) throw new Error('AI 改图要写提示词（prompt）');
      const out = { type: 'ai', model };
      if (model === 'jimeng' && str(p.jimengModel)) out.jimengModel = str(p.jimengModel);
      if (onlineAiModel(model) && str(p.resolution)) out.resolution = str(p.resolution);
      out.prompt = prompt;
      if (str(p.negative)) out.negative = str(p.negative);
      if (!onlineAiModel(model)) {
        const d = p.denoise == null || p.denoise === '' ? 0.55 : Number(p.denoise);
        if (!(d >= 0.05 && d <= 1)) throw new Error('强度（denoise）要写 0.05～1');
        out.denoise = Math.round(d * 100) / 100;
        const l = parseLoraOverrides(p.loras);
        if (Object.keys(l).length) out.loras = l;
      }
      if (p.refs == null || p.refs === 'style') out.refs = 'style';
      else if (Array.isArray(p.refs)) out.refs = p.refs.map(str).filter(Boolean);
      else throw new Error('参考图（refs）写 "style"（用风格卡的）或一组路径');
      return out;
    },
  },
  pixel: {
    name: '转像素', local: true,
    hint: '转成严格像素画：整数格、限定调色板、没有半透明和杂点',
    // { colors: 2～64（默认 16）, cell: 不写 = 自动找格子，写了 = 按原图几像素一格直接缩（2～64），cutBg: 去掉纯色背景 }
    norm(p) {
      const colors = p.colors == null || p.colors === '' ? 16 : int(p.colors, 2, 64);
      if (!colors) throw new Error('颜色数要写成 2～64 的数');
      const out = { type: 'pixel', colors };
      if (p.cell != null && p.cell !== '' && Number(p.cell) !== 0) {
        const cell = Math.round(Number(p.cell));
        if (!(cell >= 2 && cell <= 64)) throw new Error('一格几像素要写 2～64（不写就自动找格子）');
        out.cell = cell;
      }
      if (p.cutBg) out.cutBg = true;
      return out;
    },
  },
  // 下面几步跑 app/imgops.py（Python + Pillow + NumPy，不要 look.py），参数原样传过去
  'cut-bg': {
    name: '去背景', local: true, py: true,
    hint: '从四边起，和边上颜色接近、连成一片的变透明（纯色背景用；四边大多不像背景色时不去，免得在画面里挖洞）',
    // { tol: 色差 5～120（默认 30，RGB 距离；背景有渐变、阴影就调大）,
    //   edge?: 收边 0～4 圈（默认 0 = 不收；透明处旁边几圈里背景色混出来的过渡像素去掉或换成里面的颜色、再去溢色，0 不写进做法）,
    //   holes?: 被人物围住的背景，面积至少几像素才去 0～1000000（默认 0 = 不去，和以前一样；0 不写进做法） }
    norm(p) {
      const tol = p.tol == null || p.tol === '' ? 30 : int(p.tol, 5, 120);
      if (!tol) throw new Error('色差（tol）要写 5～120');
      const edge = p.edge == null || p.edge === '' ? 0 : int(p.edge, 0, 4);
      if (edge == null) throw new Error('收边要写 0～4 圈');
      const holes = p.holes == null || p.holes === '' ? 0 : int(p.holes, 0, 1000000);
      if (holes == null) throw new Error('被围住的背景要写面积（像素，0 = 不去）');
      return { type: 'cut-bg', tol, ...(edge ? { edge } : {}), ...(holes ? { holes } : {}) };
    },
  },
  trim: {
    name: '裁边', local: true, py: true,
    hint: '裁掉四周的空白：透明的，或和边上颜色接近的；裁完四周留几像素',
    // { margin: 裁完四周留几像素 0～512（默认 0）, tol: 认空白的色差 1～120（默认 10，图没有透明时才用） }
    norm(p) {
      const margin = p.margin == null || p.margin === '' ? 0 : int(p.margin, 0, 512);
      const tol = p.tol == null || p.tol === '' ? 10 : int(p.tol, 1, 120);
      if (margin == null || !tol) throw new Error('留边写 0～512，色差写 1～120');
      return { type: 'trim', margin, tol };
    },
  },
  pad: {
    name: '补边', local: true, py: true,
    hint: '四周补边：每边加几像素，或补成某个比例（图放中间）；不写颜色就补透明',
    // { px?: 每边加几像素 0～2048, ratio?: "1:1" 这样的比例, color?: "#rrggbb"（不写 = 透明） }，px、ratio 至少写一个
    norm(p) {
      const out = { type: 'pad' };
      if (p.px != null && p.px !== '' && Number(p.px) !== 0) {
        const px = int(p.px, 1, 2048);
        if (!px) throw new Error('每边加几像素要写 1～2048');
        out.px = px;
      }
      if (str(p.ratio)) {
        const m = str(p.ratio).match(/^(\d{1,3})\s*[:：]\s*(\d{1,3})$/);
        if (!m || !+m[1] || !+m[2]) throw new Error('比例写成 1:1、3:4 这样');
        out.ratio = `${+m[1]}:${+m[2]}`;
      }
      if (!out.px && !out.ratio) throw new Error('补边要写每边加几像素（px）或补成什么比例（ratio）');
      if (str(p.color)) {
        if (!/^#[0-9a-f]{6}$/i.test(str(p.color))) throw new Error('颜色写成 #rrggbb，不写就是透明');
        out.color = str(p.color).toLowerCase();
      }
      return out;
    },
  },
  resize: {
    name: '缩放', local: true, py: true,
    hint: '长边缩放到几像素，或按倍数；像素画选「最近邻」，格子不会糊',
    // { long?: 长边几像素 8～8192 | scale?: 倍数 0.05～16（只写一个）, nearest?: 最近邻（像素画） }
    norm(p) {
      const hasLong = p.long != null && p.long !== '', hasScale = p.scale != null && p.scale !== '';
      if (hasLong === hasScale) throw new Error('缩放写长边几像素（long）或倍数（scale），只写一个');
      const out = { type: 'resize' };
      if (hasLong) {
        const long = int(p.long, 8, 8192);
        if (!long) throw new Error('长边要写 8～8192 像素');
        out.long = long;
      } else {
        const sc = Number(p.scale);
        if (!(sc >= 0.05 && sc <= 16)) throw new Error('倍数要写 0.05～16');
        out.scale = Math.round(sc * 100) / 100;
      }
      if (p.nearest) out.nearest = true;
      return out;
    },
  },
};

// 一版的做法理一遍：认得的类型、参数在范围里；写坏的报清楚。AI 改图最多一步、只能是第一步（报价、接着出都按这个来）
export function normSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) throw new Error('做法至少要有一步');
  const out = steps.map((s, i) => {
    const t = STEP_TYPES[s?.type];
    if (!t) throw new Error(`第 ${i + 1} 步：没有这种步骤（${s?.type ?? '没写 type'}）`);
    try { return t.norm(s); } catch (e) { throw new Error(`第 ${i + 1} 步：${e.message}`); }
  });
  if (out.some((s, i) => s.type === 'ai' && i > 0)) throw new Error('AI 改图只能是第一步');
  return out;
}
export const allLocal = steps => (steps || []).every(s => STEP_TYPES[s.type]?.local);
export const aiStepOf = steps => (steps || [])[0]?.type === 'ai' ? steps[0] : null;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- 页面出图条这一次改的模型、LoRA、参数（只管这一次，做法不改）----
// spec：{ model?: 档案 id | 'jimeng' | 'jimeng:<即梦模型>' | '<接口>:<模型>', jimengModel?, resolution?, loras?: { 模型文件 id: 强度 }（完整的，不是只写改了的）,
//         denoise?, negative?, seed? }，没写的照这一步做法里的（换了模型的话，强度、LoRA、分辨率不跟过去）。
// 返回这一次的完整写法 { model, jimengModel?, resolution?, denoise?, negative?, loras?, seed? }（提示词、参考图不在里面，照做法），
// 和做法里一模一样（也没固定 seed）返回 null。出图命令 --override 收的、AI 那一步记的 override 都是它
const OV_KEYS = ['model', 'jimengModel', 'resolution', 'denoise', 'negative', 'loras'];
const JIMENG_DEFAULT_MODEL = 'seedream_5.5';
const ovPick = x => Object.fromEntries(OV_KEYS.filter(k => x[k] != null).map(k => [k, x[k]]));
const ovKey = x => JSON.stringify({ ...ovPick(x), ...(x.model === 'jimeng' ? { jimengModel: x.jimengModel || JIMENG_DEFAULT_MODEL } : {}), loras: x.loras || {} });
export function aiOverride(ai, spec) {
  if (!ai || !spec || typeof spec !== 'object') return null;
  let model = str(spec.model) || ai.model, jimengModel = str(spec.jimengModel);
  const jm = /^jimeng[:|](.+)$/i.exec(model);
  if (jm) { model = 'jimeng'; jimengModel = jm[1].trim(); }
  const keep = model === ai.model && (model !== 'jimeng' || !jimengModel || jimengModel === (ai.jimengModel || JIMENG_DEFAULT_MODEL));
  if (model === 'jimeng' && !jimengModel && keep) jimengModel = ai.jimengModel || '';
  const has = k => Object.prototype.hasOwnProperty.call(spec, k);
  const eff = STEP_TYPES.ai.norm({ model, jimengModel, prompt: ai.prompt, refs: ai.refs,
    resolution: has('resolution') ? spec.resolution : keep ? ai.resolution : undefined,
    negative: has('negative') ? spec.negative : ai.negative,
    denoise: has('denoise') && spec.denoise !== '' && spec.denoise != null ? spec.denoise : model === ai.model ? ai.denoise : undefined,
    loras: has('loras') ? spec.loras : model === ai.model ? ai.loras : undefined });
  let seed = null;
  if (spec.seed != null && spec.seed !== '') {
    seed = Math.round(Number(spec.seed));
    if (!(seed >= 0 && seed < 2 ** 32)) throw new Error('seed 要写 0 以上的整数');
  }
  if (ovKey(eff) === ovKey(STEP_TYPES.ai.norm(ai)) && seed == null) return null;
  return { ...ovPick(eff), ...(seed != null ? { seed } : {}) };
}
// 这一次实际用的 AI 那一步：做法里的，换上 override 的几项
export function effectiveAi(ai, ov) {
  if (!ai || !ov) return ai;
  const { seed, ...rest } = ov;
  return STEP_TYPES.ai.norm({ ...rest, prompt: ai.prompt, refs: ai.refs });
}

// 新建时的模板：app/defaults/converts/<id>.json，{ name, summary, hint, steps }
export function listTemplates() {
  const dir = path.join(DEFAULTS, 'converts');
  if (!fs.existsSync(dir)) return [];
  // 只有本机步骤（不花钱）的排前面，新建时默认选它
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => {
    const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    return { id: path.basename(f, '.json'), ...t };
  }).sort((a, b) => (allLocal(a.steps) ? 0 : 1) - (allLocal(b.steps) ? 0 : 1));
}

// 模板 + 风格卡的像素画要求 → 第一版的做法。像素步骤的颜色数、去不去背景按风格卡填（之后就写死在版本里，不再现读风格卡）
export function stepsFromTemplate(tpl, pixelSpec) {
  return normSteps(tpl.steps.map(s => s.type === 'pixel' && pixelSpec
    ? { ...s, colors: pixelSpec.colors ?? s.colors, ...(pixelSpec.cutBg ? { cutBg: true } : {}) } : s));
}

// 原图的键：内容的 sha1 前 8 位。hashOf(键) 给出已有那张原图的 sha1（没有这个键给 null）：
// 是同一张图就还用这个键（去重），是别的图（极少见）就加长
export function sourceKey(buf, hashOf = () => null) {
  const h = crypto.createHash('sha1').update(buf).digest('hex');
  for (let n = 8; n < 40; n += 4) { const k = h.slice(0, n), had = hashOf(k); if (had == null || had === h) return k; }
  return h;
}
export const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');

// 下一版的 id：v + 最大的数字 + 1
export const nextVersionId = r => 'v' + (1 + (r.versions || []).reduce((m, v) => Math.max(m, Number(String(v.id).replace(/\D/g, '')) || 0), 0));
const nextRunId = r => 'r' + (1 + (r.runs || []).reduce((m, x) => Math.max(m, Number(String(x.id).replace(/\D/g, '')) || 0), 0));
// 日期按这台电脑的时区写（以前按 UTC：欧洲、国内过了半夜出的图会记成前一天）
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const today = () => localDay();

// ---------- 读写文件（server.mjs 和 draw.mjs 共用） ----------
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
export function writeJsonAtomic(p, obj) {
  const tmp = `${p}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { flush: true });
  replaceFile(tmp, p);
}
const inside = (base, rel) => { const p = path.resolve(base, rel); return p === base || p.startsWith(base + path.sep) ? p : null; };
// 改一个配方的 recipe.json 时排队：出图命令可能同时跑好几个（别的项目一次转一批图），各自「读 → 加一条 → 写回」会把别人刚加的盖掉。
// 锁是系统临时文件夹里的一个文件（不放数据文件夹，免得进 git）；fn 要是同步的、很快。锁超过 10 秒没人放（进程被杀）就当作废
export function withRecipeLock(p, fn) {
  const lock = path.join(os.tmpdir(), `artloom-${crypto.createHash('sha1').update(path.resolve(p)).digest('hex').slice(0, 16)}.lock`);
  const until = Date.now() + 15000, nap = new Int32Array(new SharedArrayBuffer(4));
  let mine = false;
  while (!mine && Date.now() < until) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); mine = true; }
    catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EPERM' && e.code !== 'EBUSY') break; // 临时文件夹写不了：不排队，照旧直接写
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.rmSync(lock, { force: true }); } catch { /* 刚好放开了 */ }
      Atomics.wait(nap, 0, 0, 15);
    }
  }
  try { return fn(); } finally { if (mine) try { fs.rmSync(lock, { force: true }); } catch { /* 10 秒后自己作废 */ } }
}
export function recipeFile(DATA, id) {
  const p = inside(path.join(DATA, 'recipes'), path.join(String(id), 'recipe.json'));
  if (!p || !fs.existsSync(p)) throw Object.assign(new Error('找不到这个配方：' + id), { code: 404 });
  return p;
}
export function readConvert(DATA, id) {
  const p = recipeFile(DATA, id), r = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (r.kind !== 'convert') throw new Error('这不是转换配方：' + id);
  r.sources ||= {}; r.runs ||= []; r.versions ||= [];
  return { p, r, dir: path.dirname(p) };
}
// 登记原图：复制进 inputs/<键><扩展名>，按内容去重（同一张图放第二次还是那个键，新旧版本才能对着比）。改 r，不写 recipe.json
export function addSourceTo(dir, r, buf, name, from = null) {
  let ext = path.extname(name).toLowerCase();
  if (!IMAGE_EXT.has(ext)) throw new Error('只能用 png、jpg、webp、gif 图片');
  if (ext === '.jpeg') ext = '.jpg';
  if (!buf.length) throw new Error('图是空的');
  const hashOf = k => { const s = r.sources[k]; if (!s) return null; const f = inside(dir, s.file || ''); try { return sha1(fs.readFileSync(f)); } catch { return 'missing:' + k; } };
  const key = sourceKey(buf, hashOf);
  if (r.sources[key]) return { key, existed: true, source: r.sources[key] };
  const rel = `inputs/${key}${ext}`;
  fs.mkdirSync(path.join(dir, 'inputs'), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), buf);
  r.sources[key] = { file: rel, name: path.basename(name).slice(0, 120), date: today(), ...(from ? { from } : {}) };
  return { key, existed: false, source: r.sources[key] };
}

// 图片宽高（只读文件头）：png、gif、webp、jpg；认不出返回 null
export function imageSize(p) {
  let fd;
  try {
    fd = fs.openSync(p, 'r');
    const size = fs.fstatSync(fd).size;
    const read = (pos, n) => { const b = Buffer.alloc(n); return b.subarray(0, fs.readSync(fd, b, 0, n, pos)); };
    const h = read(0, 32);
    if (h.length >= 24 && h.readUInt32BE(0) === 0x89504e47) return [h.readUInt32BE(16), h.readUInt32BE(20)];
    if (h.length >= 10 && h.toString('latin1', 0, 3) === 'GIF') return [h.readUInt16LE(6), h.readUInt16LE(8)];
    if (h.length >= 30 && h.toString('latin1', 0, 4) === 'RIFF' && h.toString('latin1', 8, 12) === 'WEBP') {
      const kind = h.toString('latin1', 12, 16);
      if (kind === 'VP8X') return [1 + h.readUIntLE(24, 3), 1 + h.readUIntLE(27, 3)];
      if (kind === 'VP8L') { const b = h.readUInt32LE(21); return [1 + (b & 0x3fff), 1 + ((b >> 14) & 0x3fff)]; }
      if (kind === 'VP8 ') return [h.readUInt16LE(26) & 0x3fff, h.readUInt16LE(28) & 0x3fff];
    }
    if (h.length >= 4 && h[0] === 0xff && h[1] === 0xd8) {
      for (let pos = 2; pos < size;) {
        const m = read(pos, 9);
        if (m.length < 4 || m[0] !== 0xff) break;
        if (m[1] === 0xff) { pos++; continue; }
        if (m[1] >= 0xc0 && m[1] <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m[1])) return m.length >= 9 ? [m.readUInt16BE(7), m.readUInt16BE(5)] : null;
        pos += 2 + m.readUInt16BE(2);
      }
    }
  } catch { /* 读不了 */ } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* 已经关了 */ } }
  return null;
}
// 原图的宽高 → 最接近的常用比例（即梦要写比例）。ratios：这个模型有的比例，没给就用常用的几种
const RATIOS = ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '21:9'];
export function nearRatio([w, h], ratios = RATIOS) {
  const lg = r => { const [a, b] = r.split(':').map(Number); return Math.log(a / b); };
  return ratios.reduce((best, r) => Math.abs(Math.log(w / h) - lg(r)) < Math.abs(Math.log(w / h) - lg(best)) ? r : best);
}

// AI 步骤用哪几张参考图：这次另选的（override）> 步骤里写的路径 > 风格卡的参考图（refs: "style"）。都是数据文件夹里的相对路径
export function aiRefs(DATA, r, step, override = null) {
  let rels = Array.isArray(override) && override.length ? override : null;
  if (!rels && Array.isArray(step.refs)) rels = step.refs;
  if (!rels && step.refs === 'style' && r.style) {
    try { rels = (JSON.parse(fs.readFileSync(path.join(DATA, 'styles', r.style, 'style.json'), 'utf8')).refs || []).map(x => `styles/${r.style}/${x.file}`); } catch { rels = []; }
  }
  return (rels || []).map(rel => {
    const abs = inside(DATA, rel);
    if (!abs || !fs.existsSync(abs)) throw new Error('找不到参考图：' + rel);
    return { rel, abs };
  });
}

// 沿用哪条出图的 AI 结果：同一张原图、AI 那一步的做法一模一样、中间图还在（新版本只改了本机步骤时用，不花钱）
export function reusableRun(r, dir, key, step) {
  const ai = step && JSON.stringify(step);
  if (!ai) return null;
  return (r.runs || []).slice().reverse().find(x => {
    if (x.source !== key || x.refs) return false; // 那次换过参考图的不算同一个做法
    const v = (r.versions || []).find(y => y.id === x.version);
    const s = (x.steps || [])[0];
    if (s?.override) return false; // 那次在出图条上临时改过模型、LoRA 或参数，也不算
    return v && aiStepOf(v.steps) && same(normSteps(v.steps)[0], JSON.parse(ai)) && s?.type === 'ai' && s.file && fs.existsSync(path.join(dir, s.file));
  }) || null;
}

// ---------- 本机步骤 ----------
// 跑 Python 脚本，stdout 最后是一行 JSON。PYTHONIOENCODING：Windows 上 Python 的报错默认按系统代码页（GBK）写，不设的话到页面上是乱码
// 出错时 message 是 stderr 最后几行；超时被杀的带 timeout（毫秒），找不到 Python 的带 enoent（stepError 按这两个说人话）
export function runPython(script, args, { python = process.env.RECIPE_PYTHON || 'python', timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => execFile(python, [script, ...args], { windowsHide: true, timeout, maxBuffer: 4 << 20, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, out, errOut) => {
    if (err) {
      if (err.code === 'ENOENT') return reject(Object.assign(new Error('找不到 Python：' + python), { enoent: true }));
      if (err.killed) return reject(Object.assign(new Error(`超时了（${durText(timeout)}）`), { timeout }));
      const tail = String(errOut || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(-3).join(' / ');
      return reject(new Error((tail || `Python 退出了（退出码 ${err.code ?? '?'}），未返回原因`).slice(-300)));
    }
    try { resolve(JSON.parse(out)); } catch { reject(new Error('脚本的输出读不懂')); }
  }));
}
const durText = ms => ms >= 60000 && ms % 60000 === 0 ? `${ms / 60000} 分钟` : `${Math.round(ms / 1000)} 秒`;
// 本机步骤出错 → 给人看的话（不带「Command failed: python …」那一长串命令行）。
// name：步骤名，src：这一步的输入图（超时了报它多大），hint：超时了怎么办
export function stepError(name, e, src, hint = '') {
  if (e.enoent) return new Error(`找不到 Python（${name}要用 Python + Pillow + NumPy，和打分一样）`);
  if (e.timeout) {
    const size = src && imageSize(src);
    return new Error(`${name}超时了（${durText(e.timeout)}）${size ? `：图太大（${size[0]}×${size[1]}）` : ''}，转换未完成。${hint}`.replace(/。$/, ''));
  }
  return new Error(`${name}失败：${e.message}`);
}
const PIXEL_TIMEOUT_HINT = '做法改成「按原图 N 像素一格」（不自动找格子），或在转像素前加一步「缩放」把图缩小';
const SHRINK_HINT = '在这一步前加一步「缩放」把图缩小再试';
const PIXEL_PY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pixel.py');
const IMGOPS_PY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'imgops.py');
// 去背景、裁边、补边、缩放（STEP_TYPES 里 py: true 的）：参数去掉 type 原样传给 imgops.py，返回 { size, ... } 记进出图记录
export async function imgStep(src, out, s, { python } = {}) {
  const { type, ...params } = s;
  if (params.ratio) params.ratio = params.ratio.split(':').map(Number);
  try { return await runPython(IMGOPS_PY, [type, src, out, JSON.stringify(params)], { python }); }
  catch (e) { throw stepError(STEP_TYPES[type].name, e, src, type === 'resize' ? '' : SHRINK_HINT); }
}
// 转像素一步：src 转好写到 out，返回记进出图记录的 pixel：{ size, scale, colors, uncertain?, cell?, nogrid?, bg? }
// lookPy：findLookPy() 的结果（{ path } 或 { path: null }），missing：找不到时的说明；cutTol：去背景的色差
export async function pixelStep(src, out, s, { lookPy, missing, cutTol, python }) {
  if (!lookPy?.path) throw new Error(missing || '找不到像素画转换器 look.py');
  let res;
  try { res = await runPython(PIXEL_PY, [lookPy.path, src, out, '--colors', String(s.colors), ...(s.cell ? ['--cell', String(s.cell)] : []), ...(s.cutBg ? ['--cut-bg', String(cutTol)] : [])], { python }); }
  catch (e) { throw stepError('转像素', e, src, s.cell ? SHRINK_HINT : PIXEL_TIMEOUT_HINT); }
  return { size: res.native, scale: res.scale, colors: res.colors, ...(res.uncertain ? { uncertain: true } : {}),
    ...(res.fixed ? { cell: res.cell } : {}), ...(res.nogrid ? { nogrid: true } : {}), ...(res.bg ? { bg: res.bg } : {}) };
}
// 从 input 起按顺序跑本机步骤（steps 里只有本机的），中间文件放 tmpDir。
// 返回 { file（最后一步的输出，没有步骤就是 input）, done: [每一步的记录], tmps: [要删的临时文件], error?: { step: 第几步（从 0 数）, message } }
export async function runLocalSteps(steps, input, tmpDir, opts) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const tag = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const done = [], tmps = [];
  let cur = input;
  for (const [i, s] of steps.entries()) {
    const out = path.join(tmpDir, `convert-${tag}-${i}.png`);
    tmps.push(out);
    try {
      if (s.type === 'pixel') done.push({ type: 'pixel', pixel: await pixelStep(cur, out, s, opts) });
      else if (STEP_TYPES[s.type]?.py) done.push({ type: s.type, image: await imgStep(cur, out, s, opts) });
      else throw new Error('本机无法执行此步骤：' + s.type);
    } catch (e) { return { file: cur, done, tmps, error: { step: i, message: e.message } }; }
    cur = out;
  }
  return { file: cur, done, tmps };
}

// 把这次转换记进配方：最后的图放 outputs/<版本>/<原图键>-N.png，AI 那一步的中间图（ai，有后面的步骤时）放 outputs/<版本>/_steps/<原图键>-N-ai.png。
// 本机步骤出错（failed）：没有最后的图，记录指向中间图，带 failed，之后能只重跑本机步骤（重试）。
// 重新读一次配方再写（转的这段时间里可能打过分）；挪文件和写 JSON 挨着做，读库不会把它当成手放进来的新图
// how：这张图是怎么出的（模型、LoRA、参数，格式同配方页的 run.how，model-ref.js 的 runHowOf）；只有本机步骤的没有
export function saveConvertRun(DATA, id, rec) { return withRecipeLock(recipeFile(DATA, id), () => saveRunLocked(DATA, id, rec)); }
function saveRunLocked(DATA, id, { version, key, final, ai, aiRecord, localDone = [], failed, refs, reused, how }) {
  const { p, r, dir } = readConvert(DATA, id);
  if (!r.versions.some(x => x.id === version)) throw new Error('这一版不见了：' + version);
  const folder = `outputs/${version.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')}`;
  fs.mkdirSync(path.join(dir, folder, ai && !reused ? '_steps' : ''), { recursive: true });
  let n = 1;
  while (fs.existsSync(path.join(dir, folder, `${key}-${n}.png`)) || fs.existsSync(path.join(dir, folder, '_steps', `${key}-${n}-ai.png`))) n++;
  const steps = [];
  let file = null;
  const put = (src, rel) => { fs.copyFileSync(src, path.join(dir, rel)); return rel; };
  if (ai) {
    const last = !failed && !localDone.length && final === ai; // AI 是最后一步：结果就是它，不另存中间图
    const rel = last ? `${folder}/${key}-${n}.png` : `${folder}/_steps/${key}-${n}-ai.png`;
    if (!reused) put(ai, rel);
    steps.push({ ...aiRecord, file: reused ? aiRecord.file : rel });
    if (last) file = rel;
  }
  steps.push(...localDone);
  if (!file && !failed) file = put(final, `${folder}/${key}-${n}.png`);
  if (!file) file = steps[0]?.file; // 本机步骤出错：先指着中间图
  if (!file) throw new Error('没有结果可记');
  const run = { id: nextRunId(r), version, date: today(), source: key, file, steps, score: null, notes: '',
    ...(how ? { how } : {}), ...(refs ? { refs } : {}), ...(reused ? { reused } : {}), ...(failed ? { failed } : {}) };
  r.runs = r.runs.filter(x => x.file !== file); // 读库抢先把这张记成了没有原图的出图：换成这一条
  r.runs.push(run);
  writeJsonAtomic(p, r);
  return run;
}

// 点掉背景：在一张转换结果上点了几处（被人物围住、按面积分不出来的背景），从点到的地方起把连成一片的近似色变透明，另记成新的一张。
// points: [{ x, y（图上的像素）, tol: 色差 1～120 }]，按点的先后做；原来那张不动。收边跟那一版「去背景」的做法一样。
// 新记录：steps 接一步 { type: 'cut-at', points, image }，带 from、op（和修手、修脸一样算后续，不进平均分）
export async function cutAtRun(DATA, id, runId, { points } = {}, tmpDir, { python } = {}) {
  const { r, dir } = readConvert(DATA, id);
  const x = (r.runs || []).find(z => z.id === runId);
  if (!x) throw Object.assign(new Error('找不到这条出图记录'), { code: 404 });
  if (x.failed) throw new Error('此图未转换完成，请先重试');
  if (!Array.isArray(points) || !points.length) throw new Error('未选取要去除的区域');
  if (points.length > 200) throw new Error('点得太多了（最多 200 处）');
  const pts = points.map(q => ({ x: int(q?.x, 0, 100000), y: int(q?.y, 0, 100000), tol: int(q?.tol, 1, 120) }));
  if (pts.some(q => q.x == null || q.y == null || !q.tol)) throw new Error('点的位置或色差不对');
  const src = inside(dir, x.file);
  if (!src || !fs.existsSync(src)) throw new Error('这张图的文件找不到了');
  const edge = (r.versions.find(v => v.id === x.version)?.steps || []).find(s => s.type === 'cut-bg')?.edge;
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmp = path.join(tmpDir, `cut-at-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}.png`);
  try {
    let image;
    try { image = await runPython(IMGOPS_PY, ['cut-at', src, tmp, JSON.stringify({ points: pts, ...(edge ? { edge } : {}) })], { python }); }
    catch (e) { throw stepError('去背景', e, src); }
    if (!image.removed) throw new Error('所选区域已透明，无需去除');
    return withRecipeLock(recipeFile(DATA, id), () => {
      const { p, r } = readConvert(DATA, id); // 转的这段时间里可能打过分，重新读
      if (!r.runs.some(z => z.id === runId)) throw new Error('这条出图记录不见了');
      const base = x.file.replace(/\.[^./]+$/, '').replace(/-cut\d*$/, '');
      let rel = `${base}-cut.png`;
      for (let k = 2; fs.existsSync(path.join(dir, rel)); k++) rel = `${base}-cut${k}.png`;
      fs.copyFileSync(tmp, path.join(dir, rel));
      const run = { id: nextRunId(r), version: x.version, date: today(), ...(x.source ? { source: x.source } : {}), file: rel, from: x.id, op: 'cut-at',
        steps: [...(x.steps || []), { type: 'cut-at', points: pts, image }], score: null, notes: '', ...(x.how ? { how: x.how } : {}), ...(x.refs ? { refs: x.refs } : {}) };
      r.runs = r.runs.filter(z => z.file !== rel); // 读库抢先记成手放进来的：换成这一条
      r.runs.push(run);
      writeJsonAtomic(p, r);
      return run;
    });
  } finally { fs.rmSync(tmp, { force: true }); }
}

// 重试：AI 那一步出好了、后面的本机步骤出错的那条，只用中间图重跑本机步骤（不再花钱、不占显卡）。成功了改成正常的结果
export async function retryConvertRun(DATA, id, runId, tmpDir, opts) {
  let { r } = readConvert(DATA, id);
  const x = r.runs.find(z => z.id === runId);
  if (!x) throw Object.assign(new Error('找不到这条出图记录'), { code: 404 });
  if (!x.failed) throw new Error('此记录没有错误，无需重试');
  const v = r.versions.find(z => z.id === x.version);
  if (!v) throw new Error('这一版不见了');
  const ai = (x.steps || [])[0];
  const { dir } = readConvert(DATA, id);
  const mid = ai?.file && inside(dir, ai.file);
  if (!mid || !fs.existsSync(mid)) throw new Error('AI 那一步的中间图找不到了');
  const local = normSteps(v.steps).filter(s => STEP_TYPES[s.type].local);
  const res = await runLocalSteps(local, mid, tmpDir, opts);
  try {
    if (res.error) throw new Error(res.error.message);
    return withRecipeLock(recipeFile(DATA, id), () => {
      ({ r } = readConvert(DATA, id));
      const y = r.runs.find(z => z.id === runId);
      if (!y) throw new Error('这条出图记录不见了');
      const n = (/-(\d+)-ai\.png$/.exec(ai.file) || [])[1] || '1';
      let rel = ai.file.replace(/\/_steps\/[^/]+$/, `/${y.source}-${n}.png`);
      for (let k = 2; fs.existsSync(path.join(dir, rel)); k++) rel = ai.file.replace(/\/_steps\/[^/]+$/, `/${y.source}-${n}-${k}.png`);
      fs.copyFileSync(res.file, path.join(dir, rel));
      y.file = rel; y.steps = [ai, ...res.done]; delete y.failed;
      writeJsonAtomic(recipeFile(DATA, id), r);
      return y;
    });
  } finally { for (const t of res.tmps) fs.rmSync(t, { force: true }); }
}
