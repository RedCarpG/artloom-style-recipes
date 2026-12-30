// 挑图（docs/design/chat-first.md 第 ② 步）：run.pick = best | ok | drop，PATCH runs/:run 认 pick；
// 一批里第一次挑，同一批没挑过的记成 ok；即梦那次记进来的（runs/from-drafts）记 run.batch；
// 页面上「我的分」= 打的星 → 挑的折算（最好 8、一般 6、不要 3）→ AI 的；没有 pick 的旧数据平均分和以前一样。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, FIXTURE, RECIPE, startServer } from './helpers.mjs';

test('PATCH pick：第一次挑把同一批记成 ok，取消、不认的值、别的批不动', async () => {
  const srv = await startServer();
  try {
    const p = path.join(srv.data, 'recipes', RECIPE, 'recipe.json');
    const r = JSON.parse(fs.readFileSync(p, 'utf8')), v = r.versions.at(-1).id, f = r.runs[0].file;
    const add = (id, extra) => ({ id, version: v, date: '2026-12-06', file: f, score: null, notes: '', ...extra });
    r.runs.push(add('p1', { comfy: { batch: 'b1' } }), add('p2', { comfy: { batch: 'b1' } }), add('p3', { comfy: { batch: 'b1' }, score: 9 }),
      add('p4', { batch: 'd1' }), add('p5', {}));
    fs.writeFileSync(p, JSON.stringify(r, null, 2));
    const patch = (id, body) => srv.api('PATCH', `/api/recipes/${RECIPE}/runs/${id}`, body);
    const picks = () => Object.fromEntries(JSON.parse(fs.readFileSync(p, 'utf8')).runs.filter(x => /^p\d$/.test(x.id)).map(x => [x.id, x.pick ?? null]));

    const res = await patch('p2', { pick: 'best' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.pick, 'best');
    assert.deepEqual(picks(), { p1: 'ok', p2: 'best', p3: 'ok', p4: null, p5: null }, '同一批没挑过的记成 ok，别的批不动');
    assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).runs.find(x => x.id === 'p3').score, 9, '打过的分不动');
    // 这一批已经挑过：再挑一张不会把别的改回 ok
    await patch('p1', { pick: 'drop' });
    await patch('p3', { pick: 'best' });
    assert.deepEqual(picks(), { p1: 'drop', p2: 'best', p3: 'best', p4: null, p5: null });
    // null 去掉；不认的值报错
    assert.equal((await patch('p1', { pick: null })).status, 200);
    assert.equal(picks().p1, null);
    assert.equal((await patch('p1', { pick: 'great' })).status, 400);
    // 没有批的（拖进来的图）：只改它自己
    await patch('p5', { pick: 'drop' });
    assert.deepEqual(picks(), { p1: null, p2: 'best', p3: 'best', p4: null, p5: 'drop' });
  } finally { await srv.stop(); }
});

test('runs/from-drafts：同一次记进来的几张记同一个 batch，下一次另一个', async () => {
  const srv = await startServer();
  try {
    const day = path.join(srv.data, 'drafts', 'ArtLoom', '2026-12-06');
    fs.mkdirSync(day, { recursive: true });
    const png = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
    const files = [1, 2, 3].map(i => { const f = path.join(day, `p${i}.png`); fs.writeFileSync(f, Buffer.concat([png, Buffer.from([i])])); return `drafts/ArtLoom/2026-12-06/p${i}.png`; });
    const v = JSON.parse(fs.readFileSync(path.join(srv.data, 'recipes', RECIPE, 'recipe.json'), 'utf8')).versions.at(-1).id;
    const a = await srv.api('POST', `/api/recipes/${RECIPE}/runs/from-drafts`, { files: files.slice(0, 2), version: v });
    assert.equal(a.status, 200, a.text);
    await new Promise(r => setTimeout(r, 5)); // batch 按时间起名
    const b = await srv.api('POST', `/api/recipes/${RECIPE}/runs/from-drafts`, { files: files.slice(2), version: v });
    const [x1, x2] = a.json, [x3] = b.json;
    assert.ok(x1.batch && x1.batch === x2.batch, '同一次的一批');
    assert.ok(x3.batch && x3.batch !== x1.batch, '下一次另一批');
  } finally { await srv.stop(); }
});

