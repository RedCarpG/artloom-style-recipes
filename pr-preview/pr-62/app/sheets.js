// ArtLoom 前端 · 修手修脸（opsDialog）、角色页的设定图和「生成…」对话框、导出训练集（LoRA）
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 操作：修手、修脸（裁出来修、贴回去，在出图上点）；生成三视图、素体、表情差分（交给 AI 写提示词） ----------
// 能做哪些操作写在模型档案的 operations 里（见 app/operations.mjs）：这里只按档案列，不写死哪个模型能做什么
const opName = id => LIB.operations?.[id]?.name || id;
const opModels = opId => (LIB.models || []).filter(m => m.operations && opId in m.operations);
const regionOps = () => Object.entries(LIB.operations || {}).filter(([id, o]) => o.input === 'region' && opModels(id).length).map(([id]) => id);
const aiOps = () => Object.entries(LIB.operations || {}).filter(([id, o]) => o.input === 'ai' && opModels(id).length).map(([id]) => id);
// 出图的后续（修手、修脸的结果）排在原图后面，一层层往下挂
function withChildren(rs) {
  const ids = new Set(rs.map(x => x.id));
  const kids = x => rs.filter(c => c.from === x.id).flatMap(c => [c, ...kids(c)]);
  return rs.filter(x => !x.from || !ids.has(x.from)).flatMap(x => [x, ...kids(x)]);
}
const NEAR_RATIOS = [[1, 1], [4, 3], [3, 4], [3, 2], [2, 3], [16, 9], [9, 16], [21, 9]];
const nearRatio = (w, h) => NEAR_RATIOS.reduce((b, r) => Math.abs(Math.log(w / h) - Math.log(r[0] / r[1])) < Math.abs(Math.log(w / h) - Math.log(b[0] / b[1])) ? r : b).join(':');

// 「修图」对话框：选操作和目标模型 → 找手或脸、裁好 → 即梦：给裁块和提示词，修好拖回来；ComfyUI：一键跑
function opsDialog(r, x, opId = null) {
  const run = x;
  const st = { op: opId, model: '', data: null, pick: 0 };
  const models = () => st.op ? opModels(st.op) : [];
  const cur = runModel(r, run);
  const pickModel = () => (models().find(m => isModel(m, cur)) || models().find(m => isRecommended(m.status)) || models()[0])?.name || '';
  st.model = pickModel();
  modal.innerHTML = `<div class="dlg ops-dlg"><div class="dlg-head"><b>修图 · ${esc(run.version)} · ${esc(run.id)}</b><button class="btn" data-close>关闭</button></div>
    <div class="ops-head"><span class="seg" data-opseg></span><label class="small">用哪个模型修 <select data-opmodel></select></label></div>
    <div class="ops-body"></div></div>`;
  modal.showModal();
  const seg = modal.querySelector('[data-opseg]'), sel = modal.querySelector('[data-opmodel]'), bodyEl = modal.querySelector('.ops-body');
  const paintHead = () => {
    seg.innerHTML = regionOps().map(id => `<button class="chip ${id === st.op ? 'on' : ''}" data-op="${esc(id)}" title="${esc(LIB.operations[id].hint || '')}">${esc(opName(id))}</button>`).join('');
    sel.innerHTML = models().map(m => `<option ${m.name === st.model ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
    sel.closest('label').hidden = !st.op;
    seg.querySelectorAll('[data-op]').forEach(b => b.onclick = () => {
      if (b.dataset.op === st.op) return;
      st.op = b.dataset.op;
      if (!models().some(m => m.name === st.model)) st.model = pickModel();
      paintHead(); fetchRegions();
    });
  };
  sel.onchange = () => { st.model = sel.value; fetchRegions(); };
  const what = () => LIB.operations[st.op].region === 'face' ? '脸' : '手';
  let seq = 0;
  const fetchRegions = async () => {
    const my = ++seq;
    bodyEl.innerHTML = `<p class="muted">正在找${what()}、裁图……</p>`;
    try {
      const d = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(run.id)}/regions`, { op: st.op, model: st.model });
      if (my !== seq || !modal.open) return;
      st.data = d; st.pick = 0; paintBody();
    } catch (e) { if (my === seq) bodyEl.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  };
  const paintBody = () => {
    const d = st.data, prof = models().find(m => m.name === st.model);
    if (!d.regions.length) {
      bodyEl.innerHTML = `<p class="muted">这张图里没找到${what()}。太小、被挡住或者画得太怪时检测会漏。</p>
        <div class="acts"><button class="btn primary" data-opregion title="在图上自己框出或涂出要修的地方，只重画那块">自己圈</button></div>`;
      bodyEl.querySelector('[data-opregion]').onclick = () => regionDialog({ target: { recipe: r.id, run: run.id }, src: dataUrl(`${r._dir}/${run.file}`), title: `${run.version} · ${run.id}` }); // region.js
      return;
    }
    const g = d.regions[st.pick];
    const label = (c, i) => `${what()}${i + 1}${c.unsure ? '（不太确定是不是' + what() + '）' : ''}`;
    const picker = d.regions.length > 1 ? `<div class="ops-regions"><span class="small muted">找到 ${d.regions.length} 处，修哪个？</span>${d.regions.map((c, i) => `
      <button type="button" class="pick ${i === st.pick ? 'cur' : ''}" data-region="${i}" title="${esc(label(c, i))}"><img src="${dataUrl(c.thumb)}" alt=""><span>${esc(label(c, i))}</span></button>`).join('')}</div>` : '';
    const [w, h] = g.size;
    const figs = [[g.file, `图1：裁好的${what()}（${w}×${h}）`], ...d.refs.map((f, i) => [f, `图${i + 2}：定稿头像`])];
    const figHtml = figs.map(([f, cap]) => `<figure><img src="${dataUrl(f)}" alt=""><figcaption class="small">${esc(cap)}
      <span><button class="btn" data-opcopyimg="${dataUrl(f)}">复制图片</button> <button class="btn" data-opreveal="${esc(f)}">在文件夹中显示</button></span></figcaption></figure>`).join('');
    const promptBox = `<textarea class="ops-prompt" rows="5">${esc(d.prompt)}</textarea>`;
    if (d.workflow) {
      bodyEl.innerHTML = `${picker}<div class="ops-imgs">${figHtml}</div>
        <p class="small">ArtLoom 把${figs.length > 1 ? '这几张图' : '裁块'}和下面的提示词交给本机 ComfyUI（${esc(prof.name)}），修好自动贴回原图，记在 ${esc(run.id)} 下面。ComfyUI 没开会先启动它。</p>
        <label class="small">提示词（可以改）${promptBox}</label>
        <div class="acts"><button class="btn primary" data-oprun>用 ComfyUI 修</button></div>`;
    } else {
      bodyEl.innerHTML = `${picker}<div class="ops-imgs">${figHtml}</div>
        <ol class="ops-steps small">
          <li>在${esc(prof?.tool || '出图工具')}新建图片生成，模型选 ${esc(prof?.name || st.model)}，按顺序传上面${figs.length > 1 ? ' ' + figs.length + ' 张图' : '这张图'}（点「复制图片」再粘贴，或从文件夹拖过去）。</li>
          <li>比例选 ${nearRatio(w, h)}（和裁块最接近的；不完全一样也行，贴回时会居中裁掉多的）。</li>
          <li>提示词（可以改）：${promptBox}<button class="btn" data-opcopyprompt>复制提示词</button></li>
          <li>挑一张修好的，拖到下面。ArtLoom 按原位置缩回去贴上，边缘羽化，记在 ${esc(run.id)} 下面。</li>
        </ol>
        <label class="drop" id="opsdrop">把修好的图拖到这里，或者点这里选文件，也可以直接 Ctrl+V 粘贴<input type="file" id="opsfile" accept="image/*" hidden></label>`;
      // 不用 bindDrop：它会换掉配方页的 document.onpaste
      const drop = bodyEl.querySelector('#opsdrop'), file = bodyEl.querySelector('#opsfile');
      drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('over'));
      drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); const f = [...e.dataTransfer.files].find(f => f.type.startsWith('image/')); if (f) sendFixed(f); });
      file.onchange = () => file.files[0] && sendFixed(file.files[0]);
    }
    bodyEl.querySelectorAll('[data-region]').forEach(b => b.onclick = () => { st.pick = Number(b.dataset.region); paintBody(); });
    bodyEl.querySelectorAll('[data-opcopyimg]').forEach(b => b.onclick = () => copyImage(b.dataset.opcopyimg));
    bodyEl.querySelectorAll('[data-opreveal]').forEach(b => b.onclick = () => reveal(b.dataset.opreveal));
    const cp = bodyEl.querySelector('[data-opcopyprompt]');
    if (cp) cp.onclick = () => copyText(bodyEl.querySelector('.ops-prompt').value);
    const go = bodyEl.querySelector('[data-oprun]');
    if (go) go.onclick = async () => {
      go.disabled = true;
      try {
        const job = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(run.id)}/op-comfy`,
          { op: st.op, model: st.model, cropBox: g.cropBox, crop: g.file, refs: d.refs, prompt: bodyEl.querySelector('.ops-prompt').value });
        modal.close();
        toast(`ComfyUI 开始${opName(st.op)}，修好会挂在 ${run.id} 下面`);
        comfyWatch(job);
      } catch (e) { go.disabled = false; toast(e.message); }
    };
  };
  const sendFixed = async f => {
    const g = st.data?.regions[st.pick];
    if (!g) return;
    bodyEl.querySelector('#opsdrop')?.classList.add('busy');
    try {
      const child = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(run.id)}/patch`,
        { op: st.op, model: st.model, cropBox: g.cropBox, filename: f.name || 'fixed.png', dataBase64: await fileToBase64(f) });
      modal.close();
      await load(); render();
      toast(`已贴回原图，记成 ${child.id}（${opName(st.op)} · 从 ${run.id} 改来）`);
      const rr = byId(LIB.recipes, r.id), c = rr && byId(rr.runs, child.id);
      if (c) { const z = runZoom(rr, c); showImage(z.src, z.caption, z.ctx); }
    } catch (e) { bodyEl.querySelector('#opsdrop')?.classList.remove('busy'); toast(e.message); }
  };
  // 对话框开着时 Ctrl+V 粘贴修好的图
  const onPaste = e => {
    if (!modal.open || !modal.querySelector('.ops-dlg') || !bodyEl.querySelector('#opsdrop')) return;
    const f = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
    if (f) { e.preventDefault(); e.stopImmediatePropagation(); sendFixed(f); }
  };
  document.addEventListener('paste', onPaste, true);
  modal.addEventListener('close', () => document.removeEventListener('paste', onPaste, true), { once: true });
  paintHead();
  // 先选修哪里，选了才去找（找手、找脸要跑检测模型，大图要几秒）
  if (st.op) fetchRegions();
  else bodyEl.innerHTML = '<p class="muted">要修哪里？点上面的「修手」或「修脸」。</p>';
}

