// ArtLoom 前端 · ComfyUI 插件：模型页的「ComfyUI 插件」面板、工作流「检查本机」缺节点旁的「安装」（后台是 app/comfy-plugins.mjs）。
// 只列可信名单里的插件（模型档案、工作流里写明的 plugins），装、更新、卸载前都弹确认框。
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// plugUi：{ info: GET /api/comfy/plugins 的结果, err, timer }
const plugUi = { info: null, err: '', timer: 0 };
const PLUG_ACT = { install: '安装', update: '更新', uninstall: '卸载' };
async function loadPlugins() {
  try { plugUi.info = await api('GET', '/api/comfy/plugins'); plugUi.err = ''; }
  catch (e) { plugUi.err = e.message; }
  repaintPlugins();
  if (plugRunning()) watchPlugins();
}
const plugRunning = () => (plugUi.info?.jobs || []).find(j => j.state === 'running') || null;
const plugJobOf = dir => (plugUi.info?.jobs || []).filter(j => j.dir === dir).at(-1) || null;
const plugOf = dir => (plugUi.info?.plugins || []).find(p => p.dir === dir) || null;

// 一个插件的小标：正在做 / 已装 / 没装
function plugChip(p) {
  const j = plugJobOf(p.dir);
  if (j?.state === 'running') return `<span class="state-chip" data-state="busy" title="${esc(j.line || j.step || '')}">${PLUG_ACT[j.action]}中</span>`;
  if (j?.state === 'done') return `<span class="state-chip" data-state="busy" title="custom_nodes\\${esc(p.dir)}：重启 ComfyUI 后生效（顶栏「模型与服务」里关掉 ComfyUI，下次出图时自动启动）">要重启 ComfyUI</span>`;
  return p.installed ? `<span class="state-chip" data-state="on" title="在 custom_nodes\\${esc(p.dir)}">已安装</span>` : '<span class="state-chip" title="custom_nodes 里没有">未安装</span>';
}
// 按钮：没装给「安装」，装了给「更新」「卸载」；做不了的灰掉，悬停写为什么
function plugButtons(p, { primary = false } = {}) {
  const info = plugUi.info, run = plugRunning();
  const why = !info ? (plugUi.err || '尚未读取本机情况') : run ? `正在${PLUG_ACT[run.action]} ${run.name}，请等待完成` : '';
  const b = (act, label, off, cls = '') => `<button class="btn ${cls}" data-plugact="${act}" data-plugdir="${esc(p.dir)}" ${off ? `disabled title="${esc(off)}"` : `title="${esc(plugActTip(act, p))}"`}>${label}</button>`;
  if (!p.installed) return b('install', '安装', why || info.reason, primary ? 'primary' : '');
  const full = plugOf(p.dir) || p;
  return b('update', '更新', why || info.reason || (!full.git ? '并非通过 git 安装，无法更新，请卸载后重新安装' : '')) + ' ' + b('uninstall', '卸载', why || (!info.home ? '未找到 ComfyUI' : ''));
}
const plugActTip = (act, p) => act === 'install' ? `从 ${p.repo} 下载到 custom_nodes，装好依赖` : act === 'update' ? '拉作者的新代码，重装依赖' : `删除 custom_nodes\\${p.dir}`;
// 最近一次任务的一行：在做什么、没成的原因、做完要重启
function plugJobLine(p) {
  const j = plugJobOf(p.dir);
  if (!j) return '';
  if (j.state === 'running') return `<div class="plug-job small muted">${esc(j.step || '准备')}…${j.line ? ` <span title="${esc(j.line)}">${esc(j.line.slice(0, 80))}</span>` : ''}</div>`;
  if (j.state === 'error') return `<div class="plug-job small warn" title="${esc(j.error)}">${PLUG_ACT[j.action]}失败：${esc(String(j.error).split('\n')[0])}</div>`;
  return `<div class="plug-job small">${PLUG_ACT[j.action]}好了${j.pip ? '（依赖也装了）' : ''}，重启 ComfyUI 后生效。</div>`;
}

