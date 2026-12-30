// 待在网站完成的任务，和把成品（图片、视频、3D 模型）导入草稿。ArtLoom 的「作品」页和出图命令（tools/draw.mjs 的 --task、--import）都用这里。
//
// 有的平台只能在它的网站上做（如 Midjourney 不许自动操作）：先建一个任务，记下提示词、平台、谁要的；
// 用户在网站做好、把成品导入，图和视频就带着这些信息进草稿，任务记成已完成。ArtLoom 不去操作那些网站。
//
//   drafts/_tasks/<id>.json   { id, createdAt, status: open | done | cancelled, kind: image | video | 3d, site: { id, name }, prompt, ratio, from, refs, views?（3D：每张图是哪一面）, characters, openedAt?（最近一次打开网站）, taken?, outputs }
//     一个任务一份文件：出图命令和 ArtLoom 可能同时在写，不挤在一个 JSON 里。跟草稿一样不进 git
//   导入的成品放 drafts/<来源>/<日期>/<原文件名>，旁边 .json 记 site、task、prompt、importedAt、original、sha1
import fs from 'node:fs';
import path from 'node:path';
import { replaceFile } from './replace-file.mjs';
import crypto from 'node:crypto';
import { draftFile, draftsDir, ensureDrafts, isPoster, mediaType, MODEL_EXT, refItems, sidecar, sourceFolder, toRel, VIDEO_EXT, draftCharacters } from './drafts.mjs';
import { listTools, toolByName } from './tools.mjs';
import { VIEWS } from './model3d-providers.mjs';

export const IMPORTED = '导入'; // 没有来源的导入放这个文件夹
export const IMPORT_MAX = 2 * 1024 ** 3;
const STATUS = new Set(['open', 'done', 'cancelled']);
const MEDIA_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif', ...VIDEO_EXT, ...MODEL_EXT];
export const KIND_WORD = { image: '图片', video: '视频', '3d': '3D 模型' };
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const writeJson = (f, o) => { fs.writeFileSync(f + '.tmp', JSON.stringify(o, null, 2)); replaceFile(f + '.tmp', f); };
const tasksDir = data => path.join(draftsDir(data), '_tasks');
const pad = n => String(n).padStart(2, '0');
const dayOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// ---- 平台 ----
// 写工具 id、名字、别名（工具清单里的在线工具），「网页」标签里加过的网页（page:<id> 或名字），或者直接写平台名字
export function resolveSite(data, value, pages = []) {
  const v = String(value ?? '').trim().slice(0, 60);
  if (!v) return null;
  const t = toolByName(v, listTools(data).filter(x => x.kind === 'online'));
  if (t) return { id: t.id, name: t.name };
  const p = pages.find(x => 'page:' + x.id === v || String(x.name).trim().toLowerCase() === v.toLowerCase());
  if (p) return { id: 'page:' + p.id, name: p.name };
  if (v.startsWith('page:')) throw new Error('没有这个网页：' + v.slice(5));
  return { id: '', name: v };
}

// ---- 任务 ----
const taskFile = (data, id) => {
  if (!/^[\w-]{1,60}$/.test(String(id || ''))) throw new Error('任务编号不对：' + id);
  return path.join(tasksDir(data), id + '.json');
};
export function readTask(data, id) {
  const f = taskFile(data, id);
  if (!fs.existsSync(f)) throw new Error('找不到这个任务：' + id);
  return readJson(f);
}
export function createTask(data, { site, kind = 'image', prompt, ratio = '', from = '', refs = [], views = null, characters = null } = {}) {
  prompt = String(prompt || '').trim();
  if (!prompt && !(kind === '3d' && refs.length)) throw new Error('请填写提示词');
  if (!site?.name) throw new Error('请选择平台');
  if (!KIND_WORD[kind]) throw new Error('类型只能是 image（图片）、video（视频）或 3d（3D 模型）');
  const chars = draftCharacters(data), list = Array.isArray(characters) ? [...new Set(characters.map(String).filter(Boolean))] : [];
  const bad = list.find(id => !chars.some(c => c.id === id));
  if (bad) throw new Error('找不到这个角色：' + bad);
  ensureDrafts(data);
  fs.mkdirSync(tasksDir(data), { recursive: true });
  const now = new Date();
  const id = `${dayOf(now).replace(/-/g, '')}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${crypto.randomBytes(3).toString('hex')}`;
  const t = { id, createdAt: now.toISOString(), status: 'open', kind, site: { id: site.id || '', name: site.name }, prompt, ratio: String(ratio || '').trim().slice(0, 20), from: String(from || ''),
    refs: refs.map(String), ...(kind === '3d' && Array.isArray(views) && views.length === refs.length && refs.length && views.every(v => VIEWS[v]) ? { views } : {}), ...(list.length ? { characters: list } : {}), outputs: [] };
  writeJson(taskFile(data, id), t);
  return t;
}
export function setTaskStatus(data, id, status) {
  if (!STATUS.has(status)) throw new Error('任务状态不对：' + status);
  const t = readTask(data, id);
  t.status = status;
  if (status === 'open') delete t.closedAt; else t.closedAt = new Date().toISOString();
  writeJson(taskFile(data, id), t);
  return t;
}
// 打开了网站：记下时间，之后下载的文件才算可能是它的成品（downloads.mjs）
export function markOpened(data, id) {
  const t = readTask(data, id);
  t.openedAt = new Date().toISOString();
  writeJson(taskFile(data, id), t);
  return t;
}
// 从「下载」文件夹导入过的：不再提示
export function noteTaken(data, id, key) {
  const t = readTask(data, id);
  t.taken = [...new Set([...(t.taken || []), key])];
  writeJson(taskFile(data, id), t);
}
// 全部没做完的，加最近结束的 20 个；新的在前。成品删掉了的不列
export function listTasks(data, { closed = 20 } = {}) {
  let names = [];
  try { names = fs.readdirSync(tasksDir(data)).filter(n => n.endsWith('.json')); } catch { return []; }
  const all = names.flatMap(n => { try { return [readJson(path.join(tasksDir(data), n))]; } catch { return []; } }).filter(t => t?.id && t.site?.name);
  const view = t => ({ ...t, refs: refItems(data, t.refs), outputs: (t.outputs || []).filter(rel => { const f = draftFile(data, rel, { video: true }); return f && fs.existsSync(f); }) });
  const by = k => (a, b) => String(b[k] || '').localeCompare(String(a[k] || ''));
  return [...all.filter(t => t.status === 'open').sort(by('createdAt')), ...all.filter(t => t.status !== 'open').sort(by('closedAt')).slice(0, closed)].map(view);
}

