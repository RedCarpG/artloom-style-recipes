// 像素画：风格卡的像素画要求、提示词；「转像素」把 AI 的「像素风」图转成严格像素画（转换配方的一步，见 convert.test.mjs）。
// 转换用可选的 img-inspect skill 的 look.py：本机找不到它或 Python（Pillow + NumPy）时，真转换那条跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import { startServer, ROOT } from './helpers.mjs';
import { normPixel, pixelPrompt, findLookPy, cellPx } from '../app/pixel.mjs';

const PY = process.env.RECIPE_PYTHON || 'python';
const LOOK = findLookPy().path;
// 测试里起着 server 时跑 Python 一律用异步的 py()：同步的 execFileSync 会把测试进程卡住，
// 卡满 5 秒（全套 npm test 并行、负载重时会）时 server 已经关掉闲置的 keep-alive 连接，fetch 的定时器却没机会把它丢掉，
// 下一个请求用上这条死连接就报 fetch failed / read ECONNRESET（查过：server 没崩，日志干净）
const py = async (...args) => (await promisify(execFile)(PY, args, { encoding: 'utf8' })).stdout;
const pyOk = (() => { try { execFileSync(PY, ['-c', 'import numpy, PIL'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('找 look.py：skill 新名 img-inspect 和旧名 image-inspection 都认，同一处里新名优先；都没有就列出找过的地方', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'look-home-'));
  try {
    const put = (base, skill) => {
      const p = path.join(home, base, 'skills', skill, 'scripts', 'look.py');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, '');
      return p;
    };
    const none = findLookPy({ env: {}, home });
    assert.equal(none.path, null);
    assert.equal(none.tried.length, 4);
    const old = put('.claude', 'image-inspection');
    assert.equal(findLookPy({ env: {}, home }).path, old);
    put('.agents', 'img-inspect'); // 先按 .claude、.agents 的顺序，同一处里新名在前
    assert.equal(findLookPy({ env: {}, home }).path, old);
    const claudeNew = put('.claude', 'img-inspect');
    assert.equal(findLookPy({ env: {}, home }).path, claudeNew);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('像素画要求：各种写法理成 { size, colors, outline }，写坏的报清楚', () => {
  assert.deepEqual(normPixel(true), { size: [64, 64], colors: 16, outline: 'dark' });
  assert.deepEqual(normPixel({ size: '32×48', colors: '12', outline: 'black' }), { size: [32, 48], colors: 12, outline: 'black' });
  assert.deepEqual(normPixel({ size: 40 }), { size: [40, 40], colors: 16, outline: 'dark' });
  assert.deepEqual(normPixel({ size: 40, cutBg: 1 }), { size: [40, 40], colors: 16, outline: 'dark', cutBg: true });
  assert.deepEqual(normPixel({ size: ['3', 9999], colors: 200, outline: '乱写' }), { size: [8, 512], colors: 64, outline: 'dark' });
  assert.equal(normPixel(null), null);
  assert.throws(() => normPixel({ size: ['a', 'b'] }), /画布/);
  assert.throws(() => normPixel({ colors: 'x' }), /颜色/);
});

test('像素画提示词：写清格子、颜色数、无抗锯齿、描边，中文控制得短', () => {
  const p = pixelPrompt({ size: [64, 32], colors: 12, outline: 'dark' });
  for (const s of ['64×32 格', '每格约 16 像素', '不超过 12 种颜色', '不要抗锯齿', '深色描边']) assert.ok(p.zh.includes(s), s);
  assert.ok(p.zh.length < 150, '放进 300 字的配方提示词里只占一小段：' + p.zh.length);
  assert.match(p.en, /pixel art, 64x32 sprite.*12 colors.*no anti-aliasing.*1px dark outline/);
  assert.match(p.negative, /anti-aliasing/);
  assert.match(pixelPrompt({ outline: 'none' }).zh, /不描边/);
  // 要去背景：提示词里要纯色、和角色拉开的背景
  assert.match(pixelPrompt({ cutBg: true }).zh, /背景是一种纯色/);
  assert.match(pixelPrompt({ cutBg: true }).en, /plain background/);
  assert.doesNotMatch(pixelPrompt({}).en, /background/);
  assert.equal(cellPx({ size: [128, 64] }), 8);
});

test('找 look.py：指定了就只认那一个，找不到返回试过的路径', () => {
  const r = findLookPy({ env: { RECIPE_LOOK_PY: 'no/such/look.py' } });
  assert.equal(r.path, null);
  assert.equal(r.tried.length, 1);
});

test('接口：风格卡设成像素画、改、改回去；读库带上提示词', async () => {
  const s = await startServer({ RECIPE_LOOK_PY: path.join('no', 'such', 'look.py') });
  try {
    const c = await s.api('POST', '/api/cards/styles', { name: '像素小人', pixel: true });
    assert.equal(c.status, 200, c.text);
    assert.deepEqual(c.json.pixel, { size: [64, 64], colors: 16, outline: 'dark' });
    const p = await s.api('PATCH', `/api/styles/${encodeURIComponent(c.json.id)}`, { pixel: { size: [32, 32], colors: 8, outline: 'black' } });
    assert.equal(p.status, 200, p.text);
    let lib = (await s.api('GET', '/api/library')).json;
    const st = lib.styles.find(x => x.id === c.json.id);
    assert.deepEqual(st.pixel, { size: [32, 32], colors: 8, outline: 'black' });
    assert.match(st._pixelPrompt.zh, /32×32 格.*8 种颜色.*黑色描边/);
    assert.ok(!('_pixelPrompt' in JSON.parse(fs.readFileSync(path.join(s.data, 'styles', c.json.id, 'style.json'), 'utf8'))), '提示词是现算的，不写进卡片');
    // 找不到转换器：页面拿到原因（转换配方的「转换」变灰；转换报错见 convert.test.mjs）
    assert.equal(lib.pixelTool.found, false);
    assert.match(lib.pixelTool.hint, /look\.py/);
    // 改回普通风格
    await s.api('PATCH', `/api/styles/${encodeURIComponent(c.json.id)}`, { pixel: null });
    lib = (await s.api('GET', '/api/library')).json;
    assert.ok(!('pixel' in lib.styles.find(x => x.id === c.json.id)));
    // 角色卡不收像素画要求
    const ch = lib.characters[0].id;
    await s.api('PATCH', `/api/characters/${encodeURIComponent(ch)}`, { pixel: true });
    lib = (await s.api('GET', '/api/library')).json;
    assert.ok(!('pixel' in lib.characters.find(x => x.id === ch)));
  } finally { await s.stop(); }
});

// 合成一张「AI 像素风」图：16×16 的 4 色小人，非整数倍（7.5 倍）双线性放大，再加点噪声 → 格子软、颜色杂
const MAKE = `
import sys, numpy as np
from PIL import Image
rng = np.random.default_rng(1)
pal = np.array([[30,30,40],[220,80,60],[250,220,180],[60,140,220]], np.uint8)
idx = np.zeros((16,16), int)
idx[2:14,3:13] = 1; idx[4:8,5:11] = 2; idx[9:12,4:12] = 3
idx[2,3:13] = 0; idx[13,3:13] = 0; idx[2:14,3] = 0; idx[2:14,12] = 0
im = Image.fromarray(pal[idx]).resize((120,120), Image.BILINEAR)
a = np.asarray(im).astype(int) + rng.integers(-6,7,(120,120,3))
Image.fromarray(np.clip(a,0,255).astype(np.uint8)).save(sys.argv[1])
`;
// 转出来的图：每 scale×scale 一块只有一个颜色、一共几种颜色、alpha 只有 0/255
const CHECK = `
import sys, json, numpy as np
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGBA'); z = int(sys.argv[2])
a = np.asarray(im).astype(int); h, w = a.shape[:2]
blk = a.reshape(h // z, z, w // z, z, 4)
uniform = bool((blk == blk[:, :1, :, :1]).all())
print(json.dumps({ 'size': [w, h], 'uniform': uniform, 'colors': len(np.unique(a.reshape(-1, 4), axis=0)),
  'alpha': sorted(set(np.unique(a[..., 3]).tolist())) }))
`;

test('转像素（转换配方的一步）：另存一张严格像素画，原图不动；按 8 像素一格、去背景也行', { skip: (!LOOK && '本机没有 look.py（可选的 img-inspect skill）') || (!pyOk && '没有 Python + Pillow + NumPy') }, async () => {
  const s = await startServer({ RECIPE_LOOK_PY: LOOK });
  try {
    const tmp = path.join(s.data, 'fake-pixel.png');
    await py('-c', MAKE, tmp);
    const c = await s.api('POST', '/api/converts', { name: '转像素', slug: 'px', template: 'pixel-auto' });
    assert.equal(c.status, 200, c.text);
    const id = c.json.id, dir = path.join(s.data, 'recipes', id);
    const src = await s.api('POST', `/api/recipes/${id}/sources`, { filename: 'ai-pixel.png', dataBase64: fs.readFileSync(tmp).toString('base64') });
    assert.equal(src.status, 200, src.text);
    const orig = path.join(dir, src.json.source.file), origBytes = fs.readFileSync(orig);
    // 4 色、自动找格子
    await s.api('POST', `/api/recipes/${id}/versions`, { basedOn: 'v1', steps: [{ type: 'pixel', colors: 4 }] });
    const res = await s.api('POST', `/api/recipes/${id}/convert`, { source: src.json.key });
    assert.equal(res.status, 200, res.text);
    const px = res.json.steps[0].pixel;
    assert.ok(Math.abs(px.size[0] - 16) <= 1 && Math.abs(px.size[1] - 16) <= 1, '还原到大约 16×16 格：' + px.size);
    assert.ok(px.colors <= 4);
    const out = JSON.parse(await py('-c', CHECK, path.join(dir, res.json.file), String(px.scale)));
    assert.ok(out.uniform, '每格一个颜色');
    assert.ok(out.colors <= 4, '颜色并到 4 种以内：' + out.colors);
    assert.deepEqual(out.size, px.size.map(n => n * px.scale));
    assert.ok(Math.max(...out.size) >= 512, '放大到能直接看的大小');
    assert.deepEqual(fs.readFileSync(orig), origBytes, '原图不动');
    // 按 8 像素一格：SDXL 系的图不找格子，直接缩 8 倍再并色（合成图 120 像素 → 15×15 格）
    await s.api('POST', `/api/recipes/${id}/versions`, { steps: [{ type: 'pixel', colors: 4, cell: 8 }] });
    const c8 = await s.api('POST', `/api/recipes/${id}/convert`, { source: src.json.key });
    assert.equal(c8.status, 200, c8.text);
    const p8 = c8.json.steps[0].pixel;
    assert.deepEqual(p8.size, [15, 15]);
    assert.equal(p8.cell, 8);
    assert.ok(p8.colors <= 4);
    assert.ok(!('bg' in p8), '没要去背景就不去');
    const out8 = JSON.parse(await py('-c', CHECK, path.join(dir, c8.json.file), String(p8.scale)));
    assert.ok(out8.uniform && out8.colors <= 4);
    await s.api('POST', `/api/recipes/${id}/versions`, { steps: [{ type: 'pixel', colors: 4, cell: 8, cutBg: true }] });
    const cut = await s.api('POST', `/api/recipes/${id}/convert`, { source: src.json.key });
    assert.equal(cut.status, 200, cut.text);
    assert.ok(cut.json.steps[0].pixel.bg?.cells > 0, '去背景的结果记进出图记录：' + JSON.stringify(cut.json.steps[0].pixel.bg));
  } finally { await s.stop(); }
});

// 深色背景的角色：深青灰背景、黑描边、稍浅的黑衣服、深蓝内搭，加噪声让颜色超过 160 种（look.py 这时会先把每个通道砍成几档，
// 出来的是档位中间的颜色：深青灰背景变中性灰）。转完的颜色都是原图里有的（旧做法 15 种里 14 种是编出来的），描边、衣服、内搭、背景各是各的颜色
const DARK = `
import sys, numpy as np
from PIL import Image
rng = np.random.default_rng(2)
a = np.zeros((40, 30, 3), int); a[:] = (51, 60, 60)
a[5:35, 8:22] = (5, 5, 5); a[6:34, 9:21] = (35, 35, 38); a[10:20, 12:18] = (21, 22, 60)
a = a + rng.integers(-14, 15, (40, 30, 3))  # 每格自己的噪声：缩回去后上千种颜色，look.py 会先把通道砍成几档
big = np.repeat(np.repeat(a, 8, 0), 8, 1)
Image.fromarray(np.clip(big, 0, 255).astype(np.uint8)).save(sys.argv[1])
`;
test('转像素（按格缩小）：颜色多时不编出原图没有的颜色，描边、衣服、内搭、背景不并成一色', { skip: (!LOOK && '本机没有 look.py') || (!pyOk && '没有 Python + Pillow + NumPy') }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-dark-'));
  try {
    const src = path.join(dir, 'dark.png'), out = path.join(dir, 'out.png');
    execFileSync(PY, ['-c', DARK, src]);
    const res = JSON.parse(execFileSync(PY, [path.join(ROOT, 'app', 'pixel.py'), LOOK, src, out, '--cell', '8', '--colors', '16'], { encoding: 'utf8' }));
    assert.deepEqual(res.native, [30, 40]);
    const px = JSON.parse(execFileSync(PY, ['-c', `
import sys, json
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB'); z = int(sys.argv[2])
at = lambda x, y: list(im.getpixel((x * z + z // 2, y * z + z // 2)))
src = set(Image.open(sys.argv[3]).convert('RGB').getdata())
print(json.dumps({ 'bg': at(1, 1), 'outline': at(8, 20), 'cloth': at(10, 30), 'top': at(14, 15), 'invented': len(set(im.getdata()) - src) }))`, out, String(res.scale), src], { encoding: 'utf8' }));
    assert.equal(px.invented, 0, '转完的颜色都是原图里有的');
    const key = c => c.join(',');
    assert.equal(new Set([px.bg, px.outline, px.cloth, px.top].map(key)).size, 4, JSON.stringify(px));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 去掉纯色背景：绿底上的小人（黑描边、白头发、浅肤色、深蓝衣服），背景变透明、小人一格不少；四边是杂乱场景时不去
const FLAT = `
import sys, numpy as np
from PIL import Image
rng = np.random.default_rng(3)
a = np.zeros((40, 30, 3), int); a[:] = (67, 117, 95)
a[5:35, 8:22] = (5, 5, 5); a[6:34, 9:21] = (25, 25, 70); a[7:13, 10:20] = (240, 240, 245); a[9:12, 12:18] = (245, 225, 220)
if sys.argv[2] == 'busy': a[:, :] = rng.integers(0, 256, (40, 30, 3)); a[5:35, 8:22] = (5, 5, 5)
big = np.repeat(np.repeat(a, 8, 0), 8, 1) + rng.integers(-3, 4, (320, 240, 3))
Image.fromarray(np.clip(big, 0, 255).astype(np.uint8)).save(sys.argv[1])
`;
test('转像素去掉纯色背景：背景透明、小人不缺；四边杂乱的不去', { skip: (!LOOK && '本机没有 look.py') || (!pyOk && '没有 Python + Pillow + NumPy') }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-cut-'));
  try {
    const run = kind => {
      const src = path.join(dir, kind + '.png'), out = path.join(dir, kind + '-out.png');
      execFileSync(PY, ['-c', FLAT, src, kind]);
      const res = JSON.parse(execFileSync(PY, [path.join(ROOT, 'app', 'pixel.py'), LOOK, src, out, '--cell', '8', '--cut-bg', '8'], { encoding: 'utf8' }));
      const alpha = JSON.parse(execFileSync(PY, ['-c', `
import sys, json, numpy as np
from PIL import Image
a = np.asarray(Image.open(sys.argv[1]).convert('RGBA'))[::int(sys.argv[2]), ::int(sys.argv[2]), 3]
print(json.dumps({ 'clear': int((a == 0).sum()), 'body': int((a[5:35, 8:22] == 255).sum()), 'corner': int(a[0, 0]) }))`, out, String(res.scale)], { encoding: 'utf8' }));
      return { res, alpha };
    };
    const flat = run('flat');
    assert.equal(flat.res.bg.cells, 40 * 30 - 30 * 14, '背景的格子都去掉了');
    assert.equal(flat.alpha.corner, 0);
    assert.equal(flat.alpha.body, 30 * 14, '小人的格子一格不少（深蓝衣服、白头发、浅肤色都在）');
    const busy = run('busy');
    assert.deepEqual(busy.res.bg, { skipped: 'busy' });
    assert.equal(busy.alpha.clear, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

