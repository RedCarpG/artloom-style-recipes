// 默认端口和端口起不来时的报错（app/listen-error.mjs）。EACCES（被 Windows 预留）在 CI 上造不出来，只测文案；
// EADDRINUSE 真占一个端口再起后台，看输出是人话、退出码非 0。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ROOT, FIXTURE } from './helpers.mjs';
import { listenErrorMessage, DEFAULT_PORT, DEV_PORT } from '../app/listen-error.mjs';

test('默认端口 17567，dev 17568，都在 Windows 临时端口范围之外', () => {
  assert.equal(DEFAULT_PORT, 17567);
  assert.equal(DEV_PORT, 17568);
  for (const p of [DEFAULT_PORT, DEV_PORT]) assert.ok(p > 15000 && p < 49152, `${p} 不在 1024～15000、49152 以上`);
  const ps = fs.readFileSync(path.join(ROOT, 'tools', 'start.ps1'), 'utf8');
  assert.match(ps, new RegExp(`else \\{ ${DEFAULT_PORT} \\}`), 'start.ps1 的默认端口和 DEFAULT_PORT 一样');
  assert.match(fs.readFileSync(path.join(ROOT, '关闭 ArtLoom.cmd'), 'utf8'), new RegExp(`127\\.0\\.0\\.1:${DEFAULT_PORT} `));
});

test('EACCES（Windows）：说被 Windows 预留了，给查的命令和两种修法', () => {
  const m = listenErrorMessage({ code: 'EACCES', message: 'listen EACCES' }, 17567, 'win32');
  assert.match(m, /端口 17567 被 Windows 预留了（不是别的程序在用）/);
  assert.match(m, /netsh int ipv4 show excludedportrange protocol=tcp/);
  assert.match(m, /PORT/);
  assert.match(m, /net stop winnat\n.*netsh int ipv4 add excludedportrange protocol=tcp startport=17567 numberofports=1\n.*net start winnat/);
  assert.doesNotMatch(m, /at |Error:|Unhandled/, '没有堆栈');
  assert.match(listenErrorMessage({ code: 'EACCES' }, 80, 'linux'), /没有权限用端口 80（1024 以下/);
});

test('EADDRINUSE 和别的错：说被别的程序占了、怎么查是谁', () => {
  const w = listenErrorMessage({ code: 'EADDRINUSE' }, 17567, 'win32');
  assert.match(w, /端口 17567 被别的程序占着/);
  assert.match(w, /Get-NetTCPConnection -State Listen -LocalPort 17567/);
  assert.match(listenErrorMessage({ code: 'EADDRINUSE' }, 17567, 'darwin'), /lsof -i :17567/);
  assert.match(listenErrorMessage({ code: 'EADDRNOTAVAIL', message: 'x' }, 5, 'win32'), /端口 5 用不了（EADDRNOTAVAIL/);
});

test('端口被占着时后台说人话、退出码非 0，不抛未处理的 error', async () => {
  const blocker = net.createServer();
  await new Promise((resolve, reject) => { blocker.on('error', reject); blocker.listen(0, '127.0.0.1', resolve); });
  const port = blocker.address().port;
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-test-'));
  fs.cpSync(FIXTURE, data, { recursive: true });
  try {
    const child = spawn(process.execPath, [path.join(ROOT, 'app', 'server.mjs')], {
      env: { ...process.env, RECIPE_DATA: data, PORT: String(port), RECIPE_WARM: '0', RECIPE_COMFY_DETECT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', c => out += c);
    child.stderr.on('data', c => err += c);
    const code = await new Promise((resolve, reject) => {
      const t = setTimeout(() => { child.kill(); reject(new Error('后台 30 秒没退出：\n' + out + err)); }, 30000);
      child.on('exit', c => { clearTimeout(t); resolve(c); });
    });
    assert.notEqual(code, 0);
    assert.match(err, new RegExp(`端口 ${port} 被别的程序占着`));
    assert.doesNotMatch(err, /Unhandled 'error' event|at Server\.|node:events/, err);
    assert.doesNotMatch(out, /ArtLoom 已打开/);
  } finally {
    blocker.close();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
