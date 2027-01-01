// ArtLoom 前端 · 3D 对比的窗口：两个 3D 模型并排、叠放、找不同，辅助线、部件开关、换版本。
// 从「作品」多选两个 3D 模型点「对比」（drafts.js）、3D 详情的「和上一版对比」进。画面在 compare3d-scene.js，标差别在 compare3d-marks.js，部件在 model-looks.js。
// 不动就不画：镜头、部件、看法变了才画一格；切走时停，回来补画。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 上一版是哪个 ----------
const c3Stem = file => file.split('/').pop().replace(/\.[^.]+$/, '');
// 「名字-三位序号-改了什么」：Mika-012-额头 → { name: 'Mika', n: 12 }
const c3Seq = file => { const m = /^(.+?)[-_ ](\d{3})(?=[-_ ]|$)/.exec(c3Stem(file)); return m && { name: m[1], n: Number(m[2]) }; };
// 先看序号、再看时间：文件的时间常常和做的先后对不上。没有序号的取时间上的前一个
function c3Prev(items, it) {
  const all = items.filter(x => x !== it && x.type === '3d' && canView3d(x.file) && !x.discarded), me = c3Seq(it.file), at = x => String(x.at || '');
  const before = me ? all.filter(x => { const s = c3Seq(x.file); return s && s.name === me.name && s.n < me.n; }) : it.at ? all.filter(x => x.at && at(x) < at(it)) : [];
  return before.sort((a, b) => (me ? c3Seq(b.file).n - c3Seq(a.file).n : 0) || at(b).localeCompare(at(a)))[0] || null;
}
// 同一个项目里能换的，新的在前（有序号的按序号）
const c3Sort = items => items.slice().sort((a, b) => { const x = c3Seq(a.file), y = c3Seq(b.file); return x && y && x.name === y.name && y.n - x.n || String(b.at || '').localeCompare(String(a.at || '')); });

// ---------- 窗口 ----------
const C3_MODES = { side: '并排', blend: '叠放', diff: '找不同' }, C3_RANGES = { body: '全身', face: '脸部' }, C3_VIEWS = { front: '正面', oblique: '斜侧', side: '侧面', back: '背面', top: '头顶' };
// 范围是两档开关，方位是转到哪一面：图标和样子都不一样，免得连成一排分不清
const C3_ICONS = {
  body: '<circle cx="12" cy="4.5" r="2.5"/><path d="M12 7v7M7 10h10M12 14l-3.5 7M12 14l3.5 7"/>',
  face: '<circle cx="12" cy="9" r="5.5"/><path d="M3.5 21c.8-3.7 4-5.5 8.5-5.5s7.7 1.8 8.5 5.5"/>',
  front: '<circle cx="12" cy="12" r="8.5"/><path class="eye" d="M8.8 11.5v1.5M15.2 11.5v1.5"/>',
  oblique: '<circle cx="12" cy="12" r="8.5"/><path class="eye" d="M7 11.5v1.5M12 11.5v1.5"/>',
  side: '<path d="M5.3 9A8.5 8.5 0 1 1 5.3 15l-2.8-1.5z"/><path class="eye" d="M8.5 10v1.5"/>',
  back: '<circle class="hair" cx="12" cy="12" r="8.5"/>',
  top: '<circle class="hair" cx="12" cy="11" r="7.5"/><path d="M10 18.3l2 3.2 2-3.2M4.5 9.5c-2 .2-2 3 0 3.2M19.5 9.5c2 .2 2 3 0 3.2"/>',
};
const c3Icon = k => C3_ICONS[k] ? `<svg class="c3-icon" viewBox="0 0 24 24" aria-hidden="true">${C3_ICONS[k]}</svg>` : '';
const C3_FLIP_MS = 700; // 来回切换：每个停多久
let c3Ui = null; // 现在开着的对比（测试也看它）
onPageSight(seen => { if (seen) c3Ui?.wake(); });

