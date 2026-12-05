// 一个模型全软件只认一个 id：模型档案的 id（app/defaults/models、数据文件夹 models/ 的文件名）。
// 以前三处各有写法，都在这里翻成档案 id（设计文档 docs/design/version-model.md 第三节）：
//   配方页：settings.模型、run.model 写的是名字或别名（「Seedream 5.5」「即梦 5.5」「NoobAI-XL 1.1 + 像素 LoRA（ComfyUI）」）
//   设定图、局部重绘：/api/draw/models 的 id，即梦写成 jimeng:<即梦里的模型名>（jimeng:seedream_5.5）
//   转换配方：step.model 写档案 id，即梦写 model: "jimeng" + jimengModel（没写 jimengModel = Seedream 5.5）
// 找法：先按 id、名字、别名比（大小写、空格不计较，和 core.js 的 modelProfile 一样）；对不上再松一点比：
// 去掉开头的「即梦 · 」、结尾的括号（「（ComfyUI）」「（花积分）」），不计较 _ - ·（seedream_5.5 = Seedream 5.5 = seedream-5.5）。
// 即梦的模型没建档案时（即梦新出的模型）返回 jimeng:<模型名>；别的对不上返回 ''。
// 普通脚本（页面按 index.html 的顺序加载）；后台的 app/model-caps.mjs 读同一个文件，两边一样。
const MODEL_REF_JIMENG_DEFAULT = 'seedream_5.5';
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
  return hit ? hit.id : jm ? 'jimeng:' + s : '';
}

// 一张出图是怎么出的：run.how = { model: 档案 id（即梦没建档案的是 jimeng:<模型名>）, loras?: [{ file: 模型文件 id, strength }], params?: { 改过的参数 } }
// （设计文档第三节方案 B「每张出图记一份当时的出法」）。配方页出图条出的图写 how；以前的图没有，读的时候推出来，不迁移旧数据：
//   模型：run.comfy.scheme（ComfyUI 出的记着方案 id）→ run.model → 这一版设置里的「模型」，都翻成档案 id
//   LoRA：run.comfy.loras（出图当时实际挂的和强度）；params 推不出来，给 {}
// 返回 { model, loras, params, derived }；derived = true 是推出来的。模型认不出来时 model 是 ''（照旧显示、照旧算分）
function runHowOf(run, version, profiles) {
  const x = run || {};
  if (x.how && typeof x.how === 'object' && x.how.model) {
    return { model: String(x.how.model), loras: Array.isArray(x.how.loras) ? x.how.loras : [], params: x.how.params && typeof x.how.params === 'object' ? x.how.params : {}, derived: false };
  }
  const ref = x.comfy?.scheme || x.model || version?.settings?.['模型'] || '';
  const loras = (x.comfy?.loras || []).filter(l => l && l.file).map(l => ({ file: String(l.file), strength: Number(l.strength) }));
  return { model: resolveModelRef(ref, profiles) || '', loras, params: {}, derived: true };
}
