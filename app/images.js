// ArtLoom 前端 · 图片：放大看图、出图参数、桌面壁纸、收藏 ♡、图片右键菜单、角标（尺寸、几 K）、上传查重（相似图）
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// /data/ 开头的图片地址 → data 里的相对路径（不是就返回空）
const relOf = src => { const m = /^\/(data|thumb)\//.exec(src || ''); return m ? src.slice(m[0].length).split('/').map(s => decodeSafe(s)).join('/') : ''; };

// 页面上能放大的图（[data-zoom]）→ 放大看图要的东西
const zoomItem = el => ({ src: el.dataset.zoom, caption: el.dataset.caption || '',
  ctx: el.dataset.zoomrun ? { recipe: el.dataset.zoomrecipe, run: el.dataset.zoomrun } : null });
// 放大后左右切换的顺序：页面上看得见的同类图（出图只和出图排，参考图只和参考图排），同一张图只算一次
// 对话框里的图（生成设定图窗口的参考图、出好的图……）只和同一个对话框里、同一组（[data-zoomset]）的图排
function zoomList(el) {
  const sel = el.dataset.zoomrun ? '[data-zoomrun]' : '[data-zoom]:not([data-zoomrun])';
  const root = modal.contains(el) ? (el.closest('[data-zoomset]') || modal) : document;
  const seen = new Set();
  const els = [...root.querySelectorAll(sel)].filter(e => (root !== document || !modal.contains(e)) && e.offsetParent && !seen.has(e.dataset.zoom) && seen.add(e.dataset.zoom));
  return { items: els.map(zoomItem), i: els.findIndex(e => e.dataset.zoom === el.dataset.zoom) };
}
let viewerAC = null; // 每次打开大图挂的窗口事件，换图、关掉时一起撤掉
// 叠在别的对话框上面的看图层：对话框（比如生成设定图的窗口）里点图，大图开在这一层，
// 关掉（✕ 或 Esc）就回到下面的对话框，那边的内容、出图进度原样不动（两个都是 showModal，Esc 只关最上面的）
const viewerLayer = document.createElement('dialog');
viewerLayer.id = 'viewer-layer';
document.body.append(viewerLayer);
let viewerHost = modal; // 大图现在开在哪个对话框里
// 大图开在哪：下面的对话框开着、放的又不是大图，就叠一层；已经在叠的那层里看（左右切换）就留在那层
const viewerDialog = () => viewerLayer.open || (modal.open && !modal.querySelector(':scope > .viewer')) ? viewerLayer : modal;
// 关掉时把大图给窗口定的宽高也撤掉，免得别的对话框沿用
for (const d of [modal, viewerLayer]) d.addEventListener('close', () => {
  if (viewerHost === d) viewerAC?.abort();
  d.classList.remove('viewer-dlg'); d.style.width = d.style.height = '';
  if (d === viewerLayer) { d.innerHTML = ''; viewerHost = modal; }
});

// 出图的原图（放大看图的「看原图」）：修手修脸这类后续是原图那条出图；转换配方的结果是登记的原图（sources）
function origOf(rr, run) {
  const p = run?.from && byId(rr?.runs || [], run.from);
  if (p) return { file: `${rr._dir}/${p.file}`, what: ` ${run.from} `, label: `原图 ${run.from}（${opName(run.op)}之前）`, back: `看${opName(run.op)}后的` };
  const s = run?.source && rr.sources?.[run.source];
  if (s) return { file: `${rr._dir}/${s.file}`, what: '原图', label: `原图 ${run.source}（转换之前）`, back: '看结果' };
  return null;
}
// 放大看图：先按窗口大小整张显示；滚轮放大缩小（以鼠标位置为中心），按住拖动，双击在「整张」和「放大」之间切换
// nav：{ items, i }，有前后的图时左右两边有箭头，点画面最左、最右一条或按 ← → 切换
// 评价默认在右边；横图在宽屏上放到下面不会让图变小时，放到图下面：收成一条半透明的栏，鼠标移上去才往上展开，盖在图上
// swap：左右切图时带过来的 { dir, ghost（上一张的 img）, below（上一张评价在不在下面） }，用来做滑动、免得版面先跳一下
const VIEWER_TIP = '滚轮：缩放\n拖动：平移\n双击：适应窗口 / 放大\n← →：上一张、下一张\nF：收藏\n右键：更多';
const RUN_TIP = '\nB 最好、N 一般、X 不要，再次按下取消（标记后跳到下一张）\n数字键：打具体的分，0 是 10 分';
function showImage(src, caption = '', ctx = null, nav = null, swap = null) {
  const dlg = viewerDialog();
  viewerAC?.abort(); viewerAC = new AbortController(); viewerHost = dlg;
  const sig = { signal: viewerAC.signal };
  const rr = ctx && LIB && byId(LIB.recipes, ctx.recipe), run = rr && byId(rr.runs || [], ctx.run);
  const side = !!run; // 出图总是带评价（放下面时收成一条，不用再有开关）
  const prev = nav && nav.i > 0 ? nav.items[nav.i - 1] : null, next = nav && nav.i >= 0 && nav.i < nav.items.length - 1 ? nav.items[nav.i + 1] : null;
  const where = nav && nav.items.length > 1 && nav.i >= 0 ? `${nav.i + 1} / ${nav.items.length}　` : '';
  // 收藏按钮：出图放在评价栏里（栏在右边时在栏底，在图下面时在收起那一条的右端），别的图没有评价栏，放标题栏
  const favBtn = relOf(src) ? `<button type="button" class="btn viewer-fav" data-rel="${esc(relOf(src))}"></button>` : '';
  dlg.innerHTML = `<div class="dlg viewer ${run ? 'has-side' : ''} ${side ? 'side-open' : ''} ${swap?.below ? 'side-below' : ''}"><div class="dlg-head viewer-head"><span class="viewer-cap muted small" title="${esc(caption)}">${where}${esc(caption)}</span>
    <span class="viewer-mid"><span class="zoom-ctl"><button class="btn" data-zoomstep="-1" title="缩小（滚轮向下）">−</button><span class="zoom-pct muted small"></span><button class="btn" data-zoomstep="1" title="放大（滚轮向上）">+</button>
      <button class="btn" data-zoomfit title="适应窗口">适应窗口</button><button class="btn" data-zoom1 title="按原尺寸显示，一个像素对一个像素">原尺寸</button></span>
      <button type="button" class="btn viewer-help" aria-label="快捷操作" title="${esc(VIEWER_TIP + (run ? RUN_TIP : ''))}">?</button></span>
    <span class="viewer-right">${run ? '' : favBtn}
    ${relOf(src) && canAskImage() ? '<button class="btn" data-askimage title="附上这张图，打开「问 AI」">问 AI</button>' : ''}
    ${origOf(rr, run) ? `<button class="btn" data-orig title="和${esc(origOf(rr, run).what)}前后对比（按 C 也能切换）">看原图</button>` : ''}
    <button class="btn close-x" data-close title="关闭（Esc）">✕ 关闭</button></span></div>
    <div class="viewer-body"><div class="zoom-stage">${!swap && thumbOf(src) !== src ? `<img class="ph" src="${thumbOf(src)}" alt="" aria-hidden="true">` : ''}<img class="big" src="${src}" alt="" draggable="false"${run ? ` data-regionrecipe="${esc(rr.id)}" data-regionrun="${esc(run.id)}"` : ''}>
      ${prev ? '<button type="button" class="nav-zone prev" data-nav="-1" title="上一张（←）" aria-label="上一张"><span>‹</span></button>' : ''}
      ${next ? '<button type="button" class="nav-zone next" data-nav="1" title="下一张（→）" aria-label="下一张"><span>›</span></button>' : ''}</div>
    ${run ? `<aside class="viewer-side" style="--cols: ${run.gen ? 3 : 2}">${viewerSideHtml(rr, run, favBtn)}</aside>` : ''}</div></div>`;
  if (!dlg.open) dlg.showModal();
  const { setScore, setPick } = run ? bindViewerSide(rr, run, dlg) : {};
  const viewer = dlg.querySelector('.viewer');
  const stage = dlg.querySelector('.zoom-stage'), img = stage.querySelector('img.big'), pct = dlg.querySelector('.zoom-pct');
  const aside = dlg.querySelector('.viewer-side');
  // 窗口大小跟着图走：最大到 98vw × 96vh，图多大窗口就多大（小图不撑满），换图时窗口宽高有过渡动画（CSS 的 dialog.viewer-dlg）
  // 评价放哪：放下面（收起时只占 BELOW 高的一条）图不比放右边小，就放下面；竖图一般还是放右边
  // 窄屏（≤760）不算，交给 CSS
  const BELOW = 48, SIDE_W = 372, PAD = 32, MIN_W = 760, MIN_H = 360;
  const layout = () => {
    const iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || innerWidth <= 760) {
      viewer.classList.remove('side-below'); dlg.classList.remove('viewer-dlg'); dlg.style.width = dlg.style.height = '';
      return;
    }
    const head = viewer.querySelector('.dlg-head').offsetHeight + 10;
    const maxW = innerWidth * 0.98 - PAD, maxH = innerHeight * 0.96 - PAD - head;
    let below = false, fit = Math.min(1, maxW / iw, maxH / ih);
    if (run && side) {
      const fitSide = Math.min(1, (maxW - SIDE_W) / iw, maxH / ih), fitBelow = Math.min(1, maxW / iw, (maxH - BELOW) / ih);
      below = fitBelow >= fitSide; fit = below ? fitBelow : fitSide;
    }
    viewer.classList.toggle('side-below', below);
    const w = iw * fit + (run && side && !below ? SIDE_W : 0) + PAD, h = ih * fit + (below ? BELOW : 0) + PAD + head;
    dlg.classList.add('viewer-dlg');
    dlg.style.width = Math.round(Math.max(MIN_W, w)) + 'px'; dlg.style.height = Math.round(Math.max(MIN_H, h)) + 'px';
  };
  addEventListener('resize', layout, sig);
  // 第一次打开、大图还没读完：图片文件头一到就知道尺寸，那时就排好版、定好窗口大小（不用等整张读完），
  // 在那之前评价先藏着，免得先在右边出现、读完又跳到下面
  if (!img.naturalWidth) {
    viewer.classList.add('sizing');
    const wait = () => {
      if (sig.signal.aborted) return;
      if (img.naturalWidth || img.complete) { viewer.classList.remove('sizing'); layout(); }
      else requestAnimationFrame(wait);
    };
    requestAnimationFrame(wait);
  }
  // 换图：先让正在写的评价失去焦点（触发保存），等下一张解码好再换，不然新图没读完会闪一下空白
  let going = false;
  const go = async d => {
    const t = d < 0 ? prev : next; if (!t || going) return;
    going = true; document.activeElement?.blur();
    const pre = new Image(); pre.src = t.src;
    try { await pre.decode(); } catch { /* 读不了也照样换，新图自己显示出错 */ }
    if (viewerAC.signal.aborted) return; // 等的时候大图已经关了
    showImage(t.src, t.caption, t.ctx, { items: nav.items, i: nav.i + d }, { dir: d, ghost: img, below: viewer.classList.contains('side-below') });
  };
  stage.querySelectorAll('[data-nav]').forEach(b => {
    b.addEventListener('click', () => go(Number(b.dataset.nav)));
    // 别让点箭头变成拖图、双击放大
    b.addEventListener('pointerdown', e => e.stopPropagation());
    b.addEventListener('dblclick', e => e.stopPropagation());
  });
  addEventListener('keydown', e => {
    if (!dlg.open || formLayerOpen() || e.altKey || e.ctrlKey || e.metaKey || e.target.closest?.('textarea, input, select, [contenteditable]')) return;
    if (e.key === 'ArrowLeft' && prev) { e.preventDefault(); go(-1); }
    else if (e.key === 'ArrowRight' && next) { e.preventDefault(); go(1); }
    // 出图：数字键打分（1～9，0 是 10 分），打完跳到下一张；最后一张就停在这
    else if (setScore && /^[0-9]$/.test(e.key) && !e.repeat && !going) {
      e.preventDefault();
      const n = e.key === '0' ? 10 : Number(e.key);
      going = true; // 存好之前不再收按键
      setScore(n).then(() => {
        going = false;
        if (sig.signal.aborted || run.score !== n) return; // 没存上（出错提示已经弹了）就不跳
        if (next) setTimeout(() => { if (!sig.signal.aborted) go(1); }, 180); // 停一下，看得到分数变了
        else toast(`评了 ${n} 分，已是最后一张`);
      });
    }
    // 挑图（pick-grid.js）：B 最好、N 一般、X 不要，再按一次取消；挑完跳下一张
    else if (run && /^[bnx]$/i.test(e.key) && !e.repeat && !going) {
      e.preventDefault();
      const val = { b: 'best', n: 'ok', x: 'drop' }[e.key.toLowerCase()];
      going = true;
      setPick(val, true).then(() => {
        going = false;
        if (sig.signal.aborted || run.pick !== val) return toast(`${run.id}：${PICK_WORD[run.pick] || '未挑选'}`);
        if (next) setTimeout(() => { if (!sig.signal.aborted) go(1); }, 180);
        else toast(`已标记${PICK_WORD[val]}，已是最后一张`);
      }, err => { going = false; toast(err.message); });
    }
  }, sig);
  let s = 1, tx = 0, ty = 0, fit = 1;
  const apply = () => {
    const W = stage.clientWidth, H = stage.clientHeight, w = img.naturalWidth * s, h = img.naturalHeight * s;
    // 图比窗口小就居中，比窗口大就不让拖出边
    tx = w <= W ? (W - w) / 2 : Math.min(0, Math.max(W - w, tx));
    ty = h <= H ? (H - h) / 2 : Math.min(0, Math.max(H - h, ty));
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    pct.textContent = Math.round(s * 100) + '%';
    stage.classList.toggle('pannable', w > W + 1 || h > H + 1);
  };
  const zoomTo = (ns, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) => {
    ns = Math.min(Math.max(ns, Math.min(fit, 0.05)), 16);
    tx = cx - (cx - tx) * ns / s; ty = cy - (cy - ty) * ns / s; s = ns; apply();
  };
  const fitNow = () => { s = fit; apply(); };
  const init = () => {
    if (!img.naturalWidth) return;
    layout();
    fit = Math.min(1, stage.clientWidth / img.naturalWidth, stage.clientHeight / img.naturalHeight);
    img.style.width = img.naturalWidth + 'px'; img.style.height = img.naturalHeight + 'px';
    fitNow(); img.classList.add('ready');
    stage.querySelector('img.ph')?.remove(); // 原图读好了，垫着的小图撤掉
    if (swap) slideIn();
  };
  // 左右切图的滑动：上一张往一边滑走淡出，新的一张从另一边滑进来（用 translate 属性，不碰缩放平移用的 transform）
  const slideIn = () => {
    const { dir, ghost } = swap; swap = null;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dx = Math.round(stage.clientWidth * 0.25) * dir, opt = { duration: 280, easing: 'cubic-bezier(.2, .7, .2, 1)' };
    ghost.classList.add('ghost'); stage.prepend(ghost);
    ghost.animate([{ translate: '0 0', opacity: 1 }, { translate: `${-dx}px 0`, opacity: 0 }], { ...opt, fill: 'forwards' }).finished.then(() => ghost.remove(), () => ghost.remove());
    img.animate([{ translate: `${dx}px 0`, opacity: 0 }, { translate: '0 0', opacity: 1 }], opt);
  };
  if (img.complete) init(); else img.addEventListener('load', init, { once: true });
  // 窗口大小变了：原来是整张显示的继续整张，放大着的保持倍数
  const ro = new ResizeObserver(() => {
    if (!img.naturalWidth || !stage.clientWidth) return;
    const was = Math.abs(s - fit) < 0.01;
    fit = Math.min(1, stage.clientWidth / img.naturalWidth, stage.clientHeight / img.naturalHeight);
    if (was) fitNow(); else apply();
  });
  ro.observe(stage); viewerAC.signal.addEventListener('abort', () => ro.disconnect());
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomTo(s * Math.pow(1.0015, -e.deltaY), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  stage.addEventListener('dblclick', e => {
    const r = stage.getBoundingClientRect();
    if (Math.abs(s - fit) < 0.01) zoomTo(Math.max(1, fit * 2), e.clientX - r.left, e.clientY - r.top); else fitNow();
  });
  // 一根手指、鼠标：拖动平移；整张显示时手指横着划是换上一张、下一张。两根手指：放大缩小
  const fingers = new Map();
  const spot = e => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  let swipe = null;
  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0 || fingers.size > 1) return;
    stage.setPointerCapture(e.pointerId); stage.classList.add('dragging');
    fingers.set(e.pointerId, spot(e));
    swipe = e.pointerType === 'touch' && fingers.size === 1 && s <= fit * 1.01 ? spot(e) : null;
  });
  stage.addEventListener('pointermove', e => {
    const was = fingers.get(e.pointerId); if (!was) return;
    const now = spot(e), other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
    fingers.set(e.pointerId, now);
    tx += (now[0] - was[0]) / (other ? 2 : 1); ty += (now[1] - was[1]) / (other ? 2 : 1);
    if (!other) return apply();
    const d = p => Math.hypot(p[0] - other[0], p[1] - other[1]) || 1;
    zoomTo(s * d(now) / d(was), (now[0] + other[0]) / 2, (now[1] + other[1]) / 2);
  });
  for (const t of ['pointerup', 'pointercancel']) stage.addEventListener(t, e => {
    if (!fingers.delete(e.pointerId)) return;
    if (!fingers.size) stage.classList.remove('dragging');
    const from = swipe, [x, y] = spot(e); swipe = null;
    if (t === 'pointerup' && from && Math.abs(x - from[0]) > 50 && Math.abs(x - from[0]) > Math.abs(y - from[1]) * 1.5) go(x > from[0] ? -1 : 1);
  });

  dlg.querySelectorAll('[data-zoomstep]').forEach(b => b.onclick = () => zoomTo(s * (b.dataset.zoomstep > 0 ? 1.5 : 1 / 1.5)));
  dlg.querySelector('[data-zoomfit]').onclick = fitNow;
  const ask = dlg.querySelector('[data-askimage]');
  if (ask) ask.onclick = () => askAboutImage(relOf(src));
  dlg.querySelector('[data-zoom1]').onclick = () => zoomTo(1);
  dlg.querySelector('.viewer-help').onclick = e => toast(e.currentTarget.title.replace(/\n/g, ' · ')); // 触屏没有悬停，点一下也能看
  // 收藏：标题栏的 ♥/♡，按 F 也能切换；收藏了的图外面一圈粉色框，和格子里一样
  const fb = dlg.querySelector('.viewer-fav');
  if (fb) {
    drawFav(fb);
    fb.onclick = () => setFav(fb.dataset.rel, !FAV.has(fb.dataset.rel));
    addEventListener('keydown', e => {
      if ((e.key === 'f' || e.key === 'F') && !formLayerOpen() && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest?.('textarea, input, select, [contenteditable]')) { e.preventDefault(); fb.click(); }
    }, sig);
  }
  const ob = dlg.querySelector('[data-orig]');
  if (ob) {
    const o = origOf(rr, run), mine = src, orig = dataUrl(o.file), cap = dlg.querySelector('.viewer-cap');
    new Image().src = orig; // 先读好，切的时候不闪
    const flip = () => {
      const showOrig = img.getAttribute('src') === mine;
      img.src = showOrig ? orig : mine;
      if (fb) { fb.dataset.rel = relOf(img.getAttribute('src')) || fb.dataset.rel; drawFav(fb); }
      ob.textContent = showOrig ? o.back : '看原图';
      ob.classList.toggle('on', showOrig);
      cap.textContent = showOrig ? o.label : `${where}${caption}`;
    };
    ob.onclick = flip;
    addEventListener('keydown', e => { if ((e.key === 'c' || e.key === 'C') && !formLayerOpen() && !e.target.closest?.('textarea, input, select')) flip(); }, sig);
  }
}
for (const d of [modal, viewerLayer]) d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
// 在大图里改了分数或评价：关掉以后再刷新页面（开着的时候刷新会打断输入）
let viewerDirty = false;
for (const d of [modal, viewerLayer]) d.addEventListener('close', async () => { if (!viewerDirty) return; viewerDirty = false; await load(); render(); });
// 大图右边的评价：我打的分和我的评价、AI 的分和 AI 的评价，分开写、分开存
// 评价放在图下面、收起时显示的一行
const sideSummary = x => `我的评分：${myScoreText(x)}${x.notes ? '，写了评价' : ''} · AI 评分：${x.aiScore != null ? `${x.aiScore} 分` : '未评分'}${x.gen ? ' · 出图参数' : ''}<span class="muted">　鼠标移上来展开</span>`;
// 三个挑图按钮，后面是具体分数（不打就按挑的算）
const sidePicks = (r, x) => `${pickSegHtml(r, { ...x, score: null })}<select data-vscore title="具体分数：打了分，平均分就按分算（数字键 1～9、0 是 10 分）" aria-label="具体分数">${scoreOptions(x.score)}</select>`;
function viewerSideHtml(r, x, favBtn = '') {
  return `<div class="side-summary small">${sideSummary(x)}</div><section><h3>我的评价</h3><div class="row picks">${sidePicks(r, x)}</div>
      ${notesHtml('data-vnotes="notes"', splitNotes(x.notes))}</section>
    <section><h3>AI 的评价 ${x.aiScore != null ? `<span class="aibadge static">AI ${x.aiScore} 分</span>` : '<span class="muted small">未评分</span>'}</h3>
      ${notesHtml('data-vnotes="aiNotes"', splitNotes(x.aiNotes))}
      <p class="muted small">AI 打分时把评价写在这里，不会改你的那份。如有误可直接修改。</p></section>
    ${x.gen ? genHtml(x.gen, !!x.comfy, x._off) : ''}${favBtn}`;
}
// 出图参数：ComfyUI / A1111 / Forge 写在图里的，加图时读出来存在 run.gen；配方页用 ComfyUI 出的，这一批实际用的值（出图框里改过的也在）出图时就记下了
// off：和这一版对不上的（run._off），那几项标出来、悬停看这一版是多少
function genHtml(g, recorded, off = []) {
  const offOf = k => off.find(o => o.field === k || (k === 'LoRA' && o.field === 'LoRA 强度'));
  const kv = [['工具', g.tool], ['底模', g.checkpoint], ['seed', g.seed], ['步数', g.steps], ['CFG', g.cfg],
    ['采样器', [g.sampler, g.scheduler].filter(Boolean).join(' · ')], ['尺寸', g.size], ['重绘幅度', g.denoise],
    ['LoRA', (g.loras || []).map(l => `${l.name}${l.weight != null ? ' × ' + l.weight : ''}`).join('，')],
    ['IP-Adapter', g.refWeight != null ? '' : (g.ipadapter || []).map(a => `${a.weight}${a.type ? '（' + a.type + '）' : ''}`).join('，')],
    ['参考图强度', g.refWeight], ['参考图起始', g.refStart],
    ['参考图', (g.images || []).join('，')]].filter(([, v]) => v !== undefined && v !== null && v !== '');
  const txt = (h, t) => { const o = offOf(h); return t ? `<details><summary${o ? ' class="off"' : ''}>${h}${o ? '（和这一版不一样）' : ''}</summary>${o ? `<p class="muted small" style="margin:4px 0">这一版：${esc(String(o.version).slice(0, 300))}</p>` : ''}<div class="prompt small-prompt"><pre>${esc(t)}</pre><button class="btn copy" data-copy="${esc(t)}">复制</button></div></details>` : ''; };
  const offLine = off.length ? `<p class="off-note small" style="margin:0 0 6px" title="出图时临时改过，或图里读出的和这一版写的对不上；seed 不算">和这一版不一样：${esc(off.map(o => o.field).join('、'))}（平均分不算这张）</p>` : '';
  return `<section><h3>出图参数 <span class="muted small" style="font-weight:400">${recorded ? '出图时记下的' : '从图片文件里自动读取'}</span></h3>
    ${offLine}<div class="kv">${kv.map(([k, v]) => { const o = offOf(k); return `<span${o ? ` class="off" title="这一版是 ${esc(o.version)}"` : ''}><b>${esc(k)}</b>${esc(v)}</span>`; }).join('')}</div>
    ${g.seed != null ? `<p style="margin:8px 0 0"><button class="btn" data-copy="${esc(g.seed)}">复制 seed</button></p>` : ''}
    ${txt('正向提示词', g.positive)}${txt('负向提示词', g.negative)}</section>`;
}
function bindViewerSide(r, x, root = modal) {
  const url = `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(x.id)}`;
  const save = async patch => {
    try {
      Object.assign(x, await api('PATCH', url, patch)); viewerDirty = true; toast('已保存');
      const sum = root.querySelector('.side-summary'); if (sum) sum.innerHTML = sideSummary(x);
    }
    catch (e) { toast(e.message); }
  };
  root.querySelectorAll('textarea[data-vnotes]').forEach(t => t.addEventListener('change', () => {
    const box = t.closest('.notes2'), half = h => box.querySelector(`[data-half=${h}]`).value;
    save({ [t.dataset.vnotes]: joinNotes(half('good'), half('bad')) });
  }));
  // 挑图、打分：事件委托挂在外层，换掉里面的 HTML 也不用重新绑
  const row = root.querySelector('.viewer-side .picks');
  const repaint = () => { if (row) row.innerHTML = sidePicks(r, x); const sum = root.querySelector('.side-summary'); if (sum) sum.innerHTML = sideSummary(x); };
  const setScore = async n => { await save({ score: n }); repaint(); };
  const setPick = async (val, clear) => { await savePick(r, x, val, clear); viewerDirty = true; repaint(); }; // pick-grid.js
  row?.addEventListener('click', e => { const b = e.target.closest('[data-pickset]'); if (b) setPick(b.dataset.pickset, true).catch(err => toast(err.message)); });
  row?.addEventListener('change', e => { if (e.target.matches('[data-vscore]')) setScore(e.target.value === '' ? null : Number(e.target.value)); });
  return { setScore, setPick };
}

