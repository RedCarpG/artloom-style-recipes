// ArtLoom 前端 · 3D 对比「上色」的算法：一个模型的每个点，离另一个模型的表面多远。
// 两版的点数、顺序不一定一样，所以按最近的表面算，不按序号相减。只做计算，不碰页面和 three.js。
// 同一个文件两处用：compare3d-marks.js 用 new Worker 在后台线程里跑它（几十万个点要算一会儿，放在页面里会卡住转动）；index.html 也列着它，在页面里只放函数。
'use strict';

const SHIFT_CELLS = 2; // 一格是上限的几分之一
const SHIFT_BIG = 4000; // 一个三角形占的格子比这多就不进格子，每个点都和它比一次（低模的大三角形）

// 点到三角形最近的距离的平方（Ericson, Real-Time Collision Detection 5.1.5）。t 里每九个数一个三角形，o 是它的开头
function triDist2(px, py, pz, t, o) {
  const ax = t[o], ay = t[o + 1], az = t[o + 2];
  const abx = t[o + 3] - ax, aby = t[o + 4] - ay, abz = t[o + 5] - az;
  const acx = t[o + 6] - ax, acy = t[o + 7] - ay, acz = t[o + 8] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const far = (v, w) => (apx - abx * v - acx * w) ** 2 + (apy - aby * v - acy * w) ** 2 + (apz - abz * v - acz * w) ** 2;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return far(0, 0);
  const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return far(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0 && d1 > d3) return far(d1 / (d1 - d3), 0);
  const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return far(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0 && d2 > d6) return far(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0 && d4 - d3 + (d5 - d6) > 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return far(1 - w, w); }
  const sum = va + vb + vc;
  return sum ? far(vb / sum, vc / sum) : far(0, 0); // 压扁的三角形（两个角重合）除下来会是 0/0：上面几处都先看了分母
}

// 把三角形分到格子里。超过 limit 的都算 limit：不用找到底，快得多
function shiftSurface(t, limit) {
  const cell = limit / SHIFT_CELLS, count = t.length / 9, low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < t.length; i++) { const k = i % 3; if (t[i] < low[k]) low[k] = t[i]; if (t[i] > high[k]) high[k] = t[i]; }
  const size = [0, 1, 2].map(k => Math.max(1, Math.floor((high[k] - low[k]) / cell) + 1)), [nx, ny] = size;
  const at = (v, k) => Math.floor((v - low[k]) / cell), grid = new Map(), big = [];
  for (let i = 0; i < count; i++) {
    const o = i * 9;
    const from = [0, 1, 2].map(k => at(Math.min(t[o + k], t[o + 3 + k], t[o + 6 + k]), k)), to = [0, 1, 2].map(k => at(Math.max(t[o + k], t[o + 3 + k], t[o + 6 + k]), k));
    if ((to[0] - from[0] + 1) * (to[1] - from[1] + 1) * (to[2] - from[2] + 1) > SHIFT_BIG) { big.push(o); continue; }
    for (let z = from[2]; z <= to[2]; z++) for (let y = from[1]; y <= to[1]; y++) for (let x = from[0]; x <= to[0]; x++) {
      const key = x + nx * (y + ny * z), list = grid.get(key);
      if (list) list.push(o); else grid.set(key, [o]);
    }
  }
  return { t, limit, low, size, grid, big };
}

// 每个点（x y z 连着放）离这个表面多远，最多 limit
function surfaceShift(points, { t, limit, low, size: [nx, ny, nz], grid, big }) {
  const cell = limit / SHIFT_CELLS, same = (limit * 1e-4) ** 2; // 近到这样就是没动，不用再找更近的
  const at = (v, k) => Math.floor((v - low[k]) / cell);
  const toEdge = (v, k) => { const d = (v - low[k]) / cell, f = d - Math.floor(d); return Math.min(f, 1 - f) * cell; }; // 离自己这一格的边还有多远
  const out = new Float32Array(points.length / 3);
  for (let i = 0; i < out.length; i++) {
    const px = points[i * 3], py = points[i * 3 + 1], pz = points[i * 3 + 2], cx = at(px, 0), cy = at(py, 1), cz = at(pz, 2);
    const inside = Math.min(toEdge(px, 0), toEdge(py, 1), toEdge(pz, 2)); // 再往外的格子不会比这更近
    let best = limit * limit;
    for (const o of big) best = Math.min(best, triDist2(px, py, pz, t, o));
    // 从自己这一格往外一圈圈找；找到的比下一圈还近就停
    for (let r = 0; r <= SHIFT_CELLS && best > same && (r === 0 || best > ((r - 1) * cell + inside) ** 2); r++) {
      for (let z = Math.max(0, cz - r); z <= Math.min(nz - 1, cz + r); z++) for (let y = Math.max(0, cy - r); y <= Math.min(ny - 1, cy + r); y++) {
        const edge = Math.abs(z - cz) === r || Math.abs(y - cy) === r;
        for (let x = cx - r; x <= cx + r; x += edge || r === 0 ? 1 : 2 * r) {
          if (x < 0 || x >= nx) continue;
          const list = grid.get(x + nx * (y + ny * z));
          if (list) for (const o of list) best = Math.min(best, triDist2(px, py, pz, t, o));
        }
      }
    }
    out[i] = Math.sqrt(best);
  }
  return out;
}

// 在后台线程里：{ id, points, surface（名字）, triangles（第一次才送）, limit } → { id, shift }
if (typeof WorkerGlobalScope !== 'undefined') {
  const kept = new Map(); // 一件衣服分成几十块网格，都和同一个表面比，格子只分一次
  self.onmessage = ({ data }) => {
    if (data.triangles) kept.set(data.surface, shiftSurface(data.triangles, data.limit));
    const shift = surfaceShift(data.points, kept.get(data.surface));
    self.postMessage({ id: data.id, shift }, [shift.buffer]);
  };
}
