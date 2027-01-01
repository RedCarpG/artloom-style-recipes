// 「放映」样式的两页（cinema.js / cinema.css、create.js、drafts.js）：设置收成一行和面板、配方小图条；作品按类别成排、几个条件叠着筛、详情只在那一排里翻；列表是海报墙，详情页顶上是大图。
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { RECIPE, startServer } from './helpers.mjs';
import { makeGlb, makeVrm } from './glb.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
let srv, b;
before(async () => {
  if (skip) return;
  srv = await startServer(); b = await chromium.launch();
  const png = fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png')), dir = path.join(srv.data, 'drafts', 'ArtLoom', 'cine');
  fs.mkdirSync(dir, { recursive: true });
  const put = (n, o) => { fs.writeFileSync(path.join(dir, n + '.png'), Buffer.concat([png, Buffer.from(n)])); fs.writeFileSync(path.join(dir, n + '.json'), JSON.stringify({ createdAt: `2026-12-0${o.d}T10:00:00.000Z`, prompt: '画面 ' + n, model: 'qwen-image', from: 'ArtLoom', ...o })); };
  put('a', { d: 1, characters: ['Cirra'] }); put('b', { d: 2, characters: ['Cirra'], recipe: { id: RECIPE, version: 'v2' } }); put('c', { d: 3, characters: [] }); put('e', { d: 4, characters: ['Cirra'], model: 'jimeng' });
});
after(async () => { await b?.close(); await srv?.stop(); });
const open = async (hash, width = 1440) => { const p = await b.newPage({ viewport: { width, height: 844 } }); p.setDefaultTimeout(15000); p.errors = []; p.on('pageerror', e => p.errors.push(e.message)); await p.goto(srv.base + '/' + hash); return p; };
const fits = p => p.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth); // 刚改完窗口大小，等排好

