// 「问 AI」对着图说：选中页面上的图附在自己打的话里；改完文件后显示每一处改动前后的差别
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileDiff, chatDiffs } from '../app/chat-diff.mjs';
import { thumbPath } from '../app/thumbs.mjs';
import { startServer, waitFor, FIXTURE, RECIPE } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const FILE = `recipes/${RECIPE}/recipe.json`, RUN = `recipes/${RECIPE}/outputs/v2/v2-1.png`;
const recipe = () => JSON.parse(fs.readFileSync(path.join(FIXTURE, FILE), 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-pick-'));

// 新的一版：在 v2 上改了一句提示词、换了设置
function nextVersion() {
  const r = recipe(), v2 = r.versions.find(v => v.id === 'v2');
  r.versions.push({ ...structuredClone(v2), id: 'v3', basedOn: 'v2', date: '2027-01-01', summary: '人物再小一点', prompt: v2.prompt.replace('腰部以上', '膝盖以上'), settings: { ...v2.settings, 参考强度: '70' }, changes: [{ problem: '人物太大', fix: '画到膝盖' }] });
  return r;
}

test('新的一版和它依据的那版比，只列真改了的；记账的字段不列', () => {
  const d = fileDiff(FILE, JSON.stringify(recipe()), JSON.stringify(nextVersion()));
  assert.deepEqual(d.version, { id: 'v3', base: 'v2', summary: '人物再小一点' });
  assert.deepEqual(d.rows.map(r => r.what).sort(), ['提示词', '设置 · 参考强度'].sort());
  const s = d.rows.find(r => /参考强度/.test(r.what));
  assert.deepEqual([s.a, s.b], ['60', '70']);
});

test('改卡片：说得出是哪一条；期间用户自己改的不算；新建的只标新建；坏 JSON 不报错', () => {
  const c = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'characters/Cirra/character.json'), 'utf8')), n = structuredClone(c);
  n.traits[0].text += '，发尾偏青'; n.analyzedRefs = ['x'];
  const d = fileDiff('characters/Cirra/character.json', JSON.stringify(c), JSON.stringify(n));
  assert.deepEqual(d.rows.map(r => r.what), ['特征 · 头发']);
  const r = recipe(), scored = structuredClone(r); scored.runs[0].score = 3;
  const both = structuredClone(scored); both.purpose = '头像';
  const e = fileDiff(FILE, JSON.stringify(r), JSON.stringify(both), [{ prev: JSON.stringify(r), next: JSON.stringify(scored) }]);
  assert.deepEqual(e.rows.map(x => x.what), ['用途']);
  assert.equal(fileDiff(FILE, null, JSON.stringify(r)).isNew, true);
  assert.deepEqual(fileDiff(FILE, '{', '{').rows, []);
});

test('改得很多时截断，写还有几处', () => {
  const a = { runs: Array.from({ length: 20 }, (_, i) => ({ id: 'r' + i, aiScore: 1 })) }, b = structuredClone(a);
  b.runs.forEach(x => { x.aiScore = 2; });
  const [d] = chatDiffs(['a.json'], { 'a.json': JSON.stringify(a) }, { 'a.json': JSON.stringify(b) });
  assert.equal(d.rows.length, 12); assert.equal(d.more, 8); assert.equal(d.rows[0].what, 'r0 · AI 评分');
});

// 假的 claude：记下收到的话，把 v2 的提示词改一处
test('后台：选的图发给 AI，写明是哪次出图；记进对话；回复带上差别', { skip: process.platform === 'win32' && '假的 claude 是 shebang 脚本，Windows 上跑不了' }, async () => {
  const claude = path.join(tmp, 'claude'), calls = path.join(tmp, 'calls.jsonl'), data = path.join(tmp, 'data');
  fs.cpSync(FIXTURE, data, { recursive: true });
  fs.writeFileSync(claude, `#!${process.execPath}
const fs = require('fs');
if (process.argv.includes('auth')) { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
let s = ''; process.stdin.on('data', c => s += c); process.stdin.on('end', () => {
  const content = JSON.parse(s).message.content;
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ text: content[0].text, pics: content.filter(c => c.type === 'image').length }) + '\\n');
  const f = ${JSON.stringify(FILE)}, r = JSON.parse(fs.readFileSync(f, 'utf8'));
  r.purpose = '手机壁纸'; fs.writeFileSync(f, JSON.stringify(r, null, 2));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 's', usage: {} }));
});
`);
  fs.chmodSync(claude, 0o755);
  process.env.CLAUDE_BIN = claude;
  const { createChat } = await import('../app/chat.mjs');
  const chat = createChat({ DATA: data, readCards: () => ({ characters: [], styles: [], recipes: [] }), resolveImage: r => path.join(data, r) });
  // 缩略图只有 Windows 做得出：先放好一张现成的
  const thumb = thumbPath(path.join(data, RUN), path.join(data, '.chat', 'thumbs'));
  fs.mkdirSync(path.dirname(thumb), { recursive: true }); fs.copyFileSync(path.join(data, RUN), thumb);
  const out = [], fakeRes = () => ({ writableEnded: false, destroyed: false, writeHead() {}, write(s) { out.push(...String(s).trim().split('\n').map(x => JSON.parse(x))); }, end() { this.writableEnded = true; }, on() {}, flushHeaders() {} }), res = fakeRes();
  await chat.send('recipe:' + RECIPE, '这张的围巾不对', res, { on() {} }, { images: [RUN], model: 'sonnet' });
  const done = await waitFor(() => out.find(x => x.type === 'done'), { what: '说完' });
  const call = JSON.parse(fs.readFileSync(calls, 'utf8').trim());
  assert.equal(call.pics, 1);
  assert.match(call.text, new RegExp(`图1 = ${RUN}（出图 r2，v2）`));
  assert.match(call.text, /用户选给你看的图/);
  assert.deepEqual(done.diffs[0].rows.map(r => [r.what, r.b]), [['用途', '手机壁纸']]);
  const t = await chat.thread('recipe:' + RECIPE);
  assert.deepEqual(t.messages[0].images, [RUN]);
  assert.ok(t.messages[1].diffs);
  // 缩略图做不出来：写明路径让 AI 自己看，不悄悄漏掉
  fs.rmSync(thumb); out.length = 0;
  await chat.send('recipe:' + RECIPE, '再看看', fakeRes(), { on() {} }, { images: [RUN], model: 'sonnet' });
  await waitFor(() => out.find(x => x.type === 'done'), { what: '第二句说完' });
  if (process.platform !== 'win32') assert.match(JSON.parse(fs.readFileSync(calls, 'utf8').trim().split('\n')[1]).text, new RegExp(`没能附上.*\n${RUN}（出图 r2，v2）`));
});

