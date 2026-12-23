// ArtLoom 前端 · 模型页：模型档案、本机 ComfyUI 面板、即梦登录、装好了没有、ComfyUI 工作流
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 模型：模型档案（data/models）、用它出过的图、本机 ComfyUI ----------
// 推荐、示例的排前面，可选、试验性其次，即将下线的放最后（数据文件夹里旧档案写的「在用」「候选」照样认）
const statusRank = s => { s = String(s || '推荐'); return isRecommended(s) ? 0 : s.startsWith('即将下线') ? 2 : 1; };
const isModel = (m, name) => !!name && [m.id, m.name, ...(m.aliases || [])].some(n => normName(n) === normName(name));
// 用这个模型出过的图（按出图记录里记的模型算，旧图按 run.comfy、run.model、这一版设置推）：[{ r, x, main }]
// 均分只算照方案出的（模型 + 方案挂的 LoRA 和强度，和配方页「这一版设置的那组」一个算法，model-ref.js 的 howKey），
// 免得在配方里试过的别的 LoRA、强度把这个模型的分拉低（设计文档第三节「平均分怎么不混」）
function modelStats(m) {
  const runs = [], mainKey = howKey(modelHowOf(m.id, LIB.models || []));
  for (const r of LIB.recipes || []) for (const x of r.runs || []) {
    const h = runGroupHow(x, byId(r.versions || [], x.version), LIB.models || []);
    if (h.model === m.id) runs.push({ r, x, main: howKey(h) === mainKey });
  }
  return { runs, recipes: new Set(runs.map(({ r }) => r.id)).size, avg: avgOfRuns(runs.filter(it => it.main).map(it => it.x)) };
}
const avgOfRuns = rs => { const s = scoredRuns(rs).map(runScore).filter(v => v != null); return s.length ? (s.reduce((a, b) => a + b, 0) / s.length).toFixed(1) : null; };
const modelStatusTag = m => { const s = m.status || '推荐'; return `<span class="tag ${isRecommended(s) ? 'ok' : s.startsWith('即将下线') ? 'bad-tag' : ''}">${esc(s)}</span>`; };
const runImg = ({ r, x }) => dataUrl(`${r._dir}/${x.file}`);
function modelCard(m) {
  const st = modelStats(m);
  const cover = st.runs.filter(({ x }) => runScore(x) != null).sort((a, b) => runScore(b.x) - runScore(a.x))[0] || st.runs.at(-1);
  return `<a class="card" href="#/model/${encodeURIComponent(m.id)}">
    <div class="cover${cover ? '' : ' no-cover'}" style="${cover ? `background-image:url('${thumbOf(runImg(cover))}')` : ''}">${cover ? '' : '还没出过图'}</div>
    <div class="body"><div class="title">${esc(m.name)}</div>
      ${m._parts?.label && normName(m._parts.label) !== normName(String(m.name).replace(/[（(]ComfyUI[）)]\s*$/, '')) ? `<div class="composition small" title="组成：底模 + LoRA 和强度">${esc(m._parts.label)}</div>` : ''}
      <div class="muted small">${esc([m.family, m.maxRefs ? `参考图最多 ${m.maxRefs} 张` : ''].filter(Boolean).join(' · '))}</div>
      <div class="tags">${modelStatusTag(m)}
        ${canDraw(m) ? `<span class="tag" title="${canDraw(m) === 'comfyui' ? '配方页能直接「用 ComfyUI 出图」' : '出图命令（tools/draw.mjs）和设定图「生成…」能直接出'}">能直接出图</span>` : ''}
        <span class="tag">${st.runs.length} 张图${st.recipes ? ` · ${st.recipes} 个配方` : ''}</span>
        ${st.avg ? `<span class="tag">均分 ${st.avg}</span>` : ''}</div></div></a>`;
}

// 「模型」页的 ComfyUI 位置：开没开、显卡、启动关闭都在顶栏「出图工具」里，这里只管 ComfyUI 装在哪（模型文件就在它下面的 ComfyUI\models）。
// 不去问 ComfyUI 开没开，只读本机设置（GET /api/comfy/home）；选好文件夹存进 app/settings.local.json 的 comfyHome
// ComfyUI 文件夹下的 ComfyUI\models：按 home 里用的分隔符拼（Windows 是 \，别的系统是 /），末尾的分隔符不重复
const comfyModelsDir = home => { const sep = /\\/.test(home) || !home.includes('/') ? '\\' : '/'; return home.replace(/[\\/]+$/, '') + sep + 'ComfyUI' + sep + 'models'; };
function comfyHomePanelHtml(h) {
  if (!h) return '<div class="panel comfy-panel"><div class="panel-head"><h2>ComfyUI 位置</h2></div><p class="muted small">读取中…</p></div>';
  const where = h.home ? esc(h.home) : '<span class="warn">没找到</span>';
  const src = h.setting ? '本机设置里写的' : h.home ? '自动找到的' : '';
  return `<div class="panel comfy-panel"><div class="panel-head"><h2>ComfyUI 位置 <span class="muted small">${src}</span></h2>
    <span class="set-acts"><button class="btn" data-comfyhome="pick" title="选 ComfyUI 便携版的文件夹（里面有 ComfyUI 和 python_embeded）">选择文件夹…</button>${h.setting ? ' <button class="btn" data-comfyhome="auto" title="不用写死的位置，改回自动去各盘根目录找">改回自动找</button>' : ''}</span></div>
    <div class="kv"><span><b>文件夹</b>${where}</span>${h.home ? `<span><b>模型文件</b>${esc(comfyModelsDir(h.home))}</span>` : ''}${h.port ? `<span title="${esc(comfyPortTip(h))}"><b>端口</b>${esc(String(h.port))}${h.portSetting ? ' <span class="muted small">本机设置里写的</span>' : ''} <button class="btn small-btn" data-comfyport>换端口…</button></span>` : ''}</div>
    <p class="muted small" title="${esc(comfyAutoText(comfyDotLast))}">开没开、启动、释放显存、关闭，在顶栏「出图工具」里。</p></div>`;
}
// 端口那一项的悬停说明：为什么会换、换了什么时候生效
const comfyPortTip = h => `ArtLoom 启动 ComfyUI 时用这个端口（--port），连的地址是 ${h.url}。`
  + `Windows 有时会把一段端口预留掉（winnat），默认的 ${h.defaultPort} 被预留时 ArtLoom 会自动换一个并记下来。`
  + '改了以后下次启动 ComfyUI 生效；现在开着的先在顶栏「出图工具」里关掉。';
