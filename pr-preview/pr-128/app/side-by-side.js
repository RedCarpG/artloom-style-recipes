// ArtLoom 前端 · 并排对比：2～4 张图放一起，放大、拖动几张同步，同一个位置（脸、手、边缘）对着看。
// 「作品」页多选后的「对比」、一批作品详情里的「对比这一批」用它（sbsWorks）；配方页的「并排对比」只用同步放大（sbsZoom）。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const SBS_MAX = 4, SBS_ZOOM = 12;
// root 里的 .sbs-stage（里面一张 img）同步：滚轮、双指放大，拖动平移，双击在看全和 3 倍间切换。位置按格子大小的比例记，几格大小不一样也对得上
function sbsZoom(root, onZoom = () => {}) {
  const stages = [...root.querySelectorAll('.sbs-stage')], touch = new Map();
  let s = 1, x = 0, y = 0;
  const paint = () => {
    const m = (s - 1) / 2; // 不让图拖出格子
    x = Math.min(m, Math.max(-m, x)); y = Math.min(m, Math.max(-m, y));
    for (const e of stages) { e.firstElementChild.style.transform = `translate(${x * 100}%, ${y * 100}%) scale(${s})`; e.classList.toggle('zoomed', s > 1); }
    onZoom(s);
  };
  const at = (e, ev) => { const r = e.getBoundingClientRect(); return [(ev.clientX - r.left) / r.width - .5, (ev.clientY - r.top) / r.height - .5]; };
  const to = (n, [px, py] = [0, 0]) => { n = Math.min(SBS_ZOOM, Math.max(1, n)); x = px - (px - x) * n / s; y = py - (py - y) * n / s; s = n; paint(); };
  for (const e of stages) {
    e.addEventListener('wheel', ev => { ev.preventDefault(); to(s * Math.pow(1.0015, -ev.deltaY), at(e, ev)); }, { passive: false });
    e.addEventListener('dblclick', ev => to(s > 1 ? 1 : 3, at(e, ev)));
    e.addEventListener('pointerdown', ev => { if (ev.button) return; e.setPointerCapture(ev.pointerId); touch.set(ev.pointerId, at(e, ev)); });
    e.addEventListener('pointermove', ev => {
      const was = touch.get(ev.pointerId); if (!was) return;
      const now = at(e, ev), other = [...touch].find(([id]) => id !== ev.pointerId)?.[1];
      touch.set(ev.pointerId, now);
      if (!other) { x += now[0] - was[0]; y += now[1] - was[1]; return paint(); }
      const d = p => Math.hypot(p[0] - other[0], p[1] - other[1]) || .01;
      to(s * d(now) / d(was), [(now[0] + other[0]) / 2, (now[1] + other[1]) / 2]);
    });
    for (const t of ['pointerup', 'pointercancel']) e.addEventListener(t, ev => touch.delete(ev.pointerId));
  }
  return { reset: () => to(1), step: k => to(s * k) };
}
const sbsStage = src => `<div class="sbs-stage"><img src="${src}" draggable="false" alt=""></div>`;
const sbsZoomHtml = '<span class="muted small" data-sbspct title="滚轮或双指放大，拖动平移，双击切换；几张图同步">100%</span><button type="button" class="btn icon-btn" data-sbsstep="0.67" title="缩小" aria-label="缩小">−</button><button type="button" class="btn icon-btn" data-sbsstep="1.5" title="放大（几张图同步）" aria-label="放大">＋</button><button type="button" class="btn" data-sbsfit disabled>显示全图</button>';
function sbsBind(root) {
  const z = sbsZoom(root, s => { root.querySelector('[data-sbspct]').textContent = Math.round(s * 100) + '%'; root.querySelector('[data-sbsfit]').disabled = s === 1; });
  root.querySelectorAll('[data-sbsstep]').forEach(b => b.onclick = () => z.step(Number(b.dataset.sbsstep)));
  root.querySelector('[data-sbsfit]').onclick = z.reset;
}

// 排几列图最大：按格子和图的长宽比算（横图在手机上就上下排，竖图左右排）
function sbsFit(grid) {
  const n = grid.children.length, ratio = [...grid.querySelectorAll('img')].map(i => i.naturalWidth / i.naturalHeight).filter(x => x > 0).sort((a, b) => a - b), r = ratio[ratio.length >> 1] || 1;
  let best = 0, cols = n;
  for (let c = 1; c <= n; c++) { const w = grid.clientWidth / c - 12, h = grid.clientHeight / Math.ceil(n / c) - 56, side = Math.min(w, h * r); if (side > best * 1.02) { best = side; cols = c; } }
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
}
// 对比几件作品（只认图片）：每张下面写模型、尺寸，能收藏、弃用、收入配方；弃用的变暗留在原处，可以恢复
function sbsWorks(files) {
  const its = files.map(f => draftItemOf(f)).filter(x => x.it?.type === 'image').slice(0, SBS_MAX); // drafts.js
  if (its.length < 2) return toast('请选择 2～4 张图片');
  let dirty = false;
  modal.innerHTML = `<div class="dlg sbs-dlg"><div class="dlg-head"><b>对比 ${its.length} 张</b>${sbsZoomHtml}<button type="button" class="btn" data-close>关闭</button></div>
    <div class="sbs-grid" data-n="${its.length}">${its.map(({ g, it }) => `<div class="sbs-cell" data-sbs="${esc(it.file)}">${sbsStage(dataUrl(it.file))}
      <div class="sbs-foot"><span class="sbs-name" title="${esc(it.prompt || it.file)}">${esc(draftModel(it) || draftPlace(it) || g.name)} <span class="muted small" data-sbssize></span></span>
        <span class="acts"><button type="button" class="btn" data-sbsfav></button><button type="button" class="btn" data-sbsbad></button><button type="button" class="btn" data-sbskeep>收入配方</button></span></div></div>`).join('')}</div></div>`;
  sbsBind(modal);
  modal.querySelectorAll('[data-sbs]').forEach((cell, i) => {
    const { it } = its[i], fav = cell.querySelector('[data-sbsfav]'), bad = cell.querySelector('[data-sbsbad]');
    let off = !!it.discarded;
    const paint = () => { const on = FAV.has(it.file); fav.textContent = on ? '♥ 已收藏' : '♡ 收藏'; fav.setAttribute('aria-pressed', on); bad.textContent = off ? '恢复' : '弃用'; cell.classList.toggle('off', off); cell.querySelector('[data-sbskeep]').disabled = fav.disabled = off; };
    paint();
    fav.onclick = async () => { await setFav(it.file, !FAV.has(it.file)); paint(); };
    bad.onclick = async () => { try { await api('POST', '/api/drafts/discard', { files: [it.file], on: !off }); off = !off; dirty = true; paint(); } catch (e) { toast(e.message); } };
    cell.querySelector('[data-sbskeep]').onclick = () => keepDraft(it.file);
    fileInfo(dataUrl(it.file)).then(d => { if (d?.w) cell.querySelector('[data-sbssize]').textContent = `${d.w} × ${d.h}`; }); // images.js
  });
  modal.querySelector('[data-close]').onclick = () => modal.close();
  modal.addEventListener('close', () => { if (dirty) { draftUi.picked.clear(); reloadDrafts(); } }, { once: true });
  if (!modal.open) modal.showModal();
  const grid = modal.querySelector('.sbs-grid'), ro = new ResizeObserver(() => sbsFit(grid));
  ro.observe(grid);
  grid.querySelectorAll('img').forEach(i => i.addEventListener('load', () => sbsFit(grid), { once: true }));
  modal.addEventListener('close', () => ro.disconnect(), { once: true });
}
