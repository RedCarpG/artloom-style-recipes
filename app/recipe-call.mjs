// 别的项目按配方出图（出图命令 --recipe、--recipes、--show）：配方的某一版 + 这次想换的 → 出图命令要的模型、比例、提示词、参考图、参数。
// 只读配方，不改；出的图进草稿，由用户挑了再收进配方。这里都是纯函数（读文件只有 listRecipes），花不花钱、模型启没启用由 tools/draw.mjs 照原来的规矩管。
import fs from 'node:fs';
import path from 'node:path';
import { resolveModelRef, jimengProfileId, versionDrawOf, drawLoraMap, promptStyleOf, JIMENG_DEFAULT } from './model-caps.mjs';
import { toolByName } from './tools.mjs';
import { settingSize, genSettings } from './comfy-overrides.mjs';
import { toRefSyntax } from './sheets.mjs';
import { nearRatio } from './convert.mjs';

const ratioOf = s => String(s ?? '').match(/\d+:\d+/)?.[0] || '';
const resOf = s => String(s ?? '').match(/\d+(?:\.\d+)?K/i)?.[0]?.toUpperCase() || '';

// 数据文件夹里的全部配方；写坏了的跳过
export function listRecipes(data) {
  const dir = path.join(data, 'recipes');
  let names = [];
  try { names = fs.readdirSync(dir).sort(); } catch { return []; }
  const read = (...p) => { try { return JSON.parse(fs.readFileSync(path.join(data, ...p), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
  const list = names.flatMap(id => { const r = read('recipes', id, 'recipe.json'); return r ? [{ ...r, id }] : []; });
  // 没起名字的照配方页的叫法：角色 × 画风（造型），别只显示一串 id。--recipe 也认这个名字，所以重名的不用
  const named = list.map(r => {
    if (r.name || !r.character || !r.style) return r;
    const c = read('characters', String(r.character), 'character.json'), st = read('styles', String(r.style), 'style.json');
    const look = r.look && ((c?.looks || []).find(l => l.id === r.look)?.name || r.look);
    return { ...r, name: `${c?.name || r.character} × ${st?.name || r.style}${look ? `（${look}）` : ''}` };
  });
  return named.map((r, i) => (!list[i].name && named.some((x, j) => j !== i && x.name === r.name) ? list[i] : r));
}
// 写 id 或名字都行，id 对得上的优先
export const findRecipe = (list, key) => {
  const k = String(key ?? '').trim();
  return list.find(r => r.id === k) || list.find(r => String(r.name || '').trim() === k) || null;
};

// 没写版本时用哪一版：最近一个有好图的（挑过「最好」，或用户打了 8 分以上），没有就用最新的。
// 改版不一定越改越好，别的项目要的是已经验证过的
export function defaultVersion(r) {
  const vs = r.versions || [];
  const good = v => (r.runs || []).some(x => x.version === v.id && (x.pick === 'best' || Number(x.score) >= 8));
  const v = vs.findLast(good);
  return v ? { v, why: '有好图的最近一版' } : { v: vs.at(-1) || null, why: '最新一版，还没有挑过的好图' };
}

// ---- 换画面 ----
// 提示词按空行分段，写画面的几段开头是「画面：」「构图：」「动作：」……；角色、画风、不要什么那几段不动
const SCENE_HEAD = /^\s*(画面|构图|动作|姿势|场景|表情|镜头)\s*[：:]/;
const paragraphs = t => String(t || '').split(/\r?\n[ \t]*\r?\n/);
export const canScene = prompt => paragraphs(prompt).some(p => SCENE_HEAD.test(p));
export function withScene(prompt, scene) {
  const removed = [], out = [];
  for (const p of paragraphs(prompt)) {
    if (!SCENE_HEAD.test(p)) { out.push(p); continue; }
    if (!removed.length) out.push('画面：' + String(scene).trim().replace(/^画面\s*[：:]\s*/, ''));
    removed.push(p.trim());
  }
  return removed.length ? { prompt: out.join('\n\n'), removed } : null;
}
// ---- 去掉标题（--no-title）----
// 写标题字的段落：有引号括着的字，又说了字体、大写、排版这些；「角色：」「风格：」这样有别的开头的、「不要……」的不算
const QUOTED = /[“"「『][^”"」』\n]+[”"」』]/;
const isTitle = p => QUOTED.test(p) && /大写|小写|字体|衬线|排版|标题|小字/.test(p) && !/^\s*(不要|别|不)/.test(p) && !/^\s*(?!标题|文字|字体)[^，。“"「『：:]{1,12}[：:]/.test(p);
export const NO_TEXT = '画面中不要出现任何文字。';
// 别的段落里顺带提到的标题（「……和文字，标题只写“甲”和“乙”；」）也去掉，再补一句不要文字。没有标题返回 null
export function withoutTitle(prompt) {
  const removed = [], out = [];
  for (const p of paragraphs(prompt)) {
    if (isTitle(p)) { removed.push(p.trim()); continue; }
    out.push(p.replace(/[，,；;]?[ \t]*标题[^；;。\n]*/g, m => { if (!QUOTED.test(m)) return m; removed.push(m.replace(/^[，,；;\s]+/, '')); return ''; }));
  }
  return removed.length ? { prompt: [...out.filter(p => p.trim()), NO_TEXT].join('\n\n'), removed } : null;
}
// 换了比例：提示词里写死的旧比例（「用作16:9桌面壁纸」）跟着换
export function swapRatio(prompt, from, to) {
  if (!from || !to || from === to) return prompt;
  const [a, b] = from.split(':');
  return prompt.replace(new RegExp(`(?<![\\d:：])${a}\\s*[:：]\\s*${b}(?![\\d:：])`, 'g'), to);
}

// ---- 模型 ----
// 档案 id（resolveModelRef 的结果）→ 出图命令的写法：即梦是 { model: 'jimeng', jimengModel }，别的就是 id
export function cliModel(id, { profiles, tools, jimeng = [] }) {
  if (id.startsWith('jimeng:')) return { model: 'jimeng', jimengModel: id.slice(7) };
  const m = profiles.find(x => x.id === id);
  if (!m || m.comfy?.workflow || m.img2img?.workflow || toolByName(m.tool, tools)?.draw !== 'jimeng') return { model: id };
  // 即梦 CLI 的名字：CLI 报过的列表里有就用那个，没有照档案 id 换成下划线（seedream-5.0-flash → seedream_5.0_flash）
  return { model: 'jimeng', jimengModel: jimeng.find(x => jimengProfileId(x, profiles, tools) === id)?.jimengModel || id.replace(/-/g, '_') };
}
const styleOf = (id, profiles, tools) => { const m = profiles.find(x => x.id === id); return m ? promptStyleOf(m, tools) : id.includes(':') ? 'multi-ref' : ''; }; // 没档案的是即梦新模型、在线接口，都是点名参考图的写法
// 这一版写过提示词的几份：主提示词（设置里的模型）和 renders
const sourcesOf = (v, profiles) => [{ name: v.settings?.['模型'] || '', prompt: v.prompt, negative: v.negative, settings: v.settings || {} },
  ...(v.renders || []).map(x => ({ name: x.settings?.['模型'] || x.model, prompt: x.prompt, negative: x.negative, settings: x.settings || {} }))]
  .filter(x => String(x.prompt || '').trim()).map(x => ({ ...x, id: resolveModelRef(x.name, profiles) }));

// 配方 + 这次想换的 → 出图命令要的。写错了、出不了直接报错。
// want：{ version, model, jimengModel, ratio, resolution, scene, noTitle, prompt（整份换掉） }；ctx = { profiles: 模型档案（接好 basedOn 的，本地的带 _loras）, tools, jimeng: 即梦 CLI 报过的模型 }
// 返回 { recipe: { id, version, scene?, noTitle? }, name, why, latest, character, model, jimengModel?, profile, ratio, resolution?, prompt, negative?, refs: [{ slot, file, use }],
//        size?（ComfyUI 的宽高）, gen（步数、CFG……）, loras（{ 模型文件 id: 强度 }）, removed（--scene、--no-title 去掉的几段）, notes: [给人看的话] }
export function planRecipe(r, want, ctx) {
  const { profiles, tools } = ctx;
  if (r.kind === 'convert') throw new Error(`「${r.id}」是转换配方：用 --convert ${r.id} --input <图>`);
  if (want.scene != null && want.prompt) throw new Error('--scene 和整份提示词只能写一样：--scene 只换画面那几段，另写提示词是整份换掉');
  if (want.scene != null && !want.scene.trim()) throw new Error('--scene 是空的');
  if (want.noTitle && want.prompt) throw new Error('--no-title 只能去掉配方提示词里的标题：自己写的整份提示词请直接不写标题');
  const vs = r.versions || [], notes = [];
  if (!vs.length) throw new Error(`配方「${r.id}」还没有版本`);
  const d = want.version ? { v: vs.find(x => x.id === want.version), why: '指定的版本' } : defaultVersion(r), v = d.v;
  if (!v) throw new Error(`配方「${r.id}」没有版本 ${want.version}，有：${vs.map(x => x.id).join('、')}`);
  // 模型：没写照这一版的默认出法，再没有就是这一版设置里的
  const draw = versionDrawOf(v, profiles), sources = sourcesOf(v, profiles);
  const own = draw?.model || resolveModelRef(v.settings?.['模型'] || '', profiles) || sources.find(x => x.id)?.id || '';
  let profile = own;
  if (want.jimengModel && !want.model && cliModel(own, ctx).model !== 'jimeng') throw new Error('--jimeng-model 要和 --model jimeng 一起写：这个配方默认不是用即梦出的');
  if (want.jimengModel) profile = resolveModelRef('jimeng:' + want.jimengModel, profiles);
  else if (want.model === 'jimeng') profile = own && cliModel(own, ctx).model === 'jimeng' ? own : resolveModelRef('jimeng:' + JIMENG_DEFAULT, profiles);
  else if (want.model) profile = resolveModelRef(want.model, profiles) || want.model;
  if (!profile) throw new Error(`配方「${r.id}」的 ${v.id} 没有写能认出来的模型${v.settings?.['模型'] ? `（写的是「${v.settings['模型']}」）` : ''}：用 --model 指定`);
  const cli = want.jimengModel ? { model: 'jimeng', jimengModel: want.jimengModel } : cliModel(profile, ctx), prof = profiles.find(m => m.id === profile);
  // 提示词：给这个模型写的 → 同一种写法的 → 没有就要调用方自己写
  const mine = sources.find(x => x.id === profile);
  const style = styleOf(profile, profiles, tools);
  const src = mine || (style ? sources.find(x => styleOf(x.id, profiles, tools) === style) : null);
  if (!src && !want.prompt) throw new Error(`配方「${r.id}」的 ${v.id} 没有给 ${prof?.name || profile} 的提示词，写过的有：${sources.map(x => x.name).join('、') || '（没有）'}。换成这些模型，或自己写整份提示词`);
  if (!mine && src && !want.prompt) notes.push(`${v.id} 没有专门给 ${prof?.name || profile} 的提示词，用的是给 ${src.name} 写的那份，效果没有验证过`);
  // 步数、CFG、尺寸、分辨率只认给这个模型写的；比例谁写的都行
  const set = mine?.settings || {}, dp = draw?.model === profile ? draw.params : {};
  const size0 = settingSize(set['尺寸']), sizeAny = size0 || settingSize(src?.settings['尺寸']);
  const ratio0 = ratioOf(dp.ratio) || ratioOf(set['比例']) || (size0 && nearRatio([size0.width, size0.height])) || ratioOf(src?.settings['比例']) || ratioOf(v.settings?.['比例']) || (sizeAny && nearRatio([sizeAny.width, sizeAny.height])) || '';
  const ratio = want.ratio || ratio0;
  if (!ratio) throw new Error(`配方「${r.id}」的 ${v.id} 没有写比例：用 --ratio 指定`);
  const resolution = want.resolution || resOf(dp.resolution) || resOf(set['分辨率']);
  let prompt = want.prompt, removed = [];
  if (!prompt) {
    prompt = src.prompt;
    // 先去标题再换画面：这次写的画面内容原样留着
    if (want.noTitle) {
      const s = withoutTitle(prompt);
      if (s) ({ prompt, removed } = s); else notes.push(`${v.id} 的提示词里没有找到写标题的段落，--no-title 没有改动提示词`);
    }
    if (want.scene != null) {
      const s = withScene(prompt, want.scene);
      if (!s) throw new Error(`配方「${r.id}」的 ${v.id} 提示词里没有单独写画面的段落（「画面：」「构图：」「动作：」这样开头的），--scene 换不了：先加 --show 看完整提示词，改好后整份传进来（--prompt-file）`);
      prompt = s.prompt; removed = [...removed, ...s.removed];
    }
    prompt = swapRatio(prompt, ratio0, ratio);
    prompt = /<image/i.test(prof?.refSyntax || '') ? toRefSyntax(prompt, prof.refSyntax) : prompt.replace(/<image(\d+)>/gi, '图$1');
  }
  let refs = (v.uploads || []).map((u, i) => {
    if (!u.file) throw new Error(`配方「${r.id}」的 ${v.id} 第 ${i + 1} 张参考图没有写文件`);
    return { slot: `图${i + 1}`, file: u.file, use: u.use || '' };
  });
  if (prof?.maxRefs === 0 && refs.length) { notes.push(`${prof.name || profile} 不接参考图，配方的 ${refs.length} 张没有用上`); refs = []; }
  return {
    recipe: { id: r.id, version: v.id, ...(want.scene != null ? { scene: want.scene.trim() } : {}), ...(want.noTitle ? { noTitle: true } : {}) }, name: r.name || r.id, why: d.why, latest: vs.at(-1).id,
    character: r.character || '', ...cli, profile, ratio, ...(resolution ? { resolution } : {}), prompt, negative: mine?.negative, refs,
    ...(size0 && ratio === ratio0 ? { size: size0 } : {}), gen: genSettings(set),
    loras: draw?.model === profile ? drawLoraMap(draw, profiles) : {}, removed, notes,
  };
}

// --recipes 的一行。转换配方也列，写明用哪个选项
export function recipeSummary(r, ctx) {
  const base = { id: r.id, name: r.name || r.id, kind: r.kind === 'convert' ? 'convert' : 'recipe', status: r.status || '', purpose: r.purpose || '' };
  if (r.kind === 'convert') return { ...base, versions: (r.versions || []).map(v => v.id) };
  const more = { ...base, character: r.character || '', style: r.style || '', versions: (r.versions || []).map(v => v.id) };
  try {
    const p = planRecipe(r, {}, ctx);
    return { ...more, version: p.recipe.version, model: p.model, ...(p.jimengModel ? { jimengModel: p.jimengModel } : {}), ratio: p.ratio, refs: p.refs.length, scene: canScene(p.prompt) };
  } catch (e) { return { ...more, error: e.message }; }
}
