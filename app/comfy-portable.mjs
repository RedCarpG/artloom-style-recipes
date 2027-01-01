// 下载、解压官方的 ComfyUI Windows 便携版（Comfy-Org/ComfyUI 的 GitHub 发布页），给「模型」页的一键安装用。
// 便携版自带 Python，解压就能用，不动系统里的东西；不想要了删掉文件夹就行。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { runCmd } from './hw-detect.mjs';
import { isComfyHome } from './comfy.mjs';
import { CANCELLED, fetchFile } from './fetch-file.mjs';

export const FOLDER = 'ComfyUI_windows_portable'; // 安装包里的文件夹名；放在盘的根目录，detectComfyHome 找得到
export const MANUAL_PAGE = 'https://docs.comfy.org/installation/comfyui_portable_windows';
const GB = 2 ** 30;
// 0.46 的 NVIDIA 版实测：安装包 1.8 GB，解压后 4.2 GB（2027-01，GitHub Actions 的 Windows）
export const INSTALLED_BYTES = 4.2 * GB; // 装好占多少（页面上写的）
export const NEED_BYTES = 7 * GB; // 装的时候要多少：安装包和解压后的同时在，再留些余量
const API = 'https://api.github.com/repos/Comfy-Org/ComfyUI/releases/latest';
const LATEST = 'https://github.com/Comfy-Org/ComfyUI/releases/latest/download/';

// 哪种显卡下哪个安装包（官方文档的分法）：RTX、GTX 16 系用新的，GTX 10 系和更老的用 CUDA 12.6 的。别的显卡不一键装，返回 ''
export function portableAsset(gpu) {
  const s = String(gpu || '');
  if (/\b(RTX|GTX 16\d\d|TITAN RTX|Quadro RTX)/i.test(s)) return 'ComfyUI_windows_portable_nvidia.7z';
  if (/\b(GTX|GT \d|TITAN|Quadro|Tesla)/i.test(s)) return 'ComfyUI_windows_portable_nvidia_cu126.7z';
  return '';
}

// 本机硬盘：[{ root: 'D:\\', free }]，剩得多的在前。只看固定硬盘（U 盘、网络盘不算）
export async function listDrives({ run = runCmd, statfs = fs.statfsSync } = {}) {
  const out = await run('powershell.exe', ['-NoProfile', '-Command', "(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3').DeviceID"], { timeout: 8000 });
  return [...new Set(String(out || '').match(/^[A-Z]:/gim) || [])].map(d => {
    try { const s = statfs(d + '\\'); return { root: d + '\\', free: Number(s.bavail) * Number(s.bsize) }; } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.free - a.free);
}

// 最新版的下载地址、大小、哈希。问不到 GitHub 的接口（有的网络只拦它、或者问太多次）就用固定的「最新版」地址，没有哈希可比
async function latestRelease(asset, { fetchFn = fetch, signal }) {
  const direct = process.env.RECIPE_COMFY_PORTABLE_URL;
  if (direct) return { url: direct, bytes: 0, sha256: '' };
  try {
    const r = await fetchFn(API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ArtLoom' }, signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) });
    const a = r.ok && (await r.json()).assets?.find(x => x.name === asset);
    if (a && /^https:\/\/github\.com\//.test(a.browser_download_url)) return { url: a.browser_download_url, bytes: a.size || 0, sha256: /^sha256:([0-9a-f]{64})$/i.exec(a.digest || '')?.[1] || '' };
  } catch { if (signal?.aborted) throw new Error(CANCELLED); }
  return { url: LATEST + asset, bytes: 0, sha256: '' };
}

// 解压工具：装了 7-Zip 就用它，没有就用 Windows 自带的 tar（System32 里的，别用 PATH 里 Git 带的那个，它不认 7z）
const extractors = () => [
  ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).map(d => path.join(d, '7-Zip', '7z.exe')).filter(p => fs.existsSync(p)).map(bin => ({ bin, args: (a, d) => ['x', '-y', '-bso0', '-bsp0', `-o${d}`, a] })),
  { bin: process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', args: (a, d) => ['-xf', a, '-C', d] },
];
const run1 = (bin, args, signal) => new Promise((resolve, reject) => {
  const c = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], signal });
  let err = '';
  c.stderr.on('data', d => { err = (err + d).slice(-500); });
  c.on('error', reject);
  c.on('close', code => code === 0 ? resolve() : reject(new Error(err.trim() || `退出码 ${code}`)));
});
export async function extract(archive, dir, { signal } = {}) {
  let last;
  for (const x of extractors()) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    fs.mkdirSync(dir, { recursive: true });
    try { return await run1(x.bin, x.args(archive, dir), signal); }
    catch (e) { if (signal?.aborted) throw new Error(CANCELLED); last = e; }
  }
  throw new Error(`自动解压失败（${last.message}）。安装包已保存在 ${archive}：安装 7-Zip（7-zip.org）后点「重试」，不会重新下载`);
}

// 装到 root（如 D:\）下面，返回装好的文件夹。下载和解压都在 root\ArtLoom-setup 里，完整了才挪成正式的文件夹；失败留着安装包，重试不用重下
export async function installPortable({ root, gpu, signal, onProgress = () => {}, fetchFn = fetch }) {
  const home = path.join(root, FOLDER);
  if (isComfyHome(home)) return home; // 以前装过
  if (fs.existsSync(home)) throw new Error(`${home} 已存在，但不是完整的 ComfyUI。请将其改名或删除后重试，或选择其他硬盘`);
  const asset = portableAsset(gpu);
  if (!asset) throw new Error('一键安装仅支持 NVIDIA 显卡');
  const work = path.join(root, 'ArtLoom-setup'), archive = path.join(work, asset), out = path.join(work, 'unpacked');
  try { fs.mkdirSync(work, { recursive: true }); } catch { throw new Error(`无法在 ${root} 创建文件夹，请选择其他硬盘`); }
  onProgress({ stage: 'download', bytes: 0, total: 0 });
  if (!fs.existsSync(archive)) {
    const rel = await latestRelease(asset, { fetchFn, signal });
    await fetchFile(rel.url, archive, { ...rel, signal, onProgress, fetchFn });
  }
  onProgress({ stage: 'extract' });
  await extract(archive, out, { signal });
  const made = [out, ...fs.readdirSync(out).map(n => path.join(out, n))].find(isComfyHome);
  if (!made) { fs.rmSync(archive, { force: true }); throw new Error('安装包内容不完整，已删除，请重试'); }
  // 刚解压完，杀毒软件可能还占着文件：改名多试几次
  for (let i = 0; ; i++) { try { fs.renameSync(made, home); break; } catch (e) { if (i >= 10) throw new Error(`无法移动到 ${home}（${e.code}），请关闭占用该文件夹的程序后重试`); await new Promise(r => setTimeout(r, 1000)); } }
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  return home;
}
