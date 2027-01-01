// ArtLoom 前端 · 模型页：模型档案、本机 ComfyUI 面板、即梦登录、装好了没有、ComfyUI 工作流
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 模型：模型档案（data/models）、用它出过的图、本机 ComfyUI ----------
// 推荐、示例的排前面，可选、试验性其次，即将下线的放最后（数据文件夹里旧档案写的「在用」「候选」照样认）
const statusRank = s => { s = String(s || '推荐'); return isRecommended(s) ? 0 : s.startsWith('即将下线') ? 2 : 1; };
const isModel = (m, name) => !!name && [m.id, m.name, ...(m.aliases || [])].some(n => normName(n) === normName(name));
// 用这个模型出过的图（按出图记录里记的模型算，旧图按 run.comfy、run.model、这一版设置推）：[{ r, x, main }]
// 均分只算照方案出的（模型 + 方案挂的 LoRA 和强度，和配方页「这一版设置的那组」一个算法，model-ref.js 的 howKey），
// 免得在配方里试过的别的 LoRA、强度把这个模型的分拉低（设计文档第三节「平均分怎么不混」）
function modelStats(m) {
  const runs = [], mainKey = howKey(modelHowOf(m.id, LIB.models || []));
  for (const r of LIB.recipes || []) for (const x of r.runs || []) {
    const h = runGroupHow(x, byId(r.versions || [], x.version), LIB.models || []);
    if (h.model === m.id) runs.push({ r, x, main: howKey(h) === mainKey });
  }
  return { runs, recipes: new Set(runs.map(({ r }) => r.id)).size, avg: avgOfRuns(runs.filter(it => it.main).map(it => it.x)) };
}
const avgOfRuns = rs => { const s = scoredRuns(rs).map(runScore).filter(v => v != null); return s.length ? (s.reduce((a, b) => a + b, 0) / s.length).toFixed(1) : null; };
const modelStatusTag = m => { const s = m.status || '推荐'; return `<span class="tag ${isRecommended(s) ? 'ok' : s.startsWith('即将下线') ? 'bad-tag' : ''}">${esc(s)}</span>`; };
const runImg = ({ r, x }) => dataUrl(`${r._dir}/${x.file}`);
// 「模型」页的 ComfyUI 位置：开没开、显卡、启动关闭都在顶栏「模型与服务」里，这里只管 ComfyUI 装在哪（模型文件就在它下面的 ComfyUI\models）。
// 不去问 ComfyUI 开没开，只读本机设置（GET /api/comfy/home）；选好文件夹存进 app/settings.local.json 的 comfyHome
// ComfyUI 文件夹下的 ComfyUI\models：按 home 里用的分隔符拼（Windows 是 \，别的系统是 /），末尾的分隔符不重复
const comfyModelsDir = home => { const sep = /\\/.test(home) || !home.includes('/') ? '\\' : '/'; return home.replace(/[\\/]+$/, '') + sep + 'ComfyUI' + sep + 'models'; };
function comfyHomePanelHtml(h) {
  if (!h) return '<div class="panel comfy-panel"><div class="panel-head"><h2>位置和端口</h2></div><p class="muted small">读取中…</p></div>';
  const where = h.home ? esc(h.home) : '<span class="warn">未找到</span>';
  const src = h.setting ? '本机设置指定' : h.home ? '自动找到的' : '';
  return `<div class="panel comfy-panel"><div class="panel-head"><h2>位置和端口 <span class="muted small">${src}</span></h2>
    <span class="set-acts"><button class="btn" data-comfyhome="pick" title="便携版选择包含 ComfyUI 和 python_embeded 的文件夹，桌面版选择包含 ComfyUI 和 standalone-env 的文件夹，其他装法选择包含 main.py 和 venv 的文件夹">选择文件夹…</button>${h.setting ? ' <button class="btn" data-comfyhome="auto" title="取消指定位置，恢复自动查找">恢复自动查找</button>' : ''}</span></div>
    <div class="kv"><span><b>文件夹</b>${where}</span>${h.home ? `<span><b>模型文件</b>${esc(comfyModelsDir(h.home))}</span>` : ''}${h.port ? `<span title="${esc(comfyPortTip(h))}"><b>端口</b>${esc(String(h.port))}${h.portSetting ? ' <span class="muted small">本机设置指定</span>' : ''} <button class="btn small-btn" data-comfyport>更改端口…</button></span>` : ''}</div>
    <p class="muted small" title="${esc(comfyAutoText(comfyDotLast))}">查看状态、启动、释放显存和关闭，请使用顶栏「模型与服务」。</p></div>`;
}
// 端口那一项的悬停说明：为什么会换、换了什么时候生效
const comfyPortTip = h => `ArtLoom 启动 ComfyUI 时用这个端口（--port），连的地址是 ${h.url}。`
  + `Windows 有时会把一段端口预留掉（winnat），默认的 ${h.defaultPort} 被预留时 ArtLoom 会自动换一个并记下来。`
  + '改了以后下次启动 ComfyUI 生效；当前运行中的请先在顶栏「模型与服务」里关掉。';
let comfyHomeInfo = null;
async function pickComfyHome() {
  let home = '';
  try { home = (await api('POST', '/api/pick-folder', { description: '选择 ComfyUI 的文件夹' })).path; } catch (e) { toast(e.message); }
  if (home) await setComfyHome(home);
}
async function setComfyHome(home) {
  try { comfyHomeInfo = await api('POST', '/api/comfy/home', { home }); toast(home ? 'ComfyUI 位置已保存' : '已恢复自动查找'); }
  catch (e) { return toast(e.message); }
  paintComfyPanel(); pollComfyDot(); refreshModelsSection(); loadLocalSetup(); // 换了位置，能用的模型、缺的文件都变了
}
async function paintComfyPanel() {
  const el = view.querySelector('.comfy-panel');
  if (!el) return;
  if (!comfyHomeInfo) { el.outerHTML = comfyHomePanelHtml(null); try { comfyHomeInfo = await api('GET', '/api/comfy/home'); } catch (e) { toast(e.message); comfyHomeInfo = { home: '' }; } }
  const cur = view.querySelector('.comfy-panel');
  if (!cur) return;
  cur.outerHTML = comfyHomePanelHtml(comfyHomeInfo);
  paintModelSums();
  view.querySelectorAll('[data-comfyhome]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    if (b.dataset.comfyhome === 'pick') await pickComfyHome(); else await setComfyHome('');
    b.disabled = false;
  });
  const pb = view.querySelector('[data-comfyport]');
  if (pb) pb.onclick = async () => {
    const h = comfyHomeInfo;
    const fd = await askForm('ComfyUI 端口', `<label>端口<input name="port" type="number" min="1024" max="65535" value="${esc(String(h.portSetting || ''))}" placeholder="${esc(String(h.defaultPort))}"></label>`
      + `<p class="muted small">留空则使用默认值 ${esc(String(h.defaultPort))}。下次启动 ComfyUI 生效。</p>`);
    if (!fd) return;
    const port = String(fd.get('port') || '').trim();
    try { comfyHomeInfo = await api('POST', '/api/comfy/port', { port }); toast(port ? `ComfyUI 端口改成 ${comfyHomeInfo.port}` : '已恢复默认端口'); }
    catch (e) { toast(e.message); }
    paintComfyPanel(); pollComfyDot();
  };
}

// 「资源占用」：本机出图占多少显存、占多久（GET / POST /api/comfy/resource），改了马上存
async function loadComfyRes() {
  try { paintComfyRes(await api('GET', '/api/comfy/resource')); } catch { document.getElementById('comfy-res')?.remove(); } // 旧后台没有这个接口
}
function paintComfyRes(d) {
  const el = document.getElementById('comfy-res');
  if (!el) return;
  const focus = document.activeElement?.dataset?.res;
  // 设置文件里手写的别的数也列出来，不然下拉框会显示成别的
  const sel = (key, cur, list, word) => `<select data-res="${key}">${[...new Set([...list, cur])].sort((a, b) => (a || (key === 'reserveGB' ? 0 : 1e9)) - (b || (key === 'reserveGB' ? 0 : 1e9)))
    .map(n => `<option value="${n}" ${n === cur ? 'selected' : ''}>${word(n)}</option>`).join('')}</select>`;
  const g = d.gpu, size = n => (n / 2 ** 30).toFixed(1).replace(/\.0$/, '');
  el.innerHTML = `<div class="panel-head"><h2>资源占用 ${g ? `<span class="muted small" title="所有程序合计，打开本页时读取">显存已用 ${size(g.used)} / ${size(g.total)} GB</span>` : ''}</h2></div>
    <div class="res-rows">
      <label title="为游戏、浏览器等其他程序预留显存。预留越多，出图越慢，占用内存越多；下次启动 ComfyUI 时生效"><span>为其他程序预留显存</span>${sel('reserveGB', d.reserveGB, [0, 1, 2, 3, 4], n => n ? n + ' GB' : '不预留')}</label>
      <label title="ComfyUI 保持运行；下次首张需重新读取模型，耗时较长"><span>空闲后释放显存</span>${sel('freeMinutes', d.freeMinutes, [2, 5, 10, 20, 0], n => n ? n + ' 分钟' : '不自动释放')}</label>
      <label title="下次出图时自动启动，约需 1～2 分钟"><span>空闲后关闭 ComfyUI</span>${sel('stopMinutes', d.stopMinutes, [15, 30, 60, 120, 0], n => n ? n + ' 分钟' : '不自动关闭')}</label>
      <label title="显卡正被游戏等程序占用时，出图前先询问。仅支持 NVIDIA 显卡"><span>显卡被占用时提醒</span><input type="checkbox" data-res="gpuCheck" ${d.gpuCheck ? 'checked' : ''}></label>
    </div>`;
  if (focus) el.querySelector(`[data-res="${focus}"]`)?.focus();
  el.querySelectorAll('[data-res]').forEach(x => x.onchange = async () => {
    const k = x.dataset.res;
    try {
      d = await api('POST', '/api/comfy/resource', { [k]: k === 'gpuCheck' ? x.checked : Number(x.value) });
      toast(k === 'reserveGB' ? '已保存，下次启动 ComfyUI 时生效' : '已保存');
    } catch (e) { toast(e.message); }
    paintComfyRes(d); pollComfyDot();
  });
}

