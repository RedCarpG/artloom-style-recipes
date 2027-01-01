// 3D 对比：上一版怎么认、部件照节点名认和一起开关、上色的算法；窗口里并排、叠放、找不同、辅助线、换版本、坏文件、不动不画、切走不画、换了几次显存还得回来
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { ROOT, FIXTURE, startServer } from './helpers.mjs';
import { makeGlb, makeVrm } from './glb.mjs';

// ---------- 只算、不碰页面的 ----------
const ctx = vm.createContext({ onPageSight() {}, canView3d: f => /\.(glb|vrm)$/i.test(f) });
for (const [f, names] of [['surface-shift.js', 'shiftSurface, surfaceShift'], ['model-looks.js', 'findLooks, followLooks, mergeLooks, looksShow, looksShown'], ['compare3d-marks.js', 'c3Gap, c3HeatLimit'], ['compare3d.js', 'c3Prev, c3Sort']])
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8') + `\nObject.assign(globalThis, { ${names} });`, ctx);
const plain = x => JSON.parse(JSON.stringify(x)), near = (a, b, d = 1e-6) => assert.ok(Math.abs(a - b) < d, `${a} ≠ ${b}`);

// 铺在 z = height 的一块布，n×n 格，x、y 各从 0 到 size
function sheet(size, n, height) {
  const out = [], p = (i, j) => [i / n * size, j / n * size, height(i / n * size, j / n * size)];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push(...p(i, j), ...p(i + 1, j), ...p(i, j + 1), ...p(i + 1, j), ...p(i + 1, j + 1), ...p(i, j + 1));
  return new Float32Array(out);
}
const limit = 0.005, shiftOf = (points, t) => ctx.surfaceShift(new Float32Array(points), ctx.shiftSurface(new Float32Array(t), limit));

test('上色：点数不一样的同一个表面是 0；挪了多少就是多少，超过上限算上限', () => {
  assert.ok(Math.max(...shiftOf(sheet(.05, 7, () => 0), sheet(.05, 11, () => 0))) < 1e-6);
  const [a, b, c, d] = shiftOf([.02, .021, .003, .02, .02, -.0012, .02, .02, .02, 9, 9, 9], sheet(.05, 11, () => 0));
  near(a, .003); near(b, .0012); near(c, limit); near(d, limit);
});
test('上色：很大的三角形、边外面的点、压扁的三角形', () => {
  const [a, b] = shiftOf([.5, .5, .002, .5, -.004, 0], [0, 0, 0, 2, 0, 0, 0, 2, 0]);
  near(a, .002); near(b, .004);
  const p = [0, 0, 0], q = [.01, 0, 0];
  for (const t of [[p, p, q], [p, q, q], [p, q, p], [p, p, p]]) near(shiftOf([.005, .002, 0], t.flat())[0], t.includes(q) ? .002 : limit);
});
test('上色：和一个个三角形硬比的结果一样', () => {
  const t = sheet(.03, 9, (x, y) => .002 * Math.sin(x * 300) * Math.cos(y * 200)), points = sheet(.03, 5, x => .0025 * Math.cos(x * 250));
  const fast = shiftOf(points, t), slow = new Float32Array(fast.length).fill(limit);
  for (let o = 0; o < t.length; o += 9) shiftOf(points, t.slice(o, o + 9)).forEach((d, i) => { slow[i] = Math.min(slow[i], d); });
  fast.forEach((d, i) => near(d, slow[i], 1e-7));
});

