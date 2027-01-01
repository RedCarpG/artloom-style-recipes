// ArtLoom 前端 · 修图（fixDialog 一个入口：修手、修脸在 sheets.js 的 opsDialog，自己圈在这里）和「自己圈」这一页（regionDialog，局部重绘）：在出图或角色参考图上自己圈一块（框、画笔、橡皮），写这块改成什么，选模型重画，
// 只在圈的范围里贴回原图，记成原图的后续。后台在 app/region.mjs（裁块、遮罩、贴回用 app/patch.py）。
// 入口：图片右键菜单（和「⋯」）的「修图…」；角色参考图只能自己圈。
// 本地模型（ComfyUI）一键重画、自动贴回；在线模型（即梦）先报价，同意了才出，出好挑一张「贴回」。
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// 一张图能不能局部重绘、范围怎么写：配方的出图 → { recipe, run }；角色卡里的参考图 → { character, file }；别的（风格图、草稿……）不行
function regionTargetOf(img) {
  if (!LIB) return null;
  const d = img.dataset || {};
  // 格子里的出图带 data-zoomrun；放大看图的大图带 data-regionrun（不能用 zoomrun，不然左右切换会把大图本身也算进去）
  const rid = d.zoomrecipe || d.regionrecipe, xid = d.zoomrun || d.regionrun;
  if (rid && xid) {
    const r = byId(LIB.recipes || [], rid), x = r && byId(r.runs || [], xid);
    return x ? { target: { recipe: r.id, run: x.id }, src: dataUrl(`${r._dir}/${x.file}`), title: `${x.version} · ${x.id}` } : null;
  }
  const rel = relOf(img.dataset.zoom || img.getAttribute('src'));
  const m = /^characters\/([^/]+)\/(.+)$/.exec(rel || '');
  const c = m && (LIB.characters || []).find(x => x._dir === `characters/${m[1]}`);
  const ref = c && (c.refs || []).find(f => f.file === m[2]);
  return ref ? { target: { character: c.id, file: ref.file }, src: dataUrl(rel), title: `${c.name} · ${ref.file.split('/').pop()}` } : null;
}

// 「修图」：顶上三个小标「修手 / 修脸 / 自己圈」，点了换到那一页；上次用的记着，头一回是修手
const FIX_KEY = 'fixOp';
const fixRun = t => { const r = t.target.recipe && byId(LIB.recipes || [], t.target.recipe), x = r && byId(r.runs || [], t.target.run); return x ? { r, x } : null; };
function fixTabsHtml(t, cur) {
  if (!fixRun(t)) return ''; // 角色参考图：只有自己圈
  const tab = (id, name, tip) => `<button type="button" class="chip ${id === cur ? 'on' : ''}" data-fixtab="${esc(id)}" aria-pressed="${id === cur}" title="${esc(tip)}">${esc(name)}</button>`;
  return `<div class="fix-tabs"><span class="seg">${regionOps().map(id => tab(id, opName(id), LIB.operations[id].hint || '')).join('')}${tab('mask', '局部重绘', '框选或涂抹区域，写这块改成什么，仅重绘该区域')}</span></div>`;
}
function bindFixTabs(t, cur) {
  modal.querySelectorAll('[data-fixtab]').forEach(b => b.onclick = () => { if (b.dataset.fixtab !== cur) fixDialog(t, b.dataset.fixtab); });
}
function fixDialog(t, op = null) {
  const run = fixRun(t), can = run ? regionOps() : [];
  if (op) try { localStorage.setItem(FIX_KEY, op); } catch { /* 存不了就算了 */ }
  else try { op = localStorage.getItem(FIX_KEY); } catch { /* 同上 */ }
  if (op !== 'mask' && !can.includes(op)) op = can[0] || 'mask';
  if (viewerLayer.open) viewerLayer.close(); // 看图的方向键、数字键挂在窗口上，不关会接着响应
  return op === 'mask' ? regionDialog(t) : opsDialog(run.r, run.x, op, t); // sheets.js
}