// 「模型」页和顶栏菜单里那段说明：没开会自动开、闲着会自动释放和关掉、在哪改
const hhmm = t => new Date(t).toTimeString().slice(0, 5);
function comfyAutoText(c) {
  const free = c?.idleFreeMinutes, stop = c?.idleStopMinutes;
  const last = [c?.autoFreedAt && `上次自动释放是 ${hhmm(c.autoFreedAt)}`, c?.autoStoppedAt && `上次自动关是 ${hhmm(c.autoStoppedAt)}`].filter(Boolean).join('，');
  const auto = [free && `闲 ${free} 分钟释放显存和内存（程序保持运行，下次首张稍慢）`, stop && `闲 ${stop} 分钟关闭程序（下次出图时自动启动）`].filter(Boolean);
  return '出图时（配方页、设定图、修手修脸、出图命令）未运行时自动在后台启动，约需 1～2 分钟。占用几 GB 显存和十几 GB 内存，' +
    (auto.length ? `空闲时自动释放：${auto.join('；')}。在 ComfyUI 网页中出图也计为使用中。` : '现在设成了闲着也不自动收。') +
    `时间在「模型」页「ComfyUI」标签的「资源占用」中修改。${last ? last + '。' : ''}不出图了也可以马上「释放显存」或「关闭 ComfyUI」。`;
}

// 模型的出图工具（LIB.tools，见 app/tools.mjs）：按档案 tool 的名字或别名认，认不出返回 null
const toolOfModel = m => { const k = String(m?.tool || '').trim().toLowerCase(); return k ? (LIB.tools || []).find(t => [t.id, t.name, ...(t.aliases || [])].some(a => String(a).toLowerCase() === k)) || null : null; };
// 配方用的在线工具：先看这一版模型的档案，再看配方写的出图工具；本地模型（ComfyUI）不算
const toolOfRecipe = (r, prof) => { const k = normName(r.target); const t = toolOfModel(prof) || (LIB.tools || []).find(t => [t.id, t.name, ...(t.aliases || [])].some(a => normName(a) === k)); return t?.kind === 'online' && !prof?.comfy?.workflow ? t : null; };
const kindName = k => LIB.kinds?.[k]?.name || (k === 'local' ? '本地模型' : '在线模型');
// 能不能用出图命令直接出：本机的要有 ComfyUI 工作流；在线的要它的工具接了出图命令（现在是即梦）
const canDraw = m => m.comfy?.workflow ? 'comfyui' : m._kind === 'online' && toolOfModel(m)?.draw ? toolOfModel(m).draw : '';

