// ArtLoom 前端 · 3D 对比的画面：镜头（C3Orbit：范围、角度、两边怎么对齐）和一个模型的画面（C3Scene：加载、灯光、没变化就不重画）。
// 两边都用 vendor/three-vrm.min.js 画，.glb 和 .vrm 的灯在同一个方向、亮度相当，不然灯光的差别会被当成改动。窗口在 compare3d.js。
// 普通脚本（不是模块），和别的前端文件共用全局；VrmKit 打开对比时才加载，所以只在函数里用它。
'use strict';

// 从哪边看。侧面、斜侧都是模型的左边（画面上脸朝右）；正好在头顶时镜头分不清上下，往前偏一点点
const C3_ANGLES = { front: [0, 0, 1], oblique: [Math.SQRT1_2, 0, Math.SQRT1_2], side: [1, 0, 0], back: [0, 0, -1], top: [0, 1, 0.001] };
const C3_SAME_SCALE = 1.25; // 两个差不多大时按同样的远近看（大小的差别看得出来）；差得多（单位不一样）各按各的
const C3_HEAD = 1 / 7; // 没有叫 face 的部件时，最上面这么多当脸（人形大约七头身）
const C3_LIGHT = [0.235, 0.588, 0.774]; // 灯的方向：前上方偏右
const C3_ENV = 0.35, C3_KEY = 1.5; // 写实材质（PBR）的环境光和灯：加起来让正对着的面和材质的颜色差不多，再亮浅肤色就白成一片
const C3_STEPS = 10000; // 镜头挪了离模型的几分之一才算变（八百像素高时不到四分之一个像素）

class C3Orbit {
  // faceSpot()：脸在哪 { center, height, width（含耳朵，量不准的没有）}，没有是 null
  constructor(canvas, box, faceSpot) {
    const K = VrmKit;
    this.canvas = canvas; this.faceSpot = faceSpot;
    this.size = box.getSize(new K.Vector3()); this.middle = box.getCenter(new K.Vector3());
    this.camera = new K.PerspectiveCamera(30, 1, 0.01, 100);
    this.controls = Object.assign(new K.OrbitControls(this.camera, canvas), { enableDamping: true, screenSpacePanning: true });
    this.view = { range: 'body', angle: 'front' }; // 自己转过以后 angle 是空的
    this.aimed = null; // 现在这个范围本来对着哪、多远；窗口变了、换了范围就重算
    this.alignHeads = false; // 不是同一个身体的两个：按头顶和头的大小对齐着跟。两边要一起设
    this.look({ range: 'body', angle: 'front' });
  }
  get height() { return this.size.y; }
  get far() { return this.camera.position.distanceTo(this.controls.target) || 1; }
  _distance(h) { return h / 2 / Math.tan(this.camera.fov * Math.PI / 360); }
  _place(target, position) {
    // 刚拖完还在滑的那点惯性先清掉，不然到位以后又歪过去
    this.controls.enableDamping = false; this.controls.update();
    this.controls.target.copy(target); this.camera.position.copy(position); this.camera.lookAt(target);
    this.controls.update(); this.controls.enableDamping = true;
  }
  // 换范围或角度，没给的照旧（自己转过的算正面）。找不到脸时看全身
  look(to) {
    const range = (to.range || this.view.range) === 'face' && this.faceSpot() ? 'face' : 'body', angle = to.angle || this.view.angle || 'front';
    this._aim(range, angle);
    this.view = { range, angle };
  }
  _aim(range, angle) {
    const { target, distance } = this.aimed = this._aimFor(range);
    this._place(target, new VrmKit.Vector3(...C3_ANGLES[angle]).multiplyScalar(distance).add(target));
  }
  _aimFor(range) {
    const { aspect } = this.camera, face = range === 'face' ? this.faceSpot() : null;
    // 脸：画面窄时按宽算（脸连头发大约和高一样宽）；中心在头里面，再往外让半个头
    if (face) return { target: face.center, distance: this._distance(face.height / Math.min(1, aspect)) * 1.15 + face.height / 2 };
    return { target: this.middle, distance: this._distance(Math.max(this.size.y, this.size.x / aspect)) * 1.25 };
  }
  // 和另一个用同样的角度、远近、偏移看：各自对着自己的脸或身体中间
  follow(lead) {
    const { range } = lead.view;
    if (range !== this.view.range) this.aimed = null;
    const from = lead.aimed ||= lead._aimFor(range), own = this.aimed ||= this._aimFor(range), same = this._sameBody(lead);
    const aim = same ? from.target : own.target; // 一样高、站在同一处：多半是同一个人的两版，对着同一点看，哪里挪了才看得出来
    const ratio = own.distance / from.distance, heads = this.alignHeads && !same ? this._heads(lead) : null;
    const scale = heads?.scale ?? (ratio < C3_SAME_SCALE && ratio > 1 / C3_SAME_SCALE ? 1 : ratio);
    const target = lead.controls.target.clone().sub(heads?.from ?? from.target).multiplyScalar(scale).add(heads?.to ?? aim);
    this._place(target, lead.camera.position.clone().sub(lead.controls.target).multiplyScalar(scale).add(target));
    this.view = { ...lead.view };
  }
  // 两个头的头顶、大小怎么对上。能量宽就按宽：脸长短是要看的差别，不能拿来对齐
  _heads(lead) {
    const a = lead.faceSpot(), b = this.faceSpot(), top = f => f.center.clone().setY(f.center.y + f.height / 2);
    return a && b ? { from: top(a), to: top(b), scale: a.width && b.width ? b.width / a.width : b.height / a.height } : null;
  }
  // 那一边的一点和这一边的一点怎么对上：减 from、乘 scale、加 to
  alignment(lead) { return (this._sameBody(lead) ? null : this._heads(lead)) || { from: new VrmKit.Vector3(), to: new VrmKit.Vector3(), scale: 1 }; }
  _sameBody(o) { const near = this.size.y * 0.03; return Math.abs(this.size.y - o.size.y) < near && Math.abs(this.middle.y - o.middle.y) < near; }
  // 画布多大（CSS 像素）；没自己转过的照新的宽高重新对准
  fit(w, h) {
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.aimed = null;
    if (this.view.angle) this._aim(this.view.range, this.view.angle);
  }
}

