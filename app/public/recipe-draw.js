// ArtLoom 前端 · 配方页出图：换参考图、动作分组、打分按钮、模型标签和提示词、出图条（本地模型和即梦一个框，draw-bar.js）、进度条（drawProgressHtml）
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
  return ids.map(id => ({ id, label: list.find(x => x.id === id)?.label || '', ...runStats(rs.filter(x => (x.variant || '') === id), v) }));
}
// 我的分（打的分，没打就看挑的，core.js 的 myScore）和 AI 打的分（aiScore）分开统计。unscored：没挑过也没打分的
// picked、starred：算进我的平均分的里头，几张是挑的、几张打了分（悬停里说）
function plainStats(rs) {
  const avgOf = f => { const v = scoredRuns(rs).map(f).filter(n => n != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10 : null; };
  const mine = scoredRuns(rs).filter(x => myScore(x) != null);
  return { runs: rs, fixed: rs.length - rawRuns(rs).length, unscored: rs.filter(x => myScore(x) == null).length, avg: avgOf(myScore),
    picked: mine.filter(x => x.score == null).length, starred: mine.filter(x => x.score != null).length,
    aiUnscored: rs.filter(x => x.aiScore == null).length, aiAvg: avgOf(x => x.aiScore) };
}
// 「我的平均分」的悬停：几张是挑的、几张打了分（都是打分的就不说）
const mineTip = s => s.picked ? `${s.picked} 张按挑选结果（最好 8、一般 6、不要 3），${s.starred} 张打了分` : '';
// 给了版本 v：平均分按模型 + LoRA 分组（model-ref.js 的 howGroups），avg / aiAvg 是主要那组的（这一版设置的那组；它还没出图就是图最多的那组）；
// groups 是各组；primary 是主要那组（只有一组、又正好是这一版设置的那组时不给，页面照旧不写组名）。runs、unscored、aiUnscored 还是全部的（打分按钮用）
function runStats(rs, v) {
  const all = plainStats(rs);
  if (!v) return all;
  const groups = howGroups(rs, v, LIB.models || []).map(g => ({ ...plainStats(g.runs), key: g.key, how: g.how, main: g.main, label: howGroupLabel(g.how) }));
  if (!groups.length || (groups.length === 1 && groups[0].main)) return { ...all, groups };
  const p = groups[0];
  return { ...all, groups, primary: p, avg: p.avg, aiAvg: p.aiAvg };
}
const howGroupLabel = how => (how.model ? howLabel(how) : '') || '未识别模型';
// 分组展开了哪些（localStorage 记着，重画页面不丢）
const howOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('howOpen') || '[]'); } catch { return []; } })());
const saveHowOpen = () => { try { localStorage.setItem('howOpen', JSON.stringify([...howOpen].slice(-200))); } catch { /* 存不了就算了 */ } };
const scoreText = (avg, todo) => `${avg != null ? avg : '未评分'}${avg != null && todo ? `（${todo} 张未评分）` : ''}`;
// open：给了展开键（版本 id、版本/分支）时，有别的组就带「另外 N 组」按钮，各组在 howGroupsHtml 里
const statsText = (g, open) => {
  if (!g.runs.length) return '0 张';
  const p = g.primary, s = p || g, more = p ? g.groups.length - 1 : 0;
  // 一行只写「N 张 · 均分 X」：怎么算的、AI 的平均分、哪几张不算，都在悬停里
  const off = offList(g.runs);
  const tip = [`我的平均分：${scoreText(s.avg, s.unscored)}`, mineTip(s), `AI 平均分：${scoreText(s.aiAvg, s.aiUnscored)}`,
    p ? (p.main ? `只算这一版默认的「${p.label}」出的；换了模型、LoRA 或强度的分开算` : `这一版默认的模型和 LoRA 尚未出图，先算图最多的「${p.label}」`) : '',
    g.fixed ? `平均分不算修过的 ${g.fixed} 张` : '', off.length ? `参数改过的 ${off.length} 张不算平均分：${off.map(x => x.id).join('、')}` : ''].filter(Boolean).join('\n');
  return `${g.runs.length} 张 · <span class="avg-word" title="${esc(tip)}">${s.avg != null ? `均分 ${s.avg}` : s.aiAvg != null ? `AI 均分 ${s.aiAvg}` : '未评分'}</span>`
    + (more && open ? ` <button type="button" class="how-more" data-howmore="${esc(open)}" aria-expanded="${howOpen.has(open)}" title="${howOpen.has(open) ? '收起' : '换了模型、LoRA 或强度出的图，各组分开算平均分'}">另外 ${more} 组 ${howOpen.has(open) ? '▾' : '▸'}</button>` : '');
};
// 「另外 N 组」：原地展开 / 收起各组的平均分，不重画整页（配方页、转换配方页都用）
function bindHowMore(root) {
  root.querySelectorAll('[data-howmore]').forEach(b => b.onclick = () => {
    const k = b.dataset.howmore, open = !howOpen.has(k);
    open ? howOpen.add(k) : howOpen.delete(k);
    saveHowOpen();
    b.setAttribute('aria-expanded', String(open));
    b.title = open ? '收起' : '换了模型、LoRA 或强度出的图，各组分开算平均分';
    b.textContent = b.textContent.replace(/[▸▾]$/, open ? '▾' : '▸');
    root.querySelectorAll('[data-howgroups]').forEach(d => { if (d.dataset.howgroups === k) d.hidden = !open; });
  });
}
// 「另外 N 组」展开的各组：一组一行「NoobAI-XL 1.1 + 像素 0.75 · 5 张 · 我的 7.2 · AI 6.8」
// menu：x => 这一组的「⋯」（配方页给 howGroupMenu；转换配方不给）
const howGroupsHtml = (g, open, menu) => !g.primary || g.groups.length < 2 ? '' : `<div class="how-groups small muted" data-howgroups="${esc(open)}" ${howOpen.has(open) ? '' : 'hidden'}>${g.groups.slice(1).map(x =>
  `<div class="how-row"><span class="how-name" title="${esc(x.main ? '这一版的默认出法' : '')}">${esc(x.label)}</span> · ${x.runs.length} 张 · 我的 ${x.avg ?? '—'} · AI ${x.aiAvg ?? '—'}${menu ? menu(x) : ''}</div>`).join('')}</div>`;
