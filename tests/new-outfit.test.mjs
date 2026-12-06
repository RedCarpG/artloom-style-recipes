// 角色页「造型」的「生成新造型…」：一句衣服 + 衣服参考图，带上角色的正脸和素体出正面全身，挑好的存成新造型，再接着出三视图
// （方案 app/sheets.mjs 的 outfit，接口 /api/draw/inspo、/api/characters/:id/looks/from-drafts，页面 public/sheets.js 的 sheetDialog）
// 出图用假的出图命令（即梦：先报价、同意再出）；页面那条要用无头浏览器（playwright），没装就跳过
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, FIXTURE, waitFor } from './helpers.mjs';
import { sheetPlan } from '../app/sheets.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

// 一个角色：共用的正脸，日常装有正面全身（新造型不该带它），素体里一张训练服版、一张人台版
const card = {
  _dir: 'characters/Cirra', name: 'Cirra', promptBlock: '银白长发，蓝色挑染。',
  looks: [{ id: 'daily', name: '日常装', kind: 'outfit', promptBlock: '黑色立领短上衣。' }, { id: 'base', name: '素体', kind: 'base' }],
  refs: [
    { file: 'refs/d/front.png', look: 'daily', _view: 'fullbody-front' },
    { file: 'refs/face.png', _view: 'portrait-front' },
    { file: 'refs/b/mannequin.png', look: 'base', _view: 'body-turnaround', note: '人台版素体' },
    { file: 'refs/b/suit.png', look: 'base', _view: 'body-turnaround', note: '训练服' },
  ],
};
const files = p => p.refs.map(r => r.file.split('/').pop());

test('方案：图1 正脸、图2 训练服版素体、后面是衣服参考图；提示词有衣服和角色的共用特征，不带旧造型的全身图', () => {
  const p = sheetPlan(card, { op: 'outfit', outfit: '白色长款羽绒服，毛领兜帽。', inspo: ['drafts/_inspo/a.png', 'drafts/_inspo/a.png', 'drafts/_inspo/b.png', 'drafts/_inspo/c.png'] });
  assert.deepEqual(files(p), ['face.png', 'suit.png', 'a.png', 'b.png'], '衣服参考图去重、最多两张');
  assert.match(p.prompt, /衣服：白色长款羽绒服，毛领兜帽/);
  assert.match(p.prompt, /银白长发，蓝色挑染/);
  assert.match(p.prompt, /身材比例照图2（不要画图2的衣服）/);
  assert.match(p.prompt, /款式参考图3、图4/);
  assert.match(p.prompt, /正面全身/);
  assert.doesNotMatch(p.prompt, /黑色立领/, '旧造型的衣服不进提示词');
  assert.deepEqual(p.target, { look: '', view: 'fullbody-front', newLook: true });
  assert.equal(p.ratio, '3:4');
  assert.deepEqual(p.missing, []);
  assert.match(p.note, /白色长款羽绒服/);
});

test('方案：没有正脸先用头部三视图，再没有用共用的任何一张，并说出来；没有素体就不带', () => {
  const noFace = { ...card, looks: card.looks.slice(0, 1), refs: [{ file: 'refs/head.png', _view: 'head-turnaround' }, { file: 'refs/d/front.png', look: 'daily', _view: 'fullbody-front' }] };
  const p = sheetPlan(noFace, { op: 'outfit', outfit: '和服' });
  assert.deepEqual(files(p), ['head.png']);
  assert.deepEqual(p.missing, []);
  assert.doesNotMatch(p.prompt, /身材比例/);
  const loose = sheetPlan({ ...noFace, refs: [{ file: 'refs/x.png' }] }, { op: 'outfit', outfit: '和服' });
  assert.deepEqual(files(loose), ['x.png']);
  assert.match(loose.missing[0], /正脸.*代替/);
});

