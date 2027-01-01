// ArtLoom 前端 · 顶栏右上角的设置（齿轮）：「问 AI」用哪家、登录、出图模型、缓存、重启后台、关于
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 顶栏右上角的设置（齿轮）：「设置」和「关于」两页 ----------
const APP_VERSION = '2026.12.04'; // 改了功能、提交时顺手改成当天日期
const GEAR_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
document.getElementById('settings').innerHTML = GEAR_SVG;

// 「关于」的本地链接：端口问后台（GET /api/version?quick 的 port，设了 PORT 就是它），不在页面里写死。演示版没有后台，只写「演示版」
let aboutPortLast = null;
function aboutUrlHtml(port) {
  if (DEMO) return '<span class="state-chip" title="演示版是网页上的示例，没有本机后台">演示版</span>';
  if (!port) return '<span class="muted">查询中…</span>';
  const url = `http://localhost:${port}`;
  return `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>
    <span class="muted small" title="后台实际在听的端口：默认 17567，设了环境变量 PORT 就用它">端口 ${esc(port)}</span>
    <button class="btn" id="copy-url" data-url="${esc(url)}" title="复制此地址，在其他浏览器中打开">复制</button>`;
}
async function fillAboutUrl(seq) {
  const paint = () => {
    const el = document.getElementById('about-url');
    if (!el) return;
    el.innerHTML = aboutUrlHtml(aboutPortLast);
    const b = document.getElementById('copy-url');
    if (b) b.onclick = () => copyText(b.dataset.url).catch(() => toast('复制失败，请手动输入'));
  };
  paint();
  if (DEMO) return;
  try { aboutPortLast = (await api('GET', '/api/version?quick=1')).port || null; } catch { /* 问不到就留着上次的 */ }
  if (seq !== settingsDialog.seq || !modal.open) return;
  if (!aboutPortLast) { const el = document.getElementById('about-url'); if (el) el.innerHTML = '<span class="muted">查询失败</span>'; return; }
  paint();
}

