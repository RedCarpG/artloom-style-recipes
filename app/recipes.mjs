// 配方：出图按文件夹整理、读整个库（library）、存一张出图、评分（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import { cleanHow, promptStyleOf, runGroupHow, versionHowOf, howKey } from './model-caps.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import { listModelFiles, FILE_TYPES } from './schemes.mjs';
import { OPERATIONS } from './operations.mjs';
import { pixelPrompt, LOOK_MISSING, OUTLINES } from './pixel.mjs';
import { STEP_TYPES, listTemplates, localDay } from './convert.mjs';
import { listProviders } from './providers.mjs';
import { listTools, MODEL_KINDS } from './tools.mjs';
import { DATA, IMAGE_EXT, inside, readJson, within, writeJsonAtomic } from './paths.mjs';
import { attachGen, favMoved, folderImages, fullHash, listKind, listModels, listStyles, partsView, readFavs, resolveData, safeName, subFolders } from './cards.mjs';
import { VIEWS, tidyCards } from './charfiles.mjs';
import { defaultLoras, withRunChecks } from './comfy-jobs.mjs';
import { videoModels } from './video-providers.mjs';
import { models3d } from './model3d-providers.mjs';
import { rigsOf } from './rig3d-providers.mjs';
import { lookPy } from './convert-jobs.mjs';
import { draftFile, noteSaved, openId } from './drafts.mjs';

