// ArtLoom 前端 · 素模：去掉颜色和贴图，只用一种灰看 3D 模型的造型。GLB（model-viewer）、VRM、3D 对比都用这一份，灰和光一样。
// 只换显示用的材质，关掉就换回原来的，不改文件。普通脚本（不是模块），用 model-looks.js 的 lookRaw；加载顺序见 index.html。
'use strict';

const CLAY_VERT = `
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
#ifdef CLAY_UV1
attribute vec2 uv1;
#endif
uniform mat3 place; varying vec2 vAt; varying vec3 vNormal; varying vec3 vPlace;
void main() {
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
}`;
// 灯跟着镜头，在左上方：转到哪一面都有亮面和暗面
const CLAY_FRAG = `
uniform sampler2D map; uniform bool textured; uniform float opacity; uniform float cut;
varying vec2 vAt; varying vec3 vNormal; varying vec3 vPlace;
void main() {
  if (opacity * (textured ? texture2D(map, vAt).a : 1.0) < cut) discard;
  vec3 n = vNormal;
  if (dot(n, n) < 1e-8) n = cross(dFdx(vPlace), dFdy(vPlace)); // 不打光的模型常常没有法线，现算
  else if (!gl_FrontFacing) n = -n;
  n = normalize(n);
  vec3 eye = normalize(-vPlace), key = normalize(vec3(-0.6, 0.7, 0.7));
  float lit = max(dot(n, key), 0.0), sky = 0.5 + 0.5 * n.y, shine = pow(max(dot(n, normalize(key + eye)), 0.0), 24.0);
  float tone = 0.11 + 0.13 * sky + 0.62 * lit + 0.07 * shine;
  tone *= mix(0.62, 1.0, smoothstep(0.0, 0.45, abs(dot(n, eye)))); // 快转过去的边压暗一点：挨着的两块分得开
  gl_FragColor = vec4(pow(tone, 0.8) * vec3(1.0, 0.985, 0.965), 1.0);
}`;
// 只是画上去的颜色、描边，不是造型：素模里不画
const CLAY_PAINT = /(^|[^a-z])(makeup|blush|cheek|eyeshadow|lipstick|eyeliner|outline)([^a-z]|$)|_line$|妆|腮红|描边/;
const clayPaint = name => CLAY_PAINT.test(String(name || '').replace(/ \(Instance\)$|\.\d+$/g, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase());

// 一个模型的素模开关：show(true) 换成灰的，show(false) 换回来。Shader 是画它的那份 three.js 里的 ShaderMaterial
class Clay3d {
  constructor(root, Shader) { Object.assign(this, { root, Shader, kept: [], made: new Map() }); }
  get on() { return this.kept.length > 0; }
  _clay(from, paint) {
    const key = `${from.uuid} ${paint}`, was = this.made.get(key);
    if (was) return was;
    const map = from.map || null, unit = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (map?.matrixAutoUpdate) map.updateMatrix();
    const m = new this.Shader({ vertexShader: CLAY_VERT, fragmentShader: CLAY_FRAG, side: from.side, defines: map?.channel === 1 ? { CLAY_UV1: '' } : {},
      visible: from.visible && !from.isOutline && !paint && !clayPaint(from.name),
      uniforms: { map: { value: map }, textured: { value: !!map }, place: { value: map ? map.matrix : unit }, opacity: { value: from.opacity },
        cut: { value: from.alphaTest > 0 ? from.alphaTest : from.transparent ? 0.5 : 0 } } }); // 睫毛、刘海是透明贴图裁出来的：照样裁，不然是一块块方片
    this.made.set(key, m);
    return m;
  }
  show(on) {
    if (on === this.on) return;
    if (on) {
      const walk = (o, above) => {
        const paint = above || clayPaint(lookRaw(o));
        if (o.isMesh && o.material) { this.kept.push([o, o.material]); o.material = Array.isArray(o.material) ? o.material.map(m => this._clay(m, paint)) : this._clay(o.material, paint); }
        for (const c of o.children) walk(c, paint);
      };
      walk(this.root, false);
      return;
    }
    for (const [o, m] of this.kept) o.material = m;
    for (const m of this.made.values()) m.dispose();
    this.kept = []; this.made.clear();
  }
}
