// 「换衣服用新配方」：按每一版的参考图认出造型，把一套拆成新配方
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, RECIPE } from './helpers.mjs';

let srv;
before(async () => {
  srv = await startServer();
  // 和真实数据一样：v1-A 用日常装的参考图，v2 换成战斗装的；收藏一张 v2 的图
  const cp = path.join(srv.data, 'characters', 'Cirra', 'character.json');
  const c = JSON.parse(fs.readFileSync(cp, 'utf8'));
  c.looks.push({ id: 'combat', name: '战斗装', kind: 'outfit', folder: '02-combat', outfit: '', promptBlock: '', pitfalls: [] });
  fs.writeFileSync(cp, JSON.stringify(c));
  const rp = path.join(srv.data, 'recipes', RECIPE, 'recipe.json');
  const r = JSON.parse(fs.readFileSync(rp, 'utf8'));
  r.versions.find(v => v.id === 'v2').uploads[0].file = 'characters/Cirra/refs/02-combat/x.png';
  r.versions.find(v => v.id === 'v2').basedOn = 'v1-A';
  r.lessons = [{ text: '换战斗装以后更好', evidence: { compare: ['v1-A', 'v2'], runs: ['r1', 'r3'] } }];
  fs.writeFileSync(rp, JSON.stringify(r));
  const v2run = r.runs.find(x => x.version === 'v2');
  fs.writeFileSync(path.join(srv.data, 'favorites.json'), JSON.stringify({ files: [{ path: `recipes/${RECIPE}/${v2run.file}`, at: '2026-11-27T00:00:00Z' }] }));
  // v2 的文件夹里还有一张删掉的图
  fs.mkdirSync(path.join(srv.data, 'recipes', RECIPE, 'outputs', 'v2', '_deleted'), { recursive: true });
  fs.writeFileSync(path.join(srv.data, 'recipes', RECIPE, 'outputs', 'v2', '_deleted', 'old.png'), 'x');
});
after(async () => { await srv?.stop(); });

test('拆之前：认出两套衣服', async () => {
  const r = await srv.api('GET', `/api/recipes/${RECIPE}/split-plan`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.canSplit, true);
  assert.deepEqual(r.json.groups.map(g => [g.look, g.versions]), [['daily', ['v1-A']], ['combat', ['v2']]]);
});

test('拆出战斗装：版本、出图、文件、收藏都跟过去，原配方留下日常装', async () => {
  const before = JSON.parse(fs.readFileSync(path.join(srv.data, 'recipes', RECIPE, 'recipe.json'), 'utf8'));
  const res = await srv.api('POST', `/api/recipes/${RECIPE}/split`, { look: 'combat' });
  assert.equal(res.status, 200, res.text);
  const newId = res.json.id;
  assert.equal(newId, `${RECIPE}__combat`);
  const read = id => JSON.parse(fs.readFileSync(path.join(srv.data, 'recipes', id, 'recipe.json'), 'utf8'));
  const a = read(RECIPE), n = read(newId);
  assert.deepEqual(a.versions.map(v => v.id), ['v1-A']);
  assert.deepEqual(n.versions.map(v => v.id), ['v2']);
  assert.equal(n.look, 'combat');
  assert.equal(a.look, 'daily', '原配方剩下的都是日常装，造型跟着改');
  assert.equal(n.versions[0].basedOn, `${RECIPE}:v1-A`, '基于的版本留在原配方，写明出处');
  assert.equal(a.runs.length + n.runs.length, before.runs.length, '出图一张没少');
  // 经验两边各一份，依据里指向另一边的版本和出图加上配方 id
  assert.deepEqual(a.lessons[0].evidence, { compare: ['v1-A', `${newId}:v2`], runs: ['r1', `${newId}:r3`] });
  assert.deepEqual(n.lessons[0].evidence, { compare: [`${RECIPE}:v1-A`, 'v2'], runs: [`${RECIPE}:r1`, 'r3'] });
  for (const [id, r] of [[RECIPE, a], [newId, n]]) for (const x of r.runs) assert.ok(fs.existsSync(path.join(srv.data, 'recipes', id, x.file)), `${id} ${x.file}`);
  assert.ok(!fs.existsSync(path.join(srv.data, 'recipes', RECIPE, 'outputs', 'v2')), '原配方里 v2 的文件夹挪空删掉了');
  assert.ok(fs.existsSync(path.join(srv.data, 'recipes', newId, 'outputs', 'v2', '_deleted', 'old.png')), '删掉的图也跟过去');
  const fav = JSON.parse(fs.readFileSync(path.join(srv.data, 'favorites.json'), 'utf8')).files[0].path;
  assert.ok(fav.startsWith(`recipes/${newId}/`), '收藏跟着改：' + fav);
  // 读库时两个配方都在，整理时不会把挪过的图又记一遍
  const lib = (await srv.api('GET', '/api/library')).json;
  assert.equal(lib.recipes.find(x => x.id === RECIPE).runs.length, a.runs.length);
  assert.equal(lib.recipes.find(x => x.id === newId).runs.length, n.runs.length);
});

test('拆不了的情况报清楚', async () => {
  assert.equal((await srv.api('POST', `/api/recipes/${RECIPE}/split`, { look: 'daily' })).status, 400, '剩下的全是这套：不用拆');
  assert.equal((await srv.api('POST', `/api/recipes/${RECIPE}/split`, { look: 'nope' })).status, 400);
  assert.equal((await srv.api('GET', `/api/recipes/${RECIPE}/split-plan`)).json.canSplit, false, '拆完只剩一套了');
});