let comfyHomeInfo = null;
async function paintComfyPanel() {
  const el = view.querySelector('.comfy-panel');
  if (!el) return;
  if (!comfyHomeInfo) { el.outerHTML = comfyHomePanelHtml(null); try { comfyHomeInfo = await api('GET', '/api/comfy/home'); } catch (e) { toast(e.message); comfyHomeInfo = { home: '' }; } }
  const cur = view.querySelector('.comfy-panel');
  if (!cur) return;
  cur.outerHTML = comfyHomePanelHtml(comfyHomeInfo);
  view.querySelectorAll('[data-comfyhome]').forEach(b => b.onclick = async () => {
    let home = '';
    if (b.dataset.comfyhome === 'pick') {
      b.disabled = true;
      try { home = (await api('POST', '/api/pick-folder', { description: '选择 ComfyUI 的文件夹（里面有 ComfyUI 和 python_embeded）' })).path; } catch (e) { toast(e.message); }
      b.disabled = false;
      if (!home) return;
    }
    try { comfyHomeInfo = await api('POST', '/api/comfy/home', { home }); toast(home ? 'ComfyUI 位置记下了' : '改回自动找了'); }
    catch (e) { toast(e.message); }
    paintComfyPanel(); pollComfyDot();
  });
  const pb = view.querySelector('[data-comfyport]');
  if (pb) pb.onclick = async () => {
    const h = comfyHomeInfo;
    const fd = await askForm('ComfyUI 端口', `<label>端口<input name="port" type="number" min="1024" max="65535" value="${esc(String(h.portSetting || ''))}" placeholder="${esc(String(h.defaultPort))}"></label>`
      + `<p class="muted small">空着就用默认的 ${esc(String(h.defaultPort))}。下次启动 ComfyUI 生效。</p>`);
    if (!fd) return;
    const port = String(fd.get('port') || '').trim();
    try { comfyHomeInfo = await api('POST', '/api/comfy/port', { port }); toast(port ? `ComfyUI 端口改成 ${comfyHomeInfo.port}` : '改回默认端口了'); }
    catch (e) { toast(e.message); }
    paintComfyPanel(); pollComfyDot();
  };
}

// 「模型」页和顶栏菜单里那段说明：没开会自动开、闲着会自动释放和关掉、在哪改
const hhmm = t => new Date(t).toTimeString().slice(0, 5);
function comfyAutoText(c) {
  const free = c?.idleFreeMinutes, stop = c?.idleStopMinutes;
  const last = [c?.autoFreedAt && `上次自动释放是 ${hhmm(c.autoFreedAt)}`, c?.autoStoppedAt && `上次自动关是 ${hhmm(c.autoStoppedAt)}`].filter(Boolean).join('，');
  const auto = [free && `闲 ${free} 分钟释放显存和内存（程序还开着，下次第一张慢一些）`, stop && `闲 ${stop} 分钟整个关掉（下次出图再自动开）`].filter(Boolean);
  return '出图时（配方页、设定图、修手修脸、出图命令）没开会自动在后台启动，要一两分钟。开着会占几 GB 显存和十几 GB 内存，' +
    (auto.length ? `所以闲着会自己收：${auto.join('；')}。在 ComfyUI 自己的网页上出图也算在用。` : '现在设成了闲着也不自动收。') +
    `时间在 app/settings.local.json 的 comfyIdleFreeMinutes、comfyIdleStopMinutes 改，写 0 不自动。${last ? last + '。' : ''}不出图了也可以马上「释放显存」或「关闭 ComfyUI」。`;
}

