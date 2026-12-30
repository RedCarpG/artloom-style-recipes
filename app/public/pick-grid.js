// ArtLoom 前端 · 挑图格子（chat-first ②）：一批出好的图排一排，「哪张最好？哪张不要？」
// 点图放大看（大图里 B 最好、X 不要）；右上角 ★ = 最好（能挑几张，再点取消），左上角 ✕ = 不要（变暗，折进「不要的 N 张」）；都没点的算一般。
// 对话里的出图卡（chat-draw.js）和配方页每一版最新那一批（recipe.js 的 runGroupHtml）用同一个。
// 存进 run.pick（PATCH runs/:run，这一批第一次挑时同一批别的记成 ok），平均分怎么折算见 core.js 的 PICK_SCORE
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// 让 AI 先排：一批 4 张以上才给（AI 打分花用量，不自动排）
const PICK_AI_MIN = 4;

// runs：同一批的出图（同一个配方）。o.ai：给「让 AI 先排」按钮（配方页给；对话里不给，那会另开一段对话把这张卡片顶掉）
function pickGridHtml(r, runs, o = {}) {
  if (!r || !runs.length) return '';
  // AI 打过分的按 AI 分排（高的在前，没打的在后）；用户还没挑最好的，AI 觉得最好的那张虚线框标出来
  const ai = runs.some(x => x.aiScore != null);
  const list = ai ? runs.slice().sort((a, b) => (b.aiScore ?? -1) - (a.aiScore ?? -1)) : runs;
  const top = ai && !runs.some(x => x.pick === 'best') ? list[0] : null;
  const keep = list.filter(x => x.pick !== 'drop'), drop = list.filter(x => x.pick === 'drop');
  const nBest = runs.filter(x => x.pick === 'best').length;
  const todo = runs.filter(x => x.aiScore == null);
  const aiBtn = o.ai && runs.length >= PICK_AI_MIN && todo.length && typeof aiScoreBtn === 'function'
    ? aiScoreBtn(r, runs[0].version, todo.slice(0, SCORE_MAX), runs[0].variant || '', '让 AI 先排') : '';
  const head = runs.some(x => x.pick)
    ? `<span class="muted small">挑选完成${nBest ? ` · 最好 ${nBest} 张` : ''}${drop.length ? ` · 不要 ${drop.length} 张` : ''}</span>`
    : '<span class="small">选出最好的和不要的，用于计算平均分和改进下一版</span>';
  const ids = esc(list.map(x => x.id).join(','));
  return `<div class="pk-grid" data-pkrecipe="${esc(r.id)}" data-pkids="${ids}">
    <div class="pk-head">${head}${aiBtn ? `<span class="acts">${aiBtn}</span>` : ''}</div>
    <div class="pk-row">${keep.map(x => pickItemHtml(r, x, x === top)).join('')}</div>
    ${drop.length ? `<details class="pk-drop"><summary class="small muted">不要的 ${drop.length} 张</summary><div class="pk-row">${drop.map(x => pickItemHtml(r, x)).join('')}</div></details>` : ''}
  </div>`;
}
function pickItemHtml(r, x, top) {
  const label = `${x.version}${x.variant ? ' · ' + x.variant : ''} · ${x.id}`;
  const tip = [label, x.score != null ? `我的评分 ${x.score} 分（已打分时以分数为准）` : '', x.aiScore != null ? `AI ${x.aiScore} 分` : '', top ? 'AI 觉得这张最好' : ''].filter(Boolean).join('\n');
  return `<div class="pk-item" data-pick-state="${esc(x.pick || '')}"${top ? ' data-aitop' : ''}>
    <img src="${thumbOf(dataUrl(`${r._dir}/${x.file}`))}" ${LAZY} data-pkzoom="${esc(x.id)}" title="${esc(tip)}" alt="${esc(label)}">
    <button type="button" class="pk-btn pk-x" data-pkset="drop" data-pkrun="${esc(x.id)}" aria-pressed="${x.pick === 'drop'}" title="${x.pick === 'drop' ? '取消「不要」' : '不要（还算进平均分，按 3 分）'}" aria-label="不要">✕</button>
    <button type="button" class="pk-btn pk-best" data-pkset="best" data-pkrun="${esc(x.id)}" aria-pressed="${x.pick === 'best'}" title="${x.pick === 'best' ? '取消最好' : BEST_TIP}" aria-label="最好">★</button>
    ${x.aiScore != null ? `<span class="pk-ai small" title="AI 打的分">AI ${esc(x.aiScore)}</span>` : ''}
  </div>`;
}

