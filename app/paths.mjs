// 路径、数据文件夹、设置、读写 JSON 的基础小工具（别的模块都靠它）（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from './datadir.mjs';
import { replaceFile } from './replace-file.mjs';
import { codeVersion } from './version.mjs';
import { DEFAULT_PORT } from './listen-error.mjs';
import { parseJsonText, readSettingsFile, settingsProblem as settingsProblemOf, updateSettingsFile } from './settings-file.mjs';

export const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
// 用户数据在数据文件夹里（app/datadir.mjs：RECIPE_DATA → settings.local.json 的 dataDir → 项目的 data/）；默认的 data/ 没有就建好，写了的找不到就报错退出
export let DATA;
try { DATA = resolveDataDir({ create: true }); } catch (e) { console.error('ArtLoom 打不开：' + e.message); process.exit(1); }
export const PUBLIC = path.join(APP_DIR, 'public');
export const PORT = Number(process.env.PORT || DEFAULT_PORT);  // 默认 17567（为什么不是 4567 见 listen-error.mjs）
// 启动时的代码版本（app/version.mjs）：页面问 /api/version 时比一下现在磁盘上的，有更新就在顶栏提示
export const BOOT = codeVersion(APP_DIR);
export const STARTED_AT = Date.now();

export const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary', '.vrm': 'model/gltf-binary', '.fbx': 'application/octet-stream', '.obj': 'text/plain; charset=utf-8', '.stl': 'model/stl',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
};
export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

// 只允许访问 base 目录里面的路径
export function inside(base, rel) {
  const p = path.resolve(base, rel);
  return p === base || p.startsWith(base + path.sep) ? p : null;
}

// JSON 里来的相对路径（run.file、ref.file、造型的 folder：AI 也会直接改这些 JSON）：
// 必须落在 base 里面，不然报错，绝不拿去挪文件、建文件夹
export function within(base, rel) {
  const p = inside(path.resolve(base), String(rel ?? ''));
  if (!p) throw new Error('路径不对，没有处理：' + rel);
  return p;
}

// 开头的 UTF-8 BOM 去掉（PowerShell 5、记事本另存为会写），不然 JSON.parse 报错
export function readJson(p) { return parseJsonText(fs.readFileSync(p, 'utf8')); }

// 先写临时文件再改名，写到一半断电也不会留下半个 JSON
export function writeJsonAtomic(p, obj) {
  const tmp = p + '.tmp', text = JSON.stringify(obj, null, 2) + '\n';
  let prev = null;
  if (onJsonWrite) try { prev = fs.readFileSync(p, 'utf8'); } catch { /* 新文件 */ }
  // flush：真写到硬盘了再改名，电脑突然断电、死机重启也不会剩一个空文件
  fs.writeFileSync(tmp, text, { encoding: 'utf8', flush: true });
  replaceFile(tmp, p);
  onJsonWrite?.(p, prev, text);
}
// 页面写 JSON 时通知「问 AI」（chat.noteWrite）：AI 说话期间用户在页面上的改动，撤销 AI 那句时要保留
export let onJsonWrite = null;
export const setOnJsonWrite = f => { onJsonWrite = f; };

export const SETTINGS = process.env.RECIPE_SETTINGS || path.join(APP_DIR, 'settings.local.json'); // 测试换成临时文件（和 datadir.mjs、draw.mjs 一样）
// 只读：读不出来当作没设置（{}）。改设置别 readSettings → 改 → writeJsonAtomic，一律用 updateSettings（app/settings-file.mjs 说了为什么）
export const readSettings = () => readSettingsFile(SETTINGS);
export const updateSettings = fn => updateSettingsFile(SETTINGS, fn);
export const settingsProblem = () => settingsProblemOf(SETTINGS);
