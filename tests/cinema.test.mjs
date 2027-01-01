// 「放映」样式的两页（cinema.js / cinema.css、create.js、drafts.js）：设置收成一行和面板、配方小图条；作品按类别成排、几个条件叠着筛、详情只在那一排里翻；列表是海报墙，详情页顶上是大图。
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { RECIPE, startServer } from './helpers.mjs';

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
  await p.click('.opts-ratio [data-opt="1:1"]');
  assert.equal(await p.evaluate(() => createUi.bar.ratio), '1:1');
  await p.locator('[data-createsum] .changed', { hasText: '1:1' }).waitFor();
  await p.waitForFunction(() => document.activeElement?.dataset.opt === '1:1'); // 键盘焦点还在这一项
  await p.click('[data-dbreset]');
  assert.equal(await p.evaluate(() => createUi.bar.ratio), was);
  await p.click('#create-pane [data-paneclose]');
  assert.equal(await p.isVisible('#create-pane'), false);
  await p.reload(); await p.waitForFunction(() => createUi.ready);
  assert.equal(await p.isVisible('#create-pane'), false, '记住收起了');
  await p.setViewportSize({ width: 390, height: 844 }); await p.reload(); await p.waitForFunction(() => createUi.ready);
  await p.click('[data-createsum] [data-pane=count]');
  await p.locator('.opts-count [data-opt="2"]').click();
  await p.click('#create-pane [data-paneclose]');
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
  await p.locator('#ml-use .ml-row').first().waitFor();
  await fits(p);
  assert.deepEqual(p.errors, []);
  await p.close();
});
