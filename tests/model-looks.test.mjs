// 单独看一个 3D 模型时的看法（素模、剪影、线框、打光）和「头发」「衣服」开关：照名字和材质认；GLB（model-viewer）、VRM 点了真的藏起来；拆不开的没有开关
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { ROOT, startServer } from './helpers.mjs';
import { makeGlb, makeVrm } from './glb.mjs';

const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'model-looks.js'), 'utf8') + '\nObject.assign(globalThis, { findQuickLooks, lookSort });', ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'clay3d.js'), 'utf8') + '\nObject.assign(globalThis, { Clay3d, clayPaint, clayEye, clayNormals });', ctx);
// 名字 → 一个网格；[名字, 材质…] → 一种材质是一个网格，几种材质照 three.js 拆成一组没有原名的
const mesh = (name, mat = '') => ({ name: name || 'x_1', isMesh: true, userData: name ? { name } : {}, material: { name: mat }, children: [], visible: true });
const scene = (...l) => ({ name: 'scene', userData: {}, children: l.map(x => { const [n, ...m] = [x].flat(); return m.length < 2 ? mesh(n, m[0]) : { name: n, userData: { name: n }, children: m.map(k => mesh('', k)) }; }) });
const found = (...l) => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(ctx.findQuickLooks(scene(...l))).map(([k, v]) => [k, v.map(o => o.userData.name || o.material.name)]))));

test('照约定的名字、中文名字认', () => {
  assert.deepEqual(found(['body', 'body_0', 'shoe', 'shoe_line'], ['face', 'face_scalp', 'lash'], ['hair', 'hair_base', 'hair_shadow'], ['outfit_default_top', 'top', 'top_line'], 'outfit_default_shorts', 'makeup_blush'),
    { hair: ['hair_base', 'hair_shadow'], cloth: ['top', 'top_line', 'outfit_default_shorts'] });
  assert.deepEqual(found('头', '妆_腮红', '睫毛_素颜L', '头发_刘海', '头发_头顶', '身体_皮肤', '衣服_上衣', '衣服_短裤'), { hair: ['头发_刘海', '头发_头顶'], cloth: ['衣服_上衣', '衣服_短裤'] });
});
test('衣服和身体是同一个网格时照材质认（VRoid）；眉毛用头发的材质、内衣、鞋留着', () => {
  const V = s => `N00_000_${s} (Instance)`;
  assert.deepEqual(found(['Face', V('00_FaceBrow_00_FACE'), V('00_Face_00_SKIN')], ['Body', V('00_Body_00_SKIN'), V('00_HairBack_00_HAIR'), V('01_Tops_01_CLOTH'), V('01_Shoes_01_CLOTH')], ['Hair001', V('Hair_00_HAIR')]),
    { hair: [V('00_HairBack_00_HAIR'), 'Hair001'], cloth: [V('01_Tops_01_CLOTH')] });
  assert.deepEqual(found('body', ['eyebrow', 'Hair'], ['Mika_Cos_Bra', 'Mika_Clothes'], ['Mika_Cos_Jacket', 'Mika_Clothes']), { cloth: ['Mika_Cos_Jacket'] });
});
test('拆不开的、整个就是头发的、名字里碰巧有这几个字母的不给', () => {
  for (const l of [['tripo_node_1'], ['hair', ['scalp_cap', 'hair']], ['Chair', 'table_top', 'staircase']]) assert.deepEqual(found(...l), {});
});

test('素模：妆容、描边不画，眼睛、睫毛、头发留着；透明贴图照样裁；关掉换回原来的材质', () => {
  for (const n of ['makeup_blush', 'makeup_eyeliner.001', '妆_腮红', 'top_line', 'N00_Outline (Instance)', 'FaceBlush', 'face_eyes_rim']) assert.equal(ctx.clayPaint(n), true, n);
  for (const n of ['body', 'face', 'hair_shadow', '睫毛_素颜L', 'N00_000_00_EyeIris_00_EYE (Instance)', 'N00_000_00_FaceEyeline_00_FACE', 'waistline', 'Checker', '']) assert.equal(ctx.clayPaint(n), false, n);
  const mat = (name, o) => ({ uuid: name, name, visible: true, opacity: 1, alphaTest: 0, side: 0, ...o });
  const face = mesh('face'), blush = mesh('makeup_blush'), root = { name: 'scene', userData: {}, children: [face, blush] }, was = face.material = [mat('skin'), mat('line', { isOutline: true }), mat('lash', { transparent: true })], own = blush.material = mat('skin');
  const gone = []; class Shader { constructor(o) { Object.assign(this, o); } dispose() { gone.push(this); } }
  const clay = new ctx.Clay3d(root, Shader);
  clay.show('clay'); clay.show('clay');
  assert.deepEqual([...face.material].map(m => [m.visible, m.uniforms.cut.value]), [[true, 0], [false, 0], [true, .5]]); assert.equal(blush.material.visible, false);
  clay.show('');
  assert.equal(face.material, was); assert.equal(blush.material, own); assert.equal(gone.length, 4); assert.equal(clay.view, '');
  // 线框：同一个网格画面和线两遍，换走后 groups、材质、多加的数据都还原
  class Attr { constructor(l, size = 3) { this.l = l; this.count = l.length / size; } getX(i) { return this.l[i * 3]; } getY(i) { return this.l[i * 3 + 1]; } getZ(i) { return this.l[i * 3 + 2]; } }
  const g = { index: null, groups: [], attributes: { position: new Attr([0, 0, 0, 3, 0, 0, 0, 4, 0]), normal: {} }, setAttribute(k, v) { this.attributes[k] = v; }, deleteAttribute(k) { delete this.attributes[k]; }, addGroup(start, count, materialIndex) { this.groups.push({ start, count, materialIndex }); } };
  root.children = [blush]; blush.name = 'body'; blush.userData.name = 'body'; blush.geometry = g;
  const two = new ctx.Clay3d(root, Shader); two.show('wire');
  assert.deepEqual([...blush.material].map(m => !!m.wireframe), [false, true]); assert.deepEqual(g.groups.map(x => x.materialIndex), [0, 1]); assert.deepEqual([...g.attributes.edge.l], [3.5, 4, 4.5]);
  two.show('shape'); assert.equal(blush.material.uniforms.mode.value, 1); assert.equal(g.groups.length, 0); assert.equal('edge' in g.attributes, false);
  two.show(''); assert.equal(blush.material, own); assert.equal(Object.hasOwn(blush, 'onBeforeRender'), false);
});