// ---------- 桌面壁纸：设成桌面背景、放进壁纸文件夹（只支持 Windows） ----------
// 右键菜单要用（是不是在幻灯片放映、壁纸文件夹在哪）：读一次记下来，换了文件夹或打开「桌面壁纸」时重新读
let wallCache = null;
const wallInfoQuiet = () => (wallCache ||= api('GET', '/api/wallpaper').catch(e => { wallCache = null; throw e; }));
async function wallpaperInfo() {
  wallCache = null;
  toast('正在读桌面壁纸设置…'); // 要开一下 PowerShell，1～2 秒
  try { const w = await wallInfoQuiet(); document.getElementById('toast').classList.remove('show'); return w; }
  catch (e) { toast(e.message); return null; }
}
const wallFolderText = w => w.folder
  ? `<code class="wall-path">${esc(w.folder)}</code> <span class="muted small">${w.source === 'own' ? '（你选的）' : '（Windows 幻灯片放映正在用的）'}</span>`
  : '<span class="muted">暂无。已开启幻灯片放映时自动使用其文件夹，否则请手动选择。</span>';

// 设置里的「桌面壁纸」（settings.js）：看壁纸文件夹、打开、换一个
async function wallpaperDialog() {
  const w = await wallpaperInfo();
  if (!w) return;
  modal.innerHTML = `<div class="dlg form"><div class="dlg-head"><b>桌面壁纸</b><button class="btn" data-close>关闭</button></div>
    <p>现在的桌面背景：${w.slideshow ? '幻灯片放映（轮流放一个文件夹里的图）' : '一张图'}
      ${w.current && !w.slideshow ? `<br><span class="muted small wall-path">${esc(w.current)}</span>` : ''}</p>
    <p>壁纸文件夹：${wallFolderText(w)}</p>
    ${w.ownMissing ? `<p class="warn">你之前选的文件夹找不到了：${esc(w.ownMissing)}</p>` : ''}
    <p class="muted small">在 ArtLoom 里的图片上点右键（或者图片右上角的「⋯」），可以设成桌面背景，或者放进壁纸文件夹。${w.slideshow ? '放进幻灯片放映的文件夹，以后会轮到它。' : ''}</p>
    <div class="acts">${w.folder ? '<button class="btn primary" id="wall-open">打开壁纸文件夹</button>' : ''}
      <button class="btn" id="wall-pick">${w.folder ? '换一个文件夹' : '选壁纸文件夹'}</button>
      ${w.source === 'own' && (w.slideshowFolders || []).length ? '<button class="btn" id="wall-reset">改回幻灯片放映的文件夹</button>' : ''}</div></div>`;
  if (!modal.open) modal.showModal(); // 从放大图的弹窗里点进来时弹窗已经开着
  const open = document.getElementById('wall-open');
  if (open) open.onclick = () => api('POST', '/api/wallpaper/open').then(() => toast('已打开壁纸文件夹')).catch(e => toast(e.message));
  document.getElementById('wall-pick').onclick = async () => { if (await pickWallFolder()) wallpaperDialog(); };
  const reset = document.getElementById('wall-reset');
  if (reset) reset.onclick = async () => {
    try { await api('POST', '/api/wallpaper/folder', { folder: '' }); wallCache = null; toast('改回用幻灯片放映的文件夹'); wallpaperDialog(); } catch (e) { toast(e.message); }
  };
}
// 弹 Windows 的选文件夹窗口；选好了返回 true
async function pickWallFolder() {
  toast('已打开文件夹选择窗口，如未看到，请查看浏览器后方');
  try {
    const r = await api('POST', '/api/pick-folder');
    if (r.unsupported) { toast('本机上不能弹窗选文件夹'); return false; }
    if (!r.path) return false;
    await api('POST', '/api/wallpaper/folder', { folder: r.path });
    wallCache = null;
    toast('壁纸文件夹已更换');
    return true;
  } catch (e) { toast(e.message); return false; }
}

