// ArtLoom 前端 · 3D 对比里标出差别的三样：C3Mix 叠放和画线（两张画布合成一张）、C3Heat 按形状改动大小上色、C3Guides 辅助线。
// 两边的镜头已经对好（compare3d-scene.js 的 C3Orbit），这里只管标。窗口在 compare3d.js。
// 普通脚本（不是模块），和别的前端文件共用全局；VrmKit 打开对比时才加载，所以只在函数里用它。
'use strict';

const C3_LEFT = [0.16, 0.75, 1], C3_RIGHT = [1, 0.18, 0.33]; // 画线：左边蓝、右边红（和 style.css 的 --c3-left、--c3-right 一样）
const C3_QUAD = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
// 每边的边缘有多明显：左边写进 r，右边写进 g。透明处当成灰的，浅的深的外轮廓都认得出
const C3_EDGES = `
varying vec2 vUv; uniform sampler2D left; uniform sampler2D right; uniform vec2 texel;
vec3 at(sampler2D t, float x, float y) { vec4 c = texture2D(t, vUv + vec2(x, y) * texel); return c.rgb + vec3(0.35) * (1.0 - c.a); }
float edge(sampler2D t) {
  vec3 a = at(t, -1.0, 1.0), b = at(t, 0.0, 1.0), c = at(t, 1.0, 1.0), d = at(t, -1.0, 0.0), f = at(t, 1.0, 0.0), g = at(t, -1.0, -1.0), h = at(t, 0.0, -1.0), i = at(t, 1.0, -1.0);
  vec3 gx = c + 2.0 * f + i - a - 2.0 * d - g, gy = a + 2.0 * b + c - g - 2.0 * h - i;
  vec3 m = sqrt(gx * gx + gy * gy) / 4.0;
  return max(m.r, max(m.g, m.b));
}
void main() { gl_FragColor = vec4(edge(left), edge(right), 0.0, 1.0); }`;
// 边缘往外扩几个点（横一遍、竖一遍）：挨得这么近的算没挪
const C3_SPREAD = `
varying vec2 vUv; uniform sampler2D map; uniform vec2 dir;
void main() { vec2 m = vec2(0.0); for (int i = -4; i <= 4; i++) m = max(m, texture2D(map, vUv + dir * float(i)).rg); gl_FragColor = vec4(m, 0.0, 1.0); }`;
const C3_FINAL = `
varying vec2 vUv; uniform sampler2D left; uniform sampler2D right; uniform sampler2D edges; uniform sampler2D near;
uniform float amount; uniform bool diff; uniform vec3 leftColor; uniform vec3 rightColor;
vec4 over(vec4 below, vec3 color, float a) { return vec4(color * a, a) + below * (1.0 - a); }
void main() {
  vec4 l = texture2D(left, vUv);
  if (!diff) { gl_FragColor = mix(l, texture2D(right, vUv), amount); return; }
  vec2 e = smoothstep(0.07, 0.14, texture2D(edges, vUv).rg);
  vec2 n = smoothstep(0.05, 0.08, texture2D(near, vUv).rg);
  vec4 base = vec4(mix(l.rgb, vec3(dot(l.rgb, vec3(0.3, 0.59, 0.11))), 0.75) * 0.75 + 0.2 * l.a, l.a);
  gl_FragColor = over(over(base, leftColor, e.r * (1.0 - n.g)), rightColor, e.g * (1.0 - n.r));
}`;

