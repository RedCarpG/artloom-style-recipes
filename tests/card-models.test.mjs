// 3D 定稿存进角色（app/card-models.mjs、出图命令 --save-model、角色页）；本机设置和凭证分开存（app/settings-file.mjs）、--settings 不显示凭证。只用临时文件夹
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { startServer, ROOT } from './helpers.mjs';
import { makeGlb } from './glb.mjs';
import { GIT_MAX, saveCardModel } from '../app/card-models.mjs';
import { credentialsFile, loadSettingsFile, maskedSettings, settingsProblem, updateSettingsFile } from '../app/settings-file.mjs';
import { listProviders } from '../app/providers.mjs';
import { find3d, item3d } from '../app/model3d-providers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'card-models-test-')), settings = path.join(tmp, 'settings.json'), SECRET = 'sk-secret-0123456789';
const REL = 'drafts/Cirra形象/2027-01-01/m1.glb', PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let srv;
const read = f => JSON.parse(fs.readFileSync(f, 'utf8')), at = (...p) => path.join(srv.data, ...p), card = () => read(at('characters', 'Cirra', 'character.json'));
const cli = (...a) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...a, '--json'], { encoding: 'utf8', env: { ...process.env, RECIPE_DATA: srv.data, RECIPE_SETTINGS: settings } }); return { ...r, json: JSON.parse(r.stdout.trim().split('\n').pop()) }; };
before(async () => {
  fs.writeFileSync(settings, JSON.stringify({ custom: 1, models: [], providerKeys: { openai: SECRET }, providerLogins: { 'tripo-studio': { access: SECRET, refresh: SECRET, clientId: 'c' } }, civitaiKey: SECRET }));
  srv = await startServer({ RECIPE_SETTINGS: settings });
  const f = at(...REL.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, makeGlb());
  fs.writeFileSync(f.replace('.glb', '.poster.png'), PNG);
  fs.writeFileSync(f.replace('.glb', '.json'), JSON.stringify({ model: 'tripo-studio:x', texture: 'standard', refs: [at('characters', 'Cirra', 'a.png'), path.join(tmp, 'outside', 'b.png')], cwd: tmp, characters: ['Cirra'], api: { provider: 'tripo-studio', asset: 'mid1', task: 't' } }));
});
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('凭证：启动时从设置里挪到单独的文件，合起来读不变；--settings 只说填没填', () => {
  assert.deepEqual(read(settings), { custom: 1, models: [] });
  assert.equal(read(credentialsFile(settings)).providerKeys.openai, SECRET);
  assert.equal(loadSettingsFile(settings).settings.providerLogins['tripo-studio'].access, SECRET);
  const r = cli('--settings');
  assert.ok(!(r.stdout + r.stderr).includes(SECRET));
  assert.deepEqual(r.json.settings, { custom: 1, models: [], providerKeys: { openai: '已填写' }, providerLogins: { 'tripo-studio': '已填写' }, civitaiKey: '已填写' });
});

test('凭证：删掉的不会回来；手写进设置的以它为准；凭证文件坏了不覆盖', () => {
  const f = path.join(tmp, 'settings.local.json'), c = path.join(tmp, 'credentials.local.json');
  assert.equal(credentialsFile(f), c);
  updateSettingsFile(f, s => { s.dataDir = 'x'; });
  assert.ok(!fs.existsSync(c), '没有凭证不建文件');
  updateSettingsFile(f, s => { s.providerKeys = { a: 'old', b: 'b1' }; });
  fs.writeFileSync(f, JSON.stringify({ dataDir: 'x', providerKeys: { a: 'new' } }));
  assert.deepEqual(loadSettingsFile(f).settings.providerKeys, { a: 'new', b: 'b1' });
  updateSettingsFile(f, s => { delete s.providerKeys.b; });
  assert.deepEqual([read(f), read(c)], [{ dataDir: 'x' }, { providerKeys: { a: 'new' } }]);
  updateSettingsFile(f, s => { s.providerLogins = { t: { access: undefined, clientId: 'c' } }; });
  assert.equal(maskedSettings(f).providerLogins.t, '未填写');
  fs.writeFileSync(c, '{坏');
  assert.throws(() => updateSettingsFile(f, s => { s.dataDir = 'y'; }), /credentials.local.json 无法读取/);
  assert.match(settingsProblem(f), /credentials/);
  assert.deepEqual([fs.readFileSync(c, 'utf8'), read(f).dataDir], ['{坏', 'x']);
});

test('私密：Tripo 会员写明默认私密并有依据；没核对过的不说私密', () => {
  const ps = listProviders(srv.data), of = id => { const p = ps.find(x => x.id === id); return item3d(p, find3d(ps, `${id}:${p.models3d[0].id}`).model).caps.privacy; };
  assert.deepEqual([of('tripo-studio').known, /默认私密/.test(of('tripo-studio').text), /https:/.test(of('tripo-studio').why)], [true, true, true]);
  for (const id of ['tripo', 'meshy', 'fal']) assert.deepEqual([of(id).known, /私密/.test(of(id).text)], [false, false], id);
});

