// ArtLoom 前端 · 角色页的「色板」（看、复制、改、删、加，让 AI 看图取色）和「拼设定表」（浏览器 canvas 把已有的设定图和色板拼成一张 PNG）
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 色板：character.json 的 palette（后台 app/palette.mjs 校验，写法见 recipes skill 的 references/schema.md「色板」）----------
// 不写 look 的是共用的（发色、瞳色、肤色……），写了 look 的是那个造型的（衣服、配饰）。AI 手写坏了的（色号不对）页面上不画
const normHexJs = v => { const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(v ?? '').trim()); return m ? '#' + (m[1].length === 3 ? [...m[1]].map(x => x + x).join('') : m[1]).toLowerCase() : null; };
const paletteOf = c => (Array.isArray(c.palette) ? c.palette : []).map((e, i) => ({ ...e, i, hex: normHexJs(e?.hex) })).filter(e => e.hex && e.name);
// 色板分组：共用在前，再按造型顺序；lookId 给了就只要共用 + 这个造型的（拼设定表用）
function paletteGroups(c, lookId) {
  const all = paletteOf(c), looks = looksOf(c);
  const groups = [{ id: '', name: '共用', items: all.filter(e => !e.look) }];
  for (const l of looks) if (!lookId || l.id === lookId) groups.push({ id: l.id, name: l.name, items: all.filter(e => e.look === l.id) });
  return groups.filter(g => g.items.length);
}

function palettePanel(c) {
  const groups = paletteGroups(c), n = groups.reduce((k, g) => k + g.items.length, 0);
  const row = e => `<div class="pal-row">
      <button type="button" class="pal-sw" style="background:${esc(e.hex)}" data-copy="${esc(e.hex)}" title="复制色号 ${esc(e.hex)}"></button>
      <span class="pal-name" title="${esc([e.note, e.from && '取自 ' + e.from].filter(Boolean).join('\n'))}">${esc(e.name)}</span>
      <code class="pal-hex" data-copy="${esc(e.hex)}" title="复制">${esc(e.hex)}</code>
      <button type="button" class="btn icon-btn" data-paledit="${e.i}" title="修改名称、色号">✎</button>
      <button type="button" class="btn danger icon-btn" data-paldel="${e.i}" title="删除这个颜色">×</button></div>`;
  return `<div class="panel" id="sec-palette"><div class="panel-head">
      <h2 title="角色的主色：画图、拆 Live2D 图层、核对颜色用。点色块或色号复制；共用的是发色、瞳色、肤色这些，衣服的颜色按造型分">色板 <span class="tag">${n ? `${n} 个` : '暂无'}</span></h2>
      <span class="acts"><button class="btn" data-paladd>添加</button><button class="btn ${n ? '' : 'primary'}" data-palai title="打开「问 AI」，请它看定稿头像和当前造型的正面全身，取 6～10 个主色写进角色卡">让 AI 取色板</button></span></div>
    ${n ? groups.map(g => `<p class="section-title pal-group">${esc(g.name)}</p><div class="pal-list">${g.items.map(row).join('')}</div>`).join('') : ''}
  </div>`;
}

async function savePalette(c, list) {
  try {
    await api('PUT', `/api/characters/${encodeURIComponent(c.id)}/palette`, { palette: list });
    await load(); render();
    return true;
  } catch (e) { toast(e.message); return false; }
}

