// 配方簿本机小应用：零依赖 Node 服务器。
// 读 data/ 下的角色、风格、配方 JSON，提供网页界面和少量写接口（存出图、改打分、改名、管参考图）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createChat, PROVIDERS } from './chat.mjs';
import { genMeta } from './genmeta.mjs';
import { gridThumb, gridThumbFresh } from './thumbs.mjs';
import { DEFAULT_URL as COMFY_URL, FIELDS as WF_FIELDS, comfyStatus, comfyUpload, comfyRun, readWorkflow, listWorkflows, saveWorkflow, workflowId,
  parseWorkflowText, detectMapping, mappingCandidates, buildGraph, objectInfo, samplerChoices, checkWorkflow, problemText, detectComfyHome, isComfyHome, findWorkflow, stripLoras } from './comfy.mjs';
import { listModelFiles, withBase, schemeStack, schemeParts, matchScheme, FILE_TYPES, fileByRef, parseLoraOverrides, scanModels, installState, hashFile, fileIdFor, fileEntryFrom } from './schemes.mjs';
import { comfyDefaults, parseOverrides, editedFields, seedFor, promptChangeText, FIELD_NAMES, runMismatch } from './comfy-overrides.mjs';
import { OPERATIONS, refOf, opDetail, faceRefOf } from './operations.mjs';
import { normPixel, pixelPrompt, findLookPy, LOOK_MISSING, OUTLINES, CUT_BG_TOL } from './pixel.mjs';
import { STEP_TYPES, normSteps, aiStepOf, aiRefs, reusableRun, listTemplates, stepsFromTemplate, nextVersionId, today, readConvert as readConvertAt,
  addSourceTo, runLocalSteps, saveConvertRun, retryConvertRun } from './convert.mjs';
import { loraCandidates, exportNames, makeZip, writeFolder, lookOfVersion } from './lora.mjs';
import { fixViewByNote, viewFromNote } from './views.mjs';
import { sheetPlan, toRefSyntax, EXPRESSIONS } from './sheets.mjs';
import { jimengModels, parseJimengModels } from './jimeng-models.mjs';
import { resolveDataDir, layeredFiles, layeredPath, DEFAULTS, createdDataDirs } from './datadir.mjs';
import { listTools, kindOf, MODEL_KINDS } from './tools.mjs';
import { codeVersion, compareVersions, backendFilesChanged } from './version.mjs';
import { siteWindows } from './site-windows.mjs';
import { search as civitaiSearch, modelDetail as civitaiModel, installFile as civitaiInstall, apiKeyFrom, archOf, FOLDER_TYPE, TYPES as CIVITAI_TYPES } from './civitai.mjs';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
// 用户数据在数据文件夹里（app/datadir.mjs：RECIPE_DATA → settings.local.json 的 dataDir → 项目的 data/）；默认的 data/ 没有就建好，写了的找不到就报错退出
let DATA;
try { DATA = resolveDataDir({ create: true }); } catch (e) { console.error('配方簿打不开：' + e.message); process.exit(1); }
const PUBLIC = path.join(APP_DIR, 'public');
const PORT = Number(process.env.PORT || 4567);
// 启动时的代码版本（app/version.mjs）：页面问 /api/version 时比一下现在磁盘上的，有更新就在顶栏提示
const BOOT = codeVersion(APP_DIR);
const STARTED_AT = Date.now();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

// 只允许访问 base 目录里面的路径
function inside(base, rel) {
  const p = path.resolve(base, rel);
  return p === base || p.startsWith(base + path.sep) ? p : null;
}

// JSON 里来的相对路径（run.file、ref.file、造型的 folder：AI 也会直接改这些 JSON）：
// 必须落在 base 里面，不然报错，绝不拿去挪文件、建文件夹
function within(base, rel) {
  const p = inside(path.resolve(base), String(rel ?? ''));
  if (!p) throw new Error('路径不对，没有处理：' + rel);
  return p;
}

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }

// 先写临时文件再改名，写到一半断电也不会留下半个 JSON
function writeJsonAtomic(p, obj) {
  const tmp = p + '.tmp', text = JSON.stringify(obj, null, 2) + '\n';
  let prev = null;
  if (onJsonWrite) try { prev = fs.readFileSync(p, 'utf8'); } catch { /* 新文件 */ }
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, p);
  onJsonWrite?.(p, prev, text);
}
// 页面写 JSON 时通知「问 AI」（chat.noteWrite）：AI 说话期间用户在页面上的改动，撤销 AI 那句时要保留
let onJsonWrite = null;

// ---- 收藏：data/favorites.json，{ files: [{ path, at, auto? }] }，path 是 data 里的相对路径（和图片地址 /data/ 后面一样）
// auto：设成桌面背景、放进壁纸文件夹、设为封面时自动收藏的。小应用挪图、改名时跟着改路径
const FAV = path.join(DATA, 'favorites.json');
const readFavs = () => { try { return readJson(FAV).files || []; } catch { return []; } };
const writeFavs = list => writeJsonAtomic(FAV, { files: list });
const relData = abs => path.relative(DATA, abs).split(path.sep).join('/');
function favMoved(fromAbs, toAbs) {
  const from = relData(fromAbs), to = relData(toAbs);
  const list = readFavs(), x = list.find(f => f.path === from);
  if (x) { x.path = to; writeFavs(list); }
}
function setFav(rel, on, auto = false) {
  rel = String(rel || '');
  const abs = resolveData(rel);
  if (!abs || !fs.existsSync(abs)) throw new Error('找不到这张图');
  let list = readFavs();
  const had = list.some(f => f.path === rel);
  if (on && !had) list.push({ path: rel, at: new Date().toISOString(), ...(auto ? { auto: true } : {}) });
  if (!on) list = list.filter(f => f.path !== rel);
  if (on !== had) writeFavs(list);
  return { path: rel, on, added: on && !had };
}

const KINDS = { characters: 'character.json', styles: 'style.json' };
const FOLDER = '@folder/'; // 关联文件夹里的图，在 data 路径里写成 <kind>/<id>/@folder/<文件名>

// 数据文件夹里的卡片（改卡片都用它）。内置风格只在代码里、数据文件夹里没有：不让改，告诉用户先复制一份
function cardPath(kind, id) {
  if (!KINDS[kind]) throw Object.assign(new Error('没有这种卡片：' + kind), { code: 404 });
  const p = inside(path.join(DATA, kind), path.join(id, KINDS[kind]));
  if (p && fs.existsSync(p)) return p;
  if (kind === 'styles' && builtinStylePath(id)) throw new Error(BUILTIN_READONLY);
  throw Object.assign(new Error('找不到这张卡片'), { code: 404 });
}
// 只读的时候：数据文件夹里没有就看内置风格
function cardReadPath(kind, id) {
  try { return cardPath(kind, id); }
  catch (e) { const b = kind === 'styles' && builtinStylePath(id); if (b) return b; throw e; }
}

// ---- 内置风格：随代码发的几种常用画风，在 app/defaults/styles/<id>/style.json，只有文字、没有参考图 ----
// 数据文件夹的 styles/ 里同 id 的优先（和模型档案一样）；内置的只读，要改就先复制一份到数据文件夹（POST /api/styles/:id/copy），id 不变，用到它的配方照常用
const BUILTIN_STYLES = path.join(DEFAULTS, 'styles');
const BUILTIN_READONLY = '这是内置风格，不能直接改：先点「复制一份来改」，复制到你的数据文件夹里再改';
function builtinStylePath(id) {
  const p = inside(BUILTIN_STYLES, path.join(String(id), 'style.json'));
  return p && fs.existsSync(p) ? p : null;
}
function builtinStyleIds() {
  if (!fs.existsSync(BUILTIN_STYLES)) return [];
  return fs.readdirSync(BUILTIN_STYLES).filter(n => fs.existsSync(path.join(BUILTIN_STYLES, n, 'style.json')));
}
// 风格列表 = 数据文件夹里的 + 数据文件夹里没有同 id 的内置风格（_builtin）；数据文件夹里那份是内置风格复制来的，标 _builtinCopy
function listStyles() {
  const own = listKind('styles', 'style.json');
  const ids = new Set(own.map(s => s._dir.split('/')[1]));
  const builtin = new Set(builtinStyleIds());
  for (const s of own) if (builtin.has(s._dir.split('/')[1])) s._builtinCopy = true;
  for (const id of builtin) {
    if (ids.has(id)) continue;
    try { own.push({ ...readJson(path.join(BUILTIN_STYLES, id, 'style.json')), id, refs: [], _dir: `styles/${id}`, _builtin: true }); }
    catch (e) { own.push({ id, name: id, _dir: `styles/${id}`, _builtin: true, _error: `内置风格 ${id} 读不出来：${e.message}` }); }
  }
  return own;
}
const listCards = kind => kind === 'styles' ? listStyles() : listKind(kind, KINDS[kind]);
// 把内置风格复制到数据文件夹（id 不变），返回复制好的卡片
function copyBuiltinStyle(id) {
  const src = builtinStylePath(id);
  if (!src) throw Object.assign(new Error('没有这个内置风格：' + id), { code: 404 });
  const dir = inside(path.join(DATA, 'styles'), String(id));
  if (fs.existsSync(path.join(dir, 'style.json'))) throw new Error('数据文件夹里已经有这个风格了，直接改那份');
  const c = { ...readJson(src), id, refs: [], analyzedRefs: [] };
  fs.mkdirSync(path.join(dir, 'refs'), { recursive: true });
  writeJsonAtomic(path.join(dir, 'style.json'), c);
  return c;
}

const byName = (a, b) => a.localeCompare(b, 'zh-CN', { numeric: true });
// 文件夹里的图片（只看这一层，按文件名排）
function folderImages(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isFile() && IMAGE_EXT.has(path.extname(d.name).toLowerCase()))
    .map(d => d.name).sort(byName);
}
function subFolders(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.') && d.name !== '_deleted').map(d => d.name).sort(byName);
}

// 判断两张图是不是同一张：大小 + 前 64KB 的 md5（按修改时间缓存，不用每次读）
const keyCache = new Map();
function fileKey(p) {
  try {
    const st = fs.statSync(p);
    const hit = keyCache.get(p);
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.key;
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(Math.min(65536, st.size));
    fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    const key = `${st.size}:${crypto.createHash('md5').update(buf).digest('hex')}`;
    keyCache.set(p, { mtime: st.mtimeMs, size: st.size, key });
    return key;
  } catch { return null; }
}
// 整张图的 md5（上传查重用，比 fileKey 严格；同样按修改时间缓存）
const fullCache = new Map();
function fullHash(p) {
  try {
    const st = fs.statSync(p);
    const hit = fullCache.get(p);
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.key;
    const key = crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
    fullCache.set(p, { mtime: st.mtimeMs, size: st.size, key });
    return key;
  } catch { return null; }
}
// 卡片里有没有内容一模一样的图（refs/ 里的，加上关联文件夹里没被忽略的），有就返回它的 file
function findSameImage(c, cardDir, buf) {
  const key = crypto.createHash('md5').update(buf).digest('hex');
  const same = p => { try { return fs.statSync(p).size === buf.length && fullHash(p) === key; } catch { return false; } };
  for (const r of c.refs || []) if (same(path.join(cardDir, r.file))) return r.file;
  if (c.refFolder && fs.existsSync(c.refFolder)) {
    for (const n of folderImages(c.refFolder)) if (same(path.join(c.refFolder, n))) return FOLDER + n;
    const ignored = new Set(c.ignoreFolders || []);
    for (const sub of subFolders(c.refFolder)) {
      if (ignored.has(sub)) continue;
      for (const n of folderImages(path.join(c.refFolder, sub))) if (same(path.join(c.refFolder, sub, n))) return `${FOLDER}${sub}/${n}`;
    }
  }
  return null;
}
// 造型对应关联文件夹里的哪个子文件夹：linkFolder（没写就和 refs/ 里的 folder 同名）
const linkOf = l => l.linkFolder ?? l.folder;

// 关联文件夹：顶层的图是「共用」；子文件夹（一层）按造型的 linkFolder 对到造型，ignoreFolders 里的不看
function withFolder(card) {
  if (!card.refFolder) return card;
  try {
    if (!fs.statSync(card.refFolder).isDirectory()) throw new Error('不是文件夹');
    const notes = card.refFolderNotes || {};
    const ignored = new Set(card.ignoreFolders || []);
    const lookOf = Object.fromEntries((card.looks || []).filter(l => linkOf(l)).map(l => [linkOf(l), l.id]));
    // 内容一样的图已经在 refs/ 里了（可能改过名），文件夹里那张就不再显示一遍
    const cardDir = path.join(DATA, card._dir || '');
    const uploaded = new Set((card.refs || []).map(r => fileKey(path.join(cardDir, r.file))).filter(Boolean));
    const dupIn = dir => n => uploaded.has(fileKey(path.join(dir, n)));
    card._folderRefs = folderImages(card.refFolder).filter(n => !dupIn(card.refFolder)(n)).map(n => ({ file: FOLDER + n, note: notes[n] || '', look: null }));
    card._folders = [];
    for (const sub of subFolders(card.refFolder)) {
      const imgs = ignored.has(sub) ? folderImages(path.join(card.refFolder, sub)) : folderImages(path.join(card.refFolder, sub)).filter(n => !dupIn(path.join(card.refFolder, sub))(n));
      card._folders.push({ name: sub, count: imgs.length, look: lookOf[sub] || null, ignored: ignored.has(sub) });
      if (ignored.has(sub)) continue;
      for (const n of imgs) card._folderRefs.push({ file: `${FOLDER}${sub}/${n}`, note: notes[`${sub}/${n}`] || '', look: lookOf[sub] || null, sub });
    }
  } catch (e) { card._folderRefs = []; card._folders = []; card._folderError = `关联的文件夹打不开：${e.code === 'ENOENT' ? '不存在' : e.message}`; }
  return card;
}

// 关联整个角色文件夹时，按子文件夹名自动建造型：带「素体」的是素体；外部参考、归档、9x 开头的默认不用
const IGNORE_FOLDER = /外部|归档|archive|^9\d/i;
function autoLooks(c) {
  if (!c.refFolder || !fs.existsSync(c.refFolder)) return;
  c.looks ||= [];
  c.ignoreFolders ||= [];
  for (const sub of subFolders(c.refFolder)) {
    if (c.looks.some(l => linkOf(l) === sub) || c.ignoreFolders.includes(sub)) continue;
    if (IGNORE_FOLDER.test(sub)) { c.ignoreFolders.push(sub); continue; }
    const name = sub.replace(/^\d+[-_ .、]*/, '') || sub;
    // 已经有同名（或同英文名）的造型、还没对应关联子文件夹：直接接上，不重复建
    // 还没对上关联文件夹里任何子文件夹的造型
    const free = l => !l.linkFolder && !subFolders(c.refFolder).includes(linkOf(l));
    const same = c.looks.find(l => free(l) && (l.name === name || lookSlug(l) === lookSlug({ name })));
    if (same) { same.linkFolder = sub; continue; }
    c.looks.push({ id: uniqueLookId(c, name), name, kind: /素体|base|body/i.test(sub) ? 'base' : 'outfit', folder: safeName(name), linkFolder: sub, outfit: '', promptBlock: '', pitfalls: [] });
  }
  if (!c.ignoreFolders.length) delete c.ignoreFolders;
}
function uniqueLookId(c, name) {
  const base = safeName(name).replace(/\s+/g, '-');
  let id = base, i = 2;
  while ((c.looks || []).some(l => l.id === id)) id = `${base}-${i++}`;
  return id;
}

// data 里的相对路径 → 磁盘路径；@folder 路径指到卡片关联的文件夹（可以带一层子文件夹）
function resolveData(rel) {
  const m = /^(characters|styles)\/([^/]+)\/@folder(?:\/(.+))?$/.exec(rel);
  if (!m) return inside(DATA, rel);
  try {
    const card = readJson(cardReadPath(m[1], m[2]));
    if (!card.refFolder) return null;
    const root = path.resolve(card.refFolder);
    if (!m[3]) return root; // 文件夹本身（给“打开文件夹”用）
    const parts = m[3].split('/');
    if (parts.length > 2 || parts.some(s => !s || s === '..' || s === '.')) return null;
    if (parts.length === 1 && !IMAGE_EXT.has(path.extname(parts[0]).toLowerCase())) {
      const p = inside(root, parts[0]); // 子文件夹本身
      return p && fs.existsSync(p) && fs.statSync(p).isDirectory() ? p : null;
    }
    if (!IMAGE_EXT.has(path.extname(parts.at(-1)).toLowerCase())) return null;
    return inside(root, parts.join(path.sep));
  } catch { return null; }
}

function listKind(dir, file) {
  const base = path.join(DATA, dir);
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const name of fs.readdirSync(base)) {
    const p = path.join(base, name, file);
    if (!fs.existsSync(p)) continue;
    try { out.push(withViews(withFolder({ ...readJson(p), _dir: `${dir}/${name}` }))); }
    catch (e) { out.push({ id: name, name, _dir: `${dir}/${name}`, _error: `${file} 读不出来：${e.message}` }); }
  }
  return out;
}

// 角色参考图的图类给页面用（「设定图」按它找三视图、素体）：写了 view 的按 view，没写的按文件名认、说明纠正，文件名认不出再看说明。
// 只放在 _view 里，不写回卡片
function refView(r) {
  if (VIEW_IDS.has(r.view)) return r.view;
  return fixViewByNote(inferView(path.basename(r.file)), r.note) || viewFromNote(r.note) || null;
}
function withViews(card) {
  if (!card.looks) return card; // 只有角色有造型
  for (const r of [...(card.refs || []), ...(card._folderRefs || [])]) r._view = refView(r);
  return card;
}

// 模型档案：<id>.json，一个模型一个文件（能力、限制、已知的坑）。默认的在 app/defaults/models，数据文件夹的 models/ 里同名的盖过它
// 每个模型带上 _kind（local 本地 / online 在线，见 app/tools.mjs）
function listModels() {
  const out = [], tools = listTools(DATA);
  for (const { name: n, file, from } of layeredFiles(DATA, 'models')) {
    try { const m = readJson(file); out.push({ id: path.basename(n, '.json'), ...m, _kind: kindOf(m, tools), _from: from }); }
    catch (e) { out.push({ id: path.basename(n, '.json'), name: n, _from: from, _error: `${n} 读不出来：${e.message}` }); }
  }
  return withBase(out); // 出图方案可以写 basedOn：没写的栏沿用那个方案（app/schemes.mjs）
}
// 出图方案的组成（底模、LoRA、别的文件，见 app/schemes.mjs 的 schemeParts）：给页面的简化版
function partsView(m, files = listModelFiles(DATA)) {
  let p;
  try { p = schemeParts(m, files, loadWorkflow); } catch (e) { return { error: e.message }; }
  if (!p) return null;
  const f = x => x && ({ id: x.id, name: x.name, short: x.short, type: x.type });
  return { label: p.label, base: f(p.base), loras: p.loras.map(l => ({ ...f(l.file), strength: l.strength, from: l.from })), others: p.others.map(f), unknown: p.unknown, workflows: p.workflows, ...(p.error ? { error: p.error } : {}) };
}

// 出图里读到的参数（ComfyUI / A1111 / Forge 写进 PNG 的）记到 run.gen；用的底模在模型档案里有（别名里写了 checkpoint 文件名）就记成那个模型
function attachGen(r, run, buf) {
  let g = null;
  try { g = genMeta(buf); } catch { /* 读不出来就算了 */ }
  if (!g) return;
  run.gen = g;
  if (run.model || !g.checkpoint) return;
  const norm = t => String(t || '').toLowerCase().replace(/\s+/g, '');
  // 先按底模 + LoRA 组合对出图方案（NoobAI 和 NoobAI + 像素 LoRA 底模一样，靠 LoRA 分）；对不上再按档案的别名
  let prof = null;
  try { prof = matchScheme(g, listModels(), listModelFiles(DATA), loadWorkflow)?.scheme; } catch { /* 对不上就按别名 */ }
  prof ||= listModels().find(m => [m.name, m.id, ...(m.aliases || [])].some(a => norm(a) === norm(g.checkpoint)));
  const model = prof ? prof.name : g.checkpoint;
  const def = (r.versions || []).find(v => v.id === run.version)?.settings?.['模型'];
  if (norm(model) !== norm(def)) run.model = model;
}

// 配方名 = 角色名 × 风格名；改名后把所有配方 JSON 里的 name 同步过去
function syncRecipeNames() {
  const base = path.join(DATA, 'recipes');
  if (!fs.existsSync(base)) return;
  const names = {};
  for (const kind of Object.keys(KINDS)) for (const c of listCards(kind)) names[`${kind}/${c.id}`] = c.name;
  for (const d of fs.readdirSync(base)) {
    const p = path.join(base, d, 'recipe.json');
    if (!fs.existsSync(p)) continue;
    try {
      const r = readJson(p);
      if (r.kind === 'convert') continue; // 转换配方的名字是用户起的，不拼「角色 × 风格」
      const name = `${names['characters/' + r.character] ?? r.character} × ${names['styles/' + r.style] ?? r.style}`;
      if (r.name !== name) { r.name = name; writeJsonAtomic(p, r); }
    } catch { /* 读不出来的配方留给页面报错 */ }
  }
}

// 文件名里去掉 Windows 不允许的字符
const safeName = s => String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'image';

// Windows 上弹出“选择文件夹”窗口；别的系统不支持，返回 null 让页面改成手填
function pickFolder(desc = '选择存放参考图的文件夹') {
  if (process.platform !== 'win32') return Promise.resolve({ path: null, unsupported: true });
  const ps = `Add-Type -AssemblyName System.Windows.Forms
$o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true; ShowInTaskbar=$false; WindowState='Minimized'}
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = '${String(desc).replace(/'/g, "''").slice(0, 80)}'
if ($d.ShowDialog($o) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Write($d.SelectedPath) }`;
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { windowsHide: true });
    let out = ''; p.stdout.on('data', c => out += c);
    p.on('error', reject);
    p.on('close', () => resolve({ path: out.trim() || null }));
  });
}

// ---- 角色的上传图按造型分子文件夹：refs/ 顶层是共用，refs/<造型的 folder>/ 是那个造型 ----
const lookFolder = l => safeName(l.folder || l.name); // 造型文件夹只能是 refs/ 下面一层，名字里的 / \ .. 一律去掉
const subOf = rel => /^refs\/([^/]+)\/[^/]+$/.exec(rel)?.[1] ?? (/^refs\/[^/]+$/.test(rel) ? '' : null);

// 配方里对这张角色卡图片的引用：旧路径 → 新路径（路径相对卡片文件夹，比如 refs/x.png）
function rewriteRecipeRefs(kind, id, map) {
  const dir = path.join(DATA, 'recipes');
  if (!fs.existsSync(dir) || !Object.keys(map).length) return;
  const pre = `${kind}/${id}/`;
  for (const rd of fs.readdirSync(dir)) {
    const rp = path.join(dir, rd, 'recipe.json');
    if (!fs.existsSync(rp)) continue;
    try {
      const r = readJson(rp);
      let changed = false;
      for (const v of r.versions || []) for (const u of v.uploads || []) {
        const rel = u.file?.startsWith(pre) ? u.file.slice(pre.length) : null;
        if (rel && map[rel]) { u.file = pre + map[rel]; changed = true; }
      }
      if (changed) writeJsonAtomic(rp, r);
    } catch { /* 读不出来的配方留给页面报错 */ }
  }
}
// 卡片自己的 refs / analyzedRefs 跟着改，再改配方
function applyRefMap(kind, id, c, map) {
  if (!Object.keys(map).length) return false;
  for (const r of c.refs || []) if (map[r.file]) r.file = map[r.file];
  if (c.analyzedRefs) c.analyzedRefs = c.analyzedRefs.map(f => map[f] || f);
  if (c.cover && map[c.cover]) c.cover = map[c.cover];
  rewriteRecipeRefs(kind, id, map);
  return true;
}
// 把一张上传图挪到 refs/<sub>/（sub 为空就是共用），返回新路径
function moveRefFile(cardDir, rel, sub) {
  const src = within(cardDir, rel);
  sub = sub ? safeName(sub) : '';
  const destDir = sub ? within(path.join(cardDir, 'refs'), sub) : path.join(cardDir, 'refs');
  fs.mkdirSync(destDir, { recursive: true });
  let name = path.basename(rel);
  if (fs.existsSync(path.join(destDir, name))) name = name.replace(/(\.[^.]+)$/, `-${Date.now().toString(36)}$1`);
  fs.renameSync(src, path.join(destDir, name));
  favMoved(src, path.join(destDir, name));
  return `refs/${sub ? sub + '/' : ''}${name}`;
}

