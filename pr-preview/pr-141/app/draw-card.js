// ArtLoom 前端 · 「出图中」小卡：出图时去了别的页面，左下角固定一张小卡：在出什么、进度或状态，点了跳回发起的地方。
// 数据：GET /api/jobs（后台 app/running-jobs.mjs，把出图命令、本机 ComfyUI、批量重转的任务合成一张表）。
// - 在显示它进度的那一页不显示（页面开始看进度时调 core.js 的 drawCardTrack 记一笔）；设定图、局部重绘的进度在对话框里，对话框关了就显示；
//   刷新过页面、页面没接上的任务（单张转换、几批在线模型里靠前的）在发起页也显示，免得看不到。
// - 一个任务：一行「在出什么 + 状态小标」；几个：合成一行「出图中 2」，点开是列表（列表往上展开）。
// - 出好了：小标变「出好了」，点了去看图（对话框里出的设定图去「作品」页），8 秒后或点过就消失；没出成：小标「没出成」，原因在悬停和那一行里，点 × 才消失。
// - 其他工具发起的（kind: 'tool'，tool-jobs.js）：在创作页列着，那一页不显示小卡；点了去创作页看进度，做好了直接打开成品。
// - 只在这次打开页面后见过它在出的才报「出好了」（刷新页面不会冒出一堆旧的）。
// - 轮询：有别处的任务在出每 2 秒一次；只有发起页上的在出 6 秒一次（看它出完没，出完了别到别的页面再报）；
//   没有在出的每 10 秒问一次（其他工具随时可能开始），切页面、关对话框、回到窗口时问一次；页面藏起来（最小化、切到别的标签）时停，弹得了系统通知的改成 10 秒一次（报其他工具做完了）；
//   嵌在别的软件里、切到别的页时（core.js 的 pageOffView），有在出的照常问，没有就停，回来马上问一次。
// 普通脚本（不是模块），用 core.js 的 api、esc、LIB、modal、ui、drawShown，recipe-draw.js 的 drawProgressCalc（运行时才调，不受加载顺序限制）。
'use strict';

const DC_FAST = 2000, DC_SLOW = 6000, DC_IDLE = 10000, DC_DONE_MS = 8000;
const dc = { jobs: [], seen: new Set(), gone: new Set(), doneAt: new Map(), open: false, timer: null, at: 0, asking: false, el: null };

