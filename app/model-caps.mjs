// 模型能力：一个模型能传几张参考图、有哪些比例和分辨率、一次出几张、能改哪些参数、能不能挂 LoRA、提示词是哪种写法。
// 以前分散在三处，这里收成一份（设计文档 docs/design/version-model.md 第三节「模型能力：档案声明，界面照着画」）：
//   模型档案：maxRefs、resolutions（「1K」「2K」这样的档位才算）、ratios、promptLimit、promptStyle、family
//   即梦 CLI 报的（app/jimeng-models.mjs）：ratios、resolutions、countMin/Max、maxRefs，比档案写的准，有就用它的
//   本地工作流的映射（*.map.json）：映射里有哪几项就能改哪几项（params）；底模 + LoRA 的通用工作流（映射有 loraAt、方案写了底模）才能挂 LoRA；
//   参考图张数：档案写了 maxRefs 按档案，没写按工作流的读图槽（有 refWorkflow 看它的）
// 这里都是纯函数：档案、工具、工作流、即梦列表从 ctx 进来（draw-jobs.mjs 的 capsContext 给真的，tests/model-caps.test.mjs 给假的）。
// 名字 / 旧写法 → 档案 id 的解析在 app/public/model-ref.js（页面和后台共用那一个文件）。
import fs from 'node:fs';
import vm from 'node:vm';
import { toolByName, kindOf } from './tools.mjs';

const refScript = fs.readFileSync(new URL('./public/model-ref.js', import.meta.url), 'utf8');
const refCtx = {};
vm.runInNewContext(refScript + '\nthis.resolveModelRef = resolveModelRef; this.runHowOf = runHowOf; this.howGroups = howGroups; this.howKey = howKey; this.versionHowOf = versionHowOf; this.modelHowOf = modelHowOf; this.runGroupHow = runGroupHow; this.versionDrawOf = versionDrawOf; this.drawLoraMap = drawLoraMap; this.JIMENG_DEFAULT = MODEL_REF_JIMENG_DEFAULT;', refCtx, { filename: 'model-ref.js' });
export const JIMENG_DEFAULT = refCtx.JIMENG_DEFAULT;

// 本地模型一次出几张（配方页 ComfyUI 框的张数 1～4）
export const LOCAL_COUNT = [1, 4];
// 能改的参数，按这个顺序列。工作流映射的 width + height 合成 size
export const PARAM_KEYS = ['negative', 'seed', 'steps', 'cfg', 'sampler', 'size', 'resolution', 'denoise', 'refWeight', 'refStart'];
// 即梦能在出图框里选的
const JIMENG_PARAMS = ['ratio', 'resolution'];

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const tiers = v => (Array.isArray(v) && v.length && v.every(x => /^\d+(\.\d+)?K$/i.test(String(x))) ? v.map(String) : null);
const ratioList = v => (Array.isArray(v) && v.length && v.every(x => /^\d+:\d+$/.test(String(x))) ? v.map(String) : null);
const drawable = m => !!(m.comfy?.workflow || m.img2img?.workflow);
const isJimengProfile = (m, tools) => !drawable(m) && toolByName(m.tool, tools)?.draw === 'jimeng';

// 名字 / id / jimeng:xxx / { model: 'jimeng', jimengModel } → 档案 id（即梦的模型没建档案时 jimeng:<模型名>；对不上 ''）
export const resolveModelRef = (ref, profiles) => refCtx.resolveModelRef(ref, profiles);
// 出图记录的 run.how（以前的图没有，按 run.comfy、run.model、这一版设置推出来）：model-ref.js 的 runHowOf
export const runHowOf = (run, version, profiles) => structuredClone(refCtx.runHowOf(run, version, profiles)); // 拷一份：vm 里的对象原型不一样
// 平均分按模型 + LoRA 分组（model-ref.js 的 howGroups；页面也用这一份）。后台现在只有测试用
export const howGroups = (runs, version, profiles) => structuredClone(refCtx.howGroups(runs, version, profiles));
export const howKey = h => refCtx.howKey(h);
export const versionHowOf = (version, profiles) => structuredClone(refCtx.versionHowOf(version, profiles));
export const runGroupHow = (run, version, profiles) => structuredClone(refCtx.runGroupHow(run, version, profiles));
export const versionDrawOf = (version, profiles) => structuredClone(refCtx.versionDrawOf(version, profiles));
export const drawLoraMap = (draw, profiles) => structuredClone(refCtx.drawLoraMap(draw, profiles));

// 提示词写法：一样的就能共用主提示词（多图参考的「图1」到 Qwen 这类会由 sheets.mjs 的 toRefSyntax 换成 <image1>）
//   tags-en：英文标签（NoobAI 这类 SDXL）；multi-ref：中文 / 自然语言、点名第几张参考图（即梦、Qwen-Image）；
//   别的（Midjourney 这类）只认自己的：own:<档案 id>
export function promptStyleOf(m, tools = []) {
  if (/danbooru|英文.{0,8}标签|\btags?\b/i.test(String(m.promptStyle || ''))) return 'tags-en';
  if (m.family === '多图参考' || isJimengProfile(m, tools) || /图1|<image1>/i.test(String(m.refSyntax || ''))) return 'multi-ref';
  return 'own:' + m.id;
}

// 本地工作流的读图槽数
const slotsOf = wf => (wf?.mapping?.images || []).length;
export function localParams(wfs) {
  const keys = new Set();
  for (const wf of wfs) for (const k of Object.keys(wf?.mapping || {})) keys.add(k === 'width' || k === 'height' ? 'size' : k);
  return PARAM_KEYS.filter(k => keys.has(k));
}

