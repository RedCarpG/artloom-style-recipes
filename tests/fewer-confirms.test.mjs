// 出图前少确认几次：新建配方直接交给 AI、AI 提问时点「同意」、报过价改了设置自动重报。花钱的一步不能省：没点「出图」不发出图请求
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-confirm-'));
before(async () => { if (skip) return; srv = await startServer({ RECIPE_SETTINGS: path.join(tmp, 's.json') }); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
const shot = async (p, n) => { if (process.env.SHOT) await p.screenshot({ path: path.join(process.env.SHOT, n + '.png') }); };

// 假的即梦：每次报价张数 × 4 积分；quotes、draws 记下发过什么
async function open(hash) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: process.env.SHOT ? 2 : 1 });
  const errors = [], quotes = [], draws = [], chats = [];
  page.on('pageerror', e => errors.push(e.message));
  const json = (url, f) => page.route(url, r => r.fulfill({ json: f(r.request()) }));
  await json('**/api/credits*', () => ({ tools: [{ id: 'jimeng', state: 'ok', available: 418, checkedAt: Date.now() }] }));
  await json('**/api/jimeng/auth*', () => ({ loggedIn: true }));
  await json('**/api/ai/status', () => ({ claude: { ready: true }, codex: { ready: true } }));
  const draw = req => { const b = req.postDataJSON(); if (b.quote) { quotes.push(b); return { job: 'q' + quotes.length }; } draws.push(b); return { job: 'd' + draws.length }; };
  await json('**/api/draw', draw);
  await json('**/api/recipes/*/convert', draw);
  await json('**/api/draw/jobs/*', req => {
    const id = req.url().split('/').pop(), q = quotes[id.slice(1) - 1];
    return id[0] === 'q' ? { state: 'quote', result: { resume: id, quote: { engine: 'jimeng', credits: (q.count || 1) * 4, balance: 418 } } } : { state: 'running', log: [], progress: null };
  });
  await page.goto(`${srv.base}/#${hash}`);
  await page.waitForFunction(() => typeof LIB === 'object' && LIB);
  return { page, quotes, draws, chats, done: async () => { assert.deepEqual(errors, []); await page.close(); } };
}

test('新建配方：点「交给 AI」就发出去，不用再点「发送」；AI 提问时点「同意」就能接着做', { skip }, async () => {
  const { page, chats, draws, done } = await open('/recipes');
  await page.route('**/api/chat', r => {
    if (r.request().method() !== 'POST') return r.continue();
    chats.push(r.request().postDataJSON());
    const ask = chats.length === 1;
    r.fulfill({ body: [{ type: 'text', text: ask ? '角色卡和风格卡的画法有冲突，打算以风格卡为准，可以吗？\n\n【等同意】' : '写好了。' }, { type: 'done', turn: 't' + chats.length, changed: [], ...(ask ? { ask: true } : { plans: [plan] }) }].map(x => JSON.stringify(x)).join('\n') + '\n' });
  });
  const plan = { kind: 'recipe', recipe: RECIPE, version: 'v2', count: 2, ratio: '16:9', local: false, paid: true, problems: [], fixed: [], blocked: '',
    model: await page.evaluate(async () => (await loadDrawModels()).models.find(m => m.engine === 'jimeng' && !m.noText2img).id) };
  await page.click('#newrecipe');
  await page.fill('input[name=purpose]', '桌面壁纸');
  await page.click('dialog[open] button[value=ok]');
  await waitFor(() => chats.length === 1, { what: '直接发给 AI' });
  assert.match(chats[0].text, /新建一个配方.*桌面壁纸.*不用先问我/s);
  assert.doesNotMatch(chats[0].text, /我同意再/);
  assert.match(chats[0].show, /^新建配方：.+ × .+/);
  const yes = page.locator('[data-agree]');
  await yes.waitFor();
  assert.doesNotMatch(await page.locator('.msg.bot .text').last().textContent(), /等同意/);
  if (process.env.SHOT) await page.waitForTimeout(500); // 面板滑出来
  await shot(page, 'agree');
  await yes.click();
  await waitFor(() => chats.length === 2, { what: '点「同意」发出去' });
  assert.match(chats[1].text, /^同意/);
  await page.locator('.msg.bot', { hasText: '写好了' }).waitFor();
  assert.equal(await yes.count(), 0, '回过了就不再显示');
  // 出图卡片自己报好价，点一下就是「看过价钱同意出」
  await page.locator('.cd [data-cdgo-draw]', { hasText: '出图 · 8 积分' }).waitFor();
  await shot(page, 'card');
  assert.equal(draws.length, 0, '没点「出图」不出');
  await done();
});

