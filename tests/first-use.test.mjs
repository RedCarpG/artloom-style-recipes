// 模拟新用户试用时发现的问题：没装 AI 先说、出图中的按钮和积分、另存为、系统里没有文件管理器时后台不退出……
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, waitFor, RECIPE } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const shot = async (p, n) => { if (process.env.SHOT) await p.screenshot({ path: path.join(process.env.SHOT, n + '.png') }); };

async function open(fn, viewport = { width: 1440, height: 900 }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-first-'));
  const srv = await startServer({ RECIPE_SETTINGS: path.join(tmp, 's.json') }), browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport }), errors = [];
    page.setDefaultTimeout(Number(process.env.PW_MS) || 30000);
    page.on('pageerror', e => errors.push(e.message));
    const json = (url, fn) => page.route(url, async r => r.fulfill({ json: await fn(r.request()) }));
    await fn({ srv, page, json });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
}
const ready = page => page.waitForFunction(() => typeof LIB === 'object' && LIB);

test('系统里没有文件管理器：「在文件夹中显示」报错，后台不退出', { skip: process.platform === 'win32' ? 'Windows 上 explorer 一定有' : false }, async () => {
  const srv = await startServer({ PATH: path.join(os.tmpdir(), 'no-such-bin') });
  try {
    const r = await srv.api('POST', '/api/reveal', { path: `recipes/${RECIPE}/recipe.json` });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /文件管理器启动失败/);
    assert.equal((await srv.api('GET', '/api/library')).status, 200);
  } finally { await srv.stop(); }
});

test('没装 AI：点「新建配方」先提示，不让人填完表单才报错；装了就照常', { skip }, () => open(async ({ srv, page, json }) => {
  let st = { ready: false, installed: false, hint: '本机未找到 Claude Code。' };
  await json('**/api/ai/status', () => ({ claude: st, codex: st }));
  await page.goto(srv.base + '/#/recipes'); await ready(page);
  await page.click('#newrecipe');
  await page.locator('#confirm-dlg', { hasText: '未安装' }).waitFor();
  await shot(page, 'fu-ai');
  assert.equal(await page.locator('select[name=char]').count(), 0);
  await page.locator('#confirm-dlg button', { hasText: '前往设置' }).click();
  await page.locator('dialog[open]', { hasText: '「问 AI」服务' }).waitFor();
  st = { ready: true };
  // 刚看过的角色、风格默认选上；风格的说明完整显示在下面，不截断
  await page.evaluate(() => { modal.close(); const c = LIB.characters[0], s = LIB.styles.find(x => x._builtin) || LIB.styles.at(-1);
    LIB.characters.push({ ...c, id: 'new-one', name: '刚建的' }); LIB.styles.push({ ...s, id: 'new-style', name: '刚建的风格', summary: '很长的说明（括号里也有字），'.repeat(4) + '完' }); ui.lastChar = 'new-one'; ui.lastStyle = 'new-style'; newRecipeDialog(); });
  await page.locator('select[name=char]').waitFor();
  assert.equal(await page.locator('select[name=char]').inputValue(), 'new-one');
  assert.equal(await page.locator('select[name=style]').inputValue(), 'new-style');
  assert.match(await page.locator('#newrecipe-style').textContent(), /完$/);
  await shot(page, 'fu-newrecipe');
}));

test('在线模型出图：按钮写「正在出图…」；出完重新查积分，顶栏跟着变', { skip }, () => open(async ({ srv, page, json }) => {
  let left = 418, drawn = false, finish = false;
  await json('**/api/credits*', () => ({ tools: [{ id: 'jimeng', state: 'ok', available: left, checkedAt: Date.now() }] }));
  await json('**/api/jimeng/auth*', () => ({ loggedIn: true }));
  await json('**/api/draw', r => { drawn = !r.postDataJSON().quote; return { job: 'j1' }; });
  await json('**/api/draw/jobs/j1', () => !drawn ? { state: 'quote', result: { resume: 'x', quote: { credits: 12, balance: 418 } } }
    : finish ? { state: 'done', result: { files: ['drafts/a.png'] } } : { state: 'running', log: [], progress: { stage: 'queue', label: '即梦排队中', elapsed: 1, estimate: 90 } });
  await json('**/runs/from-drafts', () => []);
  await page.goto(`${srv.base}/#/recipe/${RECIPE}`);
  await page.locator('.tool-chip', { hasText: '418' }).waitFor();
  await page.locator('[data-rdquote]:enabled').first().click();
  await page.locator('[data-rddraw]').first().click();
  await page.locator('.rd-box button', { hasText: '正在出图…' }).first().waitFor();
  await page.locator('.rd-status', { hasText: '即梦排队中' }).first().waitFor();
  assert.equal(await page.locator('.rd-box button', { hasText: '正在报价' }).count(), 0);
  left = 406; finish = true;
  await page.locator('.tool-chip', { hasText: '406' }).waitFor();
}));

test('图片菜单有「另存为」；尺寸角标不压住 ♡；没装 ComfyUI 写「未找到」；窄栏里「造型」不竖排', { skip }, () => open(async ({ srv, page, json }) => {
  await json('**/api/comfy/status', () => ({ local: true, status: null, home: '', url: 'http://127.0.0.1:8188' }));
  await page.goto(`${srv.base}/#/recipe/${RECIPE}`); await ready(page);
  await page.waitForFunction(() => drawModelsCache);
  await page.evaluate(() => { delete window.showSaveFilePicker; window.showSaveFilePicker = undefined; }); // 选位置的窗口测试里点不了，走普通下载
  const img = page.locator('.run img[data-zoomrun]').first();
  await img.scrollIntoViewIfNeeded();
  await waitFor(async () => { await img.click({ button: 'right' }); await page.waitForTimeout(150); return page.locator('.imgmenu-pop [data-menu="saveas"]').isVisible(); }, { what: '右键菜单' });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.imgmenu-pop [data-menu="saveas"]').click()]);
  assert.match(dl.suggestedFilename(), /\.png$/);

  await page.evaluate(() => { const f = document.createElement('figure'); f.id = 'narrow'; f.style.cssText = 'position:relative;width:200px;height:120px';
    f.innerHTML = '<span class="imginfo">1080P · 1536×864 · 12.8 MB</span><button class="imgfav"></button>'; document.querySelector('main').append(f); });
  const a = await page.locator('#narrow .imginfo').boundingBox(), b = await page.locator('#narrow .imgfav').boundingBox();
  assert.ok(a.x + a.width <= b.x, `角标到 ${a.x + a.width}，♡ 从 ${b.x} 开始`);

  await page.goto(`${srv.base}/#/comfy`);
  await page.locator('.comfy-tab-off .empty-state', { hasText: '未找到 ComfyUI' }).waitFor();

  await page.goto(`${srv.base}/#/character/Cirra`);
  await page.locator('#sec-looks h2').waitFor();
  await page.evaluate(() => { document.getElementById('sec-looks').style.width = '330px'; });
  const h = await page.evaluate(() => { const r = document.createRange(); r.selectNode(document.querySelector('#sec-looks h2').firstChild); return r.getClientRects().length; });
  assert.equal(h, 1, '标题只占一行');
  await page.locator('#sec-looks').scrollIntoViewIfNeeded();
  await shot(page, 'fu-looks');
}));
