// AI 改图（修手、修脸）用的小工具：调 patch.py、存修出来的图（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { genMeta } from './genmeta.mjs';
import { OPERATIONS } from './operations.mjs';
import { APP_DIR, DATA, inside, readJson, writeJsonAtomic } from './paths.mjs';
import { cardPath, safeName } from './cards.mjs';
import { nextRunId, recipePath } from './recipes.mjs';
import { today } from './convert.mjs';
import { findProfile, normModel } from './comfy-jobs.mjs';


// ---- 操作用到的小工具 ----
export const PATCH_PY = path.join(APP_DIR, 'patch.py');
export const PATCH_DIR = path.join(DATA, '.chat', 'patches');
export const PYTHON = process.env.RECIPE_PYTHON || 'python';
export function runPy(script, args) {
  fs.mkdirSync(PATCH_DIR, { recursive: true });
  // PYTHONIOENCODING：Windows 上 Python 的报错默认按系统代码页（GBK）写，不设的话「图太小……」到页面上是乱码
  return new Promise((resolve, reject) => execFile(PYTHON, [script, ...args], { windowsHide: true, timeout: 120000, maxBuffer: 4 << 20, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, out, errOut) => {
    if (err) return reject(new Error((String(errOut).trim().split('\n').pop() || err.message).slice(0, 200)));
    try { resolve(JSON.parse(out)); } catch { reject(new Error('裁图脚本的输出读不懂')); }
  }));
}
export function findRun(id, run) {
  const p = recipePath(id), r = readJson(p);
  const x = r.runs?.find(z => z.id === run);
  if (!x) throw Object.assign(new Error('找不到这条出图记录'), { code: 404 });
  const src = inside(path.dirname(p), x.file || '');
  if (!src || !fs.existsSync(src)) throw new Error('这张出图的文件找不到了');
  return { p, r, x, src };
}
// 操作 + 目标模型：模型档案的 operations 里要有这个操作
export function opFor(opId, model) {
  const op = OPERATIONS[opId];
  if (!op || op.input !== 'region') throw new Error('没有这个操作：' + opId);
  const prof = findProfile(model);
  if (!prof) throw new Error('没有这个模型的档案：' + model);
  if (!prof.operations || !(opId in prof.operations)) throw new Error(`「${prof.name}」暂不支持「${op.name}」（模型档案中未填写 operations.${opId}）`);
  return { op, prof };
}
export function readCharacter(cid) { try { return readJson(cardPath('characters', cid)); } catch { return null; } }
// 把修好的图贴回原图，存在原图旁边（<原名>-修手.png），记成原图的后续：{ from: 原图的 id, op, box: 贴回的范围 }
// 贴回先写到 .chat/patches 里，再在同一段同步代码里挪进 outputs、写 JSON，免得读库时把它当成手放进来的新图
export async function addPatchedRun(id, runId, { op, model, cropBox, fixed, gen }) {
  const box = (Array.isArray(cropBox) ? cropBox : String(cropBox || '').split(',')).map(Number);
  if (box.length !== 4 || box.some(n => !Number.isFinite(n))) throw new Error('不知道贴回哪里（cropBox）');
  const { src } = findRun(id, runId);
  const tmpOut = path.join(PATCH_DIR, `pasted-${Date.now().toString(36)}.png`);
  await runPy(PATCH_PY, ['paste', src, fixed, box.join(','), tmpOut]);
  try {
    let gmeta;
    if (gen) { try { gmeta = genMeta(gen) || undefined; } catch { /* 读不出来就算了 */ } }
    return saveChildRun(id, runId, tmpOut, { op, box, model, gen: gmeta });
  } finally { fs.rmSync(tmpOut, { force: true }); }
}
// 操作做出来的图（PATCH_DIR 里的临时文件）挪到原图旁边（<原名>-<操作名>.png），记成原图的后续 { from, op, ...extra }
// 挪文件和写 JSON 在同一段同步代码里，免得读库时把它当成手放进来的新图
export function saveChildRun(id, runId, tmpOut, { op, model, gen, ...extra }) {
  const p = recipePath(id), r = readJson(p);
  const x = r.runs.find(z => z.id === runId);
  if (!x) throw new Error('原图的出图记录不见了');
  const dir = path.dirname(path.join(path.dirname(p), x.file));
  const stem = safeName(path.basename(x.file, path.extname(x.file)).slice(0, 60) + '-' + OPERATIONS[op].name);
  let fname = stem + '.png';
  for (let k = 2; fs.existsSync(path.join(dir, fname)); k++) fname = `${stem}-${k}.png`;
  fs.renameSync(tmpOut, path.join(dir, fname));
  const run = { id: nextRunId(r), version: x.version, date: today(),
    file: path.posix.join(path.posix.dirname(x.file), fname), score: null, notes: '', from: x.id, op, ...extra };
  if (x.variant) run.variant = x.variant;
  if (model) {
    const def = (r.versions || []).find(v => v.id === x.version)?.settings?.['模型'];
    const prof = findProfile(model);
    if (prof && normModel(prof.name) !== normModel(def)) run.model = prof.name;
    else if (!prof && normModel(model) !== normModel(def)) run.model = String(model); // 没有档案的（在线模型的显示名）照写
  } else if (x.model) run.model = x.model; // 转像素这类不换模型的：跟原图记同一个模型
  if (gen) run.gen = gen;
  r.runs.push(run);
  writeJsonAtomic(p, r);
  return run;
}

