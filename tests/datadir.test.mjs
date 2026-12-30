// 数据文件夹（默认项目的 data/，dataDir 能指到别处）：怎么找、什么时候建、找不到怎么报错；默认的模型档案和工作流（app/defaults）和数据文件夹里的怎么叠
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveDataDir, layeredFiles, layeredPath, createDataDir, DEFAULTS, EXAMPLE_DATA, ROOT as APP_ROOT } from '../app/datadir.mjs';
import { detectComfyHome, isComfyHome } from '../app/comfy.mjs';
import { startServer, snapshot, ROOT } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-datadir-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const settings = obj => { const f = path.join(tmp, `s-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(f, JSON.stringify(obj)); return f; };

test('数据文件夹：RECIPE_DATA 优先，其次本机设置的 dataDir（相对路径按代码仓库根目录算）', () => {
  const d = fs.mkdtempSync(path.join(tmp, 'd-'));
  assert.equal(resolveDataDir({ env: { RECIPE_DATA: d }, settingsFile: settings({ dataDir: '不存在' }) }), path.resolve(d));
  assert.equal(resolveDataDir({ env: {}, settingsFile: settings({ dataDir: d }) }), path.resolve(d));
  assert.equal(resolveDataDir({ env: {}, settingsFile: settings({ dataDir: path.relative(APP_ROOT, d) }) }), path.resolve(d));
});

test('数据文件夹：没写 dataDir 就用项目的 data/；dataDir 优先', () => {
  const root = fs.mkdtempSync(path.join(tmp, 'root-'));
  fs.mkdirSync(path.join(root, 'data'));
  assert.equal(resolveDataDir({ env: {}, settingsFile: path.join(tmp, '没有这个.json'), root }), path.join(root, 'data'));
  assert.equal(resolveDataDir({ env: {}, settingsFile: settings({}), root }), path.join(root, 'data'));
  const d = fs.mkdtempSync(path.join(tmp, 'd-'));
  assert.equal(resolveDataDir({ env: {}, settingsFile: settings({ dataDir: d }), root }), path.resolve(d), 'dataDir 盖过 data/');
});

test('数据文件夹：默认的 data/ 没有时，只有 create 才建（拷示例）；写了的找不到照样报错，不建', () => {
  const root = fs.mkdtempSync(path.join(tmp, 'root-'));
  assert.throws(() => resolveDataDir({ env: {}, settingsFile: settings({}), root }), /数据文件夹尚未创建.*启动 ArtLoom/);
  assert.ok(!fs.existsSync(path.join(root, 'data')), '不带 create 不建');
  const got = resolveDataDir({ env: {}, settingsFile: settings({}), root, create: true });
  assert.equal(got, path.join(root, 'data'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(got, 'characters', 'Cirra', 'character.json'), 'utf8')).name, 'Cirra', '拷了示例');
  const missing = path.join(tmp, '没拉下来的数据仓库');
  assert.throws(() => resolveDataDir({ env: {}, settingsFile: settings({ dataDir: missing }), root, create: true }), /数据文件夹不存在/);
  assert.ok(!fs.existsSync(missing), '写了 dataDir 的不悄悄建');
  assert.throws(() => resolveDataDir({ env: { RECIPE_DATA: path.join(tmp, '不存在') }, create: true }), /数据文件夹不存在.*RECIPE_DATA/);
});

test('ArtLoom：数据文件夹不存在就退出，出错信息说清楚', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'app', 'server.mjs')], { encoding: 'utf8', timeout: 10000,
    env: { ...process.env, RECIPE_DATA: path.join(tmp, '不存在'), PORT: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ArtLoom 打不开：数据文件夹不存在/);
});

test('新用户：新建数据文件夹带示例角色卡（没有图），写进设置；已有东西的文件夹不动', () => {
  const d = path.join(tmp, 'new-data'), sf = settings({ models: ['jimeng'] });
  const r = spawnSync(process.execPath, [path.join(APP_ROOT, 'app', 'datadir.mjs'), '--create', d, '--save'], { encoding: 'utf8', env: { ...process.env, RECIPE_SETTINGS: sf } });
  assert.equal(r.status, 0, r.stderr);
  for (const sub of ['characters', 'styles', 'recipes']) assert.ok(fs.statSync(path.join(d, sub)).isDirectory(), sub);
  const cirra = JSON.parse(fs.readFileSync(path.join(d, 'characters', 'Cirra', 'character.json'), 'utf8'));
  assert.equal(cirra.name, 'Cirra');
  assert.deepEqual(cirra.refs, [], '示例不带参考图');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'favorites.json'), 'utf8')), { files: [] });
  assert.match(fs.readFileSync(path.join(d, '.gitignore'), 'utf8'), /\.cache\//);
  const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  assert.equal(s.dataDir, path.resolve(d));
  assert.deepEqual(s.models, ['jimeng'], '别的设置留着');
  assert.equal(resolveDataDir({ env: {}, settingsFile: sf }), path.resolve(d));
  const again = spawnSync(process.execPath, [path.join(APP_ROOT, 'app', 'datadir.mjs'), '--create', d], { encoding: 'utf8' });
  assert.equal(again.status, 1);
  assert.match(again.stderr, /已经有东西/);
  const empty = createDataDir(path.join(tmp, 'empty-data'), { example: false });
  assert.deepEqual(fs.readdirSync(path.join(empty, 'characters')), []);
});

test('示例数据里没有图片', () => {
  const files = [];
  (function walk(x) { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const p = path.join(x, e.name); e.isDirectory() ? walk(p) : files.push(p); } })(EXAMPLE_DATA);
  assert.ok(files.length);
  assert.deepEqual(files.filter(f => !/\.(json|gitignore|md)$/i.test(f) && path.basename(f) !== '.gitignore'), []);
});

test('真实数据文件夹的快照不算顶层 .cache（用户的 ArtLoom 开着会重做缩略图）', () => {
  const d = fs.mkdtempSync(path.join(tmp, 'snap-'));
  fs.mkdirSync(path.join(d, '.cache')); fs.mkdirSync(path.join(d, 'recipes', '.cache'), { recursive: true });
  fs.writeFileSync(path.join(d, 'a.json'), '{}');
  fs.writeFileSync(path.join(d, '.cache', 'thumb.webp'), 'x');
  fs.writeFileSync(path.join(d, 'recipes', '.cache', 'x'), 'x');
  const s = snapshot(d).map(x => x.split('|')[0]);
  assert.deepEqual(s, ['a.json', path.join('recipes', '.cache', 'x')]);
});

test('ComfyUI 装在哪：RECIPE_COMFY_DETECT=0 不找；认便携版的两个文件', () => {
  assert.equal(detectComfyHome({ env: { RECIPE_COMFY_DETECT: '0' } }), '');
  const d = fs.mkdtempSync(path.join(tmp, 'comfy-'));
  assert.equal(isComfyHome(d), false);
  fs.mkdirSync(path.join(d, 'python_embeded')); fs.mkdirSync(path.join(d, 'ComfyUI'));
  fs.writeFileSync(path.join(d, 'python_embeded', 'python.exe'), ''); fs.writeFileSync(path.join(d, 'ComfyUI', 'main.py'), '');
  assert.equal(isComfyHome(d), true);
});

test('默认档案里没有本机路径', () => {
  for (const kind of ['models', 'tools']) for (const n of fs.readdirSync(path.join(DEFAULTS, kind))) {
    const s = fs.readFileSync(path.join(DEFAULTS, kind, n), 'utf8');
    assert.doesNotMatch(s, /"home"\s*:|[A-Z]:\\\\(?!\\)/, `${kind}/${n}`);
  }
});

test('默认档案和数据文件夹叠在一起：同名的数据文件夹优先', () => {
  const d = fs.mkdtempSync(path.join(tmp, 'd-'));
  fs.mkdirSync(path.join(d, 'models'));
  fs.writeFileSync(path.join(d, 'models', 'seedream-5.5.json'), '{"name":"我改过的"}');
  fs.writeFileSync(path.join(d, 'models', 'my-own.json'), '{"name":"自己加的"}');
  const list = layeredFiles(d, 'models');
  const by = Object.fromEntries(list.map(x => [x.name, x.from]));
  assert.equal(by['seedream-5.5.json'], 'data');
  assert.equal(by['my-own.json'], 'data');
  assert.equal(by['qwen-image-2.1-turbo.json'], 'default');
  assert.equal(layeredPath(d, 'models', 'seedream-5.5.json'), path.join(d, 'models', 'seedream-5.5.json'));
  assert.equal(layeredPath(d, 'models', 'qwen-image-2.1-turbo.json'), path.join(DEFAULTS, 'models', 'qwen-image-2.1-turbo.json'));
  assert.equal(layeredPath(d, 'models', '../../package.json'), null);
});

let srv;
const defaultsBefore = snapshot(DEFAULTS);
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

test('ArtLoom：默认的模型档案、工作流都列出来，数据文件夹的盖过默认的', async () => {
  const { json: lib } = await srv.api('GET', '/api/library');
  const q = lib.models.find(m => m.id === 'qwen-image-2.1-turbo');
  assert.equal(q?._from, 'default');
  assert.equal(lib.models.find(m => m.id === 'seedream-5.5')?._from, 'data', 'fixture 里的 seedream-5.5 盖过默认的');
  const { json } = await srv.api('GET', '/api/workflows');
  assert.ok(json.workflows.some(w => w.id === 'qwen-image-2.1-turbo'), '默认工作流在列表里');
});

test('ArtLoom：改默认档案的工作流、改默认工作流的映射，都存进数据文件夹，app/defaults 不动', async () => {
  const r = await srv.api('POST', '/api/models/qwen-image-2.1-turbo/workflow', { slot: 'generate', workflow: 'qwen-image-2.1-edit' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const saved = JSON.parse(fs.readFileSync(path.join(srv.data, 'models', 'qwen-image-2.1-turbo.json'), 'utf8'));
  assert.equal(saved.comfy.workflow, 'qwen-image-2.1-edit');
  assert.ok(saved.name, '整份档案都拷过来了');

  const red = await srv.api('POST', '/api/workflows/qwen-image-2.1-turbo/redetect');
  assert.equal(red.status, 200, JSON.stringify(red.json));
  assert.ok(fs.existsSync(path.join(srv.data, 'workflows', 'qwen-image-2.1-turbo.json')), '节点图一起拷进来');
  assert.ok(fs.existsSync(path.join(srv.data, 'workflows', 'qwen-image-2.1-turbo.map.json')));
  assert.equal((await srv.api('GET', '/api/workflows/qwen-image-2.1-turbo')).status, 200);

  assert.deepEqual(snapshot(DEFAULTS), defaultsBefore);
});
