// ArtLoom 前端 ·「创作」页（#/，也是 #/create）：写要做什么，选用什么做，一个入口走三条路：
// - 本地模型：免费，点了就生成；- 在线模型：先报价，点了「出图」才花；- 只能在网站上做的：建一个任务，做好后导入成品。
// 上面是台面（大图、配方小图条、描述、一行当前设置），点设置打开面板（cinema.js 的 cinePanel）。
// 图片、视频、3D 模型各有一条出图条（bar、vbar、mbar）。3D 模型用图片或文字生成，几张图要说明各是哪一面（model3d.js）。视频的图片有两种用法：从这张图开始动（首帧，第二张是尾帧），或只当参考图。
// 选了配方：画风、角色、参考图照配方，写的内容只换画面（后台 /api/create/plan、出图命令的 --recipe）。成品都进「作品」页。
// 下面「待处理」：这里发起的报价、生成（记在 localStorage，刷新页面还在，按任务 id 接着看）和没做完的网站任务（draft-tasks.js 的 taskRow）。
// 普通脚本（不是模块），用 draw-bar.js 的出图条、draft-tasks.js 的任务、recipe-draw.js 的 pollDrawJob；加载顺序见 index.html。
'use strict';

const CREATE_KEY = 'artloom.create'; // 待处理的几条
const CREATE_USE = 'artloom.createUse'; // 上次用什么做：{ image, video, 3d }
const CREATE_FORM = 'artloom.createForm'; // 正在填的内容和设置：刷新、重启后台、关掉窗口再打开都还在
const createUi = { kind: 'image', text: '', recipe: '', who: '', noWhoRef: false, refs: [], use: '', other: '', siteRatio: '16:9', bar: null, vbar: null, mbar: null, views: {}, imgUse: 'frames', sites: [], logins: [], plan: null, planErr: '', planSeq: 0, preview: false,
  items: (() => { try { return JSON.parse(localStorage.getItem(CREATE_KEY)) || []; } catch { return []; } })(), watching: new Set(), sending: false, busy: new Set(), status: {}, ready: false, barKeep: null, fitFrame: false, shown: null, useOpen: false, tray: false, recent: false, show: 0, still: false };
// 上次关页面时还没拿到任务 id 的：接不上了
for (const x of createUi.items) if (['quoting', 'running'].includes(x.state) && !x.job) Object.assign(x, { state: 'failed', error: x.state === 'running' ? '页面在提交时关闭，请先到「作品」页查看是否已生成' : '报价未完成，请重新报价' });
// 别的窗口改了「待处理」：跟着换，免得两个窗口互相盖掉对方的报价。自己正在盯进度的那条只收新状态，不收旧的
addEventListener('storage', e => {
  if (e.key !== CREATE_KEY) return;
  let list = null; try { list = JSON.parse(e.newValue || '[]'); } catch { return; }
  createUi.items = list.map(x => { const own = createUi.items.find(y => y.id === x.id); return !own ? x : createUi.busy.has(own.id) || own.state === 'loggingin' ? own : Object.assign(own, x); });
  createPaintItems();
  createUi.items.forEach(createWatch);
});
const CREATE_STILL = 'artloom.create.still'; // 暂停了轮播（系统设了减少动态效果的，默认就停着）
try { const v = localStorage.getItem(CREATE_STILL); createUi.still = v === null ? matchMedia('(prefers-reduced-motion: reduce)').matches : v === '1'; } catch { /* 读不到就轮播 */ }
const createHere = () => /^(#\/?|#\/create)?$/.test(location.hash) && !DEMO || location.hash === '#/create';
const create3d = () => createUi.kind === '3d';
const createBar = () => createUi.kind === 'video' ? createUi.vbar : create3d() ? createUi.mbar : createUi.bar;
// 在网站做的：只列能做这一类的网站（工具清单的 kinds），自己加的网页都列
// 选着的 3D 模型那一家既有 HD Model 又有 Smart Mesh：返回 { 现在哪种, 每种切过去用哪个模型 }（这次打开时选过的版本优先，没选过用档案里排第一的）；没得选返回 null
function createMesh() {
  const u = createUi, m = create3d() && !createIsSite() && createBar() ? drawBarModel(createBar()) : null, now = m && drawBarCaps(m).family;
  if (!now) return null;
  const own = createBar().models.filter(x => x.provider === m.provider), last = u.mesh ||= {};
  last[m.provider + now] = m.id;
  const to = Object.fromEntries(Object.keys(MESH_3D).map(f => { const l = own.filter(x => drawBarCaps(x).family === f); return [f, (l.find(x => x.id === last[m.provider + f]) || l[0])?.id]; }));
  return Object.values(to).every(Boolean) ? { now, to } : null;
}
const createSites = () => createUi.sites.filter(([,, kinds]) => !kinds || kinds.includes(createUi.kind));
const createIsSite = () => createUi.use.startsWith('site:');
const createRecipe = () => createUi.kind === 'image' && createUi.recipe ? byId(LIB.recipes || [], createUi.recipe) : null;
const createWho = () => createRecipe() ? null : byId(LIB.characters || [], createUi.who);

// ---------- 正在填的内容 ----------
const CREATE_KEEP = ['kind', 'text', 'recipe', 'who', 'noWhoRef', 'refs', 'use', 'other', 'siteRatio', 'imgUse', 'views'];
const CREATE_BAR = ['ratio', 'resolution', 'count', 'duration', 'audio', 'texture', 'faces', 'loras', 'added', 'params'];
const pickKeys = (o, keys) => Object.fromEntries(keys.filter(k => o?.[k] !== undefined).map(k => [k, o[k]]));
const createForm = () => structuredClone({ ...pickKeys(createUi, CREATE_KEEP), bar: createIsSite() ? null : pickKeys(createBar(), CREATE_BAR) });
function createSetForm(f) {
  Object.assign(createUi, { shown: null, recipe: '', who: '', noWhoRef: false, refs: [], use: '', views: {} }, structuredClone(pickKeys(f, CREATE_KEEP)), { plan: null, planErr: '', swapped: false, barKeep: f.bar || null });
}
// 比例、张数这些要等模型读到了才套得上；模型换了（停用了）就不套
function createKeepBar(use) {
  const keep = createUi.barKeep, bar = createBar();
  if (!bar) return;
  createUi.barKeep = null;
  createUi.swapped = !!keep && !!use && createUi.use !== use;
  if (keep && !createIsSite() && createUi.use === use) { Object.assign(bar, structuredClone(pickKeys(keep, CREATE_BAR))); drawBarFit(bar); }
}
function createSaveForm() {
  if (!createUi.ready) return;
  const s = JSON.stringify(createForm());
  for (const st of ['sessionStorage', 'localStorage']) try { window[st].setItem(CREATE_FORM, s); } catch { /* 存不了就只在这次打开时有 */ }
}
// 先认这个窗口自己的，新开的窗口用最后一次的
try { const f = JSON.parse(sessionStorage.getItem(CREATE_FORM) || localStorage.getItem(CREATE_FORM) || 'null'); if (f && Array.isArray(f.refs)) createSetForm(f); } catch { /* 没存过 */ }
// 存着的图可能已经删了：确定没有了的才去掉
async function createDropGone() {
  const gone = (await Promise.all(createUi.refs.map(f => fetch(dataUrl(f), { method: 'HEAD' }).then(r => r.status === 404 && f, () => false)))).filter(Boolean);
  if (gone.length) createUi.refs = createUi.refs.filter(f => !gone.includes(f));
}
// 「重新编辑」：把这一条当时的描述和设置填回上面；原来写着别的，可以撤销
async function createEdit(it) {
  const old = createForm(), wrote = old.text.trim() && old.text !== it.form.text;
  await createShowForm(it.form);
  createTray(false);
  view.querySelector('[data-createtext]')?.focus({ preventScroll: true });
  if (wrote) toastAct('已填入这一条的描述和设置', '撤销', () => createShowForm(old));
}
async function createShowForm(f) {
  createSetForm(f);
  createFitUse(); createKeepBar(f.use);
  await Promise.all([createRecipe() ? createPlan() : null, createDropGone()]);
  if (createHere()) createPaint();
}
// 作品的「重新编辑」：把这一件的提示词、参考图、设置填进创作页。提示词是当时完整发出去的那一份，所以不再选角色、配方，免得加两遍
const canRedo = it => !!it.redo && !!(it.prompt || (it.type === '3d' && it.refs.some(r => r.rel)));
async function createReuse(it) {
  const kind = it.type === 'video' || it.type === '3d' ? it.type : 'image', refs = it.refs.map(r => r.rel).filter(Boolean), lost = it.refs.length - refs.length;
  const r = it.redo, use = it.site ? it.site.id ? 'site:' + it.site.id : 'site:*' : it.jimengModel ? 'jimeng:' + it.jimengModel : it.model;
  const views = Array.isArray(r.views) ? Object.fromEntries(it.refs.map((x, i) => [x.rel, r.views[i]]).filter(([f, v]) => f && v)) : {};
  const form = { kind, text: it.prompt, refs, use, ...(it.site && !it.site.id ? { other: it.site.name } : {}), ...(it.site && it.ratio ? { siteRatio: it.ratio } : {}), imgUse: kind === 'video' && !r.frames && refs.length ? 'refs' : 'frames', views,
    bar: { ...pickKeys(r, ['resolution', 'count', 'duration', 'audio', 'texture', 'faces']), ...(it.ratio ? { ratio: it.ratio } : {}) } };
  const old = createForm(), wrote = old.text.trim() && old.text !== form.text;
  for (const d of [viewerLayer, modal]) if (d.open) d.close();
  createSetForm(form);
  if (createHere()) await createShowForm(form); else { location.hash = '#/create'; }
  scrollTo({ top: 0 });
  const msg = '已填入这一件的提示词和设置' + (lost ? `；${lost} 张参考图不在 ArtLoom 的数据文件夹中或已删除，未带入` : '');
  if (wrote) toastAct(msg, '撤销', () => createShowForm(old)); else toast(msg);
}
// 视频的「从最后一帧续作」：在页面里截最后一帧，存成参考图，作为新视频的首帧
async function lastFrame(url) {
  const v = Object.assign(document.createElement('video'), { muted: true, preload: 'auto', playsInline: true });
  const on = (ok, ms = 15000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('读取视频超时')), ms); v.addEventListener(ok, () => { clearTimeout(t); res(); }, { once: true }); v.addEventListener('error', () => { clearTimeout(t); rej(new Error('浏览器无法播放此视频，不能截取画面')); }, { once: true }); });
  try {
    let wait = on('loadeddata'); v.src = url; await wait;
    // 跳完了画面不一定换好：等浏览器说换上的是末尾那一帧；它一直不说就按现有的画
    const shown = new Promise(res => {
      setTimeout(res, 2500);
      const ask = () => v.requestVideoFrameCallback?.((_, m) => { if (!v.seeking && m.mediaTime > 0 && m.mediaTime >= v.currentTime - 0.3) res(); else ask(); });
      ask();
    });
    wait = on('seeked'); v.currentTime = Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.001) : 1e7; await wait; // 有的 webm 不写总长：跳到很后面就是末尾
    await shown;
    const c = Object.assign(document.createElement('canvas'), { width: v.videoWidth, height: v.videoHeight });
    c.getContext('2d').drawImage(v, 0, 0);
    return await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('截取画面失败')), 'image/png'));
  } finally { v.removeAttribute('src'); v.load(); }
}
async function createFromLastFrame(file, btn) {
  if (btn) btn.disabled = true;
  try {
    const { file: rel } = await api('POST', '/api/draw/inspo', { filename: 'last-frame.png', dataBase64: await fileToBase64(await lastFrame(dataUrl(file))) });
    createFrom('video', rel);
  } catch (e) { toast(e.message); }
  if (btn) btn.disabled = false;
}
// 图片菜单的「用于创作…」：带着这张图来创作页。图片：接在现有参考图后面；视频：作为首帧；3D：按这张图生成
function openCreateMenu(rel, x, y) {
  imgMenu.innerHTML = '<div class="tools-menu-head">用于创作</div>' + [['image', '作为参考图'], ['video', '生成视频'], ['3d', '生成 3D 模型']].map(([k, t]) => `<button type="button" role="menuitem" data-to="${k}">${t}</button>`).join('');
  imgMenu.onclick = e => { const b = e.target.closest('[data-to]'); if (b) { closeImgMenu(); createFrom(b.dataset.to, rel); } };
  placeImgMenu(x, y);
}
function createFrom(kind, file) {
  const u = createUi, more = kind === 'image' && u.kind === 'image';
  for (const d of [viewerLayer, modal]) if (d.open) d.close();
  if (u.kind !== kind) u.use = '';
  Object.assign(u, { kind, refs: [...(more ? u.refs.filter(f => f !== file) : []), file], fitFrame: kind === 'video', swapped: false }, more ? {} : { who: '', noWhoRef: false, views: {}, imgUse: 'frames' });
  if (createHere()) { createFitUse(); createPaint(); createRefsAdded(); scrollTo({ top: 0 }); } else location.hash = '#/create';
}

