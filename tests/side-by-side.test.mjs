// 作品挑选：并排对比（几张同步放大）、详情里的按键和尺寸、多选一起收藏和收入配方、手机宽度一行两张
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, FIXTURE, RECIPE } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
let srv, b;
const D = 'drafts/项目甲/2026-12-01/';
before(async () => {
  srv = await startServer();
  if (!chromium) return;
  const d = path.join(srv.data, D); fs.mkdirSync(d, { recursive: true });
  // 每张内容不一样（尾巴多几个字节），收入配方时不算重复；a、b 是一批
  for (const [n, prompt] of [['a', '一批'], ['b', '一批'], ['c', '海边'], ['d', '山顶'], ['e', '雨夜']]) {
    fs.writeFileSync(path.join(d, n + '.png'), Buffer.concat([PNG, Buffer.from(n)]));
    fs.writeFileSync(path.join(d, n + '.json'), JSON.stringify({ createdAt: `2026-12-01T0${'abcde'.indexOf(n) + 1}:00:00.000Z`, prompt }));
  }
  b = await chromium.launch();
});
after(async () => { await b?.close(); await srv?.stop(); });
const open = async (w = 1440) => { const p = await b.newPage({ viewport: { width: w, height: 900 } }); p.setDefaultTimeout(15000); p.errors = []; p.on('pageerror', e => p.errors.push(e.message)); await p.goto(srv.base + '/#/drafts'); await p.locator('.works-cell').first().waitFor(); return p; };
const cell = (p, n) => p.locator(`.works-cell[data-draft="${D}${n}.png"]`);
const bad = n => !!JSON.parse(fs.readFileSync(path.join(srv.data, D, n + '.json'), 'utf8')).discarded;

test('多选对比：不够两张不能点；放大、拖动几张同步；弃用留在原处能恢复；关掉后列表跟上', { skip }, async () => {
  const p = await open();
  await p.click('[data-draftsel="on"]');
  await cell(p, 'c').click();
  assert.equal(await p.locator('[data-workscmp]').isDisabled(), true);
  await cell(p, 'd').click();
  await p.click('[data-workscmp]');
  const tf = () => p.locator('.sbs-stage img').evaluateAll(l => l.map(e => e.style.transform));
  const box = await p.locator('.sbs-stage').first().boundingBox();
  await p.mouse.move(box.x + box.width * .25, box.y + box.height * .25);
  await p.mouse.wheel(0, -800);
  await p.waitForFunction(() => /scale\((?!1\))/.test(document.querySelector('.sbs-stage img').style.transform));
  const z = await tf();
  assert.equal(z[0], z[1]);
  await p.mouse.down(); await p.mouse.move(box.x + box.width * .15, box.y + box.height * .2); await p.mouse.up();
  const m = await tf();
  assert.ok(m[0] === m[1] && m[0] !== z[0], '拖一张，两张一起动');
  await p.click('[data-sbsfit]');
  assert.match((await tf())[0], /scale\(1\)/);
  const one = p.locator(`[data-sbs="${D}d.png"]`);
  await one.locator('[data-sbsbad]').click();
  await p.locator('.sbs-cell.off').waitFor();
  assert.equal(bad('d'), true);
  await one.locator('[data-sbsbad]').click();
  await p.waitForFunction(() => !document.querySelector('.sbs-cell.off'));
  assert.equal(bad('d'), false);
  await one.locator('[data-sbsbad]').click();
  await p.locator('.sbs-cell.off').waitFor();
  await p.click('.sbs-dlg [data-close]');
  await cell(p, 'd').waitFor({ state: 'detached' });
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('详情：写尺寸；F 收藏；X 弃用后接着看下一件；一批能直接对比', { skip }, async () => {
  const p = await open();
  await cell(p, 'e').locator('.works-img').click();
  await p.locator('[data-infosize]', { hasText: '×' }).waitFor();
  await p.keyboard.press('f');
  await p.locator('[data-infofav][aria-pressed="true"]').waitFor();
  await p.keyboard.press('x');
  await p.locator('.draft-info .draft-prompt', { hasText: '海边' }).waitFor(); // d 上一个测试弃用了
  assert.equal(bad('e'), true);
  await p.keyboard.press('ArrowRight');
  await p.click('[data-batchcmp]');
  assert.equal(await p.locator('.sbs-cell').count(), 2);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('多选：一起收藏、一起收入配方；手机宽度一行两张、操作栏一直在', { skip }, async () => {
  const p = await open(390);
  await p.click('[data-draftsel="on"]');
  await cell(p, 'b').click(); await cell(p, 'c').click(); // 一批两张加一张
  await p.click('[data-worksfav]');
  await p.locator('#toast', { hasText: '已收藏 3 张' }).waitFor();
  await p.click('[data-workskeep]');
  await p.locator('dialog[open] select[name=recipe]').selectOption(RECIPE);
  const n = () => JSON.parse(fs.readFileSync(path.join(srv.data, 'recipes', RECIPE, 'recipe.json'), 'utf8')).runs.length, was = n();
  await p.locator('dialog[open] button', { hasText: '收入' }).last().click();
  await p.locator('#toast', { hasText: '3 张' }).filter({ hasText: '已收入' }).waitFor();
  assert.equal(n(), was + 3);
  // 收入后列表会重画：找元素和量样式要在同一下，不然量到换下来的那份，是空的
  assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('.works-bar')).position), 'sticky');
  await p.goto(srv.base + '/#/favorites');
  await p.locator('.refs figure').first().waitFor();
  assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('.refs')).gridTemplateColumns.split(' ').length), 2);
  assert.deepEqual(p.errors, []);
  await p.close();
});