// 设置对话框马上打开：AI 登录、缓存这两块先显示上次看到的（第一次是「正在查…」），问到了再填上，别的区块不等它们
let aiStatusLast = null; // 上次问到的 /api/ai/status
async function settingsDialog(tab = 'settings') {
  const seq = settingsDialog.seq = (settingsDialog.seq || 0) + 1;
  const tabs = `<div class="tabs" role="tablist">${[['settings', '设置'], ['about', '关于']].map(([k, t]) =>
    `<button class="tab ${k === tab ? 'on' : ''}" role="tab" aria-selected="${k === tab}" data-tab="${k}">${t}</button>`).join('')}</div>`;
  const cur = chatProvider();
  const settings = `
    <section class="set-group" id="set-ai">${aiSectionHtml(aiStatusLast)}</section>
    <section class="set-group" id="set-models">${modelsLinkHtml(drawChoicesLast)}</section>
    <section class="set-group" id="set-cache">${cacheSectionHtml(undefined)}</section>
    <section class="set-group" id="set-notify">${notifySectionHtml()}</section>
    <section class="set-group"><div class="set-row"><h3 title="图片右键菜单可「设为桌面背景」「放进壁纸文件夹」；在此查看或更换文件夹。仅支持 Windows">${cineIcon('desk')}桌面壁纸</h3>
      <button type="button" class="btn" data-wallpaper>壁纸文件夹…</button></div></section>
    <section class="set-group" id="set-lan">${lanSectionHtml(null)}</section>
    <section class="set-group" id="set-editor">${extAppHtml('set-editor')}</section>
    <section class="set-group" id="set-viewer3d">${extAppHtml('set-viewer3d')}</section>
    ${restartSection()}`;
  const about = `
    <div class="about">
      <div class="about-name">ArtLoom <span class="muted small">版本 ${APP_VERSION}</span></div>
      <p>将自己的角色画成目标画风：保存角色卡、风格卡、提示词配方以及每次出图和评分，并按出图记录逐版改进；出过好图的配方，下次直接复制提示词就能用。</p>
      <dl>
        <dt>数据</dt><dd>保存在本机的数据文件夹中（角色卡、风格卡、配方、出图），不上传。默认是项目的 <code>data/</code>；如需更改位置（例如自己的私有 git 仓库）就在 <code>app/settings.local.json</code> 写 <code>dataDir</code>，或运行 <code>tools\\setup.ps1 -DataDir</code>。</dd>
        <dt>本地链接</dt><dd class="about-url" id="about-url">${aboutUrlHtml(aboutPortLast)}</dd>
        <dt>源代码</dt><dd><a href="https://github.com/RedCarpG/artloom-style-recipes" target="_blank" rel="noopener">github.com/RedCarpG/artloom-style-recipes</a>（MIT 许可）</dd>
        <dt>问 AI</dt><dd>${esc(cur.name)}：${esc(cur.how)}。它能看图、改卡片和配方，改过的文件可以一键撤销；${cur.id === 'codex' ? '只能改 data 文件夹，不能上网' : '不能运行命令、不能上网'}。</dd>
        <dt>写卡片的规则</dt><dd>项目 skill <code>recipes</code>、<code>character-design</code>（<code>.claude/skills/</code>）</dd>
        <dt>技术</dt><dd>基于 Node.js，无第三方依赖；页面是纯 HTML/JS。</dd>
      </dl>
      <p class="muted small">用法说明见项目里的 <code>README.md</code>。</p>
    </div>`;
  modal.innerHTML = `<div class="dlg form settings-dlg"><div class="dlg-head">${tabs}<button class="btn" data-close>关闭</button></div>
    ${tab === 'about' ? about : settings}</div>`;
  if (!modal.open) modal.showModal();
  modal.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => settingsDialog(b.dataset.tab));
  document.getElementById('restart-app')?.addEventListener('click', restartApp);
  modal.querySelector('[data-wallpaper]')?.addEventListener('click', wallpaperDialog);
  clearInterval(settingsDialog.poll);
  if (tab === 'about') return fillAboutUrl(seq);
  if (tab !== 'settings') return;
  bindAiSection(aiStatusLast || {});
  const still = () => seq === settingsDialog.seq && modal.open;
  modal.querySelector('[data-gomodels]').onclick = openModelSettings;
  bindNotifySection();
  for (const id of Object.keys(EXT_APPS)) bindExtApp(id, still); // external-edit.js
  bindLanSection(still);
  api('GET', '/api/draw/choices').catch(() => null).then(d => {
    if (!still()) return;
    const el = document.getElementById('set-models');
    if (!d) return el?.remove(); // 问不到（旧后台）就不显示这一块
    drawChoicesLast = d;
    if (el) { el.innerHTML = modelsLinkHtml(d); el.querySelector('[data-gomodels]').onclick = openModelSettings; }
  });
  // 两个一起问，谁先回来先填谁
  api('GET', '/api/cache').catch(() => null).then(caches => {
    if (!still()) return;
    const el = document.getElementById('set-cache');
    if (!caches) return el?.remove(); // 问不到就不显示这一块
    if (el) el.innerHTML = cacheSectionHtml(caches);
    bindCacheSection();
  });
  const st = await api('GET', '/api/ai/status').catch(() => ({})); // 问不到就不显示状态
  if (!still()) return;
  aiStatusLast = st;
  const box = document.getElementById('set-ai');
  if (box) {
    const hadFocus = box.contains(document.activeElement); // 焦点在单选上：换完放回选中的那个
    box.innerHTML = aiSectionHtml(st);
    if (hadFocus) box.querySelector('input:checked')?.focus();
  }
  bindAiSection(st);
}
// 「问 AI」用哪家：st 是 null（还没问到）时每家显示「正在查…」
function aiSectionHtml(st) {
  const cur = chatProvider();
  const badge = p => {
    if (!p.wired) return '';
    if (!st) return ' <span class="state-chip">查询中…</span>';
    const s = st[p.id];
    if (!s) return '';
    if (s.ready) return ' <span class="state-chip" data-state="on">可用</span>';
    if (s.installed) return ' <span class="state-chip" data-state="bad">未登录</span>';
    return ` <span class="state-chip" data-state="bad" title="本机上找不到 ${esc(p.name)}">未安装</span>`;
  };
  return `<h3 title="具体模型在「问 AI」对话框右上角选择，各服务分别记录。切换服务后，当前页面会新建对话并带入之前的内容。">${cineIcon('chat')}「问 AI」服务</h3>
      ${AI_PROVIDERS.map(p => `<label class="provider ${p.wired ? '' : 'off'}" title="${esc(p.how)}">
        <input type="radio" name="provider" value="${esc(p.id)}" ${p.id === cur.id ? 'checked' : ''} ${p.wired ? '' : 'disabled'}>
        <span><b>${esc(p.name)}</b>${p.wired ? badge(p) : ' <span class="state-chip">暂不支持</span>'}</span></label>${st?.[p.id]?.installed && !st[p.id].ready ? (p.id === 'codex' ? codexLoginBox(st.codex.login) : p.id === 'claude' ? claudeLoginBox(st.claude.login) : '') : ''}`).join('')}`;
}
function bindAiSection(st) {
  modal.querySelectorAll('input[name=provider]').forEach(x => x.onchange = () => {
    setChatProvider(x.value);
    const s = aiStatusLast?.[x.value];
    toast('问 AI 已切换为 ' + chatProvider().name + (s && !s.ready ? '（暂不能用，见上面的说明）' : ''));
    if (chatUi.open && !chatUi.busy) refreshChat();
  });
  const login = document.getElementById('codex-login');
  if (login) login.onclick = async () => {
    login.disabled = true; login.textContent = '正在要登录代码…';
    try { await api('POST', '/api/codex/login'); } catch (e) { toast(e.message); }
    settingsDialog('settings');
  };
  const copy = document.getElementById('codex-code-copy');
  if (copy) copy.onclick = () => navigator.clipboard.writeText(copy.dataset.code).then(() => toast('代码已复制'), () => toast('复制失败，请手动输入'));
  modal.querySelectorAll('[data-recheck]').forEach(b => b.onclick = () => settingsDialog('settings'));
  const cl = document.getElementById('claude-login');
  if (cl) cl.onclick = async () => {
    cl.disabled = true; cl.textContent = '正在打开登录网页…';
    try { await api('POST', '/api/claude/login'); } catch (e) { toast(e.message); }
    settingsDialog('settings');
  };
  const codeForm = document.getElementById('claude-code-form');
  if (codeForm) codeForm.onsubmit = async e => {
    e.preventDefault();
    try { await api('POST', '/api/claude/login/code', { code: codeForm.code.value }); toast('已提交代码，等待确认…'); } catch (err) { toast(err.message); }
  };
  // 等用户在网页上登录：每 3 秒问一次，哪家登录好了就刷新这个窗口
  clearInterval(settingsDialog.poll);
  const waiting = ['codex', 'claude'].filter(k => st[k]?.login && !st[k].login.error);
  if (waiting.length) settingsDialog.poll = setInterval(async () => {
    if (!modal.open || !modal.querySelector('.login-box.waiting')) return clearInterval(settingsDialog.poll);
    try {
      const now = await api('GET', '/api/ai/status');
      const done = waiting.find(k => now[k]?.ready);
      if (done) { clearInterval(settingsDialog.poll); toast(`${done === 'codex' ? 'Codex' : 'Claude'} 登录成功`); settingsDialog('settings'); if (chatUi.open && !chatUi.busy) refreshChat(); }
    } catch { /* 下次再问 */ }
  }, 3000);
}
// 「出图模型」：在「模型」页勾（models.js），这里只写用着几个、给个入口
function modelsLinkHtml(d) {
  const n = d?.choices?.filter(c => c.chosen).length;
  const word = !d ? '<span class="muted small">正在查…</span>' : !n ? '<span class="state-chip" data-state="bad" title="出图对话框会提示「未选择出图模型」：请至少启用一个">未选择任何模型</span>' : `<span class="muted small">${d.chosen == null ? '未设置，全部可用' : `用 ${n} 个`}</span>`;
  return `<div class="set-row"><h3 title="出图的下拉框里只列勾上的；在「模型」页勾">${cineIcon('image')}出图模型</h3>${word}<button type="button" class="btn" data-gomodels>前往模型页选择</button></div>`;
}
function bindCacheSection() {
  const clear = document.getElementById('cache-clear');
  if (clear) clear.onclick = async () => {
    clear.disabled = true; clear.textContent = '正在清理…';
    try {
      const r = await api('POST', '/api/cache/clear');
      toast(r.files ? `清理完成，释放 ${fmtBytes(r.freed)}` : '无需清理');
    } catch (e) { toast(e.message); }
    settingsDialog('settings');
  };
}
const fmtBytes = n => n >= 1 << 30 ? (n / (1 << 30)).toFixed(1) + ' GB' : n >= 1 << 20 ? (n / (1 << 20)).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
// 设置里的「缓存」：问 AI 看图、打分时现做的图，删了下次用到再做。caches 是 undefined（还在问）时先占个位
function cacheSectionHtml(caches) {
  if (!caches) return `<div class="set-row"><h3>${cineIcon('box')}缓存</h3><span class="muted small">正在算…</span></div>`;
  const total = caches.reduce((s, c) => s + c.bytes, 0);
  const tip = `「问 AI」看图、打分时现做的图，放在 data/.chat/：${caches.map(c => `${c.name} ${c.files} 个文件、${fmtBytes(c.bytes)}`).join('；')}。清理掉不影响配方和出图，下次用到再做，第一次会慢一点。对话记录和用量记录不会删。`;
  return `<div class="set-row" title="${esc(tip)}"><h3>${cineIcon('box')}缓存</h3><b>${total ? fmtBytes(total) : '没有'}</b>
    <button type="button" class="btn" id="cache-clear" ${total ? '' : 'disabled'}>清理</button></div>`;
}
// 设置里的「局域网访问」（后台 app/lan.mjs）：默认关；开了显示手机要打开的地址和口令
const LAN_TIP = '在手机、平板的浏览器中查看出图、挑选、评分和收藏，不能出图或更改设置。设备需与本机连接同一网络。首次开启时 Windows 防火墙可能询问，请允许专用网络';
function lanSectionHtml(d) {
  const chip = !d ? '<span class="muted small">查询中…</span>' : d.running ? '<span class="state-chip" data-state="on">已开启</span>'
    : d.on ? `<span class="state-chip" data-state="bad" title="${esc(d.problem)}">开启失败</span>` : '<span class="state-chip">未开启</span>';
  return `<div class="set-row"><h3 title="${esc(LAN_TIP)}">${cineIcon('phone')}局域网访问</h3>${chip}
      <button type="button" class="btn" data-lan ${d ? '' : 'disabled'}>${d?.on ? '关闭' : '开启…'}</button></div>
    ${d?.on && d.problem ? `<p class="warn small">${esc(d.problem)}</p>` : ''}
    ${d?.running ? `<dl class="lan-info"><dt>地址</dt><dd>${d.urls.map(u => `<code>${esc(u)}</code> <button type="button" class="btn" data-copy="${esc(u)}">复制</button>`).join('<br>') || '<span class="muted">未找到局域网地址，请检查网络连接</span>'}</dd>
      <dt>口令</dt><dd><code class="lan-code">${esc(d.code)}</code> <button type="button" class="btn" data-lanrenew title="已登录的设备都需要重新输入口令">更换</button></dd></dl>` : ''}`;
}
async function bindLanSection(still) {
  const el = document.getElementById('set-lan');
  const paint = d => {
    el.innerHTML = lanSectionHtml(d);
    const post = async body => { try { paint(await api('POST', '/api/lan', body)); } catch (e) { toast(e.message); } };
    el.querySelector('[data-lan]').onclick = async () => {
      if (d.on) return post({ on: false });
      if (await askConfirm('开启局域网访问？', '同一网络中知道口令的设备可以查看你的出图，并能挑选、评分和收藏。\n传输未加密，请仅在家庭等可信网络中开启，不要在公共 Wi-Fi 下使用。', { ok: '开启' })) post({ on: true });
    };
    el.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy).then(() => toast('已复制'), () => toast('复制失败，请手动输入')));
    const re = el.querySelector('[data-lanrenew]');
    if (re) re.onclick = () => post({ renew: true });
  };
  const d = await api('GET', '/api/lan').catch(() => null);
  if (!still() || !el.isConnected) return;
  if (d) paint(d); else el.remove(); // 旧后台没有这个接口
}
// 设置里的「出图完成时提醒」（notify.js）：开关存在这个浏览器的 localStorage；小标说现在用哪种方式提醒，弹不了的直接写怎么开启
const NOTIFY_CHIPS = {
  sys: ['系统通知', 'on', '完成后弹出系统通知，点击通知回到对应页面'],
  ask: ['未授权', '', '点击「试一下」，然后在浏览器的询问中选择「允许」'],
  blocked: ['页面内提醒', 'busy', '浏览器阻止了 ArtLoom 的通知，完成后改在页面右上角提醒'],
  page: ['页面内提醒', 'on', '当前窗口不支持系统通知，完成后在页面右上角提醒'],
};
// 浏览器的通知设置页：网页打不开这种地址，只能复制
const notifySetUrl = () => /firefox/i.test(navigator.userAgent) ? 'about:preferences#privacy' : `${/\bEdg\//.test(navigator.userAgent) ? 'edge' : 'chrome'}://settings/content/notifications`;
let notifyTried = false; // 刚发过测试通知：告诉没看到的人去哪查
function notifySectionHtml() {
  const on = notifyOn(), way = notifyWay();
  const tip = '页面不在前台（切换到其他窗口或最小化）时，出图、转换、试跑完成或失败会提醒，页面标题前也会显示「✓ 已完成」。此开关只在当前浏览器生效';
  const [word, st, why] = DEMO ? ['仅改标题', '', '演示版不弹出提醒'] : NOTIFY_CHIPS[way];
  const chip = on ? `<span class="state-chip" data-state="${st}" title="${esc(why)}">${word}</span>` : '';
  const test = on && !DEMO ? '<button type="button" class="btn" id="notify-test" title="发送一条测试提醒">试一下</button>' : '';
  const help = !on || DEMO ? '' : way === 'blocked' ? `<div class="notify-help"><b>开启系统通知</b><ol>
      <li><span>在浏览器地址栏打开 <code>${esc(notifySetUrl())}</code></span><button type="button" class="btn" id="notify-copy" title="复制设置页的地址">复制</button></li>
      <li><span>找到 <code>${esc(location.host)}</code>，改为「允许」</span></li></ol></div>`
    : way === 'page' && notifyHosted() ? '<p class="notify-help">ArtLoom 嵌在其他软件的窗口中，无法弹出系统通知。</p>'
    : way === 'sys' && notifyTried ? '<p class="notify-help">没有看到？请在 Windows「设置 › 系统 › 通知」中允许浏览器的通知，并关闭「请勿打扰」。</p>' : '';
  return `<div class="set-row"><h3 title="${esc(tip)}"><label class="check">${cineIcon('bell')}<span>出图完成时提醒</span><input type="checkbox" id="notify-on" ${on ? 'checked' : ''}></label></h3>${chip}${test}</div>${help}`;
}
function paintNotifySection() {
  const el = document.getElementById('set-notify');
  if (!el) return;
  el.innerHTML = notifySectionHtml();
  bindNotifySection();
}
let notifyWatched = false;
function bindNotifySection() {
  // 在浏览器设置里改了，这一行马上跟着变，不用刷新
  if (!DEMO && !notifyWatched) { notifyWatched = true; navigator.permissions?.query({ name: 'notifications' }).then(p => { p.onchange = paintNotifySection; }).catch(() => {}); }
  const box = document.getElementById('notify-on');
  if (box) box.onchange = async () => {
    setNotifyOn(box.checked);
    paintNotifySection();
    document.getElementById('notify-on')?.focus();
    if (box.checked) await askNotifyPerm(); // 打开开关是用户点的，这时候问授权浏览器才会好好弹框
  };
  const copy = document.getElementById('notify-copy');
  if (copy) copy.onclick = () => copyText(notifySetUrl()).then(() => { copy.textContent = '已复制'; }, () => { copy.textContent = '复制失败'; }); // 提示条会被设置窗口盖住，写在按钮上
  const t = document.getElementById('notify-test');
  if (t) t.onclick = async () => {
    await askNotifyPerm();
    notifyTried = notifyWay() === 'sys' && !!showSysNotify('出图完成会这样提醒', '点击通知回到 ArtLoom', null, noticeTry);
    if (!notifyTried) noticeTry();
    paintNotifySection();
    document.getElementById('notify-test')?.focus();
  };
}
// Claude 还没登录时的登录区：没开始 → 按钮；开始了 → 浏览器应该已经打开，给个备用网址和贴代码的框
function claudeLoginBox(l) {
  if (l?.url) return `<div class="login-box waiting">
    <div>浏览器中已打开 Claude 登录网页，请登录已订阅的 Claude 账号。如未打开，请点击：<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">登录网页</a></div>
    <form id="claude-code-form" class="code-form"><span class="muted small">如网页最后显示一段代码，请粘贴到此处：</span>
      <input name="code" autocomplete="off" spellcheck="false" placeholder="粘贴代码"><button class="btn small-btn">交给 Claude</button></form>
    <div class="muted small">登录成功后自动变为「可用」，如未更新请点击 <button type="button" class="btn small-btn" data-recheck>再看一下</button>。</div></div>`;
  return `<div class="login-box">${l?.error ? `<div class="warn">${esc(l.error)}</div>` : ''}
    <button type="button" class="btn small-btn" id="claude-login" title="打开 Claude 的登录网页。登录的是本机上的 Claude Code，命令行里的 claude 也会一起登录好">登录 Claude</button></div>`;
}
// Codex 还没登录时，选项下面的登录区：没开始 → 按钮；开始了 → 网址和一次性代码
function codexLoginBox(l) {
  if (l?.code) return `<div class="login-box waiting">
    <div>1. 打开 <a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.url)}</a>，登录你的 ChatGPT / OpenAI 账号</div>
    <div>2. 输入这个一次性代码（15 分钟内有效）：<code class="login-code">${esc(l.code)}</code>
      <button type="button" class="btn small-btn" id="codex-code-copy" data-code="${esc(l.code)}">复制</button></div>
    <div class="muted small">登录成功后自动变为「可用」，如未更新请点击 <button type="button" class="btn small-btn" data-recheck>再看一下</button>。这是 ArtLoom 单独用的登录，不影响本机其他 Codex。</div></div>`;
  return `<div class="login-box">${l?.error ? `<div class="warn">${esc(l.error)}</div>` : ''}
    <button type="button" class="btn small-btn" id="codex-login" title="获取一次性代码，在网页上输入即可登录。这是 ArtLoom 单独用的登录，不影响本机其他 Codex">登录 Codex</button></div>`;
}
document.getElementById('settings').onclick = () => settingsDialog();
// 别处（出图对话框的「去勾选」、设置）去「模型」页勾出图模型：关掉对话框，到第一段
const openModelSettings = () => {
  if (modal.open) modal.close();
  if (location.hash === '#/models') render(); else location.hash = '#/models';
  scrollTo(0, 0);
};