async function setWallpaper(rel) {
  let w = null;
  try { w = await wallInfoQuiet(); } catch (e) { return toast(e.message); }
  if (w.slideshow && !await askConfirm('设成桌面背景？', '现在桌面是幻灯片放映（轮流放一个文件夹里的图），设成背景会关掉轮播，只放这一张。\n如需加入轮播，请选「放进壁纸文件夹」。恢复轮播的位置：Windows 设置 → 个性化 → 背景 → 幻灯片放映。', { ok: '设成背景，关掉轮播' })) return;
  try { await api('POST', '/api/wallpaper/set', { path: rel }); wallCache = null; toast('已设为桌面背景' + (await autoFav(rel) ? '，已收藏' : '')); } catch (e) { toast(e.message); }
}
async function copyToWallpapers(rel) {
  let w = null;
  try { w = await wallInfoQuiet(); } catch (e) { return toast(e.message); }
  if (!w.folder && !await pickWallFolder()) return;
  try {
    const r = await api('POST', '/api/wallpaper/copy', { path: rel });
    await autoFav(rel);
    toast(r.duplicate ? `壁纸文件夹中已有这张图（${r.file.split(/[\\/]/).pop()}），未重复添加` : `已放进壁纸文件夹（${r.folder.split(/[\\/]/).pop()}）`);
  } catch (e) { toast(e.message); }
}