test('创作页：点小图换配方；点比例的框就改，和配方不同的变黄，能改回；手机上设置在底部面板', { skip }, async () => {
  const p = await open('#/create');
  await p.waitForFunction(() => createUi.ready);
  await p.click(`[data-recipe="${RECIPE}"]`);
  await p.waitForFunction(() => createUi.plan && document.querySelector('[data-createrecipe]').value);
  assert.equal(await p.locator('[data-createsum] .changed').count(), 0);
  const was = await p.evaluate(() => createUi.bar.ratio);
  assert.equal(await p.isVisible('#create-pane'), false, '设置平时收着');
  assert.ok(await p.evaluate(() => document.documentElement.scrollHeight <= innerHeight), '一屏放下，没有滚动条');
  await p.click('[data-createsum] [data-pane=ratio]');
  await p.keyboard.press('Escape');
  await p.locator('.sum-pop').waitFor({ state: 'hidden' });
  await p.click('[data-createsum] [data-pane=ratio]');
  await p.click('.sum-pop [data-opt="1:1"]');
  await p.locator('.sum-pop').waitFor({ state: 'hidden' });
  assert.equal(await p.evaluate(() => createUi.bar.ratio), '1:1');
  await p.locator('[data-createsum] .changed', { hasText: '1:1' }).waitFor();
  await p.waitForFunction(() => document.activeElement?.dataset.pane === 'ratio'); // 键盘焦点回到点的那一项
  await p.click('.sum-all');
  await p.click('[data-dbreset]');
  assert.equal(await p.evaluate(() => createUi.bar.ratio), was);
  await p.click('#create-pane [data-paneclose]');
  await p.locator('#create-pane').waitFor({ state: 'hidden' });
  await p.reload(); await p.waitForFunction(() => createUi.ready);
  assert.equal(await p.isVisible('#create-pane'), false, '记住收起了');
  await p.setViewportSize({ width: 390, height: 844 }); await p.reload(); await p.waitForFunction(() => createUi.ready);
  await p.click('[data-createsum] [data-pane=count]');
  await p.click('.sum-pop [data-opt="2"]');
  assert.match(await p.innerText('[data-createsum]'), /×2/);
  await fits(p); // 不横向溢出
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('作品页：按角色成排，从一排里点开只在那一排翻；条件能叠加、能逐个去掉；只看收藏', { skip }, async () => {
  const p = await open('#/drafts'), n = () => p.locator('.works-cell').count();
  await p.click('[data-worksview=who]');
  assert.deepEqual(await p.$$eval('.proj-card b', l => l.map(e => e.textContent)), ['Cirra', '未指定角色']);
  await p.locator('.lane').first().locator('.works-img').first().click();
  assert.equal(await p.locator('.info-strip button').count(), 3, '只有 Cirra 这一排的三件');
  await p.keyboard.press('ArrowRight');
  await p.locator('.draft-prompt', { hasText: '画面 b' }).waitFor();
  await p.keyboard.press('f');
  await p.locator('[data-infofav][aria-pressed=true]').waitFor();
  await p.click('.draft-info [data-close]');
  await p.click('[data-rowopen=Cirra]');
  assert.equal(await n(), 3);
  await p.click('[data-facet=place][data-v="本机"]');
  assert.equal(await n(), 2);
  await p.click(`[data-facet=recipe][data-v="${RECIPE}"]`);
  assert.equal(await n(), 1);
  await p.click('[data-facetoff=place]'); await p.click('[data-facetoff=recipe]');
  assert.equal(await n(), 3);
  await p.click('[data-worksonlyfav]');
  assert.equal(await n(), 1);
  await p.click('.works-bar [data-worksclear]');
  assert.equal(await p.locator('.proj-card').count(), 2, '回到成排');
  await p.setViewportSize({ width: 390, height: 844 });
  await fits(p); // 不横向溢出
  // 铺满窗口的排法只在这两页
  assert.ok(await p.evaluate(() => document.documentElement.classList.contains('cine')));
  await p.evaluate(() => { location.hash = '#/recipes'; });
  await p.waitForFunction(() => !document.documentElement.classList.contains('cine'));
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('配方、角色是海报墙，详情页顶上有大图；版本按钮垫着图；往下翻标题行贴住才有底色；手机不横向溢出', { skip }, async () => {
  const p = await open('#/recipes', 390);
  await p.locator('.card.poster .title').first().waitFor();
  await fits(p);
  await p.click(`.card.poster[href$="${RECIPE}"]`);
  await p.locator('.hero.ready').waitFor({ state: 'attached' });
  assert.ok(await p.locator('.versions [data-version][style*="--shot"]').count() > 0);
  await fits(p);
  assert.equal(await p.locator('.rhead.stuck').count(), 0);
  await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await p.locator('.rhead.stuck').waitFor();
  assert.notEqual(await p.evaluate(() => getComputedStyle(document.querySelector('.rhead')).backgroundColor), 'rgba(0, 0, 0, 0)');
  await p.goto(srv.base + '/#/character/Cirra');
  await p.locator('.hero.ready').waitFor({ state: 'attached' });
  await fits(p);
  await p.goto(srv.base + '/#/models');
  await p.locator('#ml-use .mdl').first().waitFor();
  await fits(p);
  // 认得出的服务放它的标志，图要真的加载出来
  await p.waitForFunction(() => { const l = [...document.querySelectorAll('#ml-use img[src^="brands/"]')]; return l.length > 3 && l.every(i => i.complete && i.naturalWidth); });
  // 一家在线服务点开看它的模型，再点收起；标签切到别的页
  const svc = p.locator('#ml-use button.mdl-link').first();
  await svc.click(); await p.locator('.mdl-more .mdl-sub').first().waitFor();
  await svc.click(); await p.locator('.mdl-more').waitFor({ state: 'detached' });
  await p.addStyleTag({ content: '.ml-tabs button { letter-spacing: 2px; }' }); // 字宽的电脑上标签放不下，也只在标签条里滚
  await p.click('[data-mltab=comfy]');
  assert.ok(await p.locator('[data-mlsec=comfy]').isVisible() && !await p.locator('#ml-use').isVisible());
  await fits(p);
  await p.evaluate(() => { const r = LIB.recipes.find(r => !isConvert(r) && r.versions.length > 1) || LIB.recipes[0]; location.hash = diffHash(r.id, r.versions[0].id, r.versions.at(-1).id); });
  await p.locator('.d-cols').first().waitFor();
  await fits(p);
  await p.goto(srv.base + '/#/recipe/mei-zhege');
  await p.locator('.empty-state a[href="#/recipes"]').waitFor();
  await fits(p);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('创作页：大图在收藏的和高分的图里轮播，能暂停，弃用的不放；点主画面左右切换，不弹窗口；作品详情里点图就地放大，Esc 先还原', { skip }, async () => {
  const p = await open('#/drafts');
  await p.waitForFunction(() => LIB); // 资料读完才能收藏
  await p.evaluate(async () => { for (const n of ['a', 'b', 'c']) if (!FAV.has(`drafts/ArtLoom/cine/${n}.png`)) await setFav(`drafts/ArtLoom/cine/${n}.png`, true); await api('POST', '/api/drafts/discard', { files: ['drafts/ArtLoom/cine/c.png'], on: true, reason: '试' }); });
  await p.goto(srv.base + '/#/create'); await p.reload(); await p.waitForFunction(() => createUi.ready);
  const rels = await p.evaluate(() => createShow().map(x => x.rel));
  assert.ok(rels.includes('drafts/ArtLoom/cine/a.png') && rels.includes('drafts/ArtLoom/cine/b.png') && !rels.includes('drafts/ArtLoom/cine/c.png'), String(rels));
  await p.click(`[data-showto="${rels.indexOf('drafts/ArtLoom/cine/a.png')}"]`);
  await p.click('[data-showplay]');
  assert.equal(await p.getAttribute('[data-showplay]', 'aria-label'), '继续轮播');
  const at = () => p.evaluate(() => createUi.show), n = rels.length, was = await at();
  await p.locator('.stage').click({ position: { x: 1200, y: 250 } });
  assert.equal(await at(), (was + 1) % n, '点右边是下一张');
  await p.locator('.stage').click({ position: { x: 300, y: 250 } });
  assert.equal(await at(), was, '点左边是上一张');
  await p.click('[data-stagenav="1"]');
  assert.equal(await at(), (was + 1) % n);
  await p.click('[data-createsum] [data-pane=ratio]');
  await p.locator('.stage').click({ position: { x: 1200, y: 250 } });
  assert.equal(await at(), (was + 1) % n, '收起选项的那一下不换图');
  assert.equal(await p.locator('dialog[open]').count(), 0, '不弹窗口');
  // 最近作品：移上去就展开，那一叠自己不动，移到「全部作品」上还开着、点得到
  await p.hover('[data-recentbtn]');
  await p.locator('.recent-shelf').waitFor();
  await p.waitForTimeout(300); // 等展开动画放完
  const spot = await p.locator('.recent-all').boundingBox();
  await p.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2, { steps: 12 });
  await p.waitForTimeout(500);
  assert.ok(await p.locator('.recent-all').isVisible());
  assert.deepEqual(await p.locator('.recent-all').boundingBox(), spot, '不跟着鼠标跑');
  await p.locator('[data-recent]').first().click();
  await p.click('.info-stage');
  await p.locator('.info-stage.zoomed').waitFor();
  assert.equal(await p.locator('dialog[open]').count(), 1, '没有再开一层');
  await p.keyboard.press('Escape');
  await p.locator('.info-stage:not(.zoomed)').waitFor();
  assert.equal(await p.locator('dialog[open]').count(), 1);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('作品页按配方看：配方自己的出图也列出来；收入过的、提示词和配方相同的旧作品归到那个配方', { skip }, async () => {
  const p = await open('#/drafts');
  await p.locator('.works-cell').first().waitFor();
  const got = await p.evaluate(id => { const r = byId(LIB.recipes, id), v = r.versions[0], it = o => ({ savedTo: [], recipe: null, prompt: '', ...o });
    return { runs: r.runs.length, kept: draftRecipe(it({ savedTo: [`recipes/${id}/${r.runs[0].id}`] }))?.id, same: draftRecipe(it({ prompt: ' ' + v.prompt + '\n' }))?.id, other: draftRecipe(it({ prompt: '别的' })) }; }, RECIPE);
  assert.deepEqual([got.kept, got.same, got.other], [RECIPE, RECIPE, null]);
  await p.click('[data-worksview=recipe]');
  await p.click(`[data-rowopen="${RECIPE}"]`);
  assert.equal(await p.locator('.run-cell').count(), got.runs);
  await p.locator('.run-cell .works-img').first().press('Enter');
  await p.locator('dialog[open] .viewer').waitFor();
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('创作页 3D：模型直接在主画面上，拖着能转，点画面不换，只有箭头换；前后的先读好；换走就拿掉', { skip }, async () => {
  const dir = path.join(srv.data, 'drafts', 'ArtLoom', 'solid'); fs.mkdirSync(dir, { recursive: true });
  for (const [i, n] of ['m1', 'm2'].entries()) { fs.writeFileSync(path.join(dir, n + '.glb'), makeGlb(i ? [0.9, 0.4, 0.3] : undefined)); fs.writeFileSync(path.join(dir, n + '.json'), JSON.stringify({ createdAt: `2026-12-1${i}T10:00:00.000Z`, kind: '3d', prompt: n, model: 'x', from: 'ArtLoom' })); }
  const p = await b.newPage({ viewport: { width: 960, height: 640 }, reducedMotion: 'reduce' }); p.setDefaultTimeout(60000); p.errors = []; p.on('pageerror', e => p.errors.push(e.message)); // CI 靠 CPU 画，窗口小一点、不自转
  await p.goto(srv.base + '/#/create'); await p.waitForFunction(() => createUi.ready);
  await p.click('[data-createkind="3d"]');
  const on = n => p.waitForFunction(n => { const l = document.querySelectorAll('.stage-3d:not(.parked)'); return l.length === 1 && l[0].src.includes(n) && !document.querySelector('.stage-wait'); }, n);
  await on('m2.glb');
  const orbit = () => p.evaluate(() => document.querySelector('.stage-3d:not(.parked)').getCameraOrbit().theta), from = await orbit();
  await p.mouse.move(600, 260); await p.mouse.down(); await p.mouse.move(700, 260, { steps: 5 }); await p.mouse.up();
  await p.waitForFunction(t => Math.abs(document.querySelector('.stage-3d:not(.parked)').getCameraOrbit().theta - t) > 0.05, from);
  assert.equal(await p.evaluate(() => createUi.show), 0, '拖动不算点');
  await p.mouse.click(700, 200); await p.mouse.click(40, 200);
  assert.equal(await p.evaluate(() => createUi.show), 0, '点画面不换，只有箭头换');
  assert.equal(await p.locator('.stage-poster').count(), 0, '不放预览图');
  await p.waitForFunction(() => document.querySelector('.stage-3d.parked')?._ok); // 下一个已经读好
  const same = await p.evaluateHandle(() => document.querySelector('.stage-3d.parked'));
  await p.click('[data-stagenav="1"]');
  await on('m1.glb');
  assert.ok(await same.evaluate(v => v === document.querySelector('.stage-3d:not(.parked)')), '直接用读好的那个，不重新读');
  assert.equal(await p.locator('dialog[open]').count(), 0);
  await p.click('[data-createkind=image]');
  await p.waitForFunction(() => !document.querySelector('.stage-3d'));
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('VRM 角色：卡通材质的暗面、描边画得出来；能拖着转，没有预览图的补一张，换成图片就拿掉', { skip }, async () => {
  const dir = path.join(srv.data, 'drafts', 'ArtLoom', 'solid'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'v1.vrm'), makeVrm()); fs.writeFileSync(path.join(dir, 'v1.json'), JSON.stringify({ createdAt: '2026-12-20T10:00:00.000Z', kind: '3d', prompt: 'v1', model: 'x', from: 'ArtLoom' }));
  const p = await b.newPage({ viewport: { width: 960, height: 640 }, reducedMotion: 'reduce' }); p.setDefaultTimeout(60000); p.errors = []; p.on('pageerror', e => p.errors.push(e.message));
  await p.goto(srv.base + '/#/create'); await p.waitForFunction(() => createUi.ready);
  await p.click('[data-createkind="3d"]');
  await p.waitForFunction(() => document.querySelector('vrm-view.stage-3d:not(.parked)') && !document.querySelector('.stage-wait'));
  await p.mouse.move(480, 200); await p.mouse.down(); await p.mouse.move(550, 200, { steps: 6 }); await p.mouse.up();
  await p.waitForFunction(() => Math.abs(document.querySelector('vrm-view').getCameraOrbit().theta) > 0.9);
  const seen = await p.evaluate(async () => {
    const im = await createImageBitmap(await document.querySelector('vrm-view').toBlob()), c = new OffscreenCanvas(im.width, im.height).getContext('2d'); c.drawImage(im, 0, 0);
    const d = c.getImageData(0, 0, im.width, im.height).data, n = { light: 0, shade: 0, line: 0 };
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 250) { const [r, g, l] = [d[i], d[i + 1], d[i + 2]]; if (g > 150) n.light++; else if (r > 120 && g < 140) n.shade++; else if (l > 120 && r < 90) n.line++; }
    return n;
  });
  assert.ok(seen.light > 200 && seen.shade > 200 && seen.line > 50, JSON.stringify(seen));
  await p.waitForFunction(() => createShow()[0].it.poster);
  await p.click('[data-createkind=image]');
  await p.waitForFunction(() => !document.querySelector('vrm-view'));
  assert.deepEqual(p.errors, []);
  await p.close();
});
