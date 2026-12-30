// 转像素的大图和报错（app/convert.mjs 的 runPython / stepError，app/pixel.py）：
// 超时、Python 报错要说人话（不是「Command failed: python …」）；颜色很多的大图（普通插画，不是像素画）不能卡到超时。
// 报错那几条用 node 脚本假装 Python，哪都能跑；真转大图要可选的 look.py 和 Python（Pillow + NumPy），没有时跳过。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT } from './helpers.mjs';
import { runPython, stepError, pixelStep } from '../app/convert.mjs';
import { findLookPy } from '../app/pixel.mjs';

const PY = process.env.RECIPE_PYTHON || 'python';
const LOOK = findLookPy().path;
const pyOk = (() => { try { execFileSync(PY, ['-c', 'import numpy, PIL'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-big-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const PNG = path.join(ROOT, 'tests', 'fixtures', 'data', 'recipes', 'convert__pixel', 'inputs', '3bd00db7.png'); // 1×1
const script = (name, body) => { const p = path.join(tmp, name); fs.writeFileSync(p, body); return p; };

test('超时：被杀的认出来，报「转像素超时了」、图多大、怎么办；不带命令行', async () => {
  const slow = script('slow.mjs', 'setTimeout(() => {}, 20000);');
  const e = await runPython(slow, [], { python: process.execPath, timeout: 2000 }).then(() => null, x => x);
  assert.ok(e, '应该超时');
  assert.equal(e.timeout, 2000);
  const m = stepError('转像素', e, PNG, '做法改成「按原图 N 像素一格」').message;
  assert.equal(m, '转像素超时了（2 秒）：图太大（1×1），转换未完成。做法改成「按原图 N 像素一格」');
  assert.doesNotMatch(m, /Command failed|slow\.mjs/);
  assert.match(stepError('转像素', { timeout: 120000 }, null).message, /^转像素超时了（2 分钟），转换未完成$/);
});

test('别的失败：报 Python 的 stderr 最后几行，不是命令行；没说原因的写退出码；找不到 Python 说清楚', async () => {
  const bad = script('bad.mjs', "for (const l of ['Traceback (most recent call last):', '  File \"x.py\", line 1', 'one', 'two', 'ValueError: 图读不了']) console.error(l); process.exit(1);");
  const e = await runPython(bad, ['a', 'b'], { python: process.execPath }).then(() => null, x => x);
  assert.equal(e.message, 'one / two / ValueError: 图读不了');
  assert.equal(stepError('去背景', e, PNG).message, '去背景失败：one / two / ValueError: 图读不了');
  const quiet = script('quiet.mjs', 'process.exit(3);');
  assert.match((await runPython(quiet, [], { python: process.execPath }).catch(x => x)).message, /退出码 3/);
  const none = await runPython(quiet, [], { python: path.join(tmp, 'no-such-python') }).catch(x => x);
  assert.equal(none.enoent, true);
  assert.match(stepError('转像素', none, PNG).message, /^找不到 Python（转像素要用 Python \+ Pillow \+ NumPy/);
});

test('大图（真转，要 look.py + Python）：颜色上百万的插画、超过 2048×2048 的像素画都在一分钟内转完，格子照常认', { skip: !(LOOK && pyOk) && '没有 look.py 或 Python（Pillow + NumPy）' }, async () => {
  const gen = script('gen.py', `import sys, numpy as np
from PIL import Image
r = np.random.default_rng(1)
# 1000×1000 的杂色图：一百万种颜色左右，没有格子
Image.fromarray(r.integers(0, 256, (1000, 1000, 3), dtype=np.uint8)).save(sys.argv[1])
# 2400×2000 的像素画（8 像素一格，6 种颜色）：超过 2048×2048，先缩一半再找格子
c = r.integers(0, 6, (250, 300)) * 40
c = np.kron(c, np.ones((8, 8))).astype(np.uint8)
Image.fromarray(np.stack([c, c // 2, 255 - c], -1)).save(sys.argv[2])
`);
  const noise = path.join(tmp, 'noise.png'), px = path.join(tmp, 'px.png');
  await promisify(execFile)(PY, ['-I', gen, noise, px]);
  const opts = { lookPy: { path: LOOK }, python: PY };
  let t = Date.now();
  const a = await pixelStep(noise, path.join(tmp, 'noise-out.png'), { type: 'pixel', colors: 16 }, opts);
  assert.ok(Date.now() - t < 60000, `杂色图转了 ${Date.now() - t} 毫秒`);
  assert.equal(a.nogrid, true);
  assert.ok(a.colors <= 16, `并成了 ${a.colors} 色`);
  t = Date.now();
  const raw = JSON.parse((await promisify(execFile)(PY, [path.join(ROOT, 'app', 'pixel.py'), LOOK, px, path.join(tmp, 'px-out.png'), '--colors', '16'], { encoding: 'utf8' })).stdout.trim().split(/\r?\n/).pop());
  assert.ok(Date.now() - t < 60000);
  assert.equal(raw.shrink, 2, '先缩小一半');
  assert.equal(raw.cell, 8, '格子按原图报：8 像素一格');
  assert.deepEqual(raw.native, [300, 250]);
});
