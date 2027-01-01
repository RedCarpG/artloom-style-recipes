// ArtLoom 前端 · 「网页」标签：ComfyUI 页上面一排小标签（ComfyUI、自己加的 Civitai、即梦……），从顶栏「模型与服务」进（#/comfy、#/web/<id>）
// 普通脚本（不是模块），和别的前端文件共用全局；排在 comfy-tab.js 后面、topbar.js 前面（顶栏问到 ComfyUI 状态会重画这一排）。
// 每个网页一个 .web-body，都放在 #comfy-pane 里：切标签、切到别的页都只是藏起来，回来时还是原来那页（不重新加载、登录和翻到哪都在）。
// 只开用户自己加的网址（列表在后台 app/web-pages.mjs，页面只传 id）。嵌进来的网页放进 iframe 沙箱：和 ArtLoom 不同源，碰不到它的接口；
// 不给 allow-top-navigation，网页里的防嵌脚本跳不走 ArtLoom。网站明说不让嵌的（X-Frame-Options、CSP frame-ancestors）标成 ↗，点了在 Edge 应用窗口开。
// 每个网页能在「嵌进来 / 开窗口」之间切。要登录的（Civitai 这类）默认开窗口：登录页不让嵌，第三方 Cookie 也会被挡，嵌着永远登录不上；
// Edge 应用窗口用平常的 Edge 资料，本来就登录着。嵌着的网页上面一行给「在窗口里打开」。
'use strict';

let webPages = null; // GET /api/web-pages 的 pages；还没读是 null
let webTabCur = 'comfy';
const WEB_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-storage-access-by-user-activation';
const webPane = () => document.getElementById('comfy-pane');
const webPage = id => (webPages || []).find(p => p.id === id);
const WEB_MODE_NAME = { auto: '自动', frame: '嵌进来', window: '开窗口' };
// 为什么开窗口（后台 openWhy）→ 小标
const WEB_WHY = { blocked: '不让嵌进来', login: '要登录', user: '开窗口' };

