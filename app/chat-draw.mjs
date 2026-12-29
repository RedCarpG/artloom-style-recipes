// 「问 AI」出图提议（设计文档 docs/design/chat-first.md 第三节第 1 块）：AI 不出图，只写一份提议文件，
// 说完后后台读、校验、补上估时和跑不跑得动，发给页面画成卡片；出图只能由用户在卡片上点一次发起。
//   AI 写：数据文件夹的 .chat/draw-plan.json（一份对象，或 { plans: [...] } 最多 3 份）
//   后台写：.chat/draw-options.json（每句话之前现写，内容变了才重写）：这台电脑能用的模型、跑不跑得动、每张几秒，
//           当前页面相关配方每版的默认出法和各组均分，给 AI 挑
// 这里都是纯函数：模型列表、配方、LoRA、估时都从 env 进来（routes-ai.mjs 的 drawPlanEnv 给真的，测试给假的）。
//   env = { models: GET /api/draw/models 那份（带 caps、profile）, profiles: 模型档案（本地的带 _loras）,
//           readRecipe(id) → recipe | null, recipes(): 全部配方, loraIds(档案 id) → Set（方案挂的 + 装好的同一系）,
//           loraName(id) → 短名字, fitOf(档案 id) → { fit: '流畅'|'能跑'|'跑不动'|null, secs: 每张秒数|null },
//           comfyUp: ComfyUI 开着没有（不知道 null）, refExists(数据文件夹里的路径) → bool }
import fs from 'node:fs';
import path from 'node:path';
import { resolveModelRef, versionHowOf, versionDrawOf, howGroups } from './model-caps.mjs';

export const PLAN_FILE = path.join('.chat', 'draw-plan.json');
export const OPTIONS_FILE = path.join('.chat', 'draw-options.json');
export const MAX_PLANS = 3;
// 卡片的状态（POST /api/chat/plan）：proposed 提议 · running 在出 · done 出好了 · failed 没出成 · dropped 不要了 · stopped 停了
export const PLAN_STATES = ['proposed', 'running', 'done', 'failed', 'dropped', 'stopped'];
// 提议里这些字段后台不认（积分上限只能由用户点了报价后的「出图」带上）
const MONEY_KEYS = ['maxCredits', 'max_credits', 'credits', 'resume', 'quote', 'approve'];

