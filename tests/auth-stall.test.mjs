// 查 AI 登录（claude auth status 要跑一两秒）时，后台不能卡住：页面上别的请求照常很快回来
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from './helpers.mjs';

// 假的 claude：查登录要 1.5 秒
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-slow-'));
const fake = path.join(fakeDir, 'claude');
fs.writeFileSync(fake, `#!${process.execPath}
if (process.argv.includes('auth')) setTimeout(() => console.log(JSON.stringify({ loggedIn: true })), 1500);
`);
fs.chmodSync(fake, 0o755);

let srv, oldBin;
before(async () => { oldBin = process.env.CLAUDE_BIN; process.env.CLAUDE_BIN = fake; srv = await startServer(); });
after(async () => {
  await srv?.stop();
  if (oldBin === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = oldBin;
  fs.rmSync(fakeDir, { recursive: true, force: true });
});

test('查登录的时候读库不用等它', { skip: process.platform === 'win32' && '假的 claude 是 shebang 脚本' }, async () => {
  await fetch(`${srv.base}/api/library`); // 第一次读库较慢，先读掉
  const t0 = performance.now();
  const status = fetch(`${srv.base}/api/ai/status`).then(r => r.json());
  await new Promise(r => setTimeout(r, 100));
  const t1 = performance.now();
  assert.equal((await fetch(`${srv.base}/api/library`)).status, 200);
  const libMs = performance.now() - t1;
  const st = await status;
  assert.equal(st.claude.ready, true);
  assert.ok(performance.now() - t0 >= 1400, '查登录确实跑了 1.5 秒');
  assert.ok(libMs < 700, `读库等了 ${Math.round(libMs)} 毫秒，被查登录卡住了`);
  // 记住了：再问马上回来
  const t2 = performance.now();
  await fetch(`${srv.base}/api/ai/status`).then(r => r.json());
  assert.ok(performance.now() - t2 < 700, '第二次问用记下的结果');
});

// 后台一启动就先查一遍登录：过一会儿第一次问马上有答案（不用等 1.5 秒）
test('启动时先在后台查好登录', { skip: process.platform === 'win32' && '假的 claude 是 shebang 脚本' }, async () => {
  const warm = await startServer({ CLAUDE_BIN: fake, RECIPE_WARM: '1' });
  try {
    await new Promise(r => setTimeout(r, 2500));
    const t0 = performance.now();
    const st = await fetch(`${warm.base}/api/ai/status`).then(r => r.json());
    assert.equal(st.claude.ready, true);
    assert.ok(performance.now() - t0 < 700, '启动时已经查过了');
  } finally { await warm.stop(); }
});

test('找 Claude、Codex 不用同步命令，启动时先查一遍', () => {
  const chat = fs.readFileSync(path.join(ROOT, 'app', 'chat.mjs'), 'utf8');
  const server = fs.readFileSync(path.join(ROOT, 'app', 'server.mjs'), 'utf8');
  assert.doesNotMatch(chat, /\b(execFileSync|spawnSync|execSync)\(/, '同步跑命令会卡住整个后台');
  assert.match(server, /chat\.warm\(\)/);
});
