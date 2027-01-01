// ArtLoom 前端 · 列表页：配方、角色、风格的列表和新建对话框，收藏页
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 页面 ----------
// 一项导航里有两页的（作品 / 收藏、角色 / 风格）：标题右边的切换，和「创作」页的图片 / 视频 / 3D 一个排法
const pageTabs = (cur, tabs) => `<nav class="page-tabs" aria-label="切换">${tabs.map(([k, href, t]) => `<a class="chip ${k === cur ? 'on' : ''}" href="${href}" ${k === cur ? 'aria-current="page"' : ''}>${t}</a>`).join('')}</nav>`;
const workTabs = cur => pageTabs(cur, [['all', '#/drafts', '全部'], ['fav', '#/favorites', '收藏']]);
// 角色、风格合成一项；收藏在「作品」里；模型在「模型与服务」里
const NAV_OF = { characters: 'cards', styles: 'cards', favorites: 'drafts', models: 'comfy' };
function setNav(key) {
  document.documentElement.classList.toggle('cine', key === 'create' || key === 'drafts'); // 这两页的大图和面板铺满窗口（cinema.css）；深色全站都是
  const at = key;
  key = NAV_OF[key] || key;
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === key));
  // 顶栏摊开时：「模型」页亮「模型与服务」，ComfyUI 那块只在它自己的页面亮
  document.querySelector('.tool-chip[data-nav=comfy]')?.classList.toggle('on', at === 'comfy');
  document.querySelector('.tool-chip.more')?.classList.toggle('on', at === 'models');
}

function recipeCard(r) {
  const b = bestRun(r);
  // 最新一版还有几张没打分、最近一次出图是哪天：一眼看出该先去哪个配方
  const latest = (r.versions || []).at(-1)?.id;
  const todo = latest ? (r.runs || []).filter(x => x.version === latest && myScore(x) == null).length : 0;
  const last = (r.runs || []).map(x => x.date || '').sort().at(-1);
  return `<a class="card poster" href="#/recipe/${encodeURIComponent(r.id)}" title="${esc([r.status, last && `最近出图 ${last}`].filter(Boolean).join(' · '))}">
    <div class="cover" style="background-image:url('${thumbOf(recipeCover(r))}')"></div>
    ${todo ? `<span class="poster-flag" title="最新一版 ${esc(latest)} 里未挑选过的图">${esc(latest)} 有 ${todo} 张未挑选</span>` : ''}
    <div class="body"><div class="title">${esc(recipeName(r))}</div>
      <div class="poster-meta">${r.status === '已验证' ? `<span class="ok" title="已验证">${cineIcon('check', 16)}<span class="vh">已验证</span></span>` : ''}${b ? `<span title="最高 ${b.score} 分">${cineIcon('star', 16)}${b.score}<span class="vh"> 分</span></span>` : ''}
        <span>${(r.versions || []).length} 版</span><span>${(r.runs || []).length} 张图</span></div></div></a>`;
}
function refCard(kind, x) {
  const refs = allRefs(x), first = refs.find(f => f.file === x.cover) || refs[0]; // 封面：用户选的那张，没选就用第一张
  // 内置风格（随代码装的，只有文字）：没有封面图，不留空封面，在风格页另起一组
  return `<a class="card ${first || !x._builtin ? 'poster' : 'text-card'}" href="#/${kind}/${encodeURIComponent(x.id)}">
    ${first || !x._builtin ? `<div class="cover portrait" style="background-image:url('${first ? thumbUrl(`${x._dir}/${first.file}`) : ''}')"></div>` : ''}
    <div class="body"><div class="title">${esc(x.name)}</div>
      <div class="muted small">${esc(x.summary || x.alias || '')}</div>
      <div class="poster-meta">${x._builtinCopy ? builtinChip(x) : ''}${x._builtin ? '' : `<span title="${refs.length} 张参考图">${cineIcon('image', 16)}${refs.length}<span class="vh"> 张参考图</span></span>`}
        ${x.refFolder ? `<span title="关联了文件夹：${esc(x.refFolder)}">${cineIcon('folder', 16)}<span class="vh">关联了文件夹</span></span>` : ''}</div></div>
    ${newRefs(x).length ? `<span class="poster-flag">${newRefs(x).length} 张新图未分析</span>` : ''}</a>`;
}

function emptyHint(what) {
  return what === '配方'
    ? emptyHtml('layers', '暂无配方', '点「新建配方」，选好角色和风格，由 AI 编写。')
    : emptyHtml(what === '角色' ? 'who' : 'brush', `暂无${what}`, `点「新建${what}」并命名，再拖入参考图；也可以在 AI 对话里说「用 ArtLoom skill 新建${what}」，把图发给它。`);
}

