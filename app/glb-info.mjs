// 看一个 GLB / VRM 里有什么：三角面数、骨骼数、有没有动作和贴图。只读文件开头的 JSON 说明，不读网格数据，压缩过的（Meshopt、Draco）也看得到。
// 读不懂的（不是 GLB、说明太大或写坏了）返回 null。绑骨前核对面数、绑好后核对真有骨架用（rig3d-providers.mjs、tools/draw.mjs）。
import fs from 'node:fs';

export function glbInfo(file) {
  let g;
  const fd = fs.openSync(file, 'r');
  try {
    const h = Buffer.alloc(20);
    if (fs.readSync(fd, h, 0, 20, 0) < 20 || h.toString('latin1', 0, 4) !== 'glTF' || h.readUInt32LE(16) !== 0x4e4f534a) return null;
    const n = h.readUInt32LE(12);
    if (n > 64 << 20 || n > fs.fstatSync(fd).size) return null;
    const b = Buffer.alloc(n);
    fs.readSync(fd, b, 0, n, 20);
    g = JSON.parse(b.toString('utf8'));
  } catch { return null; } finally { fs.closeSync(fd); }
  const list = x => (Array.isArray(x) ? x : []), count = i => Number(g.accessors?.[i]?.count) || 0;
  let faces = 0;
  for (const m of list(g.meshes)) for (const p of list(m.primitives)) {
    const v = count(p.indices ?? p.attributes?.POSITION), mode = p.mode ?? 4;
    faces += mode === 4 ? Math.floor(v / 3) : mode === 5 || mode === 6 ? Math.max(0, v - 2) : 0;
  }
  return { faces, bones: new Set(list(g.skins).flatMap(s => list(s.joints))).size, animations: list(g.animations).length, textured: list(g.images).length > 0, vrm: !!(g.extensions?.VRMC_vrm || g.extensions?.VRM) };
}
