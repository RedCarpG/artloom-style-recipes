// 测试用的小 3D 模型：现场拼一个带颜色的方块 GLB，不放模型文件进仓库
import { gunzipSync } from 'node:zlib';

// bones：带几根骨骼的骨架（只有说明，没有权重）；faces：说明里写成有这么多面（测面数上限，网格还是方块）
export function makeGlb([r, g, b] = [0.35, 0.55, 0.85], { bones = 0, faces = 0, edit } = {}) {
  const P = [], N = [], I = [];
  for (const axis of [0, 1, 2]) for (const s of [-1, 1]) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3, at = P.length / 3;
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const p = [0, 0, 0], n = [0, 0, 0]; p[axis] = s; p[u] = x * s; p[v] = y; n[axis] = s; P.push(...p); N.push(...n); }
    I.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }
  const pos = Buffer.from(new Float32Array(P).buffer), nor = Buffer.from(new Float32Array(N).buffer), idx = Buffer.from(new Uint16Array(I).buffer), bin = Buffer.concat([pos, nor, idx]);
  const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [r, g, b, 1], metallicFactor: 0.1, roughnessFactor: 0.6 } }], buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.length }, { buffer: 0, byteOffset: pos.length, byteLength: nor.length }, { buffer: 0, byteOffset: pos.length + nor.length, byteLength: idx.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: P.length / 3, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] }, { bufferView: 1, componentType: 5126, count: N.length / 3, type: 'VEC3' }, { bufferView: 2, componentType: 5123, count: I.length, type: 'SCALAR' }] };
  if (bones) { json.nodes.push(...Array.from({ length: bones }, () => ({}))); json.skins = [{ joints: Array.from({ length: bones }, (_, i) => i + 1) }]; }
  if (faces) json.accessors[2].count = faces * 3;
  edit?.(json);
  let text = Buffer.from(JSON.stringify(json)); text = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 0x20)]);
  const body = Buffer.concat([bin, Buffer.alloc((4 - bin.length % 4) % 4)]), u32 = (...n) => Buffer.from(new Uint32Array(n).buffer);
  return Buffer.concat([u32(0x46546c67, 2, 12 + 8 + text.length + 8 + body.length), u32(text.length, 0x4e4f534a), text, u32(body.length, 0x004e4942), body]);
}

// 最小的 VRM 1.0：同一个方块，卡通材质（MToon：亮面白、暗面红、带描边），后备写成不受光的，和真的导出文件一样
export const makeVrm = more => makeGlb([1, 1, 1], { edit: j => {
  const need = ['hips', 'spine', 'head', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand'];
  const humanBones = Object.fromEntries(need.map(n => [n, { node: j.nodes.push({ name: n }) - 1 }]));
  j.scenes[0].nodes = j.nodes.map((_, i) => i);
  j.extensionsUsed = ['KHR_materials_unlit', 'VRMC_vrm', 'VRMC_materials_mtoon'];
  j.materials[0].extensions = { KHR_materials_unlit: {}, VRMC_materials_mtoon: { specVersion: '1.0', shadeColorFactor: [1, 0, 0], shadingToonyFactor: 0.95, shadingShiftFactor: 0, outlineWidthMode: 'worldCoordinates', outlineWidthFactor: 0.03, outlineColorFactor: [0, 0, 1], outlineLightingMixFactor: 0 } };
  j.extensions = { VRMC_vrm: { specVersion: '1.0', meta: { name: 'box', authors: ['x'], licenseUrl: 'https://vrm.dev/licenses/1.0/' }, humanoid: { humanBones } } };
  more?.(j);
} });

// 同一个方块，用 Meshopt 压缩过（EXT_meshopt_compression，npm meshoptimizer 的编码器做的），不带解码器就打不开
export const meshoptGlb = () => gunzipSync(Buffer.from('H4sIAAAAAAACA7VTTW7aQBR+qZKueojoqcsp8k8gZDYViZKKiEAFTlQJociYAUY1Nh0PNBGy1Gxa9QZdZttT1AfgCN30BpVyANoZOyFOaapI6WDMe5/nve97H+OB7xw8AYDnTwHIBsBhq1GfoRtFTCKd4ZSJiIcBUrQKBsYEI48FDKmRRRHS9gyDsKcjoxN3yE02wxGLhkgNBaowQ8eCj7jk0yx1pRS8O5EqneHrRqvqVBt1TVFvNI8qNaRmTJAHPe6pPRbBkSuZ4K6ve+vuGZARdMURk67vc68ZTgbDgEW6d9eN2F7oh+LA9WQolOCCXSRGoahu5SIxtdC08nqPUTAJius2S7QUK+LupN9nIqXtnktWY8FADpFalhGTPFTaKhNkZ5IFylEtaP+Nc6qMCcfy1AtHY8Gi1O0Z9l3f77reW6RSTFh8i+yEs/cZoc6RmkQTNfp9/a8ZJC+lXE6BlhS8x5Ca1gN0XHMY93LsrKDwwkkgkVpbBEehArHiOM3q7rGz38I41vasHuBG8X8dwTTuDFF+1CGK26V8++3H0PyHMzt5zUvJdulGstOsVuqvaqniDkHX81gUheL2KVKnStMpIWHAAumcjxnSommVcjZIDePJ/p6NBEc8QNp+YRJ96TfxDGnbJCYxO0t30u7mw7rfLbdWldu5gbPy1l6lVmmimnXpeJO9m3DBekjbf3U+V3Ac/WNzvLm5+R0Adqt1uASADUjm84Va9hWADhRqX0Gik8V8nsIKfTa3rxbZggRAgSvWh2+/vy/T30uANYAEFmuQJLCIFaNKEwBYqDC50HEMsK6x9SQBuLinc7p+/ITlB6afTgZnXz+yz8Mva1w//wXf82PnJAYAAA==', 'base64'));
