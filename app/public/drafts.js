// ArtLoom 前端 ·「作品」页（#/drafts）：出图命令（tools/draw.mjs）出的图，「最近」按天排，也能按角色、配方、项目成排；筛选面板里几个条件叠着筛；弃用的单独看。
// 看大图、看那一单的提示词和参考图、删掉、收进配方；来源能改显示名、合并、拆开。角色页的「草稿」那块（画这个角色的，挑了存进角色）也在这里。后台见 app/drafts.mjs、routes.mjs 的 /api/drafts。
// 导入图片和视频、待在网站完成的任务、筛选在 draft-tasks.js。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const DRAFT_PAGE = 24; // 每组先显示几张
const draftUi = { shown: {}, data: null, select: false, picked: new Set(), type: '', place: '' }; // type、place：只看图片 / 视频 / 3D 模型、只看哪个平台；select：多选中；picked：选了哪些草稿
const draftTime = at => { const d = new Date(at); return isNaN(d) ? '' : `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const draftModel = it => modelLabel(it.jimengModel ? { jimengModel: it.jimengModel } : it.model); // model-ref.js

async function pageDrafts() {
  setNav('drafts');
  if (!draftUi.data) view.innerHTML = `<div class="panel-head tab-head"><h1>作品</h1>${workTabs('all')}</div><p class="muted">加载中…</p>`;
  try { draftUi.data = await api('GET', '/api/drafts'); } catch (e) { view.innerHTML = `<h1>作品</h1>${emptyHtml('image', '无法读取作品', esc(e.message))}`; return; }
  if (location.hash !== '#/drafts') return; // 等的时候切走了
  paintDrafts();
}

const draftWho = it => it.characters.map(id => byId(LIB.characters, id)?.name || id).join('、');
// 角色页上一张草稿的格子（主按钮是「存进…」）；作品页的见 worksCell
function draftFig(g, it, cid) {
  const src = dataUrl(it.file);
  const video = it.type === 'video', solid = it.type === '3d', place = it.site ? it.site.name : it.model ? draftModel(it) : '';
  const cap = `${g.name} · ${draftTime(it.at)}${place ? ' · ' + place : ''} · ${it.file.split('/').pop()}${it.prompt ? ' · ' + it.prompt.replace(/\s+/g, ' ').slice(0, 60) : ''}`;
  const keep = `data-draftkeep="${esc(it.file)}" title="复制一份写入某个配方这一版的出图记录（作品留着）"`;
  return `<figure data-draft="${esc(it.file)}">
      ${solid ? tile3d(it, `data-draftinfo="${esc(it.file)}"`) : video ? `<button type="button" class="draft-video" data-draftinfo="${esc(it.file)}" title="播放" aria-label="播放视频"><video src="${src}#t=0.1" preload="metadata" muted playsinline tabindex="-1"></video><span class="play-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span></button>`
    : `<img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-caption="${esc(cap)}" alt="">`}
      <figcaption><span title="${esc(solid ? cap : it.prompt)}">${solid ? `<b>${esc(modelName(it))}</b> · ` : ''}${esc(g.name)} · ${esc(draftTime(it.at))}${place ? ' · ' + esc(place) : ''}</span>
        ${it.savedTo.length ? `<span class="state-chip" data-state="on" title="${esc(it.savedTo.join('\n'))}">已收入</span>` : ''}
        <div class="acts">${solid ? `<button type="button" class="btn" data-draftinfo="${esc(it.file)}">预览</button><button type="button" class="btn" data-modelchar="${esc(it.file)}" data-cid="${esc(cid)}" title="把定稿复制到角色文件夹">存进…</button>` : video ? `<button type="button" class="btn" data-draftinfo="${esc(it.file)}">播放</button>` : `<button type="button" class="btn" data-draftchar="${esc(it.file)}" data-cid="${esc(cid)}" title="复制一份存成这个角色的参考图（作品留着）">存进…</button>`}${cardMenuBtn()}
          ${menuActs(`<button type="button" data-draftinfo="${esc(it.file)}">提示词和参数…</button>
          ${it.imported ? `<button type="button" data-draftedit="${esc(it.file)}">修改导入信息…</button>` : ''}
          ${!video && !solid ? `<button type="button" ${keep}>收入配方…</button>` : ''}
          ${open3dBtn(it.openId, '')}${video || solid ? `<button type="button" data-reveal="${esc(it.file)}">在文件夹中显示</button>` : ''}
          <button type="button" data-draftwho="${esc(JSON.stringify([it.file]))}" title="指定这张作品归属的角色">指定角色…</button>
          <button type="button" data-discard="on" data-files="${esc(JSON.stringify([it.file]))}" title="不再列出，文件保留；可在「作品」页的「已弃用」中恢复">弃用</button>
          <button type="button" data-danger data-draftdel="${esc(it.file)}" title="挪进这个来源的 _deleted 文件夹，能撤销">删除</button>`)}</div></figcaption></figure>`;
}
const draftMoreBtn = (id, more) => more > 0 ? `<p class="center"><button type="button" class="btn" data-draftmore="${esc(id)}">再显示 ${Math.min(DRAFT_PAGE, more)} 张（还有 ${more} 张）</button></p>` : '';

// ---------- 作品页：最近 / 按项目，一批合成一格，筛选栏贴顶 ----------
const OTHER_PROJ = '*other'; // 「其他」：后台标了 minor 的来源（件数少又没起名、没写来源），不各占一个项目
const WORKS_STEP = 60; // 一次画几格，快滚到底再接着画
const VIEW_KEY = 'artloom.works.view', TILE_KEY = 'artloom.works.tile';
const TILE = [110, 360, 150]; // 缩略图大小：最小、最大、默认（style.css 的 --tile）
const worksTile = () => { let n = 0; try { n = Number(localStorage.getItem(TILE_KEY)); } catch { /* 读不到就用默认 */ } return n >= TILE[0] && n <= TILE[1] ? n : TILE[2]; };
const WORKS_VIEWS = { recent: '最近', who: '角色', recipe: '配方', proj: '项目' }; // 最近按天排；后三种一类一排，点排名只看这一类
const worksUi = { view: (() => { try { const v = localStorage.getItem(VIEW_KEY); return Object.hasOwn(WORKS_VIEWS, v) ? v : 'recent'; } catch { return 'recent'; } })(), proj: '', who: '', recipe: '', time: '', fav: false, q: '', rows: new Map(), row: '', bad: false, show: WORKS_STEP, tasks: false, list: [], back: 0 };
// 刚导入、刚建的要看得到：筛选、已弃用、选着的项目都清掉
const worksReset = () => { Object.assign(worksUi, { proj: '', who: '', recipe: '', time: '', fav: false, q: '', bad: false, show: WORKS_STEP }); draftUi.type = draftUi.place = ''; };
const p2d = n => String(n).padStart(2, '0');
const dayKey = at => { const d = new Date(at); return isNaN(d) ? '' : `${d.getFullYear()}-${p2d(d.getMonth() + 1)}-${p2d(d.getDate())}`; };
const dayStart = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const daysAgo = at => { const d = new Date(at); return isNaN(d) ? Infinity : Math.round((dayStart(new Date()) - dayStart(d)) / 864e5); };
function dayName(at) {
  const n = daysAgo(at), d = new Date(at);
  if (n === Infinity) return '时间不明';
  if (n === 0) return '今天';
  if (n === 1) return '昨天';
  return `${d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()} 年 `}${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}
const clock = at => { const d = new Date(at); return isNaN(d) ? '' : `${p2d(d.getHours())}:${p2d(d.getMinutes())}`; };
const byNew = (a, b) => String(b.at || '').localeCompare(String(a.at || ''));
const worksAll = () => (draftUi.data?.groups || []).flatMap(g => g.items.map(it => ({ g, it })));
const inProj = (g, p) => !p || (p === OTHER_PROJ ? !!g.minor : g.id === p);
const timeOk = at => !worksUi.time || (worksUi.time === 'd0' ? daysAgo(at) === 0 : worksUi.time === 'd7' ? daysAgo(at) < 7 : dayKey(at).startsWith(worksUi.time));
// 这件作品是哪个配方的：出图时记着的 > 收入了哪个配方 > 提示词和某一版完全相同（以前出图不记配方，只能这样认；只用来显示，不写回文件）
let promptMap = { lib: null, m: null };
function draftRecipe(it) {
  if (it.recipe) return it.recipe;
  const kept = it.savedTo.map(s => /^recipes\/([^/]+)\/([^/]+)$/.exec(s)).find(Boolean), r = kept && byId(LIB.recipes || [], kept[1]);
  if (r) return { id: r.id, version: (r.runs || []).find(x => x.id === kept[2])?.version || '' };
  const flat = s => String(s || '').replace(/\s+/g, '');
  if (promptMap.lib !== LIB) promptMap = { lib: LIB, m: new Map((LIB.recipes || []).filter(x => !isConvert(x)).flatMap(x => (x.versions || []).filter(v => flat(v.prompt)).map(v => [flat(v.prompt), { id: x.id, version: v.id, same: true }]))) };
  return it.prompt ? promptMap.m.get(flat(it.prompt)) || null : null;
}
const worksRecipe = it => draftRecipe(it)?.id || '-';
// 按「配方」看时，配方自己的出图记录也列出来（图在配方的文件夹里，不在草稿里）。和眼前的作品是同一张的只列出图记录那张
const runRel = (r, x) => `${r._dir}/${x.file}`;
function worksRuns(skip = '') {
  const u = worksUi, q = u.q.trim().toLowerCase();
  if (u.view !== 'recipe' || u.bad || u.proj || draftUi.select || (draftUi.place && skip !== 'place') || (draftUi.type && draftUi.type !== 'image' && skip !== 'type')) return [];
  return (LIB.recipes || []).filter(r => (skip === 'recipe' || !u.recipe || r.id === u.recipe) && (skip === 'who' || !u.who || (r.character || '-') === u.who)).flatMap(r => (r.runs || []).filter(x => x.file && (skip === 'time' || timeOk(x.date)) && (!u.fav || FAV.has(runRel(r, x)))
    && (!q || `${byId(r.versions || [], x.version)?.prompt || ''} ${recipeName(r)} ${x.file.split('/').pop()}`.toLowerCase().includes(q))).map(x => ({ run: x, r, at: x.date || '', items: [{ type: 'image', file: runRel(r, x), savedTo: [], at: x.date || '' }] })));
}
// 作品和出图记录并成一列，新的在前
function worksWithRuns(items, runs) {
  const kept = new Set(runs.map(b => `recipes/${b.r.id}/${b.run.id}`)), names = new Set(runs.map(b => b.r.id + '/' + b.run.file.split('/').pop()));
  const own = runs.length ? items.filter(({ it }) => !it.savedTo.some(s => kept.has(s)) && !names.has(worksRecipe(it) + '/' + it.file.split('/').pop())) : items;
  return [...worksBatches(own), ...runs].sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
function runCell({ r, run: x }) {
  const src = dataUrl(runRel(r, x)), cap = `${recipeName(r)} · ${x.version} · ${x.id} · ${x.date || ''}`, sc = runScore(x);
  return `<figure class="works-cell run-cell"><div class="works-pic"><button type="button" class="works-img" data-runopen title="${esc(cap)}" aria-label="查看出图：${esc(cap)}"><img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-zoomrecipe="${esc(r.id)}" data-zoomrun="${esc(x.id)}" data-caption="${esc(cap)}" alt=""></button>${sc == null ? '' : `<span class="works-n">${sc} 分</span>`}</div>
    <figcaption><span class="works-name" title="${esc(cap)}">${esc(x.version)}</span><span>${esc(x.id)}</span></figcaption></figure>`;
}
// 符合筛选的作品。skip：算某一项的件数时不看它自己
function worksMatch({ g, it }, skip = '') {
  const u = worksUi, q = u.q.trim().toLowerCase();
  return !!it.discarded === u.bad && (skip === 'proj' || inProj(g, u.proj)) && (skip === 'type' || !draftUi.type || it.type === draftUi.type) && (skip === 'place' || !draftUi.place || draftPlace(it) === draftUi.place)
    && (skip === 'who' || !u.who || (u.who === '-' ? !it.characters.length : it.characters.includes(u.who))) && (skip === 'recipe' || !u.recipe || worksRecipe(it) === u.recipe) && (skip === 'time' || timeOk(it.at)) && (skip === 'fav' || !u.fav || FAV.has(it.file))
    && (!q || `${it.prompt} ${g.name} ${it.discarded?.reason || ''} ${it.file.split('/').pop()}`.toLowerCase().includes(q));
}
// 同一天、同一个项目、同一段提示词的合成一批（没有提示词的各算各的）；批按最新一张排，批里按出图先后
function worksBatches(list) {
  const m = new Map();
  for (const x of list.slice().sort((a, b) => byNew(a.it, b.it))) {
    const k = x.it.prompt ? [x.g.id, dayKey(x.it.at), x.it.type, x.it.prompt].join('\n') : x.it.file;
    if (!m.has(k)) m.set(k, { g: x.g, at: x.it.at, items: [] });
    m.get(k).items.unshift(x.it);
  }
  return [...m.values()];
}
const worksFiltered = () => !!(draftUi.type || draftUi.place || worksUi.who || worksUi.recipe || worksUi.time || worksUi.fav || worksUi.q.trim());

// ---------- 筛选：几个方面可以叠着选，每个选项带图（或图标）和件数，件数跟着别的条件变 ----------
const whoName = id => id === '-' ? '未指定角色' : byId(LIB.characters || [], id)?.name || id;
const workRecipeName = id => id === '-' ? '未关联配方' : (r => r ? recipeName(r) : id)(byId(LIB.recipes || [], id));
const projName = id => id === OTHER_PROJ ? '其他' : (draftUi.data?.groups || []).find(g => g.id === id)?.name || id;
const timeName = v => v === 'd0' ? '今天' : v === 'd7' ? '最近 7 天' : `${v.startsWith(String(new Date().getFullYear())) ? '' : v.slice(0, 4) + ' 年 '}${Number(v.slice(5))} 月`;
const FACETS = [
  { key: 'type', title: '类型', of: x => [x.it.type], name: v => kindWord(v), icon: v => v },
  { key: 'who', title: '角色', of: x => x.it.characters.length ? x.it.characters : ['-'], name: whoName, pics: true },
  { key: 'recipe', title: '配方', of: x => [worksRecipe(x.it)], name: workRecipeName, pics: true },
  { key: 'proj', title: '项目', of: x => [x.g.minor ? OTHER_PROJ : x.g.id], name: projName, pics: true },
  { key: 'place', title: '制作方式', of: x => [draftPlace(x.it)], name: v => v, icon: v => v === '本机' ? 'chip' : v === '未注明' ? 'x' : 'cloud' },
  { key: 'time', title: '时间', of: x => [daysAgo(x.it.at) === 0 ? 'd0' : '', daysAgo(x.it.at) < 7 ? 'd7' : '', dayKey(x.it.at).slice(0, 7)].filter(Boolean), name: timeName },
];
const facetGet = k => k === 'type' || k === 'place' ? draftUi[k] : worksUi[k];
const facetSet = (k, v) => { if (k === 'type' || k === 'place') draftUi[k] = v; else worksUi[k] = v; };
const itPic = it => it.type === 'image' ? it.file : it.poster;
// 某一方面有哪些选项：{ v, n, pic }，按件数从多到少（时间按先后）
function facetOptions(f) {
  const m = new Map(), cur = facetGet(f.key);
  for (const x of worksAll()) if (worksMatch(x, f.key)) for (const v of f.of(x)) { const o = m.get(v) || { v, n: 0, pic: '', at: '' }; o.n++; if (itPic(x.it) && String(x.it.at) > o.at) { o.pic = itPic(x.it); o.at = String(x.it.at); } m.set(v, o); }
  if (f.key === 'recipe') for (const b of worksRuns('recipe')) { const o = m.get(b.r.id) || { v: b.r.id, n: 0, pic: '', at: '' }; o.n++; if (b.at >= o.at.slice(0, 10)) { o.pic = b.items[0].file; o.at = b.at; } m.set(b.r.id, o); }
  if (cur && !m.has(cur)) m.set(cur, { v: cur, n: 0, pic: '' });
  const last = v => v === '-' || v === OTHER_PROJ || v === '未注明';
  return [...m.values()].sort((a, b) => f.key === 'time' ? (b.v[0] === 'd') - (a.v[0] === 'd') || (a.v[0] === 'd' ? a.v.localeCompare(b.v) : b.v.localeCompare(a.v)) : last(a.v) - last(b.v) || b.n - a.n);
}
function worksPaneHtml() {
  const u = worksUi, sec = f => {
    const l = facetOptions(f), cur = facetGet(f.key);
    if (l.length < 2 && !cur) return '';
    const b = o => `<button type="button" ${f.key === 'type' ? `data-drafttype="${o.v}"` : `data-facet="${f.key}" data-v="${esc(o.v)}"`} aria-pressed="${cur === o.v}" title="${esc(f.name(o.v))}">${f.pics ? o.pic ? `<img src="${thumbUrl(o.pic)}" ${LAZY} alt="">` : `<i>${cineIcon(f.key === 'who' ? 'who' : 'image')}</i>` : f.icon ? cineIcon(f.icon(o.v), 18) : ''}<span>${esc(f.name(o.v))}</span><small>${o.n}</small></button>`;
    return `<div class="pane-sec"><h3>${f.title}</h3><div class="${f.pics ? 'facet-pics' : 'facet-chips'}" role="group" aria-label="${f.title}">${f.key === 'type' ? `<button type="button" data-drafttype="" aria-pressed="${!cur}"><span>全部</span></button>` : ''}${l.map(b).join('')}</div></div>`;
  };
  return cinePanelHtml('works-pane', '筛选', `<label class="pane-search">${cineIcon('find')}<input type="search" data-worksq placeholder="搜索提示词" aria-label="搜索提示词" value="${esc(u.q)}"></label>${FACETS.map(sec).join('')}`,
    `<button type="button" class="btn" data-worksclear ${worksFiltered() ? '' : 'hidden'}>清除筛选</button><button type="button" class="btn primary pane-done" data-paneclose></button>`);
}
// 这种看法下正在看的那一类（点了排名进来的）：写在页面标题上，不再放进筛选标签
const worksIn = () => worksUi.proj ? 'proj' : ['who', 'recipe'].includes(worksUi.view) && worksUi[worksUi.view] ? worksUi.view : '';
function worksBarHtml() {
  const u = worksUi, all = worksAll(), places = new Set(all.map(x => draftPlace(x.it)));
  // 选着的那种已经没有了（刚删掉最后一个、来源合并走了）：回到全部
  if (draftUi.type && !all.some(x => x.it.type === draftUi.type)) draftUi.type = '';
  if (draftUi.place && !places.has(draftUi.place)) draftUi.place = '';
  if (u.proj && !all.some(x => inProj(x.g, u.proj))) u.proj = '';
  if (u.recipe && !all.some(x => worksRecipe(x.it) === u.recipe) && !byId(LIB.recipes || [], u.recipe)?.runs?.length) u.recipe = '';
  const bad = all.filter(x => x.it.discarded).length, head = worksIn();
  if (!bad) u.bad = false;
  const tags = FACETS.filter(f => facetGet(f.key) && f.key !== head).map(f => [f.key, f.name(facetGet(f.key))]);
  if (u.fav) tags.push(['fav', '已收藏']);
  const tag = ([k, t]) => `<button type="button" class="works-tag" data-facetoff="${k}" title="去掉这个条件" aria-label="去掉条件：${esc(t)}">${esc(t)}${cineIcon('x', 16)}</button>`;
  return `<div class="works-bar"><div class="works-row works-top"><span class="works-views" role="group" aria-label="查看方式">${Object.entries(WORKS_VIEWS).map(([v, t]) => `<button type="button" data-worksview="${v}" aria-pressed="${u.view === v}">${t}</button>`).join('')}</span>
      <span class="works-tools">${worksRowsOn() ? '' : `<input type="range" class="works-size" data-workssize min="${TILE[0]}" max="${TILE[1]}" step="10" value="${worksTile()}" aria-label="缩略图大小" title="缩略图大小（双击恢复默认）">`}
      ${bad ? `<button type="button" class="cine-btn" data-worksbad aria-pressed="${u.bad}" title="已弃用的 ${bad} 件：默认不显示，可以恢复" aria-label="已弃用的 ${bad} 件">${cineIcon('hide')}</button>` : ''}
      <button type="button" class="cine-btn ${u.fav ? 'on' : ''}" data-worksonlyfav aria-pressed="${u.fav}" title="只看收藏的" aria-label="只看收藏的">${cineIcon('heart')}</button>
      <button type="button" class="cine-btn" data-pane aria-controls="works-pane" title="筛选和搜索" aria-label="筛选和搜索">${cineIcon('filter')}${tags.length ? `<b class="badge">${tags.length}</b>` : ''}</button></span></div>
    <div class="works-row works-tags" ${worksFiltered() ? '' : 'hidden'}>${tags.map(tag).join('')}<button type="button" class="works-tag clear" data-worksclear>清除筛选</button></div>
    ${draftUi.select ? `<div class="works-row works-sel"><span class="small" data-draftcount></span><button type="button" class="btn" data-draftall>全选</button>
      <span class="fav-acts">${u.bad ? '<button type="button" class="btn primary" data-worksdrop="off">恢复</button>' : '<button type="button" class="btn" data-worksdrop="on" title="从作品中隐藏，文件保留，可在「已弃用」中恢复">弃用</button><button type="button" class="btn" data-draftwhoall>指定角色…</button><button type="button" class="btn" data-worksfav>收藏</button><button type="button" class="btn" data-workskeep title="复制进某个配方的出图记录，作品保留">收入配方…</button><button type="button" class="btn primary" data-workscmp>对比</button>'}<button type="button" class="btn" data-draftsel="off">完成</button></span></div>` : ''}</div>`;
}
// 打字搜索时：标签行、件数跟着走
function worksCounts(n) {
  view.querySelectorAll('.works-tags, .pane-box [data-worksclear]').forEach(e => { e.hidden = !worksFiltered(); });
  const c = view.querySelector('.pane-done'); if (c) c.textContent = `查看 ${n} 件`;
}
const discardText = d => `${d.reason || '未填写原因'}${d.by ? ` · 由「${d.by}」标记` : ' · 手动标记'}`;
// 一批的格子：单张的操作和角色页一样；几张的点开再逐张处理
function worksCell(b, row = '') {
  if (b.run) return runCell(b);
  const it = b.items.at(-1), n = b.items.length, { g } = b, src = dataUrl(it.file), video = it.type === 'video', solid = it.type === '3d', bad = it.discarded;
  const pick = draftUi.select, on = pick && b.items.every(x => draftUi.picked.has(x.file)), place = draftPlace(it), who = draftWho(it);
  const tip = [solid && modelName(it), g.name, draftTime(it.at), place, who, it.prompt].filter(Boolean).join(' · '), info = `data-draftinfo="${esc(it.file)}"`;
  const media = solid ? tile3d(it, info, tip) : video ? `<button type="button" class="draft-video" ${info} title="播放" aria-label="播放视频"><video src="${src}#t=0.1" preload="metadata" muted playsinline tabindex="-1"></video><span class="play-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span></button>`
    : `<button type="button" class="works-img" ${info} title="${esc(tip)}" aria-label="查看${n > 1 ? `这一批 ${n} 张` : '作品'}"><img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-caption="${esc(tip)}" alt=""></button>`;
  const files = esc(JSON.stringify(b.items.map(x => x.file)));
  const main = bad ? `<button type="button" class="btn" data-discard="off" data-files="${files}">恢复</button>` : n > 1 || video || solid ? `<button type="button" class="btn" ${info}>${n > 1 ? '查看' : video ? '播放' : '预览'}</button>` : `<button type="button" class="btn" data-draftkeep="${esc(it.file)}" title="复制一份写入某个配方这一版的出图记录（作品留着）">收入配方</button>`;
  const one = n === 1 ? `<button type="button" ${info}>提示词和参数…</button>${it.imported ? `<button type="button" data-draftedit="${esc(it.file)}">修改导入信息…</button>` : ''}${open3dBtn(it.openId, '')}${video || solid ? `<button type="button" data-reveal="${esc(it.file)}">在文件夹中显示</button>` : ''}` : '';
  const acts = `${one}<button type="button" data-draftwho="${files}">指定角色…</button>${bad ? '' : `<button type="button" data-discard="on" data-files="${files}" title="从作品中隐藏，文件保留，可在「已弃用」中恢复">${n > 1 ? `弃用这 ${n} 张` : '弃用'}</button>`}${n === 1 ? `<button type="button" data-danger data-draftdel="${esc(it.file)}" title="挪进这个来源的 _deleted 文件夹，能撤销">删除</button>` : ''}`;
  const label = bad ? bad.reason || '未填写原因' : solid ? modelName(it) : worksUi.proj && worksUi.proj !== OTHER_PROJ ? it.prompt || it.file.split('/').pop() : g.name;
  return `<figure class="works-cell ${n > 1 ? 'stack' : ''} ${pick ? 'pickable' : ''} ${on ? 'picked' : ''}" data-draft="${esc(it.file)}" data-files="${files}" ${row ? `data-row="${esc(row)}"` : ''}><div class="works-pic">${media}
      ${n > 1 ? `<span class="works-n">${n} ${it.type === 'image' ? '张' : '个'}</span>` : ''}${pick ? `<span class="pickmark" aria-hidden="true">${on ? '✓' : ''}</span>` : `<div class="works-over">${main}${cardMenuBtn()}${menuActs(acts)}</div>`}</div>
    <figcaption><span class="works-name" title="${esc(bad ? discardText(bad) : tip)}">${esc(label)}</span>${b.items.some(x => x.savedTo.length) ? `<span class="works-ok" title="已收入：${esc(b.items.flatMap(x => x.savedTo).join('\n'))}">✓</span>` : ''}<span>${bad ? esc(draftTime(it.at).split(' ')[0]) : clock(it.at)}</span></figcaption></figure>`;
}
// 从第几批画到第几批，按天分段；弃用的不分天
function worksChunk(list, from, to) {
  const out = [];
  for (const b of list.slice(from, to)) {
    const k = worksUi.bad ? 'bad' : dayKey(b.at);
    if (out.at(-1)?.k !== k) out.push({ k, at: b.at, cells: '' });
    out.at(-1).cells += worksCell(b);
  }
  return out;
}
const dayHtml = (d, list) => `<section class="works-day" data-day="${d.k}">${worksUi.bad ? '' : `<h2>${dayName(d.at)} <span class="muted small">${draftNum(list.filter(b => dayKey(b.at) === d.k).flatMap(b => b.items))}</span></h2>`}<div class="works-grid">${d.cells}</div></section>`;
// 按角色、配方、项目看：一类一排，横着滑；排名点进去只看这一类
const WORKS_ROW = 18;
const worksRowsOn = () => worksUi.view !== 'recent' && !worksUi[worksUi.view] && !worksUi.proj && !draftUi.select && !worksUi.bad;
function worksRowsHtml() {
  const f = FACETS.find(x => x.key === worksUi.view), l = worksAll().filter(x => worksMatch(x));
  const runs = f.key === 'recipe' ? worksRuns() : [];
  worksUi.rows = new Map(facetOptions(f).map(o => [o.v, worksWithRuns(l.filter(x => f.of(x).includes(o.v)), runs.filter(b => b.r.id === o.v))]).filter(([, bs]) => bs.length));
  if (!worksUi.rows.size) return worksNone();
  return [...worksUi.rows].map(([v, bs]) => `<section class="works-lane"><button type="button" class="proj-card" ${f.key === 'proj' ? `data-projopen="${esc(v)}"` : `data-rowopen="${esc(v)}"`} title="只看「${esc(f.name(v))}」"><b>${esc(f.name(v))}</b><small>${draftNum(bs.flatMap(b => b.items))}</small>${cineIcon('right')}</button>
    <div class="lane">${bs.slice(0, WORKS_ROW).map(b => worksCell(b, v)).join('')}${bs.length > WORKS_ROW ? `<button type="button" class="lane-more" ${f.key === 'proj' ? `data-projopen="${esc(v)}"` : `data-rowopen="${esc(v)}"`}>${cineIcon('right')}<span>查看全部</span></button>` : ''}</div></section>`).join('');
}
// 详情里左右翻的范围：从某一排点开的只在那一排里翻
const worksScope = () => (worksRowsOn() && worksUi.rows.get(worksUi.row) || worksUi.list).filter(b => !b.run);
const worksNone = () => emptyHtml('filter', '没有符合筛选条件的作品', '', worksFiltered() ? '<button type="button" class="btn" data-worksclear>清除筛选</button>' : '');
function projHead(items) {
  const u = worksUi, groups = draftUi.data.groups, g = groups.find(x => x.id === u.proj), other = u.proj === OTHER_PROJ;
  if (!u.proj) { const k = worksIn(), f = FACETS.find(x => x.key === k); return !f ? '' : `<div class="proj-head"><button type="button" class="cine-btn" data-projback title="返回" aria-label="返回">${cineIcon('left')}</button><h2>${esc(f.name(u[k]))}</h2><span class="muted small">${draftNum(items)}</span>${k === 'recipe' && u.recipe !== '-' ? `<span class="acts"><a class="btn" href="#/recipe/${encodeURIComponent(u.recipe)}">打开配方</a></span>` : ''}</div>`; }
  const parts = other ? groups.filter(x => x.minor).map(x => `<button type="button" class="btn" data-projopen="${esc(x.id)}">${esc(x.name)} <span class="muted small">${items.filter(i => i.folder && x.folders.includes(i.folder)).length}</span></button>`).join('') : g.folders.length > 1 ? `<span class="muted small">来源：${g.folders.map(f => `${esc(f)} ${items.filter(i => i.folder === f).length}`).join(' · ')}</span>` : '';
  return `<div class="proj-head"><button type="button" class="cine-btn" data-projback title="返回" aria-label="返回">${cineIcon('left')}</button><h2 title="${other ? '件数少于 5、没有起名的来源，以及没有写明来源的作品' : esc(g.folders.map(f => 'drafts/' + f).join('\n'))}">${other ? '其他' : esc(g.name)}</h2><span class="muted small">${draftNum(items)}</span>
    ${other || draftUi.select ? '' : `<span class="acts"><button type="button" class="btn" data-draftname="${esc(g.id)}" title="设置显示名称（文件夹名不变）">改名</button>${groups.length > 1 ? `<button type="button" class="btn" data-draftmerge="${esc(g.id)}" title="并入另一个项目一起显示，文件不移动">合并到…</button>` : ''}${g.folders.length > 1 ? `<button type="button" class="btn" data-draftsplit="${esc(g.id)}" title="合并的来源各自恢复为单独的项目">拆开</button>` : ''}</span>`}</div>${parts ? `<div class="frow proj-parts">${parts}</div>` : ''}`;
}
let worksIo = null;
// 只画筛选栏下面的部分：打字搜索时不动输入框
function paintWorks() {
  const u = worksUi, box = view.querySelector('[data-works]');
  worksIo?.disconnect();
  const items = worksAll().filter(x => worksMatch(x)), runs = worksRuns(), list = u.list = worksWithRuns(items, runs), n = list.flatMap(b => b.items);
  worksCounts(n.length);
  box.classList.toggle('rows', worksRowsOn());
  if (worksRowsOn()) { const at = new Map([...box.querySelectorAll('.works-lane')].map(e => [e.querySelector('b').textContent, e.querySelector('.lane').scrollLeft])); box.innerHTML = worksRowsHtml(); box.querySelectorAll('.works-lane').forEach(e => { e.querySelector('.lane').scrollLeft = at.get(e.querySelector('b').textContent) || 0; }); }
  else {
    box.innerHTML = projHead(u.proj ? items.map(x => x.it) : n) + (u.bad ? '<p class="muted small">弃用的作品只在此处显示，文件仍保留，可随时恢复。</p>' : '')
      + (list.length ? worksChunk(list, 0, u.show).map(d => dayHtml(d, list)).join('') + '<div data-worksmore></div>' : worksNone());
    // 快滚到底时接着画：同一天的接进那一天，不重画已有的
    const more = box.querySelector('[data-worksmore]');
    if (more && list.length > u.show) {
      worksIo = new IntersectionObserver(es => {
        if (!es.some(e => e.isIntersecting)) return;
        for (const d of worksChunk(list, u.show, u.show + WORKS_STEP)) {
          const last = [...box.querySelectorAll('.works-day')].at(-1);
          if (last?.dataset.day === d.k) last.querySelector('.works-grid').insertAdjacentHTML('beforeend', d.cells);
          else more.insertAdjacentHTML('beforebegin', dayHtml(d, list));
        }
        u.show += WORKS_STEP;
        bindDraftActs(box);
        if (list.length <= u.show) worksIo.disconnect(); else { worksIo.unobserve(more); worksIo.observe(more); } // 屏幕高时一次不够，再看一眼
      }, { rootMargin: '800px' });
      worksIo.observe(more);
    }
  }
  bindDraftActs(box);
  box.onclick = e => { if (e.target.matches('[data-runopen]')) e.target.querySelector('img').click(); }; // 键盘按下的是按钮，放大看图认的是图
  box.querySelectorAll('[data-projopen]').forEach(b => b.onclick = () => { if (!u.proj) u.back = scrollY; worksGo({ proj: b.dataset.projopen }); });
  box.querySelectorAll('[data-rowopen]').forEach(b => b.onclick = () => { u.back = scrollY; worksGo({ [u.view]: b.dataset.rowopen }); scrollTo(0, 0); });
  const back = box.querySelector('[data-projback]');
  if (back) back.onclick = () => { worksGo({ [worksIn()]: '' }); if (u.view !== 'recent') scrollTo(0, u.back); };
  box.querySelectorAll('[data-worksclear]').forEach(b => b.onclick = worksClear);
  if (draftUi.select) draftCount();
}
// 换查看方式、换筛选：从头画；筛选栏已经贴顶的，停在内容开头
function worksGo(o = {}) {
  Object.assign(worksUi, o, { show: WORKS_STEP });
  draftUi.picked.clear();
  const bar = view.querySelector('.works-bar'), stuck = bar && bar.getBoundingClientRect().top <= (document.querySelector('.top')?.offsetHeight || 53) + 1;
  paintDrafts();
  if (stuck) { const b = view.querySelector('.works-bar'), w = view.querySelector('[data-works]'); if (b && w) scrollTo(0, w.getBoundingClientRect().top + scrollY - b.offsetHeight - (document.querySelector('.top')?.offsetHeight || 53)); }
}
const worksClear = () => { draftUi.type = draftUi.place = ''; worksGo({ who: '', recipe: '', time: '', fav: false, q: '' }); };
const pickedPics = () => [...draftUi.picked].filter(f => draftItemOf(f).it?.type === 'image'); // 选中的里只有图片能收藏、对比、收入配方
const pickedSolids = () => [...draftUi.picked].filter(f => draftItemOf(f).it?.type === '3d');
// 现在选的能不能对比：2～4 张图片，或正好 2 个 3D 模型。不能的写原因
function pickedCmpWhy() {
  const pics = pickedPics().length, solids = pickedSolids();
  if (pics && solids.length) return '图片和 3D 模型不能一起对比，请只选一种';
  if (solids.length > 2) return '3D 模型一次只能对比 2 个';
  if (solids.length) return solids.length < 2 ? '请再选 1 个 3D 模型' : solids.every(canView3d) ? '' : '只能对比 GLB、VRM 格式的 3D 模型';
  return pics < 2 ? '请选择 2～4 张图片，或 2 个 3D 模型' : pics > SBS_MAX ? `一次最多对比 ${SBS_MAX} 张图片` : '';
}
const draftCount = () => {
  const n = draftUi.picked.size, all = worksUi.list.flatMap(b => b.items);
  view.querySelector('[data-draftcount]').textContent = `已选 ${draftNum([...draftUi.picked].map(f => draftItemOf(f).it).filter(Boolean))}`;
  view.querySelectorAll('[data-draftwhoall],[data-worksdrop]').forEach(b => { b.disabled = !n; });
  const pics = pickedPics().length;
  view.querySelectorAll('[data-worksfav],[data-workskeep]').forEach(b => { b.disabled = !pics; });
  view.querySelectorAll('[data-workscmp]').forEach(b => { const why = pickedCmpWhy(); b.disabled = !!why; b.title = why || '并排显示，同步放大、转动'; });
  view.querySelector('[data-draftall]').textContent = all.length && all.every(it => draftUi.picked.has(it.file)) ? '全不选' : '全选';
};
function paintDrafts() {
  const { oldQuick = 0 } = draftUi.data || {}, sel = draftUi.select, any = !!draftUi.data?.groups?.length;
  const y = scrollY, was = view.querySelector('.draft-page'), pane = was?.querySelector('.pane-box') ? was.classList.contains('pane') : cinePanelOpen('works', 1200), at = was?.querySelector('.pane-body')?.scrollTop || 0;
  view.innerHTML = `<div class="draft-page ${pane && any ? 'pane' : ''}"><div class="works-main"><div class="panel-head tab-head"><h1 title="文件在数据文件夹的 drafts/<来源>/，不进 git；收入配方或存入角色时，复制一份到纳入 git 的位置">作品</h1>${workTabs('all')}<span class="draft-head"><span class="muted small" data-importing role="status"></span>${sel ? '' : `${any ? '<button type="button" class="btn" data-draftsel="on" title="多选后批量指定角色或弃用">多选</button>' : ''}<button type="button" class="btn" data-tasknew title="用于只能在网站上完成的图片、视频或 3D 模型：保存提示词，完成后导入成品">新建网站任务…</button><button type="button" class="btn" data-draftimport title="导入图片、视频或 3D 模型，也可以拖入页面或粘贴图片">导入…</button>`}</span></div>
    <div class="drop-hint">拖到此处导入作品；拖到某个任务上，则作为该任务的成品</div>
    ${sel ? '' : draftTasksHtml()}
    ${oldQuick ? `<div class="set-row draft-old"><span>以前存在 tmp/quick 的图 · <b>${oldQuick} 张</b></span>
      <button type="button" class="btn primary" data-draftmigrate title="按出图记录的来源移入作品：先复制、确认复制完成后删除 tmp/quick 里的原图；可重复执行">移入作品</button></div>` : ''}
    ${any ? worksBarHtml() + `<div data-works style="--tile:${worksTile()}px"></div>` : emptyHtml('image', '暂无作品', '生成的图、视频和 3D 模型会显示在这里；也可以在 Claude、Codex 里说「用 ArtLoom 画一张……」，或导入已有的文件。', '<a class="btn primary" href="#/create">去创作</a>')}</div>${any ? worksPaneHtml() : ''}</div>`;
  if (any) { paintWorks(); bindWorks(); view.querySelector('.pane-body').scrollTop = at; }
  bindDrafts();
  scrollTo(0, y); // 重画时别跳
}
function bindWorks() {
  const $ = s => view.querySelector(s), root = $('.draft-page'), all2 = (s, fn) => view.querySelectorAll(s).forEach(b => b.onclick = () => fn(b));
  // 换了条件会整页重画：键盘焦点回到刚点的那个按钮
  const again = (s, fn) => all2(s, b => { const key = b.dataset.v === undefined ? s : `${s}[data-v="${CSS.escape(b.dataset.v)}"]`; fn(b); view.querySelector(key)?.focus({ preventScroll: true }); });
  all2('[data-worksview]', b => { try { localStorage.setItem(VIEW_KEY, b.dataset.worksview); } catch { /* 不记 */ } worksGo({ view: b.dataset.worksview, proj: '', who: '', recipe: '', bad: false }); });
  all2('[data-drafttype]', b => { draftUi.type = b.dataset.drafttype; worksGo(); });
  for (const f of FACETS) again(`[data-facet="${f.key}"]`, b => { facetSet(f.key, facetGet(f.key) === b.dataset.v ? '' : b.dataset.v); worksGo(); });
  all2('[data-facetoff]', b => { if (b.dataset.facetoff === 'fav') worksUi.fav = false; else facetSet(b.dataset.facetoff, ''); worksGo(); });
  again('[data-worksonlyfav]', () => worksGo({ fav: !worksUi.fav }));
  all2('[data-pane]', () => { const on = !root.classList.contains('pane'); cinePanel(root, 'works', on); if (on) $('[data-worksq]').focus({ preventScroll: true }); });
  all2('[data-paneclose]', () => { cinePanel(root, 'works', false); $('[data-pane]').focus({ preventScroll: true }); });
  $('[data-pane]').setAttribute('aria-expanded', root.classList.contains('pane'));
  const q = $('[data-worksq]'), search = () => { if (worksUi.q === q.value) return; worksUi.q = q.value; worksUi.show = WORKS_STEP; draftUi.picked.clear(); paintWorks(); };
  q.oninput = e => { if (!e.isComposing) search(); };
  q.addEventListener('compositionend', search); // 输入法选好字才搜
  view.querySelectorAll('.works-bar [data-worksclear], .pane-box [data-worksclear]').forEach(b => b.onclick = worksClear);
  const size = $('[data-workssize]');
  if (size) {
    size.oninput = () => { $('[data-works]').style.setProperty('--tile', size.value + 'px'); try { localStorage.setItem(TILE_KEY, size.value); } catch { /* 不记 */ } };
    size.ondblclick = () => { size.value = TILE[2]; size.oninput(); };
  }
  const bad = $('[data-worksbad]'); if (bad) bad.onclick = () => worksGo({ bad: !worksUi.bad });
  // 点格子：多选时是勾选（一批一起勾），平时打开详情；♡ 和「⋯」照常
  $('[data-works]').addEventListener('click', e => {
    const f = e.target.closest('figure[data-draft]');
    if (!f || e.target.closest('.works-over, .imgfav, .menu-acts')) return;
    worksUi.row = f.dataset.row || '';
    if (draftUi.select) {
      e.preventDefault(); e.stopPropagation();
      const files = JSON.parse(f.dataset.files), yes = !files.every(x => draftUi.picked.has(x));
      for (const x of files) if (yes) draftUi.picked.add(x); else draftUi.picked.delete(x);
      f.classList.toggle('picked', yes);
      f.querySelector('.pickmark').textContent = yes ? '✓' : '';
      return draftCount();
    }
    if (e.target.closest('.works-img')) { e.preventDefault(); e.stopPropagation(); draftInfo(f.dataset.draft); } // 不走全局的「点图放大」
  }, true);
  const all = $('[data-draftall]');
  if (all) all.onclick = () => {
    const files = worksUi.list.flatMap(b => b.items.map(it => it.file)), off = files.every(f => draftUi.picked.has(f));
    for (const f of files) if (off) draftUi.picked.delete(f); else draftUi.picked.add(f);
    paintWorks();
  };
  const drop = $('[data-worksdrop]'); if (drop) drop.onclick = () => discardDrafts([...draftUi.picked], drop.dataset.worksdrop === 'on');
}
// 弃用：只在 .json 里记一笔，作品页、角色页、选图都不再列；文件不动，随时能恢复
async function discardDrafts(files, on, undo = true) {
  try {
    await api('POST', '/api/drafts/discard', { files, on });
    draftUi.picked.clear();
    await reloadDrafts();
    const n = files.length > 1 ? ` ${files.length} 项` : '';
    if (undo) toastAct(on ? `已弃用${n}` : `已恢复${n}`, '撤销', () => discardDrafts(files, !on, false)); else toast('已撤销');
  } catch (e) { toast(e.message); }
}

