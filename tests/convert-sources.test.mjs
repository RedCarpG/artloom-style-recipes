// 转换配方的原图：移除（DELETE /api/recipes/:id/sources/:key）只改这份配方的 sources，不删文件；转出过结果的、正在转的不让移除。
// 还有步骤定义里「用不用模型」的字段（STEP_TYPES 的 local），页面的「不用模型 · 不花钱」小标只看它。
// 即梦用假的 CLI（只报价，不出图、不花积分）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT, RECIPE, waitFor, pageJs } from './helpers.mjs';
import { STEP_TYPES } from '../app/convert.mjs';

const CONVERT = 'convert__pixel', KEY = '3bd00db7';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'convert-sources-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const readRecipe = s => JSON.parse(fs.readFileSync(path.join(s.data, 'recipes', CONVERT, 'recipe.json'), 'utf8'));
const PNG = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'data', 'recipes', CONVERT, 'inputs', `${KEY}.png`));

test('步骤定义：转像素、去背景、裁边、补边、缩放不用模型（local），AI 改图要模型；读库原样交给页面', async () => {
  for (const id of ['pixel', 'cut-bg', 'trim', 'pad', 'resize']) assert.equal(STEP_TYPES[id].local, true, id);
  assert.equal(STEP_TYPES.ai.local, false);
  const s = await startServer();
  try {
    const steps = (await s.api('GET', '/api/library')).json.convertSteps;
    assert.deepEqual(Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, v.local])), Object.fromEntries(Object.entries(STEP_TYPES).map(([k, v]) => [k, v.local])));
  } finally { await s.stop(); }
  // 页面只看这个字段，不另写一份步骤名单
  const js = pageJs();
  assert.ok(js.includes('const stepNoModel = type => !!LIB.convertSteps?.[type]?.local'));
  assert.ok(js.includes('不用模型 · 不花钱'));
  assert.doesNotMatch(js, /\[\s*'pixel',\s*'cut-bg'/, '页面里没有散写的步骤 id 列表');
});

test('移除原图：只从 sources 拿掉，inputs 的副本和来历的原图文件都在；转出过结果的不让移除；没有的报 404', async () => {
  const s = await startServer();
  try {
    const dir = path.join(s.data, 'recipes', CONVERT);
    // 从普通配方的一张出图送来（和 fixture 原图不同的那张）
    const rec = JSON.parse(fs.readFileSync(path.join(s.data, 'recipes', RECIPE, 'recipe.json'), 'utf8'));
    const run = rec.runs.find(x => fs.existsSync(path.join(s.data, 'recipes', RECIPE, x.file)) && !fs.readFileSync(path.join(s.data, 'recipes', RECIPE, x.file)).equals(PNG));
    assert.ok(run);
    const orig = path.join(s.data, 'recipes', RECIPE, run.file);
    const add = await s.api('POST', `/api/recipes/${CONVERT}/sources`, { path: `recipes/${RECIPE}/${run.file}` });
    assert.equal(add.status, 200, add.text);
    const key = add.json.key, copy = path.join(dir, add.json.source.file);
    const before = readRecipe(s);
    const del = await s.api('DELETE', `/api/recipes/${CONVERT}/sources/${key}`);
    assert.equal(del.status, 200, del.text);
    assert.deepEqual(del.json, { key, removed: true });
    const r = readRecipe(s);
    assert.ok(!(key in r.sources));
    assert.ok(KEY in r.sources, '别的原图不动');
    assert.deepEqual([r.versions, r.runs], [before.versions, before.runs], '版本、结果不动');
    assert.ok(fs.existsSync(orig), '来历的原图文件还在');
    assert.ok(fs.existsSync(copy), 'inputs 里的副本不删');
    // 再放进来还是那个键
    assert.equal((await s.api('POST', `/api/recipes/${CONVERT}/sources`, { path: `recipes/${RECIPE}/${run.file}` })).json.key, key);
    // fixture 的原图转出过 r1：不让移除
    const used = await s.api('DELETE', `/api/recipes/${CONVERT}/sources/${KEY}`);
    assert.notEqual(used.status, 200);
    assert.match(used.json.error, /已经转出 1 张结果/);
    assert.ok(KEY in readRecipe(s).sources);
    assert.equal((await s.api('DELETE', `/api/recipes/${CONVERT}/sources/nope`)).status, 404);
    // 写操作要本应用的 Origin
    assert.equal((await fetch(`${s.base}/api/recipes/${CONVERT}/sources/${key}`, { method: 'DELETE' })).status, 403);
  } finally { await s.stop(); }
});

test('移除原图：批量重转里还没转完的（在等即梦报价确认）不让移除，停下以后可以', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'jimeng-'));
  const settings = path.join(dir, 'settings.json');
  fs.writeFileSync(settings, '{}');
  const img = path.join(dir, 'a.png');
  fs.writeFileSync(img, PNG);
  const s = await startServer({ RECIPE_QUICK: path.join(dir, 'quick'), RECIPE_SETTINGS: settings, RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'),
    FAKE_JIMENG_STATE: path.join(dir, 'jimeng.jsonl'), FAKE_JIMENG_IMAGE: img, RECIPE_JIMENG_POLL_MS: '10', RECIPE_COMFY_DETECT: '0' });
  try {
    const p = path.join(s.data, 'recipes', CONVERT, 'recipe.json'), r = JSON.parse(fs.readFileSync(p, 'utf8'));
    r.versions.push({ id: 'v2', date: '2026-12-02', basedOn: 'v1', summary: '', steps: [{ type: 'ai', model: 'jimeng', prompt: '改成像素风', refs: [] }, { type: 'pixel', colors: 4 }] });
    fs.writeFileSync(p, JSON.stringify(r, null, 2));
    const key = (await s.api('POST', `/api/recipes/${CONVERT}/sources`, { filename: 'b.png', dataBase64: Buffer.concat([PNG, Buffer.from('x')]).toString('base64') })).json.key;
    const start = await s.api('POST', `/api/recipes/${CONVERT}/batch`, { version: 'v2', sources: [key] });
    assert.equal(start.status, 200, start.text);
    const q = await waitFor(async () => (await s.api('GET', '/api/convert-batches/' + start.json.id)).json, { until: b => !['running', 'quoting'].includes(b.state), what: '报好价', detail: s.log });
    assert.equal(q.state, 'quote', JSON.stringify(q));
    const busy = await s.api('DELETE', `/api/recipes/${CONVERT}/sources/${key}`);
    assert.notEqual(busy.status, 200);
    assert.match(busy.json.error, /正在转/);
    assert.ok(key in readRecipe(s).sources);
    await s.api('POST', `/api/convert-batches/${q.id}/stop`);
    await waitFor(async () => (await s.api('GET', '/api/convert-batches/' + q.id)).json, { until: b => b.state === 'stopped', what: '停下' });
    const ok = await s.api('DELETE', `/api/recipes/${CONVERT}/sources/${key}`);
    assert.equal(ok.status, 200, ok.text);
    assert.ok(!(key in readRecipe(s).sources));
  } finally { await s.stop(); }
});
