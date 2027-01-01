// 局部重绘：用户在一张出图（或角色参考图）上自己圈一块（框或涂），只重画那块，结果记成原图的「后续」。
// 和修手、修脸同一条路（裁出来修、贴回原图），只是范围是用户圈的、贴回时只换圈里的（app/patch.py 的 region、paste-mask）：
// - 本地模型（ComfyUI）：模型档案 operations.inpaint.workflow 挂的工作流（自带 sdxl-inpaint，只用 ComfyUI 自带节点），
//   裁块带透明度送进去（透明 = 要重画），出好自动贴回。
// - 在线模型（即梦等）：页面拿裁块和标了红的同一块走 /api/draw（先报价，用户同意才出），出好的图在草稿里，
//   用户挑一张点「贴回」才调 /api/region/paste。
// 范围：{ recipe, run }（配方的一条出图）或 { character, file }（角色卡里的参考图，file 是卡片里写的 refs/… 路径）。
// 页面在 public/region.js。
import { jobEnded } from './job-announce.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, IMAGE_EXT, inside, readJson, writeJsonAtomic } from './paths.mjs';
import { addCardRef, cardPath, listModels, relData, resolveData, safeName } from './cards.mjs';
import { body } from './http.mjs';
import { genMeta } from './genmeta.mjs';
import { OPERATIONS, refOf } from './operations.mjs';
import { PATCH_DIR, PATCH_PY, findRun, runPy, saveChildRun } from './ops.mjs';
import { capsContext, drawModels, modelChosen } from './draw-jobs.mjs';
import { localParams, profileCaps } from './model-caps.mjs';
import { comfyStatus, comfyUpload, comfyRun, buildGraph, samplerChoices } from './comfy.mjs';
import { checkGpuFree, comfyBusy, setComfyBusy, comfyRecord, comfyHomeFor, comfyUrlFor, comfyJobs, comfyStartStep, comfyStep, comfyTrack, ensureComfy, findProfile, loadWorkflow, preflight, stackFor } from './comfy-jobs.mjs';
import { routes } from './routes.mjs';

const OP = 'inpaint';
const err = (msg, code) => Object.assign(new Error(msg), code ? { code } : {});

// 范围 → { src: 原图在磁盘上的路径, kind, ... }
export function regionTarget(t = {}) {
  if (t.recipe && t.run) {
    const { src } = findRun(String(t.recipe), String(t.run));
    return { kind: 'run', recipe: String(t.recipe), run: String(t.run), src };
  }
  if (t.character && t.file) {
    let c;
    try { c = readJson(cardPath('characters', String(t.character))); } catch { throw err('找不到这个角色', 404); }
    const ref = (c.refs || []).find(r => r.file === t.file);
    if (!ref) throw err('角色卡里没有这张参考图（关联文件夹里的图要先存进角色卡）', 404);
    const src = resolveData(`characters/${t.character}/${ref.file}`);
    if (!src || !fs.existsSync(src)) throw err('这张参考图的文件找不到了');
    return { kind: 'ref', character: String(t.character), ref, src };
  }
  throw err('要说清楚在哪张图上圈：{ recipe, run } 或 { character, file }');
}

// 能做局部重绘的模型，只列这台电脑选了的（设置的「出图模型」）：
// 本地 = 模型档案写了 operations.inpaint.workflow 的；在线 = 出图命令能用、能传参考图的（即梦的各个模型）
// 本地的带 caps（出图条照它画）：按局部重绘的工作流算能改哪几项（强度、负向、seed……）、能不能挂 LoRA（方案写了底模、工作流有 loraAt，
// 操作没写 loras: false），一次一张、读一张裁块
export function regionModels() {
  const ctx = capsContext([]); // 本地模型的能力用不到即梦 CLI 的列表，别为它去问 CLI
  const local = listModels().filter(m => !m._error && m.operations?.[OP]?.workflow && modelChosen(m.id))
    .map(m => {
      const wf = loadWorkflow(m.operations[OP].workflow);
      const caps = { ...profileCaps(m, ctx), maxRefs: 1, count: [1, 1], params: localParams([wf]),
        loras: !!(m.comfy?.checkpoint && wf?.mapping?.loraAt) && m.operations[OP].loras !== false };
      return { id: m.id, name: `${String(m.name || m.id).replace(/[（(]ComfyUI[）)]\s*$/, '')}（本机 ComfyUI，不花积分）`, engine: 'comfyui', kind: 'local', workflow: m.operations[OP].workflow, profile: m.id, caps };
    });
  const online = drawModels().models.filter(m => m.kind === 'online' && (m.maxRefs == null || m.maxRefs >= 1));
  return [...local, ...online];
}