// ---- 导入 ----
// 看文件头认格式，不信扩展名（网站下载的 .png 常常其实是 webp）。返回扩展名，认不出来返回 null
export function sniffMedia(f) {
  const b = Buffer.alloc(16), fd = fs.openSync(f, 'r');
  try { fs.readSync(fd, b, 0, 16, 0); } finally { fs.closeSync(fd); }
  if (b.readUInt32BE(0) === 0x89504e47) return '.png';
  if (b[0] === 0xff && b[1] === 0xd8) return '.jpg';
  const s = b.toString('latin1');
  if (s.startsWith('GIF8')) return '.gif';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return '.webp';
  if (b.readUInt32BE(0) === 0x1a45dfa3) return '.webm';
  if (s.slice(4, 8) === 'ftyp') return /^(avif|avis|heic|heix|hevc|mif1|msf1)/.test(s.slice(8, 12)) ? null : s.slice(8, 12) === 'qt  ' ? '.mov' : '.mp4';
  return null;
}
// 3D 模型：.glb、.vrm（都是 glTF 的二进制容器，VRM 多一段人物信息）、.fbx、.stl、.obj。文本格式的 obj 没有文件头，要看原来的扩展名
export function sniffModel(f, name = '') {
  const b = Buffer.alloc(65536), fd = fs.openSync(f, 'r'), size = fs.fstatSync(fd).size;
  let n = 0;
  try { n = fs.readSync(fd, b, 0, b.length, 0); } finally { fs.closeSync(fd); }
  const s = b.toString('latin1', 0, n), ext = path.extname(name).toLowerCase();
  if (s.startsWith('glTF')) return ext === '.vrm' ? '.vrm' : '.glb';
  if (s.startsWith('Kaydara FBX Binary') || /^; FBX \d/.test(s)) return '.fbx';
  if (n >= 84 && size === 84 + 50 * b.readUInt32LE(80)) return '.stl';
  if (/^\s*solid\b[^\n]*\n\s*(facet|endsolid)\b/.test(s)) return '.stl';
  if (ext === '.obj' && !s.includes('\0') && /^\s*v\s+-?[\d.]/m.test(s)) return '.obj';
  return null;
}
// 正在导入的临时文件：和草稿在同一个盘，收完改个名就行
const importDir = data => path.join(draftsDir(data), '_import');
export function importTemp(data) {
  ensureDrafts(data);
  fs.mkdirSync(importDir(data), { recursive: true });
  return path.join(importDir(data), crypto.randomBytes(8).toString('hex') + '.part');
}
// 导入到一半断电留下的：超过一天的删掉
export function cleanStale(data) {
  let names = [];
  try { names = fs.readdirSync(importDir(data)).filter(n => n.endsWith('.part')); } catch { return; }
  for (const n of names) { const f = path.join(importDir(data), n); try { if (Date.now() - fs.statSync(f).mtimeMs > 86400e3) fs.rmSync(f, { force: true }); } catch { /* 下次再删 */ } }
}
async function sha1(f) {
  const h = crypto.createHash('sha1');
  for await (const c of fs.createReadStream(f)) h.update(c);
  return h.digest('hex');
}
// 草稿里有没有一模一样的文件（先比大小，一样再比内容）
async function sameDraft(data, size, hash) {
  const hits = [];
  const walk = (d, depth) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (/^[._]/.test(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 3) walk(p, depth + 1); } else if (MEDIA_EXT.includes(path.extname(e.name).toLowerCase()) && fs.statSync(p).size === size && !isPoster(p)) hits.push(p);
    }
  };
  walk(draftsDir(data), 0);
  for (const p of hits) if (await sha1(p) === hash) return p;
  return null;
}
// 用独占新建 .json 占名字：同名的图、视频共用一份 .json，不能撞
function claim(dir, stem) {
  fs.mkdirSync(dir, { recursive: true });
  for (let k = 1; ; k++) {
    const s = path.join(dir, k > 1 ? `${stem}-${k}` : stem);
    if (MEDIA_EXT.some(x => fs.existsSync(s + x))) continue;
    try { fs.writeFileSync(s + '.json', '{}', { flag: 'wx' }); return s; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}
// 收好的临时文件 → 草稿。task：是哪个任务的成品（提示词、平台这些照任务，任务记成已完成）。
// 草稿里已经有一样的就不存第二份（{ duplicate: true }），任务照样算完成
export async function finishImport(data, tmp, { name = '', task = '', site = null, prompt = '', from = '', characters = null } = {}) {
  const t = task ? readTask(data, task) : null, st = fs.statSync(tmp);
  const ext = st.size >= 16 ? sniffMedia(tmp) || sniffModel(tmp, name) : null;
  if (!ext) throw new Error(`无法导入「${name || '这个文件'}」：只支持 PNG、JPG、WebP、GIF 图片，MP4、WebM、MOV 视频，以及 GLB、VRM、FBX、OBJ、STL 模型`);
  const hash = await sha1(tmp), old = await sameDraft(data, st.size, hash);
  let file = old;
  if (!file) {
    const now = new Date(), src = t ? t.from : from;
    const base = path.basename(String(name).replace(/\\/g, '/')), given = base.replace(/\.[^.]+$/, '');
    const stem = claim(path.join(draftsDir(data), src ? sourceFolder(src) : IMPORTED, dayOf(now)), given ? sourceFolder(given) : 'import');
    file = stem + ext;
    try {
      fs.renameSync(tmp, file);
      const who = t ? t.characters : characters;
      writeJson(stem + '.json', { createdAt: now.toISOString(), importedAt: now.toISOString(), prompt: t ? t.prompt : String(prompt || '').trim(), model: '', ratio: t?.ratio || '', from: src || '',
        ...(t || site ? { site: t ? t.site : site } : {}), ...(t ? { task: t.id } : {}), ...(who?.length ? { characters: who } : {}), refs: t?.refs || [], original: base, sha1: hash });
    } catch (e) { if (!fs.existsSync(file)) fs.rmSync(stem + '.json', { force: true }); throw e; }
  }
  const rel = toRel(data, file);
  if (t) {
    const cur = readTask(data, t.id); // 算哈希的时候可能别的文件也导进来了
    cur.outputs = [...new Set([...(cur.outputs || []), rel])];
    cur.status = 'done'; cur.closedAt = new Date().toISOString();
    writeJson(taskFile(data, t.id), cur);
  }
  return { file: rel, type: mediaType(file), ...(old ? { duplicate: true } : {}) };
}
// 出图命令用：导入硬盘上的文件（复制，原文件不动）
export async function importPath(data, src, opts = {}) {
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error('找不到文件：' + src);
  const tmp = importTemp(data);
  try { fs.copyFileSync(src, tmp); return await finishImport(data, tmp, { name: path.basename(src), ...opts }); } finally { fs.rmSync(tmp, { force: true }); }
}
// 改导入的平台、提示词（一批）：先全查一遍再写。出图命令出的草稿不给改（那是当时真用的提示词）
export function setImportInfo(data, rels, patch) {
  const files = [...new Set(rels)].map(rel => { const f = draftFile(data, rel, { video: true }); if (!f || !fs.existsSync(f)) throw new Error('找不到这张作品：' + rel); return f; });
  if (!files.length) throw new Error('没有要改的作品');
  const metas = files.map(f => { let m = {}; try { m = readJson(sidecar(f)); } catch { /* 没有 .json */ } if (!m.importedAt) throw new Error('只能修改导入的作品'); return [f, m]; });
  for (const [f, m] of metas) {
    if (patch.prompt !== undefined) m.prompt = String(patch.prompt || '').trim();
    if (patch.site !== undefined) { if (patch.site) m.site = patch.site; else delete m.site; }
    writeJson(sidecar(f), m);
  }
  return { count: files.length };
}
