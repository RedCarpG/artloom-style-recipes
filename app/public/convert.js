// ArtLoom 前端 · 转换配方（recipe.json 里 kind: "convert"）：配方页（做法、这次转哪张、成对的结果）、改做法、新建，
// 图片右键「送去转换…」。做法固定，每次换要转的图；后台在 app/convert.mjs 和 server.mjs。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const isConvert = r => r?.kind === 'convert';
const convertRecipes = () => (LIB.recipes || []).filter(isConvert);
// 每个转换配方：pick「这次转哪张」选的原图键；refs 这次另选的参考图（null = 用做法里的）；reuse 沿用以前的 AI 结果（默认沿用，取消勾选记 false）
const convertUi = { pick: {}, refs: {}, reuse: {} };
let cj = null; // 正在报价、出图的那一单（AI 步骤）：{ rid, key, vid, phase: 'quoting' | 'quote' | 'drawing' | 'failed', quote, resume, progress, log, msg }
// 结果怎么排：按原图（同一张原图的新旧版本并排，默认）或按版本；记在本机
const convertView = () => localStorage.getItem('convertView') === 'version' ? 'version' : 'source';
const CIRCLED = '①②③④⑤⑥⑦⑧⑨';

const aiOf = steps => (steps || [])[0]?.type === 'ai' ? steps[0] : null;
// AI 改图用的模型叫什么：即梦写即梦里的模型，本地写模型档案的名字
function aiModelName(s) {
  if (s.model === 'jimeng') return `即梦 ${s.jimengModel || 'seedream_5.5'}`;
  const m = (LIB.models || []).find(x => x.id === s.model);
  return String(m?.name || s.model).replace(/[（(]ComfyUI[）)]\s*$/, '');
}
// 一步做法的短标签：「转像素 · 8 像素一格 · 16 色 · 去背景」「AI 改图 · NoobAI-XL 1.1 + 像素 LoRA · 强度 0.5」
function stepLabel(s) {
  if (s.type === 'pixel') return ['转像素', s.cell ? `${s.cell} 像素一格` : '自动找格子', `${s.colors} 色`, s.cutBg ? '去背景' : ''].filter(Boolean).join(' · ');
  if (s.type === 'cut-bg') return `去背景 · 色差 ${s.tol}${s.edge ? ` · 收边 ${s.edge} 圈` : ''}${s.holes ? ` · 去被围住的（≥ ${s.holes} 像素）` : ''}`;
  if (s.type === 'trim') return ['裁边', s.margin ? `留 ${s.margin} 像素` : ''].filter(Boolean).join(' · ');
  if (s.type === 'pad') return ['补边', s.px ? `每边 ${s.px} 像素` : '', s.ratio ? `补成 ${s.ratio}` : '', s.color || '透明'].filter(Boolean).join(' · ');
  if (s.type === 'resize') return ['缩放', s.long ? `长边 ${s.long}` : `×${s.scale}`, s.nearest ? '最近邻' : ''].filter(Boolean).join(' · ');
  if (s.type === 'ai') return ['AI 改图', aiModelName(s), s.model !== 'jimeng' ? `强度 ${s.denoise}` : '', loraText(s.loras), s.model === 'jimeng' && Array.isArray(s.refs) ? (s.refs.length ? `${s.refs.length} 张参考图` : '不用参考图') : ''].filter(Boolean).join(' · ');
  return LIB.convertSteps?.[s.type]?.name || s.type;
}
const stepTitle = s => [LIB.convertSteps?.[s.type]?.hint, s.prompt && `提示词：${s.prompt}`, s.negative && `负向：${s.negative}`].filter(Boolean).join('\n');
const stepsHtml = steps => (steps || []).map((s, i) => `<span class="step-chip" title="${esc(stepTitle(s))}">${CIRCLED[i] || i + 1} ${esc(stepLabel(s))}</span>`).join('<span class="muted">→</span>');
const stepsLocal = steps => (steps || []).every(s => LIB.convertSteps?.[s.type]?.local);
// 不用模型的步骤（转像素、去背景、裁边、补边、缩放）：看后台步骤定义的 local（app/convert.mjs 的 STEP_TYPES），页面里不另记名单
const stepNoModel = type => !!LIB.convertSteps?.[type]?.local;
const NO_MODEL_TIP = '本机 Python 脚本，不调 AI 模型';
const noModelChip = (title = NO_MODEL_TIP) => `<span class="state-chip" data-state="on" title="${esc(title)}">不用模型 · 不花钱</span>`;
// 做法那一行末尾的小标：全是本机步骤写一个；前面有 AI 改图（只能是第一步），写明后面哪几步不用模型
function stepsNoModelHtml(steps) {
  const idx = (steps || []).map((s, i) => stepNoModel(s.type) ? i : -1).filter(i => i >= 0);
  if (!idx.length) return '';
  if (idx.length === steps.length) return noModelChip();
  const nums = idx.map(i => CIRCLED[i] || i + 1).join('');
  return noModelChip(`${nums} 是${NO_MODEL_TIP}；AI 改图那一步要出图模型`).replace('不用模型', `${nums} 不用模型`);
}
// 整个配方（最新一版）都是本机步骤：送去转换时直接转，不用先看报价
const convertLocal = r => stepsLocal((r.versions || []).at(-1)?.steps);
// 这一版现在能不能转：要转像素但找不到 look.py，或者 AI 改图用的本地模型没有图生图工作流，返回原因
function convertBlocked(steps) {
  if ((steps || []).some(s => s.type === 'pixel') && !LIB.pixelTool?.found) return LIB.pixelTool?.hint || '找不到像素画转换器';
  const ai = aiOf(steps);
  if (ai && ai.model !== 'jimeng' && !(LIB.models || []).some(m => m.id === ai.model && m.img2img?.workflow)) return `「${aiModelName(ai)}」没有图生图工作流（模型档案的 img2img）`;
  return '';
}
// AI 那一步默认用哪几张参考图（只有即梦这类多图参考的接）：做法里写的路径，或者风格卡的参考图
function defaultRefs(r, ai) {
  if (!ai || ai.model !== 'jimeng') return [];
  if (Array.isArray(ai.refs)) return ai.refs;
  const st = styleOf(r);
  return (st?.refs || []).map(f => `${st._dir}/${f.file}`);
}
// 能沿用的 AI 结果：别的版本里同一张原图、AI 那一步一模一样、那次没换参考图、中间图还在（和后台 app/convert.mjs 的 reusableRun 一样）。
// 同一版不算：本机步骤也一样，沿用了只会转出一模一样的图；想再要一张 AI 的就照常转
function reusableOf(r, key, ai, vid) {
  const same = JSON.stringify(ai);
  return (r.runs || []).slice().reverse().find(x => x.source === key && x.version !== vid && !x.refs && x.steps?.[0]?.type === 'ai' && x.steps[0].file
    && JSON.stringify(aiOf(byId(r.versions || [], x.version)?.steps)) === same) || null;
}
const sourceRel = (r, key) => r.sources?.[key] ? `${r._dir}/${r.sources[key].file}` : '';
// 原图从哪来：配方出图链回那个配方，别的写文件名；拖进来的写「拖进来的」
function sourceFromHtml(r, key) {
  const s = r.sources?.[key];
  if (!s) return '<span class="muted">原图丢了</span>';
  const f = s.from;
  if (f?.recipe) { const rr = byId(LIB.recipes, f.recipe); return `<a href="#/recipe/${encodeURIComponent(f.recipe)}" title="${esc(s.name || '')}">← ${esc(rr ? recipeName(rr) : f.recipe)} ${esc(f.run || '')}</a>`; }
  if (f?.path) return `<span title="${esc(f.path)}">从 ${esc(f.path.split('/').pop())}</span>`;
  return `<span title="${esc(s.name || '')}">拖进来的</span>`;
}