test('配方页：报过价改张数，自动重新报价，不用再点「报价」；没点「出图」不出，点了按新报的价出', { skip }, async () => {
  const { page, quotes, draws, done } = await open('/recipe/' + RECIPE);
  const strip = page.locator('.rd-box[data-rdmode=strip]');
  await strip.locator('[data-rdquote]:enabled').click();
  await strip.locator('[data-rddraw]').waitFor();
  const n = quotes[0].count === 3 ? 2 : 3;
  await strip.locator('[data-dbcount]').selectOption(String(n));
  await strip.locator('[data-rddraw]', { hasText: `${n * 4} 积分` }).waitFor();
  await shot(page, 'requote');
  assert.equal(quotes.length, 2);
  assert.equal(quotes[1].count, n);
  assert.equal(draws.length, 0, '自动的只有报价');
  await strip.locator('[data-rddraw]').click();
  await waitFor(() => draws.length === 1, { what: '出图' });
  assert.equal(draws[0].resume, 'q2');
  assert.equal(draws[0].maxCredits, n * 4);
  await done();
});

test('没报过价就改设置：不自动报价；取消报价后也不会自己再报', { skip }, async () => {
  const { page, quotes, done } = await open('/recipe/' + RECIPE);
  const strip = page.locator('.rd-box[data-rdmode=strip]');
  await strip.locator('[data-rdquote]:enabled').waitFor();
  await strip.locator('[data-dbcount]').selectOption('3');
  await page.waitForTimeout(1600); // 比自动报价等的 1.2 秒长：确认真的没报
  assert.equal(quotes.length, 0);
  await strip.locator('[data-rdquote]').click();
  await strip.locator('[data-rdcancel]').click();
  await page.waitForTimeout(1600);
  assert.equal(quotes.length, 1);
  await done();
});

test('设定图：报过价改张数自动重报；关掉窗口就不报了', { skip }, async () => {
  const { page, quotes, draws, done } = await open('/character/Cirra');
  await page.locator('[data-gensheet]').first().click();
  const dlg = page.locator('.sheet-dlg');
  await dlg.locator('[data-quote]:enabled').click();
  await dlg.locator('[data-go]').waitFor();
  const other = async () => { const s = dlg.locator('[data-dbcount]'), cur = await s.inputValue(); await s.selectOption(cur === '3' ? '2' : '3'); return cur === '3' ? 2 : 3; };
  const n = await other();
  await dlg.locator('[data-go]', { hasText: `${n * 4} 积分` }).waitFor();
  assert.equal(quotes.length, 2);
  await other();
  await dlg.locator('[data-close]').click();
  await page.waitForTimeout(1600);
  assert.equal(quotes.length, 2, '窗口关了不报');
  assert.equal(draws.length, 0);
  await done();
});

test('转换配方：报过价改分辨率自动重报；换成本地模型只剩「转换」，不会自己转', { skip }, async () => {
  const { page, quotes, draws, done } = await open('/recipes');
  await page.evaluate(async () => {
    await loadDrawModels();
    const r = LIB.recipes.find(x => x.id === 'convert__pixel');
    r.versions = [{ id: 'v1', steps: [{ type: 'ai', model: 'jimeng', prompt: '画成厚涂', refs: [] }] }]; r.runs = []; convertUi.pick[r.id] = Object.keys(r.sources)[0];
    location.hash = '#/recipe/convert__pixel';
  });
  const go = page.locator('#convert-go');
  await go.locator('#doconvert:enabled', { hasText: '报价' }).click();
  await go.locator('#paidconvert').waitFor();
  const res = go.locator('[data-dbres]'), cur = await res.inputValue();
  await res.selectOption((await res.locator('option').allTextContents()).find(x => x !== cur));
  await waitFor(() => quotes.length === 2, { what: '自动重新报价' });
  await go.locator('#paidconvert').waitFor();
  const local = await page.evaluate(() => { const o = [...document.querySelectorAll('#convert-go [data-dbmodel] optgroup')].find(g => /本地/.test(g.label)); return o?.querySelector('option')?.value; });
  assert.ok(local, '有本地模型可换');
  await go.locator('[data-dbmodel]').selectOption(local);
  await go.locator('#doconvert', { hasText: '转换' }).waitFor();
  await page.waitForTimeout(1600);
  assert.equal(quotes.length, 2);
  assert.equal(draws.length, 0, '换成本地模型后没有自己转');
  await done();
});

