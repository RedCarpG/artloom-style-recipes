// 别的项目按配方出图（tools/draw.mjs --recipe、--recipes、--show；app/recipe-call.mjs）。即梦、ComfyUI 都是假的，不花钱、不要显卡
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, FIXTURE, RECIPE } from './helpers.mjs';
import { listRecipes, findRecipe, planRecipe, defaultVersion, withScene, withoutTitle, NO_TEXT, swapRatio, cliModel, recipeSummary } from '../app/recipe-call.mjs';
import { listDrafts } from '../app/drafts.mjs';

const PX = 'noobai-xl-1.1-pixel-lora';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const model = id => ({ id, ...JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', id + '.json'), 'utf8')) });
const ctx = { profiles: ['seedream-5.5', 'seedream-5.0-flash', 'qwen-image-2.1-turbo', PX].map(model).map(m => ({ ...m, _loras: m.comfy?.loras || [] })),
  tools: ['jimeng', 'comfyui'].map(id => ({ id, ...JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'tools', id + '.json'), 'utf8')) })) };
const TEXT = '画图1中的角色，用作16:9桌面壁纸。\n\n角色：银发。\n\n构图：人物靠右。\n\n动作：挥剑。\n\n风格：厚涂。\n\n画面里不要写字。';
const recipe = (over = {}, more = {}) => ({ id: 'r', name: '测试配方', character: 'x', versions: [{ id: 'v1', prompt: TEXT, uploads: [{ slot: '图1', file: 'characters/x/a.png', use: '角色' }],
  settings: { '模型': 'Seedream 5.5', '比例': '16:9', '分辨率': '1.5K（能选更高就选更高）' }, ...over }], runs: [], ...more });

test('默认版本：有好图的最近一版（挑过最好，或 8 分以上），没有就用最新的', () => {
  const r = { versions: [{ id: 'v1' }, { id: 'v2' }, { id: 'v3' }] };
  assert.equal(defaultVersion({ ...r, runs: [] }).v.id, 'v3');
  assert.equal(defaultVersion({ ...r, runs: [{ version: 'v1', score: 9 }, { version: 'v2', pick: 'best' }, { version: 'v3', score: 6, aiScore: 9 }] }).v.id, 'v2');
});

test('换画面：只换写画面的几段，角色、画风和不带冒号的「画面里……」不动；没有这种段就换不了', () => {
  const s = withScene(TEXT, '画面：在窗边看书');
  assert.equal(s.prompt, '画图1中的角色，用作16:9桌面壁纸。\n\n角色：银发。\n\n画面：在窗边看书\n\n风格：厚涂。\n\n画面里不要写字。');
  assert.deepEqual(s.removed, ['构图：人物靠右。', '动作：挥剑。']);
  assert.equal(withScene('1girl, solo, sword', 'x'), null);
  assert.equal(swapRatio('用作16:9壁纸，116:90 不动', '16:9', '3:4'), '用作3:4壁纸，116:90 不动');
});

test('去掉标题：几种写法都认得，别的段落里顺带提的也去掉；默认保留', () => {
  for (const t of ['画面左上角用细长的衬线体大写英文写名字“甲”，下方一行小号大写英文“乙”，杂志封面式排版。', '右上角细长衬线体大写“甲”，下方小字“乙”，不压脸。', '画面里写大写英文“甲”和小字“乙”，位置自由。', '标题：“甲”'])
    assert.equal(withoutTitle(`角色：银发。\n\n${t}\n\n不要水彩。`).prompt, `角色：银发。\n\n不要水彩。\n\n${NO_TEXT}`, t);
  const s = withoutTitle('不要画图3里的道具和文字，标题只写“甲”和“乙”；冰别画成水花。');
  assert.equal(s.prompt, `不要画图3里的道具和文字；冰别画成水花。\n\n${NO_TEXT}`);
  assert.equal(withoutTitle('角色：外套上印着大写字母“A”。\n\n不要写大写英文“甲”。'), null, '衣服上的字、不要写的字不是标题');
  const r = recipe({ prompt: TEXT + '\n\n右上角大写“甲”。' });
  assert.match(planRecipe(r, {}, ctx).prompt, /大写“甲”/);
  const p = planRecipe(r, { noTitle: true, scene: '书上写着标题“乙”' }, ctx);
  assert.ok(!p.prompt.includes('甲') && p.prompt.includes('画面：书上写着标题“乙”'), '这次写的画面原样留着');
  assert.deepEqual([p.recipe.noTitle, p.removed.length], [true, 3]);
  assert.match(planRecipe(recipe(), { noTitle: true }, ctx).notes[0], /没有找到写标题/);
  assert.throws(() => planRecipe(r, { noTitle: true, prompt: 'x' }, ctx), /--no-title 只能/);
});