// ---------- 收藏：图上的 ♡，设成桌面背景、放进壁纸文件夹、设为封面时自动收藏 ----------
// 改成功了返回 true（本来就是这个状态返回 false）
async function setFav(rel, on, auto = false) {
  if (!rel || FAV.has(rel) === on) return false;
  try { await api('POST', '/api/favorites', { path: rel, on, auto }); } catch (e) { toast(e.message); return false; }
  if (on) { FAV.add(rel); LIB.favorites = [...(LIB.favorites || []), { path: rel, at: new Date().toISOString(), ...(auto ? { auto } : {}) }]; }
  else { FAV.delete(rel); LIB.favorites = (LIB.favorites || []).filter(f => f.path !== rel); }
  document.querySelectorAll('.imgfav, .viewer-fav').forEach(b => { if (b.dataset.rel === rel) drawFav(b); });
  if (!auto) toast(on ? '已收藏' : '已取消收藏');
  if (!on && location.hash.startsWith('#/favorites')) render();
  return true;
}
const FAV_TIP = '收藏：放入「收藏」页，方便以后查找，不影响评分';
const autoFav = rel => setFav(rel, true, true);
function drawFav(b) {
  const on = FAV.has(b.dataset.rel);
  b.classList.toggle('on', on);
  if (b.classList.contains('viewer-fav')) { // 大图（评价栏或标题栏）：字写全，图外面一圈粉色框
    b.textContent = on ? '♥ 已收藏' : '♡ 收藏';
    b.title = on ? '已收藏，点击取消（F）' : `${FAV_TIP}（F）`;
    b.closest('.viewer')?.querySelector('.zoom-stage')?.classList.toggle('is-fav', on);
    return;
  }
  b.textContent = on ? '♥' : '♡';
  b.title = on ? '已收藏，点击取消' : FAV_TIP;
}

