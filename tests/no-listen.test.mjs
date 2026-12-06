// 导入后台模块不占端口：以前 http.mjs、routes-ai.mjs 反向导入入口 server.mjs，而 server.mjs 一导入就 listen，
// 测试里导入 draw-jobs.mjs 这类模块就连带在默认端口 17567（用户自己的 ArtLoom）上起了一个后台。
// 现在 server.mjs 只有被直接运行才 listen，别的模块也不导入它。这里在子进程里把 listen 换成只记账的假函数
// （真被调用也不会去占端口），导入 app/ 下所有 .mjs（入口也导入），看有没有谁调了 listen。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, FIXTURE } from './helpers.mjs';

const APP = path.join(ROOT, 'app');
const modules = fs.readdirSync(APP).filter(f => f.endsWith('.mjs')).sort();

test('别的模块不导入入口 server.mjs', () => {
  for (const f of modules) {
    if (f === 'server.mjs') continue;
    const src = fs.readFileSync(path.join(APP, f), 'utf8');
    assert.doesNotMatch(src, /^\s*import\b[^;]*['"]\.\/server\.mjs['"]/m, `${f} 导入了 server.mjs`);
  }
});

test('导入 app/ 下所有 .mjs 都不 listen', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-test-'));
  fs.cpSync(FIXTURE, data, { recursive: true });
  const urls = modules.map(f => pathToFileURL(path.join(APP, f)).href);
  const script = `
    import net from 'node:net';
    const calls = [];
    net.Server.prototype.listen = function (...a) { calls.push(String(a[0])); return this; };
    const failed = [];
    for (const u of ${JSON.stringify(urls)}) { try { await import(u); } catch (e) { failed.push(u.split('/').pop() + '：' + e.message); } }
    console.log('RESULT ' + JSON.stringify({ calls, failed }));
    process.exit(0);
  `;
  try {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000,
      env: { ...process.env, RECIPE_DATA: data, RECIPE_WARM: '0', RECIPE_COMFY_DETECT: '0', PORT: '' },
    });
    const line = (r.stdout || '').split('\n').find(l => l.startsWith('RESULT '));
    assert.ok(line, `子进程没跑完：${r.error?.message || ''}\n${r.stdout}\n${r.stderr}`);
    const { calls, failed } = JSON.parse(line.slice(7));
    assert.deepEqual(failed, [], '有模块导入失败');
    assert.deepEqual(calls, [], '导入时有模块调了 listen');
  } finally {
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
