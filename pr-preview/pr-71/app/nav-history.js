// ArtLoom 前端 · 顶栏的「后退」「前进」：ArtLoom 开在没有地址栏的应用窗口里（msedge --app=），没有浏览器的后退、前进按钮。
// 页面都按地址 #/… 切（app.js 的 renderPage），切一次就是浏览器历史里一条；这两个按钮就是 history.back() / forward()，
// 和 Alt+←/→、鼠标侧键一样。对话框、看图、抽屉这类浮层不进历史。
// 能不能退、能不能进靠 Navigation API（Edge、Chrome 有）判断，不能就变灰；浏览器没有这个 API 就两个都保持能点，不瞎猜。
// 回到之前的页面时滚回离开时的位置：滚动位置记在那一条历史的 state 里（history.replaceState 不改地址、不触发 hashchange），
// app.js 的 hashchange 用 savedScroll() 滚回去；新打开的页面没有记录，照旧从最上面开始。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const HIST_SVG = d => `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const HIST_BTNS = [
  { id: 'hist-back', svg: HIST_SVG('M19 12H5M11 6l-6 6 6 6'), tip: '后退（Alt+←）', none: '没有上一页', can: n => n.canGoBack, go: () => history.back() },
  { id: 'hist-fwd', svg: HIST_SVG('M5 12h14M13 6l6 6-6 6'), tip: '前进（Alt+→）', none: '没有下一页', can: n => n.canGoForward, go: () => history.forward() },
];
function paintHistBtns() {
  const nav = window.navigation;
  for (const h of HIST_BTNS) {
    const b = document.getElementById(h.id);
    if (!b) continue;
    const off = !!nav && !h.can(nav);
    b.disabled = off;
    b.title = off ? `${h.tip} · ${h.none}` : h.tip;
  }
}
for (const h of HIST_BTNS) {
  const b = document.getElementById(h.id);
  if (b) { b.innerHTML = h.svg; b.onclick = h.go; }
}
window.navigation?.addEventListener?.('currententrychange', paintHistBtns);
paintHistBtns();

// ---------- 滚动位置记进历史 ----------
// 浏览器自己的滚动恢复会和「切页先画页面、再滚」打架（有的页要等数据回来才画完），这里自己管
try { history.scrollRestoration = 'manual'; } catch { /* 没有就算了 */ }
let histScrollT = 0;
addEventListener('scroll', () => {
  const at = location.hash;
  clearTimeout(histScrollT);
  // 停下来 150 毫秒再记；这期间切了页就不记，免得把上一页的位置记到新的一条上
  histScrollT = setTimeout(() => {
    if (location.hash !== at) return;
    try { history.replaceState({ ...(history.state || {}), y: Math.round(scrollY) }, ''); } catch { /* 记不了就算了 */ }
  }, 150);
}, { passive: true });
const savedScroll = () => { const y = history.state?.y; return Number.isFinite(y) && y > 0 ? y : 0; };
