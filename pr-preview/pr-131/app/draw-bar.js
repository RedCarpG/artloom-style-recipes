// ArtLoom 前端 · 出图条：选模型、LoRA 强度、比例 / 分辨率、张数、「改参数」、参考图 n/上限、主按钮，一个组件几处用
// （设计文档 docs/design/version-model.md 第三节「出图条」）。设定图「生成…」（sheets.js）、局部重绘（region.js）、配方页（recipe-draw.js）用，
// 转换配方的 AI 一步（convert.js）也用：「这次转哪张」那一行（只管这一次）、「改做法」里（存进做法）。
// 出图条按 /api/draw/models（局部重绘是 /api/region/models）每个模型带的 caps 画：
// 能挂 LoRA 的本地模型才有 LoRA 小标，在线模型才有分辨率，张数、参考图上限、能改的参数都照 caps。
// 页面只管提示词、参考图、出好的图存到哪，和报价 → 同意 → 出图的流程；选了什么用 drawBarBody 取，发给后台。
//   const bar = drawBarState(models, { model, ratio, need: { ratio, count }, params: [页面能传的参数], defaults: { denoise: 0.9 }, slot, optNote: m => 下拉里模型名后面的小字,
//     loraDefaults: m => { 模型文件 id: 强度 } | null（这个模型的 LoRA 默认不照方案时给：转换配方这一版写的；方案里没有的是加上的）, loraWord: '这一版' 或 m => 说法（提示里「方案里是 0.6」换成的说法）,
//     loraBody: 'scheme'（drawBarBody 的 loras 和方案比，不和 loraDefaults 比：后台不知道页面的默认时用，配方页照这一版的默认出法） })
//     inline: ['denoise']（这几个参数不收进「改参数」，直接放第一行、写着默认值：局部重绘的改动幅度）
//   drawBarHtml(bar, { refs: 参考图张数（不显示写 null）, main: { attr, label, disabled, why }, before, after, note, busy })
//   drawBarBind(root, bar, what => …)：what = 'model'（换了模型）| 'value'（改了比例、张数、LoRA、参数）| 'view'（只是展开收起）
//   drawBarBody(bar) → { model, ratio, resolution, count, loras?: { 模型文件 id: 强度 }（方案里的只有改过的，0 = 这次不挂；「＋」加的都在）, params }
// LoRA 强度、参数改了只管这一批：不存进出图方案，后台记进出图记录。和默认不一样的标 .changed（黄框）。
// 「＋ LoRA」：GET /api/draw/loras 列装好的、和底模同一系的（app/schemes.mjs 的 loraChoices），挂上默认强度取 LoRA 档案写的；
// 每个方案问一次就记着（DB_LORA_CHOICES），换了模型、加的 LoRA 不跟过去。
// 普通脚本（不是模块），用 core.js 的 esc、LIB；加载顺序见 index.html。
'use strict';