const draftItemOf = file => { for (const g of draftUi.data?.groups || []) { const it = g.items.find(x => x.file === file); if (it) return { g, it }; } return {}; };
// 改完重画：在作品页画整页，在角色页只画「草稿」那块
const draftsHere = () => document.getElementById('sec-drafts')?.dataset.cid || '';
async function reloadDrafts(msg) {
  if (msg) toast(msg);
  if (location.hash === '#/drafts') return pageDrafts();
  if (createHere()) return createLoadTasks(); // create.js
  if (draftsHere()) await loadCharDrafts(draftsHere());
}

// ---------- 角色页的「草稿」：画这个角色的草稿，挑了「存进」才进角色 ----------
// 画的是谁看草稿的 characters（出图命令的 --character、用了谁的参考图，或者在「画的是谁…」里改的）。收过的收起来，点开才列
const charDraftsPanel = c => `<div class="panel" id="sec-drafts" data-cid="${esc(c.id)}"></div>`;
const charDraftsOf = cid => (draftUi.data?.groups || []).flatMap(g => g.items.filter(it => it.characters.includes(cid) && !it.discarded).map(it => ({ g, it })))
  .sort((a, b) => String(b.it.at || '').localeCompare(String(a.it.at || '')));
async function loadCharDrafts(cid) {
  if (draftUi.data) paintCharDrafts(cid); // 先画上次读到的，免得页面跳
  let err = '';
  try { draftUi.data = await api('GET', '/api/drafts'); } catch (e) { err = e.message; }
  if (draftsHere() === cid) paintCharDrafts(cid, err); // 等的时候可能切走了
}
function paintCharDrafts(cid, err = '') {
  const box = document.getElementById('sec-drafts'), name = byId(LIB.characters, cid)?.name || cid;
  const all = charDraftsOf(cid), videos = all.filter(x => x.it.type === 'video'), solids = all.filter(x => x.it.type === '3d'), todo = all.filter(x => x.it.type === 'image' && !x.it.savedTo.length), done = all.filter(x => x.it.savedTo.length);
  const list = (items, key) => { const n = Math.max(draftUi.shown[key] || 0, DRAFT_PAGE); return `<div class="refs">${items.slice(0, n).map(x => draftFig(x.g, x.it, cid)).join('')}</div>${draftMoreBtn(key, items.length - n)}`; };
  const open = box.querySelector('[data-key=drafts-done]')?.open, openV = box.querySelector('[data-key=drafts-video]')?.open, open3 = box.querySelector('[data-key=drafts-3d]')?.open;
  box.innerHTML = `<h2 title="其他项目通过出图命令指定了 --character，或使用了该角色参考图的作品。存入时复制一份，保留作品">作品 <span class="muted small">${todo.length ? `${todo.length} 张待挑选` : ''}</span></h2>
    ${err ? `<p class="warn">无法读取作品：${esc(err)}</p>` : ''}
    ${todo.length ? list(todo, 'char:' + cid) : err ? '' : `<p class="muted">暂无待挑选的 ${esc(name)} 作品。</p>`}
    ${done.length ? `<details class="draft-done" data-key="drafts-done" ${open ? 'open' : ''}><summary class="small">已收入的 ${done.length} 张</summary>${list(done, 'done:' + cid)}</details>` : ''}
    ${videos.length ? `<details class="draft-done" data-key="drafts-video" ${openV ? 'open' : ''}><summary class="small">视频 ${videos.length} 个</summary>${list(videos, 'video:' + cid)}</details>` : ''}
    ${solids.length ? `<details class="draft-done" data-key="drafts-3d" ${open3 ? 'open' : ''}><summary class="small">3D 模型 ${solids.length} 个</summary>${list(solids, '3d:' + cid)}</details>` : ''}`;
  bindDrafts();
}
// 存进角色：挑造型、图类，写一句说明，复制成角色的参考图。造型先按这张用的参考图猜
async function saveDraftToChar(file, cid) {
  const { it } = draftItemOf(file), c = byId(LIB.characters, cid);
  if (!it || !c) return;
  const used = it.refs.map(r => allRefs(c).find(f => f.look && `${c._dir}/${f.file}` === r.rel)?.look).find(Boolean) || '';
  const fd = await askForm(`存进 ${c.name}`, `<img src="${dataUrl(file)}" alt="">
    <label>所属造型${lookSelect(c, used)}</label>${viewSelect('')}
    <label>说明<textarea name="note" placeholder="例如：半身，看服装"></textarea></label>`, null, '存进');
  if (!fd) return;
  try {
    const r = await api('POST', `/api/characters/${encodeURIComponent(cid)}/refs/from-drafts`, { file, look: fd.get('look'), view: fd.get('view'), note: fd.get('note').trim() });
    if (modal.open) modal.close(); // 从详情里点的
    it.savedTo = [...it.savedTo, `characters/${cid}/${r.file}`]; // 先按收过了画，重画时后台再读一遍
    await load(); render();
    toast(r.duplicate ? `${c.name} 这张图已存在（${r.file.split('/').pop()}），未重复保存` : `存进 ${c.name} 的「${fd.get('look') ? lookName(c, fd.get('look')) : '共用'}」了`);
  } catch (e) { toast(e.message); }
}
// 一张或一批草稿画的是谁。一批的先勾上大家都有的，存的时候都改成勾的这些
async function editDraftWho(files) {
  const items = files.map(f => draftItemOf(f).it).filter(Boolean), cs = LIB.characters || [];
  if (!items.length) return;
  if (!cs.length) return toast('暂无角色');
  const fd = await askForm(items.length > 1 ? `为 ${items.length} 项指定角色` : '指定角色', `${cs.map(c => `<label class="check"><input type="checkbox" name="who" value="${esc(c.id)}" ${items.every(it => it.characters.includes(c.id)) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('')}
    <p class="muted small">勾了谁，就列在谁的角色页${items.length > 1 ? '；这些作品原来指定的角色会被替换' : ''}。</p>`);
  if (!fd) return;
  try { await api('POST', '/api/drafts/characters', { files: items.map(it => it.file), characters: fd.getAll('who') }); draftUi.picked.clear(); await reloadDrafts(items.length > 1 ? `已修改 ${items.length} 项` : '已修改'); } catch (e) { toast(e.message); }
}

// 一块里的格子按钮：作品页接着往下画时也用
function bindDraftActs(root = view) {
  const on = (sel, fn) => root.querySelectorAll(sel).forEach(b => b.onclick = () => fn(b));
  on('[data-draftedit]', b => editImport(b.dataset.draftedit));
  on('[data-draftinfo]', b => draftInfo(b.dataset.draftinfo));
  on('[data-draftkeep]', b => keepDraft(b.dataset.draftkeep));
  on('[data-draftchar]', b => saveDraftToChar(b.dataset.draftchar, b.dataset.cid));
  on('[data-modelchar]', b => saveModelToChar(b.dataset.modelchar, b.dataset.cid)); // model3d.js
  on('[data-draftwho]', b => editDraftWho(JSON.parse(b.dataset.draftwho)));
  on('[data-discard]', b => discardDrafts(JSON.parse(b.dataset.files), b.dataset.discard === 'on'));
  on('[data-draftdel]', b => deleteDraft(b.dataset.draftdel));
}
function bindDrafts() {
  const on = (sel, fn) => view.querySelectorAll(sel).forEach(b => b.onclick = () => fn(b));
  if (draftsHere()) bindDraftActs();
  on('[data-draftsel]', b => { draftUi.select = b.dataset.draftsel === 'on'; draftUi.picked.clear(); paintDrafts(); });
  on('[data-draftwhoall]', () => editDraftWho([...draftUi.picked]));
  on('[data-workscmp]', () => pickedSolids().length ? sbs3d(pickedSolids().map(f => draftItemOf(f).it).sort((a, b) => c3Sort([a, b])[0] === a ? -1 : 1).map(x => x.file)) : sbsWorks(pickedPics())); // compare3d.js、side-by-side.js
  on('[data-workskeep]', () => keepDraft(pickedPics()));
  on('[data-worksfav]', async () => {
    let n = 0; for (const f of pickedPics()) if (await setFav(f, true, true)) n++;
    toast(n ? `已收藏 ${n} 张` : '所选图片都已收藏');
  });
  on('[data-draftmore]', b => { const id = b.dataset.draftmore; draftUi.shown[id] = Math.max(draftUi.shown[id] || 0, DRAFT_PAGE) + DRAFT_PAGE; paintCharDrafts(draftsHere()); });
  if (!draftsHere()) bindDraftImport(); // draft-tasks.js
  on('[data-draftname]', async b => {
    const g = (draftUi.data.groups || []).find(x => x.id === b.dataset.draftname);
    const fd = await askForm('项目显示名称', `<label>显示名 <input name="name" value="${esc(g.name === g.id ? '' : g.name)}" placeholder="${esc(g.id)}" maxlength="60"></label>
      <p class="muted small">文件夹 drafts/${esc(g.id)} 不变，出图命令照旧用 --from ${esc(g.id)}。留空就用文件夹名。</p>`);
    if (!fd) return;
    try { await api('POST', '/api/drafts/source', { folder: g.id, name: fd.get('name') }); await reloadDrafts('已修改'); } catch (e) { toast(e.message); }
  });
  on('[data-draftmerge]', async b => {
    const groups = draftUi.data.groups || [], g = groups.find(x => x.id === b.dataset.draftmerge);
    const fd = await askForm(`把「${g.name}」并进…`, `<label>并进 <select name="into">${groups.filter(x => x.id !== g.id).sort((a, b) => !!a.minor - !!b.minor).map(x => `<option value="${esc(x.id)}">${esc(x.name)}（${draftNum(x.items)}）</option>`).join('')}</select></label>
      <p class="muted small">只是放一起看，图不挪；之后能「拆开」。</p>`, null, '合并');
    if (!fd) return;
    try { await api('POST', '/api/drafts/source', { folder: g.id, into: fd.get('into') }); worksUi.proj = fd.get('into'); await reloadDrafts('已合并'); } catch (e) { toast(e.message); }
  });
  on('[data-draftsplit]', async b => {
    try { await api('POST', '/api/drafts/split', { group: b.dataset.draftsplit }); await reloadDrafts('已拆开'); } catch (e) { toast(e.message); }
  });
  on('[data-draftmigrate]', async b => {
    b.disabled = true;
    try {
      const r = await api('POST', '/api/drafts/migrate');
      await reloadDrafts(`移入作品 ${r.moved} 张${r.log ? `，出图记录 ${r.log} 条` : ''}`);
    } catch (e) { toast(e.message); b.disabled = false; }
  });
}

// 一件作品的详情：大图、提示词、模型、参考图、收到哪去了；作品页打开的还有同一批的小图、上一件下一件（← →）
// 详情里的大图就地放大，不再另开一层窗口：点一下放大那一处，再点还原；滚轮、两指缩放，按住拖动
function infoZoom(box) {
  const img = box.querySelector('img'), at = new Map();
  let s = 1, x = 0, y = 0, moved = false, pinched = false;
  const spot = e => { const r = box.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const draw = () => {
    const W = box.clientWidth, H = box.clientHeight, k = Math.min(W / (img.naturalWidth || 1), H / (img.naturalHeight || 1)), w = img.naturalWidth * k * s, h = img.naturalHeight * k * s;
    // 比框小就居中，比框大不让拖出边
    const hold = (v, size, full) => size <= full ? (full - full * s) / 2 : Math.min((size - full * s) / 2, Math.max(full - (size + full * s) / 2, v));
    x = hold(x, w, W); y = hold(y, h, H);
    img.style.transform = s === 1 ? '' : `translate(${x}px, ${y}px) scale(${s})`;
    box.classList.toggle('zoomed', s > 1); box.classList.toggle('swipe-skip', s > 1);
  };
  const to = (n, [cx, cy]) => { n = Math.min(12, Math.max(1, n)); if (n < 1.02) n = 1; x = cx - (cx - x) * n / s; y = cy - (cy - y) * n / s; s = n; draw(); };
  box.reset = () => { if (s === 1) return false; to(1, [0, 0]); return true; };
  box.addEventListener('wheel', e => { e.preventDefault(); box.classList.add('drag'); to(s * 1.0015 ** -e.deltaY, spot(e)); }, { passive: false });
  box.addEventListener('pointerdown', e => { if (e.button) return; if (!at.size) moved = pinched = false; at.set(e.pointerId, spot(e)); if (s > 1 || at.size > 1) box.setPointerCapture(e.pointerId); });
  box.addEventListener('pointermove', e => {
    const was = at.get(e.pointerId); if (!was) return;
    const now = spot(e), other = [...at].find(([id]) => id !== e.pointerId)?.[1];
    if (!moved && !other && Math.hypot(now[0] - was[0], now[1] - was[1]) < 5) return;
    moved = true; at.set(e.pointerId, now); box.classList.add('drag');
    if (other) { pinched = true; const d = p => Math.hypot(p[0] - other[0], p[1] - other[1]) || 1; to(s * d(now) / d(was), [(now[0] + other[0]) / 2, (now[1] + other[1]) / 2]); }
    else if (s > 1) { x += now[0] - was[0]; y += now[1] - was[1]; draw(); }
  });
  for (const t of ['pointerup', 'pointercancel']) box.addEventListener(t, e => { at.delete(e.pointerId); if (!at.size) box.classList.remove('drag'); });
  box.addEventListener('click', e => {
    if (moved || pinched) return;
    box.classList.remove('drag');
    const k = Math.min(box.clientWidth / img.naturalWidth, box.clientHeight / img.naturalHeight); // 放大到原尺寸，至少两倍
    if (!box.reset()) to(Math.max(2, 1 / k), spot(e));
  });
}
// 数据文件夹外面的参考图读不出来（挪走了、删了）：小图换成一行名字
function refGone(fig) {
  const box = fig.closest('.refs'), s = Object.assign(document.createElement('span'), { title: fig.title, textContent: `${fig.querySelector('figcaption').textContent}（文件已不在）` });
  let names = box.parentElement.querySelector('[data-refnames]');
  if (!names) { names = Object.assign(document.createElement('p'), { className: 'muted small' }); names.dataset.refnames = ''; box.after(names); }
  names.append(names.childNodes.length ? '、' : '', s);
  fig.remove();
  if (!box.children.length) box.remove();
}
let infoLeave = null; // 换一件或关掉时停掉视频、3D 预览
function draftInfo(file) {
  const { g, it } = draftItemOf(file);
  if (!it) return;
  infoLeave?.(); infoLeave = null;
  const video = it.type === 'video', solid = it.type === '3d';
  const prev = solid && canView3d(it.file) ? c3Prev(g.items, it) : null; // compare3d.js
  const here = draftsHere(); // 在角色页打开的：主按钮是「存进…」
  const list = location.hash === '#/drafts' ? worksScope() : [], batch = list.find(b => b.items.includes(it))?.items || [it], flat = list.flatMap(b => b.items), at = flat.indexOf(it), bad = it.discarded, pics = batch.filter(x => x.type === 'image');
  // 这一批里弃用的（不在眼前的列表里）
  const dropped = bad || !it.prompt || !list.length ? [] : g.items.filter(x => x.discarded && x.prompt === it.prompt && x.type === it.type && dayKey(x.at) === dayKey(it.at));
  // 参考图显示小图；别处的（调用方项目里的）也显示，文件已经不在了的改成只写名字（refGone），完整路径在悬停里
  const refs = it.refs.map((r, i) => r.rel || r.src ? `<figure ${r.src ? `data-outref="${i}" title="${esc(r.path)}"` : ''}><img src="${r.rel ? thumbUrl(r.rel) : thumbOf(r.src)}" data-zoom="${r.rel ? dataUrl(r.rel) : esc(r.src)}" alt=""><figcaption>图${i + 1} · ${esc(r.name)}</figcaption></figure>` : '').join('');
  const outside = it.refs.map((r, i) => r.rel || r.src ? '' : `<span title="${esc(r.path)}">图${i + 1} · ${esc(r.name)}${r.gone ? '（文件已不在）' : ''}</span>`).filter(Boolean).join('、');
  const row = (k, v) => v || v === 0 ? `<div class="set-row"><span class="muted">${k}</span><span>${v}</span></div>` : '';
  // 胶片条：能翻到的这些，眼前的居中；同一批的连在一起、有下划线
  const film = (flat.length > 1 ? flat.slice(Math.max(0, at - 30), at + 31) : batch), pic = itPic(it);
  const frame = x => `<button type="button" class="${x === it ? 'on' : ''} ${batch.length > 1 && batch.includes(x) ? 'same' : ''}" ${batch.includes(x) ? `data-same="${esc(x.file)}"` : `data-film="${esc(x.file)}"`} aria-label="${batch.includes(x) && batch.length > 1 ? `同一批的第 ${batch.indexOf(x) + 1} 个` : esc(`${x.type === '3d' ? modelName(x) : kindWord(x.type)}，${draftTime(x.at)}`)}" ${x === it ? 'aria-current="true"' : ''}>${itPic(x) ? `<img src="${thumbUrl(itPic(x))}" ${LAZY} alt="">` : cineIcon(x.type)}</button>`;
  modal.innerHTML = `<div class="dlg draft-info">${pic ? `<img class="info-glow" src="${thumbUrl(pic)}" alt="">` : ''}<div class="dlg-head">${solid ? `<b title="${esc(modelName(it))}">${esc(modelName(it))}<small class="muted">${esc(g.name)} · ${esc(draftTime(it.at))}</small></b>` : `<b>${esc(g.name)} · ${esc(draftTime(it.at))}</b>`}${flat.length > 1 ? `<button type="button" class="btn info-step" data-step="-1" title="上一件（←）" aria-label="上一件" ${at > 0 ? '' : 'disabled'}>‹</button><button type="button" class="btn" data-step="1" title="下一件（→）" aria-label="下一件" ${at < flat.length - 1 ? '' : 'disabled'}>›</button>` : ''}<button type="button" class="btn" data-close>关闭</button></div>
    <div class="info-body"><div class="info-main">
    ${solid ? view3dHtml(it) : video ? `<video class="draft-big" src="${dataUrl(it.file)}" controls autoplay loop playsinline></video>` : `<div class="info-stage"><img class="draft-big" src="${dataUrl(it.file)}" title="点一下放大，再点一下还原；滚轮缩放，按住拖动" alt="" draggable="false"></div>`}
    ${film.length > 1 ? `<div class="info-film swipe-skip"><div class="info-strip" role="group" aria-label="胶片条">${film.map(frame).join('')}</div>${pics.length > 1 ? `<button type="button" class="btn" data-batchcmp title="并排显示，几张图同步放大">对比${pics.length > SBS_MAX ? `前 ${SBS_MAX} 张` : '这一批'}</button>` : ''}</div>` : ''}
    </div><div class="info-side"><div class="info-text">
    ${bad ? `<div class="set-row"><span class="state-chip" data-state="bad">已弃用</span><span>${esc(discardText(bad))}</span></div>` : ''}${dropped.length ? `<p class="small muted">这一批另有 ${dropped.length} 张已弃用：${esc([...new Set(dropped.map(x => x.discarded.reason || '未填写原因'))].join('、'))}</p>` : ''}
    ${row('平台', it.site ? esc(it.site.name) : '')}${row('模型', esc(modelLabel(it.jimengModel ? { jimengModel: it.jimengModel } : it.model, 'long')))}${row('比例', esc(it.ratio))}${video || solid ? '' : '<div class="set-row" data-infosize hidden><span class="muted">尺寸</span><span></span></div>'}${row('配方', (q => q ? esc([(r => r ? recipeName(r) : q.id)(byId(LIB.recipes || [], q.id)), q.version].filter(Boolean).join(' · ')) + (q.same ? ' <span class="muted small" title="出图时没有记录配方，按提示词完全相同认出">按提示词识别</span>' : '') : '')(draftRecipe(it)))}${row('来源', esc(it.from || g.id))}${row('角色', esc(draftWho(it)))}${row('用时', it.seconds != null ? `${it.seconds} 秒` : '')}${row('花费', it.cost ? esc(spendAmount(it.cost.amount, it.cost.currency)) + (it.redo?.count > 1 ? ` <span class="muted small">（${it.redo.count} 张合计）</span>` : '') : '')}${row('seed', it.seed != null ? esc(it.seed) : '')}
    ${solid ? row('贴图', esc(TEX_3D[it.texture] || '')) + row('面数', it.faces ? esc(facesText(it.faces)) : '') + row('大小', esc(sizeText(it.size))) + (it.rig ? row('骨骼', esc(rigText(it.rig))) + row('原模型', it.rig.from ? esc(it.rig.from.name) : '') : '') : ''}
    ${row('文件', `<span class="small" title="数据文件夹里的位置">${esc(it.file)}</span>`)}
    ${it.savedTo.length ? row('已收入', it.savedTo.map(s => esc(s)).join('<br>')) : ''}
    ${it.prompt ? `<div class="label">提示词 <button type="button" class="btn" data-copy="${esc(it.prompt)}">复制</button></div><pre class="draft-prompt">${esc(it.prompt)}</pre>` : ''}
    ${it.negative ? `<div class="label">负向</div><pre class="draft-prompt">${esc(it.negative)}</pre>` : ''}
    ${refs || outside ? `<div class="label">参考图</div>${refs ? `<div class="refs">${refs}</div>` : ''}${outside ? `<p class="muted small" data-refnames>${outside}</p>` : ''}` : ''}
    </div>
    <div class="acts"><button type="button" class="btn danger" data-del title="挪进这个来源的 _deleted 文件夹，能撤销">删除</button>${bad || video || solid ? '' : `<button type="button" class="btn" data-infofav></button>`}<button type="button" class="btn ${bad ? 'primary' : ''}" data-toggle title="${bad ? '恢复到作品中' : '不再列出，文件保留，可在「已弃用」中恢复（X）'}">${cineIcon(bad ? 'redo' : 'hide', 18)}<span>${bad ? '恢复' : '弃用'}</span></button>${!bad && canRedo(it) ? '<button type="button" class="btn" data-redo title="把提示词、参考图和设置填入「创作」页，修改后再生成">' + cineIcon('redo', 18) + '<span>重新编辑</span></button>' : ''}${!bad && video ? '<button type="button" class="btn" data-lastframe title="截取最后一帧，作为新视频的首帧">从最后一帧续作</button>' : ''}${bad ? '' : solid ? `${prev ? `<button type="button" class="btn" data-prevcmp title="和「${esc(modelName(prev))}」并排对比">和上一版对比</button>` : ''}${open3dBtn(it.openId)}<button type="button" class="btn" data-reveal="${esc(it.file)}">在文件夹中显示</button>${it.rig || !/\.glb$/i.test(it.file) ? '' : '<button type="button" class="btn" data-rig title="生成带骨架的新模型，先报价，确认后计费">绑定骨骼…</button>'}<button type="button" class="btn" data-dl3d>下载</button><button type="button" class="btn primary" data-modelchar="${esc(it.file)}" title="把定稿复制到角色文件夹">存进角色…</button>` : video ? '' : here ? `<button type="button" class="btn" data-keep>收入配方</button><button type="button" class="btn primary" data-tochar>存进…</button>` : '<button type="button" class="btn primary" data-keep>收入配方</button>'}</div></div></div></div>`;
  modal.querySelector('[data-toggle]').onclick = () => {
    const next = bad ? null : batch[batch.indexOf(it) + 1] || batch[batch.indexOf(it) - 1] || flat[at + 1] || flat[at - 1]; // 弃用后接着看：先这一批里的，再下一件
    if (!next) modal.close();
    discardDrafts([file], !bad).then(() => { if (next && modal.open && modal.querySelector('.draft-info')) draftInfo(next.file); });
  };
  const fav = modal.querySelector('[data-infofav]');
  if (fav) {
    const paint = () => { const on = FAV.has(file); fav.innerHTML = `${cineIcon('heart', 18)}<span>${on ? '已收藏' : '收藏'}</span>`; fav.classList.toggle('on', on); fav.title = on ? '已收藏，点击取消（F）' : `${FAV_TIP}（F）`; fav.setAttribute('aria-pressed', on); };
    paint();
    fav.onclick = async () => { await setFav(file, !FAV.has(file)); paint(); };
    fileInfo(dataUrl(file)).then(d => { const e = modal.querySelector('[data-infosize]'); if (d?.w && e && fav.isConnected) { e.hidden = false; e.lastElementChild.textContent = `${d.w} × ${d.h} · ${sizeLabel(d.bytes)}`; } }); // images.js
  }
  modal.querySelectorAll('[data-outref] img').forEach(x => x.addEventListener('error', () => refGone(x.closest('figure')), { once: true }));
  const cmp = modal.querySelector('[data-batchcmp]'); if (cmp) cmp.onclick = () => { infoLeave?.(); infoLeave = null; sbsWorks(pics.map(x => x.file)); }; // side-by-side.js
  modal.querySelectorAll('[data-same]').forEach(b => b.onclick = () => draftInfo(b.dataset.same));
  modal.querySelectorAll('[data-film]').forEach(b => b.onclick = () => draftInfo(b.dataset.film));
  const strip = modal.querySelector('.info-strip'), nowAt = strip?.querySelector('.on');
  cineSwipe(modal.querySelector('.info-main'), d => modal.querySelector(`[data-step="${d}"]:not(:disabled)`)?.click());
  modal.querySelectorAll('[data-step]').forEach(b => b.onclick = () => draftInfo(flat[at + Number(b.dataset.step)].file));
  if (here && !video && !solid && !bad) modal.querySelector('[data-tochar]').onclick = () => saveDraftToChar(file, here);
  modal.querySelector('[data-close]').onclick = () => modal.close();
  const stage = modal.querySelector('.info-stage');
  if (stage) { infoZoom(stage); modal.oncancel = e => { if (stage.isConnected && stage.reset()) e.preventDefault(); }; } // Esc：放大着就先还原
  if (solid) infoLeave = () => hide3d(it);
  else if (video) infoLeave = () => modal.querySelector('video')?.remove(); // 关掉就停，不在后台接着响
  modal.addEventListener('close', () => { modal.oncancel = null; infoLeave?.(); infoLeave = null; }, { once: true });
  modal.querySelector('[data-redo]')?.addEventListener('click', () => createReuse(it)); // create.js
  modal.querySelector('[data-lastframe]')?.addEventListener('click', e => createFromLastFrame(it.file, e.currentTarget));
  if (bad) { /* 弃用的先恢复，才能收入配方、下载 */ }
  else if (solid) {
    modal.querySelector('[data-prevcmp]')?.addEventListener('click', () => { infoLeave?.(); infoLeave = null; sbs3d([it.file, prev.file]); }); // compare3d.js
    modal.querySelector('[data-rig]')?.addEventListener('click', () => rigStart(it)); // model3d.js
    modal.querySelector('[data-modelchar]').onclick = () => saveModelToChar(file, here);
    modal.querySelector('[data-dl3d]').onclick = () => Object.assign(document.createElement('a'), { href: dataUrl(it.file), download: it.file.split('/').pop() }).click();
  }
  else if (!video) modal.querySelector('[data-keep]').onclick = () => keepDraft(file);
  modal.querySelector('[data-del]').onclick = () => { modal.close(); deleteDraft(file); };
  modal.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy));
  if (!modal.open) modal.showModal();
  if (nowAt) strip.scrollLeft = nowAt.offsetLeft - strip.clientWidth / 2 + nowAt.offsetWidth / 2;
  if (solid) show3d(modal.querySelector('[data-view3d]'), it); // model3d.js
}

// 收进配方：挑配方和版本，复制一份记进那一版的出图记录（复用 POST /api/recipes/:id/runs/from-drafts）
async function keepDraft(file) { // 也能给几张
  const files = [file].flat();
  if (!files.length) return;

  const rs = (LIB.recipes || []).filter(r => r.kind !== 'convert' && (r.versions || []).length);
  if (!rs.length) return toast('暂无配方：先建一个配方再收');
  // 按配方出的草稿（出图命令 --recipe）：先选好那个配方的那一版；别的选上次用的
  const first = draftItemOf(files[0]).it, made = first && draftRecipe(first), mine = made && rs.find(r => r.id === made.id);
  const last = mine ? mine.id : keepDraft.last && rs.find(r => r.id === keepDraft.last) ? keepDraft.last : rs[0].id;
  const verOpts = r => (r.versions || []).slice().reverse().map(v => `<option value="${esc(v.id)}" ${mine?.id === r.id && v.id === made.version ? 'selected' : ''}>${esc(v.id)}</option>`).join('');
  const fd = await askForm('收入配方', `<label>配方 <select name="recipe">${rs.map(r => `<option value="${esc(r.id)}" ${r.id === last ? 'selected' : ''}>${esc(recipeName(r))}</option>`).join('')}</select></label>
    <label>版本 <select name="version">${verOpts(byId(rs, last))}</select></label>
    <p class="muted small">${files.length > 1 ? `将 ${files.length} 张图片` : ''}复制一份进配方的出图记录，作品保留。</p>`, form => {
    form.recipe.onchange = () => { form.version.innerHTML = verOpts(byId(rs, form.recipe.value)); };
  }, '收入');
  if (!fd) return;
  const rid = fd.get('recipe'), vid = fd.get('version');
  keepDraft.last = rid;
  try {
    const rs = await api('POST', `/api/recipes/${encodeURIComponent(rid)}/runs/from-drafts`, { files, version: vid }), [r] = rs, dup = rs.filter(x => x.duplicate).length;
    await load();
    await reloadDrafts(files.length > 1 ? `已收入 ${recipeName(byId(LIB.recipes, rid))} 的 ${vid}：${files.length - dup} 张${dup ? `，另有 ${dup} 张已在出图记录中` : ''}` : r.duplicate ? `这张图已在出图记录中（${r.run.id}），未重复记录` : `已收入 ${recipeName(byId(LIB.recipes, rid))} 的 ${vid}（${r.id}）`);
  } catch (e) { toast(e.message); }
}

async function deleteDraft(file) {
  try {
    const r = await api('POST', '/api/drafts/delete', { files: [file] });
    await reloadDrafts();
    toastUndo('已删除作品', r.undo); // 撤销后 render() 会重画这一页
  } catch (e) { toast(e.message); }
}

// 作品详情的按键：← → 上一件下一件，F 收藏，X 弃用（大图里的挑图也是 X = 不要）
document.addEventListener('keydown', e => {
  const sel = { ArrowLeft: '[data-step="-1"]', ArrowRight: '[data-step="1"]', f: '[data-infofav]', x: '[data-toggle]' }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!sel || e.repeat && e.key.length === 1 || e.ctrlKey || e.metaKey || e.altKey || !modal.open || viewerLayer.open || formLayerOpen() || e.target.closest?.('input,textarea,select,video,model-viewer,vrm-view')) return;
  modal.querySelector(`.draft-info ${sel}:not(:disabled)`)?.click();
});
// 横图裁成方格会切掉两边：作品页里占两格宽
document.addEventListener('load', e => {
  const i = e.target;
  if (i.tagName === 'IMG' && i.closest?.('.works-img') && i.naturalWidth > i.naturalHeight * 1.35) { i.classList.add('wide'); i.closest('.works-cell').classList.add('wide'); }
}, true);
