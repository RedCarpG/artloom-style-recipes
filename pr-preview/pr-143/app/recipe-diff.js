// ArtLoom 前端 · 配方页的版本对比（#/recipe/<配方>/diff/<左>/<右>）
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

// ---------- 版本对比 ----------
// #/recipe/<配方>/diff/<左边的版本>/<右边的版本>：两版并排看画面要求、提示词、参考图、设置改了什么，分数是升是降
// 差异是自己算的：中文按字、英文按词，最长公共子序列（LCS），不用别的库

// 「上一版」：写了 basedOn 就是它，没写就是列表里的前一版
function prevVersionOf(r, vid) {
  const vs = r.versions || [], i = vs.findIndex(x => x.id === vid);
  if (i < 0) return null;
  const based = vs[i].basedOn && byId(vs, vs[i].basedOn);
  return based && based.id !== vid ? based.id : vs[i - 1]?.id || null;
}
const diffHash = (rid, a, b) => `#/recipe/${encodeURIComponent(rid)}/diff/${encodeURIComponent(a)}/${encodeURIComponent(b)}`;

// 切成小块：英文单词、数字连在一起算一块，空白连在一起算一块，别的（中文、标点）一个字一块
const diffTokens = s => String(s ?? '').match(/[A-Za-z0-9]+(?:['’._-][A-Za-z0-9]+)*|[ \t]+|\r?\n|[\s\S]/gu) || [];
// 两串块的差异 → [[0 一样 | -1 删 | 1 加, 块], …]；先去掉两头一样的，中间太长（两边乘起来超过 600 万）就整段算换掉
function diffSeq(a, b, same = (x, y) => x === y) {
  let p = 0, s = 0;
  while (p < a.length && p < b.length && same(a[p], b[p])) p++;
  while (s < a.length - p && s < b.length - p && same(a[a.length - 1 - s], b[b.length - 1 - s])) s++;
  const A = a.slice(p, a.length - s), B = b.slice(p, b.length - s), n = A.length, m = B.length;
  const ops = a.slice(0, p).map(x => [0, x]);
  if (n * m > 6e6) { A.forEach(x => ops.push([-1, x])); B.forEach(x => ops.push([1, x])); }
  else {
    const W = m + 1, dp = new Uint16Array((n + 1) * W); // dp[i][j]：A[i..] 和 B[j..] 的最长公共子序列长度
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      dp[i * W + j] = same(A[i], B[j]) ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (same(A[i], B[j])) { ops.push([0, A[i++]]); j++; }
      else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) ops.push([-1, A[i++]]);
      else ops.push([1, B[j++]]);
    }
    while (i < n) ops.push([-1, A[i++]]);
    while (j < m) ops.push([1, B[j++]]);
  }
  for (const x of a.slice(a.length - s)) ops.push([0, x]);
  return ops;
}
// 逐字差异 → 段：{ eq } 或 { del, ins }。两处改动中间只隔一两个字（常见的「的」「，」碰巧对上）就并成一处，读起来不碎
function textDiff(a, b) {
  const segs = [];
  for (const [t, x] of diffSeq(diffTokens(a), diffTokens(b))) {
    const last = segs.at(-1);
    if (t === 0) { if (last && 'eq' in last) last.eq += x; else segs.push({ eq: x }); }
    else { const c = last && !('eq' in last) ? last : (segs.push({ del: '', ins: '' }), segs.at(-1)); c[t < 0 ? 'del' : 'ins'] += x; }
  }
  for (let i = 1; i < segs.length - 1; i++) {
    const e = segs[i];
    if ('eq' in e && !/\n/.test(e.eq) && [...e.eq.trim()].length <= 2) {
      const p = segs[i - 1], n = segs[i + 1];
      segs.splice(i - 1, 3, { del: p.del + e.eq + n.del, ins: p.ins + e.eq + n.ins });
      i -= 1;
    }
  }
  return segs;
}
const diffCount = segs => segs.reduce((n, g) => ({ del: n.del + promptLen(g.del || ''), ins: n.ins + promptLen(g.ins || '') }), { del: 0, ins: 0 });
// side：'a' 只显示删掉的（左边旧的那版），'b' 只显示加上的，'both' 合在一起
const diffHtml = (segs, side) => segs.map(g => 'eq' in g ? esc(g.eq)
  : (side !== 'b' && g.del ? `<del class="d-del">${esc(g.del)}</del>` : '') + (side !== 'a' && g.ins ? `<ins class="d-ins">${esc(g.ins)}</ins>` : '')).join('');

// 一组出图的分：张数、平均分（只算提示词直接出的，和出图记录一样；给了版本就按模型 + LoRA 分组，算这一版主要那组）、最高分（修过的也算）
function diffStats(rs, v) {
  const st = runStats(rs, v);
  const max = k => rs.reduce((m, x) => x[k] != null && (m == null || x[k] > m) ? x[k] : m, null);
  return { ...st, n: rs.length, max: max('score'), aiMax: max('aiScore') };
}
const fmtNum = n => n == null ? '—' : String(n);
function deltaHtml(a, b) {
  if (a == null || b == null) return '<span class="muted">—</span>';
  const d = Math.round((b - a) * 10) / 10;
  return d > 0 ? `<span class="d-up">▲ ${d}</span>` : d < 0 ? `<span class="d-down">▼ ${-d}</span>` : '<span class="muted">持平</span>';
}

// 分支、模型那几行的变化：两边都有我的平均分才比我的；不然两边都有 AI 平均分就比 AI 的（标「AI」）；凑不齐就不比。
// 不能一边用我的分、一边用 AI 的分，两种分标准不一样
function subDelta(x, y) {
  if (x.avg != null && y.avg != null) return deltaHtml(x.avg, y.avg);
  if (x.aiAvg != null && y.aiAvg != null) return `${deltaHtml(x.aiAvg, y.aiAvg)} <span class="muted small">AI</span>`;
  return deltaHtml(null, null);
}
function diffScorePanel(r, A, B) {
  const runsOf = v => (r.runs || []).filter(x => x.version === v.id);
  const ra = runsOf(A), rb = runsOf(B), sa = diffStats(ra, A), sb = diffStats(rb, B);
  const row = (label, a, b, d = '', title = '') => `<tr><th${title ? ` title="${esc(title)}"` : ''}>${label}</th><td>${a}</td><td>${b}</td><td>${d}</td></tr>`;
  const cnt = s => `${s.n} 张${s.fixed ? `<span class="muted small">（${s.fixed} 张是修过的）</span>` : ''}${offNote(s.runs) ? `<span class="muted small">（${offNote(s.runs)}）</span>` : ''}${s.primary ? `<div class="muted small" title="换了模型、LoRA 或强度的分开算，见下面「按模型」">平均分只算 <span class="how-name">${esc(s.primary.label)}</span></div>` : ''}`;
  const avg = (s, k, todo) => s[k] == null ? '<span class="muted">未评分</span>' : `${s[k]}${(s.primary || s)[todo] ? `<span class="muted small">（${(s.primary || s)[todo]} 张待评）</span>` : ''}`;
  // 按分支、按模型细分：两版里出现过的都列，一边没有就写 0 张
  // 按模型细分用的组：模型 + LoRA 和强度（和出图记录、版本标题上的一样，model-ref.js 的 howGroups）
  const hg = howGroups([...ra, ...rb], x => x.version === A.id ? A : B, LIB.models || []);
  const hgOf = new Map(hg.flatMap(g => g.runs.map(x => [x, g.key]))), hgName = new Map(hg.map(g => [g.key, howGroupLabel(g.how)]));
  const sub = (title, keyOf, nameOf) => {
    const keys = [...new Set([...ra, ...rb].map(keyOf))];
    if (keys.length < 2) return '';
    const line = s => !s.n ? '<span class="muted">0 张</span>' : `${s.n} 张 · 我的平均分 ${fmtNum(s.avg)} · AI 平均分 ${fmtNum(s.aiAvg)}`;
    return `<tr class="d-subhead"><th colspan="4">${title}</th></tr>` + keys.map(k => {
      const x = diffStats(ra.filter(y => keyOf(y) === k)), y = diffStats(rb.filter(z => keyOf(z) === k));
      return `<tr class="d-sub"><th>${esc(nameOf(k))}</th><td>${line(x)}</td><td>${line(y)}</td><td>${subDelta(x, y)}</td></tr>`;
    }).join('');
  };
  // 每版分最高的两张（我的评分优先，没评用 AI 的），点开是平常的放大看图，能写评价、评分
  const tops = rs => rs.filter(x => runScore(x) != null).sort((x, y) => runScore(y) - runScore(x)).slice(0, 2);
  const thumbs = (v, rs) => { const t = tops(rs); return t.length ? `<div class="d-tops">${t.map(x => { const z = runZoom(r, x); return `<figure>
      <img src="${thumbOf(z.src)}" ${LAZY} data-zoom="${z.src}" data-zoomrecipe="${esc(r.id)}" data-zoomrun="${esc(x.id)}" data-caption="${esc(z.caption)}" alt="">
      <figcaption>${esc(x.id)}${x.variant ? ' · ' + esc(x.variant) : ''} · 我的评分：${myScoreText(x)} · AI 评分 ${fmtNum(x.aiScore)}</figcaption></figure>`; }).join('')}</div>`
    : `<p class="muted small">${esc(v.id)} 暂无评过分的出图。</p>`; };
  return `<div class="panel"><h2>评分</h2>
    <div class="d-cols"><div><div class="d-colhead">${esc(A.id)} 分最高的</div>${thumbs(A, ra)}</div><div><div class="d-colhead">${esc(B.id)} 分最高的</div>${thumbs(B, rb)}</div></div>
    <table class="d-table d-score"><tr><th></th><th>${esc(A.id)}</th><th>${esc(B.id)}</th><th>变化</th></tr>
      ${row('出图', cnt(sa), cnt(sb))}
      ${row('我的平均分', avg(sa, 'avg', 'unscored'), avg(sb, 'avg', 'unscored'), deltaHtml(sa.avg, sb.avg), '只算照这一版提示词和设置直接出的图：修手、修脸的，出图时临时改过参数的不算；换了模型、LoRA 或强度的分开算')}
      ${row('AI 平均分', avg(sa, 'aiAvg', 'aiUnscored'), avg(sb, 'aiAvg', 'aiUnscored'), deltaHtml(sa.aiAvg, sb.aiAvg), '只算照这一版提示词和设置直接出的图：修手、修脸的，出图时临时改过参数的不算；换了模型、LoRA 或强度的分开算')}
      ${row('我的最高分', fmtNum(sa.max), fmtNum(sb.max), deltaHtml(sa.max, sb.max))}
      ${row('AI 最高分', fmtNum(sa.aiMax), fmtNum(sb.aiMax), deltaHtml(sa.aiMax, sb.aiMax))}
      ${sub('按分支', x => x.variant || '', k => k || '主提示词')}
      ${sub('按模型', x => hgOf.get(x), k => hgName.get(k) || '未识别模型')}
    </table>
    <p class="muted small d-note">平均分只算提示词直接出的图，修手、修脸的不算；最高分都算。分支、模型那几行的变化：两版都有我的平均分就比我的；不然两版都有 AI 平均分就比 AI 的（标「AI」）；都凑不齐写「—」。我的分和 AI 的分不放在一起比。</p>
  </div>`;
}

// 画面要求：一栏一行，改了的那栏高亮；一句话的栏逐字比，几条的栏逐条比（对得上位置的两条再逐字比）
function listDiff(a, b) {
  const ops = diffSeq(a, b), left = [], right = [];
  for (let i = 0; i < ops.length;) {
    if (ops[i][0] === 0) { left.push(esc(ops[i][1])); right.push(esc(ops[i][1])); i++; continue; }
    const del = [], ins = [];
    while (i < ops.length && ops[i][0] !== 0) (ops[i][0] < 0 ? del : ins).push(ops[i++][1]);
    for (let k = 0; k < Math.max(del.length, ins.length); k++) {
      if (k < del.length && k < ins.length) { const g = textDiff(del[k], ins[k]); left.push(`<span class="d-chg">${diffHtml(g, 'a')}</span>`); right.push(`<span class="d-chg">${diffHtml(g, 'b')}</span>`); }
      else if (k < del.length) left.push(`<del class="d-del">${esc(del[k])}</del>`);
      else right.push(`<ins class="d-ins">${esc(ins[k])}</ins>`);
    }
  }
  return [left, right];
}
function diffIntentPanel(A, B) {
  const ia = A.intent && Object.keys(A.intent).length ? A.intent : null, ib = B.intent && Object.keys(B.intent).length ? B.intent : null;
  const head = '<h2>画面要求 <span class="muted small" style="font-weight:400">改了的栏有底色</span></h2>';
  if (!ia && !ib) return `<div class="panel">${head}<p class="muted small" style="margin:0">两版都未填写画面要求。</p></div>`;
  const all = [...new Set([...Object.keys(ia || {}), ...Object.keys(ib || {})])];
  const keys = [...INTENT_KEYS.filter(k => all.includes(k)), ...all.filter(k => !INTENT_KEYS.includes(k))];
  const asList = x => x == null ? [] : Array.isArray(x) ? x.map(String) : [String(x)];
  const ul = items => items.length ? `<ul class="list">${items.map(t => `<li>${t}</li>`).join('')}</ul>` : '';
  const rows = keys.map(k => {
    const x = ia?.[k], y = ib?.[k];
    const same = JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
    let l, rr;
    if (!ia) { l = ''; rr = ul(asList(y).map(esc)); }
    else if (!ib) { l = ul(asList(x).map(esc)); rr = ''; }
    else if (same) { l = rr = Array.isArray(x) ? ul(x.map(esc)) : esc(x ?? ''); }
    else if (!Array.isArray(x) && !Array.isArray(y)) { const g = textDiff(x ?? '', y ?? ''); l = x == null ? '<span class="muted">未填写</span>' : diffHtml(g, 'a'); rr = y == null ? '<span class="muted">删了</span>' : diffHtml(g, 'b'); }
    else { const [p, q] = listDiff(asList(x), asList(y)); l = x == null ? '<span class="muted">未填写</span>' : ul(p); rr = y == null ? '<span class="muted">删了</span>' : ul(q); }
    const mark = !same && ia && ib; // 一边整个没写画面要求时不标「改了」，免得满屏都是
    return `<tr class="${mark ? 'd-changed' : same ? 'd-same' : ''}"><th>${esc(k)}${mark ? ' <span class="d-mark">改了</span>' : ''}</th><td>${l}</td><td>${rr}</td></tr>`;
  }).join('');
  const none = v => `<span class="muted small">${esc(v.id)} 未填写画面要求</span>`;
  return `<div class="panel">${head}<table class="d-table d-intent"><tr><th></th><th>${esc(A.id)}</th><th>${esc(B.id)}</th></tr>
    ${!ia || !ib ? `<tr><th></th><td>${ia ? '' : none(A)}</td><td>${ib ? '' : none(B)}</td></tr>` : ''}${rows}</table></div>`;
}

// 参考图：按图1、图2…一格一格比，换了图、改了用途、多了、少了都标出来
function diffUploadsPanel(A, B) {
  const ua = A.uploads || [], ub = B.uploads || [];
  const slots = [...new Set([...ua, ...ub].map(u => u.slot))];
  const fig = u => u ? `<figure><span class="d-thumb"><img src="${thumbUrl(u.file)}" ${LAZY} data-zoom="${dataUrl(u.file)}" data-caption="${esc(u.slot + ' · ' + u.file)}" alt=""></span><figcaption title="${esc(u.file)}">${esc(u.use || '')}</figcaption></figure>` : '<div class="d-empty muted small">没有</div>';
  let changed = 0;
  const rows = slots.map(slot => {
    const x = ua.find(u => u.slot === slot), y = ub.find(u => u.slot === slot);
    const tag = !x ? ['ins', '加了'] : !y ? ['del', '删了'] : x.file !== y.file ? ['chg', '换了'] : (x.use || '') !== (y.use || '') ? ['chg', '用途改了'] : null;
    if (tag) changed++;
    return `<div class="d-up-row ${tag ? 'd-changed' : 'd-same'}"><div class="d-slot"><b>${esc(slot)}</b>${tag ? `<span class="d-mark ${tag[0]}">${tag[1]}</span>` : '<span class="muted small">无变化</span>'}</div>${fig(x)}${fig(y)}</div>`;
  }).join('');
  return `<div class="panel"><h2>参考图 <span class="muted small" style="font-weight:400">${changed ? `${changed} 张有变化` : '无变化'}</span></h2>
    <div class="d-up-row d-up-head"><div></div><div class="d-colhead">${esc(A.id)}</div><div class="d-colhead">${esc(B.id)}</div></div>${rows || '<p class="muted small">两版都没有参考图。</p>'}</div>`;
}

// 设置：一项一行，改了、加了、删了的高亮
function settingsDiffHtml(sa, sb, A, B) {
  sa = sa || {}; sb = sb || {};
  const keys = [...new Set([...Object.keys(sa), ...Object.keys(sb)])];
  if (!keys.length) return '';
  const rows = keys.map(k => {
    const x = sa[k], y = sb[k], same = String(x ?? '') === String(y ?? '') && (k in sa) === (k in sb);
    const g = same ? null : textDiff(x ?? '', y ?? '');
    return `<tr class="${same ? 'd-same' : 'd-changed'}"><th>${esc(k)}</th><td>${!(k in sa) ? '<span class="muted">没有</span>' : g ? diffHtml(g, 'a') : esc(x)}</td><td>${!(k in sb) ? '<span class="muted">没有</span>' : g ? diffHtml(g, 'b') : esc(y)}</td></tr>`;
  }).join('');
  return `<div class="d-block"><div class="d-label">设置</div><table class="d-table d-settings"><tr><th></th><th>${esc(A.id)}</th><th>${esc(B.id)}</th></tr>${rows}</table></div>`;
}
// 一段提示词的差异：左右两栏（左边标删掉的，右边标加上的），或者合在一栏看
function promptDiffHtml(label, a, b, A, B, mode) {
  if (!a && !b) return '';
  const g = textDiff(a || '', b || ''), c = diffCount(g), same = (a || '') === (b || '');
  const stat = same ? '<span class="muted small">完全相同</span>'
    : `<span class="muted small">${promptLen(a)} 字 → ${promptLen(b)} 字 · </span><span class="d-ins small">+${c.ins}</span> <span class="d-del-n small">−${c.del}</span>`;
  const body = mode === 'merge' ? `<pre class="d-pre">${diffHtml(g, 'both')}</pre>`
    : `<div class="d-cols"><div><div class="d-colhead">${esc(A.id)}</div><pre class="d-pre">${diffHtml(g, 'a')}</pre></div><div><div class="d-colhead">${esc(B.id)}</div><pre class="d-pre">${diffHtml(g, 'b')}</pre></div></div>`;
  return `<div class="d-block"><div class="d-label">${esc(label)} ${stat}</div>${body}</div>`;
}
const onlyHtml = (label, text, who) => `<div class="d-block"><div class="d-label">${esc(label)} <span class="d-mark">只有 ${esc(who)} 有</span></div><pre class="d-pre">${esc(text)}</pre></div>`;

// 提示词按目标模型分标签：两版都有的模型才逐字比；只有一边有的写明，内容照原样列出来
function diffPromptPanel(r, A, B) {
  const ra = versionRenders(A), rb = versionRenders(B);
  const key = x => normName(x.model);
  const models = [...rb, ...ra].reduce((list, x) => list.some(y => key(y) === key(x)) ? list : [...list, x], []);
  const pick = (list, m) => list.find(x => key(x) === key(m));
  const uk = `${r.id}/${A.id}/${B.id}`;
  const cur = models.find(m => key(m) === ui.diffModel?.[uk]) || models.find(m => pick(ra, m) && pick(rb, m)) || models[0];
  const mode = ui.diffMode === 'merge' ? 'merge' : 'side';
  const tabs = models.map(m => {
    const x = pick(ra, m), y = pick(rb, m), only = !x ? B.id : !y ? A.id : '';
    const main = [x, y].some(z => z?.main);
    return `<button class="chip ${m === cur ? 'on' : ''}" data-diffmodel="${esc(key(m))}">${esc(m.model || '主提示词')}${main ? '<span class="n">主</span>' : ''}${only ? `<span class="muted small">只有 ${esc(only)}</span>` : ''}</button>`;
  }).join('');
  const x = cur && pick(ra, cur), y = cur && pick(rb, cur);
  let body = '';
  if (x && y) {
    // 替换段（分支）只在主提示词上有：按分支名对上再比
    const exA = x.extras || [], exB = y.extras || [];
    const exId = e => String(e.label || '').split(/[：:（(]/)[0].trim() || e.label;
    const exIds = [...new Set([...exA, ...exB].map(exId))];
    const extras = exIds.map(id => {
      const ea = exA.find(e => exId(e) === id), eb = exB.find(e => exId(e) === id);
      if (ea && eb) return promptDiffHtml(id, ea.text, eb.text, A, B, mode);
      const e = ea || eb;
      return `<details class="d-only"><summary>${esc(id)} <span class="d-mark">只有 ${esc(ea ? A.id : B.id)} 有</span></summary><p class="muted small">${esc(e.label)}</p><pre class="d-pre">${esc(e.text)}</pre></details>`;
    }).join('');
    body = settingsDiffHtml(x.settings, y.settings, A, B)
      + (promptDiffHtml(x.negative || y.negative ? '正向提示词' : '提示词', x.prompt, y.prompt, A, B, mode) || '<p class="muted small">两版都未填写提示词。</p>')
      + promptDiffHtml('负向提示词', x.negative, y.negative, A, B, mode)
      + (extras ? `<div class="d-label" style="margin-top:14px">替换段、补充段</div>${extras}` : '');
  } else if (cur) {
    const z = x || y, who = x ? A.id : B.id, other = x ? B.id : A.id;
    body = `<p class="muted small">${esc(other)} 没有给「${esc(cur.model || '主提示词')}」写提示词，无法逐字对比；下面是 ${esc(who)} 的原文。</p>
      ${z.note ? `<p class="muted small">${esc(z.note)}</p>` : ''}
      <div class="kv">${Object.entries(z.settings || {}).map(([k, val]) => `<span><b>${esc(k)}</b>${esc(val)}</span>`).join('')}</div>
      ${onlyHtml('提示词', z.prompt || '', who)}${z.negative ? onlyHtml('负向提示词', z.negative, who) : ''}`;
  }
  return `<div class="panel" id="diff-prompts"><h2>提示词和设置
      <span class="h2-acts"><span class="seg">${[['side', '左右分开'], ['merge', '合在一起']].map(([k, t]) => `<button class="chip ${mode === k ? 'on' : ''}" data-diffmode="${k}">${t}</button>`).join('')}</span></span></h2>
    <div class="render-tabs"><span class="flabel">提示词写给</span>${tabs}</div>
    <p class="muted small">绿底是 ${esc(B.id)} 加的，红底删除线是 ${esc(A.id)} 有、${esc(B.id)} 删除的。中文按字比，英文按词比。</p>
    ${body}</div>`;
}

function pageVersionDiff(id, aId, bId) {
  setNav('recipes');
  const r = byId(LIB.recipes, id);
  if (!r) return view.innerHTML = emptyHtml('layers', '找不到这个配方', '可能已删除或改名。', '<a class="btn primary" href="#/recipes">查看所有配方</a>');
  if (r._error) return view.innerHTML = `<p>${esc(r._error)}</p>`;
  const vs = r.versions || [];
  const back = backLink(`#/recipe/${encodeURIComponent(r.id)}`, recipeName(r));
  if (vs.length < 2) return view.innerHTML = `${back}<p class="muted">这个配方只有一版，没有可以对比的。</p>`;
  // 没写或写错的版本：右边用当前看的版本（没有就最新的），左边用它的上一版
  const B = byId(vs, bId) || byId(vs, ui.version[r.id]) || vs.at(-1);
  const A = byId(vs, aId) || byId(vs, prevVersionOf(r, B.id)) || vs.find(x => x.id !== B.id);
  const opts = cur => vs.map(x => `<option value="${esc(x.id)}" ${x.id === cur ? 'selected' : ''}>${esc(x.id)}${x.date ? ' · ' + esc(x.date) : ''}</option>`).join('');
  const sumOf = v => `<div><b>${esc(v.id)}</b> <span class="muted small">${esc(v.date || '')}${v.basedOn ? ` · 在 ${esc(v.basedOn)} 基础上改` : ''}</span><p class="small">${esc(v.summary || '')}</p></div>`;
  const changes = B.changes?.length && B.basedOn === A.id ? `<details class="d-changes"><summary>${esc(B.id)} 自己写的「本版改动」（${B.changes.length} 处）</summary>
      <table style="margin-top:8px"><tr><th>上一版的问题</th><th>这一版的改法</th></tr>${B.changes.map(ch => `<tr><td>${esc(ch.problem)}</td><td>${esc(ch.fix)}</td></tr>`).join('')}</table></details>` : '';
  view.innerHTML = `${back}
    <div class="head"><div><h1>版本对比</h1><div class="muted small">${esc(recipeName(r))}</div></div></div>
    <div class="d-bar"><label>左边 <select data-diffa>${opts(A.id)}</select></label>
      <button class="btn" data-diffswap title="左右换一下">⇄</button>
      <label>右边 <select data-diffb>${opts(B.id)}</select></label>
      ${A.id === B.id ? '<span class="muted small">两边是同一版</span>' : ''}
      <a class="btn-link small" href="#/recipe/${encodeURIComponent(r.id)}">回到配方</a></div>
    <div class="panel d-sums"><div class="d-cols">${sumOf(A)}${sumOf(B)}</div>${changes}</div>
    ${isConvert(r) ? convertDiffHtml(r, A, B) : `${diffScorePanel(r, A, B)}
    ${diffIntentPanel(A, B)}
    ${diffPromptPanel(r, A, B)}
    ${diffUploadsPanel(A, B)}`}`;

  const go = (a, b) => { history.replaceState(null, '', diffHash(r.id, a, b)); render(); };
  view.querySelector('[data-diffa]').onchange = e => go(e.target.value, B.id);
  view.querySelector('[data-diffb]').onchange = e => go(A.id, e.target.value);
  view.querySelector('[data-diffswap]').onclick = () => go(B.id, A.id);
  if (isConvert(r)) return bindConvertDiff(r, A, B); // 转换配方：做法、同一张原图（convert.js）
  // 换模型标签、换看法只重画提示词那块，页面不跳
  const repaint = () => { const p = document.getElementById('diff-prompts'); p.outerHTML = diffPromptPanel(r, A, B); bindPrompts(); };
  const bindPrompts = () => {
    view.querySelectorAll('[data-diffmodel]').forEach(b => b.onclick = () => { (ui.diffModel ||= {})[`${r.id}/${A.id}/${B.id}`] = b.dataset.diffmodel; repaint(); });
    view.querySelectorAll('[data-diffmode]').forEach(b => b.onclick = () => { ui.diffMode = b.dataset.diffmode; repaint(); });
  };
  bindPrompts();
}
