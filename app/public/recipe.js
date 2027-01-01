// ArtLoom 前端 · 配方页：pageRecipe（标题行、出图条、参考图、出图）、右边的抽屉（改设置、版本详情、经验）和「⋯」菜单、画面要求、经验、出图卡和评价小窗、让 AI 打分的话（SCORE_RULES）、bindRecipe
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

function pageRecipe(id) {
  setNav('recipes');
  const r = byId(LIB.recipes, id);
  if (!r || r._error || isConvert(r)) clearRecipeDrawer();
  if (!r) return view.innerHTML = emptyHtml('layers', '找不到这个配方', '可能已删除或改名。', '<a class="btn primary" href="#/recipes">查看所有配方</a>');
  if (r._error) return view.innerHTML = `<p>${esc(r._error)}</p>`;
  if (isConvert(r)) return pageConvert(r); // 转换配方另有一页（convert.js）
  // 模型候选只列设置里勾了的出图模型（recipeModels）：列表还没取过就取一次，取到了还在这一页就重画
  if (!drawModelsCache && !pageRecipe.loading) {
    const at = location.hash;
    pageRecipe.loading = true;
    // 后台还在问即梦 CLI（第一次要几秒）时不记缓存：过 3 秒再取一次，取到了出图条才画得出来
    loadDrawModels().then(res => {
      if (location.hash !== at) return;
      if (drawModelsCache) render(); else if (res?.pending) setTimeout(() => { if (location.hash === at) render(); }, 3000);
    }).catch(() => {}).finally(() => { pageRecipe.loading = false; });
  }
  const versions = r.versions || [];
  const best = bestRun(r);
  const vid = ui.version[id] && byId(versions, ui.version[id]) ? ui.version[id] : versions.at(-1)?.id;
  const v = byId(versions, vid) || {};
  const c = charOf(r), s = styleOf(r);
  // 出图筛选：这一版（跟着顶部选的版本走，默认）或全部版本 → 分支（只看这一版时才有）→ 收藏、没打分、高分
  // 版本只在顶部选一处，免得提示词看的是一版、出图看的是另一版
  const scope = ui.filter[id] === 'all' ? 'all' : 'this';
  const filter = scope === 'all' || !vid ? 'all' : vid;
  const fv = filter === 'all' ? null : byId(versions, filter);
  const branches = fv ? variantGroups(fv, (r.runs || []).filter(x => x.version === filter)) : null;
  const branch = branches && branches.some(b => b.id === ui.branch[id]) ? ui.branch[id] : null; // null = 全部分支
  const only = ui.only[id] || '';
  const ONLY = { fav: ['♥ 收藏', x => FAV.has(`${r._dir}/${x.file}`)], mine: ['未挑选', x => myScore(x) == null],
    ai: ['待 AI 评分', x => x.aiScore == null], good: ['8 分以上', x => (runScore(x) ?? 0) >= 8] };
  // 模型：这个范围里的出图用过不止一种模型 + LoRA 时才能按它筛，顺便看各组的平均分（分组和版本标题上的一样，model-ref.js 的 howGroups）
  const inScope = (r.runs || []).filter(x => (filter === 'all' || x.version === filter) && (branch == null || (x.variant || '') === branch));
  const models = howGroups(inScope, x => byId(versions, x.version), LIB.models || []);
  const groupOf = new Map(models.flatMap(g => g.runs.map(x => [x, g.key])));
  const modelSel = models.length > 1 && models.some(g => g.key === ui.model[id]) ? ui.model[id] : '';
  const runs = inScope.filter(x => (!only || ONLY[only][1](x)) && (!modelSel || groupOf.get(x) === modelSel)).slice().reverse();
  const narrowed = branch != null || !!only || !!modelSel;
  const modelAvg = g => { const sc = scoredRuns(g.runs).map(runScore).filter(n => n != null); return sc.length ? (sc.reduce((a, b) => a + b, 0) / sc.length).toFixed(1) : null; };
  // 一版的提示词：主模型那份（prompt、settings、extras）加上 renders 里给别的模型写的
  // 出图按版本分组（新版本在前）；当前这一版没出图也列出来，好往里拖
  const runGroups = versions.slice().reverse()
    .filter(x => filter === 'all' ? (!narrowed && x.id === vid) || runs.some(y => y.version === x.id) : x.id === filter)
    .map(x => {
      const rs = runs.filter(y => y.version === x.id);
      let variants = variantGroups(x, rs);
      if (variants && branch != null) variants = variants.filter(vg => vg.id === branch);
      if (variants && narrowed) variants = variants.filter(vg => vg.runs.length);
      return { ...runStats(rs, x), id: x.id, variants };
    });
  const chip = (attr, val, on, text, n) => `<button class="chip ${on ? 'on' : ''}" ${attr}="${esc(val)}">${esc(text)}${n != null ? `<span class="n">${n}</span>` : ''}</button>`;
  const opt = (val, cur, text) => `<option value="${esc(val)}" ${val === cur ? 'selected' : ''}>${esc(text)}</option>`;
  const total = (r.runs || []).length;
  // 新打开这个配方、换版本或筛选时，出图卡先画前面一批，剩下的紧接着分批补上（drainRuns）；打分、存东西这类原地重画还是一次画全，滚动位置不丢
  runBudget = keptFor !== location.hash || recipeLazy ? RUN_BATCH : Infinity;
  recipeLazy = false; runPending = [];
  const gen = ++runGen;

  // 「改设置」「版本详情」「经验」三个抽屉：新打开这个配方时都收着；打分、存东西这类原地重画照原样开着
  const samePage = keptFor === location.hash;
  if (!samePage) recipeDrawer = '';
  const cur = curRender(r, v, vid);
  const vrs = (r.runs || []).filter(x => x.version === vid), vst = runStats(vrs, v), todo = vrs.filter(x => myScore(x) == null).length;
  const avgTip = [`${vid} 我的平均分：${vst.avg ?? '未评分'}`, mineTip(vst.primary || vst), `AI 平均分：${vst.aiAvg ?? '未评分'}`, vst.primary ? `只算 ${vst.primary.label} 出的图` : '', vst.fixed ? `不算修过的 ${vst.fixed} 张` : ''].filter(Boolean).join('\n');
  const vtip = x => [x.summary, x.basedOn ? `在 ${x.basedOn} 基础上改` : '', best && best.version === x.id ? `★ 出过最高分（${best.score} 分）` : ''].filter(Boolean).join('\n');

  // 顶上的大图：这一版最好的一张，没出过图就用配方封面；版本按钮上是各版最好的一张
  const topRun = id => (r.runs || []).filter(x => x.version === id).reduce((a, x) => !a || (runScore(x) ?? -1) >= (runScore(a) ?? -1) ? x : a, null);
  const shot = x => x ? dataUrl(`${r._dir}/${x.file}`) : '';
  view.innerHTML = `${heroHtml(shot(topRun(vid)) || recipeCover(r))}${backLink('#/recipes', '所有配方')}
    <div class="rhead">
      <h1 title="${esc(recipeInfo(r))}">${esc(recipeName(r))}</h1>
      <div class="versions">${versions.map(x => `<button data-version="${esc(x.id)}" class="${x.id === vid ? 'on' : ''}" title="${esc(vtip(x))}"${topRun(x.id) ? ` style="--shot:url('${thumbOf(shot(topRun(x.id)))}')"` : ''}>${esc(x.id)}${best && best.version === x.id ? ' ★' : ''}</button>`).join('')}</div>
      <span class="rhead-acts"><button type="button" class="btn" data-drawer="ver" title="${esc([v.summary, '画面要求、本版改动、和上一版对比'].filter(Boolean).join('\n'))}">版本详情</button>${recipeMenu(r, v, vid)}</span>
    </div>

    <div class="recipe-body">
    <div class="panel rd-strip">${(cur.prompt && recipeDrawHtml(r, vid, cur, cur.prompt, '', 'strip'))
      || `<div class="db-row"><span class="muted small">${drawModelsCache ? '这一版没有能直接出图的提示词' : '正在读取出图模型…'}</span><span class="acts"><button type="button" class="btn" data-drawer="use" title="复制提示词用于其他工具，查看设置和模型档案">改设置</button></span></div>`}</div>

    ${batchPanel(r, vid, runGroups)}
    <div class="panel recipe-refs"><h2>参考图 <span class="muted small" style="font-weight:400" title="点击放大；右键复制图片、更换">${(v.uploads || []).length} 张</span></h2>
      <div class="uploads">${(v.uploads || []).map(u => `<div class="upload" title="${esc([u.slot, u.use].filter(Boolean).join('：'))}">
        <img src="${thumbUrl(u.file)}" ${LAZY} data-zoom="${dataUrl(u.file)}" alt="">
        <div class="meta"><span class="slot">${esc(u.slot)}</span> <span class="muted small">${esc(u.use || '')}</span></div>
        ${/^(characters|styles)\//.test(u.file) ? menuActs(`<button class="btn" data-swap="${esc(u.slot)}" title="${vrs.length ? '这一版已经有出图记录，更换图片会另存为新版本，旧版本评分不受影响' : '更换为角色卡、风格卡中的其他图片'}">更换</button>`) : ''}</div>`).join('')}</div>
    </div>

    <div class="panel"><div class="panel-head drop-head"><h2>出图 <span class="muted small rd-avg" style="font-weight:400" title="${esc(avgTip)}">${esc(vid || '')}${vrs.length ? ` · ${vst.avg != null ? `均分 ${vst.avg}` : vst.aiAvg != null ? `AI 均分 ${vst.aiAvg}` : '未评分'}` : ' · 未出图'}</span>
      ${todo ? `<button type="button" class="chip todo-chip" data-nextscore title="从第一张开始挑选：放大查看，B 最好、N 一般、X 不要，标记后自动跳到下一张">未挑选的 ${todo}</button>` : ''}</h2>
      ${dropLabel({ id: 'drop', file: 'file', small: vrs.length, text: '拖入完成的图片，或点击选择文件、Ctrl+V 粘贴' })}</div>
      ${vrs.length || filter === 'all' ? '' : otherBestHtml(r, vid)}
      <div class="filter"><div class="frow">
        <span class="seg">${vid ? chip('data-filter', 'this', scope === 'this', vid, vrs.length) : ''}${chip('data-filter', 'all', filter === 'all', '全部版本', total)}</span>
        ${branches ? `<label class="fsel ${branch != null ? 'on' : ''}">分支 <select data-branchsel>${opt('*', branch == null ? '*' : branch, '全部')}
          ${branches.map(b => opt(b.id, branch, `${b.id || '主提示词'}（${b.runs.length}）`)).join('')}</select></label>` : ''}
        ${models.length > 1 ? `<label class="fsel ${modelSel ? 'on' : ''}" title="按模型和 LoRA 筛；换了 LoRA 或强度的算另一组">模型 <select data-modelsel>${opt('', modelSel, '全部')}
          ${models.map(g => opt(g.key, modelSel, `${howGroupLabel(g.how)}${modelAvg(g) ? ` · 均分 ${modelAvg(g)}` : ''}（${g.runs.length}）`)).join('')}</select></label>` : ''}
        <span class="seg">${chip('data-only', '', !only, '不限')}${Object.entries(ONLY).map(([k, [t]]) => chip('data-only', k, only === k, t)).join('')}</span>
        <span class="muted small fcount">${filter === 'all' && !narrowed ? `共 ${total} 张` : `${runs.length} / ${total} 张`}</span>
        ${ui.picked.length ? `<span class="fcompare"><button class="btn" id="compare" title="${ui.picked.length === 2 ? '两张并排对比' : '再选一张：图上的「⋯」→「选来对比」'}" ${ui.picked.length === 2 ? '' : 'disabled'}>并排对比 ${ui.picked.length}/2</button><button type="button" class="btn" id="uncompare" title="取消对比" aria-label="取消对比">✕</button></span>` : ''}
      </div></div>
      ${narrowed && !runs.length ? '<p class="muted">没有符合条件的出图。</p>' : ''}
      ${runGroups.map(g => runGroupHtml(r, g, best)).join('')}
    </div>
    </div>`;


  fillRecipeDrawer(`      <div class="rdrawer-head"><b data-drawertitle>${esc(DRAWERS[recipeDrawer] || '')}</b><button type="button" class="btn" data-drawerclose title="收起（Esc）">✕</button></div>
      <div class="rdrawer-body">
      <div class="rtab" data-rtab="use" ${recipeDrawer === 'use' ? '' : 'hidden'}>
        <div id="render-panels">${renderPanels(r, v, vid)}</div>
      </div>
      <div class="rtab" data-rtab="ver" ${recipeDrawer === 'ver' ? '' : 'hidden'}>
        ${aboutPanel(r, v, vid, best)}
        ${intentPanel(r, v, vid)}
        ${changesPanel(r, v, vid)}
      </div>
      <div class="rtab" data-rtab="lessons" ${recipeDrawer === 'lessons' ? '' : 'hidden'}>
      ${(r.lessons || []).length ? `<div class="panel"><h2>本配方已验证的经验${r.lessons.some(l => Lessons.evidenceOf(l, r, LIB.recipes || [], LIB.models || []).warns.length) ? `<span class="h2-acts"><button class="btn" data-askfresh data-askshow="让 AI 给 ${esc(recipeName(r))} 的经验补上依据" data-askclaude="${esc(lessonsAsk(r))}" title="为每条经验注明对比的两个版本和依据图片，分数由页面实时计算">让 AI 补依据</button></span>` : ''}</h2><p class="muted small" style="margin:-6px 0 4px">点击查看依据：对比的版本、分数变化和相关图片。</p><ul class="list lessons">${r.lessons.map(l => lessonHtml(l, r)).join('')}</ul>
        <p class="muted small" style="margin:8px 0 0">标签表示适用范围：「通用」适用于所有模型；「多图参考」适用于即梦这类传入参考图、以文字指定图号的模型；标注具体模型名的仅适用于该模型。换模型时，未在新模型上验证的需重新测试。</p></div>`
        : '<div class="panel"><h2>本配方已验证的经验</h2><p class="muted small" style="margin:0">暂无。改版并打分后，AI 会在编写下一版时将对比结论记录在此，供后续参考。</p></div>'}
      </div>
      </div>`, samePage);
  bindRecipe(r, vid);
  bindRecipeDrawer();
  bindHero(); // cinema.js
  drainRuns(r, best, gen);
}

// 出图卡分批画：一下子画几百张卡要好几百毫秒，出图越多越慢。先画 RUN_BATCH 张（第一屏够了），
// 剩下的每次补一批，补完为止（放大看图时的上一张、下一张按页面上的图算，所以还是都画上，只是不卡着第一屏）
const RUN_BATCH = 24;
let runBudget = Infinity, runPending = [], runGen = 0, recipeLazy = false;
function drainRuns(r, best, gen) {
  const step = () => {
    if (gen !== runGen) return; // 页面已经重画了
    const k = runPending.findIndex(p => p.later.length);
    if (k < 0) return;
    const p = runPending[k], box = view.querySelector(`[data-runpend="${k}"]`);
    if (!box) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = p.later.splice(0, RUN_BATCH).map(x => runCard(r, x, best, p.variants)).join('');
    const cards = [...tmp.children];
    box.append(...cards);
    cards.forEach(c => bindRunCards(c, r));
    later(step);
  };
  later(step);
}
// 浏览器闲下来再补（先把第一屏的图画出来）；最多等半秒
const later = f => window.requestIdleCallback ? requestIdleCallback(f, { timeout: 500 }) : setTimeout(f, 0);

// 配方页平时只放「看图、出图、打分」；别的收进右边的抽屉（样子和「问 AI」面板一样，从右边滑出来），一次开一个：
//   use「改设置」：目标模型和给别的模型写一份、设置、字数和档案检查、提示词（复制、打开即梦）、模型档案、LoRA 和参数（出图条的完整一条）
//   ver「版本详情」：角色、造型、风格、用途这些小标和版本说明，画面要求，这一版改了什么，和上一版对比
//   lessons「经验」：从标题行的「⋯」菜单打开
// 开着哪个记在页面上（recipeDrawer），打分、存东西这类原地重画还开着；换了配方就收起
const DRAWERS = { use: '改设置', ver: '版本详情', lessons: '经验' };
let recipeDrawer = '';
// 抽屉挂在 body 上，不在 view 里：main 是 container（style.css 的 container-type），里面的 position: fixed 会跟着 main 走，不贴着窗口
const recipeDrawerEl = Object.assign(document.createElement('aside'), { className: 'rdrawer' });
recipeDrawerEl.setAttribute('aria-label', '配方的设置和详情');
document.body.append(recipeDrawerEl);
// 配方页上找元素：页面（view）和抽屉里都找
const recipeEls = sel => [...view.querySelectorAll(sel), ...recipeDrawerEl.querySelectorAll(sel)];
const recipeEl = sel => view.querySelector(sel) || recipeDrawerEl.querySelector(sel);
function clearRecipeDrawer() { recipeDrawer = ''; delete recipeDrawerEl.dataset.open; recipeDrawerEl.innerHTML = ''; document.body.classList.remove('rdrawer-open'); }
addEventListener('hashchange', () => { if (!location.hash.startsWith('#/recipe/')) clearRecipeDrawer(); });
// 换内容：同一页重画（打分、存东西）时折叠块开着的照开、滚动位置留住（和 app.js 的 render 对页面做的一样）
function fillRecipeDrawer(html, same) {
  const body = recipeDrawerEl.querySelector('.rdrawer-body'), y = same && body ? body.scrollTop : 0;
  const keys = () => { const seen = {}; return [...recipeDrawerEl.querySelectorAll('details')].map(d => { const n = (d.querySelector(':scope > summary')?.textContent || '').replace(/\d+/g, '#').trim(); seen[n] = (seen[n] || 0) + 1; return [d, `${n}#${seen[n]}`]; }); };
  const open = same ? new Map(keys().map(([d, k]) => [k, d.open])) : new Map();
  recipeDrawerEl.innerHTML = html;
  for (const [d, k] of keys()) if (open.has(k)) d.open = open.get(k);
  if (recipeDrawer) recipeDrawerEl.dataset.open = recipeDrawer; else delete recipeDrawerEl.dataset.open;
  document.body.classList.toggle('rdrawer-open', !!recipeDrawer);
  const nb = recipeDrawerEl.querySelector('.rdrawer-body');
  if (nb) nb.scrollTop = y;
}
function setRecipeDrawer(k) {
  recipeDrawer = DRAWERS[k] && recipeDrawer !== k ? k : '';
  const d = recipeDrawerEl;
  if (recipeDrawer) d.dataset.open = recipeDrawer; else delete d.dataset.open;
  document.body.classList.toggle('rdrawer-open', !!recipeDrawer);
  const t = d.querySelector('[data-drawertitle]');
  if (t && recipeDrawer) t.textContent = DRAWERS[recipeDrawer]; // 收起时标题留着，滑出去的时候不变空
  d.querySelectorAll('[data-rtab]').forEach(p => { if (recipeDrawer) p.hidden = p.dataset.rtab !== recipeDrawer; });
  view.querySelectorAll('[data-drawer]').forEach(b => b.setAttribute('aria-expanded', String(b.dataset.drawer === recipeDrawer)));
  const body = d.querySelector('.rdrawer-body');
  if (body && recipeDrawer) body.scrollTop = 0;
}
function bindRecipeDrawer() {
  recipeDrawerEl.querySelector('[data-drawerclose]')?.addEventListener('click', () => setRecipeDrawer(''));
  // 「⋯」里点了一项（弹窗、填进对话框的）就收起菜单
  view.querySelectorAll('.rhead .head-menu-pop button').forEach(b => b.addEventListener('click', () => b.closest('.head-menu')?.removeAttribute('open')));
  view.querySelectorAll('[data-drawer]').forEach(b => b.setAttribute('aria-expanded', String(b.dataset.drawer === recipeDrawer)));
}
// 打开抽屉的按钮：出图条（重画时换新的）和菜单里都有，挂在 view 上一次
view.addEventListener('click', e => {
  const b = e.target.closest('[data-drawer]');
  if (!b || !view.contains(b)) return;
  b.closest('.head-menu')?.removeAttribute('open');
  setRecipeDrawer(b.dataset.drawer);
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !recipeDrawer || modal.open || e.defaultPrevented) return;
  if (recipeDrawerEl.dataset.open) setRecipeDrawer('');
});
// 标题悬停：角色 · 造型 · 风格 · 用途 · 状态（以前标题下面那串小标）
function recipeInfo(r) {
  const c = charOf(r), s = styleOf(r);
  return [c && `角色：${c.name}`, c && r.look && `造型：${lookName(c, r.look)}`, s && `风格：${s.name}`, r.purpose && `用途：${r.purpose}`, r.status].filter(Boolean).join(' · ');
}
// 「版本详情」抽屉的第一块：小标（能点去角色、风格页）、这一版的说明
function aboutPanel(r, v, vid, best) {
  const c = charOf(r), s = styleOf(r);
  return `<div class="panel"><h2>${esc(vid || '这个配方')}</h2>
    <div class="tags" style="margin:0 0 8px">
      ${c ? `<a class="tag" href="#/character/${encodeURIComponent(c.id)}">角色：${esc(c.name)}</a>` : ''}
      ${c && r.look ? `<span class="tag">造型：${esc(lookName(c, r.look))}</span>` : ''}
      ${s ? `<a class="tag" href="#/style/${encodeURIComponent(s.id)}">风格：${esc(s.name)}</a>` : ''}
      ${r.purpose ? `<span class="tag">用途：${esc(r.purpose)}</span>` : ''}
      ${r.status ? `<span class="tag ${r.status === '已验证' ? 'ok' : ''}">${esc(r.status)}</span>` : ''}
    </div>
    <p class="vsum" style="margin:0">${esc(v.summary || '未填写这一版的说明。')}${v.basedOn ? `<span class="muted">（在 ${esc(v.basedOn)} 基础上改）</span>` : ''}</p>
    ${best ? `<p class="muted small" style="margin:6px 0 0">★ 是出过最高分（${best.score} 分）的版本：${esc(best.version)}</p>` : ''}</div>`;
}
// 标题行的「⋯」：不常用的（经验、让 AI 改下一版、挑参考图、换造型、拆开）。样子和角色页的「⋯」一样（character.js 的 charMenu）
function recipeMenu(r, v, vid) {
  const c = charOf(r), n = (r.lessons || []).length;
  const items = [
    `<button type="button" data-drawer="lessons">经验${n ? `（${n} 条）` : ''}</button>`,
    vid ? `<button type="button" data-nextround title="填写修改要求后，由 AI 写新的一版">让 AI 改下一版</button>` : '',
    vid ? `<button type="button" data-askfresh data-askshow="让 AI 看看 ${esc(vid)} 的参考图要不要换" data-askclaude="看看这个配方当前这一版（${esc(vid)}）的参考图，结合角色卡（当前造型）、风格卡和最近的出图记录，建议要不要换、换哪几张，说明理由。先别改文件，等我同意再写成新的一版。">让 AI 选择参考图</button>` : '',
    c && (c.looks || []).length > 1 ? `<button type="button" id="changelook" title="更换服装会新建配方，当前配方不变">换造型</button>` : '',
    c && splitLooks(r, c) > 1 ? `<button type="button" id="splitlook" title="这个配方中途换过衣服：把一套拆成新配方">按造型拆开</button>` : '',
  ].filter(Boolean).join('');
  return `<details class="head-menu right"><summary class="btn" title="更多操作" aria-label="更多操作">⋯</summary><div class="head-menu-pop">${items}</div></details>`;
}
// 这一版现在看的是哪份提示词（主提示词，或「改设置」里点了的别的模型那份）：顶上的出图条和抽屉里的设置、提示词用同一份
function curRender(r, v, vid) {
  const renders = versionRenders(v);
  return renders.find(x => x.model === ui.render[`${r.id}/${vid}`]) || renders[0] || { main: true, settings: {}, prompt: '', extras: [] };
}
// 「版本详情」里：上一版的问题 → 这一版的改法；还有和上一版对比的入口
function changesPanel(r, v, vid) {
  const prev = vid && prevVersionOf(r, vid);
  const ch = v.changes || [];
  return `<div class="panel"><h2>本版改动${prev ? `<span class="h2-acts"><a class="btn" href="${diffHash(r.id, prev, vid)}" title="对比两个版本的画面要求、提示词、参考图、设置和分数变化">和 ${esc(prev)} 对比</a></span>` : ''}</h2>
    ${ch.length ? `<table><tr><th>上一版的问题</th><th>这一版的改法</th></tr>${ch.map(c => `<tr><td>${esc(c.problem)}</td><td>${esc(c.fix)}</td></tr>`).join('')}</table>`
      : `<p class="muted small" style="margin:0">${prev ? '未填写本版改动。' : '这是第一版。'}</p>`}</div>`;
}