const DB_RATIOS = ['16:9', '3:2', '4:3', '1:1', '3:4', '2:3', '9:16', '21:9'];
// 「改参数」里的项（顺序照 app/model-caps.mjs 的 PARAM_KEYS）：模型能改（caps.params）且页面能传（opts.params）的才列
const DB_PARAMS = {
  // 正向提示词只给本地模型、页面要了的（配方页）：改了的一批出图组上能「另存成新的一版」
  prompt: { name: '正向提示词', text: true, rows: 4, tip: '仅对本批生效；改了的那批出图可以另存为新的一版' },
  negative: { name: '负向提示词', text: true, tip: '需要排除的内容，英文标签' },
  seed: { name: 'seed', min: 0, step: 1, tip: '不填 = 每张随机；固定了张数多于 1 张时往上加 1' },
  steps: { name: '步数', min: 1, max: 150, step: 1, tip: '不填照工作流' },
  cfg: { name: 'CFG', min: 0, max: 30, step: 0.5, tip: '不填照工作流' },
  denoise: { name: '改动幅度', min: 0.05, max: 1, step: 0.05, tip: '0.9 几乎整块重画；想保留原来的形状、只改细节调到 0.5～0.7' },
  refWeight: { name: '参考图强度', min: 0, max: 2, step: 0.05, tip: '0.5～0.8 常用；越大越像参考图。没有参考图时不起作用' },
  refStart: { name: '参考图起始', min: 0, max: 1, step: 0.05, tip: '从第几成步数起接参考图；参考图比例和要出的图一样时写 0' },
};
// 选模型的下拉框（出图条、新建配方、修图、写提示词都用它）：分「本地模型（不花钱）」「在线模型（花积分）」，没建档案的即梦模型另放一组「其它即梦模型」。
// value：选项的值；selected(m)；note(m)：名字后面的小字
// 在线模型的报价、按报价出（即梦按积分，在线接口按钱）：出图条、设定图、局部重绘、对话卡片都用
const isApiModel = m => m?.engine === 'api';
// 给人看的价钱：「8 积分」「约 $0.05」「按用量计费」（和 app/providers.mjs 的 quoteText 一样的算法）
function priceText(q) {
  if (q?.engine !== 'api') return `${q?.credits ?? '?'} 积分`;
  if (!q.known) return '按用量计费';
  const sign = { USD: '$', CNY: '¥' }[q.currency], n = Number(q.total.toFixed(q.total < 0.1 ? 3 : 2));
  return `约 ${sign ? sign + n : `${n} ${q.currency}`}`;
}
const drawPriceLabel = q => q?.kind === 'rig' ? `绑定骨骼（${priceText(q)}）` : q?.kind === '3d' ? `生成 3D 模型（${priceText(q)}）` : q?.kind === 'video' ? `生成视频（${priceText(q)}）` : q?.engine === 'api' ? `出图（${priceText(q)}）` : `出图（最多 ${priceText(q)}）`;
// 点了「出图」= 同意这份报价：即梦带同意的积分上限，在线接口带 approve
const resumeBody = (resume, q) => q?.engine === 'api' ? { resume, approve: true } : { resume, maxCredits: q?.credits };
// 看过报价又改了设置：停手一会儿自动重新报价（不花钱），不用再点一次「报价」；出图还是要点。
// 报价时出图条锁着，所以等 REQUOTE_MS，连着改两三项只报一次。run 自己查还能不能报（窗口关了、换成本地模型就不报）
const REQUOTE_MS = 1200;
let requoteTimer = 0;
const requoteStop = () => clearTimeout(requoteTimer);
function requoteSoon(run) { requoteStop(); requoteTimer = setTimeout(run, REQUOTE_MS); }
const modelKindOf = m => m.kind || (m.engine === 'comfyui' || m.comfy?.workflow || m.img2img?.workflow ? 'local' : 'online');
function modelOptions(models, { value = m => m.id, selected = () => false, note } = {}) {
  const other = m => modelKindOf(m) === 'online' && /^jimeng:/.test(m.id || '') && !m.profile;
  const groups = [['本地模型（免费）', m => modelKindOf(m) === 'local'], ['在线模型（花积分）', m => modelKindOf(m) === 'online' && !other(m) && !isApiModel(m)], ['其它即梦模型', other], ['在线模型（使用自己的密钥，按量计费）', isApiModel]];
  return groups.map(([label, is]) => { const g = models.filter(is); return g.length ? `<optgroup label="${label}">${g.map(m => `<option value="${esc(value(m))}" ${selected(m) ? 'selected' : ''}>${esc(modelLabel(m, 'long'))}${(n => n ? '　' + esc(n) : '')(note?.(m))}</option>`).join('')}</optgroup>` : ''; }).join('');
}
const dbRatioVal = r => { const [a, b] = String(r).split(':').map(Number); return Math.log(a / b); };
const dbNear = (list, r) => list.reduce((x, y) => Math.abs(dbRatioVal(y) - dbRatioVal(r)) < Math.abs(dbRatioVal(x) - dbRatioVal(r)) ? y : x);