function pageHome() {
  setNav('recipes');
  const rs = LIB.recipes.filter(r => !isConvert(r)), cs = convertRecipes();
  view.innerHTML = `<div class="panel-head tab-head"><h1 title="一个配方由一个角色和一种风格组成。打开后可出图、评分、改版">配方</h1><button class="btn primary" id="newrecipe" title="选择角色和风格，由 AI 编写">新建配方</button></div>
    ${rs.length ? `<div class="grid posters">${rs.map(recipeCard).join('')}</div>` : emptyHint('配方')}
    <div class="panel-head convert-head"><h2 title="固定的处理步骤，每次处理一张图片">转换 <button class="btn" id="newconvert" title="固定的处理步骤（例如转像素），每次处理一张图片">新建转换配方</button></h2></div>
    ${cs.length ? `<div class="grid">${cs.map(convertCardHtml).join('')}</div>` : '<p class="muted small">暂无。对图片重复执行固定处理（如转像素）时，可新建转换配方；也可右键图片选择「送去转换…」。</p>'}`;
  document.getElementById('newrecipe').onclick = newRecipeDialog;
  document.getElementById('newconvert').onclick = newConvertDialog;
}
// 新建配方：选角色（和造型）、风格、默认模型，拼成一句话直接交给 AI：写第一版，再提一份出图卡片（写错了对话里能撤销，出图还要在卡片上点）。
// 默认模型只是第一版先用的（写进 settings.模型），出图条上随时能换；列表和出图条一样，只列设置里勾了的出图模型
// 新配方不影响已有的、对话里能撤销，也不花钱：不用先问，写完直接给出图卡片。draw：有能出图的模型才要卡片
const writeNow = draw => '这是新建，不用先问我，直接写第一版；卡片之间有冲突、缺了关键信息才先问。写完用两三句话说参考图选了哪几张、画面怎么安排。'
  + (draw ? '然后照这个新配方的第一版写一份出图提议（.chat/draw-plan.json，只写 kind、recipe、version、why），我看过价钱再决定出不出。' : '');