async function loadWebPages() {
  try { webPages = (await api('GET', '/api/web-pages')).pages || []; } catch { webPages ||= []; }
  paintWebTabs();
  if (document.body.classList.contains('comfy-on')) showWebTab(webTabCur);
  if (typeof toolsMenu !== 'undefined' && toolsMenu.matches(':popover-open')) fillToolsMenu();
  if (typeof paintModelsSection === 'function' && typeof svcInfo !== 'undefined') paintModelsSection();
}
// #/web/<id>
function pageWeb(id) {
  setNav('comfy');
  document.body.classList.add('comfy-on');
  view.innerHTML = '';
  showWebTab(id);
}
// 露出一个标签（'comfy' 或网页 id），别的藏起来
function showWebTab(id) {
  webTabCur = id;
  paintWebTabs();
  const pane = webPane();
  if (!pane) return;
  for (const b of pane.querySelectorAll('.web-body')) b.hidden = b.dataset.tab !== id;
  if (id === 'comfy') return;
  if (!webPages) return void loadWebPages();
  let box = pane.querySelector(`.web-body[data-tab="${CSS.escape(id)}"]`);
  if (!box) { box = document.createElement('div'); box.className = 'web-body'; box.dataset.tab = id; pane.append(box); }
  const p = webPage(id);
  if (!p) { box.replaceChildren(); box.insertAdjacentHTML('beforeend', '<div class="panel comfy-tab-off"><div class="panel-head"><h2>找不到这个网页</h2><span class="set-acts"><button class="btn" type="button" data-webmanage>添加网页</button></span></div><p class="muted small">可能已经删了。</p></div>'); return; }
  if (p.openAs === 'window') {
    box.querySelector('iframe')?.remove();
    const why = p.openWhy || 'user';
    const tip = why === 'user' ? '设成了在窗口里打开' : p.check?.why || '';
    box.innerHTML = `<div class="panel comfy-tab-off"><div class="panel-head"><h2>${esc(p.name)} <span class="state-chip" title="${esc(tip)}">${WEB_WHY[why]}</span></h2>
      <span class="set-acts"><button class="btn" type="button" data-webmode="${esc(p.id)}" data-mode="frame" title="${why === 'blocked' ? '还是嵌进来试试（网站不让的话会是一片空白）' : why === 'login' ? '嵌入显示（无法登录，仅可查看公开内容）' : '以后点这个标签嵌在 ArtLoom 里看'}">嵌进来看</button><button class="btn primary" type="button" data-webopen="${esc(p.id)}" title="在 ArtLoom 旁边开一个 Edge 窗口（登录和平常的 Edge 共用）">在窗口里打开</button></span></div></div>`;
    return;
  }
  const f = box.querySelector('iframe');
  if (f && f.dataset.url === p.url) return;
  box.innerHTML = `<div class="web-bar"><span class="muted small" title="嵌着的网页登录不上（登录页不让嵌、第三方 Cookie 被挡）。Edge 窗口用平常的 Edge 资料，本来就登录着">要登录的话在窗口里打开</span>
      <span class="set-acts"><button class="btn" type="button" data-webmode="${esc(p.id)}" data-mode="window" title="以后点「${esc(p.name)}」直接开窗口，不再嵌进来">以后都开窗口</button><button class="btn" type="button" data-webopen="${esc(p.id)}" title="在 ArtLoom 旁边开一个 Edge 窗口（登录和平常的 Edge 共用）">在窗口里打开</button></span></div>
    <iframe class="comfy-frame web-frame" src="${esc(p.url)}" data-url="${esc(p.url)}" title="${esc(p.name)}" sandbox="${WEB_SANDBOX}" referrerpolicy="no-referrer" allow="clipboard-write; fullscreen"></iframe>`;
}

// 看着 ComfyUI 时右上角的「释放显存」「关闭 ComfyUI」：开着才有，正在出图时不能点（顶栏「模型与服务」菜单里也有这两个）
function comfyActsHtml(c) {
  if (!c?.status || c.starting) return '';
  const busy = c.busy || c.queue;
  const btn = (act, label, tip) => `<button type="button" class="btn" data-comfyact="${act}" ${busy ? 'disabled' : ''} title="${busy ? '正在出图，完成后才能操作' : tip}">${label}</button>`;
  return btn('free', '释放显存', '程序保持运行，下次首张稍慢') + btn('stop', '关闭 ComfyUI', '关掉本机 ComfyUI，下次出图时自动启动。请先保存未保存的工作流');
}
// 上面一排标签：ComfyUI（这台电脑选了本地模型才有）、自己加的网页（开窗口的带 ↗，点了直接开窗口），右边「加网页」；
// 嵌着的网页「在窗口里打开」在网页上面那一行（showWebTab）
function paintWebTabs() {
  const bar = document.getElementById('web-tabs');
  if (!bar) return;
  const c = typeof comfyDotLast !== 'undefined' ? comfyDotLast : null;
  const st = c?.local && typeof comfyState === 'function' ? comfyState(c) : null;
  const comfy = st || webTabCur === 'comfy' || !(webPages || []).length
    ? `<a class="tool-chip${webTabCur === 'comfy' ? ' on' : ''}" href="#/comfy" ${st ? `data-state="${st}"` : ''} ${webTabCur === 'comfy' ? 'aria-current="page"' : ''} title="本机 ComfyUI">${st ? '<i aria-hidden="true"></i>' : ''}ComfyUI</a>` : '';
  const tabs = (webPages || []).map(p => p.openAs === 'window'
    ? `<button type="button" class="tool-chip" data-webopen="${esc(p.id)}" title="点击后在 Edge 窗口打开。${esc(p.openWhy === 'user' || !p.openWhy ? '设成了开窗口' : p.check?.why || '')}（「添加网页」里能改为嵌入显示）">${esc(p.name)} <span class="web-out" aria-label="开窗口">↗</span></button>`
    : `<a class="tool-chip${webTabCur === p.id ? ' on' : ''}" href="#/web/${encodeURIComponent(p.id)}" ${webTabCur === p.id ? 'aria-current="page"' : ''} title="${esc(p.url)}">${esc(p.name)}</a>`).join('');
  const html = `<span class="web-tab-list">${comfy}${tabs}</span><span class="web-tabs-acts">${webTabCur === 'comfy' ? comfyActsHtml(comfyTabLast) : ''}<button type="button" class="btn" data-webmanage title="添加、删除网页，切换嵌入或窗口打开">添加网页</button></span>`;
  if (html !== paintWebTabs.last) bar.innerHTML = paintWebTabs.last = html;
}