test('配方翻成出图命令的参数：照这一版，写了的以这次写的为准', () => {
  const p = planRecipe(recipe(), {}, ctx);
  assert.deepEqual([p.model, p.jimengModel, p.ratio, p.resolution, p.prompt], ['jimeng', 'seedream_5.5', '16:9', '1.5K', TEXT]);
  assert.deepEqual(p.refs, [{ slot: '图1', file: 'characters/x/a.png', use: '角色' }]);
  const q = planRecipe(recipe(), { ratio: '3:4', resolution: '2K', scene: '看书' }, ctx);
  assert.deepEqual([q.ratio, q.resolution, q.recipe.scene], ['3:4', '2K', '看书']);
  assert.match(q.prompt, /用作3:4桌面壁纸/);
  assert.equal(planRecipe(recipe(), { prompt: '全新的 16:9 提示词', ratio: '1:1' }, ctx).prompt, '全新的 16:9 提示词', '整份换掉的提示词原样用');
  // 换成写法一样的模型：图1 → <image1>，说明没验证过，不带即梦的分辨率；写法不一样的报错并列出写过哪些
  const w = planRecipe(recipe(), { model: 'qwen-image-2.1-turbo' }, ctx);
  assert.match(w.prompt, /画<image1>中的角色/);
  assert.equal(w.resolution, undefined);
  assert.match(w.notes[0], /没有验证过/);
  assert.throws(() => planRecipe(recipe(), { model: PX }, ctx), /没有给 NoobAI.*写过的有：Seedream 5.5/);
  assert.deepEqual(cliModel('seedream-5.0-flash', ctx), { model: 'jimeng', jimengModel: 'seedream_5.0_flash' });
  assert.deepEqual(cliModel('google:gemini-x', ctx), { model: 'google:gemini-x' });
});

test('本地模型的配方：尺寸、步数、参考图强度照设置；换了比例就不用原来的尺寸；默认出法的 LoRA 强度带上', () => {
  const v = { prompt: 'pixelart, 1girl', negative: '', settings: { '模型': PX, '尺寸': '880×1184', '步数': '28', '参考图强度': '0.6' }, draw: { model: PX, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.4 }] } };
  const p = planRecipe(recipe(v), {}, ctx);
  assert.deepEqual([p.model, p.ratio, p.size, p.gen.steps, p.negative], [PX, '3:4', { width: 880, height: 1184 }, '28', '']);
  assert.deepEqual(p.loras, { 'pixel-art-xl-1.5': 0.4 });
  assert.equal(planRecipe(recipe(v), { ratio: '1:1' }, ctx).size, undefined);
  assert.throws(() => planRecipe(recipe(v), { scene: '看书' }, ctx), /--scene 换不了.*--show/);
});