const str = (v, n = 200) => (v == null ? '' : String(v).trim().slice(0, n));
const isLocal = m => (m?.caps?.kind || m?.kind) === 'local' || m?.engine === 'comfyui';
const shortModel = m => String(m?.name || m?.id || '').replace(/[（(][^）)]*[）)]\s*$/, '');
const variantId = e => String(e?.label || '').split(/[：:（(]/)[0].trim();
const ratioOf = s => String(s || '').match(/\d+:\d+/)?.[0] || '';
const resOf = s => String(s || '').match(/\d(?:\.\d)?K/i)?.[0]?.toUpperCase() || '';

// 这个出图模型（/api/draw/models 的一项）对应的档案 id；即梦没建档案的是它自己的 id（jimeng:xxx）
const pidOf = m => m?.profile || m?.id || '';
// 提议里写的模型 → 设置里勾了的那一项；没勾 / 没有这个模型给原因
function pickModel(ref, env) {
  const raw = str(ref, 120);
  const id = resolveModelRef(raw, env.profiles) || raw;
  const m = env.models.find(x => x.id === raw || pidOf(x) === id || x.id === id);
  if (m) return { m };
  const prof = env.profiles.find(p => p.id === id);
  return { error: prof ? `「${prof.name || id}」未启用（请在「模型」页启用）` : `没有这个出图模型：${raw}` };
}
// 一版里给这个模型的提示词：自己的（主提示词设置的模型、renders 里写的模型）→ 同一种写法的那份（caps.promptStyle）
function promptFor(v, m, env) {
  const pid = pidOf(m);
  const renders = [{ model: v.settings?.['模型'] || '', prompt: v.prompt || '', main: true }, ...(v.renders || []).map(x => ({ model: x.settings?.['模型'] || x.model, prompt: x.prompt || '', render: x.model }))];
  const own = renders.find(x => x.prompt.trim() && resolveModelRef(x.model, env.profiles) === pid);
  if (own) return own;
  const st = m.caps?.promptStyle;
  const styleOf = ref => { const id = resolveModelRef(ref, env.profiles); return env.models.find(x => pidOf(x) === id)?.caps?.promptStyle || ''; };
  return st ? renders.find(x => x.prompt.trim() && styleOf(x.model) === st) || null : null;
}
// LoRA：{ id: 强度 } 或 [{ file, strength }]；只认方案挂的、装好的同一系的（env.loraIds）
function cleanLoras(raw, m, env, fixed) {
  const list = Array.isArray(raw) ? raw.map(l => [l?.file ?? l?.id, l?.strength]) : raw && typeof raw === 'object' ? Object.entries(raw) : [];
  if (!list.length) return null;
  if (!m.caps?.loras) { fixed.push(`${shortModel(m)} 不能挂 LoRA，未使用提议中的 LoRA`); return null; }
  const ok = env.loraIds(pidOf(m)), out = {};
  for (const [id, s] of list) {
    const n = Number(s);
    if (!ok.has(String(id))) { fixed.push(`LoRA「${str(id, 60)}」未安装或与底模不属同一系列，未添加`); continue; }
    if (!Number.isFinite(n) || n < -2 || n > 2) { fixed.push(`LoRA「${str(id, 60)}」的强度要写 -2～2`); continue; }
    out[String(id)] = Math.round(n * 100) / 100;
  }
  return Object.keys(out).length ? out : null;
}

// 校验一份提议，补上估时、跑不跑得动、花不花钱。不抛错：出不了的原因写进 problems（卡片上一行红字 +「让 AI 改」），第一条也是 blocked；
// 已经自动纠正的（张数超了按上限、比例换一个、LoRA 没装不挂……）写进 fixed，卡片上不提示
export function checkPlan(raw, env) {
  const plan = { kind: raw?.kind === 'draft' ? 'draft' : 'recipe', problems: [], fixed: [], blocked: '', why: str(raw?.why) };
  const problems = plan.problems, fixed = plan.fixed, block = t => { problems.push(t); plan.blocked ||= t; };
  if (!raw || typeof raw !== 'object') { block('提议文件里不是一份提议'); return plan; }
  if (MONEY_KEYS.some(k => k in raw)) fixed.push('提议里写的积分上限、报价不算数：点「出图」前先报价，按报价出');
  let v = null, r = null;
  if (plan.kind === 'recipe') {
    plan.recipe = str(raw.recipe, 120);
    r = plan.recipe && env.readRecipe(plan.recipe);
    if (!r) { block(plan.recipe ? `没有这个配方：${plan.recipe}` : '提议中未指定配方'); return plan; }
    if (r.kind === 'convert') { block('转换配方不能在对话里出图，去配方页「这次转哪张」'); return plan; }
    plan.recipeName = str(r.name || r.id, 80);
    const vid = str(raw.version, 40);
    v = vid ? (r.versions || []).find(x => x.id === vid) : (r.versions || []).at(-1);
    if (!v) { block(vid ? `配方里没有版本 ${vid}` : '这个配方还没有版本'); return plan; }
    plan.version = v.id;
    const variant = str(raw.variant, 40);
    if (variant) {
      if ((v.extras || []).some(e => variantId(e) === variant)) plan.variant = variant;
      else fixed.push(`${v.id} 里没有分支「${variant}」，按主提示词出`);
    }
  } else {
    plan.prompt = str(raw.prompt, 4000);
    if (!plan.prompt) block('随手出图要写提示词（prompt）');
    plan.refs = (Array.isArray(raw.refs) ? raw.refs : []).map(x => str(x, 300)).filter(Boolean).slice(0, 16);
    const miss = plan.refs.filter(x => !env.refExists(x));
    if (miss.length) block(`找不到参考图：${miss.join('、')}`);
  }
  // 模型：没写就照这一版的默认出法（versionHowOf：记过默认出法 v.draw 就是它，不然是这一版设置的模型 + 方案挂的 LoRA）
  const dflt = v ? versionHowOf(v, env.profiles) : null;
  const ref = raw.model || dflt?.model || '';
  if (!ref) { block('提议中未指定模型'); return plan; }
  const { m, error } = pickModel(ref, env);
  if (!m) { block(error); return plan; }
  plan.model = m.id; plan.profile = pidOf(m); plan.modelName = shortModel(m);
  plan.local = isLocal(m); plan.paid = !plan.local;
  // 用的是默认出法的模型：没写的张数、比例、分辨率照它记的（「再来几张」只写版本和张数）；LoRA 由卡片的出图条照它预选
  const dp = (d => d && d.model === plan.profile ? d.params : null)(v ? versionDrawOf(v, env.profiles) : null) || {};
  if (v) {
    const p = promptFor(v, m, env);
    if (!p) block(`这一版没有给 ${plan.modelName} 的提示词`);
    else plan.render = p.main ? '' : p.render || p.model;
    const refs = (v.uploads || []).length, max = m.caps?.maxRefs;
    if (!(plan.local && max === 0) && max != null && refs > max) block(`${plan.modelName} 最多 ${max} 张参考图，这一版有 ${refs} 张`);
  } else if (m.caps?.maxRefs != null && plan.refs.length > m.caps.maxRefs) block(`${plan.modelName} 最多 ${m.caps.maxRefs} 张参考图`);
  // 张数、比例、分辨率按能力收拢（和出图条同一份 caps）
  const [lo, hi] = m.caps?.count || [1, 1];
  const want = parseInt(raw.count ?? dp.count, 10);
  plan.count = Number.isFinite(want) ? Math.min(hi, Math.max(lo, want)) : lo;
  if (Number.isFinite(want) && want !== plan.count) fixed.push(`张数超了：${plan.modelName} 一次 ${lo}～${hi} 张，按 ${plan.count} 张`);
  if (!plan.local) {
    const ratios = m.caps?.ratios || null, r0 = ratioOf(raw.ratio) || ratioOf(dp.ratio) || ratioOf(v?.settings?.['比例']) || '1:1';
    plan.ratio = !ratios || ratios.includes(r0) ? r0 : ratios[0];
    if (raw.ratio && plan.ratio !== ratioOf(raw.ratio)) fixed.push(`${plan.modelName} 没有 ${str(raw.ratio, 20)} 这个比例，换成 ${plan.ratio}`);
    const reses = m.caps?.resolutions || [], r1 = resOf(raw.resolution) || resOf(dp.resolution) || resOf(v?.settings?.['分辨率']);
    if (reses.length) {
      plan.resolution = reses.includes(r1) ? r1 : m.caps.defaultResolution || reses[0];
      if (raw.resolution && plan.resolution !== resOf(raw.resolution)) fixed.push(`${plan.modelName} 没有 ${str(raw.resolution, 20)} 这一档，换成 ${plan.resolution}`);
    }
  } else plan.ratio = ratioOf(raw.ratio) || ratioOf(dp.ratio) || ratioOf(v?.settings?.['比例']) || '1:1';
  // LoRA：写了的照写的（只管这一批）；没写的照方案
  const loras = cleanLoras(raw.loras, m, env, fixed);
  if (loras) plan.loras = loras;
  // 估时、跑不跑得动、ComfyUI 开没开
  if (plan.local) {
    const f = env.fitOf(plan.profile) || {};
    if (f.fit) plan.fit = f.fit;
    if (f.secs) plan.secs = f.secs * plan.count;
    if (env.comfyUp === false) plan.startComfy = true;
  }
  return plan;
}

// 读 AI 写的提议文件，读完就删（写坏了也删，免得下一句又读到）。没有返回 null
export function readDrawPlan(data, env) {
  const p = path.join(data, PLAN_FILE);
  if (!fs.existsSync(p)) return null;
  let raw, err = '';
  try { raw = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch (e) { err = e.message; }
  try { fs.rmSync(p, { force: true }); } catch { /* 删不掉下一句开头再删 */ }
  if (err) return { plans: [], note: `出图提议格式有误，无法读取：${err.slice(0, 120)}` };
  const list = Array.isArray(raw?.plans) ? raw.plans : Array.isArray(raw) ? raw : [raw];
  const plans = list.slice(0, MAX_PLANS).map(x => ({ ...checkPlan(x, env), state: 'proposed' }));
  const more = list.length - plans.length;
  return { plans, note: `读了出图提议：${plans.length} 份${more > 0 ? `（多的 ${more} 份已忽略，每次最多 ${MAX_PLANS} 份）` : ''}` };
}
// 上一句留下的提议文件（说到一半出错停了）：这一句开头先删
export function clearDrawPlan(data) {
  try { fs.rmSync(path.join(data, PLAN_FILE), { force: true }); } catch { /* 没有 */ }
}

// ---- 给 AI 的出图参考 ----
// 一张图的分：自己打的星 → 挑图折算（和页面 core.js 的 PICK_SCORE 一样）→ AI 打的
const PICK_SCORE = { best: 8, ok: 6, drop: 3 };
const scoreOf = x => x.score ?? PICK_SCORE[x.pick] ?? x.aiScore ?? null;
function groupLine(g, env) {
  const own = g.runs.filter(x => !x.from), scored = own.map(scoreOf).filter(n => n != null);
  const picked = own.filter(x => PICK_SCORE[x.pick] != null), count = k => own.filter(x => x.pick === k).length;
  return { model: g.how.model, ...(g.how.loras?.length ? { loras: g.how.loras.map(l => `${l.file}@${l.strength}`).join(',') } : {}),
    n: own.length, ...(scored.length ? { avg: Math.round(scored.reduce((a, b) => a + b, 0) / scored.length * 10) / 10, scored: scored.length } : {}),
    ...(picked.length ? { picked: picked.length, best: count('best'), drop: count('drop') } : {}), ...(g.main ? { default: true } : {}) };
}
function recipeLine(r, env) {
  const versions = (r.versions || []).slice(-5).map(v => {
    const def = versionHowOf(v, env.profiles);
    const prompts = [v.settings?.['模型'], ...(v.renders || []).map(x => x.settings?.['模型'] || x.model)].filter(Boolean).map(x => resolveModelRef(x, env.profiles) || x);
    const runs = (r.runs || []).filter(x => x.version === v.id);
    const variants = (v.extras || []).filter(e => e.variant).map(variantId).filter(Boolean);
    return { id: v.id, ...(v.summary ? { summary: str(v.summary, 80) } : {}), promptsFor: [...new Set(prompts)], refs: (v.uploads || []).length,
      ...(variants.length ? { variants } : {}), default: { model: def.model, loras: def.loras, ...(v.draw ? { picked: true, ...(v.draw.params ? { params: v.draw.params } : {}) } : {}) },
      groups: runs.length ? howGroups(runs, v, env.profiles).slice(0, 4).map(g => groupLine(g, env)) : [] };
  });
  return { id: r.id, name: r.name || r.id, character: r.character || '', style: r.style || '', versions };
}
// 当前页面相关的配方：配方页就是它；角色、风格页是用到它的（最多 6 个，新的在前）
function relatedRecipes(ctx, env) {
  const [kind, id] = String(ctx || '').split(':');
  if (kind === 'recipe') { const r = env.readRecipe(id); return r && r.kind !== 'convert' ? [r] : []; }
  if (kind !== 'character' && kind !== 'style') return [];
  return env.recipes().filter(r => !r._error && r.kind !== 'convert' && r[kind] === id)
    .sort((a, b) => String(b.versions?.at(-1)?.date || '').localeCompare(String(a.versions?.at(-1)?.date || ''))).slice(0, 6);
}
export function drawOptions(ctx, env) {
  const models = env.models.filter(m => !m.noText2img && m.caps?.text2img !== false).map(m => {
    const local = isLocal(m), c = m.caps || {}, f = local ? env.fitOf(pidOf(m)) || {} : {};
    return { id: m.id, name: shortModel(m), kind: local ? 'local' : 'online', ...(local ? {} : { paid: true }),
      ...(f.fit ? { fit: f.fit } : {}), ...(f.secs ? { secsPerImage: f.secs } : {}),
      caps: { count: c.count || [1, 1], ...(c.ratios && !local ? { ratios: c.ratios } : {}), ...(c.resolutions?.length && !local ? { resolutions: c.resolutions } : {}),
        maxRefs: c.maxRefs ?? null, loras: !!c.loras, promptStyle: c.promptStyle || '' },
      ...(local && c.loras ? { loraChoices: [...env.loraIds(pidOf(m))].map(id => ({ id, name: env.loraName(id) })) } : {}) };
  });
  return { about: '出图参考（ArtLoom 后台每句话之前写的，只读）。要出图就写 .chat/draw-plan.json，用户点了才出', ...(env.comfyUp === false ? { comfy: '未运行，出图时会先自动启动' } : {}),
    models, recipes: relatedRecipes(ctx, env).map(r => recipeLine(r, env)) };
}
// 写 .chat/draw-options.json：内容和现在一样就不写（AI 的读文件缓存不失效）
export function writeDrawOptions(data, ctx, env) {
  const p = path.join(data, OPTIONS_FILE), text = JSON.stringify(drawOptions(ctx, env), null, 1) + '\n';
  try { if (fs.readFileSync(p, 'utf8') === text) return false; } catch { /* 还没有 */ }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p + '.tmp', text);
  fs.renameSync(p + '.tmp', p);
  return true;
}
