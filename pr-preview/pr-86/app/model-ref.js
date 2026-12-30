// 一个模型全软件只认一个 id：模型档案的 id（app/defaults/models、数据文件夹 models/ 的文件名）。
// 以前三处各有写法，都在这里翻成档案 id（设计文档 docs/design/version-model.md 第三节）：
//   配方页：settings.模型、run.model 写的是名字或别名（「Seedream 5.5」「即梦 5.5」「NoobAI-XL 1.1 + 像素 LoRA（ComfyUI）」）
//   设定图、局部重绘：/api/draw/models 的 id，即梦写成 jimeng:<即梦里的模型名>（jimeng:seedream_5.5）
//   转换配方：step.model 写档案 id，即梦写 model: "jimeng" + jimengModel（没写 jimengModel = Seedream 5.5）
// 找法：先按 id、名字、别名比（大小写、空格不计较，和 core.js 的 modelProfile 一样）；对不上再松一点比：
// 去掉开头的「即梦 · 」、结尾的括号（「（ComfyUI）」「（花积分）」），不计较 _ - ·（seedream_5.5 = Seedream 5.5 = seedream-5.5）。
// 即梦的模型没建档案时（即梦新出的模型）返回 jimeng:<模型名>；别的对不上返回 ''。
// 在线接口的模型（app/providers.mjs）没有档案，id 就是「<接口>:<模型>」（google:gemini-nano-banana-2.1），原样返回。
// 普通脚本（页面按 index.html 的顺序加载）；后台的 app/model-caps.mjs 读同一个文件，两边一样。
const MODEL_REF_JIMENG_DEFAULT = 'seedream_5.5';
const API_MODEL_REF = /^(?!jimeng:|https?:)[a-z][a-z0-9_-]*:[A-Za-z0-9][\w.\/-]*$/;
const modelRefKey = s => String(s ?? '').toLowerCase().replace(/\s+/g, '');
const modelRefLoose = s => modelRefKey(s).replace(/^即梦·/, '').replace(/[（(][^（()）]*[)）]$/, '').replace(/[_\-·]/g, '');
// ref：名字 / id / jimeng:xxx 的文字，或转换配方一步那样的 { model, jimengModel }；profiles：模型档案 [{ id, name, aliases }]
function resolveModelRef(ref, profiles) {
  if (ref && typeof ref === 'object') ref = ref.model === 'jimeng' ? 'jimeng:' + (ref.jimengModel || MODEL_REF_JIMENG_DEFAULT) : ref.model;
  let s = String(ref ?? '').trim();
  if (!s) return '';
  // 只写了工具（转换配方的 model: "jimeng"，或设置里写「即梦」）：即梦默认的模型
  if (/^(jimeng|即梦|dreamina)$/i.test(s)) s = 'jimeng:' + MODEL_REF_JIMENG_DEFAULT;
  // jimeng:xxx（设定图、/api/draw/models）；jimeng|xxx 是转换配方页下拉框的写法
  const jm = s.match(/^jimeng[:|](.+)$/i);
  if (jm) s = jm[1].trim();
  const list = (profiles || []).filter(m => m && m.id && !m._error);
  const names = m => [m.id, m.name, ...(m.aliases || [])].filter(Boolean);
  const k = modelRefKey(s), l = modelRefLoose(s);
  const hit = list.find(m => names(m).some(n => modelRefKey(n) === k)) || (l && list.find(m => names(m).some(n => modelRefLoose(n) === l)));
  return hit ? hit.id : jm ? 'jimeng:' + s : API_MODEL_REF.test(s) ? s : '';
}

