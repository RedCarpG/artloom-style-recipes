// ArtLoom 前端 · 角色页、风格页：参考图、造型、目录、概况、卡片上的交互（bindCard）
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

function refFigure(x, f, isNew) {
  const rel = `${x._dir}/${f.file}`;
  const name = f.file.split('/').pop();
  return `<figure class="${isNew ? 'is-new' : ''}"><img src="${thumbUrl(rel)}" ${LAZY} data-zoom="${dataUrl(rel)}" data-caption="${esc(f.note || name)}" alt="">
    <figcaption><div class="note">${isNew ? '<span class="tag new">新</span> ' : ''}${f.note ? esc(f.note) : `<span class="muted">${esc(name)}</span>`}</div>
      <div class="acts">
        ${isNew ? `<button class="btn" data-skipref="${esc(f.file)}" title="无需让 AI 分析，移除「新」标记">无需分析</button>` : ''}
        ${x.cover === f.file ? '<span class="tag ok" title="设为列表页封面">封面</span>' : ''}
        ${cardMenuBtn()}${menuActs(`<button data-refnote="${esc(f.file)}">写说明</button>
          ${x.cover === f.file ? '' : `<button data-setcover="${esc(f.file)}">设为封面</button>`}
          ${f.folder ? '' : `<button data-danger data-refdel="${esc(f.file)}">删除</button>`}`)}</div></figcaption></figure>`;
}

function refsPanel(kind, x) {
  const up = x.refs || [], fo = x._folderRefs || [];
  const fresh = new Set(newRefs(x).map(f => f.file));
  const fig = (f, folder) => refFigure(x, { ...f, folder }, fresh.has(f.file));
  const card = kind === 'characters' ? '角色卡里的特征和提示词' : '风格卡里的风格要点';
  return `<div class="panel" id="sec-refs"><div class="panel-head drop-head"><h2>参考图</h2><span class="acts">${kind === 'characters' ? '<button class="btn" id="tidynames" title="按规则统一文件夹名和文件名，确认清单后执行">整理文件名</button>' : ''}</span>${dropLabel({ id: 'refdrop', file: 'reffile', small: allRefs(x).length, text: '拖图到这里、点击选择文件，或 Ctrl+V 粘贴', title: kind === 'characters' ? '拖入下方某个造型可直接归类；拖到此处、选择文件或粘贴时，会逐张询问所属造型' : '' })}</div>
    ${fresh.size ? `<div class="analyze"><span title="即带「新」标记的图片。分析后，${card}才能使用这些图中的信息；仅作补充和修正，有出入时会先询问">${fresh.size} 张新图未分析</span>
      <span class="acts"><button class="btn primary" data-askfresh data-askimages="${esc(JSON.stringify([...fresh].map(f => `${x._dir}/${f}`)))}" data-askshow="让 AI 分析${kind === 'characters' ? '角色' : '风格'}「${esc(x.name)}」新加的 ${fresh.size} 张参考图" data-askclaude="分析这张卡片还没分析过的参考图（附在后面了，不用再 Read），更新卡片">让 AI 分析</button>
        <details class="head-menu right"><summary class="btn" title="更多操作" aria-label="更多操作">⋯</summary><div class="head-menu-pop">
          <button type="button" data-copy="${esc(analyzeAsk(kind, x))}" title="${esc(analyzeAsk(kind, x))}">复制这段文字，用于其他 AI 对话</button>
          <button type="button" id="skipall" title="移除「新」标记，卡片不变">全部无需分析</button></div></details></span></div>` : ''}
    ${kind === 'characters' ? lookGroups(x, fig) : `<div class="look-group drop-target" data-droplook="">${up.length ? `<div class="refs">${up.map(f => fig(f, false)).join('')}</div>` : ''}
      <div class="drop-hint">拖入参考图，直接保存</div></div>`}
    <div class="folder-bar">
      ${x.refFolder
        ? `<span>关联的文件夹：<code title="${esc(x.refFolder)}">${esc(x.refFolder)}</code>
             <span class="muted small">${x._folderError ? '' : `（${fo.length} 张图；新放入的图片会在返回此页面时显示）`}</span></span>
           <span class="acts"><button class="btn" data-reveal="${esc(x._dir + '/@folder')}">打开文件夹</button>
             <button class="btn" id="setfolder">换一个</button><button class="btn" id="unfolder">取消关联</button></span>`
        : `<span class="muted">参考图存放在其他文件夹时，可关联该文件夹，无需逐张上传。</span>
           <span class="acts"><button class="btn" id="setfolder">关联文件夹</button></span>`}
    </div>
    ${x._folderError ? `<p class="warn">${esc(x._folderError)}</p>` : ''}
    ${kind === 'characters' ? folderGroups(x, fig) : fo.length ? `<div class="refs">${fo.map(f => fig(f, true)).join('')}</div>` : ''}
    ${!up.length && !fo.length ? '<div class="empty">暂无参考图。</div>' : ''}
  </div>`;
}

// 角色的造型：素体排前面，其余按卡片里的顺序
function looksOf(c) { return [...(c.looks || [])].sort((a, b) => (a.kind === 'base' ? 0 : 1) - (b.kind === 'base' ? 0 : 1)); }
function lookName(c, id) { return (c.looks || []).find(l => l.id === id)?.name ?? id; }
const KIND_WORD = { base: '素体', outfit: '服装' };