class C3Mix {
  constructor(left, right) {
    const K = VrmKit;
    this.canvas = Object.assign(document.createElement('canvas'), { className: 'c3-mix' });
    this.gl = new K.WebGLRenderer({ canvas: this.canvas, alpha: true }); this.gl.setClearColor(0x000000, 0);
    this.camera = new K.Camera(); this.quad = new K.Mesh(new K.PlaneGeometry(2, 2)); this.quad.frustumCulled = false;
    this.quad.material.dispose();
    const tex = c => Object.assign(new K.CanvasTexture(c), { minFilter: K.LinearFilter, generateMipmaps: false, premultiplyAlpha: true });
    this.left = tex(left); this.right = tex(right);
    this.targets = [0, 1, 2].map(() => new K.WebGLRenderTarget(1, 1, { depthBuffer: false }));
    const pair = { left: { value: this.left }, right: { value: this.right } };
    const make = (fragmentShader, uniforms) => new K.ShaderMaterial({ vertexShader: C3_QUAD, fragmentShader, uniforms, blending: K.NoBlending, depthTest: false, depthWrite: false });
    this.edges = make(C3_EDGES, { ...pair, texel: { value: new K.Vector2() } });
    this.spread = make(C3_SPREAD, { map: { value: null }, dir: { value: new K.Vector2() } });
    this.final = make(C3_FINAL, { ...pair, edges: { value: this.targets[0].texture }, near: { value: this.targets[2].texture }, amount: { value: .5 }, diff: { value: false }, leftColor: { value: new K.Color().setRGB(...C3_LEFT) }, rightColor: { value: new K.Color().setRGB(...C3_RIGHT) } });
  }
  _pass(material, target) { this.quad.material = material; this.gl.setRenderTarget(target); this.gl.render(this.quad, this.camera); }
  // amount：叠放时右边占多少（0～1）。两边画布还不一样大时（刚切过来那一格）不画，回 false
  draw(diff, amount) {
    const from = this.left.image, other = this.right.image, { width, height } = from;
    if (Math.abs(width - other.width) > 1 || Math.abs(height - other.height) > 1) return false;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.gl.setSize(width, height, false);
      for (const t of this.targets) t.setSize(width, height);
      this.left.dispose(); this.right.dispose(); // 大小变了要换一张新的贴图，不然显卡里还是旧的尺寸
    }
    this.left.needsUpdate = this.right.needsUpdate = true;
    if (diff) {
      const step = Math.max(1, width / Math.max(1, from.clientWidth)); // 高分屏上按同样粗细看
      this.edges.uniforms.texel.value.set(step / width, step / height);
      this._pass(this.edges, this.targets[0]);
      for (const [i, x, y] of [[0, 1, 0], [1, 0, 1]]) {
        this.spread.uniforms.map.value = this.targets[i].texture;
        this.spread.uniforms.dir.value.set(x * step / 2 / width, y * step / 2 / height);
        this._pass(this.spread, this.targets[i + 1]);
      }
    }
    this.final.uniforms.diff.value = diff; this.final.uniforms.amount.value = amount;
    this._pass(this.final, null);
    return true;
  }
  dispose() {
    for (const x of [this.left, this.right, this.edges, this.spread, this.final, this.quad.geometry, ...this.targets, this.gl]) x.dispose();
    this.gl.forceContextLoss(); this.canvas.remove();
  }
}

// ---------- 上色：左边的模型换成灰白的，离右边的表面越远越红。一个网格一个网格在后台算，露着的先算、藏着的不算 ----------
const C3_HEAT_MAX = 0.005, C3_PERSON = 1.6; // 米为单位的模型：5 毫米以上都是最红的；单位不是米的按身高 1.6 米折算
const c3HeatLimit = height => { const metres = height >= 0.05 && height <= 10; return { metres, limit: metres ? C3_HEAT_MAX : height * C3_HEAT_MAX / C3_PERSON }; };
const C3_HEAT_VERT = `
#include <common>
#include <uv_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
attribute float shift; varying float vShift; varying vec3 vPlace; varying vec2 vAt;
void main() {
  vShift = shift; vAt = uv;
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vPlace = mvPosition.xyz;
}`;
const C3_HEAT_FRAG = `
uniform float limit; uniform bool outline; uniform sampler2D map; uniform bool textured; uniform float cut;
varying float vShift; varying vec3 vPlace; varying vec2 vAt;
void main() {
  vec4 paint = textured ? texture2D(map, vAt) : vec4(1.0);
  if (paint.a < cut) discard;
  float t = clamp(vShift / limit, 0.0, 1.0);
  vec3 c = mix(vec3(0.9, 0.9, 0.91), vec3(1.0, 0.72, 0.36), smoothstep(0.02, 0.3, t));
  c = mix(mix(c, vec3(0.98, 0.34, 0.16), smoothstep(0.3, 0.65, t)), vec3(0.72, 0.03, 0.12), smoothstep(0.65, 1.0, t));
  // 朝向现算：不打光的模型文件里常常没有法线
  vec3 face = normalize(cross(dFdx(vPlace), dFdy(vPlace)));
  float light = 0.55 + 0.45 * clamp(dot(face, normalize(vec3(0.35, 0.45, 0.8))), 0.0, 1.0);
  // 贴图淡淡透一点：看得出眼睛、嘴在哪
  light *= mix(1.0, sqrt(dot(paint.rgb, vec3(0.3, 0.59, 0.11))), 0.35);
  gl_FragColor = vec4(outline ? vec3(0.35) : c * light, 1.0);
}`;
const c3Meshes = o => { const out = []; o.traverse(m => { if (m.isMesh) out.push(m); }); return out; };
// 网格上用到的点（世界坐标，带着现在的姿势和表情）；order：每三个一个三角形
function c3Shape(mesh) {
  const { index, attributes } = mesh.geometry, n = index?.count ?? attributes.position.count;
  return { at: (i, v) => mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld), order: Array.from({ length: n - n % 3 }, (_, i) => index ? index.getX(i) : i) };
}