// ---------- 图片的右键菜单（图片右上角的「⋯」也是它）：设为桌面背景、放进壁纸文件夹、复制、在文件夹中显示 ----------
// 用 popover 放在最上层，放大图的弹窗开着时也盖得住
const imgMenu = document.createElement('div');
imgMenu.className = 'imgmenu-pop';
imgMenu.popover = 'manual';
imgMenu.setAttribute('role', 'menu');
document.body.append(imgMenu);
// 图片卡片上不常用的操作（写说明、设为封面…）：按钮照常写、照常绑事件，只是藏起来，放进这张图的菜单里
const menuActs = html => `<span class="menu-acts" hidden>${html}</span>`;
// 卡片上看得见的「⋯」：点开和图右上角的「⋯」、右键是同一个菜单
const cardMenuBtn = () => '<button type="button" class="btn card-menu" data-cardmenu title="更多" aria-label="更多">⋯</button>';
document.addEventListener('click', e => {
  const b = e.target.closest('[data-cardmenu]'); if (!b) return;
  const card = b.closest('figure, .run, .upload, .look-card, .task-row'), r = b.getBoundingClientRect();
  if (card?.matches('.look-card, .task-row') || card?.querySelector('.draft-video')) return openActsMenu(card, r.left, r.bottom + 2); // 造型行：菜单里是这个造型（任务、视频）的操作，不是缩略图的
  const img = card?.querySelector('img[data-zoom]');
  if (img) openImgMenu(img, r.left, r.bottom + 2);
});
// 卡片上藏着的操作（menuActs）→ 菜单项。写了 data-danger 的（删除）单独放最底下、红字，免得点错
const actsOf = card => [...(card?.querySelectorAll('.menu-acts > button') || [])];
function actItems(extras) {
  const item = b => `<button type="button" role="menuitem" data-menu="extra${extras.indexOf(b)}"${'danger' in b.dataset ? ' class="danger"' : ''}>${esc(b.textContent.trim())}</button>`;
  return { main: extras.filter(b => !('danger' in b.dataset)).map(item).join(''), danger: extras.filter(b => 'danger' in b.dataset).map(item).join('') };
}
// 不是图片的卡片（造型行）点「⋯」：只有这张卡自己的操作
function openActsMenu(card, x, y) {
  const extras = actsOf(card), { main, danger } = actItems(extras);
  imgMenuFor = card;
  imgMenu.innerHTML = main + (main && danger ? '<hr>' : '') + danger;
  imgMenu.onclick = e => { const b = e.target.closest('[data-menu]'); if (!b) return; closeImgMenu(); extras[Number(b.dataset.menu.slice(5))].click(); };
  placeImgMenu(x, y);
}