let srv, browser;
before(async () => { if (skip) return; srv = await startServer({ RECIPE_SETTINGS: path.join(tmp, 's.json') }); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
const shot = async (p, n) => { if (process.env.SHOT) { await p.waitForTimeout(500); await p.screenshot({ path: path.join(process.env.SHOT, n + '.png') }); } };

async function open(size = { width: 1440, height: 900 }) {
  const page = await browser.newPage({ viewport: size }), errors = [], chats = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/api/ai/status', r => r.fulfill({ json: { claude: { ready: true } } }));
  const d = fileDiff(FILE, JSON.stringify(recipe()), JSON.stringify(nextVersion()));
  await page.route(/\/api\/chat(\?|$)/, r => {
    if (r.request().method() === 'GET') return r.fulfill({ json: { messages: [], ready: true, busy: false, models: [] } });
    chats.push(r.request().postDataJSON());
    r.fulfill({ body: [{ type: 'text', text: '人物改小了，画到膝盖。' }, { type: 'done', turn: 't1', changed: [FILE], diffs: [d] }].map(x => JSON.stringify(x)).join('\n') + '\n' });
  });
  await page.goto(`${srv.base}/#/recipe/${RECIPE}`);
  await page.waitForFunction(() => typeof LIB === 'object' && LIB);
  return { page, chats, done: async () => { assert.deepEqual(errors, []); await page.close(); } };
}

test('页面：选图后点图不放大、只附上；换页字和图都留着；发出去带图，回复里逐字标出改动', { skip }, async () => {
  const { page, chats, done } = await open();
  await page.click('#ask-ai');
  await page.fill('#chat-text', '这张人物太大');
  await page.click('#chat-pick');
  const img = page.locator('main img[data-zoomrun="r2"]').first();
  await img.click();
  await page.locator('.chat-pic').waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0, '选图时不打开大图');
  await shot(page, 'pick');
  await img.click();
  assert.equal(await page.locator('.chat-pic').count(), 0, '再点取消');
  await img.click();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => chatUi.picking), false);
  await page.evaluate(() => { location.hash = '#/characters'; });
  await page.waitForFunction(() => chatUi.ctx === 'home');
  assert.equal(await page.inputValue('#chat-text'), '这张人物太大');
  assert.equal(await page.locator('.chat-pic').count(), 1);
  await page.evaluate(id => { location.hash = '#/recipe/' + id; }, RECIPE);
  await page.waitForFunction(() => chatUi.ctx?.startsWith('recipe:'));
  await page.press('#chat-text', 'Enter');
  await page.locator('.chg-row').first().waitFor();
  assert.deepEqual([chats[0].text, chats[0].images], ['这张人物太大', [RUN]]);
  assert.equal(await page.locator('.chat-pic').count(), 0);
  assert.equal(await page.inputValue('#chat-text'), '');
  assert.equal(await page.locator('.msg-pics img').count(), 1);
  assert.match(await page.locator('.chg ins').allTextContents().then(x => x.join('|')), /膝盖/);
  await shot(page, 'diff');
  await done();
});

test('页面：大图里点「问 AI」，关掉大图、附上这张', { skip }, async () => {
  const { page, done } = await open();
  await page.locator('main img[data-zoomrun="r2"]').first().click();
  await page.click('[data-askimage]');
  await page.locator('.chat-pic').waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert.deepEqual(await page.evaluate(() => chatUi.picks), [RUN]);
  await done();
});

test('手机：选图时面板收成底部一条，页面上的图点得到', { skip }, async () => {
  const { page, done } = await open({ width: 390, height: 844 });
  await page.evaluate(() => setChatOpen(true));
  await page.click('#chat-pick');
  await page.waitForTimeout(300);
  const box = await page.locator('#chat').boundingBox();
  assert.ok(box.height < 300 && box.y + box.height <= 845, JSON.stringify(box));
  const img = page.locator('main img[data-zoomrun="r2"]').first();
  await img.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await img.click({ timeout: 8000 });
  await page.locator('.chat-pic').waitFor();
  await shot(page, 'phone');
  await done();
});