// 一个模型的能力：/api/draw/models 带的 caps（app/model-caps.mjs），没有的旧字段（ratios、countMin……）照认
function drawBarCaps(m) {
  const c = m?.caps || {};
  const local = (c.kind || m?.kind) === 'local' || (c.engine || m?.engine) === 'comfyui';
  const count = c.count || (m?.countMin ? [m.countMin, m.countMax || m.countMin] : null);
  return { local, maxRefs: c.maxRefs ?? m?.maxRefs ?? null, ratios: c.ratios || m?.ratios || null,
    resolutions: c.resolutions || m?.resolutions || null, defaultResolution: c.defaultResolution || m?.defaultResolution || null,
    count, params: c.params || [], loras: !!c.loras, durations: c.durations || null, defaultDuration: c.defaultDuration || null, audio: c.audio || false, frames: c.frames || 0,
    textures: c.textures || null, faces: c.faces || null, views: c.views || '', family: c.family || '', text: c.text !== false, privacy: c.privacy || null }; // 3D 模型（创作页）
}
// 出图方案里挂的 LoRA（默认强度）：模型档案的组成（LIB.models[]._parts，和配方页的 LoRA 强度框同一份）；
// 局部重绘这类操作在档案里写了 loras: false 的不挂
// 这个模型在这里能不能挂 LoRA：能力里能挂，页面这个操作（局部重绘这类）档案里没写 loras: false
function drawBarCanLora(bar, m = drawBarModel(bar)) {
  if (!m || !drawBarCaps(m).loras) return false;
  const prof = (typeof LIB !== 'undefined' && LIB?.models || []).find(p => p.id === (m.profile || m.id));
  return !(bar.opts.slot && prof?.operations?.[bar.opts.slot]?.loras === false);
}
// own = false：只看方案的（不套页面给的 loraDefaults），loraBody: 'scheme' 时算「和方案比改了什么」用
function drawBarDefaultLoras(bar, m = drawBarModel(bar), own = true) {
  if (!drawBarCanLora(bar, m)) return [];
  const prof = (typeof LIB !== 'undefined' && LIB?.models || []).find(p => p.id === (m.profile || m.id));
  if (!prof) return [];
  const ls = (prof._parts?.loras || []).filter(l => l.from !== 'workflow' && l.id)
    .map(l => ({ id: l.id, name: l.short || l.name || l.id, file: l.name || l.id, strength: Number(l.strength ?? 1) }));
  // 页面给了这个模型自己的默认（转换配方这一版写的 LoRA 强度）：方案里有的换强度，没有的接在后面
  for (const [id, v] of Object.entries((own && bar.opts.loraDefaults?.(m)) || {})) {
    const l = ls.find(x => x.id === id);
    if (l) l.strength = Number(v);
    else { const f = (typeof LIB !== 'undefined' && LIB?.modelFiles || []).find(x => x.id === id); ls.push({ id, name: f?.short || f?.name || id, file: f?.name || id, strength: Number(v) }); }
  }
  return ls;
}

