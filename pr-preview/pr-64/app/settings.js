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
    <button class="btn" id="copy-url" data-url="${esc(url)}" title="复制这个地址，在别的浏览器里打开">复制</button>`;
}
async function fillAboutUrl(seq) {
  const paint = () => {
    const el = document.getElementById('about-url');
    if (!el) return;
    el.innerHTML = aboutUrlHtml(aboutPortLast);
    const b = document.getElementById('copy-url');
    if (b) b.onclick = () => copyText(b.dataset.url).catch(() => toast('复制不了，照着打一下'));
  };
  paint();
  if (DEMO) return;
  try { aboutPortLast = (await api('GET', '/api/version?quick=1')).port || null; } catch { /* 问不到就留着上次的 */ }
  if (seq !== settingsDialog.seq || !modal.open) return;
  if (!aboutPortLast) { const el = document.getElementById('about-url'); if (el) el.innerHTML = '<span class="muted">查不到</span>'; return; }
  paint();
}

// 设置对话框马上打开：AI 登录、缓存这两块先显示上次看到的（第一次是「正在查…」），问到了再填上，别的区块不等它们
let aiStatusLast = null; // 上次问到的 /api/ai/status
// focus: 'models' 打开后滚到「出图模型」那块（出图对话框里「去勾选」用）
async function settingsDialog(tab = 'settings', { focus } = {}) {
  const seq = settingsDialog.seq = (settingsDialog.seq || 0) + 1;
  const tabs = `<div class="tabs" role="tablist">${[['settings', '设置'], ['about', '关于']].map(([k, t]) =>
    `<button class="tab ${k === tab ? 'on' : ''}" role="tab" aria-selected="${k === tab}" data-tab="${k}">${t}</button>`).join('')}</div>`;
  const cur = chatProvider();
  const settings = `
    <section class="set-group" id="set-ai">${aiSectionHtml(aiStatusLast)}</section>
    <section class="set-group" id="set-models">${modelsSectionHtml(drawChoicesLast)}</section>
    <section class="set-group" id="set-cache">${cacheSectionHtml(undefined)}</section>
    <section class="set-group" id="set-notify">${notifySectionHtml()}</section>
    ${restartSection()}`;
  const about = `
    <div class="about">
      <div class="about-name">ArtLoom <span class="muted small">版本 ${APP_VERSION}</span></div>
      <p>把自己的角色画成想要的画风：角色卡、风格卡、提示词配方和每次出图、打分都存下来，按出图记录一版版改；出过好图的配方，下次直接复制提示词就能用。</p>
      <dl>
        <dt>数据</dt><dd>都在本机的数据文件夹里（角色卡、风格卡、配方、出图），不上传。默认是项目的 <code>data/</code>；想放别处（比如自己的私有 git 仓库）就在 <code>app/settings.local.json</code> 写 <code>dataDir</code>，或运行 <code>tools\\setup.ps1 -DataDir</code>。</dd>
        <dt>本地链接</dt><dd class="about-url" id="about-url">${aboutUrlHtml(aboutPortLast)}</dd>
        <dt>源代码</dt><dd><a href="https://github.com/RedCarpG/artloom-style-recipes" target="_blank" rel="noopener">github.com/RedCarpG/artloom-style-recipes</a>（MIT 许可）</dd>
        <dt>问 AI</dt><dd>${esc(cur.name)}：${esc(cur.how)}。它能看图、改卡片和配方，改过的文件可以一键撤销；${cur.id === 'codex' ? '只能改 data 文件夹，不能上网' : '不能运行命令、不能上网'}。</dd>
        <dt>写卡片的规则</dt><dd>项目 skill <code>recipes</code>、<code>character-design</code>（<code>.claude/skills/</code>）</dd>
        <dt>技术</dt><dd>Node.js 小应用，不装别的包；页面是纯 HTML/JS。</dd>
      </dl>
      <p class="muted small">用法说明见项目里的 <code>README.md</code>。</p>
    </div>`;
  modal.innerHTML = `<div class="dlg form settings-dlg"><div class="dlg-head">${tabs}<button class="btn" data-close>关闭</button></div>
    ${tab === 'about' ? about : settings}</div>`;
  if (!modal.open) modal.showModal();
  modal.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => settingsDialog(b.dataset.tab));
  document.getElementById('restart-app')?.addEventListener('click', restartApp);
  clearInterval(settingsDialog.poll);
  if (tab === 'about') return fillAboutUrl(seq);
  if (tab !== 'settings') return;
  bindAiSection(aiStatusLast || {});
  const still = () => seq === settingsDialog.seq && modal.open;
  bindModelsSection();
  bindNotifySection();
  if (focus === 'models') document.getElementById('set-models')?.scrollIntoView({ block: 'start' });
  refreshModelsSection(still);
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
    if (s.ready) return ' <span class="state-chip" data-state="on">能用</span>';
    if (s.installed) return ' <span class="state-chip" data-state="bad">没登录</span>';
    return ` <span class="state-chip" data-state="bad" title="这台电脑上找不到 ${esc(p.name)}">没装</span>`;
  };
  return `<h3 title="具体用哪个模型，在「问 AI」对话框右上角选，每家分开记。换一家时，当前这页会开新对话，之前说的话会带过去。">「问 AI」用哪家</h3>
      ${AI_PROVIDERS.map(p => `<label class="provider ${p.wired ? '' : 'off'}" title="${esc(p.how)}">
        <input type="radio" name="provider" value="${esc(p.id)}" ${p.id === cur.id ? 'checked' : ''} ${p.wired ? '' : 'disabled'}>
        <span><b>${esc(p.name)}</b>${p.wired ? badge(p) : ' <span class="state-chip">暂不支持</span>'}</span></label>${st?.[p.id]?.installed && !st[p.id].ready ? (p.id === 'codex' ? codexLoginBox(st.codex.login) : p.id === 'claude' ? claudeLoginBox(st.claude.login) : '') : ''}`).join('')}`;
}
function bindAiSection(st) {
  modal.querySelectorAll('input[name=provider]').forEach(x => x.onchange = () => {
    setChatProvider(x.value);
    const s = aiStatusLast?.[x.value];
    toast('问 AI 换成了 ' + chatProvider().name + (s && !s.ready ? '（还不能用，见上面的说明）' : ''));
    if (chatUi.open && !chatUi.busy) refreshChat();
  });
  const login = document.getElementById('codex-login');
  if (login) login.onclick = async () => {
    login.disabled = true; login.textContent = '正在要登录代码…';
    try { await api('POST', '/api/codex/login'); } catch (e) { toast(e.message); }
    settingsDialog('settings');
  };
  const copy = document.getElementById('codex-code-copy');
  if (copy) copy.onclick = () => navigator.clipboard.writeText(copy.dataset.code).then(() => toast('代码复制好了'), () => toast('复制不了，照着打一下'));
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
    try { await api('POST', '/api/claude/login/code', { code: codeForm.code.value }); toast('代码交给 Claude 了，等它确认…'); } catch (err) { toast(err.message); }
  };
  // 等用户在网页上登录：每 3 秒问一次，哪家登录好了就刷新这个窗口
  clearInterval(settingsDialog.poll);
  const waiting = ['codex', 'claude'].filter(k => st[k]?.login && !st[k].login.error);
  if (waiting.length) settingsDialog.poll = setInterval(async () => {
    if (!modal.open || !modal.querySelector('.login-box.waiting')) return clearInterval(settingsDialog.poll);
    try {
      const now = await api('GET', '/api/ai/status');
      const done = waiting.find(k => now[k]?.ready);
      if (done) { clearInterval(settingsDialog.poll); toast(`${done === 'codex' ? 'Codex' : 'Claude'} 登录好了`); settingsDialog('settings'); if (chatUi.open && !chatUi.busy) refreshChat(); }
    } catch { /* 下次再问 */ }
  }, 3000);
}
// ---------- 出图模型：这台电脑用哪些（app/settings.local.json 的 models，和 tools\setup.ps1 -ChooseModels 写的是同一项） ----------
// 勾上、取消马上存（POST /api/draw/choices），出图对话框马上换，不用重启。本地模型的状态后台一起给；即梦的状态问 /api/credits（要几秒，先显示「查询中…」）
let drawChoicesLast = null; // 上次问到的 /api/draw/choices
async function refreshModelsSection(still = () => modal.open, fresh = false) {
  const [d, cr] = await Promise.all([api('GET', '/api/draw/choices').catch(() => null),
    api('GET', '/api/credits?tool=jimeng' + (fresh ? '&fresh=1' : '')).catch(() => null)]);
  if (cr?.tools) for (const c of cr.tools) creditsLast[c.id] = c; // 顶栏「出图工具」菜单也用这份
  if (!still()) return;
  const el = document.getElementById('set-models');
  if (!d) { drawChoicesLast = null; return el?.remove(); } // 问不到（演示版、旧后台）就不显示这一块
  drawChoicesLast = d;
  paintModelsSection();
}
function paintModelsSection() {
  const el = document.getElementById('set-models');
  if (!el) return;
  const focus = document.activeElement?.dataset?.pickmodel; // 焦点在勾选框上：重画后放回去
  el.innerHTML = modelsSectionHtml(drawChoicesLast);
  if (focus) el.querySelector(`[data-pickmodel="${CSS.escape(focus)}"]`)?.focus();
  bindModelsSection();
}
const SETUP_CMD_TIP = '命令行也能选：tools\\setup.ps1 -ChooseModels（还会装好它要的东西）';
// 即梦（在线模型）的状态：/api/credits 给的那一项（topbar.js 的 creditsLast）
function jimengChoiceState() {
  const c = creditsLast.jimeng;
  if (jmLogin && !jmLogin.msg) return '<span class="state-chip" data-state="starting" title="已在浏览器打开即梦的授权页，确认后这里会变成「能用」（最多等 5 分钟）">等你确认…</span>';
  if (DEMO) return '<span class="state-chip" title="演示版查不了即梦">演示版</span>';
  if (!c || (c.refreshing && !c.state)) return '<span class="state-chip">查询中…</span>';
  if (c.state === 'ok') return `<span class="state-chip" data-state="on" title="ArtLoom 这边的即梦登录着">能用</span><span class="muted small">剩 <b>${esc(c.available)}</b></span>`;
  if (c.state === 'login') return `<span class="state-chip" data-state="bad" title="${esc((jmLogin?.msg ? jmLogin.msg + '。' : '') + 'ArtLoom 这边的即梦还没登录：点「登录」，在浏览器里确认一下。在 Claude 会话里登录的即梦 ArtLoom 看不到；也可以在普通 PowerShell 里登录')}">没登录</span>`;
  if (c.state === 'nocli') return '<span class="state-chip" data-state="bad" title="这台电脑没装即梦 CLI：双击 安装作图环境.cmd，选上即梦；装好点 ↻ 重新查">没装 CLI</span>';
  return `<span class="state-chip" data-state="bad" title="${esc(c.error || '查不到即梦的状态')}">查不到</span>`;
}
function modelsSectionHtml(d) {
  const head = extra => `<div class="set-row"><h3 title="出图对话框（角色页「生成…」、配方页的出图）只列勾上的。勾上、取消马上生效，不用重启。不能用的也能勾，小标说缺什么。${esc(SETUP_CMD_TIP)}">出图模型</h3>${extra}</div>`;
  if (!d) return head('<span class="muted small">正在查…</span>');
  const n = d.choices.filter(c => c.chosen).length;
  const note = d.chosen == null ? '<span class="muted small" title="还没在这里或 setup.ps1 里选过：全都列在出图对话框里。勾掉不用的就只列剩下的">还没选过，全都能用</span>'
    : !n ? '<span class="state-chip" data-state="bad" title="出图对话框会报「还没选出图模型」：至少勾一个">一个都没选</span>' : '';
  const row = c => {
    let chip, act = '';
    if (c.engine === 'jimeng') {
      chip = jimengChoiceState();
      const st = creditsLast.jimeng?.state;
      if (st === 'login' && !(jmLogin && !jmLogin.msg)) act = '<button type="button" class="btn small-btn" data-modellogin title="在浏览器里打开即梦的授权页，确认后 ArtLoom 就能用即梦出图">登录</button>';
      else if (st && st !== 'ok') act = '<button type="button" class="icon-link" data-modelrecheck title="重新查">↻</button>';
    } else if (c.status) {
      chip = `<span class="state-chip" data-state="${c.status.state === 'on' ? 'on' : 'bad'}" title="${esc(c.status.why || '')}">${esc(c.status.text)}</span>`;
      if (c.status.state !== 'on') act = '<a class="small" href="#/models" data-close title="在「模型」页看这个方案缺什么、去哪下">去模型页</a>';
    } else chip = '';
    return `<div class="model-pick"><label><input type="checkbox" data-pickmodel="${esc(c.id)}" ${c.chosen ? 'checked' : ''}>
      <span class="model-pick-name">${esc(modelLabel(c))}</span></label>${chip}<span class="model-pick-act">${act}</span></div>`;
  };
  const groups = ['local', 'online'].map(k => {
    const g = d.choices.filter(c => c.kind === k);
    return g.length ? `<div class="model-pick-group" title="${esc(d.kinds?.[k]?.hint || '')}">${esc(d.kinds?.[k]?.name || kindName(k))}</div>${g.map(row).join('')}` : '';
  }).join('');
  return head(note) + (groups || '<p class="muted small">没有能选的出图模型。</p>');
}
function bindModelsSection() {
  const box = document.getElementById('set-models');
  if (!box) return;
  box.querySelectorAll('[data-pickmodel]').forEach(x => x.onchange = async () => {
    const ids = [...box.querySelectorAll('[data-pickmodel]:checked')].map(i => i.dataset.pickmodel);
    box.querySelectorAll('[data-pickmodel]').forEach(i => i.disabled = true);
    try {
      const d = await api('POST', '/api/draw/choices', { models: ids });
      drawChoicesLast = d;
      drawModelsCache = null; // 出图对话框下次重新要列表（sheets.js）
      const c = d.choices.find(y => y.id === x.dataset.pickmodel);
      toast(`${x.checked ? '用' : '不用'}「${c?.name || x.dataset.pickmodel}」了${x.checked && c?.status?.state === 'bad' ? `（现在还不能出：${c.status.text}）` : ''}`);
      if (x.checked && c?.engine === 'jimeng' && !creditsLast.jimeng) refreshModelsSection();
    } catch (e) { toast(e.message); }
    paintModelsSection();
  });
  const re = box.querySelector('[data-modelrecheck]');
  if (re) re.onclick = () => { re.classList.add('spin'); refreshModelsSection(undefined, true); };
  const li = box.querySelector('[data-modellogin]');
  if (li) li.onclick = async () => {
    const p = jimengMenuLogin(); // 顶栏「出图工具」菜单的登录（topbar.js）：开授权页、等确认、重查积分
    paintModelsSection();
    await p;
    if (modal.open) paintModelsSection();
  };
}

function bindCacheSection() {
  const clear = document.getElementById('cache-clear');
  if (clear) clear.onclick = async () => {
    clear.disabled = true; clear.textContent = '正在清理…';
    try {
      const r = await api('POST', '/api/cache/clear');
      toast(r.files ? `清理好了，腾出 ${fmtBytes(r.freed)}` : '没有要清理的');
    } catch (e) { toast(e.message); }
    settingsDialog('settings');
  };
}
const fmtBytes = n => n >= 1 << 30 ? (n / (1 << 30)).toFixed(1) + ' GB' : n >= 1 << 20 ? (n / (1 << 20)).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
// 设置里的「缓存」：问 AI 看图、打分时现做的图，删了下次用到再做。caches 是 undefined（还在问）时先占个位
function cacheSectionHtml(caches) {
  if (!caches) return '<div class="set-row"><h3>缓存</h3><span class="muted small">正在算…</span></div>';
  const total = caches.reduce((s, c) => s + c.bytes, 0);
  const tip = `「问 AI」看图、打分时现做的图，放在 data/.chat/：${caches.map(c => `${c.name} ${c.files} 个文件、${fmtBytes(c.bytes)}`).join('；')}。清理掉不影响配方和出图，下次用到再做，第一次会慢一点。对话记录和用量记录不会删。`;
  return `<div class="set-row" title="${esc(tip)}"><h3>缓存</h3><b>${total ? fmtBytes(total) : '没有'}</b>
    <button type="button" class="btn" id="cache-clear" ${total ? '' : 'disabled'}>清理</button></div>`;
}
// 设置里的「出图完成时提醒」（notify.js）：开关存在这个浏览器的 localStorage；小标说系统通知现在能不能弹
function notifySectionHtml() {
  const on = notifyOn(), perm = notifyPerm();
  const tip = '页面不在前台（切到别的窗口、最小化）时，出图、转换、试跑做完或没出成：标题前加「✓ 出好了」，再弹一条系统通知，点通知回到那一页。开关只记在这个浏览器里';
  let chip = '';
  if (on && perm === 'unsupported') chip = `<span class="state-chip" title="${DEMO ? '演示版不弹系统通知' : '这个浏览器弹不了系统通知'}，只在标题前加「✓ 出好了」">只改标题</span>`;
  else if (on && perm === 'denied') chip = `<span class="state-chip" data-state="bad" title="${esc(`浏览器挡住了这个网页的通知。Edge：打开 edge://settings/content/notifications（Chrome 是 chrome://settings/content/notifications），把 ${location.host} 从「阻止」里删掉，回来刷新页面。标题前的「✓ 出好了」照常有`)}">浏览器不让弹通知</span>`;
  else if (on && perm === 'default') chip = '<span class="state-chip" title="第一次要提醒时浏览器会问一次能不能弹通知；点「试一下」现在就问">还没允许</span>';
  else if (on && perm === 'granted') chip = '<span class="state-chip" data-state="on" title="系统通知能弹">能用</span>';
  const test = on && perm !== 'unsupported' && perm !== 'denied' ? '<button type="button" class="btn" id="notify-test" title="现在弹一条试试（还没允许的话浏览器会先问）">试一下</button>' : '';
  return `<div class="set-row"><h3 title="${esc(tip)}"><label class="check"><input type="checkbox" id="notify-on" ${on ? 'checked' : ''}> 出图完成时提醒</label></h3>${chip}${test}</div>`;
}
function paintNotifySection() {
  const el = document.getElementById('set-notify');
  if (!el) return;
  el.innerHTML = notifySectionHtml();
  bindNotifySection();
}
function bindNotifySection() {
  const box = document.getElementById('notify-on');
  if (box) box.onchange = async () => {
    setNotifyOn(box.checked);
    paintNotifySection();
    document.getElementById('notify-on')?.focus();
    if (box.checked) await askNotifyPerm(); // 打开开关是用户点的，这时候问授权浏览器才会好好弹框
  };
  const t = document.getElementById('notify-test');
  if (t) t.onclick = async () => {
    if (await askNotifyPerm() !== 'granted') return paintNotifySection();
    showSysNotify('出图完成会这样提醒', '点这条通知回到 ArtLoom');
  };
}
// Claude 还没登录时的登录区：没开始 → 按钮；开始了 → 浏览器应该已经打开，给个备用网址和贴代码的框
function claudeLoginBox(l) {
  if (l?.url) return `<div class="login-box waiting">
    <div>浏览器里应该已经打开了 Claude 的登录网页，登录你的 Claude 账号（用订阅的那个）。没看到的话点这里打开：<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">登录网页</a></div>
    <form id="claude-code-form" class="code-form"><span class="muted small">网页最后给了一段代码的话，贴在这里：</span>
      <input name="code" autocomplete="off" spellcheck="false" placeholder="粘贴代码"><button class="btn small-btn">交给 Claude</button></form>
    <div class="muted small">登录好了这里会自动变成「能用」，没变就点 <button type="button" class="btn small-btn" data-recheck>再看一下</button>。</div></div>`;
  return `<div class="login-box">${l?.error ? `<div class="warn">${esc(l.error)}</div>` : ''}
    <button type="button" class="btn small-btn" id="claude-login" title="打开 Claude 的登录网页。登录的是这台电脑上的 Claude Code，命令行里的 claude 也会一起登录好">登录 Claude</button></div>`;
}
// Codex 还没登录时，选项下面的登录区：没开始 → 按钮；开始了 → 网址和一次性代码
function codexLoginBox(l) {
  if (l?.code) return `<div class="login-box waiting">
    <div>1. 打开 <a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.url)}</a>，登录你的 ChatGPT / OpenAI 账号</div>
    <div>2. 输入这个一次性代码（15 分钟内有效）：<code class="login-code">${esc(l.code)}</code>
      <button type="button" class="btn small-btn" id="codex-code-copy" data-code="${esc(l.code)}">复制</button></div>
    <div class="muted small">登录好了这里会自动变成「能用」，没变就点 <button type="button" class="btn small-btn" data-recheck>再看一下</button>。这是 ArtLoom 单独用的登录，你自己的 Codex 不受影响。</div></div>`;
  return `<div class="login-box">${l?.error ? `<div class="warn">${esc(l.error)}</div>` : ''}
    <button type="button" class="btn small-btn" id="codex-login" title="拿一个一次性代码，在网页上输入就登录好了。这是 ArtLoom 单独用的登录，你自己的 Codex 不受影响">登录 Codex</button></div>`;
}
document.getElementById('settings').onclick = () => settingsDialog();
// 别处（出图对话框）指到设置里的「出图模型」
const openModelSettings = () => settingsDialog('settings', { focus: 'models' });
