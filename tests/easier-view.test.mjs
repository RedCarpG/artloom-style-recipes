// 看得更清楚的几处：首页「最近作品」、作品详情左图右字、缩略图大小、已有图时拖放区收成按钮、没出图的版本列别的版本最好的图
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, FIXTURE, RECIPE } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const PNG = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
let srv, b;
before(async () => {
  srv = await startServer();
  if (!chromium) return;
  const put = (day, name, prompt) => { const d = path.join(srv.data, 'drafts', '项目甲', day); fs.mkdirSync(d, { recursive: true }); fs.copyFileSync(PNG, path.join(d, name + '.png')); fs.writeFileSync(path.join(d, name + '.json'), JSON.stringify({ createdAt: `${day}T0${name.length}:00:00.000Z`, prompt })); };
  put('2026-12-01', 'a', '雪地'); put('2026-12-01', 'aa', '雪地'); put('2026-12-02', 'b', '海边');
  // 第一版有一张打过分的图，再加一个还没出图的新版本
  const f = path.join(srv.data, 'recipes', RECIPE, 'recipe.json'), r = JSON.parse(fs.readFileSync(f, 'utf8')), v = r.versions.at(-1);
  r.runs = (r.runs || []).slice(0, 1).map(x => ({ ...x, score: 9 }));
  r.versions.push({ ...structuredClone(v), id: 'v99' });
  fs.writeFileSync(f, JSON.stringify(r));
  b = await chromium.launch();
});
after(async () => { await b?.close(); await srv?.stop(); });
const open = async hash => { const p = await b.newPage({ viewport: { width: 1440, height: 900 } }); p.setDefaultTimeout(20000); p.errors = []; p.on('pageerror', e => p.errors.push(e.message)); await p.goto(srv.base + '/' + hash); return p; };

test('首页列最近作品：一批一格，新的在前，点开是详情', { skip }, async () => {
  const p = await open('#/create');
  await p.locator('[data-recentbtn]').click();
  await p.locator('[data-recent]').first().waitFor();
  assert.deepEqual(await p.locator('[data-recent]').evaluateAll(l => l.map(e => e.dataset.recent.split('/').pop())), ['b.png', 'aa.png']);
  await p.locator('[data-recent]').first().click();
  assert.match(await p.locator('.draft-info .draft-prompt').innerText(), /海边/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('作品页：详情宽屏左图右字、翻页时窗口不变大小；缩略图大小能调、记得住', { skip }, async () => {
  const p = await open('#/drafts');
  await p.locator('.works-img').first().click();
  const box = s => p.locator(s).first().evaluate(e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); });
  const main = await box('.info-main'), side = await box('.info-side'), dlg = await box('dialog[open]');
  assert.ok(side[0] >= main[0] + main[2] && Math.abs(side[1] - main[1]) < 2, '信息在图的右边');
  assert.ok(main[2] > 700 && main[3] > 500, `图够大：${main}`);
  await p.click('.draft-info [data-step="1"]');
  assert.deepEqual(await box('dialog[open]'), dlg);
  await p.setViewportSize({ width: 700, height: 900 });
  assert.ok((await box('.info-side'))[1] >= (await box('.info-main'))[1] + 20, '窄屏上下排');
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.click('.draft-info [data-close]');
  const w = () => p.locator('.works-cell').first().evaluate(e => e.offsetWidth);
  const was = await w();
  await p.locator('[data-workssize]').fill('300');
  assert.ok(await w() > was + 80);
  await p.reload();
  await p.locator('.works-cell').first().waitFor();
  assert.equal(await p.locator('[data-workssize]').inputValue(), '300');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('配方页：没出图的版本列别的版本最好的图，点版本号切过去；有图的版本拖放区收成按钮，拖文件时展开', { skip }, async () => {
  const p = await open('#/recipe/' + encodeURIComponent(RECIPE));
  await p.locator('.other-best figure').first().waitFor();
  const h = () => p.evaluate(() => document.querySelector('#drop').offsetHeight); // 打开时会接连画两遍：找元素和量高度要在同一下，不然量到换下来的那份，是 0
  assert.ok(await h() > 50, '没有图：整块拖放区');
  const ver = await p.locator('.other-best [data-version]').first().getAttribute('data-version');
  await p.locator('.other-best [data-version]').first().click();
  await p.locator(`.versions [data-version="${ver}"].on`).waitFor();
  assert.equal(await p.locator('.other-best').count(), 0);
  assert.ok(await h() < 50, '有图：一个按钮');
  await p.evaluate(() => document.body.classList.add('drag-files'));
  assert.ok(await h() > 50, '拖着文件：展开');
  assert.match(await p.locator('#drop').innerText(), /拖入完成的图片/);
  assert.deepEqual(p.errors, []);
  await p.close();
});
