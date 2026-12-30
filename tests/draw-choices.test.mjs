// 设置里的「出图模型」（app/draw-choices.mjs）：列出能选的模型和状态，存进本机设置的 models（只改这一项），存完出图对话框马上换。
// 本机设置用临时文件（RECIPE_SETTINGS），即梦的模型列表用假的 CLI 输出（RECIPE_JIMENG_MODELS），不碰真即梦、真 ComfyUI
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'draw-choices-test-'));
const cliModels = path.join(tmp, 'jimeng-models.json');
fs.writeFileSync(cliModels, JSON.stringify({ ok: true, data: { items: [
  { type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [{ name: 'i2i', flags: [{ flag: '--ratio', values: ['1:1'] }], references: { max: 10 } }] },
] } }));
// 一个假的 ComfyUI 便携版：有 ComfyUI/models，但里面没有模型文件 → 本地模型显示「缺 N 个文件」
const comfyHome = path.join(tmp, 'ComfyUI_windows_portable');
fs.mkdirSync(path.join(comfyHome, 'ComfyUI', 'models', 'checkpoints'), { recursive: true });
fs.mkdirSync(path.join(comfyHome, 'python_embeded'), { recursive: true });
const settings = path.join(tmp, 'settings.json');
// 别的键（数据文件夹、ComfyUI 位置、自定义的键）存的时候要原样留着
const OTHER = { dataDir: 'D:/somewhere', comfyHome, lookPy: 'x/look.py', wallpaperFolder: 'W:/pics', custom: { a: [1, 2] } };
fs.writeFileSync(settings, JSON.stringify({ ...OTHER, models: ['qwen-image-2.1-turbo'] }, null, 2));

let srv;
before(async () => { srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_JIMENG_MODELS: cliModels, RECIPE_COMFY_DETECT: '0' }); });
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

const readSettings = () => JSON.parse(fs.readFileSync(settings, 'utf8'));

test('列出能选的模型：本地模型（有 ComfyUI 工作流的方案）在前、即梦是在线模型；带选没选和本地模型的状态', async () => {
  const r = await srv.api('GET', '/api/draw/choices');
  assert.equal(r.status, 200, r.text);
  const { chosen, choices, kinds } = r.json;
  assert.deepEqual(chosen, ['qwen-image-2.1-turbo']);
  assert.deepEqual(Object.keys(kinds), ['local', 'online']);
  const jm = choices.find(c => c.id === 'jimeng');
  assert.equal(jm.kind, 'online');
  assert.equal(jm.chosen, false);
  assert.equal(jm.status, undefined, '即梦的状态页面另外问 /api/credits，这个接口不等 CLI');
  const qwen = choices.find(c => c.id === 'qwen-image-2.1-turbo');
  assert.equal(qwen.kind, 'local');
  assert.equal(qwen.chosen, true);
  assert.equal(qwen.name, 'Qwen-Image-2.1 Turbo', '名字去掉（ComfyUI）');
  assert.equal(qwen.status.state, 'bad');
  assert.match(qwen.status.text, /^缺 \d+ 个文件$/);
  assert.match(qwen.status.why, /模型」页/);
  assert.ok(!choices.some(c => /^seedream/.test(c.id)), '在线模型的档案（没有工作流）不单列，即梦作为一个工具列');
  const kindsInOrder = choices.map(c => c.kind);
  assert.deepEqual(kindsInOrder, [...kindsInOrder].sort((a, b) => (a === 'online') - (b === 'online')), '本地在前，在线在后');
});