// 理顺一张角色卡的上传图：文件所在的子文件夹决定它属于哪个造型
function tidyCharacterRefs(id, c) {
  const cardDir = path.join(DATA, 'characters', id);
  const root = path.join(cardDir, 'refs');
  let dirty = false;
  c.refs ||= [];
  for (const l of c.looks || []) if (l.folder !== lookFolder(l)) { l.folder = lookFolder(l); dirty = true; }
  fs.mkdirSync(root, { recursive: true });
  // refs/ 里有子文件夹但没有对应的造型：当成新造型（用户在资源管理器里新建的）
  for (const sub of subFolders(root)) {
    if ((c.looks || []).some(l => l.folder === sub)) continue;
    c.looks ||= [];
    c.looks.push({ id: uniqueLookId(c, sub.replace(/^\d+[-_ .、]*/, '') || sub), name: sub.replace(/^\d+[-_ .、]*/, '') || sub,
      kind: /素体|base|body/i.test(sub) ? 'base' : 'outfit', folder: sub, outfit: '', promptBlock: '', pitfalls: [] });
    dirty = true;
  }
  for (const l of c.looks || []) fs.mkdirSync(path.join(root, l.folder), { recursive: true });
  const lookBySub = Object.fromEntries((c.looks || []).map(l => [l.folder, l.id]));
  // 磁盘上的图：refs/ 顶层 + 每个造型子文件夹
  const onDisk = [...folderImages(root).map(n => `refs/${n}`)];
  for (const sub of subFolders(root)) for (const n of folderImages(path.join(root, sub))) onDisk.push(`refs/${sub}/${n}`);
  const byBase = {};
  for (const f of onDisk) byBase[path.basename(f)] ??= f;
  // 1. 文件被用户挪走了：按文件名找到新位置
  const found = {};
  for (const r of c.refs) if (!fs.existsSync(path.join(cardDir, r.file))) {
    const nf = byBase[path.basename(r.file)];
    if (nf && nf !== r.file && !c.refs.some(o => o.file === nf)) found[r.file] = nf;
  }
  if (applyRefMap('characters', id, c, found)) dirty = true;
  // 用户自己挪过的图：位置就是用户的意思，造型按新位置算（第 3 步），不能被第 2 步当成旧数据挪回去
  const userMoved = new Set(Object.values(found));
  for (const r of c.refs) if (userMoved.has(r.file) && subOf(r.file) === '') delete r.look;
  // 2. 旧数据：写了 look 但文件还在 refs/ 顶层 → 挪进造型文件夹
  const moved = {};
  for (const r of c.refs) {
    if (userMoved.has(r.file)) continue;
    const l = r.look && (c.looks || []).find(x => x.id === r.look);
    if (l && subOf(r.file) === '' && fs.existsSync(path.join(cardDir, r.file))) moved[r.file] = moveRefFile(cardDir, r.file, l.folder);
  }
  if (applyRefMap('characters', id, c, moved)) dirty = true;
  // 3. look 跟着所在文件夹走
  for (const r of c.refs) {
    const sub = subOf(r.file);
    const want = sub ? lookBySub[sub] : undefined;
    if ((r.look || undefined) !== want) { if (want) r.look = want; else delete r.look; dirty = true; }
  }
  // 4. 直接丢进来的图：补进 refs，算新图
  const known = new Set(c.refs.map(r => r.file));
  const loose = [...folderImages(root).map(n => `refs/${n}`), ...subFolders(root).flatMap(s => folderImages(path.join(root, s)).map(n => `refs/${s}/${n}`))].filter(f => !known.has(f));
  if (loose.length) {
    c.analyzedRefs ??= c.refs.map(r => r.file);
    for (const f of loose) { const sub = subOf(f); c.refs.push(sub && lookBySub[sub] ? { file: f, note: '', look: lookBySub[sub] } : { file: f, note: '' }); }
    dirty = true;
  }
  return dirty;
}

// 同名带编号的按编号排：x.png 算第 1 张，然后 x_02、x_03…（localeCompare 会把 x_02 排在 x.png 前面，改名后编号就乱了）
const numOf = f => Number(/_(\d+)\.[^.]+$/.exec(f)?.[1] || 1);
const stemOf = f => f.replace(/(_\d+)?\.[^.]+$/, '');
const byNumber = (a, b) => stemOf(a).localeCompare(stemOf(b)) || numOf(a) - numOf(b) || a.localeCompare(b);

// ---- 自动命名：文件夹 NN-<造型英文名>，图片 <角色英文名>_<造型英文名>_<图类>[_NN] ----
// 图类词表（整理文件名时用的图类）；页面上的下拉框也用它
const VIEWS = [
  ['portrait-front', '头像正面'], ['portrait-45', '头像斜侧 45°'], ['portrait-side', '头像侧面'], ['head-turnaround', '头部转面 / 三视图'],
  ['halfbody', '半身'], ['fullbody-front', '全身正面'], ['fullbody-45', '全身斜侧'], ['fullbody-side', '全身侧面'], ['fullbody-back', '全身背面'],
  ['body-turnaround', '全身三视图'], ['sheet', '设定表'], ['expressions', '表情表'], ['closeup', '局部特写'], ['outfit-flats', '衣服平铺'],
  ['scene', '场景图'], ['other', '其他'],
];
const VIEW_IDS = new Set(VIEWS.map(v => v[0]));
// 从现有文件名里认图类（用户自己的命名大多已经写了）
function inferView(name) {
  const n = name.toLowerCase();
  const rules = [
    [/head-turnaround|portrait-3view|3view/, 'head-turnaround'], [/body-turnaround/, 'body-turnaround'],
    [/portrait-45|45degreeview/, 'portrait-45'], [/portrait-side|profile/, 'portrait-side'], [/portrait-front|portrait(?!-)|face/, 'portrait-front'],
    [/fullbody-back|back(?![a-z])/, 'fullbody-back'], [/fullbody-45|45degree/, 'fullbody-45'], [/fullbody-(left|right|side)/, 'fullbody-side'],
    [/fullbody-front|fullbody/, 'fullbody-front'], [/halfbody|half-body|bust/, 'halfbody'], [/expressions?/, 'expressions'],
    [/outfit-flats|flats/, 'outfit-flats'], [/sheet/, 'sheet'], [/closeup|close-up|detail/, 'closeup'], [/scene/, 'scene'],
  ];
  return rules.find(([re]) => re.test(n))?.[1] || null;
}
const slugOf = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const LOOK_SLUGS = { 素体: 'base', 日常: 'daily', 日常装: 'daily', 便服: 'casual', 战斗: 'combat', 战斗装: 'combat', 战斗服: 'combat', 探索: 'explore',
  泳装: 'swimwear', 睡衣: 'pajamas', 校服: 'uniform', 礼服: 'formal', 冬装: 'winter', 夏装: 'summer', 默认造型: 'default' };
// 英文名：自己写的 → 常见造型名的翻译 → 名字本身是英文 → 造型 id 是英文 → base / look
function lookSlug(l) { return slugOf(l.slug) || LOOK_SLUGS[l.name] || slugOf(l.name) || slugOf(l.id) || (l.kind === 'base' ? 'base' : 'look'); }
function charSlug(c) { return slugOf(c.slug) || slugOf(c.id) || slugOf(c.name) || 'char'; }

// 算出「整理文件名」要做的事：每张上传图的 旧路径 → 新路径；文件夹的 旧名 → 新名；认不出图类的列为待定（只跟着文件夹挪，不改名）
function renamePlan(id, c) {
  const looks = [...(c.looks || [])].sort((a, b) => (a.kind === 'base' ? 0 : 1) - (b.kind === 'base' ? 0 : 1));
  const start = looks.some(l => l.kind === 'base') ? 0 : 1;
  const used = new Set(), folders = {}, slugs = {};
  looks.forEach((l, i) => {
    let s = lookSlug(l), name = `${String(i + start).padStart(2, '0')}-${s}`;
    for (let k = 2; used.has(name); k++) name = `${String(i + start).padStart(2, '0')}-${s}-${k}`;
    used.add(name); folders[l.id] = name; slugs[l.id] = s;
  });
  const who = charSlug(c);
  const items = (c.refs || []).map(r => {
    // 没手动选图类的：按文件名认，文件名和说明方向对不上时按说明（文件名写 back、说明写「全身正面」）
    const view = VIEW_IDS.has(r.view) ? r.view : fixViewByNote(inferView(path.basename(r.file)), r.note);
    let ext = path.extname(r.file).toLowerCase(); if (ext === '.jpeg') ext = '.jpg';
    const dir = r.look && folders[r.look] ? `refs/${folders[r.look]}` : 'refs';
    return { r, view, ext, dir, stem: view ? `${who}_${r.look ? slugs[r.look] : 'shared'}_${view}` : null };
  });
  // 同一个文件夹里同名的按顺序加 _02、_03；本来就叫这个名字的排前面，少改动
  const groups = {};
  for (const it of items) if (it.stem) (groups[`${it.dir}/${it.stem}`] ||= []).push(it);
  for (const list of Object.values(groups)) {
    list.sort((a, b) => (path.basename(a.r.file, path.extname(a.r.file)) === a.stem ? 0 : 1) - (path.basename(b.r.file, path.extname(b.r.file)) === b.stem ? 0 : 1) || byNumber(a.r.file, b.r.file));
    list.forEach((it, i) => { it.to = `${it.dir}/${it.stem}${i ? '_' + String(i + 1).padStart(2, '0') : ''}${it.ext}`; });
  }
  for (const it of items) if (!it.stem) it.to = `${it.dir}/${path.basename(it.r.file)}`;
  return {
    folders: looks.filter(l => l.folder !== folders[l.id]).map(l => ({ look: l.id, name: l.name, from: l.folder || '', to: folders[l.id] })),
    files: items.filter(it => it.to !== it.r.file).map(it => ({ from: it.r.file, to: it.to, pending: !it.stem, note: it.r.note || '' })),
    pending: items.filter(it => !it.stem).map(it => ({ file: it.r.file, note: it.r.note || '' })),
    newFolders: folders,
  };
}

// 按计划改名：先全部挪到临时名再挪到新名（避免 A→B、B→C 互相覆盖），然后改卡片、配方里的路径
function applyRenames(id, c) {
  const plan = renamePlan(id, c);
  const cardDir = path.join(DATA, 'characters', id);
  const refsDir = path.join(cardDir, 'refs');
  const hadSub = c.refFolder && fs.existsSync(c.refFolder) ? new Set(subFolders(c.refFolder)) : new Set();
  const moves = plan.files.filter(f => inside(cardDir, f.from) && inside(cardDir, f.to) && fs.existsSync(path.join(cardDir, f.from)));
  const tmp = moves.map((f, i) => {
    const t = path.join(refsDir, `.renaming-${Date.now().toString(36)}-${i}${path.extname(f.from)}`);
    fs.renameSync(within(cardDir, f.from), t);
    return t;
  });
  const map = {};
  moves.forEach((f, i) => {
    let to = f.to;
    fs.mkdirSync(path.join(cardDir, path.dirname(to)), { recursive: true });
    for (let k = 2; fs.existsSync(path.join(cardDir, to)); k++) to = f.to.replace(/(\.[^.]+)$/, `-${k}$1`);
    fs.renameSync(tmp[i], path.join(cardDir, to));
    favMoved(path.join(cardDir, f.from), path.join(cardDir, to));
    map[f.from] = to;
  });
  applyRefMap('characters', id, c, map);
  for (const l of c.looks || []) {
    const nf = plan.newFolders[l.id];
    if (!nf || nf === l.folder) continue;
    // 关联文件夹靠旧名对上的，记下来，不然改名后就对不上了
    if (l.linkFolder == null && hadSub.has(l.folder)) l.linkFolder = l.folder;
    const old = inside(refsDir, l.folder || '');
    if (l.folder && old && old !== refsDir && fs.existsSync(old) && !fs.readdirSync(old).length) fs.rmdirSync(old);
    l.folder = nf;
    fs.mkdirSync(path.join(refsDir, nf), { recursive: true });
  }
  // 旧文件夹挪空了就删掉（_deleted 不动）
  for (const sub of subFolders(refsDir)) {
    const p = path.join(refsDir, sub);
    if (!Object.values(plan.newFolders).includes(sub) && !fs.readdirSync(p).length) fs.rmdirSync(p);
  }
  return { renamed: Object.keys(map).length, folders: plan.folders.length };
}

// 用户在资源管理器里手动改过东西时，把数据理顺（只在有出入时写文件）：
// 1. 卡片文件夹被改名：id 跟着文件夹名走，配方里指向旧 id 和旧路径的地方一起改
// 2. 图片直接丢进了 refs/：补进 refs，算新图（等 Claude 分析）
// only：只整理这几个配方文件夹（卡片不看）；不给就全部整理
function tidyCards(only = null) {
  const recipesDir = path.join(DATA, 'recipes');
  if (!only) for (const [kind, file] of Object.entries(KINDS)) {
    const base = path.join(DATA, kind);
    if (!fs.existsSync(base)) continue;
    const dirs = fs.readdirSync(base).filter(d => fs.existsSync(path.join(base, d, file)));
    const cards = dirs.map(d => { try { return { d, p: path.join(base, d, file), c: readJson(path.join(base, d, file)) }; } catch { return null; } }).filter(Boolean);
    for (const { d, p, c } of cards) {
      let dirty = false;
      if (c.id !== d) {
        const oldId = c.id;
        c.id = d; dirty = true;
        // 旧 id 没有别的卡片在用（不是复制出来的新卡片），才把配方改指过来
        const claimed = dirs.includes(oldId) || cards.some(o => o.d !== d && o.c.id === oldId);
        if (oldId && !claimed && fs.existsSync(recipesDir)) {
          const field = kind === 'characters' ? 'character' : 'style';
          for (const rd of fs.readdirSync(recipesDir)) {
            const rp = path.join(recipesDir, rd, 'recipe.json');
            if (!fs.existsSync(rp)) continue;
            try {
              const r = readJson(rp);
              let changed = false;
              if (r[field] === oldId) { r[field] = d; changed = true; }
              for (const v of r.versions || []) for (const u of v.uploads || [])
                if (u.file?.startsWith(`${kind}/${oldId}/`)) { u.file = `${kind}/${d}/` + u.file.slice(kind.length + oldId.length + 2); changed = true; }
              if (changed) writeJsonAtomic(rp, r);
            } catch { /* 读不出来的配方留给页面报错 */ }
          }
        }
      }
      // 旧角色卡没有造型：把 outfit 挪进一个「默认造型」
      if (kind === 'characters' && !c.looks) {
        c.looks = [{ id: 'default', name: '默认造型', kind: 'outfit', outfit: c.outfit || '', promptBlock: '', pitfalls: [] }];
        delete c.outfit;
        dirty = true;
      }
      if (kind === 'characters') {
        if (tidyCharacterRefs(d, c)) dirty = true;
      } else {
        const refsDir = path.join(base, d, 'refs');
        if (fs.existsSync(refsDir)) {
          const known = new Set((c.refs || []).map(r => r.file));
          const loose = folderImages(refsDir).map(n => 'refs/' + n).filter(f => !known.has(f));
          if (loose.length) {
            c.refs ||= [];
            c.analyzedRefs ??= c.refs.map(r => r.file);
            for (const f of loose) c.refs.push({ file: f, note: '' });
            dirty = true;
          }
        }
      }
      if (dirty) writeJsonAtomic(p, c);
    }
  }
  // 配方：理顺出图文件夹；没写造型的，用这个角色的第一个服装造型
  if (!fs.existsSync(recipesDir)) return;
  for (const rd of only || fs.readdirSync(recipesDir)) {
    const rp = path.join(recipesDir, rd, 'recipe.json');
    if (!fs.existsSync(rp)) continue;
    try {
      const r = readJson(rp);
      let dirty = false;
      try { if (tidyRecipeOutputs(path.dirname(rp), r)) dirty = true; } catch (e) { console.error(`理顺出图文件夹时出错（${rd}）：`, e.message); }
      const cp = path.join(DATA, 'characters', r.character || '', 'character.json');
      if (!r.look && fs.existsSync(cp)) {
        const looks = readJson(cp).looks || [];
        const first = looks.find(l => l.kind !== 'base') || looks[0];
        if (first) { r.look = first.id; dirty = true; }
      }
      if (dirty) writeJsonAtomic(rp, r);
    } catch { /* 读不出来的配方留给页面报错 */ }
  }
}