// 角色参考图按造型分组：共用（上传的没归类的 + 关联文件夹顶层的）、每个造型（上传的 + 它对应的子文件夹）
// 每组都能直接拖图进来，拖进哪组就归哪个造型；组名旁边是它在磁盘上的文件夹
function lookGroups(c, fig) {
  const up = c.refs || [], fo = c._folderRefs || [];
  const linkName = c.refFolder ? c.refFolder.split(/[\\/]/).filter(Boolean).pop() : '';
  const linked = new Set((c._folders || []).map(d => d.name));
  const group = (title, kindWord, items, look, folder, linkFolder = folder) => {
    const where = [`${c.id}/refs${folder ? '/' + folder : ''}`, linkName && (look ? linkFolder && linked.has(linkFolder) : true) ? `${linkName}${look ? '/' + linkFolder : ''}` : ''].filter(Boolean);
    return `<div class="look-group drop-target" data-droplook="${esc(look || '')}" ${look ? `id="look-${esc(look)}"` : ''}>
      <div class="look-title"><b>${esc(title)}</b> <span class="muted small">${kindWord}</span>
        <span class="acts"><button class="btn" data-reveal="${esc(`${c._dir}/refs${folder ? '/' + folder : ''}`)}" title="打开文件夹：${where.map(esc).join(' + ')}">${cineIcon('folder', 18)}<span class="vh">打开文件夹</span></button></span></div>
      ${items.length ? `<div class="refs">${items.map(([f, isFolder]) => fig(f, isFolder)).join('')}</div>` : ''}
      <div class="drop-hint">拖入图片，直接归入「${esc(title)}」</div></div>`;
  };
  const shared = [...up.filter(f => !f.look).map(f => [f, false]), ...fo.filter(f => !f.sub).map(f => [f, true])];
  let html = group('共用', '脸、五官等不随服装变化的图', shared, '', '');
  // 还没有素体：在共用下面留一个位置，点一下就建（建好后这里就是素体的分组，能直接拖图）
  if (!looksOf(c).some(l => l.kind === 'base')) html += `<div class="look-group loose"><div class="look-title"><b title="素体是同一个角色换成浅灰色合身训练服的图，只用来看身材比例。建好后把素体图拖到这一组">素体</b> <span class="muted small">暂无</span>
      <span class="acts"><button class="btn primary" data-newbase>新建素体造型</button></span></div>
      </div>`;
  for (const l of looksOf(c)) {
    const items = [...up.filter(f => f.look === l.id).map(f => [f, false]), ...fo.filter(f => f.sub && f.look === l.id).map(f => [f, true])];
    html += group(l.name, KIND_WORD[l.kind] || '', items, l.id, l.folder, l.linkFolder ?? l.folder);
  }
  return html;
}

// 关联文件夹里还没对到造型的子文件夹，以及设成不用的子文件夹
function folderGroups(c, fig) {
  const fo = c._folderRefs || [], folders = c._folders || [];
  const loose = folders.filter(d => !d.look && !d.ignored);
  const ignored = folders.filter(d => d.ignored);
  return `${loose.map(d => `<div class="look-group loose"><div class="look-title"><b>文件夹 ${esc(d.name)}</b>
      <span class="muted small">未归入造型</span>
      <span class="acts"><button class="btn" data-folderlook="${esc(d.name)}">归到造型…</button><button class="btn" data-folderignore="${esc(d.name)}">忽略此文件夹</button></span></div>
      ${d.count ? `<div class="refs">${fo.filter(f => f.sub === d.name).map(f => fig(f, true)).join('')}</div>` : '<p class="muted small">里面没有图。</p>'}</div>`).join('')}
    ${ignored.length ? `<p class="muted small">已忽略的文件夹：${ignored.map(d => `${esc(d.name)}（${d.count} 张） <button class="btn" data-folderuse="${esc(d.name)}">恢复</button>`).join('　')}</p>` : ''}`;
}