// ---- 页面：折算、平均分、挑图格子 ----
const read = f => fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8');
function page(lib) {
  const el = (tag = 'div') => ({ tag, innerHTML: '', append() {}, appendChild() {}, addEventListener() {}, removeAttribute() {}, hasAttribute: () => false, getAttribute: () => null, setAttribute() {},
    querySelector: () => null, querySelectorAll: () => [], contains: () => false, matches: () => false, closest: () => null, classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, style: { setProperty() {} } });
  const view = el();
  const ctx = { document: { getElementById: id => id === 'view' ? view : el(), querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, documentElement: el(), body: el(), createElement: el },
    window: { fetch: () => new Promise(() => {}), addEventListener() {} }, fetch: () => new Promise(() => {}), location: { hash: '#/recipe/c__s' }, addEventListener() {}, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    MutationObserver: class { observe() {} }, IntersectionObserver: class { observe() {} }, localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false }), console };
  const files = [...read('index.html').matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(f => !['app.js', 'chat.js'].includes(f));
  for (const f of files) vm.runInNewContext(read(f), ctx, { filename: f });
  vm.runInNewContext('LIB = this.lib; cleanScores(LIB); var keptFor = ""; drawModelsCache = this.models; FAV = new Set();', Object.assign(ctx, { lib, models: [] }));
  return { view, run: code => vm.runInNewContext(code, ctx) };
}
const LIB0 = { characters: [{ id: 'c', name: 'Cirra', _dir: 'characters/c', looks: [] }], styles: [{ id: 's', name: '厚涂', _dir: 'styles/s' }],
  models: [{ id: 'seedream-5.5', name: 'Seedream 5.5', tool: '即梦' }], modelFiles: [], tools: [] };
const recipe = runs => ({ id: 'c__s', _dir: 'recipes/c__s', character: 'c', style: 's',
  versions: [{ id: 'v1', settings: { '模型': 'Seedream 5.5' }, prompt: 'a', uploads: [] }],
  runs: runs.map((x, i) => ({ version: 'v1', file: `outputs/v1/${x.id}.png`, date: '2026-12-06', ...x })) });

test('折算：有星看星，只挑的按 8 / 6 / 3，都没有看 AI；不认的 pick 当没挑', () => {
  const p = page({ ...LIB0, recipes: [] });
  assert.deepEqual(JSON.parse(p.run(`JSON.stringify([{ score: 4, pick: 'best', aiScore: 9 }, { pick: 'best', aiScore: 2 }, { pick: 'ok' }, { pick: 'drop' }, { aiScore: 5 }, {}].map(runScore))`)),
    [4, 8, 6, 3, 5, null]);
  const q = page({ ...LIB0, recipes: [recipe([{ id: 'r1', pick: '<img onerror=x>' }])] });
  assert.equal(q.run('LIB.recipes[0].runs[0].pick'), undefined);
});

test('平均分：没有 pick 的旧数据和以前一样；挑过的算进我的平均分，待评只数没挑也没打的', () => {
  const old = [{ id: 'r1', score: 6 }, { id: 'r2', score: 9, aiScore: 5 }, { id: 'r3', aiScore: 7 }];
  const p = page({ ...LIB0, recipes: [recipe(old)] });
  const st = JSON.parse(p.run('JSON.stringify((({ runs, groups, primary, ...s }) => s)(plainStats(LIB.recipes[0].runs)))'));
  assert.equal(st.avg, 7.5, '旧数据：只算打了星的两张');
  assert.equal(st.unscored, 1);
  assert.equal(st.aiAvg, 6);
  assert.equal(st.picked, 0);

  const q = page({ ...LIB0, recipes: [recipe([...old, { id: 'r4', comfy: { batch: 'b' }, pick: 'best' }, { id: 'r5', comfy: { batch: 'b' }, pick: 'drop' }, { id: 'r6', comfy: { batch: 'b' }, pick: 'ok', score: 10 }])] });
  const s2 = JSON.parse(q.run('JSON.stringify((({ runs, groups, primary, ...s }) => s)(plainStats(LIB.recipes[0].runs)))'));
  assert.equal(s2.avg, Math.round((6 + 9 + 8 + 3 + 10) / 5 * 10) / 10);
  assert.equal(s2.unscored, 1, 'r3 只有 AI 分');
  assert.equal(s2.picked, 2);
  assert.equal(s2.starred, 3);
});

