// 刚出好的图能不能用：文件坏了、整张全黑 / 全白 / 全透明的不存进作品，只留失败记录（出图命令调）。
// 只抓这种一定没用的；画错了但看得出内容的不在这里判断，由人或调用方标「弃用」（app/drafts.mjs 的 setDiscarded）。
// 拿不准的一律当成好图：花了钱的图宁可多留一张
import fs from 'node:fs';
import zlib from 'node:zlib';
import { imageSize } from './convert.mjs';

const MIN_SIDE = 64; // 比这小的不查是不是空白（图标、占位图本来就可能是一个颜色）
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 有毛病返回原因，没有返回 ''
export function imageProblem(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return '文件读不出来'; }
  if (!buf.length) return '文件是空的';
  if (buf.subarray(0, 8).equals(PNG_SIG)) return pngProblem(buf);
  if (buf[0] === 0xff && buf[1] === 0xd8) return buf.lastIndexOf(Buffer.from([0xff, 0xd9])) < 0 ? '文件不完整' : imageSize(file) ? '' : '文件损坏';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return buf.length < 12 || buf.readUInt32LE(4) + 8 > buf.length + 1 ? '文件不完整' : '';
  return ''; // 别的格式不查
}

function pngProblem(buf) {
  let w = 0, h = 0, depth = 0, type = 0, lace = 0, end = false;
  const data = [];
  for (let p = 8; p + 12 <= buf.length;) {
    const n = buf.readUInt32BE(p), k = buf.toString('latin1', p + 4, p + 8), a = p + 8;
    if (a + n + 4 > buf.length) return '文件不完整';
    if (k === 'IHDR') { if (n < 13) return '文件损坏'; w = buf.readUInt32BE(a); h = buf.readUInt32BE(a + 4); depth = buf[a + 8]; type = buf[a + 9]; lace = buf[a + 12]; }
    else if (k === 'IDAT') data.push(buf.subarray(a, a + n));
    else if (k === 'IEND') { end = true; break; }
    p = a + n + 4;
  }
  if (!w || !h || !data.length) return '文件损坏';
  if (!end) return '文件不完整';
  if (w < MIN_SIDE || h < MIN_SIDE) return '';
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(data)); } catch { return '文件损坏'; }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (depth !== 8 || lace || !ch) return ''; // 少见的存法（索引色、16 位、隔行）：能解开就算好的
  const row = w * ch;
  if (raw.length < (row + 1) * h) return '文件不完整';
  // 逐行还原，看颜色是不是全在一头；一有别的颜色就停，正常的图几行就看完
  const alpha = ch === 2 || ch === 4, color = alpha ? ch - 1 : ch;
  let black = true, white = true, clear = alpha, prev = new Uint8Array(row), cur = new Uint8Array(row);
  for (let y = 0; y < h; y++) {
    const o = y * (row + 1), f = raw[o];
    for (let i = 0; i < row; i++) {
      const a = i >= ch ? cur[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0;
      let add = 0;
      if (f === 1) add = a; else if (f === 2) add = b; else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      const v = cur[i] = raw[o + 1 + i] + add;
      const x = v & 255;
      if (i % ch < color) { if (x > 3) black = false; if (x < 252) white = false; } else if (x > 3) clear = false;
    }
    if (!black && !white && !clear) return '';
    [prev, cur] = [cur, prev];
  }
  return clear ? '整张透明' : black ? '整张全黑' : '整张全白';
}