// 改一个（i 是 palette 里的下标）或新加一个（i 为 null）
async function paletteForm(c, i) {
  const list = Array.isArray(c.palette) ? c.palette.map(e => ({ ...e })) : [];
  const cur = i == null ? { name: '', hex: '#888888', look: '' } : list[i];
  const looks = looksOf(c);
  const fd = await askForm(i == null ? '添加颜色' : '改颜色', `
    <label>名字 <input name="name" value="${esc(cur.name || '')}" placeholder="例如 发色（主）、瞳色、外套" required maxlength="40"></label>
    <label>色号 <span class="pal-hexin"><input type="color" data-colorpick value="${esc(normHexJs(cur.hex) || '#888888')}"><input name="hex" value="${esc(cur.hex || '')}" placeholder="#c8ccd6" required></span></label>
    <label>属于 <select name="look"><option value="">共用（发色、瞳色、肤色……）</option>${looks.map(l => `<option value="${esc(l.id)}" ${cur.look === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>
    <label>说明 <input name="note" value="${esc(cur.note || '')}" placeholder="可以不写"></label>`, form => {
    const pick = form.querySelector('[data-colorpick]'), text = form.querySelector('[name=hex]');
    pick.oninput = () => { text.value = pick.value; };
    text.oninput = () => { const h = normHexJs(text.value); if (h) pick.value = h; };
  });
  if (!fd) return;
  const hex = normHexJs(fd.get('hex'));
  if (!hex) return toast('色号要写成 #c8ccd6 这样');
  const e = { ...cur, name: String(fd.get('name')).trim(), hex, look: fd.get('look') || '', note: String(fd.get('note') || '').trim() };
  if (!e.look) delete e.look;
  if (!e.note) delete e.note;
  if (i == null) list.push(e); else list[i] = e;
  if (await savePalette(c, list)) toast(i == null ? `已添加：${e.name}` : `已修改：${e.name}`);
}

// 「让 AI 取色板」的那段话：看哪几张图、取哪些颜色、写到哪、写完列表核对（做法在 recipes skill 的 schema.md「色板」）
function paletteAsk(c, lookId) {
  const look = looksOf(c).find(l => l.id === lookId && l.kind !== 'base') || looksOf(c).find(l => l.kind !== 'base');
  const refs = allRefs(c);
  const path = f => f.file.startsWith('@folder/') && c.refFolder ? `${c.refFolder}/${f.file.slice(8)}` : `${c._dir}/${f.file}`;
  const face = refs.find(f => !f.look && f._view === 'portrait-front') || refs.find(f => f._view === 'portrait-front' && (!look || f.look === look.id));
  const own = look ? refs.filter(f => f.look === look.id) : [];
  const body = ['fullbody-front', 'live2d-front', 'body-turnaround', 'halfbody'].map(v => own.find(f => f._view === v)).find(Boolean);
  const lines = [];
  if (face) lines.push(`- ${path(face)}（定稿头像：取发色（有几种都取）、瞳色、肤色、唇色）`);
  if (body) lines.push(`- ${path(body)}（「${look.name}」的${body._view === 'fullbody-front' ? '正面全身' : '全身'}：取发尾、衣服和配饰的主色）`);
  const pick = lines.length ? `看这几张图：\n${lines.join('\n')}` : `这个角色还没有标好图类的定稿头像和正面全身，先从 ${c._dir}/refs/ 里挑最清楚的头像和${look ? `「${look.name}」的` : ''}全身图，告诉我用的哪几张。`;
  return `给角色 ${c.name} 取色板。${pick}
照 recipes skill 的 references/schema.md「色板」做：每张图亲眼看，取 6～10 个主色（发色（有几种都取）、瞳色、肤色、唇色、指甲、衣服主色、配饰……），避开高光和阴影、取中间调，看不准的宁可少取。
用 Edit 写进 ${c._dir}/character.json 的 palette：共用的不写 look${look ? `，「${look.name}」的衣服和配饰写 "look": "${look.id}"` : ''}；from 写从哪张图取的（相对角色文件夹）；已经有的只增改，别删我自己加的。
写完列一张表给我核对：名字、色号、从哪张图、共用还是哪个造型。`;
}

function bindPalette(c) {
  const list = () => Array.isArray(c.palette) ? c.palette.map(e => ({ ...e })) : [];
  view.querySelectorAll('[data-paladd]').forEach(b => b.onclick = () => paletteForm(c, null));
  view.querySelectorAll('[data-paledit]').forEach(b => b.onclick = () => paletteForm(c, +b.dataset.paledit));
  view.querySelectorAll('[data-paldel]').forEach(b => b.onclick = async () => {
    const all = list(), e = all[+b.dataset.paldel];
    if (!e || !(await askConfirm(`删除「${e.name}」（${e.hex}）？`, '', { ok: '删除', danger: true }))) return;
    all.splice(+b.dataset.paldel, 1);
    if (await savePalette(c, all)) toast(`已删除：${e.name}`);
  });
  view.querySelectorAll('[data-palai]').forEach(b => b.onclick = async () => { if (await aiReady()) askNow(paletteAsk(c, sheetLook[c.id]), `让 AI 取「${c.name}」的色板`); });
}

// ---------- 拼设定表：选这个造型已有的设定图和色板，canvas 拼成一张 PNG（不用 AI、不花钱），下载或存进这个造型 ----------
// 排版：标题（角色名 · 造型名）→ 头部三视图一排 → 全身三视图、素体、Live2D 立绘一排 → 表情差分和色板一排。每排按图的宽高比缩到同一个高度
const COMPOSE_ROWS = [
  { title: '头部', slots: ['head'], maxH: 620 },
  { title: '全身', slots: ['turnaround', 'base', 'live2d'], maxH: 1100 },
  { title: '表情', slots: ['expr'], maxH: 520, palette: true },
];
// 一排图缩到同一个高度：总宽放得下、又不超过这一排的最大高度
const fitRowHeight = (aspects, width, gap, maxH) => aspects.length ? Math.min(maxH, (width - gap * (aspects.length - 1)) / aspects.reduce((a, b) => a + b, 0)) : 0;

async function composeSheetDialog(c, lookId) {
  const look = looksOf(c).find(l => l.id === lookId && l.kind !== 'base') || looksOf(c).find(l => l.kind !== 'base');
  if (!look) return toast('这个角色暂无服装造型');
  const slotOf = k => SHEET_SLOTS.find(s => s.key === k);
  const viewName = v => (LIB.views || []).find(x => x[0] === v)?.[1] || v;
  const groups = COMPOSE_ROWS.flatMap(r => r.slots).map(k => ({ key: k, title: slotOf(k).title, items: sheetItems(c, slotOf(k), look.id).map(f => ({ rel: `${c._dir}/${f.file}`, cap: k === 'base' ? '素体' : k === 'expr' ? (f.note || '').replace(/^表情差分[：:]\s*/, '').split(/[（(，,]/)[0] || viewName(f._view) : slotOf(k).title })) }));
  const pal = paletteGroups(c, look.id).flatMap(g => g.items);
  // 默认每类挑第一张；表情差分是一张张出的，最多先挑 6 张
  const picked = new Set(groups.flatMap(g => (g.key === 'expr' ? g.items.slice(0, 6) : g.items.slice(0, 1)).map(x => x.rel)));
  let withPalette = pal.length > 0, canvas = null, drawing = 0;
  const imgs = new Map();
  const loadImg = rel => {
    if (!imgs.has(rel)) imgs.set(rel, new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = dataUrl(rel); }));
    return imgs.get(rel);
  };
  const title = `${c.name} · ${look.name}`;
  const fileName = `${c.name}-${look.name}-设定表.png`.replace(/[\\/:*?"<>|\s]+/g, '_');

  async function draw() {
    const my = ++drawing;
    const W = 2400, M = 64, G = 32, CAP = 44, LABEL = 52;
    const rows = [];
    for (const r of COMPOSE_ROWS) {
      const items = [];
      for (const g of groups.filter(g => r.slots.includes(g.key))) for (const it of g.items) if (picked.has(it.rel)) {
        const im = await loadImg(it.rel);
        if (im && im.naturalWidth) items.push({ ...it, im, ar: im.naturalWidth / im.naturalHeight });
      }
      const palHere = r.palette && withPalette && pal.length;
      if (items.length || palHere) rows.push({ ...r, items, pal: palHere });
    }
    if (my !== drawing) return;
    // 先算每排多高，再画
    const SW = 64, SROW = 80; // 色块边长、色板一行高
    const layout = rows.map(r => {
      const palCols = !r.pal ? 0 : r.items.length ? (pal.length > 6 ? 2 : 1) : 4;
      const palW = r.pal ? (r.items.length ? palCols * 420 : W - 2 * M) : 0;
      const imgW = W - 2 * M - (r.pal && r.items.length ? palW + G * 2 : 0);
      const h = fitRowHeight(r.items.map(x => x.ar), imgW, G, r.maxH);
      const palH = r.pal ? Math.ceil(pal.length / palCols) * SROW : 0;
      return { ...r, h, imgW, palW, palCols, height: LABEL + Math.max(r.items.length ? h + CAP : 0, palH) + G };
    });
    const H = M + 150 + layout.reduce((a, r) => a + r.height, 0) + M / 2;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = Math.round(H);
    const g = cv.getContext('2d');
    const FONT = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#1d1d1f'; g.font = `bold 64px ${FONT}`; g.textBaseline = 'top';
    g.fillText(title, M, M);
    g.fillStyle = '#6b6b70'; g.font = `28px ${FONT}`;
    g.fillText(`设定表 · ${new Date().toLocaleDateString('zh-CN')}`, M, M + 84);
    g.fillStyle = '#e2e2de'; g.fillRect(M, M + 132, W - 2 * M, 2);
    let y = M + 150;
    for (const r of layout) {
      g.fillStyle = '#6b6b70'; g.font = `bold 30px ${FONT}`;
      g.fillText(!r.items.length ? '色板' : r.pal ? `${r.title} · 色板` : r.title, M, y + 8);
      const top = y + LABEL;
      const total = r.items.reduce((a, it) => a + it.ar * r.h, 0) + G * Math.max(0, r.items.length - 1);
      let x = M + Math.max(0, (r.imgW - total) / 2);
      for (const it of r.items) {
        const w = it.ar * r.h;
        g.drawImage(it.im, x, top, w, r.h);
        g.strokeStyle = '#e2e2de'; g.lineWidth = 2; g.strokeRect(x, top, w, r.h);
        g.fillStyle = '#6b6b70'; g.font = `26px ${FONT}`; g.textAlign = 'center';
        g.fillText(it.cap, x + w / 2, top + r.h + 10, w);
        g.textAlign = 'left';
        x += w + G;
      }
      if (r.pal) {
        const px = r.items.length ? W - M - r.palW : M, colW = r.palW / r.palCols;
        pal.forEach((e, k) => {
          const cx = px + (k % r.palCols) * colW, cy = top + Math.floor(k / r.palCols) * SROW;
          g.fillStyle = e.hex; g.fillRect(cx, cy, SW, SW);
          g.strokeStyle = '#c8c8c4'; g.lineWidth = 2; g.strokeRect(cx, cy, SW, SW);
          g.fillStyle = '#1d1d1f'; g.font = `28px ${FONT}`; g.fillText(e.name, cx + SW + 16, cy + 2, colW - SW - 32);
          g.fillStyle = '#6b6b70'; g.font = `24px ui-monospace,Consolas,monospace`; g.fillText(e.hex, cx + SW + 16, cy + 36);
        });
      }
      y += r.height;
    }
    if (my !== drawing) return;
    canvas = rows.length ? cv : null;
    const box = modal.querySelector('[data-preview]');
    if (box) { box.innerHTML = ''; if (canvas) box.append(canvas); else box.innerHTML = '<p class="muted">未挑选图片。</p>'; }
    modal.querySelectorAll('[data-dl],[data-savesheet]').forEach(b => b.disabled = !canvas);
  }

  const blob = () => new Promise((res, rej) => canvas ? canvas.toBlob(b => b ? res(b) : rej(new Error('拼图生成失败')), 'image/png') : rej(new Error('未挑选图片')));
  function paint() {
    const n = groups.reduce((k, g) => k + g.items.length, 0);
    modal.innerHTML = `<div class="dlg form compose-dlg"><div class="dlg-head"><b>拼设定表 · ${esc(title)}</b><button class="btn" data-close>关闭</button></div>
      ${n ? '' : '<p class="warn small">这个造型暂无设定图：先在「设定图」里生成或拖进来。</p>'}
      <div class="compose-pick">${groups.filter(g => g.items.length).map(g => `<div class="compose-group"><span class="small muted">${esc(g.title)}</span>
        <div class="compose-thumbs">${g.items.map(it => `<button type="button" class="compose-thumb ${picked.has(it.rel) ? 'on' : ''}" data-pickimg="${esc(it.rel)}" title="${esc(it.cap)}"><img src="${thumbUrl(it.rel)}" alt=""></button>`).join('')}</div></div>`).join('')}
        ${pal.length ? `<label class="small compose-pal"><input type="checkbox" data-withpal ${withPalette ? 'checked' : ''}> 色板（${pal.length} 个）</label>` : ''}</div>
      <div class="compose-preview" data-preview><p class="muted small">正在拼…</p></div>
      <div class="acts"><button type="button" class="btn" data-dl disabled>下载</button>
        <button type="button" class="btn primary" data-savesheet disabled title="存进「${esc(look.name)}」，图类保存为「拼好的设定表」">存进「${esc(look.name)}」</button></div></div>`;
    if (!modal.open) modal.showModal();
    modal.querySelectorAll('[data-pickimg]').forEach(b => b.onclick = () => {
      const r = b.dataset.pickimg;
      if (picked.has(r)) picked.delete(r); else picked.add(r);
      b.classList.toggle('on', picked.has(r)); draw();
    });
    const wp = modal.querySelector('[data-withpal]');
    if (wp) wp.onchange = () => { withPalette = wp.checked; draw(); };
    modal.querySelector('[data-dl]').onclick = async () => {
      try {
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await blob()), download: fileName });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      } catch (e) { toast(e.message); }
    };
    modal.querySelector('[data-savesheet]').onclick = async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const b = await blob();
        const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = () => rej(fr.error); fr.readAsDataURL(b); });
        const r = await api('POST', `/api/characters/${encodeURIComponent(c.id)}/refs`, { filename: 'character-sheet.png', dataBase64: b64, look: look.id, view: 'character-sheet', analyzed: true,
          note: `拼好的设定表（${look.name}）：${groups.filter(g => g.items.some(it => picked.has(it.rel))).map(g => g.title).concat(withPalette && pal.length ? ['色板'] : []).join('、')}` });
        if (r.duplicate) toast('相同的设定表已存在');
        else { toast(`存进「${look.name}」了`); modal.close(); await load(); render(); }
      } catch (err) { toast(err.message); }
      btn.disabled = !canvas;
    };
  }
  paint();
  await draw();
}
