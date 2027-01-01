// ArtLoom 前端 · 模型页最上面的「在本机出图」：装 ComfyUI、下模型，一个按钮做完（后台 app/local-setup.mjs，GET /api/local-setup）。
// 没有一个本地模型能用时才自己出来；模型卡上的「下载」也打开它（lsOpen）。只用在线模型的人可以收起（记在 localStorage）。
// 正在装时每 1.5 秒问一次进度，页面看不见时改成 5 秒（要报完成，不能停）。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const LS_LATER = 'artloom.setupLater';
const ls = { d: null, pick: '', root: '', open: false, timer: 0, busy: false, later: (() => { try { return localStorage.getItem(LS_LATER) === '1'; } catch { return false; } })() };
const lsRunning = () => ls.d?.job?.state === 'running';
const lsName = m => m.name.replace(/[（(]ComfyUI[）)]\s*$/, '').trim();
const lsModel = id => ls.d?.models.find(m => m.id === id);
const lsNone = () => !!ls.d && !ls.d.models.some(m => m.ready); // 一个能用的本地模型都没有
const lsShow = () => !!ls.d && (!!ls.d.job || ls.open || (lsNone() && !ls.later));
// 面板里正列着、还没装的：下面就不再摆一遍同样的卡
const lsListed = id => lsShow() && lsNone() && !!lsModel(id);
const lsCanGet = id => { const m = lsModel(id); return !!m && !m.ready && !lsRunning() && (!!ls.d.home || ls.d.canInstall); };

async function loadLocalSetup() {
  clearTimeout(ls.timer);
  const was = ls.d?.job;
  try { ls.d = await api('GET', '/api/local-setup'); } catch { if (!was) ls.d = null; } // 旧后台没有这个接口；装到一半偶尔问不到就接着问
  const j = ls.d?.job;
  if (was?.state === 'running' && j && j.id === was.id && j.state !== 'running') await lsEnded(j);
  lsPaint();
  if (lsRunning()) ls.timer = setTimeout(loadLocalSetup, pageUnseen() ? 5000 : 1500);
}
async function lsEnded(j) {
  const m = lsModel(j.model), name = m ? lsName(m) : '';
  if (j.state === 'done' || j.step === 'model') { comfyHomeInfo = null; drawModelsCache = null; fit.r = null; }
  if (j.state === 'cancelled') return;
  notifyDone({ ok: j.state === 'done', text: j.state === 'done' ? '安装完成，可以在本机出图了' : '安装未完成', where: name, href: '#/models' });
  if (j.state === 'done' && !document.getElementById('ml-use')) toast(`${name} 已安装，可以在本机出图了`);
  if (!document.getElementById('ml-use')) return;
  paintComfyPanel(); loadModelFit(); loadModelFiles(); refreshModelsSection();
}
// 正在装时只换进度那一块，免得整页每秒重画
function lsPaint() {
  const el = document.getElementById('ls-panel'), run = el?.querySelector('[data-lsrun]');
  if (run && lsRunning() && run.dataset.lsrun === ls.d.job.id) { el.querySelector('.ls-steps').outerHTML = lsSteps(ls.d); run.innerHTML = lsRunHtml(ls.d.job); return; }
  if (document.getElementById('ml-use')) paintModelsSection();
  if (document.getElementById('model-fit')) paintModelFit();
}
// 模型卡、「添加本地模型」里的「下载」：打开面板并选上这个
function lsOpen(id) {
  Object.assign(ls, { open: true, pick: id });
  if (ls.d.job && !lsRunning()) { ls.d.job = null; api('POST', '/api/local-setup/dismiss').catch(() => {}); }
  openModelSec('use'); paintModelsSection();
  document.querySelector('#ls-panel [data-lsgo]')?.focus({ preventScroll: true });
}

