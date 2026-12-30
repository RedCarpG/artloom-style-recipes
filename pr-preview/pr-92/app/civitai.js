// ArtLoom 前端 · 「Civitai」页（#/civitai，从「模型」页进）：搜 Civitai 上的底模、LoRA、工作流，挑一个文件下载装进本机 ComfyUI。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。后台在 app/civitai.mjs（/api/civitai/…）。
'use strict';

const CV_BASES = ['SDXL 1.0', 'Pony', 'Illustrious', 'NoobAI', 'SD 1.5', 'Flux.1 D', 'Flux.1 S', 'Qwen', 'Z-Image', 'Wan Video 2.2'];
const CV_SORTS = { downloads: '最多下载', liked: '最多点赞', rating: '好评', new: '最新' };
// 搜索条件和结果留在内存里：点进模型详情、去别的页再回来，不用重搜
const cv = { q: '', type: '', base: '', sort: 'downloads', nsfw: false, items: [], next: null, loading: false, err: '', searched: false, cfg: null, jobs: [], timer: 0, refreshed: new Set() };
const cvNum = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0);
const cvImg = im => (im?.url && /^https:\/\//.test(im.url) ? im.url : '');

function pageCivitai() {
  setNav('models');
  view.innerHTML = `<a class="back-link" href="#/models" title="返回模型页（Alt+←）">← 所有模型</a>
    <h1>Civitai</h1><p class="muted" title="用 Civitai 的公开接口搜，下载的文件放进 ComfyUI 的 models 文件夹（工作流放进 ComfyUI 的工作流文件夹）。部分文件需登录后下载，请填写 API Key。">搜索模型、LoRA、工作流，并安装到 ComfyUI。</p>
    <form class="panel cv-form" id="cv-form">
      <input type="search" name="q" value="${esc(cv.q)}" placeholder="关键词，或贴 Civitai 模型页网址" aria-label="搜索关键词">
      <select name="type" aria-label="类型"><option value="">全部类型</option>${['Checkpoint', 'LORA', 'Workflows', 'TextualInversion', 'Controlnet', 'VAE', 'Upscaler'].map(t => `<option value="${t}" ${cv.type === t ? 'selected' : ''}>${esc(cvTypeName(t))}</option>`).join('')}</select>
      <select name="base" aria-label="底模架构"><option value="">所有架构</option>${CV_BASES.map(b => `<option ${cv.base === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>
      <select name="sort" aria-label="排序">${Object.entries(CV_SORTS).map(([k, v]) => `<option value="${k}" ${cv.sort === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <label class="cv-nsfw small" title="开启后搜索结果包含成人内容及其缩略图"><input type="checkbox" name="nsfw" ${cv.nsfw ? 'checked' : ''}> 成人内容</label>
      <button class="btn primary">搜索</button></form>
    <div class="panel" id="cv-setup"></div>
    <div id="cv-jobs"></div>
    <div id="cv-results"></div>`;
  const f = document.getElementById('cv-form');
  f.onsubmit = e => { e.preventDefault(); cv.q = f.q.value.trim(); cv.type = f.type.value; cv.base = f.base.value; cv.sort = f.sort.value; cv.nsfw = f.nsfw.checked; cvSearch(false); };
  paintCvResults(); paintCvJobs();
  loadCvConfig(); pollCvJobs();
  if (!cv.searched && !cv.loading) cvSearch(false); // 第一次进来先列最多下载的
}
const cvTypeName = t => ({ Checkpoint: '底模', LORA: 'LoRA', Workflows: '工作流', TextualInversion: 'Embedding', Controlnet: 'ControlNet', VAE: 'VAE', Upscaler: '放大' }[t] || t);

async function loadCvConfig() {
  try { cv.cfg = await api('GET', '/api/civitai/config'); } catch (e) { cv.cfg = { err: e.message }; }
  paintCvSetup();
}
function paintCvSetup() {
  const el = document.getElementById('cv-setup'), c = cv.cfg;
  if (!el) return;
  if (!c) { el.innerHTML = '<p class="muted small">读取中…</p>'; return; }
  const place = c.modelsDir ? `<span class="state-chip" data-state="on" title="${esc(c.modelsDir)}">安装到 ${esc(c.home)}</span>`
    : '<a class="state-chip" data-state="bad" href="#/models" title="下载的文件要放进 ComfyUI 的 models 文件夹：先在「模型」页选好 ComfyUI 的位置">未找到 ComfyUI</a>';
  const key = c.keySet ? `<span class="state-chip" data-state="on" title="${c.keyFrom === 'env' ? '来自环境变量 CIVITAI_API_KEY' : '存在本机 app/settings.local.json 里，不进 git'}">已填 API Key</span>`
    : '<span class="state-chip" title="未填写也可搜索；部分文件需登录后下载（会提示）。到 civitai.com 的账号设置里生成一个 API Key">未填写 API Key</span>';
  el.innerHTML = `<div class="panel-head"><span class="cv-setup-row">${place} ${key}</span>
    <span class="set-acts"><button class="btn small-btn" id="cv-key">${c.keySet ? '换 Key…' : '填 API Key…'}</button>${c.keySet && c.keyFrom !== 'env' ? ' <button class="btn small-btn" id="cv-key-clear">清掉</button>' : ''}</span></div>`;
  document.getElementById('cv-key').onclick = async () => {
    const fd = await askForm('Civitai API Key', '<label>Key<input name="key" type="password" autocomplete="off" placeholder="在 civitai.com → 账号设置 → API Keys 生成"></label><p class="muted small">只存在本机的 app/settings.local.json 里，用来下载时登录。</p>');
    const key = String(fd?.get('key') || '').trim();
    if (!key) return;
    try { await api('POST', '/api/civitai/key', { key }); toast('Key 已保存'); loadCvConfig(); } catch (e) { toast(e.message); }
  };
  const clr = document.getElementById('cv-key-clear');
  if (clr) clr.onclick = async () => { try { await api('POST', '/api/civitai/key', { key: '' }); toast('Key 已清除'); loadCvConfig(); } catch (e) { toast(e.message); } };
}

async function cvSearch(more) {
  if (cv.loading) return;
  cv.loading = true; cv.err = ''; cv.searched = true;
  if (!more) { cv.items = []; cv.next = null; }
  paintCvResults();
  const p = new URLSearchParams({ q: cv.q, types: cv.type, base: cv.base, sort: cv.sort, nsfw: cv.nsfw ? '1' : '0' });
  if (more && cv.next) for (const [k, v] of Object.entries(cv.next)) p.set(k, v);
  try {
    const r = await api('GET', '/api/civitai/search?' + p);
    cv.items = more ? cv.items.concat(r.items) : r.items; cv.next = r.next;
  } catch (e) { cv.err = e.message; }
  cv.loading = false;
  paintCvResults();
}

// 合不合适这台电脑：和「模型」页「适合这台电脑」同一套判断（后台 app/model-fit.mjs 标在每个文件上，fitBest 是这个版本里最合适的）
const cvFitTip = (f, fit) => [fit.onBase ? `LoRA：按 ${fit.onBase} 底模算` : f ? `按 ${f.name} 算` : '', fit.secs ? `估计一${fit.unit || '张'}约 ${fmtSecs(fit.secs)}` : ''].filter(Boolean).join('；');
const cvFitChip = (f) => f?.fit ? fitChip(f.fit, cvFitTip(f, f.fit)) : '';
function cvCard(m, i) {
  const v = m.versions[0], img = cvImg(v?.image), fv = m.versions.find(x => x.files.length) || v, best = fv?.files.find(f => f.id === fv.fitBest);
  return `<button type="button" class="card cv-card" data-cvopen="${i}" title="${esc(m.name)}">
    ${img ? `<img class="cv-cover" src="${esc(img)}" loading="lazy" referrerpolicy="no-referrer" alt="">` : '<div class="cv-cover cv-nocover">没有预览图</div>'}
    <div class="body"><div class="title">${esc(m.name)}</div>
      <div class="muted small">${esc(m.creator)}</div>
      <div class="tags"><span class="tag">${esc(m.typeName)}</span>${v?.baseModel ? `<span class="tag">${esc(v.baseModel)}</span>` : ''}${cvFitChip(best)}
        <span class="tag" title="下载次数">↓ ${cvNum(m.downloads)}</span><span class="tag" title="点赞">♥ ${cvNum(m.likes)}</span></div></div></button>`;
}
function paintCvResults() {
  const el = document.getElementById('cv-results');
  if (!el) return;
  el.innerHTML = `${cv.err ? `<p class="warn">${esc(cv.err)} <button class="btn small-btn" id="cv-retry">重试</button></p>` : ''}
    ${cv.items.length ? `<div class="grid cv-grid">${cv.items.map(cvCard).join('')}</div>` : cv.searched && !cv.loading && !cv.err ? '<div class="empty">未找到结果。请更换关键词，或放宽类型、架构。</div>' : ''}
    ${cv.loading ? '<p class="muted">正在搜…</p>' : cv.next ? '<p><button class="btn" id="cv-more">加载更多</button></p>' : ''}`;
  el.querySelectorAll('[data-cvopen]').forEach(b => b.onclick = () => openCvModel(cv.items[+b.dataset.cvopen]));
  document.getElementById('cv-more')?.addEventListener('click', () => cvSearch(true));
  document.getElementById('cv-retry')?.addEventListener('click', () => cvSearch(cv.items.length > 0 && !!cv.next));
}

// ---- 模型详情：选版本、下载 ----
// 搜索结果里的版本不一定全：打开时再向后台要一次完整的（m._full），版本数变了就重画。
// 只摆一个最该下的文件（后台挑的：主文件、safetensors、fp16），其他文件和「放进哪个文件夹」收在「其他文件和选项」里
function openCvModel(m, vi) {
  if (!m) return;
  if (vi == null) vi = Math.max(0, m.versions.findIndex(x => x.files.length));
  const v = m.versions[vi] || m.versions[0];
  const folders = cv.cfg?.folders || [];
  const img = cvImg(v.image);
  const rec = v.files.find(f => f.recommended), others = v.files.filter(f => f !== rec);
  const fdesc = f => `${f.bytes ? fmtBytes(f.bytes) : ''}${[f.format, f.fp, f.size].filter(Boolean).length ? ' · ' + [f.format, f.fp, f.size].filter(Boolean).join(' ') : ''}${f.primary ? ' · 主文件' : ''}`;
  const getBtn = (f, primary) => `<button class="btn ${primary ? 'primary' : ''}" data-cvget="${f.id}" ${f.danger ? 'disabled' : ''} title="${cv.cfg?.modelsDir ? '下载并装进本机 ComfyUI' : '先在「模型」页选好 ComfyUI 的位置'}">${primary ? `下载安装${f.bytes ? ' · ' + fmtBytes(f.bytes) : ''}` : '下载'}</button>`;
  const otherRow = f => `<div class="cv-file"><div class="cv-file-main"><b>${esc(f.name)}</b> <span class="muted small">${esc(fdesc(f))}</span>${cvFitChip(f)}${f.id === v.fitBest && rec && f !== rec ? ' <span class="small">最适合本机</span>' : ''}
      ${f.pickle ? '<span class="state-chip" data-state="bad" title="旧的 pickle 格式（.ckpt/.pt）：打开时可能执行里面的代码。有 safetensors 版本就选那个">旧格式</span>' : ''}${f.danger ? '<span class="state-chip" data-state="bad">扫描有危险</span>' : ''}</div>
    <div class="cv-file-acts">${f.pickle ? `<label class="small"><input type="checkbox" data-cvpickle="${f.id}"> 允许旧格式</label>` : ''}${getBtn(f, false)}</div></div>`;
  modal.innerHTML = `<div class="dlg cv-dlg"><div class="dlg-head"><b>${esc(m.name)}</b><button class="btn close-x" data-close title="关闭（Esc）">✕ 关闭</button></div>
    <div class="cv-detail">${img ? `<img class="cv-big" src="${esc(img)}" referrerpolicy="no-referrer" alt="">` : ''}
      <div class="cv-info">
        <div class="tags"><span class="tag">${esc(m.typeName)}</span>${v.baseModel ? `<span class="tag">${esc(v.baseModel)}</span>` : ''}<span class="tag" title="许可：以 Civitai 页上的为准">${esc(m.license)}</span>
          <span class="tag">↓ ${cvNum(m.downloads)}</span><span class="tag">♥ ${cvNum(m.likes)}</span>${v.early ? '<span class="tag bad-tag" title="抢先体验：需购买或等待公开后下载">抢先体验</span>' : ''}</div>
        <p class="small muted">${esc(m.creator)} · <a href="${esc(m.link)}" target="_blank" rel="noopener">在 Civitai 打开 ↗</a></p>
        ${m.versions.length > 1 ? `<label class="small">版本（共 ${m.versions.length} 个） <select id="cv-ver">${m.versions.map((x, k) => `<option value="${k}" ${k === vi ? 'selected' : ''} ${x.files.length ? '' : 'disabled'}>${esc(x.name)}${x.baseModel ? ' · ' + esc(x.baseModel) : ''}${x.files.length ? '' : '（没有能下的文件）'}</option>`).join('')}</select></label>` : `<p class="small">版本 ${esc(v.name)}</p>`}
        ${v.trained.length ? `<p class="small"><b>触发词</b> ${v.trained.map(t => `<code class="cv-trig" data-copy="${esc(t)}" title="点一下复制">${esc(t)}</code>`).join(' ')}</p>` : ''}
        ${m.tags.length ? `<p class="small muted">${m.tags.map(esc).join(' · ')}</p>` : ''}
        ${rec ? `<div class="cv-main-act">${getBtn(rec, true)}${cvFitChip(rec)} <span class="muted small" title="${esc(rec.name)}">${m.workflow ? '放进 ComfyUI 的工作流文件夹（可能还要装自定义节点）' : `放进 models/${esc(m.folder)}`}</span></div>`
          : `<p class="warn">${v.files.length ? '仅有旧格式（.ckpt/.pt）的文件，在下面「其他文件」里确认后才能下载。' : '这个版本没有能下的文件。'}</p>`}
        ${v.fitBest && rec && v.fitBest !== rec.id ? '<p class="small muted">本机更适合「其他文件」里标了「最适合本机」的那个。</p>' : ''}</div></div>
    ${others.length || !m.workflow ? `<details class="cv-more"><summary>其他文件和选项</summary>
      ${m.workflow ? '' : `<label class="small cv-folder-row">放进文件夹 <select id="cv-folder" title="一般无需修改。新架构（Flux、Qwen……）的底模如果只有画图部分，要放 diffusion_models">${folders.map(d => `<option ${d === m.folder ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select> <span class="muted">默认已按类型选择，无需修改</span></label>`}
      ${others.map(otherRow).join('')}</details>` : ''}</div>`;
  if (!modal.open) modal.showModal();
  modal.querySelector('#cv-ver')?.addEventListener('change', e => openCvModel(m, +e.target.value));
  modal.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy));
  modal.querySelectorAll('[data-cvget]').forEach(btn => {
    const f = v.files.find(x => String(x.id) === btn.dataset.cvget);
    btn.onclick = async () => {
      const body = { versionId: v.id, fileId: f.id, name: f.name, license: m.license, folder: modal.querySelector('#cv-folder')?.value, allowPickle: !!modal.querySelector(`[data-cvpickle="${f.id}"]`)?.checked };
      btn.disabled = true;
      try { await api('POST', '/api/civitai/install', body); toast('开始下载了，进度在页面上方'); modal.close(); pollCvJobs(); }
      catch (err) { toast(err.message); btn.disabled = false; }
    };
  });
  if (!m._full) {
    m._full = true;
    api('GET', `/api/civitai/models/${m.id}?nsfw=${cv.nsfw ? 1 : 0}`).then(full => {
      if (full.versions.length === m.versions.length || !modal.open) return;
      const same = modal.querySelector('.cv-dlg') && modal.querySelector('.dlg-head b')?.textContent === m.name;
      m.versions = full.versions;
      if (same) openCvModel(m, vi < full.versions.length ? vi : undefined);
    }).catch(() => {});
  }
}

// ---- 下载进度 ----
function paintCvJobs() {
  const el = document.getElementById('cv-jobs');
  if (!el) return;
  const js = cv.jobs.slice().reverse();
  el.innerHTML = js.length ? `<div class="panel"><div class="panel-head"><h2>下载</h2></div>${js.map(j => {
    const pct = j.total ? Math.min(100, Math.round(j.bytes / j.total * 100)) : 0;
    const state = j.state === 'running' ? `<span class="state-chip" data-state="busy">${j.total ? `${pct}% · ${fmtBytes(j.bytes)} / ${fmtBytes(j.total)}` : '连接中…'}</span>`
      : j.state === 'done' ? `<span class="state-chip" data-state="on" title="${esc(j.workflow ? '在 ComfyUI 的工作流列表里打开（zip 要先解压）' : `已放进 models/${j.folder}${j.registered ? '，也登记到「模型文件」' : ''}`)}">已安装</span>`
      : j.state === 'cancelled' ? '<span class="state-chip">已取消</span>' : `<span class="state-chip" data-state="bad" title="${esc(j.error || '')}">失败</span>`;
    return `<div class="cv-job"><b>${esc(j.name)}</b> ${state}
      ${j.state === 'running' ? `<progress max="100" value="${pct}"></progress> <button class="btn small-btn" data-cvcancel="${esc(j.id)}">取消</button>` : j.state === 'error' ? `<span class="warn small">${esc(j.error)}</span>` : j.state === 'done' ? `<a class="small" href="#/models" title="看「模型文件」里有没有">前往模型页</a>` : ''}</div>`;
  }).join('')}</div>` : '';
  el.querySelectorAll('[data-cvcancel]').forEach(b => b.onclick = async () => { try { await api('POST', `/api/civitai/jobs/${encodeURIComponent(b.dataset.cvcancel)}/cancel`); pollCvJobs(); } catch (e) { toast(e.message); } });
}
async function pollCvJobs() {
  clearTimeout(cv.timer);
  if (location.hash.split('/')[1] !== 'civitai') return;
  try { cv.jobs = await api('GET', '/api/civitai/jobs'); } catch { return; }
  paintCvJobs();
  // 刚下完的：重读 ArtLoom、清掉前端记着的「模型文件」扫描，回「模型」页就能看到，不用刷新页面
  const fresh = cv.jobs.filter(j => j.state === 'done' && !cv.refreshed.has(j.id));
  if (fresh.length) {
    fresh.forEach(j => cv.refreshed.add(j.id));
    try { await load(); } catch { /* 下次回窗口会再读 */ }
    mfScan = null;
  }
  const running = cv.jobs.filter(j => j.state === 'running').length;
  if (running) cv.timer = setTimeout(pollCvJobs, 1000);
}
