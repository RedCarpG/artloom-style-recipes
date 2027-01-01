// 本机设置文件（app/settings-file.mjs）：开头带 UTF-8 BOM 照样读得出来；读不出来时任何「改设置」都不能把它冲掉。
// 以前 readSettings 读不出来返回 {}，读显卡写回 hardwareLast 这类地方一写就只剩那一项，dataDir、models、comfyHome 全丢。
// 设置都用临时文件（RECIPE_SETTINGS / settingsFile 参数），不碰真的 app/settings.local.json
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSettingsFile, readSettingsFile, settingsProblem, updateSettingsFile } from '../app/settings-file.mjs';
import { resolveDataDir } from '../app/datadir.mjs';
import { startServer } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-settings-file-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const file = text => { const f = path.join(tmp, `s${++n}.json`); fs.writeFileSync(f, text, 'utf8'); return f; };
const BOM = '\uFEFF';
const FULL = { dataDir: 'D:/data', models: ['qwen-image-2.1-turbo'], comfyHome: 'Q:/comfy-portable', custom: { a: [1, 2] } };

test('带 BOM 的设置照样读得出来（PowerShell 5 的 Set-Content -Encoding utf8 会写 BOM）', () => {
  const f = file(BOM + JSON.stringify(FULL, null, 2));
  assert.deepEqual(loadSettingsFile(f), { settings: FULL, error: null });
  assert.equal(settingsProblem(f), '');
});

test('没有设置文件：当作没设置，改的时候新建', () => {
  const f = path.join(tmp, 'sub', '没有.json');
  assert.deepEqual(loadSettingsFile(f), { settings: {}, error: null });
  updateSettingsFile(f, s => { s.webPages = []; });
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { webPages: [] });
});

test('改设置只动那一项，别的键原样留着；带 BOM 的改完写成不带 BOM 的', () => {
  const f = file(BOM + JSON.stringify(FULL));
  updateSettingsFile(f, s => { s.hardwareLast = { vramGB: 8 }; });
  const text = fs.readFileSync(f, 'utf8');
  assert.ok(!text.startsWith(BOM));
  assert.deepEqual(JSON.parse(text), { ...FULL, hardwareLast: { vramGB: 8 } });
});

test('写坏的、不是对象的设置：读的地方当作 {}，改的地方报错，原文件一个字节不动', () => {
  for (const bad of ['{ "dataDir": "D:/data", ', '[1, 2]', '"x"', 'null']) {
    const f = file(bad), before = fs.readFileSync(f);
    assert.deepEqual(readSettingsFile(f), {});
    assert.ok(loadSettingsFile(f).error, bad);
    assert.match(settingsProblem(f), /无法读取/);
    assert.throws(() => updateSettingsFile(f, s => { s.hardwareLast = {}; }), /无法读取.*未保存.*原文件未改动/);
    assert.deepEqual(fs.readFileSync(f), before, bad);
    assert.ok(!fs.existsSync(f + '.tmp'));
  }
});

test('数据文件夹：设置带 BOM 也找得到 dataDir；设置写坏了报错，不悄悄落回项目的 data/', () => {
  const d = fs.mkdtempSync(path.join(tmp, 'data-'));
  assert.equal(resolveDataDir({ env: {}, settingsFile: file(BOM + JSON.stringify({ dataDir: d })) }), path.resolve(d));
  const root = fs.mkdtempSync(path.join(tmp, 'root-'));
  assert.throws(() => resolveDataDir({ env: {}, settingsFile: file('{ "dataDir": '), root, create: true }), /本机设置无法读取/);
  assert.ok(!fs.existsSync(path.join(root, 'data')), '没建空的 data/');
});

test('ArtLoom：设置写坏了，改设置的接口都报错、不动文件，顶栏能拿到提示；带 BOM 的照常改', async () => {
  const f = file(BOM + JSON.stringify(FULL));
  const srv = await startServer({ RECIPE_SETTINGS: f, RECIPE_COMFY_DETECT: '0' });
  try {
    let r = await srv.api('POST', '/api/civitai/key', { key: 'abc' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([readSettingsFile(f), JSON.parse(fs.readFileSync(f, 'utf8'))], [{ ...FULL, civitaiKey: 'abc' }, FULL], 'BOM 的设置改完别的键都在，密钥另存');
    assert.equal((await srv.api('GET', '/api/version')).json.settingsError, '');

    fs.writeFileSync(f, '{ "dataDir": "D:/data", "models": [');
    const before = fs.readFileSync(f);
    for (const [route, body] of [
      ['/api/civitai/key', { key: 'x' }],
      ['/api/model-fit/hardware', { vramGB: 8, ramGB: 32 }],
      ['/api/wallpaper/folder', { folder: '' }],
      ['/api/comfy/home', { home: '' }],
      ['/api/draw/choices', { models: [] }],
    ]) {
      r = await srv.api('POST', route, body);
      assert.ok(r.status >= 400, `${route} 应该报错：${r.status} ${r.text}`);
      assert.match(r.text, /无法读取/, route);
      assert.deepEqual(fs.readFileSync(f), before, `${route} 没动设置文件`);
    }
    assert.match((await srv.api('GET', '/api/version')).json.settingsError, /无法读取/);
  } finally { await srv.stop(); }
});