// 一版里有几份提示词：第一份是主模型的（就是 prompt、settings、extras），后面是 renders 里给别的模型写的
function versionRenders(v) {
  const main = { main: true, model: v.settings?.['模型'] || '', prompt: v.prompt || '', negative: v.negative || '', settings: v.settings || {}, extras: v.extras || [] };
  return [main, ...(v.renders || []).filter(x => x && x.model && x.model !== main.model)
    .map(x => ({ model: x.model, prompt: x.prompt || '', negative: x.negative || '', settings: { ...(x.settings || {}), '模型': x.settings?.['模型'] || x.model }, extras: [], note: x.note || '' }))];
}
// 意图的栏目，按这个顺序显示；不在里面的栏目排在后面
const INTENT_KEYS = ['用途', '角色', '构图', '动作', '画风', '文字', '不要'];
function intentPanel(r, v, vid) {
  const it = v.intent;
  if (!it || !Object.keys(it).length) return `<div class="panel intent"><h2>画面要求</h2>
    <p class="muted small" style="margin:0 0 8px">未填写。填写后，更换模型时 AI 会据此重写提示词。</p>
    <button class="btn" data-askfresh data-askshow="让 AI 给 ${esc(vid)} 补写「画面要求」" data-askclaude="${esc(intentAsk(r, vid))}">让 AI 从提示词里提炼</button></div>`;
  const keys = [...INTENT_KEYS.filter(k => k in it), ...Object.keys(it).filter(k => !INTENT_KEYS.includes(k))];
  const val = x => Array.isArray(x) ? `<ul class="list">${x.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : `<p>${esc(x)}</p>`;
  return `<div class="panel intent"><h2>画面要求 <span class="muted small" style="font-weight:400">本版的画面内容，与模型无关；更换模型时据此编写提示词</span></h2>
    <dl class="intent-list">${keys.map(k => `<dt>${esc(k)}</dt><dd>${val(it[k])}</dd>`).join('')}</dl></div>`;
}
// 提示词上面的模型标签；后面是「给别的模型写」，列出能用的、还没写过的模型（配方默认的出图工具 r.target 的排前面，只是排序）
function renderTabs(r, v, vid, renders, cur) {
  const have = new Set(renders.map(x => normName(x.model)));
  const others = recipeModels().filter(m => m.status !== '即将下线' && !have.has(normName(m.name)) && !(m.aliases || []).some(a => have.has(normName(a))))
    .sort((a, b) => (a.tool === r.target ? 0 : 1) - (b.tool === r.target ? 0 : 1));
  const tabs = renders.map(x => `<button class="chip ${x === cur ? 'on' : ''}" data-render="${esc(x.model)}">${esc(modelLabel(x.model) || '主提示词')}${x.main ? '<span class="n">主</span>' : ''}</button>`).join('');
  const more = others.length && v.intent ? `<details class="render-more"><summary>为其他模型编写</summary><div class="render-more-list">${others.map(m =>
    `<button class="btn" data-askfresh data-askshow="让 AI 给 ${esc(vid)} 写一份「${esc(modelLabel(m))}」的提示词" data-askclaude="${esc(renderAsk(r, vid, m))}">${esc(modelLabel(m, 'long'))}</button>`).join('')}</div></details>`
    : others.length ? '<span class="muted small">请先填写「画面要求」，才能为其他模型编写提示词</span>' : '';
  return `<div class="render-tabs"><span class="flabel">提示词写给</span>${tabs}${more}</div>
    ${renders.length > 1 ? '<p class="muted small model-pick-hint">下面的设置和提示词随选中的模型切换。</p>' : ''}`;
}
function intentAsk(r, vid) {
  return `给配方 ${r.id} 的 ${vid} 补写 intent（这一版想要什么）。读 ${r._dir}/recipe.json 里 ${vid} 的 prompt、uploads、changes，和角色卡 characters/${r.character}/character.json（当前造型${r.look ? ' ' + r.look : ''}），按 recipes skill 的 schema（references/schema.md）写：栏目用「用途、角色、构图、动作、画风、文字、不要」，每栏一句话或几条短句，只写想要的画面，不写模型术语，不写「图1、图2」以外的上传细节。提示词和角色卡对不上的地方以角色卡为准，在回复里列出来。只加 intent，不改提示词、设置和出图记录。`;
}
function renderAsk(r, vid, m) {
  if (m.family === '本地工作流') return `给配方 ${r.id} 的 ${vid} 写一份给「${m.name}」（${m.tool || '本地'}）用的提示词。读 ${r._dir}/recipe.json 里 ${vid} 的 intent、uploads 和配方的 lessons，再读模型档案 models/${m.id}.json，照档案的 promptStyle 和 refSyntax 写。照 intent 写，不是翻译主提示词：本地模型不能用文字点名「图1、图2」，参考图交给工作流（风格图进 IP-Adapter、角色靠 LoRA 或脸部适配器，按档案说的来），提示词里只写画面本身。英文，正向写进 prompt，不想要的写进 negative。lessons 里 scope 是「通用」的照用，「多图参考」和具体模型的不照搬。写进 ${vid} 的 renders 数组：{ "model": "${m.name}", "prompt": "…", "negative": "…", "settings": { "模型": "${m.name}", 尺寸、步数、CFG、采样器、IP-Adapter 权重（哪张图、多少）、LoRA（名字、权重）等按档案的 defaults 填，没装的写「待定」 }, "date": "今天", "note": "一句话说参考图怎么接、和主提示词比改了什么" }。不改 intent、主提示词、设置和出图记录。写完说参考图分别接到工作流的哪里。`;
  return `给配方 ${r.id} 的 ${vid} 写一份给「${m.name}」用的提示词。读 ${r._dir}/recipe.json 里 ${vid} 的 intent、uploads、主提示词和配方的 lessons，再读模型档案 models/${m.id}.json。照 intent 写（不是翻译主提示词），按档案的写法和字数上限（${m.promptLimit ? m.promptLimit + ' 字以内' : '档案没写上限就尽量短'}），参考图顺序和 uploads 一样。lessons 里 scope 是「通用」的照用；是「多图参考」的，${m.family === '多图参考' ? '这个模型也是多图参考，照用' : '这个模型不是多图参考，按它自己的写法改'}；写了别的具体模型的不要照搬。写进 ${vid} 的 renders 数组：{ "model": "${m.name}", "prompt": "…", "settings": { "模型": "${m.name}", 比例、分辨率等按档案选 }, "date": "今天", "note": "一句话说和主提示词比改了什么" }。不改 intent、主提示词、设置和出图记录。写完报字数。`;
}
// 对照模型档案检查这一版：提示词长度、参考图张数、分辨率
function modelChecks(v, prof) {
  const out = [], name = v.settings?.['模型'];
  if (!name) return out;
  if (!prof) return [`暂无「${name}」的模型档案（app/defaults/models 或数据文件夹的 models/），无法检查提示词长度和参考图张数。`];
  const len = promptLen(v.prompt);
  if (prof.promptLimit && len > prof.promptLimit) out.push(`提示词 ${len} 字，超过官方建议的 ${prof.promptLimit} 字，太长可能丢细节。`);
  const n = (v.uploads || []).length;
  if (prof.maxRefs && n > prof.maxRefs) out.push(`传了 ${n} 张参考图，${modelLabel(prof)} 最多 ${prof.maxRefs} 张。`);
  const res = String(v.settings?.['分辨率'] || '').match(/^\s*([\d.]+K)/i)?.[1];
  if (res && prof.resolutions && !prof.resolutions.some(x => normName(x) === normName(res))) out.push(`分辨率 ${res} 不在 ${modelLabel(prof)} 的档位里（${prof.resolutions.join(' / ')}）。`);
  if (prof.status && !isRecommended(prof.status)) out.push(`${modelLabel(prof)} ${prof.status}。`);
  return out;
}
// 配方页里折起来的模型档案；点名字能去「模型」页看全的
function modelProfileHtml(m) {
  return `<details class="model-prof"><summary>模型档案：${esc(modelLabel(m))}${m.status && !isRecommended(m.status) ? `（${esc(m.status)}）` : ''}</summary>
    ${modelProfileBody(m)}<p class="small"><a href="#/model/${encodeURIComponent(m.id)}">在「模型」页查看详情（安装情况、相关配方、出图）</a></p></details>`;
}
function modelProfileBody(m) {
  const li = a => (a || []).map(t => `<li>${esc(t)}</li>`).join('');
  return `<div class="kv" style="margin-top:8px">${m.maxRefs ? `<span><b>参考图</b>最多 ${m.maxRefs} 张</span>` : ''}${m.resolutions ? `<span><b>分辨率</b>${esc(m.resolutions.join(' / '))}</span>` : ''}${m.promptLimit ? `<span><b>提示词</b>建议 ${m.promptLimit} 字以内</span>` : ''}</div>
    ${m.refSyntax ? `<p class="small"><b>参考图</b> ${esc(m.refSyntax)}</p>` : ''}
    ${m.promptStyle ? `<p class="small"><b>提示词</b> ${esc(m.promptStyle)}</p>` : ''}
    ${m.defaults ? `<p class="small"><b>起步参数</b></p><div class="kv">${Object.entries(m.defaults).map(([k, v]) => `<span><b>${esc(k)}</b>${esc(v)}</span>`).join('')}</div>` : ''}
    ${m.vram ? `<p class="small"><b>显存</b> ${esc(m.vram)}</p>` : ''}
    ${m.strengths?.length ? `<p class="small"><b>擅长</b></p><ul class="list small">${li(m.strengths)}</ul>` : ''}
    ${m.limits?.length || m.promptTips?.length ? `<p class="small"><b>限制和注意</b></p><ul class="list small">${li([...(m.limits || []), ...(m.promptTips || [])])}</ul>` : ''}
    <p class="muted small">${m.template ? esc(m.note || '模板：按通用经验写的起点，不是官方文档。') : `按官方文档整理${m.checked ? `，${esc(m.checked)} 查询` : ''}。`}${m._from === 'data' ? `文件在数据文件夹的 models/${esc(m.id)}.json。` : `默认档案，文件在 app/defaults/models/${esc(m.id)}.json；在此页更换工作流时会另存到数据文件夹的 models/。`}</p>`;
}
// 经验可以是一句话（旧的），也可以是 { text, scope, verifiedOn }
// 一条经验：文字 + 现场算的依据（lessons.js）。分数不信文字里写的，按依据里的版本、出图现算
function lessonHtml(l, r) {
  const ev = Lessons.evidenceOf(l, r, LIB.recipes || [], LIB.models || []);
  const text = typeof l === 'string' ? l : l.text;
  const on = typeof l === 'string' ? [] : (l.verifiedOn || []).filter(m => m !== l.scope);
  const num = (n, cnt) => n == null ? '<span class="muted">未评分</span>' : `${n}<span class="muted small">（${cnt} 张）</span>`;
  const side = s => s.missing ? `<span class="muted">${esc(s.label)}（找不到）</span>`
    : `<b>${esc(s.label)}</b> <span class="muted small">${s.stats.n} 张</span> · 我的平均分 ${num(s.stats.mineAvg, s.stats.mineN)} · AI 平均分 ${num(s.stats.aiAvg, s.stats.aiN)}`;
  const delta = ev.delta && (ev.delta.mine != null || ev.delta.ai != null)
    ? ` <span class="small">${ev.delta.mine != null ? `我的 ${deltaText(ev.delta.mine)}` : ''}${ev.delta.mine != null && ev.delta.ai != null ? ' · ' : ''}${ev.delta.ai != null ? `AI ${deltaText(ev.delta.ai)}` : ''}</span>` : '';
  const runs = ev.runs.filter(x => !x.missing).map(x => { const z = runZoom(x.recipe, x.run);
    return `<img class="lesson-run" src="${thumbOf(z.src)}" ${LAZY} data-zoom="${z.src}" data-zoomrecipe="${esc(x.recipe.id)}" data-zoomrun="${esc(x.run.id)}" data-caption="${esc(z.caption)}" title="${esc(x.id)}" alt="">`; }).join('');
  // 经验文字一直露着（收起时最多两行）；依据、出图、提醒折在里面，摘要行只带分数变化和提醒条数
  const head = `<span class="lt">${l.scope ? `<span class="tag scope">${esc(l.scope)}</span> ` : ''}${esc(text)}${on.length ? ` <span class="muted small">（在 ${esc(on.join('、'))} 上验证过）</span>` : ''}</span>`;
  const warns = ev.warns.filter(w => !/无依据/.test(w)).length;
  const body = `${ev.sides.length ? `<div class="lesson-ev">${ev.sides.map(side).join(' <span class="muted">→</span> ')}${delta}</div>` : ''}
    ${runs ? `<div class="lesson-runs">${runs}</div>` : ''}
    ${ev.warns.length ? `<div class="lesson-warn">${ev.warns.map(w => `<span class="tag ${/无依据/.test(w) ? '' : 'warn-tag'}">${esc(w)}</span>`).join(' ')}</div>` : ''}`;
  if (!body.trim()) return `<li>${head}</li>`;
  const meta = [delta.trim(), runs ? `<span class="muted small">${ev.runs.filter(x => !x.missing).length} 张图</span>` : '', warns ? `<span class="tag warn-tag">${warns} 条提醒</span>` : ''].filter(Boolean).join(' ');
  return `<li><details class="lesson"><summary>${head}<span class="lesson-meta">${meta}</span></summary>${body}</details></li>`;
}
const deltaText = d => d > 0 ? `<span class="d-up">▲ ${d}</span>` : d < 0 ? `<span class="d-down">▼ ${-d}</span>` : '<span class="muted">持平</span>';
// 「让 AI 补依据」发给对话框的话：只补 evidence、删掉文字里写死的分数，先给用户看
const lessonsAsk = r => `给配方 ${r.id} 的每条「验证过的经验」（recipe.json 的 lessons）补上依据 evidence：
- compare：这条经验是比哪两边得出来的。每边写版本 id（如 "v7"），同一版换模型的写 { "version": "v8", "model": "Seedream 5.0 flash" }，只比某个分支的加 "variant"。说不出是比什么的（比如写法上的注意事项），不写 compare。
- runs：最能说明这条经验的 2～4 张出图编号（如 "r71"）。
- 把 text 里写死的分数、平均分删掉，只留结论和现象；分数页面会按 evidence 现场算（以前写的分数是改 10 分制以前的，已经对不上了）。
- 别的字段（scope、verifiedOn）不动，经验的意思不改，不加新经验。
先列一张表给我看：每条经验、打算写的 compare 和 runs、text 要删掉哪几个数字。我同意了再改文件。`;
// 鼠标移到出图上时弹出的小窗里的评价（只看，不能改）。卡片里藏着一份，弹窗时拷过去
function hoverNotes(x) {
  if (!x.notes && !x.aiNotes) return '';
  const part = (title, t) => { if (!t) return ''; const n = splitNotes(t);
    return `<div><b>${title}</b>${n.good ? `<p><span class="good">好</span>${esc(n.good)}</p>` : ''}${n.bad ? `<p><span class="bad">不好</span>${esc(n.bad)}</p>` : ''}</div>`; };
  return `<template class="hover-notes">${part('我的评价', x.notes)}${part(`AI 的评价${x.aiScore != null ? `（${x.aiScore} 分）` : ''}`, x.aiNotes)}</template>`;
}
// 评价小窗：挂在出图旁边（右边放不下就放左边），鼠标能移进去滚动；离开图和小窗一会儿才收起
const notesPop = Object.assign(document.createElement('div'), { className: 'notes-pop', hidden: true });
document.body.append(notesPop);
let notesPopFor = null, notesPopTimer = 0;
const hideNotesPop = () => { clearTimeout(notesPopTimer); notesPopTimer = setTimeout(() => { notesPop.hidden = true; notesPopFor = null; }, 200); };
function showNotesPop(box) {
  clearTimeout(notesPopTimer);
  const tpl = box.querySelector('template.hover-notes');
  if (!tpl) return;
  if (notesPopFor !== box) { notesPop.innerHTML = tpl.innerHTML; notesPop.scrollTop = 0; notesPopFor = box; }
  notesPop.hidden = false;
  const r = box.getBoundingClientRect(), w = notesPop.offsetWidth, h = notesPop.offsetHeight, gap = 8;
  const left = r.right + gap + w <= innerWidth - gap ? r.right + gap : Math.max(gap, r.left - gap - w);
  notesPop.style.left = left + 'px';
  notesPop.style.top = Math.min(Math.max(gap, r.top), innerHeight - h - gap) + 'px';
}
view.addEventListener('mouseover', e => { const b = e.target.closest('.run-img'); if (b) showNotesPop(b); });
view.addEventListener('mouseout', e => { const b = e.target.closest('.run-img'); if (b && !b.contains(e.relatedTarget) && !notesPop.contains(e.relatedTarget)) hideNotesPop(); });
notesPop.addEventListener('mouseenter', () => clearTimeout(notesPopTimer));
notesPop.addEventListener('mouseleave', e => { if (!notesPopFor?.contains(e.relatedTarget)) hideNotesPop(); });
// 页面滚了图就挪走了，小窗收起；在小窗里面滚不算
addEventListener('scroll', e => { if (notesPop.contains(e.target)) return; notesPop.hidden = true; notesPopFor = null; }, true);
// 转好的像素画（转换配方的结果，和以前在出图上直接转的旧记录 op: 'pixel'）：几格、几色；格子不清楚（AI 画的格子大小不一）时加个小黄点
const pixelTag = px => `<span class="pixel-tag small muted" title="原尺寸 ${esc(px.size.join('×'))} 格，图里每格放大成 ${esc(px.scale)}×${esc(px.scale)} 像素${px.cell ? `；按原图 ${esc(px.cell)} 像素一格缩的` : ''}">${esc(px.size.join('×'))} 格 · ${esc(px.colors)} 色${px.cell ? ` · 按 ${esc(px.cell)} 像素一格` : ''}${px.bg?.cells ? ' · 透明背景' : ''}`
  + (px.nogrid ? `<span class="warn-dot" title="未识别到像素格：仅合并了颜色，不是严格像素画。SDXL（NoobAI 等）出的图用「8 像素一格」的做法转"></span>`
    : px.uncertain ? `<span class="warn-dot" title="格子不清楚：原图的格子大小不一，转出来只供参考，和原图并排看（放大看图点「看原图」）"></span>`
    : px.bg?.skipped === 'busy' ? `<span class="warn-dot" title="未去除背景：图片四边不是单一纯色（场景、渐变或角色贴边），请在提示词中要求纯色背景"></span>` : '') + '</span>';
function runCard(r, x, best, variants) {
  const src = dataUrl(`${r._dir}/${x.file}`);
  return `<div class="run ${best && best.id === x.id ? 'best' : ''} ${ui.picked.includes(x.id) ? 'picked' : ''} ${x.from ? 'child' : ''} ${x.pick === 'drop' ? 'dropped' : ''}">
    <div class="run-img"><img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-zoomrecipe="${esc(r.id)}" data-zoomrun="${esc(x.id)}" data-caption="${esc(x.version + (x.variant ? ' · ' + x.variant : '') + ' · ' + x.id + ' · ' + x.date)}" alt="">
      ${hoverNotes(x)}</div>
    <div class="meta">
      <div class="row"><span><b>${esc(x.version)}</b> <span class="muted small" title="出图编号，AI 使用的编号 ${esc(x.id)} 即此图">${esc(x.id)} · ${esc(x.date)}</span></span></div>
      <div class="row picks">${pickSegHtml(r, x)}</div>
      ${x.aiScore != null ? `<span class="aibadge" title="AI 打的分">AI ${x.aiScore} 分</span>` : ''}
      ${x.from ? `<span class="op-tag small" title="${esc(x.from)} 用「${esc(opName(x.op))}」改出来的，放大看图时可以点「看原图」前后对比">↳ ${esc(opName(x.op))} · 从 ${esc(x.from)} 改来</span>` : ''}
      ${x.pixel ? pixelTag(x.pixel) : ''}
      <div class="row"><span class="run-how">${howTag(r, x)}${r.cover === x.id ? '<span class="tag ok" title="设为配方列表封面">封面</span>' : ''}</span>${cardMenuBtn()}
        ${menuActs(`<button data-setscore="${esc(x.id)}">打分…</button>`
          + `<button data-pick="${esc(x.id)}">${ui.picked.includes(x.id) ? '不选来对比' : '选来对比'}</button>`
          + aiScoreBtn(r, x.version, [x], x.variant || '', x.aiScore != null ? '让 AI 重新打分' : '让 AI 打分')
          + (r.cover === x.id ? '' : `<button data-runcover="${esc(x.id)}">设为封面</button>`)
          + (variants ? `<button data-setvariant="${esc(x.id)}">改分支…</button>` : '')
          + (x.how || x.comfy ? '' : `<button data-setmodel="${esc(x.id)}">改模型…</button>`)
          + `<button data-danger data-del="${esc(x.id)}">删除</button>`)}</div>
    </div></div>`;
}
// 出图放在哪个文件夹：outputs/<版本>/，动作的放 outputs/<版本>/<动作>/（和服务器的 safeName 一样替换掉不能做文件名的字符）
const folderName = s => String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'image';
const runDir = (r, ver, variant) => `${r._dir}/outputs/${folderName(ver)}${variant ? '/' + folderName(variant) : ''}`;
const openBtn = (r, ver, variant) => `<button class="btn" data-reveal="${esc(runDir(r, ver, variant))}" title="可将下载的图片直接放入此文件夹，无需改名">打开文件夹</button>`;
// 这一版还没出图：列出别的版本里最好的几张作参照（挑了「最好」的、分高的在前），点版本号切过去
function otherBestHtml(r, vid) {
  const list = (r.runs || []).filter(x => x.version !== vid && x.pick !== 'drop' && runScore(x) != null).sort((a, b) => runScore(b) - runScore(a) || String(b.date || '').localeCompare(String(a.date || ''))).slice(0, 6);
  if (!list.length) return '';
  return `<div class="other-best"><p class="small muted">${esc(vid)} 尚未出图，以下是其他版本中评分最高的图</p><div class="ob-row">${list.map(x => `<figure><img src="${thumbUrl(`${r._dir}/${x.file}`)}" ${LAZY} data-zoom="${dataUrl(`${r._dir}/${x.file}`)}" data-zoomrecipe="${esc(r.id)}" data-zoomrun="${esc(x.id)}" data-caption="${esc(`${x.version} · ${x.id}`)}" alt="">
    <figcaption><button type="button" class="chip" data-version="${esc(x.version)}" title="切换到 ${esc(x.version)}">${esc(x.version)}</button><span class="muted small">${runScore(x)} 分</span></figcaption></figure>`).join('')}</div></div>`;
}
// 一版的出图组：有几个动作就再分小组，每个小组都能拖图进来；没有动作的版本整组能拖
function runGroupHtml(r, g, best) {
  const cards = rs => {
    if (!rs.length) return '';
    const list = withChildren(rs), n = Math.min(list.length, runBudget);
    runBudget -= n;
    const k = n < list.length ? runPending.push({ later: list.slice(n), variants: g.variants }) - 1 : -1;
    return `<div class="runs"${k >= 0 ? ` data-runpend="${k}"` : ''}>${list.slice(0, n).map(x => runCard(r, x, best, g.variants)).join('')}</div>`;
  };
  const head = `<div class="look-title"><b>${esc(g.id)}</b> <span class="muted small">${statsText(g, g.id)}</span><span class="acts">${scoreBtn(r, g.id, g)}${openBtn(r, g.id)}${howGroupMenu(r, g.id, g.primary || g.groups?.[0])}</span></div>${howGroupsHtml(g, g.id, x => howGroupMenu(r, g.id, x))}${editedBatchesHtml(r, g)}`;
  if (!g.variants) return `<div class="look-group drop-target" data-dropversion="${esc(g.id)}">${head}${cards(g.runs)}
    <div class="drop-hint">拖入出图，直接保存为 ${esc(g.id)} 的出图（先不评分）；也可以直接放进它的文件夹</div></div>`;
  // 还没出图的分支收成一行（点名字打开它的文件夹）；拖着图进来时照样一个个列出来，能直接拖进去
  const none = g.variants.length > 1 ? g.variants.filter(vg => !vg.runs.length) : [];
  const noneHtml = none.length ? `<p class="small muted no-runs-line">未出图的分支 ${none.map(vg => `<button class="btn small-btn" data-reveal="${esc(runDir(r, g.id, vg.id))}" title="${esc(vg.label)}\n打开所在文件夹；图片也可直接拖入页面">${esc(vg.id || '主提示词')}</button>`).join(' ')}</p>` : '';
  return `<div class="look-group">${head}${g.variants.map(vg => `<div class="look-group drop-target sub${none.includes(vg) ? ' no-runs' : ''}" data-dropversion="${esc(g.id)}" data-dropvariant="${esc(vg.id)}">
      <div class="look-title"><b>${esc(vg.id || '主提示词')}</b> <span class="muted small" title="${esc(vg.label)}">${statsText(vg, g.id + '/' + vg.id)}</span><span class="acts">${scoreBtn(r, g.id, vg, vg.id || '主提示词')}${openBtn(r, g.id, vg.id)}</span></div>${howGroupsHtml(vg, g.id + '/' + vg.id, x => howGroupMenu(r, g.id, x))}
      ${cards(vg.runs)}
      <div class="drop-hint">拖到此处，保存为 ${esc(g.id)} · ${esc(vg.id || '主提示词')} 的出图</div></div>`).join('')}${noneHtml}</div>`;
}

// 「让 AI 打分」发给右边对话框的话。打分是单独的一件事：按钮带 data-askfresh，开一段新对话（不带前面的聊天，省用量）
// 要打分的出图由按钮的 data-askimages 直接附在话里发过去，AI 不用再一张张 Read。
// 盲评（data-askblind）：AI 不打开 recipe.json——里面有用户自己打的分和评价，看了会跟着用户打（评审时算过：AI 分和用户分的相关只有 0.61，AI 从没给过 10 分）。
// 所以这一版的提示词、画面要求直接写在话里；AI 把分写进单独的 ai-scores.json，说完后 ArtLoom 自己并进 recipe.json（chat.mjs 的 applyScoreFiles）
function scorePromptOf(r, x) {
  const v = byId(r.versions || [], x.version);
  if (!v) return null;
  const rs = versionRenders(v), m = runModel(r, x);
  const rd = rs.find(y => y.model && normName(y.model) === normName(m)) || rs[0];
  let text = rd.prompt || '';
  const e = x.variant && rd.main ? (v.extras || []).find(e => String(e.label || '').split(/[：:（(]/)[0].trim() === x.variant) : null;
  if (e) text += `\n\n（这张用的是分支「${x.variant}」：主提示词里换上下面这段）\n${e.text}`;
  return { key: [v.id, rd.model, e ? x.variant : ''].join('|'), label: [v.id, e ? x.variant : '', rd.model].filter(Boolean).join(' · '), text, negative: rd.negative || '', intent: v.intent };
}
const intentText = it => Object.entries(it || {}).map(([k, val]) => `${k}：${Array.isArray(val) ? val.join('；') : val}`).join('\n');
function scoreAsk(r, ver, todo, variant) {
  const which = variant ? `${ver} 版「${variant}」` : `${ver} 版`;
  // 用的提示词一样的出图共用一段，免得重复
  const prompts = new Map();
  const imgs = todo.map(x => {
    const sp = scorePromptOf(r, x), p = parentOf(r, x);
    let tag = '';
    if (sp) { if (!prompts.has(sp.key)) prompts.set(sp.key, { ...sp, name: '提示词' + String.fromCharCode(65 + prompts.size) }); tag = `，用的是${prompts.get(sp.key).name}`; }
    return `${r._dir}/${x.file} → 出图 ${x.id}${tag}` + (p ? `（从 ${p.id} 用「${opName(x.op)}」改来的，原图 ${r._dir}/${p.file} 也附上了，只拿来对比，不给原图打分）` : '');
  }).join('\n');
  const intents = [...new Set([...prompts.values()].map(p => intentText(p.intent)).filter(Boolean))];
  const promptText = [...prompts.values()].map(p => `${p.name}（${p.label}）：\n<<<\n${p.text}\n>>>${p.negative ? `\n负向：${p.negative}` : ''}`).join('\n\n');
  return `给这个配方 ${which}的 ${todo.length} 张出图打 AI 分（盲评）。要看的出图附在后面了，下面是图、出图编号和它用的提示词：
${imgs}

${promptText}
${intents.length ? `\n这一版的画面要求：\n${intents.join('\n——\n')}\n` : ''}
同一步里一起 Read 这两个文件，不用先找：
characters/${r.character}/character.json（看当前造型${r.look ? ` ${r.look}` : ''}）
styles/${r.style}/style.json
角色和风格对照卡片里的文字就行，不用打开它们的参考图。
**不要打开 ${r._dir}/recipe.json**：里面有用户自己打的分和评价，这次是盲评，看了会受影响（ArtLoom 也不让读）。上面已经把要对照的提示词和画面要求都写出来了。
对照提示词、画面要求、角色卡和风格卡，按下面的细则打 0～10 分、只打整数。
${SCORE_RULES}${sheetRules(r, ver, todo)}
打完用 Write 新建一个文件 ${r._dir}/ai-scores.json（只写这一个文件），内容是：
{"runs": [{"id": "${todo[0]?.id || 'r1'}", "aiScore": 7, "aiNotes": "好：……\\n不好：……"}]}
这几张出图每张一条。aiNotes 按「好：……」「不好：……」分两行写主要的好和不好，「不好：」里结构问题写在最前面（哪只手、什么问题）。这句说完后 ArtLoom 会把分数并进出图记录（这几张已有的 AI 分和 AI 评价会换成新的），用户自己打的分和评价不会动。
写完列一张表：图、结构、分数、理由（理由开头写每只手数出来几根手指，如「手1 5 指，手2 6 指」）。「结构」一栏只写「没问题」「小瑕疵」「崩了」三个词之一，具体哪里有问题写进「理由」。`;
}
// 设定图另加的细则；不是设定图就是空的，发过去的话和以前一字不差
function sheetRules(r, ver, todo) {
  const k = sheetKindOf(r, ver, todo);
  if (!k) return '';
  const c = byId(LIB.characters || [], r.character);
  const look = c && r.look ? (c.looks || []).find(l => l.id === r.look || l.name === r.look) : null;
  return '\n' + SheetRules.rulesText(k, c, look);
}
// 打分细则：人物不能崩排第一，手、脸崩了直接封顶；其余三项在封顶以内按整体给分
const SCORE_RULES = `评分细则：
1. 人体结构（最重要，先看）：每只看得见的手（放大图和原图里的都算）都要数手指，而且要**写在回复里**：回复一开头先写「手指清点」，每只手一行，从拇指那侧到小指那侧一根根列出来（在哪、朝哪、指甲什么样），行末写一共几根。只在心里数、或者扫一眼就说「五指正常」都不行，AI 画的手常常多一根，藏在冰、头发、衣服后面。数完再判断有没有崩。手（手指数、指节方向、手指粘连或多出缺失、手和手腕袖口怎么接）、脸（五官位置、两眼方向一致、没糊成一团）、四肢比例和关节方向、身体和衣服道具的穿插。每张图后面可能附了从原图裁出来放大的手、脸，有放大图就以放大图为准；标着「检测不太确定」的放大图可能不是手（常是冰链、冰棱），不是就忽略。检测会漏手：图里看得见、但没附放大图的手，也要在图里数手指、看手形，不能因为没放大图就跳过；只有手被挡住或者太小、确实分辨不出时，才在 aiNotes 写「手看不清」，不扣分。
   封顶：手或脸明显崩了（多指、少指、手指融成一团、手长反、五官错位）→ 总分最多 5；小瑕疵（手指略粘、关节有点怪，但第一眼看不出）→ 总分最多 8。被画面边缘切掉、被挡住、或者是画风简化的，不算崩也不算瑕疵，不封顶；只看画出来的部分本身对不对。
2. 角色还原：发型发色、瞳色、服装配饰是不是角色卡当前造型。
3. 画风：笔触、配色、光影、质感像不像风格卡。
4. 提示词：动作、视角、构图、场景是不是按提示词出的。
在封顶以内，2～4 项整体给分：都好 9～10；有一项明显偏 7～8；两项以上偏 5～6；整体都不像 4 以下。
5. 从别的图改来的（runs 里有 from、op 的，比如修手、修脸，原图附在后面）：先看要改的地方改好了没有（修手就照第 1 条重新数手指），再看除了要改的地方，别的有没有变：构图、颜色、别的部位，还有贴回去的方框边看不看得出来。别的地方变了或看得出接缝，按程度扣 1～3 分，写进「不好」。`;

// 版本栏贴顶：量出它的高度，下面贴顶的出图筛选、右栏跟着往下让（窄屏换行时会变高）
function fitVersionBar() {
  const bar = view.querySelector('.page-toc') || view.querySelector('.rhead') || view.querySelector('.versions'), split = view.querySelector('.recipe-body') || view.querySelector('.split');
  if (bar && split) split.style.setProperty('--vbar', bar.offsetHeight + 'px');
}
window.addEventListener('resize', fitVersionBar);

// 点了版本、筛选以后重画，页面不要突然跳：
// - 还在出图上方（筛选栏没贴顶）：原地不动
// - 已经翻到出图里（筛选栏贴着顶）：平滑滚到出图开头
// 重画前先把页面撑在原来的高度，免得新内容变短时浏览器一下把滚动位置截断；出图淡入
function rerenderRecipe() {
  const f = view.querySelector('.filter');
  const stuck = !!f && window.scrollY > 0 && f.getBoundingClientRect().top <= parseFloat(getComputedStyle(f).top) + 1;
  view.style.minHeight = view.offsetHeight + 'px';
  recipeLazy = true;
  render();
  view.querySelectorAll('.look-group:not(.sub), .filter ~ p').forEach(g => g.classList.add('fade-in'));
  const release = () => { view.style.minHeight = ''; };
  const f2 = view.querySelector('.filter'), next = f2?.nextElementSibling;
  if (!stuck || !next) return release();
  const top = window.scrollY + next.getBoundingClientRect().top - f2.getBoundingClientRect().bottom - 10;
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches && Math.abs(top - window.scrollY) > 4;
  if (!smooth) { window.scrollTo(0, top); return release(); }
  let done = false;
  // 平滑滚动没走完（比如窗口在后台、动画被暂停），也要停到该停的地方
  const end = () => { if (!done) { done = true; window.removeEventListener('scrollend', onEnd); if (Math.abs(window.scrollY - top) > 4) window.scrollTo(0, top); release(); } };
  // 之前的滚动收尾也会发 scrollend，到了目标附近才算滚完
  const onEnd = () => { if (Math.abs(window.scrollY - top) <= 4) end(); };
  window.addEventListener('scrollend', onEnd);
  setTimeout(end, 900);
  window.scrollTo({ top, behavior: 'smooth' });
}

const runZoom = (r, x) => ({ src: dataUrl(`${r._dir}/${x.file}`), caption: x.version + (x.variant ? ' · ' + x.variant : '') + ' · ' + x.id + ' · ' + x.date, ctx: { recipe: r.id, run: x.id } });
// 以前的「下一步」横条去掉了：「没挑的 N」在出图区标题上，「让 AI 改下一版」在「⋯」里（对话面板的建议里也有），「让 AI 打分」在每一版出图的标题上
// 出好的这一批：放在出图条下面，挑完直接写下一版。写了一半的要求记在 ui.want，挑图重画页面也还在
function batchPanel(r, vid, groups) {
  const g = groups.find(x => x.id === vid), rs = g ? latestBatchRuns(g, r.versions.at(-1)?.id === vid) : [];
  if (!rs.length) return '';
  const picked = rs.some(x => x.pick || x.score != null);
  return `<div class="panel batch-panel"><h2>这一批 <span class="muted small" style="font-weight:400">${esc(vid)} · ${rs.length} 张</span></h2>
    ${pickGridHtml(r, rs, { ai: true })}
    ${picked ? `<form class="next-round" data-nextform><input name="want" value="${esc(ui.want[`${r.id}/${vid}`] || '')}" autocomplete="off" aria-label="下一版的修改要求" placeholder="下一版要改什么？可不填，由 AI 根据挑选结果判断"><button class="btn primary">让 AI 写下一版</button></form>` : ''}</div>`;
}
function askNextRound(r, vid, want) {
  if (!chatUi.busy) delete ui.want[`${r.id}/${vid}`]; // 正忙时 askNow 只提示、不发，写的要求留着
  const g = { runs: (r.runs || []).filter(x => x.version === vid).reverse() }, rs = latestBatchRuns(g, r.versions.at(-1)?.id === vid), ids = k => rs.filter(x => x.pick === k).map(x => x.id).join('、');
  askNow([`按配方 ${r.id} 的出图记录改下一版，在 ${vid} 基础上改，直接写成新的一版。`, ids('best') && `这一批最好的是 ${ids('best')}。`, ids('drop') && `不要的是 ${ids('drop')}。`, want && `我的要求：${want}`].filter(Boolean).join('\n'),
    `改下一版（在 ${vid} 基础上）${want ? '：' + want : ''}`);
}
function bindNextStep(r, vid) {
  const nf = view.querySelector('[data-nextform]');
  if (nf) {
    nf.want.oninput = () => { ui.want[`${r.id}/${vid}`] = nf.want.value; };
    nf.onsubmit = e => { e.preventDefault(); askNextRound(r, vid, nf.want.value.trim()); if (!chatUi.busy) nf.want.value = ''; };
  }
  const sc = view.querySelector('[data-nextscore]');
  if (sc) sc.onclick = () => {
    const items = (r.runs || []).filter(x => x.version === vid && myScore(x) == null).reverse().map(x => runZoom(r, x));
    if (items.length) showImage(items[0].src, items[0].caption, items[0].ctx, { items, i: 0 });
  };
  const nr = view.querySelector('[data-nextround]');
  // 页面上有「让 AI 写下一版」的输入框就用它，没有才填进对话框
  if (nr) nr.onclick = () => { nr.closest('.head-menu')?.removeAttribute('open'); if (nf) { nf.scrollIntoView({ block: 'center' }); return nf.want.focus(); } prefillChat(`按配方 ${r.id} 的出图记录改下一版`); };
}

function bindRecipe(r, vid) {
  fitVersionBar();
  // 窄窗口版本小标排一行、左右滑：当前这版滑到看得见
  const vs = view.querySelector('.rhead .versions'), von = vs?.querySelector('.on');
  if (von && vs.scrollWidth > vs.clientWidth) vs.scrollLeft = von.offsetLeft - vs.offsetLeft - vs.clientWidth / 2 + von.offsetWidth / 2;
  bindEditedBatches(r);
  bindNextStep(r, vid);
  bindHowMore(view); // 「另外 N 组」
  view.querySelectorAll('[data-swap]').forEach(b => b.onclick = () => {
    const slot = b.dataset.swap;
    const v = byId(r.versions, vid), u = v.uploads.find(x => x.slot === slot);
    const groups = swapCandidates(r, u.file);
    modal.innerHTML = `<div class="dlg picker"><div class="dlg-head"><b>${esc(slot)}更换为</b><button class="btn" data-close>取消</button></div>
      <p class="muted small" style="margin:0 0 10px">现在用的是 ${esc(u.file.split('/').pop())}（${esc(u.use || '')}）。提示词不变，只换这一张。</p>
      ${groups.map(g => `<div class="look-title"><b>${esc(g.title)}</b></div><div class="pick-grid">${g.items.map(it => `
        <button type="button" class="pick ${it.rel === u.file ? 'cur' : ''}" data-pick-file="${esc(it.rel)}" title="${esc(it.note)}">
          <img src="${thumbUrl(it.rel)}" ${LAZY} alt=""><span>${esc(it.note)}</span></button>`).join('')}</div>`).join('') || '<p class="muted">没有可更换的图片。</p>'}</div>`;
    modal.showModal();
    modal.querySelectorAll('[data-pick-file]').forEach(p => p.onclick = async () => {
      if (p.dataset.pickFile === u.file) return modal.close();
      try {
        const res = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/swap`, { version: vid, slot, file: p.dataset.pickFile });
        modal.close();
        ui.version[r.id] = res.version;
        await load(); render();
        toast(res.created ? `已另存为 ${res.version}，提示词无变化` : '已更换');
      } catch (e) { toast(e.message); }
    });
  });
  const cl = document.getElementById('changelook');
  if (cl) cl.onclick = async () => {
    if (!await aiReady()) return;
    const c = charOf(r);
    const v = await askForm('换造型', `<label>换成<select name="look">${looksOf(c).filter(l => l.id !== r.look).map(l => `<option value="${esc(l.id)}">${esc(l.name)}（${KIND_WORD[l.kind] || ''}）</option>`).join('')}</select></label>
      <p class="muted small">换造型要改提示词里的服装和参考图，由 AI 新建一个配方，当前配方不变。</p>`, null, '交给 AI');
    if (!v) return;
    // 一个配方只做一套衣服：换衣服是新建一个配方，原配方不动
    askNow(`给角色 ${c.name}、风格「${styleOf(r)?.name ?? r.style}」新建一个「${lookName(c, v.get('look'))}」造型的配方（这个配方不动）：照这个配方出过最高分的那一版的构图、画风写法和参考图顺序，角色参考图换成这个造型的图，提示词里的服装部分改掉。新配方的 id 在 ${r.id} 后面加 __ 和造型的英文名，look 写 ${v.get('look')}。${writeNow(drawModelsCache?.length)}`, `换造型：新建「${lookName(c, v.get('look'))}」的配方`);
  };
  const sp = document.getElementById('splitlook');
  if (sp) sp.onclick = async () => {
    const plan = await api('GET', `/api/recipes/${encodeURIComponent(r.id)}/split-plan`).catch(e => (toast(e.message), null));
    if (!plan?.canSplit) return toast('这个配方的版本使用同一套服装，无需拆分');
    const known = plan.groups.filter(g => g.look);
    const def = known.find(g => g.versions.includes(ui.version[r.id] || r.versions.at(-1)?.id)) || known.at(-1);
    const v = await askForm('把一套衣服拆成新配方', `<p>一个配方只做一套衣服：换动作、换构图在同一版里用分支，换衣服用新配方。这个配方现在：</p>
      <ul class="list">${plan.groups.map(g => `<li><b>${esc(g.name)}</b>：${esc(g.versions.join('、'))}（${g.runs} 张出图）</li>`).join('')}</ul>
      <label>拆出去的是<select name="look">${known.map(g => `<option value="${esc(g.look)}" ${g === def ? 'selected' : ''}>${esc(g.name)}（${esc(g.versions.join('、'))}）</option>`).join('')}</select></label>
      <p class="muted small">所选版本及其出图、出图文件夹、收藏将移入新配方；其余版本保留在此配方。经验在两边各保留一份，可自行删减。挪完没法一键撤销（data 在 git 里的话可以用 git 恢复）。</p>`, null, '拆开');
    if (!v) return;
    try {
      const res = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/split`, { look: v.get('look') });
      await load();
      toast(`已拆分：${res.moved.join('、')}（${res.runs} 张出图）在新配方里`);
      location.hash = `#/recipe/${encodeURIComponent(res.id)}`;
    } catch (e) { toast(e.message); }
  };
  view.querySelectorAll('[data-version]').forEach(b => b.onclick = () => { ui.version[r.id] = b.dataset.version; delete ui.branch[r.id]; rerenderRecipe(); });
  // 换筛选后回到出图记录的开头，不用再往上找
  const refilter = rerenderRecipe;
  view.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { ui.filter[r.id] = b.dataset.filter; delete ui.branch[r.id]; refilter(); });
  const bs = view.querySelector('[data-branchsel]');
  if (bs) bs.onchange = () => { if (bs.value === '*') delete ui.branch[r.id]; else ui.branch[r.id] = bs.value; refilter(); };
  view.querySelectorAll('[data-only]').forEach(b => b.onclick = () => { ui.only[r.id] = b.dataset.only; refilter(); });
  const ms = view.querySelector('[data-modelsel]');
  if (ms) ms.onchange = () => { ui.model[r.id] = ms.value; refilter(); };
  bindRenderTabs(r, byId(r.versions || [], vid) || {}, vid);
  const uncmp = document.getElementById('uncompare');
  if (uncmp) uncmp.onclick = () => { ui.picked = []; render(); };
  const cmp = document.getElementById('compare');
  if (cmp) cmp.onclick = () => {
    const [a, b] = ui.picked.map(id => byId(r.runs, id));
    if (!a || !b) return;
    const cell = x => `<div>${sbsStage(dataUrl(`${r._dir}/${x.file}`))}<p class="small"><b>${esc(x.version)}</b> · 我的评分：${myScoreText(x)} · AI 评分 ${x.aiScore ?? '—'}</p>${[['我的评价', x.notes], ['AI 的评价', x.aiNotes]].map(([h, t]) => (n => `<p class="small"><b>${h}</b></p><div class="notes-view"><div><span class="good">好</span>${esc(n.good) || '—'}</div><div><span class="bad">不好</span>${esc(n.bad) || '—'}</div></div>`)(splitNotes(t))).join('')}</div>`;
    modal.innerHTML = `<div class="dlg"><div class="dlg-head"><b>并排对比</b>${sbsZoomHtml}<button class="btn" data-close>关闭</button></div>
      <div class="compare">${cell(a)}${cell(b)}</div></div>`;
    sbsBind(modal); // side-by-side.js
    modal.showModal();
  };

  bindRunCards(view, r);

  bindDrop('drop', 'file', fs => addFiles(r, vid, fs));
  // 拖到某个版本的出图组里：直接记成那一版的出图，不弹窗，分数和问题之后再写
  bindDropGroups('[data-dropversion]', async (g, files) => {
    const version = g.dataset.dropversion, variant = g.dataset.dropvariant || '';
    let n = 0, dup = 0;
    const batch = newBatch();
    for (const f of files) {
      try {
        const res = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/runs`, { version, variant, model: curRenderModel, score: null, notes: '', batch, filename: f.name || 'drop.png', dataBase64: await fileToBase64(f) });
        if (res.duplicate) dup++; else n++;
      }
      catch (e) { toast(e.message); break; }
    }
    await load(); render();
    const where = `${version}${'dropvariant' in g.dataset ? ' · ' + (variant || '主提示词') : ''}`;
    if (n || dup) toast((n ? `已记 ${n} 张到 ${where}，可以点「让 AI 打分」` : '') + (dup ? `${n ? '；' : ''}${dup} 张已有记录，未重复保存` : ''));
  });
}
// 出图卡上的按钮：整页画完绑一遍，分批补上的卡（drainRuns）补上时再各绑各的
function bindRunCards(root, r) {
  root.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => {
    const id = b.dataset.pick;
    ui.picked = ui.picked.includes(id) ? ui.picked.filter(x => x !== id) : [...ui.picked, id].slice(-2);
    render();
  });
  root.querySelectorAll('[data-setscore]').forEach(b => b.onclick = () => { const x = byId(r.runs, b.dataset.setscore); if (x) scoreDialog(r, x); });
  root.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    // 不先问：图片只是移到 outputs/_deleted，提示条上可以撤销
    try { const res = await api('DELETE', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(b.dataset.del)}`); await load(); render(); toastUndo(`已删除 ${b.dataset.del}（图片移到了 _deleted 文件夹）`, res.undo); }
    catch (e) { toast(e.message); }
  });
  root.querySelectorAll('[data-runcover]').forEach(b => b.onclick = async () => {
    try {
      await api('PATCH', `/api/recipes/${encodeURIComponent(r.id)}/cover`, { run: b.dataset.runcover });
      const run = byId(r.runs, b.dataset.runcover);
      if (run) await autoFav(`${r._dir}/${run.file}`);
      await load(); render(); toast('已设为封面');
    }
    catch (e) { toast(e.message); }
  });
  // 记错了分支、模型时改（以前每张卡上各有一个下拉框）。模型只有旧图和拖进来的能改：出图条出的自己记着
  root.querySelectorAll('[data-setvariant]').forEach(b => b.onclick = async () => {
    const x = byId(r.runs, b.dataset.setvariant), ids = (variantGroups(byId(r.versions, x.version), (r.runs || []).filter(y => y.version === x.version)) || []).map(vg => vg.id);
    const f = await askForm(`${x.id} 所属分支`, `<label>分支 <select name="v">${ids.map(id => `<option value="${esc(id)}" ${id === (x.variant || '') ? 'selected' : ''}>${esc(id || '主提示词')}</option>`).join('')}</select></label>`);
    if (f) saveRun(r, x.id, { variant: f.get('v') });
  });
  root.querySelectorAll('[data-setmodel]').forEach(b => b.onclick = async () => {
    const x = byId(r.runs, b.dataset.setmodel), f = await askForm(`${x.id} 使用的模型`, modelSelect(r, x));
    if (f) saveRun(r, x.id, { model: f.get('model') });
  });
}

