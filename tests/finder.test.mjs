// 快速查找（Ctrl+K）和创作页「3D 模型」的登录指引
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
  const d = path.join(srv.data, 'drafts', '项目甲', '2026-12-01'); fs.mkdirSync(d, { recursive: true });
  for (let i = 0; i < 14; i++) { fs.copyFileSync(PNG, path.join(d, `n${i}.png`)); fs.writeFileSync(path.join(d, `n${i}.json`), JSON.stringify({ createdAt: '2026-12-01T01:00:00.000Z', prompt: `雪地 灯塔 第${i}张` })); }
  const f = path.join(srv.data, 'recipes', RECIPE, 'recipe.json'), r = JSON.parse(fs.readFileSync(f, 'utf8')), v = r.versions[0];
  r.versions = [{ ...structuredClone(v), id: 'v1', prompt: '独角鲸跃出海面' }, { ...structuredClone(v), id: 'v2', prompt: '平常的画面' }];
  fs.writeFileSync(f, JSON.stringify(r));
  b = await chromium.launch();
});
after(async () => { await b?.close(); await srv?.stop(); });
const open = async (hash, prep) => { const p = await b.newPage({ viewport: { width: 1440, height: 900 } }); p.setDefaultTimeout(15000); p.errors = []; p.on('pageerror', e => p.errors.push(e.message)); await prep?.(p); await p.goto(srv.base + '/' + hash); await p.locator('#view h1').first().waitFor(); return p; };
const find = async (p, q) => { await p.keyboard.press('Control+k'); await p.locator('#finder input').fill(q); };
const rows = (p, kind) => p.locator(`.fd-group[aria-label="${kind}"] .fd-row`);

test('快速查找：键盘选、记住最近、提示词命中打开那一版、作品点开详情和查看全部', { skip }, async () => {
  const p = await open('#/recipes');
  await find(p, '花费');
  await p.locator('.fd-row[aria-selected=true]', { hasText: '花费记录' }).waitFor();
  await p.keyboard.press('Enter');
  await p.locator('[data-mlsec="spend"]').waitFor();
  assert.match(p.url(), /#\/models$/);

  await find(p, '独角鲸');
  assert.match(await rows(p, '配方').first().innerText(), /v1 的提示词/);
  await p.keyboard.press('Enter');
  await p.locator('.versions [data-version="v1"].on').waitFor();

  await p.keyboard.press('Control+k');
  assert.equal(await rows(p, '最近打开').count(), 2);
  await p.keyboard.press('ArrowDown');
  assert.equal(await p.locator('#finder input').getAttribute('aria-activedescendant'), 'fd-1');

  await p.locator('#finder input').fill('灯塔 第3张'); // 两个词都要有
  await rows(p, '作品').first().waitFor();
  assert.equal(await rows(p, '作品').count(), 1);
  await rows(p, '作品').first().click();
  await p.locator('.draft-info .draft-prompt', { hasText: '第3张' }).waitFor();
  await p.keyboard.press('Control+k');
  assert.equal(await p.locator('#finder[open]').count(), 0, '有别的窗口开着时不打开');
  await p.keyboard.press('Escape');

  await find(p, '灯塔');
  await p.getByText('查看全部 14 条结果').click();
  await p.waitForFunction(() => document.querySelectorAll('.works-cell').length === 14 && worksUi.q === '灯塔');
  await find(p, '没有这个东西');
  await p.locator('.fd-none', { hasText: '没有找到' }).waitFor();
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('创作 3D 模型：没登录时指到「Tripo 会员」那一行；登录后还选着网站，能一键改成直接生成', { skip }, async () => {
  let on = false;
  const p = await open('#/create', async p => {
    await p.route('**/api/draw/choices', async r => { const res = await r.fetch(), d = await res.json(); if (on) d.choices.find(c => c.id === 'tripo-studio').status = { state: 'on', text: '已登录' }; await r.fulfill({ response: res, json: d }); });
    await p.route('**/api/draw/3d-models', r => r.fulfill({ json: on ? [{ id: 'tripo-studio:h', name: 'Tripo H', engine: 'api', kind: 'online', media: '3d', provider: 'tripo-studio', providerName: 'Tripo 会员', caps: { kind: 'online', engine: 'api', maxRefs: 4, views: 'named', text: true } }] : [] }));
  });
  await p.click('[data-createkind="3d"]');
  await p.click('[data-goservices="tripo-studio"]');
  await p.waitForFunction(() => document.activeElement?.dataset.svclogin === 'tripo-studio');
  await find(p, 'tripo 会员');
  await rows(p, '在线服务').filter({ hasText: '未登录' }).waitFor();
  await p.keyboard.press('Escape');

  on = true;
  await p.evaluate(() => localStorage.setItem(CREATE_USE, JSON.stringify({ '3d': 'site:tripo' })));
  await p.goto(srv.base + '/#/create'); await p.reload();
  await p.click('[data-createkind="3d"]');
  await p.click('[data-godirect="tripo-studio:h"]');
  await p.waitForFunction(() => document.querySelector('[data-createuse]').value === 'tripo-studio:h' && !document.querySelector('[data-godirect]'));
  assert.deepEqual(p.errors, []);
  await p.close();
});
