// ArtLoom 前端 · 转换结果上「点掉背景」：被人物围住的背景（两腿间、胳膊和身子中间）按面积分不出是不是衣服，让人点。
// 页面里先在 canvas 上算给人看（点哪块、哪块变透明），点「存成新的一张」由后台 app/imgops.py 的 cut-at 照同样的点再做一遍（那边还会收边），原来那张不动。

// 从 (x, y) 起，和点到的颜色差不到 tol、上下左右连成一片的不透明像素。返回去掉了几个，data 原地改（alpha = 0）。
// 和 app/imgops.py 的 cut_at 一个算法（tests/cut-at.test.mjs 比两边）
function floodClear(data, w, h, x, y, tol) {
  const at = (y * w + x) * 4;
  if (x < 0 || y < 0 || x >= w || y >= h || data[at + 3] < 128) return 0;
  const [r, g, b] = data.subarray(at, at + 3), t2 = tol * tol;
  const like = i => data[i + 3] >= 128 && (data[i] - r) ** 2 + (data[i + 1] - g) ** 2 + (data[i + 2] - b) ** 2 < t2;
  const stack = [y * w + x];
  data[at + 3] = 0;
  let n = 1;
  const push = p => { if (like(p * 4)) { data[p * 4 + 3] = 0; n++; stack.push(p); } };
  while (stack.length) {
    const p = stack.pop(), px = p % w;
    if (px > 0) push(p - 1);
    if (px < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < w * (h - 1)) push(p + w);
  }
  return n;
}

async function cutAtDialog(r, x) {
  const steps = byId(r.versions || [], x.version)?.steps || [];
  const cut = steps.find(s => s.type === 'cut-bg');
  // 像素画颜色少、一块一个色，色差小一点；别的照这一版「去背景」的色差
  const st = { points: [], tol: cut?.tol ?? (steps.some(s => s.type === 'pixel') ? 12 : 30), busy: false, note: '' };
  const img = new Image();
  img.src = dataUrl(`${r._dir}/${x.file}`);
  try { await img.decode(); } catch { return toast('这张图读不出来'); }
  const w = img.naturalWidth, h = img.naturalHeight;
  modal.innerHTML = `<div class="dlg form cutat-dlg"><div class="dlg-head"><b>点掉背景 · ${esc(x.id)}</b><button class="btn" data-close>关闭</button></div>
    <p class="muted small" style="margin:0">点一下要去掉的那块，和它颜色接近、连在一起的都变透明。点多了就撤销，或把色差调小再点。</p>
    <div class="cutat-stage"><canvas width="${w}" height="${h}" aria-label="点要去掉的背景"></canvas></div>
    <div class="cutat-bar"><label class="small" title="和点到的颜色差多少以内算同一块：调大去得多，调小去得少。只影响后面点的">色差 <input type="range" min="1" max="120" value="${st.tol}" data-tol> <span data-tolv>${st.tol}</span></label>
      <button type="button" class="btn" data-undo title="Ctrl+Z">撤销</button><span class="muted small" data-note role="status"></span>
      <button type="button" class="btn primary" data-save title="原来那张不动">存成新的一张</button></div></div>`;
  const $ = q => modal.querySelector(q), cv = $('canvas'), g = cv.getContext('2d', { willReadFrequently: true });
  // 图放大到看得清：小像素画按整数倍放大，大图缩到窗口里
  const fit = Math.min((Math.min(innerWidth * .94, 900) - 40) / w, (innerHeight * .9 - 190) / h);
  const k = fit >= 1 ? Math.max(1, Math.floor(fit)) : fit;
  cv.style.width = Math.round(w * k) + 'px';
  if (k >= 1) cv.style.imageRendering = 'pixelated';
  const redraw = () => {
    g.clearRect(0, 0, w, h); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, w, h);
    st.points = st.points.filter(q => (q.n = floodClear(d.data, w, h, q.x, q.y, q.tol)) > 0);
    g.putImageData(d, 0, 0);
    paint();
  };
  const paint = () => {
    $('[data-undo]').disabled = st.busy || !st.points.length;
    $('[data-save]').disabled = st.busy || !st.points.length;
    $('[data-save]').textContent = st.busy ? '正在存…' : '存成新的一张';
    $('[data-note]').textContent = st.note || (st.points.length ? `点了 ${st.points.length} 处` : '还没点');
  };
  const undo = () => { if (st.busy || !st.points.length) return; st.points.pop(); st.note = ''; redraw(); };
  cv.onclick = e => {
    if (st.busy) return;
    const b = cv.getBoundingClientRect();
    const px = Math.min(w - 1, Math.floor((e.clientX - b.left) / b.width * w)), py = Math.min(h - 1, Math.floor((e.clientY - b.top) / b.height * h));
    const d = g.getImageData(0, 0, w, h), n = floodClear(d.data, w, h, px, py, st.tol);
    if (!n) { st.note = '这里已经是透明的'; return paint(); }
    st.points.push({ x: px, y: py, tol: st.tol });
    // 一下去掉一大片，多半点到了没关紧的地方（漏进人物里），提醒一句
    st.note = n > w * h * .25 ? '这一下去掉了四分之一以上，看看人物有没有缺；缺了就撤销，把色差调小' : '';
    g.putImageData(d, 0, 0); paint();
  };
  $('[data-tol]').oninput = e => { st.tol = +e.target.value; $('[data-tolv]').textContent = st.tol; };
  $('[data-undo]').onclick = undo;
  // 点画布不会得到焦点，所以挂在 document 上，窗口关了、换了内容就摘掉
  const keys = e => {
    if (!cv.isConnected || !modal.open) return document.removeEventListener('keydown', keys);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  };
  $('[data-save]').onclick = async () => {
    st.busy = true; st.note = ''; paint();
    try {
      const run = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(x.id)}/cut-at`, { points: st.points.map(({ x, y, tol }) => ({ x, y, tol })) });
      modal.close(); await load(); render(); toast(`存成 ${run.id} 了，${x.id} 没动`);
    } catch (e) { st.busy = false; st.note = ''; toast(e.message); if (cv.isConnected) paint(); }
  };
  redraw();
  if (!modal.open) modal.showModal();
  document.addEventListener('keydown', keys);
}