test('配方用不了的几种情况都说清楚', () => {
  const bad = (r, want, re) => assert.throws(() => planRecipe(r, want, ctx), re);
  bad({ id: 'c', kind: 'convert' }, {}, /转换配方：用 --convert c/);
  bad(recipe(), { version: 'v9' }, /没有版本 v9，有：v1/);
  bad(recipe(), { scene: 'a', prompt: 'b' }, /只能写一样/);
  bad(recipe(), { scene: ' ' }, /--scene 是空的/);
  bad(recipe({}, { versions: [] }), {}, /还没有版本/);
  bad(recipe({ settings: { '模型': 'Seedream 5.5' } }), {}, /没有写比例/);
  bad(recipe({ settings: { '比例': '1:1' } }), {}, /用 --model 指定/);
  assert.match(recipeSummary(recipe({}, { versions: [] }), ctx).error, /还没有版本/, '列表里坏的一个不影响别的');
});

test('没起名字的配方照配方页叫：角色 × 画风（造型）；重名的还用 id', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-names-'));
  const put = (p, j) => { fs.mkdirSync(path.join(dir, path.dirname(p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), JSON.stringify(j)); };
  try {
    put('characters/x/character.json', { name: '小雪', looks: [{ id: 'w', name: '冬装' }] });
    put('styles/s/style.json', { name: '厚涂' });
    put('recipes/a/recipe.json', { character: 'x', style: 's', look: 'w' });
    put('recipes/b/recipe.json', { character: 'x', style: 's' });
    put('recipes/c/recipe.json', { character: 'x', style: 's' });
    put('recipes/d/recipe.json', { name: '自己起的', character: 'x', style: 's' });
    const l = listRecipes(dir);
    assert.deepEqual(l.map(r => r.name), ['小雪 × 厚涂（冬装）', undefined, undefined, '自己起的']);
    assert.equal(findRecipe(l, '小雪 × 厚涂（冬装）').id, 'a');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- 整条命令 ----
function setup(extraSettings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draw-recipe-')), data = path.join(dir, 'data');
  fs.cpSync(FIXTURE, data, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(extraSettings));
  const env = { ...process.env, RECIPE_DATA: data, RECIPE_SETTINGS: path.join(dir, 'settings.json'), RECIPE_QUICK: path.join(dir, 'quick'), RECIPE_COMFY_DETECT: '0', RECIPE_COMFY_POLL_MS: '100', RECIPE_COMFY_WS_MS: '100',
    RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'), FAKE_JIMENG_STATE: path.join(dir, 'state.json'), RECIPE_JIMENG_POLL_MS: '50' };
  // 不能用 spawnSync：假 ComfyUI 就在这个进程里
  const run = (...args) => new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args], { env });
    let stdout = '', stderr = '';
    p.stdout.on('data', x => { stdout += x; }); p.stderr.on('data', x => { stderr += x; });
    p.on('close', status => resolve({ status, stdout, stderr, json: (() => { try { return JSON.parse(stdout.trim().split('\n').pop()); } catch { return null; } })() }));
  });
  const log = () => { try { return fs.readFileSync(path.join(data, 'drafts', 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
  return { dir, data, env, run, log, recipeFile: path.join(data, 'recipes', RECIPE, 'recipe.json'), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('出图命令 --recipes、--show：只看，不调即梦、不写草稿和记录', async () => {
  const t = setup();
  try {
    const l = await t.run('--recipes', '--json');
    assert.equal(l.status, 0, l.stderr);
    const x = l.json.recipes.find(r => r.id === RECIPE);
    assert.deepEqual([x.version, x.model, x.jimengModel, x.ratio, x.refs, x.scene], ['v2', 'jimeng', 'seedream_5.5', '16:9', 4, true]);
    assert.equal(l.json.recipes.find(r => r.id === 'convert__pixel').kind, 'convert');
    assert.match((await t.run('--recipes')).stdout, /默认用 v2.*能用 --scene 换画面[\s\S]*--convert.*\n\s+convert__pixel/);
    const s = await t.run('--recipe', RECIPE, '--scene', '坐在窗边看书', '--show', '--json');
    assert.equal(s.status, 0, s.stderr);
    assert.match(s.json.prompt, /\n\n画面：坐在窗边看书\n\n/);
    assert.equal(s.json.refs.length, 4);
    assert.ok(s.json.refs.every(r => fs.existsSync(r.path)));
    assert.deepEqual([s.json.characters, s.json.replaced.length], [['Cirra'], 1]);
    assert.ok(!fs.existsSync(t.env.FAKE_JIMENG_STATE) && !fs.existsSync(path.join(t.data, 'drafts')));
  } finally { t.done(); }
});

test('出图命令 --recipe：即梦照样先报价，同意后接着出；草稿记着配方、版本、角色，配方不改', async () => {
  const t = setup();
  try {
    const before = fs.readFileSync(t.recipeFile, 'utf8');
    const q = await t.run('--recipe', RECIPE, '--scene', '坐在窗边看书', '--from', '某项目', '--json');
    assert.equal(q.status, 10, q.stderr);
    assert.deepEqual([q.json.recipe, q.json.version, q.json.quote.credits, q.json.quote.resolution], [RECIPE, 'v2', 6, '1.5K']);
    assert.ok(!fs.readFileSync(t.env.FAKE_JIMENG_STATE, 'utf8').includes('node run'), '没同意不出图');
    const d = await t.run('--resume', q.json.resume, '--max-credits', '6', '--json');
    assert.equal(d.status, 0, d.stderr);
    assert.deepEqual([d.json.recipe, d.json.version], [RECIPE, 'v2']);
    const meta = JSON.parse(fs.readFileSync(d.json.kept[0].replace(/\.png$/, '.json'), 'utf8'));
    assert.deepEqual(meta.recipe, { id: RECIPE, version: 'v2', scene: '坐在窗边看书' });
    assert.deepEqual([meta.characters, meta.refs.length], [['Cirra'], 4]);
    assert.deepEqual(listDrafts(t.data).groups[0].items[0].recipe, { id: RECIPE, version: 'v2' }, '「草稿」页拿得到');
    assert.deepEqual(t.log().map(e => [e.status, e.recipe?.id]), [['quote', RECIPE], ['done', RECIPE]]);
    assert.equal(fs.readFileSync(t.recipeFile, 'utf8'), before);
  } finally { t.done(); }
});

test('出图命令 --recipe：写错的都停在花钱之前', async () => {
  const t = setup();
  try {
    for (const [args, re] of [
      [['--recipe', 'nope'], /没有这个配方：nope.*silver-blue/],
      [['--recipe', '../recipes/' + RECIPE], /没有这个配方/],
      [['--recipe', 'convert__pixel'], /用 --convert convert__pixel/],
      [['--recipe', RECIPE, '--version', 'v9'], /没有版本 v9/],
      [['--recipe', RECIPE, '--ratio', '宽'], /比例写成/],
      [['--recipe', RECIPE, '--img2img'], /不能和 --recipe/],
      [['一只猫', '--scene', 'x', '--model', 'jimeng', '--ratio', '1:1'], /--scene 要和 --recipe/],
    ]) {
      const r = await t.run(...args);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, re);
    }
    assert.match((await t.run('--recipe', RECIPE, '--no-title', '--show')).stdout, /画面中不要出现任何文字[\s\S]*去掉的段落：\n画面左上角/);
    assert.match((await t.run('一只猫', '--no-title', '--model', 'jimeng', '--ratio', '1:1')).stderr, /--no-title 要和 --recipe/);
    fs.writeFileSync(t.env.RECIPE_SETTINGS, JSON.stringify({ models: [] }));
    assert.match((await t.run('--recipe', RECIPE)).stderr, /未启用「jimeng」[^]*所需组件）\s*$/, '没启用的模型照样不能用');
    fs.writeFileSync(t.env.RECIPE_SETTINGS, JSON.stringify({ models: ['openrouter'], providerKeys: { openrouter: 'k-test' } }));
    assert.match((await t.run('--recipe', RECIPE)).stderr, /未启用「jimeng」[^]*也能用已启用的模型出：--model openrouter:/, '启用了别的能用的，写出来');
    assert.match((await t.run('--recipes')).stdout, /jimeng\/seedream_5\.5（本机未启用）/);
    assert.ok(!fs.existsSync(t.env.FAKE_JIMENG_STATE));
  } finally { t.done(); }
});

test('出图命令 --recipe：本机 ComfyUI 按配方的尺寸、步数、参考图强度出，这次写的优先', async () => {
  const graphs = [];
  const srv = http.createServer(async (req, res) => {
    const send = (o, code = 200) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    const chunks = []; for await (const c of req) chunks.push(c);
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    if (req.url.startsWith('/upload/image')) return send({ name: 'up.png' });
    if (req.method === 'POST' && req.url === '/prompt') { graphs.push(JSON.parse(Buffer.concat(chunks)).prompt); return send({ prompt_id: 'p' + graphs.length }); }
    if (req.url.startsWith('/history/')) { const id = req.url.slice(9); return send({ [id]: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } }); }
    if (req.url.startsWith('/view')) { res.setHeader('content-type', 'image/png'); return res.end(PNG); }
    if (req.url === '/queue') return send({ queue_running: [], queue_pending: [] });
    send({ error: 'not found' }, 404);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const t = setup();
  try {
    const prof = model(PX); delete prof.id;
    fs.writeFileSync(path.join(t.data, 'models', PX + '.json'), JSON.stringify({ ...prof, comfy: { ...prof.comfy, url: `http://127.0.0.1:${srv.address().port}` } }));
    const r = JSON.parse(fs.readFileSync(t.recipeFile, 'utf8'));
    r.versions.push({ id: 'v3', prompt: 'pixelart, pixel, 1girl', negative: 'text', uploads: r.versions[0].uploads.slice(0, 1), draw: { model: PX, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.4 }] },
      settings: { '模型': PX, '尺寸': '880×1184', '步数': '28', '参考图强度': '0.6', '参考图起始': '0' } });
    fs.writeFileSync(t.recipeFile, JSON.stringify(r));
    const node = (g, type) => Object.values(g).find(n => n.class_type === type).inputs;
    const a = await t.run('--recipe', RECIPE, '--version', 'v3', '--json');
    assert.equal(a.status, 0, a.stderr);
    const g = graphs[0];
    assert.deepEqual([node(g, 'EmptyLatentImage').width, node(g, 'EmptyLatentImage').height, node(g, 'KSampler').steps], [880, 1184, 28]);
    assert.deepEqual([node(g, 'IPAdapterAdvanced').weight, node(g, 'IPAdapterAdvanced').start_at], [0.6, 0]);
    assert.ok(Object.values(g).some(n => n.inputs?.text === 'text'), '负向提示词带上了');
    const meta = JSON.parse(fs.readFileSync(a.json.kept[0].replace(/\.png$/, '.json'), 'utf8'));
    assert.deepEqual([meta.recipe.version, meta.comfy.loras[0].strength], ['v3', 0.4]);
    const b = await t.run('--recipe', RECIPE, '--version', 'v3', '--ratio', '1:1', '--ref-weight', '0.8', '--lora', 'pixel-art-xl-1.5=0.7', '--json');
    assert.equal(b.status, 0, b.stderr);
    assert.deepEqual([node(graphs[1], 'EmptyLatentImage').width, node(graphs[1], 'EmptyLatentImage').height, node(graphs[1], 'IPAdapterAdvanced').weight], [1024, 1024, 0.8]);
    assert.equal(JSON.parse(fs.readFileSync(b.json.kept[0].replace(/\.png$/, '.json'), 'utf8')).comfy.loras[0].strength, 0.7);
  } finally { srv.close(); t.done(); }
});