function pageConvert(r) {
  setNav('recipes');
  const versions = r.versions || [];
  const vid = ui.version[r.id] && byId(versions, ui.version[r.id]) ? ui.version[r.id] : versions.at(-1)?.id;
  const v = byId(versions, vid) || {};
  const s = styleOf(r), best = bestRun(r);
  const pick = r.sources?.[convertUi.pick[r.id]] ? convertUi.pick[r.id] : null;
  const blocked = convertBlocked(v.steps);
  const mode = convertView();
  const only = ui.only[r.id] || '';
  const ONLY = { mine: ['待我评分', x => x.score == null], good: ['8 分以上', x => (runScore(x) ?? 0) >= 8] };
  const all = r.runs || [];
  const runs = all.filter(x => !only || ONLY[only][1](x));
  const chip = (attr, val, on, text) => `<button class="chip ${on ? 'on' : ''}" ${attr}="${esc(val)}">${esc(text)}</button>`;
  const pickRuns = pick ? all.filter(x => x.source === pick).length : 0;

  view.innerHTML = `${backLink('#/', '所有配方')}
    <div class="head"><div>
      <h1>${esc(recipeName(r))} <span class="state-chip" title="转换配方：做法固定，每次放进一张要转的图">转换</span></h1>
      <div class="tags">
        ${s ? `<a class="tag" href="#/style/${encodeURIComponent(s.id)}">风格：${esc(s.name)}</a>` : ''}
        ${r.purpose ? `<span class="tag">用途：${esc(r.purpose)}</span>` : ''}
        ${r.status ? `<span class="tag ${r.status === '已验证' ? 'ok' : ''}">${esc(r.status)}</span>` : ''}
      </div></div></div>

    <div class="versions">${versions.map(x => `<button data-version="${esc(x.id)}" class="${x.id === vid ? 'on' : ''}">${esc(x.id)}${best && best.version === x.id ? ' ★' : ''}</button>`).join('')}
      <button class="btn" id="editsteps" title="改颜色数、格子大小这些；${esc(vid || '')} 转过图就另存成新的一版，旧结果不动">改做法</button></div>
    <p class="muted vsum">${esc(v.summary || '')}${v.basedOn ? `（在 ${esc(v.basedOn)} 基础上改）` : ''}
      ${vid && prevVersionOf(r, vid) ? `<a class="btn-link" href="${diffHash(r.id, prevVersionOf(r, vid), vid)}" title="做法改了什么，同一张原图新旧结果并排">和 ${esc(prevVersionOf(r, vid))} 对比</a>` : ''}</p>
    <div class="steps-row"><span class="muted small">做法</span>${stepsHtml(v.steps)}${stepsNoModelHtml(v.steps)}</div>

    <div class="panel convert-panel"><h2>这次转哪张</h2>
      <div class="convert-pick">
        ${pick ? `<img class="convert-src" src="${thumbUrl(sourceRel(r, pick))}" data-zoom="${dataUrl(sourceRel(r, pick))}" data-caption="原图 ${esc(pick)}" alt="">` : ''}
        <div class="convert-pick-body">
          ${pick ? `<div class="small muted pick-meta">${sourceFromHtml(r, pick)} · ${pickRuns ? `转过 ${pickRuns} 次` : '还没转过'}${removeSourceBtn(r, pick, pickRuns)}</div>` : ''}
          <label class="drop" id="drop">${pick ? '换一张：' : ''}拖一张图进来，或者点这里选，也可以 Ctrl+V 粘贴
            <input type="file" id="file" accept="image/*" multiple hidden></label>
          ${refsRowHtml(r, v)}
          <div id="convert-go">${goHtml(r, v, vid, pick, blocked)}</div>
        </div></div></div>

    <div class="panel"><div class="panel-head"><h2>结果</h2>
      <span class="seg">${chip('data-cview', 'source', mode === 'source', '按原图')}${chip('data-cview', 'version', mode === 'version', '按版本')}</span>
      <span class="seg">${chip('data-only', '', !only, '不限')}${Object.entries(ONLY).map(([k, [t]]) => chip('data-only', k, only === k, t)).join('')}</span>
      <span class="muted small">${only ? `${runs.length} / ${all.length}` : `共 ${all.length}`} 张</span>
      <button class="btn" id="batchbtn" title="选几张原图（或全部），用某一版再转一遍；即梦先合计报价">批量重转</button></div>
      <div id="convert-batch">${batchHtml(r)}</div>
      ${mode === 'source' ? bySourceHtml(r, runs, vid, best, !!only, blocked) : byVersionHtml(r, runs, best)}
    </div>
    ${(r.lessons || []).length ? `<div class="panel"><h2>验证过的经验</h2><ul class="list lessons">${r.lessons.map(l => lessonHtml(l, r)).join('')}</ul></div>` : ''}`;
  bindConvert(r, vid, pick);
  paintBatch(r);
  resumeBatch(r);
}

// 这次用哪几张参考图（AI 改图那一步）：即梦接原图 + 参考图；本地图生图只接原图
function refsRowHtml(r, v) {
  const ai = aiOf(v.steps);
  if (!ai) return '';
  if (ai.model !== 'jimeng') return '<div class="muted small" title="风格参考图要接 IP-Adapter，还没做">参考图：本机图生图只用原图和提示词</div>';
  const over = convertUi.refs[r.id], refs = over || defaultRefs(r, ai);
  return `<div class="convert-refs"><span class="small">参考图</span>
    ${refs.map(f => `<img src="${thumbUrl(f)}" title="${esc(f)}" alt="">`).join('')}
    <span class="muted small">${over ? '这次换了' : !refs.length ? '没有（只用原图）' : ai.refs === 'style' ? `风格卡的 ${refs.length} 张` : `做法里的 ${refs.length} 张`}</span>
    <button class="btn" id="pickrefs" title="只换这一次，做法不变；换过的结果标「换了参考图」">换</button>${over ? '<button class="btn" id="resetrefs">用回默认的</button>' : ''}</div>`;
}
// 「转换」那一行：花不花钱、沿用 AI 结果、报价和进度。AI 出图时每 1.5 秒只重画这一块（paintGo）
function goHtml(r, v, vid, pick, blocked) {
  const ai = aiOf(v.steps);
  const reuse = ai && pick && !convertUi.refs[r.id] ? reusableOf(r, pick, ai, vid) : null;
  const useReuse = !!reuse && convertUi.reuse[r.id] !== false;
  const jimeng = ai?.model === 'jimeng' && !useReuse;
  const job = cj && cj.rid === r.id && cj.key === pick ? cj : null;
  const cost = !ai || useReuse ? '<span class="state-chip" data-state="on" title="本机脚本转，不用出图模型">本机</span><b>不花钱</b><span class="muted small">几秒</span>'
    : jimeng ? '<span class="state-chip" data-state="busy" title="即梦：先报价，同意了才扣积分">在线</span><b>花积分</b><span class="muted small">先报价</span>'
    : '<span class="state-chip" data-state="on" title="本机 ComfyUI 图生图">本地模型</span><b>不花钱</b><span class="muted small">占显卡</span>';
  const reuseRow = reuse ? `<label class="check small" title="${esc(vid)} 的 AI 那一步和 ${esc(reuse.version)} 一样：用 ${esc(reuse.id)} 那次 AI 出的图，只重跑后面的本机步骤"><input type="checkbox" id="reuseai" ${useReuse ? 'checked' : ''}> 沿用 ${esc(reuse.id)} 的 AI 结果（不花钱）</label>` : '';
  if (job && (job.phase === 'quoting' || job.phase === 'drawing')) return `${reuseRow}<div class="convert-go">${drawProgressHtml(job.progress, job.log?.at(-1))}</div>`;
  if (job?.phase === 'quote') return `${reuseRow}<div class="convert-go">${quoteHtml(job.quote, '即梦 · ')}<span class="sp"></span>
    <button class="btn" id="cancelquote">不出了</button><button class="btn primary" id="paidconvert" title="还没扣分，点了才扣">按 ${esc(job.quote?.credits ?? '?')} 积分出</button></div>`;
  const label = jimeng ? '报价' : '转换';
  return `${reuseRow}${job?.phase === 'failed' ? `<div class="credit-bad small">${esc(job.msg)}</div>` : ''}
    <div class="convert-go">${cost}
    <button class="btn primary" id="doconvert" ${pick && !blocked ? '' : 'disabled'} title="${esc(blocked || (pick ? `用 ${vid} 的做法转这张${jimeng ? '：先问即梦要多少积分，还不扣' : ''}` : '先放一张原图'))}">${label}</button></div>`;
}
function paintGo() {
  const r = cj && byId(LIB.recipes, cj.rid), box = document.getElementById('convert-go');
  if (!r || !box || !location.hash.startsWith('#/recipe/' + encodeURIComponent(r.id))) return;
  const v = byId(r.versions || [], cj.vid) || {};
  box.innerHTML = goHtml(r, v, cj.vid, convertUi.pick[r.id], convertBlocked(v.steps));
  bindGo(r, cj.vid, convertUi.pick[r.id]);
}
function bindGo(r, vid, pick) {
  const v = byId(r.versions || [], vid) || {}, ai = aiOf(v.steps);
  const ru = document.getElementById('reuseai');
  if (ru) ru.onchange = () => { convertUi.reuse[r.id] = ru.checked; render(); };
  const go = document.getElementById('doconvert');
  if (go) go.onclick = () => {
    const reuse = ai && !convertUi.refs[r.id] && reusableOf(r, pick, ai, vid) && convertUi.reuse[r.id] !== false;
    startConvert(r, pick, vid, { reuse: !!reuse, refs: convertUi.refs[r.id] || undefined, quote: ai?.model === 'jimeng' && !reuse }, go);
  };
  const paid = document.getElementById('paidconvert');
  if (paid) paid.onclick = () => startConvert(r, pick, vid, { resume: cj.resume, maxCredits: cj.quote?.credits }, paid);
  const cancel = document.getElementById('cancelquote');
  if (cancel) cancel.onclick = () => { cj = null; render(); };
}

