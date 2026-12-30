// ArtLoom 前端 ·「作品」页（#/drafts）：出图命令（tools/draw.mjs）出的图，按来源分组、按时间倒序；
// 看大图、看那一单的提示词和参考图、删掉、收进配方；来源能改显示名、合并、拆开。角色页的「草稿」那块（画这个角色的，挑了存进角色）也在这里。后台见 app/drafts.mjs、routes.mjs 的 /api/drafts。
// 导入图片和视频、待在网站完成的任务、筛选在 draft-tasks.js。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const DRAFT_PAGE = 24; // 每组先显示几张
const draftUi = { shown: {}, data: null, select: false, picked: new Set(), noWho: false, type: '', place: '' }; // type、place：只看图片 / 视频 / 3D 模型、只看哪个平台； select：多选中；picked：选了哪些草稿；noWho：多选时只列没指定角色的
const draftTime = at => { const d = new Date(at); return isNaN(d) ? '' : `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const draftModel = it => modelLabel(it.jimengModel ? { jimengModel: it.jimengModel } : it.model); // model-ref.js

async function pageDrafts() {
  setNav('drafts');
  if (!draftUi.data) view.innerHTML = `${workTabs('all')}<h1>作品</h1><p class="muted">加载中…</p>`;
  try { draftUi.data = await api('GET', '/api/drafts'); } catch (e) { view.innerHTML = `<h1>作品</h1><div class="empty">无法读取作品：${esc(e.message)}</div>`; return; }
  if (location.hash !== '#/drafts') return; // 等的时候切走了
  paintDrafts();
}

const draftWho = it => it.characters.map(id => byId(LIB.characters, id)?.name || id).join('、');
// 一张草稿的格子。cid：在哪个角色的页面上（主按钮是「存进…」），不写就是作品页（主按钮是「收进配方」）
function draftFig(g, it, cid = '') {
  const src = dataUrl(it.file), who = cid ? '' : draftWho(it);
  const video = it.type === 'video', solid = it.type === '3d', place = it.site ? it.site.name : it.model ? draftModel(it) : '';
  const cap = `${g.name} · ${draftTime(it.at)}${place ? ' · ' + place : ''} · ${it.file.split('/').pop()}${it.prompt ? ' · ' + it.prompt.replace(/\s+/g, ' ').slice(0, 60) : ''}`;
  const keep = `data-draftkeep="${esc(it.file)}" title="复制一份写入某个配方这一版的出图记录（作品留着）"`;
  const pick = draftUi.select && !cid, on = pick && draftUi.picked.has(it.file); // 多选只在作品页
  return `<figure class="${pick ? 'pickable' : ''} ${on ? 'picked' : ''}" data-draft="${esc(it.file)}">
      ${solid ? tile3d(it, `data-draftinfo="${esc(it.file)}"`) : video ? `<button type="button" class="draft-video" data-draftinfo="${esc(it.file)}" title="播放" aria-label="播放视频"><video src="${src}#t=0.1" preload="metadata" muted playsinline tabindex="-1"></video><span class="play-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span></button>`
    : `<img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-caption="${esc(cap)}" alt="">`}
      ${pick ? `<span class="pickmark" aria-hidden="true">${on ? '✓' : ''}</span>` : ''}
      <figcaption><span title="${esc(it.prompt)}">${cid ? esc(g.name) + ' · ' : ''}${esc(draftTime(it.at))}${place ? ' · ' + esc(place) : ''}${who ? ' · ' + esc(who) : ''}</span>
        ${it.savedTo.length ? `<span class="state-chip" data-state="on" title="${esc(it.savedTo.join('\n'))}">已收入</span>` : ''}
        ${pick ? '' : `<div class="acts">${solid ? `<button type="button" class="btn" data-draftinfo="${esc(it.file)}">预览</button>` : video ? `<button type="button" class="btn" data-draftinfo="${esc(it.file)}">播放</button>` : cid ? `<button type="button" class="btn" data-draftchar="${esc(it.file)}" data-cid="${esc(cid)}" title="复制一份存成这个角色的参考图（作品留着）">存进…</button>` : `<button type="button" class="btn" ${keep}>收入配方</button>`}${cardMenuBtn()}
          ${menuActs(`<button type="button" data-draftinfo="${esc(it.file)}">提示词和参数…</button>
          ${it.imported ? `<button type="button" data-draftedit="${esc(it.file)}">修改导入信息…</button>` : ''}
          ${cid && !video && !solid ? `<button type="button" ${keep}>收入配方…</button>` : ''}
          ${video || solid ? '' : `<button type="button" data-to3d="${esc(it.file)}" title="带着这张图前往「创作」页">生成 3D 模型…</button>`}
          ${video || solid ? `<button type="button" data-reveal="${esc(it.file)}">在文件夹中显示</button>` : ''}
          <button type="button" data-draftwho="${esc(it.file)}" title="指定这张作品归属的角色">指定角色…</button>
          <button type="button" data-danger data-draftdel="${esc(it.file)}" title="挪进这个来源的 _deleted 文件夹，能撤销">删除</button>`)}</div>`}</figcaption></figure>`;
}
const draftMoreBtn = (id, more) => more > 0 ? `<p class="center"><button type="button" class="btn" data-draftmore="${esc(id)}">再显示 ${Math.min(DRAFT_PAGE, more)} 张（还有 ${more} 张）</button></p>` : '';

// 作品页要列的组：多选时可以只留没指定角色的
function draftGroups() {
  const all = draftUi.data?.groups || [];
  const noWho = draftUi.select && draftUi.noWho;
  if (!noWho && !draftUi.type && !draftUi.place) return all;
  return all.map(g => { const items = g.items.filter(it => draftMatch(it) && !(noWho && it.characters.length)); return { ...g, items, count: items.length, latest: items[0]?.at }; }).filter(g => g.count);
}
const draftCount = () => {
  const n = draftUi.picked.size;
  view.querySelector('[data-draftcount]').textContent = `已选 ${draftNum([...draftUi.picked].map(f => draftItemOf(f).it).filter(Boolean))}`;
  view.querySelector('[data-draftwhoall]').disabled = !n;
};
function paintDrafts() {
  const { oldQuick = 0 } = draftUi.data || {};
  const filterHtml = draftFilterHtml(); // 先算：选着的那种没有了会改回全部
  const sel = draftUi.select, groups = draftGroups();
  const total = groups.reduce((n, g) => n + g.count, 0), any = !!draftUi.data?.groups?.length;
  const groupHtml = g => {
    const n = Math.max(draftUi.shown[g.id] || 0, DRAFT_PAGE), more = g.count - n;
    return `<section class="draft-group"><div class="look-title"><b title="${esc(g.folders.map(f => 'drafts/' + f).join('\n'))}">${esc(g.name)}</b>
      <span class="muted small">${draftNum(g.items)} · 最近 ${esc(draftTime(g.latest))}${g.folders.length > 1 ? ` · 并了 ${g.folders.length} 个来源` : ''}</span>
      <span class="acts">${sel ? `<button type="button" class="btn" data-draftall="${esc(g.id)}">${g.items.every(it => draftUi.picked.has(it.file)) ? '全不选' : '全选'}</button>` : `<button type="button" class="btn" data-draftname="${esc(g.id)}" title="给这个来源起个显示名（文件夹名不变）">改名</button>
        ${groups.length > 1 ? `<button type="button" class="btn" data-draftmerge="${esc(g.id)}" title="把这一组并进另一个来源，一起看">合并到…</button>` : ''}
        ${g.folders.length > 1 ? `<button type="button" class="btn" data-draftsplit="${esc(g.id)}" title="合并的来源各自恢复为独立分组">拆开</button>` : ''}`}</span></div>
      <div class="refs">${g.items.slice(0, n).map(it => draftFig(g, it)).join('')}</div>
      ${draftMoreBtn(g.id, more)}</section>`;
  };
  view.innerHTML = `<div class="draft-page">${workTabs('all')}<div class="panel-head"><h1>作品</h1><span class="draft-head"><span class="muted small">${total ? `${groups.length} 个来源 · ${draftNum(groups.flatMap(g => g.items))}` : ''}</span><span class="muted small" data-importing role="status"></span>${sel ? '' : `${any ? '<button type="button" class="btn" data-draftsel="on" title="多选后批量指定角色">多选</button>' : ''}<button type="button" class="btn" data-tasknew title="用于只能在网站上完成的图片、视频或 3D 模型：保存提示词，完成后导入成品">新建网站任务…</button><button type="button" class="btn" data-draftimport title="导入图片、视频或 3D 模型，也可以拖入页面或粘贴图片">导入…</button>`}</span></div>
    ${sel ? `<div class="filter fav-bar draft-sel"><div class="frow"><label class="small muted check"><input type="checkbox" data-draftnowho ${draftUi.noWho ? 'checked' : ''}> 仅看未指定角色</label>
      <span class="fav-acts"><span class="small" data-draftcount></span><button type="button" class="btn primary" data-draftwhoall>指定角色…</button><button type="button" class="btn" data-draftsel="off">完成</button></span></div></div>` : ''}
    <p class="muted" title="图在数据文件夹的 drafts/<来源>/，不进 git；收入配方或存入角色时，复制一份到纳入 git 的位置">在 ArtLoom 和其他项目中生成的图、从各平台导入的图片、视频和 3D 模型存放在此。图片可收入配方或角色。</p>
    <div class="drop-hint">拖到此处导入作品；拖到某个任务上，则作为该任务的成品</div>
    ${sel ? '' : draftTasksHtml()}
    ${filterHtml}
    ${oldQuick ? `<div class="set-row draft-old"><span>以前存在 tmp/quick 的图 · <b>${oldQuick} 张</b></span>
      <button type="button" class="btn primary" data-draftmigrate title="按出图记录的来源移入作品：先复制、确认复制完成后删除 tmp/quick 里的原图；可重复执行">移入作品</button></div>` : ''}
    ${total ? groups.map(groupHtml).join('') : any ? `<div class="empty">${draftUi.type || draftUi.place ? '没有符合筛选条件的作品。' : '作品都指定过角色了。'}</div>` : '<div class="empty">暂无作品。在 Claude、Codex 里说「用 ArtLoom 画一张……」，生成的图会显示在此处；也可以导入图片、视频和 3D 模型。</div>'}</div>`;
  bindDrafts();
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
const charDraftsOf = cid => (draftUi.data?.groups || []).flatMap(g => g.items.filter(it => it.characters.includes(cid)).map(it => ({ g, it })))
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

function bindDrafts() {
  const on = (sel, fn) => view.querySelectorAll(sel).forEach(b => b.onclick = () => fn(b));
  if (draftUi.select && !draftsHere()) {
    // 多选时点图是勾选，不放大；只改这一格，不重画整页
    view.querySelectorAll('.refs').forEach(el => el.addEventListener('click', e => {
      const f = e.target.closest('[data-draft]');
      if (!f) return;
      e.preventDefault(); e.stopPropagation();
      const p = f.dataset.draft, yes = !draftUi.picked.has(p);
      if (yes) draftUi.picked.add(p); else draftUi.picked.delete(p);
      f.classList.toggle('picked', yes);
      f.querySelector('.pickmark').textContent = yes ? '✓' : '';
      const g = draftGroups().find(x => x.items.some(it => it.file === p));
      view.querySelector(`[data-draftall="${CSS.escape(g.id)}"]`).textContent = g.items.every(it => draftUi.picked.has(it.file)) ? '全不选' : '全选';
      draftCount();
    }, true));
    draftCount();
    view.querySelector('[data-draftnowho]').onchange = e => { draftUi.noWho = e.target.checked; draftUi.picked.clear(); paintDrafts(); };
  }
  on('[data-draftsel]', b => { draftUi.select = b.dataset.draftsel === 'on'; draftUi.picked.clear(); paintDrafts(); });
  // 全选一组：没显示出来的也选，所以一起展开，看得见选了哪些
  on('[data-draftall]', b => {
    const g = draftGroups().find(x => x.id === b.dataset.draftall), all = g.items.every(it => draftUi.picked.has(it.file));
    for (const it of g.items) if (all) draftUi.picked.delete(it.file); else draftUi.picked.add(it.file);
    if (!all) draftUi.shown[g.id] = g.count;
    paintDrafts();
  });
  on('[data-draftwhoall]', () => editDraftWho([...draftUi.picked]));
  on('[data-draftmore]', b => { const id = b.dataset.draftmore; draftUi.shown[id] = Math.max(draftUi.shown[id] || 0, DRAFT_PAGE) + DRAFT_PAGE; if (draftsHere()) paintCharDrafts(draftsHere()); else paintDrafts(); });
  if (!draftsHere()) bindDraftImport(); // draft-tasks.js
  on('[data-draftedit]', b => editImport(b.dataset.draftedit));
  on('[data-draftinfo]', b => draftInfo(b.dataset.draftinfo));
  on('[data-to3d]', b => to3d(b.dataset.to3d)); // model3d.js
  on('[data-draftkeep]', b => keepDraft(b.dataset.draftkeep));
  on('[data-draftchar]', b => saveDraftToChar(b.dataset.draftchar, b.dataset.cid));
  on('[data-draftwho]', b => editDraftWho([b.dataset.draftwho]));
  on('[data-draftdel]', b => deleteDraft(b.dataset.draftdel));
  on('[data-draftname]', async b => {
    const g = (draftUi.data.groups || []).find(x => x.id === b.dataset.draftname);
    const fd = await askForm('来源显示名', `<label>显示名 <input name="name" value="${esc(g.name === g.id ? '' : g.name)}" placeholder="${esc(g.id)}" maxlength="60"></label>
      <p class="muted small">文件夹 drafts/${esc(g.id)} 不变，出图命令照旧用 --from ${esc(g.id)}。留空就用文件夹名。</p>`);
    if (!fd) return;
    try { await api('POST', '/api/drafts/source', { folder: g.id, name: fd.get('name') }); await reloadDrafts('已修改'); } catch (e) { toast(e.message); }
  });
  on('[data-draftmerge]', async b => {
    const groups = draftUi.data.groups || [], g = groups.find(x => x.id === b.dataset.draftmerge);
    const fd = await askForm(`把「${g.name}」并进…`, `<label>并进 <select name="into">${groups.filter(x => x.id !== g.id).map(x => `<option value="${esc(x.id)}">${esc(x.name)}（${draftNum(x.items)}）</option>`).join('')}</select></label>
      <p class="muted small">只是放一起看，图不挪；之后能「拆开」。</p>`, null, '合并');
    if (!fd) return;
    try { await api('POST', '/api/drafts/source', { folder: g.id, into: fd.get('into') }); await reloadDrafts('已合并'); } catch (e) { toast(e.message); }
  });
  on('[data-draftsplit]', async b => {
    try { await api('POST', '/api/drafts/split', { group: b.dataset.draftsplit }); await reloadDrafts('已拆分'); } catch (e) { toast(e.message); }
  });
  on('[data-draftmigrate]', async b => {
    b.disabled = true;
    try {
      const r = await api('POST', '/api/drafts/migrate');
      await reloadDrafts(`移入作品 ${r.moved} 张${r.log ? `，出图记录 ${r.log} 条` : ''}`);
    } catch (e) { toast(e.message); b.disabled = false; }
  });
}

// 那一单的详情：提示词、模型、比例、参考图、收到哪去了
function draftInfo(file) {
  const { g, it } = draftItemOf(file);
  if (!it) return;
  const video = it.type === 'video', solid = it.type === '3d';
  const here = draftsHere(); // 在角色页打开的：主按钮是「存进…」
  // 数据文件夹里的参考图显示小图；别处的（调用方项目里的）只写名字，完整路径在悬停里
  const refs = it.refs.map((r, i) => r.rel ? `<figure><img src="${thumbUrl(r.rel)}" data-zoom="${dataUrl(r.rel)}" alt=""><figcaption>图${i + 1} · ${esc(r.name)}</figcaption></figure>` : '').join('');
  const outside = it.refs.map((r, i) => r.rel ? '' : `<span title="${esc(r.path)}">图${i + 1} · ${esc(r.name)}</span>`).filter(Boolean).join('、');
  const row = (k, v) => v || v === 0 ? `<div class="set-row"><span class="muted">${k}</span><span>${v}</span></div>` : '';
  modal.innerHTML = `<div class="dlg draft-info"><div class="dlg-head"><b>${esc(g.name)} · ${esc(draftTime(it.at))}</b><button type="button" class="btn" data-close>关闭</button></div>
    ${solid ? view3dHtml(it) : video ? `<video class="draft-big" src="${dataUrl(it.file)}" controls autoplay loop playsinline></video>` : `<img class="draft-big" src="${dataUrl(it.file)}" data-zoom="${dataUrl(it.file)}" data-caption="${esc(it.file)}" title="点开放大" alt="">`}
    ${row('平台', it.site ? esc(it.site.name) : '')}${row('模型', esc(modelLabel(it.jimengModel ? { jimengModel: it.jimengModel } : it.model, 'long')))}${row('比例', esc(it.ratio))}${row('配方', it.recipe ? esc(`${(r => r ? recipeName(r) : it.recipe.id)(byId(LIB.recipes || [], it.recipe.id))} · ${it.recipe.version}`) : '')}${row('来源', esc(it.from || g.id))}${row('角色', esc(draftWho(it)))}${row('用时', it.seconds != null ? `${it.seconds} 秒` : '')}${row('seed', it.seed != null ? esc(it.seed) : '')}
    ${solid ? row('贴图', esc(TEX_3D[it.texture] || '')) + row('面数', it.faces ? esc(facesText(it.faces)) : '') + row('大小', esc(sizeText(it.size))) : ''}
    ${row('文件', `<span class="small" title="数据文件夹里的位置">${esc(it.file)}</span>`)}
    ${it.savedTo.length ? row('已收入', it.savedTo.map(s => esc(s)).join('<br>')) : ''}
    ${it.prompt ? `<div class="label">提示词 <button type="button" class="btn" data-copy="${esc(it.prompt)}">复制</button></div><pre class="draft-prompt">${esc(it.prompt)}</pre>` : ''}
    ${it.negative ? `<div class="label">负向</div><pre class="draft-prompt">${esc(it.negative)}</pre>` : ''}
    ${refs || outside ? `<div class="label">参考图</div>${refs ? `<div class="refs">${refs}</div>` : ''}${outside ? `<p class="muted small">${outside}</p>` : ''}` : ''}
    <div class="acts"><button type="button" class="btn danger" data-del>删除</button>${solid ? `<button type="button" class="btn" data-reveal="${esc(it.file)}">在文件夹中显示</button><button type="button" class="btn primary" data-dl3d>下载</button>` : video ? '' : here ? `<button type="button" class="btn" data-keep>收入配方</button><button type="button" class="btn primary" data-tochar>存进…</button>` : '<button type="button" class="btn primary" data-keep>收入配方</button>'}</div></div>`;
  if (here && !video && !solid) modal.querySelector('[data-tochar]').onclick = () => saveDraftToChar(file, here);
  modal.querySelector('[data-close]').onclick = () => modal.close();
  if (solid) {
    modal.querySelector('[data-dl3d]').onclick = () => Object.assign(document.createElement('a'), { href: dataUrl(it.file), download: it.file.split('/').pop() }).click();
    modal.addEventListener('close', () => hide3d(it), { once: true });
  }
  else if (video) modal.addEventListener('close', () => modal.querySelector('video')?.remove(), { once: true }); // 关掉就停，不在后台接着响
  else modal.querySelector('[data-keep]').onclick = () => keepDraft(file);
  modal.querySelector('[data-del]').onclick = () => { modal.close(); deleteDraft(file); };
  modal.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy));
  if (!modal.open) modal.showModal();
  if (solid) show3d(modal.querySelector('[data-view3d]'), it); // model3d.js
}

// 收进配方：挑配方和版本，复制一份记进那一版的出图记录（复用 POST /api/recipes/:id/runs/from-drafts）
async function keepDraft(file) {
  const rs = (LIB.recipes || []).filter(r => r.kind !== 'convert' && (r.versions || []).length);
  if (!rs.length) return toast('暂无配方：先建一个配方再收');
  // 按配方出的草稿（出图命令 --recipe）：先选好那个配方的那一版；别的选上次用的
  const made = draftItemOf(file).it?.recipe, mine = made && rs.find(r => r.id === made.id);
  const last = mine ? mine.id : keepDraft.last && rs.find(r => r.id === keepDraft.last) ? keepDraft.last : rs[0].id;
  const verOpts = r => (r.versions || []).slice().reverse().map(v => `<option value="${esc(v.id)}" ${mine?.id === r.id && v.id === made.version ? 'selected' : ''}>${esc(v.id)}</option>`).join('');
  const fd = await askForm('收入配方', `<label>配方 <select name="recipe">${rs.map(r => `<option value="${esc(r.id)}" ${r.id === last ? 'selected' : ''}>${esc(recipeName(r))}</option>`).join('')}</select></label>
    <label>版本 <select name="version">${verOpts(byId(rs, last))}</select></label>
    <p class="muted small">复制一份进配方的出图记录，作品留着。</p>`, form => {
    form.recipe.onchange = () => { form.version.innerHTML = verOpts(byId(rs, form.recipe.value)); };
  }, '收入');
  if (!fd) return;
  const rid = fd.get('recipe'), vid = fd.get('version');
  keepDraft.last = rid;
  try {
    const [r] = await api('POST', `/api/recipes/${encodeURIComponent(rid)}/runs/from-drafts`, { files: [file], version: vid });
    await load();
    await reloadDrafts(r.duplicate ? `这张图已在出图记录中（${r.run.id}），未重复记录` : `已收入 ${recipeName(byId(LIB.recipes, rid))} 的 ${vid}（${r.id}）`);
  } catch (e) { toast(e.message); }
}

async function deleteDraft(file) {
  try {
    const r = await api('POST', '/api/drafts/delete', { files: [file] });
    await reloadDrafts();
    toastUndo('已删除作品', r.undo); // 撤销后 render() 会重画这一页
  } catch (e) { toast(e.message); }
}