// raw 是 glTF 里的名字；null 是 three.js 拆出来的、没有原名的
const node = (raw, isMesh = false, ...children) => ({ name: raw?.replace(/\./g, '') ?? 'x_1', visible: true, isMesh, userData: raw ? { name: raw } : {}, children });
const model = (...names) => ctx.findLooks(node('root', false, ...names.map(n => node(n, true))));
const words = looks => plain(looks.map(g => [g.title, g.parts.map(p => p.label)])), on = looks => plain(looks.flatMap(g => g.parts.filter(ctx.looksShown).map(p => p.name)));
test('部件：照节点名分妆容、服装、部件；几个网格算一层，.001 并进同一层，几种材质不单独列', () => {
  assert.deepEqual(words(model('body', 'makeup_lipstick', 'makeup_eyeliner', 'outfit_default_top', 'outfit_summer_dress', 'hair')), [['妆容', ['眼线', '口红']], ['服装', ['上衣']], ['服装 · summer', ['连衣裙']], ['部件', ['身体', '头发']]]);
  const blush = ctx.findLooks(node('root', false, node('makeup_blush', false, node('left', true), node('right', true)), node('makeup_blush.001', true)));
  assert.deepEqual(words(blush), [['妆容', ['腮红']]]); assert.equal(blush[0].parts[0].nodes.length, 2);
  assert.deepEqual(words(ctx.findLooks(node('root', false, node('Chair', false, node(null, true), node(null, true)), node('face', true, node('makeup_eyeshadow', true))))), [['妆容', ['眼影']], ['部件', ['Chair', '脸']]]);
});
test('部件：两边同名的合成一项一起开关；换上来的照原来的，多出来的妆在全关时也关', () => {
  const l = model('face', 'makeup_blush', 'hair'), r = model('face', 'makeup_blush.001', 'makeup_eyeliner'), both = ctx.mergeLooks(l, r);
  assert.deepEqual(plain(both.map(g => g.parts.map(p => [p.name, p.only]))), [[['makeup_blush', null], ['makeup_eyeliner', 1]], [['face', null], ['hair', 0]]]);
  ctx.looksShow(both[0].parts, false);
  assert.deepEqual([on(l), on(r)], [['face', 'hair'], ['face']]);
  const next = model('face', 'hair', 'makeup_lipstick', 'outfit_default_top');
  ctx.followLooks(both, next);
  assert.deepEqual(on(next), ['outfit_default_top', 'face', 'hair']);
});
test('上一版：先看序号再看时间；没有序号的取时间上的前一个；没有就不给', () => {
  const it = (name, at, o) => ({ file: `drafts/p/${name}`, at: `2026-12-01T${at}:00Z`, type: '3d', discarded: null, ...o });
  const l = [it('Mika-001-起稿.glb', '08:00'), it('Mika-003-头发.glb', '12:20'), it('Mika-004-新头发.glb', '12:10'), it('Mika-005-弃用的.glb', '12:30', { discarded: {} }), it('Mika-006-额头.glb', '12:40'), it('Other-005-x.glb', '12:35'), it('tripo_20261201-014954.glb', '12:15'), it('a.fbx', '12:14'), it('pic.png', '12:14', { type: 'image' })];
  const prev = i => ctx.c3Prev(l, l[i])?.file.split('/').pop();
  assert.equal(prev(2), 'Mika-003-头发.glb', '003 的时间更晚也是上一版');
  assert.equal(prev(4), 'Mika-004-新头发.glb', '弃用的不算');
  assert.equal(prev(0), undefined); assert.equal(prev(6), 'Mika-004-新头发.glb');
  assert.deepEqual(plain(ctx.c3Sort(l.slice(0, 3)).map(x => x.file.slice(14, 17))), ['004', '003', '001']);
});
test('辅助线、上色的单位：毫米、厘米；不像米的不写', () => {
  assert.equal(ctx.c3Gap(1.4062, 1.4033, 1.6), '2.9 毫米'); assert.equal(ctx.c3Gap(1.5, 1.38, 1.6), '12.0 厘米'); assert.equal(ctx.c3Gap(150, 140, 160), '');
  assert.deepEqual(plain(ctx.c3HeatLimit(1.6)), { metres: true, limit: .005 }); near(ctx.c3HeatLimit(160).limit, .5);
});