// 在线模型修图（局部重绘，和 sheets.js 的修手、修脸）共用：
// 裁块的比例 → 这个模型能选的里最接近的；报价或出图（/api/draw）并等到有结果，返回那个任务（state 是 quote 或 done），没成就抛错
function fixRatio(m, want) {
  const rs = drawBarCaps(m).ratios || [want], lr = r => { const [a, b] = r.split(':').map(Number); return Math.log(a / b); };
  return rs.includes(want) ? want : rs.reduce((x, y) => Math.abs(lr(y) - lr(want)) < Math.abs(lr(x) - lr(want)) ? y : x);
}
async function fixDraw(body, onTick) {
  const { job } = await api('POST', '/api/draw', body);
  if (!body.quote) drawCardTrack('draw:' + job);
  const bad = m => Object.assign(new Error(m), { job: 'draw:' + job });
  for (;;) {
    await new Promise(r => setTimeout(r, 1500));
    const j = await api('GET', '/api/draw/jobs/' + job);
    onTick(j);
    if (j.state === 'running') continue;
    if (j.state !== 'quote') creditsAfterDraw();
    if (j.state === 'quote' && !j.result.resume) throw bad(j.result.message || '报价失败');
    if (j.state !== 'quote' && j.state !== 'done') throw bad(j.error || '出图失败');
    return Object.assign(j, { job: 'draw:' + job });
  }
}

