// 这一版的默认出法 v.draw（docs/design/chat-first.md 第 ③ 步）：挑出第一张「最好」自动记它那组；已经有了、另一组的只给按钮；
// PUT versions/:vid/draw 改、去掉，都能撤销；versionHowOf 先看它（主要那组、出图提议的默认跟着变）；没有它和以前一样
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, RECIPE, startServer } from './helpers.mjs';
import { versionHowOf, howGroups, drawLoraMap, versionDrawOf } from '../app/model-caps.mjs';
import { checkPlan } from '../app/chat-draw.mjs';

const NOOB = 'noobai-xl-1.1', SEED = 'seedream-5.5';
const readProf = id => ({ id, ...JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', id + '.json'), 'utf8')) });
// 方案挂一个 LoRA（_loras 是 library() 给的方案现在挂的），好看出 v.draw 改了强度、去掉
const PROFILES = [{ ...readProf(NOOB), _loras: [{ file: 'pixel-art-xl-1.5', strength: 0.6 }] }, { ...readProf(SEED), _loras: [] }];
const run = (id, how, extra = {}) => ({ id, version: 'v1', file: `outputs/v1/${id}.png`, how, ...extra });

test('versionHowOf：没有 draw 照设置的模型 + 方案；有了照 draw；转换配方不认 draw', () => {
  const v = { id: 'v1', settings: { '模型': 'NoobAI-XL 1.1' } };
  assert.deepEqual(versionHowOf(v, PROFILES), { model: NOOB, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.6 }] });
  const d = { ...v, draw: { model: NOOB, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.82 }], params: { count: 4 } } };
  assert.deepEqual(versionHowOf(d, PROFILES), { model: NOOB, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.8 }] }, '强度按 0.05 取整，和分组一样');
  assert.deepEqual(versionHowOf({ ...v, draw: { model: SEED, loras: [] } }, PROFILES), { model: SEED, loras: [] }, '可以换成别的模型');
  assert.equal(versionDrawOf({ ...d, steps: [{ type: 'ai', model: NOOB }] }, PROFILES), null, '转换配方不认');
  assert.deepEqual(drawLoraMap({ model: NOOB, loras: [] }, PROFILES), { 'pixel-art-xl-1.5': 0 }, '方案里有、默认里没有的写 0');
});

test('howGroups：没有 draw 时主要那组和以前一样；有了主要那组换成它', () => {
  const v = { id: 'v1', settings: { '模型': 'NoobAI-XL 1.1' } };
  const runs = [run('a', { model: NOOB, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.6 }] }), run('b', { model: NOOB, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.6 }] }),
    run('c', { model: SEED }), run('d', {}, { model: 'Seedream 5.5' })];
  const before = howGroups(runs, v, PROFILES);
  assert.equal(before[0].main, true);
  assert.deepEqual(before[0].runs.map(x => x.id), ['a', 'b']);
  const after = howGroups(runs, { ...v, draw: { model: SEED, loras: [] } }, PROFILES);
  assert.equal(after[0].main, true);
  assert.deepEqual(after[0].runs.map(x => x.id), ['c', 'd'], '记了即梦当默认：即梦那组成了主要的');
  assert.equal(after[1].main, false);
});

test('出图提议：不写模型、张数、比例时照 draw；写了照写的', () => {
  const recipe = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'data', 'recipes', RECIPE, 'recipe.json'), 'utf8'));
  const v = recipe.versions.at(-1);
  v.renders = [{ model: 'NoobAI-XL 1.1', prompt: '1girl, silver hair', settings: { '模型': 'NoobAI-XL 1.1' } }];
  v.draw = { model: NOOB, loras: [], params: { count: 3, ratio: '3:4' } };
  const env = {
    models: [{ id: NOOB, name: 'NoobAI-XL 1.1', engine: 'comfyui', profile: NOOB, caps: { kind: 'local', count: [1, 4], maxRefs: 0, loras: true } },
      { id: SEED, name: 'Seedream 5.5', engine: 'jimeng', profile: SEED, caps: { kind: 'online', count: [1, 4], ratios: ['1:1', '3:4', '16:9'], resolutions: ['2K'], maxRefs: 10 } }],
    profiles: PROFILES, readRecipe: id => (id === RECIPE ? recipe : null), recipes: () => [recipe],
    loraIds: () => new Set(['pixel-art-xl-1.5']), loraName: id => id, fitOf: () => ({}), comfyUp: true, refExists: () => true,
  };
  const p = checkPlan({ kind: 'recipe', recipe: RECIPE, version: v.id }, env);
  assert.equal(p.blocked, '', JSON.stringify(p));
  assert.equal(p.model, NOOB, '设置里是即梦，默认出法是 NoobAI');
  assert.equal(p.count, 3);
  assert.equal(p.ratio, '3:4');
  const q = checkPlan({ kind: 'recipe', recipe: RECIPE, version: v.id, count: 1, model: SEED }, env);
  assert.equal(q.model, SEED);
  assert.equal(q.count, 1);
  assert.equal(q.ratio, ratioOfSettings(v), '换了模型不照 draw 的比例');
});
const ratioOfSettings = v => String(v.settings?.['比例'] || '').match(/\d+:\d+/)?.[0] || '1:1';

