// ArtLoom 前端 ·「问 AI」对话里的出图卡片（设计文档 docs/design/chat-first.md 第三节第 1 块）。
// AI 写出图提议（.chat/draw-plan.json），后台校验好放进回复的 plans（app/chat-draw.mjs）；这里把每份画成一张卡片：
//   第一行「N 张 · 模型名 + 估时」，右上角 ✕（= 不要）；AI 为什么挑这个在模型名的悬停里。出到别的配方、别的版本才写是哪个。
//   跑不动才有红色小标；自动纠正过的（张数超了按上限之类）不提示，只有出不了才多一行原因和「让 AI 改」。
//   第二行左边「改设置 ▸」（展开是出图条 draw-bar.js，用提议预填），右边主按钮「出图」。在线模型卡片一出来就报价（不扣分），按钮上写积分。
// 出图只由这里的点击发起：调 recipe-draw.js 的 startRecipeDraw（和配方页同一套），随手出图（kind: draft）调 POST /api/draw。
// 卡片状态（proposed 提议 · running 在出 · done 出好了 · failed 没出成 · dropped 不要了 · stopped 停了）记进对话记录（POST /api/chat/plan），刷新页面接得上。
// 出好了：配方出图换成挑图格子（pick-grid.js，和配方页同一个），随手出图只显示缩略图。
// 普通脚本（不是模块），用 core.js 的 api、esc、LIB、toast、load，chat.js 的 chatUi、panel、sendChat，recipe-draw.js、draw-bar.js 的出图函数（运行时才调）。
'use strict';

const CD_STATES = { running: ['在出', 'busy'], done: ['已完成', 'on'], failed: ['出图失败', 'bad'], dropped: ['已放弃', ''], stopped: ['已停止', ''] };
// 每张卡片在页面上的东西（不进对话记录）：key → { bar, open, quote: { phase: quoting|quote|failed|needlogin|loggingin, quote, resume, msg }, progress, polling, starting }
const cdLive = new Map();
const cdKey = (turn, i) => `${chatUi.ctx}|${turn}|${i}`;
const cdPlanOf = key => {
  const [, turn, i] = key.split('|');
  const m = chatUi.messages.find(x => x.role === 'assistant' && x.turn === turn);
  return m?.plans?.[+i] ? { m, plan: m.plans[+i], turn, i: +i } : null;
};
const cdRecipe = plan => plan.kind === 'recipe' ? (LIB?.recipes || []).find(r => r.id === plan.recipe) || null : null;
const cdVersion = plan => (cdRecipe(plan)?.versions || []).find(v => v.id === plan.version) || null;
const cdSecs = s => !s ? '' : s < 60 ? `约 ${Math.round(s)} 秒` : `约 ${Math.floor(s / 60)} 分${s % 60 >= 10 ? ` ${Math.round(s % 60 / 10) * 10} 秒` : ''}`;
const cdIsLocal = plan => !!plan.local;

// 出图条（只管这一批）：用提议预填模型、张数、比例、分辨率、LoRA
function cdBar(key, plan) {
  const live = cdLive.get(key) || cdLive.set(key, {}).get(key);
  if (!plan.model) return null; // 模型就没挑成（没勾、没有这个模型）：没有可改的出图条
  if (live.bar || !drawModelsCache) return live.bar || null;
  const models = rdModels();
  const bar = drawBarState(models, { model: plan.model, ratio: plan.ratio || '1:1', need: { ratio: !plan.local, count: true },
    params: ['negative', 'seed', 'steps', 'cfg', 'refWeight', 'refStart'] });
  bar.count = plan.count || 1;
  if (plan.resolution) bar.resolution = plan.resolution;
  drawBarFit(bar);
  if (plan.kind === 'recipe') rdDrawDefaults(bar, versionDrawOf(cdVersion(plan), LIB.models || [])); // LoRA 先照这一版的默认出法
  const def = drawBarDefaultLoras(bar);
  for (const [id, s] of Object.entries(plan.loras || {})) {
    if (!def.some(l => l.id === id)) { const f = (LIB?.modelFiles || []).find(x => x.id === id); bar.added.push({ id, name: f?.short || f?.name || id, file: f?.file || id, strength: Number(s), trigger: f?.trigger || [] }); }
    bar.loras[id] = Number(s);
  }
  live.bar = bar;
  return bar;
}