// ---- 出图按文件夹放：outputs/<版本>/ 是用主提示词出的，outputs/<版本>/<动作>/ 是那个动作出的 ----
// 所在文件夹决定出图属于哪一版、哪个动作：用户在资源管理器里把下载的图直接放进去（不用改名），或者挪到别的文件夹，
// 打开页面时都会理顺进 recipe.json。动作（变体）的认法和页面一样：extras 里 variant: true，或名字以「动作、姿势、构图」开头
// 一版里的几个替换段（动作B、视角C…）：写了 variant 就按它；没写的，名字以动作、视角这类词开头，或者是「短名字 + 大写字母 + ：」都算
const isVariant = e => e.variant ?? (L => /^(动作|姿势|构图|视角|镜头|机位|表情|pose|angle)/i.test(L) || /^[^\s：:（(]{1,6}[A-Z]\s*[：:（(]/.test(L))(String(e.label || ''));
const variantIds = v => (v.extras || []).filter(isVariant).map(e => String(e.label).split(/[：:（(]/)[0].trim()).filter(Boolean);
const runFolder = (version, variant) => ['outputs', safeName(version), ...(variant ? [safeName(variant)] : [])].join('/');
// 把文件挪进 outputs 下的某个文件夹，重名就加后缀；返回相对配方文件夹的新路径
function moveInto(dir, rel, folder) {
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
function nextRunId(r) {
  return 'r' + (1 + (r.runs || []).reduce((m, x) => Math.max(m, Number(String(x.id).replace(/\D/g, '')) || 0), 0));
}
// 返回 true 表示 r 改过了
function tidyRecipeOutputs(dir, r) {
  const out = path.join(dir, 'outputs');
  let dirty = false;
  r.runs ||= [];
  // 每一版、每个动作都建好文件夹，用户知道往哪放
  // 已经有的就不再建：每次读配方簿都要看一遍，几十个文件夹一个个去建也要几十毫秒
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
      else if (x.score != null || x.notes || x.aiNotes) return true; // 打过分、写过问题的留着，免得白打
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
    // 这样文件夹里留着的重复图不会每次读配方簿都整张读一遍
    const abs = path.join(dir, f), size = fs.statSync(abs).size;
    runSizes ||= r.runs.map(x => { const g = inside(dir, x.file || ''); try { return g ? { g, size: fs.statSync(g).size } : null; } catch { return null; } }).filter(Boolean);
    if (runSizes.some(x => x.size === size && fullHash(x.g) === fullHash(abs))) continue;
    const buf = fs.readFileSync(abs);
    const at = found.get(f);
    const run = { id: nextRunId(r), version: at.version, date: new Date(t).toISOString().slice(0, 10), file: f, score: null, notes: '' };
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
function tidyIfChanged() {
  if (tidyWatching && !tidyDirty && !tidyRecipes.size) return;
  // 先清掉：整理时自己写的文件会再记一笔，下次再看一遍就稳定了
  const only = tidyWatching && !tidyDirty ? [...tidyRecipes] : null;
  tidyDirty = false; tidyRecipes.clear();
  try { tidyCards(only); } catch (e) { console.error('整理卡片时出错：', e.message); }
}

function library() {
  tidyIfChanged();
  return {
    dataDir: DATA,
    views: VIEWS,
    characters: listKind('characters', 'character.json'),
    // 像素画风格（写了 pixel 的）带上现成的像素画要求提示词（_pixelPrompt），风格页显示、复制
    styles: listStyles().map(withPixelPrompt),
    // 每张出图带上 _off：和这一版对不上的参数（平均分不算，页面上标出来；comfy-overrides.mjs 的 runMismatch）
    recipes: withRunChecks(listKind('recipes', 'recipe.json')),
    // 出图方案带上组成（_parts：底模、LoRA、label「NoobAI-XL 1.1 + 像素 LoRA 0.75」），在线模型是 null
    models: (files => listModels().map(m => ({ ...m, _parts: partsView(m, files) })))(listModelFiles(DATA)),
    // 模型文件（底模、LoRA、VAE……，app/schemes.mjs）和文件类型的叫法
    modelFiles: listModelFiles(DATA),
    fileTypes: FILE_TYPES,
    // 出图工具（本地 / 在线两大类，见 app/tools.mjs）：模型页按它分组，新建配方时选
    tools: listTools(DATA),
    kinds: MODEL_KINDS,
    // 操作（修手、修脸……）的名字和说明；每个模型能做哪些写在模型档案的 operations 里
    operations: Object.fromEntries(Object.entries(OPERATIONS).map(([id, o]) => [id, { name: o.name, input: o.input, region: o.region || null, hint: o.hint }])),
    favorites: readFavs().filter(f => { const a = resolveData(f.path); return a && fs.existsSync(a); }),
    // 转像素用的转换器（可选的 image-inspection skill 的 look.py）找没找到：没找到时转换配方的「转换」变灰，悬停说怎么装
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

// ---- 桌面壁纸（只支持 Windows）：设成桌面背景、放进壁纸文件夹 ----
// 壁纸文件夹：页面上自己选过的优先，没选过就用 Windows 幻灯片放映正在用的文件夹。自己选的存在本机设置里（不进 git）
const SETTINGS = process.env.RECIPE_SETTINGS || path.join(APP_DIR, 'settings.local.json'); // 测试换成临时文件（和 datadir.mjs、draw.mjs 一样）
const readSettings = () => { try { return readJson(SETTINGS); } catch { return {}; } };
function wallpaperTool(...args) {
  if (process.platform !== 'win32') return Promise.reject(new Error('桌面壁纸功能只支持 Windows'));
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(APP_DIR, 'wallpaper.ps1'), ...args], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', c => out += c); p.stderr.on('data', c => err += c);
    p.on('error', reject);
    p.on('close', code => {
      if (code) return reject(new Error('Windows 没让改壁纸：' + (err.trim().split(/\r?\n/)[0] || `出错了（${code}）`)));
      try { resolve(JSON.parse(out)); } catch { reject(new Error('读不懂壁纸工具的输出：' + out.slice(0, 200))); }
    });
  });
}
async function wallpaperInfo() {
  const info = await wallpaperTool('info');
  const own = readSettings().wallpaperFolder || '';
  const slide = info.slideshowFolders?.[0] || '';
  const folder = own && fs.existsSync(own) ? own : slide;
  return { ...info, folder, source: folder ? (folder === own ? 'own' : 'slideshow') : '', ownMissing: own && !fs.existsSync(own) ? own : '' };
}
// 页面传来的图片路径（data 里的相对路径）→ 磁盘路径，只认图片
function wallpaperSource(rel) {
  const p = resolveData(String(rel || ''));
  if (!p || !fs.existsSync(p) || !fs.statSync(p).isFile() || !IMAGE_EXT.has(path.extname(p).toLowerCase())) throw new Error('找不到这张图');
  return p;
}
async function copyToWallpapers(rel) {
  const src = wallpaperSource(rel);
  const { folder } = await wallpaperInfo();
  if (!folder) throw Object.assign(new Error('还没有壁纸文件夹，先选一个'), { needFolder: true });
  const buf = fs.readFileSync(src);
  const key = crypto.createHash('md5').update(buf).digest('hex');
  // 文件夹里已经有内容一样的图（哪怕名字不同）：不再放第二份
  const same = folderImages(folder).find(n => { const f = path.join(folder, n); return fs.statSync(f).size === buf.length && fullHash(f) === key; });
  if (same) return { duplicate: true, file: path.join(folder, same), folder };
  const ext = path.extname(src), stem = safeName(path.basename(src, ext));
  let name = stem + ext;
  for (let k = 2; fs.existsSync(path.join(folder, name)); k++) name = `${stem}-${k}${ext}`;
  fs.copyFileSync(src, path.join(folder, name));
  return { file: path.join(folder, name), folder };
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

// 图片的宽高：只读文件头（png、jpg、webp、gif），按修改时间缓存；读不出来返回 null
const dimsCache = new Map();
function imageDims(p, st) {
  const hit = dimsCache.get(p);
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.dims;
  let dims = null, fd;
  try {
    fd = fs.openSync(p, 'r');
    const read = (pos, n) => { const b = Buffer.alloc(n); return b.subarray(0, fs.readSync(fd, b, 0, n, pos)); };
    const h = read(0, 32);
    if (h.length >= 24 && h.readUInt32BE(0) === 0x89504e47) dims = [h.readUInt32BE(16), h.readUInt32BE(20)];
    else if (h.length >= 10 && h.toString('latin1', 0, 3) === 'GIF') dims = [h.readUInt16LE(6), h.readUInt16LE(8)];
    else if (h.length >= 30 && h.toString('latin1', 0, 4) === 'RIFF' && h.toString('latin1', 8, 12) === 'WEBP') {
      const kind = h.toString('latin1', 12, 16);
      if (kind === 'VP8X') dims = [1 + h.readUIntLE(24, 3), 1 + h.readUIntLE(27, 3)];
      else if (kind === 'VP8L') { const b = h.readUInt32LE(21); dims = [1 + (b & 0x3fff), 1 + ((b >> 14) & 0x3fff)]; }
      else if (kind === 'VP8 ') dims = [h.readUInt16LE(26) & 0x3fff, h.readUInt16LE(28) & 0x3fff];
    } else if (h.length >= 4 && h[0] === 0xff && h[1] === 0xd8) {
      // jpg：一段一段往后跳，找 SOF（带宽高的那段）
      for (let pos = 2; pos < st.size;) {
        const m = read(pos, 9);
        if (m.length < 4 || m[0] !== 0xff) break;
        const marker = m[1];
        if (marker === 0xff) { pos++; continue; }
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) { if (m.length >= 9) dims = [m.readUInt16BE(7), m.readUInt16BE(5)]; break; }
        pos += 2 + m.readUInt16BE(2);
      }
    }
  } catch { dims = null; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* 已经关了 */ } }
  dimsCache.set(p, { mtime: st.mtimeMs, size: st.size, dims });
  return dims;
}
// 看文件头认图片格式（缩略图文件不带扩展名）
function sniffType(p) {
  try {
    const fd = fs.openSync(p, 'r'), b = Buffer.alloc(12); fs.readSync(fd, b, 0, 12, 0); fs.closeSync(fd);
    if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
    if (b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  } catch { /* 读不出来 */ }
  return 'application/octet-stream';
}
// 发文件：浏览器可以存着用，但每次都要问一下变没变（ETag 按大小和修改时间），没变就回 304、不再传一遍
// HEAD：只回大小不回内容；图片另外带上原图宽高（X-Image-Size: 宽x高），页面角标用
function sendFile(res, p, req, { type, dimsOf } = {}) {
  let st;
  try { st = p && fs.statSync(p); } catch { st = null; }
  if (!st || !st.isFile()) return send(res, 404, { error: '找不到文件' });
  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  const headers = { 'Content-Type': type || MIME[path.extname(p).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag, 'Last-Modified': st.mtime.toUTCString() };
  const dimsPath = dimsOf || (IMAGE_EXT.has(path.extname(p).toLowerCase()) ? p : null);
  if (req?.method === 'HEAD' && dimsPath) {
    try { const d = imageDims(dimsPath, fs.statSync(dimsPath)); if (d) headers['X-Image-Size'] = `${d[0]}x${d[1]}`; } catch { /* 不带 */ }
  }
  if (req && String(req.headers['if-none-match'] || '').split(/\s*,\s*/).includes(etag)) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req?.method === 'HEAD' || !st.size) return res.end();
  // 只发 Content-Length 说的那么多：文件在发的时候被追加（出图命令还在写、测试改了几个字节），多出来的字节会
  // 留在 keep-alive 连接上，下一个请求读到它就报「Response does not match the HTTP/1.1 protocol」
  fs.createReadStream(p, { start: 0, end: st.size - 1 }).on('error', () => res.destroy()).pipe(res);
}
// 页面格子里的小图：/thumb/<data 里的相对路径>，做不出来就发原图
const GRID_THUMBS = path.join(DATA, '.cache', 'thumbs');
async function sendThumb(res, req, rel) {
  const src = resolveData(rel);
  if (!src || !IMAGE_EXT.has(path.extname(src).toLowerCase()) || !fs.existsSync(src)) return send(res, 404, { error: '找不到文件' });
  const t = await gridThumb(src, GRID_THUMBS);
  return t ? sendFile(res, t, req, { type: sniffType(t), dimsOf: src }) : sendFile(res, src, req);
}
// 启动后在后台把 data 里所有图的小图先做好（排在页面要的图后面），第一次打开收藏、出图记录就不用等。
// 全程异步：找图、看做没做过都不占着服务器，刚打开配方簿就点进配方页，页面要的接口和小图不用排在它后面
async function warmThumbs() {
  const fsp = fs.promises;
  const walk = async d => {
    let ents; try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === '_deleted') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (IMAGE_EXT.has(path.extname(e.name).toLowerCase()) && !await gridThumbFresh(p, GRID_THUMBS)) gridThumb(p, GRID_THUMBS, { front: false });
    }
  };
  for (const k of ['recipes', 'characters', 'styles']) await walk(path.join(DATA, k));
}

async function body(req, limit = 60 * 1024 * 1024) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw new Error('文件太大'); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

// 删图：挪进 <dir>/<sub>/_deleted，重名就加后缀（不盖掉以前删的）；返回 { from, to }，没有文件返回 null
function moveToBin(dir, rel, sub) {
  const src = inside(dir, rel || '');
  if (!src || !fs.existsSync(src)) return null;
  const bin = path.join(dir, sub, '_deleted');
  fs.mkdirSync(bin, { recursive: true });
  const ext = path.extname(src), stem = path.basename(src, ext);
  let to = path.join(bin, stem + ext);
  for (let k = 2; fs.existsSync(to); k++) to = path.join(bin, `${stem}-${k}${ext}`);
  fs.renameSync(src, to);
  return { from: src, to };
}
// 删除的「撤销」：只记在内存里最近 30 次（配方簿重启就没了，图片还在 _deleted 里）
const undoLog = new Map();
function rememberUndo(u) {
  const token = crypto.randomBytes(8).toString('hex');
  undoLog.set(token, u);
  while (undoLog.size > 30) undoLog.delete(undoLog.keys().next().value);
  return token;
}

function recipePath(id) {
  const p = inside(path.join(DATA, 'recipes'), path.join(id, 'recipe.json'));
  if (!p || !fs.existsSync(p)) throw Object.assign(new Error('找不到这个配方'), { code: 404 });
  return p;
}

function clampScore(s) {
  if (s == null || s === '') return null; // 没打分
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.min(10, Math.max(0, Math.round(n))); // 满分 10 分，只打整数（很早的旧记录是 0～5、步长 0.5，已经乘 2 换算过）
}


// ---- 出图任务：在后台跑 tools/draw.mjs --json（测试用 RECIPE_DRAW 换成假脚本）----
const QUICK_DIR = path.resolve(process.env.RECIPE_QUICK || path.join(APP_DIR, '..', 'tmp', 'quick')); // 测试换成临时文件夹
const DRAW_SCRIPT = process.env.RECIPE_DRAW || path.join(APP_DIR, '..', 'tools', 'draw.mjs');
const drawJobs = new Map();
// /quick/ 后面的路径 → tmp/quick 里的图片；跑出去或不是图片的返回 null
function quickPath(rel) {
  const f = inside(QUICK_DIR, String(rel || ''));
  return f && IMAGE_EXT.has(path.extname(f).toLowerCase()) ? f : null;
}
const toQuickRel = f => path.relative(QUICK_DIR, f).split(path.sep).join('/');
// 出图模型列表（见 GET /api/draw/models）。测试用 RECIPE_JIMENG_MODELS 指向一份 CLI 的 JSON，不去调即梦
// 不等即梦 CLI：用存着的那份（app/jimeng-models.mjs），没有就先给 Seedream 5.5、后台去问。返回 { models, pending, jimengError }
function drawModels() {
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
function startDrawJob(args) {
  const id = crypto.randomUUID().slice(0, 8);
  const j = { state: 'running', log: [], result: null, error: null };
  let settle;
  j.done = new Promise(ok => { settle = ok; }); // 结束时（出好、报价、出错）兑现成 j：批量重转一张张等它
  drawJobs.set(id, j);
  if (drawJobs.size > 30) drawJobs.delete(drawJobs.keys().next().value);
  // RECIPE_DATA：转换配方（--convert）要把结果记进配方簿正在用的数据文件夹
  const child = spawn(process.execPath, [DRAW_SCRIPT, ...args, '--json', '--from', '配方簿'], { cwd: path.join(APP_DIR, '..'), windowsHide: true, env: { ...process.env, RECIPE_DATA: DATA } });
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

// 往卡片里加一张参考图：{ filename, data（Buffer）, note, look, view }。上传和「设定图」出好的图都走这里
function addCardRef(kind, id, b) {
  const p = cardPath(kind, id);
  const c = readJson(p);
  const ext = path.extname(b.filename || '').toLowerCase();
  if (!IMAGE_EXT.has(ext)) throw new Error('只能存 png、jpg、webp、gif 图片');
  if (kind === 'characters' && b.view && !VIEW_IDS.has(b.view)) throw new Error('没有这种图类：' + b.view);
  // 角色的图按造型放进 refs/<造型文件夹>/，不写造型就放 refs/ 顶层（共用）
  const look = kind === 'characters' && b.look ? (c.looks || []).find(l => l.id === b.look) : null;
  if (kind === 'characters' && b.look && !look) throw new Error('找不到这个造型：' + b.look);
  const sub = look ? lookFolder(look) : '';
  const dir = path.join(path.dirname(p), 'refs', sub);
  const data = b.data;
  // 内容一样的图已经有了（哪怕名字不同）：不再存第二份，告诉前端是哪张
  const same = findSameImage(c, path.dirname(p), data);
  if (same) return { duplicate: true, file: same };
  fs.mkdirSync(dir, { recursive: true });
  c.refs ||= [];
  // 没有 analyzedRefs 的旧卡片：已有的上传图都算分析过，从现在起新加的才算新图
  c.analyzedRefs ??= c.refs.map(r => r.file);
  // 保留原文件名（不再加编号前缀）；想统一命名用「整理文件名」
  let fname = `${safeName(path.basename(b.filename, path.extname(b.filename)))}${ext}`;
  if (fs.existsSync(path.join(dir, fname))) fname = fname.replace(ext, `-${Date.now().toString(36)}${ext}`);
  fs.writeFileSync(path.join(dir, fname), data);
  const ref = { file: `refs/${sub ? sub + '/' : ''}${fname}`, note: String(b.note || '') };
  if (look) ref.look = look.id;
  if (kind === 'characters' && b.view) ref.view = b.view; // 上面写文件之前已经查过
  c.refs.push(ref);
  // 自己出的设定图（提示词按角色卡写的）：不用再让 AI 分析，不标「新」
  if (b.analyzed) c.analyzedRefs.push(ref.file);
  writeJsonAtomic(p, c);
  return ref;
}

// ---- 即梦登录（页面上的「登录即梦」）----
// 配方簿在 Claude 外面跑（双击 启动配方簿.cmd）：Claude 会话里登录的即梦，凭据跟着 Claude 的 MSIX 虚拟化走，这里看不到，
// 所以由配方簿自己发起登录：auth login 在默认浏览器打开授权页，后台 auth wait 等用户确认（最多 5 分钟），凭据存在这边。
// 测试用 RECIPE_JIMENG_CLI 指向一个假的 .mjs 脚本
const JIMENG_CLI = process.env.RECIPE_JIMENG_CLI || (p => fs.existsSync(p) ? p : 'dreamina-canvas')(path.join(APP_DIR, '..', '.local', 'bin', 'dreamina-canvas.exe'));
function jimengCli(args, timeout = 30000) {
  const env = { ...process.env, DREAMINA_CANVAS_STATE_DIR: process.env.DREAMINA_CANVAS_STATE_DIR || path.join(APP_DIR, '..', 'tmp', 'jimeng-state') };
  const [exe, pre] = /\.m?js$/i.test(JIMENG_CLI) ? [process.execPath, [JIMENG_CLI]] : [JIMENG_CLI, []];
  return new Promise(resolve => execFile(exe, [...pre, ...args, '--format', 'json', '--non-interactive'], { env, windowsHide: true, timeout, maxBuffer: 8 << 20 }, (err, out, errOut) => {
    const line = `${out || ''}\n${errOut || ''}`.trim().split(/\r?\n/).reverse().find(l => l.startsWith('{'));
    let json = null; try { json = JSON.parse(line); } catch { /* 没有 JSON */ }
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, json, missing: err?.code === 'ENOENT' });
  }));
}
let jimengLogin = null; // { state: waiting|done|failed, url, userCode, error, at }
const loginView = () => jimengLogin && { state: jimengLogin.state, url: jimengLogin.url, userCode: jimengLogin.userCode, error: jimengLogin.error };
const cliError = r => r.missing ? '没找到即梦 CLI：先双击 安装作图环境.cmd' : r.json?.error ? `${r.json.error.message || ''}${r.json.error.reason ? '（' + r.json.error.reason + '）' : ''}` : '即梦 CLI 没回话';
// 即梦 CLI 每次要 1.5～5 秒（auth status 约 3 秒）：结果记一会儿，页面打开时先在后台问，点按钮时就不用等。
// 登上了记 10 分钟，没登录记 30 秒（用户可能在别处登录）；?fresh=1 强制重问；同时来的几个请求共用一次 CLI 调用
let authCache = null, authAsking = null; // { loggedIn, expiresAt, error, at }
async function jimengAuth(fresh = false) {
  if (jimengLogin?.state === 'waiting') return { loggedIn: false, login: loginView() };
  const ttl = authCache?.loggedIn ? 600e3 : 30e3;
  if (!fresh && authCache && Date.now() - authCache.at < ttl) return { ...authCache, login: loginView() };
  authAsking ||= jimengCli(['auth', 'status']).then(r => {
    authCache = r.missing ? { loggedIn: false, error: cliError(r), at: Date.now() }
      : { loggedIn: !!r.json?.data?.loggedIn, expiresAt: r.json?.data?.expiresAt || null, at: Date.now() };
  }).finally(() => { authAsking = null; });
  await authAsking;
  return { ...authCache, login: loginView() };
}
// ---- 在线工具还剩多少积分（顶栏「出图工具」菜单、「模型」页）----
// 工具清单里写了 balance（查余额的引擎名）的才查，现在只有 jimeng；别的（Midjourney 这类）没有命令行能查，页面上写「去网站看」。
// 查一次要 5～7 秒：记着上次的结果和时间，先给旧的，过了 5 分钟就在后台再查（下次打开就是新的）；?fresh=1 等这次查完。
// 出图、报价结束时（startDrawJob 的 close）标成过期。出错也记着，1 分钟内不重查
const CREDIT_TTL = 5 * 60e3, CREDIT_ERR_TTL = 60e3;
// 即梦给的时间可能是秒、毫秒或日期字符串
const toMs = v => typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : v ? Date.parse(v) || null : null;
const BALANCE_ENGINES = {
  async jimeng() {
    const r = await jimengCli(['auth', 'account']);
    if (r.missing) return { state: 'nocli', error: '没装即梦 CLI：双击 安装作图环境.cmd，选上即梦' };
    const d = r.json?.ok ? r.json.data : null;
    // 即梦 CLI 给的数字是字符串（"available":"412"），先转成数
    const num = v => (v === '' || v == null ? NaN : Number(v));
    const available = d ? num(d.credits?.available ?? d.availableCredits) : NaN;
    if (!Number.isFinite(available)) {
      const a = await jimengAuth(true).catch(() => null); // 分清是没登录还是别的错
      if (a && !a.loggedIn && !a.error) return { state: 'login', error: '配方簿这边的即梦还没登录' };
      return { state: 'error', error: '查不到积分：' + cliError(r) };
    }
    // 最早过期的那一笔，7 天内过期就提示
    const soon = (d.credits?.details || []).map(x => ({ credits: num(x.available), at: toMs(x.expiresAt) }))
      .filter(x => x.at && x.credits > 0 && x.at - Date.now() < 7 * 86400e3).sort((a, b) => a.at - b.at)[0] || null;
    return { state: 'ok', available, expiring: soon, vip: !!d.isVip };
  },
};
const creditCache = new Map(); // 引擎 → { value, at, stale, p }
function creditRefresh(engine) {
  const c = creditCache.get(engine) || {};
  creditCache.set(engine, c);
  return c.p ||= BALANCE_ENGINES[engine]().catch(e => ({ state: 'error', error: '查不到积分：' + e.message }))
    .then(v => { Object.assign(c, { value: v, at: Date.now(), stale: false, p: null }); return v; });
}
async function creditOf(engine, fresh) {
  const c = creditCache.get(engine);
  if (fresh || !c?.value) await creditRefresh(engine);
  else if (c.stale || Date.now() - c.at > (c.value.state === 'ok' ? CREDIT_TTL : CREDIT_ERR_TTL)
    || (c.value.state === 'login' && engine === 'jimeng' && authCache?.loggedIn)) creditRefresh(engine); // 刚在页面上登录了即梦：马上重查

  const now = creditCache.get(engine);
  return { ...now.value, checkedAt: now.at, refreshing: !!now.p };
}
const creditsStale = () => { for (const c of creditCache.values()) c.stale = true; };
// [{ id, name, site, state: ok|login|nocli|error|site, available, expiring: { credits, at }, checkedAt, refreshing, error }]
async function credits(only, fresh) {
  const tools = listTools(DATA).filter(t => t.kind === 'online' && (!only || t.id === only));
  return Promise.all(tools.map(async t => {
    const base = { id: t.id, name: t.name, site: /^https?:\/\//i.test(t.site || '') ? t.site : null };
    if (!BALANCE_ENGINES[t.balance]) return { ...base, state: 'site' }; // 没法自动查：去网站看
    return { ...base, ...await creditOf(t.balance, fresh) };
  }));
}

// 记着「已登录」但其实过期了：出图会报「没登录」，页面给「登录即梦」，点了 auth login 会重新要授权，不用另外清
async function startJimengLogin() {
  if (jimengLogin?.state === 'waiting') return { loggedIn: false, login: loginView() };
  // --no-browser：CLI 自己开浏览器要多等，而且开在哪个浏览器说不准；页面点按钮时已经开了一个新标签页，拿到链接就跳过去
  const r = await jimengCli(['auth', 'login', '--no-browser']);
  const d = r.json?.data;
  if (!r.json?.ok || !d) throw new Error('即梦登录没开始：' + cliError(r));
  if (d.status === 'reused' || d.status === 'logged_in') { jimengLogin = { state: 'done', at: Date.now() }; authCache = { loggedIn: true, at: Date.now() }; return { loggedIn: true, login: loginView() }; }
  const ch = d.challenge || {};
  if (!ch.deviceCode) throw new Error('即梦没给授权链接');
  jimengLogin = { state: 'waiting', url: ch.verificationUriComplete || ch.verificationUri || '', userCode: ch.userCode || '', at: Date.now() };
  const me = jimengLogin;
  // 等用户在浏览器里确认；只等这一个，不并发、不重发 login（40011 单次等完、40014 链接过期 → 页面上再点一次）
  jimengCli(['auth', 'wait', '--device-code', ch.deviceCode, '--timeout', '5m'], 330000).then(w => {
    if (jimengLogin !== me) return;
    if (w.json?.ok && w.json.data?.status === 'logged_in') { me.state = 'done'; authCache = { loggedIn: true, at: Date.now() }; }
    else { me.state = 'failed'; me.error = w.json?.error?.code === 40014 ? '授权链接过期了，再点一次「登录即梦」' : w.json?.error?.code === 40011 ? '5 分钟内没在浏览器里确认，再点一次「登录即梦」' : '没登录上：' + cliError(w); }
  });
  return { loggedIn: false, login: loginView() };
}

// 存一张出图进配方的出图记录：{ version, variant?, model?, score?, notes?, filename, data（Buffer）}。上传、即梦出好的图都走这里
function addRecipeRun(id, b) {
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
  const run = { id: nextRunId(r), version: b.version, date: new Date().toISOString().slice(0, 10), file: `${folder}/${fname}`,
    score: clampScore(b.score), notes: String(b.notes || '') };
  if (b.model) run.model = String(b.model); // 实际用的模型；和这一版设置里的一样就不写
  if (b.variant) run.variant = String(b.variant); // 一版里用的哪个动作（extras 里的名字）；主提示词不写
  attachGen(r, run, data); // 文件里带着出图参数的（ComfyUI 等），记下来；切到的模型标签优先
  r.runs.push(run);
  writeJsonAtomic(p, r);
  return run;
}

// ---- Civitai：搜、下载、装进本机 ComfyUI（app/civitai.mjs）----
// 下载任务都在内存里（重启就没了，没下完的 .part 会删掉）；页面每秒问一次 /api/civitai/jobs
const civitaiJobs = [];
const civitaiKey = () => apiKeyFrom(readSettings());
function civitaiDirs() {
  const home = comfyConfig().home;
  if (!home) throw new Error('不知道本机 ComfyUI 装在哪：先在「模型」页选好 ComfyUI 的文件夹');
  const modelsDir = path.join(home, 'ComfyUI', 'models');
  if (!fs.existsSync(modelsDir)) throw new Error(`${home} 下面没有 ComfyUI\\models 文件夹，ComfyUI 位置选对了吗？`);
  return { modelsDir, workflowsDir: path.join(home, 'ComfyUI', 'user', 'default', 'workflows') };
}
const civitaiJobView = j => ({ id: j.id, name: j.name, folder: j.folder, state: j.state, bytes: j.bytes, total: j.total, error: j.error, rel: j.rel, registered: j.registered, workflow: j.workflow, at: j.at });
// 装好以后在数据文件夹登记成「模型文件」（带触发词、下载页、许可），「模型」页就能直接用；登记不上不影响装好
function civitaiRegister(r, b) {
  const type = FOLDER_TYPE[r.folder];
  if (!type) return '';
  const files = listModelFiles(DATA);
  if (files.some(f => f.file && String(f.file).split(/[\\/]/).pop().toLowerCase() === r.name.toLowerCase())) return '';
  const m = r.model, v = r.version;
  const entry = fileEntryFrom({
    type, arch: archOf(v.baseModel), name: `${m.name || r.name}${v.name ? ' ' + v.name : ''}`.slice(0, 80), trigger: type === 'lora' ? (v.trainedWords || []) : '',
    source: `https://civitai.com/models/${v.modelId}?modelVersionId=${v.id}`, trainedOn: v.baseModel || '', note: '从 Civitai 下载',
    license: b.license || '',
  }, { rel: r.name, folder: r.folder, bytes: r.bytes, type });
  entry.sha256 = r.sha256;
  const id = fileIdFor(r.name, new Set(files.map(f => f.id)));
  const p = inside(path.join(DATA, 'model-files'), id + '.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJsonAtomic(p, entry);
  return id;
}
function startCivitaiInstall(b) {
  const dirs = civitaiDirs();
  const job = { id: crypto.randomUUID().slice(0, 8), name: String(b.name || '').slice(0, 120) || '下载中', folder: String(b.folder || ''), state: 'running', bytes: 0, total: 0, at: Date.now(), ctl: new AbortController() };
  civitaiJobs.push(job);
  if (civitaiJobs.length > 30) civitaiJobs.splice(0, civitaiJobs.length - 30);
  (async () => {
    try {
      const r = await civitaiInstall(b, { ...dirs, key: civitaiKey(), job, signal: job.ctl.signal });
      job.name = r.name; job.folder = r.folder; job.workflow = r.workflow; job.rel = r.name;
      try { job.registered = civitaiRegister(r, b); } catch { job.registered = ''; }
      modelScan = null; // 下次看「模型文件」重新扫
      job.state = 'done';
    } catch (e) { job.state = e.message === '取消了' ? 'cancelled' : 'error'; job.error = e.message; }
  })();
  return civitaiJobView(job);
}

const routes = {
  'GET /api/library': () => library(),

  // 存一张新的出图：{ version, score, notes, filename, dataBase64 }
  'POST /api/recipes/:id/runs': async (req, { id }) => {
    const b = await body(req);
    return addRecipeRun(id, { ...b, data: Buffer.from(b.dataBase64 || '', 'base64') });
  },
  // 出图命令出好的图（tmp/quick 里）记进这一版的出图记录：{ files: [/quick/ 后面的路径], version, variant?, model? }
  // 配方页「用即梦出图」出完调这个；一张一张记，内容一样的跳过
  'POST /api/recipes/:id/runs/from-quick': async (req, { id }) => {
    const b = await body(req);
    const files = (Array.isArray(b.files) ? b.files : []).map(x => { const f = quickPath(x); if (!f || !fs.existsSync(f)) throw new Error('找不到这张图：' + x); return f; });
    if (!files.length) throw new Error('没有要记的图');
    return files.map(f => addRecipeRun(id, { version: b.version, variant: b.variant, model: b.model, filename: path.basename(f), data: fs.readFileSync(f) }));
  },
  // 即梦登没登录（配方簿这边的 CLI 看到的）；正在等浏览器里确认时带上授权链接
  'GET /api/jimeng/auth': (req, p, url) => jimengAuth(url.searchParams.has('fresh')),
  // 在线工具还剩多少积分：?tool=jimeng 只问一个，?fresh=1 等这次查完（不然先给上次的）
  'GET /api/credits': async (req, p, url) => ({ tools: await credits(url.searchParams.get('tool'), url.searchParams.has('fresh')) }),
  // 登录即梦：在默认浏览器打开授权页，后台等用户确认；页面接着轮询 GET /api/jimeng/auth
  'POST /api/jimeng/login': () => startJimengLogin(),

  // 配方在列表页的封面：{ run }（出图记录的 id，文件挪了也不会断）；留空就用最高分那张
  'PATCH /api/recipes/:id/cover': async (req, { id }) => {
    const b = await body(req);
    const p = recipePath(id);
    const r = readJson(p);
    if (b.run && !r.runs?.some(x => x.id === b.run)) throw new Error('找不到这条出图记录');
    if (b.run) r.cover = String(b.run); else delete r.cover;
    writeJsonAtomic(p, r);
    return { cover: r.cover || null };
  },

  // 改打分、问题、用的哪个动作或模型：{ score?, aiScore?, notes?, aiNotes?, variant?, model? }（notes 是自己写的评价，aiNotes 是 AI 写的）（model 留空 = 跟这一版设置里的模型）（score 是自己打的，aiScore 是 AI 打的）
  'PATCH /api/recipes/:id/runs/:run': async (req, { id, run }) => {
    const b = await body(req);
    const p = recipePath(id);
    const r = readJson(p);
    const x = r.runs?.find(z => z.id === run);
    if (!x) throw Object.assign(new Error('找不到这条出图记录'), { code: 404 });
    if ('score' in b) x.score = clampScore(b.score);
    if ('aiScore' in b) { const v = clampScore(b.aiScore); if (v == null) delete x.aiScore; else x.aiScore = v; }
    if ('notes' in b) x.notes = String(b.notes);
    if ('aiNotes' in b) { if (b.aiNotes) x.aiNotes = String(b.aiNotes); else delete x.aiNotes; }
    if ('model' in b) { if (b.model) x.model = String(b.model); else delete x.model; }
    if ('variant' in b) {
      if (b.variant) x.variant = String(b.variant); else delete x.variant;
      // 文件跟着挪到那个动作的文件夹（所在文件夹决定动作）
      const folder = runFolder(x.version, x.variant);
      if (path.posix.dirname(x.file) !== folder && inside(path.dirname(p), x.file) && fs.existsSync(path.join(path.dirname(p), x.file))) x.file = moveInto(path.dirname(p), x.file, folder);
    }
    writeJsonAtomic(p, r);
    return x;
  },

  // 删出图记录（图片移到 outputs/_deleted，不直接删）；回一个 undo，页面上点「撤销」时交回来
  'DELETE /api/recipes/:id/runs/:run': async (req, { id, run }) => {
    const p = recipePath(id);
    const r = readJson(p);
    const i = r.runs?.findIndex(z => z.id === run) ?? -1;
    if (i < 0) throw Object.assign(new Error('找不到这条出图记录'), { code: 404 });
    const [x] = r.runs.splice(i, 1);
    const moved = moveToBin(path.dirname(p), x.file, 'outputs');
    writeJsonAtomic(p, r);
    return { ok: true, undo: rememberUndo({ type: 'run', p, entry: x, index: i, moved }) };
  },
  // 撤销刚才的删除：图片挪回原处，记录插回原来的位置
  'POST /api/undo': async req => {
    const { token } = await body(req);
    const u = undoLog.get(String(token || ''));
    if (!u) throw new Error('太久了，撤销不了（或者配方簿重启过）。图片还在 _deleted 文件夹里，可以手动挪回去');
    if (u.moved && fs.existsSync(u.moved.from)) throw new Error('原来的位置已经有同名的图了，撤销不了');
    const c = readJson(u.p);
    if (u.type === 'run') {
      c.runs ||= [];
      if (c.runs.some(z => z.file === u.entry.file)) throw new Error('这张图已经又记进出图记录了');
      const x = { ...u.entry };
      if (c.runs.some(z => z.id === x.id)) x.id = 'r' + (1 + c.runs.reduce((m, z) => Math.max(m, Number(String(z.id).replace(/\D/g, '')) || 0), 0));
      c.runs.splice(Math.min(u.index, c.runs.length), 0, x);
    } else {
      c.refs ||= [];
      if (c.refs.some(z => z.file === u.entry.file)) throw new Error('这张参考图已经又加回来了');
      c.refs.splice(Math.min(u.index, c.refs.length), 0, u.entry);
      if (u.analyzed && c.analyzedRefs && !c.analyzedRefs.includes(u.entry.file)) c.analyzedRefs.push(u.entry.file);
    }
    if (u.moved) fs.renameSync(u.moved.to, u.moved.from);
    writeJsonAtomic(u.p, c);
    undoLog.delete(String(token));
    return { ok: true };
  },

  // 改角色/风格卡：{ name?, refFolder? }。refFolder 传空字符串就是取消关联
  'PATCH /api/:kind/:id': async (req, { kind, id }) => {
    const b = await body(req);
    const p = cardPath(kind, id);
    const c = readJson(p);
    if ('name' in b) {
      const name = String(b.name || '').trim();
      if (!name) throw new Error('名字不能是空的');
      c.name = name;
    }
    // 名字下面那行小字：角色是 alias，风格是 summary；留空就去掉
    // 英文名（文件名用）：只留小写字母、数字、连字符
    if ('slug' in b) { const s = slugOf(b.slug); if (s) c.slug = s; else delete c.slug; }
    // 列表页的封面：参考图的路径（和 refs[].file 一样写法，关联文件夹里的写 @folder/...）；留空就用第一张
    if ('cover' in b) { if (b.cover) c.cover = String(b.cover); else delete c.cover; }
    // 像素画要求（只有风格卡有）：{ size, colors, outline }；传 null 就不再是像素画风格
    if ('pixel' in b && kind === 'styles') { const px = normPixel(b.pixel); if (px) c.pixel = px; else delete c.pixel; }
    for (const k of ['alias', 'summary']) if (k in b) {
      const v = String(b[k] || '').trim();
      if (v) c[k] = v; else delete c[k];
    }
    if ('refFolder' in b) {
      c.analyzedRefs ??= (c.refs || []).map(r => r.file);
      const dir = String(b.refFolder || '').trim().replace(/^"(.*)"$/, '$1');
      if (!dir) { delete c.refFolder; }
      else {
        const abs = path.resolve(dir);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('找不到这个文件夹：' + dir);
        c.refFolder = abs;
        if (kind === 'characters') autoLooks(c);
      }
    }
    writeJsonAtomic(p, c);
    if ('name' in b) syncRecipeNames();
    return c;
  },

  // 新建一张空卡片：{ name, alias?（角色）, summary?（风格）, slug? }。建好文件夹和 refs/，特征、要点留给 AI 看图后写
  'POST /api/cards/:kind': async (req, { kind }) => {
    if (!KINDS[kind]) throw Object.assign(new Error('没有这种卡片：' + kind), { code: 404 });
    const b = await body(req);
    const name = String(b.name || '').trim();
    if (!name) throw new Error('名字不能是空的');
    const all = listCards(kind);
    if (all.some(x => x.name === name)) throw new Error(`已经有叫「${name}」的${kind === 'characters' ? '角色' : '风格'}了`);
    // 文件夹名：写了英文名就用英文名，没写就用名字本身；重名加 -2、-3
    const slug = slugOf(b.slug);
    const base = slug || safeName(name).replace(/\s+/g, '-');
    let id = base;
    // 风格不和内置风格同 id：同 id 会盖过内置的
    for (let k = 2; fs.existsSync(path.join(DATA, kind, id)) || (kind === 'styles' && builtinStylePath(id)); k++) id = `${base}-${k}`;
    const dir = path.join(DATA, kind, id);
    fs.mkdirSync(path.join(dir, 'refs'), { recursive: true });
    const sub = String((kind === 'characters' ? b.alias : b.summary) || '').trim();
    const c = kind === 'characters'
      ? { id, name, ...(sub ? { alias: sub } : {}), ...(slug ? { slug } : {}), refs: [], analyzedRefs: [], traits: [], ownStyle: '', pitfalls: [], promptBlock: '', looks: [] }
      : { id, name, ...(sub ? { summary: sub } : {}), ...(b.pixel ? { pixel: normPixel(b.pixel) } : {}), refs: [], analyzedRefs: [], aspects: [], avoid: [] };
    writeJsonAtomic(path.join(dir, KINDS[kind]), c);
    return c;
  },

  // 内置风格复制一份到数据文件夹的 styles/<id>/（id 不变），以后用这份、能改
  'POST /api/styles/:id/copy': async (req, { id }) => copyBuiltinStyle(id),

  // 上传一张参考图到 refs/：{ filename, dataBase64, note }
  'POST /api/:kind/:id/refs': async (req, { kind, id }) => {
    const b = await body(req);
    return addCardRef(kind, id, { ...b, data: Buffer.from(b.dataBase64 || '', 'base64') });
  },


  // 改参考图说明：{ file, note }。关联文件夹里的图，说明存在 refFolderNotes
  'PATCH /api/:kind/:id/refs': async (req, { kind, id }) => {
    const b = await body(req);
    const p = cardPath(kind, id);
    const c = readJson(p);
    const note = String(b.note || '');
    if (String(b.file).startsWith(FOLDER)) {
      const n = String(b.file).slice(FOLDER.length);
      c.refFolderNotes ||= {};
      if (note) c.refFolderNotes[n] = note; else delete c.refFolderNotes[n];
    } else {
      const r = c.refs?.find(x => x.file === b.file);
      if (!r) throw Object.assign(new Error('找不到这张参考图'), { code: 404 });
      r.note = note;
      // 图类（整理文件名用）：词表里的值，空字符串表示按文件名自动认
      if ('view' in b) { if (VIEW_IDS.has(b.view)) r.view = b.view; else if (!b.view) delete r.view; else throw new Error('没有这种图类：' + b.view); }
      // 换造型 = 把文件挪进那个造型的文件夹（配方里的路径跟着改）
      if ('look' in b && kind === 'characters' && (b.look || '') !== (r.look || '')) {
        const l = b.look ? (c.looks || []).find(x => x.id === b.look) : null;
        if (b.look && !l) throw new Error('没有这个造型');
        const nf = moveRefFile(path.dirname(p), r.file, l ? lookFolder(l) : '');
        applyRefMap('characters', id, c, { [r.file]: nf });
        if (l) r.look = l.id; else delete r.look;
      }
    }
    writeJsonAtomic(p, c);
    return { ok: true };
  },

  // 删上传的参考图（移到 refs/_deleted）。配方还在用的不让删；关联文件夹里的图不在这里删
  'DELETE /api/:kind/:id/refs': async (req, { kind, id }, url) => {
    const file = url.searchParams.get('file') || '';
    const p = cardPath(kind, id);
    const c = readJson(p);
    if (file.startsWith(FOLDER)) throw new Error('这张图在关联的文件夹里，要删请直接去文件夹里删');
    const i = c.refs?.findIndex(x => x.file === file) ?? -1;
    if (i < 0) throw Object.assign(new Error('找不到这张参考图'), { code: 404 });
    const rel = `${kind}/${id}/${file}`;
    const users = listKind('recipes', 'recipe.json')
      .filter(r => (r.versions || []).some(v => (v.uploads || []).some(u => u.file === rel))).map(r => r.name || r.id);
    if (users.length) throw new Error('这些配方还在用这张图，先别删：' + users.join('、'));
    const [entry] = c.refs.splice(i, 1);
    const analyzed = !!c.analyzedRefs?.includes(file);
    if (c.analyzedRefs) c.analyzedRefs = c.analyzedRefs.filter(f => f !== file);
    const moved = moveToBin(path.dirname(p), file, 'refs');
    writeJsonAtomic(p, c);
    return { ok: true, undo: rememberUndo({ type: 'ref', p, entry, index: i, analyzed, moved }) };
  },

  // 把参考图标成“分析过了”：{ files: [...] }。平时由 Claude 分析完写进 analyzedRefs，这里给“不用分析”用
  'POST /api/:kind/:id/analyzed': async (req, { kind, id }) => {
    const b = await body(req);
    const p = cardPath(kind, id);
    const c = readJson(p);
    c.analyzedRefs ??= (c.refs || []).map(r => r.file);
    for (const f of b.files || []) if (typeof f === 'string' && !c.analyzedRefs.includes(f)) c.analyzedRefs.push(f);
    writeJsonAtomic(p, c);
    return { ok: true };
  },

  // 造型（只有角色有）：{ name, kind: 'outfit'|'base', folder? }
  'POST /api/characters/:id/looks': async (req, { id }) => {
    const b = await body(req);
    const p = cardPath('characters', id);
    const c = readJson(p);
    const name = String(b.name || '').trim();
    if (!name) throw new Error('造型要有个名字');
    c.looks ||= [];
    const look = { id: uniqueLookId(c, name), name, kind: b.kind === 'base' ? 'base' : 'outfit', outfit: '', promptBlock: '', pitfalls: [] };
    // folder 是 refs/ 里的文件夹；b.folder（页面上选的）是关联文件夹里对应的子文件夹
    look.folder = safeName(name);
    for (let k = 2; c.looks.some(l => l.folder === look.folder); k++) look.folder = `${safeName(name)}-${k}`;
    if (b.slug) look.slug = slugOf(b.slug);
    if (b.folder) {
      look.linkFolder = String(b.folder);
      for (const o of c.looks) if (linkOf(o) === look.linkFolder) o.linkFolder = '';
      c.ignoreFolders = (c.ignoreFolders || []).filter(f => f !== look.linkFolder);
    }
    if (c.ignoreFolders && !c.ignoreFolders.length) delete c.ignoreFolders; // 没关联文件夹的角色没有这一项
    fs.mkdirSync(path.join(path.dirname(p), 'refs', look.folder), { recursive: true });
    c.looks.push(look);
    writeJsonAtomic(p, c);
    return look;
  },
  // 改造型：{ name?, kind?, folder? }（folder 传空字符串就是不对应文件夹）
  'PATCH /api/characters/:id/looks/:look': async (req, { id, look }) => {
    const b = await body(req);
    const p = cardPath('characters', id);
    const c = readJson(p);
    const l = c.looks?.find(x => x.id === look);
    if (!l) throw Object.assign(new Error('找不到这个造型'), { code: 404 });
    if ('name' in b) { const n = String(b.name || '').trim(); if (!n) throw new Error('造型要有个名字'); l.name = n; }
    if ('kind' in b) l.kind = b.kind === 'base' ? 'base' : 'outfit';
    if ('slug' in b) { const s = slugOf(b.slug); if (s) l.slug = s; else delete l.slug; }
    // 对应关联文件夹里的哪个子文件夹（空字符串 = 不对应）
    if ('linkFolder' in b) {
      const lf = String(b.linkFolder || '');
      if (lf) for (const o of c.looks) if (o !== l && linkOf(o) === lf) o.linkFolder = '';
      l.linkFolder = lf;
      if (lf) { c.ignoreFolders = (c.ignoreFolders || []).filter(f => f !== lf); if (!c.ignoreFolders.length) delete c.ignoreFolders; }
    }
    // 换文件夹：refs/ 里这个造型的图一起挪过去
    if ('folder' in b) {
      const nf = safeName(String(b.folder || '').trim() || l.name);
      if (nf !== l.folder) {
        if (c.looks.some(o => o !== l && o.folder === nf)) throw new Error(`已经有造型用文件夹「${nf}」了`);
        const map = {};
        for (const r of c.refs || []) if (r.look === l.id && inside(path.dirname(p), r.file) && fs.existsSync(path.join(path.dirname(p), r.file))) map[r.file] = moveRefFile(path.dirname(p), r.file, nf);
        applyRefMap('characters', id, c, map);
        const refsRoot = path.join(path.dirname(p), 'refs'), old = inside(refsRoot, l.folder || '');
        if (l.folder && old && old !== refsRoot && fs.existsSync(old) && !fs.readdirSync(old).length) fs.rmdirSync(old);
        l.folder = nf;
        fs.mkdirSync(path.join(path.dirname(p), 'refs', nf), { recursive: true });
      }
    }
    writeJsonAtomic(p, c);
    return l;
  },
  // 删造型：它的上传图变回共用，它的文件夹变成「没归类」。配方还在用的不让删
  'DELETE /api/characters/:id/looks/:look': async (req, { id, look }) => {
    const p = cardPath('characters', id);
    const c = readJson(p);
    const i = c.looks?.findIndex(x => x.id === look) ?? -1;
    if (i < 0) throw Object.assign(new Error('找不到这个造型'), { code: 404 });
    const users = listKind('recipes', 'recipe.json').filter(r => r.character === id && r.look === look).map(r => r.name || r.id);
    if (users.length) throw new Error('这些配方还在用这个造型，先别删：' + users.join('、'));
    const [gone] = c.looks.splice(i, 1);
    // 它的上传图挪回 refs/ 顶层（共用），空文件夹删掉
    const map = {};
    for (const r of c.refs || []) if (r.look === look) {
      if (fs.existsSync(path.join(path.dirname(p), r.file))) map[r.file] = moveRefFile(path.dirname(p), r.file, '');
      delete r.look;
    }
    applyRefMap('characters', id, c, map);
    const old = path.join(path.dirname(p), 'refs', gone.folder || '');
    if (gone.folder && fs.existsSync(old) && !fs.readdirSync(old).length) fs.rmdirSync(old);
    writeJsonAtomic(p, c);
    return { ok: true };
  },
  // 整理文件名：先看清单，再确认
  'GET /api/characters/:id/rename-plan': (req, { id }) => {
    tidyCards();
    const c = readJson(cardPath('characters', id));
    return { ...renamePlan(id, c), slug: charSlug(c), lookSlugs: Object.fromEntries((c.looks || []).map(l => [l.id, lookSlug(l)])) };
  },
  'POST /api/characters/:id/rename': (req, { id }) => {
    tidyCards();
    const p = cardPath('characters', id);
    const c = readJson(p);
    const res = applyRenames(id, c);
    writeJsonAtomic(p, c);
    return res;
  },

  // 关联文件夹里的子文件夹：{ folder, ignore: true|false }
  'POST /api/characters/:id/folders': async (req, { id }) => {
    const b = await body(req);
    const p = cardPath('characters', id);
    const c = readJson(p);
    const set = new Set(c.ignoreFolders || []);
    if (b.ignore) { set.add(b.folder); for (const l of c.looks || []) if (linkOf(l) === b.folder) l.linkFolder = ''; }
    else set.delete(b.folder);
    c.ignoreFolders = [...set];
    if (!c.ignoreFolders.length) delete c.ignoreFolders;
    writeJsonAtomic(p, c);
    return { ok: true };
  },

  // 配方换一张参考图：{ version, slot, file }。这一版有出图记录就另存成下一版（打分要对得上用的是哪组图）
  'POST /api/recipes/:id/swap': async (req, { id }) => {
    const b = await body(req);
    const p = recipePath(id);
    const r = readJson(p);
    const v = r.versions?.find(x => x.id === b.version);
    if (!v) throw new Error('没有这个版本：' + b.version);
    const u = v.uploads?.find(x => x.slot === b.slot);
    if (!u) throw new Error('这一版没有' + b.slot);
    const file = String(b.file || '');
    const owner = /^(characters|styles)\/([^/]+)\//.exec(file);
    if (!owner || owner[2] !== (owner[1] === 'characters' ? r.character : r.style)) throw new Error('只能换成这个配方的角色或风格里的图');
    const disk = resolveData(file);
    if (!disk || !fs.existsSync(disk)) throw new Error('找不到这张图');
    if (u.file === file) return { version: v.id, created: false };
    const hasRuns = (r.runs || []).some(x => x.version === v.id);
    const change = { problem: `手动换图：${b.slot}`, fix: `${b.slot}：${u.file.split('/').pop()} → ${file.split('/').pop()}` };
    if (!hasRuns) {
      u.file = file;
      v.changes ||= [];
      v.changes.push(change);
      writeJsonAtomic(p, r);
      return { version: v.id, created: false };
    }
    const nums = r.versions.map(x => Number(/^v(\d+)/.exec(x.id)?.[1]) || 0);
    const nv = structuredClone(v);
    nv.id = 'v' + (Math.max(0, ...nums) + 1);
    nv.date = new Date().toISOString().slice(0, 10);
    nv.basedOn = v.id;
    nv.summary = `在 ${v.id} 基础上换了${b.slot}的参考图，提示词不变`;
    nv.changes = [change];
    nv.uploads.find(x => x.slot === b.slot).file = file;
    r.versions.push(nv);
    writeJsonAtomic(p, r);
    return { version: nv.id, created: true };
  },

  // 收藏、取消收藏：{ path, on, auto? }
  'POST /api/favorites': async (req) => { const b = await body(req); return setFav(b.path, !!b.on, !!b.auto); },

  'POST /api/pick-folder': async req => pickFolder((await body(req)).description || undefined),

  // 「换衣服用新配方」：看这个配方的版本各画的是哪套衣服（按每一版的参考图认），多于一套时可以把一套拆出去
  'GET /api/recipes/:id/split-plan': (req, { id }) => splitPlan(id),
  // 拆：{ look } 这套衣服的版本、出图、出图文件夹挪进新配方；原配方留下别的
  'POST /api/recipes/:id/split': async (req, { id }) => splitRecipe(id, String((await body(req)).look || '')),

  // 角色页「导出训练集」：?look=<造型 id>&trigger=<触发词> → 候选图和默认标注（lora.mjs）
  'GET /api/characters/:id/lora': (req, { id }, url) => loraFor(id, url.searchParams.get('look'), url.searchParams.get('trigger')),
  // 导出到文件夹：{ look, trigger, dest, items: [{ src, caption }] } → { dir, count }
  'POST /api/characters/:id/lora/export': async (req, { id }) => {
    const b = await body(req);
    const dest = String(b.dest || '').trim().replace(/^"(.*)"$/, '$1');
    if (!dest || !path.isAbsolute(dest)) throw new Error('请选一个文件夹（要写完整路径）');
    if (!fs.existsSync(dest) || !fs.statSync(dest).isDirectory()) throw new Error('找不到这个文件夹：' + dest);
    const abs = path.resolve(dest);
    for (const no of [DATA, APP_DIR]) if (abs === no || abs.startsWith(no + path.sep)) throw new Error('不能导出到配方簿自己的文件夹里，请换一个');
    const { files, folder } = loraFiles(id, b);
    const dir = writeFolder(abs, folder, files);
    return { dir, count: files.length / 2 };
  },

  // 桌面壁纸：现在的设置和壁纸文件夹
  'GET /api/wallpaper': () => wallpaperInfo(),
  // 换壁纸文件夹：{ folder }，传空字符串就是改回用幻灯片放映的文件夹
  'POST /api/wallpaper/folder': async (req) => {
    const b = await body(req);
    const dir = String(b.folder || '').trim().replace(/^"(.*)"$/, '$1');
    const s = readSettings();
    if (!dir) delete s.wallpaperFolder;
    else {
      const abs = path.resolve(dir);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('找不到这个文件夹：' + dir);
      s.wallpaperFolder = abs;
    }
    writeJsonAtomic(SETTINGS, s);
    return wallpaperInfo();
  },
  'POST /api/wallpaper/open': async () => {
    const { folder } = await wallpaperInfo();
    if (!folder || !fs.existsSync(folder)) throw new Error('还没有壁纸文件夹，先选一个');
    spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  },
  // 放进壁纸文件夹：{ path }（data 里的相对路径）
  'POST /api/wallpaper/copy': async (req) => copyToWallpapers((await body(req)).path),
  // 设成桌面背景：{ path }。正在幻灯片放映的话，Windows 会改成只放这一张（页面上先问过）
  'POST /api/wallpaper/set': async (req) => {
    const src = wallpaperSource((await body(req)).path);
    await wallpaperTool('set', src);
    return { ok: true };
  },

  // 在资源管理器里选中某个文件（data 里的相对路径）
  'POST /api/reveal': async (req) => {
    const b = await body(req);
    const p = resolveData(b.path || '');
    // 配方的出图文件夹还没建（比如刚加了新版本、新动作）：先建好再打开
    if (p && !fs.existsSync(p) && /^recipes\/[^/]+\/outputs(\/[^/]+){1,2}$/.test(b.path || '') && !path.extname(p)) fs.mkdirSync(p, { recursive: true });
    if (!p || !fs.existsSync(p)) throw new Error('找不到这个文件或文件夹');
    const isDir = fs.statSync(p).isDirectory();
    if (process.platform === 'win32') spawn('explorer.exe', isDir ? [p] : ['/select,', p], { detached: true, stdio: 'ignore' }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [isDir ? p : path.dirname(p)], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  },

  // 打开在线工具的网页（即梦、Midjourney……）：{ tool: 工具 id, refresh }。网址只认工具清单里的 site，不收页面传来的网址。
  // 用 Edge 的应用窗口开（和 tools/start.ps1 开配方簿一样：平常的 Edge 资料，登录状态共用，图能直接拖回配方簿），
  // app/open-site.ps1 再把它摆到配方簿旁边。这些网站都不让嵌进别的页面（X-Frame-Options: SAMEORIGIN），所以只能另开窗口。
  // refresh：这个工具上次开的窗口还开着，就带到前台按 F5（app/site-windows.mjs），返回 { refreshed, focused }；关了就照常另开一个（opened）。
  // 没有 Edge / Chrome（或不是 Windows）返回 { ok: false }，页面改用新标签页开。
  'POST /api/open-site': async (req) => {
    const b = await body(req);
    const t = listTools(DATA).find(t => t.id === b.tool);
    if (!t) throw new Error('没有这个出图工具：' + (b.tool || ''));
    if (!/^https?:\/\//i.test(t.site || '')) throw new Error(`「${t.name}」没写网址（工具清单的 site）`);
    if (b.refresh) {
      const r = await siteWins.refresh(t.id);
      if (r.alive) return { ok: true, site: t.site, refreshed: !!r.refreshed, focused: !!r.focused };
    }
    const dry = !!process.env.RECIPE_OPEN_DRYRUN; // 测试用：不真开窗口，用假窗口
    const exe = dry ? 'dry' : await appBrowser();
    if (!exe) return { ok: false, site: t.site };
    siteWins.open(t.id, exe, t.site).then(r => { if (r?.error) console.error('开窗口出错：', r.error); });
    return { ok: true, site: t.site, opened: true, ...(dry ? { dry: true } : {}) };
  },
  // 哪些在线工具的窗口（从配方簿开的）还开着：{ open: [工具 id] }。「出图工具」菜单打开时问，开着的那行显示「刷新」
  'GET /api/site-windows': async () => ({ open: await siteWins.openIds() }),
};

const siteWins = siteWindows({ appDir: APP_DIR });

// 开应用窗口用的浏览器：Edge，没有找 Chrome（和 tools/start.ps1 的 Find-AppBrowser 一样查 App Paths），都没有返回 null
let appBrowserCache;
function appBrowser() {
  if (appBrowserCache !== undefined) return Promise.resolve(appBrowserCache);
  if (process.platform !== 'win32') return Promise.resolve(appBrowserCache = null);
  const query = key => new Promise(res => execFile('reg.exe', ['query', key, '/ve'], { windowsHide: true }, (err, out) => {
    const m = !err && /REG_SZ\s+(.+)/.exec(out || '');
    const p = m && m[1].trim().replace(/^"|"$/g, '');
    res(p && fs.existsSync(p) ? p : null);
  }));
  return (async () => {
    for (const exe of ['msedge.exe', 'chrome.exe'])
      for (const hive of ['HKCU', 'HKLM']) {
        const p = await query(`${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`);
        if (p) return appBrowserCache = p;
      }
    return appBrowserCache = null;
  })();
}

// ---- 用本机 ComfyUI 出图：一次一个任务，在后台跑，页面轮询进度 ----
const comfyJobs = []; // { id, recipe, version, model, count, done, state: 'running'|'done'|'error', error, runs: [], startedAt, step }
let comfyBusy = null;
// 任务的进度：job.progress，格式和出图命令的 @progress 一样（页面上同一个进度条，/api/comfy/jobs 带上已经多少秒）。
// 检查、上传这种短的只写 job.step（进度清空，页面是来回走的条）；启动 ComfyUI 按 90 秒估；
// 出图先是「读模型、准备中」按这个模型以前一张用多少秒估，websocket 收到采样步数后按真实步数走
function comfyStep(job, step) { job.step = step; job.progress = null; }
const comfyStartStep = job => step => {
  job.step = step;
  if (job.progress?.stage !== 'starting') job.progress = { stage: 'starting', label: '正在启动 ComfyUI', estimate: 90, startedAt: Date.now(), limit: '3 分钟' };
};
function comfyTypical(job) {
  const s = comfyJobs.filter(j => j.state === 'done' && j.model === job.model && j.op === job.op && j.try === job.try).flatMap(j => j.secs || []).slice(-20).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 60;
}
function comfyTrack(job, label, { done = 0, total = 1 } = {}) {
  const base = { stage: 'loading', label, estimate: comfyTypical(job), startedAt: Date.now(), done, total };
  job.progress = base;
  return ({ value, max }) => {
    const stepsAt = job.progress?.stepsAt ?? Math.round((Date.now() - base.startedAt) / 1000);
    job.progress = { ...base, stage: 'steps', value, max, stepsAt };
  };
}
const comfyJobView = j => ({ ...j, progress: j.state === 'running' && j.progress ? { ...j.progress, elapsed: Math.round((Date.now() - j.progress.startedAt) / 1000) } : null });
const normModel = t => String(t || '').toLowerCase().replace(/\s+/g, '');
function findProfile(model) {
  return listModels().find(m => [m.name, m.id, ...(m.aliases || [])].some(a => normModel(a) === normModel(model)));
}
// 一版里给某个模型的那份提示词：主模型就是 prompt + settings，别的在 renders 里
function renderFor(v, model) {
  if (normModel(v.settings?.['模型']) === normModel(model)) return { prompt: v.prompt || '', negative: v.negative, settings: v.settings || {}, main: true };
  const x = (v.renders || []).find(y => normModel(y.model) === normModel(model));
  return x ? { prompt: x.prompt || '', negative: x.negative, settings: x.settings || {}, main: false } : null;
}
// ---- 导入的 ComfyUI 工作流：<名字>.json（Export (API) 导出的）+ <名字>.map.json（映射）----
// 默认的在 app/defaults/workflows；导入的、改过映射的存进数据文件夹的 workflows/，同名的盖过默认的
const WF_DIR = path.join(DATA, 'workflows');
const WF_DEFAULT = path.join(DEFAULTS, 'workflows');
const wfDirOf = id => fs.existsSync(path.join(WF_DIR, id + '.json')) ? WF_DIR : WF_DEFAULT;
// 找不到就按工作流 map.json 里的 aliases 找（改过名的旧名字，如 noobai-xl-1.1 → sdxl-t2i）
function loadWorkflow(id) {
  if (!id || workflowId(id) !== id) return null;
  try { return findWorkflow([WF_DIR, WF_DEFAULT], id); } catch { return null; }
}
// 方案某个槽要传给 buildGraph 的底模、LoRA（schemeStack）；写错了（没登记、架构不搭）直接报错
// overrides：这次出图临时改的 LoRA 强度（{ 模型文件 id: 强度 }，0 = 不挂；parseLoraOverrides），不改方案
function stackFor(prof, slot, wf, overrides) {
  const st = schemeStack(prof, listModelFiles(DATA), { slot, wf, overrides: parseLoraOverrides(overrides) });
  return { checkpoint: st.checkpoint, loras: st.loras };
}
// 出图记录里记的组成：{ scheme, workflow, checkpoint?, loras? }
const comfyRecord = (prof, wf, st) => ({ scheme: prof.id, workflow: wf.id, ...(st.checkpoint ? { checkpoint: st.checkpoint } : {}), ...(st.loras.length ? { loras: st.loras.map(l => ({ file: l.id, name: l.name, strength: l.strength })) } : {}) });
function allWorkflows() {
  const seen = new Map();
  for (const dir of [WF_DEFAULT, WF_DIR]) for (const w of listWorkflows(dir)) seen.set(w.id, w);
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}
// 改默认工作流的映射：节点图一起拷进数据文件夹，以后用数据文件夹这份
function saveWorkflowMeta(id, meta) {
  const graph = wfDirOf(id) === WF_DIR ? null : readWorkflow(WF_DEFAULT, id)?.graph;
  saveWorkflow(WF_DIR, id, graph, meta);
}
// 跑之前查一遍本机有没有这些节点和模型文件；拿不到 /object_info 返回 null（不拦着，跑的时候 ComfyUI 自己会报）
async function preflight(url, wf, stack) {
  const info = await objectInfo(url);
  if (!info) return null;
  // 按方案接好底模、LoRA 再查，缺 LoRA 文件也查得出来
  const c = checkWorkflow(stack ? buildGraph(wf.graph, wf.mapping, stack) : wf.graph, wf.mapping, info);
  if (!c.ok) throw new Error(`工作流「${wf.name || wf.id}」在本机跑不了：` + problemText(c));
  return info;
}
// 出图设置里的步数、CFG、采样器（写在这一版或这份提示词的 settings 里）
const genSettings = s => ({ steps: s?.['步数'], cfg: s?.['CFG'] ?? s?.['cfg'], sampler: s?.['采样器'], refWeight: s?.['参考图强度'], refStart: s?.['参考图起始'] });
// 本机 ComfyUI 装在哪：这台电脑的本机设置（app/settings.local.json 的 comfyHome，tools/setup.ps1 -ComfyHome 写的）优先，
// 没有就用模型档案里第一个写了 comfy.home 的（档案跟着数据进 git，换了电脑装的位置可能不一样），
// 都没写就到常见位置找（comfy.mjs 的 detectComfyHome：各盘根目录、用户文件夹下的 ComfyUI 便携版）
// ComfyUI 闲着自动释放：开着不出图，模型一直留在内存和显卡里（Qwen-Image 闲着要占十几 GB 内存、两 GB 显存）。
// 每分钟看一眼：队列里有活，或者最近一单是没多久前出完的，就不动；闲够 settings.local.json 的 comfyIdleFreeMinutes
// （默认 20，写 0 不自动）就让它卸掉模型，和「释放显存」按钮一样，不关程序，下次出图重新读，第一张慢一些。
// 配方簿、出图命令、ComfyUI 自己网页上出的图都算（看的是 ComfyUI 的队列和历史）
// 第二档：闲够 comfyIdleStopMinutes（默认 60，写 0 不自动关）就整个关掉（释放了模型，进程闲着还占约 4 GB 内存）。
// 关之前再看一次队列和 comfyBusy。关了以后配方页、设定图、修手修脸、出图命令要用时都会自己再启动。
const COMFY_IDLE_DEFAULT = 20, COMFY_STOP_DEFAULT = 60;
const comfyIdle = { upSince: 0, busyAt: 0, freedAt: 0, stoppedAt: 0 };
const minutesSetting = (k, d) => { const v = Number(readSettings()[k] ?? d); return Number.isFinite(v) && v > 0 ? v : 0; };
const comfyIdleMinutes = () => minutesSetting('comfyIdleFreeMinutes', COMFY_IDLE_DEFAULT);
const comfyStopMinutes = () => minutesSetting('comfyIdleStopMinutes', COMFY_STOP_DEFAULT);
// 返回 { freed, stopped, idleSince }：freed / stopped 这一次做了才是 true / false，没做是 null
async function comfyIdleCheck(now = Date.now()) {
  const min = comfyIdleMinutes(), stopMin = comfyStopMinutes();
  const none = { freed: null, stopped: null, idleSince: null };
  if ((!min && !stopMin) || comfyStarting) return none;
  const { url } = comfyConfig();
  const get = async q => (await fetch(url + q, { signal: AbortSignal.timeout(3000) })).json();
  let q, h;
  const queueBusy = q => !!(q.queue_running?.length || q.queue_pending?.length);
  try { q = await get('/queue'); h = await get('/history?max_items=1'); } catch { comfyIdle.upSince = 0; return none; } // 没开
  comfyIdle.upSince ||= now;
  if (comfyBusy || queueBusy(q)) { comfyIdle.busyAt = now; comfyIdle.idleSince = 0; return none; }
  const lastJob = Math.max(0, ...Object.values(h || {}).flatMap(x => x?.status?.messages || []).map(m => Number(m?.[1]?.timestamp) || 0));
  const since = Math.max(comfyIdle.busyAt, lastJob || comfyIdle.upSince);
  const idle = now - since, res = { ...none, idleSince: since };
  comfyIdle.idleSince = since;
  // 闲够了关的时间：直接关（不用先释放）；关之前再确认一次队列空、配方簿这边没在出
  if (stopMin && idle >= stopMin * 60e3 && comfyIdle.stoppedAt < since) {
    try { if (comfyBusy || comfyStarting || queueBusy(await get('/queue'))) { comfyIdle.busyAt = now; return none; } } catch { return none; }
    comfyIdle.stoppedAt = now;
    try {
      res.stopped = !!(await stopComfy(url)).stopped;
      if (res.stopped) { console.log(`ComfyUI 闲了 ${Math.round(idle / 60e3)} 分钟，已自动关掉`); comfyIdle.upSince = 0; }
    } catch (e) { console.log('ComfyUI 自动关闭没成功：' + e.message); res.stopped = false; }
    return res;
  }
  if (!min || idle < min * 60e3 || comfyIdle.freedAt >= since) return res;
  comfyIdle.freedAt = now;
  try {
    const r = await fetch(url + '/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) });
    if (r.ok) console.log(`ComfyUI 闲了 ${Math.round(idle / 60e3)} 分钟，已自动释放显存和内存`);
    res.freed = r.ok;
  } catch { res.freed = false; }
  return res;
}

// ComfyUI 队列里有几单（在出的 + 排队的）；问不到是 null。出图命令、ComfyUI 自己网页上出的图也在这里
async function comfyQueueLen(url) {
  try { const q = await (await fetch(url + '/queue', { signal: AbortSignal.timeout(2000) })).json(); return (q.queue_running?.length || 0) + (q.queue_pending?.length || 0); } catch { return null; }
}
function comfyConfig() {
  const p = listModels().find(m => m.comfy?.home);
  return { url: p?.comfy?.url || listModels().find(m => m.comfy?.url)?.comfy?.url || COMFY_URL, home: readSettings().comfyHome || p?.comfy?.home || detectComfyHome() };
}
const comfyHomeFor = prof => readSettings().comfyHome || prof?.comfy?.home || comfyConfig().home;
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function mustWorkflow(wid) {
  const w = loadWorkflow(wid);
  if (!w) throw Object.assign(new Error('没有这个工作流：' + wid), { code: 404 });
  return w;
}
// 能挂工作流的地方：出图，和要裁块改图的操作（修手、修脸……）
function workflowSlots() {
  return [{ id: 'generate', name: '出图' }, { id: 'img2img', name: '图生图' }, ...Object.entries(OPERATIONS).filter(([, o]) => o.input === 'region').map(([id, o]) => ({ id, name: o.name }))];
}
// 每个工作流被哪些模型的哪一项用着：{ 工作流: [{ model, modelName, slot, slotName }] }
function workflowUsers() {
  const out = {}, slots = Object.fromEntries(workflowSlots().map(s => [s.id, s.name]));
  const add = (wf, m, slot) => { if (wf) (out[wf] ||= []).push({ model: m.id, modelName: m.name, slot, slotName: slots[slot] || slot }); };
  for (const m of listModels()) {
    add(m.comfy?.workflow, m, 'generate');
    add(m.img2img?.workflow, m, 'img2img');
    for (const [op, o] of Object.entries(m.operations || {})) add(o?.workflow, m, op);
  }
  return out;
}
function workflowDetail(wid) {
  const { graph, ...meta } = mustWorkflow(wid);
  return { ...meta, fields: WF_FIELDS, candidates: mappingCandidates(graph), nodes: Object.fromEntries(Object.entries(graph).map(([k, n]) => [k, n.class_type])), usedBy: workflowUsers()[wid] || [] };
}
// 改模型档案：slot 是 generate 就改 comfy.workflow，是操作就改 operations.<操作>.workflow。
// 去掉操作的工作流 = 这个操作改回手动做（配方簿给裁块和提示词，用户自己去别处出图）
function setModelWorkflow(modelId, slot, wf, remove = false) {
  const src = layeredPath(DATA, 'models', modelId + '.json');
  const p = inside(path.join(DATA, 'models'), modelId + '.json');
  if (!p || !src) throw new Error('没有这个模型档案：' + modelId);
  if (!workflowSlots().some(s => s.id === slot)) throw new Error('不能给「' + slot + '」挂工作流');
  if (wf && !loadWorkflow(wf)) throw new Error('没有这个工作流：' + wf);
  const m = readJson(src); // 默认档案：改好的存进数据文件夹的 models/，代码里的不动
  if (slot === 'generate') {
    m.comfy ||= {};
    if (wf) m.comfy.workflow = wf; else delete m.comfy.workflow;
  } else if (slot === 'img2img') {
    if (wf) m.img2img = { ...(m.img2img || {}), workflow: wf }; else delete m.img2img;
  } else {
    m.operations ||= {};
    const { workflow, ...rest } = m.operations[slot] || {};
    if (remove) delete m.operations[slot]; // 这个模型不做这个操作，配方页不列
    else m.operations[slot] = wf ? { ...rest, workflow: wf } : rest;
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJsonAtomic(p, m);
  return { id: modelId, comfy: m.comfy, img2img: m.img2img, operations: m.operations };
}
// 改出图方案的组成：{ checkpoint?: 模型文件 id（null = 用工作流里的）, loras: [{ file, strength, clip? }] }。
// 先按 schemeStack 查一遍（没登记、不是 LoRA、架构不搭、强度不对都拒绝），再存进数据文件夹的 models/（默认档案不动）
function setComposition(modelId, b) {
  const src = layeredPath(DATA, 'models', modelId + '.json');
  const p = inside(path.join(DATA, 'models'), modelId + '.json');
  if (!p || !src) throw new Error('没有这个出图方案：' + modelId);
  const m = readJson(src);
  const comfy = { ...(m.comfy || {}) };
  if ('checkpoint' in b) { if (b.checkpoint) comfy.checkpoint = String(b.checkpoint); else delete comfy.checkpoint; }
  if (Array.isArray(b.loras)) comfy.loras = b.loras.map(l => ({ file: String(l.file || ''), strength: Number(l.strength), ...(l.clip != null && l.clip !== '' ? { clip: Number(l.clip) } : {}) }));
  const files = listModelFiles(DATA);
  if (comfy.checkpoint && fileByRef(comfy.checkpoint, files)?.type !== 'checkpoint') throw new Error('底模要选登记过的底模文件');
  const next = { ...m, comfy };
  const base = listModels().find(x => x.id === modelId);
  schemeStack({ ...base, ...next, id: modelId }, files, { wf: loadWorkflow(comfy.workflow) }); // 写错了在这里抛
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJsonAtomic(p, next);
  return { id: modelId, comfy };
}
// 另存为新方案：{ name } → 数据文件夹 models/<新 id>.json，写 basedOn 指回原方案（没写的栏沿用它），组成和工作流照抄
function saveSchemeAs(modelId, b) {
  const src = layeredPath(DATA, 'models', modelId + '.json');
  if (!src) throw new Error('没有这个出图方案：' + modelId);
  const m = readJson(src);
  const name = String(b.name || '').trim();
  if (!name) throw new Error('给新方案起个名字');
  const all = listModels();
  if (all.some(x => normModel(x.name) === normModel(name))) throw new Error('已经有叫「' + name + '」的方案了');
  const taken = new Set(all.map(x => x.id));
  const want = String(b.id || name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const stem = want.length >= 3 ? want : modelId;
  let id = stem;
  for (let n = 2; taken.has(id); n++) id = stem + '-' + n;
  const out = { name, tool: m.tool, ...(m.family ? { family: m.family } : {}), basedOn: modelId, status: '试验性：新方案，还没出过图',
    comfy: { ...(m.comfy || {}) }, ...(m.img2img ? { img2img: m.img2img } : {}), ...(m.operations ? { operations: m.operations } : {}) };
  const p = inside(path.join(DATA, 'models'), id + '.json');
  if (!p) throw new Error('方案名字不对');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJsonAtomic(p, out);
  return { id, ...out };
}
// 本机 ComfyUI models 文件夹扫一遍（异步，结果记着；?fresh=1 重扫）。几个请求一起来只扫一次
let modelScan = null, modelScanning = null;
async function scanModelFiles(fresh = false) {
  const home = comfyConfig().home;
  if (!fresh && modelScan && modelScan.home === home) return modelScan;
  modelScanning ||= scanModels(home).then(r => (modelScan = { ...r, home, at: Date.now() })).finally(() => { modelScanning = null; });
  return modelScanning;
}
const hashCache = new Map(); // 路径|大小|修改时间 → sha256
const scannedItem = async b => {
  const sc = await scanModelFiles();
  const item = sc.files.find(x => x.folder === b.folder && x.rel === b.rel);
  if (!item) throw new Error('本机 models 里没找到这个文件，先「↻」重新扫一遍');
  return { sc, item };
};
const COMFY_LOG = path.join(APP_DIR, 'comfyui.log');
let comfyStarting = null; // 正在启动时的 Promise，几个请求一起等它
// 开着就直接返回；没开、又知道装在哪，就在后台（不留黑窗口）启动，等到网页能连上
async function ensureComfy(url, home, onStep) {
  if (await comfyStatus(url)) return;
  if (!home) throw new Error('ComfyUI 没开，也不知道装在哪（本机设置 comfyHome、模型档案 comfy.home 都没写，常见位置也没找到），没法自动启动：运行 tools\\setup.ps1 -ComfyHome <便携版文件夹>');
  if (!comfyStarting) comfyStarting = (async () => {
    const py = path.join(home, 'python_embeded', 'python.exe'), main = path.join(home, 'ComfyUI', 'main.py');
    if (!fs.existsSync(py) || !fs.existsSync(main)) throw new Error('在 ' + home + ' 找不到 ComfyUI 便携版（python_embeded、ComfyUI\\main.py）');
    onStep?.('正在启动 ComfyUI');
    const log = fs.openSync(COMFY_LOG, 'w');
    const child = spawn(py, ['-s', main, '--windows-standalone-build'], { cwd: home, windowsHide: true, detached: true, stdio: ['ignore', log, log] });
    let exited = null;
    child.on('exit', code => { exited = code; });
    child.unref();
    fs.closeSync(log);
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
      await new Promise(res => setTimeout(res, 1500));
      if (await comfyStatus(url)) return;
      if (exited !== null) {
        const tail = fs.readFileSync(COMFY_LOG, 'utf8').trim().split('\n').slice(-3).join(' / ');
        throw new Error('ComfyUI 没启动起来：' + tail.slice(0, 300) + '（完整的在 app/comfyui.log）');
      }
      onStep?.(`正在启动 ComfyUI，已经 ${Math.round((Date.now() - t0) / 1000)} 秒`);
    }
    throw new Error('ComfyUI 启动 3 分钟还没好，看看 app/comfyui.log');
  })().finally(() => { comfyStarting = null; });
  await comfyStarting;
}
// 关掉 ComfyUI：只关监听这个端口、而且命令行里确实是 ComfyUI main.py 的那个进程（连带它的子进程）
// 测试里设 RECIPE_COMFY_STOP_DRYRUN=1：不去杀进程，当作关掉了
function stopComfy(url) {
  if (process.env.RECIPE_COMFY_STOP_DRYRUN) return Promise.resolve({ stopped: true, dryRun: true });
  const port = Number(new URL(url).port || 80);
  const ps = `$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $c) { 'none'; exit }; $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"; if ($p.CommandLine -notmatch 'ComfyUI' -or $p.CommandLine -notmatch 'main\.py') { 'other'; exit }; Stop-Process -Id $c.OwningProcess -Force; 'stopped'`;
  return new Promise((resolve, reject) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20000 }, (err, out) => {
    if (err) return reject(new Error('关不掉 ComfyUI：' + err.message));
    const r = String(out).trim().split(/\s+/).pop();
    if (r === 'other') return reject(new Error(`端口 ${port} 上跑的不是 ComfyUI，没有关`));
    resolve({ stopped: r === 'stopped' });
  }));
}

// 出图记录和这一版对不上的参数 → run._off（只给页面看，不写回文件）。出图方案现在的 LoRA 强度每个模型算一次
function withRunChecks(recipes) {
  const files = listModelFiles(DATA), cache = new Map();
  const schemeLoras = model => {
    if (!model) return null;
    if (!cache.has(model)) {
      let ls = null;
      try {
        const prof = findProfile(model), wf = prof?.comfy?.workflow && loadWorkflow(prof.comfy.workflow);
        if (wf) ls = schemeStack(prof, files, { slot: 'generate', wf }).loras.map(l => ({ file: l.id, strength: l.strength }));
      } catch { /* 方案写坏了就不比 LoRA */ }
      cache.set(model, ls);
    }
    return cache.get(model);
  };
  for (const r of recipes) {
    if (r._error || r.kind === 'convert') continue;
    for (const x of r.runs || []) {
      const v = (r.versions || []).find(y => y.id === x.version);
      const off = runMismatch(x, v, x.comfy ? schemeLoras(x.model || v?.settings?.['模型']) : null);
      if (off.length) x._off = off;
    }
  }
  return recipes;
}
// 配方页 ComfyUI 出图要用的：这一版、出图方案、工作流（有参考图、方案有 comfy.refWorkflow 就用接 IP-Adapter 的）、这份提示词、预填的值
function comfyPlan(id, b) {
  const r = readJson(recipePath(id));
  const v = (r.versions || []).find(x => x.id === b.version);
  if (!v) throw new Error('没有这个版本：' + b.version);
  const prof = findProfile(b.model);
  if (!prof?.comfy?.workflow) throw new Error('这个模型还不能用 ComfyUI 出图（模型档案里没写 comfy.workflow）');
  const withRef = !!((v.uploads || []).length && prof.comfy.refWorkflow);
  const wfKey = withRef ? 'refWorkflow' : 'workflow';
  const wf = loadWorkflow(prof.comfy[wfKey]);
  if (!wf) throw new Error(`找不到工作流 ${prof.comfy[wfKey]}（模型档案 comfy.${wfKey} 写的；数据文件夹 workflows/ 和 app/defaults/workflows 里都没有），去「模型」页重新导入`);
  const stack = stackFor(prof, 'generate', wf);
  const rd = renderFor(v, b.model);
  if (!rd || !rd.prompt.trim()) throw new Error('这一版还没有给「' + b.model + '」的提示词');
  return { r, v, prof, wf, stack, rd, withRef, defaults: comfyDefaults(rd, wf, withRef) };
}
// 「另存成新的一版」：见 POST /api/recipes/:id/comfy-save
function saveComfyBatch(id, b) {
  const { r, v, rd, defaults } = comfyPlan(id, b);
  const mine = (r.runs || []).filter(x => x.version === v.id && x.comfy?.batch === b.batch);
  if (!b.batch || !mine.length) throw new Error('找不到这一批出图');
  const g = mine.find(x => x.gen?.positive != null)?.gen;
  if (!g) throw new Error('这一批没记下用的提示词');
  const to = { prompt: g.positive, negative: g.negative ?? '' };
  const fix = promptChangeText(defaults, to);
  if (!fix) throw new Error('这一批的提示词和这一版一样，不用存');
  // 这一版的出图都是这一批的（没照原来的提示词出过）→ 直接改这一版
  const inPlace = (r.runs || []).every(x => x.version !== v.id || x.comfy?.batch === b.batch);
  const summary = String(b.summary ?? '').trim();
  if (b.dry) return { version: inPlace ? v.id : nextVersionId(r), created: !inPlace, summary: inPlace ? (v.summary || '') : `在 ${v.id} 基础上改了提示词`, fix };
  const change = { problem: '出图框里试了改提示词', fix };
  const setPrompt = ver => {
    const t = rd.main ? ver : (ver.renders || []).find(x => normModel(x.model) === normModel(b.model));
    t.prompt = to.prompt;
    // 负向：和原来一样就不动（原来没写的照工作流），改了才写进去
    if (String(to.negative).trim() !== String(defaults.negative).trim()) t.negative = to.negative;
  };
  let target = v;
  if (inPlace) {
    setPrompt(v);
    if (summary) v.summary = summary;
    (v.changes ||= []).push(change);
  } else {
    target = structuredClone(v);
    Object.assign(target, { id: nextVersionId(r), date: today(), basedOn: v.id, summary: summary || `在 ${v.id} 基础上改了提示词`, changes: [change] });
    setPrompt(target);
    r.versions.push(target);
  }
  for (const x of mine) x.comfy.savedAs = target.id;
  writeJsonAtomic(recipePath(id), r);
  return { version: target.id, created: !inPlace };
}
// 这一批实际用的值，记进每张图的 gen（图片文件里读得到的照留，这里写的盖过它）
function usedGen(ctx, seed) {
  const g = ctx.gen;
  if (!g) return null;
  const loras = (ctx.stack?.loras || []).map(l => ({ name: l.name, weight: l.strength }));
  return { tool: 'ComfyUI', positive: ctx.prompt, negative: ctx.negative ?? g.negative, seed, ...(g.steps != null ? { steps: g.steps } : {}), ...(g.cfg != null ? { cfg: g.cfg } : {}),
    ...(loras.length ? { loras } : {}), ...(g.withRef && g.refWeight != null ? { refWeight: g.refWeight } : {}), ...(g.withRef && g.refStart != null ? { refStart: g.refStart } : {}) };
}
// 出图框改过的步数、CFG、参考图强度和起始（没改的就是这一版的，照样传）
const comfyNums = g => !g ? {} : Object.fromEntries(['steps', 'cfg', 'refWeight', 'refStart'].filter(k => g[k] != null).map(k => [k, g[k]]));
async function runComfyJob(job, ctx) {
  const { url, wf, refs, prompt, negative, width, height, resolution, settings, stack = { loras: [] } } = ctx;
  try {
    await ensureComfy(url, ctx.home, comfyStartStep(job));
    comfyStep(job, '检查节点和模型文件');
    const info = await preflight(url, wf, stack);
    comfyStep(job, '上传参考图');
    const names = [];
    for (const [i, file] of refs.entries()) names.push(await comfyUpload(url, fs.readFileSync(file), `recipe_${i + 1}_${safeName(path.basename(file))}`));
    for (let i = 0; i < job.count; i++) {
      const seed = seedFor(ctx.seed, i);
      const t0 = Date.now();
      job.step = `第 ${i + 1}/${job.count} 张`;
      const onProgress = comfyTrack(job, job.count > 1 ? `ComfyUI 出第 ${i + 1}/${job.count} 张` : 'ComfyUI 出图', { done: i, total: job.count });
      const graph = buildGraph(wf.graph, wf.mapping, { ...stack, images: names, prompt, negative: negative === '' ? ' ' : negative, seed, width, height, resolution, ...genSettings(settings), ...comfyNums(ctx.gen) }, { samplers: samplerChoices(info) });
      if (graph._notes.length) job.notes = graph._notes;
      const outs = await comfyRun(url, graph, { onProgress, onTick: () => { job.elapsed = Math.round((Date.now() - t0) / 1000); } });
      // 存进 outputs/<版本>/ 并记成出图：写文件和改 JSON 在同一段同步代码里，免得读库时把新文件当成手放进来的再记一次
      const p = recipePath(job.recipe);
      const r = readJson(p);
      r.runs ||= [];
      const folder = runFolder(job.version, '');
      const outDir = path.join(path.dirname(p), folder);
      fs.mkdirSync(outDir, { recursive: true });
      for (const o of outs) {
        let fname = `comfy-${new Date().toISOString().slice(0, 10)}-${seed}.png`;
        for (let k = 2; fs.existsSync(path.join(outDir, fname)); k++) fname = `comfy-${new Date().toISOString().slice(0, 10)}-${seed}-${k}.png`;
        fs.writeFileSync(path.join(outDir, fname), o.buf);
        const run = { id: nextRunId(r), version: job.version, date: new Date().toISOString().slice(0, 10), file: `${folder}/${fname}`, score: null, notes: '' };
        if (!ctx.main) run.model = job.model;
        if (ctx.record) run.comfy = ctx.record;
        attachGen(r, run, o.buf);
        const ug = usedGen(ctx, seed);
        if (ug) run.gen = { ...(run.gen || {}), ...ug, ...(ug.loras || !run.gen?.loras ? {} : { loras: run.gen.loras }) };
        r.runs.push(run);
        job.runs.push(run.id);
      }
      writeJsonAtomic(p, r);
      job.done = i + 1;
      job.secs = [...(job.secs || []), Math.round((Date.now() - t0) / 1000)];
    }
    job.state = 'done';
  } catch (e) {
    job.state = 'error';
    job.error = e.message;
  } finally {
    job.step = '';
    comfyBusy = null;
  }
}

function match(method, url) {
  for (const key of Object.keys(routes)) {
    const [m, pattern] = key.split(' ');
    if (m !== method) continue;
    const a = pattern.split('/'), b = url.split('/');
    if (a.length !== b.length) continue;
    const params = {};
    if (a.every((seg, i) => seg.startsWith(':') ? (params[seg.slice(1)] = decodeURIComponent(b[i]), true) : seg === b[i]))
      return { fn: routes[key], params };
  }
  return null;
}

// 只接受本机页面发来的请求：Host 必须是本机（防 DNS 重绑定）；写操作的 Origin 必须是本应用（防别的网页冒用，让 Claude 乱改文件）
const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]);
function trusted(req) {
  if (!LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase())) return false;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  return origin ? LOCAL_HOSTS.has(origin.replace(/^https?:\/\//, '').toLowerCase()) : false;
}

const chat = createChat({
  DATA,
  readCards: () => ({ characters: listKind('characters', 'character.json'), styles: listStyles() }),
  resolveImage: rel => { const p = typeof rel === 'string' && resolveData(rel); return p && IMAGE_EXT.has(path.extname(p).toLowerCase()) ? p : null; },
});
onJsonWrite = chat.noteWrite;
Object.assign(routes, {
  'GET /api/chat': (req, p, url) => chat.thread(url.searchParams.get('ctx') || 'home', PROVIDERS.includes(url.searchParams.get('provider')) ? url.searchParams.get('provider') : 'claude'),
  // 设置里显示：每家 AI 能不能用；Codex 没登录时可以点「登录 Codex」
  'GET /api/ai/status': async () => Object.fromEntries(await Promise.all(PROVIDERS.map(async p => [p, await chat.status(p)]))),
  'POST /api/codex/login': () => chat.codexLogin(),
  'POST /api/claude/login': () => chat.claudeLogin(),
  'POST /api/claude/login/code': async req => chat.claudeLoginCode((await body(req)).code),
  'POST /api/chat/stop': () => ({ stopped: chat.stop() }),
  'POST /api/chat/undo': async req => { const b = await body(req); return chat.undo(b.ctx, b.turn); },
  'POST /api/chat/reset': async req => { const b = await body(req); return chat.reset(b.ctx); },
  // 设置里的「清理缓存」：AI 看图用的缩略图、打分裁的手和脸
  'GET /api/cache': () => chat.cacheInfo(),
  // ComfyUI 开着没有（模型档案里写了 comfy.url 就用那个，默认本机 8188）
  // local：这台电脑选了带 ComfyUI 工作流的模型（顶栏的小圆点只在这时显示）；idleSince：从什么时候开始闲着（后台每分钟看一次时记的）
  // 本机 ComfyUI 装在哪（不去问 ComfyUI）：setting 是本机设置里写的，auto 是自动找到的
  'GET /api/comfy/home': () => ({ home: comfyConfig().home || '', setting: readSettings().comfyHome || '' }),
  // 「模型」页选 ComfyUI 的文件夹：{ home }，传空就是改回自动找。要选便携版那一层（里面有 ComfyUI 和 python_embeded）
  'POST /api/comfy/home': async req => {
    const dir = String((await body(req)).home || '').trim().replace(/^"(.*)"$/, '$1');
    const s = readSettings();
    if (!dir) delete s.comfyHome;
    else {
      const abs = path.resolve(dir);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('找不到这个文件夹：' + dir);
      if (!isComfyHome(abs)) throw new Error('这个文件夹里没找到 ComfyUI：要选便携版那一层（里面有 ComfyUI 和 python_embeded 两个文件夹）');
      s.comfyHome = abs;
    }
    writeJsonAtomic(SETTINGS, s);
    return { home: comfyConfig().home || '', setting: s.comfyHome || '' };
  },
  'GET /api/comfy/status': async () => {
    const c = comfyConfig(), status = await comfyStatus(c.url), queue = status ? await comfyQueueLen(c.url) : null;
    return { status, url: c.url, home: c.home, starting: !!comfyStarting, busy: !!comfyBusy, queue, local: listModels().some(m => m.comfy?.workflow && (!Array.isArray(readSettings().models) || readSettings().models.includes(m.id))),
      idleFreeMinutes: comfyIdleMinutes(), autoFreedAt: comfyIdle.freedAt || null, idleStopMinutes: comfyStopMinutes(), autoStoppedAt: comfyIdle.stoppedAt || null,
      idleSince: status && !comfyBusy && !queue && comfyIdle.upSince ? comfyIdle.idleSince || null : null };
  },
  // 测试用：马上按「现在」或给的时间（now）检查一次闲置释放
  'POST /api/comfy/idle-check': async req => { const b = await body(req); return comfyIdleCheck(b.now ? Number(b.now) : undefined); },
  'POST /api/comfy/start': async () => { const c = comfyConfig(); await ensureComfy(c.url, c.home); return { status: await comfyStatus(c.url) }; },
  // 释放显存：让 ComfyUI 把模型从显卡和内存里卸掉（不关程序，下次出图重新读，第一张会慢）
  'POST /api/comfy/free': async () => {
    const c = comfyConfig();
    if (comfyBusy || await comfyQueueLen(c.url)) throw new Error('正在出图，等出完再释放');
    if (!(await comfyStatus(c.url))) return { freed: false };
    const r = await fetch(c.url + '/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) });
    if (!r.ok) throw new Error('ComfyUI 没释放：' + r.status);
    return { freed: true };
  },
  'POST /api/comfy/stop': async () => {
    const { url } = comfyConfig();
    if (comfyBusy || await comfyQueueLen(url)) throw new Error('正在出图，等出完再关');
    return stopComfy(url);
  },
  'GET /api/comfy/jobs': () => comfyJobs.slice(-10).map(comfyJobView),
  // 正在出的图（只读）：重启配方簿.cmd 先问这里，有的话弹窗确认（任务和进度都在内存里，重启就丢）
  'GET /api/busy': () => {
    const draw = [...drawJobs.values()].filter(j => j.state === 'running').length;
    const comfy = comfyJobs.filter(j => j.state === 'running').length;
    // 批量重转：正在转（不算停在报价等确认的；出图命令那部分已经算在 draw 里，这里只多算本机步骤那种）
    const batch = [...convertBatches.values()].filter(b => b.state === 'running' && !b.job).length;
    const download = civitaiJobs.filter(j => j.state === 'running').length;
    return { draw, comfy, batch, download, running: draw + comfy + batch };
  },
  // 代码有没有更新：后台启动时记下的版本（BOOT）比现在磁盘上的。?page=页面打开时拿到的 public（页面代码的修改时间）
  // restart：后台代码变了，要重启后台；reload：只有页面变了，刷新就行。pid 给「正在重启…」认新后台用（?quick 只回 pid，不查 git）
  'GET /api/version': async (req, p, url) => {
    if (url.searchParams.has('quick')) return { pid: process.pid, startedAt: STARTED_AT }; // 「正在重启…」每半秒问一次，只要 pid
    const boot = await BOOT, now = await codeVersion(APP_DIR);
    const changedFiles = boot.head && now.head && boot.head !== now.head ? await backendFilesChanged(path.join(APP_DIR, '..'), boot.head, now.head) : undefined;
    return { pid: process.pid, startedAt: STARTED_AT, running: boot, now, ...compareVersions(boot, now, { pageVersion: url.searchParams.get('page'), changedFiles }) };
  },
  // 在页面里重启后台：页面先问过 /api/busy、用户点了确定才发。后台自己退出就没人拉起了，
  // 所以另开一个 tools/start.ps1 -Restart -NoWindow -NoPrompt（不弹「有图在出」的框，不再开窗口），由它关掉这个进程、起新的。
  // 只有 POST，GET 不会触发；和别的写接口一样要本应用的 Origin（trusted()）
  'POST /api/restart': () => {
    const script = path.join(APP_DIR, '..', 'tools', 'start.ps1');
    // 不能用 spawn 的 detached：没有控制台的 PowerShell 5.1 一句不跑就退出（退出码 0）。
    // 所以先开一个短命的 PowerShell，让它用 Start-Process 另起一个隐藏窗口的 PowerShell 跑 start.ps1，那个和这个进程没有关系，关掉这里它照样跑
    const q = s => "'" + s.replace(/'/g, "''") + "'";
    const inner = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `"${script}"`, '-Restart', '-NoWindow', '-NoPrompt'];
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Start-Process powershell.exe -WindowStyle Hidden -ArgumentList ${inner.map(q).join(',')}`];
    if (process.env.RECIPE_RESTART_DRYRUN) return { ok: true, dry: true, args }; // 测试用：不真重启
    if (process.platform !== 'win32') throw new Error('只有 Windows 上能在页面里重启，别的系统请在终端里重开 node app/server.mjs');
    // 等回复发出去再开，免得页面收不到
    setTimeout(() => spawn('powershell.exe', args, { stdio: 'ignore', windowsHide: true, cwd: path.join(APP_DIR, '..') }).on('error', e => console.error('重启没开起来：', e.message)), 100);
    return { ok: true, pid: process.pid };
  },

  // ---- 角色页「设定图」的「生成…」：按 character-design 的模板挑参考图、写提示词（app/sheets.mjs），出图交给 tools/draw.mjs ----
  // 方案：?character&op&look&variant&expression&model → { refs, prompt, ratio, target, note, missing, expressions }
  'GET /api/sheets/plan': (req, p, url) => {
    const q = Object.fromEntries(url.searchParams);
    const c = listKind('characters', 'character.json').find(x => x.id === q.character);
    if (!c) throw Object.assign(new Error('找不到这个角色'), { code: 404 });
    const plan = sheetPlan(c, { ...q, dims: rel => { const f = resolveData(rel); try { return f ? imageDims(f, fs.statSync(f)) : null; } catch { return null; } } });
    if (plan.error) throw new Error(plan.error);
    const prof = listModels().find(m => m.id === q.model);
    return { ...plan, prompt: toRefSyntax(plan.prompt, prof?.refSyntax), expressions: EXPRESSIONS.map(e => e[0]) };
  },
  // 能出图的模型，只列这台电脑选了的（tools/setup.ps1 记在 settings.local.json 的 models）：
  // 即梦按 CLI 的模型列表一项一项列（id 写成 jimeng:<即梦里的模型名>，带比例、分辨率、张数、参考图上限），再加有 ComfyUI 工作流的模型档案
  'GET /api/draw/models': () => drawModels().models,
  // 即梦的模型列表还在后台问（pending）、上次问失败的原因（jimengError）
  'GET /api/draw/models-status': () => { const d = drawModels(); return { pending: d.pending, jimengError: d.jimengError }; },
  // 出图：{ prompt, model, ratio, resolution?, refs: [数据文件夹里的路径], name?, quote?: true } 或 { resume, maxCredits }
  // 即梦先 quote 报价（不扣分），页面上用户点了「出图」才带 maxCredits 续跑。返回任务 id，GET /api/draw/jobs/:id 看进度
  'POST /api/draw': async req => {
    const b = await body(req);
    let args;
    const m = b.resume ? null : drawModels().models.find(x => x.id === b.model);
    if (!b.resume && !m) throw new Error('这台电脑没有这个出图模型：' + b.model);
    if (b.resume) {
      const n = parseInt(b.maxCredits, 10);
      if (!(n >= 0)) throw new Error('要写同意花的积分上限');
      args = ['--resume', String(b.resume), '--max-credits', String(n)];
    } else {
      if (!b.prompt || !b.model || !/^\d+:\d+$/.test(b.ratio || '')) throw new Error('要有提示词、模型和比例');
      const refs = (b.refs || []).map(r => { const f = resolveData(String(r)); if (!f || !fs.existsSync(f)) throw new Error('找不到参考图：' + r); return f; });
      if (m.maxRefs != null && refs.length > m.maxRefs) throw new Error(`${m.name} 最多传 ${m.maxRefs} 张参考图`);
      args = [String(b.prompt), '--model', m.engine === 'jimeng' ? 'jimeng' : m.id, '--ratio', b.ratio, ...refs.flatMap(f => ['--ref', f]),
        '--name', String(b.name || 'sheet').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)];
      if (m.engine === 'jimeng') {
        if (m.ratios && !m.ratios.includes(b.ratio)) throw new Error(`${m.name} 没有 ${b.ratio} 这个比例`);
        const res = m.resolutions.includes(b.resolution) ? b.resolution : m.defaultResolution;
        const count = Math.min(m.countMax, Math.max(m.countMin, parseInt(b.count, 10) || m.countMin));
        args.push('--jimeng-model', m.jimengModel, '--resolution', res, '--count', String(count));
      }
      if (b.quote) args.push('--quote');
      else if (m.engine === 'jimeng') throw new Error('即梦先报价，同意了再出');
    }
    return startDrawJob(args);
  },
  'GET /api/draw/jobs/:id': (req, { id }) => {
    const j = drawJobs.get(id);
    if (!j) throw Object.assign(new Error('找不到这个出图任务'), { code: 404 });
    return { id, state: j.state, result: j.result, error: j.error, log: j.log.slice(-8), progress: j.state === 'running' && j.progress ? { ...j.progress, elapsed: Math.round((Date.now() - j.progress.startedAt) / 1000) } : null };
  },
  // 出好的图（tmp/quick 里）存进角色：{ file（/quick/ 后面的路径）, look, view, note }
  'POST /api/characters/:id/refs/from-quick': async (req, { id }) => {
    const b = await body(req);
    const f = quickPath(b.file);
    if (!f || !fs.existsSync(f)) throw new Error('找不到这张图：' + b.file);
    return addCardRef('characters', id, { filename: path.basename(f), data: fs.readFileSync(f), note: b.note, look: b.look || '', view: b.view || '', analyzed: true });
  },
  // ---- 导入的 ComfyUI 工作流（「模型」页）----
  'GET /api/workflows': () => { const users = workflowUsers(); return { workflows: allWorkflows().map(w => ({ ...w, usedBy: users[w.id] || [] })), fields: WF_FIELDS, slots: workflowSlots() }; },
  'GET /api/workflows/:wid': (req, { wid }) => workflowDetail(wid),
  // 导入：{ text（文件内容）, filename, id?（存成什么名字）, overwrite?, model?, slot?（出图 generate 或操作 id）}
  'POST /api/workflows/import': async req => {
    const b = await body(req);
    const graph = parseWorkflowText(b.text);
    const id = workflowId(b.id || b.filename || 'workflow');
    if (!id) throw new Error('给工作流起个名字');
    if (loadWorkflow(id) && !b.overwrite) throw Object.assign(new Error(`已经有叫「${id}」的工作流了：换个名字，或者勾上「覆盖同名的」`), { code: 409 });
    // 工作流里自带 LoRA、又是从某个方案页导入的：默认「交给方案管」——从图里拿掉，LoRA 和强度写进这个方案的组成
    // （没登记的 LoRA 文件顺手登记成模型文件，架构照方案的底模）。loras: 'workflow' = 留在工作流里
    let g = graph, handed = [];
    const found = detectMapping(graph).loras;
    if (found.length && b.model && b.slot && b.loras !== 'workflow') {
      const prof = listModels().find(x => x.id === b.model);
      if (!prof) throw new Error('没有这个出图方案：' + b.model);
      let files = listModelFiles(DATA);
      const ckpt = Object.values(graph).map(n => n.inputs?.ckpt_name ?? n.inputs?.unet_name).find(v => typeof v === 'string');
      const base = fileByRef(prof.comfy?.checkpoint, files) || fileByRef(ckpt, files);
      for (const l of found) {
        let f = fileByRef(l.name, files);
        if (!f) {
          if (!base?.arch) throw new Error(`工作流里的 LoRA ${l.name} 还没登记，也认不出底模的架构：先在「模型」页登记它，或者选「留在工作流里」`);
          const fid = fileIdFor(l.name, new Set(files.map(x => x.id)));
          const entry = { name: l.name.split(/[\\/]/).pop().replace(/\.[^.]+$/, ''), type: 'lora', arch: base.arch, file: l.name, folder: 'loras', strength: l.strength, note: `导入工作流「${id}」时登记的`, checked: localDay() };
          const fp = inside(path.join(DATA, 'model-files'), fid + '.json');
          fs.mkdirSync(path.dirname(fp), { recursive: true });
          writeJsonAtomic(fp, entry);
          files = listModelFiles(DATA);
          f = fileByRef(fid, files);
        }
        handed.push({ file: f.id, strength: l.strength, ...(l.clip != null && l.clip !== l.strength ? { clip: l.clip } : {}) });
      }
      g = stripLoras(graph);
    }
    saveWorkflow(WF_DIR, id, g, { name: String(b.name || id), source: String(b.filename || ''), imported: localDay(), ...detectMapping(g) });
    if (b.model && b.slot) setModelWorkflow(b.model, b.slot, id);
    if (handed.length) {
      const prof = readJson(layeredPath(DATA, 'models', b.model + '.json'));
      const have = prof.comfy?.loras || [];
      setComposition(b.model, { loras: [...have, ...handed.filter(h => !have.some(x => x.file === h.file))] });
    }
    return { ...workflowDetail(id), handed };
  },
  // 改映射：{ mapping: { prompt: [节点, 输入], images: [[节点, 输入], …], … } }，没写的项 = 不传
  'PUT /api/workflows/:wid/mapping': async (req, { wid }) => {
    const b = await body(req);
    const w = mustWorkflow(wid);
    const mapping = {};
    const ok = t => Array.isArray(t) && t.length === 2 && w.graph[t[0]] && (t[1] in w.graph[t[0]].inputs);
    for (const f of WF_FIELDS) {
      const t = b.mapping?.[f.key];
      if (t == null || (Array.isArray(t) && !t.length)) continue;
      if (f.kind === 'image') {
        if (!Array.isArray(t) || !t.every(ok)) throw new Error('参考图的节点不对：' + JSON.stringify(t));
        mapping.images = t;
      } else if (ok(t)) mapping[f.key] = t;
      else throw new Error(`「${f.label}」选的节点或输入在工作流里没有：${JSON.stringify(t)}`);
    }
    const { graph, id, ...meta } = w;
    saveWorkflowMeta(wid, { ...meta, mapping, unsure: [], confirmed: localDay() });
    return workflowDetail(wid);
  },
  'POST /api/workflows/:wid/redetect': (req, { wid }) => {
    const { graph, id, confirmed, ...meta } = mustWorkflow(wid);
    saveWorkflowMeta(wid, { ...meta, ...detectMapping(graph) });
    return workflowDetail(wid);
  },
  // 本机跑不跑得了：ComfyUI 开着就问 /object_info（节点、模型文件、选项都查）；没开只按 models 文件夹查模型文件
  'GET /api/workflows/:wid/check': async (req, { wid }) => {
    const w = mustWorkflow(wid);
    const c = comfyConfig();
    const info = await objectInfo(c.url);
    return { ...checkWorkflow(w.graph, w.mapping, info, c.home), home: c.home, url: c.url };
  },
  // 试跑一张：{ prompt, negative?, images: [{ filename, dataBase64 }], width?, height?, steps?, cfg?, sampler? }。
  // 出的图放在 data/.chat/workflow-tests，不记进任何配方的出图记录。缺节点或模型文件就不跑
  'POST /api/workflows/:wid/try': async (req, { wid }) => {
    const b = await body(req);
    if (comfyBusy) throw new Error('ComfyUI 上一批还在跑，等它跑完');
    const w = mustWorkflow(wid);
    const imgs = Array.isArray(b.images) ? b.images : [];
    const { url, home } = comfyConfig();
    if (!home && !(await comfyStatus(url))) throw new Error('ComfyUI 没开：先启动它，等网页能打开（' + url + '）再点');
    const job = { id: Date.now().toString(36), try: wid, model: w.name || wid, count: 1, done: 0, state: 'running', runs: [], files: [], startedAt: Date.now(), step: '准备' };
    comfyJobs.push(job);
    comfyBusy = job;
    (async () => {
      try {
        await ensureComfy(url, home, comfyStartStep(job));
        comfyStep(job, '检查节点和模型文件');
        const info = await objectInfo(url);
        const c = checkWorkflow(w.graph, w.mapping, info, home);
        if (!c.ok) throw new Error('没有试跑：' + problemText(c));
        comfyStep(job, '上传参考图');
        const names = [];
        for (const [i, im] of imgs.entries()) names.push(await comfyUpload(url, Buffer.from(String(im.dataBase64 || ''), 'base64'), `try_${i + 1}_${safeName(im.filename || 'image.png')}`));
        const seed = Math.floor(Math.random() * 2 ** 48), t0 = Date.now();
        job.step = '出图';
        const onProgress = comfyTrack(job, '试跑');
        const graph = buildGraph(w.graph, w.mapping, { images: names, prompt: b.prompt, negative: b.negative, seed, width: b.width, height: b.height, steps: b.steps, cfg: b.cfg, sampler: b.sampler }, { samplers: samplerChoices(info) });
        const outs = await comfyRun(url, graph, { onProgress, onTick: () => { job.elapsed = Math.round((Date.now() - t0) / 1000); } });
        const dir = path.join(DATA, '.chat', 'workflow-tests');
        fs.mkdirSync(dir, { recursive: true });
        for (const [k, o] of outs.entries()) {
          const f = path.join(dir, `${wid}-${seed}${k ? '-' + (k + 1) : ''}.png`);
          fs.writeFileSync(f, o.buf);
          job.files.push(relData(f));
        }
        job.seed = seed; job.done = 1; job.secs = [Math.round((Date.now() - t0) / 1000)];
        job.state = 'done';
      } catch (e) { job.state = 'error'; job.error = e.message; }
      finally { job.step = ''; comfyBusy = null; }
    })();
    return job;
  },
  // 模型档案里「出图 / 某个操作用哪个工作流」：{ slot: 'generate' 或操作 id, workflow: 名字（null = 不用工作流，操作改回手动做）, remove?: 不做这个操作 }
  'POST /api/models/:id/workflow': async (req, { id }) => {
    const b = await body(req);
    return setModelWorkflow(id, b.slot, b.workflow || null, !!b.remove);
  },
  // 出图方案的组成：{ checkpoint?, loras: [{ file, strength }] }，存进数据文件夹
  'PUT /api/models/:id/composition': async (req, { id }) => setComposition(id, await body(req)),
  // 另存为新方案：{ name, id? } → { id, … }
  'POST /api/models/:id/save-as': async (req, { id }) => saveSchemeAs(id, await body(req)),
  // 「模型文件」：登记过的在不在本机、本机有但没登记的。{ home, found, at, state: { 档案 id: { found, folder, rel, bytes } }, extra: [扫到的没登记文件] }
  // ---- Civitai ----
  'GET /api/civitai/config': () => {
    let home = '', modelsDir = '';
    try { ({ modelsDir } = civitaiDirs()); home = comfyConfig().home; } catch { /* 页面显示没找到 */ }
    return { keySet: !!civitaiKey(), keyFrom: readSettings().civitaiKey ? 'settings' : process.env.CIVITAI_API_KEY ? 'env' : '', home, modelsDir, types: Object.entries(CIVITAI_TYPES).map(([id, t]) => ({ id, name: t.name, folder: t.folder })), folders: Object.keys(FOLDER_TYPE) };
  },
  // 存或清掉 Civitai 的 API Key：{ key }。只存在本机 app/settings.local.json，不会回传给页面
  'POST /api/civitai/key': async req => {
    const key = String((await body(req)).key || '').trim();
    if (/\s/.test(key)) throw new Error('Key 里不能有空格');
    const s = readSettings();
    if (key) s.civitaiKey = key; else delete s.civitaiKey;
    writeJsonAtomic(SETTINGS, s);
    return { keySet: !!civitaiKey() };
  },
  // 搜：?q=&types=LORA,Checkpoint&base=SDXL 1.0,Pony&sort=downloads|new|liked|rating&period=&nsfw=1&page=&cursor=
  'GET /api/civitai/search': async (req, p, url) => {
    const g = k => url.searchParams.get(k) || '';
    return civitaiSearch({ q: g('q'), types: g('types'), base: g('base'), sort: g('sort'), period: g('period'), nsfw: g('nsfw') === '1', page: g('page'), cursor: g('cursor') }, { key: civitaiKey() });
  },
  'GET /api/civitai/models/:id': async (req, { id }, url) => civitaiModel(id, { key: civitaiKey(), nsfw: url.searchParams.get('nsfw') === '1' }),
  // 下载安装：{ versionId, fileId, folder?, allowPickle?, name?, license? } → 任务
  'POST /api/civitai/install': async req => startCivitaiInstall(await body(req)),
  'GET /api/civitai/jobs': () => civitaiJobs.map(civitaiJobView),
  'POST /api/civitai/jobs/:id/cancel': (req, { id }) => { const j = civitaiJobs.find(x => x.id === id); if (!j) throw new Error('没有这个任务'); if (j.state === 'running') j.ctl.abort(); return civitaiJobView(j); },
  'GET /api/model-files/scan': async (req, p, url) => {
    const sc = await scanModelFiles(url.searchParams.get('fresh') === '1');
    const { state, extra } = installState(listModelFiles(DATA), sc);
    return { home: sc.home || '', found: sc.found, at: sc.at, state, extra };
  },
  // 算哈希：{ folder, rel }（扫到的文件）→ { sha256 }。只在用户点了才算（几 GB 的底模要十几秒）
  'POST /api/model-files/hash': async req => {
    const { sc, item } = await scannedItem(await body(req));
    const abs = path.join(sc.dir, item.folder, ...item.rel.split('/'));
    const key = abs + '|' + item.bytes + '|' + item.mtime;
    if (!hashCache.has(key)) hashCache.set(key, await hashFile(abs));
    return { sha256: hashCache.get(key) };
  },
  // 登记本机的文件：{ folder, rel, type, name, short?, arch, trigger?, strength?, license?, source?, note? } → 写进数据文件夹的 model-files/<id>.json
  'POST /api/model-files': async req => {
    const b = await body(req);
    const { item } = await scannedItem(b);
    const files = listModelFiles(DATA);
    if (files.some(f => f.file && String(f.file).split(/[\/]/).pop().toLowerCase() === item.name.toLowerCase())) throw new Error('这个文件已经登记过了');
    const entry = fileEntryFrom(b, item);
    const id = fileIdFor(item.name, new Set(files.map(f => f.id)));
    const p = inside(path.join(DATA, 'model-files'), id + '.json');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    writeJsonAtomic(p, entry);
    return { id, ...entry };
  },
  // 触发词一键加到提示词开头：{ version, model?（给别的模型写的那份 renders[].model；不写 = 主提示词）, text }
  'POST /api/recipes/:id/prompt-prefix': async (req, { id }) => {
    const b = await body(req);
    const p = recipePath(id);
    const r = readJson(p);
    const v = (r.versions || []).find(x => x.id === b.version);
    if (!v) throw new Error('没有这个版本：' + b.version);
    const text = String(b.text || '').trim().replace(/[,，s]+$/, '');
    if (!text) throw new Error('没有要加的词');
    const target = b.model ? (v.renders || []).find(x => normModel(x.model) === normModel(b.model)) : v;
    if (!target) throw new Error('这一版没有给「' + b.model + '」的提示词');
    target.prompt = text + ', ' + String(target.prompt || '').replace(/^[,，s]+/, '');
    writeJsonAtomic(p, r);
    return { prompt: target.prompt };
  },
  // 「模型」页：这个方案装好了没有。按方案的组成（底模、LoRA、工作流里读的文件，对上模型文件档案）到本机 ComfyUI 的 models 里看在不在；
  // 旧格式的档案（还有 files 文字、没登记模型文件）照旧从文字里找文件名（xxx.safetensors）
  'GET /api/models/:id/check': (req, { id }) => {
    const m = listModels().find(x => x.id === id);
    if (!m) throw new Error('没有这个模型档案：' + id);
    const home = m.comfy?.home || m.tool === 'ComfyUI' ? comfyHomeFor(m) : '';
    const workflow = !!loadWorkflow(m.comfy?.workflow);
    if (!home) return { home: '', workflow, files: [] };
    const modelsDir = path.join(home, 'ComfyUI', 'models');
    if (!m.files) {
      const mf = listModelFiles(DATA), parts = schemeParts(m, mf, loadWorkflow);
      const look = (label, text, file, folder) => {
        const hit = [folder, ...(fs.existsSync(modelsDir) ? fs.readdirSync(modelsDir) : [])].filter(Boolean)
          .map(d => path.join(modelsDir, d, file)).find(p => fs.existsSync(p));
        return { label, text, file, found: !!hit, path: hit || path.join(modelsDir, folder || '…', file), bytes: hit ? fs.statSync(hit).size : null };
      };
      const files = !parts ? [] : [
        ...[parts.base, ...parts.others].filter(Boolean).map(f => ({ ...look(FILE_TYPES[f.type]?.name || f.type, `${f.name}：${f.file}`, f.file, f.folder), ...(parts.optional.includes(f.id) ? { optional: true } : {}) })),
        ...parts.loras.map(l => look('LoRA', `${l.file.name}：${l.file.file}，强度 ${l.strength}${l.from === 'workflow' ? '（工作流自带）' : ''}`, l.file.file, l.file.folder)),
        ...parts.unknown.map(f => ({ ...look('没登记的文件', f, f, ''), ...(parts.optional.includes(f) ? { optional: true } : {}) })),
      ];
      return { home, installed: fs.existsSync(modelsDir), workflow, files, ...(parts?.error ? { error: parts.error } : {}) };
    }
    const files = Object.entries(m.files || {}).map(([label, text]) => {
      const file = String(text).match(/[\w.\-]+\.(?:safetensors|ckpt|gguf|pt|pth|bin)\b/i)?.[0];
      if (!file) return { label, text, file: '', found: null }; // 没写文件名，查不了
      const dir = String(text).match(/→\s*ComfyUI[\\/]models[\\/]([\w\-]+)/)?.[1];
      // 写了放哪个文件夹就看那里；没写就在 models 下每个文件夹里找
      const dirs = dir ? [dir] : (fs.existsSync(modelsDir) ? fs.readdirSync(modelsDir) : []);
      const hit = dirs.map(d => path.join(modelsDir, d, file)).find(p => fs.existsSync(p));
      return { label, text, file, found: !!hit, path: hit || path.join(modelsDir, dir || '…', file), bytes: hit ? fs.statSync(hit).size : null };
    });
    return { home, installed: fs.existsSync(modelsDir), workflow, files };
  },
  // 出图框预填的值：这一版的提示词、步数、CFG（设置里没写照工作流）、有参考图时参考图强度和起始 → { prompt, negative, steps, cfg, refWeight?, refStart?, withRef }
  'GET /api/recipes/:id/comfy-params': (req, { id }, url) => {
    const p = comfyPlan(id, { version: url.searchParams.get('version'), model: url.searchParams.get('model') });
    return { ...p.defaults, withRef: p.withRef };
  },
  // 用 ComfyUI 出图：{ version, model, count, loras?, prompt?, negative?, seed?, steps?, cfg?, refWeight?, refStart? }。
  // 用这一版给这个模型的那份提示词和这一版的参考图；出图框里改了的几项只管这一批，实际用的值记进每张图的 gen
  'POST /api/recipes/:id/comfy': async (req, { id }) => {
    const b = await body(req);
    if (comfyBusy) throw new Error('上一批还在出，等它出完');
    const { v, prof, wf, stack, rd, withRef, defaults } = comfyPlan(id, b);
    const over = parseOverrides(b, { withRef });
    const url = prof.comfy.url || COMFY_URL;
    const home = comfyHomeFor(prof);
    if (!home && !(await comfyStatus(url))) throw new Error('ComfyUI 没开：先启动它，等网页能打开（' + url + '）再点');
    const refs = (v.uploads || []).map(u => resolveData(u.file));
    if (refs.some(p => !p || !fs.existsSync(p))) throw new Error('有参考图找不到，先在配方页看看是哪张');
    if (prof.maxRefs && refs.length > prof.maxRefs) throw new Error(`参考图 ${refs.length} 张，这个模型最多 ${prof.maxRefs} 张`);
    const size = String(rd.settings['尺寸'] || '').match(/(d{3,4})s*[×xX*]s*(d{3,4})/);
    const resolution = parseInt(rd.settings['参考图分辨率'], 10) || 1024;
    const count = Math.min(4, Math.max(1, parseInt(b.count, 10) || 1));
    // 出图框里临时改的 LoRA 强度（loras: { 模型文件 id: 强度 }，0 = 这次不挂）：只这一批用，记进出图记录，方案不改
    const used = b.loras && Object.keys(b.loras).length ? stackFor(prof, 'generate', wf, b.loras) : stack;
    const job = { id: Date.now().toString(36), recipe: id, version: v.id, model: b.model, count, done: 0, state: 'running', runs: [], startedAt: Date.now(), step: '准备' };
    const edited = editedFields(over, defaults);
    if (edited.length) job.edited = edited.map(k => FIELD_NAMES[k]);
    comfyJobs.push(job);
    comfyBusy = job;
    runComfyJob(job, { url, home, wf, stack: used, record: { ...comfyRecord(prof, wf, used), batch: job.id, ...(job.edited ? { edited: job.edited } : {}) }, refs,
      prompt: over.prompt ?? rd.prompt, negative: over.negative ?? rd.negative, settings: rd.settings, width: size ? +size[1] : undefined, height: size ? +size[2] : undefined, resolution, main: rd.main,
      seed: over.seed, gen: { ...defaults, ...over, withRef } });
    return job;
  },
  // 出图框里改过提示词的那一批存成版本：{ version, model, batch, summary?, dry? }。
  // 这一版的出图都是这一批的（没有照原来的提示词出过）就直接改这一版，不然另存成新的一版（basedOn 这一版，changes 写改了哪些词）。
  // dry: true 只回要写的说明和改法，页面先给用户改说明
  'POST /api/recipes/:id/comfy-save': async (req, { id }) => saveComfyBatch(id, await body(req)),
  'POST /api/cache/clear': () => chat.clearCaches(),

  // ---- 操作：修手、修脸（裁出来、修好、贴回去）----
  // 找手或脸、裁好、给提示词：{ op, model } → { regions: [{ kind, conf, unsure, box, cropBox, size, file, thumb }], prompt, refs, workflow }
  'POST /api/recipes/:id/runs/:run/regions': async (req, { id, run }) => {
    const b = await body(req);
    const { r, src } = findRun(id, run);
    const { op, prof } = opFor(b.op, b.model);
    const all = await chat.findCrops([src]);
    const found = all[src] ?? all;
    if (!Array.isArray(found)) throw new Error('找手和脸没成功：' + (found?.error || '没说原因'));
    const regions = [];
    for (const [n, c] of found.filter(c => c.kind === op.region).entries()) {
      // 文件名带上出图编号和第几只手，用户在文件夹里一眼认得出；后面一截按原图和框算，原图变了就重裁
      const key = crypto.createHash('sha1').update(`${src}|${fs.statSync(src).mtimeMs}|${c.box}`).digest('hex').slice(0, 8);
      const out = path.join(PATCH_DIR, `${safeName(id).slice(0, 40)}-${run}-${c.kind}${n + 1}-${key}.png`);
      let res;
      if (fs.existsSync(out) && fs.existsSync(out + '.json')) res = readJson(out + '.json');
      else { res = await runPy(PATCH_PY, ['crop', src, c.box.join(','), out, op.region]); fs.writeFileSync(out + '.json', JSON.stringify(res)); }
      regions.push({ kind: c.kind, conf: c.conf, unsure: !!c.unsure, box: c.box, cropBox: res.box, size: res.size, file: relData(out), thumb: relData(c.file) });
    }
    const character = readCharacter(r.character);
    const face = op.faceRef ? faceRefOf(character) : null;
    const prompt = op.prompt({ ref: refOf(prof), detail: opDetail(b.op, character), hasFace: !!face });
    return { regions, prompt, refs: face ? [`characters/${r.character}/${face}`] : [], workflow: prof.operations[b.op]?.workflow || null };
  },
  // 转换配方（app/convert.mjs）：新建 { name, slug?, template, style? }
  'POST /api/converts': async req => createConvert(await body(req)),
  // 登记一张原图：{ dataBase64, filename } 或 { path: 数据文件夹里的相对路径 } → { key, existed, source }
  'POST /api/recipes/:id/sources': async (req, { id }) => addSource(id, await body(req)),
  // 转一次：{ source: 原图的键, version? } → 新的出图记录。只有本机步骤，几秒就回
  'POST /api/recipes/:id/convert': async (req, { id }) => convertRun(id, await body(req)),
  // 改做法：{ basedOn, steps, summary?, changes? } → 这一版没出图就改它，有出图就另存一版 → { version, created }
  'POST /api/recipes/:id/versions': async (req, { id }) => saveConvertVersion(id, await body(req)),
  // 批量重转：{ version?, sources: [原图键…], reuse?（能沿用 AI 结果的沿用，默认是） } → 这一批的情况（GET 接着看）
  'POST /api/recipes/:id/batch': async (req, { id }) => startBatch(id, await body(req)),
  // 这个配方最近的一批（页面重新打开时接着看）；没有回 null
  'GET /api/recipes/:id/batch': (req, { id }) => { const e = [...convertBatches.entries()].filter(([, b]) => b.rid === id).pop(); return e ? batchView(...e) : null; },
  'GET /api/convert-batches/:bid': (req, { bid }) => batchView(bid, batchOf(bid)),
  // 即梦报完价：{ total } 和合计一样才出（用户看到多少就同意多少）
  'POST /api/convert-batches/:bid/confirm': async (req, { bid }) => {
    const b = batchOf(bid), t = Number((await body(req)).total);
    if (b.state !== 'quote') throw new Error('这一批没在等确认');
    if (t !== b.quote.total) throw new Error(`合计是 ${b.quote.total} 积分，同意的数要一样`);
    b.approve(true);
    return batchView(bid, b);
  },
  // 停下：正在转的那张转完就停，后面的不转；在等确认的就是「不出了」（报过的价不扣分）
  'POST /api/convert-batches/:bid/stop': (req, { bid }) => {
    const b = batchOf(bid);
    b.stop = true;
    if (b.state === 'quote') { b.declined = true; b.approve(false); }
    return batchView(bid, b);
  },
  // AI 那一步出好了、后面的本机步骤出错的：只重跑本机步骤（不再花钱）
  'POST /api/recipes/:id/runs/:run/retry': async (req, { id, run }) => retryConvertRun(DATA, id, run, PATCH_DIR, localOpts()),
  // 修好的图拖回来：{ op, model, cropBox, filename, dataBase64 } → 贴回原图，记成原图的后续
  'POST /api/recipes/:id/runs/:run/patch': async (req, { id, run }) => {
    const b = await body(req);
    opFor(b.op, b.model);
    const ext = path.extname(b.filename || '').toLowerCase();
    if (!IMAGE_EXT.has(ext)) throw new Error('只能用 png、jpg、webp 图片');
    fs.mkdirSync(PATCH_DIR, { recursive: true });
    const tmp = path.join(PATCH_DIR, `fixed-${Date.now().toString(36)}${ext}`);
    fs.writeFileSync(tmp, Buffer.from(String(b.dataBase64 || ''), 'base64'));
    try { return await addPatchedRun(id, run, { op: b.op, model: b.model, cropBox: b.cropBox, fixed: tmp }); }
    finally { fs.rmSync(tmp, { force: true }); }
  },
  // 用 ComfyUI 跑修手、修脸：{ op, model, cropBox, crop（裁块在 data 里的路径）, prompt, refs? } → 后台任务（和出图一样在 /api/comfy/jobs 看进度）
  'POST /api/recipes/:id/runs/:run/op-comfy': async (req, { id, run }) => {
    const b = await body(req);
    if (comfyBusy) throw new Error('ComfyUI 上一批还在跑，等它跑完');
    const { op, prof } = opFor(b.op, b.model);
    const wfId = prof.operations[b.op]?.workflow;
    const wf = loadWorkflow(wfId);
    if (!wf) throw new Error(`「${prof.name}」的「${op.name}」没有 ComfyUI 工作流（模型档案 operations.${b.op}.workflow）`);
    const stack = stackFor(prof, b.op, wf);
    const { x } = findRun(id, run);
    const crop = resolveData(String(b.crop || ''));
    if (!crop || !fs.existsSync(crop)) throw new Error('裁块找不到了，重新点一次「' + op.name + '」');
    const refs = [crop, ...(Array.isArray(b.refs) ? b.refs : []).map(f => resolveData(String(f)))];
    if (refs.some(f => !f || !fs.existsSync(f))) throw new Error('参考图找不到');
    if (!String(b.prompt || '').trim()) throw new Error('提示词是空的');
    const url = prof.comfy?.url || comfyConfig().url, home = comfyHomeFor(prof);
    if (!home && !(await comfyStatus(url))) throw new Error('ComfyUI 没开：先启动它，等网页能打开（' + url + '）再点');
    const job = { id: Date.now().toString(36), recipe: id, version: x.version, model: prof.name, op: op.name, count: 1, done: 0, state: 'running', runs: [], startedAt: Date.now(), step: '准备' };
    comfyJobs.push(job);
    comfyBusy = job;
    (async () => {
      try {
        await ensureComfy(url, home, comfyStartStep(job));
        comfyStep(job, '检查节点和模型文件');
        const info = await preflight(url, wf, stack);
        comfyStep(job, '上传裁块');
        const names = [];
        for (const [i, f] of refs.entries()) names.push(await comfyUpload(url, fs.readFileSync(f), `op_${i + 1}_${safeName(path.basename(f))}`));
        job.step = op.name;
        const onProgress = comfyTrack(job, op.name);
        const t0 = Date.now(), seed = Math.floor(Math.random() * 2 ** 48);
        const outs = await comfyRun(url, buildGraph(wf.graph, wf.mapping, { ...stack, images: names, prompt: String(b.prompt), seed, resolution: 1024 }, { samplers: samplerChoices(info) }), { onProgress, onTick: () => { job.elapsed = Math.round((Date.now() - t0) / 1000); } });
        const tmp = path.join(PATCH_DIR, `comfy-${seed}.png`);
        fs.writeFileSync(tmp, outs[0].buf);
        try {
          const child = await addPatchedRun(id, run, { op: b.op, model: prof.name, cropBox: b.cropBox, fixed: tmp, gen: outs[0].buf });
          job.runs.push(child.id);
        } finally { fs.rmSync(tmp, { force: true }); }
        job.done = 1; job.secs = [Math.round((Date.now() - t0) / 1000)];
        job.state = 'done';
      } catch (e) { job.state = 'error'; job.error = e.message; }
      finally { job.step = ''; comfyBusy = null; }
    })();
    return job;
  },
});

// ---- 操作用到的小工具 ----
const PATCH_PY = path.join(APP_DIR, 'patch.py');
const PATCH_DIR = path.join(DATA, '.chat', 'patches');
const PYTHON = process.env.RECIPE_PYTHON || 'python';
function runPy(script, args) {
  fs.mkdirSync(PATCH_DIR, { recursive: true });
  // PYTHONIOENCODING：Windows 上 Python 的报错默认按系统代码页（GBK）写，不设的话「图太小……」到页面上是乱码
  return new Promise((resolve, reject) => execFile(PYTHON, [script, ...args], { windowsHide: true, timeout: 120000, maxBuffer: 4 << 20, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, out, errOut) => {
    if (err) return reject(new Error((String(errOut).trim().split('\n').pop() || err.message).slice(0, 200)));
    try { resolve(JSON.parse(out)); } catch { reject(new Error('裁图脚本的输出读不懂')); }
  }));
}
function findRun(id, run) {
  const p = recipePath(id), r = readJson(p);
  const x = r.runs?.find(z => z.id === run);
  if (!x) throw Object.assign(new Error('找不到这条出图记录'), { code: 404 });
  const src = inside(path.dirname(p), x.file || '');
  if (!src || !fs.existsSync(src)) throw new Error('这张出图的文件找不到了');
  return { p, r, x, src };
}
// 操作 + 目标模型：模型档案的 operations 里要有这个操作
function opFor(opId, model) {
  const op = OPERATIONS[opId];
  if (!op || op.input !== 'region') throw new Error('没有这个操作：' + opId);
  const prof = findProfile(model);
  if (!prof) throw new Error('没有这个模型的档案：' + model);
  if (!prof.operations || !(opId in prof.operations)) throw new Error(`「${prof.name}」还不能做「${op.name}」（模型档案里没写 operations.${opId}）`);
  return { op, prof };
}
function readCharacter(cid) { try { return readJson(cardPath('characters', cid)); } catch { return null; } }
// 把修好的图贴回原图，存在原图旁边（<原名>-修手.png），记成原图的后续：{ from: 原图的 id, op, box: 贴回的范围 }
// 贴回先写到 .chat/patches 里，再在同一段同步代码里挪进 outputs、写 JSON，免得读库时把它当成手放进来的新图
async function addPatchedRun(id, runId, { op, model, cropBox, fixed, gen }) {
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
function saveChildRun(id, runId, tmpOut, { op, model, gen, ...extra }) {
  const p = recipePath(id), r = readJson(p);
  const x = r.runs.find(z => z.id === runId);
  if (!x) throw new Error('原图的出图记录不见了');
  const dir = path.dirname(path.join(path.dirname(p), x.file));
  const stem = safeName(path.basename(x.file, path.extname(x.file)).slice(0, 60) + '-' + OPERATIONS[op].name);
  let fname = stem + '.png';
  for (let k = 2; fs.existsSync(path.join(dir, fname)); k++) fname = `${stem}-${k}.png`;
  fs.renameSync(tmpOut, path.join(dir, fname));
  const run = { id: nextRunId(r), version: x.version, date: new Date().toISOString().slice(0, 10),
    file: path.posix.join(path.posix.dirname(x.file), fname), score: null, notes: '', from: x.id, op, ...extra };
  if (x.variant) run.variant = x.variant;
  if (model) {
    const def = (r.versions || []).find(v => v.id === x.version)?.settings?.['模型'];
    const prof = findProfile(model);
    if (prof && normModel(prof.name) !== normModel(def)) run.model = prof.name;
  } else if (x.model) run.model = x.model; // 转像素这类不换模型的：跟原图记同一个模型
  if (gen) run.gen = gen;
  r.runs.push(run);
  writeJsonAtomic(p, r);
  return run;
}

// ---- 转换配方：一串固定步骤，每次放进一张原图出一张结果（app/convert.mjs）----
// 转像素（app/pixel.py 调可选的 image-inspection skill 的 look.py，见 app/pixel.mjs）以前挂在每张出图上（记成原图的后续 op: 'pixel'），
// 现在是转换配方的一步；旧记录照常显示。AI 改图那一步在后台跑 tools/draw.mjs --convert（和配方页出图一样有进度、即梦先报价）
const lookPy = () => findLookPy({ settings: readSettings() });
const localOpts = () => ({ lookPy: lookPy(), missing: LOOK_MISSING, cutTol: CUT_BG_TOL, python: PYTHON });
const readConvert = id => readConvertAt(DATA, id);
function createConvert(b) {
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
function addSource(id, b) {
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
// 转一次：{ source, version?, refs?（这次另选的参考图，数据文件夹里的路径）, reuse?（沿用上一版的 AI 结果）, quote?（即梦只报价） }
// 或 { resume, maxCredits }（接着出报过价的即梦单）。
// 只有本机步骤：几秒，直接回新的出图记录；有 AI 步骤：回 { job }，页面用 GET /api/draw/jobs/:id 看进度，出好了 result.run 是新记录
async function convertRun(id, b) {
  const { r, dir } = readConvert(id);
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
    if (b.reuse && !reusableRun(r, dir, key, ai)) throw new Error('没有能沿用的 AI 结果（同一张原图、AI 那一步一样、中间图还在）');
    if (ai.model === 'jimeng' && !b.quote && !b.reuse) throw new Error('即梦先报价，同意了再出');
    return startDrawJob(['--convert', id, '--input', srcFile, '--version', v.id, ...(refs || []).flatMap(x => ['--ref', path.join(DATA, x)]),
      ...(b.reuse ? ['--reuse'] : []), ...(b.quote && !b.reuse ? ['--quote'] : [])]);
  }
  if (refs) throw new Error('这一版没有 AI 改图，用不上参考图');
  const res = await runLocalSteps(steps, srcFile, PATCH_DIR, localOpts());
  try {
    if (res.error) throw new Error(res.error.message);
    return saveConvertRun(DATA, id, { version: v.id, key, final: res.file, localDone: res.done });
  } finally { for (const t of res.tmps) fs.rmSync(t, { force: true }); }
}
// 改做法：做法变了就是新的一版（旧结果才说得清是怎么转的）；这一版还没转过图就直接改它
function saveConvertVersion(id, b) {
  const { p, r } = readConvert(id);
  const base = (b.basedOn && r.versions.find(v => v.id === b.basedOn)) || r.versions.at(-1);
  if (!base) throw new Error('这个配方还没有版本');
  const steps = normSteps(b.steps);
  let old = null; try { old = normSteps(base.steps); } catch { /* 旧的写坏了，算变了 */ }
  if (JSON.stringify(steps) === JSON.stringify(old)) throw new Error('做法没变');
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
// 只有本机步骤的直接一张张跑；ComfyUI 图生图排队一张张跑（有进度）；即梦先给每张报价、合计，用户确认合计积分才出（每张按它自己报的价出，
// 不会超）。能沿用 AI 结果的（别的版本出过、AI 那一步一样）沿用，不花钱。任务在内存里（和出图任务一样），重启配方簿就没了
const convertBatches = new Map();
const batchView = (id, b) => ({ id, recipe: b.rid, version: b.version, engine: b.engine, state: b.state, error: b.error || null, quote: b.quote || null,
  items: b.items.map(({ key, state, run, error, credits, reuse }) => ({ key, state, ...(run ? { run: run.id } : {}), ...(error ? { error } : {}), ...(credits != null ? { credits } : {}), ...(reuse ? { reuse: true } : {}) })),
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
function startBatch(id, body) {
  const { r, dir } = readConvert(id);
  const v = body.version ? r.versions.find(x => x.id === body.version) : r.versions.at(-1);
  if (!v) throw new Error('没有这个版本：' + (body.version ?? ''));
  const keys = [...new Set((Array.isArray(body.sources) ? body.sources : []).map(String))];
  if (!keys.length) throw new Error('没选原图');
  for (const k of keys) if (!r.sources[k]) throw new Error('没有这张原图：' + k);
  if ([...convertBatches.values()].some(b => b.rid === id && ['running', 'quoting', 'quote'].includes(b.state))) throw new Error('这个配方已经有一批在转了，等它转完（或停下）再开新的');
  const steps = normSteps(v.steps), ai = aiStepOf(steps);
  const engine = !ai ? 'local' : ai.model === 'jimeng' ? 'jimeng' : 'comfyui';
  const items = keys.map(key => {
    const old = ai && body.reuse !== false ? reusableRun(r, dir, key, ai) : null;
    return { key, state: 'waiting', input: path.join(dir, r.sources[key].file), ...(old && old.version !== v.id ? { reuse: true } : {}) };
  });
  const bid = crypto.randomUUID().slice(0, 8);
  const b = { rid: id, version: v.id, engine, items, state: 'running', stop: false };
  convertBatches.set(bid, b);
  if (convertBatches.size > 20) convertBatches.delete(convertBatches.keys().next().value);
  (async () => {
    try {
      // 即梦：先给要出图的每张报价（不扣分），合计给用户看
      const paid = items.filter(x => engine === 'jimeng' && !x.reuse);
      if (paid.length) {
        b.state = 'quoting';
        let balance = null;
        for (const x of paid) {
          if (b.stop) break;
          x.state = 'quoting';
          const j = await drawAndWait(b, ['--convert', id, '--input', x.input, '--version', v.id, '--quote']);
          if (j.state !== 'quote' || !j.result?.resume) { x.state = 'failed'; x.error = j.error || j.result?.message || '即梦没给报价'; continue; }
          Object.assign(x, { state: 'quote', credits: j.result.quote?.credits ?? null, resume: j.result.resume });
          balance = j.result.quote?.balance ?? balance;
        }
        if (b.stop) return finishBatch(b);
        const quoted = paid.filter(x => x.state === 'quote');
        if (quoted.some(x => x.credits == null)) throw new Error('有的报价算不出积分，不能一起出；一张张在页面上转');
        b.quote = { total: quoted.reduce((s, x) => s + x.credits, 0), count: quoted.length, balance };
        b.state = 'quote';
        b.approved = new Promise(ok => { b.approve = ok; });
        if (!await b.approved) return finishBatch(b); // 用户点了「不出了」
        b.state = 'running';
      }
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
              : engine === 'jimeng' ? ['--resume', x.resume, '--max-credits', String(x.credits)]
              : ['--convert', id, '--input', x.input, '--version', v.id];
            const j = await drawAndWait(b, args);
            if (j.state !== 'done' || !j.result?.run) throw new Error(j.error || j.result?.message || '没出成');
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
}
function batchOf(bid) {
  const b = convertBatches.get(bid);
  if (!b) throw Object.assign(new Error('找不到这一批（配方簿重启过的话就没了）'), { code: 404 });
  return b;
}

// ---- 导出训练集（LoRA）：挑图和标注在 lora.mjs，这里读库、读图 ----
function loraFor(id, lookId, trigger) {
  const c = listKind('characters', 'character.json').find(x => x.id === id);
  if (!c || c._error) throw Object.assign(new Error('没有这个角色：' + id), { code: 404 });
  const label = view => VIEWS.find(v => v[0] === view)?.[1] || null;
  const res = loraCandidates({ character: c, recipes: listKind('recipes', 'recipe.json'), styles: listStyles(), lookId, trigger,
    viewOfFile: file => inferView(path.basename(file)), viewLabel: label });
  for (const it of res.items) { const p = resolveData(it.src); it.missing = !p || !fs.existsSync(p); if (it.missing) it.checked = false; }
  return res;
}
// 要导出的图：只认这个角色的候选图（页面传来的路径不能是别的文件），标注用页面上改过的
function loraFiles(id, b) {
  const res = loraFor(id, b.look, b.trigger);
  const allowed = new Map(res.items.map(it => [it.src, it]));
  const items = (Array.isArray(b.items) ? b.items : []).filter(it => allowed.has(String(it.src)) && !allowed.get(String(it.src)).missing);
  if (!items.length) throw new Error('一张图都没选');
  const names = exportNames(items);
  const files = items.flatMap((it, i) => [
    { name: names[i].image, data: fs.readFileSync(resolveData(it.src)) },
    { name: names[i].text, data: Buffer.from(String(it.caption ?? allowed.get(it.src).caption).replace(/\r?\n/g, ' ').trim() + '\n', 'utf8') },
  ]);
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return { files, folder: safeName(`${res.trigger}-${res.look?.name || '全部'}-训练集-${date}`) };
}

// 页面上算经验依据的 lessons.js，后台拆配方时也要用（改依据里版本的指向）：用 vm 跑同一个文件
const Lessons = (() => { const ctx = {}; vm.runInNewContext(fs.readFileSync(path.join(PUBLIC, 'lessons.js'), 'utf8') + '\nthis.Lessons = Lessons;', ctx); return ctx.Lessons; })();

// ---- 按造型拆配方：一个配方只做一套衣服（换动作、换构图用分支；换衣服新建配方） ----
function splitPlan(id) {
  const r = readJson(recipePath(id));
  const c = listKind('characters', 'character.json').find(x => x.id === r.character);
  const groups = new Map();
  for (const v of r.versions || []) {
    const l = c ? lookOfVersion(c, r, v) : null;
    const key = l?.id ?? '';
    if (!groups.has(key)) groups.set(key, { look: key, name: l?.name || '认不出是哪套', versions: [], runs: 0 });
    const g = groups.get(key);
    g.versions.push(v.id);
    g.runs += (r.runs || []).filter(x => x.version === v.id).length;
  }
  const list = [...groups.values()];
  // 认得出的造型有两套以上才需要拆
  return { recipeLook: r.look || '', groups: list, canSplit: list.filter(g => g.look).length >= 2 };
}
function splitRecipe(id, lookId) {
  const p = recipePath(id), dir = path.dirname(p);
  const r = readJson(p);
  const c = listKind('characters', 'character.json').find(x => x.id === r.character);
  const look = c && (c.looks || []).find(l => l.id === lookId);
  if (!look) throw new Error('角色卡里没有这个造型：' + lookId);
  const moveV = (r.versions || []).filter(v => lookOfVersion(c, r, v)?.id === look.id).map(v => v.id);
  if (!moveV.length) throw new Error(`没有画「${look.name}」的版本`);
  if (moveV.length === (r.versions || []).length) throw new Error('所有版本都是这套衣服，不用拆');
  const moving = new Set(moveV);
  // 新配方的 id：原 id 后面加造型的英文名（没有就用文件夹名、造型 id），重名加 -2
  const slug = [look.id, String(look.folder || '').replace(/^\d+[-_ ]*/, '')].map(s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).find(Boolean) || 'look';
  let newId = safeName(`${id}__${slug}`);
  for (let k = 2; fs.existsSync(path.join(DATA, 'recipes', newId)); k++) newId = safeName(`${id}__${slug}-${k}`);
  const ndir = within(path.join(DATA, 'recipes'), newId);
  fs.mkdirSync(ndir, { recursive: true });
  const runs = (r.runs || []).filter(x => moving.has(x.version));
  // 先挪每张出图（路径照旧，比如 outputs/v7/动作B/x.png），收藏跟着改；再把这几版文件夹里剩下的（_deleted 这些）整个挪过去
  for (const x of runs) {
    const from = inside(dir, x.file || '');
    if (!from || !fs.existsSync(from)) continue;
    const to = within(ndir, x.file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    favMoved(from, to);
  }
  // 文件夹里剩下的（分支的空文件夹、_deleted 里删掉的图）合并过去：重名的加后缀，不盖掉；挪空了的删掉
  const mergeDir = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, e.name);
      if (e.isDirectory()) { mergeDir(a, path.join(to, e.name)); continue; }
      let b = path.join(to, e.name);
      for (let k = 2; fs.existsSync(b); k++) b = path.join(to, e.name.replace(/(\.[^.]+)?$/, `-${k}$1`));
      fs.renameSync(a, b);
      favMoved(a, b);
    }
    if (!fs.readdirSync(from).length) fs.rmdirSync(from);
  };
  for (const vid of moveV) {
    const from = inside(path.join(dir, 'outputs'), safeName(vid));
    if (from && fs.existsSync(from)) mergeDir(from, within(path.join(ndir, 'outputs'), safeName(vid)));
  }
  const versions = (r.versions || []).filter(v => moving.has(v.id)).map(v => {
    const nv = structuredClone(v);
    // 「在 v6 基础上改」：v6 留在原配方里了，写明出处
    if (nv.basedOn && !moving.has(nv.basedOn)) nv.basedOn = `${id}:${nv.basedOn}`;
    return nv;
  });
  const keep = { ...r };
  const nr = { id: newId, character: r.character, style: r.style, look: look.id, versions, runs: structuredClone(runs) };
  for (const k of ['target', 'purpose', 'status']) if (r[k] != null) nr[k] = r[k];
  // 经验两边都留：大多写的是模型、提示词写法，换衣服也成立；不对的用户自己删。
  // 依据里指向另一边的版本、出图，前面加上那个配方的 id，两边都还算得出来
  if (r.lessons?.length) nr.lessons = structuredClone(r.lessons);
  if (r.cover && runs.some(x => x.id === r.cover)) { nr.cover = r.cover; delete keep.cover; }
  keep.versions = (r.versions || []).filter(v => !moving.has(v.id));
  keep.runs = (r.runs || []).filter(x => !moving.has(x.version));
  // 原配方剩下的版本都是同一套衣服的话，配方的造型改成它
  const left = [...new Set(keep.versions.map(v => lookOfVersion(c, r, v)?.id).filter(Boolean))];
  if (left.length === 1) keep.look = left[0];
  if (nr.lessons) nr.lessons = Lessons.requalify(nr.lessons, nr, id);
  if (keep.lessons) keep.lessons = Lessons.requalify(keep.lessons, keep, newId);
  writeJsonAtomic(path.join(ndir, 'recipe.json'), nr);
  writeJsonAtomic(p, keep);
  tidyDirty = true;
  return { id: newId, moved: moveV, runs: runs.length, keptLook: keep.look || '' };
}

const server = http.createServer(async (req, res) => {
  try {
    // 解码放在 try 里：地址里有坏的百分号编码（比如 /data/%E0%A4%A）时回 400，不能让整个进程退出
    const url = new URL(req.url, 'http://x');
    const pathname = decodeURIComponent(url.pathname);
    if (!trusted(req)) return send(res, 403, { error: '只接受从配方簿页面发来的请求' });
    // 对话是一边说一边往回传，单独处理
    if (req.method === 'POST' && url.pathname === '/api/chat') {
      const b = await body(req);
      const text = String(b.text || '').trim();
      if (!text) throw new Error('说点什么再发');
      // 用哪家的 AI：chat.mjs 里的 PROVIDERS（claude、codex）。以后再接别的，在 chat.mjs 加，前端 chat.js 的 AI_PROVIDERS 同时打开
      const provider = b.provider || 'claude';
      if (!PROVIDERS.includes(provider)) throw new Error('还没接这个 AI：' + provider);
      return chat.send(String(b.ctx || 'home'), text, res, req, { fresh: b.fresh === true, images: Array.isArray(b.images) ? b.images : [], model: String(b.model || 'sonnet'), show: String(b.show || '').trim().slice(0, 200), provider, crops: b.crops === true, blind: b.blind === true });
    }
    // 导出训练集打包成 zip：直接回文件，不是 JSON
    const zipM = req.method === 'POST' && /^\/api\/characters\/([^/]+)\/lora\/zip$/.exec(url.pathname);
    if (zipM) {
      const { files, folder } = loraFiles(decodeURIComponent(zipM[1]), await body(req));
      const buf = makeZip(files.map(f => ({ name: `${folder}/${f.name}`, data: f.data })));
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'Content-Length': buf.length,
        'Content-Disposition': `attachment; filename="lora.zip"; filename*=UTF-8''${encodeURIComponent(folder + '.zip')}` });
      return res.end(buf);
    }
    const r = match(req.method, url.pathname);
    if (r) return send(res, 200, await r.fn(req, r.params, url));
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/data/')) return sendFile(res, resolveData(pathname.slice(6)), req);
    // 出图命令出的图（tmp/quick），「设定图」生成后先在这里看，点了「存进」才复制进数据文件夹
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/quick/')) return sendFile(res, quickPath(pathname.slice(7)), req);
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/thumb/')) return await sendThumb(res, req, pathname.slice(7));
    if (req.method === 'GET') return sendFile(res, inside(PUBLIC, pathname === '/' ? 'index.html' : pathname.slice(1)), req);
    send(res, 404, { error: '没有这个接口' });
  } catch (e) {
    send(res, e.code === 404 ? 404 : 400, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  // 选了即梦的话，开着就先在后台问一遍有哪些模型（要 5 秒左右），点「生成…」时就不用等
  const jimengOn = !Array.isArray(readSettings().models) || readSettings().models.includes('jimeng');
  if (!process.env.RECIPE_JIMENG_MODELS && jimengOn) jimengModels(path.join(APP_DIR, '..'));
  console.log(`配方簿已打开：http://localhost:${PORT}`);
  console.log(`数据文件夹：${DATA}${createdDataDirs.has(DATA) ? '（第一次启动，新建的，里面有一张示例角色卡）' : ''}`);
  // 先在后台查一遍 Claude、Codex 装了没有、登录了没有（要一两秒），第一次打开设置就不用等；选了即梦就顺便查还剩多少积分。
  // 测试里关掉（RECIPE_WARM=0），免得每个测试都去跑真的 claude 和即梦 CLI
  if (process.env.RECIPE_WARM !== '0') { chat.warm(); if (jimengOn) credits('jimeng').catch(() => {}); }
  // 一启动就先把数据理一遍（真实数据上约 250 毫秒，之后没改动就不再理）：不然第一次打开页面要等它
  if (process.env.RECIPE_WARM !== '0') setTimeout(() => { try { tidyIfChanged(); } catch (e) { console.error('整理卡片时出错：', e.message); } }, 0);
  setTimeout(() => warmThumbs().catch(() => {}), 3000);
  setInterval(() => comfyIdleCheck().catch(() => {}), 60e3).unref();
});