test('局部重绘：报过价改分辨率自动重报，不出图', { skip }, async () => {
  const { page, quotes, draws, done } = await open('/recipe/' + RECIPE);
  await page.route('**/api/region/crop', r => r.fulfill({ json: { crop: 'a.png', mark: 'b.png', ratio: '1:1' } }));
  await page.route('**/api/region/prompt*', r => r.fulfill({ json: { prompt: 'p', refs: 2 } }));
  await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = c.height = 300; c.getContext('2d').fillRect(0, 0, 300, 300);
    const x = LIB.recipes.find(r => r.kind !== 'convert');
    regionDialog({ target: { recipe: x.id, run: x.runs[0].id }, src: c.toDataURL(), title: '测试' });
  });
  const dlg = page.locator('.region-dlg');
  const jm = await page.evaluate(async () => (await loadDrawModels()).models.find(m => m.engine === 'jimeng').id);
  await dlg.locator('[data-dbmodel]').selectOption(jm);
  await dlg.locator('[data-rtext]').fill('张开的手');
  const box = await dlg.locator('canvas').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20); await page.mouse.down(); await page.mouse.move(box.x + 90, box.y + 90, { steps: 4 }); await page.mouse.up();
  await dlg.locator('[data-rquote]:enabled').click();
  await dlg.locator('[data-rdraw]').waitFor();
  const res = dlg.locator('[data-dbres]'), cur = await res.inputValue();
  await res.selectOption((await res.locator('option').allTextContents()).find(x => x !== cur));
  await waitFor(() => quotes.length === 2, { what: '自动重新报价' });
  await dlg.locator('[data-rdraw]').waitFor();
  assert.equal(draws.length, 0);
  await done();
});

test('对话里的出图卡片：报价没回来又改了张数，旧的那次报价不算', { skip }, async () => {
  const { page, done } = await open('/recipes');
  const got = await page.evaluate(async () => {
    const wait = {}, jobs = [];
    window.pollDrawJob = id => new Promise(ok => { wait[id] = ok; });
    window.cdRequest = () => ({ m: drawBarModel(cdLive.get('k').bar), run: async () => { const id = 'j' + (jobs.length + 1); jobs.push(id); return { job: id }; } });
    window.cdPaint = () => {};
    await loadDrawModels();
    cdLive.set('k', { bar: drawBarState(rdModels(), { need: { count: true } }) });
    const live = cdLive.get('k'), until = async f => { while (!f()) await new Promise(r => setTimeout(r, 10)); };
    const a = cdQuote('k'); await until(() => wait.j1);
    const b = cdQuote('k'); await until(() => wait.j2);
    wait.j2({ result: { resume: 'new', quote: { credits: 12 } } }); await b;
    wait.j1({ result: { resume: 'old', quote: { credits: 4 } } }); await a;
    return live.quote.resume;
  });
  assert.equal(got, 'new');
  await done();
});

test('配方页：出图途中刷新页面，进度接得上，出好报结果；筛选框有下拉箭头', { skip }, async () => {
  const { page, done } = await open('/recipe/' + RECIPE);
  const version = await page.evaluate(id => LIB.recipes.find(r => r.id === id).versions.at(-1).id, RECIPE);
  let state = 'running';
  await page.route('**/api/jobs', r => r.fulfill({ json: { jobs: [{ id: 'draw:zz', kind: 'recipe', state, recipe: RECIPE, version, variant: '', model: 'Seedream 5.5', count: 2, done: 0, progress: null, href: '#/recipe/' + RECIPE, doneHref: '#/recipe/' + RECIPE }] } }));
  await page.route('**/api/draw/jobs/zz', r => r.fulfill({ json: state === 'running' ? { state, log: [], progress: null } : { state, result: { files: ['drafts/a.png', 'drafts/b.png'], runs: [{ id: 'r901' }, { id: 'r902' }] } } }));
  // 后面的脚本晚到，任务状态先回来：也要接得上
  await page.route('**/recipe.js*', async r => { await new Promise(ok => setTimeout(ok, 800)); await r.continue(); });
  await page.reload();
  const strip = page.locator('.rd-box[data-rdmode=strip]');
  await strip.getByText('正在出图').or(strip.getByText('出图中')).first().waitFor();
  state = 'done';
  await strip.getByText('r901、r902').waitFor();
  const arrows = await page.evaluate(() => ['fsel', 'fsel on', 'fav-bar'].map(c => {
    const d = document.createElement('div'); d.className = c; d.innerHTML = '<select></select>'; document.body.append(d);
    const v = getComputedStyle(d.firstChild).backgroundImage; d.remove(); return v;
  }));
  assert.ok(arrows.every(x => x !== 'none'), JSON.stringify(arrows));
  await done();
});
