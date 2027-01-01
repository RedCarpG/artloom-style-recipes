// ArtLoom 前端 · 换一种画法看 3D 模型：素模（只用一种灰看造型）、剪影、线框、打光。GLB（model-viewer）、VRM、3D 对比都用这一份，画出来一样。
// 只换显示用的材质，关掉就换回原来的，不改文件。普通脚本（不是模块），用 model-looks.js 的 lookRaw；加载顺序见 index.html。
'use strict';

// 怎么看：[名字, 悬停提示（带专业叫法）]。'' 是原来的样子
const CLAY_VIEWS = {
  '': ['原样', '显示颜色和贴图'],
  clay: ['素模', '去掉颜色和贴图，只看造型（Clay）'],
  shape: ['剪影', '涂黑，只看外轮廓是否好认（Silhouette）'],
  wire: ['线框', '看网格的疏密和走向，即布线（Wireframe）'],
  light: ['打光', '光从侧面扫过，不平的地方会显出来（Raking light）'],
};
const CLAY_MODE = { clay: 0, shape: 1, wire: 2, light: 3 }; // 和着色器里的 mode 对上
const CLAY_TURN = 300; // 打光：光从几点钟方向来（度，0 是正上方，顺时针），默认左上

const CLAY_VERT = `
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
#ifdef CLAY_UV1
attribute vec2 uv1;
#endif
uniform mat3 place; varying vec2 vAt; varying vec3 vNormal; varying vec3 vPlace; varying float vSolid;
#ifdef CLAY_EDGE
attribute float edge; uniform float tall; varying float vEdge;
#endif
void main() {
  vSolid = 1.0;
  #ifdef USE_COLOR_ALPHA
  vSolid = color.a;
  #endif
  #ifdef CLAY_UV1
  vAt = (place * vec3(uv1, 1.0)).xy;
  #else
  vAt = (place * vec3(uv, 1.0)).xy;
  #endif
  #include <beginnormal_vertex>
  #include <morphinstance_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  vNormal = transformedNormal;
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vPlace = mvPosition.xyz;
  #ifdef CLAY_EDGE
  float grow = length(modelViewMatrix[0].xyz);
  #ifdef USE_SKINNING
  grow *= length(skinMatrix[0].xyz);
  #endif
  vEdge = edge * grow * projectionMatrix[1][1] * 0.5 * tall / gl_Position.w; // 这里的格子在屏幕上有几个像素宽
  #endif
}`;
// 灯跟着镜头，在左上方：转到哪一面都有亮面和暗面
const CLAY_FRAG = `
uniform sampler2D map; uniform bool textured; uniform float opacity; uniform float cut; uniform float shade; uniform int mode; uniform vec3 beam;
varying vec2 vAt; varying vec3 vNormal; varying vec3 vPlace; varying float vSolid;
#ifdef CLAY_EDGE
varying float vEdge;
#endif
void main() {
  if (opacity * vSolid * (textured ? texture2D(map, vAt).a : 1.0) < cut) discard;
  if (mode == 1) { gl_FragColor = vec4(0.03, 0.035, 0.05, 1.0); return; }
  #ifdef CLAY_EDGE
  gl_FragColor = vec4(0.04, 0.1, 0.22, 0.6 * clamp(vEdge / 14.0, 0.07, 1.0)); return; // 格子越小线越淡：离远了不会糊成一片黑
  #endif
  vec3 n = vNormal;
  if (dot(n, n) < 1e-8) n = cross(dFdx(vPlace), dFdy(vPlace)); // 算不出法线的
  else if (!gl_FrontFacing) n = -n;
  n = normalize(n);
  if (mode == 3) { gl_FragColor = vec4(shade * (0.05 + 0.95 * pow(max(dot(n, normalize(beam)), 0.0), 0.8)) * vec3(1.0, 0.975, 0.94), 1.0); return; } // 几乎贴着画面扫过去，没有补光
  vec3 eye = normalize(-vPlace), key = normalize(vec3(-0.6, 0.7, 0.7));
  float lit = max(dot(n, key), 0.0), sky = 0.5 + 0.5 * n.y, shine = pow(max(dot(n, normalize(key + eye)), 0.0), 24.0);
  float tone = 0.16 + 0.13 * sky + 0.57 * lit + 0.07 * shine;
  tone *= mix(0.62, 1.0, smoothstep(0.0, 0.45, abs(dot(n, eye)))); // 快转过去的边压暗一点：挨着的两块分得开
  gl_FragColor = vec4(shade * pow(tone, 0.8) * vec3(1.0, 0.985, 0.965), 1.0);
}`;
// 只是画上去的颜色、描边，不是造型：素模里不画
const CLAY_PAINT = /(^|[^a-z])(makeup|blush|cheek|eyeshadow|lipstick|eyeliner|outline)([^a-z]|$)|_(line|rim)$|妆|腮红|描边/;
const clayPaint = name => CLAY_PAINT.test(String(name || '').replace(/ \(Instance\)$|\.\d+$/g, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase());

// 眼睛常常是贴着脸的一片，一种灰会和脸连成一块：深一点，看得出在哪
const clayEye = name => /eyeball|iris|eye_?white|sclera|pupil|眼白|眼球|虹膜|瞳/.test(String(name || '').toLowerCase());
const CLAY_CREASE = 0.5; // 两个面夹角在 60° 以内的抹顺，再大的当成棱

// 不打光的模型常常没有法线，直接画是一格一格的：同一个位置上的点合起来算，接缝两边也顺
function clayNormals(geometry) {
  geometry.computeVertexNormals(); // 照共用的点算，接缝两边各算各的
  const { position: p, normal: n } = geometry.attributes, at = geometry.index ? i => geometry.index.getX(i) : i => i, count = geometry.index?.count ?? p.count;
  const box = geometry.boundingBox || (geometry.computeBoundingBox(), geometry.boundingBox), { min, max } = box, k = 131071 / (Math.max(max.x - min.x, max.y - min.y, max.z - min.z) || 1);
  const first = new Map(), spot = new Uint32Array(p.count), around = []; // 同一个位置的点：编号，和这里碰到的各个面
  for (let i = 0; i < p.count; i++) {
    const key = Math.round((p.getX(i) - min.x) * k) + Math.round((p.getY(i) - min.y) * k) * 131072 + Math.round((p.getZ(i) - min.z) * k) * 17179869184;
    let id = first.get(key); if (id === undefined) { first.set(key, id = around.length); around.push([]); } spot[i] = id;
  }
  for (let t = 0; t + 2 < count; t += 3) {
    const a = at(t), b = at(t + 1), c = at(t + 2), ax = p.getX(a), ay = p.getY(a), az = p.getZ(a);
    const ux = p.getX(b) - ax, uy = p.getY(b) - ay, uz = p.getZ(b) - az, vx = p.getX(c) - ax, vy = p.getY(c) - ay, vz = p.getZ(c) - az;
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    for (const i of [a, b, c]) around[spot[i]].push(x, y, z);
  }
  for (let i = 0; i < p.count; i++) {
    const l = around[spot[i]], nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i);
    let x = 0, y = 0, z = 0;
    for (let j = 0; j < l.length; j += 3) if (l[j] * nx + l[j + 1] * ny + l[j + 2] * nz >= CLAY_CREASE * Math.hypot(l[j], l[j + 1], l[j + 2])) { x += l[j]; y += l[j + 1]; z += l[j + 2]; }
    const d = Math.hypot(x, y, z); if (d) n.setXYZ(i, x / d, y / d, z / d);
  }
  return n;
}

