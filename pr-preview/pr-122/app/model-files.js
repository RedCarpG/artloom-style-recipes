// ArtLoom 前端 · 模型分两层：「模型」页的「模型文件」、方案页的「组成」、提示词里缺 LoRA 触发词的提醒
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const FILE_TYPE_ORDER = ['checkpoint', 'diffusion', 'text-encoder', 'vae', 'lora', 'ipadapter', 'clip-vision', 'upscale'];
const fileTypeName = t => LIB.fileTypes?.[t]?.name || t || '其他';
const mfById = id => (LIB.modelFiles || []).find(f => f.id === id);
const mfShort = f => f?.short || f?.name || f?.id || '';
// 许可只显示一小段（「禁止商用」这种），全文进悬停
const licShort = t => { const s = String(t || '').split(/[：:；;（(]/)[0].trim(); const k = String(t || '').match(/禁止[^，,；;。]*商用|不能商用|可以商用|只允许研究[^，,；;。]*|未写明/); return k ? k[0] : s.length > 16 ? s.slice(0, 15) + '…' : s; };
// 哪些出图方案用到这个文件（按方案的组成 _parts 算）
const schemesUsing = id => (LIB.models || []).filter(m => m._parts && [m._parts.base, ...(m._parts.loras || []), ...(m._parts.others || [])].some(f => f?.id === id));
// 提示词里有没有这个触发词（不分大小写，按逗号、空格、括号分开的词认；和 app/schemes.mjs 的 hasTrigger 一样）
const hasTrigger = (prompt, t) => new RegExp(`(^|[\\s,，(（\\[])${String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s,，:)）\\]])`, 'i').test(String(prompt || ''));
// 方案挂的 LoRA 有触发词、提示词里没写的：[触发词]
function missingTriggers(prof, prompt) {
  const out = [];
  for (const l of prof?._parts?.loras || []) for (const t of mfById(l.id)?.trigger || []) if (!hasTrigger(prompt, t) && !out.includes(t)) out.push(t);
  return out;
}

// ---- 「模型」页的「模型文件」：按类型分组，一个文件一行；本机装了但没登记的排在每组最后 ----
// 进页面问一次后台（后台扫过就给记着的，几毫秒）；↻ 重扫。哈希只在点了「算哈希」才算
let mfScan = null; // { r: /api/model-files/scan 的结果, err, busy, at }
const mfHash = {}; // folder/rel → { busy, sha, err }
const mfOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('mfOpen') || '[]'); } catch { return []; } })());
const saveMfOpen = () => { try { localStorage.setItem('mfOpen', JSON.stringify([...mfOpen])); } catch { /* 存不了就算了 */ } };
// 模型页的长面板（模型文件、适合这台电脑）默认收起，标题行留着状态；展开了哪些记 localStorage
const panelOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('modelsPanelOpen') || '[]'); } catch { return []; } })());
const panelToggleHtml = (key, title, tip = '') => `<button type="button" class="panel-toggle" data-paneltoggle="${key}" aria-expanded="${panelOpen.has(key)}"${tip ? ` title="${esc(tip)}"` : ''}><span class="mf-caret">${panelOpen.has(key) ? '▾' : '▸'}</span>${esc(title)}</button>`;
function bindPanelToggle(el, key, repaint) {
  el.querySelector(`[data-paneltoggle="${key}"]`)?.addEventListener('click', () => {
    panelOpen.has(key) ? panelOpen.delete(key) : panelOpen.add(key);
    try { localStorage.setItem('modelsPanelOpen', JSON.stringify([...panelOpen])); } catch { /* 存不了就算了 */ }
    repaint();
  });
}