// 模型的出图工具（LIB.tools，见 app/tools.mjs）：按档案 tool 的名字或别名认，认不出返回 null
const toolOfModel = m => { const k = String(m?.tool || '').trim().toLowerCase(); return k ? (LIB.tools || []).find(t => [t.id, t.name, ...(t.aliases || [])].some(a => String(a).toLowerCase() === k)) || null : null; };
// 配方用的在线工具：先看这一版模型的档案，再看配方写的出图工具；本地模型（ComfyUI）不算
const toolOfRecipe = (r, prof) => { const k = normName(r.target); const t = toolOfModel(prof) || (LIB.tools || []).find(t => [t.id, t.name, ...(t.aliases || [])].some(a => normName(a) === k)); return t?.kind === 'online' && !prof?.comfy?.workflow ? t : null; };
const kindName = k => LIB.kinds?.[k]?.name || (k === 'local' ? '本地模型' : '在线模型');
// 能不能用出图命令直接出：本机的要有 ComfyUI 工作流；在线的要它的工具接了出图命令（现在是即梦）
const canDraw = m => m.comfy?.workflow ? 'comfyui' : m._kind === 'online' && toolOfModel(m)?.draw ? toolOfModel(m).draw : '';

// 模型页：先分本地模型、在线模型两大类，每类里按出图工具分组（工具写着怎么收费、有没有接出图命令）
function pageModels() {
  setNav('models');
  const ms = [...(LIB.models || [])].sort((a, b) => statusRank(a.status) - statusRank(b.status));
  const tools = LIB.tools || [];
  const sections = ['local', 'online'].map(kind => {
    const groups = new Map(); // 工具名 → { tool, models }
    for (const t of tools.filter(t => t.kind === kind)) groups.set(t.name, { tool: t, models: [] });
    for (const m of ms.filter(m => (m._kind || 'online') === kind)) {
      const t = toolOfModel(m), k = t?.name || m.tool || '其他';
      if (!groups.has(k)) groups.set(k, { tool: t, models: [] });
      groups.get(k).models.push(m);
    }
    // 有档案的工具排前面，没档案的（如还没用过的 Midjourney）排最后
    const list = [...groups.values()].sort((a, b) => (b.models.length > 0) - (a.models.length > 0));
    return { kind, list, n: list.reduce((s, g) => s + g.models.length, 0) };
  });
  // 工具一行：名字（怎么收费、接没接出图命令进悬停）、余额、即梦的登录状态、「打开」
  const toolTip = t => [t.cost, t.draw ? '接了出图命令，ArtLoom 能直接出图' : t.kind === 'online' ? '没接出图命令：在它的网站出，图拖回 ArtLoom' : ''].filter(Boolean).join('；');
  const toolHead = ({ tool: t, models }) => `<div class="tool-title"><b ${t ? `title="${esc(toolTip(t))}"` : ''}>${esc(t?.name || models[0]?.tool || '其他')}</b>
    ${t?.kind === 'online' ? `<span class="tool-credit small" data-credit-tool="${esc(t.id)}">${creditHtml(t.id)}</span>` : t?.cost ? `<span class="muted small">${esc(t.cost)}</span>` : ''}
    ${t?.kind === 'online' ? siteBtn(t, 'btn small-btn') : ''}</div>`;
  // 即梦的登录状态在顶栏「出图工具」菜单里
  // 一组里一张图都没出过：封面换成矮的一条，不让一排灰块占半屏；有图的组照旧，同一排高度一致
  const gridHtml = models => `<div class="grid${models.some(m => modelStats(m).runs.length) ? '' : ' no-covers'}">${models.map(modelCard).join('')}</div>`;
  const groupHtml = g => `${toolHead(g)}${g.models.length ? `${g.tool?.kind === 'local' ? '<div class="section-title" title="配方、转换配方、出图命令里选的就是方案：底模 + LoRA + 工作流 + 用法">出图方案</div>' : ''}${gridHtml(g.models)}`
    : `<p class="muted small tool-empty">还没有模型档案。${esc(g.tool?.note || '')}</p>`}`;
  // 先放模型卡片（这一页主要看的），本机 ComfyUI 的位置、插件、模型文件、适合这台电脑放在卡片后面；后两块默认收起
  const localTools = sec => sec.kind !== 'local' ? '' : `<div class="local-setup">
      ${sec.list.some(g => g.models.some(m => m.tool === 'ComfyUI' || m.comfy)) ? '<div class="panel comfy-panel"></div><div class="panel" id="comfy-plugins" hidden></div>' : ''}
      ${(LIB.modelFiles || []).length || sec.list.some(g => g.tool?.draw === 'comfyui') ? '<div class="panel" id="model-files"></div>' : ''}
      <div class="panel" id="model-fit"></div></div>`;
  view.innerHTML = `<div class="models-page"><div class="head"><h1>模型</h1><a class="btn head-link" href="#/civitai" title="在 Civitai 上搜底模、LoRA、工作流，下载装进 ComfyUI">在 Civitai 找 ↗</a></div><p class="muted" title="默认档案在 app/defaults/models，自己加的、改过的在数据文件夹的 models/；出图工具清单在 app/defaults/tools（数据文件夹的 tools/ 能加新的）。出图数按出图记录里记的模型算；均分只算照方案（档案里挂的 LoRA 和强度）出的图。">每个模型一份档案：能做什么、提示词怎么写、有哪些坑。</p>
    ${ms.length ? sections.map(sec => `<h2 class="kind-title">${esc(kindName(sec.kind))} <span class="muted small">${esc(LIB.kinds?.[sec.kind]?.hint || '')}${sec.n ? ` · ${sec.n} 个模型` : ''}</span></h2>
      ${sec.list.map(groupHtml).join('')}
      ${localTools(sec)}`).join('')
      : '<div class="empty">还没有模型档案。<br>在 AI 对话里说「用 ArtLoom skill 给模型 X 建档案」。</div>'}</div>`;
  paintComfyPanel();
  if (document.getElementById('comfy-plugins')) loadPlugins(); // 可信名单里的 ComfyUI 插件（comfy-plugins.js）
  if (document.getElementById('model-fit')) { paintModelFit(); if (!fit.r) loadModelFit(); } // 适合这台电脑（model-fit.js）
  if (document.getElementById('model-files')) { paintModelFiles(); loadModelFiles(); } // 后台扫过的直接给，没扫过的现扫（不卡页面）
  loadCredits(); // 在线工具还剩多少积分（后台先给上次查的）
}