class C3Heat {
  // align：右边的一点换到左边，先减 to、除以 scale、再加 from（C3Orbit 的 alignment）。redraw：左边要重画一格。progress(还剩几块没算, 算过的里最大多少)，-1 是算不了
  constructor(left, right, align, limit, redraw, progress) {
    Object.assign(this, { right, align, limit, redraw, progress, kept: [], made: [], against: new Map(), sent: new Set(), done: new Map(), now: null, job: 0, failed: false });
    // 每个网格和右边的哪些比：同名的那一层；没有同名的和整个右边比
    const parts = new Map(right.looks.flatMap(g => g.parts.map(p => [`${g.kind} ${partKey(p.name)}`, p.nodes])));
    for (const g of left.looks) for (const p of g.parts) {
      const same = parts.get(`${g.kind} ${partKey(p.name)}`)?.flatMap(c3Meshes);
      if (same?.length) for (const m of p.nodes.flatMap(c3Meshes)) this.against.set(m, same);
    }
    for (const mesh of c3Meshes(left.root)) {
      this.kept.push({ mesh, material: mesh.material });
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(m => this._paint(m)) : this._paint(mesh.material);
    }
    this.worker = new Worker('surface-shift.js');
    this.worker.onmessage = e => this._took(e.data);
    this.worker.onerror = () => { this.failed = true; this.progress(-1); };
    redraw();
  }
  // 透明贴图裁出来的（睫毛、腮红）照样裁；背面那层是描边，画成灰线
  _paint(from) {
    const K = VrmKit, map = from.map || null, cut = map && (from.transparent || from.alphaTest > 0) ? Math.max(0.3, from.alphaTest) : 0;
    const made = new K.ShaderMaterial({ vertexShader: C3_HEAT_VERT, fragmentShader: C3_HEAT_FRAG, side: from.side, visible: from.visible && !from.isOutline, // MToon 的描边要把点往外推，这里不推：不画
      uniforms: { limit: { value: this.limit }, outline: { value: from.side === K.BackSide }, map: { value: map }, textured: { value: !!map }, cut: { value: cut } } });
    this.made.push(made);
    return made;
  }
  // 每一格叫一次：有露着、还没算的就送去算一块
  update() {
    if (this.failed || this.now) return;
    const waiting = this.kept.map(k => k.mesh).filter(m => !this.done.has(m) && c3Visible(m)), mesh = waiting[0];
    this.progress(waiting.length, Math.max(0, ...[...this.done].filter(([m]) => c3Visible(m)).map(([, max]) => max)));
    if (!mesh) return;
    const { at, order } = c3Shape(mesh), ids = [...new Set(order)], points = new Float32Array(ids.length * 3), v = new VrmKit.Vector3();
    ids.forEach((id, i) => at(id, v).toArray(points, i * 3));
    const others = this.against.get(mesh) || c3Meshes(this.right.root).filter(c3Visible), surface = others.map(m => m.uuid).join();
    const triangles = this.sent.has(surface) ? null : this._soup(others);
    this.sent.add(surface); this.now = { mesh, ids };
    this.worker.postMessage({ id: ++this.job, points, surface, triangles, limit: this.limit }, triangles ? [points.buffer, triangles.buffer] : [points.buffer]);
  }
  // 右边这几个网格的三角形，换到左边的位置
  _soup(meshes) {
    const shapes = meshes.map(c3Shape), out = new Float32Array(shapes.reduce((n, s) => n + s.order.length, 0) * 3), v = new VrmKit.Vector3(), { from, to, scale } = this.align;
    let o = 0;
    for (const { at, order } of shapes) for (const id of order) { at(id, v).sub(to).divideScalar(scale).add(from).toArray(out, o); o += 3; }
    return out;
  }
  _took({ id, shift }) {
    if (!this.now || id !== this.job) return;
    const { mesh, ids } = this.now, all = new Float32Array(mesh.geometry.attributes.position.count);
    let max = 0;
    ids.forEach((at, i) => { all[at] = shift[i]; if (shift[i] > max) max = shift[i]; });
    this.now = null; this.done.set(mesh, max);
    mesh.geometry.setAttribute('shift', new VrmKit.BufferAttribute(all, 1));
    this.redraw();
  }
  // 换回原来的样子
  dispose() {
    this.worker.terminate();
    for (const { mesh, material } of this.kept) { mesh.material = material; mesh.geometry.deleteAttribute('shift'); }
    for (const m of this.made) m.dispose();
    this.redraw();
  }
}

