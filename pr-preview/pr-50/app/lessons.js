// 配方里「验证过的经验」的依据：分数不写死在文字里，按 evidence 现场算。
// lesson = { text, scope, verifiedOn, evidence? }
// evidence = {
//   compare: [甲, 乙],   // 比的是哪两边；每边写 'v7'、'别的配方id:v7'，或 { version: 'v8', model: 'Seedream 5.0 flash', variant: '动作B', recipe: '…' }
//   runs: ['r71', 'r88'] // 能说明问题的几张出图（别的配方的写 '配方id:r71'）
// }
// 普通 <script>，在 app.js 前面加载；后台（拆配方）和测试用 node:vm 跑同一个文件。
var Lessons = (() => {
  const MIN_SCORED = 4; // 一边我评过的图少于这么多张，提醒样本少（同一条提示词出 8 张，分数能从 6 到 10）
  const norm = t => String(t || '').toLowerCase().replace(/\s+/g, '');
  const byId = (list, id) => (list || []).find(x => x.id === id);
  const round1 = n => Math.round(n * 10) / 10;

  // 一边写成什么样都统一成 { recipe, version, model, variant }
  function parseSide(side, recipe, recipes) {
    let o = typeof side === 'string' ? { version: side } : { ...(side || {}) };
    if (typeof o.version === 'string' && o.version.includes(':') && !o.recipe) { const i = o.version.lastIndexOf(':'); o.recipe = o.version.slice(0, i); o.version = o.version.slice(i + 1); }
    const r = o.recipe ? byId(recipes, o.recipe) : recipe;
    const v = r && byId(r.versions, o.version);
    const label = [o.recipe && r !== recipe ? `${o.recipe}:${o.version}` : o.version, o.variant, o.model].filter(Boolean).join(' · ');
    return { recipe: r, versionObj: v, version: o.version, model: o.model || '', variant: o.variant, label, missing: !v };
  }
  // 这一边的出图：提示词直接出的（修手、修脸的不算），按模型、分支筛。
  // 给了 profiles（模型档案，页面传 LIB.models）就和出图记录的平均分一个算法（model-ref.js 的 howGroups，按模型 + LoRA 分组）：
  //   没写 model：这一版主要那组（这一版设置的模型和 LoRA；还没出图就是图最多的那组）；写了 model：这个模型照方案（方案挂的 LoRA 和强度）出的
  // 没给 profiles（后台拆配方、老调用）照旧按模型名字比
  function sideRuns(s, profiles) {
    if (s.missing) return [];
    const base = (s.recipe.runs || []).filter(x => x.version === s.version && !x.from && !x.op && !x._off?.length
      && (s.variant == null || (x.variant || '') === (s.variant === '主提示词' ? '' : s.variant)));
    if (profiles && typeof howGroups === 'function') {
      const id = s.model && resolveModelRef(s.model, profiles);
      if (!s.model) return howGroups(base, s.versionObj, profiles)[0]?.runs || [];
      if (id) { const k = howKey(modelHowOf(id, profiles)); return base.filter(x => howKey(runGroupHow(x, s.versionObj, profiles)) === k); }
    }
    return base.filter(x => !s.model || norm(x.model || s.versionObj.settings?.['模型']) === norm(s.model));
  }
  function stats(runs) {
    const avg = f => { const v = runs.map(f).filter(n => typeof n === 'number'); return v.length ? { n: v.length, avg: round1(v.reduce((a, b) => a + b, 0) / v.length) } : { n: 0, avg: null }; };
    // 我的分：打了星看星，没打看挑的（和 core.js 的 myScore 一样折算）
    const mine = avg(x => x.score ?? { best: 8, ok: 6, drop: 3 }[x.pick]), ai = avg(x => x.aiScore);
    return { n: runs.length, mineN: mine.n, mineAvg: mine.avg, aiN: ai.n, aiAvg: ai.avg };
  }
  // 文字里写死了分数（「AI 平均 3.6 → 3.75」「4.25 分」）：分数会变（评分规则改过、又评了新图），提醒以现算的为准
  const hasHardScore = t => /(平均|均分|打的分|评分|分数)[^，。；]{0,10}\d|\d+(\.\d+)?\s*分(?!支|钟|辨|别)|\d\s*→\s*\d/.test(String(t || ''));

  // 返回 { sides: [{ label, stats, missing }], delta: { mine, ai }, runs: [{ recipe, run, missing }], warns: [] }；profiles 见 sideRuns
  function evidenceOf(lesson, recipe, recipes, profiles) {
    const ev = lesson && typeof lesson === 'object' ? lesson.evidence : null;
    const warns = [];
    if (hasHardScore(lesson?.text ?? lesson)) warns.push('文字里写死了分数，以下面现算的为准');
    if (!ev || (!ev.compare?.length && !ev.runs?.length)) { warns.unshift('没写依据'); return { sides: [], runs: [], delta: null, warns }; }
    const sides = (ev.compare || []).slice(0, 2).map(s => {
      const p = parseSide(s, recipe, recipes);
      if (p.missing) warns.push(`找不到 ${p.label}`);
      return { label: p.label, missing: p.missing, stats: stats(sideRuns(p, profiles)) };
    });
    const live = sides.filter(s => !s.missing);
    if (live.some(s => s.stats.mineN < MIN_SCORED)) warns.push(`样本少：有一边我评过的不到 ${MIN_SCORED} 张，结论还不稳`);
    const d = (a, b) => a == null || b == null ? null : round1(b - a);
    const delta = sides.length === 2 && live.length === 2 ? { mine: d(sides[0].stats.mineAvg, sides[1].stats.mineAvg), ai: d(sides[0].stats.aiAvg, sides[1].stats.aiAvg) } : null;
    const runs = (ev.runs || []).map(id => {
      const s = String(id), i = s.lastIndexOf(':');
      const r = i > 0 ? byId(recipes, s.slice(0, i)) : recipe, run = r && byId(r.runs, i > 0 ? s.slice(i + 1) : s);
      if (!run) warns.push(`找不到出图 ${s}`);
      return { recipe: r, run, id: s, missing: !run };
    });
    return { sides, runs, delta, warns };
  }

  // 拆配方时经验两边各留一份：依据里指向「另一边」版本、出图的，前面加上那个配方的 id
  function requalify(lessons, localRecipe, otherId) {
    const here = new Set((localRecipe.versions || []).map(v => v.id)), runsHere = new Set((localRecipe.runs || []).map(x => x.id));
    const fix = side => {
      if (typeof side === 'string') return side.includes(':') || here.has(side) ? side : `${otherId}:${side}`;
      if (!side || side.recipe || here.has(side.version)) return side;
      return { ...side, recipe: otherId };
    };
    return (lessons || []).map(l => {
      if (!l || typeof l !== 'object' || !l.evidence) return l;
      const ev = { ...l.evidence };
      if (ev.compare) ev.compare = ev.compare.map(fix);
      if (ev.runs) ev.runs = ev.runs.map(id => String(id).includes(':') || runsHere.has(String(id)) ? id : `${otherId}:${id}`);
      return { ...l, evidence: ev };
    });
  }

  return { MIN_SCORED, evidenceOf, requalify, hasHardScore, parseSide };
})();
