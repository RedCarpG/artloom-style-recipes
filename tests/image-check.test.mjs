// 刚出好的图能不能用（app/image-check.mjs）：损坏、全黑、全白、全透明的拦下，拿不准的放过
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT, FIXTURE } from './helpers.mjs';
import { imageProblem } from '../app/image-check.mjs';

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'image-check-')); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const put = (n, b) => { const f = path.join(tmp, n); fs.writeFileSync(f, b); return f; };
// px(x, y) → 每个通道的值；filter：每行用哪种过滤
function png(w, h, px, { ch = 3, filter = 0 } = {}) {
  const chunk = (k, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(k, 4, 'latin1'); d.copy(b, 8); return b; }; // CRC 不查，留 0
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = { 1: 0, 3: 2, 4: 6 }[ch];
  const rows = []; let prev = Buffer.alloc(w * ch);
  for (let y = 0; y < h; y++) {
    const cur = Buffer.alloc(w * ch), out = Buffer.alloc(w * ch + 1); out[0] = filter;
    for (let x = 0; x < w; x++) px(x, y).forEach((v, c) => { cur[x * ch + c] = v; });
    for (let i = 0; i < cur.length; i++) {
      const a = i >= ch ? cur[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0, q = a + b - c;
      const d = [[Math.abs(q - a), a], [Math.abs(q - b), b], [Math.abs(q - c), c]], pa = d.reduce((m, e) => e[0] < m[0] ? e : m)[1];
      out[i + 1] = cur[i] - [0, a, b, (a + b) >> 1, pa][filter];
    }
    rows.push(out); prev = cur;
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test('全黑、全白、全透明拦下；只要有一点内容就放过；五种过滤都还原得对', () => {
  for (let filter = 0; filter < 5; filter++) {
    assert.equal(imageProblem(put('k.png', png(80, 80, () => [1, 0, 2], { filter }))), '整张全黑', 'filter ' + filter);
    assert.equal(imageProblem(put('w.png', png(80, 80, () => [255, 254, 255], { filter }))), '整张全白', 'filter ' + filter);
    assert.equal(imageProblem(put('dot.png', png(80, 80, (x, y) => x === 79 && y === 79 ? [90, 0, 0] : [0, 0, 0], { filter }))), '', '最后一个点有颜色');
  }
  assert.equal(imageProblem(put('t.png', png(80, 80, x => [x, 90, 200, 0], { ch: 4 }))), '整张透明');
  assert.equal(imageProblem(put('gray.png', png(80, 80, () => [120, 120, 120]))), '', '纯灰底说不准，放过');
  assert.equal(imageProblem(put('tiny.png', png(16, 16, () => [0, 0, 0]))), '', '太小的不查颜色');
});

test('文件损坏、不完整拦下；别的格式不查', () => {
  const good = png(80, 80, (x, y) => [x, y, 9]);
  assert.equal(imageProblem(put('good.png', good)), '');
  assert.equal(imageProblem(put('cut.png', good.subarray(0, good.length - 30))), '文件不完整');
  assert.equal(imageProblem(put('empty.png', Buffer.alloc(0))), '文件是空的');
  const bad = Buffer.from(good); bad.fill(7, 45, 70);
  assert.equal(imageProblem(put('bad.png', bad)), '文件损坏');
  assert.equal(imageProblem(put('cut.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1]))), '文件不完整');
  assert.equal(imageProblem(put('x.gif', Buffer.from('GIF89a'))), '');
  assert.equal(imageProblem(path.join(tmp, 'gone.png')), '文件读不出来');
});

test('出图命令：全黑的不存进作品，报错并留失败记录', () => {
  const data = path.join(tmp, 'data'), settings = put('settings.json', JSON.stringify({ models: ['jimeng'] }));
  fs.cpSync(FIXTURE, data, { recursive: true });
  const env = { ...process.env, RECIPE_DATA: data, RECIPE_QUICK: path.join(tmp, 'quick'), RECIPE_SETTINGS: settings, RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'), FAKE_JIMENG_STATE: path.join(tmp, 'jm.jsonl'), FAKE_JIMENG_IMAGE: put('black.png', png(80, 80, () => [0, 0, 0])) };
  const draw = (...args) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args, '--json'], { encoding: 'utf8', env, cwd: ROOT }); return { status: r.status, out: JSON.parse(r.stdout.trim().split('\n').pop()) }; };
  const r = draw('--resume', draw('一只猫', '--model', 'jimeng', '--ratio', '1:1', '--from', 'game').out.resume, '--max-credits', '6');
  assert.equal(r.status, 1);
  assert.match(r.out.error, /没有存进作品.*全黑/);
  const left = fs.readdirSync(path.join(data, 'drafts'), { recursive: true }).filter(f => !f.startsWith('_running') && /\.(png|json)$/.test(f));
  assert.deepEqual(left, [], '图和占位的 .json 都没留（_running 是给页面看进度的）');
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'drafts', 'log.jsonl'), 'utf8').trim().split('\n').pop()).status, 'failed');
});