// 按原图：一行一张原图，后面排着各版本转出的结果（新版本在前）；当前版本没转过这张就有「用 vN 转」
function bySourceHtml(r, runs, vid, best, filtered, blocked) {
  const keys = Object.keys(r.sources || {});
  const last = k => Math.max(0, ...runs.filter(x => x.source === k).map(x => Number(String(x.id).replace(/\D/g, '')) || 0));
  // 还没转过的排最前面（等着转），其余按最近一次转的先后
  const rows = keys.map(k => ({ k, rs: runs.filter(x => x.source === k).reverse(), n: last(k) }))
    .filter(g => !filtered || g.rs.length)
    .sort((a, b) => (a.rs.length ? 1 : 0) - (b.rs.length ? 1 : 0) || b.n - a.n);
  const orphan = runs.filter(x => !x.source || !r.sources?.[x.source]).reverse();
  if (!rows.length && !orphan.length) return `<p class="muted">${filtered ? '没有符合条件的结果。' : '还没有。把一张图拖进上面，点「转换」。'}</p>`;
  const row = (head, rs, key) => `<div class="pair-row">${head}<span class="pair-arrow">→</span>
    <div class="runs pair-runs">${rs.map(x => convertCard(r, x, best)).join('')}
      ${key && !rs.some(x => x.version === vid) && !filtered ? `<button class="btn" data-reconvert="${esc(key)}" ${blocked ? `disabled title="${esc(blocked)}"` : `title="用 ${esc(vid)} 的做法转这张${aiOf(byId(r.versions, vid)?.steps) ? '（放进上面「这次转哪张」，看过花不花钱再转）' : ''}"`}>用 ${esc(vid)} 转</button>` : ''}</div></div>`;
  return rows.map(g => row(`<div class="pair-src"><img src="${thumbUrl(sourceRel(r, g.k))}" ${LAZY} data-zoom="${dataUrl(sourceRel(r, g.k))}" data-caption="原图 ${esc(g.k)}" alt="">
      <div class="small muted">${sourceFromHtml(r, g.k)}</div>${removeSourceBtn(r, g.k, (r.runs || []).filter(x => x.source === g.k).length)}</div>`, g.rs, g.k)).join('')
    + (orphan.length ? row('<div class="pair-src"><div class="pair-none muted small" title="手放进 outputs 文件夹的图，不知道是从哪张转的">没有原图</div></div>', orphan, '') : '');
}
// 「移除」：还没转出结果、没在转的原图才有。只从这个转换配方里拿掉，图片文件不删（后台 DELETE /api/recipes/:id/sources/:key 也会再查一遍）
function removeSourceBtn(r, key, runs) {
  if (runs || (cj && cj.rid === r.id && cj.key === key && cj.phase !== 'failed')) return '';
  return `<button class="btn" data-unsource="${esc(key)}" title="不转这张了：只从这个转换配方里拿掉，图片文件不删">移除</button>`;
}
// 按版本：和普通配方一样一版一组（新版本在前），卡片上带一张小原图
function byVersionHtml(r, runs, best) {
  const groups = (r.versions || []).slice().reverse().map(v => ({ v, rs: runs.filter(x => x.version === v.id).reverse() })).filter(g => g.rs.length);
  if (!groups.length) return '<p class="muted">还没有结果。</p>';
  return groups.map(g => `<div class="look-group"><div class="look-title"><b>${esc(g.v.id)}</b> <span class="muted small">${statsText(runStats(g.rs))}</span><span class="acts">${convertScoreBtn(r, g.v.id, g.rs)}</span></div>
    <div class="steps-row small">${stepsHtml(g.v.steps)}</div>
    <div class="runs pair-runs">${g.rs.map(x => convertCard(r, x, best, true)).join('')}</div></div>`).join('');
}
const STEP_NAMES = new Proxy({}, { get: (_, k) => LIB.convertSteps?.[k]?.name });
function convertCard(r, x, best, withSrc = false) {
  const src = dataUrl(`${r._dir}/${x.file}`), px = (x.steps || []).find(s => s.pixel)?.pixel || x.pixel;
  const srel = withSrc && sourceRel(r, x.source);
  return `<div class="run ${best && best.id === x.id ? 'best' : ''}">
    <div class="run-img"><img src="${thumbOf(src)}" ${LAZY} data-zoom="${src}" data-zoomrecipe="${esc(r.id)}" data-zoomrun="${esc(x.id)}" data-caption="${esc(`${x.version} · ${x.id} · ${x.date}`)}" alt="">
      ${srel ? `<img class="mini-src" src="${thumbUrl(srel)}" alt="" title="原图 ${esc(x.source)}">` : ''}${hoverNotes(x)}</div>
    <div class="meta">
      <div class="row"><span><b>${esc(x.version)}</b> <span class="muted small" title="编号，AI 说的 ${esc(x.id)} 就是这张">${esc(x.id)} · ${esc(x.date)}</span></span><span>${starsHtml(x.score, x.id)}</span></div>
      ${x.aiScore != null ? `<span class="aibadge" title="AI 打的分">AI ${x.aiScore} 分</span>` : ''}
      ${px ? pixelTag(px) : ''}
      ${x.failed ? `<span class="row"><span class="tag warn-tag" title="${esc(x.failed.error || '')}">${esc(STEP_NAMES[byId(r.versions || [], x.version)?.steps?.[x.failed.step]?.type] || '本机步骤')}没成功</span>
        <button class="btn" data-retry="${esc(x.id)}" title="AI 那一步的图留着，只重跑后面的本机步骤，不再花钱">重试</button></span>` : ''}
      ${x.reused || x.refs ? `<span class="small">${x.reused ? `<span class="tag" title="AI 那一步没重出，用的是 ${esc(x.reused.run)} 那次的图">沿用 ${esc(x.reused.run)} 的 AI 结果</span>` : ''}${x.refs ? `<span class="tag" title="${esc(x.refs.join('\n'))}">换了参考图</span>` : ''}</span>` : ''}
      <div class="row"><span>${r.cover === x.id ? '<span class="tag ok" title="配方列表用这张当封面">封面</span>' : ''}</span>
        ${menuActs((r.cover === x.id ? '' : `<button data-runcover="${esc(x.id)}">设为封面</button>`)
          + (x.steps?.[0]?.type === 'ai' && x.steps[0].file && x.steps[0].file !== x.file ? `<button data-aistep="${esc(x.id)}">看 AI 那一步的图</button>` : '')
          + (x.failed ? '' : aiScoreBtn(r, x.version, [x], '', x.aiScore != null ? '让 AI 给这张重新打分' : '让 AI 给这张打分')))}
        ${trashBtn('del', x.id, '删除这条结果')}</div>
    </div></div>`;
}

