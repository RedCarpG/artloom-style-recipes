// 草稿：出图命令（tools/draw.mjs）出的图先放数据文件夹的 drafts/<来源>/<日期>/，ArtLoom 的「作品」页按来源分组看。
// 出图命令和 ArtLoom 都用这里（不依赖 paths.mjs：draw.mjs 不开 ArtLoom 也要能写），函数都传数据文件夹进来。
//
//   drafts/.gitignore      草稿图和出图记录不进 git（ensureDrafts 写），只有 sources.json 进
//   drafts/sources.json    来源的显示名、合并：{ "sources": { "<文件夹>": { "name": "显示名", "into": "<并进哪个文件夹>" } } }
//   drafts/log.jsonl       出图记录（每一单一行：报价、出好、出错；--history 看）。每台电脑自己的，改得勤，不进 git
//   drafts/<来源>/<日期>/<名字>.png + 同名 .json（提示词、模型、参考图……）
//   drafts/<来源>/_deleted/  删掉的草稿（不彻底删）
//   drafts/_running/       其他工具正在做的任务，页面显示进度用（app/tool-jobs.mjs）
//   drafts/_tasks/         待在网站完成的任务，一个一份 .json；drafts/_import/ 正在导入的临时文件（app/draft-tasks.mjs）
//   drafts/_inspo/         新造型的衣服参考图（用户传的，只学款式；作品页不列：下划线开头的不是来源）
// 来源 = 出图命令的 --from（没写用调用方当前目录名），做成安全的文件夹名（sourceFolder）。
// 画的是哪个角色：出图命令的 --character 记进草稿 .json 的 characters（角色 id 的数组，页面上能改）；没写的看参考图用了谁的（charactersOf）
// 收进配方、存进角色时才把图复制进会进 git 的地方；草稿 .json 的 savedTo 记着收到哪去了。
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { replaceFile } from './replace-file.mjs';

export const UNGROUPED = '未分组';
export const MINOR_BELOW = 5; // 不到这么多件的新来源先归「其他」
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const isImage = n => IMAGE_EXT.has(path.extname(n).toLowerCase());
// 视频只有导入来的（draft-tasks.mjs）：作品页能看、能删、能指定角色，不能收进配方、存进角色（那边都只认图片）
export const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov']);
export const isVideo = n => VIDEO_EXT.has(path.extname(n).toLowerCase());
// 3D 模型：在线接口生成的（.glb）和导入来的。能看、删、指定角色，规矩和视频一样
export const MODEL_EXT = new Set(['.glb', '.vrm', '.fbx', '.obj', '.stl']);
export const isModel = n => MODEL_EXT.has(path.extname(n).toLowerCase());
// 能用外部软件打开的 3D 模型（open-model.mjs）的编号：由相对路径算出，页面只传它，不传路径；别的文件是空的
export const openId = rel => /\.(glb|vrm)$/i.test(rel) ? crypto.createHash('sha1').update(rel).digest('hex').slice(0, 20) : '';
export const mediaType = n => (isVideo(n) ? 'video' : isModel(n) ? '3d' : 'image');
const isMedia = n => isImage(n) || isVideo(n) || isModel(n);
// 3D 模型的预览图：旁边的 <名字>.poster.png（接口给的，或页面打开预览时截的），不单独算一张作品
export const posterName = (f, ext) => f.replace(/\.[^.]+$/, '.poster' + ext);
export const postersOf = f => ['.png', '.jpg', '.webp'].map(x => posterName(f, x)).filter(p => fs.existsSync(p));
export const isPoster = f => { const m = f.match(/^(.*)\.poster\.(png|jpg|webp)$/); return !!m && [...MODEL_EXT].some(x => fs.existsSync(m[1] + x)); };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const draftsDir = data => path.join(data, 'drafts');
export const draftsLog = data => path.join(draftsDir(data), 'log.jsonl');
const sourcesFile = data => path.join(draftsDir(data), 'sources.json');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));

