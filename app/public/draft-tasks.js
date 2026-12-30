// ArtLoom 前端 ·「作品」页的导入和「待在网站完成」的任务：建任务、复制提示词并打开网站、导入成品（选文件、拖入、粘贴），按类型和平台筛选。
// 有的平台只能在它的网站上做：ArtLoom 只记提示词、收成品，不操作网站。后台见 app/draft-tasks.mjs、routes.mjs 的 /api/drafts/import、info、tasks。
// 普通脚本（不是模块），和别的前端文件共用全局（draftUi 这些在 drafts.js）；加载顺序见 index.html。
'use strict';

const IMPORT_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,.mov,.glb,.vrm,.fbx,.obj,.stl';
const fileKind = f => /\.(glb|vrm|fbx|obj|stl)$/i.test(f.name) ? '3d' : /^video\//.test(f.type) || /\.(mp4|webm|mov)$/i.test(f.name) ? 'video' : 'image';
const importable = f => /^(image|video)\//.test(f.type) || /\.(png|jpe?g|webp|gif|mp4|webm|mov|glb|vrm|fbx|obj|stl)$/i.test(f.name);
const PLACE_KEY = 'artloom.place'; // 上次选的平台
const draftImport = { busy: false };
const kindWord = k => ({ video: '视频', '3d': '3D 模型' })[k] || '图片';
// 几张图、几个视频、几个 3D 模型
const draftNum = items => {
  const v = items.filter(it => it.type === 'video').length, d = items.filter(it => it.type === '3d').length, n = items.length - v - d;
  return [n || !items.length ? `${n} 张` : '', v ? `${v} 个视频` : '', d ? `${d} 个 3D 模型` : ''].filter(Boolean).join(' · ');
};
// 在哪做的：导入时写的平台；出图命令出的看模型
function draftPlace(it) {
  if (it.site) return it.site.name;
  if (it.jimengModel || it.model === 'jimeng') return byId(LIB.tools || [], 'jimeng')?.name || '即梦';
  if (API_MODEL_REF.test(it.model)) return modelLabel(it.model, 'long').split(' · ')[0];
  return it.model ? '本机' : '未注明';
}