// 这一版给这个模型用哪份提示词（和配方页出图条同一套：recipe-draw.js 的 rdPromptFor）；替换段拼好完整的
function cdPrompt(plan, m) {
  const v = cdVersion(plan);
  if (!v || !m) return null;
  const renders = versionRenders(v);
  const cur = renders.find(x => plan.render ? x.model === plan.render : x.main) || renders[0];
  let prompt = cur.prompt;
  if (plan.variant) {
    const e = (v.extras || []).find(x => x.label.split(/[：:（(]/)[0].trim() === plan.variant);
    const c = e && VariantPrompt.compose(cur.prompt, e);
    if (!c || c.error) return { error: `分支「${plan.variant}」拼不成完整提示词${c?.error ? `（${c.error}）` : ''}` };
    prompt = c.prompt;
  }
  const p = rdPromptFor({ v, cur, variant: plan.variant || '', prompt }, m);
  return p ? { ...p, render: p.rd.main ? '' : p.rd.model, prompt: plan.variant ? prompt : p.prompt, v } : null;
}

function chatPlansHtml(m) {
  if (!m.plans?.length || !m.turn) return '';
  return `<div class="cd-list">${m.plans.map((p, i) => `<div class="cd" data-cd="${esc(cdKey(m.turn, i))}">${cdInner(cdKey(m.turn, i))}</div>`).join('')}</div>`;
}
function cdInner(key) {
  const got = cdPlanOf(key);
  if (!got) return '';
  const { plan } = got, live = cdLive.get(key) || {}, st = plan.state || 'proposed';
  const bar = cdBar(key, plan);
  const chip = CD_STATES[st] ? `<span class="state-chip" data-state="${CD_STATES[st][1]}">${CD_STATES[st][0]}</span>` : '';
  const m = bar && drawBarModel(bar);
  const name = m ? modelLabel(m) : plan.modelName || modelLabel(plan.model);
  // 模型名的悬停：AI 为什么挑这个 + 完整出法（带 LoRA）
  const tip = [plan.why, bar && drawBarLabel(bar) !== name ? `出法：${drawBarLabel(bar)}` : ''].filter(Boolean).join('\n');
  const where = cdWhere(plan);
  const head = [
    plan.model ? `<b class="cd-title">${bar?.count ?? plan.count ?? 1} 张 · <span class="cd-model"${tip ? ` title="${esc(tip)}"` : ''}>${esc(name)}</span></b>` : '<b class="cd-title">出图提议</b>',
    where ? `<span class="small muted cd-where">${esc(where)}</span>` : '',
    plan.fit === '无法运行' ? '<span class="state-chip" data-state="bad" title="按本机显卡和内存估算">无法运行</span>' : '',
    plan.secs ? `<span class="small muted">${cdSecs(plan.secs)}</span>` : '',
  ].filter(Boolean).join(' ');
  const close = st === 'proposed' ? '<button type="button" class="cd-x" data-cddrop aria-label="不要" title="不要这一份">✕</button>' : chip;
  // 只有出不了才多一行原因和「让 AI 改」；已经自动纠正的（plan.fixed）不提示
  const probs = st === 'proposed' && plan.blocked ? `<div class="cd-probs small"><span class="err">${esc((plan.problems?.length ? plan.problems : [plan.blocked]).join('；'))}</span>
    <button type="button" class="btn" data-cdfix title="把原因发给 AI，让它改一份提议">让 AI 改</button></div>` : '';
  return `<div class="cd-head"><div class="cd-line">${head}</div>${close}</div>${probs}${cdBody(key, plan, live, bar)}`;
}
// 出到哪：只有不是这一页的配方、不是正在看的那一版才写；随手出图写「进草稿」
function cdWhere(plan) {
  if (plan.kind !== 'recipe') return '存入作品';
  const r = cdRecipe(plan), here = chatUi.ctx === `recipe:${plan.recipe}`;
  const seen = (typeof ui !== 'undefined' && ui.version?.[plan.recipe]) || r?.versions?.at(-1)?.id;
  const ver = !here || plan.version !== seen ? plan.version || '' : '';
  return [here ? '' : r ? recipeName(r) : plan.recipeName || plan.recipe || '', ver, plan.variant || ''].filter(Boolean).join(' · ');
}
// 卡片下半截：按状态
function cdBody(key, plan, live, bar) {
  const st = plan.state || 'proposed';
  if (st === 'running') {
    const jimeng = plan.job?.jimeng;
    const stop = `<button type="button" class="btn" data-cdstop ${jimeng ? 'disabled title="已经交给在线模型了，无法停止（仍会计费）"' : 'title="停止本批，已完成的仍会保存"'}>停止</button>`;
    return `<div class="cd-run">${drawProgressHtml(live.progress, live.step || '准备中…')}${stop}</div>`;
  }
  if (st === 'done' || ((st === 'failed' || st === 'stopped') && (plan.runs?.length || plan.files?.length))) {
    const imgs = cdImages(plan);
    const note = st === 'done' ? (plan.kind === 'recipe' ? `已写入 ${plan.version}${plan.variant ? ' · ' + plan.variant : ''} 的出图记录` : '在「作品」页') : '';
    const pickRuns = plan.kind === 'recipe' ? cdRuns(plan) : [];
    const grid = pickRuns.length ? pickGridHtml(cdRecipe(plan), pickRuns) : `<div class="cd-thumbs">${imgs.map(x => `<button type="button" class="cd-thumb" data-cdimg="${esc(x.src)}" title="${esc(x.label)}"><img src="${esc(dataUrl(x.src))}" alt="${esc(x.label)}" loading="lazy"></button>`).join('')}</div>`;
    return `${st !== 'done' ? cdFailLine(plan) : ''}${grid}
      ${note ? `<div class="small muted">${note}${plan.kind === 'recipe' ? ` · <a href="#/recipe/${encodeURIComponent(plan.recipe)}" data-cdgo>前往配方页</a>` : ' · <a href="#/drafts">前往作品页</a>'}</div>` : ''}`;
  }
  if (st === 'failed' || st === 'stopped') return `${cdFailLine(plan)}<div class="cd-acts"><button type="button" class="btn" data-cdretry title="回到提议，可以改设置再出">再试</button></div>`;
  if (st === 'dropped') return `<div class="cd-acts"><span class="small muted">没出</span><button type="button" class="btn" data-cdretry title="恢复提议">还是要出</button></div>`;
  // 提议：改设置 ▸ / 出图（「不要」是右上角的 ✕）
  const q = live.quote || {}, local = cdIsLocal(plan);
  const other = typeof comfyJob !== 'undefined' && comfyJob?.state === 'running' && local;
  let main, before = '', after = '';
  const blocked = plan.blocked || (!bar && '正在读取出图模型…');
  if (plan.blocked) main = { label: '出图', disabled: true, why: plan.blocked };
  else if (local) main = { label: '出图', disabled: !!blocked || other || live.starting, why: blocked || (other ? '另一批正在出图，请等待完成' : `点击后由本机 ComfyUI 出图${plan.startComfy ? '（ComfyUI 未运行，会先自动启动，约需 1～2 分钟）' : ''}；完成的图${plan.kind === 'recipe' ? '写入出图记录' : '进作品'}`) };
  else if (q.phase === 'quote') main = { label: `出图 · ${priceText(q.quote)}`, disabled: !!blocked || live.starting, why: q.quote?.engine === 'api' ? q.quote.note : `按这个价出（最多 ${priceText(q.quote)}）${q.quote?.balance != null ? `，余额 ${q.quote.balance}` : ''}` };
  else if (q.phase === 'needlogin' || q.phase === 'loggingin') {
    main = null;
    after = q.phase === 'loggingin' ? `<span class="small muted">已在浏览器中打开即梦授权页，确认后继续报价</span>`
      : `<span class="state-chip" data-state="bad" title="ArtLoom 尚未登录即梦">未登录</span><button type="button" class="btn primary" data-cdlogin title="在浏览器中打开即梦授权页，确认后即可出图">登录即梦</button>`;
  } else if (q.phase === 'failed') { main = { label: '重新报价', attr: 'data-cdquote', disabled: !!blocked, why: '报价不扣费' }; before = `<span class="small err" title="${esc(q.msg || '')}">报价失败：${esc(q.msg || '')}</span>`; }
  else main = { label: '正在报价…', disabled: true, why: '报价不扣费' };
  const mainHtml = main ? `<button type="button" class="btn primary" ${main.attr || 'data-cdgo-draw'} ${main.disabled ? 'disabled' : ''} title="${esc(main.why || '')}">${esc(main.label)}</button>` : '';
  const barHtml = live.open && bar ? `<div class="cd-bar">${drawBarHtml(bar, { refs: cdIsLocal(plan) && drawBarModel(bar)?.caps?.maxRefs === 0 ? null : plan.kind === 'recipe' ? (cdVersion(plan)?.uploads || []).length : (plan.refs || []).length, busy: live.starting })}</div>` : '';
  return `${barHtml}<div class="cd-acts">${before}
    ${plan.model ? `<button type="button" class="cd-toggle" data-cdopen aria-expanded="${!!live.open}" ${bar ? '' : 'disabled'} title="${live.open ? '收起' : '换模型、张数、LoRA、参数，仅对本批生效'}">改设置 ${live.open ? '▾' : '▸'}</button>` : ''}
    ${mainHtml}${after}</div>`;
}
const cdFailLine = plan => { const head = plan.state === 'stopped' ? '已停止' : '出图失败', e = String(plan.error || '');
  return `<div class="small ${plan.state === 'stopped' ? 'muted' : 'err'}">${e.startsWith(head) ? esc(e) : head + (e ? '：' + esc(e) : '')}</div>`; };
// 出好的图：配方出图看 LIB 里这几条出图记录（挑图格子，pick-grid.js），随手出图看草稿里的文件
const cdRuns = plan => { const r = cdRecipe(plan); return r ? (plan.runs || []).map(id => byId(r.runs || [], id)).filter(Boolean) : []; };
function cdImages(plan) {
  if (plan.kind !== 'recipe') return (plan.files || []).map(f => ({ src: f, label: f.split('/').pop() }));
  const r = cdRecipe(plan);
  return cdRuns(plan).map(x => ({ src: `${r._dir}/${x.file}`, label: `${x.version}${x.variant ? ' · ' + x.variant : ''} · ${x.id}` }));
}

// 记卡片状态（对话记录里），再重画这张卡片
async function cdSave(key, patch) {
  const got = cdPlanOf(key);
  if (!got) return;
  Object.assign(got.plan, patch);
  if (patch.state === 'proposed') { delete got.plan.job; delete got.plan.error; }
  cdPaint(key);
  try { await api('POST', '/api/chat/plan', { ctx: key.split('|')[0], turn: got.turn, index: got.i, ...patch }); }
  catch (e) { toast('卡片状态保存失败：' + e.message); }
}
function cdPaint(key) {
  const el = [...panel.querySelectorAll('[data-cd]')].find(x => x.dataset.cd === key);
  if (!el) return;
  el.innerHTML = cdInner(key);
  cdBindOne(el);
}
// 挑了图（pick-grid.js 重读了 ArtLoom）：对话里出好的卡片都重画
function cdPaintAll() { panel.querySelectorAll('[data-cd]').forEach(el => cdPaint(el.dataset.cd)); }
function cdBind(root) {
  const want = !drawModelsCache && root.querySelector('[data-cd]');
  root.querySelectorAll('[data-cd]').forEach(cdBindOne);
  // 出图条要模型列表：还没取过就取一次，取到了重画卡片
  if (want) loadDrawModels().then(() => root.querySelectorAll('[data-cd]').forEach(el => cdPaint(el.dataset.cd)), () => {});
}
function cdBindOne(el) {
  const key = el.dataset.cd, got = cdPlanOf(key);
  if (!got) return;
  const { plan } = got, live = cdLive.get(key) || cdLive.set(key, {}).get(key), one = q => el.querySelector(q);
  const on = (q, f) => { const b = one(q); if (b) b.onclick = f; };
  on('[data-cdopen]', () => { live.open = !live.open; cdPaint(key); });
  on('[data-cddrop]', () => cdSave(key, { state: 'dropped' }));
  on('[data-cdretry]', () => { live.quote = null; live.progress = null; cdSave(key, { state: 'proposed' }); });
  on('[data-cdfix]', () => sendChat(`出图提议有问题：${(plan.problems || []).join('；')}。照这几条改一份提议。`, { show: '让 AI 改出图提议' }));
  on('[data-cdgo-draw]', () => cdStart(key));
  on('[data-cdstop]', () => cdStop(key));
  on('[data-cdlogin]', () => cdLogin(key));
  on('[data-cdquote]', () => cdQuote(key));
  on('[data-cdgo]', () => { if (plan.recipe && plan.version) ui.version[plan.recipe] = plan.version; });
  el.querySelectorAll('[data-cdimg]').forEach(b => b.onclick = () => showImage(dataUrl(b.dataset.cdimg), `${b.title}　${b.dataset.cdimg}`));
  const bar = live.bar;
  if (bar && live.open) drawBarBind(el, bar, what => {
    if (what !== 'view' && !cdIsLocal(plan)) live.quote = null; // 改了模型、张数、分辨率：重新报价
    if (what === 'model') { const m = drawBarModel(bar); plan.local = drawBarCaps(m).local; plan.paid = !plan.local; plan.model = m.id; bar.opts.need.ratio = !plan.local; }
    cdPaint(key);
  });
  // 在线模型：卡片一出来就报价（不扣积分）；在出的接着看
  if ((plan.state || 'proposed') === 'proposed' && !cdIsLocal(plan) && !plan.blocked && bar && !live.quote) cdQuote(key);
  if (plan.state === 'running' && !live.polling) cdWatch(key);
}

// 这一批的请求：配方出图走 startRecipeDraw（和配方页同一套），随手出图走 POST /api/draw
function cdRequest(key, extra = {}) {
  const { plan } = cdPlanOf(key), bar = cdLive.get(key).bar, m = drawBarModel(bar), body = drawBarBody(bar);
  const origin = { kind: 'chat', ctx: key.split('|')[0], ...(plan.kind === 'recipe' ? { recipe: plan.recipe, version: plan.version, variant: plan.variant || '' } : { label: '随手出图' }) };
  if (plan.kind !== 'recipe') {
    if (extra.resume) return { m, run: () => startRecipeDraw({ ...extra, origin }) };
    return { m, run: async () => ({ kind: 'draw', job: (await api('POST', '/api/draw', { prompt: plan.prompt, model: body.model, ratio: body.ratio, resolution: body.resolution, count: body.count,
      refs: plan.refs || [], ...(body.loras ? { loras: body.loras } : {}), ...(body.params ? { params: body.params } : {}), name: 'chat', origin, ...(drawBarCaps(m).local ? {} : { quote: true }) })).job }) };
  }
  const p = cdPrompt(plan, m);
  if (!p || p.error) throw new Error(p?.error || `这一版没有给 ${m?.name || '这个模型'} 的提示词`);
  return { m, p, run: () => startRecipeDraw({ recipe: plan.recipe, version: plan.version, variant: plan.variant || '', variantPrompt: p.prompt, model: m, body, render: p.render,
    prompt: p.prompt, refs: (p.v.uploads || []).map(u => u.file), name: `${plan.version}${plan.variant ? '-' + plan.variant : ''}-chat`, origin, ...extra }) };
}
async function cdQuote(key) {
  const live = cdLive.get(key);
  // 报价时又改了设置会另报一次：旧的那次回来就不要了，免得按旧张数、旧模型的单出
  const mine = live.quote = { phase: 'quoting' };
  cdPaint(key);
  try {
    const online = drawBarModel(live.bar);
    const auth = isApiModel(online) ? null : await api('GET', '/api/jimeng/auth').catch(() => null);
    if (live.quote !== mine) return;
    if (auth && !auth.loggedIn && !auth.error) { live.quote = { phase: 'needlogin' }; return cdPaint(key); }
    const { m, run } = cdRequest(key);
    const { job } = await run();
    const j = await pollDrawJob(job);
    if (live.quote !== mine) return;
    if (!j.result?.resume) throw new Error(j.result?.message || '报价失败');
    const b = drawBarBody(live.bar);
    live.quote = { phase: 'quote', quote: j.result.quote || {}, resume: j.result.resume, how: { model: rdPid(m), params: { ratio: b.ratio, ...(b.resolution ? { resolution: b.resolution } : {}) } } };
  } catch (e) { if (live.quote !== mine) return; live.quote = { phase: !isApiModel(drawBarModel(live.bar)) && /未登录|authentication/i.test(e.message) ? 'needlogin' : 'failed', msg: e.message }; }
  cdPaint(key);
}
async function cdLogin(key) {
  const tab = jimengLoginTab(), live = cdLive.get(key);
  live.quote = { phase: 'loggingin' };
  cdPaint(key);
  try { await jimengLoginWait(tab, () => live.quote?.phase === 'loggingin'); live.quote = null; }
  catch (e) { live.quote = { phase: 'failed', msg: e.message }; }
  cdPaint(key);
}
async function cdStart(key) {
  const { plan } = cdPlanOf(key), live = cdLive.get(key);
  if (live.starting) return;
  live.starting = true; cdPaint(key);
  try {
    const q = live.quote;
    if (!cdIsLocal(plan) && !q?.resume) throw new Error('尚未完成报价');
    // 在线模型出的配方图：出好由后台记进这一版的出图记录，带上报价时的出法、模型名
    const pid = rdPid(drawBarModel(live.bar)), dm = drawBarModel(live.bar), v = cdVersion(plan);
    const save = plan.kind === 'recipe' ? { save: { recipe: plan.recipe, version: plan.version, variant: plan.variant || '', how: q?.how,
      model: rdRefId(v?.settings?.['模型']) === pid ? '' : isApiModel(dm) ? dm.id : (byId(LIB.models || [], pid)?.name || dm.name) } } : {};
    const req = cdRequest(key, cdIsLocal(plan) ? {} : { ...resumeBody(q.resume, q.quote), ...save });
    const res = await req.run();
    const job = res.kind === 'comfy' ? { type: 'comfy', id: res.job.id } : { type: 'draw', id: res.job, ...(cdIsLocal(plan) ? {} : { jimeng: true }) };
    drawCardTrack(`${job.type}:${job.id}`, location.hash);
    live.starting = false; live.progress = null; live.step = '';
    await cdSave(key, { state: 'running', job });
  } catch (e) { live.starting = false; toast(e.message); cdPaint(key); }
}
async function cdStop(key) {
  const { plan } = cdPlanOf(key);
  if (!plan.job) return;
  try { await api('POST', `/api/${plan.job.type === 'comfy' ? 'comfy' : 'draw'}/jobs/${encodeURIComponent(plan.job.id)}/cancel`); toast('正在停下'); }
  catch (e) { toast(e.message); }
}
// 看着在出的这一批：本机的问 /api/comfy/jobs，出图命令的问 /api/draw/jobs/:id；结束了记状态、刷新出图记录
async function cdWatch(key) {
  const live = cdLive.get(key) || cdLive.set(key, {}).get(key);
  const got = cdPlanOf(key);
  if (!got?.plan.job || live.polling) return;
  live.polling = true;
  const { plan } = got, job = plan.job;
  const finish = async patch => {
    live.polling = false;
    if (patch.runs?.length || patch.files?.length) { await load(); if (location.hash.startsWith('#/recipe/') || location.hash.startsWith('#/drafts')) render(); }
    await cdSave(key, patch);
    if (chatUi.open) refreshChatPlans();
    if (patch.state !== 'stopped') notifyDone({ ok: patch.state === 'done', text: patch.state === 'done' ? `完成 ${(patch.runs || patch.files || []).length} 张` : '出图失败：' + (patch.error || ''), where: '问 AI', href: drawShown.get(`${job.type}:${job.id}`) || '', job: `${job.type}:${job.id}` });
    toast(patch.state === 'done' ? `对话里的那一批已完成（${(patch.runs || patch.files || []).length} 张）` : patch.state === 'stopped' ? '那一批已停止' : '对话里的那一批出图失败：' + (patch.error || ''));
  };
  try {
    if (job.type === 'comfy') {
      for (;;) {
        await new Promise(res => setTimeout(res, 2000));
        const list = await api('GET', '/api/comfy/jobs').catch(() => null);
        if (!list) continue;
        const j = list.find(x => x.id === job.id);
        if (!j) return finish({ state: 'failed', error: '后台已重启，无法继续显示本批进度，请到配方页查看出图记录' });
        live.progress = j.progress; live.step = j.step;
        if (j.state === 'running') { cdPaint(key); continue; }
        const stopped = /^已停止/.test(j.error || '');
        return finish({ state: j.state === 'done' ? 'done' : stopped ? 'stopped' : 'failed', runs: j.runs || [], ...(j.state === 'done' ? {} : { error: j.error || '' }) });
      }
    }
    let j;
    try { j = await pollDrawJob(job.id, x => { live.progress = x.progress; live.step = x.log?.at(-1) || ''; cdPaint(key); }); }
    catch (e) { return finish({ state: /已停止/.test(e.message) ? 'stopped' : 'failed', error: /找不到这个出图任务/.test(e.message) ? `后台已重启，无法继续显示本批进度，请到${plan.kind === 'recipe' ? '配方页' : '「作品」页'}查看` : e.message }); }
    const files = j.result?.files || [];
    if (plan.kind !== 'recipe') return finish({ state: 'done', files });
    // 配方图后台已经记进这一版的出图记录
    if (j.result?.saveError) return finish({ state: 'failed', error: `图已完成，在「作品」页，但没有写入出图记录（${j.result.saveError}）` });
    return finish({ state: 'done', runs: (j.result?.runs || []).map(x => x.id), files });
  } catch (e) { return finish({ state: 'failed', error: e.message }); }
}
// 出好以后：别的卡片的缩略图也要用新读的 LIB 重画
function refreshChatPlans() { panel.querySelectorAll('[data-cd]').forEach(el => cdPaint(el.dataset.cd)); }
