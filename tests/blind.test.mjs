// 盲评打分：AI 不看 recipe.json（里面有用户的分和评价），分写进 ai-scores.json，说完后 ArtLoom 并进出图记录
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, RECIPE, ROOT } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

// 假的 claude：把收到的参数记下来；像盲评那样只写 ai-scores.json（r2 给 6 分，r3 给 99 分——要被压到 10）
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
const fake = path.join(fakeDir, 'claude'), argsLog = path.join(fakeDir, 'args.json');
fs.writeFileSync(fake, `#!${process.execPath}
const fs = require('fs');
if (process.argv.includes('auth')) { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));
fs.writeFileSync('recipes/${RECIPE}/ai-scores.json', JSON.stringify({ runs: [
  { id: 'r2', aiScore: 6, aiNotes: '好：构图\\n不好：手' }, { id: 'r3', aiScore: 99 }, { id: 'r404', aiScore: 5 } ] }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '打完了' }));
`);
fs.chmodSync(fake, 0o755);
process.env.CLAUDE_BIN = fake;

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); fs.rmSync(fakeDir, { recursive: true, force: true }); });
const recipeFile = () => path.join(srv.data, 'recipes', RECIPE, 'recipe.json');
const readRecipe = () => JSON.parse(fs.readFileSync(recipeFile(), 'utf8'));

function hook(filePath, blind) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'app', 'chat-hook.mjs'), os.tmpdir(), ...(blind ? ['--blind'] : []), '--root', srv.data],
    { input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: filePath }, cwd: srv.data }), encoding: 'utf8' });
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

test('钩子：盲评时不让读 recipe.json，别的文件照常；不是盲评时不拦', () => {
  assert.equal(hook(`recipes/${RECIPE}/recipe.json`, true)?.permissionDecision, 'deny');
  assert.equal(hook(`recipes/${RECIPE}/recipe.json::full`, true)?.permissionDecision, 'deny');
  assert.equal(hook('characters/Cirra/character.json', true), null, '角色卡能读');
  assert.equal(hook(`recipes/${RECIPE}/recipe.json`, false), null, '平时能读');
});

test('盲评一句话：分并进出图记录、文件删掉、用户的分不动；能撤销', { skip: process.platform === 'win32' && '假的 claude 是 shebang 脚本' }, async () => {
  const orig = readRecipe();
  const text = await fetch(`${srv.base}/api/chat`, { method: 'POST', headers: { Origin: srv.base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ctx: `recipe:${RECIPE}`, text: '打分', provider: 'claude', fresh: true, blind: true }) }).then(r => r.text());
  const lines = text.trim().split('\n').map(l => JSON.parse(l));
  const done = lines.find(l => l.type === 'done');
  assert.ok(done, text);
  // 给 claude 的参数：钩子带了 --blind，Grep 关了
  const args = JSON.parse(fs.readFileSync(argsLog, 'utf8'));
  assert.ok(args.some(a => a.includes('--blind')), '钩子带 --blind');
  assert.equal(args[args.indexOf('--disallowedTools') + 1], 'Grep');
  const now = readRecipe();
  const run = id => now.runs.find(x => x.id === id), was = id => orig.runs.find(x => x.id === id);
  assert.equal(run('r2').aiScore, 6);
  assert.equal(run('r2').aiNotes, '好：构图\n不好：手');
  assert.equal(run('r3').aiScore, 10, '超出 10 分的压到 10');
  assert.equal(run('r2').score, was('r2').score, '用户的分不动');
  assert.ok(!fs.existsSync(path.join(srv.data, 'recipes', RECIPE, 'ai-scores.json')), '并完就删了');
  assert.ok(lines.some(l => l.type === 'tool' && /2 张出图的 AI 评分/.test(l.text) && /r404/.test(l.text)), '告诉用户写了几张、哪张没找到');
  assert.ok(done.changed.includes(`recipes/${RECIPE}/recipe.json`), '算这句的改动');
  // 撤销：AI 分回到原来的样子
  const u = await srv.api('POST', '/api/chat/undo', { ctx: `recipe:${RECIPE}`, turn: done.turn });
  assert.equal(u.status, 200, u.text);
  const back = readRecipe();
  assert.equal(back.runs.find(x => x.id === 'r2').aiScore ?? null, was('r2').aiScore ?? null);
  assert.equal(back.runs.find(x => x.id === 'r3').aiScore ?? null, was('r3').aiScore ?? null);
});

test('页面发的打分的话：带着提示词，没有用户的分和评价，标了盲评', { skip: !chromium && '没装 playwright' }, async () => {
  const p = recipeFile(), r = JSON.parse(fs.readFileSync(p, 'utf8'));
  r.runs.forEach(x => { x.notes = '用户自己写的秘密评价'; x.aiScore = null; });
  fs.writeFileSync(p, JSON.stringify(r));
  const b = await chromium.launch();
  try {
    const pg = await b.newPage();
    await pg.goto(`${srv.base}/#/recipe/${RECIPE}`);
    await pg.waitForTimeout(800);
    // 打分的话点的时候才拼（fillAiScore），这里照点击时那样先拼好再读
    const btn = await pg.evaluate(() => { const x = [...document.querySelectorAll('[data-askclaude]')].find(b => /打分/.test(b.textContent)); if (x?.dataset.aiscore) fillAiScore(x); return x && { ask: x.dataset.askclaude, blind: 'askblind' in x.dataset, confirm: x.dataset.askconfirm, images: JSON.parse(x.dataset.askimages || '[]') }; });
    assert.ok(btn, '有打分按钮');
    assert.equal(btn.blind, true);
    assert.match(btn.confirm || '', /要打分的/, '点了先问一句');
    assert.ok(btn.images.length, '附上要打分的图');
    const v = r.versions.find(x => btn.ask.includes(` ${x.id} 版`)) || r.versions.at(-1);
    assert.ok(btn.ask.includes(v.prompt.slice(0, 30)), '提示词写在话里');
    assert.ok(btn.ask.includes('ai-scores.json'));
    assert.match(btn.ask, /不要打开 .*recipe\.json/);
    assert.ok(!btn.ask.includes('秘密评价'), '没有用户的评价');
    assert.ok(!/我的评分|score 是用户/.test(btn.ask), '没提用户的分');
  } finally { await b.close(); }
});
