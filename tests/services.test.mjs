// 「模型与服务」菜单列哪些（app/services.mjs）：没用过的网站不列，用过、自己打开开关、连上接口的才列；模型来源（Civitai 这类）不进菜单。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'services-test-')), settings = path.join(tmp, 'settings.json');
fs.writeFileSync(settings, JSON.stringify({ models: ['google', 'tripo-studio'], providerKeys: { google: 'secret-google-key', openai: 'secret-openai-key' }, providerLogins: { 'tripo-studio': { access: 'secret-token' } },
  webPages: [{ id: 'civitai', name: 'civitai.com', url: 'https://www.civitai.com/models', mode: 'window' }, { id: 'kling', name: '可灵', url: 'https://klingai.com/', mode: 'window' }] }));
let srv;
before(async () => { srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_WEBPAGE_CHECK: 'window', GEMINI_API_KEY: '', OPENAI_API_KEY: '', MESHY_API_KEY: '', TRIPO_API_KEY: '' }); });
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
const get = async () => (await srv.api('GET', '/api/services')).json;

test('没用过的网站不算在用；接口要连上并启用；模型来源不算；不带密钥', async () => {
  const r = await srv.api('GET', '/api/services'), d = r.json;
  assert.deepEqual([d.sites.midjourney, d.sites.meshy, d.sites.jimeng, d.sites['page:civitai'], d.sites['page:kling']], [null, null, false, false, true]);
  assert.deepEqual(d.apis.map(a => [a.id, a.tool, a.login]), [['google', '', false], ['tripo-studio', 'tripo', true]], 'OpenAI 填了密钥但没启用');
  assert.ok(d.sources.length > 3 && d.sources.every(s => s.has.length && s.goodFor));
  assert.deepEqual(d.sourcePages, ['civitai']);
  assert.doesNotMatch(JSON.stringify(d), /secret/);
});

test('建了网站任务就算在用；自己关掉的以开关为准；没有的网站报错', async () => {
  assert.equal((await srv.api('POST', '/api/drafts/tasks', { site: 'midjourney', kind: 'image', prompt: '海边' })).status, 200);
  assert.equal((await get()).sites.midjourney, true);
  assert.equal((await srv.api('POST', '/api/services/site', { id: 'midjourney', on: false })).json.sites.midjourney, false);
  assert.equal((await get()).sites.midjourney, false);
  assert.equal((await srv.api('POST', '/api/services/site', { id: 'nope', on: true })).status, 400);
  assert.equal((await srv.api('POST', '/api/services/site', { id: 'jimeng', on: true })).status, 400, '即梦跟着「启用」开关');
  assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).models.length, 2, '别的设置不动');
});

test('菜单：只列在用的，「模型」页打开开关就列出来，能从菜单移除；模型来源在「添加本地模型」', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage({ viewport: { width: 1360, height: 900 } }), errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/models');
    await p.waitForFunction(() => LIB && svcInfo && document.querySelector('[data-picksite=meshy]'));
    const names = () => p.evaluate(() => { toolsMenu.showPopover(); const l = [...toolsMenu.querySelectorAll('.tool-name')].map(e => e.textContent).filter(n => n !== 'ComfyUI'); toolsMenu.hidePopover(); return l; });
    assert.deepEqual(await names(), ['Tripo', '谷歌 Gemini', '可灵']);
    assert.equal(await p.locator('[data-picksite=tripo]').count(), 0, '登录了会员的一直列着，没有开关');
    await p.locator('[data-picksite=meshy]').click();
    await p.waitForFunction(() => svcInfo.sites.meshy === true);
    assert.deepEqual(await names(), ['Meshy', 'Tripo', '谷歌 Gemini', '可灵']);
    await p.evaluate(() => toolsMenu.showPopover());
    await p.click('[data-toolrow=meshy]');
    await p.click('[data-sitedrop=meshy]');
    await p.waitForFunction(() => svcInfo.sites.meshy === false && !toolsMenu.querySelector('[data-toolrow=meshy]'));
    await p.click('[data-toolsact=addservice]');
    await p.waitForFunction(() => document.activeElement?.id === 'ml-more');
    await p.click('[data-mltab=install]');
    await p.locator('#model-sources', { hasText: 'Civitai' }).locator('a[href="#/civitai"]').click();
    await p.locator('#cv-form').waitFor();
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
