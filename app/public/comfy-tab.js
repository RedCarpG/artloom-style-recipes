// ArtLoom 前端 · 「ComfyUI」页：把本机 ComfyUI 的网页嵌进来（#/comfy），从顶栏「模型与服务」进
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html（排在 topbar.js 前面，顶栏问到状态就调 comfyTabSync）。
// 嵌的网页放在 #view 外面的 #comfy-pane 里（它的「ComfyUI」标签 #web-comfy；同一排还有自己加的网页，见 web-tabs.js）：切到别的页只是藏起来，回来时画布、没存的工作流都还在，不重新加载；
// 切回窗口重读 ArtLoom（app.js 的 focus）也只重画 #view，碰不到它。
// ComfyUI 没开：显示状态和「启动」；正在启动时每 4 秒问一次，开好了自动换成网页。ComfyUI 关了（闲着自动关、手动关）就拿掉网页。
'use strict';

const comfyPane = () => document.getElementById('web-comfy');
let comfyTabLast = null, comfyTabTimer = 0;
const comfyTabOn = () => location.hash === '#/comfy';

// 进 ComfyUI 页：藏起 #view，露出 #comfy-pane；先用顶栏上次问到的状态画，再马上问一次
function pageComfy() {
  setNav('comfy');
  document.body.classList.add('comfy-on');
  view.innerHTML = '';
  showWebTab('comfy');
  paintComfyTab(comfyTabLast);
  checkComfyTab();
}
// 离开 ComfyUI 页（app.js 的 renderPage 每次先调）：网页留着不动，只是藏起来
function leaveComfy() {
  clearTimeout(comfyTabTimer);
  document.body.classList.remove('comfy-on');
}
async function checkComfyTab() {
  clearTimeout(comfyTabTimer);
  let c = null;
  try { c = await api('GET', '/api/comfy/status'); } catch { /* 问不到 */ }
  comfyTabSync(c);
}
// 顶栏每次问到 /api/comfy/status 都调这里（topbar.js 的 paintComfyDot）
function comfyTabSync(c) {
  comfyTabLast = c;
  // 关掉了：拿掉网页（不然留着一个连不上的 ComfyUI），下次开好了再嵌
  if (c && !c.status && !c.starting) comfyPane()?.querySelector('iframe')?.remove();
  if (comfyTabOn()) paintComfyTab(c);
  paintWebTabs(); // ComfyUI 标签上的圆点
}
// 嵌的地址和 ArtLoom 用同一个主机名：ComfyUI 拒绝「跨站」请求（Sec-Fetch-Site: cross-site 回 403），
// 而 localhost 和 127.0.0.1 算两个站（端口不算）。两边都是本机时，把 ComfyUI 地址的主机名换成 ArtLoom 页面的
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/i;
function comfyFrameUrl(url) {
  try {
    const u = new URL(url);
    if (LOOPBACK.test(u.hostname) && LOOPBACK.test(location.hostname)) u.hostname = location.hostname;
    return u.href;
  } catch { return url; }
}
function paintComfyTab(c) {
  const pane = comfyPane();
  if (!pane) return;
  clearTimeout(comfyTabTimer);
  const frame = pane.querySelector('iframe');
  if (c?.status) {
    pane.querySelector('.comfy-tab-off')?.remove();
    const src = comfyFrameUrl(c.url);
    if (!frame || frame.dataset.url !== src) {
      frame?.remove();
      pane.insertAdjacentHTML('beforeend', `<iframe class="comfy-frame" src="${esc(src)}" data-url="${esc(src)}" title="本机 ComfyUI" allow="clipboard-read; clipboard-write; fullscreen"></iframe>`);
    }
    return;
  }
  // 还没问到（c 是 null 且第一次进）也先显示「查询中…」
  const st = !c ? null : c.starting ? 'starting' : 'off';
  const tip = !c ? '' : c.home ? `位于 ${c.home}，网页在 ${c.url}` : '未找到 ComfyUI：请在「模型」页安装，或指定其位置';
  const act = st === 'off' && c.home ? '<button class="btn primary" type="button" data-comfytab="start" title="约需 1～2 分钟；出图时也会自动启动">启动</button>'
    : st === 'off' ? '<a class="btn" href="#/models">前往模型页</a>' : '';
  const html = `<div class="panel comfy-tab-off"><div class="panel-head"><h2>本机 ComfyUI ${st ? `<span class="state-chip" data-state="${st === 'off' && !c.home ? 'bad' : st}" title="${esc(tip)}">${comfyStateName(c)}</span>` : '<span class="muted small">查询中…</span>'}</h2>
    <span class="set-acts">${act}</span></div>
    ${st === 'starting' ? '<p class="muted small">约需 1～2 分钟，启动后此处显示 ComfyUI 页面。</p>' : ''}</div>`;
  const old = pane.querySelector('.comfy-tab-off');
  if (old) old.outerHTML = html; else pane.insertAdjacentHTML('afterbegin', html);
  if (st === 'starting' || !c) comfyTabTimer = setTimeout(() => { if (comfyTabOn() && !pageUnseen()) checkComfyTab(); }, 4000); // 看不见时停下，回来由顶栏那次查询接上
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-comfytab="start"]');
  if (!b) return;
  b.disabled = true;
  comfyTabSync({ ...(comfyTabLast || {}), starting: true });
  try { await api('POST', '/api/comfy/start'); } catch (err) { toast('ComfyUI 启动失败：' + err.message); }
  checkComfyTab();
});