// 角色页的「设定图」：三视图、素体、表情差分、Live2D 立绘是角色自己的设定图。
// 按造型列出已经有的（参考图的图类 _view，后台按 view / 文件名 / 说明认的），缺的格子可以直接拖图进去（自动记好造型和图类）；
// 要挑参考图、按角色写提示词的，在右边对话框里填一句话交给 AI
const SHEET_SLOTS = [
  { key: 'turnaround', view: 'body-turnaround', title: '全身三视图', op: 'turnaround', where: 'look', tip: '这个造型的正面、侧面、背面全身，一张图里画完，三个人一样高' },
  { key: 'base', view: 'body-turnaround', title: '素体', op: 'base-body', where: 'base', tip: '人还是她，换成浅灰色合身训练服，看身材比例。照定好的三视图换衣服' },
  { key: 'head', view: 'head-turnaround', title: '头部三视图', op: 'head-turnaround', where: 'shared', dropTo: 'look', tip: '正面、四分之三侧、侧面、背面的头和肩，四个头一样大。发型、发饰照这个造型' },
  { key: 'expr', view: 'expressions', title: '表情差分', op: 'expression', where: 'shared', tip: '定稿头像上一次只改一个表情（闭眼、张嘴……），做 Live2D 用' },
  { key: 'live2d', view: 'live2d-front', title: 'Live2D 立绘', op: 'live2d', where: 'look', tip: '给 Live2D 拆图层用的正面全身：A 字站姿、手离开身体、头发不挡身体，白底无投影' },
];
// 三视图要先有的全身图
const TURN_NEEDS = [['fullbody-front', '正面'], ['fullbody-side', '侧面'], ['fullbody-back', '背面']];
// 头部三视图要先有的：定稿正脸（共用的或这个造型的都行）、这个造型的全身三视图（看后脑的头发）
const sheetLook = {}; // 每个角色上次选的造型
function sheetItems(c, slot, lookId) {
  const all = allRefs(c);
  const base = looksOf(c).filter(l => l.kind === 'base').map(l => l.id);
  const hit = f => f._view === slot.view;
  if (slot.where === 'look') return all.filter(f => f.look === lookId && hit(f));
  // 素体：素体造型里的图都算（从左边分组拖进去的不带图类，文件名也常认不出），三视图排前面
  if (slot.where === 'base') return all.filter(f => base.includes(f.look)).sort((a, b) => hit(b) - hit(a));
  // 共用的：放在共用里的，加上放在这个造型里的（头部三视图常常和造型放在一起）
  return all.filter(f => (!f.look || f.look === lookId) && hit(f));
}
function sheetThumb(c, f) {
  const rel = `${c._dir}/${f.file}`, cap = f.note || f.file.split('/').pop();
  return `<img src="${thumbUrl(rel)}" ${LAZY} data-zoom="${dataUrl(rel)}" data-caption="${esc(cap)}" alt="" title="${esc(cap)}">`;
}
function sheetBody(c, l) {
  const baseLook = looksOf(c).find(x => x.kind === 'base');
  const have = new Set(allRefs(c).filter(f => f.look === l.id).map(f => f._view));
  const viewName = v => (LIB.views || []).find(x => x[0] === v)?.[1] || v;
  return `<div class="sheet-grid" data-sheetlook="${esc(l.id)}" ${sheetLook[c.id] !== l.id ? 'hidden' : ''}>${SHEET_SLOTS.map(slot => {
    const items = sheetItems(c, slot, l.id);
    // 头部三视图：共用的也列出来，但新拖进来的记在这个造型（发型、发饰跟造型走）
    const dropLook = slot.where === 'look' || slot.dropTo === 'look' ? l.id : slot.where === 'base' ? baseLook?.id : '';
    const canDrop = slot.where !== 'base' || !!baseLook;
    const owner = slot.where === 'base' ? `「${baseLook?.name}」的` : dropLook === l.id ? `「${l.name}」的` : '共用的';
    const needTag = (ok, zh, tip) => `<span class="tag ${ok ? 'ok' : 'miss'}" title="${ok ? '有' : '还没有'}${tip}">${ok ? '✓' : '✗'} ${zh}</span>`;
    const needs = items.length ? ''
      : slot.key === 'turnaround' ? `<div class="sheet-needs">${TURN_NEEDS.map(([v, zh]) => needTag(have.has(v), `${zh}全身`, `这个造型的${zh}全身图`)).join('')}</div>`
      : slot.key === 'live2d' ? `<div class="sheet-needs">${needTag(have.has('fullbody-front') || have.has('body-turnaround'), '正面全身', '这个造型的正面全身或全身三视图')}${needTag(allRefs(c).some(f => f._view === 'portrait-front' && (!f.look || f.look === l.id)), '正脸', '定稿的正脸头像')}</div>`
      : slot.key === 'head' ? `<div class="sheet-needs">${needTag(allRefs(c).some(f => f._view === 'portrait-front' && (!f.look || f.look === l.id)), '正脸', '定稿的正脸头像')}${needTag(have.has('body-turnaround'), '全身三视图', '这个造型的全身三视图（看后脑的头发）')}</div>`
      : '';
    const opBtn = slot.op && SHEET_OPS[slot.op] && (slot.where !== 'base' || baseLook) ? `<button class="btn ${items.length ? '' : 'primary'}" data-gensheet="${esc(slot.op)}" data-genlook="${esc(l.id)}" title="挑好参考图、填好提示词，出好了存进这一格。本地模型直接出，在线模型先报价">${items.length ? '再生成一张…' : '生成…'}</button>` : '';
    const newBase = slot.where === 'base' && !baseLook ? '<button class="btn primary" data-newbase>新建素体造型</button>' : '';
    return `<div class="sheet-slot ${items.length ? 'done' : 'empty'}${canDrop ? ' drop-target' : ''}" ${canDrop ? `data-droplook="${esc(dropLook || '')}" data-dropview="${slot.view}"` : ''}>
      <div class="sheet-title"><b title="${esc(slot.tip)}">${slot.title}</b> <span class="tag ${items.length ? 'ok' : 'miss'}">${items.length ? `有 ${items.length} 张` : '还没有'}</span></div>
      ${items.length ? `<div class="sheet-thumbs">${items.map(f => sheetThumb(c, f)).join('')}</div>` : ''}
      ${needs}
      ${newBase || opBtn ? `<div class="acts">${newBase}${opBtn}</div>` : ''}
      <div class="drop-hint small">${canDrop ? `出好的图拖到这里，记成${esc(owner)}${esc(viewName(slot.view))}` : '先新建素体造型，再把素体图拖进来'}</div>
    </div>`;
  }).join('')}</div>`;
}
function aiOpsPanel(c) {
  const looks = looksOf(c).filter(l => l.kind !== 'base');
  if (!looks.length) return '';
  if (!looks.some(l => l.id === sheetLook[c.id])) sheetLook[c.id] = looks[0].id;
  const ids = aiOps();
  const models = [...new Map(ids.flatMap(opModels).map(m => [m.name, m])).values()];
  // 默认选这个角色最近出图用的模型（修过的图不算），没出过图就选第一个推荐的
  const recent = (LIB.recipes || []).filter(r => r.character === c.id).flatMap(r => rawRuns(r.runs || []).map(x => ({ d: x.date || '', m: runModel(r, x) }))).reverse().sort((a, b) => b.d.localeCompare(a.d));
  const def = models.length ? (recent.map(x => models.find(m => isModel(m, x.m))).find(Boolean) || models.find(m => isRecommended(m.status)) || models[0]).name : '';
  return `<div class="panel" id="sec-ops"><h2 title="三视图、素体、表情差分是角色自己的设定图，以后换衣服、做 Live2D、3D 都照它们。点「生成…」会挑好参考图、填好提示词，本地模型直接出、在线模型先报价，出好了存进这一格；别处出的图直接拖进对应的格子，造型和图类自动记好。">设定图</h2>
    <div class="ops-ai">
      ${looks.length > 1 ? `<label class="small">造型 <select data-aioplook>${looks.map(l => `<option value="${esc(l.id)}" ${l.id === sheetLook[c.id] ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>` : `<span class="small">造型：${esc(looks[0].name)}</span>`}
      ${models.length ? `<label class="small">目标模型 <select data-aiopmodel>${models.map(m => `<option ${m.name === def ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>` : ''}
      <button class="btn" data-composesheet title="把这个造型已有的头部三视图、全身三视图、素体、Live2D 立绘、表情差分和色板拼成一张设定表 PNG，不用 AI、不花钱">拼设定表</button></div>
    ${looks.map(l => sheetBody(c, l)).join('')}</div>`;
}
function bindAiOps(c) {
  view.querySelectorAll('[data-gensheet]').forEach(b => b.onclick = () => sheetDialog(c, b.dataset.gensheet, b.dataset.genlook));
  view.querySelectorAll('[data-composesheet]').forEach(b => b.onclick = () => composeSheetDialog(c, sheetLook[c.id]));
  const sel = view.querySelector('[data-aioplook]');
  if (sel) sel.onchange = () => {
    sheetLook[c.id] = sel.value;
    view.querySelectorAll('[data-sheetlook]').forEach(g => g.hidden = g.dataset.sheetlook !== sel.value);
  };
  view.querySelectorAll('[data-aiop]').forEach(b => b.onclick = () => {
    const id = b.dataset.aiop, model = view.querySelector('[data-aiopmodel]')?.value || '';
    if (!opModels(id).some(m => m.name === model)) return toast(`「${model}」还不能做「${opName(id)}」（模型档案里没写）`);
    const lookId = b.dataset.aioplookid || sel?.value, look = lookId ? `（${lookName(c, lookId)}造型）` : '';
    prefillChat(`按 character-design skill「操作模板」（references/operations.md）里的「${opName(id)}」，给角色 ${c.name}${look}写一份 ${model} 的提示词：从这个角色的参考图里挑图（共用的、这个造型的、素体），按上传顺序列出来、写清每张管什么，再写提示词。这个造型缺哪个角度的图先告诉我。先别改文件，等我看过。`);
  });
  view.querySelectorAll('[data-newbase]').forEach(b => b.onclick = async () => {
    try {
      await api('POST', `/api/characters/${encodeURIComponent(c.id)}/looks`, { name: '素体', kind: 'base', slug: 'base' });
      await load(); render(); toast('建好了「素体」造型，把素体图拖进「素体」格子');
    } catch (e) { toast(e.message); }
  });
}

// ---------- 设定图「生成…」：挑好参考图、填好提示词（后台 app/sheets.mjs 按 character-design 的模板算），报价、出图、存进格子 ----------
// 出图交给 tools/draw.mjs（/api/draw）：本地模型（ComfyUI，不花钱）点「出图」直接出，和配方页、局部重绘、转换配方一样；
// 在线模型（即梦）先报价不扣分，点「出图」才按报的价出；出好的图先放草稿（数据文件夹的 drafts/，不进 git），点「存进」才复制进角色
// outfit（新造型）也走这个窗口：写一句想要的衣服、可以加一两张衣服参考图，出正面全身，挑好的存成新造型（造型那块的「生成新造型…」）
// 提示词按模型的写法（caps.promptStyle）填：换到写法不一样的模型（即梦 → NoobAI），没改过的提示词重新生成，改过的不动、提示一句是给谁写的。
// 参考图按模型的上限（caps.maxRefs）预填，多的不带，说一句没带哪几张
// 提示词写法：promptStyle（中文多图 / 英文标签）+ 引擎（即梦写「图1」、Qwen 写 <image1>）一样就能共用
const sheetStyleKey = m => `${m?.caps?.promptStyle || ''}:${m?.engine || ''}`;
const sheetModelName = m => String(m?.name || m?.id || '').replace(/[（(][^）)]*[）)]\s*$/, '');
// 方案挑的参考图按模型上限截：{ refs: 带的, cut: 没带的 }；上限不知道（null）全带
function sheetFitRefs(refs, max) {
  const list = refs || [];
  return max == null || list.length <= max ? { refs: list.map(r => ({ ...r })), cut: [] } : { refs: list.slice(0, max).map(r => ({ ...r })), cut: list.slice(max) };
}
// 主按钮：本地模型一次就出（不报价）；在线模型没报价先「报价」，报好了「出图（最多 N 积分）」
function sheetMain(m, { quote = null, busy = false, why = '' } = {}) {
  if (drawBarCaps(m).local) return { attr: 'data-go', label: busy ? '正在出图…' : '出图', disabled: busy || !!why, why: why || '本机 ComfyUI 出，不花钱' };
  if (!quote) return { attr: 'data-quote', label: busy ? '正在报价…' : '报价', disabled: busy || !!why, why: why || '先问即梦要多少积分，还不扣' };
  return { attr: 'data-go', label: busy ? '正在出图…' : `出图（最多 ${quote.quote?.credits ?? '?'} 积分）`, disabled: busy };
}
const SHEET_OPS = { turnaround: '全身三视图', 'head-turnaround': '头部三视图', 'base-body': '素体', expression: '表情差分', live2d: 'Live2D 立绘', outfit: '新造型' };
let drawModelsCache = null;
// 出图模型列表：后台还在问即梦 CLI 时（第一次要 5 秒左右）先拿到的只有 Seedream 5.5，这时不记进缓存，下次再取
async function loadDrawModels() {
  if (drawModelsCache) return { models: drawModelsCache, pending: false };
  const [models, st] = await Promise.all([api('GET', '/api/draw/models'), api('GET', '/api/draw/models-status').catch(() => ({}))]);
  if (!st.pending) drawModelsCache = models;
  return { models, pending: !!st.pending };
}
async function sheetDialog(c, op, lookId) {
  let models, pending;
  try { ({ models, pending } = await loadDrawModels()); } catch (e) { return toast(e.message); }
  // 只能图生图的（转换配方的 AI 改图用）不列；一个都没有：直接打开设置的「出图模型」
  const usable = list => list.filter(m => !m.noText2img);
  if (!usable(models).length) { openModelSettings(); return toast('这台电脑还没选出图模型：在设置 → 出图模型里勾选'); }
  // 模型、LoRA、比例、分辨率、张数、改参数：出图条（draw-bar.js）
  const bar = drawBarState(usable(models), { ratio: op === 'outfit' ? '3:4' : '16:9', need: { ratio: true, count: true }, params: ['negative', 'seed', 'refWeight', 'refStart'] });
  const st = { op, look: lookId, variant: '', expression: '闭眼', bar, plan: null, refs: [], cut: [], refsEdited: false, prompt: '', edited: false, planFor: null,
    job: null, quote: null, files: [], saved: new Set(), busy: false, log: [], outfit: '', planned: '', inspo: [], pick: new Set(), lookName: '', newLook: null };
  const viewName = v => (LIB.views || []).find(x => x[0] === v)?.[1] || v || '其他';
  const refLabel = f => `${f.look ? lookName(c, f.look) : '共用'} · ${viewName(f._view)}${f.note ? ' · ' + f.note.slice(0, 24) : ''}`;
  const options = allRefs(c).map(f => [`${c._dir}/${f.file}`, refLabel(f)]);
  const curModel = () => drawBarModel(bar) || bar.models[0];
  const lookTitle = () => op === 'outfit' ? (st.newLook?.name || '新造型') : op === 'expression' ? '共用' : op === 'base-body' ? (looksOf(c).find(l => l.kind === 'base')?.name || '素体') : lookName(c, st.look);

  // 正在算的提示词（离开输入框时开始算的，紧跟着点「报价」要等它算完）
  let planning = null;
  function loadPlan() {
    const p = planning = loadPlanNow().finally(() => { if (planning === p) planning = null; });
    return p;
  }
  async function loadPlanNow() {
    const q = new URLSearchParams({ character: c.id, op, look: st.look || '', variant: st.variant, expression: st.expression, model: bar.model, outfit: st.outfit });
    for (const f of st.inspo) q.append('inspo', f);
    st.planned = st.outfit.trim();
    try { st.plan = await api('GET', '/api/sheets/plan?' + q); }
    catch (e) { st.plan = { error: e.message, refs: [], prompt: '', missing: [] }; }
    fitRefs();
    st.prompt = st.plan.prompt || ''; bar.ratio = st.plan.ratio || bar.ratio; st.edited = false;
    // 方案要高分辨率（Live2D 立绘要拆图层）：选这个模型最高的一档
    drawBarFit(bar, { hiRes: !!st.plan.hiRes });
    st.planFor = { key: sheetStyleKey(curModel()), name: sheetModelName(curModel()) };
    st.quote = null; st.files = []; st.job = null;
    paint();
  }
  // 参考图照方案、按这个模型的上限截（自己换过、加过、删过的不动）
  function fitRefs() {
    const f = sheetFitRefs(st.plan?.refs, drawBarCaps(curModel()).maxRefs);
    st.refs = f.refs; st.cut = f.cut; st.refsEdited = false;
  }
  const editRefs = () => { st.refsEdited = true; st.cut = []; st.quote = null; paint(); };
  // 改了选项要重新算：提示词自己改过的先问一句
  const replan = async () => { if (st.edited && !confirm('提示词你改过了，要按新的选项重新生成吗？（改的会丢掉）')) return paint(); await loadPlan(); };

  function paint() {
    const p = st.plan || {};
    const m = curModel();
    const stale = !!st.planFor && st.planFor.key !== sheetStyleKey(m);
    const quoteText = !st.quote ? '' : st.quote.quote?.engine === 'jimeng'
      ? quoteHtml(st.quote.quote)
      : esc(st.quote.message || '');
    modal.innerHTML = `<div class="dlg form sheet-dlg"><div class="dlg-head"><b>生成${esc(SHEET_OPS[op])} · ${esc(c.name)}${op === 'outfit' ? '' : ' · ' + esc(lookTitle())}</b><button class="btn" data-close>关闭</button></div>
      ${op === 'base-body' ? `<div class="sheet-opts"><label><input type="radio" name="variant" value="" ${!st.variant ? 'checked' : ''}> 训练服版（浅灰合身训练服，照三视图换衣服）</label>
        <label><input type="radio" name="variant" value="mannequin" ${st.variant ? 'checked' : ''}> 人台版（在训练服版上把身体换成哑光灰色人台，头不换）</label></div>` : ''}
      ${op === 'expression' ? `<div class="sheet-opts">表情 ${(p.expressions || []).map(e => `<button type="button" class="chip ${st.expression === e ? 'on' : ''}" data-expr="${esc(e)}">${esc(e)}</button>`).join('')}
        <input data-exprcustom placeholder="或者自己写：比如 无奈地叹气" value="${(p.expressions || []).includes(st.expression) ? '' : esc(st.expression)}"></div>` : ''}
      ${op === 'outfit' ? outfitOpts() : ''}
      ${p.error ? `<p class="warn">${esc(p.error)}</p>` : ''}
      ${(p.missing || []).length ? `<p class="warn small">缺：${p.missing.map(esc).join('；')}。也能出，只是这部分靠模型猜，最好先补上图。</p>` : ''}
      <div class="label">参考图 <span class="muted small">${m?.caps?.promptStyle === 'tags-en' ? '接 IP-Adapter，按顺序用' : '按顺序是图1、图2……（提示词里的「图几」就是这个顺序）'}</span></div>
      ${st.cut.length ? `<p class="muted small" title="${esc(st.cut.map(r => r.role || r.file).join('\n'))}">${esc(sheetModelName(m))} 最多 ${st.refs.length} 张参考图，没带后面 ${st.cut.length} 张（${esc(st.cut.map(r => (r.role || '').split('：')[0] || '参考图').join('、'))}）；要换用下面的选框</p>` : ''}
      <div class="sheet-refs" data-zoomset>${st.refs.map((r, i) => `<div class="sheet-ref"><img src="${thumbUrl(r.file)}" data-zoom="${dataUrl(r.file)}" data-caption="图${i + 1}${r.role ? ' · ' + esc(r.role) : ''}" title="点开看大图" alt="">
          <div><b>图${i + 1}</b> <span class="small">${esc(r.role || '')}</span>
            <select data-swap="${i}" title="换一张">${options.some(([v]) => v === r.file) ? '' : `<option value="${esc(r.file)}" selected>${esc(r.role || '这张')}</option>`}${options.map(([v, t]) => `<option value="${esc(v)}" ${v === r.file ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
          <button type="button" class="btn icon-btn" data-dropref="${i}" title="不用这张">×</button></div>`).join('') || '<p class="muted small">还没有参考图。</p>'}
        <select data-addref><option value="">＋ 加一张参考图…</option>${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select></div>
      <div class="label">提示词 <span class="muted small">按 character-design 的模板和角色卡填的，可以直接改${st.edited ? '（改过了）' : ''}</span>
        <button type="button" class="btn" data-askprompt title="把这份提示词交给右边的 AI 对话，让它看图再改">让 AI 改</button></div>
      ${stale ? `<p class="warn small">这份提示词是给 ${esc(st.planFor.name)} 写的，${esc(sheetModelName(m))} 的写法不一样，可能看不懂。
        <button type="button" class="btn small-btn" data-replan title="按 ${esc(sheetModelName(m))} 的写法重新生成（你改的会丢掉）">换成给 ${esc(sheetModelName(m))} 的写法</button></p>`
        : p.promptTodo ? `<p class="warn small" title="${esc(sheetModelName(m))} 只认英文标签，角色卡是中文写的">${esc(p.promptTodo)}：自己补上，或点「让 AI 改」</p>` : ''}
      <textarea data-prompt rows="7">${esc(st.prompt)}</textarea>
      <div class="sheet-run">${runRow(p, quoteText)}</div>
      ${st.busy ? `<div class="sheet-progress">${drawProgressHtml(st.progress, st.log.at(-1))}</div>` : ''}
      ${st.busy || st.log.length ? `<pre class="sheet-log small">${esc(st.log.slice(-4).join('\n'))}</pre>` : ''}
      ${st.busy ? '<p class="muted small">关掉这个窗口也会接着出，出好的图在<a href="#/drafts">草稿</a>里。</p>' : ''}
      ${st.files.length && op === 'outfit' ? outfitResults() : ''}
      ${st.files.length && op !== 'outfit' ? `<div class="label">出好了 <span class="muted small">满意就存进去，不满意改提示词再出一张</span></div>
        <div class="sheet-results" data-zoomset>${st.files.map((f, i) => `<figure><img src="${dataUrl(f)}" data-zoom="${dataUrl(f)}" data-caption="出好的第 ${i + 1} 张" title="点开看大图" alt="">
          <figcaption>${st.saved.has(f) ? '<span class="tag ok">存好了</span>' : `<button type="button" class="btn primary" data-save="${esc(f)}">存进「${esc(lookTitle())}」的${esc(viewName(p.target?.view))}</button>`}</figcaption></figure>`).join('')}</div>` : ''}
    </div>`;
    if (!modal.open) modal.showModal();
    bind();
  }

  // 新造型：想要的衣服（一句话）、衣服参考图（最多两张，只学款式）。角色的脸和素体由后台按角色卡带上
  function outfitOpts() {
    return `<label class="label">想要的衣服 <textarea data-outfit rows="2" placeholder="比如：白色长款羽绒服，毛领兜帽，黑色紧身裤，雪地靴">${esc(st.outfit)}</textarea></label>
      <div class="sheet-opts small">${st.inspo.length < 2 ? `<button type="button" class="btn" data-inspobtn title="衣服款式的参考（网上找的、别人的图都行），只学款式，不照它的人和画风；最多两张">＋ 衣服参考图</button><input type="file" data-inspo accept="image/*" multiple hidden>` : ''}
        <span class="muted">${st.inspo.length ? `加了 ${st.inspo.length} 张，在下面的参考图里` : '可以不加'}</span></div>`;
  }
  // 新造型出好了：勾上要的（一张或几张），起个名字，存成新造型；存好了能直接出三视图
  function outfitResults() {
    if (st.newLook) return `<p class="small"><span class="tag ok">存好了</span> 新造型「${esc(st.newLook.name)}」，${st.saved.size} 张正面全身。
      <button type="button" class="btn primary" data-newturn title="用这个新造型的正面全身出全身三视图">出三视图…</button></p>`;
    return `<div class="label">出好了 <span class="muted small">勾上要的，起个名字存成新造型；不满意改了再出</span></div>
      <div class="sheet-results tall" data-zoomset>${st.files.map((f, i) => `<figure><img src="${dataUrl(f)}" data-zoom="${dataUrl(f)}" data-caption="出好的第 ${i + 1} 张" title="点开看大图" alt="">
        <figcaption><label class="check small"><input type="checkbox" data-pick="${esc(f)}" ${st.pick.has(f) ? 'checked' : ''}> 要这张</label></figcaption></figure>`).join('')}</div>
      <div class="sheet-opts"><label class="small">造型名 <input data-lookname value="${esc(st.lookName)}" placeholder="比如：冬装"></label>
        <button type="button" class="btn primary" data-savelook ${st.pick.size && st.lookName.trim() ? '' : 'disabled'}>存成新造型</button></div>`;
  }

  // 出图条：模型、LoRA、比例、分辨率、张数、改参数、参考图 n/上限；主按钮本地模型「出图」（一次就出），在线模型先「报价」，报好了「出图」
  function runRow(p, quoteText) {
    const m = curModel();
    const note = bar.models.some(x => x.engine === 'jimeng') ? '' : `<span class="state-chip" data-state="bad" title="设置 → 出图模型里没勾即梦，所以这里没有它。勾上马上就有，不用重启">没选即梦</span><button type="button" class="btn small-btn" data-openmodels title="打开设置的「出图模型」，勾上即梦（这个窗口会换成设置，勾好再点「生成…」）" ${st.busy ? 'disabled' : ''}>去勾选</button>`;
    const why = p.error ? p.error : op === 'outfit' && !st.outfit.trim() ? '先写想要的衣服' : !st.prompt.trim() ? '先写提示词' : '';
    const opts = { refs: st.refs.length, note, busy: st.busy, main: sheetMain(m, { quote: st.quote, busy: st.busy, why }) };
    if (!st.quote || drawBarCaps(m).local) return drawBarHtml(bar, opts);
    return drawBarHtml(bar, { ...opts, before: `<span class="small">${quoteText}</span>`,
      after: `<button type="button" class="btn" data-requote ${st.busy ? 'disabled' : ''}>改了再报价</button>` });
  }

  function bind() {
    const $ = q => modal.querySelector(q), $$ = q => [...modal.querySelectorAll(q)];
    $$('[name=variant]').forEach(r => r.onchange = () => { st.variant = r.value; replan(); });
    $$('[data-expr]').forEach(b => b.onclick = () => { st.expression = b.dataset.expr; replan(); });
    const cu = $('[data-exprcustom]');
    if (cu) cu.onchange = () => { if (cu.value.trim()) { st.expression = cu.value.trim(); replan(); } };
    const ow = $('[data-outfit]');
    if (ow) {
      // 打字时只开关「报价」，离开输入框再按新的衣服重写提示词
      ow.oninput = () => {
        st.outfit = ow.value; st.quote = null;
        const q = $('[data-quote]') || (drawBarCaps(curModel()).local ? $('[data-go]') : null);
        if (q && !st.busy && !st.plan?.error) q.disabled = !st.outfit.trim();
      };
      ow.onchange = () => { if (st.outfit.trim() !== st.planned) replan(); };
    }
    const ins = $('[data-inspo]'), insBtn = $('[data-inspobtn]');
    if (insBtn) insBtn.onclick = () => ins.click();
    if (ins) ins.onchange = async () => {
      try {
        for (const f of [...ins.files].filter(f => f.type.startsWith('image/')).slice(0, 2 - st.inspo.length))
          st.inspo.push((await api('POST', '/api/draw/inspo', { filename: f.name || 'inspo.png', dataBase64: await fileToBase64(f) })).file);
      } catch (e) { toast(e.message); }
      replan();
    };
    $$('[data-pick]').forEach(x => x.onchange = () => { st.pick[x.checked ? 'add' : 'delete'](x.dataset.pick); paint(); });
    const ln = $('[data-lookname]');
    if (ln) ln.oninput = () => { st.lookName = ln.value; const b = $('[data-savelook]'); if (b) b.disabled = !(st.pick.size && st.lookName.trim()); };
    const sv = $('[data-savelook]');
    if (sv) sv.onclick = async () => {
      sv.disabled = true;
      try {
        const files = st.files.filter(f => st.pick.has(f));
        const r = await api('POST', `/api/characters/${encodeURIComponent(c.id)}/looks/from-drafts`, { name: st.lookName.trim(), outfit: st.outfit.trim(), files, note: st.plan.note || '' });
        st.newLook = r.look; st.saved = new Set(r.refs.map(x => x.file));
        sheetLook[c.id] = r.look.id;
        toast(`存成新造型「${r.look.name}」了${r.skipped.length ? `（${r.skipped.length} 张角色里已经有了，没再存）` : ''}`);
        await load(); render(); paint();
      } catch (e) { sv.disabled = false; toast(e.message); }
    };
    const nt = $('[data-newturn]');
    if (nt) nt.onclick = () => sheetDialog(byId(LIB.characters, c.id) || c, 'turnaround', st.newLook.id);
    const om = $('[data-openmodels]');
    if (om) om.onclick = () => openModelSettings();
    $('[data-prompt]').oninput = e => { st.prompt = e.target.value; st.edited = true; st.quote = null; };
    $('[data-prompt]').onchange = () => paint();
    $$('[data-swap]').forEach(s => s.onchange = () => { st.refs[+s.dataset.swap] = { file: s.value, role: '换上的图' }; editRefs(); });
    $$('[data-dropref]').forEach(b => b.onclick = () => { st.refs.splice(+b.dataset.dropref, 1); editRefs(); });
    $('[data-addref]').onchange = e => { if (e.target.value) { st.refs.push({ file: e.target.value, role: '加的图' }); editRefs(); } };
    const rp = $('[data-replan]');
    if (rp) rp.onclick = () => loadPlan();
    // 出图条改了什么报的价就不算了。换模型：写法一样（sheetStyleKey）只按新模型的上限重截参考图；
    // 写法不一样：提示词没改过就按新模型重新生成，改过的不动（上面提示一句「是给谁写的」，点了才换）
    drawBarBind(modal, bar, what => {
      if (what === 'view') return paint();
      st.quote = null;
      if (what === 'model' && st.planFor && sheetStyleKey(curModel()) !== st.planFor.key && !st.edited) return loadPlan();
      if (what === 'model' && !st.refsEdited) fitRefs();
      paint();
    });
    $('[data-askprompt]').onclick = () => {
      modal.close();
      const m = curModel(), tags = m?.caps?.promptStyle === 'tags-en';
      const how = tags ? `${sheetModelName(m)} 只认英文 danbooru 标签、不能用文字点名第几张图：照模型档案 models/${m.profile || m.id}.json 的 promptStyle，把角色卡（characters/${c.id}/character.json，${lookTitle()}）的发色、发型、眼睛、衣服这些写成英文标签，补进现在这份画面结构里`
        : '照 character-design skill 的操作模板改';
      prefillChat(`帮我改一份给 ${m.name} 的${SHEET_OPS[op]}提示词（角色 ${c.name}，${lookTitle()}）。参考图按顺序：${st.refs.map((r, i) => `图${i + 1} ${r.file}（${r.role || ''}）`).join('；') || '没有'}。现在的提示词：\n${st.prompt}\n先看图，${how}，改好贴给我，先别改文件。`);
    };
    const q = $('[data-quote]'), rq = $('[data-requote]'), go = $('[data-go]');
    // 新造型：写完衣服直接点「报价」时，提示词可能还是旧的（输入框的 change 和点击挤在一起），先按现在的衣服重写
    // 离开输入框已经开始重写的，等它写完再报价，不然报价用的还是旧提示词
    const fresh = async () => {
      if (op !== 'outfit') return;
      if (planning) await planning;
      if (!st.edited && st.outfit.trim() !== st.planned) await loadPlan();
    };
    if (q) q.onclick = async () => { await fresh(); run({ quote: true }); };
    if (rq) rq.onclick = () => { st.quote = null; run({ quote: true }); };
    // 本地模型一次就出（新造型先按现在的衣服重写提示词）；在线模型按报好的价出
    if (go) go.onclick = async () => { if (drawBarCaps(curModel()).local || !st.quote) { await fresh(); return run({}); } run({ resume: st.quote.resume, maxCredits: st.quote.quote?.credits }); };
    $$('[data-save]').forEach(b => b.onclick = async () => {
      const t = st.plan.target || {};
      try {
        const r = await api('POST', `/api/characters/${encodeURIComponent(c.id)}/refs/from-drafts`, { file: b.dataset.save, look: t.look || '', view: t.view || '', note: st.plan.note || '' });
        if (r.duplicate) return toast(`这张图已经有了（${r.file.split('/').pop()}），没再存`);
        st.saved.add(b.dataset.save);
        toast(`存进「${lookTitle()}」了`);
        await load(); render(); paint();
      } catch (e) { toast(e.message); }
    });
  }

  // 报价或出图：后台起一个出图任务，每 1.5 秒看一次进度
  async function run(extra) {
    st.busy = true; st.log = []; st.progress = null; paint();
    try {
      const body = extra.resume ? { resume: extra.resume, maxCredits: extra.maxCredits }
        : { prompt: st.prompt, ...drawBarBody(bar), refs: st.refs.map(r => r.file), name: `${c.id}-${op}${st.variant ? '-' + st.variant : ''}`, ...extra,
          origin: { kind: op === 'outfit' ? 'outfit' : 'sheet', character: c.id, label: SHEET_OPS[op] || '设定图' } }; // 页面角落的「出图中」小卡（draw-card.js）
      const { job } = await api('POST', '/api/draw', body);
      if (!body.quote) drawCardTrack('draw:' + job);
      for (;;) {
        await new Promise(r => setTimeout(r, 1500));
        const j = await api('GET', '/api/draw/jobs/' + job);
        st.log = j.log || []; st.progress = j.progress;
        if (modal.open && modal.querySelector('.sheet-dlg')) {
          const pre = modal.querySelector('.sheet-log'); if (pre) pre.textContent = st.log.slice(-4).join('\n');
          const bar = modal.querySelector('.sheet-progress'); if (bar) bar.innerHTML = drawProgressHtml(st.progress, st.log.at(-1));
        }
        if (j.state === 'running') continue;
        if (j.state === 'quote') st.quote = j.result;
        else if (j.state === 'done') { st.files = [...j.result.files, ...st.files]; st.quote = null; notifyDone({ ok: true, text: `${SHEET_OPS[op] || '设定图'}出好 ${j.result.files.length} 张`, where: c.name, href: `#/character/${encodeURIComponent(c.id)}` }); }
        else throw new Error(j.error || '出图失败');
        break;
      }
    } catch (e) { toast(e.message); st.log.push('出错：' + e.message); if (!extra.quote) notifyDone({ ok: false, text: '没出成：' + e.message, where: `${c.name} · ${SHEET_OPS[op] || '设定图'}`, href: `#/character/${encodeURIComponent(c.id)}` }); }
    st.busy = false;
    if (modal.open && modal.querySelector('.sheet-dlg')) paint();
    else if (st.files.length) toast('设定图出好了，在「草稿」页：拖进对应的格子就能存');
  }

  modal.onclose = null;
  await loadPlan();
  // 即梦的模型列表还没问到：先用着 Seedream 5.5，每 3 秒再取一次，问到了换上完整的（正在报价、出图时不打断）
  for (let i = 0; pending && i < 20; i++) {
    await new Promise(r => setTimeout(r, 3000));
    if (!modal.open || !modal.querySelector('.sheet-dlg')) return;
    try { ({ models, pending } = await loadDrawModels()); } catch { return; }
    if (!pending && !st.busy) { bar.models = usable(models); if (!drawBarModel(bar)) drawBarSetModel(bar, bar.models[0]?.id || ''); drawBarFit(bar); paint(); }
  }
}

// ---------- 角色页「导出训练集」（LoRA）：按造型挑图，每张配一个同名 .txt 标注，导出到文件夹或打包成 zip。只导出，不训练 ----------
// 挑哪些图、标注怎么写在后台的 lora.mjs；这里只管显示、勾选、改标注
const loraKey = c => 'lora-trigger:' + c.id;
const loraTrigger = c => { try { return localStorage.getItem(loraKey(c)) || ''; } catch { return ''; } };
async function loraDialog(c, lookId, trigger = loraTrigger(c), dest = '') {
  let res;
  try { res = await api('GET', `/api/characters/${encodeURIComponent(c.id)}/lora?look=${encodeURIComponent(lookId)}&trigger=${encodeURIComponent(trigger)}`); }
  catch (e) { return toast(e.message); }
  const items = res.items;
  const groups = [
    ['参考图', items.filter(x => x.kind === 'ref'), true],
    [`出图：我评了 ${res.goodScore} 分以上的`, items.filter(x => x.kind === 'run' && x.checked), true],
    ['出图：其余（只有 AI 评分的、分低的、还没评的）', items.filter(x => x.kind === 'run' && !x.checked), false],
  ].filter(g => g[1].length);
  const card = x => { const i = items.indexOf(x); return `<label class="lora-item ${x.missing ? 'missing' : ''}">
      <input type="checkbox" data-lorai="${i}" ${x.checked ? 'checked' : ''} ${x.missing ? 'disabled' : ''}>
      <img src="${thumbUrl(x.src)}" ${LAZY} alt="" title="${esc(x.src)}">
      <span class="lora-meta"><input class="lora-cap" data-loracap="${i}" value="${esc(x.caption)}" title="标注（存成同名 .txt）">
        <span class="muted small">${x.missing ? '找不到这张图' : x.kind === 'run' ? `${x.score != null ? `${x.mine ? '我的评分' : 'AI 评分'} ${x.score} 分` : '还没评'} · ${esc(x.from)}` : esc(x.note || x.src.split('/').pop())}</span></span></label>`; };
  modal.innerHTML = `<div class="dlg form lora-dlg"><div class="dlg-head"><b>导出训练集 · ${esc(c.name)}${res.look ? ' · ' + esc(res.look.name) : ''}</b><button class="btn" data-close>关闭</button></div>
    <div class="lora-bar"><label class="small">触发词 <input data-loratrig value="${esc(res.trigger)}" size="14"></label>
      <span class="muted small">改了触发词，下面的标注会重新生成（自己改过的也会换掉）</span></div>
    ${groups.map(([title, list, open]) => `<details class="lora-group" ${open ? 'open' : ''}><summary><b>${esc(title)}</b> <span class="muted small">${list.length} 张</span>
        <button type="button" class="lora-link small" data-loraall="${esc(title)}">全选</button><button type="button" class="lora-link small" data-loranone="${esc(title)}">全不选</button></summary>
      <div class="lora-grid">${list.map(card).join('')}</div></details>`).join('') || '<p class="muted">这个造型还没有参考图和出图。</p>'}
    <div class="lora-foot"><b data-loracount></b>
      <label class="small lora-dest">导出到 <input data-loradest value="${esc(dest)}" placeholder="选一个文件夹，会在里面新建一个子文件夹"><button type="button" class="btn" data-lorabrowse>浏览…</button></label>
      <button class="btn primary" data-lorafolder>导出到文件夹</button><button class="btn" data-lorazip>打包成 zip</button></div></div>`;
  if (!modal.open) modal.showModal();
  const $ = q => modal.querySelector(q), $$ = q => [...modal.querySelectorAll(q)];
  const picked = () => $$('[data-lorai]').filter(x => x.checked).map(x => { const i = +x.dataset.lorai; return { src: items[i].src, caption: $(`[data-loracap="${i}"]`).value }; });
  const count = () => { const n = picked().length; $('[data-loracount]').textContent = `选了 ${n} 张`; $$('[data-lorafolder],[data-lorazip]').forEach(b => b.disabled = !n); };
  count();
  $$('[data-lorai]').forEach(x => x.onchange = count);
  const setGroup = (title, on) => { const g = groups.find(x => x[0] === title); for (const x of g[1]) { const cb = $(`[data-lorai="${items.indexOf(x)}"]`); if (!cb.disabled) cb.checked = on; } count(); };
  $$('[data-loraall]').forEach(b => b.onclick = e => { e.preventDefault(); setGroup(b.dataset.loraall, true); });
  $$('[data-loranone]').forEach(b => b.onclick = e => { e.preventDefault(); setGroup(b.dataset.loranone, false); });
  $('[data-loratrig]').onchange = e => {
    const t = e.target.value.trim();
    try { if (t) localStorage.setItem(loraKey(c), t); else localStorage.removeItem(loraKey(c)); } catch { /* 存不了就算了 */ }
    loraDialog(c, lookId, t, $('[data-loradest]').value);
  };
  $('[data-lorabrowse]').onclick = async () => {
    toast('选文件夹的窗口打开了，没看到的话在浏览器后面');
    try {
      const r = await api('POST', '/api/pick-folder');
      if (r.path) $('[data-loradest]').value = r.path;
      else if (r.unsupported) toast('这台电脑上不能弹窗选，请直接粘贴文件夹路径');
    } catch (e) { toast(e.message); }
  };
  const body = () => ({ look: res.look?.id || '', trigger: $('[data-loratrig]').value.trim(), items: picked() });
  $('[data-lorafolder]').onclick = async () => {
    const dest = $('[data-loradest]').value.trim();
    if (!dest) { toast('先选导出到哪个文件夹'); return $('[data-loradest]').focus(); }
    try { const r = await api('POST', `/api/characters/${encodeURIComponent(c.id)}/lora/export`, { ...body(), dest }); toast(`已导出 ${r.count} 张到 ${r.dir}`); }
    catch (e) { toast(e.message); }
  };
  $('[data-lorazip]').onclick = async e => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = '正在打包…';
    try {
      const r = await fetch(`/api/characters/${encodeURIComponent(c.id)}/lora/zip`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body()) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || '打包出错了');
      const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(r.headers.get('Content-Disposition') || '')?.[1] || 'lora.zip');
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await r.blob()), download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      toast(`打包好了：${name}`);
    } catch (err) { toast(err.message); }
    finally { btn.textContent = '打包成 zip'; count(); }
  };
}