// 脸在哪：叫 face 的部件；没有就取最上面一截。不够瘦长的不是整个人（只有头的模型）：整个都是
function c3FaceSpot(face, all) {
  const V = () => new VrmKit.Vector3();
  if (face && !face.isEmpty()) return { center: face.getCenter(V()), height: face.max.y - face.min.y, width: face.max.x - face.min.x };
  const tall = all.max.y - all.min.y, height = tall > (all.max.x - all.min.x) * 1.8 ? tall * C3_HEAD : tall, center = all.getCenter(V());
  return { center: center.setY(all.max.y - height / 2), height };
}
// 有骨骼的：头骨到头顶（含头发）就是脸的高
function c3HeadSpot(vrm, top) {
  const head = vrm.humanoid?.getRawBoneNode('head')?.getWorldPosition(new VrmKit.Vector3());
  if (!head) return null;
  const height = Math.max(0.05, top - head.y);
  return { center: head.setY(head.y + height / 2), height };
}
const c3Visible = o => !o || o.visible && c3Visible(o.parent);

class C3Scene {
  static async load(url, wrap, gone = () => false) {
    const K = VrmKit, loader = new K.GLTFLoader().setMeshoptDecoder(K.MeshoptDecoder); // Tripo 下载的用 Meshopt 压缩
    loader.register(p => new K.VRMLoaderPlugin(p));
    const gltf = await loader.loadAsync(url), vrm = gltf.userData.vrm || null, root = vrm?.scene || gltf.scene;
    const drop = () => K.VRMUtils.deepDispose(gltf.scene);
    if (gone()) { drop(); return null; } // 读的时候关了窗口、又换了一个
    if (vrm) { K.VRMUtils.rotateVRM0(vrm); vrm.update(0); }
    if (new K.Box3().setFromObject(root).isEmpty()) { drop(); throw Object.assign(new Error('no mesh'), { why: '文件里没有可显示的网格' }); }
    try { return new C3Scene(root, vrm, wrap, drop); } catch (e) { drop(); throw Object.assign(e, { why: '浏览器无法显示 3D 画面，请关闭其他占用显卡的页面后重试' }); }
  }
  constructor(root, vrm, wrap, drop) {
    const K = VrmKit, canvas = Object.assign(document.createElement('canvas'), { className: 'c3-canvas' });
    Object.assign(this, { root, vrm, wrap, drop, drawn: null, draws: 0 });
    // preserveDrawingBuffer：叠放、画线要读画好的那一格，这一边可能好几格前就没再画
    this.gl = new K.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.gl.setClearColor(0x000000, 0);
    this.scene = new K.Scene();
    let toon = false;
    root.traverse(o => { if (o.isMesh) for (const m of [o.material].flat()) toon ||= !!m.isMToonMaterial; if (o.isSkinnedMesh) o.frustumCulled = false; });
    const light = new K.DirectionalLight(0xffffff, toon ? Math.PI : C3_KEY); // 卡通材质（MToon）自己算明暗，只要一盏灯
    light.position.set(...C3_LIGHT);
    if (!toon) { // 写实材质没有环境光时，暗面、金属是黑的
      const pm = new K.PMREMGenerator(this.gl), room = new K.RoomEnvironment();
      this.env = pm.fromScene(room, 0.04); pm.dispose(); room.dispose();
      this.scene.environment = this.env.texture; this.scene.environmentIntensity = C3_ENV;
    }
    this.scene.add(light, root);
    const box = new K.Box3().setFromObject(root), s = box.getSize(new K.Vector3()), span = Math.max(s.x, s.y, s.z);
    this.looks = findLooks(root); // model-looks.js
    this.clay = new Clay3d(root, K.ShaderMaterial); // clay3d.js
    const face = this.looks.flatMap(g => g.parts).find(p => p.name === 'face')?.nodes[0], spot = vrm && c3HeadSpot(vrm, box.max.y) || c3FaceSpot(face ? new K.Box3().setFromObject(face) : null, box);
    this.orbit = new C3Orbit(canvas, box, () => ({ ...spot, center: spot.center.clone() }));
    this.orbit.camera.near = span / 1000; this.orbit.camera.far = span * 100; // 单位可能是厘米，也可能很小：远近按模型大小定
    wrap.prepend(canvas);
    this.resize();
  }
  resize() {
    const w = Math.max(1, this.wrap.clientWidth), h = Math.max(1, this.wrap.clientHeight);
    this.gl.setPixelRatio(Math.min(2, devicePixelRatio || 1)); this.gl.setSize(w, h, false);
    this.orbit.fit(w, h);
    this.drawn = null; // 换大小会把画布清空：一样大也要重画
  }
  // 画出来会不一样的那些：镜头、画布大小、每个部件露没露
  _now() {
    const { camera, canvas, controls, far } = this.orbit, at = n => Math.round(n / far * C3_STEPS), parts = [canvas.width, canvas.height, far.toPrecision(4), ...camera.position.toArray().map(at), ...controls.target.toArray().map(at)];
    this.scene.traverse(o => parts.push(o.visible ? 1 : 0));
    return parts.join();
  }
  setView(view, deg) { if (view !== this.clay.view || view === 'light') { this.clay.show(view); this.clay.turn(deg); this.redraw(); } }
  redraw() { this.drawn = null; } // 换了材质：看不出来的也要重画一格
  // 和上次一样就不画；画了回 true
  paint() {
    const now = this._now();
    if (now === this.drawn) return false;
    this.drawn = now; this.draws++;
    this.gl.render(this.scene, this.orbit.camera);
    return true;
  }
  dispose() {
    this.clay.show(''); this.orbit.controls.dispose(); this.drop(); this.env?.dispose();
    this.gl.dispose(); this.gl.forceContextLoss(); this.gl.domElement.remove(); // 不主动还，换几次模型显存就满了
  }
}
