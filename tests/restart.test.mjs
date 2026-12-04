// 页面里「重启后台」和「有更新」提示的后台接口。真重启用 RECIPE_RESTART_DRYRUN 不做（真点过一次见 PR）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, ROOT, pageJs } from './helpers.mjs';
import { compareVersions, isBackendFile } from '../app/version.mjs';

let srv;
before(async () => { srv = await startServer({ RECIPE_RESTART_DRYRUN: '1' }); });
after(async () => { await srv?.stop(); });

test('重启只认 POST，要本应用的 Origin；GET 不会重启', async () => {
  const get = await fetch(srv.base + '/api/restart');
  assert.notEqual(get.status, 200, 'GET 不是重启接口');
  const noOrigin = await fetch(srv.base + '/api/restart', { method: 'POST' });
  assert.equal(noOrigin.status, 403);
  const evil = await fetch(srv.base + '/api/restart', { method: 'POST', headers: { Origin: 'http://evil.example' } });
  assert.equal(evil.status, 403);
  const r = await srv.api('POST', '/api/restart');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.dry, true);
  assert.match(r.json.args.join(' '), /start\.ps1"','-Restart','-NoWindow','-NoPrompt'/, '不开新窗口、不再弹「有图在出」');
});

test('/api/version：给 pid 和两份版本；刚启动没有更新', async () => {
  const v = (await srv.api('GET', '/api/version')).json;
  assert.equal(typeof v.pid, 'number');
  assert.ok(v.running.backend > 0 && v.now.public > 0);
  assert.equal(v.restart, false);
  assert.equal((await srv.api('GET', '/api/version?page=' + v.now.public)).json.reload, false);
  assert.equal((await srv.api('GET', '/api/version?page=1')).json.reload, true, '页面打开得比页面代码早：刷新就行');
  assert.deepEqual(Object.keys((await srv.api('GET', '/api/version?quick=1')).json).sort(), ['pid', 'port', 'startedAt'], '重启时轮询用的：只回 pid（和端口）');
});

test('/api/version 的 port 是后台实际在听的端口（测试用随机端口起的，设置「关于」的本地链接用它）', async () => {
  assert.notEqual(srv.port, 17567, '测试不用默认端口');
  assert.equal((await srv.api('GET', '/api/version?quick=1')).json.port, srv.port);
  assert.equal((await srv.api('GET', '/api/version')).json.port, srv.port);
  const js = fs.readFileSync(path.join(ROOT, 'app', 'public', 'settings.js'), 'utf8');
  assert.ok(js.includes("api('GET', '/api/version?quick=1')).port"), '「关于」从后台拿端口');
  assert.ok(!js.includes('localhost:17567'), '页面里不写死端口');
});

test('什么时候要重启、什么时候刷新就行', () => {
  const boot = { head: 'a', backend: 100, public: 100 };
  assert.deepEqual(compareVersions(boot, boot, { pageVersion: 100 }), { restart: false, reload: false });
  assert.deepEqual(compareVersions(boot, { ...boot, public: 200 }, { pageVersion: 100 }), { restart: false, reload: true }, '只改了页面');
  assert.deepEqual(compareVersions(boot, { ...boot, backend: 200, public: 200 }, { pageVersion: 100 }), { restart: true, reload: false }, '后台改了：重启（会顺便刷新）');
  assert.equal(compareVersions(boot, { ...boot, head: 'b' }, { changedFiles: ['app/server.mjs'] }).restart, true, '拉了新提交，改了后台');
  assert.equal(compareVersions(boot, { ...boot, head: 'b' }, { changedFiles: [] }).restart, false, '新提交只改了页面或别处');
  assert.equal(compareVersions({ ...boot, head: null }, { ...boot, head: null }).restart, false, '没有 git 只看修改时间');
  assert.ok(isBackendFile('app/server.mjs') && isBackendFile('app/open-site.ps1'));
  assert.ok(!isBackendFile('app/public/app.js') && !isBackendFile('tools/draw.mjs') && !isBackendFile('README.md'));
});

test('start.ps1 有页面重启用的开关；页面有重启入口和更新提示', () => {
  const ps = fs.readFileSync(path.join(ROOT, 'tools', 'start.ps1'), 'utf8');
  assert.match(ps, /param\(\[switch\]\$Restart, \[switch\]\$NoWindow, \[switch\]\$NoPrompt\)/);
  assert.match(ps, /if \(\$NoWindow\) \{ return \}/);
  assert.match(ps, /-not \$NoPrompt -and \$busy/);
  const html = fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8');
  const js = pageJs();
  assert.match(html, /id="update-hint"/);
  assert.match(js, /id="restart-app"/);
  assert.match(js, /api\('POST', '\/api\/restart'\)/);
});