export const GITIGNORE = `# 草稿：出图命令（tools/draw.mjs）出的图，不进 git。收进配方、存进角色时才复制进会进 git 的地方。
# 出图记录 log.jsonl 也不进 git：每台电脑自己的，报价、出错都记，改得勤。
# 只有 sources.json（来源的显示名、合并）进 git。ArtLoom 和出图命令会自动写这个文件。
*
!.gitignore
!sources.json
`;

// 建好 drafts/ 和它的 .gitignore（已经有了不动，用户改过的照用户的）
export function ensureDrafts(data) {
  const dir = draftsDir(data);
  fs.mkdirSync(dir, { recursive: true });
  const gi = path.join(dir, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, GITIGNORE);
  return dir;
}

// 来源名 → 文件夹名：去掉 Windows 不许的字符、空白换成 _，不以点、下划线开头（_deleted 是回收站），不撞 Windows 保留名，最长 60 字
export function sourceFolder(from) {
  let s = String(from ?? '').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/\s+/g, '_').replace(/_+/g, '_');
  s = s.replace(/^[._]+|[._ ]+$/g, '');
  s = [...s].slice(0, 60).join('');
  if (!s) return UNGROUPED;
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = s + '_';
  return s;
}

// ---- 来源的显示名、合并（sources.json，进 git）----
export function readSources(data) {
  try { const j = readJson(sourcesFile(data)); return j && typeof j.sources === 'object' && j.sources ? j : { sources: {} }; } catch { return { sources: {} }; }
}
function writeSources(data, s) {
  ensureDrafts(data);
  // 空的项不留：没名字、没合并的来源不用记
  for (const [k, v] of Object.entries(s.sources)) if (!v?.name && !v?.into) delete s.sources[k];
  const f = sourcesFile(data), tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  replaceFile(tmp, f);
  return s;
}
// 这个文件夹最后归到哪一组（顺着 into 走，绕回自己就停）
const chain = (sources, start) => { const seen = [start]; for (let n = sources[start]?.into; n && !seen.includes(n); n = sources[n]?.into) seen.push(n); return seen; };
export const groupOf = (sources, folder) => chain(sources, folder).at(-1);
// 改一个来源：{ name?（显示名，空 = 用文件夹名）, into?（并进哪个来源，空 = 拆出来自己一组）}。改的是那一组的名字时传组的 id
export function setSource(data, folder, { name, into } = {}) {
  folder = String(folder || '');
  if (!folder || folder !== sourceFolder(folder)) throw new Error('来源不对：' + folder);
  const s = readSources(data);
  const cur = { ...(s.sources[folder] || {}) };
  if (name !== undefined) { const n = String(name || '').trim().slice(0, 60); if (n) cur.name = n; else delete cur.name; }
  if (into !== undefined) {
    const t = String(into || '');
    if (t && t !== sourceFolder(t)) throw new Error('来源不对：' + t);
    if (t && t !== folder && chain(s.sources, t).includes(folder)) throw new Error('不能并进自己（或并进了自己里面的来源）');
    if (t && t !== folder) cur.into = t; else delete cur.into;
  }
  s.sources[folder] = cur;
  return writeSources(data, s);
}
// 拆开一组：并进这一组的来源都各自回到自己一组
export function splitGroup(data, group) {
  const s = readSources(data);
  for (const [k, v] of Object.entries(s.sources)) if (k !== group && v?.into && groupOf(s.sources, k) === group) delete v.into;
  return writeSources(data, s);
}

