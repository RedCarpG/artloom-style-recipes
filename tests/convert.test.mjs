// 转换配方（kind: "convert"，app/convert.mjs）：一串固定步骤，每次放进一张原图出一张结果。
// 真转像素要可选的 image-inspection skill 的 look.py 和 Python（Pillow + NumPy），本机没有时那几条跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { startServer, RECIPE, ROOT, pageJs } from './helpers.mjs';
import { normSteps, sourceKey, sha1, listTemplates, stepsFromTemplate, allLocal, nextVersionId } from '../app/convert.mjs';
import { findLookPy } from '../app/pixel.mjs';

const CONVERT = 'convert__pixel';
const KEY = '3bd00db7'; // fixture 里那张原图（1×1 PNG）的键
const PY = process.env.RECIPE_PYTHON || 'python';
const LOOK = findLookPy().path;
const pyOk = (() => { try { execFileSync(PY, ['-c', 'import numpy, PIL'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const py = async (...args) => (await promisify(execFile)(PY, args, { encoding: 'utf8' })).stdout; // 起着 server 时别用同步的（见 pixel.test.mjs）
const NO_LOOK = { RECIPE_LOOK_PY: path.join('no', 'such', 'look.py') };
const readRecipe = (s, id = CONVERT) => JSON.parse(fs.readFileSync(path.join(s.data, 'recipes', id, 'recipe.json'), 'utf8'));
const PNG = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'data', 'recipes', CONVERT, 'inputs', `${KEY}.png`));

test('做法：认得的步骤理成固定写法，写坏的报清楚', () => {
  assert.deepEqual(normSteps([{ type: 'pixel' }]), [{ type: 'pixel', colors: 16 }]);
  assert.deepEqual(normSteps([{ type: 'pixel', colors: '12', cell: '8', cutBg: 1 }]), [{ type: 'pixel', colors: 12, cell: 8, cutBg: true }]);
  assert.deepEqual(normSteps([{ type: 'pixel', colors: 999, cell: 0 }]), [{ type: 'pixel', colors: 64 }], '颜色数夹到 64，cell 0 = 自动找格子');
  assert.throws(() => normSteps([]), /至少要有一步/);
  assert.throws(() => normSteps([{ type: 'magic' }]), /没有这种步骤/);
  assert.throws(() => normSteps([{ type: 'pixel', cell: 1 }]), /2～64/);
  assert.throws(() => normSteps([{ type: 'pixel', colors: 'x' }]), /颜色/);
  assert.ok(allLocal([{ type: 'pixel' }]));
  assert.ok(!allLocal([{ type: 'ai' }]), 'AI 改图不算本机步骤');
  assert.equal(nextVersionId({ versions: [{ id: 'v1' }, { id: 'v3' }] }), 'v4');
});

test('做法：去背景、裁边、补边、缩放的参数理成固定写法，写坏的报清楚', () => {
  assert.deepEqual(normSteps([{ type: 'cut-bg' }, { type: 'trim' }]), [{ type: 'cut-bg', tol: 30 }, { type: 'trim', margin: 0, tol: 10 }]);
  assert.deepEqual(normSteps([{ type: 'pad', px: '8', ratio: '3：4', color: '#FFFFFF' }]), [{ type: 'pad', px: 8, ratio: '3:4', color: '#ffffff' }]);
  assert.deepEqual(normSteps([{ type: 'pad', px: 0, ratio: '1:1', color: '' }]), [{ type: 'pad', ratio: '1:1' }], 'px 0 不写，颜色空 = 透明');
  assert.deepEqual(normSteps([{ type: 'resize', long: '512', nearest: 1 }]), [{ type: 'resize', long: 512, nearest: true }]);
  assert.deepEqual(normSteps([{ type: 'resize', scale: 0.333 }]), [{ type: 'resize', scale: 0.33 }]);
  assert.deepEqual(normSteps([{ type: 'pixel', colors: 8 }, { type: 'resize', scale: 2, nearest: true }]).map(s => s.type), ['pixel', 'resize'], '本机步骤顺序随便排');
  assert.throws(() => normSteps([{ type: 'pad' }]), /px.*ratio/);
  assert.throws(() => normSteps([{ type: 'pad', ratio: '16/9' }]), /比例/);
  assert.throws(() => normSteps([{ type: 'pad', px: 4, color: 'red' }]), /#rrggbb/);
  assert.throws(() => normSteps([{ type: 'resize' }]), /只写一个/);
  assert.throws(() => normSteps([{ type: 'resize', long: 512, scale: 2 }]), /只写一个/);
  assert.throws(() => normSteps([{ type: 'resize', scale: 40 }]), /0\.05～16/);
  assert.throws(() => normSteps([{ type: 'cut-bg', tol: 'x' }]), /5～120/);
  assert.ok(allLocal(normSteps([{ type: 'cut-bg' }, { type: 'trim' }, { type: 'pad', ratio: '1:1' }, { type: 'resize', long: 64 }])));
  assert.throws(() => normSteps([{ type: 'trim' }, { type: 'ai', model: 'jimeng', prompt: 'x' }]), /只能是第一步/);
});

test('原图的键：内容一样就是同一个键，撞了别的图就加长', () => {
  const a = Buffer.from('a'), h = sha1(a);
  assert.equal(sourceKey(a), h.slice(0, 8));
  assert.equal(sourceKey(a, k => k === h.slice(0, 8) ? h : null), h.slice(0, 8), '同一张图还用原来的键');
  assert.equal(sourceKey(a, k => k === h.slice(0, 8) ? 'other' : null), h.slice(0, 12), '别的图占了就加长');
});

test('模板：两个转像素模板是本机步骤，「AI 改成像素风」先图生图再转像素；选了像素画风格，颜色数、去不去背景按它填', () => {
  const tpls = listTemplates();
  assert.ok(tpls.length >= 3);
  for (const t of tpls) assert.ok(t.name && normSteps(t.steps).length, t.id);
  assert.ok(allLocal(normSteps(tpls.find(t => t.id === 'pixel-auto').steps)));
  assert.ok(allLocal(normSteps(tpls.find(t => t.id === 'pixel-cell8').steps)));
  assert.deepEqual(normSteps(tpls.find(t => t.id === 'sprite-clean').steps).map(s => s.type), ['cut-bg', 'trim', 'pad']);
  assert.ok(allLocal(normSteps(tpls[0].steps)), '不花钱的排前面，新建时默认选它');
  const ai = normSteps(tpls.find(t => t.id === 'pixel-ai-noobai').steps);
  assert.deepEqual(ai.map(s => s.type), ['ai', 'pixel']);
  assert.equal(ai[0].model, 'noobai-xl-1.1-pixel-lora');
  const auto = tpls.find(t => t.id === 'pixel-auto');
  assert.deepEqual(stepsFromTemplate(auto, { colors: 8, cutBg: true }), [{ type: 'pixel', colors: 8, cutBg: true }]);
  assert.deepEqual(stepsFromTemplate(auto, null), normSteps(auto.steps));
});

test('读库：转换配方带 kind，原图不当成出图，名字不被改成「角色 × 风格」；模板和步骤类型交给页面', async () => {
  const s = await startServer(NO_LOOK);
  try {
    // 版本文件夹里 _ 开头的子文件夹（以后放中间图）不是动作，里面的图不记成出图
    fs.mkdirSync(path.join(s.data, 'recipes', CONVERT, 'outputs', 'v1', '_steps'), { recursive: true });
    fs.writeFileSync(path.join(s.data, 'recipes', CONVERT, 'outputs', 'v1', '_steps', 'x-ai.png'), PNG);
    // 改一次角色名会把所有普通配方的 name 重拼一遍，转换配方不能跟着变
    const ch = (await s.api('GET', '/api/library')).json.characters[0];
    await s.api('PATCH', `/api/characters/${encodeURIComponent(ch.id)}`, { name: ch.name + '2' });
    const lib = (await s.api('GET', '/api/library')).json;
    const r = lib.recipes.find(x => x.id === CONVERT);
    assert.equal(r.kind, 'convert');
    assert.equal(r.name, '转像素（测试）');
    assert.equal(r.runs.length, 1, '原图（inputs/）和中间图（_steps/）都不记成出图');
    assert.ok(lib.convertTemplates.some(t => t.id === 'pixel-cell8'));
    assert.equal(lib.convertSteps.pixel.local, true);
    assert.equal(lib.operations.pixel.name, '转像素', '旧的「转像素」后续还认得名字');
    assert.equal(readRecipe(s).name, '转像素（测试）');
  } finally { await s.stop(); }
});

test('新建：从模板建，id 是 convert__…；风格卡是像素画就按它填；重名、没有的模板报错', async () => {
  const s = await startServer(NO_LOOK);
  try {
    const st = await s.api('POST', '/api/cards/styles', { name: '小像素', slug: 'mini-pixel', pixel: { size: 32, colors: 8, cutBg: true } });
    assert.equal(st.status, 200, st.text);
    const c = await s.api('POST', '/api/converts', { name: '转像素 · 本机', slug: 'pixel-local', template: 'pixel-auto', style: st.json.id });
    assert.equal(c.status, 200, c.text);
    assert.equal(c.json.id, 'convert__pixel-local');
    const r = readRecipe(s, c.json.id);
    assert.equal(r.kind, 'convert');
    assert.equal(r.style, st.json.id);
    assert.ok(!('character' in r));
    assert.deepEqual(r.versions[0].steps, [{ type: 'pixel', colors: 8, cutBg: true }]);
    assert.deepEqual(r.sources, {});
    assert.ok(fs.existsSync(path.join(s.data, 'recipes', c.json.id, 'inputs')));
    const dup = await s.api('POST', '/api/converts', { name: '转像素 · 本机', template: 'pixel-auto' });
    assert.notEqual(dup.status, 200);
    assert.match(dup.json.error, /已经有/);
    const bad = await s.api('POST', '/api/converts', { name: '别的', template: 'nope' });
    assert.match(bad.json.error, /没有这个模板/);
    // 不写英文名就用名字本身当文件夹名
    const zh = await s.api('POST', '/api/converts', { name: '去背景', template: 'pixel-cell8' });
    assert.equal(zh.json.id, 'convert__去背景');
    assert.ok((await s.api('GET', '/api/library')).json.recipes.some(x => x.id === 'convert__去背景'));
  } finally { await s.stop(); }
});

test('原图：拖进来的复制进 inputs/，同一张不存两份；从配方出图送来的记住来历', async () => {
  const s = await startServer(NO_LOOK);
  try {
    const dir = path.join(s.data, 'recipes', CONVERT);
    const again = await s.api('POST', `/api/recipes/${CONVERT}/sources`, { filename: 'same.png', dataBase64: PNG.toString('base64') });
    assert.equal(again.status, 200, again.text);
    assert.deepEqual([again.json.key, again.json.existed], [KEY, true]);
    assert.equal(fs.readdirSync(path.join(dir, 'inputs')).length, 1);
    // 普通配方的一张出图：记 { recipe, run }
    const rec = JSON.parse(fs.readFileSync(path.join(s.data, 'recipes', RECIPE, 'recipe.json'), 'utf8'));
    const run = rec.runs.find(x => fs.existsSync(path.join(s.data, 'recipes', RECIPE, x.file)) && sha1(fs.readFileSync(path.join(s.data, 'recipes', RECIPE, x.file))) !== sha1(PNG));
    assert.ok(run, 'fixture 的普通配方里要有一张和原图不同的出图');
    const fromRun = await s.api('POST', `/api/recipes/${CONVERT}/sources`, { path: `recipes/${RECIPE}/${run.file}` });
    assert.equal(fromRun.status, 200, fromRun.text);
    assert.equal(fromRun.json.existed, false);
    assert.deepEqual(fromRun.json.source.from, { recipe: RECIPE, run: run.id });
    assert.ok(fs.existsSync(path.join(dir, fromRun.json.source.file)));
    // 新的一张图（改一个字节的 PNG 尾巴，内容不同）
    const other = Buffer.concat([PNG, Buffer.from([0])]);
    const up = await s.api('POST', `/api/recipes/${CONVERT}/sources`, { filename: 'x.PNG', dataBase64: other.toString('base64') });
    assert.equal(up.json.key, sha1(other).slice(0, 8));
    assert.equal(up.json.source.file, `inputs/${up.json.key}.png`);
    assert.ok(!('from' in up.json.source), '拖进来的不写来历');
    assert.ok(readRecipe(s).sources[up.json.key]);
    const lib = (await s.api('GET', '/api/library')).json;
    assert.equal(lib.recipes.find(x => x.id === CONVERT).runs.length, 1, '登记原图不多出出图记录');
    // 不是图、找不到、普通配方
    assert.match((await s.api('POST', `/api/recipes/${CONVERT}/sources`, { filename: 'a.txt', dataBase64: 'eA==' })).json.error, /png/);
    assert.match((await s.api('POST', `/api/recipes/${CONVERT}/sources`, { path: 'recipes/nope/x.png' })).json.error, /找不到/);
    assert.match((await s.api('POST', `/api/recipes/${CONVERT}/sources`, { path: '../outside.png' })).json.error, /找不到/);
    assert.match((await s.api('POST', `/api/recipes/${RECIPE}/sources`, { filename: 'a.png', dataBase64: PNG.toString('base64') })).json.error, /不是转换配方/);
  } finally { await s.stop(); }
});

test('改做法：转过图的版本另存新的一版，没转过的直接改；没变、写坏的报错', async () => {
  const s = await startServer(NO_LOOK);
  try {
    const url = `/api/recipes/${CONVERT}/versions`;
    const same = await s.api('POST', url, { basedOn: 'v1', steps: [{ type: 'pixel', cell: 8, colors: 16 }] });
    assert.match(same.json.error, /没变/);
    const v2 = await s.api('POST', url, { basedOn: 'v1', steps: [{ type: 'pixel', cell: 8, colors: 12 }], summary: '颜色 16 → 12', changes: [{ fix: '颜色 16 → 12' }] });
    assert.equal(v2.status, 200, v2.text);
    assert.deepEqual(v2.json, { version: 'v2', created: true });
    let r = readRecipe(s);
    assert.deepEqual(r.versions[0].steps, [{ type: 'pixel', cell: 8, colors: 16 }], 'v1 不动');
    assert.deepEqual(r.versions[1], { id: 'v2', date: r.versions[1].date, basedOn: 'v1', summary: '颜色 16 → 12', steps: [{ type: 'pixel', colors: 12, cell: 8 }], changes: [{ problem: '', fix: '颜色 16 → 12' }] });
    // v2 还没转过：直接改
    const edit = await s.api('POST', url, { basedOn: 'v2', steps: [{ type: 'pixel', colors: 12, cutBg: true }] });
    assert.deepEqual(edit.json, { version: 'v2', created: false });
    r = readRecipe(s);
    assert.equal(r.versions.length, 2);
    assert.deepEqual(r.versions[1].steps, [{ type: 'pixel', colors: 12, cutBg: true }]);
    assert.equal(r.versions[1].summary, '颜色 16 → 12', '没写新的说明就留着旧的');
    await s.api('GET', '/api/library');
    assert.ok(fs.existsSync(path.join(s.data, 'recipes', CONVERT, 'outputs', 'v2')), '读库给新版本建好文件夹');
    assert.match((await s.api('POST', url, { basedOn: 'v2', steps: [{ type: 'pixel', cell: 99 }] })).json.error, /2～64/);
    assert.match((await s.api('POST', url, { steps: [] })).json.error, /至少/);
  } finally { await s.stop(); }
});

test('转换：找不到 look.py 时报清楚，不动配方；旧的「转像素」接口没了', async () => {
  const s = await startServer(NO_LOOK);
  try {
    const before = fs.readFileSync(path.join(s.data, 'recipes', CONVERT, 'recipe.json'), 'utf8');
    const t = await s.api('POST', `/api/recipes/${CONVERT}/convert`, { source: KEY });
    assert.notEqual(t.status, 200);
    assert.match(t.json.error, /look\.py/);
    assert.equal(fs.readFileSync(path.join(s.data, 'recipes', CONVERT, 'recipe.json'), 'utf8'), before);
    assert.equal(fs.readdirSync(path.join(s.data, 'recipes', CONVERT, 'outputs', 'v1')).length, 1, '没有留下半成品');
    assert.match((await s.api('POST', `/api/recipes/${CONVERT}/convert`, { source: 'nope' })).json.error, /没有这张原图/);
    assert.match((await s.api('POST', `/api/recipes/${CONVERT}/convert`, { source: KEY, version: 'v9' })).json.error, /没有这个版本/);
    const old = await s.api('POST', `/api/recipes/${RECIPE}/runs/r1/pixel`, {});
    assert.equal(old.status, 404, '出图上的「转像素」接口去掉了，改用转换配方');
  } finally { await s.stop(); }
});

// 合成一张「SDXL 出的像素风」图：16×20 格的小人，每格 8 像素，加点噪声
const MAKE = `
import sys, numpy as np
from PIL import Image
rng = np.random.default_rng(1)
pal = np.array([[67,117,95],[30,30,40],[220,80,60],[250,220,180]], np.uint8)
idx = np.zeros((20,16), int); idx[3:17,4:12] = 1; idx[4:16,5:11] = 2; idx[5:9,6:10] = 3
big = np.repeat(np.repeat(pal[idx], 8, 0), 8, 1).astype(int) + rng.integers(-4,5,(160,128,3))
Image.fromarray(np.clip(big,0,255).astype(np.uint8)).save(sys.argv[1])
`;
test('转换：按这一版的做法转，结果存进 outputs/<版本>/<原图键>-N.png，记下每一步', { skip: (!LOOK && '本机没有 look.py（可选的 image-inspection skill）') || (!pyOk && '没有 Python + Pillow + NumPy') }, async () => {
  const s = await startServer({ RECIPE_LOOK_PY: LOOK });
  try {
    const dir = path.join(s.data, 'recipes', CONVERT);
    const tmp = path.join(s.data, 'sprite.png');
    await py('-c', MAKE, tmp);
    const src = await s.api('POST', `/api/recipes/${CONVERT}/sources`, { filename: 'sprite.png', dataBase64: fs.readFileSync(tmp).toString('base64') });
    const key = src.json.key;
    await s.api('POST', `/api/recipes/${CONVERT}/versions`, { basedOn: 'v1', steps: [{ type: 'pixel', cell: 8, colors: 4, cutBg: true }] });
    const a = await s.api('POST', `/api/recipes/${CONVERT}/convert`, { source: key });
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.version, 'v2', '不写版本就用最新的一版');
    assert.equal(a.json.source, key);
    assert.equal(a.json.file, `outputs/v2/${key}-1.png`);
    assert.equal(a.json.score, null);
    const px = a.json.steps[0].pixel;
    assert.equal(a.json.steps[0].type, 'pixel');
    assert.deepEqual(px.size, [16, 20]);
    assert.equal(px.cell, 8);
    assert.ok(px.colors <= 4);
    assert.ok(px.bg?.cells > 0, '去掉了绿色背景：' + JSON.stringify(px.bg));
    assert.ok(fs.existsSync(path.join(dir, a.json.file)));
    // 同一张原图用旧版本再转一次：能对着比
    const b = await s.api('POST', `/api/recipes/${CONVERT}/convert`, { source: key, version: 'v1' });
    assert.equal(b.status, 200, b.text);
    assert.equal(b.json.file, `outputs/v1/${key}-1.png`);
    const c = await s.api('POST', `/api/recipes/${CONVERT}/convert`, { source: key, version: 'v1' });
    assert.equal(c.json.file, `outputs/v1/${key}-2.png`, '再转一次不覆盖');
    const lib = (await s.api('GET', '/api/library')).json;
    const r = lib.recipes.find(x => x.id === CONVERT);
    assert.equal(r.runs.length, 4, '读库不会把结果再记一次');
    assert.deepEqual(r.runs.filter(x => x.source === key).map(x => x.version), ['v2', 'v1', 'v1']);
    // 结果能打分、删除（和普通出图一样）
    assert.equal((await s.api('PATCH', `/api/recipes/${CONVERT}/runs/${a.json.id}`, { score: 8 })).json.score, 8);
    assert.equal((await s.api('DELETE', `/api/recipes/${CONVERT}/runs/${c.json.id}`)).status, 200);
    assert.ok(!fs.existsSync(path.join(dir, c.json.file)));
    assert.ok(fs.existsSync(path.join(dir, 'inputs', `${key}.png`)), '删结果不删原图');
  } finally { await s.stop(); }
});

test('转换：去背景 → 裁边 → 补成方图 → 缩放，不要 look.py；每一步的结果记下来', { skip: !pyOk && '没有 Python + Pillow + NumPy' }, async () => {
  const s = await startServer(NO_LOOK);
  try {
    const dir = path.join(s.data, 'recipes', CONVERT);
    const tmp = path.join(s.data, 'sprite.png');
    await py('-c', MAKE, tmp); // 128×160，绿底，人物在中间 64×112
    const key = (await s.api('POST', `/api/recipes/${CONVERT}/sources`, { filename: 'sprite.png', dataBase64: fs.readFileSync(tmp).toString('base64') })).json.key;
    const steps = [{ type: 'cut-bg' }, { type: 'trim', margin: 2 }, { type: 'pad', ratio: '1:1' }, { type: 'resize', long: 64, nearest: true }];
    assert.equal((await s.api('POST', `/api/recipes/${CONVERT}/versions`, { basedOn: 'v1', steps })).status, 200);
    const a = await s.api('POST', `/api/recipes/${CONVERT}/convert`, { source: key });
    assert.equal(a.status, 200, a.text);
    assert.deepEqual(a.json.steps.map(x => x.type), ['cut-bg', 'trim', 'pad', 'resize']);
    const [cut, trim, pad, rs] = a.json.steps.map(x => x.image);
    assert.ok(cut.removed > 128 * 160 / 2, '绿底去掉了：' + JSON.stringify(cut));
    assert.deepEqual(trim.size, [68, 116], '裁到人物 64×112，四周各留 2');
    assert.deepEqual(pad.size, [116, 116]);
    assert.deepEqual(rs.size, [64, 64]);
    const info = JSON.parse(await py('-c', 'import sys,json;from PIL import Image;im=Image.open(sys.argv[1]);print(json.dumps([im.size,im.mode,im.getpixel((0,0))]))', path.join(dir, a.json.file)));
    assert.deepEqual(info[0], [64, 64]);
    assert.equal(info[1], 'RGBA');
    assert.equal(info[2][3], 0, '角上是透明的');
  } finally { await s.stop(); }
});

test('转换：场景图（四边大多不像背景色）不去背景，照样往下走', { skip: !pyOk && '没有 Python + Pillow + NumPy' }, async () => {
  const s = await startServer(NO_LOOK);
  try {
    const tmp = path.join(s.data, 'noise.png');
    await py('-c', 'import sys,numpy as np;from PIL import Image;Image.fromarray(np.random.default_rng(2).integers(0,255,(40,50,3)).astype(np.uint8)).save(sys.argv[1])', tmp);
    const key = (await s.api('POST', `/api/recipes/${CONVERT}/sources`, { filename: 'noise.png', dataBase64: fs.readFileSync(tmp).toString('base64') })).json.key;
    await s.api('POST', `/api/recipes/${CONVERT}/versions`, { basedOn: 'v1', steps: [{ type: 'cut-bg' }, { type: 'resize', scale: 2 }] });
    const a = await s.api('POST', `/api/recipes/${CONVERT}/convert`, { source: key });
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.steps[0].image.skipped, 'busy');
    assert.deepEqual(a.json.steps[1].image.size, [100, 80]);
  } finally { await s.stop(); }
});

test('页面：加载 convert.js；出图卡上没有「转像素」按钮，右键有「送去转换…」', () => {
  const js = pageJs();
  assert.ok(/<script src="convert\.js">/.test(fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8')));
  assert.doesNotMatch(js, /data-topixel|\/pixel`/);
  assert.match(js, /送去转换…/);
  assert.match(js, /function pageConvert\(/);
  assert.match(js, /pixelTag\(/, '旧的 op: "pixel" 记录照常显示像素小标');
});
