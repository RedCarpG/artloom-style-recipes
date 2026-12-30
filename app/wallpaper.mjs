// 桌面壁纸（只支持 Windows）（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { APP_DIR, IMAGE_EXT, readSettings } from './paths.mjs';
import { folderImages, fullHash, resolveData, safeName } from './cards.mjs';

// ---- 桌面壁纸（只支持 Windows）：设成桌面背景、放进壁纸文件夹 ----
// 壁纸文件夹：页面上自己选过的优先，没选过就用 Windows 幻灯片放映正在用的文件夹。自己选的存在本机设置里（不进 git）
export function wallpaperTool(...args) {
  if (process.platform !== 'win32') return Promise.reject(new Error('桌面壁纸功能只支持 Windows'));
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(APP_DIR, 'wallpaper.ps1'), ...args], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', c => out += c); p.stderr.on('data', c => err += c);
    p.on('error', reject);
    p.on('close', code => {
      if (code) return reject(new Error('Windows 拒绝更改壁纸：' + (err.trim().split(/\r?\n/)[0] || `出错了（${code}）`)));
      try { resolve(JSON.parse(out)); } catch { reject(new Error('读不懂壁纸工具的输出：' + out.slice(0, 200))); }
    });
  });
}
export async function wallpaperInfo() {
  const info = await wallpaperTool('info');
  const own = readSettings().wallpaperFolder || '';
  const slide = info.slideshowFolders?.[0] || '';
  const folder = own && fs.existsSync(own) ? own : slide;
  return { ...info, folder, source: folder ? (folder === own ? 'own' : 'slideshow') : '', ownMissing: own && !fs.existsSync(own) ? own : '' };
}
// 页面传来的图片路径（data 里的相对路径）→ 磁盘路径，只认图片
export function wallpaperSource(rel) {
  const p = resolveData(String(rel || ''));
  if (!p || !fs.existsSync(p) || !fs.statSync(p).isFile() || !IMAGE_EXT.has(path.extname(p).toLowerCase())) throw new Error('找不到这张图');
  return p;
}
export async function copyToWallpapers(rel) {
  const src = wallpaperSource(rel);
  const { folder } = await wallpaperInfo();
  if (!folder) throw Object.assign(new Error('尚未设置壁纸文件夹，请先选择'), { needFolder: true });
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