// 地址比较：解开百分号编码再比（#/recipe/%E5%A4%A9 和 #/recipe/天 是同一页）
// 首页就是「创作」页（演示版不是）
const dcNorm = h => { if (!(typeof DEMO !== 'undefined' && DEMO) && /^#?\/?$/.test(h || '')) return '#/create'; try { return decodeURIComponent(h || ''); } catch { return h || ''; } };
// 页面上显示着它进度的那一页（core.js 的 drawShown：页面开始看进度时记的）；刷新过页面、没接上的没有
const dcShownAt = x => typeof drawShown !== 'undefined' ? drawShown.get(x.id) : undefined;
// 这个任务的进度现在就在眼前：在显示它进度的那一页；对话框里出的还要对话框开着
function dcHere(x) {
  if (x.kind === 'tool') return dcNorm(location.hash) === '#/create';
  const at = dcShownAt(x);
  if (at == null || dcNorm(location.hash) !== dcNorm(at)) return false;
  // 对话里的出图卡片：进度在「问 AI」面板里，面板开着才算在眼前
  if (x.chat) return typeof chatUi !== 'undefined' && !!chatUi.open;
  return !x.dialog || !!(typeof modal !== 'undefined' && modal.open);
}
// 点了去哪：在出的回显示进度的那一页（没有就回发起的地方）；出好了去看图。
function dcTarget(x) {
  if (dcActive(x) || x.state === 'failed') return dcShownAt(x) || x.href;
  return x.doneHref || x.href;
}
const MEDIA_WORD = { video: '视频', '3d': ' 3D 模型', rig: '绑定骨骼' };
const dcActive = x => x.state === 'running' || x.state === 'wait';
// 要显示的：在出的（不在发起页）；出好了、没出成的（这次见过它在出、没点掉、不在发起页）
function dcVisible(jobs = dc.jobs) {
  return jobs.filter(x => !dc.gone.has(x.id) && !dcHere(x) && (dcActive(x) || dc.seen.has(x.id)));
}

// 一句话：在出什么。名字从 LIB 找（找不到用 id），模型名不写（悬停里有）
function dcTitle(x) {
  const lib = typeof LIB !== 'undefined' && LIB ? LIB : {};
  const r = x.recipe && (lib.recipes || []).find(y => y.id === x.recipe);
  const rn = r ? (typeof recipeName === 'function' ? recipeName(r) : r.name || r.id) : x.recipe || '';
  const cn = x.character ? ((lib.characters || []).find(y => y.id === x.character)?.name || x.character) : '';
  const ver = [x.version, x.variant].filter(Boolean).join(' · ');
  switch (x.kind) {
    case 'recipe': return [rn, ver].filter(Boolean).join(' · ');
    case 'fix': return [rn, x.op || '修图'].filter(Boolean).join(' · ');
    case 'region': return `局部重绘 · ${rn || cn}`;
    case 'try': return `试跑「${x.label || x.model}」`;
    case 'sheet': case 'outfit': return `${cn} · ${x.label || (x.kind === 'outfit' ? '新造型' : '设定图')}`;
    case 'convert': return `${rn} · 转换`;
    case 'batch': return `${rn} · 批量重转`;
    case 'chat': return `问 AI · ${[rn, ver].filter(Boolean).join(' · ') || x.label || '出图'}`;
    case 'tool': return `${x.from} · ${toolWhat(x)}`;
    case 'create': return `创作 · ${rn || cn || (MEDIA_WORD[x.media] || '出图')}`;
    default: return rn || cn || '出图';
  }
}
// 状态小标：[文字, data-state, 悬停]
function dcChip(x) {
  if (x.state === 'done') return ['已完成', 'on', MEDIA_WORD[x.media] ? x.media === 'rig' ? '骨骼已绑定，点击查看' : `${MEDIA_WORD[x.media]}已生成，点击查看` : `完成 ${x.done || x.count} 张，点击查看`];
  if (x.state === 'failed') return [x.media ? '生成失败' : '出图失败', 'bad', x.error || '生成失败'];
  if (x.state === 'wait') return ['等确认', 'busy', '已报价，确认后开始出图'];
  if (x.kind === 'batch') return [`${x.done}/${x.count}`, 'busy', `批量重转：转好 ${x.done} 张，共 ${x.count} 张`];
  const c = typeof drawProgressCalc === 'function' && x.progress ? drawProgressCalc(x.progress) : null;
  const word = x.media ? '生成中' : '出图中', tip = c?.text || x.step || word;
  if (c?.f != null) return [`${Math.round(c.f * 100)}%`, 'busy', tip];
  return [x.count > 1 ? `${x.done}/${x.count}` : word, 'busy', tip];
}
const dcTip = x => [dcTitle(x), x.model, x.state === 'failed' ? x.error : ''].filter(Boolean).join('\n');
function dcRowHtml(x) {
  const [chip, st, tip] = dcChip(x), fin = !dcActive(x);
  const go = fin && x.state === 'done' ? `查看${x.media === 'rig' ? ' 3D 模型' : MEDIA_WORD[x.media] || '图片'}` : '返回查看';
  return `<div class="dc-row" data-dcid="${esc(x.id)}">
    <button type="button" class="dc-go" data-dcgo="${esc(x.id)}" title="${esc(dcTip(x) + '\n' + go)}"><span class="dc-title">${esc(dcTitle(x))}</span><span class="state-chip" data-state="${st}" title="${esc(tip)}">${esc(chip)}</span></button>
    ${x.state === 'failed' ? `<span class="dc-err small" title="${esc(x.error || '')}">${esc(x.error || '')}</span>` : ''}
    ${fin ? `<button type="button" class="dc-x" data-dcx="${esc(x.id)}" title="关闭" aria-label="关掉">✕</button>` : ''}</div>`;
}
// 几个任务合成的那一行：「出图中 2 · 出好 1」
function dcSummary(list) {
  const n = s => list.filter(x => x.state === s).length;
  return [['running', '出图中'], ['wait', '等确认'], ['done', '完成'], ['failed', '出图失败']].filter(([s]) => n(s)).map(([s, w]) => `${w} ${n(s)}`).join(' · ');
}
function dcHtml(list) {
  if (!list.length) return '';
  if (list.length === 1) return dcRowHtml(list[0]);
  const bad = list.some(x => x.state === 'failed'), busy = list.some(dcActive);
  return `${dc.open ? `<div class="dc-list">${list.map(dcRowHtml).join('')}</div>` : ''}
    <button type="button" class="dc-head" data-dctoggle aria-expanded="${dc.open}" title="${dc.open ? '收起' : '查看明细'}">
      <span class="dc-title">${esc(dcSummary(list))}</span><span class="state-chip" data-state="${bad ? 'bad' : busy ? 'busy' : 'on'}">${list.length} 件</span><span class="dc-caret" aria-hidden="true">${dc.open ? '▾' : '▴'}</span></button>`;
}

function dcPaint() {
  if (!dc.el) return;
  const list = dcVisible();
  // 出好了的显示满 8 秒自己消失；嵌着切走时不算，回来再数
  const now = Date.now();
  if (!pageOffView) for (const x of list) if (x.state === 'done' && !dc.doneAt.has(x.id)) dc.doneAt.set(x.id, now);
  if (!list.length) dc.open = false;
  dc.el.hidden = !list.length;
  dc.el.innerHTML = dcHtml(list);
  dc.el.classList.toggle('multi', list.length > 1);
}
function dcGo(x) {
  const to = dcTarget(x);
  if (!dcActive(x)) dc.gone.add(x.id);
  dc.open = false;
  if (x.kind === 'tool') { // tool-jobs.js
    dcPaint();
    if (x.state === 'done' && x.files?.length) return toolOpen(x);
    location.hash = '#/create';
    return;
  }
  // 配方：切到出图的那一版（和点系统通知一样，notify.js 的 notifyGo）
  if (x.recipe && x.version && typeof ui !== 'undefined') ui.version[x.recipe] = x.version;
  if (dcNorm(location.hash) === dcNorm(to)) { if (typeof render === 'function') render(); dcPaint(); }
  else location.hash = to; // hashchange 会再问一次、重画小卡
  // 出好的图是后台记进配方的，页面可能还没读到：重读一次
  if (x.state === 'done' && x.recipe && typeof load === 'function') load().then(render, () => {});
  // 对话里出的：回到对话所在的那一页，打开「问 AI」面板（卡片在里面）
  if (x.chat && typeof setChatOpen === 'function') setTimeout(() => setChatOpen(true), 0);
}

// 拿到一份新的任务表：记下见过在出的；在发起页上出完的就当已经看过了
function dcTake(jobs) {
  dcToolTell(jobs);
  for (const x of jobs) {
    if (dcActive(x)) dc.seen.add(x.id);
    else if (dcHere(x)) dc.gone.add(x.id);
  }
  dc.jobs = jobs;
}
// 其他工具发起的做完了：没有哪个页面在等它，由这里提醒（notify.js）。第一次拿到表时已经结束的不报
function dcToolTell(jobs) {
  const first = !dc.told;
  dc.told ||= new Set();
  for (const x of jobs) {
    if (x.kind !== 'tool' || (x.state !== 'done' && x.state !== 'failed') || dc.told.has(x.id)) continue;
    dc.told.add(x.id);
    if (first) continue;
    const n = x.files?.length || 0;
    notifyDone({ ok: x.state === 'done', text: x.state === 'failed' ? '生成失败：' + (x.error || '') : x.media ? { video: '视频已生成', '3d': '3D 模型已生成', rig: '骨骼已绑定' }[x.media] || '已完成' : x.convert ? '转换完成' : `完成 ${n} 张`,
      where: [x.from, toolWhat(x)].filter(Boolean).join(' · '), href: '#/create', go: x.state === 'done' && n ? () => toolOpen(x) : null, job: x.id });
  }
}
// 窗口最小化、切到别的标签时：弹得了系统通知就慢慢问着，其他工具做完才报得出来；弹不了就不问
const dcHidden = () => document.hidden && !(typeof notifyOn === 'function' && notifyOn() && notifyWay() === 'sys');
// 还要接着问的：在出的，和其他工具正在报价的（小卡不显示，创作页列着）
const dcAsk = () => dc.jobs.filter(x => (dcActive(x) || x.state === 'quoting') && !dc.gone.has(x.id));
function dcNext() {
  clearTimeout(dc.timer); dc.timer = null;
  if (dcHidden()) return;
  const act = dcAsk();
  if (pageOffView && !act.some(x => x.state !== 'wait')) return; // 等确认的自己不会变
  const doneShown = dcVisible().filter(x => x.state === 'done');
  let wait = act.some(x => x.kind === 'tool' || !dcHere(x)) ? DC_FAST : act.length ? DC_SLOW : doneShown.length ? 1000 : typeof DEMO !== 'undefined' && DEMO ? 0 : DC_IDLE;
  if (wait && document.hidden) wait = DC_IDLE;
  if (wait) dc.timer = setTimeout(dcTick, wait);
}
// 只是出好了的在倒计时（没有在出的）：不问后台，到点拿掉
function dcTick() {
  if (dcAsk().length || Date.now() - dc.at >= DC_IDLE - 500) return dcPoll();
  dcExpire(); dcPaint(); dcNext();
}
function dcExpire(now = Date.now()) {
  for (const [id, t] of dc.doneAt) if (now - t >= DC_DONE_MS) { dc.gone.add(id); dc.doneAt.delete(id); }
}
async function dcPoll() {
  if (dc.asking) return;
  dc.asking = true; dc.at = Date.now();
  try { const d = await api('GET', '/api/jobs'); dcTake(d?.jobs || []); if (typeof toolJobsTake === 'function') toolJobsTake(dc.jobs); } catch { /* 后台没开（正在重启）：下次再问 */ }
  finally { dc.asking = false; }
  dcExpire(); dcPaint(); dcNext();
}

function dcInit() {
  const el = document.createElement('div');
  el.id = 'draw-card'; el.className = 'draw-card'; el.hidden = true;
  el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
  el.addEventListener('click', e => {
    const t = e.target.closest('[data-dcgo],[data-dcx],[data-dctoggle]');
    if (!t) return;
    if (t.dataset.dctoggle != null) { dc.open = !dc.open; return dcPaint(); }
    const x = dc.jobs.find(y => y.id === (t.dataset.dcgo || t.dataset.dcx));
    if (!x) return;
    if (!dcActive(x) && typeof jobSeen === 'function') jobSeen(x.id);
    if (t.dataset.dcx) { dc.gone.add(x.id); return dcPaint(); }
    dcGo(x);
  });
  document.body.append(el);
  dc.el = el;
  // 切页面、关对话框、回到窗口：问一次（新开始的出图、出完了的都在这时看到）
  window.addEventListener('hashchange', () => { dcPaint(); dcPoll(); });
  if (typeof modal !== 'undefined' && modal) modal.addEventListener('close', () => setTimeout(dcPoll, 0));
  onPageSight(seen => { if (seen) dcPoll(); else dcNext(); });
  window.addEventListener('focus', () => { if (!dc.timer) dcPoll(); });
  dcPoll();
}
if (typeof document !== 'undefined' && document.body) dcInit();