const REGION_DENOISE = 0.9; // 本地模型重画的改动幅度默认值：圈的范围里几乎整块重画
const REGION_TOOLS = [['rect', '框', '拖一个矩形'], ['brush', '画笔', '涂出不规则的范围'], ['erase', '橡皮', '擦除多选区域']];
async function regionDialog(t) {
  const { target, src, title } = t;
  // bar：出图条（draw-bar.js）管模型、LoRA、分辨率、改动幅度、改参数（负向、seed），模型列表读到了才建
  const st = { tool: 'rect', size: 0, models: null, modelsErr: '', bar: null, text: '', crop: null, busy: false,
    quote: null, resume: null, files: [], pasted: new Set(), log: [], progress: null, msg: '', painted: false, usedBrush: false, done: null };
  // 从放大看图里点进来的：先把看图关掉（它的方向键、数字键打分都挂在窗口上，不关会接着响应）
  if (viewerLayer.open) viewerLayer.close();
  if (modal.open && !modal.querySelector('.fix-tabs')) modal.close(); // 从修手、修脸换过来的接着用这个窗口
  modal.innerHTML = `<div class="dlg form region-dlg"><div class="dlg-head"><b>修图 · ${esc(title)}</b><button class="btn" data-close>关闭</button></div>
    ${fixTabsHtml(t, 'mask')}
    <div class="region-tools"><span class="seg">${REGION_TOOLS.map(([id, n, tip]) => `<button type="button" class="chip" data-rtool="${id}" title="${tip}">${n}</button>`).join('')}</span>
      <label class="small" data-rsizebox title="画笔、橡皮的粗细（原图像素）">粗细 <input type="range" data-rsize min="4" max="400" step="2"> <span data-rsizenum class="muted"></span></label>
      <button type="button" class="btn" data-rundo title="撤销上一笔（Ctrl+Z）">撤销</button><button type="button" class="btn" data-rclear>清空</button>
      <span class="small muted" data-rinfo></span></div>
    <div class="region-stage"><div class="region-wrap"><img alt="" draggable="false"><canvas></canvas></div></div>
    <div class="region-form"></div></div>`;
  if (!modal.open) modal.showModal();
  bindFixTabs(t, 'mask');
  const $ = q => modal.querySelector(q);
  const img = $('.region-wrap img'), cv = $('.region-wrap canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
  const form = $('.region-form'), dlg = $('.region-dlg');
  const alive = () => modal.open && modal.contains(dlg);
  const undo = [];
  const curModel = () => st.bar ? drawBarModel(st.bar) : null;
  const local = () => curModel()?.engine === 'comfyui';

  // ---- 画遮罩：canvas 和原图一样大（按原图像素记），用 CSS 缩到和图一样大显示 ----
  await new Promise(res => { img.onload = res; img.onerror = res; img.src = src; });
  if (!alive()) return;
  if (!img.naturalWidth) { form.innerHTML = '<p class="err">图无法读取</p>'; return; }
  cv.width = img.naturalWidth; cv.height = img.naturalHeight;
  st.size = Math.max(8, Math.round(Math.max(cv.width, cv.height) / 25 / 2) * 2);
  ctx.fillStyle = ctx.strokeStyle = 'rgb(255, 64, 64)';
  const pt = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  const snap = () => ctx.getImageData(0, 0, cv.width, cv.height);
  const changed = () => { st.crop = null; st.quote = null; st.resume = null; paintInfo(); paintForm(); };
  let drag = null;
  cv.addEventListener('pointerdown', e => {
    if (e.button !== 0 || st.busy) return;
    e.preventDefault();
    try { cv.setPointerCapture(e.pointerId); } catch { /* 合成的事件没有真指针 */ }
    const before = snap();
    undo.push(before); if (undo.length > 8) undo.shift();
    const [x, y] = pt(e);
    drag = { x, y, before, last: [x, y] };
    if (st.tool !== 'rect') stroke(x, y, x, y);
  });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    const [x, y] = pt(e);
    if (st.tool === 'rect') {
      ctx.putImageData(drag.before, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillRect(Math.min(drag.x, x), Math.min(drag.y, y), Math.abs(x - drag.x), Math.abs(y - drag.y));
    } else stroke(...drag.last, x, y);
    drag.last = [x, y];
  });
  const end = () => {
    if (!drag) return;
    const [x, y] = drag.last;
    const tiny = st.tool === 'rect' && (Math.abs(x - drag.x) < 3 || Math.abs(y - drag.y) < 3);
    if (tiny) { ctx.putImageData(drag.before, 0, 0); undo.pop(); }
    else { if (st.tool !== 'erase') st.painted = true; if (st.tool === 'brush') st.usedBrush = true; }
    drag = null;
    if (!tiny) changed();
  };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  function stroke(x0, y0, x1, y1) {
    ctx.globalCompositeOperation = st.tool === 'erase' ? 'destination-out' : 'source-over';
    ctx.lineWidth = st.size; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 + 0.01, y1); ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
  }
  const doUndo = () => { const s = undo.pop(); if (s && !st.busy) { ctx.putImageData(s, 0, 0); changed(); } };
  $('[data-rundo]').onclick = doUndo;
  $('[data-rclear]').onclick = () => { if (st.busy) return; undo.push(snap()); ctx.clearRect(0, 0, cv.width, cv.height); st.painted = false; st.usedBrush = false; changed(); };
  const onKey = e => { if (alive() && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.closest?.('textarea, input')) { e.preventDefault(); doUndo(); } };
  document.addEventListener('keydown', onKey);
  modal.addEventListener('close', () => document.removeEventListener('keydown', onKey), { once: true });
  const sizeIn = $('[data-rsize]');
  sizeIn.max = Math.max(40, Math.round(Math.max(cv.width, cv.height) / 4));
  sizeIn.value = st.size;
  sizeIn.oninput = () => { st.size = +sizeIn.value; paintTools(); };
  modal.querySelectorAll('[data-rtool]').forEach(b => b.onclick = () => { st.tool = b.dataset.rtool; paintTools(); });
  // 圈的范围（遮罩里不透明的地方）的外框，原图像素；没圈返回 null
  function maskBox() {
    const a = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let y = 0, i = 3; y < cv.height; y++) for (let x = 0; x < cv.width; x++, i += 4) if (a[i] > 127) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
  }
  function paintTools() {
    modal.querySelectorAll('[data-rtool]').forEach(b => b.classList.toggle('on', b.dataset.rtool === st.tool));
    $('[data-rsizebox]').hidden = st.tool === 'rect';
    $('[data-rsizenum]').textContent = st.size + ' px';
    cv.dataset.tool = st.tool;
  }
  function paintInfo() {
    const b = st.painted ? maskBox() : null;
    if (!b) st.painted = false;
    $('[data-rinfo]').textContent = b ? `已选 ${b[2] - b[0]}×${b[3] - b[1]}（原图 ${cv.width}×${cv.height}）` : `原图 ${cv.width}×${cv.height}，框选或涂抹区域`;
  }

  // ---- 下面的表：这块改成什么、用哪个模型、报价 / 重画、结果 ----
  function paintForm() {
    if (!alive()) return;
    const m = curModel();
    const models = st.models || [];
    const ready = st.painted && st.text.trim() && m && !st.busy;
    const why = !st.painted ? '先在图上圈一块' : !st.text.trim() ? '先写这块改成什么' : !m ? '没有能用的模型' : '';
    const main = (attr, label) => ({ attr, label, disabled: !ready, why });
    let row = '';
    if (m && local()) row = drawBarHtml(st.bar, { busy: st.busy, main: main('data-rgo', st.busy ? '正在出图…' : '出图') });
    else if (m && !st.quote) row = drawBarHtml(st.bar, { busy: st.busy, main: main('data-rquote', st.busy ? '正在报价…' : '报价') });
    else if (m) row = drawBarHtml(st.bar, { busy: st.busy, before: `<span class="small">${quoteHtml(st.quote)}</span>`, main: main('data-rdraw', st.busy ? '正在出图…' : drawPriceLabel(st.quote)) });
    form.innerHTML = `<label class="label" for="region-text">这块改成什么</label>
      <textarea id="region-text" data-rtext rows="3" placeholder="${m && local() ? '英文标签，写这块是什么，例如 open hand, five fingers, holding a brush' : '例如：右手画成张开的手，五根手指'}">${esc(st.text)}</textarea>
      <div class="region-run">
        ${st.models ? (models.length ? row
          : `<span class="state-chip" data-state="bad" title="本地模型要在模型档案里挂局部重绘的工作流（operations.inpaint.workflow），在线模型要在「模型」页勾上">没有能用的模型</span><button type="button" class="btn" data-ropenmodels>前往启用</button>`)
          : st.modelsErr ? `<span class="err small">${esc(st.modelsErr)}</span>` : '<span class="muted small">正在读模型…</span>'}
</div>
      ${st.prompt && m && !local() ? `<details class="small region-prompt"><summary class="muted">发给模型的提示词</summary><p>${esc(st.prompt)}</p></details>` : ''}
      ${st.busy ? `<div class="sheet-progress">${drawProgressHtml(st.progress, st.log.at(-1) || st.msg)}</div>` : st.msg ? `<p class="small ${st.msgErr ? 'err' : 'muted'}">${esc(st.msg)}</p>` : ''}
      ${st.busy && !local() ? '<p class="muted small">关闭此窗口后继续出图，完成的图在<a href="#/drafts">作品</a>里。</p>' : ''}
      ${st.files.length ? `<div class="label">已完成 <span class="muted small">选择一张贴回原图，仅替换所选区域</span></div>
        <div class="sheet-results" data-zoomset>${st.files.map((f, i) => `<figure><img src="${dataUrl(f)}" data-zoom="${dataUrl(f)}" data-caption="完成的第 ${i + 1} 张" alt="">
          <figcaption>${st.pasted.has(f) ? '<span class="tag ok">已贴回</span>' : `<button type="button" class="btn primary" data-rpaste="${esc(f)}">贴回</button>`}</figcaption></figure>`).join('')}</div>` : ''}
      ${st.done ? `<p class="small"><span class="tag ok">已贴回</span> ${esc(st.done.label)} <button type="button" class="btn" data-rshow>看结果</button></p>` : ''}`;
    bindForm();
  }
  function bindForm() {
    const q = s => form.querySelector(s);
    const ta = q('[data-rtext]');
    ta.oninput = () => {
      const had = !!st.text.trim();
      st.text = ta.value; st.quote = null; st.resume = null; st.prompt = '';
      if (had !== !!st.text.trim()) { const pos = ta.selectionStart; paintForm(); const t2 = q('[data-rtext]'); t2.focus(); t2.setSelectionRange(pos, pos); }
    };
    ta.onchange = () => paintForm();
    // 出图条：换了模型提示词要重写；改了分辨率、LoRA、参数报的价就不算了
    if (st.bar) drawBarBind(form, st.bar, what => {
      if (what === 'model') { fitModel(); st.prompt = ''; }
      if (what !== 'view') {
        if (st.quote) requoteSoon(() => { if (alive() && !st.busy && !st.quote && st.painted && st.text.trim() && curModel() && !local()) runOnline(true); });
        st.quote = null; st.resume = null;
      }
      paintForm();
    });
    const om = q('[data-ropenmodels]');
    if (om) om.onclick = () => openModelSettings();
    const go = q('[data-rgo]'); if (go) go.onclick = runComfy;
    const qt = q('[data-rquote]'); if (qt) qt.onclick = () => runOnline(true);
    const dr = q('[data-rdraw]'); if (dr) dr.onclick = () => runOnline(false);
    form.querySelectorAll('[data-rpaste]').forEach(b => b.onclick = () => pasteBack(b.dataset.rpaste, b));
    const sh = q('[data-rshow]'); if (sh) sh.onclick = showDone;
  }
  // 换了模型：本地模型的提示词是英文标签，开头先放上画质词（分辨率、张数出图条自己收拢）
  function fitModel() {
    const m = curModel();
    if (!m) return;
    if (m.engine === 'comfyui' && !st.text.trim()) st.text = 'masterpiece, best quality, ';
    if (m.engine !== 'comfyui' && /^masterpiece, best quality,\s*$/.test(st.text)) st.text = '';
  }

  // 裁块和遮罩：圈的范围没变就用上次的
  async function ensureCrop() {
    if (st.crop) return st.crop;
    st.crop = await api('POST', '/api/region/crop', { target, mask: cv.toDataURL('image/png'), shape: st.usedBrush ? 'brush' : 'rect' });
    return st.crop;
  }
  const setBusy = (on, msg = '') => { st.busy = on; st.msg = msg; st.msgErr = false; if (on) { st.progress = null; st.log = []; } paintForm(); };
  // 页面在后台时的提醒（notify.js）：在哪 = 配方名，或角色名
  const tell = (ok, text, job = '') => notifyDone({ ok, text, job, where: target.recipe ? recipeWhere(target.recipe) : (byId(LIB.characters || [], target.character)?.name || ''),
    recipe: target.recipe || '', href: target.character ? '#/character/' + encodeURIComponent(target.character) : '' });
  const fail = e => { st.busy = false; st.msg = e.message; st.msgErr = true; paintForm(); if (!alive()) toast(e.message); tell(false, '局部重绘出图失败：' + e.message, e.job); };

  // 本机 ComfyUI：交给后台跑，出好自动贴回；这里每 1.5 秒看一次进度
  async function runComfy() {
    setBusy(true, '裁图…');
    try {
      const c = await ensureCrop();
      const b = drawBarBody(st.bar), ps = b.params || {};
      const job = await api('POST', '/api/region/comfy', { target, model: b.model, prompt: st.text, denoise: ps.denoise ?? REGION_DENOISE, negative: ps.negative, seed: ps.seed, loras: b.loras,
        cropBox: c.cropBox, comfy: c.comfy, mask: c.mask, bbox: c.bbox, shape: c.shape });
      drawCardTrack('comfy:' + job.id);
      for (;;) {
        await new Promise(r => setTimeout(r, 1500));
        const j = (await api('GET', '/api/comfy/jobs')).find(x => x.id === job.id);
        if (!j) throw new Error('任务不见了（后台重启过？）');
        st.progress = j.progress; st.msg = j.step || '';
        if (alive()) { const bar = form.querySelector('.sheet-progress'); if (bar) bar.innerHTML = drawProgressHtml(st.progress, st.msg); }
        if (j.state === 'running') continue;
        if (j.state !== 'done') throw Object.assign(new Error('ComfyUI 出图失败：' + (j.error || '未返回原因')), { job: 'comfy:' + job.id });
        await finished(j.result, 'comfy:' + job.id);
        break;
      }
    } catch (e) { fail(e); }
  }
  // 在线模型：先报价（不扣分），点「出图」才按报的价出（/api/draw，和设定图同一套），出好的图在草稿里，挑一张贴回
  async function runOnline(quote) {
    requoteStop();
    setBusy(true, quote ? '裁图…' : '');
    try {
      let body;
      if (quote) {
        const c = await ensureCrop(), m = curModel();
        const p = await api('GET', `/api/region/prompt?${new URLSearchParams({ text: st.text, model: st.bar.model })}`);
        st.prompt = p.prompt;
        const ratio = fixRatio(m, c.ratio), b = drawBarBody(st.bar);
        body = { prompt: p.prompt, model: b.model, ratio, resolution: b.resolution, count: b.count, refs: [c.crop, c.mark].slice(0, p.refs), name: 'inpaint', quote: true,
          origin: { kind: 'region', recipe: target.recipe || '', character: target.character || '' } };
      } else body = resumeBody(st.resume, st.quote);
      const j = await fixDraw(body, j => {
        st.log = j.log || []; st.progress = j.progress;
        if (alive()) { const bar = form.querySelector('.sheet-progress'); if (bar) bar.innerHTML = drawProgressHtml(st.progress, st.log.at(-1)); }
      });
      if (j.state === 'quote') { st.quote = j.result.quote || {}; st.resume = j.result.resume; }
      else { st.files = [...j.result.files, ...st.files]; st.quote = null; st.resume = null; }
      st.busy = false; st.msg = '';
      if (alive()) { paintForm(); if (!quote) form.querySelector('.sheet-results')?.scrollIntoView({ block: 'nearest' }); } // 图在窗口下半截，滚过去
      else if (st.files.length && !quote) toast('局部重绘已完成，在「作品」页；重新点「修图…」不会自动贴回，如需贴回请勿关闭窗口');
      if (!quote && st.files.length) tell(true, '局部重绘已完成，选择一张贴回', j.job);
    } catch (e) { fail(e); }
  }
  async function pasteBack(file, b) {
    b.disabled = true;
    try {
      const c = st.crop;
      if (!c) throw new Error('圈的范围变了，重新报价再出');
      const r = await api('POST', '/api/region/paste', { target, file, cropBox: c.cropBox, mask: c.mask, bbox: c.bbox, shape: c.shape, prompt: st.text, model: st.bar.model });
      st.pasted.add(file);
      await finished(r);
    } catch (e) { b.disabled = false; toast(e.message); }
  }
  // 贴好了：刷新页面数据，告诉用户记成了哪条
  async function finished(r, job) {
    st.busy = false; st.msg = '';
    st.done = r?.kind === 'run' ? { label: `保存为 ${r.run.id}（局部重绘 · 从 ${target.run} 改来）`, r }
      : r?.duplicate ? { label: '与已有参考图相同，未重复保存', r } : { label: `存成参考图 ${r?.ref?.file?.split('/').pop() || ''}`, r };
    await load(); render();
    if (alive()) paintForm();
    toast('局部重绘已完成：' + st.done.label);
    tell(true, '局部重绘已完成', job);
  }
  function showDone() {
    const r = st.done?.r;
    if (r?.kind === 'run') { const rr = byId(LIB.recipes, target.recipe), x = rr && byId(rr.runs, r.run.id); if (x) { const z = runZoom(rr, x); showImage(z.src, z.caption, z.ctx); } }
    else if (r?.ref) { const c = byId(LIB.characters, target.character); if (c) showImage(dataUrl(`${c._dir}/${r.ref.file}`), r.ref.file.split('/').pop()); }
  }

  paintTools(); paintInfo(); paintForm();
  try {
    st.models = await api('GET', '/api/region/models');
    const cur = target.recipe ? (() => { const r = byId(LIB.recipes, target.recipe), x = r && byId(r.runs, target.run); return r && x ? runModel(r, x) : ''; })() : '';
    // 默认：这张图用的模型能做就用它，不然第一个本地模型（不花钱），再不然第一个
    const model = (st.models.find(m => m.kind === 'local' && normName(m.name).startsWith(normName(cur).replace(/[（(].*$/, ''))) || st.models.find(m => m.kind === 'local') || st.models[0])?.id || '';
    st.bar = drawBarState(st.models, { model, slot: 'inpaint', params: ['denoise', 'negative', 'seed'], defaults: { denoise: REGION_DENOISE }, inline: ['denoise'] });
    fitModel();
  } catch (e) { st.modelsErr = e.message; }
  paintForm();
}