async function loadModelFiles(fresh = false) {
  if (mfScan?.busy) return;
  mfScan = { ...(mfScan || {}), busy: true };
  paintModelFiles();
  try { const r = await api('GET', '/api/model-files/scan' + (fresh ? '?fresh=1' : '')); mfScan = { r, at: r.at || Date.now() }; }
  catch (e) { mfScan = { ...(mfScan || {}), busy: false, err: e.message }; }
  paintModelFiles();
  paintComposition(); // 方案页的「组成」也显示在不在
}
const mfStateOf = id => mfScan?.r?.state?.[id] || null;
// f：模型文件档案。缺的文件档案里写了下载页时，「缺」本身就是下载链接，悬停写放进哪个文件夹
function mfChip(st, f) {
  if (!mfScan?.r) return `<span class="state-chip" title="${mfScan?.busy ? '正在看本机 ComfyUI 的 models 文件夹' : '未检查'}">${mfScan?.busy ? '查…' : '未检查'}</span>`;
  if (!mfScan.r.found) return '<span class="state-chip" title="未找到本机 ComfyUI 的 models 文件夹">未检查</span>';
  if (st?.found) return `<span class="state-chip" data-state="on" title="在 models/${esc(st.folder)}/${esc(st.rel)}">已安装</span>`;
  if (f && !schemesUsing(f.id).length) return '<span class="state-chip" title="本机缺少此文件，但没有方案使用，无需处理">未安装</span>';
  const dest = `ComfyUI 的 models/${esc(f?.folder || '对应文件夹')}/`;
  return f?.source?.length
    ? `<a class="state-chip mf-get" data-state="bad" href="${esc(f.source[0])}" target="_blank" rel="noopener" title="本机 ComfyUI 里没有这个文件。点开下载页，下好放进 ${dest}${f.file ? `（文件名 ${esc(f.file)}）` : ''}">缺 ↗</a>`
    : `<span class="state-chip" data-state="bad" title="本机 ComfyUI 里没有这个文件：下好放进 ${dest}">缺</span>`;
}
// 缺的文件里，只有出图方案真要用的才算缺；登记过、没有方案用的不用管
const mfMissing = () => (LIB.modelFiles || []).filter(f => mfStateOf(f.id)?.found === false && schemesUsing(f.id).length);
function mfHeadChip() {
  const s = mfScan;
  if (!s || (s.busy && !s.r)) return '<span class="state-chip" data-state="busy">正在查</span>';
  if (s.err) return `<span class="state-chip" data-state="bad" title="${esc(s.err)}">查询失败</span>`;
  if (!s.r.found) return `<span class="state-chip" data-state="bad" title="${esc(s.r.home ? `在 ${s.r.home} 下面没有 ComfyUI\\models 文件夹` : '未找到本机 ComfyUI 的安装位置：运行 tools\\setup.ps1 -ComfyHome <便携版文件夹>')}">未找到 ComfyUI</span>`;
  const miss = mfMissing().length;
  return miss ? `<span class="state-chip" data-state="bad" title="出图需要但本机缺少的文件，排在每组最前">缺 ${miss} 个文件</span>` : '<span class="state-chip" data-state="on">齐全</span>';
}
const hhmmOf = t => new Date(t).toTimeString().slice(0, 5);
function mfRowHtml(f) {
  const st = mfStateOf(f.id), used = schemesUsing(f.id), key = 'f:' + f.id, open = mfOpen.has(key);
  const bytes = st?.bytes ?? f.bytes;
  const hk = st?.found ? `${st.folder}/${st.rel}` : '', h = mfHash[hk];
  const hashLine = !st?.found ? '' : h?.sha ? (f.sha256 ? (h.sha === f.sha256 ? '<span class="state-chip" data-state="on">和档案一致</span>' : `<span class="state-chip" data-state="bad" title="本机 ${esc(h.sha)}">和档案不一样</span>`) : `<code>${esc(h.sha)}</code>`)
    : `<button class="btn" data-mfhash="${esc(hk)}" ${h?.busy ? 'disabled' : ''} title="${bytes > 1 << 30 ? '几 GB 的文件要十几秒' : '读一遍文件算 SHA-256'}">${h?.busy ? '正在算…' : '算哈希'}</button>${h?.err ? ` <span class="warn small">${esc(h.err)}</span>` : ''}`;
  return `<div class="mf-row">
    <button type="button" class="mf-toggle" data-mfrow="${esc(key)}" aria-expanded="${open}" title="${open ? '收起' : '展开查看文件名、下载页和许可全文'}"><span class="mf-caret">${open ? '▾' : '▸'}</span><span class="mf-name" title="${esc(f.name || f.id)}&#10;${open ? '收起' : '展开查看文件名、下载页和许可全文'}">${esc(f.name || f.id)}</span></button>
    ${mfChip(st, f)}
    <span class="mf-size muted small">${bytes ? fmtBytes(bytes) : ''}</span>
    <span class="mf-trig small" title="${f.trigger?.length ? '触发词：写提示词时放在开头' : ''}">${f.trigger?.length ? esc(f.trigger.join(', ')) : ''}</span>
    <span class="mf-lic small muted" title="${esc(f.license || '档案中未注明许可')}">${esc(f.license ? licShort(f.license) : '')}</span>
    <span class="mf-used small" title="${esc(used.map(m => m.name).join('、') || '暂无方案用它')}">${used.length ? `${used.length} 个方案` : '<span class="muted">未使用</span>'}</span>
  </div>
  ${open ? `<div class="mf-more small">
    <div><code>${esc(f.file || '')}</code> → models/${esc(st?.folder || f.folder || '')}${f.arch ? ` · 架构 ${esc(f.arch)}` : ''}${f.trainedOn ? ` · 在 ${esc(f.trainedOn)} 上训的` : ''}${f.strength != null ? ` · 建议强度 ${esc(f.strength)}` : ''}</div>
    ${f.strengthNote ? `<div class="muted">${esc(f.strengthNote)}</div>` : ''}
    ${f.license ? `<div><b>许可</b> ${esc(f.license)}</div>` : ''}
    ${f.note ? `<div class="muted">${esc(f.note)}</div>` : ''}
    ${used.length ? `<div><b>用在</b> ${used.map(m => `<a href="#/model/${encodeURIComponent(m.id)}">${esc(m.name)}</a>`).join('、')}</div>` : ''}
    ${f.source?.length ? `<div><b>下载页</b> ${f.source.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\//, '').slice(0, 48))}</a>`).join(' · ')}</div>` : ''}
    ${st?.found ? `<div class="mf-hash"><b>哈希</b> ${hashLine}</div>` : ''}
    ${f._from === 'data' ? '<div class="muted">档案在数据文件夹的 model-files/</div>' : ''}
  </div>` : ''}`;
}
function mfExtraHtml(x) {
  const hk = `${x.folder}/${x.rel}`;
  return `<div class="mf-row mf-extra">
    <span class="mf-toggle"><span class="mf-caret"></span><span class="mf-name" title="models/${esc(hk)}">${esc(x.rel)}</span></span>
    <span class="state-chip" title="本机 ComfyUI 的 models 里有，ArtLoom 还未登记：登记后可在方案中添加并查看使用位置">未登记</span>
    <span class="mf-size muted small">${fmtBytes(x.bytes)}</span>
    <span class="mf-trig"></span><span class="mf-lic"></span>
    <span class="mf-used"><button class="btn" data-mfreg="${esc(hk)}" title="保存到数据文件夹的 model-files/">登记…</button></span>
  </div>`;
}
function modelFilesHtml() {
  const files = (LIB.modelFiles || []).filter(f => !f._error);
  const extra = mfScan?.r?.extra || [];
  const types = [...new Set([...FILE_TYPE_ORDER, ...files.map(f => f.type)])].filter(t => files.some(f => f.type === t) || extra.some(x => x.type === t));
  const when = mfScan?.at ? ` <span class="muted small">${files.length} 个 · ${hhmmOf(mfScan.at)}</span>` : '';
  const spin = mfScan?.busy ? ' spin' : '';
  const rank = f => mfStateOf(f.id)?.found === false && schemesUsing(f.id).length ? 0 : 1; // 缺的排前面
  const head = `<div class="panel-head"><h2>${panelToggleHtml('files', '模型文件', '检查底模、LoRA、VAE 等文件是否位于本机 ComfyUI 的 models 文件夹')} ${mfHeadChip()}${when}</h2>
      <span class="set-acts"><button type="button" class="icon-link${spin}" data-mfrescan title="重新扫描本机 ComfyUI 的 models 文件夹" aria-label="重新扫模型文件">↻</button></span></div>`;
  if (!panelOpen.has('files')) return head;
  return `${head}
    ${types.map(t => {
      const list = files.filter(f => f.type === t).sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name)));
      const ex = extra.filter(x => x.type === t);
      return `<div class="mf-group"><div class="mf-type">${esc(fileTypeName(t))} <span class="muted">${list.length}${ex.length ? ` · 未登记 ${ex.length}` : ''}</span></div>
        ${list.map(mfRowHtml).join('')}${ex.map(mfExtraHtml).join('')}</div>`;
    }).join('') || '<p class="muted">暂无已登记的模型文件。</p>'}`;
}
function paintModelFiles() {
  paintModelSums(); // models.js
  const el = document.getElementById('model-files');
  if (!el) return;
  el.innerHTML = modelFilesHtml();
  el.querySelector('[data-mfrescan]').onclick = () => loadModelFiles(true);
  bindPanelToggle(el, 'files', paintModelFiles);
  el.querySelectorAll('[data-mfrow]').forEach(b => b.onclick = () => {
    const k = b.dataset.mfrow;
    mfOpen.has(k) ? mfOpen.delete(k) : mfOpen.add(k);
    saveMfOpen(); paintModelFiles();
  });
  el.querySelectorAll('[data-mfhash]').forEach(b => b.onclick = async () => {
    const hk = b.dataset.mfhash, i = hk.indexOf('/');
    mfHash[hk] = { busy: true }; paintModelFiles();
    try { mfHash[hk] = { sha: (await api('POST', '/api/model-files/hash', { folder: hk.slice(0, i), rel: hk.slice(i + 1) })).sha256 }; }
    catch (e) { mfHash[hk] = { err: e.message }; }
    paintModelFiles();
  });
  el.querySelectorAll('[data-mfreg]').forEach(b => b.onclick = () => registerModelFile(b.dataset.mfreg));
}
// 登记本机的文件：填名字、类型、架构（LoRA 加触发词、建议强度），存进数据文件夹的 model-files/
async function registerModelFile(hk) {
  const x = (mfScan?.r?.extra || []).find(e => `${e.folder}/${e.rel}` === hk);
  if (!x) return toast('找不到这个文件了，点 ↻ 重新扫一遍');
  const stem = x.name.replace(/\.[^.]+$/, '');
  const archs = [...new Set(['sdxl', 'qwen-image', 'flux', 'sd15', ...(LIB.modelFiles || []).map(f => f.arch).filter(Boolean)])];
  const v = await askForm('登记模型文件', `<p class="muted small">models/${esc(hk)} · ${fmtBytes(x.bytes)}，存进数据文件夹的 model-files/</p>
    <label>名字<input name="name" value="${esc(stem)}" required></label>
    <label>短名 <span class="muted small">（方案组成里显示，如「像素 LoRA」）</span><input name="short"></label>
    <label>类型<select name="type">${FILE_TYPE_ORDER.map(t => `<option value="${t}" ${t === x.type ? 'selected' : ''}>${esc(fileTypeName(t))}</option>`).join('')}</select></label>
    <label>架构 <span class="muted small">（LoRA 要和底模一样；NoobAI、Illustrious、Pony 都是 sdxl）</span><input name="arch" list="mf-archs" required value="${x.type === 'lora' || x.type === 'checkpoint' ? 'sdxl' : ''}"><datalist id="mf-archs">${archs.map(a => `<option value="${esc(a)}">`).join('')}</datalist></label>
    <label>触发词 <span class="muted small">（LoRA，用逗号分开）</span><input name="trigger"></label>
    <label>建议强度 <span class="muted small">（LoRA）</span><input name="strength" type="number" step="0.05" min="-2" max="2"></label>
    <label>许可<input name="license" placeholder="能不能商用"></label>
    <label>下载页<input name="source" placeholder="https://…"></label>
    <label>备注<input name="note"></label>`, null, '登记');
  if (!v) return;
  try {
    const r = await api('POST', '/api/model-files', { folder: x.folder, rel: x.rel, ...Object.fromEntries(v) });
    await load();
    toast(`已登记：${r.name}`);
    await loadModelFiles();
  } catch (e) { toast(e.message); }
}

// ---- 方案页的「组成」：底模、LoRA 和强度、用哪份工作流、许可；改了存进数据文件夹 ----
let compFor = null; // 正在看的方案 id
function compositionHtml(m) {
  const p = m._parts || {}, files = LIB.modelFiles || [];
  const own = m.comfy?.loras || [];
  const base = p.base && mfById(p.base.id);
  const ckpts = files.filter(f => f.type === 'checkpoint');
  const st = id => mfScan?.r ? mfChip(mfStateOf(id), mfById(id)) : '';
  const baseRow = m.comfy?.checkpoint
    ? `<select data-compckpt title="换底模：同一份工作流换个 SDXL 底模">${ckpts.map(f => `<option value="${esc(f.id)}" ${f.id === base?.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select>`
    : `<span title="工作流里写死的，方案未填写底模">${esc(base?.name || p.base?.name || '工作流里的')}</span>`;
  const loraRow = (l, i) => {
    const f = mfById(l.file) || files.find(x => x.file === l.file);
    const name = f?.name || l.file, tip = `${name}${f?.trigger?.length ? `\n触发词（提示词开头要写）：${f.trigger.join(', ')}` : ''}\n强度常用 0.5～1，改完离开输入框就存`;
    return `<div class="comp-lora"><span class="db-lora" title="${esc(tip)}"><span>${esc(mfShort(f) || l.file)}</span><input type="number" step="0.05" min="-2" max="2" value="${esc(l.strength)}" data-compstr="${i}" aria-label="${esc(name)} 强度"><button type="button" class="db-x" data-compdel="${i}" title="去掉这个 LoRA" aria-label="去掉 ${esc(name)}">×</button></span>${st(f?.id)}</div>`;
  };
  const fixed = (p.loras || []).filter(l => l.from === 'workflow');
  const arch = base?.arch;
  const canAdd = files.filter(f => f.type === 'lora' && (!arch || !f.arch || f.arch === arch) && !own.some(l => l.file === f.id));
  const lic = [base, ...(p.loras || []).map(l => mfById(l.id))].filter(f => f?.license);
  const wf = p.workflows || {};
  const basedOn = m.basedOn && byId(LIB.models || [], m.basedOn);
  return `<div class="panel-head"><h2>组成 <span class="muted small comp-label">${esc(p.label || '')}</span></h2>
      <span class="set-acts"><button class="btn" data-compsaveas title="复制组成和工作流，存成数据文件夹里的新方案；未填写的栏沿用这个方案">另存为新方案</button></span></div>
    ${p.error ? `<p class="warn">${esc(p.error)}</p>` : ''}
    <div class="comp">
      <span class="k">底模</span><span class="v">${baseRow}${st(base?.id)}</span>
      <span class="k">LoRA</span><span class="v comp-loras">${own.map(loraRow).join('')}
        ${fixed.map(l => `<div class="comp-lora"><span>${esc(mfShort(mfById(l.id)) || l.name)}</span> <span class="muted small">强度 ${esc(l.strength)}</span> <span class="tag" title="写在工作流里的，强度只能在 ComfyUI 中修改">工作流自带</span></div>`).join('')}
        ${canAdd.length ? `<select class="db-plus" data-compadd aria-label="加 LoRA" title="添加登记过的 LoRA${arch ? `（${esc(arch)} 的）` : ''}，存进这个方案"><option value="">＋</option>${canAdd.map(f => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')}</select>` : !own.length && !fixed.length ? '<span class="muted small" title="在「模型」页的「模型文件」里登记 LoRA 后即可添加">没有</span>' : ''}</span>
      <span class="k">工作流</span><span class="v small">${[['generate', '文生图'], ['img2img', '图生图']].filter(([k]) => wf[k]).map(([k, n]) => `${n} <code>${esc(wf[k])}</code>`).join(' · ') || '<span class="muted">未添加</span>'}
        <span class="muted" title="在「高级：工作流」里换"><button type="button" class="btn small-btn" data-wfjump>更换…</button></span></span>
      ${lic.length ? `<span class="k">许可</span><span class="v small muted" title="${esc(lic.map(f => `${f.name}：${f.license}`).join('\n'))}">${esc(lic.map(f => `${mfShort(f)} ${licShort(f.license)}`).join(' · '))}</span>` : ''}
      ${basedOn ? `<span class="k">沿用</span><span class="v small">未填写的栏沿用 <a href="#/model/${encodeURIComponent(basedOn.id)}">${esc(basedOn.name)}</a></span>` : ''}
    </div>`;
}
function paintComposition() {
  const el = document.getElementById('model-comp');
  const m = el && byId(LIB.models || [], compFor);
  if (!m) return;
  el.innerHTML = compositionHtml(m);
  const own = () => (m.comfy?.loras || []).map(l => ({ ...l }));
  const save = async body => {
    try { await api('PUT', `/api/models/${encodeURIComponent(m.id)}/composition`, body); await load(); toast('已保存（数据文件夹的 models/）'); render(); }
    catch (e) { toast(e.message); paintComposition(); }
  };
  el.querySelectorAll('[data-compstr]').forEach(inp => inp.onchange = () => { const ls = own(); ls[+inp.dataset.compstr].strength = Number(inp.value); save({ loras: ls }); });
  el.querySelectorAll('[data-compdel]').forEach(b => b.onclick = () => { const ls = own(); ls.splice(+b.dataset.compdel, 1); save({ loras: ls }); });
  const wj = el.querySelector('[data-wfjump]');
  if (wj) wj.onclick = () => { const d = document.getElementById('wf-fold'); if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); } };
  const add = el.querySelector('[data-compadd]');
  if (add) add.onchange = () => { if (!add.value) return; const f = mfById(add.value); save({ loras: [...own(), { file: add.value, strength: f?.strength ?? 1 }] }); };
  const ck = el.querySelector('[data-compckpt]');
  if (ck) ck.onchange = () => save({ checkpoint: ck.value });
  el.querySelector('[data-compsaveas]').onclick = async () => {
    const v = await askForm('另存为新方案', `<label>新方案的名字<input name="name" value="${esc(m.name.replace(/[（(]ComfyUI[）)]\s*$/, ''))} 副本" required></label>
      <label>英文 id <span class="muted small">（文件名，可以不填）</span><input name="id" placeholder="noobai-pixel"></label>
      <p class="muted small">组成和工作流照抄；提示词写法、默认参数这些未填写的栏沿用「${esc(m.name)}」。存进数据文件夹的 models/。</p>`, null, '另存');
    if (!v) return;
    try { const r = await api('POST', `/api/models/${encodeURIComponent(m.id)}/save-as`, Object.fromEntries(v)); await load(); toast('新方案已保存'); location.hash = '#/model/' + encodeURIComponent(r.id); }
    catch (e) { toast(e.message); }
  };
}