// 把一组元素都变成拖图上传的地方：拖过子元素时 dragenter/dragleave 会成对触发，用计数判断真正离开
function bindDropGroups(selector, onFiles) {
  view.querySelectorAll(selector).forEach(g => {
    let depth = 0;
    g.addEventListener('dragenter', e => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); depth++; g.classList.add('over'); });
    g.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    g.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; g.classList.remove('over'); } });
    g.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation(); depth = 0; g.classList.remove('over');
      const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/'));
      if (files.length) onFiles(g, files);
    });
  });
}

async function saveRun(r, runId, patch) {
  try { await api('PATCH', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(runId)}`, patch); await load(); render(); toast('已保存'); }
  catch (e) { toast(e.message); }
}

const fileToBase64 = f => new Promise((res, rej) => {
  const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(f);
});

// 一张一张问：属于哪一版、好不好、哪里不对
// 拖进来、选进来的图也算一批，和出图条出的一样挑；一张张拖的，隔不到 10 分钟算同一批
let dropBatch = { id: '', at: 0 };
function newBatch() {
  const now = Date.now();
  dropBatch = { id: now - dropBatch.at < 600000 ? dropBatch.id : 'u' + now.toString(36), at: now };
  return dropBatch.id;
}
async function addFiles(r, vid, files) {
  const batch = newBatch();
  files = files.filter(f => f.type.startsWith('image/'));
  for (const f of files) {
    const ok = await askRun(r, vid, f, batch);
    if (!ok) break;
  }
  await load(); render();
}

function askRun(r, vid, f, batch) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(f);
    modal.innerHTML = `<form class="dlg form" method="dialog">
      <b>记一张出图</b>
      <img src="${url}" alt="">
      <label>提示词版本<select name="version">${r.versions.map(v => `<option ${v.id === vid ? 'selected' : ''}>${esc(v.id)}</option>`).join('')}</select></label>
      <label data-variantrow>分支<select name="variant"></select></label>
      <label>挑选<select name="pick"><option value="">暂不挑选</option>${Object.entries(PICK_WORD).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
      <div class="notes2"><label><span class="good">好</span><textarea name="good" placeholder="例如：构图很好"></textarea></label>
        <label><span class="bad">不好</span><textarea name="bad" placeholder="例如：配饰丢了；脸不像"></textarea></label></div>
      <div class="acts"><button type="button" class="btn" data-close>不保存</button><button class="btn primary" value="ok">保存</button></div></form>`;
    // 动作选项跟着选的版本变；那一版没有动作就不显示
    const verSel = modal.querySelector('[name=version]'), varSel = modal.querySelector('[name=variant]');
    const fillVariants = () => {
      const list = variantsOf(byId(r.versions, verSel.value));
      varSel.innerHTML = ['', ...list.map(x => x.id)].map(id => `<option value="${esc(id)}">${esc(id || '主提示词')}</option>`).join('');
      modal.querySelector('[data-variantrow]').hidden = !list.length;
    };
    verSel.onchange = fillVariants; fillVariants();
    modal.returnValue = '';
    modal.showModal();
    modal.onclose = async () => {
      modal.onclose = null;
      URL.revokeObjectURL(url);
      if (modal.returnValue !== 'ok') return resolve(false);
      const fd = new FormData(modal.querySelector('form'));
      try {
        const res = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/runs`, {
          version: fd.get('version'), variant: fd.get('variant') || '', score: null, batch,
          notes: joinNotes(fd.get('good') || '', fd.get('bad') || ''), filename: f.name || 'paste.png', dataBase64: await fileToBase64(f),
        });
        if (fd.get('pick') && !res.duplicate) await api('PATCH', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent((res.run || res).id)}`, { pick: fd.get('pick') });
        toast(res.duplicate ? `这张图已有记录（${res.run.version}${res.run.variant ? ' · ' + res.run.variant : ''}），未重复保存` : '已存进出图记录');
        resolve(true);
      } catch (e) { toast(e.message); resolve(false); }
    };
  });
}