// ---- 列草稿 ----
// 草稿的相对路径（相对数据文件夹，drafts/<来源>/…）→ 绝对路径；不是草稿（跑出去、不是图片、在下划线开头的文件夹里）返回 null。
// 默认只认图片：收进配方、存进角色都走这里，视频、3D 模型进不去；看、删、指定角色的传 { video: true }（视频、3D 都认）
export function draftFile(data, rel, { video = false } = {}) {
  const parts = String(rel || '').split(/[\\/]+/).filter(Boolean);
  if (parts[0] !== 'drafts' || parts.length < 3 || parts.some(p => p === '..' || p === '.' || p === '_deleted' || p.startsWith('.'))) return null;
  if (!(video ? isMedia : isImage)(parts.at(-1))) return null;
  const base = draftsDir(path.resolve(data)), p = path.resolve(base, ...parts.slice(1));
  return p.startsWith(base + path.sep) ? p : null;
}
export const toRel = (data, f) => path.relative(data, f).split(path.sep).join('/');
export const sidecar = f => f.replace(/\.[^.]+$/, '.json');
function readMeta(f) { try { return readJson(sidecar(f)); } catch { return null; } }

// ---- 画的是哪个角色 ----
// 数据文件夹里的角色：{ id, name, alias, refDir（关联的参考图文件夹） }；读不出来的卡片跳过
export function draftCharacters(data) {
  const base = path.join(data, 'characters');
  let names = [];
  try { names = fs.readdirSync(base); } catch { return []; }
  return names.flatMap(id => {
    try { const c = readJson(path.join(base, id, 'character.json')); return [{ id, name: c.name || id, alias: c.alias || '', refDir: c.refFolder || '' }]; } catch { return []; }
  });
}
// 出图命令的 --character：写 id、名字、别名都行（不分大小写），返回 id；找不到返回 null。id 对得上的优先
export function findCharacter(chars, name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return null;
  for (const k of ['id', 'name', 'alias']) { const c = chars.find(x => String(x[k]).trim().toLowerCase() === key); if (c) return c.id; }
  return null;
}
const inside = (dir, f) => { const x = path.relative(dir, f); return !!x && !x.startsWith('..') && !path.isAbsolute(x); };
// 参考图在数据文件夹里的相对路径；不在里面返回 null。数据文件夹搬过家（换了盘、换了电脑）的旧记录，
// 路径里还有 characters/<角色>/… 这一段：现在的数据文件夹里真有这个文件就认
function refRel(data, r) {
  if (inside(data, r)) return toRel(data, r);
  const parts = String(r).split(/[\\/]+/), i = parts.lastIndexOf('characters');
  if (i < 0 || parts.length - i < 3 || parts.slice(i).some(p => p === '..' || p === '.')) return null;
  const rel = parts.slice(i).join('/');
  return fs.existsSync(path.join(data, rel)) ? rel : null;
}
// 这张草稿画的是谁：.json 写了 characters 就照它（空数组 = 用户说了谁都不是），没写就看参考图里有没有这个角色的图
function charactersOf(data, meta, chars) {
  if (Array.isArray(meta.characters)) return meta.characters.filter(id => chars.some(c => c.id === id));
  const refs = (Array.isArray(meta.refs) ? meta.refs : []).map(String);
  return chars.filter(c => refs.some(r => refRel(data, r)?.toLowerCase().startsWith(`characters/${c.id}/`.toLowerCase()) || (c.refDir && inside(c.refDir, r)))).map(c => c.id);
}
// 页面上改「画的是谁」（一张或一批）：写进草稿的 .json（没有就建）。先全查一遍再写，有一张不对就都不改
export function setDraftCharacters(data, rels, ids) {
  const files = [...new Set(rels)].map(rel => { const f = draftFile(data, rel, { video: true }); if (!f || !fs.existsSync(f)) throw new Error('找不到这张草稿：' + rel); return f; });
  if (!files.length) throw new Error('没有要改的草稿');
  const chars = draftCharacters(data), list = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  const bad = list.find(id => !chars.some(c => c.id === id));
  if (bad) throw new Error('找不到这个角色：' + bad);
  const metas = files.map(f => { const j = sidecar(f); return [j, fs.existsSync(j) ? readJson(j) : { createdAt: fs.statSync(f).mtime.toISOString() }]; });
  for (const [j, meta] of metas) {
    fs.writeFileSync(j + '.tmp', JSON.stringify({ ...meta, characters: list }, null, 2));
    replaceFile(j + '.tmp', j);
  }
  return { count: files.length, characters: list };
}