// 造型的代表图：正面全身 → 三视图 → 这个造型的第一张
function lookCover(c, l) {
  const own = allRefs(c).filter(f => f.look === l.id);
  return own.find(f => f._view === 'fullbody-front') || own.find(f => f._view === 'body-turnaround') || own[0] || null;
}
// 右栏：造型列表。每套一行（代表图、名字、几张图），服装描述、提示词、容易画错折起来
function lookPanels(c) {
  const looks = looksOf(c);
  const row = l => {
    const f = lookCover(c, l), n = allRefs(c).filter(x => x.look === l.id).length;
    const rel = f && `${c._dir}/${f.file}`;
    const pits = l.pitfalls || [];
    const detail = l.kind === 'base' ? '' : l.outfit
      ? `<details class="look-more"><summary class="small">服装描述${l.promptBlock ? '、提示词' : ''}${pits.length ? `、${pits.length} 条易错点` : ''}</summary>
          <p>${esc(l.outfit)}</p>
          ${l.promptBlock ? `<div class="prompt"><pre>${esc(l.promptBlock)}</pre><button class="btn copy" data-copy="${esc(l.promptBlock)}">复制</button></div>` : ''}
          ${pits.length ? `<ul class="list small">${pits.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}</details>`
      : '<p class="muted small">尚无服装描述：让 AI 分析这个造型的图来写。</p>';
    return `<div class="look-card">
      ${rel ? `<img class="look-thumb" src="${thumbUrl(rel)}" ${LAZY} data-zoom="${dataUrl(rel)}" data-caption="${esc(f.note || l.name)}" alt="">` : '<div class="look-thumb empty">没图</div>'}
      <div class="look-main">
        <div class="look-head"><a href="#/character/${encodeURIComponent(c.id)}" data-scrolllook="${esc(l.id)}" title="跳转到左侧该造型的参考图"><b>${esc(l.name)}</b></a>
          <span class="tag">${KIND_WORD[l.kind] || ''}</span><span class="muted small">${n} 张图</span>
          <span class="acts">${cardMenuBtn()}${menuActs(`<button data-editlook="${esc(l.id)}">修改名称、类型…</button><button data-danger data-dellook="${esc(l.id)}">删除造型…</button>`)}</span></div>
        ${detail}</div></div>`;
  };
  return `<div class="panel" id="sec-looks"><h2 title="每套服装为一个造型，在配方中选用；「素体」仅用于参考脸和身材比例">造型 <span class="h2-acts"><button class="btn" data-newoutfit title="填写目标服装，参考角色的脸和素体生成几张正面全身图，选中的存为新造型">生成新造型…</button><button class="btn" id="addlook" title="新建一个空造型，再拖入图片">新建造型</button>${looks.some(l => l.kind === 'base') ? '' : '<button class="btn" data-newbase>新建素体造型</button>'}</span></h2>
    ${looks.length ? looks.map(row).join('') : '<p class="muted">暂无造型。</p>'}</div>`;
}

// 选造型的下拉框（共用 + 每个造型）
function lookSelect(c, cur, name = 'look') {
  return `<select name="${name}"><option value="">共用（不所属造型）</option>${looksOf(c).map(l => `<option value="${esc(l.id)}" ${l.id === cur ? 'selected' : ''}>${esc(l.name)}（${KIND_WORD[l.kind] || ''}）</option>`).join('')}</select>`;
}

// 详情页左上角回列表的链接（和模型页一样）
const backLink = (href, text) => `<a class="back-link" href="${href}" title="返回列表">← ${text}</a>`;
// 长页面顶上一行目录（往下翻时贴顶）：点一下滚到那一块。items：[[块的 id, 名字]]，没有的块不列
function pageToc(items) {
  const have = items.filter(([id]) => view.querySelector('#' + id));
  if (have.length < 2) return;
  const nav = document.createElement('nav');
  nav.className = 'page-toc'; nav.setAttribute('aria-label', '跳到');
  nav.innerHTML = have.map(([id, t]) => `<button type="button" class="chip" data-jump="${id}">${esc(t)}</button>`).join('');
  view.querySelector('.head')?.after(nav);
  // 右栏贴顶、自己滚：让它贴在目录下面（和配方页的版本栏一样用 --vbar）
  const split = view.querySelector('.split');
  const fit = () => split?.style.setProperty('--vbar', nav.offsetHeight + 'px');
  fit();
  nav.querySelectorAll('[data-jump]').forEach(b => b.onclick = () => {
    const el = document.getElementById(b.dataset.jump);
    if (!el) return;
    const col = el.closest('.col-text');
    const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    // 在右栏里、右栏又是自己滚的（宽屏）：先把整页滚到两栏开头，再在右栏里滚到那一块
    if (col && getComputedStyle(col).overflowY === 'auto') {
      const navBottom = nav.getBoundingClientRect().height + 53;
      const splitTop = scrollY + split.getBoundingClientRect().top - navBottom - 8;
      if (scrollY < splitTop - 2 || scrollY > splitTop + col.offsetHeight) window.scrollTo({ top: splitTop, behavior: smooth });
      col.scrollTo({ top: col.scrollTop + el.getBoundingClientRect().top - col.getBoundingClientRect().top - 4, behavior: smooth });
    } else el.scrollIntoView({ behavior: smooth, block: 'start' });
  });
}
// 顶上的大图：封面，没选就用第一张参考图
const cardHero = x => { const f = allRefs(x).find(o => o.file === x.cover) || allRefs(x)[0]; return f ? dataUrl(`${x._dir}/${f.file}`) : ''; };
// 标题行：名字 · 状态小标 …… 操作 ⋯（和配方页、转换配方一个排法，样子是 style.css 的 .rhead）；下面一行是说明，再下面是「跳到」
function cardHead(x, sub, { tags = '', acts = '', menu = '' } = {}) {
  return `<div class="head rhead rhead-card"><h1>${esc(x.name)}</h1>${tags}
      <span class="rhead-acts">${acts}<button class="btn" id="rename">修改名称和说明</button>${menu}</span>
    ${sub ? `<p class="muted">${esc(sub)}</p>` : ''}</div>`;
}

function usedBy(field, id) {
  const rs = LIB.recipes.filter(r => r[field] === id);
  return rs.length ? `<div class="grid posters">${rs.map(recipeCard).join('')}</div>` : '<p class="muted">尚无配方使用。</p>';
}

function pageCharacter(id) {
  setNav('characters');
  const c = byId(LIB.characters, id);
  if (!c) return view.innerHTML = emptyHtml('who', '找不到这个角色', '可能已删除或改名。', '<a class="btn primary" href="#/characters">查看所有角色</a>');
  ui.lastChar = id; // 新建配方默认选刚看过的
  // 右栏：人看的在上（概况、设定图、造型），写给 AI 的长文字收在最下面的折叠区；导出训练集在标题旁的「⋯」里
  view.innerHTML = `${heroHtml(cardHero(c))}${backLink('#/characters', '所有角色')}${cardHead(c, c.alias, { menu: charMenu(c) })}
    <div class="split"><div class="col-img">${refsPanel('characters', c)}
    ${charModelsPanel(c)}
    ${charDraftsPanel(c)}
    <p class="section-title" id="sec-recipes">用到这个角色的配方</p>${usedBy('character', c.id)}</div><div class="col-text">
    ${charOverview(c)}
    ${aiOpsPanel(c)}
    ${palettePanel(c)}
    ${lookPanels(c)}
    ${aiSpecPanel(c)}
    </div></div>`;
  pageToc([['sec-refs', '参考图'], ['sec-ops', '设定图'], ['sec-palette', '色板'], ['sec-looks', '造型'], ['sec-ai', '给 AI 看的设定'], ...(c.models?.length ? [['sec-models', '3D 模型']] : []), ['sec-drafts', '作品'], ['sec-recipes', '用到的配方']]);
  bindCard('characters', c);
  bindCharModels(c); // model3d.js
  bindAiOps(c);
  bindPalette(c);
  bindCharMenu(c);
  loadCharDrafts(c.id); // drafts.js
  bindHero(); // cinema.js
  // 概况卡上的格子：点了和顶上目录一样跳过去（右栏自己滚的时候也对）
  view.querySelectorAll('[data-jumpto]').forEach(b => b.onclick = () => {
    const t = view.querySelector(`.page-toc [data-jump="${b.dataset.jumpto}"]`);
    if (t) t.click(); else document.getElementById(b.dataset.jumpto)?.scrollIntoView({ behavior: 'smooth' });
  });
}

// 右栏最上面的概况：设定图齐不齐、几个造型、几个配方，点哪项跳到哪块
function charOverview(c) {
  const outfits = looksOf(c).filter(l => l.kind !== 'base');
  const slot = k => SHEET_SLOTS.find(s => s.key === k);
  const withTurn = outfits.filter(l => sheetItems(c, slot('turnaround'), l.id).length).length;
  const any = k => outfits.some(l => sheetItems(c, slot(k), l.id).length);
  const hasBase = looksOf(c).some(l => l.kind === 'base') && any('base');
  const recipes = LIB.recipes.filter(r => r.character === c.id).length;
  const item = (ok, label, value, to, title = '') => `<button type="button" class="ov-item ${ok === true ? 'ok' : ok === false ? 'miss' : ''}" data-jumpto="${to}" title="${esc(title)}">
      <span class="ov-mark">${ok === true ? cineIcon('check', 18) : ok === false ? cineIcon('plus', 18) : ''}</span><span class="ov-label">${label}</span><b>${value}</b></button>`;
  return `<div class="panel ov" id="sec-overview">
    <div class="ov-grid">
      ${item(outfits.length ? withTurn === outfits.length : false, '全身三视图', `${withTurn}/${outfits.length} 个造型`, 'sec-ops', '每个造型均需一张')}
      ${item(hasBase, '素体', hasBase ? '有' : '暂无', 'sec-ops')}
      ${item(any('head'), '头部三视图', any('head') ? '有' : '暂无', 'sec-ops')}
      ${item(any('expr'), '表情差分', any('expr') ? '有' : '暂无', 'sec-ops')}
      ${item(any('live2d'), 'Live2D 立绘', any('live2d') ? '有' : '暂无', 'sec-ops')}
      ${item(paletteOf(c).length > 0, '色板', paletteOf(c).length ? `${paletteOf(c).length} 个` : '暂无', 'sec-palette')}
      ${item(null, '造型', `${outfits.length} 套`, 'sec-looks')}
      ${item(null, '配方', `${recipes} 个`, 'sec-recipes')}
    </div></div>`;
}

// 写给 AI 的设定（特征、角色描述、画风、容易画错）：AI 写卡、写提示词时读，人平时不用看，默认收起，每项露一行摘要
function aiSpecPanel(c) {
  const line = s => esc(String(s || '').replace(/\s+/g, ' ').slice(0, 40)) + (String(s || '').length > 40 ? '…' : '');
  const sec = (key, title, summary, body) => `<details class="ai-spec" data-key="ai-${key}"><summary><b>${title}</b><span class="muted small">${summary}</span></summary><div class="ai-spec-body">${body}</div></details>`;
  const traits = c.traits || [], pits = c.pitfalls || [];
  return `<div class="panel" id="sec-ai"><h2 title="AI 据此编写提示词、修改卡片。让 AI 分析参考图会自动更新；通常无需查看">给 AI 看的设定</h2>
    ${sec('traits', '固定特征', traits.length ? `${traits.length} 条：${esc(traits.map(t => t.part).join('、'))}` : '未填写',
      traits.length ? `<table>${traits.map(t => `<tr><th>${esc(t.part)}</th><td>${esc(t.text)}</td></tr>`).join('')}</table>` : '<p class="muted">未填写。把参考图拖进左边，再点「让 AI 分析」。</p>')}
    ${c.promptBlock ? sec('prompt', '提示词里的角色描述', line(c.promptBlock), `<div class="prompt"><pre>${esc(c.promptBlock)}</pre><button class="btn copy" data-copy="${esc(c.promptBlock)}">复制</button></div>`) : ''}
    ${sec('ownstyle', '人设图的原画风', c.ownStyle ? '不要带进新图 · ' + line(c.ownStyle) : '—', `<p>${esc(c.ownStyle || '—')}</p>`)}
    ${sec('pitfalls', '易错点', pits.length ? `${pits.length} 条` : '未填写', `<ul class="list">${pits.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`)}
  </div>`;
}

// 标题旁的「⋯」：不常用的操作（导出训练集，按造型）
function charMenu(c) {
  const looks = looksOf(c);
  return `<details class="head-menu right"><summary class="btn" title="更多操作" aria-label="更多操作">⋯</summary><div class="head-menu-pop">
    <p class="muted small">导出训练集（LoRA）：按造型挑参考图和 8 分以上的出图，每张配英文标注。只导出，不训练。</p>
    ${looks.map(l => `<button type="button" data-loraopen="${esc(l.id)}">导出训练集：${esc(l.name)}${l.kind === 'base' && l.name !== '素体' ? '（素体）' : ''}</button>`).join('') || '<p class="muted small">先建一个造型。</p>'}
  </div></details>`;
}
function bindCharMenu(c) {
  const menu = view.querySelector('.head-menu');
  view.querySelectorAll('[data-loraopen]').forEach(b => b.onclick = () => { if (menu) menu.open = false; loraDialog(c, b.dataset.loraopen); });
}
// 点「⋯」菜单外面就收起（只挂一次，每次找当前页面上的菜单）
document.addEventListener('click', e => {
  const menu = view.querySelector('.head-menu[open]');
  if (menu && !menu.contains(e.target)) menu.open = false;
}, true);

// 内置风格（app/defaults/styles，随代码装的，只读）标「内置」；从内置复制到数据文件夹的那份标「改自内置」
function builtinChip(x) {
  if (x._builtin) return '<span class="state-chip" title="随 ArtLoom 提供的风格，仅含文字描述，无参考图。只读：如需修改，请先复制到数据文件夹">内置</span>';
  if (x._builtinCopy) return '<span class="state-chip" title="复制自内置风格，修改保存在数据文件夹中。删除数据文件夹中该风格的文件夹即可恢复内置版本">改自内置</span>';
  return '';
}
// 风格卡里现成的风格描述（prompt：zh 给即梦这类中文模型，en、negative 给 ComfyUI 的 SD 系）
function stylePromptPanel(s) {
  const p = s.prompt || {};
  if (!p.zh && !p.en) return '';
  const line = (label, text, tip) => text ? `<div class="pixel-prompt"><span class="small muted" title="${esc(tip)}">${label}</span><p>${esc(text)}</p><button class="btn" data-copy="${esc(text)}">复制</button></div>` : '';
  return `<div class="panel" id="sec-prompt"><h2 title="写配方时放进提示词的「风格」一段；配方的角色、构图照常写">风格描述</h2>
    ${line('中文', p.zh, '即梦这类中文模型：放进配方提示词的「风格」一段')}
    ${line('英文', p.en, 'ComfyUI（SD 系）的正向标签')}
    ${line('负向', p.negative, 'ComfyUI（SD 系）的负向标签')}</div>`;
}
const aspectsPanel = s => `<div class="panel" id="sec-aspects"><h2>风格要点</h2>${(s.aspects || []).length ? `<table>${s.aspects.map(a => `<tr><th>${esc(a.name)}</th><td>${esc(a.text)}</td></tr>`).join('')}</table>` : '<p class="muted">未填写。把参考图拖进左边，再点「让 AI 分析」。</p>'}</div>
    <div class="panel" id="sec-avoid"><h2>不要出现</h2><ul class="list">${(s.avoid || []).map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>`;
const styleToc = (s, hasPrompt) => [['sec-refs', '参考图'], ...(s.pixel ? [['sec-pixel', '像素画']] : []), ...(hasPrompt ? [['sec-prompt', '风格描述']] : []),
  ['sec-aspects', '风格要点'], ['sec-avoid', '不要出现'], ['sec-recipes', '用到的配方']];

function pageStyle(id) {
  setNav('styles');
  const s = byId(LIB.styles, id);
  if (!s) return view.innerHTML = emptyHtml('brush', '找不到这个风格', '可能已删除或改名。', '<a class="btn primary" href="#/styles">查看所有风格</a>');
  ui.lastStyle = id;
  if (s._builtin) return pageBuiltinStyle(s);
  const prompt = stylePromptPanel(s);
  view.innerHTML = `${heroHtml(cardHero(s))}${backLink('#/styles', '所有风格')}${cardHead(s, s.summary, { tags: s._builtinCopy ? builtinChip(s) : '', acts: s.pixel ? '' : '<button class="btn" id="pixeledit" title="画布尺寸、颜色数、描边方式；配方提示词里的像素画要求按它写">设为像素画</button>' })}
    <div class="split"><div class="col-img">${refsPanel('styles', s)}
    <p class="section-title" id="sec-recipes">用到这个风格的配方</p>${usedBy('style', s.id)}</div><div class="col-text">
    ${s.pixel ? pixelPanel(s) : ''}${prompt}${aspectsPanel(s)}
    </div></div>`;
  pageToc(styleToc(s, !!prompt));
  bindCard('styles', s);
  bindHero();
  document.getElementById('pixeledit').onclick = () => pixelDialog(s);
}
// 内置风格页：只读，没有参考图；「复制一份来改」把它复制进数据文件夹（id 不变），之后就是普通风格页
function pageBuiltinStyle(s) {
  const prompt = stylePromptPanel(s);
  view.innerHTML = `${backLink('#/styles', '所有风格')}<div class="head rhead rhead-card"><h1>${esc(s.name)}</h1>${builtinChip(s)}
      <span class="rhead-acts"><button class="btn primary" id="copystyle" title="复制到你的数据文件夹的 styles/${esc(s.id)}/，id 不变，用到它的配方跟着用这份；复制后就能修改名称、加参考图、改要点">复制后修改</button></span>
    ${s.summary ? `<p class="muted">${esc(s.summary)}</p>` : ''}</div>
    <div class="split"><div class="col-img"><div class="panel" id="sec-refs"><h2>参考图</h2>
      <div class="empty" title="如需更接近某张作品：点上方的「复制后修改」，再将参考图拖入副本">内置风格，没有参考图：出图时只靠文字。<br>如需更接近目标画风，请复制后添加自己的参考图。</div></div>
    <p class="section-title" id="sec-recipes">用到这个风格的配方</p>${usedBy('style', s.id)}</div><div class="col-text">
    ${s.pixel ? pixelPanel(s, true) : ''}${prompt}${aspectsPanel(s)}
    </div></div>`;
  pageToc(styleToc(s, !!prompt));
  document.getElementById('copystyle').onclick = async () => {
    try { await api('POST', `/api/styles/${encodeURIComponent(s.id)}/copy`); await load(); render(); toast('已复制，可以修改'); }
    catch (e) { toast(e.message); }
  };
}

// ---------- 像素画风格（style.json 的 pixel，见 app/pixel.mjs）----------
const outlineName = o => LIB.outlines?.[o] || o;
function pixelPanel(s, readOnly = false) {
  const px = s.pixel, pp = s._pixelPrompt || {};
  const line = (label, text, tip) => text ? `<div class="pixel-prompt"><span class="small muted" title="${esc(tip)}">${label}</span><p>${esc(text)}</p><button class="btn" data-copy="${esc(text)}">复制</button></div>` : '';
  return `<div class="panel" id="sec-pixel"><div class="panel-head"><h2>像素画 <span class="state-chip" data-state="on" title="配方提示词里的像素画要求按它写；完成的图用转换配方转成严格像素画（图上右键「送去转换…」），新建转换配方时颜色数（${esc(px.colors)}）、去不去背景按它填">像素画风格</span></h2>
      ${readOnly ? '' : '<span class="set-acts"><button class="btn" id="pixeledit">改</button></span>'}</div>
    <table><tr><th>画布</th><td>${esc(px.size.join('×'))} 格</td></tr><tr><th>颜色</th><td>最多 ${esc(px.colors)} 种</td></tr><tr><th>描边</th><td>${esc(outlineName(px.outline))}</td></tr>
      <tr><th>背景</th><td title="${px.cutBg ? '转像素时从四边起，把和背景色很近、连成一片的格子变透明；背景不占颜色名额，也吞不掉角色最暗、最亮的颜色' : '转像素时背景原样留着'}">${px.cutBg ? '去掉纯色背景（透明）' : '留着'}</td></tr></table>
    ${line('中文', pp.zh, '即梦这类中文模型：放进配方提示词的「风格」一段')}
    ${line('英文', pp.en, 'ComfyUI（SD 系）的正向标签')}
    ${line('负向', pp.negative, 'ComfyUI（SD 系）的负向标签')}</div>`;
}
async function pixelDialog(s) {
  const px = s.pixel || { size: [64, 64], colors: 16, outline: 'dark' };
  const v = await askForm(s.pixel ? '改像素画要求' : '设为像素画风格', `
    <label>画布（宽×高，多少格）<span class="row-input"><input name="w" type="number" min="8" max="512" value="${esc(px.size[0])}" required> × <input name="h" type="number" min="8" max="512" value="${esc(px.size[1])}" required></span></label>
    <label>最多几种颜色<input name="colors" type="number" min="2" max="64" value="${esc(px.colors)}" required></label>
    <label>描边 <select name="outline">${Object.entries(LIB.outlines || { dark: '深色描边' }).map(([k, n]) => `<option value="${esc(k)}" ${k === px.outline ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
    <label class="check" title="转像素时把纯色背景变透明；提示词里会要一种纯色、和角色拉开的中间色背景。场景背景不会去"><input type="checkbox" name="cutBg" ${px.cutBg ? 'checked' : ''}> 去掉纯色背景（透明）</label>
    ${s.pixel ? '<label class="check"><input type="checkbox" name="off"> 已取消像素画风格</label>' : ''}`);
  if (!v) return;
  const pixel = v.get('off') ? null : { size: [v.get('w'), v.get('h')], colors: v.get('colors'), outline: v.get('outline'), cutBg: !!v.get('cutBg') };
  try { await api('PATCH', `/api/styles/${encodeURIComponent(s.id)}`, { pixel }); await load(); render(); toast(pixel ? '已保存' : '已改回普通风格'); }
  catch (e) { toast(e.message); }
}

// ---------- 角色页、风格页的交互 ----------
function bindCard(kind, x) {
  const word = kind === 'characters' ? '角色' : '风格';
  const base = `/api/${kind}/${encodeURIComponent(x.id)}`;
  const refresh = async msg => { await load(); render(); if (msg) toast(msg); };

  document.getElementById('rename').onclick = async () => {
    const sub = kind === 'characters' ? 'alias' : 'summary';
    const v = await askForm(`改${word}的名字和说明`, `<label>名字<input name="name" value="${esc(x.name)}" required></label>
      <p class="muted small">用到它的配方会跟着改名（配方名就是「角色名 × 风格名」）。文件夹名不变。</p>
      <label>${kind === 'characters' ? '别名或说明（显示在名称下方，选填）' : '一句话说明（显示在名称下方，选填）'}
        <input name="sub" value="${esc(x[sub] || '')}"></label>
      ${kind === 'characters' ? `<label>英文名（整理文件名时用，只能小写字母、数字和 -）<input name="slug" value="${esc(x.slug || '')}" placeholder="${esc((x.id || '').toLowerCase())}"></label>` : ''}`);
    if (!v) return;
    const patch = {};
    if (kind === 'characters' && (v.get('slug') || '').trim() !== (x.slug || '')) patch.slug = v.get('slug');
    if (v.get('name').trim() !== x.name) patch.name = v.get('name');
    if (v.get('sub').trim() !== (x[sub] || '')) patch[sub] = v.get('sub');
    if (!Object.keys(patch).length) return;
    try { await api('PATCH', base, patch); await refresh('已保存'); } catch (e) { toast(e.message); }
  };

  document.getElementById('setfolder').onclick = async () => {
    const v = await askForm('关联参考图文件夹', `<label>文件夹路径
        <span class="row-input"><input name="dir" value="${esc(x.refFolder || '')}" placeholder="例如 D:\\画画\\${esc(x.name)}\\参考图">
        <button type="button" class="btn" id="browse">浏览…</button></span></label>
      <p class="muted small">文件夹里的图直接拿来用，不会复制进 ArtLoom，也不会被改动。只看这一层，不看子文件夹。</p>`, form => {
      form.querySelector('#browse').onclick = async () => {
        toast('已打开文件夹选择窗口，如未看到，请查看浏览器后方');
        try {
          const r = await api('POST', '/api/pick-folder');
          if (r.path) form.querySelector('[name=dir]').value = r.path;
          else if (r.unsupported) toast('本机上不能弹窗选，请直接粘贴路径');
        } catch (e) { toast(e.message); }
      };
    });
    if (!v) return;
    try { await api('PATCH', base, { refFolder: v.get('dir') }); await refresh(v.get('dir').trim() ? '已关联' : '已取消关联'); } catch (e) { toast(e.message); }
  };
  const un = document.getElementById('unfolder');
  if (un) un.onclick = async () => {
    if (!await askConfirm('取消关联这个文件夹？', '文件夹中的图片不会删除，仅不在此处显示。', { ok: '取消关联' })) return;
    try { await api('PATCH', base, { refFolder: '' }); await refresh('已取消关联'); } catch (e) { toast(e.message); }
  };

  view.querySelectorAll('[data-refnote]').forEach(b => b.onclick = async () => {
    const f = allRefs(x).find(r => r.file === b.dataset.refnote);
    const canLook = kind === 'characters' && !f.folder; // 文件夹里的图属于哪个造型，由文件夹决定
    const v = await askForm('参考图说明', `<img src="${dataUrl(`${x._dir}/${f.file}`)}" alt="">
      <label>这张图的参考重点、适用场景<textarea name="note" placeholder="例如：半身，看服装">${esc(f.note || '')}</textarea></label>
      ${canLook ? `<label>所属造型${lookSelect(x, f.look)}</label>
        ${viewSelect(f.view)}` : ''}`);
    if (!v) return;
    const patch = { file: f.file, note: v.get('note') };
    if (canLook) { patch.look = v.get('look'); patch.view = v.get('view'); }
    try { await api('PATCH', base + '/refs', patch); await refresh('已保存'); } catch (e) { toast(e.message); }
  });

  // ---- 整理文件名：先看清单，确认了才改 ----
  const tidyBtn = document.getElementById('tidynames');
  if (tidyBtn) tidyBtn.onclick = async () => {
    let plan;
    try { plan = await api('GET', `${base}/rename-plan`); } catch (e) { return toast(e.message); }
    const short = f => f.replace(/^refs\//, '');
    const renames = plan.files.filter(f => !f.pending);
    const moveOnly = plan.files.filter(f => f.pending);
    const total = plan.folders.length + plan.files.length;
    const askViews = `给这个角色 ${plan.pending.length} 张还不知道图类的参考图补上图类：逐张看图，在 refs[].view 里填图类词表里的值（${(LIB.views || []).map(v => v[0]).join('、')}）。只填图类，别的不动。`;
    modal.innerHTML = `<div class="dlg rename-plan"><div class="dlg-head"><b>整理文件名${total ? `（${total} 项要改）` : ''}</b><button class="btn" data-close>关闭</button></div>
      <p class="muted small">规则：文件夹 <code>编号-造型英文名</code>，图片 <code>${esc(plan.slug)}_造型英文名_图类[_序号]</code>。
        英文名：${looksOf(x).map(l => `${esc(l.name)} = <code>${esc(plan.lookSlugs[l.id])}</code>`).join('，')}（在造型的「改」里能换）。关联的文件夹不会动；配方里用到的图路径自动跟着改。</p>
      ${plan.folders.length ? `<div class="look-title"><b>文件夹</b></div><ul class="rename-list">${plan.folders.map(f => `<li>${esc(f.from || '（没有）')} → <b>${esc(f.to)}</b> <span class="muted">${esc(f.name)}</span></li>`).join('')}</ul>` : ''}
      ${renames.length ? `<div class="look-title"><b>改名（${renames.length}）</b></div><ul class="rename-list">${renames.map(f => `<li><span class="muted">${esc(short(f.from))}</span><br>→ <b>${esc(short(f.to))}</b></li>`).join('')}</ul>` : ''}
      ${plan.pending.length ? `<div class="analyze"><div><b>${plan.pending.length} 张图未标注图类</b>（正脸、全身背面……），这次只跟着文件夹挪，不改名。
          <div class="small muted">可让 AI 看图标注，或在图片下方的「写说明」中选择图类，再重新整理。</div>
          <ul class="rename-list">${plan.pending.map(p => `<li>${esc(short(p.file))}${p.note ? ` <span class="muted">${esc(p.note)}</span>` : ''}</li>`).join('')}</ul></div>
        <div class="acts"><button class="btn" id="askviews">让 AI 补图类</button></div></div>` : ''}
      ${total ? `<div class="acts" style="justify-content:flex-end;display:flex;gap:8px"><button class="btn" data-close>取消</button><button class="btn primary" id="dorename">确认改名</button></div>` : '<p>文件名都已经符合规则，无需修改。</p>'}
    </div>`;
    modal.showModal();
    const ask = document.getElementById('askviews');
    if (ask) ask.onclick = () => { modal.close(); setChatOpen(true); setTimeout(() => sendChat(askViews, { model: 'haiku' }), 50); }; // 认图类是小事，用 Haiku
    const go = document.getElementById('dorename');
    if (go) go.onclick = async () => {
      go.disabled = true;
      try { const r = await api('POST', `${base}/rename`); modal.close(); await refresh(`已修改：${r.renamed} 个文件${r.folders ? `、${r.folders} 个文件夹` : ''}`); }
      catch (e) { go.disabled = false; toast(e.message); }
    };
  };

  // ---- 造型（只有角色页有） ----
  const lbase = `${base}/looks`;
  const folderOpts = (cur, label = '不对应文件夹') => `<option value="">${label}</option>${(x._folders || []).map(d => `<option ${d.name === cur ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}`;
  const kindOpts = cur => `<option value="outfit" ${cur !== 'base' ? 'selected' : ''}>服装（一套衣服）</option><option value="base" ${cur === 'base' ? 'selected' : ''}>素体（只穿浅灰色合身训练服，只看脸和身材）</option>`;
  view.querySelectorAll('[data-newoutfit]').forEach(b => b.onclick = () => sheetDialog(x, 'outfit', '')); // sheets.js
  const addLook = document.getElementById('addlook');
  if (addLook) addLook.onclick = async () => {
    const v = await askForm('新建造型', `<label>名字<input name="name" required placeholder="例如：战斗装"></label>
      <label>英文名（文件名用，可以不写：常见的会自动翻译）<input name="slug" placeholder="例如 combat"></label>
      <label>类型<select name="kind">${kindOpts('outfit')}</select></label>
      ${x.refFolder ? `<label>对应关联文件夹里的哪个子文件夹<select name="folder">${folderOpts('')}</select></label>` : ''}
      <p class="muted small">服装描述可以让 AI 看图来写。</p>`);
    if (!v) return;
    try { await api('POST', lbase, { name: v.get('name'), slug: v.get('slug') || '', kind: v.get('kind'), folder: v.get('folder') || '' }); await refresh('已新建造型'); } catch (e) { toast(e.message); }
  };
  view.querySelectorAll('[data-editlook]').forEach(b => b.onclick = async () => {
    const l = x.looks.find(o => o.id === b.dataset.editlook);
    const v = await askForm('改造型', `<label>名字<input name="name" value="${esc(l.name)}" required></label>
      <label>英文名（文件名用，可以不写：常见的会自动翻译）<input name="slug" value="${esc(l.slug || '')}" placeholder="例如 combat"></label>
      <label>类型<select name="kind">${kindOpts(l.kind)}</select></label>
      ${x.refFolder ? `<label>对应关联文件夹里的哪个子文件夹<select name="link">${folderOpts(l.linkFolder ?? l.folder)}</select></label>` : ''}
      <p class="muted small">改了英文名后，点参考图上方的「整理文件名」，文件夹和文件名会跟着改。服装描述、提示词让 AI 看图来写。</p>`);
    if (!v) return;
    const patch = { name: v.get('name'), kind: v.get('kind'), slug: v.get('slug') || '' };
    if (x.refFolder) patch.linkFolder = v.get('link') || '';
    try { await api('PATCH', `${lbase}/${encodeURIComponent(l.id)}`, patch); await refresh('已保存'); } catch (e) { toast(e.message); }
  });
  view.querySelectorAll('[data-dellook]').forEach(b => b.onclick = async () => {
    const l = x.looks.find(o => o.id === b.dataset.dellook);
    if (!await askConfirm(`删除造型「${l.name}」？`, '它的上传图会变成「共用」，它对应的文件夹会变回「未归入造型」。\n图片都不会删。', { ok: '删除造型', danger: true })) return;
    try { await api('DELETE', `${lbase}/${encodeURIComponent(l.id)}`); await refresh('已删除造型'); } catch (e) { toast(e.message); }
  });
  view.querySelectorAll('[data-folderlook]').forEach(b => b.onclick = async () => {
    const folder = b.dataset.folderlook;
    const guess = folder.replace(/^\d+[-_ .、]*/, '') || folder;
    const linkedNow = l => { const lf = l.linkFolder ?? l.folder; return lf && (x._folders || []).some(d => d.name === lf) ? lf : ''; };
    const v = await askForm(`文件夹「${folder}」归入的造型`, `<label>归到<select name="to"><option value="__new">新建一个造型</option>${looksOf(x).map(l => `<option value="${esc(l.id)}">${esc(l.name)}${linkedNow(l) ? `（现在对应 ${esc(linkedNow(l))}，会换成这个）` : ''}</option>`).join('')}</select></label>
      <label>新造型的名字（选「新建」时用）<input name="name" value="${esc(guess)}"></label>
      <label>新造型的类型<select name="kind">${kindOpts(/素体/.test(folder) ? 'base' : 'outfit')}</select></label>`);
    if (!v) return;
    try {
      if (v.get('to') === '__new') await api('POST', lbase, { name: v.get('name') || guess, kind: v.get('kind'), folder });
      else await api('PATCH', `${lbase}/${encodeURIComponent(v.get('to'))}`, { linkFolder: folder });
      await refresh('已归到造型');
    } catch (e) { toast(e.message); }
  });
  const setIgnore = (folder, ignore) => api('POST', `${base}/folders`, { folder, ignore }).then(() => refresh(ignore ? '这个文件夹不再显示' : '已恢复')).catch(e => toast(e.message));
  view.querySelectorAll('[data-folderignore]').forEach(b => b.onclick = () => setIgnore(b.dataset.folderignore, true));
  view.querySelectorAll('[data-folderuse]').forEach(b => b.onclick = () => setIgnore(b.dataset.folderuse, false));
  view.querySelectorAll('[data-scrolllook]').forEach(a => a.onclick = e => {
    e.preventDefault();
    document.getElementById('look-' + a.dataset.scrolllook)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  const skip = async files => {
    try { await api('POST', base + '/analyzed', { files }); await refresh('已去掉「新」标记'); } catch (e) { toast(e.message); }
  };
  view.querySelectorAll('[data-skipref]').forEach(b => b.onclick = () => skip([b.dataset.skipref]));
  const all = document.getElementById('skipall');
  if (all) all.onclick = async () => {
    const files = newRefs(x).map(f => f.file);
    if (await askConfirm(`把这 ${files.length} 张图都标为无需分析？`, '去掉它们的「新」标记，AI 不会再来分析。卡片里的文字不会变。', { ok: '全部无需分析' })) skip(files);
  };
  view.querySelectorAll('[data-setcover]').forEach(b => b.onclick = async () => {
    try { await api('PATCH', base, { cover: b.dataset.setcover }); await autoFav(`${x._dir}/${b.dataset.setcover}`); await refresh('已设为封面'); } catch (e) { toast(e.message); }
  });
  view.querySelectorAll('[data-refdel]').forEach(b => b.onclick = async () => {
    // 不先问：图片只是移到 refs/_deleted，提示条上可以撤销
    try { const res = await api('DELETE', `${base}/refs?file=${encodeURIComponent(b.dataset.refdel)}`); await load(); render(); toastUndo('已删除这张参考图（移到了 _deleted 文件夹）', res.undo); } catch (e) { toast(e.message); }
  });

  // 拖进某个造型组：不弹窗，直接按这个造型存
  view.querySelectorAll('[data-droplook]').forEach(g => {
    let depth = 0; // 拖过子元素时 dragenter/dragleave 会成对触发，用计数判断真正离开
    g.addEventListener('dragenter', e => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); depth++; g.classList.add('over'); });
    g.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    g.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; g.classList.remove('over'); } });
    g.addEventListener('drop', async e => {
      e.preventDefault(); e.stopPropagation(); depth = 0; g.classList.remove('over');
      const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/'));
      if (!files.length) return;
      const look = g.dataset.droplook;
      let n = 0; const dups = [], skipped = [];
      const known = await refHashes(x);
      for (const f of files) {
        try {
          if (!await okIfSimilar(f, known)) { skipped.push(f.name); continue; }
          const r = await api('POST', base + '/refs', { filename: f.name || 'drop.png', note: '', look, view: g.dataset.dropview || '', dataBase64: await fileToBase64(f) });
          if (r.duplicate) dups.push(`${f.name} = ${sameName(r.file)}`); else n++;
        }
        catch (err) { toast(err.message); break; }
      }
      await refresh((kind === 'characters' ? `已加 ${n} 张到「${look ? lookName(x, look) : '共用'}」` : `已加 ${n} 张参考图`) + '，说明可以之后再写' + (dups.length ? `；${dups.length} 张已存在，未重复保存（${dups.join('，')}）` : '') + (skipped.length ? `；${skipped.length} 张与已有图片过于相似，已跳过` : ''));
    });
  });

  bindDrop('refdrop', 'reffile', async files => {
    files = files.filter(f => f.type.startsWith('image/'));
    const known = await refHashes(x);
    for (const f of files) {
      if (!await okIfSimilar(f, known)) continue;
      const url = URL.createObjectURL(f);
      const v = await askForm('添加参考图', `<img src="${url}" alt="">
        <label>这张图的参考重点、适用场景（选填）<textarea name="note" placeholder="例如：脸部特写，看五官"></textarea></label>
        ${kind === 'characters' ? `<label>所属造型${lookSelect(x, '')}</label>${viewSelect('')}` : ''}`);
      URL.revokeObjectURL(url);
      if (!v) break;
      try {
        const r = await api('POST', base + '/refs', { filename: f.name || 'paste.png', note: v.get('note'), look: v.get('look') || '', view: v.get('view') || '', dataBase64: await fileToBase64(f) });
        toast(r.duplicate ? `这张图已存在（${sameName(r.file)}），未重复保存` : '已存进参考图');
      }
      catch (e) { toast(e.message); break; }
    }
    await refresh();
  });
}