function bindConvert(r, vid, pick) {
  view.querySelectorAll('[data-version]').forEach(b => b.onclick = () => { ui.version[r.id] = b.dataset.version; render(); });
  view.querySelectorAll('[data-cview]').forEach(b => b.onclick = () => { localStorage.setItem('convertView', b.dataset.cview); render(); });
  view.querySelectorAll('[data-only]').forEach(b => b.onclick = () => { ui.only[r.id] = b.dataset.only; render(); });
  bindRunCards(view, r); // 打分、删除、设为封面和普通配方的出图卡一样
  bindDrop('drop', 'file', files => addSources(r, files));
  bindGo(r, vid, pick);
  view.querySelectorAll('[data-reconvert]').forEach(b => b.onclick = () => {
    // 有 AI 步骤的：放进「这次转哪张」，看过花不花钱、沿不沿用再点；只有本机步骤的直接转
    if (aiOf(byId(r.versions, vid)?.steps)) { convertUi.pick[r.id] = b.dataset.reconvert; render(); view.querySelector('.convert-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    startConvert(r, b.dataset.reconvert, vid, {}, b);
  });
  const pr = document.getElementById('pickrefs');
  if (pr) pr.onclick = () => pickRefsDialog(r, aiOf(byId(r.versions, vid)?.steps));
  const rr = document.getElementById('resetrefs');
  if (rr) rr.onclick = () => { delete convertUi.refs[r.id]; render(); };
  view.querySelectorAll('[data-unsource]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try {
      await api('DELETE', `/api/recipes/${encodeURIComponent(r.id)}/sources/${encodeURIComponent(b.dataset.unsource)}`);
      if (convertUi.pick[r.id] === b.dataset.unsource) delete convertUi.pick[r.id];
      await load(); render(); toast('移除了，图片文件还在');
    } catch (e) { toast(e.message); if (b.isConnected) b.disabled = false; }
  });
  view.querySelectorAll('[data-retry]').forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = '重试中…';
    try { const run = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(b.dataset.retry)}/retry`); await load(); render(); toast(`转好了${convertNote(run)}`); notifyDone({ ok: true, text: '转好了', where: recipeWhere(r.id, run?.version), recipe: r.id, version: run?.version }); }
    catch (e) { toast(e.message); if (b.isConnected) { b.disabled = false; b.textContent = '重试'; } }
  });
  view.querySelectorAll('[data-aistep]').forEach(b => b.onclick = () => {
    const x = byId(r.runs, b.dataset.aistep);
    if (x) showImage(dataUrl(`${r._dir}/${x.steps[0].file}`), `${x.version} · ${x.id} · AI 那一步出的图（${aiModelName(x.steps[0])}）`);
  });
  document.getElementById('editsteps').onclick = () => editStepsDialog(r, vid);
  document.getElementById('batchbtn').onclick = () => batchDialog(r);
}

// 这次另选参考图：从风格卡、角色卡的参考图里勾（只换这一次，记在结果上）
async function pickRefsDialog(r, ai) {
  const cur = new Set(convertUi.refs[r.id] || defaultRefs(r, ai));
  const groups = [...(LIB.styles || []), ...(LIB.characters || [])].filter(c => !c._error && (c.refs || []).length)
    .map(c => ({ title: c.name, items: c.refs.map(f => `${c._dir}/${f.file}`) }));
  const f = await askForm('这次用哪几张参考图', `<p class="muted small" style="margin:0">原图总是图1，勾的接在后面（即梦最多 10 张）。只换这一次，做法不变。</p>
    ${groups.map(g => `<p class="section-title">${esc(g.title)}</p><div class="pick-grid">${g.items.map(rel => `<label class="pick ${cur.has(rel) ? 'cur' : ''}"><input type="checkbox" name="ref" value="${esc(rel)}" ${cur.has(rel) ? 'checked' : ''}><img src="${thumbUrl(rel)}" ${LAZY} alt=""></label>`).join('')}</div>`).join('') || '<p class="muted">还没有带参考图的风格卡、角色卡。</p>'}`,
    form => form.querySelectorAll('[name=ref]').forEach(x => x.onchange = () => x.parentElement.classList.toggle('cur', x.checked)), '用这几张');
  if (!f) return;
  const picked = f.getAll('ref').map(String).slice(0, 9);
  const def = defaultRefs(r, ai);
  convertUi.refs[r.id] = JSON.stringify(picked) === JSON.stringify(def) ? undefined : picked;
  if (!convertUi.refs[r.id]) delete convertUi.refs[r.id];
  render();
}

// 拖进来的图登记成原图（同一张图不会存两份），最后一张放进「这次转哪张」
async function addSources(r, files) {
  files = files.filter(f => f.type.startsWith('image/'));
  if (!files.length) return;
  let key = null, n = 0, had = 0;
  for (const f of files) {
    try {
      const res = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/sources`, { filename: f.name || 'paste.png', dataBase64: await fileToBase64(f) });
      key = res.key; if (res.existed) had++; else n++;
    } catch (e) { toast(e.message); break; }
  }
  if (!key) return;
  convertUi.pick[r.id] = key;
  await load(); render();
  if (files.length > 1) toast(`放进了 ${n} 张${had ? `（${had} 张以前放过）` : ''}，在下面「结果」里一张张转`);
  else if (had) toast('这张以前放过，转过的结果在下面');
}

