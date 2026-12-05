// ArtLoom 前端 · 配方页出图：换参考图、动作分组、打分按钮、模型标签和提示词、ComfyUI 出图框、即梦出图框、进度条（drawProgressHtml）
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 配方页的交互 ----------
// 换图时能挑的图：角色按「共用 / 当前造型 / 素体 / 其他造型」分组，风格就一组
function swapCandidates(r, file) {
  const groups = [];
  const add = (title, card, list) => { const items = list.map(f => ({ rel: `${card._dir}/${f.file}`, note: f.note || f.file.split('/').pop() })); if (items.length) groups.push({ title, items }); };
  if (file.startsWith('characters/')) {
    const c = charOf(r); if (!c) return groups;
    const up = c.refs || [], fo = c._folderRefs || [];
    const of = id => [...up.filter(f => (f.look || null) === id), ...fo.filter(f => id === null ? !f.sub : f.sub && f.look === id)];
    const looks = looksOf(c);
    const cur = looks.find(l => l.id === r.look);
    if (cur) add(`当前造型：${cur.name}`, c, of(cur.id));
    add('共用', c, of(null));
    for (const l of looks) if (l !== cur) add(`${l.name}（${KIND_WORD[l.kind] || ''}）`, c, of(l.id));
  } else {
    const s = styleOf(r); if (s) add('风格参考图', s, allRefs(s));
  }
  return groups;
}

