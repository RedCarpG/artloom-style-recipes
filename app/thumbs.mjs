// 给「问 AI」用的缩略图：长边 1024 的 png，存在 data/.chat/thumbs/<原图路径的哈希>.png
// 原图改过（修改时间更新）就重新做。只在 Windows 上能做（thumb.ps1 用 Windows 自带的 WIC），做不出来返回 null
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const PS1 = path.join(path.dirname(fileURLToPath(import.meta.url)), 'thumb.ps1');

export function thumbPath(src, thumbsDir) {
  const key = crypto.createHash('sha1').update(path.resolve(src).toLowerCase()).digest('hex').slice(0, 16);
  return path.join(thumbsDir, `${key}.png`);
}

export async function makeThumb(src, thumbsDir) {
  let st; try { st = fs.statSync(src); } catch { return null; }
  const thumb = thumbPath(src, thumbsDir);
  try { if (fs.statSync(thumb).mtimeMs >= st.mtimeMs) return thumb; } catch { /* 还没做过 */ }
  if (process.platform !== 'win32') return null;
  return new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1, src, thumb],
    { windowsHide: true, timeout: 30000 }, err => resolve(err ? null : thumb)));
}

// ---- 页面格子里的小图：短边 480，没透明的存 jpg（3 MB 的出图大概变成 100 KB） ----
// 存在 <dir>/<原图路径的哈希>-s480（不带扩展名，发给浏览器时看文件头认格式）。原图改过就重做
export const GRID_SHORT = 480;
export const gridThumbPath = (src, dir) => thumbPath(src, dir).replace(/\.png$/, `-s${GRID_SHORT}`);
// 做小图的是常驻的 PowerShell（thumb.ps1 -Serve）：在这台机器上开一次 PowerShell 要好几秒，不能一张开一次。
// 最多 2 个，一个一次做一张；页面正等着要的（front）先做，后台预先做的（back）排在后面。闲了 1 分钟就关掉，不占内存
const queues = { front: [], back: [] }; // 每项 { src, dst, done: [resolve…], lane }
const gridPending = new Map(); // dst → 排着或正在做的那一项
const workers = [];
let seq = 0;
function fresh(src, dst) {
  try { return fs.statSync(dst).mtimeMs >= fs.statSync(src).mtimeMs; } catch { return false; }
}
// 后台预做小图用：异步看一眼是不是已经做好了，不占着服务器（这台机器上一次 stat 要一两毫秒，几百张图同步看一遍要好几秒，
// 那几秒里页面要的接口、小图全得等）
export async function gridThumbFresh(src, dir) {
  try { const [a, b] = await Promise.all([fs.promises.stat(gridThumbPath(src, dir)), fs.promises.stat(src)]); return a.mtimeMs >= b.mtimeMs; } catch { return false; }
}
// 返回缩略图路径；做不出来（不是 Windows、图坏了）返回 null。front：页面正等着要的
export function gridThumb(src, dir, { front = true } = {}) {
  const dst = gridThumbPath(src, dir);
  if (fresh(src, dst)) return Promise.resolve(dst);
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise(resolve => {
    let item = gridPending.get(dst);
    if (item) {
      item.done.push(resolve);
      if (front && item.lane === 'back') { // 后台排着的，页面现在要了：换到前面那条队
        const i = queues.back.indexOf(item);
        if (i >= 0) { queues.back.splice(i, 1); queues.front.push(item); }
        item.lane = 'front';
      }
    } else {
      item = { src, dst, done: [resolve], lane: front ? 'front' : 'back' };
      gridPending.set(dst, item);
      queues[item.lane].push(item);
    }
    pumpGrid();
  });
}
function finish(item, ok) {
  gridPending.delete(item.dst);
  const res = ok && fs.existsSync(item.dst) ? item.dst : null;
  item.done.forEach(f => f(res));
}
function startWorker() {
  const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1, '-Serve'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const w = { p, item: null, id: '', idle: null, buf: '' };
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', chunk => {
    w.buf += chunk;
    let k;
    while ((k = w.buf.indexOf('\n')) >= 0) {
      const [st, id] = w.buf.slice(0, k).trim().split('\t');
      w.buf = w.buf.slice(k + 1);
      if (w.item && id === w.id) { const it = w.item; w.item = null; finish(it, st === 'ok'); pumpGrid(); }
    }
  });
  const gone = () => {
    const i = workers.indexOf(w);
    if (i >= 0) workers.splice(i, 1);
    clearTimeout(w.idle);
    if (w.item) { const it = w.item; w.item = null; finish(it, false); }
    pumpGrid();
  };
  p.on('exit', gone); p.on('error', gone);
  p.stdin.on('error', () => {});
  workers.push(w);
  return w;
}
function pumpGrid() {
  for (;;) {
    const lane = queues.front.length ? 'front' : queues.back.length ? 'back' : null;
    if (!lane) break;
    let w = workers.find(x => !x.item);
    if (!w && workers.length < 2) w = startWorker();
    if (!w) break;
    const item = queues[lane].shift();
    clearTimeout(w.idle);
    try { fs.mkdirSync(path.dirname(item.dst), { recursive: true }); } catch { /* 交给 PowerShell 报错 */ }
    w.item = item; w.id = String(++seq);
    const b64 = s => Buffer.from(s, 'utf8').toString('base64');
    w.p.stdin.write(`${w.id}\t${b64(item.src)}\t${b64(item.dst)}\t${GRID_SHORT}\n`);
  }
  for (const w of workers) if (!w.item) { clearTimeout(w.idle); w.idle = setTimeout(() => { if (!w.item) w.p.stdin.end(); }, 60000); }
}

// 一批图，最多同时做 4 张；返回和输入一一对应的缩略图路径（做不出来的是 null）
export async function makeThumbs(srcs, thumbsDir) {
  const out = new Array(srcs.length).fill(null);
  let next = 0;
  const worker = async () => { while (next < srcs.length) { const i = next++; out[i] = await makeThumb(srcs[i], thumbsDir); } };
  await Promise.all(Array.from({ length: Math.min(4, srcs.length) }, worker));
  return out;
}
