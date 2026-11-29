// JSON 里写坏的路径不能拿去挪文件；「问 AI」的撤销只撤 AI 改的地方，用户后来（和 AI 说话期间）的改动保留
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, RECIPE } from './helpers.mjs';
import { changedPaths, revertJson } from '../app/undo-merge.mjs';

// 假的 claude：查登录时说已登录；被叫去说话时把第一张出图的 AI 分改成 3，等 1.5 秒（期间测试在页面上改分），再说「好了」
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
const fake = path.join(fakeDir, 'claude');
fs.writeFileSync(fake, `#!${process.execPath}
const fs = require('fs');
if (process.argv.includes('auth')) { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
const p = 'recipes/${RECIPE}/recipe.json';
const r = JSON.parse(fs.readFileSync(p, 'utf8'));
r.runs[0].aiScore = 3; r.runs[0].aiNotes = 'AI 写的';
fs.writeFileSync(p, JSON.stringify(r, null, 2));
setTimeout(() => { console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '改好了' })); process.exit(0); }, 1500);
`);
fs.chmodSync(fake, 0o755);
process.env.CLAUDE_BIN = fake;

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); fs.rmSync(fakeDir, { recursive: true, force: true }); });
const recipeFile = () => path.join(srv.data, 'recipes', RECIPE, 'recipe.json');
const readRecipe = () => JSON.parse(fs.readFileSync(recipeFile(), 'utf8'));

test('撤销的合并：只改回 AI 改过的地方', () => {
  const before = { runs: [{ id: 'r1', aiScore: 7 }, { id: 'r2', score: null }], x: 1 };
  const after = { runs: [{ id: 'r1', aiScore: 3, aiNotes: 'AI' }, { id: 'r2', score: null }], x: 1 };
  assert.deepEqual(changedPaths(before, after).map(p => p.join('.')), ['runs.0.aiScore', 'runs.0.aiNotes']);
  // 之后用户给 r2 打了 9 分：撤销后 r1 回到 7、没有 aiNotes，r2 的 9 分保留
  const now = structuredClone(after); now.runs[1].score = 9;
  const a = revertJson(before, after, now);
  assert.deepEqual(a.value, { runs: [{ id: 'r1', aiScore: 7 }, { id: 'r2', score: 9 }], x: 1 });
  assert.deepEqual(a.conflicts, []);
  // 用户后来把 AI 写的 3 分改成了 5：这处不动，报冲突；aiNotes 照样撤
  const now2 = structuredClone(after); now2.runs[0].aiScore = 5;
  const b = revertJson(before, after, now2);
  assert.equal(b.value.runs[0].aiScore, 5);
  assert.ok(!('aiNotes' in b.value.runs[0]));
  assert.deepEqual(b.conflicts, ['runs.0.aiScore']);
  // AI 说话期间用户在页面上改的地方：不算 AI 的改动
  const userEdit = { prev: before, next: { ...structuredClone(before), x: 2 } };
  const after3 = { ...structuredClone(after), x: 2 };
  assert.equal(revertJson(before, after3, after3, [userEdit]).value.x, 2);
  // AI 删掉的字段加回来
  assert.deepEqual(revertJson({ a: 1, b: 2 }, { a: 1 }, { a: 1 }).value, { a: 1, b: 2 });
});

test('「问 AI」撤销：AI 说话期间和之后，用户在页面上打的分都保留', { skip: process.platform === 'win32' && '假的 claude 是 shebang 脚本，Windows 上跑不了' }, async () => {
  const orig = readRecipe();
  const [r1, r2, r3] = orig.runs;
  // 发一句话，AI 要 1.5 秒；这期间在页面上给 r2 打 2 分
  const talk = fetch(`${srv.base}/api/chat`, { method: 'POST', headers: { Origin: srv.base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ctx: `recipe:${RECIPE}`, text: '改一下分', provider: 'claude' }) }).then(r => r.text());
  await new Promise(r => setTimeout(r, 700));
  assert.equal((await srv.api('PATCH', `/api/recipes/${RECIPE}/runs/${r2.id}`, { score: 2 })).status, 200);
  const lines = (await talk).trim().split('\n').map(l => JSON.parse(l));
  const done = lines.find(l => l.type === 'done');
  assert.ok(done, '说完了：' + JSON.stringify(lines));
  assert.equal(readRecipe().runs[0].aiScore, 3, 'AI 改了');
  // 说完以后再给 r3 打 1 分
  assert.equal((await srv.api('PATCH', `/api/recipes/${RECIPE}/runs/${r3.id}`, { score: 1 })).status, 200);

  const u = await srv.api('POST', '/api/chat/undo', { ctx: `recipe:${RECIPE}`, turn: done.turn });
  assert.equal(u.status, 200, u.text);
  assert.deepEqual(u.json.conflicts, []);
  const now = readRecipe();
  assert.equal(now.runs[0].aiScore ?? null, r1.aiScore ?? null, 'AI 改的分撤掉了');
  assert.ok(!('aiNotes' in now.runs[0]) || now.runs[0].aiNotes === r1.aiNotes, 'AI 写的评价撤掉了');
  assert.equal(now.runs[1].score, 2, 'AI 说话期间打的分还在');
  assert.equal(now.runs[2].score, 1, '之后打的分还在');
});

test('造型文件夹写成 ../../ 也挪不到外面去', async () => {
  const outside = path.join(path.dirname(srv.data), 'escape-look-' + path.basename(srv.data));
  const r = await srv.api('PATCH', '/api/characters/Cirra/looks/daily', { folder: '../../../' + path.basename(outside) });
  assert.equal(r.status, 200, r.text);
  assert.ok(!fs.existsSync(outside), '外面没有多出文件夹');
  const c = JSON.parse(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'));
  const l = c.looks.find(x => x.id === 'daily');
  assert.ok(!/[\\/]/.test(l.folder) && !l.folder.startsWith('.'), '存下来的是一层干净的名字：' + l.folder);
  assert.ok(c.refs.filter(x => x.look === 'daily').every(x => fs.existsSync(path.join(srv.data, 'characters', 'Cirra', x.file))), '参考图都还在卡片文件夹里');

  // AI 直接把坏的 folder 写进 JSON：读库时改成干净的名字，不在外面建文件夹
  const cp = path.join(srv.data, 'characters', 'Cirra', 'character.json');
  const c2 = JSON.parse(fs.readFileSync(cp, 'utf8'));
  c2.looks[0].folder = '../../../' + path.basename(outside) + '-2';
  fs.writeFileSync(cp, JSON.stringify(c2));
  assert.equal((await srv.api('GET', '/api/library')).status, 200);
  assert.ok(!fs.existsSync(outside + '-2'));
});

test('出图记录的 file 写成 ../../ 时，不会把外面的文件挪进来', async () => {
  const victim = path.join(path.dirname(srv.data), 'victim-' + path.basename(srv.data) + '.txt');
  fs.writeFileSync(victim, '别动我');
  try {
    const p = recipeFile();
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    r.runs[1].file = path.relative(path.dirname(p), victim).split(path.sep).join('/');
    fs.writeFileSync(p, JSON.stringify(r));
    const res = await srv.api('PATCH', `/api/recipes/${RECIPE}/runs/${r.runs[1].id}`, { variant: '动作B' });
    assert.ok(res.status === 200 || res.status === 400, res.text);
    assert.ok(fs.existsSync(victim), '外面的文件还在原地');
    assert.equal(fs.readFileSync(victim, 'utf8'), '别动我');
  } finally { fs.rmSync(victim, { force: true }); }
});
