// ArtLoom 前端 · 快速查找：顶栏的放大镜，或任何页面按 Ctrl+K。一个框里找配方、角色、造型、风格、作品、模型、页面和设置。
// 只在已经读到的资料（LIB）、作品列表（/api/drafts）和在线服务（/api/draw/choices）里找；几个词用空格隔开，要都有才算。
// 没输入时列最近从这里打开的和常用的页面。加一个新页面、新设置时，在 FIND_PLACES 里添一行就找得到。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const FIND_RECENT = 'artloom.finder'; // 最近打开的几条：存 key
const FIND_MAX = { 作品: 12, 配方: 8 }, FIND_MAX_OTHER = 6;
const finder = document.createElement('dialog');
finder.id = 'finder';
finder.setAttribute('aria-label', '快速查找');
document.body.append(finder);
const findUi = { list: [], at: 0, works: null, services: [] };

// 等某个元素出现再做：页面切过去要等数据
function findWait(sel, fn, root = document, ms = 8000) {
  const end = Date.now() + ms, step = () => { const el = root.querySelector(sel); if (el) fn(el); else if (Date.now() < end) setTimeout(step, 60); };
  step();
}
const findGo = (hash, then) => { const same = location.hash === hash; if (!same) location.hash = hash; if (then) setTimeout(then, same ? 0 : 50); };
const findSet = id => async () => { await settingsDialog(); findWait('#' + id, el => el.scrollIntoView({ block: 'center' }), modal); }; // settings.js
const findMake = kind => () => { if (createUi.kind !== kind) Object.assign(createUi, { kind, use: '' }); if (createHere()) { createFitUse(); createPaint(); } else location.hash = '#/create'; findWait('[data-createtext]', el => el.focus(), view); }; // create.js
const findModels = key => () => findGo('#/models', () => findWait(`[data-mlsec="${key}"]`, () => openModelSec(key), view)); // models.js
// [名字, 说明, 也叫什么, 做什么]
const FIND_PLACES = [
  ['创作图片', '创作', '首页 生成 出图 画图 文生图 create', findMake('image')],
  ['创作视频', '创作', '生成 首尾帧 图生视频 video', findMake('video')],
  ['创作 3D 模型', '创作', '生成 三维 建模 tripo meshy glb', findMake('3d')],
  ['作品', '页面', '草稿 出图记录 历史 drafts', () => findGo('#/drafts')],
  ['收藏', '页面', '喜欢 favorites', () => findGo('#/favorites')],
  ['配方', '页面', '提示词 recipes', () => findGo('#/recipes')],
  ['角色', '页面', '人物 characters', () => findGo('#/characters')],
  ['风格', '页面', '画风 styles', () => findGo('#/styles')],
  ['模型', '页面', '启用 本地模型 在线模型 models', () => findGo('#/models')],
  ['登录在线服务、填写密钥', '模型', 'tripo 会员 meshy openai gemini 谷歌 fal openrouter 火山方舟 replicate api key 登录 密钥', () => findServices()],
  ['花费记录', '模型', '费用 积分 账单 余额 花了多少', findModels('spend')],
  ['ComfyUI 设置', '模型', '显存 显卡 资源占用 模型文件 插件 位置', findModels('comfy')],
  ['安装本机出图', '模型', 'comfyui 安装 下载 本地 新手 显卡', () => findGo('#/models', () => findWait('.ls-mini [data-lsback], #ls-panel', el => { if (el.matches('button')) el.click(); }, view))],
  ['添加本地模型', '模型', '下载 安装 推荐 lora civitai', findModels('install')],
  ['添加服务或网站', '模型', 'midjourney 可灵 海螺 网站 网页 菜单', () => findServiceList()],
  ['ComfyUI', '页面', '节点 工作流 comfy', () => findGo('#/comfy')],
  ['Civitai', '页面', '搜索模型 下载 lora', () => findGo('#/civitai')],
  ['新建配方…', '新建', 'new', () => findGo('#/recipes', () => findWait('#newrecipe', el => el.click(), view))],
  ['新建转换配方…', '新建', '转像素 去背景', () => findGo('#/recipes', () => findWait('#newconvert', el => el.click(), view))],
  ['新建角色…', '新建', 'new', () => findGo('#/characters', () => findWait('#newcard', el => el.click(), view))],
  ['新建风格…', '新建', '画风 new', () => findGo('#/styles', () => findWait('#newcard', el => el.click(), view))],
  ['问 AI', '对话', 'claude codex 聊天', () => document.getElementById('ask-ai').click()],
  ['AI 助手设置', '设置', 'claude codex 登录', findSet('set-ai')],
  ['完成提醒', '设置', '通知 提示', findSet('set-notify')],
  ['桌面壁纸', '设置', '壁纸文件夹 背景', () => wallpaperDialog()],
  ['局域网访问', '设置', '手机 平板 口令', findSet('set-lan')],
  ['外部图片软件', '设置', 'krita photoshop 编辑器 打开方式', findSet('set-editor')],
  ['3D 查看软件', '设置', 'blender glb vrm 模型 打开方式', findSet('set-viewer3d')],
  ['清理缓存', '设置', '缩略图 空间', findSet('set-cache')],
  ['重启后台', '设置', '更新 重新启动', () => restartApp()],
  ['关于 ArtLoom', '设置', '版本', () => settingsDialog('about')],
];
// 「模型」页里还没登录、没填密钥的那张卡：滚过去。创作页的「前往「模型」页登录」也用它
// 给了 id 就滚到那一家，焦点放在它的登录、填密钥按钮上
function findServices(id = '') {
  const key = CSS.escape(id), at = id ? `[data-svclogin="${key}"], [data-svclogout="${key}"], [data-apikey="${key}"]` : '.smalls [data-svclogin], .smalls [data-apikey], [data-mlrow]';
  findGo('#/models', () => findWait('[data-mlsec="use"]', () => { openModelSec('use'); findWait(at, x => { x.scrollIntoView({ block: 'center' }); x.focus({ preventScroll: true }); }, view); }, view));
}