function openImgMenu(img, x, y) {
  const src = img.dataset.zoom || img.getAttribute('src'); // 格子里显示的是小图，菜单里的操作都对原图
  const rel = relOf(src);
  if (!rel) return false;
  imgMenuFor = img;
  wallInfoQuiet().catch(() => {}); // 先在后台读，点菜单项时多半已经读好
  const item = (act, text, hint = '') => `<button type="button" role="menuitem" data-menu="${act}">${text}${hint ? `<span class="muted small">${hint}</span>` : ''}</button>`;
  const extras = actsOf(img.closest('figure, .run, .upload')), { main, danger } = actItems(extras);
  const fix = regionTargetOf(img); // region.js：配方出图、角色参考图能修
  imgMenu.innerHTML = (fix ? item('fix', '修图…', fixRun(fix) && regionOps().length ? '修手、修脸，或框选区域重绘' : '框选区域重绘') : '') + main + (main || fix ? '<hr>' : '')
    + item('fav', FAV.has(rel) ? '取消收藏' : '收藏') + item('copyimg', '复制图片') + item('saveas', '另存为…') + item('reveal', '在文件夹中显示')
    + (fix && fixRun(fix) ? item('external', '用外部软件打开', '保存后存为新图') : '') + '<hr>'
    + item('set', '设为桌面背景') + item('copywall', '放进壁纸文件夹', '加入幻灯片轮播') + '<hr>'
    + (canAskImage() ? item('ask', '问 AI', '附上这张图') : '') + item('create', '用于创作…', '参考图、视频、3D 模型') + item('convert', '送去转换…', '转像素这类，每次更换图')
    + (danger ? '<hr>' + danger : '');
  imgMenu.onclick = e => {
    const b = e.target.closest('[data-menu]'); if (!b) return;
    closeImgMenu();
    const act = b.dataset.menu;
    if (act.startsWith('extra')) return extras[Number(act.slice(5))].click(); // 藏起来的原按钮，事件早就绑好了
    ({ fav: () => setFav(rel, !FAV.has(rel)), set: () => setWallpaper(rel), copywall: () => copyToWallpapers(rel), copyimg: () => copyImage(src), saveas: () => saveImage(src), reveal: () => reveal(rel),
      convert: () => openConvertMenu(rel, x, y), create: () => openCreateMenu(rel, x, y), fix: () => fixDialog(fix), external: () => openExternal(fixRun(fix)), ask: () => askAboutImage(rel) })[act](); // 转换配方（convert.js）
  };
  placeImgMenu(x, y);
  return true;
}
// 把菜单放到 (x, y)，放不下就往里挪
function placeImgMenu(x, y) {
  // 弹窗开着时，弹窗外面的东西点不到（inert）：菜单挂进最上面那个弹窗里；重新挂一次才会排在最上面
  if (imgMenu.matches(':popover-open')) imgMenu.hidePopover();
  const host = viewerLayer.open ? viewerLayer : modal.open ? modal : document.body;
  if (imgMenu.parentElement !== host) host.append(imgMenu);
  imgMenu.showPopover();
  const r = imgMenu.getBoundingClientRect();
  imgMenu.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
  imgMenu.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
  imgMenu.querySelector('button').focus();
}
function closeImgMenu() { if (imgMenu.matches(':popover-open')) imgMenu.hidePopover(); }
document.addEventListener('contextmenu', e => {
  const img = e.target.closest('img[data-zoom], img.big');
  if (img && openImgMenu(img, e.clientX, e.clientY)) e.preventDefault();
  else closeImgMenu();
});
document.addEventListener('pointerdown', e => { if (!imgMenu.contains(e.target) && !e.target.closest('.imgmenu, [data-cardmenu]')) closeImgMenu(); }, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && imgMenu.matches(':popover-open')) { e.preventDefault(); closeImgMenu(); } }, true);
// 点开菜单的那张图（卡片）被滚走了才关：看它外面每一层滚到哪，不看它在屏幕上的位置（待处理滑出来的动画也会让它动）。
// 别处滚动（设置面板重画后恢复位置）、打开前滚的那一下通知晚到，都不算；
// 页面在后台重画、图换成了新的一份：只看整页滚没滚
let imgMenuFor = null, imgMenuAt = '', imgMenuPage = '';
const imgMenuSpot = () => { let s = ''; if (imgMenuFor?.isConnected) for (let e = imgMenuFor; e; e = e.parentElement) s += `${e.scrollLeft},${e.scrollTop};`; return s; };
imgMenu.addEventListener('beforetoggle', e => { if (e.newState === 'open') { imgMenuAt = imgMenuSpot(); imgMenuPage = `${scrollX},${scrollY}`; } });
addEventListener('scroll', () => { const at = imgMenuSpot(); if (at ? at !== imgMenuAt : `${scrollX},${scrollY}` !== imgMenuPage) closeImgMenu(); }, true);
addEventListener('blur', closeImgMenu);

