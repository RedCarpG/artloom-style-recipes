// ArtLoom 前端 ·「创作」页的「对比模型…」：同一段描述、同样的参考图交给几个模型，各做一份，并排挑。
// 选好模型后先各自报价（不计费），下面合成一行显示合计；点了「全部生成」才计费。本地模型免费，也等这一下，一个一个做，不同时占显卡。
// 每个模型还是 create.js 里的一条（createItem、createSend、createApprove），多记一个 group；held = 本地的等确认，go = 确认了在排队。
// 普通脚本（不是模块），和 create.js 互相用；加载顺序见 index.html。
'use strict';

const COMPARE_MAX = 4;
const compareOf = g => createUi.items.filter(x => x.group === g);
const compareDone = g => compareOf(g).every(x => ['done', 'failed'].includes(x.state)) && compareOf(g).some(x => x.state === 'done');

// 临时换成另一个模型来算（提示词写法、参考图、能用的比例都跟着模型走），算完换回来。fn 不能是异步的
function compareWith(id, plan, fn) {
  const u = createUi, key = u.kind === 'video' ? 'vbar' : create3d() ? 'mbar' : 'bar', keep = { bar: u[key], use: u.use, plan: u.plan };
  const bar = { ...keep.bar, params: { ...keep.bar.params }, loras: { ...keep.bar.loras }, added: [...keep.bar.added] };
  if (id !== bar.model) drawBarSetModel(bar, id);
  bar.count = 1; drawBarFit(bar);
  Object.assign(u, { [key]: bar, use: id, plan });
  try { return fn(bar); } finally { Object.assign(u, { [key]: keep.bar, use: keep.use, plan: keep.plan }); }
}
// 这个模型能不能做这一份：{ why 不能的原因, note 会有什么不同 }
function compareCheck(m, plan) {
  const { ratio: want, duration } = createBar();
  return compareWith(m.id, plan, bar => {
    const c = drawBarCaps(m), refs = createRefs(), n = refs.length + (plan?.refs?.length || 0), frames = createUi.kind === 'video' && createImgUse() === 'frames';
    if (create3d()) return { why: why3d(refs, views3d(refs, createUi.views), c, createPrompt()) };
    if (frames && refs.length > c.frames) return { why: `最多 ${c.frames} 张首尾帧` };
    if (!frames && c.maxRefs != null && n > c.maxRefs) return { why: c.maxRefs ? `最多 ${c.maxRefs} 张参考图` : '不支持参考图' };
    if (createUi.kind === 'video' && refs.length && !createImgUse()) return { why: '不支持图片' };
    return { note: [bar.ratio !== want ? `比例改为 ${bar.ratio}` : '', createUi.kind === 'video' && bar.duration !== duration ? `时长改为 ${bar.duration} 秒` : '', bar.count > 1 ? `至少生成 ${bar.count} 张` : ''].filter(Boolean).join(' · ') };
  });
}
async function compareOpen() {
  const u = createUi, r = createRecipe(), models = createBar().models, scene = u.text.trim();
  if (!scene && !r && !(create3d() && createRefs().length)) { view.querySelector('[data-createtext]')?.focus(); return toast('请先填写描述'); }
  // 选了配方：每个模型各问一次能不能用这个配方
  const plans = r ? await Promise.all(models.map(m => api('POST', '/api/create/plan', { recipe: r.id, scene, model: m.id }).catch(e => ({ error: e.message })))) : [];
  if (!createHere()) return;
  const rows = models.map((m, i) => ({ m, plan: plans[i] || null, ...(plans[i]?.error ? { why: plans[i].error } : compareCheck(m, plans[i] || null)) }));
  modal.innerHTML = `<div class="dlg cmp-dlg"><div class="dlg-head"><b>对比模型</b><button type="button" class="btn" data-close>关闭</button></div>
    <p class="muted small">使用相同的描述和参考图，每个模型生成 ${u.kind === 'image' ? '1 张' : '1 个'}，最多选 ${COMPARE_MAX} 个。报价免费，确认合计后才计费。</p>
    <div class="cmp-list">${rows.map(x => `<label class="cmp-pick ${x.why ? 'off' : ''}"><input type="checkbox" value="${esc(x.m.id)}" ${x.why ? 'disabled' : x.m.id === u.use ? 'checked' : ''}><span>${esc(modelLabel(x.m, 'long'))}</span><span class="muted small">${esc(x.why || [drawBarCaps(x.m).local ? '本地模型，免费' : '', x.note, createTrouble(x.m) && `可能无法生成：${createTrouble(x.m)}`].filter(Boolean).join(' · '))}</span></label>`).join('')}</div>
    <div class="acts"><button type="button" class="btn primary" data-cmpgo></button></div></div>`;
  const go = modal.querySelector('[data-cmpgo]'), boxes = [...modal.querySelectorAll('.cmp-pick input')];
  const fit = () => {
    const on = boxes.filter(b => b.checked), ids = on.map(b => b.value), paid = rows.some(x => ids.includes(x.m.id) && !drawBarCaps(x.m).local);
    boxes.forEach((b, i) => { b.disabled = !!rows[i].why || (!b.checked && on.length >= COMPARE_MAX); });
    go.disabled = on.length < 2; go.title = on.length < 2 ? '请至少选择 2 个模型' : '';
    go.textContent = paid || on.length < 2 ? '获取合计报价' : '加入待处理';
  };
  boxes.forEach(b => { b.onchange = fit; }); fit();
  modal.querySelector('[data-close]').onclick = () => modal.close();
  go.onclick = () => { const ids = boxes.filter(b => b.checked).map(b => b.value); modal.close(); compareStart(rows.filter(x => ids.includes(x.m.id))); createTray(true); };
  if (!modal.open) modal.showModal();
}
function compareStart(rows) {
  const g = 'c' + Date.now().toString(36), its = rows.map(x => compareWith(x.m.id, x.plan, () => ({ ...createItem(), group: g })));
  for (const it of its) if (!it.online) it.state = 'held';
  createUi.items.unshift(...its);
  createSave();
  its.filter(it => it.online).forEach(createSend);
  view.querySelector(`[data-cgroup="${g}"]`)?.scrollIntoView({ block: 'nearest' });
}
// 合计：钱按币种、积分各加各的；报不出价的单独说
function compareTotal(its) {
  const by = {}; let unknown = 0;
  for (const { quote: q } of its.filter(x => x.state === 'quote')) {
    const unit = q?.engine === 'api' ? q.currency : '积分', n = q?.engine === 'api' ? (q.known ? q.total : null) : q?.credits;
    if (n == null) unknown++; else (by[unit] ||= { unit, amount: 0, estimated: q.engine === 'api' }).amount += n;
  }
  return [spendSums(Object.values(by)), unknown ? `${unknown} 个模型按用量计费` : ''].filter(Boolean).join('，另有 ') || '免费'; // spendSums：models.js
}
// 点了「全部生成」= 同意这份合计
function compareApprove(g) {
  for (const it of compareOf(g)) if (it.state === 'held') it.go = true; else if (it.state === 'quote') createApprove(it);
  createSave();
}
// 确认过的本地模型一个一个做。几个窗口开着时用锁，免得都来接下一个
async function compareNext() {
  if (!createUi.items.some(x => x.state === 'held' && x.go)) return;
  const run = async () => {
    let saved = []; try { saved = JSON.parse(localStorage.getItem(CREATE_KEY)) || []; } catch { /* 没存 */ }
    const at = x => saved.find(y => y.id === x.id) || x, it = createUi.items.find(x => x.state === 'held' && x.go && at(x).state === 'held');
    if (it && !createUi.items.some(x => x.group && !x.online && (x.state === 'running' || at(x).state === 'running'))) await createSend(it);
  };
  await (navigator.locks ? navigator.locks.request('artloom.compare', run) : run());
}