test('模型名字：去掉出图命令加的时间；没起名的用提示词，绑骨的用原模型的名字', () => {
  const c = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'model3d.js'), 'utf8') + '\nglobalThis.modelName = modelName;', c);
  const n = (file, o) => c.modelName({ file: 'drafts/p/2026-12-01/' + file, prompt: '', ...o });
  assert.equal(n('Mika-002-新脸.glb'), 'Mika-002-新脸'); assert.equal(n('trial-1.vrm', { prompt: '木屋' }), 'trial-1');
  assert.equal(n('mika_base_20261201-195845.glb'), 'mika_base'); assert.equal(n('mika_base_20261201-195845-2.glb'), 'mika_base');
  assert.equal(n('model_20261201-195845.glb', { prompt: ' 木屋\n带烟囱 ' }), '木屋 带烟囱');
  assert.equal(n('rigged_20261201-195845.glb', { rig: { from: { name: 'mika_base_20261201-195845.glb' } } }), 'mika_base · 绑骨');
  assert.equal(n('model_20261201-195845.glb'), '未命名模型'); assert.equal(n('rigged_20261201-195845.glb', { rig: { from: { name: 'model_20261201-195845.glb' } } }), '未命名模型');
});

// ---------- 窗口 ----------
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const D = 'drafts/项目甲/2026-12-01/', PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
// 身体、脸、头发三个方块；脸往前挪 push 米
const person = (push = 0) => makeGlb([.8, .6, .5], { edit: j => { j.nodes = [{ mesh: 0, name: 'body', scale: [.2, .6, .1], translation: [0, .6, 0] }, { mesh: 0, name: 'face', scale: [.1, .12, .1], translation: [0, 1.33, push] }, { mesh: 0, name: 'hair', scale: [.12, .05, .12], translation: [0, 1.5, 0] }]; j.scenes[0].nodes = [0, 1, 2]; } });
let srv, b;
before(async () => {
  srv = await startServer();
  if (!chromium) return;
  const d = path.join(srv.data, D); fs.mkdirSync(d, { recursive: true });
  const put = (n, body, at) => { fs.writeFileSync(path.join(d, n), body); fs.writeFileSync(path.join(d, n.replace(/\.\w+$/, '.json')), JSON.stringify({ createdAt: `2026-12-01T${at}:00.000Z`, prompt: n })); };
  put('Mika-001-起稿.glb', person(), '01:00'); put('Mika-002-脸.glb', person(.003), '03:00'); put('Mika-003-头发.glb', person(.001), '02:00');
  put('Mika-004-坏.glb', person().subarray(0, 900), '04:00'); put('vrm.vrm', makeVrm(), '05:00'); put('pic.png', PNG, '06:00'); put('pic2.png', Buffer.concat([PNG, Buffer.from('2')]), '07:00');
  b = await chromium.launch();
});
after(async () => { await b?.close(); await srv?.stop(); });
const open = async (w = 1360) => { const p = await b.newPage({ viewport: { width: w, height: 850 } }); p.setDefaultTimeout(30000); p.errors = []; p.on('pageerror', e => p.errors.push(e.message)); await p.goto(srv.base + '/#/drafts'); await p.locator('.works-cell').first().waitFor(); return p; };
const cell = (p, n) => p.locator(`.works-cell[data-draft="${D}${n}"]`);
const calm = p => p.waitForFunction(() => c3Ui && c3Ui.sides.every(s => s.scene || /无法/.test(s.msg.textContent)) && !c3Ui.raf);
const names = p => p.locator('.c3-name > span').allTextContents();
const state = p => p.evaluate(() => ({ mixes: c3Ui.mixes, draws: c3Ui.sides.map(s => s.scene?.draws), cam: c3Ui.sides.map(s => s.scene?.orbit.camera.position.toArray()), hair: c3Ui.sides.map(s => s.scene?.root.getObjectByName('hair')?.visible), canvases: document.querySelectorAll('.c3-dlg canvas').length }));
const swap = async (p, i, n) => { await p.click(`[data-c3pick="${i}"]`); await p.click(`[data-c3to="${D}${n}"]`); await p.waitForFunction(([i, f]) => c3Ui.sides[i].it.file === f, [i, D + n]); await calm(p); };