// 「＋ LoRA」能挑的：方案 id → { list, checked } | { loading } | { error }
const DB_LORA_CHOICES = {};
const dbProfileId = m => m?.profile || m?.id || '';
function drawBarLoraChoices(bar, done) {
  const m = drawBarModel(bar), id = dbProfileId(m);
  if (!drawBarCanLora(bar, m) || !id || DB_LORA_CHOICES[id] || typeof api !== 'function') return DB_LORA_CHOICES[id] || null;
  DB_LORA_CHOICES[id] = { loading: true };
  api('GET', '/api/draw/loras?model=' + encodeURIComponent(id))
    .then(d => { DB_LORA_CHOICES[id] = { list: d.loras || [], checked: !!d.checked }; }, e => { DB_LORA_CHOICES[id] = { error: e.message }; })
    .finally(() => done?.());
  return DB_LORA_CHOICES[id];
}
function drawBarState(models, opts = {}) {
  const bar = { models: models || [], model: '', ratio: opts.ratio || '1:1', resolution: '', count: 1, loras: {}, added: [], params: {},
    open: (() => { try { return localStorage.getItem('drawBarOpen') === '1'; } catch { return false; } })(),
    opts: { need: {}, params: [], defaults: {}, ...opts } };
  bar.model = (bar.models.find(m => m.id === opts.model) || bar.models[0])?.id || '';
  drawBarFit(bar);
  return bar;
}
const drawBarModel = bar => bar.models.find(m => m.id === bar.model) || null;
// 换了模型（或页面按参考图换了比例）后：比例、分辨率、张数不在这个模型的范围里就换成最接近的。hiRes：选最高一档分辨率
function drawBarFit(bar, { hiRes = false } = {}) {
  const m = drawBarModel(bar);
  if (!m) return bar;
  const c = drawBarCaps(m), rs = c.ratios || DB_RATIOS;
  if (!rs.includes(bar.ratio)) bar.ratio = dbNear(rs, bar.ratio);
  if (c.resolutions?.length && (hiRes || !c.resolutions.includes(bar.resolution))) bar.resolution = hiRes ? c.resolutions.at(-1) : (c.defaultResolution || c.resolutions[0]);
  if (c.count) bar.count = Math.min(c.count[1], Math.max(c.count[0], bar.count || c.count[0]));
  else bar.count = 1;
  // 视频模型（创作页）：时长、声音
  if (c.durations && !c.durations.includes(bar.duration)) bar.duration = bar.duration ? c.durations.reduce((a, b) => Math.abs(b - bar.duration) < Math.abs(a - bar.duration) ? b : a) : c.defaultDuration || c.durations[0];
  // 3D 模型（创作页）：贴图、面数（0 = 自动）
  if (c.textures && !c.textures.some(t => t.id === bar.texture)) bar.texture = m.caps.defaultTexture;
  if (bar.faces && !(c.faces && bar.faces >= c.faces.min && bar.faces <= c.faces.max)) bar.faces = 0;
  return bar;
}
// 换模型：LoRA 改动不跟过去（每个方案的 LoRA 不一样），参数只留新模型也能改的
function drawBarSetModel(bar, id) {
  bar.model = id; bar.loras = {}; bar.added = [];
  const keep = drawBarParamKeys(bar);
  for (const k of Object.keys(bar.params)) if (!keep.includes(k)) delete bar.params[k];
  return drawBarFit(bar);
}
const drawBarParamKeys = bar => { const m = drawBarModel(bar); if (!m) return []; const c = drawBarCaps(m);
  return Object.keys(DB_PARAMS).filter(k => bar.opts.params.includes(k) && (c.params.includes(k) || (k === 'prompt' && c.local))); };