const c3Why = e => e.why || (/\b404\b/.test(e.message) ? '文件已不存在' : /fetch|network/i.test(e.message) ? '读取失败，请检查 ArtLoom 是否在运行' : '文件已损坏，或不是有效的 GLB、VRM 文件');

async function sbs3d(files) {
  const picked = files.map(draftItemOf).filter(x => x.it); // drafts.js
  if (picked.length !== 2) return toast('请选择 2 个 3D 模型');
  const seg = (key, map, label, cls = 'c3-seg') => `<span class="${cls}" role="group" aria-label="${label}">${Object.entries(map).map(([v, t]) => `<button type="button" data-c3${key}="${v}">${/range|angle/.test(key) ? c3Icon(v) : ''}${t}</button>`).join('')}</span>`;
  modal.innerHTML = `<div class="dlg c3-dlg"><div class="dlg-head c3-head"><b>对比 3D 模型</b>${seg('mode', C3_MODES, '看法')}
      <span class="c3-sub" data-c3for="blend"><input type="range" min="0" max="100" value="50" data-c3amount aria-label="从左边变到右边" title="从左边变到右边"><button type="button" class="btn" data-c3flip title="两个轮流显示，改动的地方会跳动">来回切换</button></span>
      <span class="c3-sub" data-c3for="diff">${seg('mark', { line: '画线', heat: '上色' }, '标记方式')}<span class="c3-legend" data-c3legend title="只看形状：离右边模型的表面有多远。贴图的改动、顺着表面的平移看不出来，请用「画线」或「来回切换」">没动<i></i><span data-c3limit></span></span><span class="muted small" data-c3left role="status"></span></span>
      <button type="button" class="btn" data-close>关闭</button></div>
    <div class="c3-bar"><span class="c3-cam"><span class="c3-label">范围</span>${seg('range', C3_RANGES, '范围')}</span>
      <span class="c3-cam c3-turn"><span class="c3-label">方位</span>${seg('angle', C3_VIEWS, '方位', 'c3-angles')}</span>
      <span class="c3-cam c3-looks"><span class="c3-label">样子</span><span class="c3-seg" role="group" aria-label="样子">${viewBtns3d('data-c3look')}</span></span>
      <span class="c3-tools"><button type="button" class="btn" data-c3clear title="去掉所有横线">清除横线</button><button type="button" class="btn" data-c3guides title="两边同一位置显示十字线；点一下留一条横线，再点去掉">辅助线</button>
        <span class="c3-pop-at"><button type="button" class="btn" data-c3parts aria-expanded="false" title="显示或隐藏妆容、服装、部件，两边同名的一起">部件</button><div class="c3-pop c3-parts" data-c3partlist hidden></div></span></span></div>
    <div class="c3-stages">${picked.map(() => '<div class="c3-stage"><p class="c3-msg" role="status"></p></div>').join('')}<span class="c3-beam" data-c3beam>${LIGHT_3D}</span></div>
    <div class="c3-feet">${picked.map((_, i) => `<div class="c3-foot" data-c3foot="${i}"><span class="c3-pop-at"><button type="button" class="btn c3-name" data-c3pick="${i}" aria-expanded="false"><i class="c3-dot" aria-hidden="true"></i><span></span>${cineIcon('down', 16)}</button><div class="c3-pop c3-versions" data-c3versions="${i}" hidden></div></span>
      <span class="acts"><button type="button" class="btn" data-c3save="${i}" title="把定稿复制到角色文件夹">存进角色…</button><button type="button" class="btn" data-c3bad="${i}"></button></span></div>`).join('')}</div></div>`;
  const $ = s => modal.querySelector(s), $$ = s => [...modal.querySelectorAll(s)], box = $('.c3-dlg');
  const sides = picked.map((x, i) => ({ ...x, scene: null, turn: 0, wrap: $$('.c3-stage')[i], foot: $(`[data-c3foot="${i}"]`), msg: $$('.c3-msg')[i] }));
  const ui = { mode: 'side', heat: false, flip: false, guides: false, look: '', beam: CLAY_TURN, amount: .5, lines: [] };
  const on = new AbortController(), sig = { signal: on.signal };
  let closed = false, raf = 0, hot = 0, still = 0, stale = true, lead = null, looks = [], lastView = null, mix = null, heat = null, guides = null, flipper = 0, dirty = false, saved = false;
  const both = () => sides.every(s => s.scene), other = s => sides[1 - sides.indexOf(s)];

  // ---- 画 ----
  const frame = () => {
    raf = 0;
    if (closed || pageUnseen()) return;
    const live = sides.map(s => s.scene).filter(Boolean);
    let moving = false;
    for (const s of live) moving = s.orbit.controls.update() || moving; // 松手后还会滑一小段
    if (both()) other(lead).scene.orbit.follow(lead.scene.orbit);
    heat?.update();
    still++;
    for (const s of live) if (s.paint()) { stale = true; still = 0; }
    if (mix && stale && mix.draw(ui.mode === 'diff', ui.amount)) c3.mixes++;
    guides?.draw();
    paintView();
    if (stale) hot = 2;
    stale = false;
    if (moving && still < 15 || hot-- > 0) // 滑到看不出来了就停，不等它完全停住
      raf = requestAnimationFrame(frame);
  };
  const wake = () => { hot = 2; still = 0; raf ||= requestAnimationFrame(frame); };
  const c3 = c3Ui = { sides, ui, wake, mixes: 0, get heat() { return heat; }, get raf() { return raf; } };

  // ---- 按钮的状态 ----
  const press = (sel, yes) => $$(sel).forEach(b => b.setAttribute('aria-pressed', !!yes(b)));
  let viewNow = '';
  const paintView = () => {
    const v = lead?.scene?.orbit.view || lastView, now = v ? `${v.range} ${v.angle}` : '';
    if (now === viewNow) return;
    viewNow = now;
    press('[data-c3range]', b => v && b.dataset.c3range === v.range); press('[data-c3angle]', b => v && b.dataset.c3angle === v.angle);
  };
  const names = () => sides.forEach((s, i) => s.foot.classList.toggle('resting', ui.mode === 'blend' && ui.flip && ui.amount !== i));
  const paintBar = () => {
    const ok = both(), colors = ui.mode === 'diff' && ui.heat;
    press('[data-c3mode]', b => b.dataset.c3mode === ui.mode); press('[data-c3mark]', b => (b.dataset.c3mark === 'heat') === ui.heat); press('[data-c3flip]', () => ui.flip); press('[data-c3guides]', () => ui.guides); press('[data-c3look]', b => b.dataset.c3look === ui.look);
    $$('[data-c3for]').forEach(e => { e.hidden = e.dataset.c3for !== ui.mode; });
    $('[data-c3legend]').hidden = !colors; if (!colors) $('[data-c3left]').textContent = '';
    $('[data-c3clear]').hidden = !ui.guides || !ui.lines.length;
    $$('[data-c3mode]:not([data-c3mode=side]), [data-c3guides]').forEach(b => { b.disabled = !ok; });
    $$('[data-c3look]').forEach(b => { b.disabled = !sides.some(s => s.scene) || ok && colors; }); // 「上色」自己有一套画法
    $('[data-c3beam]').hidden = ui.look !== 'light' || ok && colors;
    $$('[data-c3range], [data-c3angle], [data-c3parts]').forEach(b => { b.disabled = !sides.some(s => s.scene); });
    $('[data-c3amount]').value = Math.round(ui.amount * 100);
    for (const [k, v] of Object.entries({ paper: ui.look === 'shape' && !(ok && colors), stacked: ok && ui.mode !== 'side', coloring: ok && colors, lining: ok && ui.mode === 'diff' && !ui.heat, guiding: ok && ui.guides })) box.classList.toggle(k, v);
    names();
  };
  // 两边同名（同一个名字出了几次）就带上时间
  const paintName = s => {
    const n = modelName(s.it), name = n === modelName(other(s).it) ? `${n} · ${draftTime(s.it.at)}` : n, b = s.foot.querySelector('.c3-name');
    b.querySelector('span').textContent = name; b.title = `${s.it.file}\n点击更换为同一项目的其他模型`; b.setAttribute('aria-label', `${name}，更换模型`);
  };
  const paintFoot = s => {
    const bad = s.foot.querySelector('[data-c3bad]');
    sides.forEach(paintName);
    bad.textContent = s.it.discarded ? '恢复' : '弃用'; bad.title = s.it.discarded ? '恢复到作品中' : '从作品中隐藏，文件保留，可在「已弃用」中恢复';
    s.foot.classList.toggle('off', !!s.it.discarded); s.foot.querySelector('[data-c3save]').disabled = !!s.it.discarded;
  };

  // ---- 接上、拆开两边 ----
  const unlink = () => { mix?.dispose(); heat?.dispose(); guides?.dispose(); mix = heat = guides = null; };
  const link = () => {
    clearInterval(flipper); flipper = 0;
    paintBar();
    const colors = ui.mode === 'diff' && ui.heat, paint = () => sides.forEach((s, i) => s.scene?.setView(colors && !i && both() ? '' : ui.look, ui.beam));
    if (!both()) { unlink(); paint(); return wake(); }
    const [l, r] = sides.map(s => s.scene);
    l.orbit.alignHeads = r.orbit.alignHeads = ui.mode !== 'side' || ui.guides; // 叠起来、对着线看时，不是同一个身体的两个先按头对齐
    if (!colors) { heat?.dispose(); heat = null; }
    paint(); // 左边「上色」时自己换材质：先换回原来的再交给它，收了它再变素模
    if (colors && !heat) {
      const { limit, metres } = c3HeatLimit(l.orbit.height), left = $('[data-c3left]');
      $('[data-c3limit]').textContent = metres ? `${limit * 1000} 毫米以上` : '动得多';
      heat = new C3Heat(l, r, r.orbit.alignment(l.orbit), limit, () => { l.redraw(); wake(); }, (n, max) => {
        const t = n < 0 ? '无法计算，请用「画线」' : n ? `正在计算，还剩 ${n} 块` : metres ? max > limit * .999 ? '' : `最大 ${(max * 1000).toFixed(2)} 毫米` : '';
        if (left.textContent !== t) left.textContent = t;
      });
    }
    if (ui.mode === 'side' || colors) { mix?.dispose(); mix = null; }
    else if (!mix) { mix = new C3Mix(l.orbit.canvas, r.orbit.canvas); sides[0].wrap.append(mix.canvas); }
    if (!ui.guides) { guides?.dispose(); guides = null; }
    else guides ||= new C3Guides(l, r, ui.lines, () => { paintBar(); wake(); });
    if (ui.mode === 'blend' && ui.flip) flipper = setInterval(() => { if (pageUnseen()) return; ui.amount = ui.amount === 1 ? 0 : 1; stale = true; paintBar(); wake(); }, C3_FLIP_MS);
    stale = true; wake();
  };
  const paintParts = () => {
    const list = $('[data-c3partlist]'), y = list.scrollTop;
    looks = mergeLooks(...sides.map(s => s.scene?.looks || []));
    list.innerHTML = looks.map((g, i) => `<div class="c3-group"><label class="check"><input type="checkbox" data-c3group="${i}"> <b>${esc(g.title)}</b></label>${g.parts.map((p, k) => `<label class="check"><input type="checkbox" data-c3part="${i},${k}"> <span title="${esc(p.name)}">${esc(p.label)}</span>${both() && p.only !== null ? `<span class="muted small">仅${p.only ? '右' : '左'}边</span>` : ''}</label>`).join('')}</div>`).join('') || '<p class="muted small">没有可开关的部件</p>';
    checkParts(); list.scrollTop = y;
  };
  const checkParts = () => {
    $$('[data-c3part]').forEach(b => { const [i, k] = b.dataset.c3part.split(','); b.checked = looksShown(looks[i].parts[k]); });
    $$('[data-c3group]').forEach(b => { const n = looks[b.dataset.c3group].parts.filter(looksShown).length, all = looks[b.dataset.c3group].parts.length; b.checked = n > 0; b.indeterminate = n > 0 && n < all; });
    const off = looks.flatMap(g => g.parts).filter(p => !looksShown(p)).length;
    $('[data-c3parts]').textContent = off ? `部件（隐藏 ${off}）` : '部件';
  };

  // ---- 放一个模型到一边：另一边、镜头、部件开关、横线都不动 ----
  const put = async (s, it) => {
    const turn = ++s.turn, gone = () => closed || turn !== s.turn;
    unlink();
    if (s.scene) { lastView = s.scene.orbit.view; s.scene.dispose(); s.scene = null; }
    if (other(s).scene) lead = other(s);
    s.it = it; s.msg.textContent = '正在加载…'; s.msg.title = '';
    paintFoot(s); link();
    try {
      const scene = await C3Scene.load(dataUrl(it.file), s.wrap, gone);
      if (!scene) return;
      if (gone()) return scene.dispose();
      s.scene = scene; s.msg.textContent = '';
      followLooks(looks, scene.looks);
      if (!other(s).scene) { lead = s; if (lastView) scene.orbit.look(lastView); }
      scene.orbit.controls.addEventListener('start', () => { lead = s; scene.orbit.view = { ...scene.orbit.view, angle: null }; });
      scene.orbit.canvas.addEventListener('dblclick', () => look({ range: 'body', angle: 'front' }));
      paintParts(); link();
    } catch (e) {
      if (gone()) return;
      console.warn('3D 对比：', e);
      s.msg.textContent = `无法显示此模型：${c3Why(e)}`; s.msg.title = e.message;
      paintParts(); link();
    }
  };
  const look = to => { lead?.scene?.orbit.look(to); wake(); };

  // ---- 弹出的小单子：部件、换版本 ----
  const pops = $$('.c3-pop'), shut = () => { const open = pops.find(p => !p.hidden); if (open) { open.hidden = true; if (open.matches('.c3-versions')) open.innerHTML = ''; open.previousElementSibling.setAttribute('aria-expanded', false); } return open; };
  const toggle = (btn, fill) => { const pop = btn.nextElementSibling, was = !pop.hidden; shut(); if (was) return; fill?.(pop); pop.hidden = false; btn.setAttribute('aria-expanded', true); };
  const fillVersions = (pop, s) => {
    const list = c3Sort(s.g.items.filter(x => x === s.it || x.type === '3d' && canView3d(x.file) && !x.discarded));
    pop.innerHTML = list.map(x => `<button type="button" data-c3to="${esc(x.file)}" aria-pressed="${x === s.it}" ${x === other(s).it ? 'disabled title="正在另一边显示"' : `title="${esc(x.file)}"`}>${x.poster ? `<img src="${thumbUrl(x.poster)}" ${LAZY} alt="">` : `<i>${cineIcon('3d')}</i>`}<span>${esc(modelName(x))}<small class="muted">${esc(draftTime(x.at))}</small></span></button>`).join('');
    pop.querySelectorAll('[data-c3to]').forEach(b => b.onclick = () => { const to = list.find(x => x.file === b.dataset.c3to); shut(); s.foot.querySelector('.c3-name').focus(); if (to !== s.it || !s.scene) put(s, to); });
    requestAnimationFrame(() => pop.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' }));
  };
  $('[data-c3parts]').onclick = e => toggle(e.currentTarget);
  sides.forEach(s => { const b = s.foot.querySelector('.c3-name'); b.onclick = () => toggle(b, pop => fillVersions(pop, s)); });
  box.addEventListener('pointerdown', e => { if (!e.target.closest('.c3-pop-at')) shut(); }, { capture: true, ...sig });
  modal.oncancel = e => { if (shut()) e.preventDefault(); }; // Esc：先收单子，再关窗口

  // ---- 点 ----
  $$('[data-c3mode]').forEach(b => b.onclick = () => { ui.mode = b.dataset.c3mode; if (ui.mode !== 'blend') { if (ui.flip) ui.amount = .5; ui.flip = false; } link(); });
  $$('[data-c3mark]').forEach(b => b.onclick = () => { ui.heat = b.dataset.c3mark === 'heat'; link(); });
  $('[data-c3amount]').oninput = e => { ui.amount = e.target.value / 100; ui.flip = false; link(); };
  $('[data-c3flip]').onclick = () => { ui.flip = !ui.flip; ui.amount = ui.flip ? 1 : .5; link(); };
  $('[data-c3guides]').onclick = () => { ui.guides = !ui.guides; link(); };
  $$('[data-c3look]').forEach(b => b.onclick = () => { ui.look = b.dataset.c3look; link(); });
  const beam = $('[data-c3beam] input'); beam.value = ui.beam;
  beam.oninput = () => { ui.beam = Number(beam.value); sides.forEach(s => s.scene?.setView(s.scene.clay.view, ui.beam)); wake(); };
  $('[data-c3clear]').onclick = () => { ui.lines.length = 0; paintBar(); wake(); };
  $$('[data-c3range]').forEach(b => b.onclick = () => look({ range: b.dataset.c3range }));
  $$('[data-c3angle]').forEach(b => b.onclick = () => look({ angle: b.dataset.c3angle }));
  $('[data-c3partlist]').onchange = e => {
    const { c3part, c3group } = e.target.dataset;
    if (c3group) looksShow(looks[c3group].parts, e.target.checked); else { const [i, k] = c3part.split(','); looksShow([looks[i].parts[k]], e.target.checked); }
    checkParts(); wake();
  };
  sides.forEach(s => {
    s.foot.querySelector('[data-c3save]').onclick = async () => { if (await saveModelToChar(s.it.file, '', true)) saved = true; }; // model3d.js
    s.foot.querySelector('[data-c3bad]').onclick = async () => {
      const { it } = s, off = !it.discarded;
      try { await api('POST', '/api/drafts/discard', { files: [it.file], on: off }); it.discarded = off ? {} : null; dirty = true; paintFoot(s); } catch (e) { toast(e.message); }
    };
  });
  // 在画面上拖、滚、指着，都可能要重画；真的变了才画
  for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointerleave', 'wheel']) $('.c3-stages').addEventListener(t, wake, { capture: true, passive: true, ...sig });

  const ro = new ResizeObserver(() => { for (const s of sides) s.scene?.resize(); stale = true; wake(); });
  sides.forEach(s => ro.observe(s.wrap));
  const close = () => {
    closed = true; cancelAnimationFrame(raf); clearInterval(flipper); ro.disconnect(); on.abort(); unlink();
    for (const s of sides) s.scene?.dispose();
    modal.oncancel = null; if (c3Ui === c3) c3Ui = null;
    if (saved) render(); else if (dirty) { draftUi.picked.clear(); reloadDrafts(); }
  };
  modal.addEventListener('close', close, { once: true });
  $('[data-close]').onclick = () => modal.close();
  sides.forEach(s => { paintFoot(s); s.msg.textContent = '正在加载…'; });
  paintBar();
  if (!modal.open) modal.showModal();
  try { await loadViewer3d('x.vrm'); } catch (e) { for (const s of sides) s.msg.textContent = e.message; return; } // model3d.js：vendor/three-vrm.min.js
  if (!closed) await Promise.all(sides.map(s => put(s, s.it)));
}