test('多选：两个 3D 能对比，混着图片、只选一个、三个不能，悬停写原因；两张图片照旧', { skip }, async () => {
  const p = await open(), cmp = p.locator('[data-workscmp]'), why = async () => [await cmp.isDisabled(), await cmp.getAttribute('title')];
  await p.click('[data-draftsel="on"]');
  await cell(p, 'Mika-001-起稿.glb').click(); assert.deepEqual(await why(), [true, '请再选 1 个 3D 模型']);
  await cell(p, 'pic.png').click(); assert.match((await why())[1], /不能一起对比/);
  await cell(p, 'pic2.png').click(); assert.equal((await why())[0], true);
  await cell(p, 'Mika-001-起稿.glb').click(); assert.equal((await why())[0], false);
  await cmp.click(); assert.equal(await p.locator('.sbs-cell').count(), 2); await p.click('.sbs-dlg [data-close]');
  for (const n of ['pic.png', 'pic2.png', 'Mika-001-起稿.glb', 'Mika-002-脸.glb', 'Mika-003-头发.glb']) await cell(p, n).click();
  assert.match((await why())[1], /只能对比 2 个/);
  await cell(p, 'Mika-003-头发.glb').click();
  await cmp.click(); await calm(p);
  assert.deepEqual(await names(p), ['Mika-002-脸', 'Mika-001-起稿'], '新的在左边');
  assert.deepEqual(p.errors, []); await p.close();
});

test('和上一版对比：上色量到 3 毫米，去掉部件不算、露出来接着算；叠放、画线、辅助线；不动不画，切走不画', { skip }, async () => {
  const p = await open();
  await cell(p, 'Mika-002-脸.glb').locator('[data-draftinfo]').first().click();
  assert.match(await p.locator('.draft-info .dlg-head b').textContent(), /^Mika-002-脸项目甲 · /, '标题先写模型的名字');
  assert.equal(await cell(p, 'Mika-002-脸.glb').locator('.name-3d').innerText(), 'Mika-002-脸');
  await p.click('[data-prevcmp]'); await calm(p);
  assert.deepEqual(await names(p), ['Mika-002-脸', 'Mika-001-起稿']);
  await p.click('[data-c3parts]');
  await p.locator('.c3-parts label', { hasText: '头发' }).click(); await p.keyboard.press('Escape');
  assert.equal(await p.locator('.c3-dlg').count(), 1, 'Esc 先收单子'); await calm(p);
  assert.deepEqual((await state(p)).hair, [false, false]);
  await p.click('[data-c3mode=diff]'); await calm(p); assert.ok((await state(p)).mixes > 0);
  await p.click('[data-c3mark=heat]');
  await p.locator('[data-c3left]', { hasText: '最大 3.00 毫米' }).waitFor(); await calm(p);
  const sizes = () => p.evaluate(() => Object.fromEntries([...c3Ui.heat.done].map(([m, x]) => [m.name, Math.round(x * 1e5) / 100])));
  assert.deepEqual(await sizes(), { body: 0, face: 3 });
  await p.click('[data-c3parts]'); await p.locator('.c3-parts label', { hasText: '头发' }).click(); await p.keyboard.press('Escape');
  await p.waitForFunction(() => c3Ui.heat.done.size === 3);
  await p.click('[data-c3mode=blend]'); await p.click('[data-c3guides]'); await calm(p);
  const box = await p.locator('.c3-stage').first().boundingBox(), tap = (x, y) => p.mouse.click(box.x + box.width * x, box.y + box.height * y);
  await tap(.5, .4); await tap(.5, .6); await p.locator('.c3-guides b').first().waitFor({ state: 'attached' });
  assert.equal(await p.locator('.c3-stage:first-child .c3-guides .h:not(.ghost)').count(), 2);
  await tap(.5, .6); await p.waitForFunction(() => document.querySelectorAll('.c3-stage:first-child .c3-guides .h:not(.ghost)').length === 1);
  await p.click('[data-c3flip]'); await p.locator('.c3-foot.resting').waitFor(); const first = await p.locator('.c3-foot.resting').getAttribute('data-c3foot');
  await p.locator(`.c3-foot.resting:not([data-c3foot="${first}"])`).waitFor();
  await p.locator('[data-c3amount]').fill('30'); assert.equal(await p.locator('[data-c3flip]').getAttribute('aria-pressed'), 'false', '拖滑杆就停');
  await calm(p);
  const was = await state(p); await p.mouse.move(box.x + 50, box.y + 50); await p.mouse.move(box.x + 90, box.y + 80); await p.waitForTimeout(400);
  assert.deepEqual(await state(p), was, '不动就不画');
  await p.evaluate(() => { pageOffView = true; c3Ui.sides[0].scene.orbit.look({ angle: 'side' }); c3Ui.wake(); }); await p.waitForTimeout(300);
  assert.deepEqual((await state(p)).draws, was.draws, '切走了不画');
  await p.evaluate(() => { pageOffView = false; pageSightTell(); }); await p.waitForFunction(n => c3Ui.sides[0].scene.draws > n, was.draws[0]);
  await p.click('.c3-dlg [data-close]'); await p.waitForFunction(() => !c3Ui);
  assert.deepEqual(p.errors, []); await p.close();
});