// ---- 接口和页面：假的出图命令 ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'new-outfit-test-'));
const settings = path.join(tmp, 'settings.json');
fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
const cliModels = path.join(tmp, 'jimeng-models.json');
fs.writeFileSync(cliModels, JSON.stringify({ ok: true, data: { items: [{ type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [{ name: 'i2i', flags: [{ flag: '--ratio', values: ['1:1', '3:4', '16:9'] }, { flag: '--resolution', values: ['2K'], defaultValue: '2K' }, { flag: '--count', min: 1, max: 4 }], references: { min: 1, max: 6 } }] }] } }));
const quick = path.join(tmp, 'quick');
const fakeDraw = path.join(tmp, 'fake-draw.mjs');
// --quote 报 6 积分；--resume 出两张（内容各改一点，免得和夹具的正脸去重）
fs.writeFileSync(fakeDraw, `
import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2), q = process.env.RECIPE_QUICK;
fs.mkdirSync(q, { recursive: true });
fs.appendFileSync(path.join(q, 'args.jsonl'), JSON.stringify(a) + '\\n');
if (a.includes('--quote')) { console.log(JSON.stringify({ ok: true, needsApproval: true, quote: { engine: 'jimeng', credits: 6, balance: 100 }, resume: 'sub-1' })); process.exit(0); }
if (a.includes('--resume')) {
  const dir = path.join(process.env.RECIPE_DATA, 'drafts', 'ArtLoom', '2026-12-06'); fs.mkdirSync(dir, { recursive: true });
  const out = [1, 2].map(i => { const f = path.join(dir, 'outfit_' + i + '.png'); fs.writeFileSync(f, Buffer.concat([fs.readFileSync(process.env.FAKE_PNG), Buffer.from('outfit' + i + Date.now())])); return f; });
  console.log(JSON.stringify({ ok: true, files: out, kept: out })); process.exit(0);
}
console.log(JSON.stringify({ ok: false, error: '假脚本不认识这些参数' })); process.exit(1);
`);
const PNG = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
let srv;
before(async () => { srv = await startServer({ RECIPE_DRAW: fakeDraw, RECIPE_QUICK: quick, RECIPE_JIMENG_MODELS: cliModels, RECIPE_SETTINGS: settings, FAKE_PNG: PNG }); });
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
const cardNow = () => JSON.parse(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'));
const waitJob = id => waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + id)).json, { until: j => j.state !== 'running', what: '出图任务', detail: srv.log });