const dbParamDefault = (bar, k) => bar.opts.defaults?.[k];
const dbParamSet = (bar, k) => { const v = bar.params[k]; return v != null && String(v).trim() !== ''; };
const dbParamChanged = (bar, k) => dbParamSet(bar, k) && (DB_PARAMS[k].text ? String(bar.params[k]).trim() !== String(dbParamDefault(bar, k) ?? '').trim() : Number(bar.params[k]) !== Number(dbParamDefault(bar, k)));
const drawBarEdited = bar => drawBarParamKeys(bar).filter(k => dbParamChanged(bar, k));
// 这一批和默认（这一版的）不一样的地方，给人看的名字：LoRA、改过的参数；页面给了 bar.def（{ ratio, resolution }）时也算比例、分辨率
function drawBarChanges(bar) {
  const m = drawBarModel(bar), c = drawBarCaps(m), out = [];
  const ls = drawBarDefaultLoras(bar, m), lora = l => l.id in bar.loras && Number(bar.loras[l.id]) !== l.strength;
  for (const l of ls) if (lora(l)) out.push(l.name);
  if (drawBarCanLora(bar, m)) out.push(...bar.added.map(l => l.name));
  if (bar.def?.ratio && bar.opts.need.ratio && bar.ratio !== bar.def.ratio && (c.ratios || DB_RATIOS).includes(bar.def.ratio)) out.push('比例');
  if (bar.def?.resolution && !c.local && bar.resolution !== bar.def.resolution && c.resolutions?.includes(bar.def.resolution)) out.push('分辨率');
  return [...out, ...drawBarEdited(bar).map(k => DB_PARAMS[k].name)];
}
// 都改回默认（↺「改回这一版的」）；模型、张数不动。页面预填进框里的正向、负向提示词也填回去
function drawBarReset(bar) {
  bar.loras = {}; bar.added = []; bar.params = {};
  for (const k of ['prompt', 'negative']) if (bar.opts.defaults?.[k] != null) bar.params[k] = bar.opts.defaults[k];
  if (bar.def?.ratio) bar.ratio = bar.def.ratio;
  if (bar.def?.resolution) bar.resolution = bar.def.resolution;
  return drawBarFit(bar);
}
// 参考图超了：返回原因（主按钮变灰、title 写它），没超 ''
function drawBarBlocked(bar, refs) {
  const m = drawBarModel(bar), max = m ? drawBarCaps(m).maxRefs : null;
  return refs != null && max != null && refs > max ? `${modelLabel(m)} 最多 ${max} 张参考图，现在 ${refs} 张` : '';
}
// 发给后台的：只放这个模型能用的
function drawBarBody(bar) {
  const m = drawBarModel(bar), c = drawBarCaps(m);
  const out = { model: bar.model, ratio: bar.ratio, count: bar.count };
  if (!c.local && c.resolutions?.length) out.resolution = bar.resolution;
  if (c.durations) Object.assign(out, { duration: bar.duration, audio: c.audio === 'optional' ? bar.audio !== false : !!c.audio });
  if (c.textures) Object.assign(out, { texture: bar.texture, ...(bar.faces ? { faces: bar.faces } : {}) });
  const ls = drawBarDefaultLoras(bar, m), lo = {};
  if (bar.opts.loraBody === 'scheme') { // 后台只认方案：页面给的默认（配方这一版记的默认出法）和方案不一样的也要传
    const scheme = drawBarDefaultLoras(bar, m, false);
    for (const l of ls) { const v = l.id in bar.loras ? Number(bar.loras[l.id]) : l.strength; if (v !== (scheme.find(x => x.id === l.id)?.strength ?? 0)) lo[l.id] = v; }
  } else for (const l of ls) if (l.id in bar.loras && Number(bar.loras[l.id]) !== l.strength) lo[l.id] = Number(bar.loras[l.id]);
  if (drawBarCanLora(bar, m)) for (const l of bar.added) { const v = Number(bar.loras[l.id] ?? l.strength); if (v !== 0) lo[l.id] = v; }
  if (Object.keys(lo).length) out.loras = lo;
  const ps = {};
  for (const k of drawBarParamKeys(bar)) if (dbParamSet(bar, k)) ps[k] = DB_PARAMS[k].text ? String(bar.params[k]) : Number(bar.params[k]);
  if (Object.keys(ps).length) out.params = ps;
  return out;
}
// 记进出图记录、给人看的一句：「NoobAI + 像素 0.6」这样的（LoRA 改过的写实际用的）
function drawBarLabel(bar) {
  const m = drawBarModel(bar);
  if (!m) return '';
  const ls = [...drawBarDefaultLoras(bar, m), ...(drawBarCanLora(bar, m) ? bar.added : [])].map(l => ({ ...l, strength: l.id in bar.loras ? Number(bar.loras[l.id]) : l.strength })).filter(l => l.strength !== 0);
  return [modelLabel(m), ...ls.map(l => `${l.name} ${l.strength}`)].join(' + ');
}