async function newRecipeDialog() {
  const cs = LIB.characters || [], ss = LIB.styles || [];
  if (!cs.length || !ss.length) return toast(`先要有${!cs.length ? '角色' : '风格'}：到顶栏「角色与风格」页点「新建${!cs.length ? '角色' : '风格'}」`);
  if (!await aiReady()) return; // chat.js
  let models = [];
  try { models = (await loadDrawModels()).models.filter(m => !m.noText2img); } catch { /* 取不到就只给「让 AI 推荐」 */ } // sheets.js
  const modelOpts = modelOptions(models, { value: m => modelLabel(m) }); // draw-bar.js；值写进给 AI 的那句话，用短名
  // 默认选刚看过（刚建好）的角色、风格
  const opts = (list, last) => list.map(x => `<option value="${esc(x.id)}"${x.id === last ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  const v = await askForm('新建配方', `
    <label>角色<select name="char">${opts(cs, ui.lastChar)}</select></label>
    <label>造型<select name="look"></select></label>
    <label>风格<select name="style">${opts(ss, ui.lastStyle)}</select><span class="muted small" id="newrecipe-style"></span></label>
    <label title="第一版先用这个模型写提示词；出图时随时能换">默认模型<select name="model"><option value="">让 AI 推荐</option>${modelOpts}</select></label>
    <label>用途 <span class="muted small">（可以不写，例如 16:9 桌面壁纸、头像）</span><input name="purpose"></label>
    <p class="muted small" id="newrecipe-dup"></p>`, form => {
    form.querySelector('.acts .primary').title = 'AI 直接编写第一版，可在对话中撤销；出图需另行确认';
    const look = form.elements.look, char = form.elements.char;
    const fill = () => { const c = byId(cs, char.value); look.innerHTML = `<option value="">让 AI 选择</option>${looksOf(c || {}).map(l => `<option value="${esc(l.id)}">${esc(l.name)}（${KIND_WORD[l.kind] || ''}）</option>`).join('')}`; };
    // 已经有同一对角色 × 风格的配方：提醒一下，可能是想改那个配方（换模型不用另建）
    const dup = () => {
      const same = (LIB.recipes || []).filter(r => r.character === char.value && r.style === form.elements.style.value);
      form.querySelector('#newrecipe-dup').innerHTML = same.length ? `已经有：${same.map(r => `<a href="#/recipe/${encodeURIComponent(r.id)}" data-close>${esc(recipeName(r))}</a>`).join('、')}。可打开后修改或更换模型。` : '';
    };
    char.onchange = () => { fill(); dup(); };
    const about = () => { form.querySelector('#newrecipe-style').textContent = byId(ss, form.elements.style.value)?.summary || ''; };
    form.elements.style.onchange = () => { about(); dup(); };
    fill(); about(); dup();
  }, '交给 AI');
  if (!v) return;
  const c = byId(cs, v.get('char')), s = byId(ss, v.get('style')), l = v.get('look') && (c.looks || []).find(x => x.id === v.get('look'));
  const model = v.get('model'), purpose = String(v.get('purpose') || '').trim();
  askNow(`用 ArtLoom skill，给角色「${c.name}」（characters/${c.id}）${l ? `的「${l.name}」造型` : ''}配风格「${s.name}」（styles/${s.id}），新建一个配方。`
    + (model ? `默认模型用 ${model}。` : '默认模型你按这两张卡推荐一个，说明理由。') + (purpose ? `用途：${purpose}。` : '')
    + writeNow(models.length), `新建配方：${c.name}${l ? `（${l.name}）` : ''} × ${s.name}`);
}

function pageList(kind) {
  setNav(kind);
  const list = kind === 'characters' ? LIB.characters : LIB.styles;
  const word = kind === 'characters' ? '角色' : '风格', card = x => refCard(kind === 'characters' ? 'character' : 'style', x);
  const textOnly = list.filter(x => x._builtin && !allRefs(x).length), mine = list.filter(x => !textOnly.includes(x));
  view.innerHTML = `<div class="panel-head tab-head"><h1>${word}</h1>${pageTabs(kind, [['characters', '#/characters', '角色'], ['styles', '#/styles', '风格']])}<button class="btn primary" id="newcard">新建${word}</button></div>
    ${mine.length ? `<div class="grid posters ${kind}">${mine.map(card).join('')}</div>` : textOnly.length ? '' : emptyHint(word)}
    ${textOnly.length ? `<h2 class="section-title" title="随 ArtLoom 提供，仅含文字描述；添加参考图后归入上方列表">内置风格</h2><div class="grid">${textOnly.map(card).join('')}</div>` : ''}`;
  document.getElementById('newcard').onclick = () => newCardDialog(kind);
}
// 新建角色、风格：先起名字建一张空卡片，进去拖参考图，再点「让 AI 分析」把特征、要点写进卡片
async function newCardDialog(kind) {
  const isChar = kind === 'characters', word = isChar ? '角色' : '风格';
  const v = await askForm(`新建${word}`, `<label>名字<input name="name" required placeholder="${isChar ? '例如 我的主角' : '例如 厚涂动态海报'}"></label>
    <label>${isChar ? '别名或说明（显示在名称下方，选填）' : '一句话说明（显示在名称下方，选填）'}<input name="sub"></label>
    <label>英文名（当文件夹名${isChar ? '，整理文件名也用它' : ''}；可以不写，只能小写字母、数字和 -）<input name="slug" placeholder="${isChar ? 'hero' : 'painterly-splash'}"></label>
    ${isChar ? '' : '<label class="check" title="画布 64×64 格、16 色、深色描边，建好后在风格页能改"><input type="checkbox" name="pixel"> 像素画风格</label>'}
    <p class="muted small">建好后进到${word}页：把参考图拖进「参考图」，再点「让 AI 分析」，${isChar ? '特征、易错点和造型' : '风格要点和不要出现的东西'}由 AI 看图写进去。</p>`, null, '新建');
  if (!v) return;
  try {
    const c = await api('POST', `/api/cards/${kind}`, { name: v.get('name'), [isChar ? 'alias' : 'summary']: v.get('sub'), slug: v.get('slug'), ...(v.get('pixel') ? { pixel: true } : {}) });
    await load();
    location.hash = `#/${isChar ? 'character' : 'style'}/${encodeURIComponent(c.id)}`;
    toast(`已创建。把${word}的参考图拖进左边的「参考图」`);
  } catch (e) { toast(e.message); }
}

