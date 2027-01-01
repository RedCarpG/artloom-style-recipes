// ArtLoom 前端 · VRM 角色预览 <vrm-view>：model-viewer 不认 VRM 的卡通材质（MToon），只画得出平涂的底色，所以 .vrm 用 three.js + three-vrm 画，阴影和描边才出得来。
// 用法和 model-viewer 对得上（make3d 两种都建）：src、auto-rotate、disable-pan；load、progress（detail.totalProgress）、error（detail.type）；toBlob()、getCameraOrbit()；另有 root3d、repaint()（开关部件、素模用）、clay（素模，拆掉前换回原来的材质）。
// 不动就不画；挪到画面外也不画。拿掉就把显卡上的东西都还回去。普通脚本，vendor/three-vrm.min.js 用到时才加载（model3d.js 的 loadViewer3d，读好了再登记这个元素）。
'use strict';

function defineVrmView() {
  class VrmView extends HTMLElement {
    static observedAttributes = ['auto-rotate', 'disable-pan'];
    connectedCallback() {
      clearTimeout(this._bye);
      if (this._three) return this._wake();
      if (!this._started) { this._started = true; this._start(); }
    }
    disconnectedCallback() { cancelAnimationFrame(this._raf); this._raf = 0; this._bye = setTimeout(() => { if (!this.isConnected) this._drop(); }, 0); } // 只是挪个位置的不拆
    attributeChangedCallback() {
      const t = this._three;
      if (!t) return;
      t.ctl.autoRotate = this.hasAttribute('auto-rotate'); t.ctl.enablePan = !this.hasAttribute('disable-pan');
      this._wake();
    }
    async _start() {
      const K = VrmKit, say = (type, detail) => this.dispatchEvent(new CustomEvent(type, { detail }));
      try {
        const loader = new K.GLTFLoader().setMeshoptDecoder(K.MeshoptDecoder);
        loader.register(p => new K.VRMLoaderPlugin(p));
        const gltf = await loader.loadAsync(this.getAttribute('src'), e => { if (e.total) say('progress', { totalProgress: e.loaded / e.total * 0.9 }); });
        const vrm = gltf.userData.vrm, free = () => K.VRMUtils.deepDispose(gltf.scene);
        if (!this.isConnected) return free();
        if (vrm) { K.VRMUtils.rotateVRM0(vrm); vrm.update(0); }
        const scene = new K.Scene(), camera = new K.PerspectiveCamera(28, 1, 0.01, 100), root = vrm?.scene || gltf.scene;
        root.traverse(o => { o.frustumCulled = false; });
        const key = new K.DirectionalLight(0xffffff, Math.PI * 0.85); key.position.set(-1, 1.2, 0.7); // 灯在镜头左上方、跟着镜头走：转到哪一面都有亮面和暗面
        camera.add(key, key.target); key.target.position.set(0, 0, 0);
        scene.add(root, camera, new K.AmbientLight(0xffffff, Math.PI * 0.15));
        const gl = new K.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
        const ctl = new K.OrbitControls(camera, gl.domElement);
        ctl.enableDamping = true; ctl.autoRotateSpeed = -1.5; ctl.addEventListener('change', () => this._wake());
        gl.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
        this._three = { gl, scene, camera, ctl, free, root, box: new K.Box3().setFromObject(root) };
        this.replaceChildren(gl.domElement);
        this._size = new ResizeObserver(() => this._fit()); this._size.observe(this);
        this._eye = new IntersectionObserver(l => { this._off = !l.at(-1).isIntersecting; this._wake(); }); this._eye.observe(this);
        this._fit(true);
        await gl.compileAsync(scene, camera);
        if (!this._three) return;
        this._paint(); // 贴图在这里传给显卡，先读好的换上来就不卡
        this.attributeChangedCallback();
        say('progress', { totalProgress: 1 }); say('load', {});
      } catch (e) { console.warn('VRM 预览：', e); this._drop(); say('error', { type: 'loadfailure', sourceError: e }); }
    }
    // 按画面大小摆镜头：整个人放得下，留一点边
    _fit(first) {
      const t = this._three, w = this.clientWidth, h = this.clientHeight;
      if (!t || !w || !h) return;
      t.gl.setPixelRatio(Math.min(devicePixelRatio, 2)); t.gl.setSize(w, h, false);
      t.camera.aspect = w / h;
      const s = t.box.getSize(new VrmKit.Vector3()), c = t.box.getCenter(new VrmKit.Vector3()), k = Math.tan(t.camera.fov * Math.PI / 360);
      const d = Math.max(s.y / 2 / k, Math.hypot(s.x, s.z) / 2 / k / t.camera.aspect) * 1.1 + Math.max(s.z, Math.min(s.x, s.y * 0.35)) / 2, was = this._far;
      this._far = d;
      if (first || !was) { t.ctl.target.copy(c); t.camera.position.set(c.x, c.y, c.z + d); }
      else t.camera.position.sub(t.ctl.target).multiplyScalar(d / was).add(t.ctl.target); // 窗口变了：保持用户转到的角度和缩放
      t.camera.near = d / 100; t.camera.far = d * 20; t.ctl.minDistance = d * 0.12; t.ctl.maxDistance = d * 3;
      t.camera.updateProjectionMatrix(); t.ctl.update();
      this._paint(); this._wake();
    }
    _paint() { const t = this._three; if (t) t.gl.render(t.scene, t.camera); }
    _wake() {
      if (this._raf || this._off || !this._three || !this.isConnected) return;
      let last = performance.now();
      const step = now => {
        if (this._off || !this._three) { this._raf = 0; return; }
        const moved = this._three.ctl.update(Math.min(0.1, (now - last) / 1000)); last = now; // 这里会触发 change、再叫 _wake：_raf 先留着，免得排出两串
        this._paint();
        this._raf = moved || this._three.ctl.autoRotate ? requestAnimationFrame(step) : 0;
      };
      this._raf = requestAnimationFrame(step);
    }
    _drop() {
      cancelAnimationFrame(this._raf); this._raf = 0;
      this._size?.disconnect(); this._eye?.disconnect();
      const t = this._three; this._three = null; this._started = false; this.clay?.show(false); this.clay = null;
      if (t) { t.ctl.dispose(); t.free(); t.gl.dispose(); t.gl.forceContextLoss(); t.gl.domElement.remove(); }
    }
    get root3d() { return this._three?.root || null; }
    repaint() { this._paint(); } // 藏了、露出了部件
    getCameraOrbit() { const t = this._three; return t ? { theta: t.ctl.getAzimuthalAngle(), phi: t.ctl.getPolarAngle(), radius: t.ctl.getDistance() } : { theta: 0, phi: 0, radius: 0 }; }
    toBlob({ mimeType = 'image/png' } = {}) { this._paint(); return new Promise((ok, no) => this._three ? this._three.gl.domElement.toBlob(b => b ? ok(b) : no(new Error('截图失败')), mimeType) : no(new Error('还没读好'))); }
  }
  if (!customElements.get('vrm-view')) customElements.define('vrm-view', VrmView);
}