// ---- 出图按文件夹放：outputs/<版本>/ 是用主提示词出的，outputs/<版本>/<动作>/ 是那个动作出的 ----
// 所在文件夹决定出图属于哪一版、哪个动作：用户在资源管理器里把下载的图直接放进去（不用改名），或者挪到别的文件夹，
// 打开页面时都会理顺进 recipe.json。动作（变体）的认法和页面一样：extras 里 variant: true，或名字以「动作、姿势、构图」开头
// 一版里的几个替换段（动作B、视角C…）：写了 variant 就按它；没写的，名字以动作、视角这类词开头，或者是「短名字 + 大写字母 + ：」都算
const isVariant = e => e.variant ?? (L => /^(动作|姿势|构图|视角|镜头|机位|表情|pose|angle)/i.test(L) || /^[^\s：:（(]{1,6}[A-Z]\s*[：:（(]/.test(L))(String(e.label || ''));
const variantIds = v => (v.extras || []).filter(isVariant).map(e => String(e.label).split(/[：:（(]/)[0].trim()).filter(Boolean);
export const runFolder = (version, variant) => ['outputs', safeName(version), ...(variant ? [safeName(variant)] : [])].join('/');
// 把文件挪进 outputs 下的某个文件夹，重名就加后缀；返回相对配方文件夹的新路径
export function moveInto(dir, rel, folder) {
  const src = within(dir, rel);
  const destDir = within(dir, folder);
  fs.mkdirSync(destDir, { recursive: true });
  let name = path.basename(rel);
  for (let k = 2; fs.existsSync(path.join(destDir, name)); k++) name = path.basename(rel).replace(/(\.[^.]+)?$/, `-${k}$1`);
  fs.renameSync(src, path.join(destDir, name));
  favMoved(src, path.join(destDir, name));
  return `${folder}/${name}`;
}
// 配方 outputs 里内容一样的出图（换了名字也算）；有就返回那条 run
function sameRun(dir, r, buf) {
  const key = crypto.createHash('md5').update(buf).digest('hex');
  return (r.runs || []).find(x => { const f = inside(dir, x.file || ''); try { return f && fs.statSync(f).size === buf.length && fullHash(f) === key; } catch { return false; } }) || null;
}
export function nextRunId(r) {
  return 'r' + (1 + (r.runs || []).reduce((m, x) => Math.max(m, Number(String(x.id).replace(/\D/g, '')) || 0), 0));
}
// 返回 true 表示 r 改过了
export function tidyRecipeOutputs(dir, r) {
  const out = path.join(dir, 'outputs');
  let dirty = false;
  r.runs ||= [];
  // 每一版、每个动作都建好文件夹，用户知道往哪放
  // 已经有的就不再建：每次读 ArtLoom 都要看一遍，几十个文件夹一个个去建也要几十毫秒
  const known = new Map(); // 文件夹名 → 版本 id
  const have = new Set(fs.existsSync(out) ? subFolders(out) : []);
  for (const v of r.versions || []) {
    const vd = safeName(v.id);
    known.set(vd, v.id);
    if (!have.has(vd)) fs.mkdirSync(path.join(out, vd), { recursive: true });
    const subs = variantIds(v).length ? new Set(subFolders(path.join(out, vd))) : null;
    for (const va of variantIds(v)) if (!subs.has(safeName(va))) fs.mkdirSync(path.join(out, vd, safeName(va)), { recursive: true });
  }
  // 文件夹里现有的图：相对路径 → { version, variant }
  const found = new Map();
  for (const vd of subFolders(out)) {
    const version = known.get(vd);
    if (!version) continue;
    for (const n of folderImages(path.join(out, vd))) found.set(`outputs/${vd}/${n}`, { version, variant: '' });
    // _ 开头的子文件夹不是动作（转换配方以后放中间图的 _steps/）
    for (const sd of subFolders(path.join(out, vd)).filter(d => !d.startsWith('_'))) for (const n of folderImages(path.join(out, vd, sd))) found.set(`outputs/${vd}/${sd}/${n}`, { version, variant: sd });
  }
  const byBase = new Map();
  for (const f of found.keys()) { const b = path.basename(f); byBase.set(b, byBase.has(b) ? null : f); } // 同名的不止一张就不猜
  const used = new Set(), claimed = new Set(r.runs.map(x => x.file));
  r.runs = r.runs.filter(x => {
    let f = x.file || '';
    // 刚列出来的文件夹里有它就是在（不用一张张再去问磁盘：几百张出图时这一步要一两秒）
    if (!found.has(f) && !fs.existsSync(path.join(dir, f))) {
      // 用户手动挪了：按文件名找回来；找不到、又没打分没写问题的，记录也删掉
      const hit = byBase.get(path.basename(f));
      if (hit && !used.has(hit) && !claimed.has(hit)) { x.file = f = hit; used.add(hit); dirty = true; }
      else if (x.score != null || x.pick || x.notes || x.aiNotes) return true; // 打过分、挑过、写过问题的留着，免得白打
      else { dirty = true; return false; }
    }
    if (!found.has(f)) {
      // 旧的放法（outputs/ 顶层）：挪进这一版（这个动作）的文件夹
      if (/^outputs\/[^/]+$/.test(f) && (r.versions || []).some(v => v.id === x.version)) {
        x.file = f = moveInto(dir, f, runFolder(x.version, x.variant));
        found.set(f, { version: x.version, variant: x.variant || '' });
        dirty = true;
      } else { used.add(f); return true; }
    }
    const at = found.get(f);
    if (x.version !== at.version) { x.version = at.version; dirty = true; }
    if ((x.variant || '') !== at.variant) { if (at.variant) x.variant = at.variant; else delete x.variant; dirty = true; }
    used.add(f);
    return true;
  });
  // 文件夹里新放进来的图：记成新的出图（先不打分）；和已有出图内容一样的跳过
  const fresh = [...found.keys()].filter(f => !used.has(f))
    .map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => a.t - b.t);
  let runSizes = null; // 已有出图的大小，用到才看一次
  for (const { f, t } of fresh) {
    // 和已有出图内容一样的跳过。先比大小，大小一样再比整张 md5（按修改时间缓存），
    // 这样文件夹里留着的重复图不会每次读 ArtLoom 都整张读一遍
    const abs = path.join(dir, f), size = fs.statSync(abs).size;
    runSizes ||= r.runs.map(x => { const g = inside(dir, x.file || ''); try { return g ? { g, size: fs.statSync(g).size } : null; } catch { return null; } }).filter(Boolean);
    if (runSizes.some(x => x.size === size && fullHash(x.g) === fullHash(abs))) continue;
    const buf = fs.readFileSync(abs);
    const at = found.get(f);
    const run = { id: nextRunId(r), version: at.version, date: localDay(new Date(t)), file: f, score: null, notes: '' };
    if (at.variant) run.variant = at.variant;
    attachGen(r, run, buf);
    r.runs.push(run);
    dirty = true;
  }
  return dirty;
}

// 整理卡片要把所有文件夹都看一遍（几百毫秒），data 里没动过就不用再整理。
// 用 fs.watch 盯着 data（不管 .cache、.chat 这些点开头的），有变化才记一笔；盯不了就每次都整理
// 只动了某几个配方文件夹里的东西（打分、拖进一张图、往出图文件夹里放图）就只整理那几个配方：
// 打一个分不用把所有卡片、所有配方都再看一遍。别的地方动了（卡片、模型、说不清是哪）还是全部整理
let tidyDirty = true, tidyWatching = false;
export const markTidyDirty = () => { tidyDirty = true; };
const tidyRecipes = new Set(); // 动过的配方文件夹名
try {
  fs.watch(DATA, { recursive: true }, (ev, name) => {
    const parts = name ? String(name).split(/[\\/]/) : [];
    if (parts.length && parts[0].startsWith('.')) return;
    // 配方文件夹自己的「改动」（里面有文件写进去时 Windows 也会报一次）只算这个配方；改名、新建、删掉配方文件夹还是全部整理
    if (parts[0] === 'recipes' && parts[1] && (parts.length >= 3 || ev === 'change')) tidyRecipes.add(parts[1]);
    else tidyDirty = true;
  }).on('error', () => { tidyWatching = false; });
  tidyWatching = true;
} catch { /* 这台机器不支持 recursive watch */ }
export function tidyIfChanged() {
  if (tidyWatching && !tidyDirty && !tidyRecipes.size) return;
  // 先清掉：整理时自己写的文件会再记一笔，下次再看一遍就稳定了
  const only = tidyWatching && !tidyDirty ? [...tidyRecipes] : null;
  tidyDirty = false; tidyRecipes.clear();
  try { tidyCards(only); } catch (e) { console.error('整理卡片时出错：', e.message); }
}

export function library() {
  tidyIfChanged();
  return {
    dataDir: DATA,
    views: VIEWS,
    // 3D 定稿带上编号（_openId），「打开」用
    characters: listKind('characters', 'character.json').map(c => Array.isArray(c.models) ? { ...c, models: c.models.map(m => ({ ...m, _openId: openId(`${c._dir}/${m.file}`) })) } : c),
    // 像素画风格（写了 pixel 的）带上现成的像素画要求提示词（_pixelPrompt），风格页显示、复制
    styles: listStyles().map(withPixelPrompt),
    // 每张出图带上 _off：和这一版对不上的参数（平均分不算，页面上标出来；comfy-overrides.mjs 的 runMismatch；LoRA 不比，按它分组）
    recipes: withRunChecks(listKind('recipes', 'recipe.json')),
    // 出图方案带上组成（_parts：底模、LoRA、label「NoobAI-XL 1.1 + 像素 LoRA 0.75」，在线模型是 null）
    // 和文生图时挂的 LoRA（_loras：[{ file, strength }]，平均分按模型 + LoRA 分组时认「照方案出的」那组，model-ref.js 的 howGroups）
    // 和提示词写法（_promptStyle：没启用的模型不在出图模型列表里，配方页要认得它的提示词能不能给别的模型用）
    models: ((files, tools) => listModels().map(m => ({ ...m, _parts: partsView(m, files), _loras: defaultLoras(m, files), _promptStyle: m._error ? '' : promptStyleOf(m, tools) })))(listModelFiles(DATA), listTools(DATA)),
    // 模型文件（底模、LoRA、VAE……，app/schemes.mjs）和文件类型的叫法
    modelFiles: listModelFiles(DATA),
    fileTypes: FILE_TYPES,
    // 出图工具（本地 / 在线两大类，见 app/tools.mjs）：模型页按它分组，新建配方时选
    tools: listTools(DATA),
    kinds: MODEL_KINDS,
    // 在线接口的模型（<接口>:<模型>）叫什么：出图记录、草稿里显示名字用（model-ref.js 的 modelLabel）
    apiModels: listProviders(DATA).flatMap(p => [...p.models, ...videoModels(p), ...models3d(p), ...rigsOf(p)].map(m => ({ id: `${p.id}:${m.id}`, name: m.name || m.id, provider: p.name }))),
    // 操作（修手、修脸……）的名字和说明；每个模型能做哪些写在模型档案的 operations 里
    operations: Object.fromEntries(Object.entries(OPERATIONS).map(([id, o]) => [id, { name: o.name, input: o.input, region: o.region || null, hint: o.hint }])),
    favorites: readFavs().filter(f => { const a = resolveData(f.path); return a && fs.existsSync(a); }),
    // 转像素用的转换器（可选的 img-inspect skill 的 look.py）找没找到：没找到时转换配方的「转换」变灰，悬停说怎么装
    pixelTool: (({ path: p }) => ({ found: !!p, ...(p ? {} : { hint: LOOK_MISSING }) }))(lookPy()),
    // 转换配方：新建时的模板、步骤类型（app/convert.mjs）
    convertTemplates: listTemplates().map(({ id, name, hint, summary, steps }) => ({ id, name, hint, summary, steps })),
    convertSteps: Object.fromEntries(Object.entries(STEP_TYPES).map(([id, t]) => [id, { name: t.name, local: t.local, hint: t.hint }])),
    outlines: OUTLINES,
  };
}
function withPixelPrompt(s) {
  if (!s.pixel || s._error) return s;
  try { return { ...s, _pixelPrompt: pixelPrompt(s.pixel) }; } catch { return s; }
}

export function recipePath(id) {
  const p = inside(path.join(DATA, 'recipes'), path.join(id, 'recipe.json'));
  if (!p || !fs.existsSync(p)) throw Object.assign(new Error('找不到这个配方'), { code: 404 });
  return p;
}

export function clampScore(s) {
  if (s == null || s === '') return null; // 没打分
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.min(10, Math.max(0, Math.round(n))); // 满分 10 分，只打整数（很早的旧记录是 0～5、步长 0.5，已经乘 2 换算过）
}

// 挑图（chat-first ②）：一批出好的图里挑「最好」「不要」，没点的算「一般」。run.pick = best | ok | drop，不写 = 没挑过。
// 平均分怎么折算在页面的 core.js（PICK_SCORE）；这里只管存
export const PICKS = ['best', 'ok', 'drop'];
// 一批：本地出图记在 run.comfy.batch，即梦（runs/from-drafts 那一次）记在 run.batch；拖进来、手放的图不算哪一批
export const runBatch = x => x?.comfy?.batch || x?.batch || '';
// 改一张的挑选：pick 是 null 就去掉。这一批第一次挑时，同一批没挑过的记成 ok（在一批里点了第一下，这一批就算挑过了）
// 返回改了的出图（这张在前）
export function setRunPick(r, x, pick) {
  if (pick == null || pick === '') { delete x.pick; return [x]; }
  if (!PICKS.includes(pick)) throw new Error('挑选只能是 best、ok、drop');
  const b = runBatch(x), same = b ? (r.runs || []).filter(y => y !== x && runBatch(y) === b) : [];
  const first = !x.pick && !same.some(y => y.pick);
  x.pick = pick;
  const also = first ? same.filter(y => !y.pick) : [];
  for (const y of also) y.pick = 'ok';
  return [x, ...also];
}

// ---- 这一版的默认出法 v.draw（chat-first ③，docs/design/chat-first.md 第三节 3）----
// { model: 档案 id, loras: [{ file, strength }]（空 = 不挂 LoRA）, params?: { count, ratio, resolution }, from?: 哪张图让它成了默认 }
// 页面、出图提议读它的地方在 app/public/model-ref.js（versionHowOf、versionDrawOf）
export function cleanDraw(d) {
  if (!d || typeof d !== 'object' || !d.model) return null;
  const out = { model: String(d.model).slice(0, 120), loras: [] };
  for (const l of Array.isArray(d.loras) ? d.loras : []) {
    const s = Number(l?.strength);
    if (l?.file && Number.isFinite(s) && s !== 0) out.loras.push({ file: String(l.file).slice(0, 120), strength: Math.round(s * 100) / 100 });
  }
  const p = d.params && typeof d.params === 'object' ? d.params : {}, params = {};
  const n = parseInt(p.count, 10);
  if (n >= 1) params.count = Math.min(4, n);
  if (/^\d{1,2}:\d{1,2}$/.test(String(p.ratio ?? ''))) params.ratio = String(p.ratio);
  if (/^\d(\.\d)?K$/i.test(String(p.resolution ?? ''))) params.resolution = String(p.resolution).toUpperCase();
  if (Object.keys(params).length) out.params = params;
  if (d.from) out.from = String(d.from).slice(0, 40);
  return out;
}
// 认出法分组要的模型档案（带方案现在挂的 LoRA，_loras），和 library() 给页面的一样
export const howProfiles = () => (files => listModels().filter(m => !m._error).map(m => ({ ...m, _loras: defaultLoras(m, files) })))(listModelFiles(DATA));
// 从一张出图推出默认出法：它那组的模型 + LoRA（修手修脸这类后续按原图），张数 = 那一批出了几张，比例、分辨率照它出图时的。
// 转换配方的版本、认不出模型的图返回 null
export function drawFromRun(r, x, profiles) {
  const v = (r.versions || []).find(y => y.id === x?.version);
  if (!v || Array.isArray(v.steps)) return null;
  let root = x;
  for (let i = 0; i < 8 && root.from; i++) { const up = (r.runs || []).find(y => y.id === root.from); if (!up) break; root = up; }
  const how = runGroupHow(root, v, profiles);
  if (!how.model) return null;
  const b = runBatch(root), count = b ? (r.runs || []).filter(y => !y.from && runBatch(y) === b).length : 0;
  const p = root.how?.params || {};
  return cleanDraw({ model: how.model, loras: how.loras, params: { count, ratio: p.ratio, resolution: p.resolution }, from: x.id });
}
// 挑了「最好」之后：这一版还没有默认就记这张那组（{ set: true, prev: null }）；已经有了、这张是另一组，回 { other: true } 让页面给按钮
export function drawAfterBest(r, x, profiles) {
  const v = (r.versions || []).find(y => y.id === x.version), d = v && drawFromRun(r, x, profiles);
  if (!d) return null;
  if (!v.draw) { v.draw = d; return { set: true }; }
  return howKey(versionHowOf(v, profiles)) === howKey(d) ? null : { other: true, from: x.id };
}


// 草稿（出图命令出的图，drafts/…）收进这一版的出图记录：{ files: [相对数据文件夹的路径], version, variant?, model?, how? }
// 复制一份进配方（草稿留着），一张一张记，内容一样的跳过；这一次记进来的算一批（挑图用）
export function addDraftRuns(id, b) {
  const files = (Array.isArray(b.files) ? b.files : []).map(x => { const f = draftFile(DATA, x); if (!f || !fs.existsSync(f)) throw new Error('找不到这张作品：' + x); return f; });
  if (!files.length) throw new Error('没有要记的图');
  const batch = 'd' + Date.now().toString(36);
  return files.map(f => {
    const r = addRecipeRun(id, { version: b.version, variant: b.variant, model: b.model, how: b.how, batch, filename: path.basename(f), data: fs.readFileSync(f) });
    noteSaved(f, `recipes/${id}/${(r.run || r).id}`);
    return r;
  });
}

// 存一张出图进配方的出图记录：{ version, variant?, model?, score?, notes?, filename, data（Buffer）}。上传、即梦出好的图都走这里
export function addRecipeRun(id, b) {
  const p = recipePath(id);
  const r = readJson(p);
  if (!r.versions?.some(v => v.id === b.version)) throw new Error('没有这个版本：' + b.version);
  const ext = path.extname(b.filename || '').toLowerCase();
  if (!IMAGE_EXT.has(ext)) throw new Error('只能存 png、jpg、webp、gif 图片');
  const data = b.data;
  r.runs ||= [];
  // 内容一样的出图已经记过了（哪怕名字不同）：不再存第二份
  const same = sameRun(path.dirname(p), r, data);
  if (same) return { duplicate: true, run: same };
  // 存进 outputs/<版本>/<动作>/，保留原文件名，重名加后缀
  const folder = runFolder(b.version, b.variant);
  const outDir = path.join(path.dirname(p), folder);
  fs.mkdirSync(outDir, { recursive: true });
  const stem = safeName(path.basename(b.filename || 'image', path.extname(b.filename || '')));
  let fname = stem + ext;
  for (let k = 2; fs.existsSync(path.join(outDir, fname)); k++) fname = `${stem}-${k}${ext}`;
  fs.writeFileSync(path.join(outDir, fname), data);
  const run = { id: nextRunId(r), version: b.version, date: localDay(), file: `${folder}/${fname}`,
    score: clampScore(b.score), notes: String(b.notes || '') };
  if (b.model) run.model = String(b.model); // 实际用的模型；和这一版设置里的一样就不写
  if (b.variant) run.variant = String(b.variant); // 一版里用的哪个动作（extras 里的名字）；主提示词不写
  if (b.batch) run.batch = String(b.batch); // 同一次记进来的（即梦出的一批）：挑图按它分批
  const how = cleanHow(b.how); // 出图条出的：模型、LoRA、参数（拖进来、手放的图没有）
  if (how) run.how = how;
  attachGen(r, run, data); // 文件里带着出图参数的（ComfyUI 等），记下来；切到的模型标签优先
  r.runs.push(run);
  // 记录没写成：图也拿掉，不然下次整理会把它补记成一张没有批次、没有评语的
  try { writeJsonAtomic(p, r); } catch (e) { fs.rmSync(path.join(outDir, fname), { force: true }); throw e; }
  return run;
}