test('接口：衣服参考图存进草稿的 _inspo（同一张只存一份，不是图片不收）；方案带上它，出图时传给出图命令', async () => {
  const dataBase64 = fs.readFileSync(PNG).toString('base64');
  const up = await srv.api('POST', '/api/draw/inspo', { filename: 'coat.png', dataBase64 });
  assert.equal(up.status, 200, up.text);
  assert.match(up.json.file, /^drafts\/_inspo\/[0-9a-f]{16}\.png$/);
  assert.equal((await srv.api('POST', '/api/draw/inspo', { filename: 'again.png', dataBase64 })).json.file, up.json.file, '同一张不重复存');
  assert.equal((await srv.api('POST', '/api/draw/inspo', { filename: 'x.txt', dataBase64 })).status, 400);
  assert.doesNotMatch((await srv.api('GET', '/api/drafts')).text, /_inspo/, '草稿页不列衣服参考图');

  const q = new URLSearchParams({ character: 'Cirra', op: 'outfit', outfit: '白色长款羽绒服', model: 'jimeng:seedream_5.5' });
  q.append('inspo', up.json.file);
  const plan = await srv.api('GET', '/api/sheets/plan?' + q);
  assert.equal(plan.status, 200, plan.text);
  assert.deepEqual(plan.json.refs.map(r => r.file), ['characters/Cirra/refs/cirra_shared_portrait-front.png', up.json.file], '夹具没有素体：正脸 + 衣服参考图');
  assert.match(plan.json.prompt, /白色长款羽绒服/);
  assert.match(plan.json.prompt, /Cirra/);

  const job = await waitJob((await srv.api('POST', '/api/draw', { prompt: plan.json.prompt, model: 'jimeng:seedream_5.5', ratio: plan.json.ratio, refs: plan.json.refs.map(r => r.file), name: 'Cirra-outfit', quote: true })).json.job);
  assert.equal(job.state, 'quote', JSON.stringify(job));
  const args = fs.readFileSync(path.join(quick, 'args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).at(-1);
  assert.equal(args[args.indexOf('--ratio') + 1], '3:4');
  assert.ok(args.some(a => a.replace(/\\/g, '/').endsWith(up.json.file)), '衣服参考图传给出图命令');
});

test('接口：挑好的草稿存成新造型（建文件夹、写 outfit、图记成正面全身、不标「新」）；三视图方案接得上；草稿不对就什么都不建', async () => {
  const before = cardNow().looks.length;
  for (const files of [[], ['drafts/ArtLoom/2026-12-06/nope.png'], ['../favorites.json']]) {
    const r = await srv.api('POST', '/api/characters/Cirra/looks/from-drafts', { name: '冬装', outfit: '羽绒服', files });
    assert.equal(r.status, 400, JSON.stringify(files));
  }
  // 和夹具的正脸内容一样（角色里已经有了）：不建空造型
  const dir = path.join(srv.data, 'drafts', 'ArtLoom', '2026-12-06'); fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(PNG, path.join(dir, 'same.png'));
  const dup = await srv.api('POST', '/api/characters/Cirra/looks/from-drafts', { name: '冬装', outfit: '羽绒服', files: ['drafts/ArtLoom/2026-12-06/same.png'] });
  assert.equal(dup.status, 400, dup.text);
  assert.match(dup.json.error, /已经有了/);
  assert.equal(cardNow().looks.length, before, '出错时不留空造型');

  const d = await waitJob((await srv.api('POST', '/api/draw', { resume: 'sub-1', maxCredits: 6 })).json.job);
  assert.equal(d.state, 'done', JSON.stringify(d));
  assert.equal(d.result.files.length, 2);
  const r = await srv.api('POST', '/api/characters/Cirra/looks/from-drafts', { name: '冬装', outfit: '白色长款羽绒服，毛领兜帽', files: [...d.result.files, 'drafts/ArtLoom/2026-12-06/same.png'], note: '正面全身（新造型）：白色长款羽绒服' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.skipped, ['refs/cirra_shared_portrait-front.png'], '已经有的那张跳过，说是哪张');
  const c = cardNow();
  const look = c.looks.find(l => l.id === r.json.look.id);
  assert.equal(look.name, '冬装');
  assert.equal(look.kind, 'outfit');
  assert.equal(look.outfit, '白色长款羽绒服，毛领兜帽');
  assert.deepEqual(Object.keys(look).sort(), ['folder', 'id', 'kind', 'name', 'outfit', 'pitfalls', 'promptBlock'].sort(), '照现有造型的字段，不新增');
  const refs = c.refs.filter(x => x.look === look.id);
  assert.equal(refs.length, 2);
  for (const x of refs) {
    assert.equal(x.view, 'fullbody-front');
    assert.ok(x.file.startsWith(`refs/${look.folder}/`), x.file);
    assert.ok(fs.existsSync(path.join(srv.data, 'characters', 'Cirra', x.file)), x.file);
    assert.ok(c.analyzedRefs.includes(x.file), '自己出的不标「新」');
  }
  assert.ok(fs.existsSync(path.join(srv.data, d.result.files[0])), '草稿留着');

  const turn = await srv.api('GET', `/api/sheets/plan?character=Cirra&op=turnaround&look=${encodeURIComponent(look.id)}&model=jimeng:seedream_5.5`);
  assert.equal(turn.status, 200, turn.text);
  assert.ok(turn.json.refs[0].file.startsWith(`characters/Cirra/refs/${look.folder}/`), '三视图的图1 是新造型的正面全身');
  assert.match(turn.json.prompt, /白色长款羽绒服，毛领兜帽/, '三视图的服装用新造型的描述');
  assert.deepEqual(turn.json.target, { look: look.id, view: 'body-turnaround' });
});

test('页面：「生成新造型…」→ 写衣服 → 报价 → 出图 → 勾一张、起名存成新造型 → 出三视图', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const b = await chromium.launch();
  try {
    const pg = await b.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    pg.on('pageerror', e => errors.push(e.message));
    pg.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await pg.goto(srv.base + '/#/character/Cirra');
    await pg.click('#sec-looks [data-newoutfit]');
    await pg.waitForSelector('.sheet-dlg [data-outfit]');
    assert.ok(await pg.$eval('.sheet-dlg [data-quote]', x => x.disabled), '没写衣服不能报价');
    await pg.fill('.sheet-dlg [data-outfit]', '红色旗袍，金色刺绣');
    assert.equal(await pg.$eval('.sheet-dlg [data-quote]', x => x.disabled), false, '写了就能报价');
    // 直接点报价（不先离开输入框）：提示词要先按新写的衣服重写
    await pg.click('.sheet-dlg [data-quote]');
    await pg.waitForSelector('.sheet-dlg [data-go]', { timeout: 20000 });
    assert.match(await pg.$eval('.sheet-dlg [data-prompt]', x => x.value), /红色旗袍，金色刺绣/);
    const sent = fs.readFileSync(path.join(quick, 'args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).at(-1);
    assert.match(sent[0], /红色旗袍/, '报价用的是新提示词');
    await pg.click('.sheet-dlg [data-go]');
    await pg.waitForSelector('.sheet-dlg [data-pick]', { timeout: 20000 });
    assert.ok(await pg.$eval('.sheet-dlg [data-savelook]', x => x.disabled), '没勾、没起名不能存');
    await pg.check('.sheet-dlg [data-pick] >> nth=0');
    await pg.fill('.sheet-dlg [data-lookname]', '旗袍');
    await pg.click('.sheet-dlg [data-savelook]');
    await pg.waitForSelector('.sheet-dlg [data-newturn]');
    const look = cardNow().looks.find(l => l.name === '旗袍');
    assert.ok(look, '存成了新造型');
    assert.equal(look.outfit, '红色旗袍，金色刺绣');
    assert.equal(cardNow().refs.filter(x => x.look === look.id).length, 1, '只存勾上的那张');
    await pg.click('.sheet-dlg [data-newturn]');
    await pg.waitForFunction(() => /全身三视图.*旗袍/.test(document.querySelector('.sheet-dlg .dlg-head b')?.textContent || ''));
    assert.match(await pg.$eval('.sheet-dlg [data-prompt]', x => x.value), /红色旗袍，金色刺绣/);
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