test('挑「最好」：没有默认时自动记、能撤销；已经有了另一组的不改，只告诉页面', async () => {
  const srv = await startServer();
  try {
    const p = path.join(srv.data, 'recipes', RECIPE, 'recipe.json');
    const r = JSON.parse(fs.readFileSync(p, 'utf8')), v = r.versions.at(-1), f = r.runs[0].file;
    assert.equal(v.draw, undefined);
    const add = (id, how, batch) => ({ id, version: v.id, date: '2026-12-07', file: f, score: null, notes: '', how, ...(batch ? { batch } : {}) });
    r.runs.push(add('q1', { model: SEED, params: { ratio: '3:4', resolution: '2K' } }, 'd1'), add('q2', { model: SEED, params: { ratio: '3:4' } }, 'd1'),
      add('q3', { model: NOOB }, 'd2'));
    fs.writeFileSync(p, JSON.stringify(r, null, 2));
    const patch = (id, body) => srv.api('PATCH', `/api/recipes/${RECIPE}/runs/${id}`, body);
    const draw = () => JSON.parse(fs.readFileSync(p, 'utf8')).versions.find(x => x.id === v.id).draw;

    const a = await patch('q1', { pick: 'drop' });
    assert.equal(a.json._draw, undefined, '「不要」不记');
    assert.equal(draw(), undefined);
    const b = await patch('q2', { pick: 'best' });
    assert.equal(b.status, 200, b.text);
    assert.equal(b.json.pick, 'best');
    assert.equal(b.json._draw.set, true);
    assert.deepEqual(draw(), { model: SEED, loras: [], params: { count: 2, ratio: '3:4' }, from: 'q2' }, '张数是那一批出的张数');
    // 撤销：去掉
    assert.equal((await srv.api('POST', '/api/undo', { token: b.json._draw.undo })).status, 200);
    assert.equal(draw(), undefined);
    // 再记上；另一组挑「最好」不改，回 other
    await patch('q2', { pick: 'ok' });
    await patch('q2', { pick: 'best' });
    assert.equal(draw().from, 'q2');
    const c = await patch('q3', { pick: 'best' });
    assert.deepEqual(c.json._draw, { other: true, from: 'q3' });
    assert.equal(draw().model, SEED, '已经有默认：不自动改');
    // 同一组的再挑「最好」什么都不说
    const d = await patch('q1', { pick: 'best' });
    assert.equal(d.json._draw, undefined);
  } finally { await srv.stop(); }
});

test('PUT versions/:vid/draw：照一张图记、直接写、去掉，撤销还原成改之前的', async () => {
  const srv = await startServer();
  try {
    const p = path.join(srv.data, 'recipes', RECIPE, 'recipe.json');
    const r = JSON.parse(fs.readFileSync(p, 'utf8')), v = r.versions.at(-1), f = r.runs[0].file;
    r.runs.push({ id: 'q9', version: v.id, date: '2026-12-07', file: f, score: null, notes: '', how: { model: NOOB, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.7 }] } });
    fs.writeFileSync(p, JSON.stringify(r, null, 2));
    const put = body => srv.api('PUT', `/api/recipes/${RECIPE}/versions/${v.id}/draw`, body);
    const draw = () => JSON.parse(fs.readFileSync(p, 'utf8')).versions.find(x => x.id === v.id).draw;

    const a = await put({ from: 'q9' });
    assert.equal(a.status, 200, a.text);
    assert.deepEqual(draw(), { model: NOOB, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.7 }], from: 'q9' });
    const b = await put({ draw: { model: SEED, loras: [{ file: 'x', strength: 0 }], params: { count: 9, ratio: 'wide', resolution: '2k' } } });
    assert.deepEqual(b.json.draw, { model: SEED, loras: [], params: { count: 4, resolution: '2K' } }, '强度 0 的不记、张数最多 4、不认的比例不记');
    assert.equal((await srv.api('POST', '/api/undo', { token: b.json.undo })).status, 200);
    assert.equal(draw().model, NOOB, '撤销还原成改之前的');
    const c = await put({ draw: null });
    assert.equal(c.json.draw, null);
    assert.equal(draw(), undefined);
    await srv.api('POST', '/api/undo', { token: c.json.undo });
    assert.equal(draw().from, 'q9');
    assert.equal((await put({ from: 'r-none' })).status, 400, '不是这一版的图');
    assert.equal((await put({ draw: { loras: [] } })).status, 400, '没写模型');
    assert.equal((await srv.api('PUT', `/api/recipes/${RECIPE}/versions/v999/draw`, { draw: null })).status, 404);
  } finally { await srv.stop(); }
});
