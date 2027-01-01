// ArtLoom 前端 ·「其他工具」：别的项目、AI 直接跑出图命令时，正在做什么、做到哪一步、做好的成品或失败的原因（后台 app/tool-jobs.mjs）。
// 创作页（首页）列出来，结束了的留 24 小时；在别的页面时，左下角「出图中」小卡照样显示（draw-card.js，也由它轮询，拿到新的表就调 toolJobsTake）。
// 这里只看：报价由发起的工具问用户、确认，ArtLoom 不代为确认。
// 普通脚本（不是模块），排在 draw-card.js 前面；加载顺序见 index.html。
'use strict';

const TOOL_ROWS = 4; // 结束了的先列几条，更早的收起来
const toolUi = { jobs: [] };
const toolBusy = x => x.state === 'running' || x.state === 'quoting';
const toolMedia = x => ({ video: '视频', '3d': '3D 模型', rig: '绑定骨骼' })[x.media] || (x.convert ? '转换' : '图片');
// 做的是什么：配方或角色的名字，没有就写类型
function toolWhat(x) {
  const r = x.recipe && (LIB?.recipes || []).find(y => y.id === x.recipe), c = x.character && (LIB?.characters || []).find(y => y.id === x.character);
  return [r ? recipeName(r) : x.recipe || (c && c.name !== x.from ? c.name : ''), x.version, !x.recipe || x.convert || x.media ? toolMedia(x) : ''].filter(Boolean).join(' · ');
}
const toolNum = x => x.media ? '' : `${x.state === 'done' ? x.files.length : x.count} 张`;
const toolChip = (t, st, tip = '') => `<span class="state-chip" data-state="${st}" title="${esc(tip)}">${esc(t)}</span>`;
function toolState(x) {
  if (x.state === 'quoting') return toolChip('报价中', 'busy', '尚未计费');
  if (x.state === 'running') return toolChip('生成中', 'busy', x.step);
  if (x.state === 'quote') return toolChip(`待确认报价${x.quote ? `：${priceText(x.quote)}` : ''}`, 'busy', `尚未计费，请在「${x.from}」的对话中确认`);
  if (x.state === 'done') return toolChip('已完成', 'on');
  return toolChip('失败', 'bad', x.error);
}
function toolJobRow(x) {
  const pics = x.media || x.state !== 'done' ? [] : x.files.slice(0, 6), busy = toolBusy(x);
  const model = x.model ? modelLabel(x.jimengModel ? { jimengModel: x.jimengModel } : x.model) : '', text = (x.prompt || '').replace(/\s+/g, ' ').trim();
  const open = x.state === 'done' && x.files.length ? `<button type="button" class="btn" data-toolopen="${esc(x.id)}">${x.convert ? '前往配方' : '查看'}</button>` : '';
  return `<div class="task-row" data-tool="${esc(x.id)}"><div class="task-main"><div><b>${esc(x.from)}</b> <span class="muted small">${[toolWhat(x), toolNum(x), model, draftTime(x.startedAt)].filter(Boolean).map(esc).join(' · ')}</span> ${toolState(x)}</div>
      ${text ? `<div class="task-prompt small" title="${esc(x.prompt)}">${esc(text)}</div>` : ''}
      ${busy ? `<div>${drawProgressHtml(x.progress, x.step || '准备中…')}</div>` : ''}
      ${x.state === 'failed' ? `<div class="err small">${esc(x.error)}${x.fetchable ? '。已提交的成品可由该工具取回，不再计费' : ''}</div>` : ''}
      ${pics.length ? `<div class="task-refs create-done">${pics.map(f => `<span class="create-pic"><img src="${thumbUrl(f)}" data-zoom="${dataUrl(f)}" data-caption="${esc(`${x.from} · ${text.slice(0, 60)}`)}" alt=""></span>`).join('')}</div>` : ''}</div>
    <div class="acts">${open}${busy ? '' : `<button type="button" class="btn icon-btn" data-tooldrop="${esc(x.id)}" title="从列表移除" aria-label="从列表移除">✕</button>`}</div></div>`;
}
function toolJobsHtml(jobs) {
  if (!jobs.length) return '';
  const at = x => x.endedAt || x.startedAt || 0, busy = jobs.filter(toolBusy), rest = jobs.filter(x => !toolBusy(x)).sort((a, b) => at(b) - at(a)), more = rest.slice(TOOL_ROWS);
  return `<div class="draft-tasks tool-jobs"><h2 title="Claude、Codex 等工具和其他项目通过出图命令发起的任务；结束后保留 24 小时，成品在「作品」页">其他工具 ${busy.length ? `<span class="muted small">进行中 ${busy.length}</span>` : ''}</h2>
    ${[...busy, ...rest.slice(0, TOOL_ROWS)].map(toolJobRow).join('')}
    ${more.length ? `<details><summary class="small">更早的 ${more.length} 项</summary>${more.map(toolJobRow).join('')}</details>` : ''}</div>`;
}
function toolJobsPaint() {
  const box = view.querySelector('[data-tooljobs]');
  if (!box) return;
  createPaintDeck(); // create.js：左上角「待处理」的数字
  // 还是这几条、状态没变：只换在做的那几行（上面没有按钮），别的不动，正点着的按钮、缩略图不会被换掉
  const key = JSON.stringify(toolUi.jobs.map(x => [x.id, x.state, x.from])) + (LIB ? 1 : 0);
  if (box._key === key) {
    for (const x of toolUi.jobs.filter(toolBusy)) { const el = box.querySelector(`[data-tool="${CSS.escape(x.id)}"]`); if (el) el.outerHTML = toolJobRow(x); }
    return;
  }
  const open = box.querySelector('details')?.open;
  box._key = key;
  box.innerHTML = toolJobsHtml(toolUi.jobs);
  if (open && box.querySelector('details')) box.querySelector('details').open = true;
  const of = id => toolUi.jobs.find(x => x.id === id);
  box.querySelectorAll('[data-toolopen]').forEach(b => b.onclick = () => toolOpen(of(b.dataset.toolopen)));
  box.querySelectorAll('[data-tooldrop]').forEach(b => b.onclick = async () => {
    const id = b.dataset.tooldrop;
    try { await api('POST', `/api/jobs/${encodeURIComponent(id)}/dismiss`); toolJobsTake(toolUi.jobs.filter(x => x.id !== id)); } catch (e) { toast(e.message); }
  });
}
function toolJobsTake(jobs) { toolUi.jobs = jobs.filter(x => x.kind === 'tool'); toolJobsPaint(); }
// 打开成品：转换配方的去那个配方，别的打开作品详情
async function toolOpen(x) {
  if (x.convert) { location.hash = `#/recipe/${encodeURIComponent(x.recipe)}`; return load().then(render, () => {}); }
  const f = x.files.at(-1);
  try { draftUi.data = await api('GET', '/api/drafts'); } catch (e) { return toast(e.message); }
  if (f && draftItemOf(f).it) draftInfo(f); else toast('找不到这件作品，可能已删除或移动');
}