test('配方页：最新一批在出图条下面有挑图格子（★ 最好、✕ 不要、不要的折起来）；打完分的旧批不出', () => {
  const runs = [{ id: 'r1', comfy: { batch: 'old' }, score: 7 }, { id: 'r2', comfy: { batch: 'old' }, score: 8 },
    { id: 'r3', comfy: { batch: 'new' } }, { id: 'r4', comfy: { batch: 'new' }, pick: 'drop' }, { id: 'r5', comfy: { batch: 'new' }, pick: 'best' }, { id: 'r6', comfy: { batch: 'new' } }];
  const p = page({ ...LIB0, recipes: [recipe(runs)] });
  p.run('pageRecipe("c__s")');
  const h = p.view.innerHTML;
  assert.ok(h.indexOf('class="pk-grid"') < h.indexOf('class="panel recipe-refs"'), '在参考图上面');
  assert.equal(h.split('class="pk-grid"').length, 2, '只有一处');
  const grid = h.slice(h.indexOf('class="pk-grid"'), h.indexOf('class="panel recipe-refs"'));
  assert.ok(grid.length > 0, '有挑图格子');
  assert.match(grid, /data-pkids="r3,r4,r5,r6"/, '只是新的那一批，按出图顺序');
  assert.match(grid, /挑选完成 · 最好 1 张 · 不要 1 张/);
  assert.match(grid, /data-pick-state="best"[\s\S]*data-pkset="best" data-pkrun="r5" aria-pressed="true"/);
  assert.match(grid, /<details class="pk-drop"><summary[^>]*>不要的 1 张/);
  assert.match(grid, /data-aiscore=[^>]*>让 AI 先排/, '4 张以上给「让 AI 先排」');
  assert.match(h, /class="run[^"]*dropped/, '出图卡上不要的变暗');
  assert.match(h, /data-picksrun="r5"[^>]*><button type="button" data-pickset="best" aria-pressed="true"/, '出图卡上三个按钮，挑的那个是按下的');
  assert.match(h, /<span class="tag score-tag"[^>]*>8 分<\/span>/, '打过具体分的，分还在、写在旁边');
  assert.doesNotMatch(h, /class="stars"/, '不再一排十颗星');

  // 都挑完了：最新的一版下次打开还在，接着写下一版；后面有了新的一版就不出了
  runs.forEach(x => { x.pick ??= 'ok'; });
  p.run('pageRecipe("c__s")');
  assert.match(p.view.innerHTML, /class="pk-grid"/);
  const p2 = page({ ...LIB0, recipes: [recipe(runs)] });
  p2.run('pageRecipe("c__s")');
  assert.match(p2.view.innerHTML, /class="pk-grid"/);
  assert.match(p2.view.innerHTML, /data-nextform/);
  const r3 = recipe(runs);
  r3.versions.push({ ...r3.versions[0], id: 'v2' });
  const p3 = page({ ...LIB0, recipes: [r3] });
  p3.run('ui.version.c__s = "v1"; pageRecipe("c__s")');
  assert.doesNotMatch(p3.view.innerHTML, /class="pk-grid"|data-nextform/);

  // 旧批都打了分、新批没有 batch：不出格子
  const q = page({ ...LIB0, recipes: [recipe([{ id: 'r1', comfy: { batch: 'old' }, score: 7 }, { id: 'r2' }])] });
  q.run('pageRecipe("c__s")');
  assert.doesNotMatch(q.view.innerHTML, /class="pk-grid"/);
});
