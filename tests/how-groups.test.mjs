// 设计文档第五节第 4 步：平均分按模型 + LoRA 分组（app/public/model-ref.js 的 howGroups，页面和后台共用一份）。
// 一组 = 模型（档案 id）+ LoRA（文件 + 强度，四舍五入到 0.05；0 = 没挂）；强度不同算不同的组。
// 一版主要的那组 = 这一版设置的模型 + 它的方案现在挂的 LoRA（library() 给每个模型的 _loras）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, startServer, RECIPE } from './helpers.mjs';
import { howGroups, howKey, versionHowOf, runGroupHow } from '../app/model-caps.mjs';

const PX = 'noobai-xl-1.1-pixel-lora', NOOB = 'noobai-xl-1.1', PIX = 'pixel-art-xl-1.5';
const readProf = id => ({ id, ...JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', id + '.json'), 'utf8')) });
// _loras 是 library() 按方案算好给页面的；这里直接写
const PROFILES = [{ ...readProf(PX), _loras: [{ file: PIX, strength: 0.6 }] }, { ...readProf(NOOB), _loras: [] }, { ...readProf('seedream-5.5'), _loras: [] }];
const V = { id: 'v1', settings: { '模型': 'NoobAI-XL 1.1 + 像素 LoRA' } };
const how = (model, loras) => ({ model, loras });
// 一版里的各种图
const RUNS = [
  { id: 'r1', version: 'v1', score: 8, aiScore: 7, how: how(PX, [{ file: PIX, strength: 0.6 }]) },                       // 出图条出的，照方案
  { id: 'r2', version: 'v1', score: 6, aiScore: 6, comfy: { scheme: PX, loras: [{ file: PIX, strength: 0.6 }] } },          // 以前 ComfyUI 出的，按 comfy 推
  { id: 'r3', version: 'v1', score: 7, aiScore: null },                                                                     // 拖进来的，没记 LoRA：当作照方案
  { id: 'r4', version: 'v1', score: 5, aiScore: 4, how: how(PX, [{ file: PIX, strength: 0.75 }]) },                       // 强度不同
  { id: 'r5', version: 'v1', score: 3, aiScore: 4, comfy: { scheme: PX, loras: [{ file: PIX, strength: 0.74 }] } },         // 0.74 → 0.75，和 r4 一组
  { id: 'r6', version: 'v1', score: 9, aiScore: 8, how: how(PX, [{ file: 'detail', strength: 0.5 }, { file: PIX, strength: 0.6 }]) }, // 多挂一个 LoRA
  { id: 'r7', version: 'v1', score: 4, aiScore: 5, model: 'Seedream 5.5' },                                                // 换了模型（旧写法：名字）
  { id: 'r8', version: 'v1', score: 10, aiScore: 9, from: 'r4', op: 'fix-hand' },                                           // 修过的：跟原图那组，不算平均分
  { id: 'r9', version: 'v1', score: 2, aiScore: 2, how: how(PX, [{ file: PIX, strength: 0 }]) },                           // 强度 0 = 没挂
  { id: 'r10', version: 'v1', score: 1, aiScore: 1, how: how(PX, [{ file: PIX, strength: 0.6 }]), _off: [{ field: '步数' }] }, // 改过步数：照方案那组，但不算平均分
];
const ids = g => g.runs.map(x => x.id);

test('分组：旧图推出来的、有 LoRA 的、强度不同的；主要那组在前，后续跟原图', () => {
  const gs = howGroups(RUNS, V, PROFILES);
  assert.deepEqual(gs.map(g => [g.main, ids(g)]), [
    [true, ['r1', 'r2', 'r3', 'r10']],
    [false, ['r4', 'r5', 'r8']],
    [false, ['r6']],
    [false, ['r7']],
    [false, ['r9']],
  ]);
  assert.deepEqual(gs[1].how, how(PX, [{ file: PIX, strength: 0.75 }]), '强度四舍五入到 0.05');
  assert.deepEqual(gs[2].how.loras.map(l => l.file), ['detail', PIX], 'LoRA 按文件排，顺序不同也算一组');
  assert.deepEqual(gs[3].how, how('seedream-5.5', []));
  assert.deepEqual(gs[4].how, how(PX, []), '强度 0 = 没挂');
  assert.equal(howKey(versionHowOf(V, PROFILES)), gs[0].key);
  assert.equal(howKey(runGroupHow(RUNS[2], V, PROFILES)), gs[0].key, '拖进来的图没记 LoRA：按方案算');
});

test('这一版设置的那组没出过图：没有 main，图多的排前面；跨版本分组（传函数）也一样分', () => {
  const v2 = { id: 'v2', settings: { '模型': 'Seedream 5.5' } };
  const rs = RUNS.filter(x => x.how).map(x => ({ ...x, version: 'v2' }));
  const gs = howGroups(rs, v2, PROFILES);
  assert.ok(gs.every(g => !g.main));
  assert.deepEqual(ids(gs[0]), ['r1', 'r10'], '张数多的在前');
  const all = howGroups([...RUNS, ...rs.map(x => ({ ...x, id: x.id + 'b' }))], x => x.version === 'v1' ? V : v2, PROFILES);
  assert.equal(all.find(g => g.key === howKey(how(PX, [{ file: PIX, strength: 0.6 }]))).runs.length, 6);
});

// 页面脚本放进 vm：版本标题（runStats）、版本对比（diffStats）、模型页（modelStats）、经验依据（Lessons）的平均分是同一个数
function page() {
  const el = () => ({ addEventListener() {}, hasAttribute: () => false, getAttribute: () => null, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, style: {} });
  const ctx = { document: { getElementById: el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, documentElement: el(), body: el(), createElement: el },
    window: { fetch() {} }, location: { hash: '' }, addEventListener() {}, localStorage: { getItem: () => null, setItem() {} }, console };
  for (const f of ['lessons.js', 'model-ref.js', 'core.js', 'recipe-draw.js', 'recipe-diff.js', 'models.js'])
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8'), ctx, { filename: f });
  return ctx;
}

test('页面：版本标题、对比、模型页、经验依据的平均分一个算法', () => {
  const ctx = page();
  const R = { id: 'A', versions: [V], runs: RUNS };
  vm.runInNewContext('LIB = this.lib', Object.assign(ctx, { lib: { models: PROFILES, recipes: [R], modelFiles: [] } }));
  const st = JSON.parse(JSON.stringify(vm.runInNewContext('runStats(this.rs, this.v)', Object.assign(ctx, { rs: RUNS, v: V }))));
  // 主要那组：r1 8、r2 6、r3 7（r10 改过步数不算）→ 7；AI：7、6 → 6.5
  assert.equal(st.avg, 7);
  assert.equal(st.aiAvg, 6.5);
  assert.equal(st.runs.length, RUNS.length, '张数、打分按钮还是整版的');
  assert.equal(st.groups.length, 5);
  assert.match(st.primary.label, / 0\.6$/, '主要那组有名字：模型 + LoRA 和强度');
  const html = vm.runInNewContext('statsText(this.st, "v1") + howGroupsHtml(this.st, "v1")', Object.assign(ctx, { st: vm.runInNewContext('runStats(this.rs, this.v)', ctx) }));
  assert.match(html, /另外 4 组 ▸/);
  assert.match(html, /data-howgroups="v1" hidden/, '默认收起');
  assert.doesNotMatch(html, /出法/, '界面上不出现「出法」');
  // 只有一组、又是这一版设置的：和以前一样，不写组名、没有「另外」
  const one = vm.runInNewContext('statsText(runStats(this.rs1, this.v), "v1")', Object.assign(ctx, { rs1: RUNS.slice(0, 3) }));
  assert.doesNotMatch(one, /how-name|另外/);
  // 对比页
  const d = vm.runInNewContext('diffStats(this.rs, this.v)', ctx);
  assert.equal(d.avg, st.avg);
  // 经验依据：没写模型 = 这一版主要那组
  const ev = vm.runInNewContext('Lessons.evidenceOf({ text: "x", evidence: { compare: ["v1", { version: "v1", model: "Seedream 5.5" }] } }, LIB.recipes[0], LIB.recipes, LIB.models)', ctx);
  assert.equal(ev.sides[0].stats.mineAvg, st.avg);
  assert.equal(ev.sides[1].stats.mineAvg, 4);
  // 模型页：均分只算照方案出的（r1 r2 r3，按 runScore = 我的分优先）
  const ms = vm.runInNewContext(`modelStats(LIB.models.find(m => m.id === '${PX}'))`, ctx);
  assert.equal(ms.avg, '7.0');
  assert.equal(ms.runs.length, 9, '张数算这个模型的全部（r7 是即梦的）');
});

test('读库：每个模型带 _loras（方案现在挂的）；改了 LoRA 强度出的图没有 _off', async () => {
  const s = await startServer();
  try {
    const lib = (await s.api('GET', '/api/library')).json;
    const px = lib.models.find(m => m.id === PX);
    assert.deepEqual(px._loras, [{ file: PIX, strength: 0.6 }]);
    assert.deepEqual(lib.models.find(m => m.id === 'seedream-5.5')._loras, [], '在线模型没有');
    assert.ok(lib.recipes.find(r => r.id === RECIPE));
  } finally { await s.stop(); }
});