// 圈的范围 → 裁块、遮罩（app/patch.py region）。b：{ target, box?: [x0,y0,x1,y1]（原图像素）, mask?: 和原图一样大的 PNG（base64，可以带 data: 前缀） }
// 同一张图、同一个范围再点一次直接用上次裁好的
export async function regionCrop(b) {
  const t = regionTarget(b.target);
  let spec, keySrc;
  if (b.mask) {
    const buf = Buffer.from(String(b.mask).replace(/^data:image\/\w+;base64,/, ''), 'base64');
    if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('遮罩要是 PNG');
    keySrc = crypto.createHash('sha1').update(buf).digest('hex');
    fs.mkdirSync(PATCH_DIR, { recursive: true });
    spec = path.join(PATCH_DIR, `region-${keySrc.slice(0, 12)}-in.png`);
    fs.writeFileSync(spec, buf);
  } else {
    const box = (Array.isArray(b.box) ? b.box : []).map(Number);
    if (box.length !== 4 || box.some(n => !Number.isFinite(n))) throw new Error('先在图上框一块或涂一块');
    if (Math.abs(box[2] - box[0]) < 2 || Math.abs(box[3] - box[1]) < 2) throw new Error('框得太小了');
    spec = box.map(Math.round).join(',');
    keySrc = spec;
  }
  const key = crypto.createHash('sha1').update(`${t.src}|${fs.statSync(t.src).mtimeMs}|${keySrc}`).digest('hex').slice(0, 10);
  const stem = t.kind === 'run' ? `${safeName(t.recipe).slice(0, 40)}-${t.run}` : `${safeName(t.character).slice(0, 40)}-ref`;
  const prefix = path.join(PATCH_DIR, `${stem}-region-${key}`);
  let res;
  if (fs.existsSync(prefix + '.json') && ['crop', 'mask', 'comfy', 'mark'].every(k => fs.existsSync(`${prefix}-${k}.png`))) res = readJson(prefix + '.json');
  else {
    res = await runPy(PATCH_PY, ['region', t.src, spec, prefix]);
    fs.writeFileSync(prefix + '.json', JSON.stringify(res));
  }
  if (b.mask) fs.rmSync(spec, { force: true });
  const rel = k => relData(`${prefix}-${k}.png`);
  // shape：页面说只用了框（遮罩还是按 PNG 传）就记 rect，用过画笔记 brush
  return { cropBox: res.box, bbox: res.bbox, size: res.size, ratio: res.ratio, shape: b.mask && b.shape !== 'rect' ? 'brush' : 'rect',
    crop: rel('crop'), mark: rel('mark'), comfy: rel('comfy'), mask: rel('mask') };
}

// 在线模型的提示词：用户写的「这块改成什么」套进操作模板（有标红的第二张图时说清楚它只是指范围）
export function regionPrompt(text, { marked = true, refSyntax = '' } = {}) {
  if (!String(text || '').trim()) throw new Error('写一句这块改成什么');
  return OPERATIONS[OP].prompt({ ref: refOf({ refSyntax }), text, marked });
}

// 裁块文件夹（.chat/patches）里的文件：页面传回来的路径只认这里面的
function patchFile(rel, what) {
  const f = resolveData(String(rel || ''));
  if (!f || !inside(PATCH_DIR, path.relative(PATCH_DIR, f)) || !fs.existsSync(f)) throw new Error(`${what}找不到了，重新圈一次`);
  return f;
}
const boxOf = v => {
  const box = (Array.isArray(v) ? v : String(v || '').split(',')).map(Number);
  if (box.length !== 4 || box.some(n => !Number.isFinite(n))) throw new Error('不知道贴回哪里（cropBox）');
  return box;
};
// 在线模型的显示名（「即梦 · Seedream 5.5（花积分）」）→ 记进出图记录的模型名：有档案用档案的名字
export function modelLabel(model) {
  const m = drawModels().models.find(x => x.id === model);
  if (m?.engine === 'api') return m.id; // 在线接口：同一个模型几家都有，记 id，页面上换成名字（model-ref.js）
  const plain = String(m?.name || model || '').replace(/^即梦\s*·\s*/, '').replace(/[（(][^）)]*[）)]\s*$/, '').trim();
  return findProfile(plain)?.name || findProfile(model)?.name || plain || '';
}