// 一份模型档案的能力。ctx：{ tools, workflow(id) → 读出来的工作流（readWorkflow 的样子）或 null, jimeng: 即梦 CLI 的模型列表（parseJimengModels）}
// 返回 { id, name, kind, engine, drawable, maxRefs, ratios, resolutions, count, promptLimit, params, loras, promptStyle, jimengModel? }
//   engine：出图命令接的引擎（comfyui / jimeng），只能复制提示词的在线模型是 null；drawable：现在能在 ArtLoom 里直接出图
//   null 的项 = 没限制或不知道（页面照旧）
export function profileCaps(m, ctx = {}) {
  const tools = ctx.tools || [];
  const caps = {
    id: m.id, name: m.name || m.id, kind: kindOf(m, tools), engine: null, drawable: false,
    maxRefs: num(m.maxRefs), ratios: ratioList(m.ratios), resolutions: tiers(m.resolutions), count: null,
    promptLimit: num(m.promptLimit), params: [], loras: false, promptStyle: promptStyleOf(m, tools),
  };
  if (drawable(m)) {
    const wf = id => (id && ctx.workflow ? ctx.workflow(id) : null);
    const main = wf(m.comfy?.workflow) || wf(m.img2img?.workflow), ref = wf(m.comfy?.refWorkflow);
    Object.assign(caps, {
      kind: 'local', engine: 'comfyui', drawable: true, count: [...LOCAL_COUNT],
      maxRefs: caps.maxRefs ?? slotsOf(ref || main),
      params: localParams([main, ref]),
      loras: !!(m.comfy?.checkpoint && main?.mapping?.loraAt),
    });
    // 只有图生图工作流（转换配方的 AI 改图用）：不能文生图
    if (!m.comfy?.workflow) caps.text2img = false;
    // 图生图（转换配方的 AI 改图）能改的参数：按 img2img 工作流的映射（文生图的 params 不一定有强度 denoise）
    const i2i = wf(m.img2img?.workflow);
    if (i2i) caps.img2imgParams = localParams([i2i]);
    return caps;
  }
  if (isJimengProfile(m, tools)) {
    const cli = (ctx.jimeng || []).find(x => jimengProfileId(x, [m], tools) === m.id);
    caps.engine = 'jimeng';
    caps.params = [...JIMENG_PARAMS];
    if (cli) Object.assign(caps, fromCli(cli), { drawable: true });
    return caps;
  }
  caps.engine = toolByName(m.tool, tools)?.draw || null;
  return caps;
}
const fromCli = x => ({
  jimengModel: x.jimengModel, maxRefs: num(x.maxRefs), ratios: ratioList(x.ratios), resolutions: tiers(x.resolutions),
  ...(x.defaultResolution ? { defaultResolution: x.defaultResolution } : {}),
  count: x.countMin ? [x.countMin, x.countMax || x.countMin] : null,
});

// 即梦 CLI 报的一个模型 → 它的档案 id（按 CLI 的模型名、再按显示的名字找即梦的档案）；没建档案的 null
export function jimengProfileId(x, profiles, tools = []) {
  const mine = (profiles || []).filter(m => !m._error && isJimengProfile(m, tools));
  for (const ref of ['jimeng:' + x.jimengModel, x.name]) {
    const id = resolveModelRef(ref, mine);
    if (id && !id.startsWith('jimeng:')) return id;
  }
  return null;
}
// 即梦 CLI 报的一个模型的能力：有档案的用档案的 id、提示词字数上限，规格按 CLI 的；没档案的 id 是 jimeng:<模型名>
export function jimengCaps(x, ctx = {}) {
  const prof = (ctx.profiles || []).find(m => m.id === jimengProfileId(x, ctx.profiles, ctx.tools));
  if (prof) return profileCaps(prof, { ...ctx, jimeng: [x] });
  return { id: 'jimeng:' + x.jimengModel, name: x.name, kind: 'online', engine: 'jimeng', drawable: true, ...fromCli(x),
    promptLimit: null, params: [...JIMENG_PARAMS], loras: false, promptStyle: 'multi-ref' };
}

// 任意写法 → 能力；找不到 null。ctx 还要 profiles（listModels）
export function modelCaps(ref, ctx = {}) {
  const profiles = (ctx.profiles || []).filter(m => !m._error);
  const id = resolveModelRef(ref, profiles);
  if (!id) return null;
  if (id.startsWith('jimeng:')) {
    const x = (ctx.jimeng || []).find(j => j.jimengModel === id.slice(7));
    return x ? jimengCaps(x, ctx) : null;
  }
  const m = profiles.find(x => x.id === id);
  return m ? profileCaps(m, ctx) : null; // 在线接口的 <接口>:<模型> 没有档案，能力由 draw-jobs.mjs 的 apiModels 给
}

// 出图记录的 how（出图当时的模型、LoRA 和强度、改过的参数；格式见 app/public/model-ref.js 的 runHowOf）。
// 页面发来的先整理一遍：model 必须有，loras 只留 { file, strength }（0 = 没挂，不记），params 只留数字和短文字
export function cleanHow(h) {
  if (!h || typeof h !== 'object' || !h.model) return null;
  const out = { model: String(h.model).slice(0, 120) };
  const loras = (Array.isArray(h.loras) ? h.loras : []).filter(l => l && l.file && Number.isFinite(Number(l.strength)) && Number(l.strength) !== 0)
    .map(l => ({ file: String(l.file).slice(0, 120), strength: Number(l.strength) }));
  if (loras.length) out.loras = loras;
  const params = Object.fromEntries(Object.entries(h.params && typeof h.params === 'object' ? h.params : {})
    .filter(([k, v]) => /^[a-zA-Z]{1,20}$/.test(k) && ((typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 4000)))
    .slice(0, 20));
  if (Object.keys(params).length) out.params = params;
  return out;
}