// ---------- 筛选 ----------
// 有两种以上才有「类型」，有两个以上平台才有「平台」
function draftFilterHtml() {
  const all = (draftUi.data?.groups || []).flatMap(g => g.items), places = [...new Set(all.map(draftPlace))].sort((a, b) => a.localeCompare(b));
  const kinds = ['image', 'video', '3d'].map(k => [k, all.filter(it => it.type === k).length]).filter(([, n]) => n);
  // 选着的那种已经没有了（刚删掉最后一个）：回到全部
  if (draftUi.type && !all.some(it => it.type === draftUi.type)) draftUi.type = '';
  if (draftUi.place && !places.includes(draftUi.place)) draftUi.place = '';
  const chip = (v, t, n) => `<button type="button" class="chip ${draftUi.type === v ? 'on' : ''}" data-drafttype="${v}" aria-pressed="${draftUi.type === v}">${t} <span class="n">${n}</span></button>`;
  const type = kinds.length > 1 ? chip('', '全部', all.length) + kinds.map(([k, n]) => chip(k, kindWord(k), n)).join('') : '';
  const place = places.length > 1 ? `<label class="small muted">平台 <select data-draftplace><option value="">全部</option>${places.map(p => `<option ${draftUi.place === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></label>` : '';
  return type || place ? `<div class="frow draft-filter">${type}${place}</div>` : '';
}
const draftMatch = it => (!draftUi.type || it.type === draftUi.type) && (!draftUi.place || draftPlace(it) === draftUi.place);

// ---------- 任务 ----------
const refWord = (t, i) => t.views ? VIEWS_3D[t.views[i]] : `参考图${i + 1}`;
// 「下载」文件夹里可能是成品的新文件（app/downloads.mjs）：打开过网站的任务才有
const foundHtml = id => (draftUi.found?.[id] || []).map(f => `<div class="frow small task-found"><span>下载文件夹中有新文件：<b>${esc(f.name)}</b> <span class="muted">${sizeText(f.size)}</span></span><button type="button" class="btn small-btn" data-foundimport="${esc(id)}" data-name="${esc(f.name)}">导入</button></div>`).join('');
let foundTimer = 0;
async function watchDownloads() {
  clearTimeout(foundTimer);
  if (DEMO || !view.querySelector('[data-taskfound]')) return;
  if (!document.hidden && !draftImport.busy) try { draftUi.found = (await api('GET', '/api/drafts/downloads')).found; } catch { /* 下次再看 */ }
  view.querySelectorAll('[data-taskfound]').forEach(el => {
    const html = foundHtml(el.dataset.taskfound);
    if (el._html === html) return;
    el.innerHTML = el._html = html;
    el.querySelectorAll('[data-foundimport]').forEach(b => b.onclick = () => importFound(b.dataset.foundimport, b.dataset.name));
  });
  clearTimeout(foundTimer);
  foundTimer = setTimeout(watchDownloads, 4000);
}
async function importFound(task, name) {
  if (draftImport.busy) return toast('正在导入，请稍候');
  draftImport.busy = true;
  try {
    const r = await api('POST', '/api/drafts/downloads', { task, name });
    draftUi.found = {}; draftUi.type = draftUi.place = '';
    await reloadDrafts(r.duplicate ? '已在作品中，未重复保存' : '已导入，保存在「作品」页');
  } catch (e) { toast(e.message); } finally { draftImport.busy = false; }
}
// 任务的图片存到电脑，好上传到网站。文件名写明是哪一面
async function saveTaskRefs(id) {
  const t = taskOf(id);
  for (const [i, r] of t.refs.entries()) {
    if (!r.rel) continue;
    const a = Object.assign(document.createElement('a'), { href: dataUrl(r.rel), download: `参考图${i + 1}${t.views ? '-' + refWord(t, i) : ''}.${r.rel.split('.').pop()}` });
    document.body.append(a); a.click(); a.remove();
    await new Promise(ok => setTimeout(ok, 300)); // 连着点太快，浏览器只下最后一个
  }
}
function taskRow(t) {
  const open = t.status === 'open', who = (t.characters || []).map(id => byId(LIB.characters, id)?.name || id).join('、');
  const canOpen = t.site.id.startsWith('page:') || !!byId(LIB.tools || [], t.site.id)?.site;
  const facts = [kindWord(t.kind), t.ratio, who, t.from && t.from !== 'ArtLoom' ? `来自 ${t.from}` : '', draftTime(t.createdAt)].filter(Boolean);
  const refs = t.refs.map((r, i) => r.rel ? `<img src="${thumbUrl(r.rel)}" data-zoom="${dataUrl(r.rel)}" data-caption="图${i + 1} · ${esc(r.name)}" title="${esc(refWord(t, i))} · ${esc(r.name)}" alt="">` : `<span class="muted small" title="${esc(r.path)}">图${i + 1} · ${esc(r.name)}</span>`).join('');
  const pics = t.refs.some(r => r.rel), solid = t.kind === '3d', go = canOpen ? (t.prompt ? '复制提示词并打开网站' : '打开网站') : t.prompt ? '复制提示词' : '';
  const save = `<button type="button" ${solid ? 'class="btn"' : ''} data-taskrefs="${esc(t.id)}" title="下载到电脑，再上传到网站">下载图片</button>`;
  const acts = open
    ? `${solid && pics ? save : ''}${go ? `<button type="button" class="btn" data-taskgo="${esc(t.id)}">${go}</button>` : ''}<button type="button" class="btn" data-taskimport="${esc(t.id)}" title="选择在网站上完成的文件，也可以拖到这一行">导入成品…</button>${cardMenuBtn()}
      ${menuActs(`${pics && !solid ? save : ''}${canOpen && t.prompt ? `<button type="button" data-taskcopy="${esc(t.id)}">仅复制提示词</button>` : ''}<button type="button" data-taskset="${esc(t.id)}" data-status="done" title="不再导入成品，直接结束">标为已完成</button><button type="button" data-danger data-taskset="${esc(t.id)}" data-status="cancelled">取消任务</button>`)}`
    : t.status === 'done' ? `<button type="button" class="btn" data-taskimport="${esc(t.id)}">继续导入…</button>` : `<button type="button" class="btn" data-taskset="${esc(t.id)}" data-status="open">恢复</button>`;
  return `<div class="task-row" data-task="${esc(t.id)}"><div class="task-main"><div><b>${esc(t.site.name)}</b> <span class="muted small">${facts.map(esc).join(' · ')}</span>${open ? '' : ` <span class="state-chip" data-state="${t.status === 'done' ? 'on' : ''}">${t.status === 'done' ? `已完成${t.outputs.length ? ` · ${t.outputs.length} 个成品` : ''}` : '已取消'}</span>`}</div>
      <div class="task-prompt small" title="${esc(t.prompt)}">${esc(t.prompt || `按 ${t.refs.length} 张图片生成`)}</div>${refs ? `<div class="task-refs">${refs}</div>` : ''}${open && t.openedAt ? `<div data-taskfound="${esc(t.id)}">${foundHtml(t.id)}</div>` : ''}</div>
    <div class="acts">${acts}</div></div>`;
}
function draftTasksHtml() {
  const all = draftUi.data?.tasks || [], open = all.filter(t => t.status === 'open'), closed = all.filter(t => t.status !== 'open');
  if (!all.length) return '';
  return `<section class="draft-tasks">${open.length ? `<h2>待在网站完成 <span class="muted small">${open.length}</span></h2>${open.map(taskRow).join('')}` : ''}
    ${closed.length ? `<details class="draft-done"><summary class="small">最近结束的任务（${closed.length}）</summary>${closed.map(taskRow).join('')}</details>` : ''}</section>`;
}
const taskOf = id => (draftUi.data?.tasks || []).find(t => t.id === id);

// 平台：在线工具、「网页」标签里加的网页，都没有就自己写名字
async function placeOptions() {
  let pages = [];
  try { pages = (await api('GET', '/api/web-pages')).pages || []; } catch { /* 只列在线工具 */ }
  return [...(LIB.tools || []).filter(t => t.kind === 'online').map(t => [t.id, t.name, t.kinds || ['image', 'video']]), ...pages.map(p => ['page:' + p.id, p.name])];
}
async function placeField(cur, { optional = false } = {}) {
  const opts = await placeOptions();
  const val = cur ? (opts.find(([v, n]) => v === cur.id || n === cur.name)?.[0] ?? '*') : null;
  const last = val ?? (optional ? '' : (() => { try { return localStorage.getItem(PLACE_KEY); } catch { return ''; } })());
  const sel = opts.some(([v]) => v === last) ? last : val === '*' ? '*' : optional ? '' : opts[0]?.[0] || '*';
  const o = (v, n) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(n)}</option>`;
  return {
    html: `<label>平台 <select name="place">${optional ? o('', '不注明') : ''}${opts.map(([v, n]) => o(v, n)).join('')}${o('*', '其他…')}</select></label>
      <label data-other ${sel === '*' ? '' : 'hidden'}>平台名称 <input name="other" maxlength="60" value="${val === '*' ? esc(cur.name) : ''}"></label>`,
    setup: form => {
      const sync = () => { const other = form.place.value === '*'; form.querySelector('[data-other]').hidden = !other; form.other.required = other; };
      form.place.onchange = sync; sync();
    },
    value: fd => {
      const v = fd.get('place');
      if (v && v !== '*') try { localStorage.setItem(PLACE_KEY, v); } catch { /* 不记 */ }
      return v === '*' ? fd.get('other').trim() : v;
    },
  };
}
async function newTask() {
  const place = await placeField(null);
  const fd = await askForm('新建网站任务', `<p class="muted small">用于只能在网站上完成的图片、视频或 3D 模型。ArtLoom 保存提示词，完成后将成品导入作品。</p>
    ${place.html}
    <label>类型 <select name="kind"><option value="image">图片</option><option value="video">视频</option><option value="3d">3D 模型</option></select></label>
    <label>提示词 <textarea name="prompt" rows="5" required></textarea></label>
    <label>比例 <input name="ratio" maxlength="20" placeholder="可不填，例如 16:9"></label>
    ${(LIB.characters || []).length ? `<label>角色 <select name="who"><option value="">不指定</option>${LIB.characters.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></label>` : ''}`, place.setup, '新建');
  if (!fd) return;
  try {
    await api('POST', '/api/drafts/tasks', { site: place.value(fd), kind: fd.get('kind'), prompt: fd.get('prompt'), ratio: fd.get('ratio'), characters: fd.get('who') ? [fd.get('who')] : [] });
    await reloadDrafts('已新建任务');
  } catch (e) { toast(e.message); }
}
async function taskGo(id) {
  const t = taskOf(id);
  if (t.prompt) await copyText(t.prompt);
  if (!t.site.id) return;
  try { await api('POST', `/api/drafts/tasks/${encodeURIComponent(id)}`, { opened: true }); await reloadDrafts(); } catch { /* 记不上只是不提示下载的文件 */ }
  if (!t.site.id.startsWith('page:')) return byId(LIB.tools || [], t.site.id)?.site ? openSite(t.site.id) : undefined; // topbar.js
  try { const r = await api('POST', '/api/open-site', { page: t.site.id.slice(5) }); if (!r.ok) window.open(r.site, '_blank', 'noopener'); } catch (e) { toast(e.message); }
}
async function setTask(id, status, undo = true) {
  try {
    await api('POST', `/api/drafts/tasks/${encodeURIComponent(id)}`, { status });
    await reloadDrafts();
    if (status === 'open' || !undo) toast('已恢复任务');
    else toastAct(status === 'done' ? '任务已完成' : '已取消任务', '撤销', () => setTask(id, 'open', false));
  } catch (e) { toast(e.message); }
}

// ---------- 导入 ----------
function pickImport(fn) {
  const i = document.createElement('input');
  i.type = 'file'; i.multiple = true; i.accept = IMPORT_ACCEPT;
  i.onchange = () => { if (i.files.length) fn([...i.files]); };
  i.click();
}
// 一个一个传；文件本身当请求体，视频不用先读进内存
async function uploadDrafts(files, task) {
  const out = { files: [], fresh: [], dup: 0, errors: [] };
  const say = i => { const s = view.querySelector('[data-importing]'); if (s) s.textContent = `正在导入 ${i + 1} / ${files.length}…`; };
  for (const [i, f] of files.entries()) {
    say(i);
    try {
      const r = await fetch(`/api/drafts/import?name=${encodeURIComponent(f.name || '')}${task ? '&task=' + encodeURIComponent(task) : ''}`, { method: 'POST', body: f });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || '导入失败');
      out.files.push(j.file);
      if (j.duplicate) out.dup++; else out.fresh.push(j.file);
    } catch (e) { out.errors.push(e instanceof TypeError ? `「${f.name}」导入失败：无法连接后台` : e.message); }
  }
  return out;
}
async function importDrafts(list, task = '') {
  const files = list.filter(importable);
  if (!files.length) return toast('只支持 PNG、JPG、WebP、GIF 图片，MP4、WebM、MOV 视频，以及 GLB、VRM、FBX、OBJ、STL 模型');
  if (draftImport.busy) return toast('正在导入，请稍候');
  let info = null;
  draftImport.busy = true; // 表单开着时也占住：不会叠出第二张
  try {
    if (!task) {
      const place = await placeField(null, { optional: true });
      // 类型对得上的网站任务：只有一个就先选上它，平台、提示词照任务的
      const kinds = new Set(files.map(fileKind)), mine = (draftUi.data?.tasks || []).filter(t => t.status === 'open' && kinds.size === 1 && kinds.has(t.kind));
      const pickTask = mine.length ? `<label>网站任务 <select name="task"><option value="">不属于任务</option>${mine.map(t => `<option value="${esc(t.id)}" ${mine.length === 1 ? 'selected' : ''}>${esc(`${t.site.name} · ${(t.prompt || `按 ${t.refs.length} 张图片生成`).slice(0, 30)}`)}</option>`).join('')}</select></label>` : '';
      const fd = await askForm(`导入 ${files.length} 个文件`, `<p class="muted small">${esc(files.slice(0, 3).map(f => f.name).join('、'))}${files.length > 3 ? ' 等' : ''}</p>${pickTask}<div data-ownline>${place.html}<label>提示词 <textarea name="prompt" rows="4" placeholder="可不填"></textarea></label></div>`, form => {
        place.setup(form);
        if (!form.task) return;
        const sync = () => { form.querySelector('[data-ownline]').hidden = !!form.task.value; form.other.disabled = !!form.task.value; };
        form.task.onchange = sync; sync();
      }, '导入');
      if (!fd) return;
      task = fd.get('task') || '';
      if (!task) info = { site: place.value(fd), prompt: fd.get('prompt').trim() };
    }
    const r = await uploadDrafts(files, task);
    if (info && (info.site || info.prompt) && r.fresh.length) try { await api('POST', '/api/drafts/info', { files: r.fresh, ...info }); } catch (e) { r.errors.push('已导入，但平台和提示词未保存：' + e.message); }
    draftUi.type = draftUi.place = ''; // 筛着别的时，刚导入的也要看得到
    await reloadDrafts([r.fresh.length ? `已导入 ${r.fresh.length} 个文件` : '', r.dup ? `${r.dup} 个已在作品中，未重复保存` : ''].filter(Boolean).join('；'));
    if (r.errors.length) await askConfirm(`${r.errors.length} 个问题`, r.errors.join('\n'), { ok: '知道了', cancel: '关闭' });
  } finally {
    draftImport.busy = false;
    const s = view.querySelector('[data-importing]'); if (s) s.textContent = '';
  }
}
// 导入的草稿：改平台、提示词
async function editImport(file) {
  const { it } = draftItemOf(file);
  if (!it) return;
  const place = await placeField(it.site, { optional: true });
  const fd = await askForm('修改导入信息', `${place.html}<label>提示词 <textarea name="prompt" rows="5">${esc(it.prompt)}</textarea></label>`, place.setup);
  if (!fd) return;
  try { await api('POST', '/api/drafts/info', { files: [file], site: place.value(fd), prompt: fd.get('prompt') }); await reloadDrafts('已修改'); } catch (e) { toast(e.message); }
}

// 拖文件：拖到某个任务那一行算它的成品，拖到页面别处就是普通导入
function bindDraftImport() {
  const on = (sel, fn) => view.querySelectorAll(sel).forEach(b => b.onclick = () => fn(b));
  on('[data-draftimport]', () => pickImport(fs => importDrafts(fs)));
  on('[data-tasknew]', newTask);
  on('[data-taskrefs]', b => saveTaskRefs(b.dataset.taskrefs));
  watchDownloads();
  on('[data-taskgo]', b => taskGo(b.dataset.taskgo));
  on('[data-taskcopy]', b => copyText(taskOf(b.dataset.taskcopy).prompt));
  on('[data-taskimport]', b => pickImport(fs => importDrafts(fs, b.dataset.taskimport)));
  on('[data-taskset]', b => setTask(b.dataset.taskset, b.dataset.status));
  on('[data-drafttype]', b => { draftUi.type = b.dataset.drafttype; draftUi.picked.clear(); paintDrafts(); });
  const place = view.querySelector('[data-draftplace]');
  if (place) place.onchange = () => { draftUi.place = place.selectedIndex ? place.value : ''; draftUi.picked.clear(); paintDrafts(); };
  const drop = (el, task) => {
    let depth = 0;
    const files = e => e.dataTransfer?.types.includes('Files');
    el.addEventListener('dragenter', e => { if (files(e)) { e.preventDefault(); depth++; el.classList.add('over'); } });
    el.addEventListener('dragover', e => { if (files(e)) e.preventDefault(); });
    el.addEventListener('dragleave', e => { if (files(e) && --depth <= 0) { depth = 0; el.classList.remove('over'); } });
    el.addEventListener('drop', e => { if (!files(e)) return; e.preventDefault(); e.stopPropagation(); depth = 0; view.querySelectorAll('.over').forEach(x => x.classList.remove('over')); importDrafts([...e.dataTransfer.files], task); });
  };
  const page = view.querySelector('.draft-page');
  if (page) drop(page, '');
  view.querySelectorAll('.task-row').forEach(r => drop(r, r.dataset.task));
  document.onpaste = e => {
    if (document.querySelector('dialog[open]') || e.target.closest?.('input,textarea,[contenteditable]')) return;
    const fs = [...e.clipboardData.files].filter(importable);
    if (fs.length) { e.preventDefault(); importDrafts(fs); }
  };
}