// ---------- 辅助线：指着一边，另一边同样的位置也有十字线；点一下留一条横线，两条之间写着差多少 ----------
const C3_CLICK = 4, C3_REMOVE = 6; // 按下到松开挪了这么多像素算拖（转镜头）；离一条线这么近点是去掉它
// 两条横线之间写什么。单位不像米的不写：写了也是错的
function c3Gap(a, b, modelHeight) {
  if (modelHeight < 0.05 || modelHeight > 10) return '';
  const mm = Math.abs(a - b) * 1000;
  return mm >= 100 ? `${(mm / 10).toFixed(1)} 厘米` : `${mm.toFixed(1)} 毫米`;
}
// 另一边的一点，换成左边模型上对应的一点（两边的镜头是按比例对好的）
const c3ToLeft = (p, right, left) => p.clone().sub(right.controls.target).multiplyScalar(left.far / right.far).add(left.controls.target);

class C3Guides {
  // lines：留着的横线，记的是左边模型上的点，转动、放大时跟着走；换模型时接着用。changed：加了、去了一条
  constructor(left, right, lines, changed) {
    Object.assign(this, { left, lines, changed, pointer: null, drawn: '', abort: new AbortController() });
    this.layers = [left, right].map(s => { const e = Object.assign(document.createElement('div'), { className: 'c3-guides' }); s.wrap.append(e); this._listen(s); return e; });
  }
  _listen(s) {
    const { canvas } = s.orbit, o = { signal: this.abort.signal }, at = e => { const b = canvas.getBoundingClientRect(); return { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height, h: b.height }; };
    let down = null;
    canvas.addEventListener('pointerdown', e => { down = e.button === 0 ? e : null; }, o);
    canvas.addEventListener('pointermove', e => { this.pointer = e.buttons ? null : at(e); }, o); // 按着拖是在转：十字线先收起来
    canvas.addEventListener('pointerleave', () => { this.pointer = null; }, o);
    canvas.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > C3_CLICK) return;
      down = null;
      const { x, y, h } = at(e), near = this.lines.findIndex(p => Math.abs(this._top(p) - y) * h < C3_REMOVE);
      if (near >= 0) this.lines.splice(near, 1);
      else { const p = this._pick(s, x, y); this.lines.push(s === this.left ? p : c3ToLeft(p, s.orbit, this.left.orbit)); }
      this.changed();
    }, o);
  }
  // 点中模型的哪一点；点在空处取镜头对着的那个深度
  _pick({ orbit, root }, x, y) {
    const K = VrmKit, ray = new K.Raycaster();
    ray.setFromCamera(new K.Vector2(x * 2 - 1, 1 - y * 2), orbit.camera);
    const hit = ray.intersectObject(root, true).find(h => c3Visible(h.object));
    return hit ? hit.point : ray.ray.intersectPlane(new K.Plane().setFromNormalAndCoplanarPoint(orbit.camera.getWorldDirection(new K.Vector3()), orbit.controls.target), new K.Vector3()) || orbit.controls.target.clone();
  }
  _top(p) { return (1 - p.clone().project(this.left.orbit.camera).y) / 2; } // 在画面上从上往下多少（0～1）；两边的镜头对得上，都按左边的算
  draw() {
    const { orbit } = this.left, at = n => `${(n * 100).toFixed(2)}%`, look = orbit.camera.position.clone().sub(orbit.controls.target).normalize();
    let html = '';
    if (Math.abs(look.x) < 0.03 && Math.abs(look.y) < 0.9) { // 正面、背面：画中线
      const mid = orbit.controls.target.clone().setX(orbit.middle.x).setZ(orbit.middle.z).project(orbit.camera);
      html += `<i class="v mid" style="left:${at((mid.x + 1) / 2)}"></i>`;
    }
    const rows = this.lines.map(p => ({ y: p.y, top: this._top(p) })).sort((a, b) => a.top - b.top);
    rows.forEach((r, i) => {
      const text = i ? c3Gap(r.y, rows[i - 1].y, orbit.height) : '';
      html += `<i class="h" style="top:${at(r.top)}"></i>${text ? `<b style="top:${at((r.top + rows[i - 1].top) / 2)}">${text}</b>` : ''}`;
    });
    if (this.pointer) html += `<i class="h ghost" style="top:${at(this.pointer.y)}"></i><i class="v ghost" style="left:${at(this.pointer.x)}"></i>`;
    if (html !== this.drawn) { this.drawn = html; for (const e of this.layers) e.innerHTML = html; }
  }
  dispose() { this.abort.abort(); for (const e of this.layers) e.remove(); }
}
