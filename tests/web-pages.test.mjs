// 「网页」标签（ComfyUI 页旁边自己加的外部网页）：后台列表、能不能嵌的判断、只开列表里的网址、页面里沙箱和演示版。
// 真去请求网站、真嵌 Civitai 要在本机看（见 PR）；这里用 RECIPE_WEBPAGE_CHECK 假装查过，RECIPE_OPEN_DRYRUN 不真开窗口。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT, pageJs } from './helpers.mjs';
import { frameVerdict, checkFrame, cleanUrl, loginVerdict, pageOpenAs, pageOpenWhy } from '../app/web-pages.mjs';

test('响应头 → 能不能嵌：CSP frame-ancestors 优先，没写看 X-Frame-Options', () => {
  const h = o => new Headers(o);
  assert.equal(frameVerdict(h({ 'x-frame-options': 'DENY' })).frame, false);
  assert.equal(frameVerdict(h({ 'x-frame-options': 'sameorigin' })).frame, false);
  assert.equal(frameVerdict(h({})).frame, true);
  assert.equal(frameVerdict(h({ 'content-security-policy': "default-src 'self'; frame-ancestors 'self' https://huggingface.co" })).frame, false);
  assert.equal(frameVerdict(h({ 'content-security-policy': "frame-ancestors 'none'" })).frame, false);
  assert.equal(frameVerdict(h({ 'content-security-policy': 'frame-ancestors *' })).frame, true);
  assert.equal(frameVerdict(h({ 'content-security-policy': 'frame-ancestors http://localhost:*' })).frame, true);
  // 写了 frame-ancestors 允许，就不管 X-Frame-Options（浏览器也是这样）
  assert.equal(frameVerdict(h({ 'content-security-policy': 'frame-ancestors *', 'x-frame-options': 'DENY' })).frame, true);
  // 只写了别的 CSP：不算不让嵌
  assert.equal(frameVerdict(h({ 'content-security-policy': "script-src 'self'" })).frame, true);
});

test('检查：HEAD 不认就 GET；连不上、被拦了又没写不让嵌 → 判断不了', async () => {
  const calls = [];
  const res = (status, headers = {}) => new Response(null, { status, headers });
  let r = await checkFrame('https://a.example/', { fetchImpl: async (u, o) => { calls.push(o.method); return o.method === 'HEAD' ? res(405) : res(200, { 'x-frame-options': 'DENY' }); } });
  assert.deepEqual(calls, ['HEAD', 'GET']);
  assert.equal(r.frame, false);
  assert.match(r.why, /X-Frame-Options: DENY/);
  r = await checkFrame('https://a.example/', { fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } });
  assert.equal(r.frame, null);
  assert.match(r.why, /ENOTFOUND/);
  r = await checkFrame('https://a.example/', { fetchImpl: async () => res(403) });
  assert.equal(r.frame, null);
  r = await checkFrame('https://a.example/', { fetchImpl: async () => res(403, { 'x-frame-options': 'SAMEORIGIN' }) });
  assert.equal(r.frame, false);
  r = await checkFrame('https://a.example/', { fetchImpl: async () => res(200) });
  assert.equal(r.frame, true);
});

test('登录页不让嵌（Civitai 这类）：首页能嵌也开窗口；旧设置没查过登录页的按已知网站算', async () => {
  const res = (status, headers = {}) => new Response(null, { status, headers });
  // 首页能嵌，/login 是 307 + DENY
  const seen = [];
  let r = await checkFrame('https://a.example/', { fetchImpl: async (u, o) => { seen.push(u); return u.endsWith('/login') ? res(307, { 'x-frame-options': 'DENY' }) : u.endsWith('/') ? res(200) : res(404); } });
  assert.equal(r.frame, true);
  assert.equal(r.login, false);
  assert.match(r.why, /登录页（\/login）不让嵌/);
  assert.ok(seen.includes('https://a.example/signin'), '常见的几个登录页一起问');
  // 没有登录页、登录页能嵌：login 记 true
  assert.equal((await checkFrame('https://a.example/', { fetchImpl: async u => u.endsWith('/') ? res(200) : res(404) })).login, true);
  assert.equal(await loginVerdict('https://a.example/x', { fetchImpl: async () => res(200) }), null);
  assert.equal(await loginVerdict('https://a.example/', { fetchImpl: async () => { throw new TypeError('fetch failed'); } }), null, '连不上不算要登录');
  // 首页就不让嵌：不再问登录页
  seen.length = 0;
  r = await checkFrame('https://a.example/', { fetchImpl: async u => { seen.push(u); return res(200, { 'x-frame-options': 'DENY' }); } });
  assert.equal(r.frame, false);
  assert.equal(seen.length, 1);

  const civ = { url: 'https://civitai.com/', mode: 'auto', check: { frame: true, why: '网站没写不让嵌' } };
  assert.equal(pageOpenAs(civ), 'window', '#51 时加的 Civitai（没查过登录页）：自动改成开窗口');
  assert.equal(pageOpenWhy(civ), 'login');
  assert.equal(pageOpenAs({ ...civ, mode: 'frame' }), 'frame', '用户自己选了嵌进来就照用户的');
  assert.equal(pageOpenAs({ ...civ, check: { frame: true, login: true } }), 'frame', '查过登录页能嵌就嵌进来');
  assert.equal(pageOpenAs({ url: 'https://b.example/', mode: 'auto', check: { frame: true, login: false } }), 'window');
  assert.equal(pageOpenAs({ url: 'https://b.example/', mode: 'auto', check: { frame: true } }), 'frame');
  assert.equal(pageOpenWhy({ url: 'https://b.example/', mode: 'window', check: { frame: true } }), 'user');
  assert.equal(pageOpenWhy({ url: 'https://b.example/', mode: 'auto', check: { frame: false } }), 'blocked');
});

