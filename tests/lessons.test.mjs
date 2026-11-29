// 经验的依据（app/public/lessons.js）：分数按 evidence 现场算，不信文字里写的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from './helpers.mjs';

const ctx = {};
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'lessons.js'), 'utf8') + '\nthis.Lessons = Lessons;', ctx);
const { Lessons } = ctx;
const plain = x => JSON.parse(JSON.stringify(x)); // vm 里出来的对象换成这边的，deepEqual 才比得了

// 一个配方：v7、v8 两版；v8 有 Seedream 5.5 和 flash 两种模型、一个分支，还有一张修手的图
const run = (id, version, score, aiScore, extra = {}) => ({ id, version, score, aiScore, ...extra });
const R = {
  id: 'A', versions: [{ id: 'v7', settings: { 模型: 'Seedream 5.5' } }, { id: 'v8', settings: { 模型: 'Seedream 5.5' } }],
  runs: [
    run('r1', 'v7', 6, 5), run('r2', 'v7', 7, 6), run('r3', 'v7', 8, 7), run('r4', 'v7', 7, null),
    run('r5', 'v8', 8, 7), run('r6', 'v8', 9, 8), run('r7', 'v8', 8, 7), run('r8', 'v8', 7, null, { variant: '动作B' }),
    run('r9', 'v8', 4, 3, { model: 'Seedream 5.0 flash' }), run('r10', 'v8', null, 4, { model: 'Seedream 5.0 flash' }),
    run('r11', 'v8', 10, 9, { from: 'r5', op: 'fix-hand' }),
  ],
};
const B = { id: 'B', versions: [{ id: 'v1', settings: {} }], runs: [run('r1', 'v1', 9, 8)] };
const ALL = [R, B];

test('两版对比：我的平均分、AI 平均分、变化；修过的图不算', () => {
  const ev = plain(Lessons.evidenceOf({ text: '压短提示词没变差', evidence: { compare: ['v7', 'v8'] } }, R, ALL));
  assert.deepEqual(ev.sides.map(s => [s.label, s.stats.n, s.stats.mineAvg, s.stats.aiAvg]), [['v7', 4, 7, 6], ['v8', 6, 7.2, 5.8]]);
  assert.deepEqual(ev.delta, { mine: 0.2, ai: -0.2 });
  assert.deepEqual(ev.warns, []);
});

test('同一版换模型、只看某个分支、跨配方', () => {
  const m = plain(Lessons.evidenceOf({ text: 'x', evidence: { compare: [{ version: 'v8', model: 'Seedream 5.5' }, { version: 'v8', model: 'Seedream 5.0 flash' }] } }, R, ALL));
  assert.deepEqual(m.sides.map(s => s.stats.n), [4, 2], '没写 model 的出图算这一版设置里的模型');
  assert.equal(m.sides[1].stats.mineAvg, 4);
  assert.ok(m.warns.some(w => /样本少/.test(w)), 'flash 只有 1 张我评过的');
  const v = plain(Lessons.evidenceOf({ text: 'x', evidence: { compare: [{ version: 'v8', variant: '主提示词' }, { version: 'v8', variant: '动作B' }] } }, R, ALL));
  assert.deepEqual(v.sides.map(s => s.stats.n), [5, 1]);
  const x = plain(Lessons.evidenceOf({ text: 'x', evidence: { compare: ['v7', 'B:v1'], runs: ['r5', 'B:r1'] } }, R, ALL));
  assert.equal(x.sides[1].label, 'B:v1');
  assert.equal(x.sides[1].stats.mineAvg, 9);
  assert.deepEqual(x.runs.map(r => [r.id, r.missing]), [['r5', false], ['B:r1', false]]);
});

test('提醒：没写依据、文字里写死了分数、找不到版本和出图', () => {
  assert.deepEqual(plain(Lessons.evidenceOf({ text: '提示词里不要留占位符' }, R, ALL)).warns, ['没写依据']);
  assert.deepEqual(plain(Lessons.evidenceOf('旧的纯文字经验', R, ALL)).warns, ['没写依据']);
  const w = plain(Lessons.evidenceOf({ text: 'AI 平均 3.6 → 3.75', evidence: { compare: ['v7', 'v99'], runs: ['r404'] } }, R, ALL)).warns;
  assert.ok(w.some(x => /写死了分数/.test(x)));
  assert.ok(w.includes('找不到 v99'));
  assert.ok(w.includes('找不到出图 r404'));
  for (const t of ['我打的分两边都是 4.25（各 2 张）', '均分 7.1', '6 → 8']) assert.ok(Lessons.hasHardScore(t), t);
  for (const t of ['参考强度 60', '1344×768，8 步', '提示词从 1040 字压到 300 字']) assert.ok(!Lessons.hasHardScore(t), t);
});

test('拆配方：依据里指向另一边的版本、出图加上配方 id', () => {
  const lessons = [{ text: 'a', evidence: { compare: ['v6', 'v7'], runs: ['r1', 'r60'] } }, { text: 'b', evidence: { compare: [{ version: 'v6', model: 'm' }, 'v7'] } }, { text: 'c' }, '纯文字'];
  const newer = { versions: [{ id: 'v7' }], runs: [{ id: 'r60' }] };
  const out = plain(Lessons.requalify(lessons, newer, 'OLD'));
  assert.deepEqual(out[0].evidence, { compare: ['OLD:v6', 'v7'], runs: ['OLD:r1', 'r60'] });
  assert.deepEqual(out[1].evidence.compare, [{ version: 'v6', model: 'm', recipe: 'OLD' }, 'v7']);
  assert.deepEqual(out.slice(2), [{ text: 'c' }, '纯文字']);
});