// 转一次。只有本机步骤（或沿用 AI 结果）：接口直接回新记录；有 AI 步骤：回一个出图任务，按 1.5 秒看进度，
// 即梦先停在报价（cj.phase = 'quote'），用户点「按 N 积分出」再带 resume 出
async function startConvert(r, key, vid, extra, btn) {
  const was = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = '转换中…'; }
  const body = extra.resume ? extra : { source: key, version: vid, ...extra };
  try {
    const res = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/convert`, body);
    convertUi.pick[r.id] = key;
    if (!res.job) { cj = null; await load(); render(); notifyDone({ ok: true, text: '转好了', where: recipeWhere(r.id, res.version || vid), recipe: r.id, version: res.version || vid }); return toast(`转好了，记成 ${res.id}${convertNote(res)}`); }
    cj = { rid: r.id, key, vid, phase: extra.quote ? 'quoting' : 'drawing', log: [], progress: null };
    paintGo();
    for (;;) {
      await new Promise(ok => setTimeout(ok, 1500));
      const j = await api('GET', '/api/draw/jobs/' + res.job);
      cj.log = j.log || []; cj.progress = j.progress;
      if (j.state === 'running') { paintGo(); continue; }
      if (j.state === 'failed') throw new Error(j.error || '出图失败');
      if (j.state === 'quote') {
        if (!j.result?.resume) throw new Error(j.result?.message || '即梦没给报价');
        Object.assign(cj, { phase: 'quote', quote: j.result.quote, resume: j.result.resume });
        return paintGo();
      }
      const run = j.result?.run;
      cj = null;
      await load(); render();
      notifyDone({ ok: !run?.failed, text: run?.failed ? '没转完：' + run.failed.error : '转好了', where: recipeWhere(r.id, run?.version || vid), recipe: r.id, version: run?.version || vid });
      return toast(run?.failed ? `AI 那一步出好了，但后面没成功：${run.failed.error}。改好后点结果上的「重试」` : `转好了，记成 ${run?.id || ''}${run ? convertNote(run) : ''}`);
    }
  } catch (e) {
    if (cj && cj.rid === r.id) { cj.phase = 'failed'; cj.msg = e.message; paintGo(); }
    toast(e.message);
    if (!extra.quote) notifyDone({ ok: false, text: '没转成：' + e.message, where: recipeWhere(r.id, vid), recipe: r.id, version: vid });
    if (btn?.isConnected) { btn.disabled = false; btn.textContent = was; }
  }
}
// 转像素的几句提醒：没找到格子、格子不清楚、背景没去掉
function convertNote(run) {
  const px = (run.steps || []).find(s => s.pixel)?.pixel;
  if (!px) return '';
  return `（${px.size.join('×')} 格 · ${px.colors} 色）`
    + (px.nogrid ? '；没找到格子，只并了颜色：NoobAI 这类 SDXL 出的图，做法改成「8 像素一格」试试' : px.uncertain ? '；格子不清楚，和原图并排看看' : '')
    + (px.bg?.skipped === 'busy' ? '；背景不是纯色，没去掉' : px.bg?.cells ? '；背景去掉了' : '');
}

// 改做法：按步骤列参数。这一版转过图就另存成新的一版（basedOn 这一版），没转过就直接改
async function editStepsDialog(r, vid) {
  const v = byId(r.versions || [], vid);
  if (!v) return;
  // AI 改图能选的模型：即梦（这台电脑选了的话）和写了图生图工作流的本地模型
  let models = [];
  if (aiOf(v.steps)) { try { const raw = await api('GET', '/api/draw/models'); models = (Array.isArray(raw) ? raw : raw.models || []).filter(m => m.engine === 'jimeng' || m.img2img); } catch { /* 取不到就只列现在用的 */ } }
  const modelVal = s => s.model === 'jimeng' ? `jimeng|${s.jimengModel || 'seedream_5.5'}` : s.model;
  const optVal = m => m.engine === 'jimeng' ? `jimeng|${m.jimengModel}` : m.id;
  const used = (r.runs || []).some(x => x.version === vid);
  const cells = [...new Set([4, 6, 8, 10, 12, 16, ...(v.steps || []).map(s => s.cell).filter(Boolean)])].sort((a, b) => a - b);
  const fields = (v.steps || []).map((s, i) => {
    const head = `<p class="section-title">${CIRCLED[i] || i + 1} ${esc(LIB.convertSteps?.[s.type]?.name || s.type)}${stepNoModel(s.type) ? ' ' + noModelChip() : ''}</p>`;
    if (s.type === 'ai') {
      const cur = modelVal(s), opts = [...models.map(m => [optVal(m), m.name]), ...(models.some(m => optVal(m) === cur) ? [] : [[cur, aiModelName(s)]])];
      return head + `<label>模型<select name="model${i}">${opts.map(([val, name]) => `<option value="${esc(val)}" ${val === cur ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>
        <label>提示词<textarea name="prompt${i}" rows="3">${esc(s.prompt)}</textarea></label>
        <label>负向提示词（本地模型用，可以不写）<input name="negative${i}" value="${esc(s.negative || '')}"></label>
        <label title="本地模型图生图改多少：0.3～0.5 保留轮廓、只改画风，0.6 以上会改形；即梦不用">强度（0.05～1，本地模型用）<input type="number" name="denoise${i}" min="0.05" max="1" step="0.05" value="${esc(s.denoise ?? 0.55)}"></label>
        ${aiLoraFields(s, i)}
        <label title="即梦这类多图参考的接参考图：原图是图1，参考图接在后面">参考图<select name="refs${i}"><option value="style" ${s.refs === 'style' ? 'selected' : ''}>风格卡的参考图</option>${Array.isArray(s.refs) && s.refs.length ? `<option value="keep" selected>做法里的 ${s.refs.length} 张</option>` : ''}<option value="none" ${Array.isArray(s.refs) && !s.refs.length ? 'selected' : ''}>不用参考图</option></select></label>`;
    }
    const del = `<label class="check"><input type="checkbox" name="del${i}"> 删掉这一步</label>`;
    if (s.type === 'cut-bg') return head + `<label title="和边上颜色差多少以内算背景（RGB 距离）。背景有渐变、阴影就调大；把人物身上的颜色也挖掉了就调小">色差（5～120）<input type="number" name="tol${i}" min="5" max="120" value="${esc(s.tol)}"></label>
      <label title="去完背景，人物边上常剩一圈背景色和描边混出来的颜色（绿底剩一圈深绿）。这里写几圈，就把透明处旁边几圈里这种颜色去掉，或换成里面挨着的颜色；人物本来的描边不动；再把背景色映在头发、描边上的那层颜色（绿底的灰绿、暗青）去掉。0 = 不收">收边几圈（0～4）<input type="number" name="edge${i}" min="0" max="4" value="${esc(s.edge || 0)}"></label>
      <label title="去背景只从四边往里去，被人物围住的背景（两腿、胳膊和身子中间的空隙）去不掉。这里写面积：和背景色接近、连成一片、至少这么多像素的也去掉；比这小的（眼睛高光这类零星的点）留着。0 = 不去">去被围住的背景（面积 ≥ 几像素，0 = 不去）<input type="number" name="holes${i}" min="0" max="1000000" value="${esc(s.holes || 0)}"></label>${del}`;
    if (s.type === 'trim') return head + `<label>裁完四周留几像素（0～512）<input type="number" name="margin${i}" min="0" max="512" value="${esc(s.margin)}"></label>
      <label title="图没有透明的时候，和边上颜色差多少以内算空白">色差（1～120）<input type="number" name="tol${i}" min="1" max="120" value="${esc(s.tol)}"></label>${del}`;
    if (s.type === 'pad') return head + `<label>每边加几像素（0 = 不加）<input type="number" name="px${i}" min="0" max="2048" value="${esc(s.px || 0)}"></label>
      <label title="图放中间，补到这个宽高比；不写就只按上面加">补成比例（比如 1:1，可以不写）<input name="ratio${i}" value="${esc(s.ratio || '')}"></label>
      <label title="不写就补透明">颜色（#rrggbb，可以不写）<input name="color${i}" value="${esc(s.color || '')}"></label>${del}`;
    if (s.type === 'resize') return head + `<label title="长边缩放到几像素；写了倍数就不用写这个">长边几像素<input type="number" name="long${i}" min="8" max="8192" value="${esc(s.long || '')}"></label>
      <label title="按倍数缩放，比如 0.5、2；写了长边就不用写这个">或者倍数（0.05～16）<input type="number" name="scale${i}" min="0.05" max="16" step="0.05" value="${esc(s.scale || '')}"></label>
      <label class="check" title="像素画选这个，格子不会糊"><input type="checkbox" name="nearest${i}" ${s.nearest ? 'checked' : ''}> 最近邻（像素画）</label>${del}`;
    if (s.type !== 'pixel') return head + '<p class="muted small">这一步在这里还不能改，让 AI 改。</p>';
    return head + `<label>颜色数（2～64）<input type="number" name="colors${i}" min="2" max="64" value="${esc(s.colors)}"></label>
      <label title="AI 画的「像素风」图选自动；NoobAI 这类 SDXL 出的图格子大小不一，选 8 像素一格">格子<select name="cell${i}"><option value="">自动找格子</option>${cells.map(n => `<option value="${n}" ${s.cell === n ? 'selected' : ''}>按原图 ${n} 像素一格</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" name="cutBg${i}" ${s.cutBg ? 'checked' : ''}> 去掉纯色背景（变透明）</label>${del}`;
  }).join('');
  // 加一步：接在最后，先用默认参数，存好后再点「改做法」调
  const addable = Object.entries(LIB.convertSteps || {}).filter(([id]) => stepNoModel(id));
  const f = await askForm(`改做法 · ${vid}`, `${fields}
    <label title="接在最后一步后面，先用默认参数，存好后再改"><span>加一步 ${noModelChip('能加的都是' + NO_MODEL_TIP)}</span><select name="add"><option value="">不加</option>${addable.map(([id, t]) => `<option value="${esc(id)}" title="${esc(t.hint || '')}">${esc(t.name)}</option>`).join('')}</select></label>
    <label>改了什么<input name="summary" placeholder="比如：颜色从 16 降到 12"></label>
    <p class="muted small">${used ? `${esc(vid)} 已经转过图：另存成新的一版，旧结果不动。` : `${esc(vid)} 还没转过图：直接改这一版。`}</p>`, null, used ? '另存新版' : '保存');
  if (!f) return;
  const aiFrom = (s, i) => {
    const [model, jm] = String(f.get('model' + i) || modelVal(s)).split('|'), refs = f.get('refs' + i);
    // LoRA 强度：和出图方案不一样的才写进做法；换了模型的，原来的不带过去
    const prof = model !== 'jimeng' && model === s.model ? byId(LIB.models || [], model) : null;
    const loras = Object.fromEntries((prof?._parts?.loras || []).filter(l => l.from !== 'workflow')
      .map(l => [l.id, f.get(`lora${i}:${l.id}`)]).filter(([id, val]) => val !== null && val !== '' && Number(val) !== Number((prof._parts.loras.find(l => l.id === id) || {}).strength)).map(([id, val]) => [id, Number(val)]));
    return { type: 'ai', model, ...(jm ? { jimengModel: jm } : {}), ...(model === 'jimeng' && s.resolution ? { resolution: s.resolution } : {}), prompt: String(f.get('prompt' + i) || ''),
      ...(f.get('negative' + i) ? { negative: String(f.get('negative' + i)) } : {}), ...(model !== 'jimeng' ? { denoise: Number(f.get('denoise' + i)) } : {}), ...(Object.keys(loras).length ? { loras } : {}),
      refs: refs === 'none' ? [] : refs === 'keep' ? s.refs : 'style' };
  };
  const num = (k, i) => f.get(k + i) === '' || f.get(k + i) == null ? undefined : Number(f.get(k + i));
  const fromForm = (s, i) => {
    if (s.type === 'ai') return aiFrom(s, i);
    if (s.type === 'pixel') return { type: 'pixel', colors: Number(f.get('colors' + i)), ...(f.get('cell' + i) ? { cell: Number(f.get('cell' + i)) } : {}), ...(f.get('cutBg' + i) ? { cutBg: true } : {}) };
    if (s.type === 'cut-bg') return { type: 'cut-bg', tol: num('tol', i), edge: num('edge', i), holes: num('holes', i) };
    if (s.type === 'trim') return { type: 'trim', margin: num('margin', i), tol: num('tol', i) };
    if (s.type === 'pad') return { type: 'pad', px: num('px', i), ratio: String(f.get('ratio' + i) || ''), color: String(f.get('color' + i) || '') };
    if (s.type === 'resize') return { type: 'resize', long: num('long', i), ...(num('long', i) ? {} : { scale: num('scale', i) }), ...(f.get('nearest' + i) ? { nearest: true } : {}) };
    return s;
  };
  const NEW_STEP = { 'cut-bg': { type: 'cut-bg', edge: 2, holes: 64 }, trim: { type: 'trim' }, pad: { type: 'pad', ratio: '1:1' }, resize: { type: 'resize', long: 1024, nearest: true }, pixel: { type: 'pixel', colors: 16 } };
  const add = String(f.get('add') || '');
  const steps = [...(v.steps || []).map((s, i) => f.get('del' + i) ? null : fromForm(s, i)).filter(Boolean), ...(add ? [NEW_STEP[add] || { type: add }] : [])];
  if (!steps.length) return toast('做法至少要留一步');
  const summary = String(f.get('summary') || '').trim();
  try {
    const res = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/versions`, { basedOn: vid, steps, summary, ...(summary && used ? { changes: [{ problem: '', fix: summary }] } : {}) });
    ui.version[r.id] = res.version;
    await load(); render();
    toast(res.created ? `另存成了 ${res.version}` : '改好了');
  } catch (e) { toast(e.message); }
}

// 新建转换配方：起名字、选模板（app/defaults/converts/）、可选一张风格卡（像素画风格的颜色数、去不去背景按它填）。返回新配方的 id
async function newConvertDialog() {
  const tpls = LIB.convertTemplates || [];
  if (!tpls.length) return toast('没有转换配方的模板（app/defaults/converts/）'), null;
  const styles = (LIB.styles || []).filter(s => !s._error).slice().sort((a, b) => (b.pixel ? 1 : 0) - (a.pixel ? 1 : 0));
  const f = await askForm('新建转换配方', `<label>名字<input name="name" required value="${esc(tpls[0].name)}"></label>
    <p class="section-title">从哪开始</p>
    ${tpls.map((t, i) => `<label class="check" title="${esc(t.hint || '')}"><input type="radio" name="template" value="${esc(t.id)}" ${i ? '' : 'checked'}> ${esc(t.name)}</label>`).join('')}
    <label title="选了像素画风格，颜色数、去不去背景按它填">风格（可以不选）<select name="style"><option value="">不选</option>${styles.map(s => `<option value="${esc(s.id)}">${esc(s.name)}${s.pixel ? '（像素画）' : ''}</option>`).join('')}</select></label>`, form => {
    // 名字没动过的话跟着模板换
    let touched = false;
    form.elements.name.oninput = () => { touched = true; };
    form.querySelectorAll('[name=template]').forEach(x => x.onchange = () => { if (!touched) form.elements.name.value = byId(tpls, x.value)?.name || ''; });
  }, '新建');
  if (!f) return null;
  try {
    const r = await api('POST', '/api/converts', { name: f.get('name'), template: f.get('template'), style: f.get('style') || undefined });
    await load();
    location.hash = `#/recipe/${encodeURIComponent(r.id)}`;
    return r.id;
  } catch (e) { toast(e.message); return null; }
}