test('网址：只写域名补 https；不收别的协议；不能是 ArtLoom 自己', () => {
  assert.equal(cleanUrl('civitai.com'), 'https://civitai.com/');
  assert.equal(cleanUrl(' https://www.liblib.art/ '), 'https://www.liblib.art/');
  assert.throws(() => cleanUrl('javascript:alert(1)'), /http/);
  assert.throws(() => cleanUrl('file:///C:/x'), /http/);
  assert.throws(() => cleanUrl(''), /网址/);
  assert.throws(() => cleanUrl('http://localhost:17567/', '17567'), /ArtLoom 自己/);
  assert.throws(() => cleanUrl('http://127.0.0.1:5000/#/', '5000'), /ArtLoom 自己/);
  assert.equal(cleanUrl('http://127.0.0.1:7860/', '17567'), 'http://127.0.0.1:7860/', '别的本机网页（WebUI 这类）可以');
});

let srv, settings;
before(async () => {
  settings = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'web-pages-')), 'settings.json');
  srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_OPEN_DRYRUN: '1', RECIPE_WEBPAGE_CHECK: 'window' });
});
after(async () => { await srv?.stop(); fs.rmSync(path.dirname(settings), { recursive: true, force: true }); });

test('加、改嵌入方式、删：记在这台电脑的设置里', async () => {
  assert.deepEqual((await srv.api('GET', '/api/web-pages')).json, { pages: [] });
  const a = await srv.api('POST', '/api/web-pages', { url: 'huggingface.co' });
  assert.equal(a.status, 200, a.text);
  assert.equal(a.json.name, 'huggingface.co');
  assert.equal(a.json.url, 'https://huggingface.co/');
  assert.equal(a.json.mode, 'auto');
  assert.equal(a.json.openAs, 'window', '查出来不让嵌：自动改成新窗口');
  assert.equal(a.json.openWhy, 'blocked');
  const b = await srv.api('POST', '/api/web-pages', { url: 'https://civitai.com', name: 'Civitai' });
  assert.equal(b.json.id, 'civitai');
  assert.equal((await srv.api('POST', '/api/web-pages', { url: 'https://civitai.com/' })).status, 400, '同一个网址不加两次');
  assert.equal((await srv.api('POST', '/api/web-pages', { url: `http://127.0.0.1:${srv.port}/` })).status, 400, '不能嵌 ArtLoom 自己');
  // 用户自己切成「嵌进来」
  const m = await srv.api('POST', '/api/web-pages/civitai', { mode: 'frame' });
  assert.equal(m.json.openAs, 'frame');
  assert.equal(m.json.openWhy, null);
  assert.equal((await srv.api('POST', '/api/web-pages/civitai', { mode: 'iframe' })).status, 400);
  const saved = JSON.parse(fs.readFileSync(settings, 'utf8')).webPages;
  assert.deepEqual(saved.map(p => [p.id, p.mode]), [['huggingface-co', 'auto'], ['civitai', 'frame']]);
  assert.equal((await srv.api('POST', '/api/web-pages/civitai/check')).json.check.frame, false);
  assert.equal((await srv.api('DELETE', '/api/web-pages/huggingface-co')).status, 200);
  assert.deepEqual((await srv.api('GET', '/api/web-pages')).json.pages.map(p => p.id), ['civitai']);
  assert.equal((await srv.api('DELETE', '/api/web-pages/nope')).status, 400);
});

test('新窗口打开：只认列表里的网页', async () => {
  const r = await srv.api('POST', '/api/open-site', { page: 'civitai', url: 'https://evil.example' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.site, 'https://civitai.com/');
  assert.equal((await srv.api('POST', '/api/open-site', { page: 'nope' })).status, 400);
});

test('页面：嵌在沙箱里、不许跳走 ArtLoom；入口在「出图工具」；演示版有现成回答', () => {
  const html = fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8');
  const js = pageJs();
  assert.ok(html.indexOf('web-tabs.js') > html.indexOf('comfy-tab.js') && html.indexOf('web-tabs.js') < html.indexOf('topbar.js'));
  assert.match(html, /id="comfy-pane"><div class="web-tabs" id="web-tabs"/);
  const sandbox = js.match(/const WEB_SANDBOX = '([^']+)'/)?.[1];
  assert.ok(sandbox, '嵌外部网页要有 sandbox');
  assert.doesNotMatch(sandbox, /allow-top-navigation/, '网页里的防嵌脚本不能把 ArtLoom 跳走');
  assert.match(js, /sandbox="\$\{WEB_SANDBOX\}"/);
  assert.match(js, /else if \(kind === 'web'\) pageWeb\(id\)/);
  assert.match(js, /webRowHtml/, '顶栏「模型与服务」菜单里列自己添加的网页');
  assert.match(js, /'\/api\/web-pages': \{ pages: \[\] \}/, '演示版 DEMO_STUBS');
  assert.doesNotMatch(js, /civitai\.com\/|huggingface\.co/, '网址不写死在页面里，只开用户加的');
  // 嵌进来 / 开窗口能切；嵌着的网页上面有「在窗口里打开」
  assert.match(js, /class="web-bar"[\s\S]*?data-webmode="\$\{esc\(p\.id\)\}" data-mode="window"[\s\S]*?data-webopen=[^>]*>在窗口里打开</);
  assert.match(js, /data-mode="frame"[^>]*>嵌进来看</);
});
