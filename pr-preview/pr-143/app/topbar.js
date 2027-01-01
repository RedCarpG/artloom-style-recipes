// ArtLoom 前端 · 顶栏：刷新页面、打开和刷新在线工具的网页、拖文件进窗口的提示、重启后台和更新提示、「模型与服务」菜单、在线工具的积分
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 打开在线工具的网页（即梦、Midjourney……）----------
// 这些网站不让嵌进别的页面，所以在 ArtLoom 旁边另开一个没有地址栏的窗口（后台用 Edge 应用窗口开，登录状态和平常的 Edge 共用），
// 出好的图直接拖回 ArtLoom。网址用工具清单的 site。没有 Edge / Chrome 就开新标签页。
// 资料（LIB）还没读完（刚打开页面就点了「模型与服务」）时是空的，菜单里写「读取中…」，读完了再画
const siteTools = () => (LIB?.tools || []).filter(t => t.kind === 'online' && /^https?:\/\//i.test(t.site || ''));
const siteBtn = (t, cls = 'btn') => t?.site ? `<button type="button" class="${cls}" data-opensite="${esc(t.id)}" title="在 ArtLoom 旁边开一个${esc(t.name)}窗口（登录和平常的 Edge 共用），完成的图拖回 ArtLoom">打开${/^[A-Za-z0-9]/.test(t.name) ? ' ' : ''}${esc(t.name)}</button>` : '';
const siteOpening = new Set(); // 正在开的：开窗口要几秒，期间再点不会多开一个
async function openSite(id) {
  const t = (LIB?.tools || []).find(t => t.id === id);
  if (!t?.site) return toast('这个工具未填写网址');
  if (siteOpening.has(id)) return toast(`${t.name}正在打开，请稍候`);
  siteOpening.add(id);
  toast(`正在打开${t.name}网页，请稍候…`);
  try {
    const r = await api('POST', '/api/open-site', { tool: id });
    if (r.ok) { siteOpen.add(id); paintToolsStrip(); toast(`已在旁边打开${t.name}，将完成的作品拖入此处即可保存`); }
    else window.open(t.site, '_blank', 'noopener');
  } catch (e) { toast(e.message); }
  finally { siteOpening.delete(id); }
}
// 「模型与服务」菜单里「刷新」：这个工具从 ArtLoom 开的窗口还开着，就切过去按 F5；已经关了，就照常另开一个
async function refreshSite(id) {
  const t = (LIB?.tools || []).find(t => t.id === id);
  if (!t) return;
  try {
    const r = await api('POST', '/api/open-site', { tool: id, refresh: true });
    if (r.refreshed) return;
    if (r.focused === false) return toast(`${t.name}窗口未能切换到前台，请手动切换并按 F5 刷新`);
    siteOpen.delete(id);
    if (r.ok && r.opened) { siteOpen.add(id); toast(`${t.name}窗口已经关了，在旁边重新打开了一个`); }
    else if (!r.ok) window.open(t.site, '_blank', 'noopener');
  } catch (e) { toast(e.message); }
}
// 哪些在线工具的窗口（从 ArtLoom 开的）还开着：菜单打开时问一次后台（要查 Windows 窗口，一两秒），回来了重画菜单
const siteOpen = new Set();
async function loadSiteOpen() {
  let r;
  try { r = await api('GET', '/api/site-windows'); } catch { return; }
  siteOpen.clear();
  for (const id of r.open || []) siteOpen.add(id);
  if (toolsMenu.matches(':popover-open')) fillToolsMenu();
  paintToolsStrip();
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-opensite],[data-siterefresh]');
  if (!b) return;
  e.preventDefault();
  closeToolsMenu();
  if (b.dataset.siterefresh) refreshSite(b.dataset.siterefresh);
  else openSite(b.dataset.opensite);
});

// ---------- 顶栏「刷新」：ArtLoom 是没有地址栏的应用窗口，没有浏览器的刷新按钮（F5 也行）----------
// 出图任务在后台，刷新不会停；但只在页面上的东西会丢：没保存的输入、「问 AI」正在回的那句（刷新会让它停下）、
// 对话框里正在出的图（设定图、在线模型的局部重绘：照样出完存进草稿，对话框没了）。配方的图由后台记进出图记录，不用问。有这些就先问一句，没有就直接刷新
const RELOAD_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
// 改过的输入框：值和页面画出来时不一样（搜索框、勾选框不算）
const editedInputs = () => [...document.querySelectorAll('textarea, input, select')].filter(el => {
  if (el.disabled || el.readOnly || el.closest('[hidden]')) return false;
  if (el.tagName === 'SELECT') return [...el.options].some(o => o.selected !== o.defaultSelected);
  if (el.tagName === 'INPUT' && !['text', 'number', 'url', 'email', ''].includes(el.getAttribute('type') || '')) return false;
  return el.value.trim() !== el.defaultValue.trim();
});
async function reloadPage() {
  const lose = [];
  if (editedInputs().length) lose.push('页面上未保存的输入将丢失。');
  if (typeof chatUi !== 'undefined' && chatUi.busy) lose.push('「问 AI」正在回复，刷新会中断。');
  let jobs = [];
  try { jobs = (await api('GET', '/api/jobs'))?.jobs || []; } catch { /* 问不到就当没有 */ }
  const n = jobs.filter(x => x.state === 'running' && x.dialog && x.id.startsWith('draw:')).length;
  if (n) lose.push(`还有 ${n} 个设定图或局部重绘任务正在出图：完成后存入「作品」页，需在那里查看。`);
  if (lose.length && !await askConfirm('刷新页面？', lose.join('\n'), { ok: '刷新' })) return;
  location.reload();
}
{ const b = document.getElementById('reload-page'); b.innerHTML = RELOAD_SVG; b.onclick = reloadPage; }

