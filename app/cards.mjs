// 收藏、角色卡和风格卡的读写、内置风格、造型文件夹、往卡片里加参考图（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { genMeta } from './genmeta.mjs';
import { listModelFiles, withBase, schemeParts, matchScheme } from './schemes.mjs';
import { fixViewByNote, viewFromNote } from './views.mjs';
import { layeredFiles, DEFAULTS } from './datadir.mjs';
import { listTools, kindOf } from './tools.mjs';
import { DATA, IMAGE_EXT, inside, readJson, writeJsonAtomic } from './paths.mjs';
import { VIEW_IDS, inferView, lookFolder, lookSlug } from './charfiles.mjs';
import { body } from './http.mjs';
import { loadWorkflow } from './comfy-jobs.mjs';

// ---- 收藏：data/favorites.json，{ files: [{ path, at, auto? }] }，path 是 data 里的相对路径（和图片地址 /data/ 后面一样）
// auto：设成桌面背景、放进壁纸文件夹、设为封面时自动收藏的。小应用挪图、改名时跟着改路径
const FAV = path.join(DATA, 'favorites.json');
export const readFavs = () => { try { return readJson(FAV).files || []; } catch { return []; } };
const writeFavs = list => writeJsonAtomic(FAV, { files: list });
export const relData = abs => path.relative(DATA, abs).split(path.sep).join('/');
export function favMoved(fromAbs, toAbs) {
  const from = relData(fromAbs), to = relData(toAbs);
  const list = readFavs(), x = list.find(f => f.path === from);
  if (x) { x.path = to; writeFavs(list); }
}
export function setFav(rel, on, auto = false) {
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

export const KINDS = { characters: 'character.json', styles: 'style.json' };
export const FOLDER = '@folder/'; // 关联文件夹里的图，在 data 路径里写成 <kind>/<id>/@folder/<文件名>

// 数据文件夹里的卡片（改卡片都用它）。内置风格只在代码里、数据文件夹里没有：不让改，告诉用户先复制一份
export function cardPath(kind, id) {
  if (!KINDS[kind]) throw Object.assign(new Error('没有这种卡片：' + kind), { code: 404 });
  const p = inside(path.join(DATA, kind), path.join(id, KINDS[kind]));
  if (p && fs.existsSync(p)) return p;
  if (kind === 'styles' && builtinStylePath(id)) throw new Error(BUILTIN_READONLY);
  throw Object.assign(new Error('找不到这张卡片'), { code: 404 });
}
// 只读的时候：数据文件夹里没有就看内置风格
export function cardReadPath(kind, id) {
  try { return cardPath(kind, id); }
  catch (e) { const b = kind === 'styles' && builtinStylePath(id); if (b) return b; throw e; }
}

// ---- 内置风格：随代码发的几种常用画风，在 app/defaults/styles/<id>/style.json，只有文字、没有参考图 ----
// 数据文件夹的 styles/ 里同 id 的优先（和模型档案一样）；内置的只读，要改就先复制一份到数据文件夹（POST /api/styles/:id/copy），id 不变，用到它的配方照常用
const BUILTIN_STYLES = path.join(DEFAULTS, 'styles');
const BUILTIN_READONLY = '这是内置风格，不能直接改：先点「复制一份来改」，复制到你的数据文件夹里再改';
export function builtinStylePath(id) {
  const p = inside(BUILTIN_STYLES, path.join(String(id), 'style.json'));
  return p && fs.existsSync(p) ? p : null;
}
function builtinStyleIds() {
  if (!fs.existsSync(BUILTIN_STYLES)) return [];
  return fs.readdirSync(BUILTIN_STYLES).filter(n => fs.existsSync(path.join(BUILTIN_STYLES, n, 'style.json')));
}
// 风格列表 = 数据文件夹里的 + 数据文件夹里没有同 id 的内置风格（_builtin）；数据文件夹里那份是内置风格复制来的，标 _builtinCopy
export function listStyles() {
  const own = listKind('styles', 'style.json');
  const ids = new Set(own.map(s => s._dir.split('/')[1]));
  const builtin = new Set(builtinStyleIds());
  for (const s of own) if (builtin.has(s._dir.split('/')[1])) s._builtinCopy = true;
  for (const id of builtin) {
    if (ids.has(id)) continue;
    try { own.push({ ...readJson(path.join(BUILTIN_STYLES, id, 'style.json')), id, refs: [], _dir: `styles/${id}`, _builtin: true }); }
    catch (e) { own.push({ id, name: id, _dir: `styles/${id}`, _builtin: true, _error: `内置风格 ${id} 无法读取：${e.message}` }); }
  }
  return own;
}
export const listCards = kind => kind === 'styles' ? listStyles() : listKind(kind, KINDS[kind]);
// 把内置风格复制到数据文件夹（id 不变），返回复制好的卡片
export function copyBuiltinStyle(id) {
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
export function folderImages(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isFile() && IMAGE_EXT.has(path.extname(d.name).toLowerCase()))
    .map(d => d.name).sort(byName);
}
export function subFolders(dir) {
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
export function fullHash(p) {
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
// 卡片里有没有内容一样的图（名字不同也算）：有就返回它的 file
export function sameCardImage(kind, id, buf) { const p = cardPath(kind, id); return findSameImage(readJson(p), path.dirname(p), buf); }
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
export const linkOf = l => l.linkFolder ?? l.folder;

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
export function autoLooks(c) {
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
export function uniqueLookId(c, name) {
  const base = safeName(name).replace(/\s+/g, '-');
  let id = base, i = 2;
  while ((c.looks || []).some(l => l.id === id)) id = `${base}-${i++}`;
  return id;
}

// data 里的相对路径 → 磁盘路径；@folder 路径指到卡片关联的文件夹（可以带一层子文件夹）
export function resolveData(rel) {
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

export function listKind(dir, file) {
  const base = path.join(DATA, dir);
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const name of fs.readdirSync(base)) {
    const p = path.join(base, name, file);
    if (!fs.existsSync(p)) continue;
    try { out.push(withViews(withFolder({ ...readJson(p), _dir: `${dir}/${name}` }))); }
    catch (e) { out.push({ id: name, name, _dir: `${dir}/${name}`, _error: `${file} 无法读取：${e.message}` }); }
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
export function listModels() {
  const out = [], tools = listTools(DATA);
  for (const { name: n, file, from } of layeredFiles(DATA, 'models')) {
    try { const m = readJson(file); out.push({ id: path.basename(n, '.json'), ...m, _kind: kindOf(m, tools), _from: from }); }
    catch (e) { out.push({ id: path.basename(n, '.json'), name: n, _from: from, _error: `${n} 无法读取：${e.message}` }); }
  }
  return withBase(out); // 出图方案可以写 basedOn：没写的栏沿用那个方案（app/schemes.mjs）
}
// 出图方案的组成（底模、LoRA、别的文件，见 app/schemes.mjs 的 schemeParts）：给页面的简化版
export function partsView(m, files = listModelFiles(DATA)) {
  let p;
  try { p = schemeParts(m, files, loadWorkflow); } catch (e) { return { error: e.message }; }
  if (!p) return null;
  const f = x => x && ({ id: x.id, name: x.name, short: x.short, type: x.type });
  return { label: p.label, base: f(p.base), loras: p.loras.map(l => ({ ...f(l.file), strength: l.strength, from: l.from })), others: p.others.map(f), unknown: p.unknown, workflows: p.workflows, ...(p.error ? { error: p.error } : {}) };
}

// 出图里读到的参数（ComfyUI / A1111 / Forge 写进 PNG 的）记到 run.gen；用的底模在模型档案里有（别名里写了 checkpoint 文件名）就记成那个模型
export function attachGen(r, run, buf) {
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
export function syncRecipeNames() {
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
export const safeName = s => String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'image';

// Windows 上弹出“选择文件夹”窗口（exe：选一个程序文件）；别的系统不支持，返回 null 让页面改成手填
export function pickFolder(desc = '选择存放参考图的文件夹', { exe = false } = {}) {
  if (process.platform !== 'win32') return Promise.resolve({ path: null, unsupported: true });
  const text = String(desc).replace(/'/g, "''").slice(0, 80);
  const ps = `Add-Type -AssemblyName System.Windows.Forms
$o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true; ShowInTaskbar=$false; WindowState='Minimized'}
${exe ? `$d = New-Object System.Windows.Forms.OpenFileDialog -Property @{Title='${text}'; Filter='程序 (*.exe)|*.exe'}` : `$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = '${text}'`}
if ($d.ShowDialog($o) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Write($d.${exe ? 'FileName' : 'SelectedPath'}) }`;
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { windowsHide: true });
    let out = ''; p.stdout.on('data', c => out += c);
    p.on('error', reject);
    p.on('close', () => resolve({ path: out.trim() || null }));
  });
}


// 往卡片里加一张参考图：{ filename, data（Buffer）, note, look, view }。上传和「设定图」出好的图都走这里
export function addCardRef(kind, id, b) {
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