// 一个模型那一格
function compareCell(it) {
  const chip = (t, st) => `<span class="state-chip" data-state="${st}">${t}</span>`, b = (act, t, tip = '') => `<button type="button" class="btn" data-cmp="${act}" title="${esc(tip)}">${t}</button>`;
  const x = `<button type="button" class="btn icon-btn" data-cmp="drop" title="从对比中移除" aria-label="从对比中移除">✕</button>`;
  const [st, act] = {
    quoting: [chip('报价中', 'busy'), x], login: [chip('需要登录即梦', 'bad'), b('login', '登录即梦') + x], loggingin: [chip('等待登录', 'busy'), x],
    quote: [`<span>${esc(priceText(it.quote))}</span>`, x], held: [it.go ? chip('排队中', 'busy') : '<span>免费</span>', x],
    running: [chip('生成中', 'busy'), it.online ? '' : b('drop', '停止')],
    done: ['', b('edit', '用此模型继续', '将描述和设置填回输入框，并选中这个模型')],
    failed: [chip('失败', 'bad'), (it.fetchable ? b('fetch', '重新取回', '已提交，取回成品不再计费') : b('retry', it.online ? '重新报价' : '重试')) + x],
  }[it.state] || ['', x];
  const pic = it.state !== 'done' ? '' : it.files.map(f => it.solid ? tile3d({ file: f, poster: draftItemOf(f).it?.poster }, `data-cmp3d="${esc(f)}"`) : it.video ? `<video src="${dataUrl(f)}" controls preload="metadata" playsinline></video>` : `<img src="${thumbUrl(f)}" data-zoom="${dataUrl(f)}" data-caption="${esc(it.model)}" alt="${esc(it.model)}">`).join('');
  return `<div class="cmp-cell" data-cmpitem="${it.id}">${['running', 'done', 'failed'].includes(it.state) ? `<div class="cmp-pic">${pic || (it.state === 'running' ? drawProgressHtml(it.progress, it.step) : it.state === 'failed' ? `<span class="err small">${esc(it.error)}</span>` : '')}</div>` : ''}
    <b class="small">${esc(it.model)}</b><div class="cmp-foot"><span class="small">${st}${it.ratio ? ` <span class="muted">${esc(it.ratio)}${it.video ? ` · ${it.duration} 秒` : ''}</span>` : ''}</span><span class="acts">${act}</span></div></div>`;
}
function compareHtml(g) {
  const its = compareOf(g), wait = its.filter(x => x.state === 'quote' || (x.state === 'held' && !x.go)), busy = its.some(x => x.state === 'quoting');
  const all = its.every(x => ['done', 'failed'].includes(x.state));
  return `<div class="cmp-head"><div><b>对比 ${its.length} 个模型</b> <span class="muted small">${esc([its[0].recipe && its[0].recipe !== its[0].text ? its[0].recipe : '', draftTime(its[0].at)].filter(Boolean).join(' · '))}</span><div class="task-prompt small" title="${esc(its[0].text)}">${esc(its[0].text)}</div></div>
    <div class="acts">${wait.length ? `<button type="button" class="btn" data-cmpall ${busy ? 'disabled' : ''} title="${busy ? '正在报价' : '确认后开始计费'}">${busy ? '正在报价…' : `全部生成（合计${esc(compareTotal(wait).replace(/^(?!约)/, ' '))}）`}</button>` : ''}${its.some(x => x.state === 'running') ? '' : `<button type="button" class="btn ${all ? 'icon-btn' : ''}" data-cmpclose title="${all ? '从列表移除，作品保留' : '尚未计费，取消不产生费用'}" ${all ? 'aria-label="从列表移除"' : ''}>${all ? '✕' : '取消'}</button>`}</div></div>
    <div class="cmp-grid">${its.map(compareCell).join('')}</div>`;
}
function compareBind(el, g) {
  const act = { drop: createDrop, fetch: createResume, retry: compareRetry, login: createLogin, edit: createEdit };
  el.querySelectorAll('[data-cmp]').forEach(b => b.onclick = () => { const it = createUi.items.find(x => x.id === b.closest('[data-cmpitem]').dataset.cmpitem); if (it) act[b.dataset.cmp](it); });
  el.querySelectorAll('[data-cmp3d]').forEach(b => b.onclick = async () => { const f = b.dataset.cmp3d; if (!draftItemOf(f).it) await createLoadTasks(); if (draftItemOf(f).it) draftInfo(f); });
  const all = el.querySelector('[data-cmpall]'), close = el.querySelector('[data-cmpclose]');
  if (all) all.onclick = () => compareApprove(g);
  if (close) close.onclick = async () => { for (const it of compareOf(g)) await createDrop(it); };
}
// 进度变了只换那一格，别的格里正在放的视频不受影响
function comparePaintItem(it) {
  const el = view.querySelector(`[data-cmpitem="${it.id}"]`);
  if (!el) return;
  const box = el.parentElement;
  el.outerHTML = compareCell(it);
  compareBind(box.closest('[data-cgroup]'), it.group);
}
// 本地的重试还是排队做，不和别的本地模型同时跑
function compareRetry(it) {
  if (it.online) return createSend(it);
  Object.assign(it, { state: 'held', go: true, error: '' });
  createSave();
}
