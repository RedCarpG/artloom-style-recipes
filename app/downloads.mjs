// 在网站上做完、下载到电脑里的成品：看「下载」文件夹里有没有新文件，对上打开过网站的任务，页面上点一下就导入。
//
// 只在有任务点过「打开网站」之后看，只看那之后出现的、类型对得上的文件（图片、视频、3D 模型），只读文件名、大小和时间；
// 要用户点了才复制一份进作品，原文件不动。几个同类任务都打开过网站的，算最近打开的那个的。
// 文件夹：RECIPE_DOWNLOADS（测试用）→ 设置 downloadsDir → Windows 登记的「下载」位置 → 用户文件夹的 Downloads
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { importPath, listTasks, noteTaken, readTask } from './draft-tasks.mjs';
import { MODEL_EXT, VIDEO_EXT } from './drafts.mjs';
import { readSettings } from './paths.mjs';

const EXT = { image: ['.png', '.jpg', '.jpeg', '.webp', '.gif'], video: [...VIDEO_EXT], '3d': [...MODEL_EXT] };
const SHELL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders', DOWNLOADS_ID = '{374DE290-123F-4565-9164-39C4925E467B}';
let winDir;
export async function downloadsDir() {
  const set = process.env.RECIPE_DOWNLOADS || readSettings().downloadsDir;
  if (set) return path.resolve(set);
  if (process.platform === 'win32') winDir ??= await new Promise(res => execFile('reg.exe', ['query', SHELL_KEY, '/v', DOWNLOADS_ID], { windowsHide: true }, (err, out) => {
    const d = !err && /REG_SZ\s+(.+)/.exec(out || '')?.[1].trim();
    res(d && fs.existsSync(d) ? d : '');
  }));
  return winDir || path.join(os.homedir(), 'Downloads');
}

const keyOf = f => `${f.name}|${f.size}|${Math.round(f.at)}`;
// { 任务 id: [{ name, size, at }] }，新的在前
export async function findDownloads(data) {
  const all = listTasks(data, { closed: Infinity }), open = all.filter(t => t.status === 'open' && t.openedAt);
  if (!open.length) return {};
  const dir = await downloadsDir(), taken = new Set(all.flatMap(t => t.taken || [])), out = {};
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name); } catch { return {}; }
  for (const name of names) {
    const ext = path.extname(name).toLowerCase(), kind = Object.keys(EXT).find(k => EXT[k].includes(ext));
    if (!kind || !open.some(t => t.kind === kind) || /^参考图\d/.test(name)) continue; // 「参考图1-正面.png」是任务的「下载图片」存的
    let st; try { st = fs.statSync(path.join(dir, name)); } catch { continue; }
    const f = { name, size: st.size, at: Math.max(st.mtimeMs, st.birthtimeMs || 0) };
    if (!f.size || taken.has(keyOf(f))) continue;
    const t = open.filter(t => t.kind === kind && Date.parse(t.openedAt) <= f.at).sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt))[0];
    if (t) (out[t.id] ||= []).push(f);
  }
  for (const l of Object.values(out)) l.sort((a, b) => b.at - a.at).splice(5);
  return out;
}
// 只认现在找得到的那几个文件名：页面传来的名字不直接当路径用
export async function importDownload(data, id, name) {
  readTask(data, id);
  const f = (await findDownloads(data))[id]?.find(x => x.name === name);
  if (!f) throw new Error(`「下载」文件夹中找不到「${name}」，可能已移动或删除`);
  const r = await importPath(data, path.join(await downloadsDir(), f.name), { task: id });
  noteTaken(data, id, keyOf(f));
  return r;
}
