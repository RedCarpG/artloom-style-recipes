// 用外部软件打开出图：拷一份去改，存盘后收成原图的后续；反复存盘更新同一条，评过的不盖掉。
// 图片软件用 node 本身充当（打开图片会马上报错退出，不影响测试），「存盘」由测试直接改那份文件
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, RECIPE, waitFor } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

// 1×1 的 PNG，末尾多接一段说明块就是另一张图
const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = b => (b.reduce((c, x) => crcTable[(c ^ x) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
const BASE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==', 'base64');
function png(note) {
  const data = Buffer.concat([Buffer.from('tEXt'), Buffer.from('Comment\0' + note)]), out = Buffer.alloc(data.length + 8);
  out.writeUInt32BE(data.length - 4, 0); data.copy(out, 4); out.writeUInt32BE(crc(data), out.length - 4);
  return Buffer.concat([BASE.subarray(0, -12), out, BASE.subarray(-12)]);
}
async function start() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-ext-')), settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ imageEditor: process.execPath, models: [] }));
  const srv = await startServer({ RECIPE_SETTINGS: settings });
  const file = path.join(srv.data, 'recipes', RECIPE, 'recipe.json'), read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const edits = path.join(srv.data, '.chat', 'edits');
  const copies = () => fs.existsSync(edits) ? fs.readdirSync(edits).map(d => ({ dir: path.join(edits, d), img: path.join(edits, d, fs.readdirSync(path.join(edits, d)).find(f => f !== 'session.json')) })) : [];
  await srv.api('GET', '/api/library');
  return { srv, settings, read, copies, url: run => `/api/recipes/${RECIPE}/runs/${run}/open-external`, stop: async () => { await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); } };
}

test('存盘后收成后续；原图不动；再存盘更新同一条，评过的另记一条', async () => {
  const t = await start();
  try {
    const x = t.read().runs[0], orig = path.join(t.srv.data, 'recipes', RECIPE, x.file), before = fs.readFileSync(orig), n = t.read().runs.length;
    const check = async () => (await t.srv.api('POST', '/api/edits/check')).json;
    assert.deepEqual(await check(), { imported: [], problems: [] });
    const o = await t.srv.api('POST', t.url(x.id));
    assert.equal(o.status, 200, o.text);
    await t.srv.api('POST', t.url(x.id));
    assert.equal(t.copies().length, 1, '没改过的那份接着用');
    assert.deepEqual((await check()).imported, [], '没存盘就不收');
    const img = t.copies()[0].img;

    fs.writeFileSync(img, png('one').subarray(0, 60));
    assert.deepEqual((await check()).imported, [], '写到一半的不收');
    fs.writeFileSync(img, png('one'));
    const a = (await check()).imported;
    assert.equal(a.length, 1);
    const c = t.read().runs.find(r => r.id === a[0].child);
    assert.deepEqual([c.from, c.op, c.version, c.score], [x.id, 'external', x.version, null]);
    assert.ok(fs.readFileSync(path.join(t.srv.data, 'recipes', RECIPE, c.file)).equals(png('one')));
    assert.ok(fs.readFileSync(orig).equals(before));

    fs.writeFileSync(img, png('two'));
    const b = (await check()).imported;
    assert.deepEqual([b[0].child, b[0].updated], [c.id, true]);
    assert.equal(t.read().runs.length, n + 1);

    await t.srv.api('PATCH', `/api/recipes/${RECIPE}/runs/${c.id}`, { score: 9 });
    fs.writeFileSync(img, png('three'));
    const d = (await check()).imported;
    assert.notEqual(d[0].child, c.id);
    assert.ok(fs.readFileSync(path.join(t.srv.data, 'recipes', RECIPE, c.file)).equals(png('two')), '评过分的那张没被盖掉');
    assert.deepEqual((await check()).imported, []);
  } finally { await t.stop(); }
});

test('原图删了：不收，写明改过的图在哪；过期的只删自己拷的那份', async () => {
  const t = await start();
  try {
    const x = t.read().runs[0];
    await t.srv.api('POST', t.url(x.id));
    const { dir, img } = t.copies()[0];
    await t.srv.api('DELETE', `/api/recipes/${RECIPE}/runs/${x.id}`);
    fs.writeFileSync(img, png('late'));
    const r = (await t.srv.api('POST', '/api/edits/check')).json;
    assert.equal(r.imported.length, 0);
    assert.ok(r.problems[0].includes(dir));
    assert.ok(fs.existsSync(img));
    // 放旧：连同工程文件一起，只有工程文件留下
    fs.writeFileSync(path.join(dir, 'mine.kra'), 'x');
    const old = new Date(Date.now() - 20 * 864e5), sf = path.join(dir, 'session.json'), s = JSON.parse(fs.readFileSync(sf, 'utf8'));
    fs.utimesSync(img, old, old);
    fs.writeFileSync(sf, JSON.stringify({ ...s, at: old.toISOString(), mtime: fs.statSync(img).mtimeMs }));
    await t.srv.api('POST', '/api/edits/check');
    assert.deepEqual(fs.readdirSync(dir), ['mine.kra']);
  } finally { await t.stop(); }
});

test('设置图片软件：只收存在的程序；清空改回系统默认', async () => {
  const t = await start();
  try {
    assert.equal((await t.srv.api('GET', '/api/image-editor')).json.path, process.execPath);
    for (const bad of ['krita', path.join(t.srv.data, 'none.exe')]) assert.equal((await t.srv.api('POST', '/api/image-editor', { path: bad })).status, 400);
    if (process.platform === 'win32') assert.equal((await t.srv.api('POST', '/api/image-editor', { path: t.settings })).status, 400);
    assert.equal((await t.srv.api('POST', '/api/image-editor', { path: '' })).json.path, '');
    assert.equal(JSON.parse(fs.readFileSync(t.settings, 'utf8')).imageEditor, undefined);
  } finally { await t.stop(); }
});

test('页面：「⋯」里打开，回到窗口自动出现新的一张', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const t = await start(), browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(Number(process.env.PW_MS) || 30000);
    await page.goto(`${t.srv.base}/#/recipe/${RECIPE}`);
    await page.waitForFunction(() => drawModelsCache); // 模型清单取到后这一页会重画一次，等画完再点，免得拿着旧的图
    const img = page.locator('.run img[data-zoomrun]').first(), id = await img.getAttribute('data-zoomrun');
    // 滚动会收起菜单：先滚到位、停稳了再点
    await img.scrollIntoViewIfNeeded();
    await waitFor(async () => { await img.click({ button: 'right' }); await page.waitForTimeout(150); return page.locator('.imgmenu-pop [data-menu="external"]').isVisible(); }, { what: '右键菜单' });
    if (process.env.SHOT) await page.screenshot({ path: path.join(process.env.SHOT, 'menu.png') });
    await page.locator('.imgmenu-pop [data-menu="external"]').click();
    await page.locator('#toast.show', { hasText: '返回此页' }).waitFor(); // 出了提示，拷贝和记录就都写完了
    assert.equal(t.copies().length, 1);
    fs.writeFileSync(t.copies()[0].img, png('page'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.locator('.op-tag', { hasText: `外部编辑 · 从 ${id} 改来` }).waitFor();
    if (process.env.SHOT) await page.screenshot({ path: path.join(process.env.SHOT, 'after.png') });
    await page.evaluate(() => settingsDialog());
    await page.locator('#set-editor [data-editor]:enabled').click();
    if (process.env.SHOT) await page.screenshot({ path: path.join(process.env.SHOT, 'setting.png') });
    await page.locator('dialog[open] select[name=pick]').last().selectOption('');
    await page.locator('dialog[open] button[value=ok]').last().click();
    await page.locator('#set-editor', { hasText: '系统默认' }).waitFor();
  } finally { await browser.close(); await t.stop(); }
});
