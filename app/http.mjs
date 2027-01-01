// 发响应、发文件和缩略图、读请求体、删图进回收文件夹、撤销记录（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { gridThumb, gridThumbFresh } from './thumbs.mjs';
import { DATA, IMAGE_EXT, MIME, inside } from './paths.mjs';
import { resolveData } from './cards.mjs';

export function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

// 图片的宽高：只读文件头（png、jpg、webp、gif），按修改时间缓存；读不出来返回 null
const dimsCache = new Map();
export function imageDims(p, st) {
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
export function sendFile(res, p, req, { type, dimsOf } = {}) {
  let st;
  try { st = p && fs.statSync(p); } catch { st = null; }
  if (!st || !st.isFile()) return send(res, 404, { error: '找不到文件' });
  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  const headers = { 'Content-Type': type || MIME[path.extname(p).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes', ETag: etag, 'Last-Modified': st.mtime.toUTCString() };
  const dimsPath = dimsOf || (IMAGE_EXT.has(path.extname(p).toLowerCase()) ? p : null);
  if (req?.method === 'HEAD' && dimsPath) {
    try { const d = imageDims(dimsPath, fs.statSync(dimsPath)); if (d) headers['X-Image-Size'] = `${d[0]}x${d[1]}`; } catch { /* 不带 */ }
  }
  if (req && String(req.headers['if-none-match'] || '').split(/\s*,\s*/).includes(etag)) { res.writeHead(304, headers); return res.end(); }
  // 视频拖进度条、边下边播：浏览器用 Range 只要一段。只认一段的写法；If-Range 对不上（文件换了）就发整个
  const m = req?.method === 'GET' && st.size && /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (m && (m[1] || m[2]) && (!req.headers['if-range'] || req.headers['if-range'] === etag)) {
    const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    return void fs.createReadStream(p, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req?.method === 'HEAD' || !st.size) return res.end();
  // 只发 Content-Length 说的那么多：文件在发的时候被追加（出图命令还在写、测试改了几个字节），多出来的字节会
  // 留在 keep-alive 连接上，下一个请求读到它就报「Response does not match the HTTP/1.1 protocol」
  fs.createReadStream(p, { start: 0, end: st.size - 1 }).on('error', () => res.destroy()).pipe(res);
}
// 页面格子里的小图：/thumb/<data 里的相对路径>，做不出来就发原图
const GRID_THUMBS = path.join(DATA, '.cache', 'thumbs');
export const sendThumb = (res, req, rel) => sendThumbOf(res, req, resolveData(rel));
export async function sendThumbOf(res, req, src) {
  if (!src || !IMAGE_EXT.has(path.extname(src).toLowerCase()) || !fs.existsSync(src)) return send(res, 404, { error: '找不到文件' });
  const t = await gridThumb(src, GRID_THUMBS);
  return t ? sendFile(res, t, req, { type: sniffType(t), dimsOf: src }) : sendFile(res, src, req);
}
// 启动后在后台把 data 里所有图的小图先做好（排在页面要的图后面），第一次打开收藏、出图记录就不用等。
// 全程异步：找图、看做没做过都不占着服务器，刚打开 ArtLoom 就点进配方页，页面要的接口和小图不用排在它后面
export async function warmThumbs() {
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

export async function body(req, limit = 60 * 1024 * 1024) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw new Error('文件太大'); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

// 删图：挪进 <dir>/<sub>/_deleted，重名就加后缀（不盖掉以前删的）；返回 { from, to }，没有文件返回 null
export function moveToBin(dir, rel, sub) {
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
// 删除的「撤销」：只记在内存里最近 30 次（ArtLoom 重启就没了，图片还在 _deleted 里）
export const undoLog = new Map();
export function rememberUndo(u) {
  const token = crypto.randomBytes(8).toString('hex');
  undoLog.set(token, u);
  while (undoLog.size > 30) undoLog.delete(undoLog.keys().next().value);
  return token;
}

