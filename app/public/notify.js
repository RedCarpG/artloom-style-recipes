// ArtLoom 前端 · 出图完成提醒：出图、转换、试跑、设定图、修手修脸做完或失败时调 notifyDone({ ok, text, where, href, recipe, version })。
// 只在页面不在前台（窗口切走、最小化）时提醒：标题前加「✓ 出好了 · 」「✗ 没出成 · 」（几件就计数），回到窗口恢复；
// 浏览器有 Notification 就再弹一条系统通知，点了把窗口拉到前台、跳到 href（给了 recipe + version 就切到那一版）。
// 弹不了通知的（浏览器阻止、嵌在别的软件的窗口里、浏览器没有这个功能）改在页面右上角放一张提醒卡：回来还在，点了跳过去，点 ✕ 才消失。
// go：点了不是跳页面、要做别的时传（其他工具做好的直接打开那件作品）。
// 各处传 job（GET /api/jobs 里的任务 id）：同一个任务只提醒一次；页面里已经有提醒卡的，左下角小卡（draw-card.js）不再报一遍。
// 开关是界面偏好，存在 localStorage（notifyDone = '0' 是关）；设置里那一行在 settings.js（notifySectionHtml）。
// 授权不在打开页面时问：第一次真要通知、或在设置里打开开关 /「试一下」时才 requestPermission。演示版不弹也不问。
'use strict';

