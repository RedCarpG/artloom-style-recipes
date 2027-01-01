// 转换配方：新建、跑、存版本、批量重转（从 server.mjs 拆出来的）。
import { jobEnded } from './job-announce.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normPixel, findLookPy, LOOK_MISSING, CUT_BG_TOL } from './pixel.mjs';
import { normSteps, aiStepOf, aiOverride, effectiveAi, aiRefs, reusableRun, listTemplates, stepsFromTemplate, nextVersionId, today, readConvert as readConvertAt, addSourceTo, runLocalSteps, saveConvertRun, apiAiModel, onlineAiModel } from './convert.mjs';
import { DATA, inside, readJson, readSettings, writeJsonAtomic } from './paths.mjs';
import { cardReadPath, listKind, resolveData, safeName } from './cards.mjs';
import { slugOf } from './charfiles.mjs';
import { body } from './http.mjs';
import { recipePath } from './recipes.mjs';
import { drawJobs, startDrawJob } from './draw-jobs.mjs';
import { credits } from './jimeng.mjs';
import { PATCH_DIR, PYTHON } from './ops.mjs';

// ---- 转换配方：一串固定步骤，每次放进一张原图出一张结果（app/convert.mjs）----
// 转像素（app/pixel.py 调可选的 img-inspect skill 的 look.py，见 app/pixel.mjs）以前挂在每张出图上（记成原图的后续 op: 'pixel'），
// 现在是转换配方的一步；旧记录照常显示。AI 改图那一步在后台跑 tools/draw.mjs --convert（和配方页出图一样有进度、即梦先报价）
export const lookPy = () => findLookPy({ settings: readSettings() });
export const localOpts = () => ({ lookPy: lookPy(), missing: LOOK_MISSING, cutTol: CUT_BG_TOL, python: PYTHON });
const readConvert = id => readConvertAt(DATA, id);
export function createConvert(b) {
  const name = String(b.name || '').trim();
  if (!name) throw new Error('名字不能是空的');
  const tpl = listTemplates().find(t => t.id === b.template);
  if (!tpl) throw new Error('没有这个模板：' + (b.template ?? ''));
  let spec = null;
  if (b.style) {
    let st;
    try { st = readJson(cardReadPath('styles', String(b.style))); } catch { throw new Error('找不到这张风格卡：' + b.style); }
    spec = normPixel(st.pixel);
  }
  if (listKind('recipes', 'recipe.json').some(r => r.kind === 'convert' && r.name === name)) throw new Error(`已经有叫「${name}」的转换配方了`);
  // 文件夹名：写了英文名用英文名，没写用名字本身（空格、「·」、括号这些换成 -）
  const base = 'convert__' + (slugOf(b.slug) || safeName(name).replace(/[\s·・,，、。:：;；()（）【】\[\]]+/g, '-').replace(/^-+|-+$/g, '') || 'convert');
  let id = base;
  for (let k = 2; fs.existsSync(path.join(DATA, 'recipes', id)); k++) id = `${base}-${k}`;
  const dir = path.join(DATA, 'recipes', id);
  fs.mkdirSync(path.join(dir, 'inputs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'outputs', 'v1'), { recursive: true });
  const r = { id, kind: 'convert', name, ...(b.style ? { style: String(b.style) } : {}), status: '试验中', sources: {},
    versions: [{ id: 'v1', date: today(), summary: tpl.summary || '', steps: stepsFromTemplate(tpl, spec) }], runs: [], lessons: [] };
  writeJsonAtomic(path.join(dir, 'recipe.json'), r);
  return r;
}
// 原图从哪来：配方的出图记 { recipe, run }，别的（参考图……）记 { path }
function sourceFrom(rel) {
  const m = /^recipes\/([^/]+)\/(.+)$/.exec(rel);
  if (m) {
    try { const x = readJson(recipePath(m[1])).runs?.find(z => z.file === m[2]); if (x) return { recipe: m[1], run: x.id }; } catch { /* 读不出来就只记路径 */ }
  }
  return { path: rel };
}
// 登记原图：{ dataBase64, filename } 或 { path: 数据文件夹里的相对路径 }
export function addSource(id, b) {
  const { p, r, dir } = readConvert(id);
  let buf, name, from = null;
  if (b.path) {
    const rel = String(b.path);
    const abs = resolveData(rel);
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error('找不到这张图：' + rel);
    buf = fs.readFileSync(abs); name = path.basename(abs); from = sourceFrom(rel);
  } else if (b.dataBase64) {
    buf = Buffer.from(String(b.dataBase64), 'base64'); name = path.basename(String(b.filename || 'image.png'));
  } else throw new Error('没有图');
  const res = addSourceTo(dir, r, buf, name, from);
  if (!res.existed) writeJsonAtomic(p, r);
  return res;
}
// 转一次：{ source, version?, refs?（这次另选的参考图，数据文件夹里的路径）, reuse?（沿用上一版的 AI 结果）, quote?（在线模型只报价）,
//   override?（页面出图条这一次改的模型、LoRA、参数，convert.mjs 的 aiOverride：{ model, resolution?, loras?, denoise?, negative?, seed? }，做法不改） }
// 或接着出报过价的单：{ resume, maxCredits }（即梦）、{ resume, approve: true }（在线接口）。
// 只有本机步骤：几秒，直接回新的出图记录；有 AI 步骤：回 { job }，页面用 GET /api/draw/jobs/:id 看进度，出好了 result.run 是新记录
export async function convertRun(id, b) {
  const { r, dir } = readConvert(id);
  if (/^api-/.test(b.resume || '')) {
    if (b.approve !== true) throw new Error('先看报价，同意了再出');
    return startDrawJob(['--resume', String(b.resume), '--approve']);
  }
  if (b.resume) {
    const n = parseInt(b.maxCredits, 10);
    if (!(n >= 0)) throw new Error('要写同意花的积分上限');
    return startDrawJob(['--resume', String(b.resume), '--max-credits', String(n)]); // draw.mjs 记得这一单是哪个转换配方、哪张原图
  }
  const v = b.version ? r.versions.find(x => x.id === b.version) : r.versions.at(-1);
  if (!v) throw new Error('没有这个版本：' + (b.version ?? ''));
  const key = String(b.source || ''), src = r.sources[key];
  if (!src) throw new Error('没有这张原图');
  const srcFile = inside(dir, src.file || '');
  if (!srcFile || !fs.existsSync(srcFile)) throw new Error('原图的文件找不到了');
  const steps = normSteps(v.steps), ai = aiStepOf(steps);
  const refs = Array.isArray(b.refs) && b.refs.length ? b.refs.map(String) : null;
  if (ai) {
    if (refs) aiRefs(DATA, r, ai, refs); // 路径不对先在这里报，不等后台
    const ov = aiOverride(ai, b.override); // 写错了（强度超了范围这类）先在这里报
    if (ov && b.reuse) throw new Error('这次改了模型、LoRA 或参数，不能沿用以前的 AI 结果');
    if (b.reuse && !reusableRun(r, dir, key, ai)) throw new Error('没有能沿用的 AI 结果（同一张原图、AI 那一步一样、中间图还在）');
    const { model } = effectiveAi(ai, ov);
    if (onlineAiModel(model) && !b.quote && !b.reuse) throw new Error(`${model === 'jimeng' ? '即梦' : '在线模型'}先报价，同意了再出`);
    const started = startDrawJob(['--convert', id, '--input', srcFile, '--version', v.id, ...(refs || []).flatMap(x => ['--ref', path.join(DATA, x)]),
      ...(ov ? ['--override', JSON.stringify(ov)] : []), ...(b.reuse ? ['--reuse'] : []), ...(b.quote && !b.reuse ? ['--quote'] : [])],
      { origin: { kind: 'convert', recipe: id, version: v.id }, model, ...(apiAiModel(model) ? { engine: 'api' } : {}) }); // 页面角落的「出图中」小卡（running-jobs.mjs）
    convertDrawJobs.set(started.job, { rid: id, key });
    if (convertDrawJobs.size > 30) convertDrawJobs.delete(convertDrawJobs.keys().next().value);
    return started;
  }
  if (refs) throw new Error('这一版没有 AI 改图，用不上参考图');
  if (b.override) throw new Error('这一版没有 AI 改图，用不上模型和参数');
  const res = await runLocalSteps(steps, srcFile, PATCH_DIR, localOpts());
  try {
    if (res.error) throw new Error(res.error.message);
    return saveConvertRun(DATA, id, { version: v.id, key, final: res.file, localDone: res.done });
  } finally { for (const t of res.tmps) fs.rmSync(t, { force: true }); }
}
// 页面上单张转（有 AI 步骤、在后台跑出图命令的）：出图任务 id → { rid, key }，移除原图时看它是不是正在转
const convertDrawJobs = new Map();
// 这张原图正在转吗：单张转的出图任务还在跑，或者有一批没转完、里面有它（等着转、在报价、等确认的也算）
export function sourceBusy(id, key) {
  for (const [job, x] of convertDrawJobs) if (x.rid === id && x.key === key && drawJobs.get(job)?.state === 'running') return true;
  return [...convertBatches.values()].some(b => b.rid === id && ['running', 'quoting', 'quote'].includes(b.state)
    && b.items.some(x => x.key === key && ['waiting', 'running', 'quoting', 'quote'].includes(x.state)));
}
// 移除一张原图：只从这份转换配方的 sources 里拿掉。inputs/ 里的副本、别处的原图文件都不删（同一张图再放进来还是那个键）。
// 转出过结果的不让移除（结果按原图成对显示、沿用 AI 结果也认原图），要去掉先删那几条结果；正在转的先等它转完或停下
export function removeSource(id, key) {
  const { p, r } = readConvert(id);
  if (!r.sources[key]) throw Object.assign(new Error('没有这张原图'), { code: 404 });
  if (sourceBusy(id, key)) throw new Error('这张正在转，等它转完（或停下）再移除');
  const n = r.runs.filter(x => x.source === key).length;
  if (n) throw new Error(`这张已经转出 ${n} 张结果，结果连着原图；要移除先删掉那几条结果`);
  delete r.sources[key];
  writeJsonAtomic(p, r);
  return { key, removed: true };
}
// 改做法：做法变了就是新的一版（旧结果才说得清是怎么转的）；这一版还没转过图就直接改它
export function saveConvertVersion(id, b) {
  const { p, r } = readConvert(id);
  const base = (b.basedOn && r.versions.find(v => v.id === b.basedOn)) || r.versions.at(-1);
  if (!base) throw new Error('这个配方还没有版本');
  const steps = normSteps(b.steps);
  let old = null; try { old = normSteps(base.steps); } catch { /* 旧的写坏了，算变了 */ }
  if (JSON.stringify(steps) === JSON.stringify(old)) throw new Error('做法无变化');
  const summary = String(b.summary ?? '').trim();
  const changes = (Array.isArray(b.changes) ? b.changes : []).filter(c => c && (c.problem || c.fix)).map(c => ({ problem: String(c.problem || ''), fix: String(c.fix || '') }));
  if (!r.runs.some(x => x.version === base.id)) {
    base.steps = steps;
    if (summary) base.summary = summary;
    if (changes.length) base.changes = [...(base.changes || []), ...changes];
    writeJsonAtomic(p, r);
    return { version: base.id, created: false };
  }
  const nv = { id: nextVersionId(r), date: today(), basedOn: base.id, summary, steps, ...(changes.length ? { changes } : {}) };
  r.versions.push(nv);
  writeJsonAtomic(p, r);
  return { version: nv.id, created: true };
}


// ---- 批量重转：选几张原图（或全部）用某一版再转一遍 ----
// 只有本机步骤的直接一张张跑；ComfyUI 图生图排队一张张跑（有进度）；在线模型先给每张报价、合计，用户确认了合计才出（每张按它自己报的价出，
// 不会超）。能沿用 AI 结果的（别的版本出过、AI 那一步一样）沿用，不花钱。任务在内存里（和出图任务一样），重启 ArtLoom 就没了
export const convertBatches = new Map();
export const batchView = (id, b) => ({ id, recipe: b.rid, version: b.version, engine: b.engine, state: b.state, error: b.error || null, quote: b.quote || null,
  items: b.items.map(({ key, state, run, error, credits, quote, reuse }) => ({ key, state, ...(run ? { run: run.id } : {}), ...(error ? { error } : {}), ...(credits != null ? { credits } : {}), ...(quote ? { quote } : {}), ...(reuse ? { reuse: true } : {}) })),
  done: b.items.filter(x => ['done', 'failed', 'skipped'].includes(x.state)).length, total: b.items.length,
  current: b.items.find(x => x.state === 'running' || x.state === 'quoting')?.key || null,
  progress: (j => j?.state === 'running' && j.progress ? { ...j.progress, elapsed: Math.round((Date.now() - j.progress.startedAt) / 1000) } : null)(b.job && drawJobs.get(b.job)) });
// 跑一个出图命令，等它结束，返回出图任务（{ state, result, error }）
async function drawAndWait(b, args) {
  const { job } = startDrawJob(args);
  b.job = job;
  const j = await drawJobs.get(job).done;
  b.job = null;
  return j;
}
export function startBatch(id, body) {
  const { r, dir } = readConvert(id);
  const v = body.version ? r.versions.find(x => x.id === body.version) : r.versions.at(-1);
  if (!v) throw new Error('没有这个版本：' + (body.version ?? ''));
  const keys = [...new Set((Array.isArray(body.sources) ? body.sources : []).map(String))];
  if (!keys.length) throw new Error('未选择原图');
  for (const k of keys) if (!r.sources[k]) throw new Error('没有这张原图：' + k);
  if ([...convertBatches.values()].some(b => b.rid === id && ['running', 'quoting', 'quote'].includes(b.state))) throw new Error('这个配方已经有一批在转了，等它转完（或停下）再开新的');
  const steps = normSteps(v.steps), ai = aiStepOf(steps);
  const engine = !ai ? 'local' : ai.model === 'jimeng' ? 'jimeng' : apiAiModel(ai.model) ? 'api' : 'comfyui';
  const items = keys.map(key => {
    const old = ai && body.reuse !== false ? reusableRun(r, dir, key, ai) : null;
    return { key, state: 'waiting', input: path.join(dir, r.sources[key].file), ...(old && old.version !== v.id ? { reuse: true } : {}) };
  });
  const bid = crypto.randomUUID().slice(0, 8);
  const b = { rid: id, version: v.id, engine, ...(engine === 'api' ? { model: ai.model } : {}), items, state: 'running', stop: false, startedAt: Date.now() };
  convertBatches.set(bid, b);
  if (convertBatches.size > 20) convertBatches.delete(convertBatches.keys().next().value);
  (async () => {
    try {
      // 在线模型：先给要出图的每张报价（不花钱），合计给用户看
      const paid = items.filter(x => (engine === 'jimeng' || engine === 'api') && !x.reuse);
      if (paid.length) {
        b.state = 'quoting';
        let balance = null;
        for (const x of paid) {
          if (b.stop) break;
          x.state = 'quoting';
          const j = await drawAndWait(b, ['--convert', id, '--input', x.input, '--version', v.id, '--quote']);
          if (j.state !== 'quote' || !j.result?.resume) { x.state = 'failed'; x.error = j.error || j.result?.message || '报价失败'; continue; }
          if (engine === 'api') { const { known, total, currency } = j.result.quote || {}; Object.assign(x, { state: 'quote', quote: { engine, known: !!known, total, currency }, resume: j.result.resume }); continue; }
          Object.assign(x, { state: 'quote', credits: j.result.quote?.credits ?? null, resume: j.result.resume });
          balance = j.result.quote?.balance ?? balance;
        }
        if (b.stop) return finishBatch(b);
        const quoted = paid.filter(x => x.state === 'quote');
        if (engine === 'jimeng' && quoted.some(x => x.credits == null)) throw new Error('有的报价算不出积分，不能一起出；一张张在页面上转');
        if (!quoted.length && items.every(x => x.state === 'failed')) throw new Error(paid[0].error);
        if (quoted.length) { // 一张都没报成、只剩能沿用的：不用等确认
          // 在线接口按钱算：有一张报不准，合计就是「按用量计费」（total 写 null）
          if (engine === 'api') {
            const known = quoted.every(x => x.quote.known);
            b.quote = { engine, known, total: known ? Math.round(quoted.reduce((s, x) => s + x.quote.total, 0) * 1e4) / 1e4 : null, currency: quoted[0].quote.currency, count: quoted.length };
          } else b.quote = { total: quoted.reduce((s, x) => s + x.credits, 0), count: quoted.length, balance };
          b.state = 'quote';
          b.approved = new Promise(ok => { b.approve = ok; });
          if (!await b.approved) return finishBatch(b); // 用户点了「不出了」
        }
        b.state = 'running';
      }
      b.started = true;
      for (const x of items) {
        if (b.stop) break;
        if (x.state === 'failed') continue;
        x.state = 'running';
        try {
          if (engine === 'local') {
            const res = await runLocalSteps(steps, x.input, PATCH_DIR, localOpts());
            try {
              if (res.error) throw new Error(res.error.message);
              x.run = saveConvertRun(DATA, id, { version: v.id, key: x.key, final: res.file, localDone: res.done });
            } finally { for (const t of res.tmps) fs.rmSync(t, { force: true }); }
          } else {
            const args = x.reuse ? ['--convert', id, '--input', x.input, '--version', v.id, '--reuse']
              : engine === 'api' ? ['--resume', x.resume, '--approve']
              : engine === 'jimeng' ? ['--resume', x.resume, '--max-credits', String(x.credits)]
              : ['--convert', id, '--input', x.input, '--version', v.id];
            const j = await drawAndWait(b, args);
            if (j.state !== 'done' || !j.result?.run) throw new Error(j.error || j.result?.message || '出图失败');
            x.run = j.result.run;
            if (x.run.failed) x.error = x.run.failed.error; // AI 那一步出好了、转像素没成功：结果上有「重试」
          }
          x.state = x.run?.failed ? 'failed' : 'done';
        } catch (e) { x.state = 'failed'; x.error = e.message; }
      }
      finishBatch(b);
    } catch (e) { b.state = 'failed'; b.error = e.message; finishBatch(b); }
  })();
  return batchView(bid, b);
}
function finishBatch(b) {
  for (const x of b.items) if (['waiting', 'quote', 'quoting'].includes(x.state)) x.state = 'skipped';
  if (b.state !== 'failed') b.state = b.stop || b.declined ? 'stopped' : 'done';
  b.endedAt = Date.now();
  // 整批一条；停下的、报价时就没成的（还没开始转）不发
  if (b.started && b.state !== 'stopped') for (const [id, x] of convertBatches) if (x === b) jobEnded('batch:' + id);
}
export function batchOf(bid) {
  const b = convertBatches.get(bid);
  if (!b) throw Object.assign(new Error('找不到这一批（ArtLoom 重启过的话就没了）'), { code: 404 });
  return b;
}