const lsLeft = s => s < 60 ? '不到 1 分钟' : s < 3600 ? `约 ${Math.ceil(s / 60)} 分钟` : `约 ${(s / 3600).toFixed(1)} 小时`;
function lsSteps(d) {
  const j = d.job, run = j?.state === 'running', m = lsModel(j?.model || ls.pick), ok = j?.state === 'done' || (!!d.home && !!m?.ready);
  const step = (state, icon, name, line, tip = '') => `<li data-st="${state}"${tip ? ` title="${esc(tip)}"` : ''}><i>${cineIcon(state === 'ok' ? 'check' : icon, 20)}</i><span><b>${name}</b><small>${esc(line)}</small></span></li>`;
  const g = d.gpu, home = !!d.home;
  return `<ol class="ls-steps">
    ${step(g.ok || (home && g.known) ? 'ok' : 'bad', 'desk', '显卡', g.name ? g.name.replace(/^NVIDIA (GeForce )?/i, '') + (g.vram ? ` · ${gbOf(g.vram)}` : '') : '未读取到')}
    ${step(home ? 'ok' : run && j.step === 'comfy' ? 'now' : 'todo', 'box', 'ComfyUI', home ? '已安装' : '免费的出图软件', home ? d.home : '在本机运行模型的软件，由 ArtLoom 在后台启动，无需自己操作')}
    ${step(ok ? 'ok' : run && j.step === 'model' ? 'now' : 'todo', 'image', '模型', m ? lsName(m) : '决定画风和能力')}
  </ol>`;
}
function lsRunHtml(j) {
  const word = j.stage === 'extract' ? '正在解压 ComfyUI' : j.stage === 'verify' ? `正在校验 ${j.file}` : `正在下载 ${j.file}`;
  const pct = j.total && j.stage !== 'extract' ? Math.min(100, j.bytes / j.total * 100) : null, left = j.speed > 1e4 && j.total ? (j.total - j.bytes) / j.speed : null;
  const note = j.stage === 'extract' ? '文件较多，可能需要几分钟' : j.stage === 'verify' ? '检查文件是否完整' : [pct != null && `${gbOf(j.bytes)} / ${gbOf(j.total)}`, j.speed > 1e4 && `${fmtBytes(Math.round(j.speed))}/秒`, left != null && `剩余${lsLeft(left)}`].filter(Boolean).join(' · ') || '正在连接…';
  return `<div class="ls-now"><b>${esc(word)}</b><span class="muted small">${esc(note)}</span></div>
    <progress class="ls-bar" max="100"${pct == null ? '' : ` value="${pct.toFixed(1)}"`} aria-label="安装进度"></progress>
    <div class="ls-foot"><span class="muted small">可以离开此页继续使用。请勿关闭电脑；中断后再次安装会接着下载。</span><button type="button" class="btn" data-lscancel>取消</button></div>`;
}
const lsHomeBtn = '<button type="button" class="btn" data-lshome title="本机已有 ComfyUI（便携版、桌面版、自行克隆或 Stability Matrix 安装的均可）">已有 ComfyUI，指定位置…</button>';
function localSetupHtml() {
  const d = ls.d;
  if (!d) return '';
  if (!lsShow()) return lsNone() ? `<div class="ls-mini">${cineIcon('chip', 22)}<span>本机出图尚未安装</span><button type="button" class="btn" data-lsback>安装…</button></div>` : '';
  const j = d.job, wrap = body => `<section class="ls" id="ls-panel" aria-label="在本机出图">
    <header><h2>在本机出图</h2><span class="muted">安装一次，之后免费出图，不限张数</span>${lsRunning() || j?.state === 'done' ? '' : `<button type="button" class="cine-btn" data-lslater title="${lsNone() ? '暂不安装（不影响在线模型）' : '收起'}" aria-label="收起">${cineIcon('x')}</button>`}</header>${lsSteps(d)}${body}</section>`;
  if (lsRunning()) return wrap(`<div class="ls-run" data-lsrun="${esc(j.id)}">${lsRunHtml(j)}</div>`);
  if (j?.state === 'done') return wrap(`<div class="ls-run ls-done"><div class="ls-now"><b>安装完成</b><span class="muted small">首次出图需启动 ComfyUI 并载入模型，约需几分钟</span></div>
    <div class="ls-foot"><button type="button" class="btn" data-lsclose>关闭</button><button type="button" class="btn primary" data-lstry="${esc(j.model)}">去出一张</button></div></div>`);
  const err = j?.state === 'error' ? `<div class="ls-err" role="alert">${cineIcon('bell', 22)}<span><b>安装未完成</b><span class="small">${esc(j.error)}</span></span></div>` : '';
  // 装不了：说清为什么、能怎么办
  if (!d.home && !d.canInstall) {
    const win = d.platform === 'win32';
    return wrap(`${err}<div class="ls-run"><div class="ls-now"><b>${!win ? '一键安装仅支持 Windows' : d.gpu.known ? '此显卡不支持一键安装' : '未读取到 NVIDIA 显卡'}</b>
      <span class="muted small">${win ? '一键安装需要 NVIDIA 显卡。其他显卡可按 ComfyUI 官方说明自行安装，速度可能较慢；也可以直接使用下方的在线模型。' : '请按官方说明安装 ComfyUI，然后在此指定位置。'}</span></div>
      <div class="ls-foot"><a class="btn" href="https://docs.comfy.org/installation/system_requirements" target="_blank" rel="noopener">官方安装说明 ↗</a>${lsHomeBtn}</div></div>`);
  }
  const list = d.models.filter(m => !m.ready).sort((a, b) => (b.id === d.recommended) - (a.id === d.recommended));
  if (!list.length) return d.home ? '' : wrap(`<div class="ls-foot">${lsHomeBtn}</div>`);
  if (!list.some(m => m.id === ls.pick)) ls.pick = (list.find(m => m.id === j?.model) || list.find(m => m.id === d.recommended) || list[0]).id;
  const m = lsModel(ls.pick), need = (d.home ? 0 : d.comfyBytes) + m.bytes, drives = d.drives || [];
  const root = drives.find(x => x.root === (ls.root || j?.root))?.root || drives[0]?.root || '';
  const low = drives.length && drives.find(x => x.root === root).free < (d.home ? 0 : d.needBytes) + m.bytes + 2 * 2 ** 30;
  return wrap(`${err}<div class="ls-pick" role="radiogroup" aria-label="选择模型">${list.map(x => `<label class="ls-model${x.fit?.status === 'no' ? ' no' : ''}" style="--h:${mlHue(x.name)}"><input type="radio" name="lsmodel" value="${esc(x.id)}" ${x.id === m.id ? 'checked' : ''}>
      <span class="ls-head">${brandImg(brandOf(lsName(x)), 'ls-logo') || mlMark(x.name)}<b>${esc(lsName(x))}</b>${x.id === d.recommended ? '<span class="tag ok">推荐</span>' : ''}</span>
      <span class="ls-line">${esc(x.line)}</span><span class="ls-meta">${fitChip(x.fit)}<span>${gbOf(x.bytes)}</span>${x.license ? `<span>${esc(x.license)}</span>` : ''}</span></label>`).join('')}</div>
    <div class="ls-foot">${drives.length ? `<label class="ls-drive${low ? ' low' : ''}">安装到<select data-lsroot>${drives.map(x => `<option value="${esc(x.root)}" ${x.root === root ? 'selected' : ''}>${esc(x.root)}（剩余 ${gbOf(x.free)}）</option>`).join('')}</select></label>` : ''}
      ${d.home ? '' : lsHomeBtn}<span class="ls-go">${j?.offline ? '<button type="button" class="btn primary" data-lsgo="mirror" title="从 hf-mirror.com 下载（国内可访问的镜像），文件照常校验">改用镜像下载</button>' : ''}
      <button type="button" class="btn${j?.offline ? '' : ' primary'}" data-lsgo ${low ? 'disabled title="此硬盘空间不足"' : ''}>${j?.state === 'error' ? '重试' : j?.state === 'cancelled' ? '继续安装' : d.home ? '下载' : '安装'}（约 ${gbOf(need)}）</button></span></div>`);
}
async function lsStart(mirror) {
  if (ls.busy) return;
  ls.busy = true;
  const root = document.querySelector('[data-lsroot]')?.value;
  try { ls.d.job = await api('POST', '/api/local-setup/start', { model: ls.pick, ...(root ? { root } : {}), ...(mirror ? { mirror: true } : {}) }); }
  catch (e) { ls.d.job = { state: 'error', error: e.message, model: ls.pick, root }; }
  ls.busy = false;
  lsPaint();
  if (lsRunning()) { clearTimeout(ls.timer); ls.timer = setTimeout(loadLocalSetup, 800); }
}
const lsDismiss = () => { Object.assign(ls, { open: false }); ls.d.job = null; api('POST', '/api/local-setup/dismiss').catch(() => {}); };
const lsLater = on => { ls.later = on; try { on ? localStorage.setItem(LS_LATER, '1') : localStorage.removeItem(LS_LATER); } catch { /* 记不了就只管这次 */ } };
function bindLocalSetup(box) {
  const on = (s, f) => box.querySelectorAll(s).forEach(b => b.onclick = () => f(b));
  on('[data-lsgo]', b => lsStart(b.dataset.lsgo === 'mirror'));
  on('[data-lsback]', () => { lsLater(false); ls.open = true; paintModelsSection(); });
  on('[data-lslater]', () => { lsDismiss(); if (lsNone()) lsLater(true); paintModelsSection(); });
  on('[data-lsclose]', () => { lsDismiss(); paintModelsSection(); });
  on('[data-lsget]', b => lsOpen(b.dataset.lsget));
  on('[data-lshome]', async b => { b.disabled = true; await pickComfyHome(); b.disabled = false; });
  on('[data-lstry]', b => {
    lsDismiss();
    createUi.kind = 'image'; createUi.use = b.dataset.lstry;
    try { localStorage.setItem(CREATE_USE, JSON.stringify({ ...JSON.parse(localStorage.getItem(CREATE_USE) || '{}'), image: b.dataset.lstry })); } catch { /* 不记 */ }
    location.hash = '#/create';
  });
  box.querySelectorAll('[name=lsmodel]').forEach(r => r.onchange = () => { ls.pick = r.value; paintModelsSection(); document.querySelector('[name=lsmodel]:checked')?.focus({ preventScroll: true }); });
  const sel = box.querySelector('[data-lsroot]');
  if (sel) sel.onchange = () => { ls.root = sel.value; paintModelsSection(); };
  // 取消在进度那一块里，会整块换掉：绑在外面
  const run = box.querySelector('[data-lsrun]');
  if (run) run.onclick = async e => { if (!e.target.closest('[data-lscancel]')) return; e.target.disabled = true; try { await api('POST', '/api/local-setup/cancel'); } catch (x) { toast(x.message); } setTimeout(loadLocalSetup, 300); };
}
onPageSight(seen => { if (seen && lsRunning()) loadLocalSetup(); });
