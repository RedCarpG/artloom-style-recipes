// 角色的 3D 定稿：从作品（drafts/，不进 git）复制到 characters/<角色>/models/，记在角色卡的 models。数据文件夹是 git 仓库时会跟着提交，推送后就有备份。
//   models/<名字>.glb + .poster.png（预览图）+ .json（怎么来的：提示词、模型、贴图、骨骼、那边的编号，绑定骨骼时不用再上传）
// 角色卡 models: [{ file: 'models/x.glb', poster?, note?, bones?, size, savedAt }]。页面和出图命令（--save-model）共用，数据文件夹传进来。
import fs from 'node:fs';
import path from 'node:path';
import { draftFile, isModel, noteSaved, posterName, postersOf, sidecar, toRel } from './drafts.mjs';
import { sniffModel } from './draft-tasks.mjs';
import { replaceFile } from './replace-file.mjs';

export const GIT_MAX = 100 * 1024 ** 2; // GitHub 不收更大的文件，提交了整个仓库都推不上去
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const writeJson = (f, o) => { fs.writeFileSync(f + '.tmp', JSON.stringify(o, null, 2) + '\n'); replaceFile(f + '.tmp', f); };
// 内容一样吗：先比大小，再一段一段比（模型可能上百 MB，不整个读进来）
function same(a, b) {
  if (fs.statSync(a).size !== fs.statSync(b).size) return false;
  const x = Buffer.alloc(1 << 20), y = Buffer.alloc(1 << 20), fa = fs.openSync(a, 'r'), fb = fs.openSync(b, 'r');
  try { for (;;) { const n = fs.readSync(fa, x, 0, x.length, null), m = fs.readSync(fb, y, 0, y.length, null); if (n !== m || x.compare(y, 0, m, 0, n)) return false; if (!n) return true; } } finally { fs.closeSync(fa); fs.closeSync(fb); }
}
const cleanName = s => String(s || '').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^[._ ]+|[._ ]+$/g, '').slice(0, 80);
export const inGit = data => fs.existsSync(path.join(data, '.git'));
const cardOf = (data, id) => {
  const base = path.join(data, 'characters'), p = path.join(base, String(id || ''), 'character.json');
  if (!/^[^\\/]+$/.test(String(id || '')) || /^\.+$/.test(id) || !fs.existsSync(p)) throw Object.assign(new Error('找不到这个角色：' + id), { code: 404 });
  return p;
};

// file：作品的相对路径（drafts/…）或完整路径。返回 { file（相对数据文件夹）, duplicate?, git }
export function saveCardModel(data, id, file, { name = '', note = '' } = {}) {
  const p = cardOf(data, id), dir = path.dirname(p), src = path.isAbsolute(file) ? file : draftFile(data, file, { video: true });
  if (!src || !isModel(src) || !fs.existsSync(src)) throw new Error('找不到这个 3D 模型：' + file);
  if (!sniffModel(src, src)) throw new Error('这个文件不是可识别的 3D 模型');
  const card = readJson(p), list = card.models || [], git = inGit(data), size = fs.statSync(src).size;
  const had = list.find(m => { const f = path.join(dir, m.file); return fs.existsSync(f) && same(f, src); });
  const rel = f => `characters/${id}/${f}`, done = (f, more = {}) => { if (draftFile(data, toRel(data, src), { video: true })) noteSaved(src, rel(f)); return { file: rel(f), git, ...more }; };
  if (had) return done(had.file, { duplicate: true });
  if (git && size > GIT_MAX) throw new Error(`模型有 ${Math.round(size / 1024 ** 2)} MB，超过 GitHub 单个文件 100 MB 的上限，未保存。请减面或降低贴图后再存`);
  const ext = path.extname(src).toLowerCase(), stem = cleanName(name.replace(/\.(glb|vrm|fbx|obj|stl)$/i, '')) || cleanName(path.basename(src, path.extname(src))) || 'model', out = path.join(dir, 'models');
  fs.mkdirSync(out, { recursive: true });
  const free = s => !fs.existsSync(path.join(out, s + ext)) && !fs.existsSync(path.join(out, s + '.json')); // 换了格式的同名也错开：说明文件是共用的
  let n = stem;
  for (let k = 2; !free(n); k++) n = `${stem}-${k}`;
  const to = path.join(out, n + ext), entry = { file: `models/${n}${ext}`, ...(String(note).trim() ? { note: String(note).trim().slice(0, 500) } : {}), size, savedAt: new Date().toISOString() };
  fs.copyFileSync(src, to + '.tmp'); replaceFile(to + '.tmp', to);
  const poster = postersOf(src)[0];
  if (poster) { const q = posterName(to, path.extname(poster)); fs.copyFileSync(poster, q); entry.poster = `models/${path.basename(q)}`; }
  // 怎么来的：只留用得上的，参考图只留数据文件夹里的相对路径，不带本机路径
  let meta = {};
  try { meta = readJson(sidecar(src)); } catch { /* 外面来的文件，没有记录 */ }
  const inData = f => { const r = toRel(data, path.resolve(String(f))); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : path.basename(String(f)); };
  const keep = Object.fromEntries(['createdAt', 'prompt', 'model', 'texture', 'faces', 'views', 'site'].filter(k => meta[k] != null).map(k => [k, meta[k]]));
  if (meta.rig?.bones) entry.bones = meta.rig.bones;
  writeJson(sidecar(to), { ...keep, kind: '3d', characters: [id], ...(meta.refs?.length ? { refs: meta.refs.map(inData) } : {}), ...(meta.rig ? { rig: { topology: meta.rig.topology, skeleton: meta.rig.skeleton, bones: meta.rig.bones } } : {}),
    ...(meta.api?.asset ? { api: { provider: meta.api.provider, asset: meta.api.asset } } : {}) });
  card.models = [...list, entry];
  writeJson(p, card);
  return done(entry.file);
}
// 移出角色：文件挪进 models/_deleted（不彻底删），返回撤销要用的
export function dropCardModel(data, id, file) {
  const p = cardOf(data, id), dir = path.dirname(p), card = readJson(p), index = (card.models || []).findIndex(m => m.file === file);
  if (index < 0) throw Object.assign(new Error('找不到这个 3D 模型'), { code: 404 });
  const [entry] = card.models.splice(index, 1), bin = path.join(dir, 'models', '_deleted'), tag = Date.now().toString(36), src = path.join(dir, entry.file), moved = [];
  fs.mkdirSync(bin, { recursive: true });
  for (const f of [src, sidecar(src), ...postersOf(src)]) if (fs.existsSync(f)) { const to = path.join(bin, `${tag}-${path.basename(f)}`); fs.renameSync(f, to); moved.push({ from: f, to }); }
  if (!card.models.length) delete card.models;
  writeJson(p, card);
  return { p, entry, index, moved };
}
export function restoreCardModel({ p, entry, index, moved }) {
  if (moved.some(m => fs.existsSync(m.from))) throw new Error('原来的位置已经有同名的模型，无法撤销');
  for (const m of moved) fs.renameSync(m.to, m.from);
  const card = readJson(p);
  card.models = card.models || [];
  card.models.splice(Math.min(index, card.models.length), 0, entry);
  writeJson(p, card);
}
