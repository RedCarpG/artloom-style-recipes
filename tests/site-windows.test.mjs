// 「出图工具」菜单里在线工具的「刷新」：从 ArtLoom 开的窗口还开着就刷新它，关了就回到「打开」。
// RECIPE_OPEN_DRYRUN 指向一个文件：不真开窗口，文件里的 { alive: [句柄] } 是「还开着的窗口」，改它来假装用户关了窗口。
// 真开、真刷新即梦窗口要在本机看（见 PR）；site-window.ps1 在 Windows 上用不存在的句柄跑一遍，证明脚本能跑、不会去碰别的窗口。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer, ROOT, pageJs } from './helpers.mjs';

let srv, dir, fake;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-sitewin-'));
  fake = path.join(dir, 'windows.json');
  srv = await startServer({ RECIPE_OPEN_DRYRUN: fake });
});
after(async () => { await srv?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const openIds = async () => (await srv.api('GET', '/api/site-windows')).json.open;
const alive = () => JSON.parse(fs.readFileSync(fake, 'utf8')).alive;

test('没开过：没有开着的窗口；「刷新」等于打开一个', async () => {
  assert.deepEqual(await openIds(), []);
  const r = await srv.api('POST', '/api/open-site', { tool: 'midjourney', refresh: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.opened, true);
  assert.deepEqual(await openIds(), ['midjourney']);
});

test('已开着 → 刷新那个窗口，不另开', async () => {
  const r = await srv.api('POST', '/api/open-site', { tool: 'jimeng' });
  assert.equal(r.json.opened, true);
  assert.ok((await openIds()).includes('jimeng'));
  const n = alive().length;
  const f = await srv.api('POST', '/api/open-site', { tool: 'jimeng', refresh: true });
  assert.equal(f.json.refreshed, true);
  assert.equal(f.json.opened, undefined);
  assert.equal(alive().length, n, '没有多开窗口');
});

test('窗口关了 → 回到打开；「刷新」会另开一个', async () => {
  fs.writeFileSync(fake, JSON.stringify({ alive: [] })); // 用户把窗口都关了
  assert.deepEqual(await openIds(), []);
  const r = await srv.api('POST', '/api/open-site', { tool: 'jimeng', refresh: true });
  assert.equal(r.json.refreshed, undefined);
  assert.equal(r.json.opened, true);
  assert.deepEqual(await openIds(), ['jimeng']);
});

test('「再开一个」（不带 refresh）照样另开，之后刷新的是新开的那个', async () => {
  const before = alive();
  await srv.api('POST', '/api/open-site', { tool: 'jimeng' });
  const now = alive();
  assert.equal(now.length, before.length + 1);
  fs.writeFileSync(fake, JSON.stringify({ alive: now.filter(h => !before.includes(h)) })); // 只留新开的
  assert.equal((await srv.api('POST', '/api/open-site', { tool: 'jimeng', refresh: true })).json.refreshed, true);
});

test('页面：开着的那行是「刷新」，展开里有「再开一个」；顶栏有刷新页面按钮', () => {
  const html = fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8');
  const js = pageJs();
  assert.match(html, /id="reload-page" title="刷新页面（F5）"/);
  assert.match(js, /data-siterefresh=/);
  assert.match(js, /'再开一个'/);
  assert.match(js, /api\('GET', '\/api\/site-windows'\)/, '菜单打开时问后台哪些窗口开着');
  assert.match(js, /askConfirm\('刷新页面？'/, '有没保存的东西先问');
});

test('site-window.ps1：不存在的窗口查不到、也不会去刷新', { skip: process.platform !== 'win32' && '只有 Windows' }, () => {
  const ps = (...a) => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'app', 'site-window.ps1'), ...a], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/).pop());
  assert.deepEqual(ps('-Action', 'check', '-Windows', '1:1,2:2'), { alive: [] });
  assert.deepEqual(ps('-Action', 'check', '-Windows', ''), { alive: [] });
  assert.deepEqual(ps('-Action', 'refresh', '-Windows', '1:1'), { alive: false });
});