// ---------- 参考图和提示词 ----------
// 直接生成视频时图片能怎么用：frames 首尾帧、refs 参考图（看模型支持哪种）；选着的这个模型没有就用它有的
function createImgUses() {
  if (createUi.kind !== 'video' || createIsSite() || !createBar()) return [];
  const c = drawBarCaps(drawBarModel(createBar()));
  return [...(c.frames ? [['frames', c.frames > 1 ? '作为首帧、尾帧' : '作为首帧']] : []), ...(c.maxRefs ? [['refs', '作为参考图']] : [])];
}
const createImgUse = () => { const l = createImgUses(); return (l.find(([v]) => v === createUi.imgUse) || l[0])?.[0] || ''; };
// 选了角色：自动带上这个角色的封面图（可以去掉）；模型不接参考图就不带，只写文字特征
function createWhoRef() {
  const c = createWho();
  if (!c || createUi.noWhoRef) return '';
  if (!createIsSite() && createBar() && drawBarCaps(drawBarModel(createBar())).maxRefs === 0) return '';
  if (createImgUse() === 'frames') return ''; // 首帧由用户自己选，不自动放角色图
  const refs = allRefs(c), f = refs.find(x => x.file === c.cover) || refs[0];
  return f ? `${c._dir}/${f.file}` : '';
}
const createRefs = () => [createWhoRef(), ...createUi.refs].filter(Boolean);
// 没选配方时真正发出去的提示词：写的内容 + 角色卡的特征
function createPrompt() {
  const text = createUi.text.trim(), c = createWho();
  if (!c) return text;
  if (create3d()) return createRefs().length ? text : [text, String(c.promptBlock || '').trim()].filter(Boolean).join('\n\n'); // 有图就照图做，文字只作备注
  const m = !createIsSite() && createBar() ? drawBarModel(createBar()) : null, prof = m && byId(LIB.models || [], m.profile || m.id);
  const img = /<image/i.test(prof?.refSyntax || '') ? '<image1>' : '图1';
  const who = [createWhoRef() ? `外貌以${img}为准，不沿用${img}的画风和背景` : '', String(c.promptBlock || '').trim()].filter(Boolean).join('。');
  return who ? `${text}\n\n角色：${who}` : text;
}

// ---------- 配方：问后台这一次会用什么 ----------
async function createPlan({ first = false } = {}) {
  const r = createRecipe(), seq = ++createUi.planSeq;
  createUi.planErr = '';
  if (!r) { createUi.plan = null; return; }
  const ask = model => api('POST', '/api/create/plan', { recipe: r.id, scene: createUi.text, ...(model ? { model } : {}) });
  const bar = createBar(), cur = () => !createIsSite() && bar ? bar.model : '';
  try {
    let p = await ask(first ? '' : cur());
    if (seq !== createUi.planSeq) return;
    if (first) {
      // 刚选上：模型、比例、分辨率换成配方的；配方的模型本机没启用，就看现在选的能不能用
      const m = bar?.models.find(x => x.id === p.model || (x.profile && x.profile === p.profile));
      if (m && !createIsSite()) { drawBarSetModel(bar, m.id); createUi.use = m.id; if (p.resolution) bar.resolution = p.resolution; }
      if (bar) { bar.ratio = p.ratio; drawBarFit(bar); }
      createUi.siteRatio = p.ratio;
      if (!m && cur()) p = await ask(cur());
      if (seq !== createUi.planSeq) return;
    }
    createUi.plan = p;
  } catch (e) { if (seq !== createUi.planSeq) return; createUi.plan = null; createUi.planErr = e.message; }
}