function modelCheckHtml(c) {
  const flow = c.workflow ? '<p>✓ 有出图用的工作流：配方页能直接「用 ComfyUI 出图」。</p>'
    : '<p class="muted">还没有出图用的工作流，配方页不能直接出图。在 ComfyUI 里用「导出 (API)」存一份工作流，拖到下面「ComfyUI 工作流」里。</p>';
  if (!c.home) return `<p class="muted">不知道本机 ComfyUI 装在哪（本机设置 comfyHome、模型档案 comfy.home 都没写，常见位置也没找到），没法检查文件。</p>${flow}`;
  if (!c.installed) return `<p class="warn">在 ${esc(c.home)} 下面找不到 ComfyUI\\models 文件夹。</p>${flow}`;
  if (!c.files.length) return `<p class="muted">档案里没写需要哪些文件（files），没法检查安装情况。</p>${flow}`;
  // optional：只有配方用参考图（IP-Adapter）时才要的文件，缺了不算缺
  const miss = c.files.filter(f => f.found === false && !f.optional).length, unknown = c.files.filter(f => f.found == null).length;
  const head = miss ? `<p class="warn">缺 ${miss} 个文件</p>`
    : unknown === c.files.length ? '<p class="muted">档案里的文件都没写文件名（如 xxx.safetensors），没法检查。</p>'
    : unknown ?`<p>能查的文件都在，${unknown} 个档案里没写文件名、查不了。</p>` : '<p>✓ 文件都在。</p>';
  return `${head}<ul class="check-list">${c.files.map(f => `<li>${f.found ? '<span class="tag ok">在</span>' : f.found === false ? (f.optional ? '<span class="tag" title="只有配方这一版带参考图时才用（IP-Adapter）；不用参考图可以不装">可选</span>' : '<span class="tag bad-tag">缺</span>') : '<span class="tag">查不了</span>'}
    <b>${esc(f.label)}</b> ${f.found ? `<code>${esc(f.path)}</code> <span class="muted small">${fmtBytes(f.bytes)}</span>` : `<span class="small">${esc(f.text)}</span>`}</li>`).join('')}</ul>${flow}`;
}

