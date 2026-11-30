// 出图任务：后台跑 tools/draw.mjs（从 server.mjs 拆出来的）。
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { jimengModels, parseJimengModels } from './jimeng-models.mjs';
import { APP_DIR, DATA, IMAGE_EXT, inside, readJson, readSettings } from './paths.mjs';
import { listModels } from './cards.mjs';
import { creditsStale } from './jimeng.mjs';


// ---- 出图任务：在后台跑 tools/draw.mjs --json（测试用 RECIPE_DRAW 换成假脚本）----
const QUICK_DIR = path.resolve(process.env.RECIPE_QUICK || path.join(APP_DIR, '..', 'tmp', 'quick')); // 测试换成临时文件夹
const DRAW_SCRIPT = process.env.RECIPE_DRAW || path.join(APP_DIR, '..', 'tools', 'draw.mjs');
export const drawJobs = new Map();
// /quick/ 后面的路径 → tmp/quick 里的图片；跑出去或不是图片的返回 null
export function quickPath(rel) {
  const f = inside(QUICK_DIR, String(rel || ''));
  return f && IMAGE_EXT.has(path.extname(f).toLowerCase()) ? f : null;
}
const toQuickRel = f => path.relative(QUICK_DIR, f).split(path.sep).join('/');
// 出图模型列表（见 GET /api/draw/models）。测试用 RECIPE_JIMENG_MODELS 指向一份 CLI 的 JSON，不去调即梦
// 不等即梦 CLI：用存着的那份（app/jimeng-models.mjs），没有就先给 Seedream 5.5、后台去问。返回 { models, pending, jimengError }
export function drawModels() {
  const chosen = readSettings().models;
  const ok = id => !Array.isArray(chosen) || chosen.includes(id);
  const j = !ok('jimeng') ? { list: [] } : process.env.RECIPE_JIMENG_MODELS
    ? { list: parseJimengModels(readJson(process.env.RECIPE_JIMENG_MODELS)) } : jimengModels(path.join(APP_DIR, '..'));
  const models = [...j.list.map(x => ({ ...x, id: 'jimeng:' + x.jimengModel, name: `即梦 · ${x.name.replace(/^即梦\s*/, '')}（花积分）`, engine: 'jimeng', kind: 'online' })),
    // img2img：模型档案写了图生图工作流（img2img.workflow），转换配方的「AI 改图」能用它
    ...listModels().filter(x => (x.comfy?.workflow || x.img2img?.workflow) && ok(x.id)).map(x => ({ id: x.id, name: `${(x.name || x.id).replace(/[（(]ComfyUI[）)]\s*$/, '')}（本机 ComfyUI，不花积分）`, engine: 'comfyui', kind: 'local', refSyntax: x.refSyntax || '',
      ...(x.comfy?.workflow ? {} : { noText2img: true }), ...(x.img2img?.workflow ? { img2img: true } : {}) }))];
  return { models, pending: !!j.pending, jimengError: j.error || null };
}
export function startDrawJob(args) {
  const id = crypto.randomUUID().slice(0, 8);
  const j = { state: 'running', log: [], result: null, error: null };
  let settle;
  j.done = new Promise(ok => { settle = ok; }); // 结束时（出好、报价、出错）兑现成 j：批量重转一张张等它
  drawJobs.set(id, j);
  if (drawJobs.size > 30) drawJobs.delete(drawJobs.keys().next().value);
  // RECIPE_DATA：转换配方（--convert）要把结果记进 ArtLoom 正在用的数据文件夹
  const child = spawn(process.execPath, [DRAW_SCRIPT, ...args, '--json', '--from', 'ArtLoom'], { cwd: path.join(APP_DIR, '..'), windowsHide: true, env: { ...process.env, RECIPE_DATA: DATA } });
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
  child.on('error', e => { j.state = 'failed'; j.error = '出图命令运行不了：' + e.message; settle(j); });
  child.on('close', code => {
    creditsStale(); // 出了图、报了价，积分可能变了：下次问余额时重查
    if (errBuf && !errBuf.startsWith('@progress ')) j.log.push(errBuf);
    let r = null;
    try { r = JSON.parse(out.trim().split(/\r?\n/).pop()); } catch { /* 没有 JSON */ }
    if (r?.quote || r?.needsApproval) { j.state = 'quote'; j.result = { quote: r.quote, resume: r.resume || null, message: r.message || r.error }; }
    else if (r?.ok && r.run) { j.state = 'done'; j.result = { run: r.run, files: (r.kept || []).map(toQuickRel) }; } // 转换配方（draw.mjs --convert）：已经记进配方了
    else if (r?.ok && r.kept) { j.state = 'done'; j.result = { files: r.kept.map(toQuickRel) }; }
    else { j.state = 'failed'; j.error = r?.error || j.log.slice(-3).join('\n') || `出图命令退出了（${code}）`; }
    settle(j);
  });
  return { job: id };
}