// 拖文件进窗口时才显示各处「拖到这里…」的提示（body.drag-files），平时不占地方。dragenter/dragleave 每过一个元素成对触发，用计数判断拖出了窗口
let dragFilesDepth = 0;
const dragFilesOff = () => { dragFilesDepth = 0; document.body.classList.remove('drag-files'); };
addEventListener('dragenter', e => { if (!e.dataTransfer?.types.includes('Files')) return; dragFilesDepth++; document.body.classList.add('drag-files'); }, true);
addEventListener('dragleave', e => { if (e.dataTransfer?.types.includes('Files') && --dragFilesDepth <= 0) dragFilesOff(); }, true);
addEventListener('drop', dragFilesOff, true);
addEventListener('dragend', dragFilesOff, true);

// ---------- 重启后台、有更新时提示 ----------
// 后台（app/server.mjs 这些）改了要重启才生效。以前要双击 重启 ArtLoom.cmd，现在页面里就能点：
// 后台另开 tools/start.ps1 -Restart 关掉自己、起新的，页面等新后台连上了自动刷新。
// 有没有更新：GET /api/version 比后台启动时和现在磁盘上的代码，每分钟、回到页面时问一次，页面看不见时不问
let pageCode = null; // 页面打开时页面代码（app/public）的版本，之后变了就提示刷新
const verInfo = { restart: false, reload: false };
function restartSection() {
  const hint = verInfo.restart ? '<span class="state-chip" data-state="busy" title="代码有更新，重启后生效">有更新</span>'
    : verInfo.reload ? '<span class="state-chip" title="页面有更新，刷新即可，无需重启">页面有更新</span>' : '';
  return `<section class="set-group"><div class="set-row"><h3>${cineIcon('redo')}重启后台</h3>${hint}
    <button type="button" class="btn" id="restart-app" title="改了代码、拉了更新后点击此处，无需双击 重启 ArtLoom.cmd。重启约需几秒，完成后页面自动刷新">重启</button></div></section>`;
}
async function checkVersion() {
  let v;
  try { v = await api('GET', '/api/version' + (pageCode != null ? '?page=' + pageCode : '')); } catch { return; }
  if (pageCode == null) pageCode = v.now.public;
  Object.assign(verInfo, { restart: !!v.restart, reload: !!v.reload });
  // 本机设置文件读不出来（比如写坏了）：ArtLoom 不会去改它，这里提醒一句，细节在悬停提示里
  const sh = document.getElementById('settings-hint');
  if (sh) { sh.hidden = !v.settingsError; sh.textContent = v.settingsError ? '本机设置无法读取' : ''; sh.title = v.settingsError || ''; }
  const el = document.getElementById('update-hint');
  if (!el) return;
  el.hidden = !v.restart && !v.reload;
  el.innerHTML = v.restart
    ? '<span class="uh-text">有更新，重启后生效</span> <button type="button" class="btn small-btn" title="有更新，重启后生效" data-restart>重启</button>'
    : v.reload ? '<span class="uh-text">页面有更新，刷新即可</span> <button type="button" class="btn small-btn" title="页面有更新，刷新即可" data-reload>刷新</button>' : '';
  el.querySelector('[data-restart]')?.addEventListener('click', restartApp);
  el.querySelector('[data-reload]')?.addEventListener('click', () => location.reload());
}
async function restartApp() {
  let busy = null;
  try { busy = await api('GET', '/api/busy'); } catch { /* 问不到就当没有 */ }
  const n = busy?.running || 0, dl = busy?.download || 0;
  // 说法和 tools/start.ps1 -Restart 的弹窗一样
  const ok = await askConfirm('重启 ArtLoom 后台？', n
    ? `还有 ${n} 个图在出，在线模型的出图在重启后自动接上，本机 ComfyUI 的出图和转换会中断。\n确定重启吗？`
    : dl ? `还有 ${dl} 个 Civitai 文件正在下载，重启会中断，未完成的需重新下载。\n确定重启吗？`
    : '重启约需几秒，完成后页面自动刷新。\n页面上未保存的输入将丢失。', { ok: '重启', danger: n > 0 || dl > 0 });
  if (!ok) return;
  let old;
  try { old = await api('POST', '/api/restart'); } catch (e) { return toast(e.message); }
  if (modal.open) modal.close();
  modal.innerHTML = `<div class="dlg form restarting"><b>正在重启…</b><p class="muted small" id="restart-msg">正在等待后台启动，完成后自动刷新页面。</p></div>`;
  modal.showModal();
  modal.oncancel = e => e.preventDefault(); // 重启时不让按 Esc 关掉
  const t0 = Date.now();
  for (;;) {
    await new Promise(r => setTimeout(r, 500));
    try {
      const r = await fetch('/api/version?quick=1', { cache: 'no-store' });
      const v = await r.json();
      if (r.ok && v.pid && v.pid !== old.pid) return location.reload();
    } catch { /* 旧的关了、新的还没起来 */ }
    if (Date.now() - t0 > 30e3) break;
  }
  modal.oncancel = null;
  modal.innerHTML = `<div class="dlg form restarting"><b>已等待 30 秒，仍未连接到后台</b>
    <p>看一下 <code>app\\server-error.log</code> 里写了什么；未填写的话，双击 <code>重启 ArtLoom.cmd</code> 再试一次。</p>
    <div class="acts"><button type="button" class="btn" data-close>关闭</button><button type="button" class="btn primary" id="restart-retry">刷新页面</button></div></div>`;
  document.getElementById('restart-retry').onclick = () => location.reload();
}
checkVersion();
setInterval(() => { if (!pageUnseen()) checkVersion(); }, 60e3);
onPageSight(seen => { if (seen) checkVersion(); });