// 模型页的面板：一行一个插件，名字（悬停看仓库、管哪些节点、写在哪份档案）· 小标 · 仓库 ↗ · 按钮
function pluginsPanelHtml() {
  const info = plugUi.info, list = info?.plugins || [];
  const head = `<div class="panel-head"><h2 title="只列模型档案、工作流里写明的插件（可信名单），不从网上搜">ComfyUI 插件 <span class="muted small">${list.length ? `${list.filter(p => p.installed).length}/${list.length} 已安装` : ''}</span>
    ${info?.reason ? `<span class="state-chip" data-state="bad" title="${esc(info.reason)}">无法安装</span>` : ''}</h2></div>`;
  if (plugUi.err) return `${head}<p class="warn small">${esc(plugUi.err)}</p>`;
  if (!info) return `${head}<p class="muted small">读取中…</p>`;
  return `${head}${list.map(p => `<div class="plug-row">
      <b class="plug-name" title="${esc(`${p.repo}\n节点：${p.nodes.join('、') || '档案中未填写'}\n写在：${p.from.join('、')}`)}">${esc(p.name)}</b>
      ${plugChip(p)}
      <a class="small" href="${esc(p.repo)}" target="_blank" rel="noopener" title="${esc(p.repo)}">仓库 ↗</a>
      <span class="set-acts">${plugButtons(p)}</span></div>${plugJobLine(p)}`).join('')}
    ${info.bad?.length ? `<p class="small warn" title="${esc(info.bad.map(b => `${b.from}：${b.name}（${b.why}）`).join('\n'))}">${info.bad.length} 条插件格式有误，未列出</p>` : ''}`;
}
function repaintPlugins() {
  paintModelSums(); // models.js
  const el = document.getElementById('comfy-plugins');
  if (el) { el.hidden = !!plugUi.info && !plugUi.info.plugins?.length && !plugUi.err; el.innerHTML = pluginsPanelHtml(); }
  // 工作流「检查本机」里缺节点旁的按钮
  document.querySelectorAll('[data-plugcheck]').forEach(x => {
    const p = { ...(plugOf(x.dataset.plugcheck) || {}), ...JSON.parse(x.dataset.plug || '{}') };
    x.innerHTML = plugCheckInner(p);
  });
  bindPluginButtons();
}
// 检查结果里一个插件那一行的后半段（小标、按钮、任务）：c.plugins 的一项 { dir, name, repo, nodes, installed }
function plugCheckInner(p) {
  const full = plugOf(p.dir), q = { ...p, installed: full ? full.installed : p.installed };
  const still = q.installed && !plugJobOf(p.dir) ? ' <span class="state-chip" data-state="busy" title="custom_nodes 中已存在，但 ComfyUI 未识别：请重启 ComfyUI 后重新检查">要重启 ComfyUI</span>' : plugChip(q);
  return `${still} ${plugButtons(q, { primary: true })}${plugJobLine(q)}`;
}
function plugCheckHtml(c) {
  const li = p => `<li><span class="tag bad-tag">缺</span> ${p.nodes.map(n => `<code>${esc(n)}</code>`).join('、')}
    <span class="small">← 插件 <a href="${esc(p.repo)}" target="_blank" rel="noopener" title="${esc(p.repo)}">${esc(p.name)}</a></span>
    <span data-plugcheck="${esc(p.dir)}" data-plug="${esc(JSON.stringify(p))}">${plugCheckInner(p)}</span></li>`;
  const unknown = c.unknownNodes || c.missingNodes.filter(n => !(c.plugins || []).some(p => p.nodes.includes(n)));
  return `<p class="warn">缺 ${c.missingNodes.length} 种节点${unknown.length ? '（更新 ComfyUI 或装对应的插件）' : '，装上插件就有'}</p>
    <ul class="check-list">${(c.plugins || []).map(li).join('')}${unknown.map(n => `<li><span class="tag bad-tag">缺</span> <code>${esc(n)}</code></li>`).join('')}</ul>`;
}

function bindPluginButtons() {
  document.querySelectorAll('[data-plugact]').forEach(b => b.onclick = () => pluginAction(b.dataset.plugact, b.dataset.plugdir));
}
async function pluginAction(act, dir) {
  const p = plugOf(dir);
  if (!p) return toast('这个插件不在可信名单里');
  const where = `custom_nodes\\${p.dir}`;
  const text = act === 'install'
    ? `装插件即在本机运行第三方代码：它能读写你的文件、联网，ComfyUI 每次启动都会跑它。只装信得过的。\n从 ${p.repo} 下载到 ${where}；有 requirements.txt 就用 ComfyUI 自带的 Python 装依赖，可能要几分钟。\n这个插件写在：${p.from.join('、')}。安装后重启 ComfyUI 后生效。`
    : act === 'update'
    ? `更新就是下载作者的新代码、重装依赖，同样会在本机运行第三方代码。\n从 ${p.repo} 拉新代码到 ${where}；你改过插件里的文件就拉不下来。\n更新完重启 ComfyUI 后生效。`
    : `会删除 ${where} 整个文件夹（插件里你改过的设置也一起删）。\n用到它的节点的工作流会无法运行。卸载后重启 ComfyUI 后生效。`;
  if (!await askConfirm(`${PLUG_ACT[act]}插件 ${p.name}？`, text, { ok: PLUG_ACT[act], danger: act !== 'update' })) return;
  try {
    const j = await api('POST', `/api/comfy/plugins/${act}`, { dir });
    plugUi.info.jobs = [...(plugUi.info.jobs || []).filter(x => x.id !== j.id), j];
    repaintPlugins();
    watchPlugins();
  } catch (e) { toast(e.message); }
}
// 有任务在做：每秒问一次，做完了重读一遍（装没装），提示要重启
function watchPlugins() {
  clearInterval(plugUi.timer);
  plugUi.timer = setInterval(async () => {
    let jobs;
    try { jobs = await api('GET', '/api/comfy/plugins/jobs'); } catch { return; }
    const was = plugRunning();
    if (plugUi.info) plugUi.info.jobs = jobs;
    const still = jobs.find(j => j.state === 'running');
    if (still) { repaintPlugins(); return; }
    clearInterval(plugUi.timer);
    const j = was && jobs.find(x => x.id === was.id);
    if (j) toast(j.state === 'done' ? `${j.name} ${PLUG_ACT[j.action]}好了，重启 ComfyUI 后生效` : `${j.name} ${PLUG_ACT[j.action]}失败：${String(j.error).split('\n')[0]}`);
    loadPlugins();
  }, 1000);
}