// 弃用（明显画错、不会用的）：在 .json 里记原因和谁标的，作品页默认不列；文件不动，on: false 恢复。有一张不对就都不改
export function setDiscarded(data, rels, { on = true, reason = '', by = '' } = {}) {
  const files = [...new Set(rels)].map(rel => { const f = draftFile(data, rel, { video: true }); if (!f || !fs.existsSync(f)) throw new Error('找不到这张草稿：' + rel); return f; });
  if (!files.length) throw new Error('没有要改的草稿');
  const metas = files.map(f => { const j = sidecar(f); return [j, fs.existsSync(j) ? readJson(j) : { createdAt: fs.statSync(f).mtime.toISOString() }]; });
  for (const [j, meta] of metas) {
    if (on) meta.discarded = { reason: String(reason || '').trim().slice(0, 200), by: String(by || '').trim().slice(0, 60), at: new Date().toISOString() };
    else delete meta.discarded;
    fs.writeFileSync(j + '.tmp', JSON.stringify(meta, null, 2));
    replaceFile(j + '.tmp', j);
  }
  return { count: files.length };
}

// ---- 谁要的图（来源）----
// 没写 --from 时用什么名字：在 git 仓库里就用仓库名（子文件夹、worktree 都算同一个项目），不在就用当前目录名
export function projectName(cwd) {
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    const g = path.join(d, '.git');
    try {
      if (fs.statSync(g).isDirectory()) return path.basename(d);
      const to = fs.readFileSync(g, 'utf8').match(/^gitdir:\s*(.+?)\s*$/m)?.[1]; // worktree：<主仓库>/.git/worktrees/<名字>；子模块不是这样，用它自己的文件夹名
      const main = to && path.resolve(d, to).match(/^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/)?.[1];
      return path.basename(main || d);
    } catch { /* 往上一层找 */ }
    if (path.dirname(d) === d) return path.basename(path.resolve(cwd));
  }
}
// --from 写的是页面上的显示名（「棋枰」）：用它的文件夹，不另建一个；对不上就照写的
export function knownSource(data, from) {
  const { sources } = readSources(data), folder = sourceFolder(from);
  if (fs.existsSync(path.join(draftsDir(data), folder))) return from;
  const key = String(from).trim().toLowerCase();
  return Object.keys(sources).find(k => sources[k]?.name?.trim().toLowerCase() === key) || from;
}