// 重画好的图贴回原图（只换圈里的），记成原图的后续。
// 出图：存在原图旁边（<原名>-局部重绘.png），runs 里多一条 { from, op: 'inpaint', box: 裁的范围, region: { box: 圈的范围, shape, prompt } }。
// 参考图：存成同一个造型、同一种图类的新参考图，卡片里记 { from: 原图, op, region }
// comfy：本机重画时实际用的组成（方案、工作流、底模、LoRA 和强度，comfy-jobs.mjs 的 comfyRecord），出图条临时改的 LoRA 强度记在这里
export async function regionPaste(t, { fixed, cropBox, mask, bbox, shape, prompt, model, gen, comfy }) {
  const box = boxOf(cropBox);
  const tmpOut = path.join(PATCH_DIR, `region-pasted-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}.png`);
  await runPy(PATCH_PY, ['paste-mask', t.src, fixed, box.join(','), mask, tmpOut]);
  const region = { box: Array.isArray(bbox) ? bbox.map(Number) : undefined, shape: shape === 'brush' ? 'brush' : 'rect', prompt: String(prompt || '').slice(0, 2000) };
  if (!region.box) delete region.box;
  try {
    if (t.kind === 'run') {
      let gmeta;
      if (gen) { try { gmeta = genMeta(gen) || undefined; } catch { /* 读不出来就算了 */ } }
      return { kind: 'run', run: saveChildRun(t.recipe, t.run, tmpOut, { op: OP, model, gen: gmeta, box, region, ...(comfy ? { comfy } : {}) }) };
    }
    const stem = path.basename(t.ref.file, path.extname(t.ref.file)).slice(0, 60);
    const ref = addCardRef('characters', t.character, { filename: `${stem}-${OPERATIONS[OP].name}.png`, data: fs.readFileSync(tmpOut),
      note: `${t.ref.note ? t.ref.note + '；' : ''}${OPERATIONS[OP].name}：${region.prompt.slice(0, 60)}`, look: t.ref.look || '', view: t.ref.view || '', analyzed: true });
    if (ref.duplicate) return { kind: 'ref', ref, duplicate: true };
    const p = cardPath('characters', t.character), c = readJson(p);
    const x = (c.refs || []).find(r => r.file === ref.file);
    if (x) { Object.assign(x, { from: t.ref.file, op: OP, box, region, ...(model ? { model } : {}), ...(comfy ? { comfy } : {}) }); writeJsonAtomic(p, c); }
    return { kind: 'ref', ref: x || ref };
  } finally { fs.rmSync(tmpOut, { force: true }); }
}

