// 转换结果上「点掉背景」：页面预览（app/public/cut-at.js 的 floodClear）和后台（app/imgops.py 的 cut-at）去掉的像素一样；
// 存成新的一张，原来那张不动。要 Python 的没有就跳过（CI 上没有）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { ROOT, startServer } from './helpers.mjs';

const PY = process.env.RECIPE_PYTHON || 'python';
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
const pyOk = (() => { try { execFileSync(PY, ['-c', 'import numpy, PIL'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const SKIP = { skip: !pyOk && '没有 Python + Pillow + NumPy' };

const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'cut-at.js'), 'utf8') + '\nthis.floodClear = floodClear;', ctx);
const { floodClear } = ctx;

// 12×10：外面透明，中间红框围着一块绿（被围住的背景），绿里有一个深一点的绿点；右下角另有一块同样的绿，没和它连着
const W = 12, H = 10, RED = [200, 30, 30, 255], GREEN = [20, 150, 90, 255], DARK = [20, 120, 90, 255];
function sample() {
  const d = new Uint8ClampedArray(W * H * 4);
  const set = (x, y, c) => d.set(c, (y * W + x) * 4);
  for (let y = 1; y < 8; y++) for (let x = 1; x < 8; x++) set(x, y, y === 1 || y === 7 || x === 1 || x === 7 ? RED : GREEN);
  set(4, 4, DARK);
  for (let y = 8; y < 10; y++) for (let x = 9; x < 12; x++) set(x, y, GREEN);
  return d;
}
const alphas = d => Array.from({ length: W * H }, (_, i) => d[i * 4 + 3] ? 1 : 0).join('');

test('页面预览：只去掉点到的那一块，颜色差多的、没连着的留着', () => {
  const d = sample();
  assert.equal(floodClear(d, W, H, 3, 3, 20), 24, '5×5 去掉深色那一个');
  assert.equal(d[(4 * W + 4) * 4 + 3], 255, '深一点的绿点还在');
  assert.equal(d[(9 * W + 10) * 4 + 3], 255, '另一块同色的还在');
  assert.equal(floodClear(d, W, H, 3, 3, 20), 0, '已经透明的地方再点没有用');
  assert.equal(floodClear(d, W, H, 50, 3, 20), 0, '图外');
  const e = sample();
  assert.equal(floodClear(e, W, H, 3, 3, 40), 25, '色差调大，深色点也去掉');
});

test('后台 cut-at 和页面预览去掉的像素一样；收边不动别处', SKIP, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cut-at-'));
  try {
    const raw = path.join(dir, 'in.raw'), src = path.join(dir, 'in.png'), out = path.join(dir, 'out.png'), back = path.join(dir, 'out.raw');
    fs.writeFileSync(raw, sample());
    execFileSync(PY, ['-c', `import sys\nfrom PIL import Image\nImage.frombytes('RGBA', (${W}, ${H}), open(sys.argv[1], 'rb').read()).save(sys.argv[2])`, raw, src], { env });
    const cut = params => {
      const info = JSON.parse(execFileSync(PY, [path.join(ROOT, 'app', 'imgops.py'), 'cut-at', src, out, JSON.stringify(params)], { env, encoding: 'utf8' }));
      execFileSync(PY, ['-c', 'import sys\nfrom PIL import Image\nopen(sys.argv[2], "wb").write(Image.open(sys.argv[1]).tobytes())', out, back], { env });
      return { info, d: fs.readFileSync(back) };
    };
    const points = [{ x: 3, y: 3, tol: 20 }, { x: 0, y: 0, tol: 20 }, { x: 10, y: 9, tol: 20 }];
    const page = sample(), n = points.reduce((m, q) => m + floodClear(page, W, H, q.x, q.y, q.tol), 0);
    const { info, d } = cut({ points });
    assert.equal(info.removed, n);
    assert.equal(alphas(d), alphas(page));
    const edge = cut({ points: [points[0]], edge: 1 }).d;
    assert.equal(edge[(9 * W + 10) * 4 + 3], 255, '离得远的那块不受收边影响');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('存成新的一张：原来那条不动，新的带 from、op 和点的位置；点空、参数不对报错', SKIP, async t => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const id = 'convert__pixel', url = `/api/recipes/${id}/runs/r1/cut-at`;
  const file = path.join(srv.data, 'recipes', id, 'recipe.json'), read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const before = read().runs.find(x => x.id === 'r1'), bytes = fs.readFileSync(path.join(path.dirname(file), before.file));
  const { json: run, status, text } = await srv.api('POST', url, { points: [{ x: 0, y: 0, tol: 10 }] });
  assert.equal(status, 200, text);
  assert.equal(run.from, 'r1'); assert.equal(run.op, 'cut-at'); assert.equal(run.source, before.source); assert.equal(run.version, before.version);
  assert.deepEqual(run.steps.at(-1).points, [{ x: 0, y: 0, tol: 10 }]);
  assert.ok(run.steps.at(-1).image.removed > 0);
  assert.ok(fs.existsSync(path.join(path.dirname(file), run.file)));
  assert.deepEqual(read().runs.find(x => x.id === 'r1'), before);
  assert.deepEqual(fs.readFileSync(path.join(path.dirname(file), before.file)), bytes);
  // 读一遍库，新图不会又被当成手放进来的
  await srv.api('GET', '/api/library');
  assert.equal(read().runs.filter(x => x.file === run.file).length, 1);
  const bad = async (b, u = url) => { const r = await srv.api('POST', u, b); assert.ok(r.status >= 400); return r.text; };
  assert.match(await bad({ points: [] }), /还没点/);
  assert.match(await bad({ points: [{ x: 'a', y: 0, tol: 10 }] }), /不对/);
  assert.match(await bad({ points: [{ x: 0, y: 0, tol: 10 }] }, `/api/recipes/${id}/runs/${run.id}/cut-at`), /已经是透明/);
});