// 参考图给页面看的：在数据文件夹里的给相对路径（能显示小图），别处的、已经不在了的给完整路径
export const refItems = (data, refs) => (Array.isArray(refs) ? refs : []).map(r => {
  const rel = refRel(data, String(r)), name = String(r).split(/[\\/]+/).at(-1);
  return rel && fs.existsSync(path.join(data, rel)) ? { rel, name } : { name, path: String(r), ...(rel ? { gone: true } : {}) };
});
// 作品的第 i 张参考图在数据文件夹外面（调用方项目里的）：/draft-ref/<i>/<作品> 用它找文件。
// 页面只传作品和第几张，路径从那份 .json 里读，不收页面给的路径；只认图片。在不在由发文件的去看，列作品时不一张张查
export function draftRefFile(data, rel, i) {
  const f = draftFile(data, rel, { video: true }), refs = f && readMeta(f)?.refs, r = Array.isArray(refs) ? String(refs[i] ?? '') : '';
  return path.isAbsolute(r) && isImage(r) ? r : null;
}
// 3D 模型多给几项：预览图、文件大小、贴图、面数
function model3dInfo(data, f, meta) {
  const poster = postersOf(f)[0];
  let size = null;
  try { size = fs.statSync(f).size; } catch { /* 刚删掉 */ }
  const g = meta.rig, src = g?.source ? refItems(data, [g.source])[0] : null;
  return { openId: openId(toRel(data, f)), poster: poster ? toRel(data, poster) : '', size, texture: meta.texture || '', faces: meta.faces || null, ...(g ? { rig: { topology: g.topology || '', skeleton: g.skeleton || '', bones: g.bones ?? null, from: src } } : {}) };
}
// 页面打开预览时截的一张（PNG），存成预览图；已经有了不换
export function savePoster(data, rel, png) {
  const f = draftFile(data, rel, { video: true });
  if (!f || !isModel(f) || !fs.existsSync(f)) throw new Error('找不到这个 3D 模型：' + rel);
  if (!(png.length > 8 && png.readUInt32BE(0) === 0x89504e47)) throw new Error('预览图要是 PNG');
  if (!postersOf(f).length) fs.writeFileSync(posterName(f, '.png'), png);
  return { poster: toRel(data, postersOf(f)[0]) };
}
// 「重新编辑」要填回创作页的设置（清晰度、张数、时长这些）；转换配方、修手这类出的不是照提示词从头做的，不给
const REDO = ['resolution', 'count', 'duration', 'audio', 'texture', 'faces', 'views'];
const redoInfo = meta => meta.convert || meta.rig || (meta.refs || []).some(r => /[\\/]\.chat[\\/]patches[\\/]/.test(r)) ? null : { ...Object.fromEntries(REDO.filter(k => meta[k] != null).map(k => [k, meta[k]])), frames: Array.isArray(meta.frames) ? meta.frames.length : 0 };
// 一张草稿给页面看的：时间、提示词、模型、参考图（在数据文件夹里的给相对路径，页面能显示小图）
function draftItem(data, folder, f, chars) {
  const meta = readMeta(f) || {};
  let at = meta.createdAt;
  if (!at || isNaN(Date.parse(at))) { try { at = fs.statSync(f).mtime.toISOString(); } catch { at = null; } }
  const refs = refItems(data, meta.refs).map((r, i) => !r.rel && !r.gone && path.isAbsolute(r.path) && isImage(r.path) ? { ...r, src: `/draft-ref/${i}/${toRel(data, f).split('/').map(encodeURIComponent).join('/')}` } : r);
  return { file: toRel(data, f), folder, at, type: mediaType(f), ...(isModel(f) ? model3dInfo(data, f, meta) : {}), site: meta.site?.name ? { id: String(meta.site.id || ''), name: String(meta.site.name) } : null, imported: !!meta.importedAt, prompt: meta.prompt || '', model: meta.model || '', jimengModel: meta.jimengModel || '', ratio: meta.ratio || '',
    redo: redoInfo(meta), cost: meta.api?.cost?.amount != null ? { amount: Number(meta.api.cost.amount), currency: String(meta.api.cost.currency || 'USD') } : null,  from: meta.from || '', negative: meta.negative || '', seed: meta.seed ?? meta.comfy?.seed ?? null, seconds: meta.seconds ?? null, refs, characters: charactersOf(data, meta, chars),
    recipe: meta.recipe?.id ? { id: String(meta.recipe.id), version: String(meta.recipe.version || '') } : null, savedTo: Array.isArray(meta.savedTo) ? meta.savedTo : [],
    discarded: meta.discarded ? { reason: String(meta.discarded.reason || ''), by: String(meta.discarded.by || ''), at: meta.discarded.at || null } : null };
}
// 所有草稿，按组（合并后的来源）分好：组按最近一张的时间倒序，组里也按时间倒序
export function listDrafts(data) {
  const dir = draftsDir(data), { sources } = readSources(data), chars = draftCharacters(data);
  const groups = new Map();
  let folders = [];
  try { folders = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !/^[._]/.test(e.name)).map(e => e.name); } catch { /* 还没有草稿 */ }
  for (const folder of folders) {
    const items = [];
    (function walk(d, depth) {
      let ents = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.name.startsWith('.') || e.name === '_deleted') continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (depth < 2) walk(p, depth + 1); } else if (isMedia(e.name) && !isPoster(p)) items.push(draftItem(data, folder, p, chars));
      }
    })(path.join(dir, folder), 0);
    if (!items.length) continue;
    const g = groupOf(sources, folder);
    if (!groups.has(g)) groups.set(g, { id: g, name: sources[g]?.name || g, folders: [], items: [] });
    const grp = groups.get(g);
    grp.folders.push(folder);
    grp.items.push(...items);
  }
  const byTime = (a, b) => String(b.at || '').localeCompare(String(a.at || ''));
  const list = [...groups.values()].map(g => {
    g.items.sort(byTime);
    g.folders.sort((a, b) => (a === g.id ? -1 : b === g.id ? 1 : a.localeCompare(b)));
    return { ...g, count: g.items.length, latest: g.items[0]?.at || null };
  });
  // 「其他」：没写来源的，和件数少、没起名也没合并过的，不各占一个项目（minor）；全都是这样就照常列，不然页面上只剩一个「其他」
  const minor = g => g.id === UNGROUPED || (g.count < MINOR_BELOW && !sources[g.id]?.name && g.folders.length === 1);
  if (list.some(g => !minor(g))) for (const g of list) if (minor(g)) g.minor = true;
  list.sort((a, b) => String(b.latest || '').localeCompare(String(a.latest || '')));
  return { groups: list, sources };
}