Object.assign(routes, {
  // 能做局部重绘的模型（只列设置里选了的）
  'GET /api/region/models': () => regionModels(),
  // 圈好了：裁块、遮罩 → { cropBox, bbox, size, ratio, shape, crop, mark, comfy, mask }（后面几个是数据文件夹里的相对路径）
  'POST /api/region/crop': async req => regionCrop(await body(req)),
  // 在线模型的提示词：?text&model → { prompt, refs: 传几张（裁块，加标红的那张） }
  'GET /api/region/prompt': (req, p, url) => {
    const m = drawModels().models.find(x => x.id === url.searchParams.get('model'));
    const marked = !m || m.maxRefs == null || m.maxRefs >= 2;
    return { prompt: regionPrompt(url.searchParams.get('text'), { marked, refSyntax: m?.refSyntax || '' }), refs: marked ? 2 : 1 };
  },
  // 在线模型出好的图（草稿里的）贴回：{ target, file, cropBox, mask, bbox?, shape?, prompt?, model? } → { kind, run | ref }
  'POST /api/region/paste': async req => {
    const b = await body(req);
    const t = regionTarget(b.target);
    const fixed = resolveData(String(b.file || ''));
    if (!fixed || !IMAGE_EXT.has(path.extname(fixed).toLowerCase()) || !fs.existsSync(fixed)) throw new Error('找不到重画好的图：' + b.file);
    return regionPaste(t, { fixed, cropBox: b.cropBox, mask: patchFile(b.mask, '遮罩'), bbox: b.bbox, shape: b.shape, prompt: b.prompt, model: modelLabel(b.model) });
  },
  // 用本机 ComfyUI 重画：{ target, model（档案 id）, prompt, denoise?, negative?, seed?, loras?: { 模型文件 id: 强度 }（只管这一批，0 = 不挂）,
  //   cropBox, comfy, mask, bbox?, shape? } → 后台任务（/api/comfy/jobs 看进度），出好自动贴回；实际用的 LoRA 记进出图记录的 comfy
  'POST /api/region/comfy': async req => {
    const b = await body(req);
    await checkGpuFree(b, comfyUrlFor(findProfile(b.model)));
    if (comfyBusy) throw new Error('ComfyUI 上一批仍在运行，请等待完成');
    const t = regionTarget(b.target);
    const prof = findProfile(b.model);
    if (!prof) throw new Error('没有这个模型的档案：' + b.model);
    const wfId = prof.operations?.[OP]?.workflow;
    const wf = loadWorkflow(wfId);
    if (!wf) throw new Error(`「${prof.name}」没有局部重绘的 ComfyUI 工作流（模型档案 operations.${OP}.workflow）`);
    if (b.loras && Object.keys(b.loras).length && (!prof.comfy?.checkpoint || !wf.mapping?.loraAt || prof.operations[OP].loras === false)) throw new Error(`「${prof.name}」局部重绘不能挂 LoRA`);
    const stack = stackFor(prof, OP, wf, b.loras);
    const negative = b.negative == null ? '' : String(b.negative).slice(0, 4000);
    let seed = Math.floor(Math.random() * 2 ** 48);
    if (b.seed != null && b.seed !== '') { seed = Number(b.seed); if (!Number.isInteger(seed) || seed < 0) throw new Error('seed 要写不小于 0 的整数'); }
    const comfyImg = patchFile(b.comfy, '裁块'), mask = patchFile(b.mask, '遮罩');
    const box = boxOf(b.cropBox);
    const prompt = String(b.prompt || '').trim();
    if (!prompt) throw new Error('写一句这块改成什么');
    const denoise = b.denoise == null || b.denoise === '' ? undefined : Math.min(1, Math.max(0.05, Number(b.denoise)));
    if (denoise !== undefined && !Number.isFinite(denoise)) throw new Error('强度要是 0～1 的数');
    let url = comfyUrlFor(prof); const home = comfyHomeFor(prof);
    if (!home && !(await comfyStatus(url))) throw new Error('ComfyUI 未运行：请先启动，待网页可打开（' + url + '）再点');
    const name = OPERATIONS[OP].name;
    const job = { id: Date.now().toString(36), kind: 'region', model: prof.name, op: name, count: 1, done: 0, state: 'running', runs: [], startedAt: Date.now(), step: '准备',
      ...(t.kind === 'run' ? { recipe: t.recipe, version: findRun(t.recipe, t.run).x.version } : { character: t.character }) };
    comfyJobs.push(job);
    setComfyBusy(job);
    (async () => {
      try {
        url = await ensureComfy(url, home, comfyStartStep(job)); // 端口被预留时会换
        comfyStep(job, '检查节点和模型文件');
        const info = await preflight(url, wf, stack);
        comfyStep(job, '上传裁块');
        const up = await comfyUpload(url, fs.readFileSync(comfyImg), `inpaint_${path.basename(comfyImg)}`);
        job.step = name;
        const onProgress = comfyTrack(job, name);
        const t0 = Date.now();
        const graph = buildGraph(wf.graph, wf.mapping, { ...stack, images: [up], prompt, ...(negative.trim() ? { negative } : {}), seed, denoise }, { samplers: samplerChoices(info) });
        const outs = await comfyRun(url, graph, { onProgress, onTick: () => { job.elapsed = Math.round((Date.now() - t0) / 1000); } });
        const tmp = path.join(PATCH_DIR, `region-comfy-${seed}.png`);
        fs.writeFileSync(tmp, outs[0].buf);
        try {
          const r = await regionPaste(t, { fixed: tmp, cropBox: box, mask, bbox: b.bbox, shape: b.shape, prompt, model: prof.name, gen: outs[0].buf, comfy: comfyRecord(prof, wf, stack) });
          job.runs.push(r.kind === 'run' ? r.run.id : r.ref.file);
          job.result = r;
        } finally { fs.rmSync(tmp, { force: true }); }
        job.done = 1; job.secs = [Math.round((Date.now() - t0) / 1000)];
        job.state = 'done';
      } catch (e) { job.state = 'error'; job.error = e.message; }
      finally { job.step = ''; job.endedAt = Date.now(); setComfyBusy(null); if (!job.cancelled) jobEnded('comfy:' + job.id); }
    })();
    return job;
  },
});
