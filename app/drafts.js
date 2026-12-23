// ArtLoom 前端 ·「草稿」页（#/drafts）：出图命令（tools/draw.mjs）出的图，按来源分组、按时间倒序；
// 看大图、看那一单的提示词和参考图、删掉、收进配方；来源能改显示名、合并、拆开。后台见 app/drafts.mjs、routes.mjs 的 /api/drafts。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const DRAFT_PAGE = 24; // 每组先显示几张
const draftUi = { shown: {}, data: null };
const draftTime = at => { const d = new Date(at); return isNaN(d) ? '' : `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const draftModel = it => modelLabel(it.jimengModel ? { jimengModel: it.jimengModel } : it.model); // model-ref.js

async function pageDrafts() {
  setNav('drafts');
  if (!draftUi.data) view.innerHTML = '<h1>草稿</h1><p class="muted">加载中…</p>';
  try { draftUi.data = await api('GET', '/api/drafts'); } catch (e) { view.innerHTML = `<h1>草稿</h1><div class="empty">读不到草稿：${esc(e.message)}</div>`; return; }
  if (location.hash !== '#/drafts') return; // 等的时候切走了
  paintDrafts();
}

function paintDrafts() {
  const { groups = [], oldQuick = 0 } = draftUi.data || {};
  const total = groups.reduce((n, g) => n + g.count, 0);
  const fig = (g, it) => {
    const src = dataUrl(it.file), cap = `${g.name} · ${draftTime(it.at)}${it.model ? ' · ' + draftModel(it) : ''} · ${it.file.split('/').pop()}${it.prompt ? ' · ' + it.prompt.replace(/\s+/g, ' ').slice(0, 60) : ''}`;
    return `<figure data-draft="${esc(it.file)}">
      <img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-caption="${esc(cap)}" alt="">
      <figcaption><span title="${esc(it.prompt)}">${esc(draftTime(it.at))}${it.model ? ' · ' + esc(draftModel(it)) : ''}</span>
        ${it.savedTo.length ? `<span class="state-chip" data-state="on" title="${esc(it.savedTo.join('\n'))}">已收进</span>` : ''}
        <div class="acts"><button type="button" class="btn" data-draftkeep="${esc(it.file)}" title="复制一份记进某个配方这一版的出图记录（草稿留着）">收进配方</button>${cardMenuBtn()}
          ${menuActs(`<button type="button" data-draftinfo="${esc(it.file)}">提示词和参数…</button>
          <button type="button" data-danger data-draftdel="${esc(it.file)}" title="挪进这个来源的 _deleted 文件夹，能撤销">删除</button>`)}</div></figcaption></figure>`;
  };
  const groupHtml = g => {
    const n = Math.max(draftUi.shown[g.id] || 0, DRAFT_PAGE), more = g.count - n;
    return `<section class="draft-group"><div class="look-title"><b title="${esc(g.folders.map(f => 'drafts/' + f).join('\n'))}">${esc(g.name)}</b>
      <span class="muted small">${g.count} 张 · 最近 ${esc(draftTime(g.latest))}${g.folders.length > 1 ? ` · 并了 ${g.folders.length} 个来源` : ''}</span>
      <span class="acts"><button type="button" class="btn" data-draftname="${esc(g.id)}" title="给这个来源起个显示名（文件夹名不变）">改名</button>
        ${groups.length > 1 ? `<button type="button" class="btn" data-draftmerge="${esc(g.id)}" title="把这一组并进另一个来源，一起看">合并到…</button>` : ''}
        ${g.folders.length > 1 ? `<button type="button" class="btn" data-draftsplit="${esc(g.id)}" title="并进来的来源各自回到自己一组">拆开</button>` : ''}</span></div>
      <div class="refs">${g.items.slice(0, n).map(it => fig(g, it)).join('')}</div>
      ${more > 0 ? `<p class="center"><button type="button" class="btn" data-draftmore="${esc(g.id)}">再显示 ${Math.min(DRAFT_PAGE, more)} 张（还有 ${more} 张）</button></p>` : ''}</section>`;
  };
  view.innerHTML = `<div class="panel-head"><h1>草稿</h1><span class="muted small">${total ? `${groups.length} 个来源 · ${total} 张` : ''}</span></div>
    <p class="muted" title="图在数据文件夹的 drafts/<来源>/，不进 git；收进配方或存进角色时才复制一份进会进 git 的地方">出图命令出的图，按来源分组；满意的收进配方。</p>
    ${oldQuick ? `<div class="set-row draft-old"><span>以前存在 tmp/quick 的图 · <b>${oldQuick} 张</b></span>
      <button type="button" class="btn primary" data-draftmigrate title="按出图记录的来源搬进草稿：先复制、确认复制好了再删 tmp/quick 里的原图；可以反复点">搬进草稿</button></div>` : ''}
    ${total ? groups.map(groupHtml).join('') : '<div class="empty">还没有草稿。别的项目用出图命令（tools/draw.mjs）出的图会在这里。</div>'}`;
  bindDrafts();
}

const draftItemOf = file => { for (const g of draftUi.data?.groups || []) { const it = g.items.find(x => x.file === file); if (it) return { g, it }; } return {}; };
async function reloadDrafts(msg) { if (msg) toast(msg); await pageDrafts(); }

function bindDrafts() {
  const on = (sel, fn) => view.querySelectorAll(sel).forEach(b => b.onclick = () => fn(b));
  on('[data-draftmore]', b => { const id = b.dataset.draftmore; draftUi.shown[id] = Math.max(draftUi.shown[id] || 0, DRAFT_PAGE) + DRAFT_PAGE; paintDrafts(); });
  on('[data-draftinfo]', b => draftInfo(b.dataset.draftinfo));
  on('[data-draftkeep]', b => keepDraft(b.dataset.draftkeep));
  on('[data-draftdel]', b => deleteDraft(b.dataset.draftdel));
  on('[data-draftname]', async b => {
    const g = (draftUi.data.groups || []).find(x => x.id === b.dataset.draftname);
    const fd = await askForm('来源显示名', `<label>显示名 <input name="name" value="${esc(g.name === g.id ? '' : g.name)}" placeholder="${esc(g.id)}" maxlength="60"></label>
      <p class="muted small">文件夹 drafts/${esc(g.id)} 不变，出图命令照旧用 --from ${esc(g.id)}。留空就用文件夹名。</p>`);
    if (!fd) return;
    try { await api('POST', '/api/drafts/source', { folder: g.id, name: fd.get('name') }); await reloadDrafts('改好了'); } catch (e) { toast(e.message); }
  });
  on('[data-draftmerge]', async b => {
    const groups = draftUi.data.groups || [], g = groups.find(x => x.id === b.dataset.draftmerge);
    const fd = await askForm(`把「${g.name}」并进…`, `<label>并进 <select name="into">${groups.filter(x => x.id !== g.id).map(x => `<option value="${esc(x.id)}">${esc(x.name)}（${x.count} 张）</option>`).join('')}</select></label>
      <p class="muted small">只是放一起看，图不挪；之后能「拆开」。</p>`, null, '合并');
    if (!fd) return;
    try { await api('POST', '/api/drafts/source', { folder: g.id, into: fd.get('into') }); await reloadDrafts('并好了'); } catch (e) { toast(e.message); }
  });
  on('[data-draftsplit]', async b => {
    try { await api('POST', '/api/drafts/split', { group: b.dataset.draftsplit }); await reloadDrafts('拆开了'); } catch (e) { toast(e.message); }
  });
  on('[data-draftmigrate]', async b => {
    b.disabled = true;
    try {
      const r = await api('POST', '/api/drafts/migrate');
      await reloadDrafts(`搬进草稿 ${r.moved} 张${r.log ? `，出图记录 ${r.log} 条` : ''}`);
    } catch (e) { toast(e.message); b.disabled = false; }
  });
}

// 那一单的详情：提示词、模型、比例、参考图、收到哪去了
function draftInfo(file) {
  const { g, it } = draftItemOf(file);
  if (!it) return;
  // 数据文件夹里的参考图显示小图；别处的（调用方项目里的）只写名字，完整路径在悬停里
  const refs = it.refs.map((r, i) => r.rel ? `<figure><img src="${thumbUrl(r.rel)}" data-zoom="${dataUrl(r.rel)}" alt=""><figcaption>图${i + 1} · ${esc(r.name)}</figcaption></figure>` : '').join('');
  const outside = it.refs.map((r, i) => r.rel ? '' : `<span title="${esc(r.path)}">图${i + 1} · ${esc(r.name)}</span>`).filter(Boolean).join('、');
  const row = (k, v) => v || v === 0 ? `<div class="set-row"><span class="muted">${k}</span><span>${v}</span></div>` : '';
  modal.innerHTML = `<div class="dlg draft-info"><div class="dlg-head"><b>${esc(g.name)} · ${esc(draftTime(it.at))}</b><button type="button" class="btn" data-close>关闭</button></div>
    <img class="draft-big" src="${dataUrl(it.file)}" data-zoom="${dataUrl(it.file)}" data-caption="${esc(it.file)}" title="点开放大" alt="">
    ${row('模型', esc(modelLabel(it.jimengModel ? { jimengModel: it.jimengModel } : it.model, 'long')))}${row('比例', esc(it.ratio))}${row('来源', esc(it.from || g.id))}${row('用时', it.seconds != null ? `${it.seconds} 秒` : '')}${row('seed', it.seed != null ? esc(it.seed) : '')}
    ${row('文件', `<span class="small" title="数据文件夹里的位置">${esc(it.file)}</span>`)}
    ${it.savedTo.length ? row('收进了', it.savedTo.map(s => esc(s)).join('<br>')) : ''}
    ${it.prompt ? `<div class="label">提示词 <button type="button" class="btn" data-copy="${esc(it.prompt)}">复制</button></div><pre class="draft-prompt">${esc(it.prompt)}</pre>` : ''}
    ${it.negative ? `<div class="label">负向</div><pre class="draft-prompt">${esc(it.negative)}</pre>` : ''}
    ${refs || outside ? `<div class="label">参考图</div>${refs ? `<div class="refs">${refs}</div>` : ''}${outside ? `<p class="muted small">${outside}</p>` : ''}` : ''}
    <div class="acts"><button type="button" class="btn danger" data-del>删除</button><button type="button" class="btn primary" data-keep>收进配方</button></div></div>`;
  modal.querySelector('[data-close]').onclick = () => modal.close();
  modal.querySelector('[data-keep]').onclick = () => keepDraft(file);
  modal.querySelector('[data-del]').onclick = () => { modal.close(); deleteDraft(file); };
  modal.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy));
  if (!modal.open) modal.showModal();
}

// 收进配方：挑配方和版本，复制一份记进那一版的出图记录（复用 POST /api/recipes/:id/runs/from-drafts）
async function keepDraft(file) {
  const rs = (LIB.recipes || []).filter(r => r.kind !== 'convert' && (r.versions || []).length);
  if (!rs.length) return toast('还没有配方：先建一个配方再收');
  const last = keepDraft.last && rs.find(r => r.id === keepDraft.last) ? keepDraft.last : rs[0].id;
  const verOpts = r => (r.versions || []).slice().reverse().map(v => `<option value="${esc(v.id)}">${esc(v.id)}</option>`).join('');
  const fd = await askForm('收进配方', `<label>配方 <select name="recipe">${rs.map(r => `<option value="${esc(r.id)}" ${r.id === last ? 'selected' : ''}>${esc(recipeName(r))}</option>`).join('')}</select></label>
    <label>版本 <select name="version">${verOpts(byId(rs, last))}</select></label>
    <p class="muted small">复制一份进配方的出图记录，草稿留着。</p>`, form => {
    form.recipe.onchange = () => { form.version.innerHTML = verOpts(byId(rs, form.recipe.value)); };
  }, '收进');
  if (!fd) return;
  const rid = fd.get('recipe'), vid = fd.get('version');
  keepDraft.last = rid;
  try {
    const [r] = await api('POST', `/api/recipes/${encodeURIComponent(rid)}/runs/from-drafts`, { files: [file], version: vid });
    await load();
    await reloadDrafts(r.duplicate ? `这张图已经在出图记录里了（${r.run.id}），没再记` : `收进了 ${recipeName(byId(LIB.recipes, rid))} 的 ${vid}（${r.id}）`);
  } catch (e) { toast(e.message); }
}

async function deleteDraft(file) {
  try {
    const r = await api('POST', '/api/drafts/delete', { files: [file] });
    await pageDrafts();
    toastUndo('删掉了一张草稿', r.undo); // 撤销后 render() 会重画这一页
  } catch (e) { toast(e.message); }
}