const NOTIFY_KEY = 'notifyDone';
const notifyOn = () => { try { return localStorage.getItem(NOTIFY_KEY) !== '0'; } catch { return true; } };
const setNotifyOn = on => { try { localStorage.setItem(NOTIFY_KEY, on ? '1' : '0'); } catch { /* 存不了就只管这一次 */ } };
// 能不能弹系统通知：演示版一律不弹（也不问授权）
const canSysNotify = () => !DEMO && typeof Notification === 'function';
const notifyPerm = () => canSysNotify() ? Notification.permission : 'unsupported';
// 嵌在别的软件的窗口里：浏览器不许嵌着的网页（iframe）问通知授权，permission 直接就是 denied，用户在那里改不了
const notifyHosted = () => { try { return window.top !== window || !!window.chrome?.webview; } catch { return true; } };
// 现在用哪种：sys 系统通知 · ask 还没问过 · blocked 浏览器阻止了（用户能改）· page 只能在页面里
function notifyWay() {
  const p = notifyPerm();
  if (p === 'granted') return 'sys';
  if (p === 'unsupported' || (p === 'denied' && notifyHosted())) return 'page';
  return p === 'denied' ? 'blocked' : 'ask';
}
const pageAway = () => document.hidden || !document.hasFocus() || pageUnseen();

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
// onFail：浏览器收下了却没弹出来
function showSysNotify(title, body, onClick, onFail) {
  try {
    const n = new Notification(title, { body, icon: 'icon.png', lang: 'zh-CN' });
    n.onclick = () => { try { window.focus(); } catch { /* 拉不到前台也照样跳 */ } n.close(); onClick?.(); };
    n.onerror = () => onFail?.();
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

// ---- 页面里的提醒卡：弹不了系统通知时用 ----
const notices = { list: [], el: null, n: 0 };
const noticeRow = x => `<div class="nt-row${x.old ? '' : ' new'}"><button type="button" class="nt-go" data-ntgo="${x.id}" title="${esc([x.text, x.where].filter(Boolean).join('\n'))}">
    <span class="nt-mark" data-ok="${x.ok}">${cineIcon(x.ok ? 'check' : 'x', 18)}</span><span class="nt-text"><b>${esc(x.text)}</b>${x.where ? `<span>${esc(x.where)}</span>` : ''}</span></button>
    <button type="button" class="nt-x" data-ntx="${x.id}" title="关闭" aria-label="关闭提醒">✕</button></div>`;
function noticePaint() {
  let el = notices.el;
  if (!el) {
    if (!notices.list.length) return;
    el = notices.el = document.createElement('div');
    el.id = 'notices'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); el.setAttribute('aria-label', '完成提醒');
    el.addEventListener('click', e => {
      const t = e.target.closest('[data-ntgo],[data-ntx],[data-ntall]');
      if (!t) return;
      const x = notices.list.find(y => String(y.id) === (t.dataset.ntgo || t.dataset.ntx));
      (t.dataset.ntall != null ? notices.list : [x]).forEach(y => jobSeen(y?.job));
      notices.list = t.dataset.ntall != null ? [] : notices.list.filter(y => y !== x);
      noticePaint();
      if (x && t.dataset.ntgo) x.go ? x.go() : notifyGo(x.href, x.recipe, x.version);
    });
    document.body.append(el);
  }
  const l = notices.list;
  el.hidden = !l.length;
  el.innerHTML = (l.length > 1 ? `<div class="nt-head"><span>完成提醒 ${l.length}</span><button type="button" class="nt-all" data-ntall>全部关闭</button></div>` : '') + [...l].reverse().map(noticeRow).join('');
  for (const x of l) x.old = true; // 出场动画只放一次
}
function noticeAdd(x) {
  notices.list.push({ ...x, id: ++notices.n });
  if (notices.list.length > 20) notices.list.shift();
  if (x.job && typeof dc !== 'undefined') { dc.gone.add(x.job); dcPaint(); } // draw-card.js：同一件不报两遍
  noticePaint();
}
// 设置里的「试一下」：设置窗口盖着整页，放到最上层给人看一眼，几秒后自己收走
function noticeTry() {
  document.getElementById('notice-try')?.remove();
  const el = document.createElement('div');
  el.id = 'notice-try'; el.className = 'notices'; el.setAttribute('role', 'status'); el.popover = 'manual';
  el.innerHTML = noticeRow({ id: 0, ok: true, text: '出图完成会这样提醒', where: '点击提醒可前往查看' });
  el.querySelectorAll('button').forEach(b => { b.tabIndex = -1; });
  document.body.append(el);
  el.showPopover?.();
  setTimeout(() => el.remove(), 5000);
}

const notifyTold = new Set(); // 提醒过的任务
// 用户已经知道结果了：告诉后台，别的软件照 GET /api/jobs 提醒时跳过（docs/jobs-api.md）
const jobSeen = id => { if (id && !DEMO) api('POST', `/api/jobs/${encodeURIComponent(id)}/seen`).catch(() => {}); };
// ok：出好了还是没出成；text：一句话（「出好 2 张」「没出成：显存不够」）；where：在哪（配方名 · 版本），写进通知正文
function notifyDone({ ok = true, text = '', where = '', href = '', recipe = '', version = '', job = '', go = null } = {}) {
  if (job && notifyTold.has(job)) return;
  if (job) notifyTold.add(job);
  if (!pageAway()) return jobSeen(job); // 正看着页面
  if (!notifyOn()) return;
  if (awayMarks.title == null) awayMarks.title = document.title;
  awayMarks[ok ? 'ok' : 'bad']++;
  paintAwayTitle();
  if (DEMO) return;
  const title = notifyClip(text || (ok ? '已完成' : '出图失败'), 80), body = notifyClip(where, 120);
  const card = () => noticeAdd({ ok, text: title, where: body, href, recipe, version, job, go });
  const jump = go || (() => notifyGo(href, recipe, version));
  const show = () => { if (showSysNotify(title, body, jump, card)) jobSeen(job); else card(); };
  const way = notifyWay();
  if (way === 'sys') return void show();
  if (way !== 'ask') return card();
  // 授权框可能一直没人点：先在页面里放着，允许了再弹
  card();
  askNotifyPerm().then(p => { if (p === 'granted' && showSysNotify(title, body, jump)) jobSeen(job); });
}
// 配方的「在哪」：配方名 · 版本（· 分支）
function recipeWhere(id, version, variant) {
  const r = LIB && byId(LIB.recipes || [], id);
  return [r ? recipeName(r) : id, version, variant].filter(Boolean).join(' · ');
}