test('存进角色：模型、预览图、来历一起复制，不带本机路径；重复的不再存；移出能撤销；只收作品里的', async () => {
  const url = '/api/characters/Cirra/models';
  let r = await srv.api('POST', url, { file: REL, name: 'cirra_head_v1', note: '头部' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.file, r.json.git], ['characters/Cirra/models/cirra_head_v1.glb', false]);
  const [m] = card().models;
  assert.deepEqual([m.file, m.poster, m.note], ['models/cirra_head_v1.glb', 'models/cirra_head_v1.poster.png', '头部']);
  const text = fs.readFileSync(at('characters', 'Cirra', 'models', 'cirra_head_v1.json'), 'utf8'), meta = JSON.parse(text);
  assert.deepEqual([meta.refs, meta.api], [['characters/Cirra/a.png', 'b.png'], { provider: 'tripo-studio', asset: 'mid1' }]);
  assert.ok(!text.includes(JSON.stringify(tmp).slice(1, -1)) && !text.includes('cwd'));
  assert.ok(fs.existsSync(at(...REL.split('/'))), '作品留着');
  assert.deepEqual((await srv.api('GET', '/api/drafts')).json.groups.flatMap(g => g.items).find(x => x.file === REL).savedTo, [r.json.file]);
  assert.equal((await srv.api('POST', url, { file: REL, name: 'again' })).json.duplicate, true);
  assert.equal(card().models.length, 1);
  for (const file of [at(...REL.split('/')), '../x.glb', 'drafts/x/no.glb']) assert.equal((await srv.api('POST', url, { file })).status, 400, file);
  assert.equal((await srv.api('POST', '/api/characters/nobody/models', { file: REL })).status, 404);
  r = await srv.api('DELETE', url + '?file=models/cirra_head_v1.glb');
  assert.deepEqual([card().models, fs.existsSync(at('characters', 'Cirra', 'models', 'cirra_head_v1.glb'))], [undefined, false]);
  assert.equal((await srv.api('POST', '/api/undo', { token: r.json.undo })).status, 200);
  assert.deepEqual([card().models[0], fs.existsSync(at('characters', 'Cirra', 'models', 'cirra_head_v1.poster.png'))], [m, true]);
});

test('出图命令 --save-model：外面的文件也能存，同名错开；git 仓库里超过 100 MB 不存；不是模型的不收', () => {
  const f = path.join(tmp, 'web.glb'), bad = path.join(tmp, 'bad.glb'), big = path.join(tmp, 'big.glb');
  fs.writeFileSync(f, Buffer.concat([makeGlb(), Buffer.alloc(4)])); fs.writeFileSync(bad, '<html>');
  const r = cli('--save-model', f, '--character', 'Cirra', '--name', 'cirra_head_v1');
  assert.equal(r.json.file, 'characters/Cirra/models/cirra_head_v1-2.glb', r.stdout);
  assert.match(cli('--save-model', f).json.error, /--character/);
  assert.match(cli('--save-model', bad, '--character', 'Cirra').json.error, /不是可识别/);
  fs.mkdirSync(at('.git'));
  try {
    fs.writeFileSync(big, 'glTF'); fs.truncateSync(big, GIT_MAX + 1);
    assert.throws(() => saveCardModel(srv.data, 'Cirra', big), /100 MB/);
    fs.appendFileSync(f, 'x');
    assert.match(cli('--save-model', f, '--character', 'Cirra').json.message, /提交并推送/);
  } finally { fs.rmdirSync(at('.git')); }
});

test('页面：作品里存进角色，角色页列出来、能预览、能移出', { skip }, async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    fs.appendFileSync(at(...REL.split('/')), 'x'); // 和存过的不一样
    const p = await b.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' }), errors = [];
    p.setDefaultTimeout(60000); p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/drafts');
    await p.click('[data-draftinfo]');
    await p.click('dialog [data-modelchar]');
    await p.fill('#form-layer input[name=name]', 'cirra_head_v2');
    if (process.env.CARD_SHOT) await p.screenshot({ path: process.env.CARD_SHOT + '/form.png' });
    await p.click('#form-layer button.primary');
    await p.waitForFunction(() => /已存进/.test(document.body.innerText));
    await p.goto(srv.base + '/#/character/Cirra');
    await p.waitForSelector('#sec-models figure');
    const n = await p.locator('#sec-models figure').count();
    assert.match(await p.innerText('#sec-models'), /cirra_head_v2\.glb/);
    if (process.env.CARD_SHOT) { await p.locator('#sec-models').scrollIntoViewIfNeeded(); await p.screenshot({ path: process.env.CARD_SHOT + '/char.png' }); }
    await p.click('#sec-models [data-charmodel="models/cirra_head_v2.glb"] >> nth=0');
    await p.waitForSelector('dialog [data-view3d]');
    await p.click('dialog [data-close]');
    await p.locator('#sec-models figure', { hasText: 'cirra_head_v2' }).locator('[data-cardmenu]').click();
    await p.click('[role=menuitem].danger');
    await p.waitForFunction(k => document.querySelectorAll('#sec-models figure').length === k - 1, n);
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