// 一组出图的「⋯」（配方页版本标题上的是主要那组，「另外 N 组」每行一个）：
//   设成这一版的默认：以后出图条、对话里的提议先照这组的模型和 LoRA（写 v.draw，照这组挑过最好、分最高的那张记）
//   存成方案：这组的 LoRA 和方案现在挂的不一样时，另存成新方案（模型页），别的配方也能用
function howGroupMenu(r, vid, x) {
  const v = byId(r.versions || [], vid);
  if (!v || Array.isArray(v.steps) || !x?.how?.model) return '';
  const own = x.runs.filter(y => !y.from && y.version === vid);
  const run = own.find(y => y.pick === 'best') || [...own].sort((a, b) => (runScore(b) ?? -1) - (runScore(a) ?? -1))[0];
  const prof = byId(LIB.models || [], x.how.model), items = [];
  if (!x.main && run) items.push(`<button type="button" data-drawset="${esc(run.id)}" data-drawrecipe="${esc(r.id)}" data-drawver="${esc(vid)}">设成这一版的默认</button>`);
  if (prof?.comfy?.workflow && howKey(x.how) !== howKey(modelHowOf(prof.id, LIB.models || [])))
    items.push(`<button type="button" data-schemesave="${esc(prof.id)}" data-schemeloras="${esc(JSON.stringify(x.how.loras))}" title="这组的 LoRA 和「${esc(prof.name)}」当前使用的不同：可另存为新方案，供其他配方使用">存成方案</button>`);
  return items.length ? ` <details class="head-menu right how-menu"><summary class="btn" title="这组出法的更多操作" aria-label="这组出法的更多操作">⋯</summary><div class="head-menu-pop">${items.join('')}</div></details>` : '';
}
document.addEventListener('click', async e => {
  const d = e.target.closest?.('[data-drawset]'), sv = !d && e.target.closest?.('[data-schemesave]');
  if (!d && !sv) return;
  e.target.closest('.head-menu')?.removeAttribute('open');
  if (d) { const r = byId(LIB.recipes || [], d.dataset.drawrecipe); if (r) setVersionDraw(r, d.dataset.drawver, d.dataset.drawset); return; }
  const m = byId(LIB.models || [], sv.dataset.schemesave);
  if (!m) return;
  const v = await askForm('存成方案', `<label>新方案的名字<input name="name" value="${esc(m.name.replace(/[（(]ComfyUI[）)]\s*$/, ''))} 副本" required></label>
    <p class="muted small">照「${esc(m.name)}」另存，LoRA 改为本组设置。保存到数据文件夹的 models/，其他配方也可选用。</p>`, null, '存');
  if (!v) return;
  try { const s = await api('POST', `/api/models/${encodeURIComponent(m.id)}/save-as`, { ...Object.fromEntries(v), loras: JSON.parse(sv.dataset.schemeloras || '[]') }); await load(); toast('新方案已保存'); location.hash = '#/model/' + encodeURIComponent(s.id); }
  catch (err) { toast(err.message); }
});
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
  if (g.variants) return `<button type="button" class="btn" disabled title="${todo.length} 张过多，AI 一次最多评 ${SCORE_MAX} 张，请在下方按分支分别打分">让 AI 打分</button>`;
  const more = `${g.aiUnscored ? '让 AI 打分' : '让 AI 重新打分'}（先打 ${SCORE_MAX} 张）`;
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
const notesHtml = (attr, n) => `<div class="notes2"><label><span class="good">好</span><textarea ${attr} data-half="good" placeholder="做得好的地方">${esc(n.good)}</textarea></label>
  <label><span class="bad">不好</span><textarea ${attr} data-half="bad" placeholder="存在的问题，供下次改版参考">${esc(n.bad)}</textarea></label></div>`;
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
// 出图卡「⋯」→「改模型…」里的下拉框：默认跟这一版的设置，临时换了模型出的图在这里改。能用的模型都列（不限配方的出图工具，那个只排前面）
function modelSelect(r, x) {
  const def = byId(r.versions || [], x.version)?.settings?.['模型'] || '';
  const ms = recipeModels().sort((a, b) => (a.tool === r.target ? 0 : 1) - (b.tool === r.target ? 0 : 1));
  const names = [...new Set([def, x.model, ...ms.map(m => m.name)].filter(Boolean))];
  if (!names.length) return '';
  return `<label>模型 <select name="model">${names.map(n => `<option value="${n === def ? '' : esc(n)}" ${n === (x.model || def) ? 'selected' : ''}>${esc(modelLabel(n, 'long'))}${n === def ? '（这一版设置的）' : ''}</option>`).join('')}</select></label>`;
}
// 出图卡上这张图怎么出的：「NoobAI-XL 1.1 + 像素 LoRA 0.6」这样一行小字，模型、LoRA 和强度、改过的参数在悬停里。
// 出图条出的图记着 run.how；别的按 run.comfy、run.model、这一版的设置推出来（model-ref.js 的 runHowOf）
const loraShort = id => (LIB.modelFiles || []).find(f => f.id === id)?.short || id;
function howLabel(how) {
  const prof = byId(LIB.models || [], how.model);
  // 方案名常带着 LoRA（「NoobAI-XL 1.1 + 像素 LoRA」）：有 LoRA 时写底模，免得写两遍
  const base = how.loras?.length && prof?._parts?.base ? (prof._parts.base.short || prof._parts.base.name) : modelLabel(how.model);
  return [base, ...(how.loras || []).map(l => `${loraShort(l.file)} ${l.strength}`)].join(' + ');
}
const HOW_PICKED = new Set(['ratio', 'resolution', 'seed']);
const HOW_PARAM = { ratio: '比例', resolution: '分辨率', negative: '负向提示词', seed: 'seed', steps: '步数', cfg: 'CFG', refWeight: '参考图强度', refStart: '参考图起始', denoise: '强度' };
function howTag(r, x) {
  const how = runHowOf(x, byId(r.versions || [], x.version), LIB.models || []);
  if (!how.model) return '';
  const prof = byId(LIB.models || [], how.model);
  // 比例、分辨率、固定的 seed 是这一批的选择，不算「改过参数」（改过的不算平均分）
  const txt = ([k, v]) => `${HOW_PARAM[k] || k} ${String(v).length > 40 ? String(v).slice(0, 40) + '…' : v}`;
  const all = Object.entries(how.params || {}), picked = all.filter(([k]) => HOW_PICKED.has(k)), changed = all.filter(([k]) => !HOW_PICKED.has(k));
  const tip = [`模型：${modelLabel(how.model, 'long')}`, how.loras.length ? `LoRA：${how.loras.map(l => `${loraShort(l.file)} ${l.strength}`).join('、')}` : prof?.comfy?.workflow ? 'LoRA：未添加' : '',
    picked.map(txt).join('、'), changed.length ? `这一批改过：${changed.map(txt).join('、')}` : '', how.derived ? '（历史出图，根据当时的记录推断）' : ''].filter(Boolean).join('\n');
  return `<span class="how-tag small muted" title="${esc(tip)}">${esc(howLabel(how))}${changed.length ? ' · 改过参数' : ''}</span>`;
}
// 「设置」和「提示词」两块（在「改设置」抽屉里，抽屉挂在 body 上，所以找元素用 recipe.js 的 recipeEl / recipeEls，页面和抽屉都找）：跟着选中的模型走。点模型标签时只换这两块，不重画整页（整页重画图片会闪一下）
function renderPanels(r, v, vid) {
  const renders = versionRenders(v);
  const cur = curRender(r, v, vid); // recipe.js：顶上的出图条也用这份
  curRenderModel = cur.main ? '' : cur.model;
  const prof = modelProfile(cur.settings?.['模型'] || cur.model);
  const checks = modelChecks({ ...v, settings: cur.settings, prompt: cur.prompt }, prof);
  // 顶上的出图条已经有的（模型、张数；在线模型还有比例、分辨率），下面的设置小标就不再列一遍
  const draw = cur.prompt ? recipeDrawHtml(r, vid, cur, cur.prompt, '', 'set') : '';
  const bar = draw.includes('data-rdbox') ? rdBars.get(rdKey(r, vid)) : null, bm = bar && drawBarModel(bar);
  const shown = new Set(bm ? ['模型', '张数', ...(rdLocal(bm) ? [] : ['比例', '分辨率'])] : []);
  const kv = Object.entries(cur.settings || {}).filter(([k]) => !shown.has(k));
  // 模型标签单独一块放在「设置」上面：它管下面的设置和提示词两块，不只是提示词
  return `
    <div class="panel model-pick">${renderTabs(r, v, vid, renders, cur)}</div>

    <div class="panel"><h2>设置</h2>
      ${draw}
      ${kv.length ? `<div class="kv">${kv.map(([k, val]) => `<span><b>${esc(k)}</b>${esc(val)}</span>`).join('')}</div>` : ''}
      ${checks.length ? `<ul class="checks">${checks.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
      ${prof ? modelProfileHtml(prof) : ''}
    </div>

    <div class="panel"><h2>提示词${renders.length > 1 ? ` <span class="muted small" style="font-weight:400">${esc(modelLabel(cur.model) || '主提示词')}</span>` : ''}${cur.prompt ? `<span class="h2-copy"><button class="btn primary" data-copy="${esc(cur.prompt)}">复制${cur.negative ? '正向' : ''}提示词</button>${siteBtn(toolOfRecipe(r, prof))}</span>` : ''}</h2>
      ${cur.note ? `<p class="muted small" style="margin:0 0 8px">${esc(cur.note)}</p>` : ''}
      <div class="prompt"><pre>${esc(cur.prompt || '')}</pre></div>
      ${cur.prompt && missingTriggers(prof, cur.prompt).length ? `<p class="trig-warn small"><span class="warn">提示词里没有 LoRA 的触发词 <b>${esc(missingTriggers(prof, cur.prompt).join(', '))}</b></span>
        <button class="btn" data-addtrigger="${esc(missingTriggers(prof, cur.prompt).join(', '))}" data-trigmodel="${esc(cur.main ? '' : cur.model)}" title="加到这份提示词开头，存进配方">加到开头</button></p>` : ''}
      ${cur.negative ? `<div class="extra"><div class="label">负向提示词（需要排除的内容）</div>
        <div class="prompt"><pre>${esc(cur.negative)}</pre><button class="btn copy" data-copy="${esc(cur.negative)}">复制</button></div></div>` : ''}
      ${(cur.extras || []).length ? `<div class="extra"><div class="label">其他写法（${cur.extras.length} 份，展开查看全文和复制）</div>
        ${cur.extras.map(e => `<details class="fold"><summary><span>${esc(e.label)}</span></summary>
          <div class="fold-body"><div class="prompt"><pre>${esc(e.text)}</pre><button class="btn copy" data-copy="${esc(e.text)}">复制</button></div>${variantBody(r, vid, cur, e, prof)}</div></details>`).join('')}</div>` : ''}
    </div>
`;
}
// 「其他写法」里的替换段（场景B、构图C…）：拼好的完整提示词（能直接复制）+ 出图条，出的图记进这个分支
function variantBody(r, vid, cur, e, prof) {
  if (!isVariant(e)) return '';
  const c = VariantPrompt.compose(cur.prompt, e);
  if (c.error) return `<p class="muted small" style="margin:6px 0 0">无法自动拼成完整提示词（${esc(c.error)}），请手动替换后复制。</p>`;
  const id = e.label.split(/[：:（(]/)[0].trim();
  return `<div class="variant-full"><button class="btn" data-copy="${esc(c.prompt)}" title="主提示词里「${esc(c.replaced.slice(0, 12))}…」那一段换成上面这段">复制拼好的完整提示词</button>
      <details class="fold"><summary><span class="muted small">看拼好的完整提示词</span></summary><div class="fold-body"><div class="prompt"><pre>${esc(c.prompt)}</pre></div></div></details>
      ${recipeDrawHtml(r, vid, cur, c.prompt, id)}</div>`;
}
function bindRenderTabs(r, v, vid) {
  recipeEls('[data-render]').forEach(b => b.onclick = () => {
    ui.render[`${r.id}/${vid}`] = b.dataset.render;
    // 出图条的模型跟着标签走（这个模型勾了的话）
    const bar = rdBars.get(rdKey(r, vid)), pid = rdRefId(versionRenders(v).find(x => x.model === b.dataset.render)?.settings?.['模型'] || b.dataset.render);
    const to = bar && bar.models.find(m => rdPid(m) === pid);
    if (to && to.id !== bar.model) { drawBarSetModel(bar, to.id); if (jm?.key === rdKey(r, vid) && /^(quote|failed|done)$/.test(jm.phase)) jm = null; }
    const box = recipeEl('#render-panels');
    if (!box) return rerenderRecipe();
    box.innerHTML = renderPanels(r, v, vid);
    bindRenderTabs(r, v, vid);
  });
  const trig = recipeEl('[data-addtrigger]');
  if (trig) trig.onclick = async () => {
    trig.disabled = true;
    try {
      await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/prompt-prefix`, { version: vid, model: trig.dataset.trigmodel || undefined, text: trig.dataset.addtrigger });
      await load(); toast('触发词加到了提示词开头'); rerenderRecipe();
    } catch (e) { toast(e.message); trig.disabled = false; }
  };
  rdPaint(); // 顶上的出图条也跟着换了的这份提示词重画
}
// ---- 用 ComfyUI 出图：按钮、进度 ----
let comfyJob = null, comfyTimer = 0;
// 出图组上：出图框里改过提示词的那一批，提示一句、给「另存成新的一版」（这一版只有这一批的出图时直接改这一版）
function editedBatchesHtml(r, g) {
  const batches = new Map();
  for (const x of g.runs) if (x.comfy?.batch && (x.comfy.edited || []).some(e => /提示词/.test(e))) (batches.get(x.comfy.batch) || batches.set(x.comfy.batch, []).get(x.comfy.batch)).push(x);
  return [...batches].map(([b, xs]) => {
    const x = xs[0], saved = x.comfy.savedAs, what = x.comfy.edited.filter(e => /提示词/.test(e)).join('、');
    const ids = xs.map(y => y.id).join('、');
    if (saved) return `<p class="batch-note small muted" title="${esc(ids)}">这一批（${xs.length} 张）的提示词${saved === g.id ? '已存进这一版' : `已另存为 ${esc(saved)}`}</p>`;
    return `<p class="batch-note small"><span class="state-chip" data-state="busy" title="${esc(ids)} 出图时改了${esc(what)}，用的提示词在看图时的「出图参数」里">提示词和这一版不一样</span>
      <span class="muted">这一批 ${xs.length} 张</span>
      <button class="btn" data-savebatch="${esc(b)}" data-saveversion="${esc(g.id)}" data-savemodel="${esc(x.model || byId(r.versions || [], g.id)?.settings?.['模型'] || '')}" title="把这一批用的提示词存成版本：这一版只有这一批的出图就直接改这一版，不然另存一版">另存为新的一版</button></p>`;
  }).join('');
}
function bindEditedBatches(r) {
  view.querySelectorAll('[data-savebatch]').forEach(btn => btn.onclick = async () => {
    const req = { version: btn.dataset.saveversion, model: btn.dataset.savemodel, batch: btn.dataset.savebatch };
    const url = `/api/recipes/${encodeURIComponent(r.id)}/comfy-save`;
    let plan;
    try { plan = await api('POST', url, { ...req, dry: true }); } catch (e) { return toast(e.message); }
    const f = await askForm(plan.created ? `另存为 ${plan.version}` : `存进 ${plan.version}`, `
      <p class="muted small">${plan.created ? `在 ${esc(req.version)} 基础上另存一版，参考图和设置照旧` : `${esc(req.version)} 只有这一批的出图，直接改这一版`}</p>
      <label>说明<input name="summary" value="${esc(plan.summary)}"></label>
      <label>改了什么<textarea readonly rows="3">${esc(plan.fix)}</textarea></label>`, null, '存');
    if (!f) return;
    try {
      const res = await api('POST', url, { ...req, summary: f.get('summary') });
      ui.version[r.id] = res.version;
      await load(); render();
      toast(res.created ? `已另存为 ${res.version}` : `已存进 ${res.version}`);
    } catch (e) { toast(e.message); }
  });
}
// ---- 配方页出图条（draw-bar.js，设定图、局部重绘同一个组件）：本地模型和即梦一个框 ----
// 模型只列设置里勾了的（/api/draw/models，sheets.js 的 drawModelsCache），默认是选中标签的模型。用哪份提示词跟着模型走：
// 这一版给它写过（主提示词或 renders 里的）就用那份，换过去时上面的标签一起切；没写过，但和当前这份提示词同一种写法（caps.promptStyle）
// 的直接用当前这份；都不是就在出图条上一行「这一版没有给它的提示词 · 让 AI 写」，主按钮变灰。
// 本地模型：张数、LoRA（方案里的改强度，「＋」挂装好的）、「改参数」（正向、负向、seed、步数、CFG、参考图强度和起始，预填这一版的）→
//   POST /api/recipes/:id/comfy，后台记进出图记录的 how。即梦：比例（预填设置里的「比例」）、分辨率、张数 → 先报价 → 同意了出 →
//   POST runs/from-drafts 带 how（模型、比例、分辨率）。「其他写法」里的替换段各一条出图条，拼好的完整提示词出、图记进那个分支。
// 一次只出一单；状态放在页面外面（rdBars、jm），重画页面、换标签都接得上
const rdBars = new Map(); // key（配方/版本/分支）→ 出图条状态（drawBarState）；换标签、重画都还在
const rdCtxs = new Map(); // key → 这次画的框：{ key, r, v, vid, cur, prompt, variant }
const rdKey = (r, vid, variant = '') => `${r.id}/${vid}/${variant}`;
let jm = null; // 即梦正在出或刚出完的那一单：{ key, phase: quoting|quote|drawing|done|failed|needlogin|loggingin|loggedin, quote, resume, msg, log, progress }
const rdModels = () => (drawModelsCache || []).filter(m => !m.noText2img && m.caps?.text2img !== false);
const rdPid = m => m?.profile || m?.id || '';
const rdRefId = ref => resolveModelRef(ref, LIB.models || []);
// 一个模型的提示词写法：没启用的也要认得出（配方是给即梦写的、即梦没启用，用同一种写法的在线接口照样能出）。没有档案的是即梦新模型、在线接口，都是点名参考图的写法（和后台 recipe-call.mjs 的 styleOf 一样）
const rdStyleOf = ref => {
  const id = rdRefId(ref);
  return !id ? '' : rdModels().find(m => rdPid(m) === id)?.caps?.promptStyle || byId(LIB.models || [], id)?._promptStyle || (id.includes(':') ? 'multi-ref' : '');
};
// 两份是不是同一份（versionRenders 每次给新对象，按主 / 模型名比）
const rdSame = (a, b) => !!a && !!b && !!a.main === !!b.main && (a.main || a.model === b.model);
// 这个模型用哪份提示词：{ rd: versionRenders 的一项, prompt } 或 null（没有）
function rdPromptFor(ctx, m) {
  if (!m) return null;
  const pid = rdPid(m), own = versionRenders(ctx.v).find(x => x.prompt && rdRefId(x.settings?.['模型'] || x.model) === pid);
  // 替换段只拼在当前这份提示词上
  if (ctx.variant) return rdSame(own, ctx.cur) || (m.caps?.promptStyle && m.caps.promptStyle === rdStyleOf(ctx.cur.settings?.['模型'] || ctx.cur.model)) ? { rd: ctx.cur, prompt: ctx.prompt } : null;
  if (own) return { rd: own, prompt: own.prompt };
  // 同一种写法的那份（先看当前标签的）
  const st = m.caps?.promptStyle, same = st && [ctx.cur, ...versionRenders(ctx.v).filter(x => !rdSame(x, ctx.cur))].find(x => x.prompt && rdStyleOf(x.settings?.['模型'] || x.model) === st);
  return same ? { rd: same, prompt: same.prompt } : null;
}
const rdLocal = m => drawBarCaps(m).local;
function rdBar(ctx) {
  let bar = rdBars.get(ctx.key);
  const models = rdModels();
  // 这一版记过默认出法（v.draw，挑出最好的图时记的）：模型、张数、比例、分辨率、LoRA 都先照它
  const vd = versionDrawOf(ctx.v, LIB.models || []);
  if (!bar) {
    const pid = vd?.model || rdRefId(ctx.cur.settings?.['模型'] || ctx.cur.model), dp = vd?.params || {};
    const def = models.find(m => rdPid(m) === pid) || models.find(m => rdPromptFor(ctx, m)) || models[0];
    bar = drawBarState(models, { model: def?.id, ratio: dp.ratio || String(ctx.cur.settings?.['比例'] || '').match(/\d+:\d+/)?.[0] || '1:1',
      need: { ratio: true, count: true }, params: ['prompt', 'negative', 'seed', 'steps', 'cfg', 'refWeight', 'refStart'] });
    // 分辨率照这一版设置里写的（「1.5K（…）」），这个模型没有这一档就用它的默认
    const res = dp.resolution || String(ctx.cur.settings?.['分辨率'] || '').match(/\d(?:\.\d)?K/i)?.[0]?.toUpperCase();
    if (res && drawBarCaps(drawBarModel(bar) || {}).resolutions?.includes(res)) bar.resolution = res;
    if (vd && dp.count && rdPid(drawBarModel(bar)) === vd.model) { bar.count = dp.count; drawBarFit(bar); }
    bar.def = { ratio: bar.ratio, resolution: bar.resolution };
    rdBars.set(ctx.key, bar);
  } else if (bar.models !== models) { bar.models = models; if (!drawBarModel(bar)) drawBarSetModel(bar, models[0]?.id || ''); drawBarFit(bar); }
  bar.opts.optNote = m => rdPromptFor(ctx, m) ? '' : '无提示词';
  rdDrawDefaults(bar, vd);
  bar.opts.need.ratio = !rdLocal(drawBarModel(bar)); // 本地模型的尺寸照设置里的「尺寸」和工作流，不用比例
  return bar;
}
// 出图条的 LoRA 默认照这一版的默认出法（换到别的模型照那个模型的方案）；后台只认方案，所以传给后台的和方案比（loraBody）。
// 配方页和对话里的出图卡片都用
function rdDrawDefaults(bar, vd) {
  const map = vd ? drawLoraMap(vd, LIB.models || []) : null;
  bar.opts.loraDefaults = m => map && rdPid(m) === vd.model ? map : null;
  bar.opts.loraWord = m => map && rdPid(m) === vd.model ? '这一版默认' : '方案里';
  bar.opts.loraBody = 'scheme';
}
// mode：'' 一整条（「其他写法」里的替换段）· 'strip' 配方页顶上那一行（模型 · 张数 · 估时 · 改设置 · 出图，进度也在它下面）·
// 'set' 「改设置」抽屉里的那条（LoRA、比例、分辨率、改参数；没有主按钮，出图在顶上那一行点）。strip 和 set 是同一份（同一个 key、同一个 bar）
function recipeDrawHtml(r, vid, cur, prompt = cur.prompt, variant = '', mode = '') {
  if (!drawModelsCache) return '<p class="muted small rd-wait">正在读取出图模型…</p>';
  const key = rdKey(r, vid, variant), ctx = { key, r, v: byId(r.versions || [], vid) || {}, vid, cur, prompt, variant };
  if (!rdModels().some(m => rdPromptFor(ctx, m))) return ''; // 哪个勾了的模型都没有能用的提示词（比如只写了 Midjourney 的）：不放出图条
  rdCtxs.set(key, ctx);
  return `<div class="rd-box" data-rdbox="${esc(key)}"${mode ? ` data-rdmode="${mode}"` : ''}>${rdInner(ctx, mode)}</div>`;
}
// 本地模型一批大概要多久：和对话里出图卡片同一套（后台 chat-draw 的 fitOf）：这台电脑出过的实际耗时，没有就按显卡估。
// 问一次 GET /api/model-fit（模型页也用它），问到了重画出图条；在线模型不估（报价时就知道了）
let rdFit = null;
function rdSecs(m, count) {
  if (!m || !rdLocal(m) || typeof api !== 'function') return null;
  if (!rdFit) {
    rdFit = { loading: true };
    api('GET', '/api/model-fit').then(d => { rdFit = d || {}; }, () => { rdFit = {}; }).finally(() => { if (location.hash.startsWith('#/recipe/')) rdPaint(); });
    return null;
  }
  const e = (rdFit.models || []).find(x => (x.schemes || []).includes(rdPid(m)));
  const q = e && ((e.quants || []).find(x => x.installed) || e.quants?.[Math.max(0, e.rec ?? 0)]);
  const secs = e?.measured?.secs || q?.secs;
  return secs ? secs * (count || 1) : null;
}
function rdInner(ctx, mode = '') {
  const bar = rdBar(ctx), m = drawBarModel(bar), local = rdLocal(m), p = rdPromptFor(ctx, m);
  // 本地模型的工作流没有读图槽（maxRefs 0）就不用参考图，后台也不传（和以前一样），这里不显示、不拦
  const n = (ctx.v.uploads || []).length, noRefs = local && m?.caps?.maxRefs === 0, mine = jm && jm.key === ctx.key, jmBusy = jm && /^(quoting|drawing)$/.test(jm.phase);
  const comfyRunning = comfyJob?.state === 'running';
  const prof = byId(LIB.models || [], rdPid(m));
  const note = p ? '' : `<span class="rd-miss small"><span class="muted">这一版没有给它的提示词</span>${ctx.v.intent && prof
    ? ` <button type="button" class="btn" data-askfresh data-askshow="让 AI 给 ${esc(ctx.vid)} 写一份「${esc(prof.name)}」的提示词" data-askclaude="${esc(renderAsk(ctx.r, ctx.vid, prof))}">让 AI 写</button>`
    : ` <span class="muted" title="请先填写「画面要求」（版本页签），AI 据此为其他模型编写提示词">· 先写画面要求</span>`}</span>`;
  const why = !p ? '这一版没有给这个模型的提示词' : '';
  const busy = mine && jmBusy;
  let opts;
  if (local) opts = { main: { attr: 'data-rdgo', label: '出图', disabled: !p || comfyRunning, why: why || (comfyRunning ? 'ComfyUI 正在出图，等它出完' : `用这份提示词${noRefs ? '（这个模型不使用参考图）' : `和 ${n} 张参考图`}让本机 ComfyUI 出图；完成后自动写入出图记录`) } };
  else if (mine && jm.phase === 'quote') opts = { before: quoteHtml(jm.quote, `<span class="muted small">${jm.quote?.count ?? bar.count} 张 ${esc(jm.quote?.resolution || bar.resolution || '')}</span> `),
    main: { attr: 'data-rddraw', label: drawPriceLabel(jm.quote), why: `按这个价出图，完成后写入 ${ctx.vid}${ctx.variant ? ' · ' + ctx.variant : ''} 的出图记录` },
    after: '<button type="button" class="btn" data-rdcancel>取消</button>' };
  else opts = { main: { attr: `data-rdquote="${isApiModel(m) ? 'api' : 'jimeng'}"`, label: !busy ? '报价' : jm.phase === 'quoting' ? '正在报价…' : '正在出图…', disabled: !p || jmBusy, why: why || (busy ? '完成后自动写入出图记录' : jmBusy ? '另一份提示词在用在线模型出图，等它出完' : `用这份提示词和 ${n} 张参考图让${isApiModel(m) ? m.providerName : '即梦'}出图；先报价，不${isApiModel(m) ? '花钱' : '扣分'}`) } };
  // 没登录、没勾即梦、正在登录：替换主按钮那一块
  const needLogin = mine && !isApiModel(m) && (jm.phase === 'needlogin' || (jm.phase === 'failed' && /未登录|authentication/i.test(jm.msg || '')));
  if (!local && needLogin) opts = { after: `<span class="state-chip" data-state="bad" title="ArtLoom 尚未登录即梦${jm.phase === 'failed' ? `（${esc(jm.msg)}）` : ''}。点「登录即梦」，在浏览器里确认一下就好">未登录</span><button class="btn primary" data-jmlogin title="在浏览器中打开即梦授权页，确认后即可出图">登录即梦</button>` };
  else if (!local && mine && jm.phase === 'loggingin') opts = { after: '<button class="btn" data-rdcancel>取消登录</button>' };
  if (mode === 'set') return drawBarHtml(bar, { refs: noRefs ? null : n, busy, note, hide: ['model', 'count'] });
  if (mode === 'strip') {
    const secs = local && rdSecs(m, bar.count);
    const est = secs ? `<span class="small muted rd-est" title="按本机以往出图用时估算；没有记录时按显卡估算">${cdSecs(secs)}</span>` : '';
    opts.before = `${est}${opts.before || ''}<button type="button" class="btn" data-drawer="use" title="LoRA、参数，提示词和模型档案">改设置</button>`;
  }
  const html = drawBarHtml(bar, { refs: noRefs ? null : n, busy, note, compact: mode === 'strip', ...opts });
  // 状态行：本地看服务器上的任务（comfyPaint 填），即梦看这一单
  let status = '';
  if (local) status = `<span class="comfy-status muted small" data-comfyfor="${esc(ctx.key)}"></span>`;
  else if (mine) {
    const t = jm.phase === 'quoting' || jm.phase === 'drawing' ? null
      : jm.phase === 'loggingin' ? `已在浏览器中打开即梦授权页，确认后这里会自动继续（最多等 5 分钟）。${jm.login?.url ? `浏览器未打开时<a href="${esc(jm.login.url)}" target="_blank" rel="noopener">点击此处</a>${jm.login.userCode ? `，验证码 <b>${esc(jm.login.userCode)}</b>` : ''}。` : ''}`
      : jm.phase === 'loggedin' ? '即梦登录成功，再点「报价」'
      : jm.phase === 'done' ? esc(jm.msg) : jm.phase === 'quote' || needLogin ? '' : '出图失败：' + esc(jm.msg || '');
    status = t == null ? drawProgressHtml(jm.progress, jm.log?.at(-1) || (jm.phase === 'quoting' ? `正在${isApiModel(m) ? '查价钱' : '问即梦要多少积分'}…` : ''))
      : t ? `<span class="small ${jm.phase === 'failed' ? 'err' : 'muted'}">${t}</span>` : '';
    if (jm.phase === 'failed' && jm.noJimeng) status = `<span class="small err">${esc(jm.msg)}</span> <button class="btn" data-jmsettings title="前往「模型」页启用（无需重启）">前往启用</button>`;
  }
  return html + (status ? `<div class="rd-status">${status}</div>` : '');
}
function rdPaint() {
  recipeEls('[data-rdbox]').forEach(box => { const ctx = rdCtxs.get(box.dataset.rdbox); if (ctx) box.innerHTML = rdInner(ctx, box.dataset.rdmode || ''); });
  rdBind();
}
function rdBind() {
  recipeEls('[data-rdbox]').forEach(box => {
    const ctx = rdCtxs.get(box.dataset.rdbox);
    if (!ctx) return;
    const bar = rdBar(ctx), one = q => box.querySelector(q);
    // 顶上那一行和抽屉里那条是同一份：一边改了两边都重画
    const repaint = () => rdPaint();
    drawBarBind(box, bar, what => {
      if (what !== 'view' && jm?.key === ctx.key && jm.phase === 'quote') requoteSoon(() => rdRequote(ctx.key));
      if (what === 'model') {
        if (jm?.key === ctx.key && /^(quote|failed|done)$/.test(jm.phase)) jm = null; // 换了模型，报的价不算了
        // 这一版给新模型写过别的一份提示词：上面的标签一起切过去（设置、提示词跟着换）
        const p = rdPromptFor(ctx, drawBarModel(bar));
        if (!ctx.variant && p && !rdSame(p.rd, ctx.cur)) {
          ui.render[`${ctx.r.id}/${ctx.vid}`] = p.rd.model;
          const panels = recipeEl('#render-panels');
          if (panels) { panels.innerHTML = renderPanels(ctx.r, ctx.v, ctx.vid); bindRenderTabs(ctx.r, ctx.v, ctx.vid); return; }
        }
      }
      if (what === 'value' && jm?.key === ctx.key && jm.phase === 'quote') jm = null; // 改了张数、分辨率：报的价不算了（上面排了自动重报）
      repaint();
    });
    rdDefaults(ctx, bar, repaint);
    const go = one('[data-rdgo]'), q = one('[data-rdquote]'), d = one('[data-rddraw]'), no = one('[data-rdcancel]');
    if (go) go.onclick = () => rdComfy(ctx, go);
    if (q) q.onclick = () => jimengQuote(ctx);
    if (d) d.onclick = () => jimengDraw(ctx);
    if (no) no.onclick = () => { jm = null; rdPaint(); };
    const li = one('[data-jmlogin]'); if (li) li.onclick = () => jimengLoginFlow(ctx);
    const gs = one('[data-jmsettings]'); if (gs) gs.onclick = () => { jm = null; rdPaint(); openModelSettings(); };
  });
  comfyPaint();
  jimengAuthPrefetch();
}
// 本地模型「改参数」预填的：这一版（这份提示词）的正向、负向、步数、CFG、参考图强度和起始（GET comfy-params，设置里没写的照工作流）。
// 换了模型、换了用哪份提示词才重新问；正向、负向填进框里（改了就是「改了 N 项」），数字的当占位
function rdDefaults(ctx, bar, done) {
  const m = drawBarModel(bar), p = rdPromptFor(ctx, m);
  if (!m || !rdLocal(m) || !p) return;
  const want = `${m.id}|${p.rd.main ? '' : p.rd.model}|${ctx.variant}`;
  if (bar.defFor === want || bar.defLoading === want) return;
  bar.defLoading = want;
  api('GET', `/api/recipes/${encodeURIComponent(ctx.r.id)}/comfy-params?version=${encodeURIComponent(ctx.vid)}&model=${encodeURIComponent(rdPid(m))}&render=${encodeURIComponent(p.rd.main ? '' : p.rd.model)}`)
    .then(d => {
      const { withRef, ...def } = d;
      for (const k of Object.keys(def)) if (def[k] == null) delete def[k];
      if (ctx.variant) def.prompt = ctx.prompt; // 替换段：拼好的完整提示词就是这一份的原样
      bar.opts.defaults = def;
      bar.params.prompt = def.prompt ?? ''; bar.params.negative = def.negative ?? '';
      bar.defFor = want;
    }, () => { bar.defFor = want; bar.opts.defaults = {}; })
    .finally(() => { if (bar.defLoading === want) bar.defLoading = ''; if (rdCtxs.get(ctx.key) && drawBarModel(bar)?.id === m.id) done(); });
}
// ---- 配方出图的一步，不碰页面状态：配方页出图条（rdComfy、jimengQuote、jimengDraw）和对话里的出图卡片（chat-draw.js）都用 ----
// o = { recipe, version, variant?, variantPrompt?: 替换段拼好的完整提示词, model: 出图模型（/api/draw/models 的一项）, body: drawBarBody 的结果,
//       render?: 本地模型用哪份提示词（'' = 主提示词，别的是 renders 里的模型名）, defaults?: 本地「改参数」预填的（和它一样的正向、负向不传，不算改过）,
//       prompt?, refs?, name?: 在线模型报价用, resume?, maxCredits?（即梦）/ approve?（在线接口）: 按报过的价出（draw-bar.js 的 resumeBody）, origin?: 从哪发起（「出图中」小卡用） }
// 本地模型 → POST /api/recipes/:id/comfy，返回 { kind: 'comfy', job: 任务 }；
// 在线模型没 resume → POST /api/draw 报价（不扣分），带 resume → 按报价出，都返回 { kind: 'draw', job: 任务 id }（GET /api/draw/jobs/:id 看）。
// 在线模型按报价出时带 save（{ recipe, version, variant, model, how }）：出好由后台记进这一版的出图记录，任务的 result.runs 是记下的
async function startRecipeDraw(o) {
  if (o.resume) return { kind: 'draw', job: (await api('POST', '/api/draw', { resume: o.resume, ...(o.approve ? { approve: true } : { maxCredits: o.maxCredits }), ...(o.origin ? { origin: o.origin } : {}), ...(o.save ? { save: o.save } : {}) })).job };
  const b = o.body;
  if (drawBarCaps(o.model).local) {
    const ps = { ...(b.params || {}) };
    // 正向、负向和这一版一样的不传（不算改过）；数字的空着就是照这一版
    for (const k of ['prompt', 'negative']) if (k in ps && String(ps[k]).trim() === String(o.defaults?.[k] ?? '').trim()) delete ps[k];
    const job = await api('POST', `/api/recipes/${encodeURIComponent(o.recipe)}/comfy`, { version: o.version, model: rdPid(o.model), render: o.render || '', count: b.count,
      ...(b.loras ? { loras: b.loras } : {}), ...ps, ...(o.variant ? { variant: o.variant, variantPrompt: o.variantPrompt } : {}), ...(o.origin ? { origin: o.origin } : {}) });
    return { kind: 'comfy', job };
  }
  const { job } = await api('POST', '/api/draw', { prompt: o.prompt, model: b.model, ratio: b.ratio, resolution: b.resolution, count: b.count, refs: o.refs || [], name: o.name, quote: true,
    origin: o.origin || { kind: 'recipe', recipe: o.recipe, version: o.version, variant: o.variant || '' } });
  return { kind: 'draw', job };
}
// 等一个出图命令的任务（报价或出图）结束：每 1.5 秒问一次，onTick(任务) 更新进度；没出成抛错，出好 / 报好价返回任务
async function pollDrawJob(id, onTick) {
  let lost = 0;
  for (;;) {
    await new Promise(res => setTimeout(res, 1500));
    let j;
    // 连不上后台（正在重启）：等它回来，单子会接上，id 不变
    try { j = await api('GET', '/api/draw/jobs/' + id); lost = 0; } catch (e) { if (e instanceof TypeError && ++lost < 40) continue; throw e; }
    onTick?.(j);
    if (j.state === 'running') continue;
    if (j.state !== 'quote') creditsAfterDraw(); // topbar.js
    if (j.state === 'failed') throw new Error(j.error || '出图失败');
    return j;
  }
}
async function rdComfy(ctx, btn) {
  const bar = rdBar(ctx), m = drawBarModel(bar), p = rdPromptFor(ctx, m);
  if (!p) return;
  btn.disabled = true;
  try {
    const { job } = await startRecipeDraw({ recipe: ctx.r.id, version: ctx.vid, variant: ctx.variant, variantPrompt: ctx.prompt, model: m, body: drawBarBody(bar),
      render: p.rd.main ? '' : p.rd.model, defaults: bar.opts.defaults });
    comfyWatch(job);
  } catch (e) { toast(e.message); btn.disabled = false; }
}
// 进度写在出图条下面；换了页面再回来也接得上（看的是服务器上的任务）
function comfyPaint() {
  const j = comfyJob, running = j?.state === 'running';
  recipeEls('.comfy-status').forEach(el => {
    const mine = j && el.dataset.comfyfor === `${j.recipe}/${j.version}/${j.variant || ''}`;
    if (running) el.innerHTML = mine ? drawProgressHtml(j.progress, `${j.op ? j.op + '：' : ''}${j.step || '出图中'}`) : esc(`另一批（${j.version}${j.variant ? ' · ' + j.variant : ''}）在出图，等它出完`);
    else if (!mine) el.textContent = 'ComfyUI 未运行时自动启动';
    else if (j.state === 'done') el.textContent = `完成 ${j.done} 张，已写入 ${j.version}${j.variant ? ' · ' + j.variant : ''} 的出图记录${j.secs?.length ? `（每张 ${j.secs.join('、')} 秒）` : ''}`;
    else el.textContent = '出图失败：' + j.error + (j.done ? `（此前完成的 ${j.done} 张已保存）` : '');
  });
  recipeEls('[data-rdgo]').forEach(b => { if (running) { b.disabled = true; b.title = 'ComfyUI 正在出图，等它出完'; } });
}
function comfyWatch(job) {
  comfyJob = job;
  // 进度显示在配方页（打开页面时接上的也算，不管现在在哪一页）
  if (job.recipe) drawCardTrack('comfy:' + job.id, '#/recipe/' + encodeURIComponent(job.recipe));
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
      toast(j.state === 'done' ? (j.op ? `ComfyUI ${j.op}已完成，保存为 ${j.runs.join('、')}` : j.try ? `试跑「${j.try}」已完成` : `ComfyUI 完成 ${j.done} 张，已写入 ${j.version}`) : 'ComfyUI 出图失败：' + j.error);
      notifyDone({ ok: j.state === 'done', text: j.state !== 'done' ? '出图失败：' + j.error : j.op ? `${j.op}好了` : j.try ? `试跑「${j.try}」已完成` : `完成 ${j.done} 张`, where: recipeWhere(j.recipe, j.version), recipe: j.recipe, version: j.version, job: 'comfy:' + j.id });
    }
  }, 3000);
}
// 出图进度条：即梦（GET /api/draw/jobs/:id 的 progress）、ComfyUI（/api/comfy/jobs 每项的 progress）共用。
// p：{ stage, label, elapsed（已经几秒）, estimate（平常几秒，按这台电脑以前的记录）, value/max（ComfyUI 真实的采样步数）,
//      stepsAt（第几秒收到第一步）, done/total（一张一张出时：出好几张/共几张）, limit（最多等多久） }
// 有真实步数按步数走；没有就按平常用时估（即梦只说排队还是生成中，ComfyUI 读模型时也不报进度）；
// 连估计都没有（检查、上传、提交这种短的）就是来回走的条，旁边写在干什么或最后一行日志
function drawProgressHtml(p, lastLog) {
  const bar = (v, text) => `<span class="draw-progress"><progress${v == null ? '' : ` value="${v.toFixed(3)}"`}></progress><span class="small muted">${esc(text)}</span></span>`;
  if (!p) return bar(null, lastLog || '准备中…');
  const c = drawProgressCalc(p);
  return bar(c.f, c.text);
}
// 进度算到几成（0～0.99，算不出是 null）和旁边那句话；页面角落的「出图中」小卡（draw-card.js）也用
function drawProgressCalc(p) {
  if (!p) return { f: null, text: '' };
  if (p.stage === 'download') return { f: 0.97, text: p.label };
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
  } else return { f: null, text: `${p.label}${e ? ` · 已经 ${e} 秒` : ''}` };
  if (p.total > 1) f = ((p.done || 0) + f) / p.total;
  return { f: Math.min(0.99, f), text: `${p.label} · ${note}` };
}
// 即梦报价：价钱醒目，余额跟在后面；「还没扣分」进悬停（按钮上已经写了「最多 N 积分」）
const quoteHtml = (q, what = '') => q?.engine === 'api' ? `<span class="quote" title="${esc((q.note || '') + '。尚未产生费用，点「出图」后才计费')}">${what}<b class="quote-num">${esc(priceText(q))}</b></span>` : `<span class="quote" title="尚未扣除积分，点「出图」后才扣除">${what}<b class="quote-num">${q?.credits ?? '?'} 积分</b> <span class="${q?.balance == null ? 'credit-bad' : 'muted'}">余额 ${q?.balance ?? '查不到'}</span></span>`;
// 页面上有即梦的出图条就在后台先问一次登没登录（CLI 要 3 秒左右，后台会记一会儿），点「用即梦出图」时不用等
let jmAuth = null, jmAuthAsking = null; // { loggedIn, error, at }
function jimengAuthPrefetch(fresh = false) {
  // 页面上有在线模型的出图条才问
  if (!recipeEl('[data-rdquote="jimeng"]') || jmAuthAsking) return jmAuthAsking;
  if (!fresh && jmAuth && Date.now() - jmAuth.at < (jmAuth.loggedIn ? 300e3 : 20e3)) return Promise.resolve(jmAuth);
  jmAuthAsking = api('GET', '/api/jimeng/auth' + (fresh ? '?fresh=1' : '')).then(a => (jmAuth = { ...a, at: Date.now() }), () => null).finally(() => { jmAuthAsking = null; });
  return jmAuthAsking;
}
// 登录即梦：ArtLoom 后台跑 auth login（默认浏览器打开授权页）+ auth wait；这里每 2 秒问一次，登上了就提示接着报价
// 先同步开一个新标签页（还在点击里，不会被拦），等后台拿到授权链接再跳过去：CLI 要几秒，不让人干等。
// live()：还在等吗（点了「不登了」、换了别的框就 false，返回 false）；onLogin(login)：拿到授权链接、验证码。登上了返回 true，没登上抛错
function jimengLoginTab() {
  const tab = window.open('', '_blank');
  if (tab) tab.document.write('<meta charset="utf-8"><title>即梦登录</title><p style="font:16px sans-serif;margin:40px">正在打开即梦的授权页…</p>');
  return tab;
}
async function jimengLoginWait(tab, live, onLogin) {
  try {
    let a = await api('POST', '/api/jimeng/login');
    onLogin?.(a.login);
    if (tab) { if (a.loggedIn) tab.close(); else if (a.login?.url) tab.location.href = a.login.url; }
    for (let i = 0; !a.loggedIn && i < 170; i++) {
      await new Promise(res => setTimeout(res, 2000));
      if (!live()) return false;
      a = await api('GET', '/api/jimeng/auth');
      if (a.login?.state === 'failed') throw new Error(a.login.error || '登录失败');
    }
    if (!a.loggedIn) throw new Error('5 分钟内未在浏览器中确认，请重新点击「登录即梦」');
    jmAuth = { loggedIn: true, at: Date.now() };
    return true;
  } catch (e) { try { tab?.close(); } catch { /* 用户自己关了 */ } throw new Error(/未登录/.test(e.message) ? e.message : '即梦登录失败：' + e.message); }
}
async function jimengLoginFlow(ctx) {
  const tab = jimengLoginTab();
  jm = { key: ctx.key, phase: 'loggingin', log: [] };
  rdPaint();
  const live = () => jm?.key === ctx.key && jm.phase === 'loggingin'; // 点了「不登了」或换了别的框
  try {
    if (!await jimengLoginWait(tab, live, login => { jm.login = login; rdPaint(); })) return;
    jm.phase = 'loggedin';
  } catch (e) { if (jm?.key === ctx.key) { jm.phase = 'failed'; jm.msg = e.message; } }
  rdPaint();
}
async function jimengJob(started, quote) {
  const { job } = await started;
  if (!quote) drawCardTrack('draw:' + job, jm.at);
  return pollDrawJob(job, j => { jm.log = j.log || []; jm.progress = j.progress; if (j.state === 'running') rdPaint(); });
}
// 改了设置后自动重新报价：还在这一页、还是在线模型、没有别的在报在出才报
function rdRequote(key) {
  const ctx = rdCtxs.get(key);
  if (jm || !ctx || !recipeEl(`[data-rdbox="${CSS.escape(key)}"]`)) return;
  const m = drawBarModel(rdBar(ctx));
  if (m && !rdLocal(m) && rdPromptFor(ctx, m) && !drawBarBlocked(rdBar(ctx), (ctx.v.uploads || []).length)) jimengQuote(ctx);
}
// AI 写好新的一版、页面切过去以后：在线模型直接报价，点「出图」才花。别的在报、在出、在登录时不动
function rdQuoteNew(rid, vid) {
  const key = `${rid}/${vid}/`;
  if (!recipeEl(`[data-rdbox="${CSS.escape(key)}"]`) || /^(quoting|drawing|loggingin)$/.test(jm?.phase || '')) return;
  jm = null; // 上一版报的价、出完的结果不留
  rdRequote(key);
}
async function jimengQuote(ctx) {
  requoteStop();
  const { r, v, vid } = ctx, bar = rdBar(ctx), m = drawBarModel(bar), p = rdPromptFor(ctx, m);
  if (!p) return;
  const b = drawBarBody(bar);
  jm = { key: ctx.key, phase: 'quoting', log: [], who: isApiModel(m) ? m.providerName : '即梦' };
  rdPaint();
  try {
    // 先看 ArtLoom 这边的即梦登没登录：没登录直接给「登录即梦」，不去传参考图（传 3 次都会失败）
    const auth = isApiModel(m) ? null : await jimengAuthPrefetch(); // 页面打开时多半已经问过了，这里直接拿结果
    if (auth && !auth.loggedIn && !auth.error) { jm.phase = 'needlogin'; return rdPaint(); }
    const j = await jimengJob(startRecipeDraw({ recipe: r.id, version: vid, variant: ctx.variant, model: m, body: b, prompt: p.prompt, refs: (v.uploads || []).map(u => u.file),
      name: `${vid}${ctx.variant ? '-' + ctx.variant : ''}-${r.id.split('__').slice(-1)[0]}` }), true);
    const [lo, hi] = drawBarCaps(m).count || [b.count, b.count];
    jm.phase = 'quote'; jm.quote = { ...(j.result?.quote || {}), count: Math.min(hi, Math.max(lo, b.count)), resolution: b.resolution }; jm.resume = j.result?.resume;
    // 出图记录的 how：报价时的模型、比例、分辨率（出图时照这一单出）
    jm.how = { model: rdPid(m), params: { ratio: b.ratio, ...(b.resolution ? { resolution: b.resolution } : {}) } };
    jm.modelName = rdRefId(v.settings?.['模型']) === rdPid(m) ? '' : isApiModel(m) ? m.id : (byId(LIB.models || [], rdPid(m))?.name || m.name);
    if (!jm.resume) throw new Error(j.result?.message || `${jm.who}未返回报价`);
  } catch (e) { jm.phase = 'failed'; jm.msg = e.message; jm.noJimeng = /没有这个出图模型/.test(e.message); }
  rdPaint();
}
function jimengDraw(ctx) {
  const { r, vid, variant } = ctx;
  jm.phase = 'drawing'; jm.log = []; jm.progress = null;
  rdPaint();
  // 不是这一版设置里的模型：记上模型名（和 ComfyUI 出的一样）。替换段记成那个分支；how 记出图当时的模型、比例、分辨率
  return jimengFollow(startRecipeDraw({ ...resumeBody(jm.resume, jm.quote), save: { recipe: r.id, version: vid, variant, model: jm.modelName || '', how: jm.how } }), r.id, vid, variant);
}
// 看着在线模型出这一批，出完报结果、刷新出图记录。刷新过页面的从最下面接上
async function jimengFollow(started, rid, vid, variant = '') {
  const r = { id: rid }, key = jm.key;
  let job = '';
  try {
    job = 'draw:' + (await started).job;
    const j = await jimengJob(started, false);
    if (j.result.saveError) throw new Error(`图已完成，在「作品」页，但没有写入出图记录（${j.result.saveError}）`);
    const runs = j.result.runs || [], added = runs.filter(x => !x.duplicate);
    jm.phase = 'done'; jm.msg = `完成 ${j.result.files.length} 张，${added.length ? `已写入 ${vid}${variant ? ' · ' + variant : ''} 的出图记录（${added.map(x => x.id).join('、')}）` : '均与已有出图相同，未重复记录'}`;
    toast(jm.msg);
    notifyDone({ ok: true, text: `完成 ${j.result.files.length} 张`, where: recipeWhere(r.id, vid, variant), recipe: r.id, version: vid, job });
    await load();
    if (location.hash.startsWith('#/recipe/')) render();
  } catch (e) { if (jm?.key === key) { jm.phase = 'failed'; jm.msg = e.message; } toast(`${jm?.who || '在线模型'}出图失败：` + e.message); notifyDone({ ok: false, text: `${jm?.who || '在线模型'}出图失败：` + e.message, where: recipeWhere(r.id, vid, variant), recipe: r.id, version: vid, job }); }
  rdPaint();
}
// 打开页面时，服务器上有还在跑的任务就接着看。等所有脚本都加载完再问：回答来得太快时，画页面要用的后面那几个文件还没到，会断在半路、一直停在「正在出图…」
document.addEventListener('DOMContentLoaded', () => {
  api('GET', '/api/comfy/jobs').then(list => { const j = list.filter(x => x.state === 'running').pop(); if (j) comfyWatch(j); }).catch(() => {});
  api('GET', '/api/jobs').then(d => {
    const x = (d?.jobs || []).filter(y => y.state === 'running' && y.kind === 'recipe' && y.id.startsWith('draw:')).pop();
    if (!x || jm) return;
    jm = { key: `${x.recipe}/${x.version}/${x.variant || ''}`, phase: 'drawing', log: [], progress: x.progress, who: x.model || '在线模型', at: '#/recipe/' + encodeURIComponent(x.recipe) };
    rdPaint();
    jimengFollow({ job: x.id.slice(5) }, x.recipe, x.version, x.variant || '');
  }).catch(() => {});
});