// compact：只画一行「模型 · 比例 · 分辨率 · 张数 · note · 改了 N 项 ↺ · before 主按钮 after」（配方页顶上的出图条），LoRA、改参数在完整的那条里改；
// hide: ['model', 'count']：完整的那条不画模型、张数（配方页「改设置」里：选模型只在顶上那一行）。
// 两条用同一个 bar 状态，一边改了另一边重画就跟上。不给 compact 时和以前一样
function drawBarHtml(bar, { refs = null, main = null, before = '', after = '', note = '', busy = false, compact = false, hide = [] } = {}) {
  const m = drawBarModel(bar), c = drawBarCaps(m), dis = busy ? 'disabled' : '';
  const groups = modelOptions(bar.models, { selected: x => x.id === bar.model, note: bar.opts.optNote });
  const sel = (attr, name, list, cur, tip = '', changed = false) => `<label class="small"${tip ? ` title="${esc(tip)}"` : ''}>${name} <select ${attr} ${changed ? 'class="changed"' : ''} ${dis}>${list.map(v => `<option ${String(v) === String(cur) ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>`;
  // LoRA 小标：名字 强度 ×；方案里的去掉了留一个灰的「↺」挂回去，「＋」加的点 × 就拿掉；最后一个「＋」挑装好的 LoRA
  const canLora = drawBarCanLora(bar, m), ls = drawBarDefaultLoras(bar, m), added = canLora ? bar.added : [];
  const loraTag = (l, extra) => {
    const v = l.id in bar.loras ? Number(bar.loras[l.id]) : l.strength, off = v === 0, changed = extra || v !== l.strength, word = (typeof bar.opts.loraWord === 'function' ? bar.opts.loraWord(m) : bar.opts.loraWord) || '方案里';
    if (off && !extra) return `<span class="db-lora off${l.strength !== 0 ? ' changed' : ''}" title="${esc(l.file)}：${l.strength !== 0 ? `这一批不挂（${word}是 ${l.strength}）` : `${word}不挂`}"><s>${esc(l.name)}</s><button type="button" class="db-x" data-dbloraon="${esc(l.id)}" title="${l.strength !== 0 ? `重新添加（${l.strength}）` : '挂上（强度 1）'}" ${dis}>↺</button></span>`;
    const tip = extra ? `${l.file}：${word}没有，这一批加上（LoRA 自带的强度是 ${l.strength}）${l.trigger?.length ? `；触发词 ${l.trigger.join(', ')}` : ''}` : `${l.file}：${word}是 ${l.strength}，改了仅对本批生效（写入出图记录）`;
    return `<span class="db-lora${changed ? ' changed' : ''}" title="${esc(tip)}"><span>${esc(l.name)}</span><input type="number" step="0.05" min="-2" max="2" value="${esc(v)}" data-dblora="${esc(l.id)}" aria-label="${esc(l.name)} 强度" ${dis}><button type="button" class="db-x" ${extra ? 'data-dbloradrop' : 'data-dbloraoff'}="${esc(l.id)}" title="${extra ? '拿掉' : '这一批不挂'}" ${dis}>×</button></span>`;
  };
  const ch = canLora ? DB_LORA_CHOICES[dbProfileId(m)] : null;
  const have = new Set([...ls, ...added].map(l => l.id)), pick = (ch?.list || []).filter(l => !have.has(l.id));
  const plus = !canLora ? '' : !ch || ch.loading ? `<button type="button" class="db-plus" disabled title="正在读取已安装的 LoRA">＋</button>`
    : ch.error ? `<button type="button" class="db-plus" disabled title="${esc('无法读取已安装的 LoRA：' + ch.error)}">＋</button>`
    : !pick.length ? `<button type="button" class="db-plus" disabled title="${esc(ch.list.length ? '已安装的、和底模同一系的 LoRA 均已添加' : '没有已安装的、和底模同一系的 LoRA（在「模型」页登记、下载）')}">＋</button>`
    : `<select class="db-plus" data-dbloraadd title="${esc(`添加已安装的、和底模同一系的 LoRA，仅对本批生效${ch.checked ? '' : '（未找到本机 ComfyUI，无法确认安装情况，已登记的全部列出）'}`)}" aria-label="加 LoRA" ${dis}><option value="">＋</option>${pick.map(l => `<option value="${esc(l.id)}" title="${esc(l.file + (l.trigger?.length ? `；触发词 ${l.trigger.join(', ')}` : ''))}">${esc(l.name)} ${esc(l.strength)}</option>`).join('')}</select>`;
  const loraHtml = ls.length || added.length || plus ? `<span class="db-loras"><span class="small muted">LoRA</span>${ls.map(l => loraTag(l, false)).join('')}${added.map(l => loraTag(l, true)).join('')}${plus}</span>` : '';
  const counts = c.count && c.count[1] > c.count[0] ? Array.from({ length: c.count[1] - c.count[0] + 1 }, (_, i) => c.count[0] + i) : null;
  const block = drawBarBlocked(bar, refs);
  const mainBtn = main ? `<button type="button" class="btn primary" ${main.attr} ${main.disabled || block ? 'disabled' : ''} title="${esc(block || main.why || '')}">${esc(main.label)}</button>` : '';
  const refsHtml = refs != null && m ? `<span class="db-refs small${block ? ' over' : ''}" title="${esc(block || (c.maxRefs != null ? `这个模型最多 ${c.maxRefs} 张参考图` : '参考图张数'))}">参考图 ${refs}${c.maxRefs != null ? '/' + c.maxRefs : ''}</span>` : '';
  const diff = drawBarChanges(bar), word0 = typeof bar.opts.loraWord === 'function' ? '这一版的' : '默认';
  const diffHtml = diff.length ? `<span class="db-diff"><span class="state-chip" data-state="busy" title="仅对本批生效，和默认不一样：${esc(diff.join('、'))}">改了 ${diff.length} 项</span><button type="button" class="db-x" data-dbreset title="改回${word0}" aria-label="改回${word0}" ${dis}>↺</button></span>` : '';
  const ratioHtml = bar.opts.need.ratio ? sel('data-dbratio', '比例', c.ratios || DB_RATIOS, bar.ratio, '', diff.includes('比例')) : '';
  const resHtml = !c.local && c.resolutions?.length ? sel('data-dbres', '分辨率', c.resolutions, bar.resolution, '', diff.includes('分辨率')) : '';
  const lenHtml = !c.durations ? '' : `<label class="small">时长 <select data-dbduration ${dis}>${c.durations.map(v => `<option value="${v}" ${v === bar.duration ? 'selected' : ''}>${v} 秒</option>`).join('')}</select></label>`
    + (c.audio === 'optional' ? `<label class="small db-check"><input type="checkbox" data-dbaudio ${bar.audio !== false ? 'checked' : ''} ${dis}> 生成声音</label>` : `<span class="small muted">${c.audio ? '自带声音' : '无声音'}</span>`);
  const solidHtml = !c.textures ? '' : `<label class="small">贴图 <select data-dbtexture ${dis}>${c.textures.map(t => `<option value="${t.id}" ${t.id === bar.texture ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>`
    + (c.faces ? `<label class="small" title="面数越少，文件越小、越适合实时渲染；自动则由模型决定。之后要绑定骨骼的，请选 3 万面左右：Tripo 绑定骨骼最多支持 10 万面">面数 <select data-dbfaces ${dis}><option value="0">自动</option>${FACES_3D.filter(n => n >= c.faces.min && n <= c.faces.max).map(n => `<option value="${n}" ${n === bar.faces ? 'selected' : ''}>${facesText(n)}</option>`).join('')}</select></label><span class="muted small">绑定骨骼需 10 万面以内</span>` : '');
  if (compact) return `<div class="draw-bar compact" data-drawbar>
    <div class="db-row"><label class="small">模型 <select data-dbmodel ${dis}>${groups}</select></label>${ratioHtml}${resHtml}
      ${bar.opts.need.count && counts ? sel('data-dbcount', '张数', counts, bar.count) : m ? `<span class="small muted">${bar.count} 张</span>` : ''}${note}${diffHtml}
      <span class="acts">${before}${mainBtn}${after}</span></div></div>`;
  const allKeys = drawBarParamKeys(bar), inl = bar.opts.inline || [], keys = allKeys.filter(k => !inl.includes(k));
  const field = k => {
    const p = DB_PARAMS[k], v = bar.params[k] ?? (inl.includes(k) ? dbParamDefault(bar, k) : null) ?? '', d = dbParamDefault(bar, k), cls = dbParamChanged(bar, k) ? 'changed' : '';
    if (p.text) return `<label class="db-prow"><span>${p.name}</span><textarea rows="${p.rows || 2}" data-dbparam="${k}" class="${cls}" placeholder="${esc(d ?? '不填照工作流')}" title="${esc(p.tip)}" ${dis}>${esc(v)}</textarea></label>`;
    return `<label class="small" title="${esc(p.tip)}">${p.name} <input type="number" data-dbparam="${k}" class="${cls}" ${p.min != null ? `min="${p.min}"` : ''} ${p.max != null ? `max="${p.max}"` : ''} step="${p.step}" value="${esc(v)}" placeholder="${esc(d ?? '默认')}" ${dis}></label>`;
  };
  const paramsHtml = keys.length ? `<button type="button" class="db-toggle" data-dbtoggle aria-expanded="${bar.open}" title="${bar.open ? '收起' : '出图前临时改这些，仅对本批生效'}">改参数</button>` : '';
  const body = keys.length && bar.open ? `<div class="db-params">${keys.filter(k => DB_PARAMS[k].text).map(field).join('')}
    <div class="db-nums">${keys.filter(k => !DB_PARAMS[k].text).map(field).join('')}</div></div>` : '';
  return `<div class="draw-bar" data-drawbar>
    <div class="db-row">${hide.includes('model') ? '' : `<label class="small">模型 <select data-dbmodel ${dis}>${groups}</select></label>`}${note}${allKeys.filter(k => inl.includes(k)).map(field).join('')}${loraHtml}
      ${ratioHtml}${resHtml}${lenHtml}${solidHtml}
      ${!hide.includes('count') && bar.opts.need.count && counts ? sel('data-dbcount', '张数', counts, bar.count) : ''}
      <span class="acts">${before}${mainBtn}${after}</span></div>
    ${paramsHtml || refsHtml || diffHtml ? `<div class="db-row2">${paramsHtml}${diffHtml}<span class="sp"></span>${refsHtml}</div>` : ''}${body}</div>`;
}

function drawBarBind(root, bar, cb) {
  const box = root.querySelector('[data-drawbar]');
  if (!box) return;
  const $ = q => box.querySelector(q), $$ = q => [...box.querySelectorAll(q)];
  const on = (el, ev, f) => { if (el) el[ev] = f; };
  on($('[data-dbmodel]'), 'onchange', e => { drawBarSetModel(bar, e.target.value); cb('model'); });
  on($('[data-dbratio]'), 'onchange', e => { bar.ratio = e.target.value; cb('value'); });
  on($('[data-dbres]'), 'onchange', e => { bar.resolution = e.target.value; cb('value'); });
  on($('[data-dbduration]'), 'onchange', e => { bar.duration = +e.target.value; cb('value'); });
  on($('[data-dbtexture]'), 'onchange', e => { bar.texture = e.target.value; cb('value'); });
  on($('[data-dbfaces]'), 'onchange', e => { bar.faces = +e.target.value; cb('value'); });
  on($('[data-dbaudio]'), 'onchange', e => { bar.audio = e.target.checked; cb('value'); });
  on($('[data-dbcount]'), 'onchange', e => { bar.count = +e.target.value; cb('value'); });
  const def = id => drawBarDefaultLoras(bar).find(l => l.id === id) || bar.added.find(l => l.id === id);
  $$('[data-dblora]').forEach(i => i.onchange = () => {
    const id = i.dataset.dblora, v = Number(i.value), d = def(id);
    if (!Number.isFinite(v) || v < -2 || v > 2) { i.value = id in bar.loras ? bar.loras[id] : d?.strength; return; }
    if (d && v === d.strength && !bar.added.includes(d)) delete bar.loras[id]; else bar.loras[id] = v;
    cb('value');
  });
  $$('[data-dbloraoff]').forEach(b => b.onclick = () => { bar.loras[b.dataset.dbloraoff] = 0; cb('value'); });
  $$('[data-dbloraon]').forEach(b => b.onclick = () => { const id = b.dataset.dbloraon; if (def(id)?.strength === 0) bar.loras[id] = 1; else delete bar.loras[id]; cb('value'); });
  $$('[data-dbloradrop]').forEach(b => b.onclick = () => { const id = b.dataset.dbloradrop; bar.added = bar.added.filter(l => l.id !== id); delete bar.loras[id]; cb('value'); });
  on($('[data-dbloraadd]'), 'onchange', e => {
    const l = (DB_LORA_CHOICES[dbProfileId(drawBarModel(bar))]?.list || []).find(x => x.id === e.target.value);
    if (!l || bar.added.some(x => x.id === l.id)) return;
    bar.added.push({ id: l.id, name: l.name, file: l.file || l.id, strength: Number(l.strength ?? 1), trigger: l.trigger || [] });
    cb('value');
  });
  // 能挂 LoRA 的模型：问一次装了哪些，问到了再画一次（「＋」变成能挑的）
  drawBarLoraChoices(bar, () => cb('view'));
  on($('[data-dbtoggle]'), 'onclick', () => { bar.open = !bar.open; try { localStorage.setItem('drawBarOpen', bar.open ? '1' : '0'); } catch { /* 存不了就算了 */ } cb('view'); });
  on($('[data-dbreset]'), 'onclick', () => { drawBarReset(bar); cb('value'); });
  $$('[data-dbparam]').forEach(i => i.onchange = () => { bar.params[i.dataset.dbparam] = i.value; cb('value'); });
}
