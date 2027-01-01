// ArtLoom 前端 · 3D 模型：作品页的格子、可旋转的预览、绑定骨骼；创作页给每张图选是哪一面；从作品、角色里挑图。
// 预览用 vendor/model-viewer.min.js（约 1 MB），第一次打开预览时才加载，认 .glb；.vrm 用 vrm-view.js（卡通材质）；别的格式只能下载。
// 接口没给预览图的（导入来的）：打开预览时截一张存下（POST /api/drafts/poster），格子上以后就有图。
// 普通脚本（不是模块），用 core.js 的 esc、api、toast、modal，drafts.js 的 draftUi；加载顺序见 index.html。
'use strict';

const VIEWS_3D = { front: '正面', left: '左侧', back: '背面', right: '右侧' };
const TEX_3D = { none: '无贴图', standard: '标准贴图', detailed: '高清贴图', extreme: '8K 贴图' };
const FACES_3D = [500, 2000, 5000, 10000, 30000, 100000, 300000, 1000000, 2000000];
const canView3d = f => /\.(glb|vrm)$/i.test(f);
// Tripo 网站的两种：HD Model 细节多、面多，Smart Mesh 面少、布线规整。名字照网站的写；同一家两种都有时创作页能切换
const MESH_3D = { hd: { name: 'HD Model', word: '细节多', tip: '细节最多，适合展示和渲染' }, smart_mesh: { name: 'Smart Mesh', word: '面少规整', tip: '面数少、布线规整，适合游戏和绑定骨骼' } };
// 画成一个球的网格：HD 线密，Smart 线疏。small 是一行设置里的小图标，线少一点免得糊成一团
function meshPic(f, size = 48, small = size < 30) {
  const n = f === 'hd' ? (small ? 3 : 8) : 1, R = 21, w = small ? 2.4 : f === 'hd' ? .9 : 1.8, out = [`<circle cx="24" cy="24" r="${R}"/>`, `<path d="M24 3v42M3 24h42"/>`];
  for (let i = 1; i <= n; i++) {
    const k = Math.sin(i / (n + 1) * Math.PI / 2) * R, h = Math.sqrt(R * R - k * k);
    out.push(`<ellipse cx="24" cy="24" rx="${k.toFixed(1)}" ry="${R}"/>`, ...[-1, 1].map(s => `<path d="M${(24 - h).toFixed(1)} ${(24 + s * k).toFixed(1)}h${(2 * h).toFixed(1)}"/>`));
  }
  return `<svg class="mesh-pic" viewBox="0 0 48 48" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${w}" aria-hidden="true">${out.join('')}</svg>`;
}
const facesText = n => n >= 10000 ? `${n / 10000} 万面` : `${n} 面`;
const sizeText = n => n == null ? '' : n < 1 << 20 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1 << 20)).toFixed(1)} MB`;
const CUBE_SVG = '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5l8.2 4.7v9.6L12 21.5l-8.2-4.7V7.2z"/><path d="M3.8 7.2L12 12l8.2-4.8M12 12v9.5"/></svg>';

// 3D 模型叫什么：文件名去掉出图命令加的时间。没起名的（文件名只有默认的 model、rigged、quick）用提示词，绑骨的用原模型的名字
const stem3d = f => f.split('/').pop().replace(/\.[^.]+$/, '').replace(/_\d{8}-\d{6}(-\d+)?$/, '');
function modelName(it) {
  const s = stem3d(it.file), unnamed = /^(model|rigged|quick)$/;
  if (!unnamed.test(s)) return s;
  const src = it.rig?.from ? stem3d(it.rig.from.name) : '';
  return (it.prompt || '').trim().replace(/\s+/g, ' ').slice(0, 40) || (src && !unnamed.test(src) ? `${src} · 绑骨` : '未命名模型');
}

// 作品页、创作页的格子：预览图（没有就画个方块），点了打开预览。给了 tip（作品页，格子下面不写字）就把名字写在图上
const tile3d = (it, attr, tip = '') => `<button type="button" class="draft-video draft-3d" ${attr} title="${esc(tip || '打开 3D 预览')}" aria-label="打开 3D 预览${tip ? `：${esc(modelName(it))}` : ''}">${it.poster ? `<img src="${thumbUrl(it.poster)}" ${LAZY} alt="">` : CUBE_SVG}<span class="tag-3d">${esc(it.file.split('.').pop().toUpperCase())}${it.rig ? ' · 有骨骼' : ''}</span>${tip ? `<span class="name-3d">${esc(modelName(it))}</span>` : ''}</button>`;

const isVrm = f => /\.vrm$/i.test(f), viewer3d = {};
function loadViewer3d(file) {
  const src = isVrm(file) ? 'vendor/three-vrm.min.js' : 'vendor/model-viewer.min.js';
  return viewer3d[src] ||= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => { if (isVrm(file)) defineVrmView(); else customElements.get('model-viewer').meshoptDecoderLocation = 'vendor/meshopt_decoder.js'; ok(); };
    s.onerror = () => { delete viewer3d[src]; s.remove(); no(new Error('预览组件加载失败，请刷新页面后重试')); };
    document.head.append(s);
  });
}
const view3dHtml = it => canView3d(it.file) ? '<div class="view-3d" data-view3d><p class="muted">正在加载 3D 预览…</p></div>'
  : `<div class="view-3d"><p class="muted">${esc(it.file.split('.').pop().toUpperCase())} 格式不支持预览，请下载后用建模软件打开。</p></div>`;
// 一个能转的模型。没有预览图的，读好后截一张存下（onPoster；later：由调用的一方自己截）。对话框和创作页的主画面都用
function make3d(it, onPoster = () => {}, later = false) {
  const v = document.createElement(isVrm(it.file) ? 'vrm-view' : 'model-viewer');
  for (const [k, x] of Object.entries({ src: dataUrl(it.file), alt: '3D 模型预览', 'camera-controls': '', ...(matchMedia('(prefers-reduced-motion: reduce)').matches ? {} : { 'auto-rotate': '' }), 'shadow-intensity': '0.8', 'interaction-prompt': 'none', 'touch-action': 'none' })) v.setAttribute(k, x);
  if (!later) v.addEventListener('load', () => { if (!it.poster) snap3d(v, it, onPoster); }, { once: true });
  return v;
}
async function snap3d(v, it, onPoster = () => {}) {
  try {
    if (!v.isConnected) return; // 还没读好就关了、去对比了：截到的是空白，下次打开再截
    const png = await v.toBlob({ mimeType: 'image/png' });
    if (!v.isConnected) return;
    const r = await fetch('/api/drafts/poster?file=' + encodeURIComponent(it.file), { method: 'POST', body: png });
    if (r.ok) { it.poster = (await r.json()).poster; onPoster(); }
  } catch { /* 截不了就没有预览图 */ }
}
// 画面左上角选怎么看（原样、素模、剪影、线框、打光，clay3d.js），左下角选显示什么（「头发」「衣服」，点一下藏起来，再点露出来；拆不开的模型没有）：两类不放在一起。只改显示，不改文件
// model-viewer 没有这些接口，从它内部的 scene 取（vendor 里的版本是固定的，换版本要跑 tests/model-looks.test.mjs）；换画法要的 ShaderMaterial 它不给，借地面阴影用的那个
function look3d(box, v) {
  const inner = isVrm(v.getAttribute('src')) ? null : v[Object.getOwnPropertySymbols(v).find(s => s.description === 'scene')], root = inner ? inner.model : v.root3d;
  if (!root) return;
  const Shader = inner ? inner.shadow?.horizontalBlurMaterial?.constructor : VrmKit.ShaderMaterial, clay = Shader && new Clay3d(root, Shader);
  const looks = findQuickLooks(root); // model-looks.js
  const redraw = () => { if (inner) { inner.queueShadowRender(); inner.queueRender(); } else v.repaint(); };
  if (clay) { if (!inner) v.clay = clay; box.append(viewBar3d(box, v, clay, redraw)); }
  const bar = Object.assign(document.createElement('div'), { className: 'look-bar' });
  bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', '显示的部件');
  const add = (key, name, on, icon, tip, turn) => {
    const b = Object.assign(document.createElement('button'), { type: 'button' });
    const paint = () => { b.innerHTML = `${cineIcon(icon(on), 18)}<span>${name}</span>`; b.setAttribute('aria-pressed', on); b.title = `${tip(on)}，只影响预览`; };
    b.dataset.look = key; paint();
    b.onclick = () => { on = !on; turn(on); paint(); redraw(); };
    bar.append(b);
  };
  for (const k of Object.keys(looks)) add(k, LOOK_QUICK[k], true, on => on ? 'eye' : 'hide', on => `${on ? '隐藏' : '显示'}${LOOK_QUICK[k]}`, on => { for (const o of looks[k]) o.visible = on; });
  if (bar.children.length) box.append(bar);
}
const LIGHT_3D = '<input type="range" min="0" max="360" step="5" aria-label="光的方向" title="转动光的方向">';
const viewBtns3d = (attr, now = '') => Object.entries(CLAY_VIEWS).map(([k, [name, tip]]) => `<button type="button" ${attr}="${k}" aria-pressed="${k === now}" title="${esc(tip)}">${name}</button>`).join('');
function viewBar3d(box, v, clay, redraw) {
  const bar = Object.assign(document.createElement('div'), { className: 'view-bar', innerHTML: `<span class="c3-seg" role="group" aria-label="怎么看">${viewBtns3d('data-view')}</span>${LIGHT_3D}` }), light = bar.querySelector('input');
  light.value = CLAY_TURN; light.hidden = true;
  light.oninput = () => { clay.turn(Number(light.value)); redraw(); };
  bar.querySelectorAll('button').forEach(b => b.onclick = () => {
    const view = b.dataset.view;
    clay.show(view); light.hidden = view !== 'light';
    box.classList.toggle('paper-3d', view === 'shape'); v.setAttribute('shadow-intensity', view === 'shape' ? '0' : '0.8'); // 剪影：白底，不要地面的影子
    bar.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
    redraw();
  });
  return bar;
}
// 把预览放进对话框里的那一块；关掉对话框就拿掉（停止渲染）
async function show3d(box, it) {
  if (!box) return;
  const say = t => { box.innerHTML = `<p class="muted">${esc(t)}</p>`; };
  try { await loadViewer3d(it.file); } catch (e) { return say(e.message); }
  if (!box.isConnected) return;
  const v = make3d(it, () => { box.dataset.poster = 'new'; });
  v.addEventListener('error', e => { if (e.detail?.type === 'loadfailure') say('无法预览此文件，请下载后用建模软件打开。'); });
  v.addEventListener('load', () => { box.dataset.view3d = 'on'; look3d(box, v); }, { once: true });
  box.replaceChildren(v);
}
// 对话框关掉：拿掉预览；刚截了预览图的，把页面上那一格换成图
function hide3d(it) {
  const box = modal.querySelector('[data-view3d]');
  if (!box) return;
  const fresh = box.dataset.poster === 'new';
  box.remove();
  if (fresh) view.querySelectorAll('.draft-3d').forEach(b => { if (b.dataset.draftinfo === it.file || b.dataset.ci3d === it.file) b.querySelector('svg')?.replaceWith(Object.assign(new Image(), { src: thumbUrl(it.poster), alt: '' })); });
}

// ---------- 绑定骨骼 ----------
const TOPO_3D = { biped: '两足（人形）', quadruped: '四足', hexapod: '六足', octopod: '八足', avian: '鸟类', serpentine: '蛇形', aquatic: '水生', others: '其他' };
const SKEL_3D = { tripo: 'Tripo 默认', mixamo: 'Mixamo', unity: 'Unity', unreal: 'Unreal', vrm: 'VRM', actorcore: 'ActorCore' };
const rigText = r => [TOPO_3D[r.topology] || r.topology, SKEL_3D[r.skeleton], r.bones ? `${r.bones} 根骨骼` : r.bones === 0 ? '未检测到骨架' : ''].filter(Boolean).join(' · ');
// 选服务、体型、骨骼命名，点「报价」后到创作页的「待处理」确认（和生成 3D 模型同一套，确认才计费）
async function rigStart(it) {
  let d;
  try { d = await api('GET', '/api/draw/rig-models?file=' + encodeURIComponent(it.file)); } catch (e) { return toast(e.message); }
  if (!d.info) return toast('无法读取这个 GLB 文件');
  if (d.info.bones) return toast(`这个模型已有骨架（${d.info.bones} 根骨骼），不用再绑定`);
  if (!d.models.length) return toast('尚未启用可绑定骨骼的服务，请在「模型」页登录 Tripo 会员，或填写 Tripo、Meshy 的密钥');
  const faces = n => n >= 10000 ? `${Math.round(n / 1000) / 10} 万面` : `${n} 面`, fits = m => d.info.faces <= m.maxFaces && (!m.textured || d.info.textured);
  // 默认：在哪家生成的就用哪家，再是能选骨骼命名的
  const first = [...d.models].sort((a, b) => fits(b) - fits(a) || (it.model || '').startsWith(b.provider + ':') - (it.model || '').startsWith(a.provider + ':') || b.skeletons.length - a.skeletons.length)[0];
  const fd = await askForm('绑定骨骼', `<label>使用 <select name="model">${d.models.map(m => `<option value="${esc(m.id)}" ${m === first ? 'selected' : ''}>${esc(m.providerName)}${m.price ? `（${esc(priceWord(m.price))}）` : ''}</option>`).join('')}</select></label>
    <label>体型 <select name="topology"></select></label>
    <label data-skel>骨骼命名 <select name="skeleton"></select></label>
    <p class="small" data-rignote></p>`, form => {
    const paint = () => {
      const m = d.models.find(x => x.id === form.model.value), opts = (sel, list) => { const v = sel.value; sel.innerHTML = list.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join(''); if (list.some(x => x.id === v)) sel.value = v; };
      opts(form.topology, m.topologies); opts(form.skeleton, m.skeletons);
      const named = m.skeletons.length && form.topology.value === 'biped', note = form.querySelector('[data-rignote]'), ok = fits(m);
      form.querySelector('[data-skel]').hidden = form.skeleton.disabled = !named;
      note.className = 'small ' + (ok ? 'muted' : 'err');
      note.textContent = m.textured && !d.info.textured ? '此服务只支持带贴图的模型。' : ok ? `模型 ${faces(d.info.faces)}。只生成骨架和权重，不含动作和表情；原模型保留。` : `模型有 ${faces(d.info.faces)}，此服务最多 ${faces(m.maxFaces)}。请重新生成并把面数设为 3 万面左右，或减面后导入。`;
      form.querySelector('.primary').disabled = !ok;
    };
    form.model.onchange = form.topology.onchange = paint; paint();
  }, '报价');
  if (!fd) return;
  const m = d.models.find(x => x.id === fd.get('model')), skeleton = fd.get('skeleton') || '';
  const x = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: new Date().toISOString(), text: `为「${it.file.split('/').pop()}」绑定骨骼：${rigText({ topology: fd.get('topology'), skeleton })}`, model: `${m.name}（${m.providerName}）`, online: true, api: true, solid: true, rig: true, count: 1,
    req: { kind: 'rig', file: it.file, model: m.id, topology: fd.get('topology'), ...(skeleton ? { skeleton } : {}), origin: { kind: 'create' }, quote: true } };
  createUi.items.unshift(x);
  if (modal.open) modal.close();
  location.hash = '#/create';
  createSend(x);
}

// ---------- 创作页：每张图是哪一面 ----------
// 选过的照选的，没选的按正面、左、背、右依次给一个还没用的
function views3d(files, picked) {
  const left = Object.keys(VIEWS_3D).filter(v => !files.some(f => picked[f] === v));
  return files.map(f => picked[f] || left.shift() || 'front');
}
function why3d(files, views, caps, text) {
  if (!files.length && !text) return '请添加图片或填写描述';
  if (!files.length && !caps.text) return '此模型需要图片，不能只用文字生成';
  if (caps.views === 'any' || !files.length) return '';
  if (new Set(views).size < views.length) return '每张图片要对应不同的面';
  if (!views.includes('front')) return '需要一张正面图片';
  if (caps.views === 'ordered' && Object.keys(VIEWS_3D).slice(0, views.length).some(v => !views.includes(v))) return '此模型的图片要按正面、左侧、背面、右侧依次提供，中间不能缺';
  return '';
}

// ---------- 从作品、角色里挑图 ----------
// 返回选中的图（相对数据文件夹的路径），取消返回 []
async function pickLibImages(cid = '') {
  try { draftUi.data = await api('GET', '/api/drafts'); } catch { /* 只列角色 */ }
  const works = (draftUi.data?.groups || []).flatMap(g => g.items).filter(it => it.type === 'image' && !it.discarded).sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 120).map(it => ({ file: it.file, text: it.prompt || it.file.split('/').pop() }));
  const from = [['', '作品', works], ...(LIB.characters || []).map(c => [c.id, c.name, allRefs(c).filter(r => !r.file.startsWith('/')).map(r => ({ file: `${c._dir}/${r.file}`, text: [r.look && lookName(c, r.look), r.view, r.note].filter(Boolean).join(' · ') || r.file }))])].filter(x => x[2].length);
  if (!from.length) { toast('作品和角色中暂无图片'); return []; }
  const cur = from.some(x => x[0] === cid) ? cid : from[0][0], picked = new Set();
  const fd = await askForm('选择图片', `<label>来源 <select name="from">${from.map(([id, n, l]) => `<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(n)}（${l.length}）</option>`).join('')}</select></label><div class="pick-lib" data-picklib></div>`, form => {
    const box = form.querySelector('[data-picklib]');
    const paint = () => {
      const list = from.find(x => x[0] === form.from.value)[2];
      box.innerHTML = list.map(x => `<button type="button" class="${picked.has(x.file) ? 'on' : ''}" aria-pressed="${picked.has(x.file)}" data-pick="${esc(x.file)}" title="${esc(x.text.slice(0, 120))}"><img src="${thumbUrl(x.file)}" ${LAZY} alt="${esc(x.text.slice(0, 40))}"></button>`).join('');
      box.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { const f = b.dataset.pick, on = !picked.has(f); if (on) picked.add(f); else picked.delete(f); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    };
    form.from.onchange = paint; paint();
  }, '使用');
  return fd ? [...picked] : [];
}

// ---------- 角色的 3D 定稿 ----------
// 从作品复制进角色（characters/<角色>/models/，会进数据仓库的 git）；草稿不动
// stay：从对比窗口点的，窗口留着，由它关掉时再重画；存好了回 true
async function saveModelToChar(file, cid = '', stay = false) {
  const { it } = draftItemOf(file), cs = LIB.characters || [];
  if (!it) return;
  if (!cs.length) return toast('暂无角色');
  const cur = cid || it.characters[0] || '';
  const fd = await askForm('存进角色', `<label>角色 <select name="who">${cs.map(c => `<option value="${esc(c.id)}" ${c.id === cur ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label>名称 <input name="name" maxlength="80" value="${esc(file.split('/').pop().replace(/\.[^.]+$/, ''))}" placeholder="例如：cirra_head_v1"></label>
    <label>说明<textarea name="note" placeholder="例如：头部参考，未绑定骨骼"></textarea></label>
    <p class="muted small" title="作品不进 git。数据文件夹是自己的私有 git 仓库时，提交并推送后，定稿在别处才有一份">提交并推送数据文件夹后才有备份。</p>`, null, '存进');
  if (!fd) return;
  try {
    const r = await api('POST', `/api/characters/${encodeURIComponent(fd.get('who'))}/models`, { file, name: fd.get('name').trim(), note: fd.get('note').trim() });
    if (modal.open && !stay) modal.close();
    it.savedTo = [...it.savedTo.filter(x => x !== r.file), r.file];
    await load(); if (!stay) render();
    toast(r.duplicate ? `角色里已有相同的模型（${r.file.split('/').pop()}），未重复保存` : `已存进 ${byId(LIB.characters, fd.get('who'))?.name || fd.get('who')}：${r.file.split('/').pop()}`);
    return true;
  } catch (e) { toast(e.message); }
}
const charModelItem = (c, m) => ({ file: `${c._dir}/${m.file}`, poster: m.poster ? `${c._dir}/${m.poster}` : '', rig: !!m.bones });
const charModelsPanel = c => !c.models?.length ? '' : `<div class="panel" id="sec-models"><h2 title="从作品存进来的定稿，在角色的 models 文件夹中">3D 模型 <span class="muted small">${c.models.length} 个</span></h2>
  <div class="refs">${c.models.map(m => { const it = charModelItem(c, m), name = m.file.split('/').pop(); return `<figure>${tile3d(it, `data-charmodel="${esc(m.file)}"`)}<figcaption><span title="${esc(m.note || name)}">${esc(name)} · ${esc(sizeText(m.size))}</span>
    <div class="acts"><button type="button" class="btn" data-charmodel="${esc(m.file)}">预览</button>${open3dBtn(m._openId)}${cardMenuBtn()}${menuActs(`<button type="button" data-reveal="${esc(it.file)}">在文件夹中显示</button><button type="button" data-danger data-modeldrop="${esc(m.file)}" title="挪进 models/_deleted，能撤销">移出角色</button>`)}</div></figcaption></figure>`; }).join('')}</div></div>`;
function bindCharModels(c) {
  view.querySelectorAll('[data-charmodel]').forEach(b => b.onclick = () => {
    const m = c.models.find(x => x.file === b.dataset.charmodel), it = { ...charModelItem(c, m), poster: 'saved' }; // 不用再截预览图
    modal.innerHTML = `<div class="dlg draft-info"><div class="dlg-head"><b>${esc(m.file.split('/').pop())}</b>${open3dBtn(m._openId)}<button type="button" class="btn" data-close>关闭</button></div>${view3dHtml(it)}${m.note ? `<p>${esc(m.note)}</p>` : ''}</div>`;
    modal.querySelector('[data-close]').onclick = () => modal.close();
    modal.addEventListener('close', () => modal.querySelector('[data-view3d]')?.remove(), { once: true });
    modal.showModal();
    show3d(modal.querySelector('[data-view3d]'), it);
  });
  view.querySelectorAll('[data-modeldrop]').forEach(b => b.onclick = async () => {
    try { const r = await api('DELETE', `/api/characters/${encodeURIComponent(c.id)}/models?file=${encodeURIComponent(b.dataset.modeldrop)}`); await load(); render(); toastUndo('已移出角色', r.undo); } catch (e) { toast(e.message); }
  });
}