test('素模：没有法线的现算，缓的接缝抹顺、直角的棱留着；眼睛认得出', () => {
  class Attr { constructor(l) { this.l = l; this.count = l.length / 3; } getX(i) { return this.l[i * 3]; } getY(i) { return this.l[i * 3 + 1]; } getZ(i) { return this.l[i * 3 + 2]; } setXYZ(i, ...v) { v.forEach((x, k) => { this.l[i * 3 + k] = x; }); } }
  // 两个三角形各用各的点，共用一条边（x = 0）；第二个往下折 drop
  const fold = (x, z) => { const p = new Attr([0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, x, 0, z, 0, 1, 0]), one = [0, 0, 1], d = Math.hypot(x, z), two = [-z / d, 0, x / d];
    const box = { min: { x: -1, y: 0, z: Math.min(0, z) }, max: { x: Math.max(0, x), y: 1, z: 0 } };
    const g = { index: null, attributes: { position: p }, boundingBox: box, computeVertexNormals() { this.attributes.normal = new Attr([one, one, one, two, two, two].flat()); } };
    const n = ctx.clayNormals(g); return [0, 3].map(i => [n.getX(i), n.getY(i), n.getZ(i)].map(v => +v.toFixed(3) + 0)); };
  const [a, b] = fold(1, -.3); assert.deepEqual(a, b); assert.ok(a[0] > .1 && a[2] > .9);
  assert.deepEqual(fold(0, -1), [[0, 0, 1], [1, 0, 0]]);
  for (const n of ['eyeball', 'N00_000_00_EyeIris_00_EYE (Instance)', '眼白L']) assert.equal(ctx.clayEye(n), true, n);
  for (const n of ['face_eyes', 'FaceEyelash', 'lash', '眼皮影L', '']) assert.equal(ctx.clayEye(n), false, n);
});

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试', D = 'drafts/项目甲/2026-12-01/';
// 身体在中间，头发在上面，衣服包着身体
const dress = j => { const at = j.nodes.length; j.nodes.push({ mesh: 0, name: 'hair', scale: [.3, .2, .3], translation: [0, 1.4, 0] }, { mesh: 0, name: 'outfit_default_top', scale: [.5, .4, .5] }); j.nodes[0] = { mesh: 0, name: 'body', scale: [.2, 1, .2] }; j.scenes[0].nodes = [...new Set([...j.scenes[0].nodes, at, at + 1])]; };
let srv, b;
before(async () => {
  srv = await startServer();
  if (!chromium) return;
  const d = path.join(srv.data, D); fs.mkdirSync(d, { recursive: true });
  const put = (n, body) => { fs.writeFileSync(path.join(d, n), body); fs.writeFileSync(path.join(d, n.replace(/\.\w+$/, '.json')), JSON.stringify({ createdAt: '2026-12-01T01:00:00.000Z', prompt: n })); };
  put('a.glb', makeGlb([.8, .6, .5], { edit: dress })); put('b.vrm', makeVrm(dress)); put('c.glb', makeGlb());
  b = await chromium.launch();
});
after(async () => { await b?.close(); await srv?.stop(); });