// 嵌不进来的：在 ArtLoom 旁边开一个 Edge 应用窗口（和「打开即梦」同一个接口）；没有 Edge / Chrome 就开新标签页
async function openWebPage(id) {
  const p = webPage(id);
  if (!p) return;
  toast(`正在打开${p.name}，请稍候…`);
  try {
    const r = await api('POST', '/api/open-site', { page: id });
    if (!r.ok) window.open(p.url, '_blank', 'noopener');
  } catch (e) { toast(e.message); }
}
async function setWebMode(id, mode) {
  try { const p = await api('POST', '/api/web-pages/' + encodeURIComponent(id), { mode }); webPages = webPages.map(x => x.id === id ? p : x); }
  catch (e) { return toast(e.message); }
  if (webPage(id)?.openAs === 'window') webPane()?.querySelector(`.web-body[data-tab="${CSS.escape(id)}"] iframe`)?.remove(); // 不嵌了：藏着的网页也拿掉
  paintWebTabs();
  if (webTabCur === id && document.body.classList.contains('comfy-on')) showWebTab(id);
}

// 「加网页」对话框：一行一个网页（名字 · 能不能嵌 · 怎么开 · 删），下面加新的
function webManageHtml() {
  const chip = p => p.check?.frame === false ? `<span class="state-chip" title="${esc(p.check.why)}">不让嵌</span>`
    : p.check?.login === false || (p.openWhy === 'login') ? `<span class="state-chip" title="${esc(p.check?.login === false ? p.check.why : '这个网站嵌着登录不上')}">要登录</span>`
    : p.check?.frame ? `<span class="state-chip" data-state="on" title="${esc(p.check.why)}">能嵌</span>`
    : `<span class="state-chip" data-state="busy" title="${esc(p.check?.why || '未检查')}">不确定</span>`;
  const rows = (webPages || []).map(p => `<div class="set-row web-row">
      <b>${esc(p.name)}</b><span class="muted small web-host" title="${esc(p.url)}">${esc(p.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</span>${chip(p)}
      <button type="button" class="icon-link" data-webcheck="${esc(p.id)}" title="重新检查能不能嵌" aria-label="重新检查">↻</button>
      <span class="web-row-acts"><select data-webmodesel="${esc(p.id)}" aria-label="${esc(p.name)}怎么打开" title="自动：不支持嵌入或需登录的网站在窗口中打开，其余嵌入显示">${Object.entries(WEB_MODE_NAME).map(([k, n]) => `<option value="${k}" ${p.mode === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <button type="button" class="btn" data-webdel="${esc(p.id)}" title="从列表里删除（网站上的东西不受影响）">删</button></span></div>`).join('');
  return `<div class="dlg form web-dlg"><div class="dlg-head"><b>网页</b><button type="button" class="btn" data-close>关闭</button></div>
    ${rows || '<p class="muted small">暂无。加上常用的网站（Civitai、即梦……），在 ArtLoom 中切换查看。</p>'}
    <form class="set-row web-add" id="web-add"><input name="url" required placeholder="网址，例如 civitai.com" aria-label="网址">
      <input name="name" placeholder="名字（可不填）" aria-label="名字"><button class="btn primary">加上</button></form>
    <p class="muted small" title="嵌进来的网页在沙箱里，碰不到 ArtLoom 的接口；嵌着登录不上，要登录的网站开窗口（用平常 Edge 的登录）">只开你加的网址；不让嵌、要登录的在窗口里打开。</p></div>`;
}
async function webManageDialog() {
  if (!webPages) await loadWebPages();
  modal.innerHTML = webManageHtml();
  if (!modal.open) modal.showModal();
  modal.querySelector('#web-add input')?.focus();
}
modal.addEventListener('submit', async e => {
  if (e.target.id !== 'web-add') return;
  e.preventDefault();
  const f = new FormData(e.target), btn = e.target.querySelector('button');
  btn.disabled = true; btn.textContent = '正在查…';
  try {
    const p = await api('POST', '/api/web-pages', { url: f.get('url'), name: f.get('name') });
    webPages = [...(webPages || []), p];
    loadServices(); // 菜单、「模型」页跟着列出来（topbar.js）
    toast(p.openAs === 'window' ? `已添加：${p.name}${p.openWhy === 'login' ? '要登录' : '不让嵌进来'}，点它会开窗口` : `已添加：${p.name}`);
    paintWebTabs();
    modal.innerHTML = webManageHtml();
  } catch (err) { toast(err.message); btn.disabled = false; btn.textContent = '加上'; }
});
modal.addEventListener('change', e => {
  const s = e.target.closest('[data-webmodesel]');
  if (s) setWebMode(s.dataset.webmodesel, s.value).then(() => { if (modal.querySelector('.web-dlg')) modal.innerHTML = webManageHtml(); });
});
document.addEventListener('click', async e => {
  const t = e.target;
  const inMenu = t.closest('#draw-tools-menu');
  if (inMenu && t.closest('[data-webopen]')) closeToolsMenu();
  if (t.closest('[data-webmanage]')) return webManageDialog();
  const act = t.closest('[data-comfyact]');
  if (act) { act.disabled = true; await comfyAct(act.dataset.comfyact); paintWebTabs.last = ''; return paintWebTabs(); }
  const o = t.closest('[data-webopen]');
  if (o) return openWebPage(o.dataset.webopen);
  const m = t.closest('[data-webmode]');
  if (m) return setWebMode(m.dataset.webmode, m.dataset.mode);
  const ck = t.closest('[data-webcheck]');
  if (ck) {
    ck.classList.add('spin');
    try { const p = await api('POST', `/api/web-pages/${encodeURIComponent(ck.dataset.webcheck)}/check`); webPages = webPages.map(x => x.id === p.id ? p : x); }
    catch (err) { toast(err.message); }
    paintWebTabs();
    if (modal.querySelector('.web-dlg')) modal.innerHTML = webManageHtml();
    return;
  }
  const d = t.closest('[data-webdel]');
  if (d) {
    const p = webPage(d.dataset.webdel);
    if (!p || !await askConfirm(`删除「${p.name}」？`, '只是从 ArtLoom 的列表里拿掉，以后可以再加。', { ok: '删除', danger: true })) return;
    try { await api('DELETE', '/api/web-pages/' + encodeURIComponent(p.id)); } catch (err) { return toast(err.message); }
    webPages = webPages.filter(x => x.id !== p.id);
    loadServices();
    webPane()?.querySelector(`.web-body[data-tab="${CSS.escape(p.id)}"]`)?.remove();
    paintWebTabs();
    if (modal.querySelector('.web-dlg')) modal.innerHTML = webManageHtml();
    if (webTabCur === p.id && document.body.classList.contains('comfy-on')) location.hash = '#/comfy';
  }
});
loadWebPages();
