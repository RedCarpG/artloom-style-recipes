// 转换配方的本机小步骤 app/imgops.py：去背景的「收边」（背景色和描边混出来的那圈过渡像素、去溢色）、去被围住的背景。
// 直接跑脚本，不起 server；图是现场生成的小图。没有 Python + Pillow + NumPy 就跳过（CI 上没有）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT } from './helpers.mjs';
import { normSteps } from '../app/convert.mjs';

const PY = process.env.RECIPE_PYTHON || 'python';
const pyOk = (() => { try { execFileSync(PY, ['-c', 'import numpy, PIL'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const SKIP = { skip: !pyOk && '没有 Python + Pillow + NumPy' };
// 脚本 import app/imgops.py：不让 Python 往代码目录写 app/__pycache__/*.pyc
const py = async (...args) => (await promisify(execFile)(PY, args, { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })).stdout;

// 48×48 绿底（#179462），中间 20×20 的块：外面 2 像素黑描边、里面红色。
// 描边外面贴一圈过渡色：上边 = 背景 70% + 黑 30%（该去掉），下边 = 背景 35% + 黑 65%（该换成黑），
// 左边一个不是混出来的青色像素（离「背景—黑」那条线远，该留着），右边没有描边、红块直接贴着一圈「背景 60% + 红 40%」（该去掉）。
const MAKE = `
import sys, numpy as np
from PIL import Image
bg = np.array([23, 148, 98.]); blk = np.zeros(3); red = np.array([192, 48, 48.])
a = np.zeros((48, 48, 3)); a[:] = bg
a[14:34, 14:34] = blk
a[16:32, 16:34] = red                      # 右边没描边：红色一直到第 33 列
mix = lambda al, f: np.round(bg * al + f * (1 - al))
a[13, 14:34] = mix(.7, blk)                # 上边
a[34, 14:34] = mix(.35, blk)               # 下边
a[16:32, 34] = mix(.6, red)                # 右边
a[20, 13] = [40, 200, 230]                 # 左边一个青色像素：不是混出来的
Image.fromarray(a.astype(np.uint8)).save(sys.argv[1])
`;

// 接在生成图的脚本后面跑：按每组参数调 imgops 的 cut_bg（进程里直接调，Python 起一次要好几秒），量几个像素。
// argv：1 = 生成的图，2 = app 文件夹，3 = 参数组（JSON 数组）
const LOOK = `
import json
sys.path.insert(0, sys.argv[2])
import imgops
res = []
for params in json.loads(sys.argv[3]):
    img, info = imgops.cut_bg(Image.open(sys.argv[1]), params)
    a = np.array(imgops.rgba(img)).astype(int)
    px = lambda y, x: a[y, x].tolist()
    res.append({'info': info, 'look': {
      'alphas': sorted(set(a[..., 3].ravel().tolist())),
      'top': px(13, 20), 'bottom': px(34, 20), 'right': px(20, 34), 'cyan': px(20, 13),
      'outline': int(((a[..., :3].max(-1) == 0) & (a[..., 3] == 255)).sum()),
      'red': int(((a[..., :3] == [192, 48, 48]).all(-1) & (a[..., 3] == 255)).sum()),
      'corner': px(0, 0),
    }})
print(json.dumps(res))
`;

// 每组参数各回一个 { info, look }；make = 生成图的脚本，look = 量的脚本
async function run(paramsList, make = MAKE, look = LOOK) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imgops-'));
  try {
    return JSON.parse(await py('-c', make + look, path.join(dir, 'in.png'), path.join(ROOT, 'app'), JSON.stringify(paramsList)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('做法：去背景的收边 0～4 圈，0 不写进做法', () => {
  assert.deepEqual(normSteps([{ type: 'cut-bg', edge: '2' }]), [{ type: 'cut-bg', tol: 30, edge: 2 }]);
  assert.deepEqual(normSteps([{ type: 'cut-bg', tol: 40, edge: 0 }]), [{ type: 'cut-bg', tol: 40 }], '0 = 不收，和以前的做法一样');
  assert.deepEqual(normSteps([{ type: 'cut-bg', edge: '' }]), [{ type: 'cut-bg', tol: 30 }]);
  assert.deepEqual(normSteps([{ type: 'cut-bg', edge: 9 }]), [{ type: 'cut-bg', tol: 30, edge: 4 }], '夹到 4');
  assert.throws(() => normSteps([{ type: 'cut-bg', edge: 'x' }]), /0～4/);
});

test('做法：被围住的背景写面积，0 / 不写 = 不去（以前的做法不变）', () => {
  assert.deepEqual(normSteps([{ type: 'cut-bg', tol: 30, edge: 2 }]), [{ type: 'cut-bg', tol: 30, edge: 2 }], '以前的做法原样');
  assert.deepEqual(normSteps([{ type: 'cut-bg', holes: '64' }]), [{ type: 'cut-bg', tol: 30, holes: 64 }]);
  assert.deepEqual(normSteps([{ type: 'cut-bg', holes: 0 }]), [{ type: 'cut-bg', tol: 30 }]);
  assert.throws(() => normSteps([{ type: 'cut-bg', holes: 'x' }]), /面积/);
});

test('去背景不收边（默认）：过渡色那圈原样留着', SKIP, async () => {
  const [{ info, look }] = await run([{ tol: 30 }]);
  assert.equal(info.edgeCut, undefined);
  assert.equal(look.corner[3], 0, '背景去掉了');
  assert.equal(look.top[3], 255, '和背景差得多的过渡色 tol 30 去不掉');
  assert.equal(look.bottom[3], 255);
  assert.equal(look.right[3], 255);
});

test('去背景收边 2 圈：偏背景的去掉、偏里面的换成里面的颜色，描边和里面的颜色不动，只有全透明 / 全不透明', SKIP, async () => {
  const [{ look: before }, { info, look }] = await run([{ tol: 30 }, { tol: 30, edge: 2 }]);
  assert.equal(look.top[3], 0, '背景 70%：去掉');
  assert.equal(look.right[3], 0, '背景 60%（贴着红色）：去掉');
  assert.deepEqual(look.bottom, [0, 0, 0, 255], '背景 35%：换成里面的黑');
  assert.deepEqual(look.cyan, [40, 200, 230, 255], '不是背景混出来的颜色：不动');
  assert.deepEqual(look.alphas, [0, 255], '不出半透明');
  assert.equal(look.red, before.red, '里面的红色一个不少');
  assert.equal(look.outline, before.outline + 20, '描边一个不少，下边那排换成了黑');
  assert.equal(info.edgeCut, 20 + 16);
  assert.equal(info.edgeFixed, 20);
});

test('收边 1 圈只看贴着透明的那一圈', SKIP, async () => {
  // 两圈过渡：外圈背景 80%，内圈背景 40%；收 1 圈只去外圈，内圈留着
  const make = MAKE.replace("a[20, 13] = [40, 200, 230]", "a[12, 14:34] = mix(.8, blk); a[13, 14:34] = mix(.4, blk)");
  const [{ look: one }, { look: two }] = await run([{ tol: 30, edge: 1 }, { tol: 30, edge: 2 }], make);
  assert.equal(one.top[3], 255, '第二圈不归收 1 圈管');
  assert.deepEqual(two.top, [0, 0, 0, 255], '收 2 圈：内圈背景 40% 换成黑');
});

test('收边：场景图（四边大多不像背景色）照样不去背景', SKIP, async () => {
  const noise = 'import sys,numpy as np;from PIL import Image;Image.fromarray(np.random.default_rng(2).integers(0,255,(40,50,3)).astype(np.uint8)).save(sys.argv[1])';
  const [{ info, look }] = await run([{ tol: 30, edge: 2 }], noise);
  assert.equal(info.skipped, 'busy');
  assert.deepEqual(look.alphas, [255]);
});

// 64×64 绿底：左边一块灰白「头发」，左边、上边有两像素黑描边，描边外面贴一圈背景、灰白、黑三色混出来的灰绿 / 暗青
// （里面挨着的是黑描边，这种颜色不在「背景—黑」那条线上，光靠收边去不掉），
// 头发里面一个 2×2 的背景色小点（眼睛高光这类，离边远），右边一块蓝色（贴着透明，不该动），
// 下面一个黑框围住一块 12×14 的背景（两腿中间那种），框里贴着黑框的一行是背景 60% + 黑 40%。
const MIX3 = `
import sys, numpy as np
from PIL import Image
bg = np.array([23, 148, 98.]); gray = np.array([200, 200, 200.]); blk = np.zeros(3); blue = np.array([0, 100, 255.])
a = np.zeros((64, 64, 3)); a[:] = bg
a[8:36, 8:22] = gray
a[8:36, 9:11] = blk; a[8:10, 9:22] = blk                     # 黑描边
a[8:36, 8] = np.round(bg * .3 + gray * .45 + blk * .25)     # 三色混：灰绿
a[7, 8:22] = np.round(bg * .25 + gray * .35 + blk * .4)      # 上边：暗青
a[20:22, 14:16] = bg                                         # 头发里面的背景色小点
a[8:36, 34:46] = blue
a[38:60, 26:52] = blk                         # 黑框要够厚：收边从框里找「里面的颜色」
a[43:55, 31:47] = bg                                         # 被黑框围住的背景
a[43, 31:47] = np.round(bg * .6 + blk * .4)
Image.fromarray(a.astype(np.uint8)).save(sys.argv[1])
`;
const LOOK3 = `
import json
sys.path.insert(0, sys.argv[2])
import imgops
res = []
for params in json.loads(sys.argv[3]):
    img, info = imgops.cut_bg(Image.open(sys.argv[1]), params)
    a = np.array(imgops.rgba(img)).astype(int)
    op = a[..., 3] == 255
    greenish = lambda sl: int((op[sl] & (a[sl][..., 1] - np.maximum(a[sl][..., 0], a[sl][..., 2]) > 8)).sum())
    res.append({'info': info, 'look': {
      'alphas': sorted(set(a[..., 3].ravel().tolist())),
      'hairEdge': greenish(np.s_[7:36, 8]) + greenish(np.s_[7, 9:22]),   # 头发外面一列 + 上边一行：偏绿的还剩几个
      'dot': a[20:22, 14:16].reshape(-1, 4).tolist(),
      'blue': int(((a[8:36, 34:46, :3] == [0, 100, 255]).all(-1) & op[8:36, 34:46]).sum()),
      'hole': int(op[44:55, 31:47].sum()), 'holeEdge': int(op[43, 31:47].sum()),
      'black': int(((a[..., :3] == 0).all(-1) & op).sum()),
      'gray': int(((a[..., :3] == 200).all(-1) & op).sum()),
    }})
print(json.dumps(res))
`;

test('收边去溢色：背景、灰白、黑三色混出来的灰绿 / 暗青去掉，灰白、黑、蓝和里面的背景色小点不动', SKIP, async () => {
  const [{ look: before }, { info, look }] = await run([{ tol: 30 }, { tol: 30, edge: 2 }], MIX3, LOOK3);
  assert.equal(before.hairEdge, 29 + 13, '不收边：灰绿那列、暗青那行都在');
  assert.equal(look.hairEdge, 0, '收边 2 圈：头发边上不剩偏绿的');
  assert.ok(info.despill > 0);
  assert.deepEqual(look.alphas, [0, 255], '不出半透明');
  assert.equal(look.blue, before.blue, '蓝色一个不少、颜色不变');
  assert.equal(look.gray, before.gray, '灰白一个不少');
  assert.equal(look.black, before.black, '黑框一个不少');
  assert.deepEqual(look.dot, Array(4).fill([23, 148, 98, 255]), '离边远的背景色小点不动');
  assert.equal(look.hole, 11 * 16, '没开「被围住的」：围住的背景留着');
});

test('去被围住的背景：够大的一块去掉，加收边连贴着的过渡色也去掉；小点和不够大的留着', SKIP, async () => {
  const [{ info, look }, { look: edged }, { look: big }] = await run([{ tol: 30, holes: 64 }, { tol: 30, holes: 64, edge: 2 }, { tol: 30, holes: 200 }], MIX3, LOOK3);
  assert.equal(info.holes, 11 * 16, '围住的背景 11 × 16 去掉了');
  assert.equal(look.hole, 0);
  assert.equal(look.holeEdge, 16, '不收边：贴着黑框的过渡行留着');
  assert.equal(edged.holeEdge, 0, '收边：过渡行也去掉了');
  assert.deepEqual(look.dot.map(p => p[3]), [255, 255, 255, 255], '2×2 的小点不够 64：留着');
  assert.equal(edged.black, look.black, '黑框一个不少');
  assert.equal(big.hole, 11 * 16, '面积要 200：这块不够，留着');
});