// 首页「转换」那一块的卡片：封面是结果，角上叠一张小原图
function convertCardHtml(r) {
  const b = bestRun(r), cov = (r.runs || []).find(x => x.id === r.cover) || b || (r.runs || []).at(-1);
  const srel = cov && sourceRel(r, cov.source);
  return `<a class="card" href="#/recipe/${encodeURIComponent(r.id)}">
    <div class="cover convert-cover" style="background-image:url('${cov ? thumbOf(dataUrl(`${r._dir}/${cov.file}`)) : ''}')">${srel ? `<img class="mini-src" src="${thumbUrl(srel)}" alt="">` : ''}</div>
    <div class="body"><div class="title">${esc(recipeName(r))}</div>
      <div class="muted small">${stepsHtml((r.versions || []).at(-1)?.steps)}</div>
      <div class="tags"><span class="tag">${(r.versions || []).length} 版 · ${(r.runs || []).length} 张</span>
        ${b ? `<span class="tag">最高 ${b.score} 分</span>` : ''}</div></div></a>`;
}

// ---------- 图片右键「送去转换…」：选一个转换配方，把这张图当原图送过去 ----------
// 只有本机步骤的直接转，提示条上「去看」；有要出图模型的步骤（以后的 AI 改图）打开那个配方页，等用户看过再点「转换」
function openConvertMenu(rel, x, y) {
  const list = convertRecipes();
  imgMenu.innerHTML = '<div class="tools-menu-head">送去转换</div>'
    + list.map(r => `<button type="button" role="menuitem" data-to="${esc(r.id)}">${esc(recipeName(r))}<span class="muted small">${convertLocal(r) ? '本机，直接转' : aiOf((r.versions || []).at(-1)?.steps)?.model === 'jimeng' ? '先看报价' : '打开，本地模型出'}</span></button>`).join('')
    + (list.length ? '<hr>' : '') + '<button type="button" role="menuitem" data-to="">新建转换配方…</button>';
  imgMenu.onclick = async e => {
    const b = e.target.closest('[data-to]'); if (!b) return;
    closeImgMenu();
    const id = b.dataset.to || await newConvertDialog();
    if (id) sendToConvert(id, rel);
  };
  placeImgMenu(x, y);
}
async function sendToConvert(id, rel) {
  try {
    const src = await api('POST', `/api/recipes/${encodeURIComponent(id)}/sources`, { path: rel });
    convertUi.pick[id] = src.key;
    await load();
    const r = byId(LIB.recipes, id);
    // 有 AI 步骤（花积分或占显卡）、或者现在转不了：打开配方页，原图已经放进「这次转哪张」，看过再点
    if (!r || !convertLocal(r) || convertBlocked((r.versions || []).at(-1)?.steps)) { location.hash = `#/recipe/${encodeURIComponent(id)}`; render(); return; }
    toast('转换中…');
    const run = await api('POST', `/api/recipes/${encodeURIComponent(id)}/convert`, { source: src.key });
    await load(); render();
    notifyDone({ ok: true, text: '转好了', where: recipeName(r), recipe: id, version: run?.version });
    toastAct(`转好了，记在「${recipeName(r)}」${convertNote(run)}`, '去看', () => { location.hash = `#/recipe/${encodeURIComponent(id)}`; });
  } catch (e) { toast(e.message); }
}
// 提示条上带一个按钮（像「撤销」那样），8 秒
function toastAct(msg, label, fn) {
  const t = document.getElementById('toast');
  t.innerHTML = `${esc(msg)} <button type="button" class="toast-act">${esc(label)}</button>`;
  t.classList.add('show', 'has-act');
  t.querySelector('button').onclick = () => { t.classList.remove('show'); fn(); };
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 8000);
}