// 收藏的图是哪个配方、角色、风格的
function favSource(p) {
  const [kind, id] = p.split('/');
  const page = { recipes: 'recipe', characters: 'character', styles: 'style' }[kind];
  const obj = page && (LIB[kind] || []).find(o => o._dir === `${kind}/${id}`);
  return obj ? { href: `#/${page}/${encodeURIComponent(obj.id)}`, name: kind === 'recipes' ? recipeName(obj) : obj.name } : null;
}
// 收藏页的筛选、排序、分组和多选。换页回来还记着（多选的勾除外）
const favUi = { from: '', how: '', sort: 'new', group: false, select: false, picked: new Set(), shown: 60 };
const FAV_PAGE = 60; // 一次先列这么多张，往下点「再显示」
const FAV_SORTS = { new: '收藏时间：新的在前', old: '收藏时间：旧的在前', score: '分数：高的在前' };
function pageFavorites() {
  setNav('favorites');
  const all = LIB.favorites || [];
  // 每张收藏：从哪来（配方、角色、风格）、是出图的话几分
  const runOf = new Map();
  for (const r of LIB.recipes || []) for (const x of r.runs || []) runOf.set(`${r._dir}/${x.file}`, x);
  const items = all.map((f, i) => {
    const from = favSource(f.path), key = f.path.split('/').slice(0, 2).join('/'), run = runOf.get(f.path);
    return { ...f, i, from, key, score: run ? runScore(run) : null };
  });
  // 来源下拉：有收藏的配方、角色、风格，按张数多的在前
  const sources = new Map();
  for (const it of items) {
    if (!sources.has(it.key)) sources.set(it.key, { key: it.key, name: it.from?.name || it.key, kind: it.key.split('/')[0], n: 0 });
    sources.get(it.key).n++;
  }
  if (favUi.from && !sources.has(favUi.from)) favUi.from = '';
  const KIND = { recipes: '配方', characters: '角色', styles: '风格' };
  let list = items.filter(it => (!favUi.from || it.key === favUi.from) && (!favUi.how || (favUi.how === 'auto') === !!it.auto));
  list.sort(favUi.sort === 'old' ? (a, b) => a.i - b.i
    : favUi.sort === 'score' ? (a, b) => (b.score ?? -1) - (a.score ?? -1) || b.i - a.i
    : (a, b) => b.i - a.i);
  const total = list.length;
  for (const p of [...favUi.picked]) if (!list.some(it => it.path === p)) favUi.picked.delete(p); // 筛掉的不算选中
  const shownList = list.slice(0, Math.max(favUi.shown, FAV_PAGE));
  const fig = it => {
    const src = dataUrl(it.path), on = favUi.picked.has(it.path);
    return `<figure class="${favUi.select ? 'pickable' : ''} ${on ? 'picked' : ''}" data-favpath="${esc(it.path)}">
      <img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-caption="${esc(it.from?.name || it.path)}" alt="">
      ${favUi.select ? `<span class="pickmark" aria-hidden="true">${on ? '✓' : ''}</span>` : ''}
      <figcaption>${it.from ? `<a href="${it.from.href}">${esc(it.from.name)}</a>` : esc(it.path)}${it.auto ? ' <span class="muted">· 自动收藏</span>' : ''}</figcaption>${it.score != null ? `<span class="wall-score" title="${it.score} 分">${cineIcon('star', 14)}${it.score}</span>` : ''}</figure>`;
  };
  let grid;
  if (favUi.group) {
    const groups = new Map();
    for (const it of shownList) { if (!groups.has(it.key)) groups.set(it.key, []); groups.get(it.key).push(it); }
    grid = [...groups].map(([k, its]) => { const s = sources.get(k);
      return `<div class="look-title"><b>${esc(s.name)}</b> <span class="muted small">${KIND[s.kind] || ''} · ${its.length} 张</span></div><div class="refs wall">${its.map(fig).join('')}</div>`; }).join('');
  } else grid = `<div class="refs wall">${shownList.map(fig).join('')}</div>`;
  const opt = (v, cur, text) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(text)}</option>`;
  const nPicked = favUi.picked.size;
  view.innerHTML = `<div class="panel-head tab-head"><h1 title="点击图片上的 ♡ 收藏，再次点击取消（右键菜单中也可操作）。设为桌面背景、放入壁纸文件夹或设为封面的图片会自动收藏。收藏不影响评分，挑选「最好」才会计入平均分">收藏</h1>${workTabs('fav')}</div>
    ${all.length ? `<div class="filter fav-bar"><div class="frow">
      <label class="small muted">来源 <select data-favui="from">${opt('', favUi.from, `全部（${all.length}）`)}
        ${[...sources.values()].sort((a, b) => b.n - a.n).map(s => opt(s.key, favUi.from, `${KIND[s.kind] || ''}：${s.name}（${s.n}）`)).join('')}</select></label>
      <label class="small muted">收藏方式 <select data-favui="how">${opt('', favUi.how, '全部')}${opt('mine', favUi.how, '手动收藏')}${opt('auto', favUi.how, '自动收藏')}</select></label>
      <label class="small muted">排序 <select data-favui="sort">${Object.entries(FAV_SORTS).map(([k, t]) => opt(k, favUi.sort, t)).join('')}</select></label>
      <label class="small muted check"><input type="checkbox" data-favgroup ${favUi.group ? 'checked' : ''}> 按来源分组</label>
      <span class="muted small fcount">${total === all.length ? `共 ${total} 张` : `${total} / ${all.length} 张`}</span>
      <span class="fav-acts">${favUi.select
        ? `<span class="small">已选 ${nPicked} 张</span>
          <button class="btn" data-favact="all">${nPicked === total && total ? '全不选' : '全选'}</button>
          <button class="btn" data-favact="wall" ${nPicked ? '' : 'disabled'}>放进壁纸文件夹</button>
          <button class="btn danger" data-favact="unfav" ${nPicked ? '' : 'disabled'}>取消收藏</button>
          <button class="btn" data-favact="done">完成</button>`
        : '<button class="btn" data-favact="select" title="多选后批量取消收藏或放入壁纸文件夹">多选</button>'}</span>
    </div></div>
    ${total ? grid : emptyHtml('heart', '没有符合条件的收藏')}
    ${total > shownList.length ? `<p class="center"><button class="btn" data-favact="more">再显示 ${Math.min(FAV_PAGE, total - shownList.length)} 张（还有 ${total - shownList.length} 张）</button></p>` : ''}`
    : emptyHtml('heart', '暂无收藏', '点图片右上角的 ♡ 收藏，会出现在这里和创作页的大图里。', '<a class="btn primary" href="#/drafts">浏览作品</a>')}`;
  bindFavorites(list);
}
function bindFavorites(list) {
  view.querySelectorAll('[data-favui]').forEach(s => s.onchange = () => { favUi[s.dataset.favui] = s.value; favUi.shown = FAV_PAGE; render(); });
  const g = view.querySelector('[data-favgroup]');
  if (g) g.onchange = () => { favUi.group = g.checked; render(); };
  // 多选时点图是勾选，不放大（链接照常能点）
  const grid = view.querySelectorAll('.refs');
  grid.forEach(el => el.addEventListener('click', e => {
    if (!favUi.select || e.target.closest('a')) return;
    const f = e.target.closest('[data-favpath]');
    if (!f) return;
    e.preventDefault(); e.stopPropagation();
    const p = f.dataset.favpath;
    if (favUi.picked.has(p)) favUi.picked.delete(p); else favUi.picked.add(p);
    render();
  }, true));
  view.querySelectorAll('[data-favact]').forEach(b => b.onclick = async () => {
    const act = b.dataset.favact, picked = [...favUi.picked];
    if (act === 'select') { favUi.select = true; favUi.picked.clear(); return render(); }
    if (act === 'done') { favUi.select = false; favUi.picked.clear(); return render(); }
    if (act === 'more') { favUi.shown = Math.max(favUi.shown, FAV_PAGE) + FAV_PAGE; return render(); }
    if (act === 'all') { if (favUi.picked.size === list.length) favUi.picked.clear(); else list.forEach(it => favUi.picked.add(it.path)); return render(); }
    if (act === 'unfav') {
      if (!await askConfirm(`取消收藏这 ${picked.length} 张？`, '图片本身不会删，只是不在收藏里了。', { ok: '取消收藏', danger: true })) return;
      b.disabled = true;
      let n = 0;
      for (const p of picked) {
        try { await api('POST', '/api/favorites', { path: p, on: false }); n++; FAV.delete(p); favUi.picked.delete(p); } catch (e) { toast(e.message); break; }
      }
      LIB.favorites = (LIB.favorites || []).filter(f => FAV.has(f.path));
      render(); toast(`已取消收藏 ${n} 张`);
    }
    if (act === 'wall') {
      let w = null;
      try { w = await wallInfoQuiet(); } catch (e) { return toast(e.message); }
      if (!w.folder && !await pickWallFolder()) return;
      b.disabled = true; b.textContent = '正在放…';
      let n = 0, dup = 0;
      for (const p of picked) {
        try { const r = await api('POST', '/api/wallpaper/copy', { path: p }); if (r.duplicate) dup++; else n++; } catch (e) { toast(e.message); break; }
      }
      render();
      toast(`已放进壁纸文件夹 ${n} 张${dup ? `，${dup} 张已存在，未重复添加` : ''}`);
    }
  });
}
