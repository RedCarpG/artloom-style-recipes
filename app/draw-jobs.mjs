// 出图任务：后台跑 tools/draw.mjs（从 server.mjs 拆出来的）。
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { jimengModels, parseJimengModels } from './jimeng-models.mjs';
import { APP_DIR, DATA, readJson, readSettings } from './paths.mjs';
import { listModels } from './cards.mjs';
import { creditsStale } from './jimeng.mjs';
import { listTools } from './tools.mjs';
import { loadWorkflow } from './comfy-jobs.mjs';
import { listProviders, providerKey, apiModelItem } from './providers.mjs';
import { profileCaps, jimengCaps, jimengProfileId, modelCaps as capsFor, resolveModelRef } from './model-caps.mjs';


// ---- 出图任务：在后台跑 tools/draw.mjs --json（测试用 RECIPE_DRAW 换成假脚本）----
// tmp/quick：出图命令干活用的文件夹；以前出的图也在这里（「草稿」页提示搬进草稿，app/drafts.mjs 的 migrateQuick）
export const QUICK_DIR = path.resolve(process.env.RECIPE_QUICK || path.join(APP_DIR, '..', 'tmp', 'quick')); // 测试换成临时文件夹
const DRAW_SCRIPT = process.env.RECIPE_DRAW || path.join(APP_DIR, '..', 'tools', 'draw.mjs');
export const drawJobs = new Map();
const drawChildren = new Map(); // 任务 id → { child, resume, engine }，任务结束就删
// 停下出图命令的任务（POST /api/draw/jobs/:id/cancel）：结束子进程；本机出图顺便让 ComfyUI 停掉正在算的那张。
// 即梦接着出报过价的单（--resume）一交出去就停不了、照样扣积分：不停，报 409
export async function cancelDrawJob(id, comfyUrl) {
  const j = drawJobs.get(id), c = drawChildren.get(id);
  if (!j) throw Object.assign(new Error('找不到这个出图任务'), { code: 404 });
  if (j.state !== 'running' || !c) return { stopped: false, state: j.state };
  if (c.resume) throw Object.assign(new Error(c.engine === 'api' ? '已经交出去了，停不了（照样收费），等它出完' : '已经交给即梦了，停不了（照样扣积分），等它出完'), { code: 409 });
  j.cancelled = true; j.state = 'failed'; j.error = '已停止'; j.endedAt = Date.now();
  c.child.kill();
  let interrupted = false;
  if (c.engine === 'comfyui' && comfyUrl) try { interrupted = (await fetch(comfyUrl + '/interrupt', { method: 'POST', signal: AbortSignal.timeout(5000) })).ok; } catch { /* ComfyUI 没开 */ }
  return { stopped: true, interrupted };
}
// 出好的图（草稿 drafts/…，或转换配方记进的配方文件夹）→ 相对数据文件夹的路径，页面用 /data/… 显示、收进配方时传回来
const toDataRel = f => path.relative(DATA, f).split(path.sep).join('/');
// 出图模型列表（见 GET /api/draw/models）。测试用 RECIPE_JIMENG_MODELS 指向一份 CLI 的 JSON，不去调即梦
// 不等即梦 CLI：用存着的那份（app/jimeng-models.mjs），没有就先给 Seedream 5.5、后台去问。返回 { models, pending, jimengError }
// 这台电脑选没选这个模型（设置的「出图模型」或 tools/setup.ps1 -ChooseModels 记在 settings.local.json 的 models；没写过 = 全都能用）。
// 每次现读设置：在设置里改了马上生效，不用重启
export function modelChosen(id) {
  const chosen = readSettings().models;
  return !Array.isArray(chosen) || chosen.includes(id);
}
// 模型能力要的东西（app/model-caps.mjs）：模型档案、工具、工作流、即梦 CLI 的模型列表（只读存着的那份，不等 CLI）
export function capsContext(jimeng) {
  return { profiles: listModels().filter(m => !m._error), tools: listTools(DATA), workflow: loadWorkflow,
    jimeng: jimeng || (process.env.RECIPE_JIMENG_MODELS ? parseJimengModels(readJson(process.env.RECIPE_JIMENG_MODELS)) : jimengModels(path.join(APP_DIR, '..')).list) };
}
// 一个模型的能力：名字、别名、档案 id、jimeng:xxx 都认；找不到 null
export const modelCaps = (ref, ctx = capsContext()) => capsFor(ref, ctx) || apiModels().find(m => m.id === ref)?.caps || null;
// 名字 / 旧写法 → 档案 id（配方页的 settings.模型、设定图的 jimeng:xxx、转换配方的 jimeng + jimengModel 都翻成同一个）
export const modelIdOf = (ref, profiles = listModels()) => resolveModelRef(ref, profiles);
// 在线接口（app/providers.mjs）能用的模型：「模型」页勾了那一家、填了 key 的才列
export function apiModels() {
  const settings = readSettings();
  return listProviders(DATA).filter(p => modelChosen(p.id) && providerKey(p, { settings })).flatMap(p => p.models.map(m => apiModelItem(p, m)));
}
export function drawModels() {
  const ok = modelChosen;
  const j = !ok('jimeng') ? { list: [] } : process.env.RECIPE_JIMENG_MODELS
    ? { list: parseJimengModels(readJson(process.env.RECIPE_JIMENG_MODELS)) } : jimengModels(path.join(APP_DIR, '..'));
  const ctx = capsContext(j.list);
  // 每个模型带 profile（档案 id；即梦没建档案的新模型是 null）和 caps（能力，app/model-caps.mjs）。id 照旧：即梦 jimeng:<模型名>、本地档案 id
  const models = [...j.list.map(x => ({ ...x, id: 'jimeng:' + x.jimengModel, name: `即梦 · ${x.name.replace(/^即梦\s*/, '')}（花积分）`, engine: 'jimeng', kind: 'online',
    profile: jimengProfileId(x, ctx.profiles, ctx.tools), caps: jimengCaps(x, ctx) })),
    ...apiModels(),
    // img2img：模型档案写了图生图工作流（img2img.workflow），转换配方的「AI 改图」能用它
    ...ctx.profiles.filter(x => (x.comfy?.workflow || x.img2img?.workflow) && ok(x.id)).map(x => ({ id: x.id, name: `${(x.name || x.id).replace(/[（(]ComfyUI[）)]\s*$/, '')}（本机 ComfyUI，不花积分）`, engine: 'comfyui', kind: 'local', refSyntax: x.refSyntax || '',
      ...(x.comfy?.workflow ? {} : { noText2img: true }), ...(x.img2img?.workflow ? { img2img: true } : {}), profile: x.id, caps: profileCaps(x, ctx) }))];
  return { models, pending: !!j.pending, jimengError: j.error || null };
}
// meta：{ origin（从哪发起，running-jobs.mjs 的 cleanOrigin）, model（给人看的名字）, count }，页面角落的「出图中」小卡用（GET /api/jobs）。
// 接着出报过价的单（--resume）不用再给：照那一单报价时的
// onDone（可选）：出好了、还没报「出完」时调一次，传 result，返回的字段并进 result（在线模型出的配方图在这里记进出图记录，不靠页面开着）
export function startDrawJob(args, meta = {}, onDone = null) {
  const id = crypto.randomUUID().slice(0, 8);
  const quoted = args[0] === '--resume' ? [...drawJobs.values()].find(x => x.result?.resume === args[1]) : null;
  const given = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
  const j = { state: 'running', log: [], result: null, error: null, startedAt: Date.now(), quoteOnly: args.includes('--quote'),
    ...given(quoted ? { origin: quoted.origin, model: quoted.model, count: quoted.count } : {}), ...given(meta) };
  let settle;
  j.done = new Promise(ok => { settle = ok; }); // 结束时（出好、报价、出错）兑现成 j：批量重转一张张等它
  drawJobs.set(id, j);
  if (drawJobs.size > 30) drawJobs.delete(drawJobs.keys().next().value);
  // RECIPE_DATA：转换配方（--convert）要把结果记进 ArtLoom 正在用的数据文件夹
  const child = spawn(process.execPath, [DRAW_SCRIPT, ...args, '--json', '--from', 'ArtLoom'], { cwd: path.join(APP_DIR, '..'), windowsHide: true, env: { ...process.env, RECIPE_DATA: DATA } });
  // 停下用（cancelDrawJob）；不放进 j（j 会整个发给页面）。接着出报过价的单（--resume）是即梦已经在出了，停不了
  drawChildren.set(id, { child, resume: args[0] === '--resume', engine: meta.engine || quoted?.engine || '' });
  let out = '';
  child.stdout.on('data', d => out += d);
  // 按整行收（一块数据可能断在半行）；「@progress {…}」行是进度（tools/draw.mjs 的 progress()），不进日志
  let errBuf = '';
  child.stderr.on('data', d => {
    const lines = (errBuf + d).split(/\r?\n/);
    errBuf = lines.pop();
    for (const l of lines.filter(Boolean)) {
      if (!l.startsWith('@progress ')) { j.log.push(l); continue; }
      try { j.progress = JSON.parse(l.slice(10)); } catch { /* 不是完整的 JSON 就不管 */ }
    }
    if (j.log.length > 200) j.log.splice(0, j.log.length - 50);
  });
  child.on('error', e => { drawChildren.delete(id); j.endedAt = Date.now(); j.state = 'failed'; j.error = '出图命令运行不了：' + e.message; settle(j); });
  child.on('close', code => {
    drawChildren.delete(id);
    if (j.cancelled) { j.endedAt ||= Date.now(); settle(j); return; } // 停下了：cancelDrawJob 已经写好状态
    creditsStale(); // 出了图、报了价，积分可能变了：下次问余额时重查
    if (errBuf && !errBuf.startsWith('@progress ')) j.log.push(errBuf);
    let r = null;
    try { r = JSON.parse(out.trim().split(/\r?\n/).pop()); } catch { /* 没有 JSON */ }
    if (r?.quote || r?.needsApproval) { j.state = 'quote'; j.result = { quote: r.quote, resume: r.resume || null, message: r.message || r.error }; }
    else if (r?.ok && r.run) { j.state = 'done'; j.result = { run: r.run, files: (r.kept || []).map(toDataRel) }; } // 转换配方（draw.mjs --convert）：已经记进配方了
    else if (r?.ok && r.kept) { j.state = 'done'; j.result = { files: r.kept.map(toDataRel) }; }
    else { j.state = 'failed'; j.error = r?.error || j.log.slice(-3).join('\n') || `出图命令退出了（${code}）`; }
    if (j.state === 'done' && onDone) Object.assign(j.result, onDone(j.result));
    j.endedAt = Date.now();
    settle(j);
  });
  return { job: id };
}