// ---------- 图片角标：尺寸、文件大小、大概几 K ----------
// 几 K 用即梦和显示器的叫法，按长边认，横竖、方图都一样：1920 是 1080P；2560（16:9）和 2048（方图）是 2K；
// 3840、4096 是 4K；7680、8192 是 8K。不正好的尺寸取最近的一档（按比例算远近），比如 1296×1728 算 1080P
const RES_TIERS = [[854, '480P'], [1280, '720P'], [1920, '1080P'], [2048, '2K'], [2560, '2K'], [3840, '4K'], [4096, '4K'], [5120, '5K'], [7680, '8K'], [8192, '8K']];
function kLabel(w, h) {
  const long = Math.max(w, h);
  return RES_TIERS.reduce((a, b) => Math.abs(Math.log(b[0] / long)) < Math.abs(Math.log(a[0] / long)) ? b : a)[1];
}
function sizeLabel(n) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}
const fileInfos = new Map(); // 图片地址 → { bytes, w, h }，一个页面里只问一次
async function fileInfo(src) {
  if (!fileInfos.has(src)) fileInfos.set(src, fetch(src, { method: 'HEAD' }).then(r => {
    if (!r.ok) return null;
    const [w, h] = (r.headers.get('X-Image-Size') || '').split('x').map(Number);
    return { bytes: Number(r.headers.get('Content-Length')) || null, w: w || null, h: h || null };
  }).catch(() => null));
  return fileInfos.get(src);
}
// 给一张图挂上「⋯」、♡；尺寸角标（问服务器要原图宽高、大小）鼠标头一回移上去才做：角标本来就是悬停才显示，
// 一页几十上百张图一打开就各发一个 HEAD，服务器要一张张去读原图文件头，页面要的小图、接口都排在后面等
function addImageInfo(img, isStatic) {
  if (img.dataset.info) return;
  img.dataset.info = '1';
  // 右上角的「⋯」：鼠标移到图上才出现，点开就是右键菜单
  const more = document.createElement('button');
  more.type = 'button'; more.className = 'imgmenu'; more.textContent = '⋯';
  more.title = '更多：设为桌面背景、放进壁纸文件夹…（也可右键点击图片）';
  more.onclick = e => { e.stopPropagation(); const r = more.getBoundingClientRect(); openImgMenu(img, r.right - 180, r.bottom + 2); };
  const box = img.parentElement;
  if (isStatic) box.style.position = 'relative';
  img.after(more);
  // 「⋯」左边的 ♡：收藏
  const orig = img.dataset.zoom || img.getAttribute('src'); // 格子里显示的是小图，收藏、尺寸、大小都按原图
  const rel = relOf(orig);
  if (rel) {
    const fav = document.createElement('button');
    fav.type = 'button'; fav.className = 'imgfav'; fav.dataset.rel = rel;
    fav.onclick = e => { e.stopPropagation(); setFav(rel, !FAV.has(rel)); };
    drawFav(fav);
    img.after(fav);
  }
  if (matchMedia('(hover: none)').matches) return; // 摸屏上不显示尺寸角标
  box.addEventListener('pointerenter', () => addSizeTag(img, orig), { once: true });
}
async function addSizeTag(img, orig) {
  if (!img.isConnected) return;
  // 原图的宽高和大小问服务器要（HEAD，只回文件头），不用等图下载完；问不到再用显示的图自己的尺寸
  const info = await fileInfo(orig);
  let w = info?.w, h = info?.h;
  if (!w && orig === img.getAttribute('src')) {
    if (!img.complete || !img.naturalWidth) await new Promise(r => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); });
    w = img.naturalWidth; h = img.naturalHeight;
  }
  if (!w || !img.isConnected) return;
  const bytes = info?.bytes;
  const tag = document.createElement('span');
  tag.className = 'imginfo';
  tag.textContent = `${kLabel(w, h)} · ${w}×${h}${bytes ? ' · ' + sizeLabel(bytes) : ''}`;
  img.after(tag);
}
// 页面上能点开放大的图（参考图、上传的图、出图记录）都加角标；页面重画时自动补上。
// 造型行的小缩略图不加：它的外框是整行，角标会飘到行尾压住「⋯」
// 先把所有图的外框是不是 static 一次读完，再一起改：读一个改一个的话，每张图都要浏览器重算一遍样式
new MutationObserver(() => {
  const imgs = [...view.querySelectorAll('img[data-zoom]:not([data-info]):not(.look-thumb)')];
  const flat = imgs.map(i => getComputedStyle(i.parentElement).position === 'static');
  imgs.forEach((img, i) => addImageInfo(img, flat[i]));
}).observe(view, { childList: true, subtree: true });