// 一版里的几个动作（或别的变体）：extras 里写了 variant: true 的，或者名字以「动作、姿势、构图」开头的；
// 「可选：加道具」「写实度还不够时」这种补充说明不算。名字取到第一个「：」或括号前，主提示词算一个（variant 为空）
// 一版里的几个替换段（动作B、视角C…）：写了 variant 就按它；没写的，名字以动作、视角这类词开头，或者是「短名字 + 大写字母 + ：」都算
const isVariant = e => e.variant ?? (L => /^(动作|姿势|构图|视角|镜头|机位|表情|pose|angle)/i.test(L) || /^[^\s：:（(]{1,6}[A-Z]\s*[：:（(]/.test(L))(String(e.label || ''));
function variantsOf(v) {
  return (v?.extras || []).filter(isVariant).map(e => ({ id: e.label.split(/[：:（(]/)[0].trim(), label: e.label })).filter(x => x.id);
}
function variantGroups(v, rs) {
  const list = variantsOf(v);
  if (!list.length && !rs.some(x => x.variant)) return null;
  const ids = ['', ...list.map(x => x.id)];
  for (const x of rs) if (x.variant && !ids.includes(x.variant)) ids.push(x.variant);
  return ids.map(id => ({ id, label: list.find(x => x.id === id)?.label || '', ...runStats(rs.filter(x => (x.variant || '') === id)) }));
}
// 我打的分（score）和 AI 打的分（aiScore）分开统计
function runStats(rs) {
  const avgOf = key => { const v = scoredRuns(rs).map(x => x[key]).filter(n => n != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10 : null; };
  return { runs: rs, fixed: rs.length - rawRuns(rs).length, unscored: rs.filter(x => x.score == null).length, avg: avgOf('score'),
    aiUnscored: rs.filter(x => x.aiScore == null).length, aiAvg: avgOf('aiScore') };
}
const statsText = g => !g.runs.length ? '0 张' : `${g.runs.length} 张`
  + ` · 我的平均分：${g.avg != null ? g.avg : '还没评'}${g.avg != null && g.unscored ? `（${g.unscored} 张待评）` : ''}`
  + ` · AI 平均分：${g.aiAvg != null ? g.aiAvg : '还没评'}${g.aiAvg != null && g.aiUnscored ? `（${g.aiUnscored} 张待评）` : ''}`
  + (g.fixed ? ` · 平均分不算修过的 ${g.fixed} 张` : '')
  + (offNote(g.runs) ? ` · ${offNote(g.runs)}` : '');
// 「让 AI 打分」：有 AI 还没打的就只打那几张，都打过了就全部重打
const scoreShow = (ver, todo, variant) => todo.length === 1
  ? `让 AI 给 ${todo[0].version}${todo[0].variant ? ' · ' + todo[0].variant : ''} · ${todo[0].id} 打分`
  : `让 AI 给 ${ver}${variant ? ' · ' + variant : ''} 的 ${todo.length} 张出图打分`;
// 要发给 AI 看的图：从别的图改来的（修手、修脸），把原图也附上对比
const parentOf = (r, x) => x.from ? byId(r.runs || [], x.from) : null;
const scoreImages = (r, todo) => [...new Set(todo.flatMap(x => [x, parentOf(r, x)].filter(Boolean).map(y => `${r._dir}/${y.file}`)))];
// 配方用途是设定图（三视图、素体、表情差分）时换一套细则（score-rules.js）：几个视图对不对得上、左右有没有画反
const sheetKindOf = (r, ver, todo = []) => SheetRules.kindOf(r, byId(r.versions || [], ver), todo);
const sheetTip = k => k ? ` title="按${SheetRules.NAMES[k]}的细则打：几个视图对不对得上、左右有没有画反${k === 'base-body' ? '、有没有画成衣服' : ''}"` : '';
// 点了先问一句（防误触，打分要开新对话、花用量）：给哪几张打、大概花多少。用量按以往 Sonnet 打分算的（4～8 张一次约 10～35 万 tokens）
const scoreConfirm = (r, todo) => (extra => JSON.stringify({
  title: todo.length === 1 ? `让 AI 给 ${todo[0].id} 打分？` : `让 AI 给这 ${todo.length} 张打分？`,
  text: `要打分的：${todo.map(x => x.id).join('、')}${extra ? `（另附 ${extra} 张原图对比）` : ''}\n会开一段新对话，把图发给 AI 看。按以往，一次大约用 10～35 万 tokens，算在你的订阅用量里。`,
}))(scoreImages(r, todo).length - todo.length);
// 按钮上只记打哪几张（data-aiscore）；发给 AI 的长长一段话、确认框的字、要附的图，点的时候才拼（fillAiScore，chat.js 点击时调）。
// 以前每张出图卡都嵌着一整段打分细则，配方页一大半的 HTML 是它，出图越多页面越慢
const aiScoreBtn = (r, ver, todo, variant, text) => `<button class="btn"${sheetTip(sheetKindOf(r, ver, todo))} data-aiscore="${esc(JSON.stringify({ r: r.id, v: ver, ids: todo.map(x => x.id), variant }))}" data-askclaude data-askfresh data-askcrops data-askblind>${text}</button>`;
function fillAiScore(b) {
  let a; try { a = JSON.parse(b.dataset.aiscore); } catch { return; }
  const r = byId(LIB.recipes || [], a.r);
  const todo = r ? a.ids.map(id => byId(r.runs || [], id)).filter(Boolean) : [];
  if (!todo.length) return;
  if (isConvert(r)) return fillConvertScore(b, r, todo); // 转换配方：每张看原图和结果一对（convert.js）
  const k = sheetKindOf(r, a.v, todo);
  Object.assign(b.dataset, {
    askconfirm: scoreConfirm(r, todo),
    askshow: scoreShow(a.v, todo, a.variant) + (k ? `（按${SheetRules.NAMES[k]}细则）` : ''),
    askimages: JSON.stringify(scoreImages(r, todo)),
    askclaude: scoreAsk(r, a.v, todo, a.variant),
  });
}
// 一次最多发 16 张图（和 chat.mjs 的 MAX_IMAGES 一样），多出来的会被悄悄丢掉：
// 分了动作的版本就请用户按动作分开打；没分动作的先打前 16 张
const SCORE_MAX = 16;
function scoreBtn(r, ver, g, variant) {
  if (!g.runs.length) return '';
  const todo = g.aiUnscored ? g.runs.filter(x => x.aiScore == null) : g.runs;
  const text = g.aiUnscored ? `让 AI 打分（${g.aiUnscored} 张）` : '让 AI 重新打分';
  if (todo.length <= SCORE_MAX) return aiScoreBtn(r, ver, todo, variant, text);
  if (g.variants) return `<span class="muted small" title="一次最多让 AI 看 ${SCORE_MAX} 张图">${todo.length} 张太多，请在下面按分支分开打</span>`;
  const more = g.aiUnscored ? `让 AI 打分（${todo.length} 张，这次先打 ${SCORE_MAX} 张）` : `让 AI 重新打分（这次先打前 ${SCORE_MAX} 张）`;
  return aiScoreBtn(r, ver, todo.slice(0, SCORE_MAX), variant, more);
}
// 出图的「好」「不好」分两栏写，存的时候还是一个 notes：「好：……\n不好：……」（AI 打分也按这个格式写）
// 旧的没写「好：」「不好：」的，整段放在「不好」那栏
function splitNotes(t = '') {
  t = String(t || '').trim();
  const m = t.match(/(?:^|[\s。；;，,])不好[：:]/);
  if (m) {
    const good = t.slice(0, m.index).replace(/^好[：:]\s*/, '').replace(/[\s。；;，,]+$/, '');
    return { good, bad: t.slice(m.index + m[0].length).trim() };
  }
  if (/^好[：:]/.test(t)) return { good: t.replace(/^好[：:]\s*/, ''), bad: '' };
  return { good: '', bad: t };
}
const joinNotes = (good, bad) => [good.trim() && `好：${good.trim()}`, bad.trim() && `不好：${bad.trim()}`].filter(Boolean).join('\n');
const notesHtml = (attr, n) => `<div class="notes2"><label><span class="good">好</span><textarea ${attr} data-half="good" placeholder="哪里对了">${esc(n.good)}</textarea></label>
  <label><span class="bad">不好</span><textarea ${attr} data-half="bad" placeholder="哪里不对，下次改版用">${esc(n.bad)}</textarea></label></div>`;
// 配方页的模型候选（「给别的模型写一份」、出图记录上的「模型」）：设置里勾了的出图模型（GET /api/draw/models 带的档案 id，
// 列表存在 sheets.js 的 drawModelsCache），加只能复制提示词的在线模型（Midjourney 这类没接出图命令的，设置里本来就勾不了）。
// 列表还没取到时照旧列全部档案（pageRecipe 取到了会重画一次）
const copyOnlyModel = m => !m.comfy?.workflow && !m.img2img?.workflow && toolOfModel(m)?.kind === 'online' && !toolOfModel(m)?.draw;
function recipeModels() {
  const all = (LIB.models || []).filter(m => !m._error);
  if (!drawModelsCache) return all;
  const ids = new Set(drawModelsCache.map(m => m.profile).filter(Boolean));
  return all.filter(m => ids.has(m.id) || copyOnlyModel(m));
}
// 出图卡片上的「模型」：默认跟这一版的设置，临时换了模型出的图在这里改
function modelSelect(r, x) {
  const def = byId(r.versions || [], x.version)?.settings?.['模型'] || '';
  const names = [...new Set([def, x.model, ...recipeModels().filter(m => !r.target || m.tool === r.target).map(m => m.name)].filter(Boolean))];
  if (!names.length) return '';
  return `<label class="small muted">模型 <select data-runmodel="${esc(x.id)}">${names.map(n => `<option value="${n === def ? '' : esc(n)}" ${n === (x.model || def) ? 'selected' : ''}>${esc(n)}${n === def ? '（这一版设置的）' : ''}</option>`).join('')}</select></label>`;
}
// 「设置」和「提示词」两块：跟着选中的模型走。点模型标签时只换这两块，不重画整页（整页重画图片会闪一下）
function renderPanels(r, v, vid) {
  const renders = versionRenders(v);
  const cur = renders.find(x => x.model === ui.render[`${r.id}/${vid}`]) || renders[0] || { main: true, settings: {}, prompt: '', extras: [] };
  curRenderModel = cur.main ? '' : cur.model;
  const prof = modelProfile(cur.settings?.['模型'] || cur.model);
  const checks = modelChecks({ ...v, settings: cur.settings, prompt: cur.prompt }, prof);
  // 模型标签单独一块放在「设置」上面：它管下面的设置和提示词两块，不只是提示词
  return `
    <div class="panel model-pick">${renderTabs(r, v, vid, renders, cur)}</div>

    <div class="panel"><h2><span class="n">2</span>设置</h2>
      <div class="kv">${Object.entries(cur.settings || {}).map(([k, val]) => `<span><b>${esc(k)}</b>${esc(val)}</span>`).join('')}</div>
      ${checks.length ? `<ul class="checks">${checks.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
      ${prof ? modelProfileHtml(prof) : ''}
    </div>

    <div class="panel"><h2><span class="n">3</span>提示词${renders.length > 1 ? ` <span class="muted small" style="font-weight:400">${esc(cur.model || '主提示词')}</span>` : ''}${cur.prompt ? `<span class="h2-copy"><button class="btn primary" data-copy="${esc(cur.prompt)}">复制${cur.negative ? '正向' : ''}提示词</button>${siteBtn(toolOfRecipe(r, prof))}</span>` : ''}</h2>
      ${cur.note ? `<p class="muted small" style="margin:0 0 8px">${esc(cur.note)}</p>` : ''}
      <div class="prompt"><pre>${esc(cur.prompt || '')}</pre></div>
      ${cur.prompt && missingTriggers(prof, cur.prompt).length ? `<p class="trig-warn small"><span class="warn">提示词里没有 LoRA 的触发词 <b>${esc(missingTriggers(prof, cur.prompt).join(', '))}</b></span>
        <button class="btn" data-addtrigger="${esc(missingTriggers(prof, cur.prompt).join(', '))}" data-trigmodel="${esc(cur.main ? '' : cur.model)}" title="加到这份提示词开头，存进配方">加到开头</button></p>` : ''}
      ${prof?.comfy?.workflow && cur.prompt ? comfyBoxHtml(r, vid, cur) : ''}
      ${cur.prompt && !prof?.comfy?.workflow && (r.target === '即梦' || prof?.tool === '即梦') ? jimengBoxHtml(r, vid, cur) : ''}
      ${cur.negative ? `<div class="extra"><div class="label">负向提示词（不想要的东西）</div>
        <div class="prompt"><pre>${esc(cur.negative)}</pre><button class="btn copy" data-copy="${esc(cur.negative)}">复制</button></div></div>` : ''}
      ${(cur.extras || []).length ? `<div class="extra"><div class="label">其他写法（${cur.extras.length} 份，点开看全文、复制）</div>
        ${cur.extras.map(e => `<details class="fold"><summary><span>${esc(e.label)}</span></summary>
          <div class="fold-body"><div class="prompt"><pre>${esc(e.text)}</pre><button class="btn copy" data-copy="${esc(e.text)}">复制</button></div>${variantBody(r, vid, cur, e, prof)}</div></details>`).join('')}</div>` : ''}
    </div>
`;
}
// 「其他写法」里的替换段（场景B、构图C…）：拼好的完整提示词（能直接复制）+ 用即梦出图，出的图记进这个分支
function variantBody(r, vid, cur, e, prof) {
  if (!isVariant(e)) return '';
  const c = VariantPrompt.compose(cur.prompt, e);
  if (c.error) return `<p class="muted small" style="margin:6px 0 0">没法自动拼成完整提示词（${esc(c.error)}），要出这一份请自己替换后复制。</p>`;
  const id = e.label.split(/[：:（(]/)[0].trim();
  return `<div class="variant-full"><button class="btn" data-copy="${esc(c.prompt)}" title="主提示词里「${esc(c.replaced.slice(0, 12))}…」那一段换成上面这段">复制拼好的完整提示词</button>
      <details class="fold"><summary><span class="muted small">看拼好的完整提示词</span></summary><div class="fold-body"><div class="prompt"><pre>${esc(c.prompt)}</pre></div></div></details>
      ${!prof?.comfy?.workflow && (r.target === '即梦' || prof?.tool === '即梦') ? jimengBoxHtml(r, vid, cur, c.prompt, id) : ''}</div>`;
}
function bindRenderTabs(r, v, vid) {
  view.querySelectorAll('[data-render]').forEach(b => b.onclick = () => {
    ui.render[`${r.id}/${vid}`] = b.dataset.render;
    const box = view.querySelector('#render-panels');
    if (!box) return rerenderRecipe();
    box.innerHTML = renderPanels(r, v, vid);
    bindRenderTabs(r, v, vid);
  });
  const trig = view.querySelector('[data-addtrigger]');
  if (trig) trig.onclick = async () => {
    trig.disabled = true;
    try {
      await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/prompt-prefix`, { version: vid, model: trig.dataset.trigmodel || undefined, text: trig.dataset.addtrigger });
      await load(); toast('触发词加到了提示词开头'); rerenderRecipe();
    } catch (e) { toast(e.message); trig.disabled = false; }
  };
  const go = view.querySelector('[data-comfyrun]');
  // 强度框：改了的记住（这一版、这个模型），和方案不一样的标出来
  const cur = versionRenders(v).find(x => x.model === ui.render[`${r.id}/${vid}`]) || versionRenders(v)[0] || {};
  view.querySelectorAll('[data-comfylora]').forEach(inp => inp.onchange = () => {
    const k = comfyLoraKey(r, vid, cur);
    ((ui.loraStr ||= {})[k] ||= {})[inp.dataset.comfylora] = Number(inp.value);
    inp.classList.toggle('changed', Number(inp.value) !== Number(inp.dataset.default));
  });
  if (go) go.onclick = async () => {
    const count = view.querySelector('[data-comfycount]')?.value || 1;
    // 和方案不一样的强度才传（{ 模型文件 id: 强度 }）
    const loras = Object.fromEntries([...view.querySelectorAll('[data-comfylora]')].filter(i => i.value !== '' && Number(i.value) !== Number(i.dataset.default)).map(i => [i.dataset.comfylora, Number(i.value)]));
    go.disabled = true;
    try {
      const job = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/comfy`, { version: vid, model: go.dataset.comfyrun, count, ...(Object.keys(loras).length ? { loras } : {}), ...comfyParamsBody(r, vid, cur) });
      comfyWatch(job);
    } catch (e) { toast(e.message); go.disabled = false; }
  };
  if (go) comfyParamsBind(r, vid, cur);
  comfyPaint();
  jimengBind();
}
// ---- 用 ComfyUI 出图：按钮、进度 ----
let comfyJob = null, comfyTimer = 0;
function comfyBoxHtml(r, vid, cur) {
  return `<div class="comfy-box"><button class="btn primary" data-comfyrun="${esc(cur.model)}" title="用这份提示词和这一版的参考图，让本机的 ComfyUI 出图；出好的图自动记进出图记录">用 ComfyUI 出图</button>
    <select data-comfycount title="一次出几张">${[1, 2, 3, 4].map(n => `<option value="${n}">${n} 张</option>`).join('')}</select>
    ${comfyLoraInputs(r, vid, cur)}
    <span class="comfy-status muted small" data-comfyfor="${esc(r.id)}/${esc(vid)}"></span>
    <div class="comfy-params">${comfyParamsInner(r, vid, cur)}</div></div>`;
}
// ---- 出图框里改这一批的参数：正向、负向提示词、seed、步数、CFG、参考图强度和起始（这一版有参考图、方案接 IP-Adapter 时）----
// 预填这一版的（GET comfy-params：设置里没写的照工作流），改了只管这一批（记进每张图的出图参数），和这一版不一样的标出来。
// 状态在 ui.comfyParams[配方/版本/模型]（切标签、重画都还在，刷新页面回到这一版的）；展开没有记在 localStorage
const CP_FIELDS = [['prompt', '正向提示词'], ['negative', '负向提示词'], ['steps', '步数', 1, 150, 1], ['cfg', 'CFG', 0, 30, 0.5],
  ['refWeight', '参考图强度', 0, 2, 0.05, '0.5～0.8 常用；越大越像参考图'], ['refStart', '参考图起始', 0, 1, 0.05, '从第几成步数起接参考图；参考图比例和要出的图一样时写 0']];
const cpOpen = () => localStorage.getItem('comfyParamsOpen') === '1';
const cpSame = (k, a, b) => k === 'prompt' || k === 'negative' ? String(a ?? '').trim() === String(b ?? '').trim() : Number(a) === Number(b);
const cpText = k => k === 'prompt' || k === 'negative';
const cpEdited = st => !st ? [] : CP_FIELDS.filter(([k]) => k in st.defaults && (cpText(k) || (st.values[k] !== '' && st.values[k] != null)) && !cpSame(k, st.values[k], st.defaults[k])).map(([k, n]) => [k, n]);
function comfyParamsInner(r, vid, cur) {
  const st = ui.comfyParams?.[comfyLoraKey(r, vid, cur)], open = cpOpen(), ed = cpEdited(st);
  const head = `<div class="cp-head"><button type="button" class="tool-toggle cp-toggle" data-cptoggle aria-expanded="${open}" title="${open ? '收起' : '出图前临时改提示词、seed、步数这些，只管这一批'}">改参数</button>
    ${ed.length ? `<span class="state-chip" data-state="busy" title="和这一版不一样：${esc(ed.map(x => x[1]).join('、'))}">改了 ${ed.length} 项</span>` : ''}
    ${st?.seedMode === 'fixed' && st.seed !== '' ? `<span class="state-chip" title="张数多于 1 张时往上加 1">seed ${esc(st.seed)}</span>` : ''}</div>`;
  if (!open) return head;
  if (!st) return head + `<p class="muted small cp-body">${ui.cpError ? esc(ui.cpError) : '读取中…'}</p>`;
  const field = ([k, name, min, max, step, tip]) => {
    if (!(k in st.defaults)) return '';
    const v = st.values[k] ?? '', d = st.defaults[k], ch = !cpSame(k, v, d) && (cpText(k) || v !== '');
    const t = esc(`${tip ? tip + '。' : ''}这一版是 ${d === '' || d == null ? '（空）' : String(d).slice(0, 80)}${String(d ?? '').length > 80 ? '…' : ''}`);
    const input = min == null ? `<textarea data-cp="${k}" rows="${k === 'prompt' ? 4 : 2}" class="${ch ? 'changed' : ''}">${esc(v)}</textarea>`
      : `<input type="number" data-cp="${k}" min="${min}" max="${max}" step="${step}" value="${esc(v)}" class="${ch ? 'changed' : ''}">`;
    return `<label class="cp-row" title="${t}"><span>${name}</span>${input}</label>`;
  };
  return head + `<div class="cp-body">${CP_FIELDS.slice(0, 2).map(field).join('')}
    <div class="cp-row"><span>seed</span><select data-cpseed title="随机：每张都随机；固定：第一张用这个数，往后每张加 1">
      <option value="random" ${st.seedMode !== 'fixed' ? 'selected' : ''}>随机</option><option value="fixed" ${st.seedMode === 'fixed' ? 'selected' : ''}>固定</option></select>
      ${st.seedMode === 'fixed' ? `<input type="number" data-cpseedval min="0" step="1" value="${esc(st.seed)}" title="张数多于 1 张时往上加 1">` : ''}</div>
    <div class="cp-nums">${CP_FIELDS.slice(2).map(field).join('')}</div>
    <div class="cp-acts"><button type="button" class="btn" data-cpreset ${ed.length || st.seedMode === 'fixed' ? '' : 'disabled title="没改过"'}>恢复这一版的</button></div></div>`;
}
async function comfyParamsLoad(r, vid, cur) {
  const k = comfyLoraKey(r, vid, cur);
  ui.cpError = '';
  try {
    const d = await api('GET', `/api/recipes/${encodeURIComponent(r.id)}/comfy-params?version=${encodeURIComponent(vid)}&model=${encodeURIComponent(cur.model || '')}`);
    const { withRef, ...defaults } = d;
    for (const key of Object.keys(defaults)) if (defaults[key] == null) delete defaults[key];
    (ui.comfyParams ||= {})[k] = { defaults, values: { ...defaults }, seedMode: 'random', seed: '', forPrompt: String(cur.prompt || '').trim() };
  } catch (e) { ui.cpError = '读不出这一版的参数：' + e.message; }
  const box = view.querySelector('.comfy-params'); if (box) delete box.dataset.loading;
  comfyParamsPaint(r, vid, cur);
}
function comfyParamsPaint(r, vid, cur) {
  const box = view.querySelector('.comfy-params');
  if (!box) return;
  box.innerHTML = comfyParamsInner(r, vid, cur);
  comfyParamsBind(r, vid, cur);
}
function comfyParamsBind(r, vid, cur) {
  const box = view.querySelector('.comfy-params');
  if (!box) return;
  const k = comfyLoraKey(r, vid, cur), st = ui.comfyParams?.[k];
  // 这一版的提示词在别处改过了（AI 改的、存过新提示词）：预填的值重新读
  if (cpOpen() && !ui.cpError && (!st || st.forPrompt !== String(cur.prompt || '').trim()) && !box.dataset.loading) { box.dataset.loading = '1'; delete ui.comfyParams?.[k]; comfyParamsLoad(r, vid, cur); }
  box.querySelector('[data-cptoggle]').onclick = () => { ui.cpError = ''; localStorage.setItem('comfyParamsOpen', cpOpen() ? '0' : '1'); comfyParamsPaint(r, vid, cur); };
  if (!st) return;
  const head = () => { const h = box.querySelector('.cp-head'), t = document.createElement('div'); t.innerHTML = comfyParamsInner(r, vid, cur); h.replaceWith(t.querySelector('.cp-head')); box.querySelector('[data-cptoggle]').onclick = () => { localStorage.setItem('comfyParamsOpen', '0'); comfyParamsPaint(r, vid, cur); }; };
  box.querySelectorAll('[data-cp]').forEach(inp => inp.oninput = () => {
    const f = inp.dataset.cp;
    st.values[f] = cpText(f) ? inp.value : inp.value === '' ? '' : Number(inp.value);
    inp.classList.toggle('changed', (cpText(f) || inp.value !== '') && !cpSame(f, st.values[f], st.defaults[f]));
    const reset = box.querySelector('[data-cpreset]'); if (reset) reset.disabled = !cpEdited(st).length && st.seedMode !== 'fixed';
    head();
  });
  const sm = box.querySelector('[data-cpseed]');
  if (sm) sm.onchange = () => {
    st.seedMode = sm.value;
    if (st.seedMode === 'fixed' && st.seed === '') st.seed = Math.floor(Math.random() * 2 ** 32);
    comfyParamsPaint(r, vid, cur);
  };
  const sv = box.querySelector('[data-cpseedval]');
  if (sv) sv.oninput = () => { st.seed = sv.value === '' ? '' : Number(sv.value); head(); };
  const reset = box.querySelector('[data-cpreset]');
  if (reset) reset.onclick = () => { Object.assign(st, { values: { ...st.defaults }, seedMode: 'random', seed: '' }); comfyParamsPaint(r, vid, cur); };
}
// 出图组上：出图框里改过提示词的那一批，提示一句、给「另存成新的一版」（这一版只有这一批的出图时直接改这一版）
function editedBatchesHtml(r, g) {
  const batches = new Map();
  for (const x of g.runs) if (x.comfy?.batch && (x.comfy.edited || []).some(e => /提示词/.test(e))) (batches.get(x.comfy.batch) || batches.set(x.comfy.batch, []).get(x.comfy.batch)).push(x);
  return [...batches].map(([b, xs]) => {
    const x = xs[0], saved = x.comfy.savedAs, what = x.comfy.edited.filter(e => /提示词/.test(e)).join('、');
    const ids = xs.map(y => y.id).join('、');
    if (saved) return `<p class="batch-note small muted" title="${esc(ids)}">这一批（${xs.length} 张）的提示词${saved === g.id ? '已存进这一版' : `已另存成 ${esc(saved)}`}</p>`;
    return `<p class="batch-note small"><span class="state-chip" data-state="busy" title="${esc(ids)} 出图时改了${esc(what)}，用的提示词在看图时的「出图参数」里">提示词和这一版不一样</span>
      <span class="muted">这一批 ${xs.length} 张</span>
      <button class="btn" data-savebatch="${esc(b)}" data-saveversion="${esc(g.id)}" data-savemodel="${esc(x.model || byId(r.versions || [], g.id)?.settings?.['模型'] || '')}" title="把这一批用的提示词存成版本：这一版只有这一批的出图就直接改这一版，不然另存一版">另存成新的一版</button></p>`;
  }).join('');
}
function bindEditedBatches(r) {
  view.querySelectorAll('[data-savebatch]').forEach(btn => btn.onclick = async () => {
    const req = { version: btn.dataset.saveversion, model: btn.dataset.savemodel, batch: btn.dataset.savebatch };
    const url = `/api/recipes/${encodeURIComponent(r.id)}/comfy-save`;
    let plan;
    try { plan = await api('POST', url, { ...req, dry: true }); } catch (e) { return toast(e.message); }
    const f = await askForm(plan.created ? `另存成 ${plan.version}` : `存进 ${plan.version}`, `
      <p class="muted small">${plan.created ? `在 ${esc(req.version)} 基础上另存一版，参考图和设置照旧` : `${esc(req.version)} 只有这一批的出图，直接改这一版`}</p>
      <label>说明<input name="summary" value="${esc(plan.summary)}"></label>
      <label>改了什么<textarea readonly rows="3">${esc(plan.fix)}</textarea></label>`, null, '存');
    if (!f) return;
    try {
      const res = await api('POST', url, { ...req, summary: f.get('summary') });
      ui.version[r.id] = res.version;
      await load(); render();
      toast(res.created ? `已另存成 ${res.version}` : `已存进 ${res.version}`);
    } catch (e) { toast(e.message); }
  });
}
// 出图时传的：和这一版不一样的几项，加上固定的 seed
function comfyParamsBody(r, vid, cur) {
  const st = ui.comfyParams?.[comfyLoraKey(r, vid, cur)];
  if (!st) return {};
  const out = Object.fromEntries(cpEdited(st).map(([k]) => [k, st.values[k]]));
  if (st.seedMode === 'fixed' && st.seed !== '') out.seed = st.seed;
  return out;
}
// 出图框里每个 LoRA 一个强度框：预填出图方案里的强度，改了只管这一批（记进出图记录，方案不改；0 = 这次不挂）。
// 改过的值记在 ui.loraStr（切标签、重画都还在），刷新页面回到方案的
const comfyLoraKey = (r, vid, cur) => `${r.id}/${vid}/${cur.model || ''}`;
function comfyLoraInputs(r, vid, cur) {
  const prof = modelProfile(cur.settings?.['模型'] || cur.model);
  const ls = (prof?._parts?.loras || []).filter(l => l.from !== 'workflow');
  if (!ls.length) return '';
  const kept = ui.loraStr?.[comfyLoraKey(r, vid, cur)] || {};
  return `<span class="comfy-loras">${ls.map(l => { const v = kept[l.id] ?? l.strength;
    return `<label class="small" title="${esc(l.name)}：方案里是 ${esc(l.strength)}，改了只管这一批（记进出图记录）；0 = 这次不挂"><span>${esc(l.short || l.name)}</span>
      <input type="number" step="0.05" min="-2" max="2" value="${esc(v)}" data-comfylora="${esc(l.id)}" data-default="${esc(l.strength)}" class="${Number(v) !== Number(l.strength) ? 'changed' : ''}"></label>`; }).join('')}</span>`;
}
// 进度写在按钮旁边；换了页面再回来也接得上（看的是服务器上的任务）
function comfyPaint() {
  const el = view.querySelector('.comfy-status'), go = view.querySelector('[data-comfyrun]');
  if (!el) return;
  const j = comfyJob;
  const mine = j && el.dataset.comfyfor === `${j.recipe}/${j.version}`;
  if (go) go.disabled = !!(j && j.state === 'running');
  if (!j) { el.textContent = 'ComfyUI 没开会自动启动'; return; }
  if (j.state === 'running') {
    if (mine) el.innerHTML = drawProgressHtml(j.progress, `${j.op ? j.op + '：' : ''}${j.step || '出图中'}`);
    else el.textContent = `另一版（${j.version}）在出图，等它出完`;
  }
  else if (!mine) el.textContent = 'ComfyUI 没开会自动启动';
  else if (j.state === 'done') el.textContent = `出好 ${j.done} 张，已经记进 ${j.version} 的出图记录${j.secs?.length ? `（每张 ${j.secs.join('、')} 秒）` : ''}`;
  else el.textContent = '没出成：' + j.error + (j.done ? `（之前出好的 ${j.done} 张已经记下）` : '');
}
function comfyWatch(job) {
  comfyJob = job;
  comfyPaint();
  clearInterval(comfyTimer);
  let seen = job.done || 0;
  comfyTimer = setInterval(async () => {
    let list;
    try { list = await api('GET', '/api/comfy/jobs'); } catch { return; }
    const j = list.find(x => x.id === job.id);
    if (!j) return;
    comfyJob = j;
    if (j.done > seen || j.state !== 'running') {
      seen = j.done;
      // 出好一张就刷新出图记录，图马上能看到
      await load();
      if (location.hash.startsWith('#/recipe/')) render();
    }
    comfyPaint();
    if (j.state !== 'running') {
      clearInterval(comfyTimer);
      toast(j.state === 'done' ? (j.op ? `ComfyUI ${j.op}好了，记成 ${j.runs.join('、')}` : j.try ? `试跑「${j.try}」出好了` : `ComfyUI 出好 ${j.done} 张，记进了 ${j.version}`) : 'ComfyUI 没出成：' + j.error);
      notifyDone({ ok: j.state === 'done', text: j.state !== 'done' ? '没出成：' + j.error : j.op ? `${j.op}好了` : j.try ? `试跑「${j.try}」出好了` : `出好 ${j.done} 张`, where: recipeWhere(j.recipe, j.version), recipe: j.recipe, version: j.version });
    }
  }, 3000);
}
// ---- 用即梦出图（配方页「出图」页签）：先报价不扣分，点「出图」才按报的价出，出好的图直接记进这一版的出图记录 ----
// 出图交给 tools/draw.mjs（/api/draw，和角色页「设定图」同一套）。模型按这一版设置里的「模型」认（Seedream 5.5 → seedream_5.5），
// 比例、分辨率照设置，参考图照「按顺序上传参考图」的顺序。主提示词下面一个框，「其他写法」里每个替换段（场景B、构图C…）各一个框，
// 替换段先拼成完整提示词（variant-prompt.js），出的图记进那个分支。一次只出一单；状态放在页面外面，重画页面、换页签都接得上
let jm = null; // 正在出或刚出完的那一单：{ key, phase: quoting|quote|drawing|saving|done|failed, quote, resume, count, msg, log }
const jmCtxs = new Map(); // 页面上每个框：key → { r, v, vid, cur, prompt, variant }
const jmKey = (r, vid, cur, variant = '') => `${r.id}/${vid}/${cur.model || ''}/${variant}`;
function jimengBoxHtml(r, vid, cur, prompt = cur.prompt, variant = '') {
  const key = jmKey(r, vid, cur, variant);
  jmCtxs.set(key, { key, r, v: byId(r.versions || [], vid) || {}, vid, cur, prompt, variant });
  return `<div class="comfy-box jimeng-box" data-jmfor="${esc(key)}">${jimengInner(jmCtxs.get(key))}</div>`;
}
// 出图进度条：即梦（GET /api/draw/jobs/:id 的 progress）、ComfyUI（/api/comfy/jobs 每项的 progress）共用。
// p：{ stage, label, elapsed（已经几秒）, estimate（平常几秒，按这台电脑以前的记录）, value/max（ComfyUI 真实的采样步数）,
//      stepsAt（第几秒收到第一步）, done/total（一张一张出时：出好几张/共几张）, limit（最多等多久） }
// 有真实步数按步数走；没有就按平常用时估（即梦只说排队还是生成中，ComfyUI 读模型时也不报进度）；
// 连估计都没有（检查、上传、提交这种短的）就是来回走的条，旁边写在干什么或最后一行日志
function drawProgressHtml(p, lastLog) {
  const bar = (v, text) => `<span class="draw-progress"><progress${v == null ? '' : ` value="${v.toFixed(3)}"`}></progress><span class="small muted">${esc(text)}</span></span>`;
  if (!p) return bar(null, lastLog || '准备中…');
  if (p.stage === 'download') return bar(0.97, p.label);
  const e = p.elapsed || 0, est = p.estimate, loading = p.stage === 'loading';
  let f, note;
  if (p.max > 0) {
    // 读模型那段按时间走到哪就从哪接着走，条不会往回跳
    const f0 = est ? Math.min(0.8, (p.stepsAt || 0) / est) : 0;
    f = f0 + (1 - f0) * Math.min(1, p.value / p.max);
    note = `第 ${p.value}/${p.max} 步 · 已经 ${e} 秒`;
  } else if (est) {
    f = Math.min(loading ? 0.8 : 0.95, e / est);
    note = loading ? (e > est ? `读模型、准备中 · 已经 ${e} 秒（第一张要多读模型，会慢一些）` : `读模型、准备中 · 已经 ${e} 秒，一张平常 ${est} 秒左右`)
      : e > est * 1.5 ? `已经 ${e} 秒，比平常（${est} 秒左右）慢，还在等${p.limit ? `（最多 ${p.limit}）` : ''}` : `已经 ${e} 秒，平常 ${est} 秒左右`;
  } else return bar(null, `${p.label}${e ? ` · 已经 ${e} 秒` : ''}`);
  if (p.total > 1) f = ((p.done || 0) + f) / p.total;
  return bar(Math.min(0.99, f), `${p.label} · ${note}`);
}
// 这个框用哪个即梦模型、有哪些分辨率：模型列表取过一次就存着（loadDrawModels），还没取到先按 Seedream 的三档。
// 默认选这一版设置里写的「分辨率」，没写用模型的默认档
const jmNorm = s => String(s || '').toLowerCase().replace(/[\s_\-·]/g, '');
function jimengResChoices(ctx) {
  const s = ctx.cur.settings || {}, name = jmNorm(s['模型'] || ctx.cur.model);
  const ms = (drawModelsCache || []).filter(m => m.engine === 'jimeng');
  const m = ms.find(x => jmNorm(x.jimengModel) === name) || ms.find(x => jmNorm(x.name).includes(name));
  const list = m?.resolutions?.length ? m.resolutions : ['1.5K', '2K', '3K'];
  const want = String(s['分辨率'] || '').match(/\d(?:\.\d)?K/i)?.[0]?.toUpperCase();
  return { list, def: list.includes(want) ? want : list.includes(m?.defaultResolution) ? m.defaultResolution : list.includes('2K') ? '2K' : list[0] };
}
// 即梦报价：价钱醒目，余额跟在后面；「还没扣分」进悬停（按钮上已经写了「最多 N 积分」）
const quoteHtml = (q, what = '') => `<span class="quote" title="还没扣分，点「出图」才扣">${what}<b class="quote-num">${q?.credits ?? '?'} 积分</b> <span class="${q?.balance == null ? 'credit-bad' : 'muted'}">余额 ${q?.balance ?? '查不到'}</span></span>`;
function jimengInner(ctx) {
  const mine = jm && jm.key === ctx.key, busy = jm && /^(quoting|drawing|saving)$/.test(jm.phase);
  const n = (ctx.v.uploads || []).length, what = ctx.variant ? `「${ctx.variant}」拼好的提示词` : '这份提示词';
  if (mine && jm.phase === 'quote') return `${quoteHtml(jm.quote, `<span class="muted small">${jm.quote?.count ?? jm.count} 张 ${esc(jm.quote?.resolution || jm.resolution || '')}</span> `)}
    <button class="btn primary" data-jmgo title="按这个价出图，出好的图记进 ${esc(ctx.vid)}${ctx.variant ? ' · ' + esc(ctx.variant) : ''} 的出图记录">出图（最多 ${jm.quote?.credits ?? '?'} 积分）</button><button class="btn" data-jmcancel>取消</button>`;
  // 没登录（ArtLoom 这边的即梦 CLI 看到的）：给「登录即梦」按钮；正在等浏览器里确认时给链接（浏览器没自己打开就点它）
  const needLogin = mine && (jm.phase === 'needlogin' || (jm.phase === 'failed' && /没登录|authentication/i.test(jm.msg || '')));
  if (needLogin) return `<button class="btn primary" data-jmlogin title="在浏览器里打开即梦的授权页，确认后这里就能出图">登录即梦</button>
    <span class="state-chip" data-state="bad" title="ArtLoom 这边的即梦还没登录${jm.phase === 'failed' ? `（${esc(jm.msg)}）` : ''}。点「登录即梦」，在浏览器里确认一下就好">没登录</span>`;
  // 这台电脑没选即梦：指到设置里的「出图模型」，勾上马上就能用（不用重启）
  if (mine && jm.phase === 'failed' && jm.noJimeng) return `<span class="state-chip" data-state="bad" title="${esc(jm.msg)}。勾上马上就能用，不用重启（命令行也能选：tools\\setup.ps1 -ChooseModels）">没选即梦</span>
    <button class="btn primary" data-jmsettings title="打开设置的「出图模型」，勾上即梦">去勾选</button><button class="btn" data-jmcancel>知道了</button>`;
  if (mine && jm.phase === 'loggingin') return `<span class="jm-status small">已在浏览器打开即梦的授权页，确认后这里会自动接着走（最多等 5 分钟）。
    ${jm.login?.url ? `浏览器没打开的话<a href="${esc(jm.login.url)}" target="_blank" rel="noopener">点这里</a>${jm.login.userCode ? `，验证码 <b>${esc(jm.login.userCode)}</b>` : ''}。` : ''}</span><button class="btn" data-jmcancel>不登了</button>`;
  const idle = `用${what}和 ${n} 张参考图让即梦出图；先报价，不扣分`;
  const status = !mine ? (busy ? '另一份提示词在用即梦CLI出图，等它出完' : idle)
    : jm.phase === 'loggedin' ? '即梦登录好了，再点「用即梦CLI出图」报价'
    : jm.phase === 'quoting' || jm.phase === 'drawing' ? null
    : jm.phase === 'saving' ? '出好了，正在记进出图记录…'
    : jm.phase === 'done' ? jm.msg : '没出成：' + jm.msg;
  return `<button class="btn ${ctx.variant ? '' : 'primary'}" data-jmquote ${busy ? 'disabled' : ''} title="先报价（不扣分），看过价钱再决定出不出">用即梦CLI出图</button>
    ${(({ list, def }) => `<select data-jmres title="分辨率：越高越清楚，也越贵（Seedream 5.5 的 1.5K 一张 4 积分，2K 一张 6 积分）">${list.map(x => `<option ${x === ((mine && jm.resolution) || def) ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`)(jimengResChoices(ctx))}
    <select data-jmcount title="一次出几张（有的模型一次最少几张，报价时会按模型改）">${[1, 2, 3, 4].map(k => `<option value="${k}" ${k === ((mine && jm.count) || 1) ? 'selected' : ''}>${k} 张</option>`).join('')}</select>
    ${status == null ? `<span class="jm-status">${drawProgressHtml(jm.progress, jm.log?.at(-1) || (jm.phase === 'quoting' ? '正在问即梦要多少积分…' : ''))}</span>` : `<span class="jm-status muted small">${esc(status)}</span>`}`;
}
function jimengPaint() {
  view.querySelectorAll('.jimeng-box').forEach(box => {
    const ctx = jmCtxs.get(box.dataset.jmfor);
    if (ctx) box.innerHTML = jimengInner(ctx);
  });
  jimengBind();
}
function jimengBind() {
  view.querySelectorAll('.jimeng-box').forEach(box => {
    const ctx = jmCtxs.get(box.dataset.jmfor);
    if (!ctx) return;
    const q = box.querySelector('[data-jmquote]'), go = box.querySelector('[data-jmgo]'), no = box.querySelector('[data-jmcancel]');
    if (q) q.onclick = () => jimengQuote(ctx, +box.querySelector('[data-jmcount]').value || 1, box.querySelector('[data-jmres]')?.value);
    if (go) go.onclick = () => jimengDraw(ctx);
    if (no) no.onclick = () => { jm = null; jimengPaint(); };
    const gs = box.querySelector('[data-jmsettings]');
    if (gs) gs.onclick = () => { jm = null; jimengPaint(); openModelSettings(); };
    const li = box.querySelector('[data-jmlogin]');
    if (li) li.onclick = () => jimengLoginFlow(ctx);
  });
  jimengAuthPrefetch();
  if (!drawModelsCache && !jimengBind.loading && view.querySelector('.jimeng-box')) {
    jimengBind.loading = true;
    loadDrawModels().then(d => { if (!d.pending && !(jm && /^(quoting|drawing|saving)$/.test(jm.phase))) jimengPaint(); }).catch(() => {}).finally(() => { jimengBind.loading = false; });
  }
}
// 页面上有即梦框就在后台先问一次登没登录（CLI 要 3 秒左右，后台会记一会儿），点「用即梦出图」时不用等
let jmAuth = null, jmAuthAsking = null; // { loggedIn, error, at }
function jimengAuthPrefetch(fresh = false) {
  if (!view.querySelector('.jimeng-box') || jmAuthAsking) return jmAuthAsking;
  if (!fresh && jmAuth && Date.now() - jmAuth.at < (jmAuth.loggedIn ? 300e3 : 20e3)) return Promise.resolve(jmAuth);
  jmAuthAsking = api('GET', '/api/jimeng/auth' + (fresh ? '?fresh=1' : '')).then(a => (jmAuth = { ...a, at: Date.now() }), () => null).finally(() => { jmAuthAsking = null; });
  return jmAuthAsking;
}
// 登录即梦：ArtLoom 后台跑 auth login（默认浏览器打开授权页）+ auth wait；这里每 2 秒问一次，登上了就提示接着报价
async function jimengLoginFlow(ctx) {
  // 先同步开一个新标签页（还在点击里，不会被拦），等后台拿到授权链接再跳过去：CLI 要几秒，不让人干等
  const tab = window.open('', '_blank');
  if (tab) tab.document.write('<meta charset="utf-8"><title>即梦登录</title><p style="font:16px sans-serif;margin:40px">正在打开即梦的授权页…</p>');
  jm = { key: ctx.key, phase: 'loggingin', log: [] };
  jimengPaint();
  try {
    let a = await api('POST', '/api/jimeng/login');
    jm.login = a.login;
    if (tab) { if (a.loggedIn) tab.close(); else if (a.login?.url) tab.location.href = a.login.url; }
    jimengPaint();
    for (let i = 0; !a.loggedIn && i < 170; i++) {
      await new Promise(res => setTimeout(res, 2000));
      if (jm?.key !== ctx.key || jm.phase !== 'loggingin') return; // 点了「不登了」或换了别的框
      a = await api('GET', '/api/jimeng/auth');
      if (a.login?.state === 'failed') throw new Error(a.login.error || '没登录上');
    }
    if (!a.loggedIn) throw new Error('5 分钟内没在浏览器里确认，再点一次「登录即梦」');
    jm.phase = 'loggedin'; jmAuth = { loggedIn: true, at: Date.now() };
  } catch (e) { try { tab?.close(); } catch { /* 用户自己关了 */ } if (jm?.key === ctx.key) { jm.phase = 'failed'; jm.msg = /没登录/.test(e.message) ? e.message : '即梦没登录上：' + e.message; } }
  jimengPaint();
}
// 这一版设置里的模型名 → /api/draw/models 里的即梦模型（先比 CLI 的模型名，再比显示的名字）
async function jimengModelFor(name) {
  // 每次报价现取（后台缓存着即梦 CLI 的列表，不慢）；接口返回列表或 { models } 都认
  const raw = await api('GET', '/api/draw/models');
  const norm = s => String(s || '').toLowerCase().replace(/[\s_\-·]/g, '');
  const ms = (Array.isArray(raw) ? raw : raw?.models || []).filter(m => m.engine === 'jimeng');
  if (!ms.length) throw Object.assign(new Error('这台电脑没选即梦（设置 → 出图模型里没勾它）'), { noJimeng: true });
  return ms.find(m => norm(m.jimengModel) === norm(name)) || ms.find(m => norm(m.name).includes(norm(name)))
    || (() => { throw new Error(`即梦里找不到「${name}」这个模型：先在设置里把模型写成即梦有的名字`); })();
}
async function jimengJob(body) {
  const { job } = await api('POST', '/api/draw', body);
  for (;;) {
    await new Promise(res => setTimeout(res, 1500));
    const j = await api('GET', '/api/draw/jobs/' + job);
    jm.log = j.log || []; jm.progress = j.progress;
    if (j.state === 'running') { jimengPaint(); continue; }
    if (j.state === 'failed') throw new Error(j.error || '出图失败');
    return j;
  }
}
async function jimengQuote(ctx, count, picked) {
  const { r, v, vid, cur } = ctx;
  const s = cur.settings || {}, name = s['模型'] || cur.model;
  const ratio = String(s['比例'] || '').match(/\d+:\d+/)?.[0];
  const resolution = picked || jimengResChoices(ctx).def;
  jm = { key: ctx.key, phase: 'quoting', count, resolution, log: [] };
  jimengPaint();
  try {
    if (!ratio) throw new Error('这一版的设置里没写比例（比如 16:9）');
    // 先看 ArtLoom 这边的即梦登没登录：没登录直接给「登录即梦」，不去传参考图（传 3 次都会失败）
    const auth = await jimengAuthPrefetch(); // 页面打开时多半已经问过了，这里直接拿结果
    if (auth && !auth.loggedIn && !auth.error) { jm.phase = 'needlogin'; return jimengPaint(); }
    const m = await jimengModelFor(name);
    const j = await jimengJob({ prompt: ctx.prompt, model: m.id, ratio, resolution, count, refs: (v.uploads || []).map(u => u.file), name: `${vid}${ctx.variant ? '-' + ctx.variant : ''}-${r.id.split('__').slice(-1)[0]}`, quote: true });
    jm.phase = 'quote'; jm.quote = { ...(j.result?.quote || {}), count: Math.min(m.countMax, Math.max(m.countMin, count)) }; jm.resume = j.result?.resume;
    if (!jm.resume) throw new Error(j.result?.message || '即梦没给报价');
  } catch (e) { jm.phase = 'failed'; jm.msg = e.message; jm.noJimeng = !!e.noJimeng; }
  jimengPaint();
}
async function jimengDraw(ctx) {
  const { r, vid, cur, variant } = ctx, key = jm.key;
  jm.phase = 'drawing'; jm.log = []; jm.progress = null;
  jimengPaint();
  try {
    const j = await jimengJob({ resume: jm.resume, maxCredits: jm.quote?.credits });
    jm.phase = 'saving'; jimengPaint();
    // 主提示词用的就是这一版设置里的模型，不另记；给别的模型写的那份记上模型名（和 ComfyUI 出的一样）。替换段记成那个分支
    const runs = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/runs/from-drafts`, { files: j.result.files, version: vid, variant, model: cur.main ? '' : cur.model });
    const added = runs.filter(x => !x.duplicate);
    jm.phase = 'done'; jm.msg = `出好 ${j.result.files.length} 张，${added.length ? `记进了 ${vid}${variant ? ' · ' + variant : ''} 的出图记录（${added.map(x => x.id).join('、')}）` : '都和已有的出图一样，没再记'}`;
    toast(jm.msg);
    notifyDone({ ok: true, text: `出好 ${j.result.files.length} 张`, where: recipeWhere(r.id, vid, variant), recipe: r.id, version: vid });
    await load();
    if (location.hash.startsWith('#/recipe/')) render();
  } catch (e) { if (jm?.key === key) { jm.phase = 'failed'; jm.msg = e.message; } toast('即梦没出成：' + e.message); notifyDone({ ok: false, text: '即梦没出成：' + e.message, where: recipeWhere(r.id, vid, variant), recipe: r.id, version: vid }); }
  jimengPaint();
}
// 打开页面时，服务器上有还在跑的任务就接着看
api('GET', '/api/comfy/jobs').then(list => { const j = list.filter(x => x.state === 'running').pop(); if (j) comfyWatch(j); }).catch(() => {});