test('存：只改 models，别的键原样保留；出图对话框的模型列表马上换（不用重启）', async () => {
  const before = await srv.api('GET', '/api/draw/models');
  assert.ok(!before.json.some(m => m.engine === 'jimeng'), '没选即梦时对话框里没有即梦');
  const r = await srv.api('POST', '/api/draw/choices', { models: ['jimeng', 'qwen-image-2.1-turbo'] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.chosen, ['qwen-image-2.1-turbo', 'jimeng'], '按列表的顺序存（本地在前）');
  const s = readSettings();
  assert.deepEqual(s.models, ['qwen-image-2.1-turbo', 'jimeng']);
  for (const [k, v] of Object.entries(OTHER)) assert.deepEqual(s[k], v, `${k} 要原样留着`);
  assert.ok(!fs.existsSync(settings + '.tmp'), '原子写入：临时文件换上去了');
  const after = await srv.api('GET', '/api/draw/models');
  assert.deepEqual(after.json.filter(m => m.engine === 'jimeng').map(m => m.id), ['jimeng:seedream_5.5'], '存完马上能用即梦');
  assert.ok(after.json.some(m => m.id === 'qwen-image-2.1-turbo'));
});

test('存空列表：一个都不用，对话框的列表是空的（页面上指到设置）；没写过 models 时全都能用', async () => {
  let r = await srv.api('POST', '/api/draw/choices', { models: [] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(readSettings().models, []);
  assert.deepEqual((await srv.api('GET', '/api/draw/models')).json, []);
  assert.ok(r.json.choices.every(c => !c.chosen));
  // 没选过（setup.ps1 还没跑过）：全都列出来，也都算选着
  const { models, ...rest } = readSettings();
  fs.writeFileSync(settings, JSON.stringify(rest));
  r = await srv.api('GET', '/api/draw/choices');
  assert.equal(r.json.chosen, null);
  assert.ok(r.json.choices.every(c => c.chosen));
  assert.ok((await srv.api('GET', '/api/draw/models')).json.some(m => m.engine === 'jimeng'));
});

test('存：不认识的模型报错、不写；本来就选着但列表里已经没有的 id 留着', async () => {
  fs.writeFileSync(settings, JSON.stringify({ ...OTHER, models: ['gone-model', 'jimeng'] }));
  const bad = await srv.api('POST', '/api/draw/choices', { models: ['no-such-model'] });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /没有这个出图模型：no-such-model/);
  assert.deepEqual(readSettings().models, ['gone-model', 'jimeng'], '报错时没动设置');
  assert.equal((await srv.api('POST', '/api/draw/choices', { models: 'jimeng' })).status, 400, '要是列表');
  const ok = await srv.api('POST', '/api/draw/choices', { models: ['qwen-image-2.1-turbo'] });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(readSettings().models, ['qwen-image-2.1-turbo', 'gone-model']);
});

test('存：设置文件坏了不覆盖', async () => {
  fs.writeFileSync(settings, '{ "dataDir": "D:/x", ');
  const r = await srv.api('POST', '/api/draw/choices', { models: ['jimeng'] });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /无法读取/);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{ "dataDir": "D:/x", ');
});

test('写接口要本应用的 Origin', async () => {
  const r = await fetch(srv.base + '/api/draw/choices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ models: [] }) });
  assert.equal(r.status, 403);
});

test('页面：「模型」页勾出图模型，出图对话框没选即梦、一个都没选时指到那里（不再只给命令行）', async () => {
  const { pageJs } = await import('./helpers.mjs');
  const js = pageJs();
  assert.match(js, /'\/api\/draw\/choices'/);
  assert.match(js, /出图模型/);
  assert.match(js, /data-openmodels/, '角色页「生成…」没选即梦时有「去勾选」');
  assert.match(js, /data-jmsettings/, '配方页即梦框没选即梦时有「去勾选」');
  assert.doesNotMatch(js, /JM_SETUP_CMD|运行 tools\\setup\.ps1 -ChooseModels'\)/, '页面上不再只让人去运行命令');
});

test('页面：勾选在「模型」页（data-pickmodel），设置里只剩一个入口', () => {
  const read = f => fs.readFileSync(new URL('../app/public/' + f, import.meta.url), 'utf8');
  assert.match(read('models.js'), /data-pickmodel=/);
  assert.match(read('models.js'), /id="ml-use"/);
  assert.doesNotMatch(read('settings.js'), /data-pickmodel=/);
  assert.match(read('settings.js'), /data-gomodels>前往模型页选择/);
});

test('每个自带的模型、在线工具、在线接口都写了「适合做什么」（goodFor），接口带给页面；价钱只在按张定价时给', async () => {
  const dir = new URL('../app/defaults/', import.meta.url);
  for (const k of ['models', 'providers']) for (const f of fs.readdirSync(new URL(k + '/', dir)))
    assert.ok(JSON.parse(fs.readFileSync(new URL(`${k}/${f}`, dir), 'utf8')).goodFor, `${k}/${f} 没写 goodFor`);
  const { choices } = (await srv.api('GET', '/api/draw/choices')).json;
  const apis = choices.filter(c => c.engine === 'api');
  assert.ok(apis.length && apis.every(c => c.goodFor && c.modelInfo.length === c.models.length));
  const g = apis.find(c => c.id === 'google').modelInfo.map(m => m.price);
  assert.ok(g.every(p => p.low > 0 && p.high >= p.low && p.currency), '写了按张定价的给最低、最高');
  assert.ok(apis.some(c => c.modelInfo.some(m => m.price === null)), '没写定价的不编');
});