// 给人看的模型名，全软件只有这一种叫法：'short'「Seedream 5.5」（卡片、草稿、句子里），'long'「即梦 · Seedream 5.5」（下拉框、悬停：几种模型混着列，要看得出是谁家的）。
// 结尾的「（ComfyUI）」「（花积分）」不写：本地还是在线、花不花钱由下拉框的分组说。
// ref：档案 id、名字、别名、jimeng:xxx，或带 name / jimengModel 的对象（/api/draw/models 的一项、模型档案、转换配方的一步、草稿的一条）。
// 没建档案的即梦模型照即梦的写法整理一下：seedream_5.5_flash → Seedream 5.5 flash
const modelNameStrip = t => String(t ?? '').replace(/^\s*即梦\s*·?\s*/, '').replace(/\s*[（(][^（()）]*[)）]\s*$/, '').trim();
function modelLabel(ref, size = 'short', profiles = (typeof LIB !== 'undefined' && LIB?.models) || []) {
  const o = ref && typeof ref === 'object' ? ref : null;
  const id = o ? o.profile || (o.jimengModel ? 'jimeng:' + o.jimengModel : o.model || o.id || o.name) : ref;
  if (!id) return '';
  // 在线接口的模型：名字从后台给的清单（LIB.apiModels）或这一项自己带的来，都没有就用模型名最后一段。长的带上是哪一家
  if (API_MODEL_REF.test(String(id))) {
    const a = ((typeof LIB !== 'undefined' && LIB?.apiModels) || []).find(x => x.id === id);
    const name = (o?.engine === 'api' && o.name) || a?.name || String(id).split(/[:/]/).at(-1), from = o?.providerName || a?.provider || String(id).split(':')[0];
    return size === 'long' ? `${from} · ${name}` : name;
  }
  const rid = resolveModelRef(id === 'jimeng' ? { model: 'jimeng' } : id, profiles), prof = profiles.find(m => m && m.id === rid);
  const jm = /^jimeng[:|]/i.test(rid || id);
  const raw = prof?.name || o?.name || (jm ? String(rid || id).replace(/^jimeng[:|]/i, '').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) : String(id));
  const name = modelNameStrip(raw) || String(raw);
  const online = jm || prof?.tool === '即梦' || o?.engine === 'jimeng' || /^\s*即梦/.test(String(raw));
  if (/^\d/.test(name) && online) return `即梦 ${name}`; // 「即梦 3.1」去掉前面就只剩数字了
  return size === 'long' && online ? `即梦 · ${name}` : name;
}

// 一张出图是怎么出的：run.how = { model: 档案 id（即梦没建档案的是 jimeng:<模型名>）, loras?: [{ file: 模型文件 id, strength }], params?: { 改过的参数 } }
// （设计文档第三节方案 B「每张出图记一份当时的出法」）。配方页出图条出的图写 how；以前的图没有，读的时候推出来，不迁移旧数据：
//   模型：run.comfy.scheme（ComfyUI 出的记着方案 id）→ run.model → 这一版设置里的「模型」，都翻成档案 id
//   LoRA：run.comfy.loras（出图当时实际挂的和强度）；params 推不出来，给 {}
// 返回 { model, loras, params, derived }；derived = true 是推出来的。模型认不出来时 model 是 ''（照旧显示、照旧算分）
//   转换配方（version.steps 第一步是 AI 改图）：模型按这张图 AI 那一步记的（run.steps[0].model），即梦的具体模型看这一版写的 jimengModel；
//   LoRA 按 AI 那一步记的 loras（ComfyUI 出的才有，记了 workflow 的就是知道挂了什么）
const convertAiOf = version => (version?.steps || [])[0]?.type === 'ai' ? version.steps[0] : null;
function runHowOf(run, version, profiles) {
  const x = run || {};
  if (x.how && typeof x.how === 'object' && x.how.model) {
    return { model: String(x.how.model), loras: Array.isArray(x.how.loras) ? x.how.loras : [], params: x.how.params && typeof x.how.params === 'object' ? x.how.params : {}, derived: false };
  }
  if (Array.isArray(version?.steps)) {
    const ai = convertAiOf(version), rec = (x.steps || [])[0]?.type === 'ai' ? x.steps[0] : null;
    if (!ai && !rec) return { model: '', loras: [], params: {}, derived: true };
    const ref = rec?.model && rec.model !== ai?.model ? { model: rec.model } : ai;
    const loras = (rec?.loras || []).filter(l => l && l.file).map(l => ({ file: String(l.file), strength: Number(l.strength) }));
    return { model: resolveModelRef(ref, profiles) || '', loras, params: {}, derived: true, lorasKnown: !!rec?.workflow };
  }
  const ref = x.comfy?.scheme || x.model || version?.settings?.['模型'] || '';
  const loras = (x.comfy?.loras || []).filter(l => l && l.file).map(l => ({ file: String(l.file), strength: Number(l.strength) }));
  return { model: resolveModelRef(ref, profiles) || '', loras, params: {}, derived: true };
}

// ---- 平均分按「模型 + LoRA」分组（设计文档第三节「平均分怎么不混」、第五节第 4 步）----
// 一组 = 同一个模型（档案 id）+ 同一套 LoRA（文件 + 强度，强度四舍五入到 0.05；0 = 没挂，不算）。强度不同算不同的组。
// 一版「主要的那组」= 这一版设置的模型 + 它的出图方案现在挂的 LoRA（profiles 里的 _loras，后台 library() 给的）。
// 以前拖进来的图没记 LoRA（没有 run.comfy、也没有 how）：当作照方案挂的，和这一版设置的那组算一起。
// 修手修脸这类后续（run.from）跟着原图那组走（它们本来就不算平均分，只是张数跟着原图）。
const howStrength = s => Math.round(Number(s) * 20) / 20;
const howLoras = ls => (ls || []).filter(l => l && l.file && Number.isFinite(Number(l.strength)) && howStrength(l.strength) !== 0)
  .map(l => ({ file: String(l.file), strength: howStrength(l.strength) })).sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