for (const w of [1360, 390]) test(`开关：GLB、VRM 点了画面真的变，再点变回来；拆不开的没有（宽 ${w}）`, { skip }, async () => {
  const p = await b.newPage({ viewport: { width: w, height: 850 }, reducedMotion: 'reduce' }), errors = []; p.setDefaultTimeout(30000); p.on('pageerror', e => errors.push(e.message));
  await p.goto(srv.base + '/#/drafts');
  const show = async n => { await p.locator(`.works-cell[data-draft="${D}${n}"] [data-draftinfo]`).first().click(); await p.waitForSelector('[data-view3d=on]'); };
  // 屏幕上有颜色的点数：素模是灰的，几乎没有
  const vivid = async () => { const png = (await p.locator('.view-3d').screenshot()).toString('base64'); return p.evaluate(async u => {
    const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + u)).blob()), c = new OffscreenCanvas(im.width, im.height).getContext('2d'); c.drawImage(im, 0, 0);
    const d = c.getImageData(0, 0, im.width, im.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 45) n++; return n;
  }, png); };
  // 屏幕上亮的点数（底是深色的）：藏了就变少。照屏幕截，不用 toBlob：机器慢时 model-viewer 降清晰度，toBlob 会裁掉一块
  const solid = async () => { const png = (await p.locator('.view-3d').screenshot()).toString('base64'); return p.evaluate(async u => {
    const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + u)).blob()), c = new OffscreenCanvas(im.width, im.height).getContext('2d');
    c.drawImage(im, 0, 0); return c.getImageData(0, 0, im.width, im.height).data.filter((x, i) => i % 4 === 0 && x > 150).length;
  }, png); };
  const glow = async () => { const png = (await p.locator('.view-3d').screenshot()).toString('base64'); return p.evaluate(async u => { // 整块画面一共多亮
    const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + u)).blob()), c = new OffscreenCanvas(im.width, im.height).getContext('2d'); c.drawImage(im, 0, 0);
    return Math.round(c.getImageData(0, 60, im.width, im.height - 120).data.reduce((n, x, i) => i % 4 ? n : n + x, 0) / 255);
  }, png); };
  const until = async (f, why, count = solid) => { for (let end = Date.now() + 15000; ;) { const n = await count(); if (f(n)) return n; assert.ok(Date.now() < end, `${why}：${n}`); await p.waitForTimeout(100); } };
  for (const n of ['a.glb', 'b.vrm']) {
    await show(n);
    const all = await until(x => x > 5000, '画出来了');
    assert.deepEqual(await p.locator('.look-bar button').allInnerTexts(), ['头发', '衣服']); assert.deepEqual(await p.locator('.view-bar button').allInnerTexts(), ['原样', '素模', '剪影', '线框', '打光']);
    const box = await p.locator('.view-3d').boundingBox();
    for (const s of ['.look-bar', '.view-bar']) { const bar = await p.locator(s).boundingBox(); assert.ok(bar.x >= box.x && bar.x + bar.width <= box.x + box.width && bar.y + bar.height <= box.y + box.height); }
    await p.click('[data-look=cloth]'); const bare = await until(x => x < all * .9, `${n} 藏衣服`);
    assert.equal(await p.getAttribute('[data-look=cloth]', 'aria-pressed'), 'false'); assert.match(await p.getAttribute('[data-look=cloth]', 'title'), /^显示衣服/);
    await p.click('[data-look=hair]'); await until(x => x < bare * .95, `${n} 藏头发`);
    await p.click('[data-look=hair]'); await p.click('[data-look=cloth]'); await until(x => Math.abs(x - all) < all * .03, `${n} 都露出来`);
    const color = await until(x => x > 1000, `${n} 有颜色`, vivid), still = () => p.evaluate(() => document.querySelector('[data-view][aria-pressed=true]').dataset.view);
    await p.click('[data-view=clay]'); await until(x => x < color * .02, `${n} 素模没有颜色`, vivid); assert.equal(await still(), 'clay'); assert.equal(await p.isVisible('.view-bar input'), false);
    const grey = await until(x => x > 1000, `${n} 素模还看得见`); await p.click('[data-look=cloth]'); await until(x => x < grey * .95, `${n} 素模下藏衣服`); await p.click('[data-look=cloth]');
    await p.click('[data-view=shape]'); await until(x => x > all * 1.5, `${n} 剪影是浅底`);
    await p.click('[data-view=wire]'); await until(x => x > 1000 && x < all * 1.5, `${n} 线框回到深底`);
    await p.click('[data-view=""]'); await until(x => Math.abs(x - color) < color * .05, `${n} 颜色回来`, vivid); assert.equal(await still(), '');
    const at = await p.locator('.view-3d').boundingBox(), x = at.x + at.width / 2, y = at.y + at.height / 2; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + 60, y, { steps: 4 }); await p.mouse.up(); // 转一点：正对着的平面，光转到哪都一样亮
    await p.click('[data-view=light]'); const lit = await until(x => x > 1000, `${n} 打光看得见`, glow); await p.locator('.view-bar input').fill('120'); await until(x => Math.abs(x - lit) > lit * .1, `${n} 光转过去`, glow);
    await p.click('.draft-info [data-close]');
  }
  await show('c.glb'); assert.equal(await p.locator('.look-bar').count(), 0); assert.equal(await p.locator('.view-bar button').count(), 5);
  assert.deepEqual(errors, []); await p.close();
});
