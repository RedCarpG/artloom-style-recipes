// ArtLoom 前端 · 出图完成提醒：出图、转换、试跑、设定图、修手修脸做完或失败时调 notifyDone({ ok, text, where, href, recipe, version })。
// 只在页面不在前台（窗口切走、最小化）时提醒：标题前加「✓ 出好了 · 」「✗ 没出成 · 」（几件就计数），回到窗口恢复；
// 浏览器有 Notification 就再弹一条系统通知，点了把窗口拉到前台、跳到 href（给了 recipe + version 就切到那一版）。
// 开关是界面偏好，存在 localStorage（notifyDone = '0' 是关）；设置里那一行在 settings.js（notifySectionHtml）。
// 授权不在打开页面时问：第一次真要通知、或在设置里打开开关 /「试一下」时才 requestPermission。演示版、没有 Notification 的浏览器只改标题。
'use strict';

const NOTIFY_KEY = 'notifyDone';
const notifyOn = () => { try { return localStorage.getItem(NOTIFY_KEY) !== '0'; } catch { return true; } };
const setNotifyOn = on => { try { localStorage.setItem(NOTIFY_KEY, on ? '1' : '0'); } catch { /* 存不了就只管这一次 */ } };
// 能不能弹系统通知：演示版一律不弹（也不问授权）
const canSysNotify = () => !DEMO && typeof Notification === 'function';
const notifyPerm = () => canSysNotify() ? Notification.permission : 'unsupported';
const pageAway = () => document.hidden || !document.hasFocus();

// ---- 标题：不在前台时攒着，回来一起清掉 ----
const awayMarks = { ok: 0, bad: 0, title: null };
function paintAwayTitle() {
  const { ok, bad } = awayMarks, parts = [];
  if (bad) parts.push(bad === 1 && !ok ? '✗ 出图失败' : `✗ 出图失败 ${bad} 件`);
  if (ok) parts.push(ok === 1 && !bad ? '✓ 已完成' : `✓ 完成 ${ok} 件`);
  document.title = `${parts.join(' · ')} · ${awayMarks.title}`;
}
function clearAwayTitle() {
  if (awayMarks.title == null) return;
  document.title = awayMarks.title;
  Object.assign(awayMarks, { ok: 0, bad: 0, title: null });
}
window.addEventListener('focus', clearAwayTitle);
document.addEventListener('visibilitychange', () => { if (!document.hidden && document.hasFocus()) clearAwayTitle(); });

// ---- 系统通知 ----
function showSysNotify(title, body, onClick) {
  try {
    const n = new Notification(title, { body, icon: 'icon.png', lang: 'zh-CN' });
    n.onclick = () => { try { window.focus(); } catch { /* 拉不到前台也照样跳 */ } n.close(); onClick?.(); };
    return n;
  } catch { return null; } // 有的浏览器（安卓 Chrome）只许 Service Worker 弹
}
// 问一次授权；问完让设置那一行（开着的话）换上新状态
async function askNotifyPerm() {
  if (!canSysNotify()) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  let p;
  try { p = await Notification.requestPermission(); } catch { p = Notification.permission; }
  if (typeof paintNotifySection === 'function') paintNotifySection();
  return p;
}
const notifyClip = (s, n) => (s = String(s || '').replace(/\s+/g, ' ').trim()).length > n ? s.slice(0, n - 1) + '…' : s;
// 点通知：跳到对应的地方。有对话框开着就不跳（用户在对话框里看结果，比如设定图「生成…」）
function notifyGo(href, recipe, version) {
  if (typeof modal !== 'undefined' && modal.open) return;
  if (recipe && version && typeof ui !== 'undefined') ui.version[recipe] = version;
  const to = href || (recipe ? `#/recipe/${encodeURIComponent(recipe)}` : '');
  if (!to) return;
  if (location.hash === to) { if (typeof render === 'function') render(); } else location.hash = to;
}

// ok：出好了还是没出成；text：一句话（「出好 2 张」「没出成：显存不够」）；where：在哪（配方名 · 版本），写进通知正文
function notifyDone({ ok = true, text = '', where = '', href = '', recipe = '', version = '' } = {}) {
  if (!pageAway() || !notifyOn()) return;
  if (awayMarks.title == null) awayMarks.title = document.title;
  awayMarks[ok ? 'ok' : 'bad']++;
  paintAwayTitle();
  if (!canSysNotify()) return;
  const show = () => showSysNotify(notifyClip(text || (ok ? '已完成' : '出图失败'), 80), notifyClip(where, 120), () => notifyGo(href, recipe, version));
  if (Notification.permission === 'granted') show();
  else if (Notification.permission === 'default') askNotifyPerm().then(p => { if (p === 'granted') show(); });
}
// 配方的「在哪」：配方名 · 版本（· 分支）
function recipeWhere(id, version, variant) {
  const r = LIB && byId(LIB.recipes || [], id);
  return [r ? recipeName(r) : id, version, variant].filter(Boolean).join(' · ');
}