const defaultLorasOf = (model, profiles) => ((profiles || []).find(m => m && m.id === model)?._loras) || [];
// 一个模型照方案出的那组：{ model, loras }
function modelHowOf(model, profiles) { return { model: model || '', loras: howLoras(defaultLorasOf(model, profiles)) }; }
// 这一版设置的那组。转换配方：AI 那一步写的模型，LoRA = 方案的加上这一步写的强度（loras: { 模型文件 id: 强度 }，0 = 不挂，方案里没有的是加上的）
function versionHowOf(version, profiles) {
  if (Array.isArray(version?.steps)) {
    const ai = convertAiOf(version);
    if (!ai) return { model: '', loras: [] };
    const model = resolveModelRef(ai, profiles);
    const ls = defaultLorasOf(model, profiles).map(l => ({ ...l }));
    for (const [file, s] of Object.entries(ai.loras || {})) { const l = ls.find(y => y.file === file); if (l) l.strength = s; else ls.push({ file, strength: s }); }
    return { model: model || '', loras: howLoras(ls) };
  }
  const d = versionDrawOf(version, profiles);
  if (d) return { model: d.model, loras: howLoras(d.loras) };
  return modelHowOf(resolveModelRef(version?.settings?.['模型'] || '', profiles), profiles);
}
// 这一版的默认出法（v.draw = { model, loras: [{ file, strength }], params?: { count, ratio, resolution }, from? }，挑出最好的图时记的，
// docs/design/chat-first.md 第三节 3）。转换配方不用它（照这一版写的步骤）。没有返回 null；model 翻成档案 id
function versionDrawOf(version, profiles) {
  const d = version?.draw;
  if (!d || typeof d !== 'object' || !d.model || Array.isArray(version?.steps)) return null;
  return { model: resolveModelRef(d.model, profiles) || String(d.model), loras: Array.isArray(d.loras) ? d.loras : [], params: d.params && typeof d.params === 'object' ? d.params : {}, from: d.from || '' };
}
// 照默认出法出图时各 LoRA 的强度：{ 模型文件 id: 强度 }，方案里有、默认里没有的写 0（不挂）。给出图条当这一版的默认（loraDefaults）
function drawLoraMap(draw, profiles) {
  if (!draw) return {};
  const out = Object.fromEntries(defaultLorasOf(draw.model, profiles).map(l => [l.file, 0]));
  for (const l of howLoras(draw.loras)) out[l.file] = l.strength;
  return out;
}
// 一张图属于哪组。转换配方没记 LoRA 的（即梦，或很早以前的）：当作照这一版写的
function runGroupHow(run, version, profiles) {
  const h = runHowOf(run, version, profiles);
  if (h.derived && Array.isArray(version?.steps)) {
    if (h.lorasKnown) return { model: h.model, loras: howLoras(h.loras) };
    const vh = versionHowOf(version, profiles);
    return { model: h.model, loras: vh.model === h.model ? vh.loras : modelHowOf(h.model, profiles).loras };
  }
  return { model: h.model, loras: h.derived && !run?.comfy ? modelHowOf(h.model, profiles).loras : howLoras(h.loras) };
}
const howKey = h => (h?.model || '') + '|' + howLoras(h?.loras).map(l => l.file + '@' + l.strength).join(',');
// 一堆出图分组：[{ key, how, runs, main }]，main = 这一版设置的那组；排序：main 在前，其余按张数多的在前。
// version 可以是一个版本，也可以是按 run 找版本的函数（跨版本分组时用）
function howGroups(runs, version, profiles) {
  const vOf = typeof version === 'function' ? version : () => version;
  const list = runs || [], byRun = new Map(list.map(x => [x.id, x])), groups = new Map();
  // 后续跟着原图（最多往上找几层，防 from 绕圈）
  const rootOf = x => { let y = x; for (let i = 0; i < 8 && y.from && byRun.has(y.from); i++) y = byRun.get(y.from); return y; };
  for (const x of list) {
    const root = rootOf(x), how = runGroupHow(root, vOf(root), profiles), k = howKey(how);
    if (!groups.has(k)) groups.set(k, { key: k, how, runs: [] });
    groups.get(k).runs.push(x);
  }
  const mainKey = typeof version === 'function' ? null : howKey(versionHowOf(version, profiles));
  const own = g => g.runs.filter(x => !x.from).length;
  return [...groups.values()].map(g => ({ ...g, main: g.key === mainKey })).sort((a, b) => (b.main - a.main) || (own(b) - own(a)));
}