// ---------- 批量重转：选几张原图用某一版再转一遍（后台 POST /api/recipes/:id/batch）----------
// 本机步骤直接一张张跑；ComfyUI 排队跑；即梦先给每张报价，合计积分用户确认了才出。进度每 1.5 秒问一次，只重画「批量重转」那一块
let cb = null; // 正在看的那一批：{ rid, id, view }
const BATCH_WORDS = { waiting: '等着', quoting: '报价中', quote: '报好价', running: '转换中', done: '好了', failed: '没成功', skipped: '没转' };
const BATCH_STATE = { waiting: '', quoting: 'busy', quote: 'busy', running: 'busy', done: 'on', failed: 'bad', skipped: '' };
function batchHtml(r) {
  const b = cb && cb.rid === r.id ? cb.view : null;
  if (!b) return '';
  const active = ['running', 'quoting', 'quote'].includes(b.state);
  const head = b.state === 'quote' ? `<span class="quote">合计 <b class="quote-num">${esc(b.quote.total)} 积分</b>（${esc(b.quote.count)} 张）<span class="${b.quote.balance == null ? 'credit-bad' : 'muted'}">余额 ${esc(b.quote.balance ?? '查不到')}</span></span>`
    : b.state === 'quoting' ? '<span class="state-chip" data-state="busy">报价中</span><span class="muted small">先问每张要多少积分，还不扣</span>'
    : b.state === 'running' ? '<span class="state-chip" data-state="busy">转换中</span>'
    : `<span class="state-chip" data-state="${b.state === 'done' ? 'on' : b.state === 'failed' ? 'bad' : ''}">${b.state === 'done' ? '转完了' : b.state === 'failed' ? '出错了' : '停了'}</span>`;
  const n = k => b.items.filter(x => x.state === k).length;
  const acts = b.state === 'quote' ? `<button class="btn" data-batchstop>不出了</button><button class="btn primary" data-batchok title="每张按它自己报的价出，加起来不超过这个数">按 ${esc(b.quote.total)} 积分全部出</button>`
    : active ? '<button class="btn" data-batchstop title="正在转的那张转完就停，后面的不转">停下</button>' : '<button class="btn" data-batchclose>关掉</button>';
  return `<div class="batch-box"><div class="panel-head"><h2>批量重转 · ${esc(b.version)} <span class="muted small">${b.done} / ${b.total}</span></h2>${head}<span class="sp"></span>${acts}</div>
    ${b.error ? `<div class="credit-bad small">${esc(b.error)}</div>` : ''}
    ${b.state === 'running' && b.current ? drawProgressHtml(b.progress, `正在转 ${b.current}`) : ''}
    ${!active ? `<div class="small muted">好了 ${n('done')} 张${n('failed') ? `，没成功 ${n('failed')} 张` : ''}${n('skipped') ? `，没转 ${n('skipped')} 张` : ''}</div>` : ''}
    <div class="batch-items">${b.items.map(x => `<span class="batch-item" title="${esc(x.error || '')}"><img src="${thumbUrl(sourceRel(r, x.key))}" alt="">
      <span class="state-chip" data-state="${BATCH_STATE[x.state]}">${esc(BATCH_WORDS[x.state] || x.state)}${x.credits != null && x.state === 'quote' ? ` ${esc(x.credits)} 积分` : ''}${x.reuse ? ' · 沿用' : ''}</span></span>`).join('')}</div></div>`;
}
function paintBatch(r) {
  const box = document.getElementById('convert-batch');
  if (!box || !location.hash.startsWith('#/recipe/' + encodeURIComponent(r.id))) return;
  box.innerHTML = batchHtml(r);
  box.querySelector('[data-batchok]')?.addEventListener('click', () => batchAct(r, 'confirm', { total: cb.view.quote.total }));
  box.querySelector('[data-batchstop]')?.addEventListener('click', () => batchAct(r, 'stop'));
  box.querySelector('[data-batchclose]')?.addEventListener('click', () => { cb = null; paintBatch(r); });
}
async function batchAct(r, act, body) {
  try { cb.view = await api('POST', `/api/convert-batches/${cb.id}/${act}`, body); paintBatch(r); } catch (e) { toast(e.message); }
}
// 跟着看一批：转完了重新读库、重画整页（新结果才出来）
async function watchBatch(r, id) {
  if (cb?.id === id && cb.watching) return;
  cb = { rid: r.id, id, view: cb?.id === id ? cb.view : null, watching: true };
  let seen = -1;
  try {
    for (;;) {
      const v = await api('GET', '/api/convert-batches/' + id);
      if (cb?.id !== id) return;
      cb.view = v;
      if (v.done !== seen && v.done > 0) { seen = v.done; await load(); if (location.hash.startsWith('#/recipe/' + encodeURIComponent(r.id))) render(); }
      paintBatch(r);
      if (!['running', 'quoting', 'quote'].includes(v.state)) {
        const ok = v.items.filter(x => x.state === 'done').length;
        toast(v.state === 'done' ? `批量重转完了：好了 ${ok} 张` : v.state === 'failed' ? '批量重转出错了：' + v.error : `停了：好了 ${ok} 张`);
        if (v.state === 'done' || v.state === 'failed') notifyDone({ ok: v.state === 'done', text: v.state === 'done' ? `批量重转完了：好了 ${ok} 张` : '批量重转出错了：' + v.error, where: recipeWhere(r.id, v.version), recipe: r.id, version: v.version });
        break;
      }
      await new Promise(ok => setTimeout(ok, 1500));
    }
  } finally { if (cb?.id === id) cb.watching = false; }
}
// 打开配方页时：有这个配方还在跑的一批就接着看
async function resumeBatch(r) {
  if (cb?.rid === r.id) return paintBatch(r);
  try { const v = await api('GET', `/api/recipes/${encodeURIComponent(r.id)}/batch`); if (v && ['running', 'quoting', 'quote'].includes(v.state)) { cb = { rid: r.id, id: v.id, view: v }; paintBatch(r); watchBatch(r, v.id); } } catch { /* 问不到就不显示 */ }
}
// 选版本、选原图、开始。preSources：预先勾上的（版本对比页「用 vN 都转一遍」）
async function batchDialog(r, preVersion, preSources) {
  const vs = r.versions || [], keys = Object.keys(r.sources || {});
  if (!keys.length) return toast('还没有原图：先拖一张进来');
  let v = byId(vs, preVersion) || byId(vs, ui.version[r.id]) || vs.at(-1);
  const doneIn = (k, vid) => (r.runs || []).some(x => x.source === k && x.version === vid && !x.failed);
  const cost = ver => { const ai = aiOf(ver.steps); return !ai ? '本机转，不花钱，一张几秒。' : ai.model === 'jimeng' ? '即梦：先给勾上的每张报价（不扣分），合计多少积分你确认了才出；能沿用的不报价、不花钱。' : '本机 ComfyUI：排队一张张跑，占显卡；能沿用的不再出图。'; };
  const f = await askForm('批量重转', `<label>用哪一版<select name="version">${vs.map(x => `<option value="${esc(x.id)}" ${x.id === v.id ? 'selected' : ''}>${esc(x.id)} · ${esc(stepsHtml(x.steps).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())}</option>`).join('')}</select></label>
    <div class="row-btns"><button type="button" class="btn" data-selall>全选</button><button type="button" class="btn" data-selnew>只选这一版没转过的</button><button type="button" class="btn" data-selnone>都不选</button></div>
    <div class="pick-grid">${keys.map(k => `<label class="pick" title="${esc(r.sources[k].name || k)}"><input type="checkbox" name="src" value="${esc(k)}"><img src="${thumbUrl(sourceRel(r, k))}" ${LAZY} alt=""><span data-srcnote="${esc(k)}"></span></label>`).join('')}</div>
    <label class="check" data-reuserow><input type="checkbox" name="reuse" checked> 能沿用别的版本的 AI 结果就沿用（AI 那一步一样时，不花钱）</label>
    <p class="muted small" data-batchcost></p>`, form => {
    const boxes = [...form.querySelectorAll('[name=src]')];
    const set = pred => boxes.forEach(b => { b.checked = pred(b.value); b.parentElement.classList.toggle('cur', b.checked); });
    const sync = () => {
      v = byId(vs, form.elements.version.value) || v;
      form.querySelector('[data-batchcost]').textContent = cost(v);
      form.querySelector('[data-reuserow]').style.display = aiOf(v.steps) ? '' : 'none'; // hidden 压不过 .form label.check 的 display: flex
      for (const k of keys) form.querySelector(`[data-srcnote="${CSS.escape(k)}"]`).textContent = doneIn(k, v.id) ? `${v.id} 转过` : '';
    };
    boxes.forEach(b => b.onchange = () => b.parentElement.classList.toggle('cur', b.checked));
    form.querySelector('[data-selall]').onclick = () => set(() => true);
    form.querySelector('[data-selnone]').onclick = () => set(() => false);
    form.querySelector('[data-selnew]').onclick = () => set(k => !doneIn(k, v.id));
    form.elements.version.onchange = () => { sync(); if (!preSources) set(k => !doneIn(k, v.id)); };
    sync();
    set(k => preSources ? preSources.includes(k) : !doneIn(k, v.id));
  }, '开始');
  if (!f) return;
  const sources = f.getAll('src').map(String);
  if (!sources.length) return toast('没勾原图');
  try {
    const view = await api('POST', `/api/recipes/${encodeURIComponent(r.id)}/batch`, { version: f.get('version'), sources, reuse: !!f.get('reuse') });
    cb = { rid: r.id, id: view.id, view };
    if (!location.hash.startsWith('#/recipe/' + encodeURIComponent(r.id) + '') || location.hash.includes('/diff/')) location.hash = `#/recipe/${encodeURIComponent(r.id)}`;
    else paintBatch(r);
    watchBatch(r, view.id);
  } catch (e) { toast(e.message); }
}

// ---------- 版本对比（#/recipe/<转换配方>/diff/<左>/<右>）：做法改了什么、同一张原图新旧结果并排 ----------
function convertDiffHtml(r, A, B) {
  const sa = A.steps || [], sb = B.steps || [];
  const val = x => x == null || x === '' ? '<span class="muted">—</span>' : esc(Array.isArray(x) ? (x.length ? x.join('、') : '不用') : x === true ? '是' : typeof x === 'object' ? loraText(x) : x);
  const FIELDS = { model: '模型', jimengModel: '即梦模型', resolution: '分辨率', denoise: '强度', loras: 'LoRA 强度', refs: '参考图', negative: '负向提示词', colors: '颜色数', cell: '几像素一格', cutBg: '去背景' };
  const stepRows = [...Array(Math.max(sa.length, sb.length)).keys()].map(i => {
    const x = sa[i] || {}, y = sb[i] || {};
    const name = `${CIRCLED[i] || i + 1} ${esc(STEP_NAMES[y.type || x.type] || y.type || x.type)}`;
    if (x.type !== y.type) return `<tr class="d-changed"><th>${name}</th><td>${x.type ? esc(stepLabel(x)) : '<span class="muted">没有这一步</span>'}</td><td>${y.type ? esc(stepLabel(y)) : '<span class="muted">没有这一步</span>'}</td></tr>`;
    const keys = Object.keys(FIELDS).filter(k => k in x || k in y);
    const rows = keys.map(k => { const ch = JSON.stringify(x[k]) !== JSON.stringify(y[k]);
      return `<tr class="${ch ? 'd-changed' : ''}"><th class="small">${FIELDS[k]}</th><td>${k === 'refs' && x[k] === 'style' ? '风格卡的' : val(x[k])}</td><td>${k === 'refs' && y[k] === 'style' ? '风格卡的' : val(y[k])}</td></tr>`; }).join('');
    const pr = x.prompt != null || y.prompt != null ? (segs => `<tr class="${x.prompt !== y.prompt ? 'd-changed' : ''}"><th class="small">提示词</th><td><pre class="d-pre">${diffHtml(segs, 'a')}</pre></td><td><pre class="d-pre">${diffHtml(segs, 'b')}</pre></td></tr>`)(textDiff(x.prompt || '', y.prompt || '')) : '';
    return `<tr class="d-subhead"><th colspan="3">${name}</th></tr>${rows}${pr}`;
  }).join('');
  // 同一张原图：两版都转过的并排（各取最新一张）；平均分只算这几对，才比得公平
  const latest = (k, vid) => (r.runs || []).filter(x => x.source === k && x.version === vid).at(-1);
  const keys = Object.keys(r.sources || {});
  const pairs = keys.map(k => ({ k, a: latest(k, A.id), b: latest(k, B.id) })).filter(p => p.a && p.b);
  const onlyA = keys.filter(k => latest(k, A.id) && !latest(k, B.id));
  const avg = (list, key) => { const v = list.map(x => x[key]).filter(n => n != null); return v.length ? Math.round(v.reduce((s, n) => s + n, 0) / v.length * 10) / 10 : null; };
  const side = list => ({ avg: avg(list, 'score'), aiAvg: avg(list, 'aiScore') });
  const pa = side(pairs.map(p => p.a)), pb = side(pairs.map(p => p.b));
  const cell = x => { const z = runZoom(r, x); return `<figure class="d-pair"><img src="${thumbOf(z.src)}" ${LAZY} data-zoom="${z.src}" data-zoomrecipe="${esc(r.id)}" data-zoomrun="${esc(x.id)}" data-caption="${esc(z.caption)}" alt="">
    <figcaption>${esc(x.id)} · 我的 ${fmtNum(x.score)} · AI ${fmtNum(x.aiScore)}${x.failed ? ' · <span class="credit-bad">没转完</span>' : ''}</figcaption></figure>`; };
  return `<div class="panel"><h2>做法改了什么</h2><table class="d-table"><tr><th></th><th>${esc(A.id)}</th><th>${esc(B.id)}</th></tr>${stepRows}</table></div>
    <div class="panel"><div class="panel-head"><h2>同一张原图 <span class="muted small">${pairs.length} 张两版都转过</span></h2>
      ${onlyA.length ? `<button class="btn" data-batchonly title="把只在 ${esc(A.id)} 转过的 ${onlyA.length} 张原图用 ${esc(B.id)} 转一遍">用 ${esc(B.id)} 都转一遍（${onlyA.length} 张）</button>` : ''}</div>
      ${pairs.length ? `<table class="d-table d-score"><tr><th></th><th>${esc(A.id)}</th><th>${esc(B.id)}</th><th>变化</th></tr>
        <tr><th>我的平均分</th><td>${fmtNum(pa.avg)}</td><td>${fmtNum(pb.avg)}</td><td>${deltaHtml(pa.avg, pb.avg)}</td></tr>
        <tr><th>AI 平均分</th><td>${fmtNum(pa.aiAvg)}</td><td>${fmtNum(pb.aiAvg)}</td><td>${deltaHtml(pa.aiAvg, pb.aiAvg)}</td></tr></table>
        <p class="muted small d-note">平均分只算两版都转过的这几张原图（各取最新一张），别的原图不算，才比得公平。</p>
        <div class="d-pairs"><div class="d-pairhead"><span>原图</span><span>${esc(A.id)}</span><span>${esc(B.id)}</span></div>
        ${pairs.map(p => `<div class="d-pairrow"><figure class="d-pair"><img src="${thumbUrl(sourceRel(r, p.k))}" ${LAZY} data-zoom="${dataUrl(sourceRel(r, p.k))}" data-caption="原图 ${esc(p.k)}" alt=""><figcaption>${sourceFromHtml(r, p.k)}</figcaption></figure>${cell(p.a)}${cell(p.b)}</div>`).join('')}</div>`
        : `<p class="muted small">还没有两版都转过的原图。${onlyA.length ? `点右上角「用 ${esc(B.id)} 都转一遍」，转完回来对比。` : ''}</p>`}
    </div>`;
}
function bindConvertDiff(r, A, B) {
  const keys = Object.keys(r.sources || {}).filter(k => (r.runs || []).some(x => x.source === k && x.version === A.id) && !(r.runs || []).some(x => x.source === k && x.version === B.id));
  view.querySelector('[data-batchonly]')?.addEventListener('click', () => batchDialog(r, B.id, keys));
}

