// ArtLoom 前端 ·「创作」页（#/，也是 #/create）：写要做什么，选用什么做，一个入口走三条路：
// - 本地模型：免费，点了就生成；- 在线模型：先报价，点了「出图」才花；- 只能在网站上做的（视频目前都走这条）：建一个任务，做好后导入成品。
// 选了配方：画风、角色、参考图照配方，写的内容只换画面（后台 /api/create/plan、出图命令的 --recipe）。成品都进「作品」页。
// 下面「待处理」：这里发起的报价、生成（记在 localStorage，刷新页面还在，按任务 id 接着看）和没做完的网站任务（draft-tasks.js 的 taskRow）。
// 普通脚本（不是模块），用 draw-bar.js 的出图条、draft-tasks.js 的任务、recipe-draw.js 的 pollDrawJob；加载顺序见 index.html。
'use strict';

const CREATE_KEY = 'artloom.create'; // 待处理的几条
const CREATE_USE = 'artloom.createUse'; // 上次用什么做：{ image, video }
const createUi = { kind: 'image', text: '', recipe: '', who: '', noWhoRef: false, refs: [], use: '', other: '', siteRatio: '16:9', bar: null, sites: [], plan: null, planErr: '', planSeq: 0, preview: false,
  items: (() => { try { return JSON.parse(localStorage.getItem(CREATE_KEY)) || []; } catch { return []; } })(), watching: new Set(), sending: false };