test('换版本：另一边和镜头不动，部件照原来的；坏文件写原因、能再换；VRM 也能比；换几次画布不变多；弃用关掉后列表跟上', { skip }, async () => {
  const p = await open(1360);
  await p.evaluate(f => { sbs3d(f); }, [D + 'Mika-002-脸.glb', D + 'Mika-001-起稿.glb']); await calm(p);
  await p.click('[data-c3parts]'); await p.locator('.c3-parts label', { hasText: '头发' }).click(); await p.keyboard.press('Escape');
  await p.click('[data-c3range=face]'); await p.click('[data-c3angle=oblique]'); await calm(p);
  const was = await state(p), same = (a, b) => a.forEach((x, i) => near(x, b[i], 1e-3));
  await swap(p, 0, 'Mika-003-头发.glb');
  let now = await state(p);
  assert.equal(now.draws[1], was.draws[1], '另一边没重画'); same(now.cam[1], was.cam[1]); same(now.cam[0], was.cam[0]); assert.deepEqual(now.hair, [false, false]);
  await swap(p, 1, 'Mika-004-坏.glb');
  assert.match(await p.locator('.c3-msg').nth(1).textContent(), /^无法显示此模型：文件已损坏/);
  assert.equal(await p.locator('[data-c3mode=diff]').isDisabled(), true);
  await swap(p, 1, 'vrm.vrm'); assert.equal(await p.evaluate(() => !!c3Ui.sides[1].scene.vrm), true);
  await p.click('[data-c3mode=diff]'); await calm(p);
  for (const n of ['Mika-001-起稿.glb', 'Mika-002-脸.glb', 'Mika-001-起稿.glb']) await swap(p, 1, n);
  assert.equal((await state(p)).canvases, 3, '两边各一块，加合成的一块');
  await p.click('[data-c3bad="1"]'); await p.locator('.c3-foot.off').waitFor();
  await p.click('.c3-dlg [data-close]'); await cell(p, 'Mika-001-起稿.glb').waitFor({ state: 'detached' });
  assert.deepEqual(p.errors, []); await p.close();
});