// ---------- 顶栏「模型与服务」：本机 ComfyUI 的状态和开关、在线出图网页、去「模型」页 ----------
// 按钮上的小圆点是本机 ComfyUI：灰的没开，绿的开着，黄的闪是正在出图或正在启动；这台电脑没选本地模型（/api/comfy/status 的 local 是 false）就不显示圆点和 ComfyUI 那组。
// 页面看得见时每 45 秒问一次（在出图、在启动时 15 秒），看不见时（core.js 的 pageUnseen）不问，回来马上问一次。
// 菜单用 popovertarget 打开：Esc、点别处会关，关了焦点回到按钮；方向键、Tab 能走到每一项
const toolsBtn = document.getElementById('draw-tools');
const toolsMenu = document.getElementById('draw-tools-menu');
const closeToolsMenu = () => { if (toolsMenu.matches(':popover-open')) toolsMenu.hidePopover(); };
let comfyDotLast = null, comfyDotTimer = 0;
const comfyState = c => !c ? null : c.starting ? 'starting' : !c.status ? 'off' : c.busy || c.queue ? 'busy' : 'on';
const COMFY_STATE_NAME = { starting: '正在启动', off: '未运行', busy: '正在出图', on: '开着' };
const comfyStateName = c => comfyState(c) === 'off' && !c.home ? '未找到' : COMFY_STATE_NAME[comfyState(c)]; // 没装和没开分开说
function paintComfyDot(c) {
  comfyDotLast = c;
  const st = c?.local ? comfyState(c) : null;
  toolsBtn.dataset.state = st || '';
  toolsBtn.innerHTML = `${st ? '<i aria-hidden="true"></i>' : ''}模型<span class="nav-more">与服务</span>`;
  toolsBtn.title = st ? `本机 ComfyUI ${comfyStateName(c)}。展开可释放显存、关闭程序、查看即梦状态、打开出图网页` : '查看 ComfyUI、在线工具的状态，打开网页，管理模型';
  toolsBtn.setAttribute('aria-label', st ? `模型与服务（本机 ComfyUI ${comfyStateName(c)}）` : '模型与服务');
  if (toolsMenu.matches(':popover-open')) fillToolsMenu();
  comfyTabSync(c); // 「ComfyUI」页（comfy-tab.js）
  paintToolsStrip();
}
async function pollComfyDot() {
  clearTimeout(comfyDotTimer);
  if (pageUnseen()) return;
  let c = null;
  try { c = await api('GET', '/api/comfy/status'); } catch { /* 问不到就不显示 */ }
  paintComfyDot(c);
  comfyDotTimer = setTimeout(pollComfyDot, c && (c.starting || c.busy || c.queue) ? 15e3 : 45e3);
}
onPageSight(seen => { if (seen) pollComfyDot(); else clearTimeout(comfyDotTimer); });

// 菜单只列在用的（后台 app/services.mjs 定，规则写在那里）：没用过的网站、没接入的服务在「模型」页，下载模型的网站（Civitai 这类）在「添加本地模型」。
let svcInfo = null; // GET /api/services：{ sites, apis, sources }；还没读到是 null
async function loadServices() {
  let d;
  try { d = await api('GET', '/api/services'); } catch { return; }
  setServices(d);
}
function setServices(d) {
  svcInfo = d;
  if (toolsMenu.matches(':popover-open')) fillToolsMenu();
  paintToolsStrip();
  if (typeof paintModelsSection === 'function') paintModelsSection();
  if (typeof paintModelSources === 'function') paintModelSources(); // model-fit.js
}
// 配方里用它的模型出过图的工具：按资料算，资料没换就用上次的
let toolRuns = { lib: null, ids: new Set() };
function toolHasRuns(id) {
  if (toolRuns.lib !== LIB) toolRuns = { lib: LIB, ids: new Set((LIB?.models || []).filter(m => toolOfModel(m) && modelStats(m).runs.length).map(m => toolOfModel(m).id)) };
  return toolRuns.ids.has(id);
}
const apisOf = t => (svcInfo?.apis || []).filter(a => a.tool === t.id);
// 一个在线工具在不在用。即梦这类接了出图命令的跟着「启用」开关，没选过模型的看装没装
function siteOn(t) {
  const on = svcInfo?.sites?.[t.id], st = creditsLast[t.id]?.state;
  if (t.draw) return on ?? (!!jmLogin || (!!st && st !== 'nocli'));
  return on ?? toolHasRuns(t.id);
}
const pageOn = p => svcInfo?.sites?.['page:' + p.id] === true;
async function setSiteOn(id, name, on) {
  try { setServices(await api('POST', '/api/services/site', { id, on })); toast(on ? `${name}已加入顶栏菜单` : `${name}已从菜单移除，可在「模型」页重新加入`); }
  catch (e) { toast(e.message); paintModelsSection(); }
}