// ---------- 画页面 ----------
async function pageCreate() {
  setNav('create');
  createPaint();
  const [models, videos, solids] = await Promise.all([
    loadDrawModels().then(d => d.models.filter(m => !m.noText2img), () => []), // sheets.js
    api('GET', '/api/draw/video-models').catch(() => []),
    api('GET', '/api/draw/3d-models').catch(() => []),
    placeOptions().then(o => { createUi.sites = o; }),
    createLoadTasks(),
    Promise.race([createLoadStatus(), new Promise(r => setTimeout(r, 800))]), // 查即梦第一次要几秒：不等，到了再补上提醒
  ]);
  const old = createUi.bar, same = (bar, l) => bar && bar.models.map(m => m.id).join() === l.map(m => m.id).join();
  if (!same(old, models)) {
    createUi.bar = drawBarState(models, { model: old?.model, ratio: old?.ratio || '16:9', need: { ratio: true, count: true }, params: ['negative', 'seed', 'steps', 'cfg', 'refWeight', 'refStart'],
      loraDefaults: () => createUi.plan?.loras || null, loraWord: () => createUi.plan ? '配方里' : '方案里' });
  }
  if (!same(createUi.vbar, videos)) createUi.vbar = drawBarState(videos, { model: createUi.vbar?.model, ratio: createUi.vbar?.ratio || '16:9', need: { ratio: true } });
  if (!same(createUi.mbar, solids)) createUi.mbar = drawBarState(solids, { model: createUi.mbar?.model });
  const use = createUi.use, kept = !!createUi.barKeep;
  createFitUse();
  createKeepBar(use);
  if (!createUi.ready) await createDropGone();
  if (createRecipe() && !createUi.plan) await createPlan({ first: !kept });
  createUi.ready = true;
  if (createUi.fitFrame && createImgUse() === 'frames') await createFrameRatio();
  createUi.fitFrame = false;
  if (createHere()) createPaint();
  createUi.items.forEach(createWatch);
  compareNext();
}
// 选着的模型在这台电脑上可能做不出来：缺文件、没装好、没登录。返回一句原因，没问题是 ''。只提醒，不拦（ComfyUI 可能开在别的电脑上）
function createTrouble(m) {
  if (!m || create3d() || createUi.kind === 'video') return '';
  if (/^jimeng:/.test(m.id)) return { nocli: '未安装即梦 CLI', login: '即梦未登录' }[creditsLast.jimeng?.state] || ''; // topbar.js
  const s = createUi.status[m.id];
  return s?.state === 'bad' ? s.text : '';
}
function createDirectOn() {
  view.querySelectorAll('[data-goservices]').forEach(b => b.onclick = e => { e.preventDefault(); findServices(b.dataset.goservices); }); // finder.js：展开并滚到那一行
  view.querySelectorAll('[data-godirect]').forEach(b => b.onclick = () => createUse(b.dataset.godirect));
}
async function createLoadStatus() {
  const [d] = await Promise.all([api('GET', '/api/draw/choices').catch(() => null), creditsLast.jimeng ? null : loadCredits(false, 'jimeng')]);
  createUi.status = Object.fromEntries((d?.choices || []).filter(c => c.kind === 'local' && c.status).map(c => [c.id, c.status]));
  createUi.logins = (d?.choices || []).filter(c => c.login && c.models3d?.length).map(c => ({ id: c.id, name: c.name, on: c.status?.state === 'on' }));
  const el = view.querySelector('[data-createdirect]');
  if (el) { el.innerHTML = createDirectHtml(createBar()?.models || []); createDirectOn(); }
  createPaintWarn();
}
function createPaintWarn() {
  const el = view.querySelector('[data-createwarn]'), why = !createIsSite() && createBar() ? createTrouble(drawBarModel(createBar())) : '';
  if (!el) return;
  el.hidden = !why;
  el.innerHTML = why ? `<p class="warn small">此模型可能无法生成：${esc(why)}。<a href="#/models">前往「模型」页处理</a></p>` : '';
}
// 选着的用不了了（换成视频、停用了模型）：换回上次用的，再没有就用第一个
function createFitUse() {
  if (!createBar()) return; // 模型还没读到：先不替用户选，读到了再说
  const models = createBar()?.models || [];
  const ok = v => v === 'site:*' || models.some(m => m.id === v) || createSites().some(([id]) => 'site:' + id === v);
  if (!ok(createUi.use)) {
    let last = ''; try { last = JSON.parse(localStorage.getItem(CREATE_USE) || '{}')[createUi.kind] || ''; } catch { /* 没记 */ }
    createUi.use = ok(last) ? last : (models.find(m => !createTrouble(m)) || models[0])?.id || (createSites()[0] ? 'site:' + createSites()[0][0] : 'site:*');
  }
  if (!createIsSite() && createBar() && createBar().model !== createUi.use) drawBarSetModel(createBar(), createUi.use);
}
// 「使用」下面的一行：还没有能直接生成的服务时，写去哪登录、填密钥；有了却还选着网站，给一个换过去的按钮
function createDirectHtml(models) {
  if (!createBar()) return '';
  const solid = create3d(), go = (t, id = '') => `<a href="#/models" data-goservices="${esc(id)}">${t}</a>`;
  if (!models.length) {
    if (createUi.kind === 'image') return '<p class="muted small">本机未启用出图模型，目前只能建立网站任务。<a href="#/models">前往「模型」页启用</a></p>';
    const c = solid && createUi.logins.find(x => !x.on);
    return `<p class="muted small">尚未启用可直接生成${solid ? ' 3D 模型' : '视频'}的服务，目前只能建立网站任务。${c ? `${go(`登录「${esc(c.name)}」`, c.id)}后可在此直接生成，使用会员积分；也可${go('填写其他服务的密钥')}` : go('前往「模型」页填写密钥')}</p>`;
  }
  if (!solid || !createIsSite()) return '';
  const m = models.find(x => createUi.logins.some(c => c.on && String(x.id).startsWith(c.id + ':'))) || models[0];
  return `<p class="muted small">当前选择的是网站任务：在网站生成后导入。<button type="button" class="btn small-btn" data-godirect="${esc(m.id)}">改为在此直接生成</button> ${esc(modelLabel(m, 'long'))}</p>`;
}
// 台面上的大图：刚做好的 > 选着的配方 > 视频的首帧 > 选着的角色 > 最近一张同类作品
function createStagePic() {
  const u = createUi, r = createRecipe(), c = createWho();
  if (u.shown) return { ...u.shown };
  if (r) { const l = createShow(); return l[u.show] || { src: recipeCover(r) }; }
  if (u.kind !== 'image' && createRefs()[0]) return { src: dataUrl(createRefs()[0]) };
  const l = createShow();
  if (l.length) return l[u.show] || l[0];
  const own = c && (allRefs(c).find(x => x.file === c.cover) || allRefs(c)[0]);
  if (own) return { src: dataUrl(`${c._dir}/${own.file}`) };
  const last = worksAll().filter(x => !x.it.discarded && (x.it.type === u.kind || x.it.type === 'image')).sort((a, b) => (b.it.type === u.kind) - (a.it.type === u.kind) || byNew(a.it, b.it)).map(({ it }) => it.type === 'image' ? it.file : it.poster).find(Boolean); // drafts.js
  return { src: last ? dataUrl(last) : '' };
}
// 轮播：自由创作时放收藏的和打了高分的（弃用的不放），选着配方时放这个配方打分最高的几张。一共最多 CREATE_SHOW 张
const CREATE_SHOW = 8, CREATE_SHOW_MS = 9000;
function createShow() {
  const u = createUi, r = createRecipe();
  const made = (type, ok = () => true) => worksAll().filter(x => !x.it.discarded && x.it.type === type && ok(x.it)).sort((a, b) => byNew(a.it, b.it)).map(({ it }) => ({ it, rel: it.file, src: dataUrl(it.file), name: it.prompt?.slice(0, 40) || '' }));
  if (u.kind !== 'image' && createRefs()[0]) return []; // 选了首帧、参考图：主画面放那张
  if (u.kind === 'video') return made('video').slice(0, CREATE_SHOW).map(x => ({ ...x, video: true }));
  if (u.kind === '3d') return made('3d', it => canView3d(it.file)).slice(0, CREATE_SHOW).map(x => ({ ...x, solid: true, file: x.rel }));
  if (!r && u.who) { // 选了角色：角色的封面打头，后面是画了这个角色的作品
    const c = createWho(), own = c && (allRefs(c).find(x => x.file === c.cover) || allRefs(c)[0]);
    return [...(own ? [{ src: dataUrl(`${c._dir}/${own.file}`), name: c.name }] : []), ...made('image', it => it.characters.includes(u.who)).sort((a, b) => FAV.has(b.rel) - FAV.has(a.rel))].slice(0, CREATE_SHOW);
  }
  const good = (r ? [r] : createRecipes()).flatMap(x => (x.runs || []).filter(y => y.file && y.pick !== 'drop' && (y.pick === 'best' || (myScore(y) ?? 0) >= (r ? 1 : 8))).map(y => ({ rel: `${x._dir}/${y.file}`, n: (y.pick === 'best' ? 20 : 0) + (myScore(y) ?? 0), at: String(y.date || ''), name: recipeName(x) })))
    .sort((a, b) => b.n - a.n || b.at.localeCompare(a.at));
  if (!r) { // 收藏的排前面，和高分的隔着放；同一个配方最多两张，免得全是一种画风
    const bad = new Set(worksAll().filter(x => x.it.discarded).map(x => x.it.file)), n = {}, top = good.filter(x => (n[x.name] = (n[x.name] || 0) + 1) <= 2), fav = (LIB.favorites || []).map(f => f.path).filter(f => /\.(png|jpe?g|webp)$/i.test(f) && !bad.has(f)).reverse().map(rel => ({ rel, name: '收藏' }));
    good.length = 0;
    for (let i = 0; i < Math.max(fav.length, top.length); i++) good.push(...[fav[i], top[i]].filter(Boolean));
  }
  const cover = r && recipeCover(r), l = [...new Map(good.map(x => [x.rel, { src: dataUrl(x.rel), rel: x.rel, name: x.name }])).values()];
  if (cover) { const i = l.findIndex(x => x.src === cover); l.unshift(i < 0 ? { src: cover, name: recipeName(r) } : l.splice(i, 1)[0]); } // 配方的封面打头，和小图条上的是同一张
  return (l.length ? l : made('image')).slice(0, CREATE_SHOW); // 还没有收藏和高分的：放最近的作品
}
let createShowTimer = 0;
function createShowGo(i) {
  const l = createShow();
  if (!l.length) return;
  createUi.show = (i + l.length) % l.length;
  createPaintStage();
  if (createUi.kind === 'image') for (const d of [1, l.length - 1]) new Image().src = l[(createUi.show + d) % l.length].src; // 前后两张先读好
}
// 现在该不该自己换：页面看不见、正在写描述、开着窗口或选项、正在生成时都停住
const createShowHold = () => createUi.still || pageUnseen() || !!view.querySelector('.stage.developing, .create-page.tray, [data-createpop]:not([hidden]), .stage-in:focus-within, [data-createrecent]:hover') || !!document.querySelector('dialog[open]');
function createPaintShow() {
  const box = view.querySelector('[data-createshow]'), u = createUi, all = createShow(), l = u.shown ? [] : all, auto = u.kind === 'image', key = l.map(x => x.src).join() + u.still; // 视频放完一遍才换；3D 不自己换，免得反复读大文件
  clearTimeout(createShowTimer);
  if (!box) return;
  if (u.show >= all.length) u.show = 0;
  const nav = all.length > (u.shown ? 0 : 1), solid = create3d() || !!u.shown?.solid;
  box.closest('.stage').classList.toggle('can-nav', nav);
  box.closest('.stage').classList.toggle('by-arrow', solid); // 3D 要拖着转，只有箭头和圆点能换
  box.hidden = l.length < 2;
  if (box.hidden) { box.innerHTML = ''; box._key = ''; return; }
  if (box._key !== key) {
    box._key = key;
    box.innerHTML = `${u.kind === '3d' ? '' : `<button type="button" class="show-play" data-showplay title="${u.still ? '继续轮播' : '暂停轮播'}" aria-label="${u.still ? '继续轮播' : '暂停轮播'}">${cineIcon(u.still ? 'play' : 'pause', 16)}</button>`}${l.map((x, i) => `<button type="button" class="show-dot" data-showto="${i}" title="${esc(x.name || '')}" aria-label="第 ${i + 1} 张，共 ${l.length} 张"><i></i></button>`).join('')}`;
    const play = box.querySelector('[data-showplay]');
    if (play) play.onclick = () => { u.still = !u.still; try { localStorage.setItem(CREATE_STILL, u.still ? '1' : ''); } catch { /* 不记 */ } createPaintShow(); box.querySelector('[data-showplay]').focus(); };
    box.querySelectorAll('[data-showto]').forEach(b => b.onclick = () => createShowGo(+b.dataset.showto));
  }
  box.querySelectorAll('[data-showto]').forEach((b, i) => b.setAttribute('aria-current', i === u.show));
  const tick = () => { if (!createHere() || !box.isConnected) return; if (createShowHold()) createShowTimer = setTimeout(tick, 2000); else createShowGo(u.show + 1); };
  if (!u.still && auto) createShowTimer = setTimeout(tick, CREATE_SHOW_MS);
}
// 点主画面的左半边、右半边（或两边的箭头）：换上一张、下一张；3D 只认箭头。看着刚做好的那张时，先回到轮播
function createShowStep(d) {
  const u = createUi;
  if (!createShow().length) return;
  if (u.shown) { u.shown = null; createShowGo(u.show); createPaintLive(); } else createShowGo(u.show + d);
}
// 3D 模型直接在主画面上转：能拖着转、滚轮缩放。同一层里留三个：正在看的、前一个、后一个（.parked，挪到画面外，不画）。
// 换的时候旧的留到新的能看了再换下，中间只显示进度圈，不放预览图（预览图可能是白底的）
async function createStage3d(el, pic, done) {
  const file = pic.file, mine = () => el.isConnected && el._want === file;
  el._want = file;
  const wait = (on, f = 0) => {
    let w = el.querySelector('.stage-wait');
    if (!on) return w?.remove();
    if (!w) { el.insertAdjacentHTML('beforeend', '<div class="stage-wait" role="img" aria-label="正在加载 3D 模型"><svg class="stage-ring" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28"/><circle cx="32" cy="32" r="28" pathLength="100"/></svg></div>'); w = el.lastElementChild; }
    w.querySelector('circle + circle').setAttribute('stroke-dasharray', `${Math.max(4, Math.round(f * 100))} 100`);
  };
  const note = t => { wait(false); el.querySelectorAll('.stage-3d').forEach(v => v.classList.add('parked')); el.insertAdjacentHTML('beforeend', `<p class="stage-note muted">${esc(t)}</p>`); };
  const get = x => {
    let v = [...el.querySelectorAll('.stage-3d')].find(v => v._file === x.file);
    if (v) return v;
    v = make3d(x.it || { file: x.file, poster: true }, () => {}, true); // model3d.js
    v._file = x.file; v.classList.add('stage-3d', 'parked'); v.setAttribute('disable-pan', ''); v.setAttribute('loading', 'eager'); v.removeAttribute('auto-rotate');
    v._ready = new Promise(ok => {
      v.addEventListener('load', () => { v._ok = true; ok(true); }, { once: true });
      v.addEventListener('error', e => { if (e.detail?.type === 'loadfailure') ok(false); });
    });
    v.addEventListener('progress', e => { v._done = e.detail.totalProgress; if (el._want === x.file && !v._ok) wait(true, v._done); });
    el.append(v);
    return v;
  };
  el.querySelector('.stage-note')?.remove();
  done();
  wait(true);
  try { await loadViewer3d(file); } catch (e) { if (mine()) note(e.message); return; }
  if (!mine()) return;
  const v = get(pic);
  if (!v._ok) wait(true, v._done);
  const ok = await v._ready;
  if (!mine()) return;
  if (!ok) { v.remove(); return note('无法显示此模型，可在「作品」页下载'); }
  wait(false);
  el.querySelectorAll('.stage-3d').forEach(x => x.classList.toggle('parked', x !== v));
  el.classList.add('loaded');
  createSpin();
  if (pic.it && !pic.it.poster) requestAnimationFrame(() => requestAnimationFrame(() => { if (mine()) snap3d(v, pic.it); })); // 露出来以后才截得到
  // 前后两个先读好，一个一个来；正在生成时不读，把显卡让出来
  const l = createUi.shown ? [] : createShow().filter(x => x.solid), at = l.findIndex(x => x.file === file), near = at < 0 ? [] : [...new Set([l[(at + 1) % l.length], l[(at + l.length - 1) % l.length]])].filter(x => x.file !== file);
  el.querySelectorAll('.stage-3d').forEach(x => { if (x !== v && !near.some(n => n.file === x._file)) x.remove(); });
  for (const x of near) { if (!mine() || createBusy3d() || !await loadViewer3d(x.file).then(() => true, () => false) || !mine()) return; await get(x)._ready; }
}
const createBusy3d = () => createUi.items.some(x => x.state === 'running') || toolUi.jobs.some(toolBusy);
const createSpin = () => { const on = !matchMedia('(prefers-reduced-motion: reduce)').matches && !createBusy3d(); view.querySelectorAll('.stage-3d').forEach(v => v.toggleAttribute('auto-rotate', on && !v.classList.contains('parked'))); };
function createPaintStage() {
  createPaintShow();
  const box = view.querySelector('[data-createstage]'), pic = createStagePic();
  if (!box) return;
  const root = box.closest('.create-page'), key = pic.src + (pic.video ? 'v' : ''), glow = pic.solid ? (pic.it || draftItemOf(pic.file).it)?.poster : '', same = pic.solid && box.querySelector('.stage-pic.solids:last-child');
  if (box._key === key) return;
  box._key = key;
  const old = [...box.children].filter(x => x !== same), el = same || document.createElement('div');
  if (!same) el.className = `stage-pic ${pic.fresh ? 'fresh' : ''} ${pic.solid ? 'solids' : ''}`;
  if (!same) el.innerHTML = !pic.src || pic.solid ? '' : pic.video ? `<video src="${esc(pic.src)}" autoplay muted playsinline></video>` : `<img class="stage-blur" src="${esc(thumbOf(pic.src))}" alt=""><img class="stage-main" src="${esc(pic.src)}" alt="">`;
  if (!same) box.append(el); // 3D 换 3D 用同一层：挪动位置会重新读模型
  const done = () => { el.classList.add('in'); setTimeout(() => old.forEach(x => x.remove()), 700); };
  const im = el.querySelector('.stage-main');
  // 竖图放进横台面：整张放下，两边用虚化的同一张图
  if (im) im.decode().then(() => { const k = im.naturalWidth / im.naturalHeight, w = box.clientWidth / box.clientHeight; if (k < w * 0.62 || pic.fresh) im.classList.add('whole'); done(); }, done); else if (pic.solid) createStage3d(el, pic, done); else done();
  const vid = el.querySelector('video');
  if (vid) vid.onended = () => { if (createShow().length > 1 && !createUi.shown && !createShowHold()) createShowGo(createUi.show + 1); else vid.play().catch(() => {}); };
  cineTone(pic.video ? '' : pic.solid ? (glow ? thumbUrl(glow) : '') : thumbOf(pic.src)).then(c => { if (box._key === key) { if (c) root.style.setProperty('--tone', c); else root.style.removeProperty('--tone'); } });
}
// 台面上的进度：最近发出、还没结束的那一条；刚做好的给几个接着做的按钮。完整的列表在下面「待处理」
function createPaintLive() {
  const box = view.querySelector('[data-createlive]'), u = createUi;
  if (!box) return;
  const it = u.items.find(x => !['done', 'failed'].includes(x.state)), run = it && ['running', 'quoting', 'loggingin'].includes(it.state);
  createSpin();
  box.closest('.stage').classList.toggle('developing', !!it && it.state === 'running');
  box.closest('.stage').classList.toggle('revealed', !it && !!u.shown);
  const b = (act, html, cls = '', tip = '') => `<button type="button" class="stage-act ${cls}" data-live="${act}" title="${esc(tip)}">${html}</button>`;
  if (it?.group) box.innerHTML = `<span class="stage-state">对比 ${compareOf(it.group).length} 个模型</span>${b('below', '查看')}`;
  else if (it) {
    const f = it.state === 'running' ? drawProgressCalc(it.progress).f : null, n = f == null ? '' : Math.round(f * 100);
    box.innerHTML = `${run ? `<svg class="stage-ring ${f == null ? 'spin' : ''}" viewBox="0 0 64 64" role="img" aria-label="${n === '' ? '进行中' : `已完成 ${n}%`}"><circle cx="32" cy="32" r="28"/><circle cx="32" cy="32" r="28" pathLength="100" stroke-dasharray="${f == null ? 25 : n} 100"/>${n === '' ? '' : `<text x="32" y="38">${n}</text>`}</svg>` : ''}
      <span class="stage-state">${{ running: '生成中', quoting: '报价中', loggingin: '等待登录', login: '需要登录即梦', quote: '确认后开始计费', held: '等待确认' }[it.state] || ''}</span>${it.state === 'quote' && it.quote?.privacy ? `<span class="small" title="${esc(it.quote.privacy.why)}">${esc(it.quote.privacy.text)}</span>` : ''}
      ${it.state === 'quote' ? b('approve', `${cineIcon('coin')}${esc(drawPriceLabel(it.quote))}`, 'main') + b('drop', '取消', '', '尚未计费，取消不产生费用') : it.state === 'login' ? b('login', '登录即梦', 'main') + b('drop', '取消') : it.state === 'running' && it.online ? '' : b('drop', it.state === 'running' ? '停止' : '取消')}`;
  } else if (u.shown) box.innerHTML = `${u.shown.video || u.shown.solid ? '' : b('fav', cineIcon('heart'), FAV.has(u.shown.file) ? 'on' : '', FAV.has(u.shown.file) ? '取消收藏' : '收藏')}${b('open', '查看详情')}${b('clear', cineIcon('x'), '', '返回')}`;
  else box.innerHTML = '';
  const act = { approve: () => createApprove(it), drop: () => createDrop(it), login: () => createLogin(it), below: () => createTray(true),
    clear: () => { u.shown = null; createPaintStage(); createPaintLive(); }, open: async () => { const f = u.shown.file; if (!draftItemOf(f).it) await createLoadTasks(); if (draftItemOf(f).it) draftInfo(f); else toast('找不到这件作品，可能已删除或移动'); },
    fav: async () => { await setFav(u.shown.file, !FAV.has(u.shown.file)); createPaintLive(); } };
  box.querySelectorAll('[data-live]').forEach(e => e.onclick = () => act[e.dataset.live]());
}
// 做好了：结果显影到台面上
function createReveal(it) {
  const f = it.files?.[0];
  if (!f || (it.solid && !canView3d(f)) || it.group || !createUi.items.includes(it)) return;
  createUi.shown = { file: f, src: dataUrl(f), video: !!it.video, solid: !!it.solid, fresh: true };
  createPaintStage(); createPaintLive();
}
// 输入框下面一行：现在用的设置。点哪一项，选项就在它上方展开（createPop）；和配方不一样的变黄
function createPaintSum() {
  const box = view.querySelector('[data-createsum]'), u = createUi, bar = createBar();
  if (!box) return;
  const m = !createIsSite() && bar ? drawBarModel(bar) : null, c = m ? drawBarCaps(m) : null, diff = m ? drawBarChanges(bar) : [], solid = create3d(), mesh = createMesh();
  const b = (sec, html, tip, ch = false) => `<button type="button" data-pane="${sec}" class="${ch ? 'changed' : ''}" title="${esc(tip)}${ch ? '（与配方不同）' : ''}" aria-label="${esc(tip)}">${html}</button>`;
  const name = m ? modelLabel(m) : u.use === 'site:*' ? u.other.trim() || '其他网站' : createIsSite() ? u.sites.find(([id]) => 'site:' + id === u.use)?.[1] || '网站' : '读取中…';
  const ratio = solid ? '' : createIsSite() ? u.siteRatio : bar?.ratio, refs = createRefs().length + (createRecipe() ? u.plan?.refs?.length || 0 : 0), rest = diff.filter(x => x !== '比例' && x !== '分辨率');
  box.innerHTML = b('use', `${cineIcon(!m ? 'globe' : c.local ? 'chip' : 'cloud')}<span class="sum-name">${esc(name)}</span>`, `${!m ? '在网站完成' : c.local ? '本机，免费' : '在线，先报价'}：${name}`)
    + (mesh ? b('mesh', `${meshPic(mesh.now, 20)}${MESH_3D[mesh.now].name}`, `${MESH_3D[mesh.now].name}：${MESH_3D[mesh.now].tip}`) : '')
    + (ratio ? b('ratio', `${ratioBox(ratio, 18)}${esc(ratio)}`, `比例 ${ratio}`, diff.includes('比例')) : '') + (m && !c.local && c.resolutions?.length ? b('res', esc(bar.resolution), `分辨率 ${bar.resolution}`, diff.includes('分辨率')) : '')
    + (m && c.durations ? b('dur', `${cineIcon('clock', 16)}${bar.duration} 秒`, `时长 ${bar.duration} 秒`) : '') + (m && c.textures ? b('tex', esc(c.textures.find(t => t.id === bar.texture)?.name || ''), '贴图') : '')
    + (m && u.kind === 'image' ? b('count', `×${bar.count}`, `${bar.count} 张`) : '') + (u.kind === 'image' && !createRecipe() && (LIB.characters || []).length ? b('who', `${cineIcon('who', 16)}${createWho() ? `<span class="sum-name">${esc(createWho().name)}</span>` : ''}`, createWho() ? `角色：${createWho().name}` : '选择角色') : '') + b('refs', `${cineIcon('image', 16)}${refs || '+'}`, refs ? `图片 ${refs} 张` : solid || u.kind === 'video' ? '添加图片' : '添加参考图') + (rest.length ? b('bar', `改了 ${rest.length} 项`, rest.join('、'), true) : '')
    + `<button type="button" class="sum-all" data-pane="" title="全部设置" aria-label="全部设置" aria-controls="create-pane">${cineIcon('tune')}</button>`;
  const root = box.closest('.create-page'), on = root.classList.contains('pane');
  const pop = view.querySelector('[data-createpop]')?.dataset.sec || '';
  box.querySelectorAll('[data-pane]').forEach(e => {
    const sec = e.dataset.pane, near = sec && sec !== 'bar';
    e.setAttribute('aria-expanded', near ? sec === pop : on);
    e.onclick = near ? () => createPop(view.querySelector('[data-createpop]').dataset.sec === sec ? '' : sec) : () => { createPop(''); createPane(sec, !(root.classList.contains('pane') && !sec)); };
  });
}
// 点「现在的设置」里的一项：选项在它上方展开，点一个就生效、收起。选项照面板里的那一组画，点了也交给面板那边，只有一份逻辑；
// 参考图是把面板里的那一段整个搬过来，收起时搬回去
const CREATE_POP = { use: '.opts-use', mesh: '.opts-mesh', ratio: '.opts-ratio', res: '.opts-res', dur: '.opts-dur', tex: '.opts-tex', count: '.opts-count', who: '.opts-who' };
function createPop(sec, focus = true) {
  const box = view.querySelector('[data-createpop]');
  if (!box) return;
  const was = box.dataset.sec, refs = view.querySelector('[data-createrefs]');
  if (was === 'refs') view.querySelector('[data-createbar]').before(refs);
  box.dataset.sec = sec; box.hidden = !sec; box.innerHTML = ''; box.className = `sum-pop pop-${sec}`;
  view.querySelectorAll('[data-createsum] [data-pane]').forEach(e => { if (e.dataset.pane && e.dataset.pane !== 'bar') e.setAttribute('aria-expanded', e.dataset.pane === sec); });
  const btn = view.querySelector(`[data-createsum] [data-pane="${sec || was}"]`);
  if (!sec) { if (was && focus) btn?.focus({ preventScroll: true }); return; }
  if (sec === 'refs') box.append(refs);
  else {
    const from = view.querySelector(`.pane-body ${CREATE_POP[sec]}`), list = from?.querySelector('.opts-list');
    if (!list) return createPop('');
    const el = from.cloneNode(false); el.append(list.cloneNode(true)); box.append(el);
    if (sec === 'use' && view.querySelector('.pane-body [data-compare]')) { const c = document.createElement('button'); c.type = 'button'; c.className = 'btn'; c.textContent = '对比模型…'; c.onclick = () => { createPop('', false); compareOpen(); }; box.append(c); }
    el.onclick = e => {
      const v = e.target.closest('[data-opt]')?.dataset.opt;
      if (v === undefined) return;
      createPop('', false);
      list.querySelector(`[data-opt="${CSS.escape(v)}"]`)?.click();
      if (v === 'site:*') return createPane('use', true); // 还要填网站名称
      requestAnimationFrame(() => requestAnimationFrame(() => view.querySelector(`[data-createsum] [data-pane="${sec}"]`)?.focus({ preventScroll: true })));
    };
  }
  // 对着点的那一项，靠边时往里收
  const wrap = box.offsetParent, r = btn.getBoundingClientRect(), w = wrap.getBoundingClientRect(), left = Math.max(0, Math.min(r.left - w.left - 8, w.width - box.offsetWidth));
  box.style.left = left + 'px'; box.style.setProperty('--tip', Math.round(r.left + r.width / 2 - w.left - left) + 'px');
  box.scrollTop = 0;
  box.querySelector('[aria-pressed=true], button')?.focus({ preventScroll: true });
  box.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
}
document.addEventListener('pointerdown', e => {
  if (!createHere() || document.querySelector('dialog[open]')) return;
  const pop = view.querySelector('[data-createpop]');
  if (pop && !pop.hidden && !e.target.closest('[data-createpop], [data-createsum]')) createPop('', false);
  if (createUi.recent && !e.target.closest('.recent-box')) createRecentOpen(false);
  if (createUi.tray && e.target.closest('.stage') && !e.target.closest('[data-createrecent]')) createTray(false);
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !createHere() || document.querySelector('dialog[open]')) return;
  if (view.querySelector('[data-createpop]')?.dataset.sec) createPop(''); else if (createUi.recent) { createRecentOpen(false); view.querySelector('[data-recentbtn]')?.focus(); } else if (createUi.tray) { createTray(false); view.querySelector('[data-traybtn]')?.focus(); }
});
// 「待处理」收在左上角的一个按钮里，点开浮在台面上，不占页面的高度
function createTray(on) {
  if (on) createRecentOpen(false);
  createUi.tray = on;
  view.querySelector('.create-page')?.classList.toggle('tray', on);
  view.querySelector('[data-traybtn]')?.setAttribute('aria-expanded', on);
}
function createPane(sec, on) {
  const root = view.querySelector('.create-page');
  cinePanel(root, 'make', on); // 平时收着，每一项都能就近改；要看全部才打开
  if (!on) return;
  const body = root.querySelector('.pane-body'), to = { use: '[data-createusebox]', ratio: '.opts-ratio', res: '.opts-res', dur: '.opts-dur', tex: '.opts-tex', count: '.opts-count', refs: '[data-createrefs]', bar: '[data-createbar]' }[sec], el = to && body.querySelector(to);
  if (el) { body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - 8; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
  if (!cineWide()) root.querySelector('.pane-box [data-paneclose]').focus({ preventScroll: true });
}
async function createPickRecipe(id) {
  const u = createUi;
  if (u.recipe === id) return;
  u.recipe = id; u.plan = null; u.shown = null; u.show = 0;
  if (createBar()) { createBar().loras = {}; createBar().added = []; }
  createPaintStage();
  await createPlan({ first: true });
  if (createHere()) createPaint();
}
const createRecipes = () => (LIB.recipes || []).filter(x => !isConvert(x) && (x.versions || []).length);
function createPaint() {
  const u = createUi, r = createRecipe(), video = u.kind === 'video', solid = create3d(), models = createBar()?.models || [], mesh = createMesh(), old = view.querySelector('.create-page');
  const opt = (v, n, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(n)}</option>`;
  const kind = (v, t) => `<button type="button" class="chip ${u.kind === v ? 'on' : ''}" data-createkind="${v}" aria-pressed="${u.kind === v}" aria-label="${t}">${cineIcon(v)}<span>${t}</span></button>`;
  const recipes = video || solid ? [] : createRecipes(), noScene = r && u.plan && !u.plan.scenable, pane = old ? old.classList.contains('pane') : cinePanelOpen('make', Infinity);
  const keep = old && { scroll: old.querySelector('.pane-body')?.scrollTop || 0, strip: old.querySelector('.stage-strip')?.scrollLeft || 0, stage: old.querySelector('[data-createstage]'), show: old.querySelector('[data-createshow]'), tone: old.style.getPropertyValue('--tone') };
  const chars = (LIB.characters || []), face = c => { const f = allRefs(c).find(x => x.file === c.cover) || allRefs(c)[0]; return f ? thumbUrl(`${c._dir}/${f.file}`) : ''; };
  view.innerHTML = `<div class="create-page ${pane ? 'pane' : ''} ${u.tray ? 'tray' : ''}"><h1 class="vh">创作</h1>
    <div class="create-form">
    <section class="stage" aria-label="描述和生成"><div class="stage-pics" data-createstage></div><button type="button" class="stage-nav prev" data-stagenav="-1" title="上一个" aria-label="上一个">${cineIcon('left', 28)}</button><button type="button" class="stage-nav next" data-stagenav="1" title="下一个" aria-label="下一个">${cineIcon('right', 28)}</button>
      <div class="stage-top"><div class="stage-recent" data-createrecent></div><div class="stage-kinds" role="group" aria-label="类型">${kind('image', '图片')}${kind('video', '视频')}${kind('3d', '3D 模型')}</div></div>
      <div class="stage-foot">
        <div class="stage-live swipe-skip" data-createlive role="status"></div>
        <div class="stage-show swipe-skip" role="group" aria-label="轮播" data-createshow hidden></div>
        ${recipes.length ? `<label class="stage-name" title="选择配方"><span class="vh">配方</span><select data-createrecipe><option value="">自由创作</option>${recipes.map(x => opt(x.id, recipeName(x), u.recipe)).join('')}</select></label>
        <div class="stage-strip swipe-skip" role="group" aria-label="配方"><button type="button" data-recipe="" class="none" aria-pressed="${!r}" title="自由创作，不使用配方" aria-label="自由创作，不使用配方">${cineIcon('plus')}</button>${recipes.map(x => `<button type="button" data-recipe="${esc(x.id)}" aria-pressed="${u.recipe === x.id}" title="${esc(recipeName(x))}" aria-label="配方：${esc(recipeName(x))}">${recipeCover(x) ? `<img src="${thumbOf(recipeCover(x))}" ${LAZY} alt="">` : `<span>${esc(recipeName(x).slice(0, 4))}</span>`}</button>`).join('')}</div>`
    : `<div class="stage-name"><b>${video ? '视频' : solid ? '3D 模型' : '自由创作'}</b></div>`}
        ${u.swapped ? '<p class="warn small">原来使用的模型在本机未启用，已换成其他模型，请核对设置。</p>' : ''}
        <div data-createwarn hidden></div>
        <div data-createdirect>${createDirectHtml(models)}</div>
        ${noScene ? '<p class="warn small">此配方没有单独的画面段落，描述不会生效，将按配方原样生成。</p>' : ''}
        <div class="stage-in"><textarea data-createtext rows="1" aria-label="描述" title="Ctrl + Enter：提交" placeholder="${r ? '换成什么画面？可不填' : solid ? '描述物体，或添加图片' : video ? '描述主体、动作和镜头' : '想画什么？'}">${esc(u.text)}</textarea><span data-creategobox></span></div>
        <p class="err small" data-createerr hidden></p>
        <div class="sum-wrap"><div class="sum-pop" data-createpop data-sec="" hidden></div><div class="stage-sum swipe-skip" data-createsum></div></div>
      </div></section>
    ${cinePanelHtml('create-pane', '设置', `
      <div class="pane-sec" data-createusebox><label>模型 <select data-createuse>${modelOptions(models, { selected: m => m.id === u.use })}<optgroup label="在网站完成">${createSites().map(([id, n]) => opt('site:' + id, n, u.use)).join('')}${opt('site:*', '其他网站…', u.use)}</optgroup></select></label>
        ${u.use === 'site:*' ? `<label class="small">网站名称 <input data-createother maxlength="60" value="${esc(u.other)}" ${solid ? 'placeholder="例如 Tripo、Meshy"' : ''}></label>` : ''}
        ${mesh ? `<label>类型 <select data-createmesh>${Object.entries(MESH_3D).map(([f, x]) => `<option value="${f}" ${f === mesh.now ? 'selected' : ''}>${x.name}：${x.tip}</option>`).join('')}</select></label>` : ''}
        ${models.length > 1 && !createIsSite() ? '<button type="button" class="btn" data-compare title="同一段描述交给几个模型，先看合计报价，确认后再生成，并排挑选">对比模型…</button>' : ''}</div>
      ${!r && chars.length ? `<div class="pane-sec"><label>角色 <select data-createwho><option value="">不指定</option>${chars.map(c => opt(c.id, c.name, u.who)).join('')}</select></label></div>` : ''}
      <div class="pane-sec" data-createrefs></div>
      <div class="pane-sec" data-createbar></div>
      <details class="create-preview" ${u.preview ? 'open' : ''} ${solid ? 'hidden' : ''}><summary class="small">查看完整提示词</summary><div class="task-prompt-full small" data-createprompt></div></details>`)}
    </div>
    <div class="create-below" id="create-tray" role="region" aria-label="待处理"><section data-tooljobs></section><section data-createitems></section></div></div>`;
  const root = view.querySelector('.create-page');
  // 重画不闪：台面上的大图、主色、滚动位置接着用
  if (keep) { if (keep.stage) root.querySelector('[data-createstage]').replaceWith(keep.stage); if (keep.show) { root.querySelector('[data-createshow]').replaceWith(keep.show); } if (keep.tone) root.style.setProperty('--tone', keep.tone); }
  const on = (sel, ev, fn) => { const el = view.querySelector(sel); if (el) el[ev] = fn; };
  // 模型列表：平时只显示选着的，点开再选
  const cur = models.find(m => m.id === u.use), useIcon = v => v.startsWith('site:') ? 'globe' : models.some(m => m.id === v && drawBarCaps(m).local) ? 'chip' : 'cloud';
  const use = pickTiles(view.querySelector('[data-createuse]'), { title: '模型', cls: 'opts-use', draw: o => `${cineIcon(useIcon(o.value))}<span>${esc(o.textContent.trim())}</span>` });
  use.querySelector('h3').remove();
  const fold = document.createElement('details');
  fold.className = 'use-fold'; fold.open = !!u.useOpen;
  fold.innerHTML = `<summary><span class="use-now">${cineIcon(useIcon(u.use))}<span><small>模型</small>${esc(cur ? modelLabel(cur, 'long') : view.querySelector('[data-createuse]').selectedOptions[0]?.textContent || '读取中…')}</span></span><span class="use-tag">${!models.length && !u.use ? '' : u.use.startsWith('site:') ? '网站' : useIcon(u.use) === 'chip' ? '免费' : '先报价'}</span></summary>`;
  fold.append(use.querySelector('.opts-list')); use.prepend(fold);
  fold.ontoggle = () => { u.useOpen = fold.open; };
  pickTiles(view.querySelector('[data-createmesh]'), { title: '类型', cls: 'opts-mesh tiles', draw: o => `${meshPic(o.value)}<b>${MESH_3D[o.value].name}</b><small>${MESH_3D[o.value].word}</small>` });
  pickTiles(view.querySelector('[data-createwho]'), { title: '角色', cls: 'opts-who', draw: o => { const c = byId(chars, o.value), f = c && face(c); return `${f ? `<img src="${f}" ${LAZY} alt="">` : `<i>${cineIcon(c ? 'who' : 'x')}</i>`}<span>${esc(o.textContent)}</span>`; } });
  view.querySelectorAll('[data-createkind]').forEach(b => b.onclick = () => { if (u.kind === b.dataset.createkind) return; u.kind = b.dataset.createkind; u.use = ''; u.swapped = false; u.shown = null; u.show = 0; createFitUse(); createPaint(); });
  const fit = el => { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 160) + 'px'; };
  on('[data-createtext]', 'oninput', e => { u.text = e.target.value; fit(e.target); createPaintGo(); createPreviewSoon(); });
  on('[data-createtext]', 'onkeydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); view.querySelector('[data-creatego]:not(:disabled)')?.click(); } });
  fit(view.querySelector('[data-createtext]'));
  on('[data-createrecipe]', 'onchange', e => createPickRecipe(e.target.value));
  view.querySelectorAll('[data-recipe]').forEach(b => b.onclick = () => createPickRecipe(b.dataset.recipe));
  on('[data-createwho]', 'onchange', e => { u.who = e.target.value; u.noWhoRef = false; u.shown = null; u.show = 0; createPaint(); });
  on('[data-createother]', 'oninput', e => { u.other = e.target.value; createPaintGo(); });
  view.querySelectorAll('[data-paneclose]').forEach(b => b.onclick = () => { createPane('', false); view.querySelector('.sum-all')?.focus({ preventScroll: true }); });
  const stage = view.querySelector('.stage'), side = e => { const q = stage.getBoundingClientRect(); return e.clientX < q.left + q.width / 2 ? -1 : 1; };
  let down = null; // 拖着转 3D 松手时也会来一下 click：手指、鼠标挪过的不算点
  const arrows = () => stage.classList.contains('by-arrow');
  cineSwipe(stage, d => { if (!arrows()) createShowStep(d); });
  stage.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, shut: u.tray || u.recent || !!view.querySelector('[data-createpop]')?.dataset.sec }; }, true); // 收起弹出的选项、待处理的那一下不换图
  stage.addEventListener('click', e => {
    if (!e.target.matches('.stage, .stage-top, .stage-pic, .stage-pics, .stage-pic > *')) return;
    if (arrows() || !down || down.shut || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    createShowStep(side(e));
  });
  stage.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') stage.dataset.side = arrows() || e.target.closest('.stage-foot, .stage-kinds, .stage-recent') ? '' : side(e); });
  stage.addEventListener('pointerleave', () => { stage.dataset.side = ''; });
  view.querySelectorAll('[data-stagenav]').forEach(b => b.onclick = () => createShowStep(+b.dataset.stagenav));
  createDirectOn();
  on('[data-compare]', 'onclick', compareOpen); // create-compare.js
  on('[data-createuse]', 'onchange', e => createUse(e.target.value));
  on('[data-createmesh]', 'onchange', e => createUse(mesh.to[e.target.value]));
  on('.create-preview', 'ontoggle', e => { u.preview = e.target.open; if (u.preview) { createPreview(); if (createRecipe()) createPlan().then(createPreview); } });
  const form = view.querySelector('.create-form'), files = l => [...l].filter(f => f.type.startsWith('image/'));
  form.ondragover = e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
  form.ondrop = e => { const fs = files(e.dataTransfer?.files || []); if (fs.length) { e.preventDefault(); createAddRefs(fs); } };
  createPaintGo();
  createPaintWarn();
  toolJobsPaint(); // tool-jobs.js
  createPaintItems();
  const strip = view.querySelector('.stage-strip'), now = strip?.querySelector('[aria-pressed=true]');
  if (strip) { strip.scrollLeft = keep?.strip || 0; if (now && (now.offsetLeft < strip.scrollLeft || now.offsetLeft + now.offsetWidth > strip.scrollLeft + strip.clientWidth)) strip.scrollLeft = now.offsetLeft - strip.clientWidth / 2 + now.offsetWidth / 2; }
  if (keep) view.querySelector('.pane-body').scrollTop = keep.scroll;
  document.onpaste = e => { const fs = files(e.clipboardData?.files || []); if (fs.length && !document.querySelector('dialog[open]') && !e.target.closest?.('#chat')) { e.preventDefault(); createAddRefs(fs); } };
}
async function createUse(v) {
  const u = createUi;
  u.use = v; u.swapped = false;
  try { localStorage.setItem(CREATE_USE, JSON.stringify({ ...JSON.parse(localStorage.getItem(CREATE_USE) || '{}'), [u.kind]: v })); } catch { /* 不记 */ }
  if (!createIsSite()) drawBarSetModel(createBar(), v);
  if (createRecipe()) await createPlan();
  if (createHere()) createPaint();
}
// 参考图一行、出图条（或网站任务的比例和按钮）：打字时只重画这里，输入框不丢焦点
function createPaintGo() {
  const u = createUi, r = createRecipe(), box = view.querySelector('[data-createbar]'), goBox = view.querySelector('[data-creategobox]'), refBox = view.querySelector('[data-createrefs]');
  if (!box) return;
  const own = createRefs(), whoRef = createWhoRef(), base = r ? (u.plan?.refs || []).map(x => x.file) : [];
  const uses = createImgUses(), use = createImgUse(), caps = createIsSite() ? (create3d() ? { views: 'named', text: true } : null) : !createBar() ? null : drawBarCaps(drawBarModel(createBar()));
  const solid = create3d() && caps, views = solid && caps.views !== 'any' && own.length > 1 ? views3d(own, u.views) : null;
  const word = i => use === 'frames' ? ['首帧', '尾帧'][i] || '超出数量' : `图${i + 1}`;
  const thumb = (f, i, x = '') => `<span class="create-ref"><img src="${thumbUrl(f)}" data-zoom="${dataUrl(f)}" data-caption="${word(i)}" title="${word(i)}" alt="${word(i)}">${use === 'frames' ? `<span class="small create-frame">${word(i)}</span>` : ''}${views ? `<select data-view3="${esc(f)}" aria-label="${word(i)}是哪一面">${Object.entries(VIEWS_3D).map(([v, t]) => `<option value="${v}" ${v === views[i] ? 'selected' : ''}>${t}</option>`).join('')}</select>` : ''}${x}</span>`;
  const drop = f => `<button type="button" class="db-x" data-refdrop="${esc(f)}" title="不使用这张参考图" aria-label="不使用这张参考图">×</button>`;
  refBox.innerHTML = `<h3>${create3d() || u.kind === 'video' ? '图片' : '参考图'}</h3><div class="create-refs">${uses.length > 1 ? `<label class="small">用途 <select data-imguse>${uses.map(([v, t]) => `<option value="${v}" ${v === use ? 'selected' : ''}>${t}</option>`).join('')}</select></label>` : ''}${base.map((f, i) => thumb(f, i)).join('')}${own.map((f, i) => thumb(f, base.length + i, drop(f))).join('')}<button type="button" class="ref-add" data-refadd title="从电脑选择，也可以拖入或粘贴图片">${cineIcon('plus')}<span>添加</span></button><button type="button" class="ref-add" data-reflib title="使用作品或角色中已有的图片">${cineIcon('image')}<span>已有图片</span></button></div>`;
  const useSel = refBox.querySelector('[data-imguse]');
  if (useSel) useSel.onchange = () => { u.imgUse = useSel.value; createPaintGo(); createPreview(); };
  refBox.querySelectorAll('[data-refdrop]').forEach(b => b.onclick = () => { const f = b.dataset.refdrop; if (f === whoRef) u.noWhoRef = true; else u.refs = u.refs.filter(x => x !== f); createPaintGo(); createPreview(); });
  refBox.querySelectorAll('[data-view3]').forEach(e => e.onchange = () => { own.forEach((f, i) => { u.views[f] = views[i]; }); u.views[e.dataset.view3] = e.value; createPaintGo(); });
  refBox.querySelector('[data-reflib]').onclick = async () => { for (const f of await pickLibImages(u.who)) if (!createRefs().includes(f)) u.refs.push(f); await createRefsAdded(); };
  refBox.querySelector('[data-refadd]').onclick = () => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.accept = 'image/png,image/jpeg,image/webp'; i.onchange = () => i.files.length && createAddRefs([...i.files]); i.click(); };
  const no3d = solid ? why3d(own, views || views3d(own, {}), caps, createPrompt()) : ''; // model3d.js
  const ready = solid ? !no3d : !!(u.text.trim() || (r && u.plan)), over = use === 'frames' && own.length > caps.frames ? `${modelLabel(drawBarModel(createBar()))} 最多 ${caps.frames} 张：${caps.frames > 1 ? '首帧和尾帧' : '首帧'}` : '';
  const why = u.planErr || over || no3d || (ready ? '' : r ? '正在读取配方' : '请先填写描述');
  const bad = u.planErr || over || (own.length ? no3d : '');
  const goBtn = (label, icon, block, tip) => `<button type="button" class="stage-go" data-creatego ${block || u.sending ? 'disabled' : ''} title="${esc(block || tip)}">${cineIcon(icon)}<span>${label}</span></button>`;
  let stop = '';
  if (createIsSite()) {
    const name = u.use === 'site:*' ? u.other.trim() : u.sites.find(([id]) => 'site:' + id === u.use)?.[1] || '';
    box.innerHTML = create3d() ? '' : `<div class="draw-bar"><div class="db-row"><label class="small">比例 <select data-siteratio>${[...new Set([u.siteRatio, ...DB_RATIOS])].map(x => `<option ${x === u.siteRatio ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label></div></div>`;
    goBox.innerHTML = goBtn('创建任务', 'out', why || (name ? '' : '请填写网站名称'), solid ? '到网站完成，使用网站账户的积分' : '复制提示词到网站完成，再导入成品');
    if (!create3d()) box.querySelector('[data-siteratio]').onchange = e => { u.siteRatio = e.target.value; createPaintGo(); createPreview(); };
  } else if (createBar() && drawBarModel(createBar())) {
    const bar = createBar(), local = drawBarCaps(drawBarModel(bar)).local, refs = use === 'frames' ? null : base.length + own.length;
    bar.def = r && u.plan ? pickKeys(u.plan, ['ratio', 'resolution']) : null;
    stop = drawBarBlocked(bar, refs);
    box.innerHTML = drawBarHtml(bar, { refs, hide: ['model'], before: solid && caps.privacy ? `<span class="small muted" data-privacy title="${esc(caps.privacy.why)}">${esc(caps.privacy.text)}</span>` : '' });
    goBox.innerHTML = goBtn(local ? '生成' : '获取报价', local ? 'up' : 'coin', stop || why, local ? '使用本机显卡，免费' : '报价免费，确认后才计费');
    drawBarBind(box, bar, () => createPaintGo());
  } else { box.innerHTML = '<p class="muted small">正在读取可用的模型…</p>'; goBox.innerHTML = goBtn('生成', 'up', '正在读取可用的模型', ''); }
  const tile = (q, title, cls, draw) => pickTiles(box.querySelector(q), { title, cls, draw });
  const text = o => esc(o.textContent.trim());
  for (const q of ['[data-dbratio]', '[data-siteratio]']) tile(q, '比例', 'opts-ratio tiles', o => `<i class="tile-pic">${ratioBox(o.textContent)}</i>${text(o)}`);
  tile('[data-dbres]', '分辨率', 'opts-res tiles', o => { const i = o.index, n = o.parentElement.length; return `<i class="tile-pic"><i class="res-box" style="--s:${Math.round(10 + 14 * (i + 1) / n)}px"></i></i>${text(o)}`; });
  tile('[data-dbcount]', '张数', 'opts-count tiles', o => `<i class="tile-pic cards">${'<i></i>'.repeat(Math.min(6, +o.textContent || 1))}</i>${text(o)}`);
  tile('[data-dbduration]', '时长', 'opts-dur tiles flat', text);
  tile('[data-dbtexture]', '贴图', 'opts-tex tiles flat', text);
  const err = view.querySelector('[data-createerr]');
  err.textContent = bad || stop; err.hidden = !err.textContent;
  createPaintSum();
  createPaintStage();
  const go = goBox.querySelector('[data-creatego]');
  if (go) go.onclick = createGo;
  if (u.preview) createPreview();
  createSaveForm();
}
let createPreviewTimer = 0;
const createPreviewSoon = () => { clearTimeout(createPreviewTimer); if (createUi.preview && createRecipe()) createPreviewTimer = setTimeout(async () => { await createPlan(); createPreview(); }, 500); };
function createPreview() {
  const el = view.querySelector('[data-createprompt]');
  if (el && createUi.preview) el.textContent = (createRecipe() ? createUi.planErr || createUi.plan?.prompt : createPrompt()) || '尚未填写描述';
}
async function createAddRefs(files) {
  try { for (const f of files) { const { file } = await api('POST', '/api/draw/inspo', { filename: f.name || 'ref.png', dataBase64: await fileToBase64(f) }); if (!createUi.refs.includes(file)) createUi.refs.push(file); } }
  catch (e) { toast(e.message); }
  await createRefsAdded();
}
async function createRefsAdded() {
  if (createImgUse() === 'frames') await createFrameRatio();
  if (createHere()) { createPaintGo(); createPreview(); }
}
// 首帧定画面：比例换成和首帧最接近的
async function createFrameRatio() {
  const f = createRefs()[0], bar = createBar();
  if (!f || !bar) return;
  const im = new Image();
  im.src = dataUrl(f);
  try { await im.decode(); } catch { return; }
  bar.ratio = `${im.naturalWidth}:${im.naturalHeight}`;
  drawBarFit(bar);
}

// ---------- 发出去 ----------
// 照现在填的内容和选着的模型做一条（多模型对比也用它，create-compare.js）
function createItem() {
  const u = createUi, r = createRecipe(), who = createWho();
  const m = drawBarModel(createBar()), b = drawBarBody(createBar()), online = !drawBarCaps(m).local, scene = u.plan?.scenable ? u.text.trim() : '';
  const video = u.kind === 'video', frames = createImgUse() === 'frames', solid = create3d(), imgs = createRefs();
  const req = solid ? { kind: '3d', prompt: createPrompt(), model: b.model, texture: b.texture, ...(b.faces ? { faces: b.faces } : {}), refs: imgs, ...(drawBarCaps(m).views === 'any' ? {} : { views: imgs.length > 1 ? views3d(imgs, u.views) : imgs.map(() => 'front') }), origin: { kind: 'create', ...(who ? { character: who.id } : {}) }, quote: true }
    : video ? { kind: 'video', prompt: createPrompt(), ...b, frames: frames ? createRefs() : [], refs: frames ? [] : createRefs(), origin: { kind: 'create', ...(who ? { character: who.id } : {}) }, quote: true } : { ...(r ? { recipe: { id: r.id, version: u.plan.version, ...(scene ? { scene } : {}) } } : { prompt: createPrompt(), name: 'create' }), ...b, refs: createRefs(),
    origin: { kind: 'create', ...(r ? { recipe: r.id, version: u.plan.version } : who ? { character: who.id } : {}) }, ...(online ? { quote: true } : {}) };
  return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: new Date().toISOString(), text: (r ? scene : u.text.trim()) || (r ? recipeName(r) : solid ? `按 ${imgs.length} 张图片生成` : ''), recipe: r ? recipeName(r) : '',
    model: modelLabel(m), online, api: isApiModel(m), ratio: solid ? '' : b.ratio, count: b.count, ...(solid ? { solid: true, texture: b.texture, refs: imgs } : {}), ...(video ? { video: true, duration: b.duration } : {}), form: createForm(), req };
}
async function createGo() {
  const u = createUi;
  if (u.sending) return;
  u.sending = true; createPaintGo();
  try {
    const r = createRecipe(), who = createWho();
    if (createIsSite()) {
      if (r) { await createPlan(); if (!u.plan) throw new Error(u.planErr || '无法读取配方'); }
      const chars = r ? [r.character].filter(id => byId(LIB.characters || [], id)) : who ? [who.id] : [];
      await api('POST', '/api/drafts/tasks', { site: u.use === 'site:*' ? u.other.trim() : u.use.slice(5), kind: u.kind, prompt: r ? u.plan.prompt : createPrompt(), ratio: create3d() ? '' : u.siteRatio, characters: chars,
        refs: [...(r ? u.plan.refs.map(x => x.file) : []), ...createRefs()], ...(create3d() ? { views: createRefs().length > 1 ? views3d(createRefs(), u.views) : createRefs().map(() => 'front') } : {}) });
      await createLoadTasks();
      createTray(true);
      toast('已创建任务，见「待处理」');
    } else {
      const it = createItem();
      u.shown = null;
      u.items.unshift(it);
      await createSend(it);
    }
  } catch (e) { toast(e.message); }
  u.sending = false;
  if (createHere()) createPaintGo();
}
// 发一条：本地的直接生成，在线的先报价（即梦没登录先请登录）
async function createSend(it) {
  createUi.busy.add(it.id);
  Object.assign(it, { state: it.online ? 'quoting' : 'running', job: '', error: '', quote: null, resume: '', files: [] });
  createSave();
  try {
    if (it.online && !it.api) {
      const a = await api('GET', '/api/jimeng/auth').catch(() => null);
      if (!createUi.items.includes(it)) return; // 等的时候取消了
      if (a && !a.loggedIn && !a.error) { it.state = 'login'; return createSave(); }
    }
    it.job = (await api('POST', '/api/draw', it.req)).job;
    if (!createUi.items.includes(it)) { api('POST', `/api/draw/jobs/${it.job}/cancel`).catch(() => {}); return; }
  } catch (e) { it.state = 'failed'; it.error = e.message; return createSave(); }
  createSave();
  createWatch(it);
}
// 点了「出图」= 同意这份报价
async function createApprove(it) {
  if (it.state !== 'quote') return;
  it.paid = true;
  await createResume(it);
}
// 交出去（或把已经提交、没取到成品的再取一次：it.fetchable，不再计费）
async function createResume(it) {
  createUi.busy.add(it.id);
  Object.assign(it, { state: 'running', job: '', error: '', fetchable: false });
  createSave();
  try { it.job = (await api('POST', '/api/draw', { ...resumeBody(it.resume, it.quote), origin: it.req.origin })).job; }
  catch (e) { it.state = 'failed'; it.error = e.message; return createSave(); }
  createSave();
  createWatch(it);
}
async function createWatch(it) {
  if (!it.job || !['quoting', 'running'].includes(it.state) || createUi.watching.has(it.job)) return;
  const job = it.job, quoting = it.state === 'quoting';
  createUi.watching.add(job);
  drawCardTrack('draw:' + job, '#/create');
  try {
    const j = await pollDrawJob(job, x => { if (x.resumable) it.fetchable = true; it.progress = x.progress; it.step = x.log?.at(-1) || ''; createPaintItem(it); });
    if (j.result?.resume) Object.assign(it, { state: 'quote', quote: j.result.quote || {}, resume: j.result.resume });
    else if (j.state === 'quote') throw new Error(j.result?.message || '报价失败');
    else { it.state = 'done'; it.files = j.result?.files || []; createReveal(it); if (createUi.items.includes(it)) toast(`${it.rig ? '骨骼已绑定' : it.solid ? '3D 模型已生成' : it.video ? '视频已生成' : `已生成 ${it.files.length} 张`}，保存在「作品」页`); if (it.solid) createLoadTasks(); }
  } catch (e) {
    createUi.watching.delete(job);
    if (e instanceof TypeError) return; // 连不上后台：任务可能还在做，下次打开这一页接着看
    it.state = 'failed';
    it.error = /找不到这个出图任务/.test(e.message) ? (it.paid || !it.online ? '后台已重启，无法继续显示进度，请到「作品」页查看是否已生成' : '报价已失效，请重新报价') : e.message;
  }
  createUi.watching.delete(job);
  createSave();
  if (!quoting) createTell(it, job);
}
// 页面在后台时的提醒（notify.js）。取消的不提醒；一组对比等全部结束再提醒一次
function createTell(it, job) {
  if (!createUi.items.includes(it)) return;
  const r = it.req?.origin?.recipe, where = r ? recipeWhere(r) : '创作', go = { where, href: '#/create', job: 'draw:' + job };
  if (it.group) {
    const l = compareOf(it.group), n = l.filter(x => x.state === 'done').length;
    if (l.every(x => ['done', 'failed'].includes(x.state))) notifyDone({ ...go, ok: n > 0, text: n ? `对比已完成 ${n}/${l.length}` : '对比生成失败' });
  } else notifyDone({ ...go, ok: it.state === 'done', text: it.state === 'failed' ? '生成失败：' + it.error : it.rig ? '骨骼已绑定' : it.solid ? '3D 模型已生成' : it.video ? '视频已生成' : `已生成 ${it.files.length} 张` });
}
async function createLogin(it) {
  const tab = jimengLoginTab(); // recipe-draw.js
  it.state = 'loggingin'; createSave();
  try { if (await jimengLoginWait(tab, () => it.state === 'loggingin' && createUi.items.includes(it))) return createSend(it); it.state = 'login'; }
  catch (e) { it.state = 'login'; toast(e.message); }
  createSave();
}
async function createDrop(it) {
  if (['quoting', 'running'].includes(it.state) && it.job) {
    try { await api('POST', `/api/draw/jobs/${it.job}/cancel`); } catch (e) { if (it.state === 'running') return toast(e.message); }
  }
  createUi.items = createUi.items.filter(x => x !== it);
  createSave();
}
function createSave() {
  const u = createUi, busy = x => !['done', 'failed'].includes(x.state);
  for (const x of u.items) if (!['quoting', 'running'].includes(x.state) || x.job) u.busy.delete(x.id);
  const old = new Set(); // 结束了的只留最近几条；一组对比算一条，组里有没做完的整组留着
  u.items = u.items.filter(x => busy(x) || (x.group && u.items.some(y => y.group === x.group && busy(y))) || old.add(x.group || x.id).size <= 6);
  try { localStorage.setItem(CREATE_KEY, JSON.stringify(u.items.map(({ progress, step, ...x }) => x.state === 'loggingin' ? { ...x, state: 'login' } : x))); } catch { /* 存不了就只在这次打开时有 */ }
  createPaintItems();
  compareNext();
}

// ---------- 待处理 ----------
async function createLoadTasks() {
  try { draftUi.data = await api('GET', '/api/drafts'); } catch { /* 读不到任务：别的照常用 */ }
  createPaintItems();
}
function createItemHtml(it) {
  const chip = (t, st, tip = '') => `<span class="state-chip" data-state="${st}" title="${esc(tip)}">${t}</span>`, b = (act, t, tip = '') => `<button type="button" class="btn" data-ci="${act}" title="${esc(tip)}">${t}</button>`;
  const close = '<button type="button" class="btn icon-btn" data-ci="drop" title="从列表移除" aria-label="从列表移除">✕</button>';
  const edit = it.form ? b('edit', '重新编辑', '将描述和设置填回输入框，修改后再次生成') : '';
  const [st, acts] = {
    quoting: [chip('报价中', 'busy'), b('drop', '取消')],
    login: [chip('需要登录即梦', 'bad'), b('login', '登录即梦') + b('drop', '取消')],
    loggingin: [chip('等待登录', 'busy'), b('drop', '取消')],
    quote: [chip('待确认报价', 'busy', '尚未计费') + (it.quote?.privacy ? ` <span class="small muted" title="${esc(it.quote.privacy.why)}">${esc(it.quote.privacy.text)}</span>` : ''), b('approve', esc(drawPriceLabel(it.quote)), '确认后开始计费') + b('drop', '取消', '尚未计费，取消不产生费用')],
    running: [chip('生成中', 'busy'), it.online ? '' : b('drop', '停止')],
    done: [chip(it.video || it.solid ? '已完成' : `已完成 · ${it.files?.length || 0} 张`, 'on'), '<a href="#/drafts">在作品中查看</a>' + edit + close],
    failed: [chip('失败', 'bad'), (it.fetchable ? b('fetch', '重新取回', '已提交，取回成品不再计费') : b('retry', it.online ? '重新报价' : '重试')) + edit + close],
  }[it.state] || ['', close];
  return `<div class="task-main"><div><b>${esc(it.model)}</b> <span class="muted small">${[it.recipe && it.recipe !== it.text ? it.recipe : '', it.ratio, it.rig ? '3D 模型' : it.solid ? `3D 模型 · ${TEX_3D[it.texture] || ''}` : it.video ? `视频 ${it.duration} 秒` : `${it.count || 1} 张`, draftTime(it.at)].filter(Boolean).map(esc).join(' · ')}</span> ${st}</div>
      <div class="task-prompt small" title="${esc(it.text)}">${esc(it.text)}</div>
      ${it.state === 'running' ? `<div>${drawProgressHtml(it.progress, it.step)}</div>` : ''}${it.state === 'failed' ? `<div class="err small">${esc(it.error)}</div>` : ''}
      ${it.state === 'done' && it.files?.length ? `<div class="task-refs create-done">${it.files.map(f => it.solid ? tile3d({ file: f, poster: draftItemOf(f).it?.poster }, `data-ci3d="${esc(f)}"`) : it.video ? `<video src="${dataUrl(f)}" controls preload="metadata" playsinline></video>` : `<span class="create-pic"><img src="${thumbUrl(f)}" data-zoom="${dataUrl(f)}" data-caption="${esc(it.text.slice(0, 60))}" alt=""></span>`).join('')}</div>` : ''}</div>
    <div class="acts">${acts}</div>`;
}
function createBindItem(el, it) {
  const act = { drop: createDrop, approve: createApprove, fetch: createResume, retry: createSend, login: createLogin, edit: createEdit };
  el.querySelectorAll('[data-ci3d]').forEach(b => b.onclick = async () => { const f = b.dataset.ci3d; if (!draftItemOf(f).it) await createLoadTasks(); if (draftItemOf(f).it) draftInfo(f); else toast('找不到这个 3D 模型，可能已删除'); });
  el.querySelectorAll('[data-ci]').forEach(b => b.onclick = () => act[b.dataset.ci](it));
}
function createPaintItem(it) {
  createPaintLive();
  if (it.group) return comparePaintItem(it);
  const el = view.querySelector(`[data-citem="${it.id}"]`);
  if (el) { el.innerHTML = createItemHtml(it); createBindItem(el, it); }
}
// 最近作品：台面左上角一叠小图，鼠标移上去（或点一下）在下面展开一格格大一点的图，那一叠自己不动；一批只列最后一张，弃用的不列
const CREATE_RECENT = 17; // 加上「全部作品」正好 18 格：6 × 3
const createRecent = () => worksBatches(worksAll().filter(x => !x.it.discarded)).slice(0, CREATE_RECENT); // drafts.js
function createRecentHtml() {
  const l = createRecent();
  const cell = b => {
    const it = b.items.at(-1), pic = it.type === 'image' ? it.file : it.poster, tip = [it.type === '3d' && modelName(it), b.g.name, draftTime(it.at), it.prompt].filter(Boolean).join(' · ');
    return `<button type="button" class="recent-cell" data-recent="${esc(it.file)}" title="${esc(tip)}" aria-label="查看作品：${esc(tip.slice(0, 80))}">${pic ? `<img src="${thumbUrl(pic)}" ${LAZY} alt="">` : it.type === 'video' ? `<video src="${dataUrl(it.file)}#t=0.1" preload="metadata" muted playsinline tabindex="-1"></video>` : ''}${it.type === 'image' ? '' : `<span class="works-n">${esc(kindWord(it.type))}</span>`}</button>`;
  };
  const pic = b => { const it = b.items.at(-1), f = it.type === 'image' ? it.file : it.poster; return f ? `<img src="${thumbUrl(f)}" alt="">` : `<i>${cineIcon(it.type)}</i>`; };
  return l.length ? `<div class="recent-box"><button type="button" class="recent-deck" data-recentbtn aria-controls="recent-shelf" title="最近作品" aria-label="最近作品">${l.slice(0, 4).map(pic).join('')}${cineIcon('down', 18)}</button>
    <div class="recent-shelf" id="recent-shelf" role="group" aria-label="最近作品">${l.map(cell).join('')}<a href="#/drafts" class="recent-all">${cineIcon('right')}<span>全部作品</span></a></div></div>` : '';
}
// 左上角：最近作品，和「待处理」按钮（有几条没做完的、失败的变红；什么都没有就不显示）
function createPaintDeck() {
  const box = view.querySelector('[data-createrecent]');
  if (!box) return;
  const its = createUi.items, tasks = (draftUi.data?.tasks || []).filter(t => t.status === 'open').length, tools = toolUi.jobs, fail = its.some(x => x.state === 'failed') || tools.some(x => x.state === 'failed');
  const n = new Set(its.filter(x => x.state !== 'done').map(x => x.group || x.id)).size + tasks + tools.filter(x => x.state !== 'done').length;
  const busy = its.some(x => ['running', 'quoting'].includes(x.state)) || tools.some(toolBusy);
  const html = createRecentHtml() + (n || its.length || tools.length ? `<button type="button" class="tray-btn ${fail ? 'bad' : ''}" data-traybtn aria-controls="create-tray" title="生成进度、报价、网站任务和其他工具的任务">${busy ? '<i class="tray-spin" aria-hidden="true"></i>' : cineIcon('layers', 18)}<span>${busy ? '生成中' : '待处理'}</span>${n ? `<b>${n}</b>` : ''}</button>` : '');
  if (box._key !== html) {
    box._key = html; box.innerHTML = html;
    box.querySelectorAll('[data-recent]').forEach(b => b.onclick = () => draftInfo(b.dataset.recent)); // drafts.js
    const rb = box.querySelector('.recent-box'), btn = rb?.querySelector('[data-recentbtn]');
    if (rb) {
      // 鼠标停一下才展开，离开一会儿才收：斜着移过去不会中途收起。点一下也能开合（触屏、键盘）
      let timer = 0, byHover = 0;
      const later = (on, ms) => { clearTimeout(timer); timer = setTimeout(() => { if (on && !createUi.recent) byHover = Date.now(); createRecentOpen(on); }, ms); };
      rb.onpointerenter = e => { if (e.pointerType === 'mouse') later(true, 120); };
      rb.onpointerleave = e => { if (e.pointerType === 'mouse') later(false, 350); };
      btn.onclick = () => { clearTimeout(timer); if (createUi.recent && Date.now() - byHover < 600) return; createRecentOpen(!createUi.recent); }; // 刚因为移上来展开的，紧跟着的一点不收
    }
    const t = box.querySelector('[data-traybtn]');
    if (t) t.onclick = () => createTray(!createUi.tray); else if (createUi.tray) createTray(false);
  }
  box.querySelector('[data-traybtn]')?.setAttribute('aria-expanded', createUi.tray);
  createRecentOpen(createUi.recent);
}
function createRecentOpen(on) {
  if (on && createUi.tray && !createUi.recent) createTray(false);
  createUi.recent = on;
  const rb = view.querySelector('.recent-box');
  rb?.classList.toggle('open', on);
  rb?.querySelector('[data-recentbtn]').setAttribute('aria-expanded', on);
}
function createPaintItems() {
  const box = view.querySelector('[data-createitems]');
  if (!box) return;
  createPaintStage(); createPaintLive();
  // 一组对比是一行，用组里第一条代表；组里都结束了才算「最近完成」
  const its = createUi.items, heads = its.filter((x, i) => !x.group || its.findIndex(y => y.group === x.group) === i), fin = x => x.group ? compareDone(x.group) : x.state === 'done', done = heads.filter(fin), todo = heads.filter(x => !fin(x)), tasks = (draftUi.data?.tasks || []).filter(t => t.status === 'open');
  const row = it => it.group ? `<div class="task-row cmp-row" data-cgroup="${it.group}">${compareHtml(it.group)}</div>` : `<div class="task-row" data-citem="${it.id}">${createItemHtml(it)}</div>`, n = todo.length + tasks.length;
  box.innerHTML = `${n ? `<div class="draft-tasks"><h2>待处理 <span class="muted small">${n}</span></h2>${todo.map(row).join('')}${tasks.map(taskRow).join('')}<span class="muted small" data-importing role="status"></span></div>` : ''}
    ${done.length ? `<div class="draft-tasks"><h2>最近完成</h2>${done.map(row).join('')}</div>` : ''}
    ${n || done.length ? '' : '<div class="empty">报价、生成进度和待在网站完成的任务会显示在此处，成品保存在「作品」页。</div>'}`;
  createPaintDeck();
  box.querySelectorAll('[data-citem]').forEach(el => createBindItem(el, its.find(x => x.id === el.dataset.citem)));
  box.querySelectorAll('[data-cgroup]').forEach(el => compareBind(el, el.dataset.cgroup));
  const paste = document.onpaste; bindDraftImport(); document.onpaste = paste; // 任务行的按钮、拖入成品；粘贴在这一页是加参考图
}