// 「模型」页里还没接入的服务、没在用的网站那一段（顶栏菜单的「添加服务或网站」）
function findServiceList() { // 等服务读完再滚，不然后面排版会变
  findGo('#/models', () => findWait('[data-mlsec="use"]', () => { openModelSec('use'); findWait('#ml-use:has([data-pickmodel]) #ml-more, #ml-use:has([data-pickmodel]):not(:has(#ml-more)) .mdl-add', x => { x.scrollIntoView({ block: 'start' }); x.focus({ preventScroll: true }); }, view); }, view));
}

// 全部能找的：{ key, kind, name, sub, more（也在这里面找，不显示）, img, go }
function findItems() {
  const L = LIB || {}, out = [], cover = (x, refs = allRefs(x)) => { const f = refs.find(r => r.file === x.cover) || refs[0]; return f ? thumbUrl(`${x._dir}/${f.file}`) : ''; };
  for (const r of L.recipes || []) {
    const conv = isConvert(r), c = conv ? null : charOf(r), s = conv ? null : styleOf(r), vs = r.versions || [], src = recipeCover(r);
    out.push({ key: 'recipe:' + r.id, kind: '配方', name: recipeName(r), sub: `${conv ? '转换 · ' : ''}${vs.length} 版 · ${(r.runs || []).length} 张图`, img: src ? thumbOf(src) : '', go: () => findGo('#/recipe/' + encodeURIComponent(r.id)),
      more: [r.id, c?.name, c?.alias, s?.name, r.purpose, r.status].join(' '), deep: vs.slice().reverse().map(v => [v.id, [v.summary, v.intent, v.prompt].map(t => typeof t === 'string' ? t : JSON.stringify(t || '')).join(' ')]) });
  }
  for (const c of L.characters || []) {
    const at = '#/character/' + encodeURIComponent(c.id);
    out.push({ key: 'character:' + c.id, kind: '角色', name: c.name, sub: c.alias || '', more: c.id, img: cover(c), go: () => findGo(at) });
    for (const l of c.looks || []) out.push({ key: `look:${c.id}:${l.id}`, kind: '造型', name: l.name, sub: c.name, more: `${l.id} ${c.alias || ''}`, img: cover({ _dir: c._dir }, allRefs(c).filter(f => l.folder && f.file.startsWith(`refs/${l.folder}/`))), go: () => findGo(at, () => findWait('.page-toc [data-jump="sec-looks"]', el => el.click(), view)) });
  }
  for (const s of L.styles || []) out.push({ key: 'style:' + s.id, kind: '风格', name: s.name, sub: s.summary || '', more: s.id, img: cover(s), go: () => findGo('#/style/' + encodeURIComponent(s.id)) });
  for (const m of L.models || []) out.push({ key: 'model:' + m.id, kind: '模型', name: modelLabel(m), sub: goodForOf(m) || '', more: `${m.id} ${m.name}`, go: () => findGo('#/model/' + encodeURIComponent(m.id)) });
  for (const c of findUi.services) { const on = c.status?.state === 'on'; out.push({ key: 'service:' + c.id, kind: '在线服务', name: c.name, sub: on ? (c.login ? '已登录' : '密钥已填写') : c.login ? '未登录' : '未填写密钥', more: `${c.id} ${c.goodFor || ''} 登录 密钥 key`, go: () => findServices(c.id) }); }
  for (const s of svcInfo?.sources || []) out.push({ key: 'source:' + s.id, kind: '模型来源', name: s.name, sub: s.goodFor || '', more: `${s.id} ${s.has.join(' ')} 下载 模型`, go: () => findGo('#/models', () => findWait('[data-mlsec="install"]', () => { openModelSec('install'); findWait('#model-sources', x => x.scrollIntoView({ block: 'start' }), view); }, view)) });
  for (const t of siteTools()) out.push({ key: 'site:' + t.id, kind: '网站', name: `打开 ${t.name} 网站`, sub: t.site.replace(/^https?:\/\//, ''), more: t.id, go: () => openSite(t.id) }); // topbar.js
  for (const [name, sub, more, go] of FIND_PLACES) out.push({ key: 'place:' + name, kind: '功能', name, sub, more, go });
  for (const b of findUi.works || []) {
    const it = b.items.at(-1), pic = it.type === 'image' ? it.file : it.poster, title = it.prompt.replace(/\s+/g, ' ').trim() || it.file.split('/').pop();
    out.push({ key: 'work:' + it.file, kind: '作品', name: title.slice(0, 120), sub: [b.g.name, dayName(it.at), b.items.length > 1 ? `${b.items.length} 件` : '', it.type === 'image' ? '' : kindWord(it.type)].filter(Boolean).join(' · '),
      more: [it.prompt, it.file, draftModel(it), draftPlace(it), draftWho(it)].join(' '), img: pic ? thumbUrl(pic) : '', go: () => findWork(it.file) });
  }
  return out;
}
async function findWork(file) {
  worksReset();
  if (location.hash !== '#/drafts') location.hash = '#/drafts'; else paintDrafts();
  findWait('[data-works]', () => draftInfo(file), view);
}
// 分数：名字开头 > 名字里 > 说明和别名 > 配方的提示词。每个词都要找得到
function findMatch(it, words) {
  const name = it.name.toLowerCase(), more = `${it.sub} ${it.more} ${it.kind}`.toLowerCase();
  let score = 0, ver = '';
  for (const w of words) {
    if (name.startsWith(w)) score += 8;
    else if (name.includes(w)) score += 6;
    else if (more.includes(w)) score += 3;
    else { const v = it.deep?.find(([, t]) => t.toLowerCase().includes(w)); if (!v) return null; score += 1; ver ||= v[0]; }
  }
  return { ...it, score, ...(ver ? { sub: `${ver} 的提示词或说明中提到`, go: () => { ui.version[it.key.slice(7)] = ver; it.go(); if (location.hash.startsWith('#/recipe/')) render(); } } : {}) };
}
const findKinds = ['功能', '配方', '角色', '造型', '风格', '模型', '在线服务', '作品', '网站'];
function findResults(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), all = findItems();
  if (!words.length) {
    let keys = []; try { keys = JSON.parse(localStorage.getItem(FIND_RECENT)) || []; } catch { /* 没记过 */ }
    const recent = keys.map(k => all.find(x => x.key === k)).filter(Boolean).slice(0, 6), rest = all.filter(x => x.kind === '功能' && !recent.some(r => r.key === x.key)).slice(0, 9);
    return [...(recent.length ? [['最近打开', recent, recent.length]] : []), ['前往', rest, rest.length]];
  }
  const hit = all.map(x => findMatch(x, words)).filter(Boolean);
  return findKinds.map(k => { const l = hit.filter(x => x.kind === k).sort((a, b) => b.score - a.score); return [k, l.slice(0, FIND_MAX[k] || FIND_MAX_OTHER), l.length]; })
    .filter(([, l]) => l.length).sort((a, b) => b[1][0].score - a[1][0].score); // 一样的保持上面的顺序
}
// 命中的字加底色
function findMark(text, words) {
  const low = text.toLowerCase();
  if (low.length !== text.length) return esc(text);
  const on = new Uint8Array(text.length);
  for (const w of words) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) on.fill(1, i, i + w.length);
  let out = '';
  for (let i = 0; i < text.length;) { let j = i; while (j < text.length && on[j] === on[i]) j++; out += on[i] ? `<mark>${esc(text.slice(i, j))}</mark>` : esc(text.slice(i, j)); i = j; }
  return out;
}
function findPaint(keep = false) {
  const inp = finder.querySelector('input'), box = finder.querySelector('.fd-list'), q = inp.value.trim(), words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const was = findUi.list[findUi.at]?.key, groups = findResults(q);
  findUi.list = groups.flatMap(([, l]) => l);
  const works = groups.find(([k]) => k === '作品');
  if (q && works && works[2] > works[1].length) findUi.list.push({ key: '', go: () => { worksReset(); worksUi.q = q; if (location.hash === '#/drafts') paintDrafts(); else location.hash = '#/drafts'; } });
  const top = keep ? box.scrollTop : 0;
  let n = 0;
  const row = x => { const i = n++; return `<div class="fd-row" role="option" id="fd-${i}" data-fd="${i}"><span class="fd-pic">${x.img ? `<img src="${x.img}" ${LAZY} alt="">` : FIND_SVG[x.kind] || FIND_SVG.功能}</span><span class="fd-name">${findMark(x.name, words)}</span><span class="fd-sub muted small">${findMark(x.sub || '', words)}</span></div>`; };
  box.innerHTML = groups.map(([k, l]) => `<div class="fd-group" role="group" aria-label="${k}"><div class="fd-head">${k}</div>${l.map(row).join('')}</div>`).join('')
    + (findUi.list.length > n ? `<div class="fd-row" role="option" id="fd-${n}" data-fd="${n}"><span class="fd-pic">${FIND_SVG.作品}</span><span class="fd-name">在「作品」页查看全部 ${works[2]} 条结果</span></div>` : '')
    + (!findUi.list.length ? `<p class="fd-none muted">${findUi.works ? `没有找到「${esc(q)}」` : '正在查找…'}</p>` : '');
  const i = keep ? findUi.list.findIndex(x => x.key === was) : 0;
  findMove(Math.max(0, i), false);
  box.scrollTop = top;
}
function findMove(i, scroll = true) {
  const n = findUi.list.length, inp = finder.querySelector('input');
  findUi.at = n ? (i + n) % n : 0;
  finder.querySelectorAll('.fd-row').forEach((e, k) => e.setAttribute('aria-selected', String(k === findUi.at)));
  if (n) inp.setAttribute('aria-activedescendant', 'fd-' + findUi.at); else inp.removeAttribute('aria-activedescendant');
  if (scroll) finder.querySelector('#fd-' + findUi.at)?.scrollIntoView({ block: 'nearest' });
  else finder.querySelector('.fd-list').scrollTop = 0;
}
function findPick(i) {
  const x = findUi.list[i];
  if (!x) return;
  finder.close();
  if (x.key) try { const l = JSON.parse(localStorage.getItem(FIND_RECENT) || '[]'); localStorage.setItem(FIND_RECENT, JSON.stringify([x.key, ...l.filter(k => k !== x.key)].slice(0, 12))); } catch { /* 不记 */ }
  x.go();
}
function openFinder() {
  if (finder.open) return finder.querySelector('input').select();
  if (!LIB || document.querySelector('dialog[open]')) return; // 有别的窗口开着：先处理完那个
  finder.innerHTML = `<div class="fd-box"><div class="fd-input">${FIND_SVG.查找}<input type="text" role="combobox" aria-expanded="true" aria-controls="fd-list" aria-label="快速查找" autocomplete="off" spellcheck="false" placeholder="查找配方、角色、作品、模型或设置"><kbd>Esc</kbd></div><div class="fd-list" id="fd-list" role="listbox"></div></div>`;
  const inp = finder.querySelector('input'), box = finder.querySelector('.fd-list');
  inp.oninput = e => { if (!e.isComposing) findPaint(); };
  inp.addEventListener('compositionend', () => findPaint()); // 输入法选好字才找
  inp.onkeydown = e => {
    if (e.isComposing) return;
    const to = { ArrowDown: findUi.at + 1, ArrowUp: findUi.at - 1 }[e.key];
    if (to != null) { e.preventDefault(); findMove(to); } else if (e.key === 'Enter') { e.preventDefault(); findPick(findUi.at); }
  };
  box.onmousemove = e => { const r = e.target.closest('[data-fd]'); if (r && Number(r.dataset.fd) !== findUi.at) { const y = box.scrollTop; findMove(Number(r.dataset.fd), false); box.scrollTop = y; } };
  box.onclick = e => { const r = e.target.closest('[data-fd]'); if (r) findPick(Number(r.dataset.fd)); };
  const fill = () => { findUi.works = worksBatches(worksAll().filter(x => !x.it.discarded)); }; // drafts.js
  findUi.works = null;
  if (draftUi.data) fill();
  finder.showModal();
  findPaint();
  api('GET', '/api/draw/choices').then(d => { findUi.services = (d.choices || []).filter(c => c.engine === 'api'); if (finder.open) findPaint(true); }, () => {});
  // 作品可能在别处新出了：每次打开都重新读，读到了接着显示，选着的那条不变
  api('GET', '/api/drafts').then(d => { draftUi.data = d; }, () => { /* 读不到：别的照样能找 */ }).then(() => { fill(); if (finder.open) findPaint(true); });
}
const findSvg = d => `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const FIND_PIC = findSvg('<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 16l5-4 4 3 3-2 4 3"/>');
const FIND_SVG = {
  查找: findSvg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
  功能: findSvg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  配方: FIND_PIC, 角色: FIND_PIC, 造型: FIND_PIC, 风格: FIND_PIC,
  作品: FIND_PIC,
  在线服务: findSvg('<path d="M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 9.5a4.3 4.3 0 0 1-.5 8.5z"/>'),
  模型: findSvg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9"/>'),
  网站: findSvg('<path d="M14 5h5v5M19 5l-8 8M10 6H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-4"/>'),
};
finder.addEventListener('click', e => { if (e.target === finder) finder.close(); });
{ const b = document.getElementById('find'); b.innerHTML = `${FIND_SVG.查找}<span>查找</span><kbd>Ctrl K</kbd>`; b.onclick = openFinder; }
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); openFinder(); }
});