test('不是同一个身体的：按头顶和头宽对齐，脸长的差别还在；右边点的一点能换到左边', { skip }, async () => {
  const p = await open();
  await p.evaluate(() => loadViewer3d('x.vrm'));
  const r = await p.evaluate(() => {
    const K = VrmKit, V = (x, y, z) => new K.Vector3(x, y, z), make = (h, y, height, width) => { const o = new C3Orbit(document.createElement('canvas'), new K.Box3(V(-.3, 0, -.1), V(.3, h, .1)), () => ({ center: V(0, y, 0), height, width })); o.alignHeads = true; return o; };
    const at = (o, x, y) => V(x, y, 0).project(o.camera), a = make(1.6, 1.5, .2, .15), b = make(1.2, 1.1, .18, .12);
    a.look({ range: 'face' }); b.follow(a);
    const out = { top: [at(b, 0, 1.19).y, at(a, 0, 1.6).y], wide: [at(b, .06, 1.19).x, at(a, .075, 1.6).x], chin: at(a, 0, 1.4).y - at(b, 0, 1.01).y };
    b.look({ range: 'face', angle: 'side' }); a.follow(b); out.back = [at(b, 0, 1.19).y, at(a, 0, 1.6).y];
    a.look({ range: 'face', angle: 'oblique' }); b.follow(a);
    const q = V(.03, 1.1, .05); out.point = [c3ToLeft(q, b, a).project(a.camera).y, q.clone().project(b.camera).y];
    return out;
  });
  for (const k of ['top', 'wide', 'back', 'point']) near(...r[k], 1e-3);
  assert.ok(r.chin > .01, '脸长不一样看得出来');
  await p.close();
});

test('看法：两边一起变灰、一起恢复；上色时左边交给上色，换上来的也是灰的', { skip }, async () => {
  const p = await open(), look = () => p.evaluate(() => c3Ui.sides.map(s => { const m = s.scene.root.getObjectByName('face').material; return m.isShaderMaterial ? m.uniforms.shift || m.uniforms.limit ? 'heat' : 'clay' : 'own'; }));
  await p.evaluate(f => { sbs3d(f); }, [D + 'Mika-002-脸.glb', D + 'Mika-001-起稿.glb']); await calm(p);
  assert.deepEqual(await look(), ['own', 'own']);
  await p.click('[data-c3look=clay]'); await calm(p); assert.deepEqual(await look(), ['clay', 'clay']); assert.equal(await p.getAttribute('[data-c3look=clay]', 'aria-pressed'), 'true');
  await swap(p, 1, 'Mika-003-头发.glb'); assert.deepEqual(await look(), ['clay', 'clay']);
  await p.click('[data-c3mode=diff]'); await p.click('[data-c3mark=heat]'); await calm(p); assert.deepEqual(await look(), ['heat', 'clay']); assert.equal(await p.isDisabled('[data-c3look=clay]'), true);
  await p.click('[data-c3mark=line]'); await calm(p); assert.deepEqual(await look(), ['clay', 'clay']);
  // 线框是面加线两种材质；打光才有滑杆，两边一起转
  await p.click('[data-c3look=wire]'); await calm(p); assert.deepEqual(await p.evaluate(() => c3Ui.sides.map(s => s.scene.root.getObjectByName('face').material.length)), [2, 2]); assert.equal(await p.isVisible('[data-c3beam]'), false);
  await p.click('[data-c3look=shape]'); await calm(p); assert.equal(await p.locator('.c3-dlg.paper').count(), 1);
  await p.click('[data-c3look=light]'); await p.locator('[data-c3beam] input').fill('90'); await calm(p); assert.deepEqual(await p.evaluate(() => c3Ui.sides.map(s => Math.round(s.scene.clay.beam.value[0]))), [1, 1]);
  await p.click('[data-c3look=""]'); await calm(p); assert.deepEqual(await look(), ['own', 'own']);
  assert.deepEqual(p.errors, []); await p.close();
});

test('手机宽度：按钮、画面都在窗口里，不横着滚', { skip }, async () => {
  const p = await open(390);
  await p.evaluate(f => { sbs3d(f); }, [D + 'Mika-002-脸.glb', D + 'vrm.vrm']); await calm(p);
  for (const m of ['side', 'blend', 'diff']) {
    await p.click(`[data-c3mode=${m}]`);
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.c3-dlg button, .c3-stage')].filter(e => e.offsetParent).filter(e => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1; }).map(e => e.textContent)), []);
  }
  assert.deepEqual(p.errors, []); await p.close();
});
