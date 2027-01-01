// 「打开即梦网页」这类按钮的后台接口：网址只认工具清单的 site。
// 用 RECIPE_OPEN_DRYRUN 不真开窗口（真开要在本机看，见 PR）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, ROOT, pageJs } from './helpers.mjs';

let srv;
before(async () => { srv = await startServer({ RECIPE_OPEN_DRYRUN: '1' }); });
after(async () => { await srv?.stop(); });

test('按工具 id 开它的网站', async () => {
  const r = await srv.api('POST', '/api/open-site', { tool: 'jimeng' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.site, 'https://jimeng.jianying.com');
  // 不只即梦：别的在线工具按它自己的 site
  const mj = await srv.api('POST', '/api/open-site', { tool: 'midjourney' });
  assert.equal(mj.json.site, 'https://www.midjourney.com');
});

test('不认页面传来的网址；没网址、没这个工具都报错', async () => {
  const r = await srv.api('POST', '/api/open-site', { tool: 'jimeng', site: 'https://evil.example', url: 'https://evil.example' });
  assert.equal(r.json.site, 'https://jimeng.jianying.com');
  assert.equal((await srv.api('POST', '/api/open-site', { tool: 'nope' })).status, 400);
  const c = await srv.api('POST', '/api/open-site', { tool: 'comfyui' });
  assert.equal(c.status, 400);
  assert.match(c.json.error, /网址/);
});

test('页面上三处入口都在：顶栏、模型页、配方页', () => {
  const html = fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8');
  const js = pageJs();
  assert.match(html, /id="draw-tools"/); // 顶栏「出图工具」菜单里的「在线网页」
  assert.match(js, /siteBtn\(toolOfRecipe\(r, prof\)\)/, '配方页提示词旁边');
  assert.match(js, /siteBtn\(t, 'btn small-btn'\)/, '模型页在线工具那组');
  assert.doesNotMatch(js, /jimeng\.jianying\.com/, '网址不写死在页面里');
});

test('顶栏只有一个「出图工具」：ComfyUI 圆点和在线网页合在一个菜单里', () => {
  const html = fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8');
  const js = pageJs();
  assert.match(html, /id="draw-tools" popovertarget="draw-tools-menu"/, 'Esc、点别处关、焦点回按钮都靠 popovertarget');
  assert.match(html, /id="draw-tools-menu"[^>]*popover/);
  assert.doesNotMatch(html, /id="sites"/, '旧的「生图网页」按钮删了');
  assert.doesNotMatch(js, /siteMenu|comfyDot\b|comfyMenu|getElementById\('sites'\)/, '旧的两套菜单删了');
  assert.match(js, /href="#\/models" role="menuitem"/, '菜单最下面去「模型」页');
  assert.match(js, /async function pollComfyDot\(\) \{\s+clearTimeout\(comfyDotTimer\);\s+if \(pageUnseen\(\)\) return;/, '页面看不见时不问 ComfyUI');
  // 窗口够宽时横着摊开：ComfyUI 去「ComfyUI」页，行尾 ▾ 打开同一个菜单
  assert.match(html, /id="tools-strip"/);
  assert.match(js, /class="tool-chip more" popovertarget="draw-tools-menu"/);
  assert.match(js, /href="#\/comfy" data-nav="comfy"/);
});

test('设置对话框先打开，再等 AI 登录和缓存', () => {
  const js = fs.readFileSync(path.join(ROOT, 'app', 'public', 'settings.js'), 'utf8');
  const body = js.slice(js.indexOf('async function settingsDialog('), js.indexOf('function aiSectionHtml('));
  assert.ok(body.includes('/api/ai/status') && body.includes('/api/cache'));
  assert.ok(body.indexOf('showModal()') < body.indexOf('await '), '打开对话框之前不能 await');
});