function pageModel(id) {
  setNav('models');
  const m = byId(LIB.models || [], id);
  if (!m) { view.innerHTML = '<p>没有这个模型档案。<a href="#/models">回模型列表</a></p>'; return; }
  const st = modelStats(m);
  // 用过它的配方：张数、均分
  const per = new Map();
  for (const it of st.runs) { if (!per.has(it.r.id)) per.set(it.r.id, { r: it.r, runs: [], main: [] }); per.get(it.r.id).runs.push(it.x); if (it.main) per.get(it.r.id).main.push(it.x); }
  const recent = st.runs.slice().reverse().sort((a, b) => String(b.x.date || '').localeCompare(String(a.x.date || ''))).slice(0, 12);
  const li = a => (a || []).map(t => `<li>${esc(t)}</li>`).join('');
  const isComfy = m.tool === 'ComfyUI' || !!m.comfy;
  view.innerHTML = `<a class="back-link" href="#/models" title="回到模型列表（也可以按 Alt+←）">← 所有模型</a>
    <h1>${esc(m.name)}</h1>
    <div class="tags model-tags">${modelStatusTag(m)}<span class="tag" title="${esc(LIB.kinds?.[m._kind]?.hint || '')}">${esc(kindName(m._kind))}</span>${m.tool ? `<span class="tag" title="${esc(toolOfModel(m)?.cost || '')}">${esc(m.tool)}</span>` : ''}${m.family ? `<span class="tag">${esc(m.family)}</span>` : ''}
      <span class="tag">${st.runs.length} 张图${st.recipes ? ` · ${st.recipes} 个配方` : ''}</span>${st.avg ? `<span class="tag">均分 ${st.avg}</span>` : ''}</div>
    ${m._error ? `<p class="warn">${esc(m._error)}</p>` : ''}
    ${isComfy ? '<div class="panel" id="model-comp"></div><div class="panel" id="model-check"></div><div class="panel" id="model-workflows"></div>' : ''}
    <div class="panel"><h2>档案</h2>${modelProfileBody(m)}
      ${m.params?.length ? `<p class="small"><b>能调的参数</b> ${esc(m.params.join('、'))}</p>` : ''}
      ${m.install ? `<p class="small"><b>安装位置和启动方式</b> ${esc(m.install)}</p>` : ''}
      ${m.aliases?.length ? `<p class="small"><b>别名</b> <span class="muted">${esc(m.aliases.join('、'))}（出图记录或图里的底模名是这些的，都算这个模型）</span></p>` : ''}
      ${m.files && !isComfy ? `<p class="small"><b>文件</b></p><ul class="list small">${li(Object.entries(m.files).map(([k, v]) => `${k}：${v}`))}</ul>` : ''}
      ${m.source?.length ? `<p class="small"><b>来源</b></p><ul class="list small">${m.source.map(u => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a></li>`).join('')}</ul>` : ''}</div>
    <div class="panel"><h2>用过它的配方</h2>
      ${per.size ? `<ul class="list">${[...per.values()].sort((a, b) => b.runs.length - a.runs.length).map(({ r, runs, main }) => `<li><a href="#/recipe/${encodeURIComponent(r.id)}">${esc(recipeName(r))}</a>
        <span class="muted small">${runs.length} 张${avgOfRuns(main) ? ` · 均分 ${avgOfRuns(main)}` : ''}</span></li>`).join('')}</ul>`
        : '<p class="muted">还没有记成这个模型的出图。</p>'}</div>
    ${recent.length ? `<div class="panel"><h2>最近出的图 <span class="muted small">（${recent.length < st.runs.length ? `最近 ${recent.length} 张，共 ${st.runs.length} 张` : `${recent.length} 张`}）</span></h2>
      <div class="refs">${recent.map(it => { const src = runImg(it), sc = runScore(it.x);
        return `<figure><img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-zoomrecipe="${esc(it.r.id)}" data-zoomrun="${esc(it.x.id)}" data-caption="${esc(`${recipeName(it.r)} · ${it.x.version}`)}" alt="">
          <figcaption><a href="#/recipe/${encodeURIComponent(it.r.id)}">${esc(recipeName(it.r))}</a> · ${esc(it.x.version)}${sc != null ? ` · ${sc} 分` : ''}${it.x.date ? ` <span class="muted">${esc(it.x.date)}</span>` : ''}</figcaption></figure>`;
      }).join('')}</div></div>` : ''}`;
  if (isComfy) { compFor = m.id; paintComposition(); paintModelCheck(m.id); paintModelWorkflows(m.id); if (!mfScan?.r) loadModelFiles(); } // 文件不自动查，显示上次查到的
}
// 「装好了没有」：点「检查文件」才去看本机文件在不在；每个模型记着上次查的结果和几点查的
const modelFileChecks = {}; // id → { c, err, at }
function paintModelCheck(id) {
  const el = document.getElementById('model-check');
  if (!el) return;
  const last = modelFileChecks[id], when = last ? ` <span class="muted small">${new Date(last.at).toTimeString().slice(0, 5)} 检查</span>` : '';
  el.innerHTML = `<h2>安装情况${when}</h2>
    ${!last ? '<p class="muted">还没查。点「检查文件」看模型文件在不在本机 ComfyUI 的 models 文件夹里、有没有现成的工作流。</p>'
      : last.err ? `<p class="warn">${esc(last.err)}</p>` : modelCheckHtml(last.c)}
    <p class="set-acts"><button class="btn" data-modelcheck>${last ? '重新检查' : '检查文件'}</button></p>`;
  el.querySelector('[data-modelcheck]').onclick = async e => {
    e.target.disabled = true; e.target.textContent = '正在查…';
    try { modelFileChecks[id] = { c: await api('GET', `/api/models/${encodeURIComponent(id)}/check`), at: Date.now() }; }
    catch (err) { modelFileChecks[id] = { err: err.message, at: Date.now() }; }
    paintModelCheck(id);
  };
}

// ---- 模型页的「ComfyUI 工作流」：出图、修手、修脸各用哪个工作流（默认的在 app/defaults/workflows，导入的在数据文件夹的 workflows/），导入、看和改映射、检查、试跑 ----
// wfUi：{ list: /api/workflows 的结果, open: 正在看的工作流 id, detail, check: { id, c, err, at }, tryJob }
const wfUi = { open: null };
async function paintModelWorkflows(modelId) {
  const el = document.getElementById('model-workflows');
  if (!el) return;
  const m = byId(LIB.models || [], modelId);
  try { wfUi.list = await api('GET', '/api/workflows'); } catch (e) { el.innerHTML = `<h2>ComfyUI 工作流</h2><p class="warn">${esc(e.message)}</p>`; return; }
  if (!document.getElementById('model-workflows')) return;
  const { workflows, slots } = wfUi.list;
  const cur = s => s.id === 'generate' ? m.comfy?.workflow || '' : s.id === 'img2img' ? m.img2img?.workflow || '' : m.operations?.[s.id]?.workflow || '';
  const has = s => s.id === 'generate' || s.id === 'img2img' || (m.operations && s.id in m.operations);
  const slotSel = s => `<select data-wfslot="${esc(s.id)}">
    ${s.id === 'generate' || s.id === 'img2img' ? `<option value="" ${!cur(s) ? 'selected' : ''}>${s.id === 'img2img' ? '不用（转换配方的 AI 改图不能选它）' : '不用工作流（配方页不能直接出图）'}</option>`
      : `<option value="-" ${!has(s) ? 'selected' : ''}>不做（配方页不列这个操作）</option><option value="" ${has(s) && !cur(s) ? 'selected' : ''}>手动做（给裁块和提示词，去别处出图）</option>`}
    ${workflows.map(w => `<option value="${esc(w.id)}" ${cur(s) === w.id ? 'selected' : ''}>${esc(w.name)}（${esc(w.id)}）</option>`).join('')}
    ${cur(s) && !workflows.some(w => w.id === cur(s)) ? `<option value="${esc(cur(s))}" selected>${esc(cur(s))}（文件找不到了）</option>` : ''}</select>`;
  el.innerHTML = `<h2>ComfyUI 工作流</h2>
    <p class="muted small">操作 × 模型 → 工作流：这个模型出图、修手、修脸各用哪个工作流。配方页只列这里能做的操作。工作流是 ComfyUI 里「导出 (API)」存的 JSON，放在 data/workflows。</p>
    <table>${slots.map(s => `<tr><th>${esc(s.name)}</th><td>${slotSel(s)} ${cur(s) ? `<button class="btn" data-wfopen="${esc(cur(s))}">看映射</button>` : ''}</td></tr>`).join('')}</table>
    <label class="drop" id="wfdrop" style="margin-top:12px">把 ComfyUI 导出的工作流 JSON 拖到这里，或者点这里选文件
      <input type="file" id="wffile" accept=".json,application/json" hidden></label>
    <p class="small" style="margin-top:8px">导入后挂到 <select data-wfimportslot><option value="">先不挂</option>${slots.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select>
      <label><input type="checkbox" data-wfoverwrite> 覆盖同名的</label>
      <label title="工作流里带了 LoRA 的：从图里拿掉，LoRA 和强度写进这个方案的组成（强度以后在「组成」里改）；不勾就留在工作流里，强度只能去 ComfyUI 改"><input type="checkbox" data-wfloras checked> LoRA 交给方案管</label></p>
    ${workflows.length ? `<p class="small"><b>已导入的</b> ${workflows.map(w => `<a href="#" data-wfopen="${esc(w.id)}">${esc(w.name)}</a>${w.usedBy?.length ? ` <span class="muted">（${esc(w.usedBy.map(u => `${u.modelName} · ${u.slotName}`).join('、'))}）</span>` : ' <span class="muted">（没挂）</span>'}`).join('；')}</p>` : ''}
    <div id="wf-detail"></div>`;
  el.querySelectorAll('[data-wfslot]').forEach(sel => sel.onchange = async () => {
    const v = sel.value;
    try {
      await api('POST', `/api/models/${encodeURIComponent(modelId)}/workflow`, { slot: sel.dataset.wfslot, workflow: v && v !== '-' ? v : null, remove: v === '-' });
      await load(); toast('改好了，存在模型档案里'); paintModelWorkflows(modelId);
    } catch (e) { toast(e.message); paintModelWorkflows(modelId); }
  });
  el.querySelectorAll('[data-wfopen]').forEach(a => a.onclick = e => { e.preventDefault(); openWorkflow(a.dataset.wfopen, modelId); });
  const drop = el.querySelector('#wfdrop'), input = el.querySelector('#wffile');
  const importFile = async f => {
    if (!f) return;
    try {
      const d = await api('POST', '/api/workflows/import', { text: await f.text(), filename: f.name, overwrite: el.querySelector('[data-wfoverwrite]').checked,
        model: modelId, slot: el.querySelector('[data-wfimportslot]').value || undefined, loras: el.querySelector('[data-wfloras]').checked ? 'scheme' : 'workflow' });
      toast(`导入了「${d.id}」${d.handed?.length ? `，${d.handed.length} 个 LoRA 写进了方案的组成` : d.loras?.length ? `，工作流自带 ${d.loras.length} 个 LoRA` : ''}${d.unsure?.length ? `，有 ${d.unsure.length} 项认不准，看一下映射` : ''}`);
      await load();
      wfUi.open = d.id; wfUi.detail = d; wfUi.check = null;
      await paintModelWorkflows(modelId);
      runWorkflowCheck(d.id, modelId); // 导入完马上查本机有没有这些节点和模型文件
    } catch (e) { toast(e.message); }
  };
  input.onchange = () => importFile(input.files[0]);
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); importFile(e.dataTransfer.files[0]); };
  if (wfUi.open && workflows.some(w => w.id === wfUi.open)) paintWorkflowDetail(modelId);
}
async function openWorkflow(id, modelId) {
  try { wfUi.detail = await api('GET', `/api/workflows/${encodeURIComponent(id)}`); } catch (e) { return toast(e.message); }
  if (wfUi.open !== id) wfUi.check = null;
  wfUi.open = id;
  paintWorkflowDetail(modelId);
  document.getElementById('wf-detail')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
async function runWorkflowCheck(id, modelId) {
  wfUi.check = { id, busy: true };
  paintWorkflowDetail(modelId);
  try {
    wfUi.check = { id, c: await api('GET', `/api/workflows/${encodeURIComponent(id)}/check`), at: Date.now() };
    if (wfUi.check.c.plugins?.length) loadPlugins(); // 缺的节点有插件能装：读一下本机能不能装（按钮灰不灰）
  }
  catch (e) { wfUi.check = { id, err: e.message, at: Date.now() }; }
  paintWorkflowDetail(modelId);
}
function workflowCheckHtml(k) {
  if (!k) return '<p class="muted">还没查。点「检查本机」：ComfyUI 开着就问它有没有这些节点、模型文件；没开只按 models 文件夹查模型文件。</p>';
  if (k.busy) return '<p class="muted">正在查…</p>';
  if (k.err) return `<p class="warn">${esc(k.err)}</p>`;
  const c = k.c, li = (a, f) => `<ul class="check-list">${a.map(f).join('')}</ul>`;
  const how = c.by === 'object_info' ? '问了本机 ComfyUI（/object_info）' : c.by === 'disk' ? `ComfyUI 没开，只按 ${esc(c.home)}\\ComfyUI\\models 查了模型文件；节点要开着 ComfyUI 才查得了` : '不知道 ComfyUI 装在哪，也没开着，查不了';
  return `<p class="small muted">${how}，${new Date(k.at).toTimeString().slice(0, 5)} 查的。</p>
    ${c.ok ? `<p>✓ ${c.by === 'object_info' ? '节点和模型文件本机都有，可以试跑' : '模型文件都在'}</p>` : ''}
    ${c.missingNodes.length ? plugCheckHtml(c) : ''}
    ${c.missingFiles.length ? `<p class="warn">本机没有 ${c.missingFiles.length} 个模型文件</p>${li(c.missingFiles, f => `<li><span class="tag bad-tag">缺</span> <code>${esc(f.value)}</code> <span class="muted small">#${esc(f.node)} ${esc(f.class_type)} 的 ${esc(f.input)}</span></li>`)}` : ''}
    ${c.badOptions.length ? `<p class="warn">${c.badOptions.length} 个选项本机 ComfyUI 不认</p>${li(c.badOptions, f => `<li><code>${esc(f.value)}</code> <span class="muted small">#${esc(f.node)} ${esc(f.class_type)} 的 ${esc(f.input)}；能选：${esc((f.options || []).join('、'))}</span></li>`)}` : ''}`;
}
function paintWorkflowDetail(modelId) {
  const box = document.getElementById('wf-detail'), d = wfUi.detail;
  if (!box || !d || d.id !== wfUi.open) return;
  const cand = d.candidates, nodes = d.nodes;
  const key = t => t ? `${t[0]}|${t[1]}` : '';
  const label = t => `#${t[0]} ${nodes[t[0]] || '?'} · ${t[1]}`;
  const unsureOf = f => (d.unsure || []).filter(u => u.field === f).map(u => u.why);
  const row = f => {
    const t = d.mapping[f.key], warn = unsureOf(f.key);
    let ctl;
    if (f.kind === 'image') {
      ctl = `<input data-wfmap="images" value="${esc((t || []).map(x => x[0]).join(', '))}" placeholder="读图节点编号，按顺序用逗号分开" style="width:16em">
        <span class="muted small">能选：${cand.image.length ? cand.image.map(c => `#${esc(c.node)}`).join('、') : '没有读图节点'}${t?.length ? `；接 ${t.length} 张，多的照最后一个复制（输入名带编号才行），少的去掉` : ''}</span>`;
    } else {
      const list = f.kind === 'text' ? cand.text : cand.number;
      const opts = [...list.map(c => [c.node, c.input, c.value]), ...(t && !list.some(c => key([c.node, c.input]) === key(t)) ? [[t[0], t[1], '']] : [])];
      ctl = `<select data-wfmap="${esc(f.key)}"><option value="">不传（照工作流里写的）</option>
        ${opts.map(([n, i, v]) => `<option value="${esc(n + '|' + i)}" ${key(t) === n + '|' + i ? 'selected' : ''}>${esc(label([n, i]))}${v !== '' && v != null ? ` = ${esc(String(v).slice(0, 30))}` : ''}</option>`).join('')}</select>`;
    }
    return `<tr><th>${esc(f.label)}</th><td>${ctl}${warn.length ? `<div class="warn small" style="margin:4px 0 0">${esc(warn.join('；'))}</div>` : ''}</td></tr>`;
  };
  const k = wfUi.check?.id === d.id ? wfUi.check : null;
  const canTry = k?.c?.ok && k.c.by === 'object_info';
  const j = wfUi.tryJob?.try === d.id ? wfUi.tryJob : null;
  box.innerHTML = `<h3 style="margin-top:18px">${esc(d.name || d.id)} <span class="muted small">data/workflows/${esc(d.id)}.json</span></h3>
    <p class="muted small">${[d.source && `来源：${esc(d.source)}`, d.imported && `${esc(d.imported)} 导入`, d.confirmed && `${esc(d.confirmed)} 确认过映射`,
      d.usedBy?.length ? `在用：${esc(d.usedBy.map(u => `${u.modelName} · ${u.slotName}`).join('、'))}` : '没挂到哪个模型上'].filter(Boolean).join('；')}</p>
    ${d.notes?.length ? `<ul class="list small muted">${d.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <p class="small"><b>映射</b>：出图时 ArtLoom 把这些值填进工作流（${d.unsure?.length ? `<span class="warn">${d.unsure.length} 项认不准，请选一下再保存</span>` : '自动认的，不对就改'}）</p>
    <table>${d.fields.map(row).join('')}</table>
    <p class="set-acts"><button class="btn primary" data-wfsave>保存映射</button> <button class="btn" data-wfredetect>重新自动认</button></p>
    <h3>本机能不能跑</h3>${workflowCheckHtml(k)}
    <p class="set-acts"><button class="btn" data-wfcheck ${k?.busy ? 'disabled' : ''}>检查本机</button></p>
    <h3>试跑一张</h3>
    <p class="muted small">出的图放在 data/.chat/workflow-tests，不记进出图记录。${canTry ? '' : '先「检查本机」（要开着 ComfyUI），节点和模型文件都在才能试跑。'}</p>
    <textarea data-wftry="prompt" rows="3" style="width:100%" placeholder="正向提示词">${esc(wfUi.tryPrompt || '')}</textarea>
    ${d.mapping.negative ? `<textarea data-wftry="negative" rows="2" style="width:100%;margin-top:6px" placeholder="负向提示词（空着就照工作流里写的）">${esc(wfUi.tryNegative || '')}</textarea>` : ''}
    ${d.mapping.images?.length ? `<p class="small">参考图（按顺序，${d.mapping.images.length} 个槽）<input type="file" data-wftryimgs accept="image/*" multiple></p>` : ''}
    <p class="set-acts"><button class="btn primary" data-wftrygo ${canTry && !(j && j.state === 'running') ? '' : 'disabled'}>试跑一张</button>
      <span class="muted small" data-wftrystatus>${j ? (j.state === 'running' ? drawProgressHtml(j.progress, j.step || '出图中') : j.state === 'done' ? `出好了（seed ${j.seed}，${j.secs?.[0]} 秒）。不用了记得在上面「释放显存」` : '没跑成：' + esc(j.error)) : ''}</span></p>
    ${j?.state === 'done' ? `<div class="refs">${j.files.map(f => `<figure><img src="${dataUrl(f)}" data-zoom="${dataUrl(f)}" alt=""></figure>`).join('')}</div>` : ''}`;
  const keep = () => { wfUi.tryPrompt = box.querySelector('[data-wftry=prompt]')?.value || ''; wfUi.tryNegative = box.querySelector('[data-wftry=negative]')?.value || ''; };
  box.querySelectorAll('[data-wftry]').forEach(t => t.oninput = keep);
  box.querySelector('[data-wfsave]').onclick = async () => {
    const mapping = {};
    for (const c of box.querySelectorAll('[data-wfmap]')) {
      if (c.dataset.wfmap === 'images') mapping.images = c.value.split(/[,，\s]+/).map(s => s.replace(/^#/, '')).filter(Boolean).map(n => [n, 'image']);
      else if (c.value) mapping[c.dataset.wfmap] = c.value.split('|');
    }
    try { wfUi.detail = await api('PUT', `/api/workflows/${encodeURIComponent(d.id)}/mapping`, { mapping }); toast('映射存好了'); paintWorkflowDetail(modelId); }
    catch (e) { toast(e.message); }
  };
  box.querySelector('[data-wfredetect]').onclick = async () => {
    try { wfUi.detail = await api('POST', `/api/workflows/${encodeURIComponent(d.id)}/redetect`); toast('重新认了一遍'); paintWorkflowDetail(modelId); }
    catch (e) { toast(e.message); }
  };
  box.querySelector('[data-wfcheck]').onclick = () => runWorkflowCheck(d.id, modelId);
  bindPluginButtons();
  box.querySelector('[data-wftrygo]').onclick = async () => {
    keep();
    const files = [...(box.querySelector('[data-wftryimgs]')?.files || [])];
    try {
      const images = await Promise.all(files.map(async f => ({ filename: f.name, dataBase64: await fileToBase64(f) })));
      wfUi.tryJob = await api('POST', `/api/workflows/${encodeURIComponent(d.id)}/try`, { prompt: wfUi.tryPrompt, negative: wfUi.tryNegative || undefined, images });
      drawCardTrack('comfy:' + wfUi.tryJob.id);
      watchWorkflowTry(modelId);
    } catch (e) { toast(e.message); }
  };
}
let wfTryTimer = 0;
function watchWorkflowTry(modelId) {
  clearInterval(wfTryTimer);
  paintWorkflowDetail(modelId);
  wfTryTimer = setInterval(async () => {
    let list;
    try { list = await api('GET', '/api/comfy/jobs'); } catch { return; }
    const j = list.find(x => x.id === wfUi.tryJob?.id);
    if (!j) return;
    wfUi.tryJob = j;
    const st = document.querySelector('[data-wftrystatus]');
    if (j.state === 'running') { if (st) st.innerHTML = drawProgressHtml(j.progress, j.step || '出图中'); return; }
    clearInterval(wfTryTimer);
    toast(j.state === 'done' ? `试跑出好了（${j.secs?.[0]} 秒）` : '试跑没成：' + j.error);
    notifyDone({ ok: j.state === 'done', text: j.state === 'done' ? '试跑出好了' : '试跑没成：' + j.error, where: j.try ? `工作流 ${j.try}` : '', href: modelId ? '#/model/' + encodeURIComponent(modelId) : '#/models' });
    paintWorkflowDetail(modelId);
  }, 3000);
}
