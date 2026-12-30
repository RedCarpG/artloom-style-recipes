// 配方页「这一批」：挑完直接写下一版。AI 是假的，新的一版由测试写进临时数据
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, waitFor, RECIPE } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
let srv, browser;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-next-'));
before(async () => { if (skip) return; srv = await startServer({ RECIPE_SETTINGS: path.join(tmp, 's.json') }); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const png = n => ({ name: `n${n}.png`, mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.from([n])]) }); // 尾巴不一样，不算重复

test('拖入的几张算一批；挑了才有输入框，挑图不丢写了一半的要求；发出去带挑选结果，写好新的一版切过去', { skip }, async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [], chats = [], quotes = [], draws = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/api/ai/status', r => r.fulfill({ json: { claude: { ready: true }, codex: { ready: true } } }));
  await page.route('**/api/credits*', r => r.fulfill({ json: { tools: [{ id: 'jimeng', state: 'ok', available: 418, checkedAt: Date.now() }] } }));
  await page.route('**/api/jimeng/auth*', r => r.fulfill({ json: { loggedIn: true } }));
  await page.route('**/api/draw', r => { const b = r.request().postDataJSON(); (b.quote ? quotes : draws).push(b); r.fulfill({ json: { job: 'q1' } }); });
  await page.route('**/api/draw/jobs/*', r => r.fulfill({ json: { state: 'quote', result: { resume: 'q1', quote: { engine: 'jimeng', credits: 8, balance: 418 } } } }));
  const file = path.join(srv.data, 'recipes', RECIPE, 'recipe.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const latest = read().versions.at(-1);
  await page.route('**/api/chat', async r => {
    if (r.request().method() !== 'POST') return r.continue();
    chats.push(r.request().postDataJSON());
    const d = read();
    d.versions.push({ ...latest, id: 'v99', basedOn: latest.id });
    fs.writeFileSync(file, JSON.stringify(d, null, 2));
    await page.evaluate(() => load()); // 等回答时切回过窗口：先读到了新的一版，也要切过去
    r.fulfill({ body: [{ type: 'text', text: '写好了。' }, { type: 'done', turn: 't1', changed: ['recipes/x/recipe.json'] }].map(x => JSON.stringify(x)).join('\n') + '\n' });
  });
  await page.goto(`${srv.base}/#/recipe/${RECIPE}`);
  await page.waitForFunction(() => typeof LIB === 'object' && LIB);
  await page.evaluate(([id, v]) => { ui.version[id] = v; render(); }, [RECIPE, latest.id]);

  const had = new Set(read().runs.map(x => x.id));
  await page.setInputFiles('#file', [png(1), png(2)]);
  for (let i = 1; i <= 2; i++) {
    await page.locator('dialog[open] button[value=ok]').click();
    await waitFor(() => read().runs.length === had.size + i, { what: `存第 ${i} 张` });
  }
  const [a, b] = read().runs.filter(x => !had.has(x.id));
  assert.ok(a.batch && a.batch === b.batch, '同一批');
  const form = page.locator('.batch-panel [data-nextform]');
  await page.locator(`.batch-panel [data-pkrun="${a.id}"][data-pkset=best]`).waitFor();
  assert.equal(await form.count(), 0, '没挑过没有输入框');

  await page.click(`.batch-panel [data-pkrun="${a.id}"][data-pkset=best]`);
  await form.waitFor();
  await form.locator('input').fill('背景再暗一些');
  await page.click(`.batch-panel [data-pkrun="${b.id}"][data-pkset=drop]`);
  await waitFor(() => read().runs.find(x => x.id === b.id).pick === 'drop', { what: '存「不要」' });
  await page.locator('.batch-panel .pk-drop').waitFor();
  assert.equal(await form.locator('input').inputValue(), '背景再暗一些');

  await form.locator('button').click();
  await waitFor(() => chats.length === 1, { what: '直接发给 AI' });
  assert.match(chats[0].text, new RegExp(`在 ${latest.id} 基础上改[\\s\\S]*最好的是 ${a.id}。[\\s\\S]*不要的是 ${b.id}。[\\s\\S]*我的要求：背景再暗一些`));
  assert.equal(chats[0].show, `改下一版（在 ${latest.id} 基础上）：背景再暗一些`);
  await page.waitForFunction(id => ui.version[id] === 'v99', RECIPE);
  assert.equal(await page.locator('.batch-panel').count(), 0, '新的一版还没出图');
  // 在线模型自动报好价，没点「出图」不出
  await page.locator('.rd-box[data-rdmode=strip] [data-rddraw]', { hasText: '8 积分' }).waitFor();
  assert.equal(quotes.length, 1);
  assert.equal(quotes[0].origin.version, 'v99');
  assert.equal(draws.length, 0);
  assert.deepEqual(errors, []);
  await page.close();
});