// 删掉几张草稿：挪进 drafts/<来源>/_deleted（连同 .json），返回挪了哪些（撤销用）
export function deleteDrafts(data, rels) {
  const moved = [];
  // 先全查一遍再动：有一张找不到（在另一个窗口里删了）就一张都不挪，免得挪了一半、又没有「撤销」
  const files = [...new Set(rels)].map(rel => {
    const f = draftFile(data, rel, { video: true });
    if (!f || !fs.existsSync(f)) throw new Error('找不到这张草稿：' + rel);
    return [rel, f];
  });
  for (const [rel, f] of files) {
    const folder = String(rel).split(/[\\/]+/)[1];
    const bin = path.join(draftsDir(data), folder, '_deleted');
    fs.mkdirSync(bin, { recursive: true });
    const ext = path.extname(f), stem = path.basename(f, ext);
    let to = path.join(bin, stem + ext);
    for (let k = 2; fs.existsSync(to); k++) to = path.join(bin, `${stem}-${k}${ext}`);
    fs.renameSync(f, to);
    const pair = [{ from: f, to }];
    if (fs.existsSync(sidecar(f))) { fs.renameSync(sidecar(f), sidecar(to)); pair.push({ from: sidecar(f), to: sidecar(to) }); }
    for (const p of isModel(f) ? postersOf(f) : []) { const q = posterName(to, path.extname(p)); fs.renameSync(p, q); pair.push({ from: p, to: q }); }
    moved.push(...pair);
  }
  return moved;
}
// 收进配方、存进角色以后在草稿的 .json 里记一笔（页面上显示「已收进」）；记不上不影响收进
export function noteSaved(f, where) {
  const j = sidecar(f);
  try {
    const meta = fs.existsSync(j) ? readJson(j) : {};
    meta.savedTo = [...(Array.isArray(meta.savedTo) ? meta.savedTo : []).filter(x => x !== where), where];
    fs.writeFileSync(j, JSON.stringify(meta, null, 2));
  } catch { /* 记不上就算了 */ }
}