// ---------- 让 AI 打分（盲评）：每张看「原图 → 结果」一对；细则在 score-rules.js 的 ConvertRules ----------
// 一张出图要附 2～3 张图（原图、AI 的中间图、结果），一次最多 16 张图：一次最多打 5 张
const CONVERT_SCORE_MAX = 5;
const scoreFilesOf = (r, x) => { const mid = x.steps?.[0]?.type === 'ai' && x.steps[0].file !== x.file ? x.steps[0].file : null;
  return { src: sourceRel(r, x.source), mid: mid && `${r._dir}/${mid}`, out: x.failed ? null : `${r._dir}/${x.file}` }; };
const stepsText = steps => (steps || []).map((s, i) => `${CIRCLED[i] || i + 1} ${stepLabel(s)}${s.prompt ? `\n   提示词：${s.prompt}` : ''}${s.negative ? `\n   负向：${s.negative}` : ''}`).join('\n');
function convertScoreAsk(r, todo) {
  const vers = [...new Set(todo.map(x => x.version))];
  const lines = todo.map(x => { const f = scoreFilesOf(r, x);
    return `出图 ${x.id}（${x.version}）：原图 ${f.src}${f.mid ? ` → AI 中间图 ${f.mid}` : ''} → 结果 ${f.out}`; }).join('\n');
  const steps = vers.map(v => `${v}：\n${stepsText(byId(r.versions || [], v)?.steps)}`).join('\n');
  return `给转换配方「${recipeName(r)}」的 ${todo.length} 张结果打 AI 分（盲评）。转换配方是一套固定做法，每次把一张原图转成结果；评的是这套做法转得好不好。图都附在后面了，按下面的顺序对上：
${lines}

做法（按版本）：
${steps}
${r.style ? `\n要对照的风格：同一步里 Read styles/${r.style}/style.json（读卡片里的文字就行，不用打开参考图）；数据文件夹里没有就是内置风格，跳过。\n` : ''}
**不要打开 ${r._dir}/recipe.json**：里面有用户自己打的分和评价，这次是盲评，看了会受影响（ArtLoom 也不让读）。要对照的做法上面都写出来了。
${ConvertRules.rulesText((byId(r.versions || [], vers[0])?.steps) || [])}
打完用 Write 新建一个文件 ${r._dir}/ai-scores.json（只写这一个文件），内容是：
{"runs": [{"id": "${todo[0]?.id || 'r1'}", "aiScore": 7, "aiNotes": "好：……\\n不好：……"}]}
这几张每张一条。aiNotes 按「好：……」「不好：……」分两行写；「不好：」里先写原图丢了什么，再写转得不对的地方，说清是 AI 那一步还是转像素那一步的问题。这句说完后 ArtLoom 会把分数并进出图记录，用户自己打的分和评价不会动。
写完列一张表：图、原图保住没有、转得对不对、${(byId(r.versions || [], vers[0])?.steps || []).some(s => s.type === 'pixel') ? '像素规格、' : ''}分数、理由。`;
}
// recipe-draw.js 的 fillAiScore 遇到转换配方时调这里：话、图、确认框都换成转换配方的，不裁手脸
function fillConvertScore(b, r, todo) {
  todo = todo.filter(x => !x.failed).slice(0, CONVERT_SCORE_MAX);
  if (!todo.length) return;
  const imgs = [...new Set(todo.flatMap(x => Object.values(scoreFilesOf(r, x)).filter(Boolean)))];
  delete b.dataset.askcrops;
  Object.assign(b.dataset, {
    askconfirm: JSON.stringify({ title: todo.length === 1 ? `让 AI 给 ${todo[0].id} 打分？` : `让 AI 给这 ${todo.length} 张打分？`,
      text: `要打分的：${todo.map(x => x.id).join('、')}（每张连原图一起发，共 ${imgs.length} 张图）\n会开一段新对话，把图发给 AI 看。按以往，一次大约用 10～35 万 tokens，算在你的订阅用量里。` }),
    askshow: todo.length === 1 ? `让 AI 给 ${todo[0].version} · ${todo[0].id} 打分（转换）` : `让 AI 给 ${todo.length} 张转换结果打分`,
    askimages: JSON.stringify(imgs),
    askclaude: convertScoreAsk(r, todo),
  });
}
// 一组结果上的「让 AI 打分」：有 AI 还没打的就只打那几张，都打过了重打；一次最多 5 张
function convertScoreBtn(r, ver, rs) {
  const ok = rs.filter(x => !x.failed);
  if (!ok.length) return '';
  const todo = ok.some(x => x.aiScore == null) ? ok.filter(x => x.aiScore == null) : ok;
  const n = todo.length, part = n > CONVERT_SCORE_MAX ? `，这次先打 ${CONVERT_SCORE_MAX} 张` : '';
  return aiScoreBtn(r, ver, todo.slice(0, CONVERT_SCORE_MAX), '', ok.some(x => x.aiScore == null) ? `让 AI 打分（${n} 张${part}）` : `让 AI 重新打分${part ? `（先打 ${CONVERT_SCORE_MAX} 张）` : ''}`);
}

// ---- AI 改图那一步的 LoRA 强度（本机 ComfyUI）：做法里的 loras 是 { 模型文件 id: 强度 }，只写和出图方案不一样的；0 = 这次不挂 ----
const loraText = l => { const t = Object.entries(l || {}).map(([id, s]) => `${(LIB.modelFiles || []).find(f => f.id === id)?.short || id} ${s}`).join('、'); return !t ? '' : /lora/i.test(t) ? t : 'LoRA ' + t; };
function aiLoraFields(s, i) {
  if (s.model === 'jimeng') return '';
  const ls = (byId(LIB.models || [], s.model)?._parts?.loras || []).filter(l => l.from !== 'workflow');
  if (!ls.length) return '';
  return `<div class="small">LoRA 强度 <span class="muted" title="预填出图方案里的；改了只管这个转换配方（写进做法），方案不改。0 = 不挂。换了模型要保存后再改">（只管这个转换配方）</span>${ls.map(l => `
    <label class="inline-num">${esc(l.short || l.name)} <input type="number" name="lora${i}:${esc(l.id)}" min="-2" max="2" step="0.05" value="${esc(s.loras?.[l.id] ?? l.strength)}"></label>`).join('')}</div>`;
}