// 上次关页面时还没拿到任务 id 的：接不上了
for (const x of createUi.items) if (['quoting', 'running'].includes(x.state) && !x.job) Object.assign(x, { state: 'failed', error: x.state === 'running' ? '页面在提交时关闭，请先到「作品」页查看是否已生成' : '报价未完成，请重新报价' });
const createHere = () => /^(#\/?|#\/create)?$/.test(location.hash) && !DEMO || location.hash === '#/create';
const createIsSite = () => createUi.use.startsWith('site:');
const createRecipe = () => createUi.kind === 'image' && createUi.recipe ? byId(LIB.recipes || [], createUi.recipe) : null;
const createWho = () => createRecipe() ? null : byId(LIB.characters || [], createUi.who);

// ---------- 参考图和提示词 ----------
// 选了角色：自动带上这个角色的封面图（可以去掉）；模型不接参考图就不带，只写文字特征
function createWhoRef() {
  const c = createWho();
  if (!c || createUi.noWhoRef) return '';
  if (!createIsSite() && createUi.bar && drawBarCaps(drawBarModel(createUi.bar)).maxRefs === 0) return '';
  const refs = allRefs(c), f = refs.find(x => x.file === c.cover) || refs[0];
  return f ? `${c._dir}/${f.file}` : '';
}
const createRefs = () => [createWhoRef(), ...createUi.refs].filter(Boolean);
// 没选配方时真正发出去的提示词：写的内容 + 角色卡的特征
function createPrompt() {
  const text = createUi.text.trim(), c = createWho();
  if (!c) return text;
  const m = !createIsSite() && createUi.bar ? drawBarModel(createUi.bar) : null, prof = m && byId(LIB.models || [], m.profile || m.id);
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
  const bar = createUi.bar, cur = () => !createIsSite() && bar ? bar.model : '';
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
  const [models] = await Promise.all([
    loadDrawModels().then(d => d.models.filter(m => !m.noText2img), () => []), // sheets.js
    placeOptions().then(o => { createUi.sites = o; }),
    createLoadTasks(),
  ]);
  const old = createUi.bar;
  if (!old || old.models.map(m => m.id).join() !== models.map(m => m.id).join()) {
    createUi.bar = drawBarState(models, { model: old?.model, ratio: old?.ratio || '16:9', need: { ratio: true, count: true }, params: ['negative', 'seed', 'steps', 'cfg', 'refWeight', 'refStart'],
      loraDefaults: () => createUi.plan?.loras || null, loraWord: () => createUi.plan ? '配方里' : '方案里' });
  }
  createFitUse();
  if (createRecipe() && !createUi.plan) await createPlan({ first: true });
  if (createHere()) createPaint();
  createUi.items.forEach(createWatch);
}
// 选着的用不了了（换成视频、停用了模型）：换回上次用的，再没有就用第一个
function createFitUse() {
  const models = createUi.kind === 'image' ? createUi.bar?.models || [] : [];
  const ok = v => v === 'site:*' || models.some(m => m.id === v) || createUi.sites.some(([id]) => 'site:' + id === v);
  if (!ok(createUi.use)) {
    let last = ''; try { last = JSON.parse(localStorage.getItem(CREATE_USE) || '{}')[createUi.kind] || ''; } catch { /* 没记 */ }
    createUi.use = ok(last) ? last : models[0]?.id || (createUi.sites[0] ? 'site:' + createUi.sites[0][0] : 'site:*');
  }
  if (!createIsSite() && createUi.bar && createUi.bar.model !== createUi.use) drawBarSetModel(createUi.bar, createUi.use);
}
function createPaint() {
  const u = createUi, r = createRecipe(), video = u.kind === 'video', models = video ? [] : u.bar?.models || [];
  const opt = (v, n, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(n)}</option>`;
  const kind = (v, t) => `<button type="button" class="chip ${u.kind === v ? 'on' : ''}" data-createkind="${v}" aria-pressed="${u.kind === v}">${t}</button>`;
  const recipes = (LIB.recipes || []).filter(x => !isConvert(x) && (x.versions || []).length);
  const noScene = r && u.plan && !u.plan.scenable;
  view.innerHTML = `<div class="create-page"><div class="panel-head"><h1>创作</h1><span class="frow">${kind('image', '图片')}${kind('video', '视频')}</span></div>
    <section class="panel create-form">
      <textarea data-createtext rows="4" aria-label="描述" placeholder="${r ? '描述这次的画面；留空则沿用配方原来的画面' : video ? '描述视频内容：主体、动作、镜头和氛围' : '描述画面：主体、动作、场景和风格'}">${esc(u.text)}</textarea>
      ${noScene ? '<p class="warn small">此配方的提示词没有单独的画面段落，无法只替换画面。上方的描述不会生效，将按配方原样生成。</p>' : ''}
      <div class="create-row">
        ${video || !recipes.length ? '' : `<label class="small">配方 <select data-createrecipe><option value="">不使用</option>${recipes.map(x => opt(x.id, recipeName(x), u.recipe)).join('')}</select></label>`}
        ${r ? '' : (LIB.characters || []).length ? `<label class="small">角色 <select data-createwho><option value="">不指定</option>${LIB.characters.map(c => opt(c.id, c.name, u.who)).join('')}</select></label>` : ''}
        <label class="small">使用 <select data-createuse>${modelOptions(models, { selected: m => m.id === u.use })}<optgroup label="在网站完成">${u.sites.map(([id, n]) => opt('site:' + id, n, u.use)).join('')}${opt('site:*', '其他网站…', u.use)}</optgroup></select></label>
        ${u.use === 'site:*' ? `<label class="small">网站名称 <input data-createother maxlength="60" value="${esc(u.other)}"></label>` : ''}
      </div>
      <div data-createrefs></div>
      <div data-createbar></div>
      <details class="create-preview" ${u.preview ? 'open' : ''}><summary class="small">查看完整提示词</summary><div class="task-prompt-full small" data-createprompt></div></details>
      ${!video && u.bar && !models.length ? '<p class="muted small">本机未启用出图模型，目前只能建立网站任务。<a href="#/models">前往「模型」页启用</a></p>' : ''}
    </section>
    <section data-createitems></section></div>`;
  const on = (sel, ev, fn) => { const el = view.querySelector(sel); if (el) el[ev] = fn; };
  view.querySelectorAll('[data-createkind]').forEach(b => b.onclick = () => { u.kind = b.dataset.createkind; createFitUse(); createPaint(); });
  on('[data-createtext]', 'oninput', e => { u.text = e.target.value; createPaintGo(); createPreviewSoon(); });
  on('[data-createrecipe]', 'onchange', async e => { u.recipe = e.target.value; u.plan = null; if (u.bar) { u.bar.loras = {}; u.bar.added = []; } await createPlan({ first: true }); if (createHere()) createPaint(); });
  on('[data-createwho]', 'onchange', e => { u.who = e.target.value; u.noWhoRef = false; createPaint(); });
  on('[data-createother]', 'oninput', e => { u.other = e.target.value; createPaintGo(); });
  on('[data-createuse]', 'onchange', e => createUse(e.target.value));
  on('.create-preview', 'ontoggle', e => { u.preview = e.target.open; if (u.preview) createPreview(); });
  const form = view.querySelector('.create-form'), files = l => [...l].filter(f => f.type.startsWith('image/'));
  form.ondragover = e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
  form.ondrop = e => { const fs = files(e.dataTransfer?.files || []); if (fs.length) { e.preventDefault(); createAddRefs(fs); } };
  createPaintGo();
  createPaintItems();
  document.onpaste = e => { const fs = files(e.clipboardData?.files || []); if (fs.length && !document.querySelector('dialog[open]') && !e.target.closest?.('#chat')) { e.preventDefault(); createAddRefs(fs); } };
}
async function createUse(v) {
  const u = createUi;
  u.use = v;
  try { localStorage.setItem(CREATE_USE, JSON.stringify({ ...JSON.parse(localStorage.getItem(CREATE_USE) || '{}'), [u.kind]: v })); } catch { /* 不记 */ }
  if (!createIsSite()) drawBarSetModel(u.bar, v);
  if (createRecipe()) await createPlan();
  if (createHere()) createPaint();
}
// 参考图一行、出图条（或网站任务的比例和按钮）：打字时只重画这里，输入框不丢焦点
function createPaintGo() {
  const u = createUi, r = createRecipe(), box = view.querySelector('[data-createbar]'), refBox = view.querySelector('[data-createrefs]');
  if (!box) return;
  const own = createRefs(), whoRef = createWhoRef(), base = r ? (u.plan?.refs || []).map(x => x.file) : [];
  const thumb = (f, i, x = '') => `<span class="create-ref"><img src="${thumbUrl(f)}" data-zoom="${dataUrl(f)}" data-caption="图${i + 1}" title="图${i + 1}" alt="图${i + 1}">${x}</span>`;
  const drop = f => `<button type="button" class="db-x" data-refdrop="${esc(f)}" title="不使用这张参考图" aria-label="不使用这张参考图">×</button>`;
  refBox.innerHTML = `<div class="create-refs"><span class="small muted">参考图</span>${base.map((f, i) => thumb(f, i)).join('')}${own.map((f, i) => thumb(f, base.length + i, drop(f))).join('')}<button type="button" class="btn" data-refadd title="也可以拖入或粘贴图片">添加…</button></div>`;
  refBox.querySelectorAll('[data-refdrop]').forEach(b => b.onclick = () => { const f = b.dataset.refdrop; if (f === whoRef) u.noWhoRef = true; else u.refs = u.refs.filter(x => x !== f); createPaintGo(); createPreview(); });
  refBox.querySelector('[data-refadd]').onclick = () => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.accept = 'image/png,image/jpeg,image/webp'; i.onchange = () => i.files.length && createAddRefs([...i.files]); i.click(); };
  const ready = !!(u.text.trim() || (r && u.plan)), why = u.planErr || (ready ? '' : r ? '正在读取配方' : '请先填写描述');
  const note = t => `<span class="small ${u.planErr ? 'err' : 'muted'}">${esc(u.planErr || t)}</span>`;
  if (createIsSite()) {
    const name = u.use === 'site:*' ? u.other.trim() : u.sites.find(([id]) => 'site:' + id === u.use)?.[1] || '';
    box.innerHTML = `<div class="draw-bar"><div class="db-row"><label class="small">比例 <select data-siteratio>${[...new Set([u.siteRatio, ...DB_RATIOS])].map(x => `<option ${x === u.siteRatio ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      <span class="acts">${note('复制提示词到网站完成，再导入成品')}<button type="button" class="btn primary" data-creatego ${why || !name || u.sending ? 'disabled' : ''} title="${esc(why || (name ? '' : '请填写网站名称'))}">创建任务</button></span></div></div>`;
    box.querySelector('[data-siteratio]').onchange = e => { u.siteRatio = e.target.value; createPreview(); };
  } else if (u.bar && drawBarModel(u.bar)) {
    const local = drawBarCaps(drawBarModel(u.bar)).local;
    box.innerHTML = drawBarHtml(u.bar, { refs: base.length + own.length, hide: ['model'], before: note(local ? '使用本机显卡，免费' : '报价免费，确认后才计费'),
      main: { attr: 'data-creatego', label: local ? '生成' : '获取报价', disabled: !!why || u.sending, why } });
    drawBarBind(box, u.bar, () => createPaintGo());
  } else box.innerHTML = '<p class="muted small">正在读取出图模型…</p>';
  const go = box.querySelector('[data-creatego]');
  if (go) go.onclick = createGo;
  if (u.preview) createPreview();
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
  if (createHere()) createPaintGo();
}

// ---------- 发出去 ----------
async function createGo() {
  const u = createUi;
  if (u.sending) return;
  u.sending = true; createPaintGo();
  try {
    const r = createRecipe(), who = createWho();
    if (createIsSite()) {
      if (r) { await createPlan(); if (!u.plan) throw new Error(u.planErr || '无法读取配方'); }
      const chars = r ? [r.character].filter(id => byId(LIB.characters || [], id)) : who ? [who.id] : [];
      await api('POST', '/api/drafts/tasks', { site: u.use === 'site:*' ? u.other.trim() : u.use.slice(5), kind: u.kind, prompt: r ? u.plan.prompt : createPrompt(), ratio: u.siteRatio, characters: chars,
        refs: [...(r ? u.plan.refs.map(x => x.file) : []), ...createRefs()] });
      await createLoadTasks();
      toast('已创建任务，见下方「待处理」');
    } else {
      const m = drawBarModel(u.bar), b = drawBarBody(u.bar), online = !drawBarCaps(m).local, scene = u.plan?.scenable ? u.text.trim() : '';
      const req = { ...(r ? { recipe: { id: r.id, version: u.plan.version, ...(scene ? { scene } : {}) } } : { prompt: createPrompt(), name: 'create' }), ...b, refs: createRefs(),
        origin: { kind: 'create', ...(r ? { recipe: r.id, version: u.plan.version } : who ? { character: who.id } : {}) }, ...(online ? { quote: true } : {}) };
      const it = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: new Date().toISOString(), text: (r ? scene : u.text.trim()) || recipeName(r), recipe: r ? recipeName(r) : '',
        model: modelLabel(m), online, api: isApiModel(m), ratio: b.ratio, count: b.count, req };
      u.items.unshift(it);
      await createSend(it);
    }
  } catch (e) { toast(e.message); }
  u.sending = false;
  if (createHere()) createPaintGo();
}
// 发一条：本地的直接生成，在线的先报价（即梦没登录先请登录）
async function createSend(it) {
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
  it.state = 'running'; it.job = ''; it.paid = true;
  createSave();
  try { it.job = (await api('POST', '/api/draw', { ...resumeBody(it.resume, it.quote), origin: it.req.origin })).job; }
  catch (e) { it.state = 'failed'; it.error = e.message; return createSave(); }
  createSave();
  createWatch(it);
}
async function createWatch(it) {
  if (!it.job || !['quoting', 'running'].includes(it.state) || createUi.watching.has(it.job)) return;
  const job = it.job;
  createUi.watching.add(job);
  drawCardTrack('draw:' + job, '#/create');
  try {
    const j = await pollDrawJob(job, x => { it.progress = x.progress; it.step = x.log?.at(-1) || ''; createPaintItem(it); });
    if (j.result?.resume) Object.assign(it, { state: 'quote', quote: j.result.quote || {}, resume: j.result.resume });
    else if (j.state === 'quote') throw new Error(j.result?.message || '报价失败');
    else { it.state = 'done'; it.files = j.result?.files || []; if (createUi.items.includes(it)) toast(`已生成 ${it.files.length} 张，保存在「作品」页`); }
  } catch (e) {
    createUi.watching.delete(job);
    if (e instanceof TypeError) return; // 连不上后台：任务可能还在做，下次打开这一页接着看
    it.state = 'failed';
    it.error = /找不到这个出图任务/.test(e.message) ? (it.paid || !it.online ? '后台已重启，无法继续显示进度，请到「作品」页查看是否已生成' : '报价已失效，请重新报价') : e.message;
  }
  createUi.watching.delete(job);
  createSave();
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
  let old = 0;
  u.items = u.items.filter(x => busy(x) || ++old <= 6); // 结束了的只留最近几条
  try { localStorage.setItem(CREATE_KEY, JSON.stringify(u.items.map(({ progress, step, ...x }) => x.state === 'loggingin' ? { ...x, state: 'login' } : x))); } catch { /* 存不了就只在这次打开时有 */ }
  createPaintItems();
}

// ---------- 待处理 ----------
async function createLoadTasks() {
  try { draftUi.data = await api('GET', '/api/drafts'); } catch { /* 读不到任务：别的照常用 */ }
  createPaintItems();
}
function createItemHtml(it) {
  const chip = (t, st, tip = '') => `<span class="state-chip" data-state="${st}" title="${esc(tip)}">${t}</span>`, b = (act, t, tip = '') => `<button type="button" class="btn" data-ci="${act}" title="${esc(tip)}">${t}</button>`;
  const close = '<button type="button" class="btn icon-btn" data-ci="drop" title="从列表移除" aria-label="从列表移除">✕</button>';
  const [st, acts] = {
    quoting: [chip('报价中', 'busy'), b('drop', '取消')],
    login: [chip('需要登录即梦', 'bad'), b('login', '登录即梦') + b('drop', '取消')],
    loggingin: [chip('等待登录', 'busy'), b('drop', '取消')],
    quote: [chip('待确认报价', 'busy', '尚未计费'), b('approve', esc(drawPriceLabel(it.quote)), '确认后开始计费') + b('drop', '取消', '尚未计费，取消不产生费用')],
    running: [chip('生成中', 'busy'), it.online ? '' : b('drop', '停止')],
    done: [chip(`已完成 · ${it.files?.length || 0} 张`, 'on'), '<a href="#/drafts">在作品中查看</a>' + close],
    failed: [chip('失败', 'bad'), b('retry', it.online ? '重新报价' : '重试') + close],
  }[it.state] || ['', close];
  return `<div class="task-main"><div><b>${esc(it.model)}</b> <span class="muted small">${[it.recipe && it.recipe !== it.text ? it.recipe : '', it.ratio, `${it.count || 1} 张`, draftTime(it.at)].filter(Boolean).map(esc).join(' · ')}</span> ${st}</div>
      <div class="task-prompt small" title="${esc(it.text)}">${esc(it.text)}</div>
      ${it.state === 'running' ? `<div>${drawProgressHtml(it.progress, it.step)}</div>` : ''}${it.state === 'failed' ? `<div class="err small">${esc(it.error)}</div>` : ''}
      ${it.state === 'done' && it.files?.length ? `<div class="task-refs create-done">${it.files.map(f => `<img src="${thumbUrl(f)}" data-zoom="${dataUrl(f)}" data-caption="${esc(it.text.slice(0, 60))}" alt="">`).join('')}</div>` : ''}</div>
    <div class="acts">${acts}</div>`;
}
function createBindItem(el, it) {
  const act = { drop: createDrop, approve: createApprove, retry: createSend, login: createLogin };
  el.querySelectorAll('[data-ci]').forEach(b => b.onclick = () => act[b.dataset.ci](it));
}
function createPaintItem(it) {
  const el = view.querySelector(`[data-citem="${it.id}"]`);
  if (el) { el.innerHTML = createItemHtml(it); createBindItem(el, it); }
}
function createPaintItems() {
  const box = view.querySelector('[data-createitems]');
  if (!box) return;
  const its = createUi.items, done = its.filter(x => x.state === 'done'), todo = its.filter(x => x.state !== 'done'), tasks = (draftUi.data?.tasks || []).filter(t => t.status === 'open');
  const row = it => `<div class="task-row" data-citem="${it.id}">${createItemHtml(it)}</div>`, n = todo.length + tasks.length;
  box.innerHTML = `${n ? `<div class="draft-tasks"><h2>待处理 <span class="muted small">${n}</span></h2>${todo.map(row).join('')}${tasks.map(taskRow).join('')}<span class="muted small" data-importing role="status"></span></div>` : ''}
    ${done.length ? `<div class="draft-tasks"><h2>最近完成</h2>${done.map(row).join('')}</div>` : ''}
    ${n || done.length ? '' : '<div class="empty">报价、生成进度和待在网站完成的任务会显示在此处，成品保存在「作品」页。</div>'}`;
  box.querySelectorAll('[data-citem]').forEach(el => createBindItem(el, its.find(x => x.id === el.dataset.citem)));
  const paste = document.onpaste; bindDraftImport(); document.onpaste = paste; // 任务行的按钮、拖入成品；粘贴在这一页是加参考图
}