// ---- 相似图检查：同一画面截两次这种「看着几乎一样」的图 ----
// 做法：垫白、逐次减半缩小（一步缩太小会走样）、裁掉四周的纯色边，再缩成 32×32 灰度；
// 两张图允许错开 ±2 格，取最小的平均亮度差（0–255）。用角色图和风格图试过：
// 截图框偏 1% 以内、四周多截一圈白边约 1–10；不同的图最近 12.9 以上（几乎一样的重画版本 8.9，也会被问到）；
// 截掉 3% 以上画面的多数认不出来
const THUMB = 32, SIMILAR_DIFF = 10;
const thumbCache = new Map(); // 图片地址 → 缩略灰度，一个页面里只算一次
function loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}
function canvasOf(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
async function imageThumb(src) {
  const img = await loadImg(src);
  let w = img.width, h = img.height, cv = canvasOf(w, h), g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0);
  while (w > 256 || h > 256) {
    const nw = Math.max(1, Math.ceil(w / 2)), nh = Math.max(1, Math.ceil(h / 2)), n = canvasOf(nw, nh), ng = n.getContext('2d');
    ng.imageSmoothingQuality = 'high'; ng.drawImage(cv, 0, 0, nw, nh); cv = n; w = nw; h = nh;
  }
  // 裁掉四周和左上角颜色一样的边
  const d = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const bg = [d[0], d[1], d[2]], isBg = i => Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) < 30;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!isBg((y * w + x) * 4)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < x0 || x1 - x0 < 8 || y1 - y0 < 8) { x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; }
  const o = canvasOf(THUMB, THUMB), og = o.getContext('2d', { willReadFrequently: true });
  og.imageSmoothingQuality = 'high'; og.drawImage(cv, x0, y0, x1 - x0 + 1, y1 - y0 + 1, 0, 0, THUMB, THUMB);
  const p = og.getImageData(0, 0, THUMB, THUMB).data, t = new Float32Array(THUMB * THUMB);
  for (let i = 0; i < t.length; i++) t[i] = p[i * 4] * 0.299 + p[i * 4 + 1] * 0.587 + p[i * 4 + 2] * 0.114;
  return t;
}
function thumbDiff(a, b) {
  const S = THUMB, m = 2; let best = Infinity;
  for (let dy = -m; dy <= m; dy++) for (let dx = -m; dx <= m; dx++) {
    let s = 0, n = 0;
    for (let y = m; y < S - m; y++) for (let x = m; x < S - m; x++) { s += Math.abs(a[y * S + x] - b[(y + dy) * S + x + dx]); n++; }
    best = Math.min(best, s / n);
  }
  return best;
}
// 卡片上已有每张图的缩略灰度：[{ file, hash }]；打不开的图跳过
async function refHashes(x) {
  const out = [];
  await Promise.all(allRefs(x).map(async f => {
    const src = dataUrl(`${x._dir}/${f.file}`);
    try {
      if (!thumbCache.has(src)) thumbCache.set(src, await imageThumb(src));
      out.push({ file: f.file, hash: thumbCache.get(src) });
    } catch {}
  }));
  return out;
}
// 新图和已有的某张很像（但不一定完全一样）就问一句；返回 true 表示照常上传。问过的新图也加进 known，同一批里互相比
async function okIfSimilar(f, known) {
  const url = URL.createObjectURL(f);
  let hash;
  try { hash = await imageThumb(url); } catch { return true; } finally { URL.revokeObjectURL(url); }
  let best = null;
  for (const k of known) { const dist = thumbDiff(hash, k.hash); if (!best || dist < best.dist) best = { ...k, dist }; }
  const ok = !best || best.dist > SIMILAR_DIFF || await askConfirm('这张图可能已存在', `「${f.name}」和已有的 ${sameName(best.file)} 高度相似，可能是同一张图。`, { ok: '还是存', cancel: '不保存' });
  if (ok) known.push({ file: f.name, hash });
  return ok;
}

// 上传查重时撞上的那张图，给人看的名字
function sameName(file) {
  return file.startsWith('@folder/') ? `关联文件夹里的 ${file.slice(8)}` : file.replace(/^refs\//, '');
}