// 菜单只列这台电脑能用的出图工具，每个一行：▸ 名字、状态或余额（有问题时一个小黄点），右边最常用的按钮。
// 点这一行展开，看详情和更多操作（ComfyUI 闲了多久、释放显存、关闭；即梦快过期的积分、重新查），再点收起。默认收起，展开了哪些记在 localStorage。
// 没装好的（即梦没装 CLI、没登录）不和能用的混在一起，放在最后一行，点了去「模型」页装、登录。
// off 给了原因就是不能点的（aria-disabled：键盘能走到、读到原因）
const menuBtn = (attrs, label, tip, off) => `<button type="button" role="menuitem" class="tool-btn" ${attrs} title="${esc(off || tip)}" ${off ? 'aria-disabled="true"' : ''}>${label}</button>`;
const TOOLS_OPEN_KEY = 'drawToolsOpen';
const toolsOpen = new Set((() => { try { return JSON.parse(localStorage.getItem(TOOLS_OPEN_KEY)) || []; } catch { return []; } })());
// 一个工具：可以展开的一行 + 展开后的详情。warn 给了原因就在行尾画小黄点
function toolRow({ id, name, label, state, act = '', more, warn }) {
  const open = toolsOpen.has(id), brand = brandOf(name);
  return `<div class="tool-row${open ? ' open' : ''}" role="group" aria-label="${esc(label || name)}">
    <button type="button" role="menuitem" class="tool-toggle" data-toolrow="${esc(id)}" aria-expanded="${open}" aria-controls="tool-more-${esc(id)}" title="${open ? '收起' : '展开看详情'}">
      ${brand ? brandImg(brand, 'tool-logo') : `<i class="tool-logo" aria-hidden="true">${esc([...name][0]?.toUpperCase() || '')}</i>`}<span class="tool-name">${esc(name)}</span><span class="tool-st">${state}</span>${warn ? `<i class="warn-dot" title="${esc(warn)}" aria-label="${esc(warn)}"></i>` : ''}</button>
    <span class="tool-acts">${act}</span></div>
    <div class="tool-more" id="tool-more-${esc(id)}" ${open ? '' : 'hidden'}>${more}</div>`;
}
function comfyRowHtml(c) {
  const st = comfyState(c), busy = c.busy || c.queue;
  const idle = st === 'on' && c.idleSince ? Math.max(0, Math.round((Date.now() - c.idleSince) / 60e3)) : null;
  const left = idle != null && c.idleStopMinutes ? Math.max(0, c.idleStopMinutes - idle) : null;
  const info = st === 'on' ? (idle != null ? `空闲 ${idle} 分钟${left != null ? `，再闲 ${left} 分钟自动关` : ''}` : '运行中，未在出图')
    : st === 'busy' ? '正在出图' : st === 'starting' ? '正在启动，要一两分钟' : !c.home ? '未找到 ComfyUI，请在「模型」页安装或指定其位置' : `出图时会自动开${c.autoStoppedAt ? `（${hhmm(c.autoStoppedAt)} 闲着自动关的）` : ''}`;
  const why = busy ? '正在出图，完成后才能操作' : '';
  const acts = st === 'on' || st === 'busy'
    ? menuBtn('data-toolsact="free"', '释放显存', '程序保持运行，下次首张稍慢', why) + menuBtn('data-toolsact="stop"', '关闭', '关掉 ComfyUI，下次出图时自动启动', why) : '';
  const page = '<a role="menuitem" class="tool-btn" href="#/comfy" data-toolsact="page" title="在 ArtLoom 里打开 ComfyUI 的网页">打开</a>';
  return toolRow({ id: 'comfyui', name: 'ComfyUI', label: '本机 ComfyUI', state: `<span class="state-chip" data-state="${st === 'off' && !c.home ? 'bad' : st}">${comfyStateName(c)}</span>`,
    act: (st === 'off' && c.home ? menuBtn('data-toolsact="start"', '启动', '要一两分钟；不点的话出图时也会自动开') : '') + page,
    more: `<span class="muted">${esc(info)}</span>${acts ? `<span class="tool-more-acts">${acts}</span>` : ''}` });
}
// 即梦登录（ArtLoom 后台的即梦 CLI；在 Claude 会话里登的 ArtLoom 看不到，所以在这里登）：点「登录」先开一个空标签页，
// 拿到授权链接再跳过去，每 2 秒问一次，登上了或失败了停（最多等 5 分钟）。登录好了马上重查积分
let jmLogin = null; // 在等授权时有值：{ login: { url, userCode }, msg }
const jimengLoginRow = (t, c) => {
  if (jmLogin && !jmLogin.msg) {
    const l = jmLogin.login;
    return toolRow({ id: t.id, name: t.name, state: '<span class="state-chip" data-state="starting">等待确认…</span>', act: menuBtn('data-jmstop', '取消登录', '先取消登录'),
      more: `<span>已在浏览器中打开即梦授权页，确认后这里会自动更新（最多等 5 分钟）。</span>${l?.url ? `<span class="muted">未打开时<a href="${esc(l.url)}" target="_blank" rel="noopener">点击此处</a>${l.userCode ? `，验证码 <b>${esc(l.userCode)}</b>` : ''}。</span>` : ''}` });
  }
  const msg = jmLogin?.msg || c.error || 'ArtLoom 尚未登录即梦，出图会提示「未登录」。';
  return toolRow({ id: t.id, name: t.name, state: `<span class="state-chip" data-state="bad" title="${esc(msg)}">未登录</span>`,
    act: menuBtn('data-jmlogin', '登录', '在浏览器中打开即梦授权页，确认后即可在 ArtLoom 中使用即梦出图'), more: `<span class="muted">${esc(msg)}</span>`, warn: msg });
};
async function jimengMenuLogin() {
  const tab = window.open('', '_blank');
  if (tab) tab.document.write('<meta charset="utf-8"><title>即梦登录</title><p style="font:16px sans-serif;margin:40px">正在打开即梦的授权页…</p>');
  const me = jmLogin = { login: null };
  const repaint = () => { fillToolsMenu(); paintToolsStrip(); };
  repaint();
  try {
    let a = await api('POST', '/api/jimeng/login');
    me.login = a.login;
    if (tab) { if (a.loggedIn) tab.close(); else if (a.login?.url) tab.location.href = a.login.url; }
    repaint();
    for (let i = 0; !a.loggedIn && i < 170; i++) {
      await new Promise(res => setTimeout(res, 2000));
      if (jmLogin !== me) return; // 点了「不登了」
      a = await api('GET', '/api/jimeng/auth');
      if (a.login?.state === 'failed') throw new Error(a.login.error || '登录失败');
    }
    if (!a.loggedIn) throw new Error('5 分钟内未在浏览器中确认，请重新点击「登录」');
    jmAuth = { ...a, at: Date.now() }; // 配方页的即梦框也用这份
    jmLogin = null; toast('即梦登录成功');
  } catch (e) {
    try { tab?.close(); } catch { /* 用户自己关了 */ }
    if (jmLogin === me) jmLogin = { msg: '即梦登录失败：' + e.message };
  }
  await loadCredits(true, 'jimeng'); repaint();
}
toolsMenu.addEventListener('click', e => {
  if (e.target.closest('[data-jmlogin]')) jimengMenuLogin();
  else if (e.target.closest('[data-jmstop]')) { jmLogin = null; fillToolsMenu(); paintToolsStrip(); }
});
// 在线工具：没装好（没装 CLI、没登录）的返回 null，放到最后一行
function siteRowHtml(t) {
  const c = creditsLast[t.id], domain = t.site.replace(/^https?:\/\//, '');
  if (c && (c.state === 'nocli' || c.state === 'login')) {
    if (!t.draw) return null;
    // 接了出图命令的工具：没装、没登录也留一行红色小标，点「去设置」到模型页装、登录
    const msg = c.state === 'nocli' ? '未安装 CLI' : '未登录';
    if (t.draw === 'jimeng' && c.state === 'login') return jimengLoginRow(t, c);
    return toolRow({ id: t.id, name: t.name, state: `<span class="state-chip" data-state="bad" title="${esc(c.error || msg)}">${msg}</span>`,
      act: '', more: `<span class="muted">${esc(c.error || msg)}</span>`, warn: c.error || msg });
  }
  // 从 ArtLoom 开的窗口还开着：这行的按钮换成「刷新」，展开里留「再开一个」
  const isOpen = siteOpen.has(t.id);
  const open = isOpen ? menuBtn(`data-siterefresh="${esc(t.id)}"`, '刷新', `切换到已打开的${t.name}窗口，刷新它（F5）`)
    : menuBtn(`data-opensite="${esc(t.id)}"`, siteOpening.has(t.id) ? '正在打开…' : '打开网页', `在 ArtLoom 旁边开一个${t.name}窗口（${domain}），需几秒；完成的图拖回 ArtLoom`, siteOpening.has(t.id) ? '正在打开，请稍候' : '');
  const linked = apisOf(t), drop = t.draw || linked.length ? '' : dropBtn(t.id, t.name);
  const another = isOpen ? menuBtn(`data-opensite="${esc(t.id)}"`, '再开一个', `在 ArtLoom 旁边再开一个${t.name}窗口`) : '';
  const again = `<button type="button" role="menuitem" class="tool-btn" data-credits-refresh="${esc(t.id)}" title="立即查询（需几秒）">↻ 重新检查</button>${another}`;
  let state, more, warn = '';
  if (!c) { state = '<span class="muted">查询中…</span>'; more = `<span class="muted">正在查积分</span>${another ? `<span class="tool-more-acts">${another}</span>` : ''}`; }
  else if (c.state === 'site') { state = linked.length ? apiChip(linked.find(a => a.login) || linked[0]) : ''; more = `<span class="muted">${esc(t.cost ? t.cost + '，' : '')}余额请在网站查看</span>${another || drop ? `<span class="tool-more-acts">${another}${drop}</span>` : ''}`; }
  else if (c.state === 'ok') {
    const cli = t.draw ? `<span class="state-chip" data-state="on" title="ArtLoom 已连上${esc(t.name)} CLI（登录成功，能直接出图）">CLI 已连接</span> ` : '';
    state = `${cli}<span class="credit-num">剩余 <b>${esc(String(c.available))}</b></span>${c.refreshing ? '<span class="muted small">更新中</span>' : ''}`;
    more = `<span class="muted">${c.expiring ? `<span class="credit-soon">${esc(String(c.expiring.credits))} 积分 ${monthDay(c.expiring.at)}过期</span> · ` : ''}${agoText(c.checkedAt)}</span><span class="tool-more-acts">${again}</span>`;
  } else {
    warn = c.error || '查不到积分';
    state = `${t.draw ? '<span class="state-chip" data-state="bad" title="无法连接此工具的 CLI，或查询出错">CLI 异常</span> ' : ''}<span class="muted">查询失败</span>`;
    more = `<span class="muted">${esc(String(c.error || '查不到积分').replace(/^查不到积分：/, ''))} · ${agoText(c.checkedAt)}</span><span class="tool-more-acts">${again}</span>`;
  }
  return toolRow({ id: t.id, name: t.name, state, act: open, more, warn });
}
const dropBtn = (id, name) => menuBtn(`data-sitedrop="${esc(id)}" data-name="${esc(name)}"`, '从菜单移除', '只是不再列在这里，可在「模型」页重新加入');
const apiChip = a => `<span class="state-chip" data-state="on">${a.login ? '已登录' : '密钥已填写'}</span>`;
// 填了密钥、登录了的接口（谷歌、OpenAI……）：在 ArtLoom 里直接生成，没有要开的网页。有对应网站的（Tripo）并进网站那一行
const apiRowHtml = a => toolRow({ id: 'api:' + a.id, name: a.name, state: apiChip(a),
  more: `<span class="muted">余额请在官网查看</span>${a.site ? `<a href="${esc(a.site)}" target="_blank" rel="noopener" role="menuitem">官网 ↗</a>` : ''}${a.pricePage ? `<a href="${esc(a.pricePage)}" target="_blank" rel="noopener" role="menuitem">价格 ↗</a>` : ''}` });
// 自己添加的网页（web-tabs.js 的列表，下载模型的网站不列）：能嵌的点「打开」去 ComfyUI 页旁边的标签，不让嵌的开 Edge 窗口
function webRowHtml(p) {
  const win = p.openAs === 'window';
  const host = p.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  return toolRow({ id: 'web:' + p.id, name: p.name, label: p.name,
    state: '',
    act: win ? menuBtn(`data-webopen="${esc(p.id)}"`, '打开网页', `在 ArtLoom 旁边开一个${p.name}窗口（Edge，登录共用）`)
      : `<a role="menuitem" class="tool-btn" href="#/web/${encodeURIComponent(p.id)}" data-toolsact="page" title="在 ArtLoom 里打开（ComfyUI 旁边的标签）">打开网页</a>`,
    more: `<span class="muted">${esc(host)}</span><span class="tool-more-acts">${dropBtn('page:' + p.id, p.name)}</span>` });
}
function fillToolsMenu() {
  const c = comfyDotLast;
  // 重画后焦点回到同一项：按它是哪一项认（重画时项数可能变了）
  const itemKey = el => ['data-toolrow', 'data-toolsact', 'data-opensite', 'data-webopen', 'data-sitedrop', 'data-siterefresh', 'data-credits-refresh', 'data-notready', 'href'].map(a => el.getAttribute(a) || '').join('|');
  const keep = toolsMenu.contains(document.activeElement) ? itemKey(document.activeElement) : null;
  const sites = siteTools().filter(t => siteOn(t) || apisOf(t).length), rows = sites.map(t => [t, siteRowHtml(t)]);
  const notReady = rows.filter(([, h]) => !h).map(([t]) => `${t.name}（${CREDIT_SHORT[creditsLast[t.id].state]}）`);
  const online = [...rows.filter(([, h]) => h).map(([, h]) => h), ...(svcInfo?.apis || []).filter(a => !siteTools().some(t => t.id === a.tool)).map(apiRowHtml),
    ...(typeof webPages !== 'undefined' ? webPages || [] : []).filter(pageOn).map(webRowHtml)];
  const html = (c?.local ? `<div class="tools-menu-head">本机</div>${comfyRowHtml(c)}<hr>` : '') +
    `<div class="tools-menu-head" title="已接入的服务和常用的网站。没用过的在「模型」页">在线</div>
      ${online.length ? online.join('') : `<p class="tools-menu-empty muted small">${!LIB || !svcInfo ? '读取中…' : '还没有在用的在线服务'}</p>`}
    ${notReady.length ? `<a href="#/models" role="menuitem" data-toolsact="models" data-notready="1" class="tools-notready" title="去「模型」页装好、登录">未安装完成：${esc(notReady.join('、'))}</a>` : ''}
    <hr><a href="#/models" role="menuitem" data-toolsact="addservice" class="tools-more">添加服务或网站</a>
    <a href="#/models" role="menuitem" data-toolsact="models" class="tools-more">管理模型</a>`;
  if (html === fillToolsMenu.last && toolsMenu.childElementCount) return; // 没变就不重画：免得正要点的那项被换掉
  toolsMenu.innerHTML = fillToolsMenu.last = html;
  if (keep != null) [...toolsMenu.querySelectorAll('[role=menuitem]')].find(el => itemKey(el) === keep)?.focus(); // 状态刷新了，焦点留在原来那项
}
// 点一行（或在上面按 Enter / 空格）展开、收起
toolsMenu.addEventListener('click', e => {
  const b = e.target.closest('[data-toolrow]');
  if (!b) return;
  const id = b.dataset.toolrow;
  if (toolsOpen.has(id)) toolsOpen.delete(id); else toolsOpen.add(id);
  try { localStorage.setItem(TOOLS_OPEN_KEY, JSON.stringify([...toolsOpen])); } catch { /* 存不了就只记这一次 */ }
  fillToolsMenu();
});

toolsMenu.addEventListener('click', e => {
  const b = e.target.closest('[data-sitedrop]');
  if (b) setSiteOn(b.dataset.sitedrop, b.dataset.name, false);
});

toolsMenu.addEventListener('beforetoggle', e => {
  if (e.newState !== 'open') return;
  fillToolsMenu();
  pollComfyDot(); // 打开时顺便问一次现在的
  loadCredits(); // 积分也是（后台先给上次查的，不用等）
  loadServices(); // 刚登录、刚建了网站任务的马上列出来
  loadSiteOpen(); // 在线工具的窗口还开没开着（开着的那行显示「刷新」）
});

// ---------- 在线工具还剩多少积分：顶栏「模型与服务」菜单和「模型」页 ----------
// GET /api/credits：后台记着上次查的（即梦查一次要 5～7 秒），先给旧的、过期了自己在后台重查（refreshing），这边过几秒再问一次。
// 没有查余额办法的工具（Midjourney 这类，工具清单没写 balance）写它怎么收费、余额去网站看，不编数字
let creditsLast = {}, creditsTimer = 0; // 工具 id → 后台给的那一项
const agoText = t => { const m = Math.round((Date.now() - t) / 60e3); return m < 1 ? '刚刚查询' : m < 60 ? `${m} 分钟前查询` : `${hhmm(t)} 查询`; };
const monthDay = t => { const d = new Date(t); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
const CREDIT_SHORT = { login: '未登录', nocli: '未安装', error: '查不到' };
// 「模型」页一个工具的余额：醒目的一个词或数（「剩 418」「查不到」）加原因，几点查的进悬停提示（菜单里的见 siteRowHtml）
function creditHtml(id) {
  const c = creditsLast[id];
  const t = (LIB?.tools || []).find(x => x.id === id);
  if (!c) return '<span class="muted" title="正在查积分">查询中…</span>';
  if (c.state === 'site') return '<span class="muted">余额请在网站查看</span>';
  const ok = c.state === 'ok';
  const tip = `${ok ? '' : esc(c.error || '查不到积分') + '\n'}${c.refreshing ? '正在更新' : agoText(c.checkedAt)}`;
  const main = ok ? `<span class="credit-num" title="${tip}">剩余 <b>${esc(String(c.available))}</b></span>`
    : `<span class="credit-bad" title="${tip}">${CREDIT_SHORT[c.state] || '查不到'}</span> <span class="muted">${esc(String(c.error || '').replace(/^查不到积分：/, ''))}</span>`;
  const soon = ok && c.expiring ? `<span class="credit-soon" title="${esc(String(c.expiring.credits))} 积分 ${monthDay(c.expiring.at)}过期">${esc(String(c.expiring.credits))} 分快过期</span>` : '';
  const again = `<button type="button" class="icon-link${c.refreshing ? ' spin' : ''}" data-credits-refresh="${esc(id)}" title="重新查询（需几秒）" aria-label="重新检查${t ? esc(t.name) : ''}积分">↻</button>`;
  return `${main}${again}${soon}`;
}
function paintCredits() {
  if (toolsMenu.matches(':popover-open')) fillToolsMenu();
  paintToolsStrip();
  view.querySelectorAll('[data-credit-tool]').forEach(el => { el.innerHTML = creditHtml(el.dataset.creditTool); });
}
// 在线模型出完一单（配方、对话、设定图、局部重绘、转换）：积分变了，重新查。没有能查余额的工具就不问
const creditsAfterDraw = () => { if (Object.values(creditsLast).some(c => c.state === 'ok')) loadCredits(true); };
async function loadCredits(fresh = false, tool = '') {
  try {
    const r = await api('GET', `/api/credits?${tool ? 'tool=' + encodeURIComponent(tool) + '&' : ''}${fresh ? 'fresh=1' : ''}`);
    for (const c of r.tools) creditsLast[c.id] = c;
  } catch (e) { if (fresh) toast(e.message); }
  paintCredits();
  clearTimeout(creditsTimer);
  // 后台正在重查：过几秒再要一次新的（菜单关了、离开模型页、页面在后台就不问了）
  if (Object.values(creditsLast).some(c => c.refreshing)) creditsTimer = setTimeout(() => {
    if (!document.hidden && (toolsMenu.matches(':popover-open') || toolsStrip.offsetParent || view.querySelector('[data-credit-tool]'))) loadCredits();
  }, 8000);
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-credits-refresh]');
  if (!b || b.dataset.busy) return;
  // 不用 disabled：焦点留在这上面，菜单重画后还在这一项。只有 ↻ 的转起来，带字的（菜单里「↻ 重新查」）换成「正在查…」
  const icon = b.classList.contains('icon-link'), was = b.textContent;
  b.dataset.busy = '1'; if (icon) b.classList.add('spin'); else b.textContent = '正在查…';
  await loadCredits(true, b.dataset.creditsRefresh);
  if (b.isConnected) { delete b.dataset.busy; if (icon) b.classList.remove('spin'); else b.textContent = was; } // 没重画（查到的和原来一样或者出错了）
});
toolsMenu.addEventListener('toggle', e => {
  toolsBtn.setAttribute('aria-expanded', e.newState === 'open');
  toolsStrip.querySelector('.more')?.setAttribute('aria-expanded', e.newState === 'open');
  if (e.newState !== 'open') return;
  const opener = toolsBtn.offsetParent ? toolsBtn : toolsStrip.querySelector('.more') || toolsBtn; // 横着摊开时从行尾的 ▾ 打开
  const r = opener.getBoundingClientRect(), m = toolsMenu.getBoundingClientRect();
  toolsMenu.style.left = Math.max(4, Math.min(r.right - m.width, innerWidth - m.width - 4)) + 'px';
  toolsMenu.style.top = r.bottom + 4 + 'px';
  toolsMenu.querySelector('[role=menuitem]')?.focus();
});
// 上下方向键在各项之间走，Home / End 到头尾（Tab 本来就能走）
toolsMenu.addEventListener('keydown', e => {
  const items = [...toolsMenu.querySelectorAll('[role=menuitem]')];
  const i = items.indexOf(document.activeElement);
  const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
  if (to == null || !items.length) return;
  e.preventDefault();
  items[(to + items.length) % items.length].focus();
});
toolsMenu.addEventListener('click', async e => {
  const b = e.target.closest('[data-toolsact]');
  if (!b) return;
  const what = b.dataset.toolsact;
  if (what === 'addservice') { e.preventDefault(); closeToolsMenu(); return findServiceList(); } // finder.js
  if (what === 'models' || what === 'page') return closeToolsMenu();
  if (b.getAttribute('aria-disabled') === 'true') return;
  closeToolsMenu();
  comfyAct(what);
});
// 启动、释放显存、关闭本机 ComfyUI（what：start / free / stop）：这个菜单和 ComfyUI 页右上角（web-tabs.js）共用。有图在出时后台不让关、不让释放
async function comfyAct(what) {
  if (what === 'start') toast('正在启动 ComfyUI，要一两分钟');
  const done = api('POST', '/api/comfy/' + what);
  setTimeout(pollComfyDot, 300); // 启动要等很久，先让圆点变成「正在启动」
  try {
    const r = await done;
    toast(what === 'start' ? 'ComfyUI 已启动' : what === 'free' ? (r.freed ? '显存释放了，下次出图会重新读模型' : 'ComfyUI 未在运行') : (r.stopped ? 'ComfyUI 已关闭' : 'ComfyUI 未在运行'));
  } catch (err) { toast(err.message); }
  pollComfyDot();
}
// ---------- 窗口够宽时「模型与服务」横着摊开 ----------
// 顶栏放得下就不收进菜单：本机 ComfyUI（点了去「ComfyUI」页，圆点是开没开）、能用的在线工具（点了打开或刷新它的窗口，带剩多少积分）一个个排开，
// 行尾 ▾ 打开原来的菜单（释放显存、关闭、积分详情）。放不下（导航被挤、顶栏溢出）就收回成「模型与服务」按钮
const toolsStrip = document.getElementById('tools-strip');
function toolsStripHtml() {
  const c = comfyDotLast, st = c?.local ? comfyState(c) : null;
  const comfy = st ? `<a class="tool-chip${location.hash === '#/comfy' ? ' on' : ''}" href="#/comfy" data-nav="comfy" data-state="${st}" title="本机 ComfyUI ${comfyStateName(c)}，在 ArtLoom 中打开其网页"><i aria-hidden="true"></i>ComfyUI</a>` : '';
  // 在线工具的小块只看状态、点了展开「模型与服务」菜单，网页要在菜单里点「打开网页」才开（开窗口要几秒，免得点错）
  // 只做某一类的网站（kinds，如只做 3D 模型的）只列在菜单里，不占顶栏
  const sites = siteTools().filter(t => !t.kinds && siteOn(t)).filter(t => t.draw || !['nocli', 'login'].includes(creditsLast[t.id]?.state)).map(t => {
    const cr = creditsLast[t.id], bad = ['nocli', 'login'].includes(cr?.state);
    const num = cr?.state === 'ok' ? `<span class="credit-num">剩余 <b>${esc(String(cr.available))}</b></span>` : '';
    const dot = !t.draw ? '' : `<i aria-hidden="true"></i>`;
    const tip = t.draw ? (cr?.state === 'ok' ? `${t.name} CLI 已连接` : bad ? `${t.name} CLI ${cr.state === 'nocli' ? '未安装' : '未登录'}` : `${t.name} CLI 状态查询中`) : t.name;
    return `<button type="button" class="tool-chip" popovertarget="draw-tools-menu" ${t.draw ? `data-state="${cr?.state === 'ok' ? 'on' : bad ? 'bad' : ''}"` : ''} title="${esc(tip)}。展开菜单可「打开网页」">${dot}${esc(t.name)}${bad ? `<span class="credit-num">${cr.state === 'nocli' ? '未安装' : '未登录'}</span>` : num}</button>`;
  }).join('');
  return `<button type="button" class="tool-chip more${/^#\/(models?\b|civitai)/.test(location.hash) ? ' on' : ''}" popovertarget="draw-tools-menu" aria-haspopup="menu" aria-expanded="false" title="模型与服务：状态、打开网页、释放显存、关闭 ComfyUI、积分详情">模型与服务 ▾</button>${comfy}${sites}`;
}
function paintToolsStrip() {
  const html = toolsStripHtml();
  if (html !== paintToolsStrip.last) toolsStrip.innerHTML = paintToolsStrip.last = html;
  fitToolsStrip();
}
// 先按摊开量一次：导航被挤出滚动条、或顶栏溢出，就收回成按钮（同一帧里量完，看不到闪）
function fitToolsStrip() {
  const top = toolsStrip.closest('.top'), nav = top.querySelector('nav');
  top.classList.add('tools-wide');
  if (nav.scrollWidth > nav.clientWidth + 1 || top.scrollWidth > top.clientWidth + 1) top.classList.remove('tools-wide');
}
window.addEventListener('resize', fitToolsStrip);
pollComfyDot();
loadCredits(); // 横着摊开时要显示积分（后台先给上次查的）
loadSiteOpen();
loadServices();