// ---------- 模型页：先看现在能用哪些、各适合做什么，再加新的，最后才是设置 ----------
// 分四页：我的模型（一张卡一个本地模型、一家在线服务，点开看它有哪些模型）、添加本地模型、花费、ComfyUI
// 勾选存 app/settings.local.json 的 models（和 tools\\setup.ps1 -ChooseModels 同一项），勾上、取消马上存（POST /api/draw/choices），不用重启。
// 本地模型的状态后台一起给；即梦的状态问 /api/credits（要几秒，先显示「查询中…」）
let apiKeyOpen = ''; // 正在填哪一家在线接口的 key
let drawChoicesLast = null; // 上次问到的 /api/draw/choices
const SETUP_CMD_TIP = '也可通过命令行设置：tools\\setup.ps1 -ChooseModels（会同时安装所需组件）';
async function refreshModelsSection(fresh = false) {
  const [d, cr] = await Promise.all([api('GET', '/api/draw/choices').catch(() => null),
    api('GET', '/api/credits?tool=jimeng' + (fresh ? '&fresh=1' : '')).catch(() => null)]);
  if (cr?.tools) for (const c of cr.tools) creditsLast[c.id] = c; // 顶栏「模型与服务」菜单也用这份
  drawChoicesLast = d; // 问不到（旧后台）：照样列模型，只是没有「用」
  paintModelsSection();
}
function paintModelsSection() {
  if (paintModelsSection.seen !== drawChoicesLast) { if (paintModelsSection.seen) loadServices(); paintModelsSection.seen = drawChoicesLast; } // 启用、登录、密钥变了：菜单跟着变（topbar.js）
  const el = document.getElementById('ml-use');
  if (!el) return;
  const was = document.activeElement, by = el.contains(was) && ['pickmodel', 'picksite', 'svclogin', 'apikey'].find(k => was.dataset[k]), focus = by && was.dataset[by]; // 焦点在勾选框、登录、填密钥上：重画后放回去
  el.innerHTML = useModelsHtml(drawChoicesLast);
  if (focus) el.querySelector(`[data-${by}="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  bindModelsSection();
}
// 即梦（在线模型）的状态：/api/credits 给的那一项（topbar.js 的 creditsLast）
function jimengChoiceState() {
  const c = creditsLast.jimeng;
  if (jmLogin && !jmLogin.msg) return '<span class="state-chip" data-state="starting" title="已在浏览器中打开即梦授权页，确认后这里会变为「可用」（最多等 5 分钟）">等待确认…</span>';
  if (DEMO) return '<span class="state-chip" title="演示版无法检查即梦">演示版</span>';
  if (!c || (c.refreshing && !c.state)) return '<span class="state-chip">查询中…</span>';
  if (c.state === 'ok') return `<span class="state-chip" data-state="on" title="ArtLoom 已登录即梦">可用</span><span class="tool-credit small" data-credit-tool="jimeng">${creditHtml('jimeng')}</span>`;
  if (c.state === 'login') return `<span class="state-chip" data-state="bad" title="${esc((jmLogin?.msg ? jmLogin.msg + '。' : '') + 'ArtLoom 尚未登录即梦：点「登录」，并在浏览器中确认。Claude 会话中的即梦登录状态与 ArtLoom 不共享；也可在普通 PowerShell 中登录')}">未登录</span>`;
  if (c.state === 'nocli') return '<span class="state-chip" data-state="bad" title="本机未安装即梦 CLI：双击 安装作图环境.cmd，选上即梦；装好点 ↻ 重新检查">未安装 CLI</span>';
  return `<span class="state-chip" data-state="bad" title="${esc(c.error || '无法获取即梦状态')}">查询失败</span>`;
}
// 这个模型适合做什么：档案的 goodFor（一句大白话）；自己建的档案没写就用「擅长」的第一条
const goodForOf = m => m?.goodFor || (m?.strengths || [])[0] || '';
const priceWord = p => { if (!p) return ''; if (p.currency === '积分') return `约 ${p.low}${p.high > p.low ? '～' + p.high : ''} 积分 / ${p.unit || '张'}`; const c = p.currency === 'CNY' ? '¥' : '$', n = x => c + (x < 0.1 ? x.toFixed(3).replace(/0$/, '') : x.toFixed(2)); return `${p.approx ? '约 ' : ''}${n(p.low)}${p.high > p.low ? '～' + n(p.high).slice(1) : ''} / ${p.unit || '张'}`; };
const refsWord = n => n == null ? '' : n ? `最多 ${n} 张参考图` : '仅支持文字描述';
// 在线的一家能展开（看它有哪些模型）：展开了哪些只记在这次打开里
const mlOpen = new Set();
// 要登录的在线服务（Tripo 会员）：登录页在新窗口打开，这里隔两秒问一次好了没有。
// 页面开不了窗口（嵌在别的软件里、弹窗被拦）就让后台开；等的时候行下面一直放着登录链接（svcUrl），都没开成也能自己打开
let svcWait = '', svcUrl = '', svcTry = 0;
async function svcLogin(id) {
  const c = drawChoicesLast?.choices.find(x => x.id === id), w = window.open('about:blank', '_blank'); // 先开窗口再问地址，不然会被当成弹窗拦掉
  if (w) w.opener = null;
  const mine = ++svcTry; // 又点了一次：以新的为准
  let left = false;
  svcWait = id; svcUrl = ''; paintModelsSection();
  try {
    const { url, opened } = await api('POST', `/api/providers/${encodeURIComponent(id)}/login`, { open: !w });
    if (!/^https?:/.test(url)) throw new Error('登录地址不正确');
    if (w && !w.closed) { left = true; w.location.replace(url); }
    if (mine !== svcTry) return;
    svcUrl = url; paintModelsSection();
    if (!left) toast(opened ? '已在浏览器窗口中打开登录页' : '登录窗口未能打开，请使用下方的登录链接');
    for (const end = Date.now() + 10 * 60e3; Date.now() < end && mine === svcTry;) {
      await new Promise(r => setTimeout(r, 2000));
      const s = await api('GET', `/api/providers/${encodeURIComponent(id)}/login`).catch(() => null);
      if (mine !== svcTry) return;
      if (s?.error) throw new Error(s.error);
      if (s?.on) { drawChoicesLast = await api('GET', '/api/draw/choices'); drawModelsCache = null; toast(`已登录${c?.name || ''}`); break; }
    }
  } catch (e) { if (w && !left) w.close(); if (mine === svcTry) toast(e.message); }
  if (mine !== svcTry) return;
  svcWait = svcUrl = ''; paintModelsSection();
}
// 各家的标志（brands/<名>.svg，来源和许可见 brands/LICENSE.txt）：按编号、名字认；认不出的没有标志，用字标
const ML_BRANDS = [['jimeng', /即梦|jimeng|dreamina/i], ['midjourney', /midjourney/i], ['tripo', /tripo/i], ['meshy', /meshy/i], ['gemini', /gemini|谷歌/i], ['openai', /openai/i], ['openrouter', /openrouter/i],
  ['replicate', /replicate/i], ['volcengine', /火山|volcengine/i], ['qwen', /qwen|通义/i], ['kling', /可灵|kling/i], ['hailuo', /海螺|hailuo/i], ['runway', /runway/i], ['vidu', /vidu/i], ['luma', /\bluma/i], ['flux', /\bflux/i], ['fal', /\bfal\b/i], ['comfyui', /comfyui/i], ['civitai', /civitai/i], ['huggingface', /hugging ?face/i], ['modelscope', /modelscope|魔搭/i]];
const brandOf = (...words) => ML_BRANDS.find(([, re]) => words.some(w => re.test(w || '')))?.[0] || '';
const brandImg = (b, cls) => b ? `<img class="${cls}" src="brands/${b}.svg" alt="">` : '';
// 没有示例图、也没有标志的：用名字的第一个字当图，底色按名字固定一种
const mlHue = name => [...String(name)].reduce((h, c) => (h * 31 + c.codePointAt(0)) % 360, 7);
const mlMark = name => `<i class="mdl-mark" aria-hidden="true">${esc([...String(name).trim()][0]?.toUpperCase() || '')}</i>`;
const ML_KINDS = { image: '图片', video: '视频', '3d': '3D 模型' };
const mlKinds = list => `<span class="mdl-kinds">${list.map(k => `<span title="能生成${ML_KINDS[k]}">${cineIcon(k, 18)}<span class="vh">${ML_KINDS[k]}</span></span>`).join('')}</span>`;
const modelCover = runs => runs.filter(({ x }) => runScore(x) != null).sort((a, b) => runScore(b.x) - runScore(a.x))[0] || runs.at(-1);
function useModelsHtml(d) {
  const ms = [...(LIB.models || [])].sort((a, b) => statusRank(a.status) - statusRank(b.status));
  const choice = id => d?.choices?.find(c => c.id === id);
  const pick = c => c ? `<label class="ml-pick" title="${c.chosen ? '已启用，出图时可选择' : '未启用，出图时不可选择'}"><input type="checkbox" data-pickmodel="${esc(c.id)}" ${c.chosen ? 'checked' : ''}><span class="vh"> 启用${esc(c.name || '')}</span></label>` : '';
  const pickSite = s => `<label class="ml-pick" title="${s.on ? '已列在顶栏「模型与服务」菜单' : '列入顶栏「模型与服务」菜单'}"><input type="checkbox" data-picksite="${esc(s.id)}" data-name="${esc(s.name)}" ${s.on ? 'checked' : ''}><span class="vh"> 在顶栏菜单显示${esc(s.name)}</span></label>`;
  const retiring = m => String(m.status || '').startsWith('即将下线');
  const retChip = m => retiring(m) ? '<span class="state-chip" title="官方即将停用此模型，建议不再用于新图">即将下线</span>' : '';
  const numHtml = st => st.runs.length ? `<span class="mdl-num" title="已出图 ${st.runs.length} 张${st.avg ? `，均分 ${st.avg}：仅统计使用此方案 LoRA 和强度的出图` : ''}">${cineIcon('image', 16)}${st.runs.length}${st.avg ? ` ${cineIcon('star', 16)}${st.avg}` : ''}</span>` : '';
  // 一张卡：图（出过的最好一张，名字前放标志；没有图就放大标志，没有标志用字标）上压着名字，右上角是开关，下面一条放状态、价格和按钮。href 点进它那页，key 点开下面的详情
  const card = ({ href, key, name, line, cover, kinds = [], state = '', acts = '', c, site, off = false, tip = '', more = '' }) => {
    const open = key && mlOpen.has(key), tag = href ? 'a' : more ? 'button' : 'div';
    const on = !c || c.chosen, brand = brandOf(name);
    return `<article class="mdl${off ? ' small' : ''}${on ? '' : ' is-off'}${open ? ' open' : ''}" style="--h:${mlHue(name)}">
      <${tag} class="mdl-link"${href ? ` href="${href}"` : more ? ` type="button" data-mlrow="${esc(key)}" aria-expanded="${!!open}"` : ''}${tip || (more && !href) ? ` title="${esc(tip || (open ? '收起' : '查看模型和价格'))}"` : ''}>
        <span class="mdl-pic${cover ? ' has-img' : brand ? ' has-brand' : ''}"${cover ? ` style="background-image:url('${thumbOf(runImg(cover))}')"` : ''}>${cover ? '' : brandImg(brand, 'mdl-logo') || mlMark(name)}${mlKinds(kinds)}</span>
        <span class="mdl-name"><b>${cover ? brandImg(brand, 'mdl-brand') : ''}${esc(name)}</b><span>${esc(line)}</span></span></${tag}>
      ${c ? pick(c) : site ? pickSite(site) : ''}<div class="mdl-foot">${state}<span class="mdl-acts">${acts}</span></div></article>${open && more ? `<div class="mdl-more">${more}</div>` : ''}`;
  };
  // 一家里的一个模型：小图、名字、一句说明、价格
  const sub = ({ href, name, line, cover, kind = 'image', price = '', end = '', tip = '' }) => `<${href ? `a href="${href}"` : 'div'} class="mdl-sub"${tip ? ` title="${esc(tip)}"` : ''}>
      <span class="ml-thumb"${cover ? ` style="background-image:url('${thumbOf(runImg(cover))}')"` : ''}>${cover ? '' : cineIcon(kind)}</span><span class="ml-txt"><b>${esc(name)}</b>${line ? `<span class="muted small">${esc(line)}</span>` : ''}${price}</span>${end}</${href ? 'a' : 'div'}>`;
  const modelSub = m => { const st = modelStats(m); return sub({ href: '#/model/' + encodeURIComponent(m.id), name: modelLabel(m), line: goodForOf(m), cover: modelCover(st.runs), end: retChip(m) + numHtml(st), tip: m.maxRefs ? refsWord(m.maxRefs) : '' }); };
  const head = (icon, name, note) => `<h2 class="ml-head">${cineIcon(icon, 22)}${esc(name)}<span>${esc(note)}</span></h2>`;

  // ---- 本地模型 ----
  const local = ms.filter(m => (m._kind || 'online') === 'local');
  const bad = m => { const c = choice(m.id); return c ? c.status && c.status.state !== 'on' : !canDraw(m); };
  // 每个都是同一个毛病（没找到 ComfyUI）：标题下面说一次怎么办，不一张张重复
  const same = local.length > 1 && local.every(m => choice(m.id)?.status?.state === 'bad' && choice(m.id).status.text === choice(local[0].id).status.text) ? choice(local[0].id).status : null;
  const badChip = m => { const s = choice(m.id)?.status; return same ? '' : s && s.state !== 'on' ? `<span class="state-chip" data-state="bad" title="${esc(s.why || '')}">${esc(s.text)}</span>` : !canDraw(m) ? '<span class="state-chip" title="未添加出图的工作流：点击名称进入，在「高级：工作流」中导入">没有工作流</span>' : ''; };
  const noComfy = same && /未找到 ComfyUI/.test(same.text);
  const setup = localSetupHtml(); // 「在本机出图」安装面板（local-setup.js）
  const localHtml = !local.length ? '' : `<section>${head('chip', '本地模型', '使用本机显卡，免费')}
    ${setup || (same ? `<div class="ml-note" title="${esc(same.why || '')}">${noComfy ? brandImg('comfyui', 'note-brand') : cineIcon('tune', 24)}<span><b>${esc(same.text)}</b><span class="small">${noComfy ? '免费的本地出图软件，装好后这些模型才能用' : esc(same.why || '')}</span></span>
      <span class="ml-end"><button type="button" class="btn" data-mlopen="comfy">前往设置</button></span></div>` : '')}
    <div class="mdl-grid">${[...local.filter(m => !bad(m)), ...local.filter(bad)].filter(m => !lsListed(m.id)).map(m => { const st = modelStats(m); return card({ href: '#/model/' + encodeURIComponent(m.id), name: modelLabel(m), line: goodForOf(m), cover: modelCover(st.runs), c: choice(m.id),
      state: (numHtml(st) || '<span class="mdl-price">还没出过图</span>') + badChip(m) + retChip(m),
      acts: ls.d?.home && !lsShow() && lsCanGet(m.id) ? `<button type="button" class="btn" data-lsget="${esc(m.id)}" title="下载此模型缺少的文件">下载 ${gbOf(lsModel(m.id).bytes)}</button>` : '', tip: [m._parts?.label, m.maxRefs ? refsWord(m.maxRefs) : ''].filter(Boolean).join(' · ') }); }).join('')}</div></section>`;

  // ---- 在线模型：一家一张卡，点开看它有哪些模型。能用的在前，没接的另起一排小卡 ----
  const groups = new Map();
  for (const m of ms.filter(m => (m._kind || 'online') === 'online')) { const t = toolOfModel(m), k = t?.name || m.tool || '其他'; if (!groups.has(k)) groups.set(k, { t, list: [] }); groups.get(k).list.push(m); }
  for (const t of (LIB.tools || []).filter(t => t.kind === 'online')) if (!groups.has(t.name)) groups.set(t.name, { t, list: [] });
  // 没接出图命令的工具、自己添加的网页：在它的网站做，另起一排小卡，开关管顶栏菜单列不列它
  const inMenu = t => siteOn(t) || apisOf(t).length > 0; // 登录了会员的（Tripo）一直列着，不用开关
  const isSite = ([, { t }]) => !!t && !t.draw;
  const toolCard = ([k, { t, list }]) => {
    const jm = t?.draw === 'jimeng', st = creditsLast.jimeng?.state, now = list.filter(m => !retiring(m)), old = list.filter(retiring);
    const act = !jm ? '' : st === 'login' && !(jmLogin && !jmLogin.msg) ? '<button type="button" class="btn primary" data-modellogin title="在浏览器中打开即梦授权页，确认后即可在 ArtLoom 中使用即梦出图">登录</button>'
      : st && st !== 'ok' ? `<button type="button" class="cine-btn" data-modelrecheck title="重新检查" aria-label="重新检查即梦">${cineIcon('redo', 18)}</button>` : '';
    return card({ key: 'tool:' + k, name: k, line: t?.goodFor || t?.cost || '', cover: modelCover(list.flatMap(m => modelStats(m).runs)), kinds: t?.kinds || ['image'], c: jm ? choice('jimeng') : null, ...(t && !t.draw ? { off: true, site: apisOf(t).length ? null : { id: t.id, name: k, on: siteOn(t) } } : {}),
      state: jm ? jimengChoiceState() : t?.draw ? '' : `<span class="mdl-price">${esc(t?.cost || '')}</span>`,
      acts: act + (t?.site ? siteBtn(t, 'btn') : ''), more: !list.length ? '' : `<div class="mdl-subs">${[...now, ...old].map(modelSub).join('')}</div>` });
  };
  const toolCards = [...groups].filter(g => !isSite(g)).map(toolCard).join('');
  const pages = (typeof webPages !== 'undefined' ? webPages || [] : []).filter(p => !svcInfo?.sourcePages?.includes(p.id));
  const siteCards = [...groups].filter(isSite).sort((a, b) => inMenu(b[1].t) - inMenu(a[1].t)).map(toolCard).join('') + pages.map(p => card({ name: p.name, line: p.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), off: true, site: { id: 'page:' + p.id, name: p.name, on: pageOn(p) },
    acts: p.openAs === 'window' ? `<button type="button" class="btn" data-webopen="${esc(p.id)}">打开网页</button>` : `<a class="btn" href="#/web/${encodeURIComponent(p.id)}">打开网页</a>` })).join('');
  // 自己填 key、要登录的几家（app/providers.mjs）
  const apis = (d?.choices || []).filter(c => c.engine === 'api'), isOn = c => c.status?.state === 'on';
  const apiCard = c => { const on = isOn(c), form = apiKeyOpen === c.id, wait = !on && svcWait === c.id && svcUrl, info = c.modelInfo || (c.models || []).map(name => ({ name })), key = 'api:' + c.id;
    const one = (info.length ? info : c.models3d || []).map(m => m.price).filter(Boolean).sort((a, b) => a.low - b.low)[0];
    const price = m => `<span class="mdl-price">${m.price ? esc(priceWord(m.price)) : '价格见官网'}</span>`;
    const list = [...info.map(m => sub({ name: m.name, line: refsWord(m.maxRefs), price: price(m), tip: m.note })),
      ...(c.videos || []).map(m => sub({ name: m.name, line: m.note || '视频', kind: 'video', price: price(m), tip: m.note })),
      ...(c.models3d || []).map(m => sub({ name: m.name, line: [m.family || '3D 模型', m.note].filter(Boolean).join(' · '), kind: '3d', price: price(m), tip: m.note })),
      ...(c.rigs || []).map(m => sub({ name: m.name, line: m.note, kind: 'who', price: price(m), tip: m.note }))].join('');
    const more = (list ? `<div class="mdl-subs">${list}</div>` : '') + (c.note && !info.length ? `<p class="muted small">${esc(c.note)}</p>` : '')
      + (c.pricePage || c.site ? `<p class="mdl-links">${c.pricePage ? `<a href="${esc(c.pricePage)}" target="_blank" rel="noopener">官网价格 ↗</a>` : ''}${c.site ? `<a href="${esc(c.site)}" target="_blank" rel="noopener">官网 ↗</a>` : ''}</p>` : '');
    return card({ key, name: c.name, line: c.goodFor || '', kinds: [info.length && 'image', c.videos?.length && 'video', c.models3d?.length && '3d'].filter(Boolean), c: on ? c : null, off: !on,
      state: (on ? `<span class="state-chip" data-state="on" title="${esc(c.status.why || '')}。${c.login ? '积分余额请在官网查看' : '账户需有余额才能出图，余额请在官网查看'}">${c.login ? '已登录' : '密钥已填写'}</span>` : '')
        + `<span class="mdl-price">${one ? esc(priceWord({ ...one, high: one.low }) + '起') : '按量计费'}</span>`,
      acts: c.login ? `<button type="button" class="btn" ${on ? 'data-svclogout' : 'data-svclogin'}="${esc(c.id)}" >${on ? '退出登录' : svcWait === c.id ? '重新打开登录页' : '登录'}</button>` : c.keyFrom === 'env' ? '' : `<button type="button" class="btn" data-apikey="${esc(c.id)}" aria-expanded="${form}">${on ? '更换密钥' : '填写密钥'}</button>`, more })
      + (wait ? `<div class="mdl-more ml-keyform"><b>登录 ${esc(c.name)}</b><span class="muted small">请在打开的登录页中授权，完成后此处自动更新。没有看到登录页时，可复制链接到 Edge 或 Chrome 中打开（10 分钟内有效）。</span>
          <input type="text" readonly data-svcurl value="${esc(svcUrl)}" aria-label="${esc(c.name)}的登录链接">
          <button type="button" class="btn" data-svccopy>复制链接</button><a href="${esc(svcUrl)}" target="_blank" rel="noopener">打开登录页 ↗</a></div>` : '')
      + (form ? `<form class="mdl-more ml-keyform" data-apikeyform="${esc(c.id)}"><b>${esc(c.name)}${/[A-Za-z0-9]$/.test(c.name) ? ' ' : ''}的密钥</b><span class="muted small">密钥（API Key）由服务方提供，费用从你在该服务的账户中扣除。仅保存在本机。</span>
          <input type="password" name="key" autocomplete="off" spellcheck="false" aria-label="${esc(c.name)}的密钥" placeholder="${on ? '粘贴新密钥；留空保存即删除' : '粘贴密钥'}">
          <button class="btn primary">保存</button>${c.keyPage ? `<a href="${esc(c.keyPage)}" target="_blank" rel="noopener">申请密钥 ↗</a>` : ''}</form>` : ''); };
  const off = apis.filter(c => !isOn(c));
  const onlineHtml = toolCards || apis.length ? `<section>${head('cloud', '在线模型', '按金额或积分计费，出图前先报价')}<div class="mdl-grid">${toolCards}${apis.filter(isOn).map(apiCard).join('')}</div>
    ${off.length ? `<h3 class="ml-head2" id="ml-more" tabindex="-1">还可以接入</h3><div class="mdl-grid smalls">${off.map(apiCard).join('')}</div>` : ''}</section>` : '';
  const siteHtml = `<section>${head('globe', '在网站上使用', '在其网站生成后导入，开关控制是否列在顶栏菜单')}<div class="mdl-grid smalls">${siteCards}
    <button type="button" class="mdl small mdl-add" data-webmanage title="添加、删除网页，切换打开方式">${cineIcon('plus', 22)}添加其他网站</button></div></section>`;

  const n = d?.choices?.filter(c => c.chosen && (c.engine !== 'api' || isOn(c))).length;
  const none = d && d.chosen != null && !n ? `<div class="ml-note" title="出图对话框会提示「未选择出图模型」">${cineIcon('bell', 24)}<span><b>未选择任何模型</b><span class="small">请至少启用一个，否则无法出图</span></span></div>` : '';
  return none + (localHtml + onlineHtml + siteHtml || emptyHtml('chip', '暂无模型档案', '点顶栏「问 AI」，说「给模型 X 建档案」。'));
}
function bindModelsSection() {
  const box = document.getElementById('ml-use');
  if (!box) return;
  bindLocalSetup(box);
  box.querySelectorAll('[data-pickmodel]').forEach(x => x.onchange = async () => {
    // 没填 key 的在线接口没有勾选框：本来选没选照旧
    const ids = [...[...box.querySelectorAll('[data-pickmodel]:checked')].map(i => i.dataset.pickmodel),
      ...(drawChoicesLast?.choices || []).filter(c => c.chosen && !box.querySelector(`[data-pickmodel="${CSS.escape(c.id)}"]`)).map(c => c.id)];
    box.querySelectorAll('[data-pickmodel]').forEach(i => i.disabled = true);
    try {
      const d = await api('POST', '/api/draw/choices', { models: ids });
      drawChoicesLast = d;
      drawModelsCache = null; // 出图对话框下次重新要列表（sheets.js）
      const c = d.choices.find(y => y.id === x.dataset.pickmodel);
      toast(`${x.checked ? '已启用' : '已停用'}「${c?.name || x.dataset.pickmodel}」${x.checked && c?.status?.state === 'bad' ? `（暂时无法出图：${c.status.text}）` : ''}`);
      if (x.checked && c?.engine === 'jimeng' && !creditsLast.jimeng) refreshModelsSection();
    } catch (e) { toast(e.message); }
    paintModelsSection();
  });
  box.querySelectorAll('[data-picksite]').forEach(x => x.onchange = () => setSiteOn(x.dataset.picksite, x.dataset.name, x.checked));
  box.querySelectorAll('[data-svclogin]').forEach(b => b.onclick = () => svcLogin(b.dataset.svclogin));
  const copy = box.querySelector('[data-svccopy]'), link = box.querySelector('[data-svcurl]');
  if (copy) copy.onclick = () => { link.select(); copyText(link.value); }; // 先选中：不让用剪贴板时可以直接按 Ctrl+C
  box.querySelectorAll('[data-svclogout]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try { drawChoicesLast = await api('POST', `/api/providers/${encodeURIComponent(b.dataset.svclogout)}/logout`); drawModelsCache = null; toast('已退出登录'); } catch (e) { toast(e.message); }
    paintModelsSection();
  });
  box.querySelectorAll('[data-apikey]').forEach(b => b.onclick = () => { apiKeyOpen = apiKeyOpen === b.dataset.apikey ? '' : b.dataset.apikey; paintModelsSection(); document.querySelector('.ml-keyform input')?.focus(); });
  const kf = box.querySelector('[data-apikeyform]');
  if (kf) kf.onsubmit = async e => {
    e.preventDefault();
    const id = kf.dataset.apikeyform, key = kf.elements.key.value.trim(), c = drawChoicesLast?.choices.find(x => x.id === id);
    if (!key && c?.status?.state !== 'on') return toast('请先粘贴密钥');
    try {
      drawChoicesLast = await api('POST', `/api/providers/${encodeURIComponent(id)}/key`, { key });
      apiKeyOpen = ''; drawModelsCache = null;
      toast(key ? `${c?.name || id}的密钥已保存，出图时可选择其模型` : `${c?.name || id}的密钥已删除`);
      paintModelsSection();
    } catch (err) { toast(err.message); }
  };
  box.querySelectorAll('[data-mlrow]').forEach(b => b.onclick = () => {
    const k = b.dataset.mlrow;
    mlOpen.has(k) ? mlOpen.delete(k) : mlOpen.add(k);
    paintModelsSection();
    box.querySelector(`button[data-mlrow="${CSS.escape(k)}"]`)?.focus();
  });
  box.querySelectorAll('[data-mlopen]').forEach(b => b.onclick = () => openModelSec(b.dataset.mlopen));
  const re = box.querySelector('[data-modelrecheck]');
  if (re) re.onclick = () => { re.classList.add('spin'); refreshModelsSection(true); };
  const li = box.querySelector('[data-modellogin]');
  if (li) li.onclick = async () => {
    const p = jimengMenuLogin(); // 顶栏「模型与服务」菜单的登录（topbar.js）：开授权页、等确认、重查积分
    paintModelsSection();
    await p;
    paintModelsSection();
  };
}

// 页面分四页（标题旁的标签）：我的模型、添加本地模型、花费、ComfyUI；状态写在标签上
let mlTab = 'use';
const ML_TABS = [['use', '我的模型', ''], ['install', '添加本地模型', '按本机显卡和内存推荐；也可从 Civitai 等网站下载'], ['spend', '花费', '在线模型每月的花费，按服务统计'], ['comfy', 'ComfyUI', 'ComfyUI 位置、资源占用、模型文件和插件；通常无需调整']];
const modelSecHtml = (key, body) => `<section class="ml-sec" data-mlsec="${key}" ${key === mlTab ? '' : 'hidden'}>${body}</section>`;
function paintModelSums() {
  const put = (k, html) => { const el = document.querySelector(`[data-mlsum="${k}"]`); if (el) el.innerHTML = html; };
  const more = fit.r ? fit.r.models.filter(m => !m.installed && ['smooth', 'runs'].includes(m.status)).length : 0;
  put('install', more ? `<small title="本机还可运行 ${more} 个">${more}</small>` : '');
  // 标签上只报要处理的：没找到 ComfyUI、方案要用的文件缺了
  put('comfy', !comfyHomeInfo ? '' : !comfyHomeInfo.home ? '<i class="ml-dot" title="未找到 ComfyUI。不使用本地模型时可忽略"><span class="vh">未找到 ComfyUI</span></i>' : mfMissing().length ? '<i class="ml-dot" title="有模型文件缺失"><span class="vh">有模型文件缺失</span></i>' : '');
}
function openModelSec(key) {
  mlTab = key;
  view.querySelectorAll('[data-mlsec]').forEach(x => { x.hidden = x.dataset.mlsec !== key; });
  view.querySelectorAll('[data-mltab]').forEach(x => x.setAttribute('aria-pressed', x.dataset.mltab === key));
  view.querySelector(`[data-mltab="${key}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  scrollTo(0, 0);
}
// 花费记录（app/spend.mjs）：只算这台电脑的出图记录，以各服务的账单为准
const spendAmount = (n, unit) => ({ USD: '$', CNY: '¥' })[unit] ? ({ USD: '$', CNY: '¥' })[unit] + (n < 0.1 ? Number(n.toFixed(3)) : n.toFixed(2)) : `${Number(n.toFixed(2))} ${unit}`;
const spendSums = l => l.map(s => (s.estimated ? '约 ' : '') + spendAmount(s.amount, s.unit)).join(' + ');
function spendTotal(m) {
  const by = {};
  for (const s of m.services.flatMap(x => x.sums)) { const t = by[s.unit] ||= { unit: s.unit, amount: 0, estimated: false }; t.amount += s.amount; t.estimated ||= s.estimated; }
  return spendSums(Object.values(by)) || '金额未知';
}
async function loadSpend() {
  let months; try { ({ months } = await api('GET', '/api/spend')); } catch (e) { const el = document.getElementById('spend'); if (el) el.innerHTML = `<p class="err small">${esc(e.message)}</p>`; return; }
  const box = document.getElementById('spend'), sum = view.querySelector('[data-mlsum=spend]');
  if (!box) return;
  const name = m => m.replace(/^(\d+)-0?(\d+)$/, '$1 年 $2 月');
  const t = new Date(), cur = months.find(m => m.month === `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`);
  if (sum) sum.textContent = cur ? '本月 ' + spendTotal(cur) : months.length ? '本月暂无花费' : '';
  // 条的长短只在同一种钱、同一个月里比
  const top = m => m.services.flatMap(x => x.sums).reduce((t, x) => ({ ...t, [x.unit]: Math.max(t[x.unit] || 0, x.amount) }), {});
  box.innerHTML = !months.length ? emptyHtml('coin', '暂无花费', '使用在线模型生成后，会在此按月统计。')
    : `<div class="spend-months">${months.map(m => { const t = top(m); return `<section class="spend-month"><h3>${name(m.month)}</h3><b class="spend-sum">${esc(spendTotal(m))}</b>
      ${m.services.map(s => { const w = Math.max(0, ...s.sums.map(x => x.amount / (t[x.unit] || 1))); return `<div class="spend-row"><span>${esc(s.service)}</span><span>${esc(spendSums(s.sums) || '金额未知')}</span><i style="--w:${Math.round(w * 100)}%"></i><small>${s.count} 次${s.unknown && s.sums.length ? `，其中 ${s.unknown} 次金额未知` : ''}</small></div>`; }).join('')}</section>`; }).join('')}</div>`
      + '<p class="muted small">根据本机的生成记录统计，不含在网站上完成的任务和失败的生成；标「约」的按报价计算。实际扣费以各服务的账单为准。</p>';
}
function pageModels() {
  setNav('models');
  if (!view.querySelector('.models-page')) mlTab = 'use';
  view.innerHTML = `<div class="models-page"><div class="panel-head tab-head"><h1 title="仅已启用的模型会出现在出图选项中。${esc(SETUP_CMD_TIP)}">模型</h1></div>
    <div class="works-views ml-tabs" role="group" aria-label="模型页的内容">${ML_TABS.map(([k, t, tip]) => `<button type="button" data-mltab="${k}" aria-pressed="${k === mlTab}"${tip ? ` title="${esc(tip)}"` : ''}>${t}<span data-mlsum="${k}"></span></button>`).join('')}</div>
    ${modelSecHtml('use', `<div id="ml-use">${useModelsHtml(drawChoicesLast)}</div>`)}
    ${modelSecHtml('install', '<div id="model-fit"></div><div id="model-sources"></div>')}
    ${modelSecHtml('spend', '<div id="spend"><p class="muted small">正在读取……</p></div>')}
    ${modelSecHtml('comfy', `<div class="comfy-two"><div class="panel comfy-panel"></div><div class="panel" id="comfy-res"></div></div><div class="panel" id="model-files"></div><div class="panel" id="comfy-plugins" hidden></div>
      <p class="muted small">导入工作流：打开本地模型的详情页，在「高级：工作流」中导入。</p>`)}</div>`;
  view.querySelectorAll('[data-mltab]').forEach(b => b.onclick = () => openModelSec(b.dataset.mltab));
  loadSpend();
  loadLocalSetup(); // 本机出图装好没有（local-setup.js）
  bindModelsSection();
  refreshModelsSection();
  paintComfyPanel();
  loadComfyRes();
  loadPlugins(); // 可信名单里的 ComfyUI 插件（comfy-plugins.js）
  paintModelSources();
  paintModelFit(); if (!fit.r) loadModelFit(); // 适合这台电脑（model-fit.js）
  paintModelFiles(); loadModelFiles(); // 后台扫过的直接给，没扫过的现扫（不卡页面）
}

function modelCheckHtml(c) {
  const flow = c.workflow ? '<p>✓ 有出图用的工作流：配方页能直接「用 ComfyUI 出图」。</p>'
    : '<p class="muted">暂无出图用的工作流，配方页不能直接出图。在 ComfyUI 里用「导出 (API)」存一份工作流，拖到下面「高级：工作流」里。</p>';
  if (!c.home) return `<p class="muted">未找到本机 ComfyUI 的安装位置（本机设置 comfyHome、模型档案 comfy.home 均未填写，常见位置也未找到），无法检查文件。</p>${flow}`;
  if (!c.installed) return `<p class="warn">在 ${esc(c.home)} 下面找不到 ComfyUI\\models 文件夹。</p>${flow}`;
  if (!c.files.length) return `<p class="muted">档案中未填写需要哪些文件（files），无法检查安装情况。</p>${flow}`;
  // optional：只有配方用参考图（IP-Adapter）时才要的文件，缺了不算缺
  const miss = c.files.filter(f => f.found === false && !f.optional).length, unknown = c.files.filter(f => f.found == null).length;
  const head = miss ? `<p class="warn">缺 ${miss} 个文件</p>`
    : unknown === c.files.length ? '<p class="muted">档案里的文件都未填写文件名（如 xxx.safetensors），无法检查。</p>'
    : unknown ?`<p>可检查的文件均已安装，${unknown} 个档案中未填写文件名、无法检查。</p>` : '<p>✓ 文件齐全。</p>';
  return `${head}<ul class="check-list">${c.files.map(f => `<li>${f.found ? '<span class="tag ok">已安装</span>' : f.found === false ? (f.optional ? '<span class="tag" title="仅在配方版本带参考图时使用（IP-Adapter）；不使用参考图时无需安装">可选</span>' : '<span class="tag bad-tag">缺</span>') : '<span class="tag">无法检查</span>'}
    <b>${esc(f.label)}</b> ${f.found ? `<code>${esc(f.path)}</code> <span class="muted small">${fmtBytes(f.bytes)}</span>` : `<span class="small">${esc(f.text)}</span>`}</li>`).join('')}</ul>${flow}`;
}

function pageModel(id) {
  setNav('models');
  const m = byId(LIB.models || [], id);
  if (!m) { view.innerHTML = emptyHtml('chip', '找不到这个模型', '可能已删除或改名。', '<a class="btn primary" href="#/models">查看所有模型</a>'); return; }
  const st = modelStats(m);
  // 用过它的配方：张数、均分
  const per = new Map();
  for (const it of st.runs) { if (!per.has(it.r.id)) per.set(it.r.id, { r: it.r, runs: [], main: [] }); per.get(it.r.id).runs.push(it.x); if (it.main) per.get(it.r.id).main.push(it.x); }
  const recent = st.runs.slice().reverse().sort((a, b) => String(b.x.date || '').localeCompare(String(a.x.date || ''))).slice(0, 12);
  const li = a => (a || []).map(t => `<li>${esc(t)}</li>`).join('');
  const isComfy = m.tool === 'ComfyUI' || !!m.comfy;
  const top = st.runs.filter(it => runScore(it.x) != null).sort((a, b) => runScore(b.x) - runScore(a.x))[0] || st.runs.at(-1);
  view.innerHTML = `${heroHtml(top ? runImg(top) : '')}<a class="back-link" href="#/models" title="返回模型列表（Alt+←）">← 所有模型</a>
    <h1 class="hero-title">${esc(modelLabel(m))}</h1>
    ${goodForOf(m) ? `<p class="ml-lead">适合：${esc(goodForOf(m))}</p>` : ''}
    <div class="tags model-tags">${modelStatusTag(m)}<span class="tag" title="${esc(LIB.kinds?.[m._kind]?.hint || '')}">${esc(kindName(m._kind))}</span>${m.tool ? `<span class="tag" title="${esc(toolOfModel(m)?.cost || '')}">${esc(m.tool)}</span>` : ''}${m.family ? `<span class="tag">${esc(m.family)}</span>` : ''}
      <span class="tag">${st.runs.length} 张图${st.recipes ? ` · ${st.recipes} 个配方` : ''}</span>${st.avg ? `<span class="tag">均分 ${st.avg}</span>` : ''}</div>
    ${m._error ? `<p class="warn">${esc(m._error)}</p>` : ''}
    ${recent.length ? `<div class="panel bare"><h2>最近出图 <span class="muted small">（${recent.length < st.runs.length ? `最近 ${recent.length} 张，共 ${st.runs.length} 张` : `${recent.length} 张`}）</span></h2>
      <div class="refs wall">${recent.map(it => { const src = runImg(it), sc = runScore(it.x);
        return `<figure><img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-zoomrecipe="${esc(it.r.id)}" data-zoomrun="${esc(it.x.id)}" data-caption="${esc(`${recipeName(it.r)} · ${it.x.version}`)}" alt="">
          <figcaption><a href="#/recipe/${encodeURIComponent(it.r.id)}">${esc(recipeName(it.r))}</a> · ${esc(it.x.version)}${sc != null ? ` · ${sc} 分` : ''}${it.x.date ? ` <span class="muted">${esc(it.x.date)}</span>` : ''}</figcaption></figure>`;
      }).join('')}</div></div>` : ''}
    <div class="panel bare"><h2>使用此模型的配方</h2>
      ${per.size ? `<div class="grid posters">${[...per.values()].sort((a, b) => b.runs.length - a.runs.length).map(({ r }) => isConvert(r) ? convertCardHtml(r) : recipeCard(r)).join('')}</div>`
        : '<p class="muted">暂无此模型的出图。</p>'}</div>
    ${isComfy ? '<div class="panel"><div id="model-comp"></div><div id="model-check"></div></div>' : ''}
    ${isComfy ? `<details class="panel fold-panel" id="wf-fold" ${wfUi.open ? 'open' : ''}><summary title="出图、修手、修脸所用的工作流；导入、查查看映射、试跑">高级：工作流</summary><div id="model-workflows"></div></details>` : ''}
    <details class="panel fold-panel" ${isComfy ? '' : 'open'}><summary title="功能、提示词写法、注意事项">${isComfy ? '查看档案原文' : '档案'}</summary>${modelProfileBody(m)}
      ${m.params?.length ? `<p class="small"><b>可调参数</b> ${esc(m.params.join('、'))}</p>` : ''}
      ${m.install ? `<p class="small"><b>安装位置和启动方式</b> ${esc(m.install)}</p>` : ''}
      ${m.aliases?.length ? `<p class="small"><b>别名</b> <span class="muted">${esc(m.aliases.join('、'))}（出图记录或图里的底模名是这些的，都算这个模型）</span></p>` : ''}
      ${m.files && !isComfy ? `<p class="small"><b>文件</b></p><ul class="list small">${li(Object.entries(m.files).map(([k, v]) => `${k}：${v}`))}</ul>` : ''}
      ${m.source?.length ? `<p class="small"><b>来源</b></p><ul class="list small">${m.source.map(u => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a></li>`).join('')}</ul>` : ''}</details>`;
  bindHero(); // cinema.js
  if (isComfy) { compFor = m.id; paintComposition(); paintModelCheck(m.id); paintModelWorkflows(m.id); if (!mfScan?.r) loadModelFiles(); } // 文件不自动查，显示上次查到的
}
// 「装好了没有」：点「检查文件」才去看本机文件在不在；每个模型记着上次查的结果和几点查的
const modelFileChecks = {}; // id → { c, err, at }
function paintModelCheck(id) {
  const el = document.getElementById('model-check');
  if (!el) return;
  const last = modelFileChecks[id], when = last ? ` <span class="muted small">${new Date(last.at).toTimeString().slice(0, 5)} 检查</span>` : '';
  el.innerHTML = `${last ? `<h3>安装情况${when}</h3>` : ''}
    ${!last ? ''
      : last.err ? `<p class="warn">${esc(last.err)}</p>` : modelCheckHtml(last.c)}
    <p class="set-acts"><button class="btn" data-modelcheck title="检查模型文件是否位于本机 ComfyUI 的 models 文件夹，以及是否有可用工作流">${last ? '重新检查' : '检查文件'}</button></p>`;
  el.querySelector('[data-modelcheck]').onclick = async e => {
    e.target.disabled = true; e.target.textContent = '正在查…';
    try { modelFileChecks[id] = { c: await api('GET', `/api/models/${encodeURIComponent(id)}/check`), at: Date.now() }; }
    catch (err) { modelFileChecks[id] = { err: err.message, at: Date.now() }; }
    paintModelCheck(id);
  };
}

// ---- 模型页的「ComfyUI 工作流」：出图、修手、修脸各用哪个工作流（默认的在 app/defaults/workflows，导入的在数据文件夹的 workflows/），导入、看和改映射、检查、试跑 ----
// wfUi：{ list: /api/workflows 的结果, open: 正在看的工作流 id, detail, check: { id, c, err, at }, tryJob }
const wfUi = { open: null };
async function paintModelWorkflows(modelId) {
  const el = document.getElementById('model-workflows');
  if (!el) return;
  const m = byId(LIB.models || [], modelId);
  try { wfUi.list = await api('GET', '/api/workflows'); } catch (e) { el.innerHTML = `<p class="warn">${esc(e.message)}</p>`; return; }
  if (!document.getElementById('model-workflows')) return;
  const { workflows, slots } = wfUi.list;
  const cur = s => s.id === 'generate' ? m.comfy?.workflow || '' : s.id === 'img2img' ? m.img2img?.workflow || '' : m.operations?.[s.id]?.workflow || '';
  const has = s => s.id === 'generate' || s.id === 'img2img' || (m.operations && s.id in m.operations);
  const slotSel = s => `<select data-wfslot="${esc(s.id)}">
    ${s.id === 'generate' || s.id === 'img2img' ? `<option value="" ${!cur(s) ? 'selected' : ''}>${s.id === 'img2img' ? '不用（转换配方的 AI 改图不能选它）' : '不用工作流（配方页不能直接出图）'}</option>`
      : `<option value="-" ${!has(s) ? 'selected' : ''}>不做（配方页不列这个操作）</option><option value="" ${has(s) && !cur(s) ? 'selected' : ''}>手动处理（提供裁切图和提示词，在其他工具中出图）</option>`}
    ${workflows.map(w => `<option value="${esc(w.id)}" ${cur(s) === w.id ? 'selected' : ''}>${esc(w.name)}（${esc(w.id)}）</option>`).join('')}
    ${cur(s) && !workflows.some(w => w.id === cur(s)) ? `<option value="${esc(cur(s))}" selected>${esc(cur(s))}（文件找不到了）</option>` : ''}</select>`;
  el.innerHTML = `<p class="muted small" title="配方页只列这里能做的操作。工作流是 ComfyUI 里「导出 (API)」存的 JSON，放在数据文件夹的 workflows/">此模型出图、修手、修脸所用的工作流。</p>
    <table>${slots.map(s => `<tr><th>${esc(s.name)}</th><td>${slotSel(s)} ${cur(s) ? `<button class="btn" data-wfopen="${esc(cur(s))}">查看映射</button>` : ''}</td></tr>`).join('')}</table>
    <label class="drop" id="wfdrop" style="margin-top:12px">把 ComfyUI 导出的工作流 JSON 拖到此处，或点击选择文件
      <input type="file" id="wffile" accept=".json,application/json" hidden></label>
    <p class="small" style="margin-top:8px">导入后关联到 <select data-wfimportslot><option value="">暂不关联</option>${slots.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select>
      <label><input type="checkbox" data-wfoverwrite> 覆盖同名的</label>
      <label title="工作流里带了 LoRA 的：从工作流图中移除，LoRA 和强度写进这个方案的组成（强度以后在「组成」里改）；不勾选则保留在工作流中，强度只能在 ComfyUI 中修改"><input type="checkbox" data-wfloras checked> LoRA 交给方案管</label></p>
    ${workflows.length ? `<p class="small"><b>已导入的</b> ${workflows.map(w => `<a href="#" data-wfopen="${esc(w.id)}">${esc(w.name)}</a>${w.usedBy?.length ? ` <span class="muted">（${esc(w.usedBy.map(u => `${u.modelName} · ${u.slotName}`).join('、'))}）</span>` : ' <span class="muted">（未添加）</span>'}`).join('；')}</p>` : ''}
    <div id="wf-detail"></div>`;
  el.querySelectorAll('[data-wfslot]').forEach(sel => sel.onchange = async () => {
    const v = sel.value;
    try {
      await api('POST', `/api/models/${encodeURIComponent(modelId)}/workflow`, { slot: sel.dataset.wfslot, workflow: v && v !== '-' ? v : null, remove: v === '-' });
      await load(); toast('已保存到模型档案'); paintModelWorkflows(modelId);
    } catch (e) { toast(e.message); paintModelWorkflows(modelId); }
  });
  el.querySelectorAll('[data-wfopen]').forEach(a => a.onclick = e => { e.preventDefault(); openWorkflow(a.dataset.wfopen, modelId); });
  const drop = el.querySelector('#wfdrop'), input = el.querySelector('#wffile');
  const importFile = async f => {
    if (!f) return;
    try {
      const d = await api('POST', '/api/workflows/import', { text: await f.text(), filename: f.name, overwrite: el.querySelector('[data-wfoverwrite]').checked,
        model: modelId, slot: el.querySelector('[data-wfimportslot]').value || undefined, loras: el.querySelector('[data-wfloras]').checked ? 'scheme' : 'workflow' });
      toast(`导入了「${d.id}」${d.handed?.length ? `，${d.handed.length} 个 LoRA 写进了方案的组成` : d.loras?.length ? `，工作流自带 ${d.loras.length} 个 LoRA` : ''}${d.unsure?.length ? `，有 ${d.unsure.length} 项认不准，看一下映射` : ''}`);
      await load();
      wfUi.open = d.id; wfUi.detail = d; wfUi.check = null;
      await paintModelWorkflows(modelId);
      runWorkflowCheck(d.id, modelId); // 导入完马上查本机有没有这些节点和模型文件
    } catch (e) { toast(e.message); }
  };
  input.onchange = () => importFile(input.files[0]);
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); importFile(e.dataTransfer.files[0]); };
  if (wfUi.open && workflows.some(w => w.id === wfUi.open)) paintWorkflowDetail(modelId);
}
async function openWorkflow(id, modelId) {
  try { wfUi.detail = await api('GET', `/api/workflows/${encodeURIComponent(id)}`); } catch (e) { return toast(e.message); }
  if (wfUi.open !== id) wfUi.check = null;
  wfUi.open = id;
  paintWorkflowDetail(modelId);
  document.getElementById('wf-detail')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
async function runWorkflowCheck(id, modelId) {
  wfUi.check = { id, busy: true };
  paintWorkflowDetail(modelId);
  try {
    wfUi.check = { id, c: await api('GET', `/api/workflows/${encodeURIComponent(id)}/check`), at: Date.now() };
    if (wfUi.check.c.plugins?.length) loadPlugins(); // 缺的节点有插件能装：读一下本机能不能装（按钮灰不灰）
  }
  catch (e) { wfUi.check = { id, err: e.message, at: Date.now() }; }
  paintWorkflowDetail(modelId);
}
function workflowCheckHtml(k) {
  if (!k) return '<p class="muted">未检查。点「检查本机」：ComfyUI 运行时检查节点和模型文件；未运行时仅检查 models 文件夹查模型文件。</p>';
  if (k.busy) return '<p class="muted">正在查…</p>';
  if (k.err) return `<p class="warn">${esc(k.err)}</p>`;
  const c = k.c, li = (a, f) => `<ul class="check-list">${a.map(f).join('')}</ul>`;
  const how = c.by === 'object_info' ? '问了本机 ComfyUI（/object_info）' : c.by === 'disk' ? `ComfyUI 未运行，只按 ${esc(c.home)}\\ComfyUI\\models 查了模型文件；节点需在 ComfyUI 运行时检查` : '未找到 ComfyUI 的安装位置，且 ComfyUI 未运行，无法检查';
  return `<p class="small muted">${how}，${new Date(k.at).toTimeString().slice(0, 5)} 查询。</p>
    ${c.ok ? `<p>✓ ${c.by === 'object_info' ? '节点和模型文件齐全，可以试跑' : '模型文件齐全'}</p>` : ''}
    ${c.missingNodes.length ? plugCheckHtml(c) : ''}
    ${c.missingFiles.length ? `<p class="warn">本机没有 ${c.missingFiles.length} 个模型文件</p>${li(c.missingFiles, f => `<li><span class="tag bad-tag">缺</span> <code>${esc(f.value)}</code> <span class="muted small">#${esc(f.node)} ${esc(f.class_type)} 的 ${esc(f.input)}</span></li>`)}` : ''}
    ${c.badOptions.length ? `<p class="warn">${c.badOptions.length} 个选项本机 ComfyUI 不认</p>${li(c.badOptions, f => `<li><code>${esc(f.value)}</code> <span class="muted small">#${esc(f.node)} ${esc(f.class_type)} 的 ${esc(f.input)}；能选：${esc((f.options || []).join('、'))}</span></li>`)}` : ''}`;
}
function paintWorkflowDetail(modelId) {
  const box = document.getElementById('wf-detail'), d = wfUi.detail;
  if (!box || !d || d.id !== wfUi.open) return;
  const cand = d.candidates, nodes = d.nodes;
  const key = t => t ? `${t[0]}|${t[1]}` : '';
  const label = t => `#${t[0]} ${nodes[t[0]] || '?'} · ${t[1]}`;
  const unsureOf = f => (d.unsure || []).filter(u => u.field === f).map(u => u.why);
  const row = f => {
    const t = d.mapping[f.key], warn = unsureOf(f.key);
    let ctl;
    if (f.kind === 'image') {
      ctl = `<input data-wfmap="images" value="${esc((t || []).map(x => x[0]).join(', '))}" placeholder="读图节点编号，按顺序用逗号分开" style="width:16em">
        <span class="muted small">能选：${cand.image.length ? cand.image.map(c => `#${esc(c.node)}`).join('、') : '没有读图节点'}${t?.length ? `；接 ${t.length} 张，多出的按最后一个复制（输入名须带编号），不足的移除` : ''}</span>`;
    } else {
      const list = f.kind === 'text' ? cand.text : cand.number;
      const opts = [...list.map(c => [c.node, c.input, c.value]), ...(t && !list.some(c => key([c.node, c.input]) === key(t)) ? [[t[0], t[1], '']] : [])];
      ctl = `<select data-wfmap="${esc(f.key)}"><option value="">不传（照工作流里写的）</option>
        ${opts.map(([n, i, v]) => `<option value="${esc(n + '|' + i)}" ${key(t) === n + '|' + i ? 'selected' : ''}>${esc(label([n, i]))}${v !== '' && v != null ? ` = ${esc(String(v).slice(0, 30))}` : ''}</option>`).join('')}</select>`;
    }
    return `<tr><th>${esc(f.label)}</th><td>${ctl}${warn.length ? `<div class="warn small" style="margin:4px 0 0">${esc(warn.join('；'))}</div>` : ''}</td></tr>`;
  };
  const k = wfUi.check?.id === d.id ? wfUi.check : null;
  const canTry = k?.c?.ok && k.c.by === 'object_info';
  const j = wfUi.tryJob?.try === d.id ? wfUi.tryJob : null;
  box.innerHTML = `<h3 style="margin-top:18px">${esc(d.name || d.id)} <span class="muted small">data/workflows/${esc(d.id)}.json</span></h3>
    <p class="muted small">${[d.source && `来源：${esc(d.source)}`, d.imported && `${esc(d.imported)} 导入`, d.confirmed && `${esc(d.confirmed)} 确认过映射`,
      d.usedBy?.length ? `在用：${esc(d.usedBy.map(u => `${u.modelName} · ${u.slotName}`).join('、'))}` : '未添加到哪个模型上'].filter(Boolean).join('；')}</p>
    ${d.notes?.length ? `<ul class="list small muted">${d.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <p class="small"><b>映射</b>：出图时 ArtLoom 把这些值填进工作流（${d.unsure?.length ? `<span class="warn">${d.unsure.length} 项认不准，请选一下再保存</span>` : '自动认的，不对就改'}）</p>
    <table>${d.fields.map(row).join('')}</table>
    <p class="set-acts"><button class="btn primary" data-wfsave>保存映射</button> <button class="btn" data-wfredetect>重新自动认</button></p>
    <h3>本机能否运行</h3>${workflowCheckHtml(k)}
    <p class="set-acts"><button class="btn" data-wfcheck ${k?.busy ? 'disabled' : ''}>检查本机</button></p>
    <h3>试跑一张</h3>
    <p class="muted small">出的图放在 data/.chat/workflow-tests，不写入出图记录。${canTry ? '' : '先「检查本机」（需运行 ComfyUI），节点和模型文件齐全后才能试跑。'}</p>
    <textarea data-wftry="prompt" rows="3" style="width:100%" placeholder="正向提示词">${esc(wfUi.tryPrompt || '')}</textarea>
    ${d.mapping.negative ? `<textarea data-wftry="negative" rows="2" style="width:100%;margin-top:6px" placeholder="负向提示词（空着就照工作流里写的）">${esc(wfUi.tryNegative || '')}</textarea>` : ''}
    ${d.mapping.images?.length ? `<p class="small">参考图（按顺序，${d.mapping.images.length} 个槽）<input type="file" data-wftryimgs accept="image/*" multiple></p>` : ''}
    <p class="set-acts"><button class="btn primary" data-wftrygo ${canTry && !(j && j.state === 'running') ? '' : 'disabled'}>试跑一张</button>
      <span class="muted small" data-wftrystatus>${j ? (j.state === 'running' ? drawProgressHtml(j.progress, j.step || '出图中') : j.state === 'done' ? `已完成（seed ${j.seed}，${j.secs?.[0]} 秒）。不再使用时可在上方「释放显存」` : '试跑失败：' + esc(j.error)) : ''}</span></p>
    ${j?.state === 'done' ? `<div class="refs">${j.files.map(f => `<figure><img src="${dataUrl(f)}" data-zoom="${dataUrl(f)}" alt=""></figure>`).join('')}</div>` : ''}`;
  const keep = () => { wfUi.tryPrompt = box.querySelector('[data-wftry=prompt]')?.value || ''; wfUi.tryNegative = box.querySelector('[data-wftry=negative]')?.value || ''; };
  box.querySelectorAll('[data-wftry]').forEach(t => t.oninput = keep);
  box.querySelector('[data-wfsave]').onclick = async () => {
    const mapping = {};
    for (const c of box.querySelectorAll('[data-wfmap]')) {
      if (c.dataset.wfmap === 'images') mapping.images = c.value.split(/[,，\s]+/).map(s => s.replace(/^#/, '')).filter(Boolean).map(n => [n, 'image']);
      else if (c.value) mapping[c.dataset.wfmap] = c.value.split('|');
    }
    try { wfUi.detail = await api('PUT', `/api/workflows/${encodeURIComponent(d.id)}/mapping`, { mapping }); toast('映射已保存'); paintWorkflowDetail(modelId); }
    catch (e) { toast(e.message); }
  };
  box.querySelector('[data-wfredetect]').onclick = async () => {
    try { wfUi.detail = await api('POST', `/api/workflows/${encodeURIComponent(d.id)}/redetect`); toast('重新认了一遍'); paintWorkflowDetail(modelId); }
    catch (e) { toast(e.message); }
  };
  box.querySelector('[data-wfcheck]').onclick = () => runWorkflowCheck(d.id, modelId);
  bindPluginButtons();
  box.querySelector('[data-wftrygo]').onclick = async () => {
    keep();
    const files = [...(box.querySelector('[data-wftryimgs]')?.files || [])];
    try {
      const images = await Promise.all(files.map(async f => ({ filename: f.name, dataBase64: await fileToBase64(f) })));
      wfUi.tryJob = await api('POST', `/api/workflows/${encodeURIComponent(d.id)}/try`, { prompt: wfUi.tryPrompt, negative: wfUi.tryNegative || undefined, images });
      drawCardTrack('comfy:' + wfUi.tryJob.id);
      watchWorkflowTry(modelId);
    } catch (e) { toast(e.message); }
  };
}
let wfTryTimer = 0;
function watchWorkflowTry(modelId) {
  clearInterval(wfTryTimer);
  paintWorkflowDetail(modelId);
  wfTryTimer = setInterval(async () => {
    let list;
    try { list = await api('GET', '/api/comfy/jobs'); } catch { return; }
    const j = list.find(x => x.id === wfUi.tryJob?.id);
    if (!j) return;
    wfUi.tryJob = j;
    const st = document.querySelector('[data-wftrystatus]');
    if (j.state === 'running') { if (st) st.innerHTML = drawProgressHtml(j.progress, j.step || '出图中'); return; }
    clearInterval(wfTryTimer);
    toast(j.state === 'done' ? `试跑完成（${j.secs?.[0]} 秒）` : '试跑失败：' + j.error);
    notifyDone({ ok: j.state === 'done', text: j.state === 'done' ? '试跑完成' : '试跑失败：' + j.error, where: j.try ? `工作流 ${j.try}` : '', href: modelId ? '#/model/' + encodeURIComponent(modelId) : '#/models', job: 'comfy:' + j.id });
    paintWorkflowDetail(modelId);
  }, 3000);
}