// ---- 旧的 tmp/quick → 草稿（一次性迁移，可以反复跑）----
// tmp/quick/<日期>/ 里的图按旁边 .json 的 from（没有就按 tmp/quick/log.jsonl 里那一单的 from）搬进 drafts/<来源>/<日期>/，
// 对不上的放 drafts/未分组/。先复制、比过大小一样再删原图（中途断了再跑一遍：目标已经一样的只删原图，不会复制两份）。
// 旧的出图记录并进 drafts/log.jsonl（路径改成新的、按时间排好），旧文件改名 log.migrated.jsonl，再跑不会并第二次。
// tmp/quick 里别的东西（即梦的报价单 pending/、参考图缓存 ref-cache/、画布记录……）是出图命令干活用的，不动。
const keyOf = p => String(p || '').split(/[\\/]+/).slice(-2).join('/');
export function quickLeft(quick) {
  let n = 0;
  try {
    for (const d of fs.readdirSync(quick, { withFileTypes: true })) if (d.isDirectory() && DAY.test(d.name))
      n += fs.readdirSync(path.join(quick, d.name)).filter(isImage).length;
  } catch { /* 没有 tmp/quick */ }
  return n;
}
export function migrateQuick(quick, data) {
  const out = { moved: 0, groups: {}, log: 0 };
  if (!fs.existsSync(quick)) return out;
  const oldLog = path.join(quick, 'log.jsonl');
  let entries = [];
  try { entries = fs.readFileSync(oldLog, 'utf8').split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { /* 没有旧记录 */ }
  const fromOf = new Map();
  for (const e of entries) for (const k of e.kept || []) if (e.from) fromOf.set(keyOf(k), e.from);
  const days = fs.readdirSync(quick, { withFileTypes: true }).filter(d => d.isDirectory() && DAY.test(d.name)).map(d => d.name);
  const renamed = new Map(); // 「日期/文件名」→ 新的完整路径
  if (days.length || entries.length) ensureDrafts(data);
  for (const day of days) {
    const src = path.join(quick, day);
    for (const name of fs.readdirSync(src).filter(isImage)) {
      const f = path.join(src, name), meta = readMeta(f);
      const folder = meta?.from || fromOf.get(`${day}/${name}`) ? sourceFolder(meta?.from || fromOf.get(`${day}/${name}`)) : UNGROUPED;
      const destDir = path.join(draftsDir(data), folder, day);
      fs.mkdirSync(destDir, { recursive: true });
      const size = fs.statSync(f).size, ext = path.extname(name), stem = path.basename(name, ext);
      let dest = path.join(destDir, name);
      // 同名的已经在了：大小一样算上次搬过（只差删原图），不一样就换个名字
      for (let k = 2; fs.existsSync(dest) && fs.statSync(dest).size !== size; k++) dest = path.join(destDir, `${stem}-${k}${ext}`);
      if (!fs.existsSync(dest)) { fs.copyFileSync(f, dest); const t = fs.statSync(f); fs.utimesSync(dest, t.atime, t.mtime); } // 留住原来的时间：没有 .json 的图按它排
      if (fs.existsSync(sidecar(f)) && !fs.existsSync(sidecar(dest))) fs.copyFileSync(sidecar(f), sidecar(dest));
      if (fs.statSync(dest).size !== size) throw new Error('复制失败，原图未删除：' + f);
      fs.rmSync(f, { force: true });
      fs.rmSync(sidecar(f), { force: true });
      renamed.set(`${day}/${name}`, dest);
      out.moved++;
      out.groups[folder] = (out.groups[folder] || 0) + 1;
    }
    try { if (!fs.readdirSync(src).length) fs.rmdirSync(src); } catch { /* 还有别的文件就留着 */ }
  }
  if (entries.length) {
    for (const e of entries) if (Array.isArray(e.kept)) e.kept = e.kept.map(k => renamed.get(keyOf(k)) || draftAt(data, e, k) || k);
    const logFile = draftsLog(data);
    let cur = [];
    try { cur = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { /* 还没有 */ }
    const all = [...cur, ...entries].sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
    fs.writeFileSync(logFile + '.tmp', all.map(e => JSON.stringify(e)).join('\n') + '\n');
    fs.renameSync(logFile + '.tmp', logFile);
    fs.renameSync(oldLog, path.join(quick, 'log.migrated.jsonl'));
    out.log = entries.length;
  }
  return out;
}
// 旧记录里的图上次已经搬过（这次没在 tmp/quick 里看到）：按来源、日期、文件名在草稿里找
function draftAt(data, e, k) {
  const key = keyOf(k), p = path.join(draftsDir(data), e.from ? sourceFolder(e.from) : UNGROUPED, ...key.split('/'));
  return key.includes('/') && fs.existsSync(p) ? p : null;
}