// 一张图的挑选：最好 / 一般 / 不要三个按钮（出图卡、转换结果卡、看大图右边都用它）。再点一次取消。
// 打过具体分的（⋯ →「打分…」）旁边写分：平均分按分算，不看挑的
// 「最好」和「收藏」的区别（试用时分不清）：最好管评分和改下一版，收藏只为以后找图
const BEST_TIP = '最好：计入平均分（按 8 分），供 AI 改进下一版时参考；可多选。\n只想以后方便找到这张图，请用 ♡ 收藏';
const PICK_TIP = { best: BEST_TIP, ok: '一般（按 6 分计算）', drop: '不要（按 3 分计算，保留图片）' };
function pickSegHtml(r, x) {
  return `<span class="pick3" role="group" aria-label="挑选图片" data-picksrecipe="${esc(r.id)}" data-picksrun="${esc(x.id)}">${Object.entries(PICK_WORD).map(([k, t]) =>
    `<button type="button" data-pickset="${k}" aria-pressed="${x.pick === k}" title="${x.pick === k ? '再点一次取消' : PICK_TIP[k]}">${t}</button>`).join('')}</span>`
    + (x.score != null ? `<span class="tag score-tag" title="我的评分，平均分以此为准。可在「⋯」→「打分…」中修改或清除">${esc(x.score)} 分</span>` : '');
}
// 「打分…」：要写具体分数时用（以前卡上那排星星）
async function scoreDialog(r, x) {
  const f = await askForm(`给 ${x.id} 打分`, `<label title="打分后，平均分以分数为准">我的评分 <select name="score">${scoreOptions(x.score)}</select></label>`, null, '保存');
  if (f) saveRun(r, x.id, { score: f.get('score') === '' ? null : Number(f.get('score')) }); // recipe.js
}
const scoreOptions = cur => ['', 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(n => `<option value="${n}" ${n === '' ? (cur == null ? 'selected' : '') : n === cur ? 'selected' : ''}>${n === '' ? '不打分，以挑选结果计算' : n + ' 分'}</option>`).join('')
  + (cur === 0 ? '<option value="0" selected>0 分</option>' : '');

// 存一张的挑选：再点同一个就取消（回到一般；这一批第一次挑之前就是没挑）。存好重读 ArtLoom，配方页重画、对话里的出图卡重画
// clear：三个按钮上再点一次是取消（没挑过），不是回到一般
async function savePick(r, x, val, clear = false) {
  const pick = x.pick === val ? (clear || val === 'ok' ? null : 'ok') : val;
  const { _draw, ...res } = await api('PATCH', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(x.id)}`, { pick });
  if (!('pick' in res)) delete x.pick;
  Object.assign(x, res);
  if (x.score != null && pick) toast(`已保存。这张打过 ${x.score} 分，平均分还按 ${x.score} 分算`);
  // 挑了「最好」：这一版还没有默认出法，后台记成了这张那组；已经有了、这张是另一组，给个按钮
  if (_draw?.set) { forgetDrawBars(r, x.version); drawUndoToast(r, x.version, '已设为这一版的默认', _draw.undo); }
  else if (_draw?.other) toastAct('这张和这一版的默认不是一种出法', '设成这一版的默认', () => setVersionDraw(r, x.version, x.id));
  return x;
}
// 这一版的默认出法（v.draw）改了：配方页、对话卡片上那一版的出图条重新照它预选
function forgetDrawBars(r, vid) {
  if (typeof rdBars !== 'undefined') for (const k of [...rdBars.keys()]) if (k.startsWith(`${r.id}/${vid}/`)) rdBars.delete(k);
}
// 照一张图那组设成这一版的默认出法（出图组「⋯」、挑图后的提示用）
async function setVersionDraw(r, vid, runId) {
  try {
    const { undo } = await api('PUT', `/api/recipes/${encodeURIComponent(r.id)}/versions/${encodeURIComponent(vid)}/draw`, { from: runId });
    forgetDrawBars(r, vid);
    await load();
    if (location.hash.startsWith('#/recipe/')) render();
    drawUndoToast(r, vid, '设成了这一版的默认', undo);
  } catch (e) { toast(e.message); }
}
function drawUndoToast(r, vid, msg, token) {
  toastAct(msg, '撤销', async () => {
    try { await api('POST', '/api/undo', { token }); forgetDrawBars(r, vid); await load(); render(); toast('已撤销'); } catch (e) { toast(e.message); }
  });
}
async function pickAndRefresh(r, x, val, clear = false) {
  try { await savePick(r, x, val, clear); } catch (e) { return toast(e.message); }
  await load();
  if (location.hash.startsWith('#/recipe/')) render();
  if (typeof cdPaintAll === 'function') cdPaintAll();
}

// 点击挂在 document 上一次：格子在配方页（view）和对话面板里都有，重画了也不用重绑
document.addEventListener('click', e => {
  const s = e.target.closest?.('[data-pickset]'), box = s?.closest('.pick3');
  if (box && !box.closest('.viewer-side')) { // 看大图里的由 images.js 管（关掉大图才重画页面）
    const r = byId(LIB.recipes || [], box.dataset.picksrecipe), x = r && byId(r.runs || [], box.dataset.picksrun);
    if (x) { s.disabled = true; pickAndRefresh(r, x, s.dataset.pickset, true); }
    return;
  }
  const g = e.target.closest?.('.pk-grid');
  if (!g) return;
  const r = byId(LIB.recipes || [], g.dataset.pkrecipe);
  if (!r) return;
  const b = e.target.closest('[data-pkset]');
  if (b) {
    const x = byId(r.runs || [], b.dataset.pkrun);
    if (x) { b.disabled = true; pickAndRefresh(r, x, b.dataset.pkset); }
    return;
  }
  const img = e.target.closest('[data-pkzoom]');
  if (!img) return;
  // 大图里左右翻只在这一批里翻
  const items = g.dataset.pkids.split(',').map(id => byId(r.runs || [], id)).filter(Boolean).map(x => runZoom(r, x));
  const i = items.findIndex(z => z.ctx.run === img.dataset.pkzoom);
  if (i >= 0) showImage(items[i].src, items[i].caption, items[i].ctx, { items, i });
});

// 配方页：每一版最新的那一批（本地出图、即梦出的一批），还有没挑也没打分的，出图组上方放一排挑图格子；全打过分、没挑过的旧批不出。挑完了：最新的一版一直留着（接着写下一版），旧的版本只留到关掉页面
const pkShown = new Set();
function latestBatchRuns(g, newest = false) {
  const own = g.runs.filter(x => !x.from);
  const b = own.find(x => runBatch(x)); // g.runs 新的在前
  if (!b) return [];
  const rs = own.filter(x => runBatch(x) === runBatch(b)).reverse(); // 格子里按出图顺序
  if (rs.some(x => myScore(x) == null)) pkShown.add(runBatch(b));
  return pkShown.has(runBatch(b)) || (newest && rs.some(x => x.pick)) ? rs : [];
}
