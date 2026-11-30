// 演示网站用的占位图：纯色块 + 一两行英文大写字（5×7 点阵字体），不用任何真图。
// 只用 Node 自带的 zlib，不装包。tools/build-site.mjs 调用；也能单独跑：node tools/placeholder-png.mjs out.png 640 480 "HELLO"
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

// 5×7 点阵：每个字 7 行，每行 5 位（1 是点）
const FONT = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 10001 11001 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 10101 01010', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00010 00100 01000 11111', 3: '11111 00010 00100 00010 00001 10001 01110',
  4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '00110 01000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00010 01100',
  '-': '00000 00000 00000 11111 00000 00000 00000', '.': '00000 00000 00000 00000 00000 01100 01100',
  ':': '00000 01100 01100 00000 01100 01100 00000', '/': '00001 00010 00010 00100 01000 01000 10000',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
};

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// 名字 → 稳定的柔和颜色（同一张图每次构建颜色一样）
export function colorFor(seed) {
  let h = 0; for (const ch of String(seed)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  const hue = h % 360, s = 0.35, l = 0.62;
  const k = n => (n + hue / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return [f(0), f(8), f(4)];
}

// 占位图都带这一句（PNG 的 tEXt 块）：公开扫描（tests/public-clean.test.mjs）靠它认出是生成的占位图、不是真图
export const PLACEHOLDER_MARK = 'ArtLoom demo placeholder';
export const isPlaceholderPng = buf => buf.includes(Buffer.from('tEXtComment\0' + PLACEHOLDER_MARK, 'latin1'));

// 只留字体里有的字：小写转大写，下划线当空格，别的字换成空格
export const toLabel = s => String(s).toUpperCase().replace(/_/g, ' ').replace(/./g, c => (c in FONT ? c : ' ')).replace(/\s+/g, ' ').trim();

// 画一张 w×h 的 RGB 占位图：底色 bg，斜条纹浅一点，中间几行白字（lines 里第一行大、后面小）
export function placeholderPng(w, h, lines = [], bg = colorFor(lines.join('|'))) {
  const px = Buffer.alloc(w * h * 3);
  const light = bg.map(v => Math.min(255, v + 14));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = ((x + y) >> 5) & 1 ? light : bg, i = (y * w + x) * 3;
    px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
  }
  const rows = lines.map(toLabel).filter(Boolean);
  const scales = rows.map((t, i) => Math.max(1, Math.min(i ? 3 : 6, Math.floor((w * 0.86) / (t.length * 6)))));
  const heights = scales.map(s => s * 7), gap = 14;
  let y0 = Math.round((h - (heights.reduce((a, b) => a + b, 0) + gap * (rows.length - 1))) / 2);
  rows.forEach((text, r) => {
    const s = scales[r], x0 = Math.round((w - (text.length * 6 - 1) * s) / 2);
    [...text].forEach((ch, ci) => FONT[ch].split(' ').forEach((bits, gy) => [...bits].forEach((b, gx) => {
      if (b !== '1') return;
      for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) {
        const x = x0 + (ci * 6 + gx) * s + dx, y = y0 + gy * s + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i = (y * w + x) * 3; px[i] = px[i + 1] = px[i + 2] = 255;
      }
    })));
    y0 += heights[r] + gap;
  });
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) px.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; // 8 位 RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('tEXt', Buffer.from('Comment\0' + PLACEHOLDER_MARK, 'latin1')), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [out, w = '640', h = '480', ...lines] = process.argv.slice(2);
  if (!out) { console.error('用法：node tools/placeholder-png.mjs out.png 宽 高 "第一行" "第二行"'); process.exit(1); }
  fs.writeFileSync(out, placeholderPng(Number(w), Number(h), lines.length ? lines : ['PLACEHOLDER']));
}
