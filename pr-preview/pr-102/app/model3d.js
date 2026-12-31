// ArtLoom 前端 · 3D 模型：作品页的格子、可旋转的预览、「生成 3D 模型…」；创作页给每张图选是哪一面；从作品、角色里挑图。
// 预览用 vendor/model-viewer.min.js（约 1 MB），第一次打开预览时才加载，认 .glb、.vrm；别的格式只能下载。
// 接口没给预览图的（导入来的）：打开预览时截一张存下（POST /api/drafts/poster），格子上以后就有图。
// 普通脚本（不是模块），用 core.js 的 esc、api、toast、modal，drafts.js 的 draftUi；加载顺序见 index.html。
'use strict';

const VIEWS_3D = { front: '正面', left: '左侧', back: '背面', right: '右侧' };
const TEX_3D = { none: '无贴图', standard: '标准贴图', detailed: '高清贴图', extreme: '8K 贴图' };
const FACES_3D = [500, 2000, 5000, 10000, 30000, 100000, 300000, 1000000, 2000000];
const canView3d = f => /\.(glb|vrm)$/i.test(f);
const facesText = n => n >= 10000 ? `${n / 10000} 万面` : `${n} 面`;
const sizeText = n => n == null ? '' : n < 1 << 20 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1 << 20)).toFixed(1)} MB`;
const CUBE_SVG = '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5l8.2 4.7v9.6L12 21.5l-8.2-4.7V7.2z"/><path d="M3.8 7.2L12 12l8.2-4.8M12 12v9.5"/></svg>';

// 作品页、创作页的格子：预览图（没有就画个方块），点了打开预览
const tile3d = (it, attr) => `<button type="button" class="draft-video draft-3d" ${attr} title="打开 3D 预览" aria-label="打开 3D 预览">${it.poster ? `<img src="${thumbUrl(it.poster)}" ${LAZY} alt="">` : CUBE_SVG}<span class="tag-3d">${esc(it.file.split('.').pop().toUpperCase())}</span></button>`;

let viewer3d = null;
function loadViewer3d() {
  viewer3d ||= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'vendor/model-viewer.min.js';
    s.onload = () => { customElements.get('model-viewer').meshoptDecoderLocation = 'vendor/meshopt_decoder.js'; ok(); };
    s.onerror = () => { viewer3d = null; s.remove(); no(new Error('预览组件加载失败，请刷新页面后重试')); };
    document.head.append(s);
  });
  return viewer3d;
}
const view3dHtml = it => canView3d(it.file) ? '<div class="view-3d" data-view3d><p class="muted">正在加载 3D 预览…</p></div>'
  : `<div class="view-3d"><p class="muted">${esc(it.file.split('.').pop().toUpperCase())} 格式不支持预览，请下载后用建模软件打开。</p></div>`;
// 把预览放进对话框里的那一块；关掉对话框就拿掉（停止渲染）
async function show3d(box, it) {
  if (!box) return;
  const say = t => { box.innerHTML = `<p class="muted">${esc(t)}</p>`; };
  try { await loadViewer3d(); } catch (e) { return say(e.message); }
  if (!box.isConnected) return;
  const v = document.createElement('model-viewer');
  for (const [k, x] of Object.entries({ src: dataUrl(it.file), alt: '3D 模型预览', 'camera-controls': '', ...(matchMedia('(prefers-reduced-motion: reduce)').matches ? {} : { 'auto-rotate': '' }), 'shadow-intensity': '0.8', 'interaction-prompt': 'none', 'touch-action': 'none' })) v.setAttribute(k, x);
  v.addEventListener('error', e => { if (e.detail?.type === 'loadfailure') say('无法预览此文件，请下载后用建模软件打开。'); });
  v.addEventListener('load', async () => {
    box.dataset.view3d = 'on';
    if (it.poster) return;
    try {
      const png = await v.toBlob({ mimeType: 'image/png' });
      const r = await fetch('/api/drafts/poster?file=' + encodeURIComponent(it.file), { method: 'POST', body: png });
      if (r.ok) { it.poster = (await r.json()).poster; box.dataset.poster = 'new'; }
    } catch { /* 截不了就没有预览图 */ }
  }, { once: true });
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
// 图片的「生成 3D 模型…」：带着这张图去创作页
function to3d(file) {
  const u = createUi;
  if (modal.open) modal.close();
  Object.assign(u, { kind: '3d', use: '', refs: [file], who: '', noWhoRef: false, views: {} });
  if (createHere()) { createFitUse(); createPaint(); } else location.hash = '#/create';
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