// 每个点周围的边平均多长（线框用）
function clayEdges(geometry) {
  const p = geometry.attributes.position, at = geometry.index ? i => geometry.index.getX(i) : i => i, count = geometry.index?.count ?? p.count, sum = new Float32Array(p.count), n = new Uint32Array(p.count);
  for (let t = 0; t + 2 < count; t += 3) for (let k = 0; k < 3; k++) {
    const a = at(t + k), b = at(t + (k + 1) % 3), d = Math.hypot(p.getX(a) - p.getX(b), p.getY(a) - p.getY(b), p.getZ(a) - p.getZ(b));
    sum[a] += d; sum[b] += d; n[a]++; n[b]++;
  }
  return sum.map((x, i) => x / (n[i] || 1));
}

// 一个模型换画法：show('clay') 等换上，show('') 换回来；turn(度) 转打光的方向。Shader 是画它的那份 three.js 里的 ShaderMaterial
class Clay3d {
  constructor(root, Shader) { Object.assign(this, { root, Shader, kept: [], made: new Map(), smooth: new Map(), groups: new Map(), view: '', tall: { value: 900 }, beam: { value: null } }); this.turn(CLAY_TURN); }
  turn(deg) { const a = deg * Math.PI / 180; this.beam.value = [Math.sin(a), Math.cos(a), 0.3]; }
  _clay(from, paint, eye, line = false) {
    const key = `${from.uuid} ${paint} ${eye} ${line}`, was = this.made.get(key);
    if (was) return was;
    const map = from.map || null, unit = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (map?.matrixAutoUpdate) map.updateMatrix();
    const m = new this.Shader({ vertexShader: CLAY_VERT, fragmentShader: CLAY_FRAG, side: from.side, vertexColors: !!from.vertexColors, defines: { ...(map?.channel === 1 && { CLAY_UV1: '' }), ...(line && { CLAY_EDGE: '' }) },
      visible: from.visible && !from.isOutline && !paint && !clayPaint(from.name),
      ...(line ? { wireframe: true, transparent: true, depthWrite: false } : this.view === 'wire' ? { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 } : {}), // 面往后让一点，线才不会断断续续
      uniforms: { mode: { value: CLAY_MODE[this.view] }, beam: this.beam, tall: this.tall, map: { value: map }, textured: { value: !!map }, place: { value: map ? map.matrix : unit }, opacity: { value: from.opacity }, shade: { value: eye || clayEye(from.name) ? 0.72 : 1 },
        cut: { value: from.alphaTest > 0 ? from.alphaTest : from.transparent ? 0.5 : 0 } } }); // 睫毛、刘海是透明贴图裁出来的：照样裁，不然是一块块方片
    this.made.set(key, m);
    return m;
  }
  _smooth(g) {
    if (!g || g.attributes.normal) return;
    const was = this.smooth.get(g);
    if (was) g.setAttribute('normal', was); else this.smooth.set(g, clayNormals(g)); // 算好的留着，再开不用重算
  }
  // 线框：同一个网格画两遍，先画面、再画线（被挡住的线不露出来）。两种材质靠 groups 分，原来的 groups 记下来
  _twice(g, n) {
    if (this.groups.has(g)) return;
    this.groups.set(g, g.groups.slice());
    const p = g.attributes.position; g.setAttribute('edge', new p.constructor(clayEdges(g), 1));
    if (!g.groups.length) g.addGroup(0, Infinity, 0);
    for (const x of g.groups.slice()) g.addGroup(x.start, x.count, x.materialIndex + n);
  }
  show(view) {
    if (view === this.view) return;
    this._back();
    this.view = view;
    if (view) {
      const walk = (o, above) => {
        const paint = above || clayPaint(lookRaw(o)), eye = clayEye(lookRaw(o));
        if (o.isMesh && o.material) { this.kept.push([o, o.material, Object.hasOwn(o, 'onBeforeRender') ? o.onBeforeRender : null]);
          const was = [o.material].flat(), fill = was.map(m => this._clay(m, paint, eye));
          if (view === 'wire') { o.material = [...fill, ...was.map(m => this._clay(m, paint, eye, true))]; this._twice(o.geometry, was.length); const own = o.onBeforeRender; o.onBeforeRender = (...a) => { a[0].getCurrentViewport({ copy: v => { this.tall.value = v.w; } }); own?.apply(o, a); }; }
          else o.material = Array.isArray(o.material) ? fill : fill[0];
          if (view !== 'shape') this._smooth(o.geometry);
        }
        for (const c of o.children) walk(c, paint);
      };
      walk(this.root, false);
    }
  }
  _back() {
    for (const [o, m, before] of this.kept) { o.material = m; if (before) o.onBeforeRender = before; else delete o.onBeforeRender; }
    for (const g of this.smooth.keys()) g.deleteAttribute('normal');
    for (const [g, l] of this.groups) { g.groups = l; g.deleteAttribute('edge'); }
    for (const m of this.made.values()) m.dispose();
    this.kept = []; this.made.clear(); this.groups.clear();
  }
}
