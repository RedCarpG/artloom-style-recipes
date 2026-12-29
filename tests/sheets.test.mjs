// 角色页「设定图」的「生成…」：按模板挑参考图、填提示词（app/sheets.mjs），出图任务、存进角色（server.mjs）
// 真出图花积分、要显卡，这里用一个假的出图脚本（RECIPE_DRAW）代替 tools/draw.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, FIXTURE, waitFor } from './helpers.mjs';
import { sheetPlan, toRefSyntax, nearRatio } from '../app/sheets.mjs';
import { parseJimengModels, parseCliOutput, jimengModels, FALLBACK } from '../app/jimeng-models.mjs';

// 一个角色：日常装有正面、背面、侧面全身和三视图，共用的正脸；素体里一张训练服版、一张人台版
const card = {
  _dir: 'characters/Cirra', name: 'Cirra',
  looks: [{ id: 'daily', name: '日常装', kind: 'outfit', promptBlock: '黑色立领短上衣，黑色工装裤。' }, { id: 'base', name: '素体', kind: 'base' }],
  refs: [
    { file: 'refs/face.png', _view: 'portrait-front' },
    { file: 'refs/d/side.png', look: 'daily', _view: 'fullbody-side' },
    { file: 'refs/d/back.png', look: 'daily', _view: 'fullbody-back' },
    { file: 'refs/d/front.png', look: 'daily', _view: 'fullbody-front' },
    { file: 'refs/d/turn.png', look: 'daily', _view: 'body-turnaround' },
    { file: 'refs/b/mannequin.png', look: 'base', _view: 'body-turnaround', note: '人台版素体' },
    { file: 'refs/b/suit.png', look: 'base', _view: 'body-turnaround', note: '训练服' },
  ],
};
const files = p => p.refs.map(r => r.file.split('/').pop());

test('三视图：图1 正面、图2 背面、图3 侧面、图4 正脸，服装用造型的 promptBlock', () => {
  const p = sheetPlan(card, { op: 'turnaround', look: 'daily' });
  assert.deepEqual(files(p), ['front.png', 'back.png', 'side.png', 'face.png']);
  assert.match(p.prompt, /画图1到图3同一个角色/);
  assert.match(p.prompt, /脸照图4/);
  assert.match(p.prompt, /黑色立领短上衣，黑色工装裤/);
  assert.deepEqual(p.target, { look: 'daily', view: 'body-turnaround' });
  assert.deepEqual(p.missing, []);
});

test('三视图：缺正面全身时说出来，图的编号跟着少', () => {
  const c = { ...card, refs: card.refs.filter(r => !/front|back/.test(r.file)) };
  const p = sheetPlan(c, { op: 'turnaround', look: 'daily' });
  assert.deepEqual(files(p), ['side.png', 'face.png']);
  assert.ok(p.missing.some(m => /正面全身/.test(m)));
  assert.match(p.prompt, /脸照图2/);
});

test('头部三视图：图1 正脸、图2 造型三视图、图3 侧脸，16:9，存进这个造型；造型写了发型就带上，左右特征按角色卡', () => {
  const c = { ...card,
    traits: [{ part: '标志', text: '泪痣在左眼下方（正面看在画面右侧）' }, { part: '头发', text: '长直发，中分' }, { part: '手', text: '左手戴戒指' }],
    looks: [{ ...card.looks[0], promptBlock: '白色大衣。发型：长发在右耳下扎成低马尾，黑色发圈，从右肩搭到胸前。' }, card.looks[1]],
    refs: [...card.refs, { file: 'refs/d/side-face.png', look: 'daily', _view: 'portrait-side' }, { file: 'refs/d/head.png', look: 'daily', _view: 'head-turnaround' }] };
  const p = sheetPlan(c, { op: 'head-turnaround', look: 'daily' });
  assert.deepEqual(files(p), ['face.png', 'turn.png', 'side-face.png'], '已有的头部三视图不当参考图');
  assert.equal(p.ratio, '16:9');
  assert.deepEqual(p.target, { look: 'daily', view: 'head-turnaround' });
  assert.deepEqual(p.missing, []);
  assert.match(p.prompt, /^画图1同一个角色的头部设定图，脸照图1，发型、发色、头上的配饰照图2（发型：长发在右耳下扎成低马尾，黑色发圈，从右肩搭到胸前）/);
  assert.match(p.prompt, /正面、四分之三侧面（脸朝画面左）、正侧面（脸朝画面左）、背面/);
  assert.match(p.prompt, /四个头一样大/);
  assert.match(p.prompt, /同一个平静的表情/);
  assert.match(p.prompt, /侧面轮廓照图3/);
  assert.match(p.prompt, /泪痣在左眼下方（正面看在画面右侧）/);
  assert.doesNotMatch(p.prompt, /中分|戒指/, '没写左右的、手上的特征不放进来');
  assert.match(p.note, /^头部三视图（日常装）/);
});

test('头部三视图：缺正脸、缺全身三视图时说出来；没三视图先用背面全身', () => {
  const c = { ...card, refs: card.refs.filter(r => !/face|turn/.test(r.file)) };
  const p = sheetPlan(c, { op: 'head-turnaround', look: 'daily' });
  assert.deepEqual(files(p), ['back.png']);
  assert.ok(p.missing.some(m => /正脸/.test(m)));
  assert.ok(p.missing.some(m => /全身三视图.*背面全身代替/.test(m)));
  assert.match(p.prompt, /发型、发色、头上的配饰照图1/);
  assert.doesNotMatch(p.prompt, /只在一边/, '角色卡没写左右特征就不写这句');
});

test('素体：图1 造型三视图、图2 正脸，存进素体造型；人台版用训练服版素体，不用已有的人台版', () => {
  const p = sheetPlan(card, { op: 'base-body', look: 'daily', dims: () => [2496, 1664] });
  assert.deepEqual(files(p), ['turn.png', 'face.png']);
  assert.equal(p.ratio, '3:2', '比例照三视图的尺寸');
  assert.deepEqual(p.target, { look: 'base', view: 'body-turnaround' });
  assert.doesNotMatch(p.prompt, /人台|关节/, '训练服版不写人台（会画成人偶）');
  const m = sheetPlan(card, { op: 'base-body', look: 'daily', variant: 'mannequin' });
  assert.deepEqual(files(m), ['suit.png', 'turn.png']);
  assert.match(m.prompt, /脖子以下/);
  assert.match(m.prompt, /完全哑光/);
  assert.match(sheetPlan({ ...card, looks: card.looks.slice(0, 1) }, { op: 'base-body', look: 'daily' }).error, /素体造型/);
});

test('表情差分：图1 定稿正脸，预设表情和自己写的都行，存成共用的表情表', () => {
  const p = sheetPlan(card, { op: 'expression', expression: '闭眼', dims: () => [1024, 1024] });
  assert.deepEqual(files(p), ['face.png']);
  assert.match(p.prompt, /^只把图1里Cirra的眼睛闭上，其他（脸型、发型、角度、光线、画风）全部不变。$/);
  assert.equal(p.ratio, '1:1');
  assert.deepEqual(p.target, { look: '', view: 'expressions' });
  assert.match(sheetPlan(card, { op: 'expression', expression: '无奈地叹气' }).prompt, /表情改成：无奈地叹气/);
});

test('Live2D 立绘：图1 造型正面全身、图2 正脸，2:3 高分辨率，存进这个造型；提示词要 A 字、手和头发不挡、白底无投影', () => {
  const c = { ...card, traits: [{ part: '标志', text: '泪痣在左眼下方（正面看在画面右侧）' }, { part: '手', text: '左手戴戒指' }] };
  const p = sheetPlan(c, { op: 'live2d', look: 'daily' });
  assert.deepEqual(files(p), ['front.png', 'face.png']);
  assert.deepEqual(p.missing, []);
  assert.equal(p.ratio, '2:3');
  assert.equal(p.hiRes, true);
  assert.deepEqual(p.target, { look: 'daily', view: 'live2d-front' });
  assert.match(p.prompt, /^画图1同一个角色的 Live2D 拆图层用立绘，脸照图2。正面全身/);
  for (const re of [/A 字站姿/, /离开身体约 30 度/, /手不挡脸和身体/, /不飘到身体前面挡住手臂/, /双脚平行/, /纯白背景，没有投影/, /服装同图1：黑色立领短上衣，黑色工装裤/, /泪痣在左眼下方（正面看在画面右侧）/]) assert.match(p.prompt, re);
  assert.doesNotMatch(p.prompt, /戒指/, '手上的特征不放进来');
  assert.doesNotMatch(p.prompt, /#[0-9a-f]{6}/i, '色号不写进提示词');
  assert.match(p.note, /^Live2D 立绘（日常装）/);
});

test('Live2D 立绘：没有正面全身用三视图（服装照最左边的正面）；都没有、没正脸时说缺哪张', () => {
  const noFront = { ...card, refs: card.refs.filter(r => !/front\.png/.test(r.file)) };
  const p = sheetPlan(noFront, { op: 'live2d', look: 'daily' });
  assert.deepEqual(files(p), ['turn.png', 'face.png']);
  assert.match(p.refs[0].role, /三视图.*正面/);
  assert.match(p.prompt, /服装同图1的正面/);
  assert.deepEqual(p.missing, []);
  const none = sheetPlan({ ...card, refs: card.refs.filter(r => !/front|turn|face/.test(r.file)) }, { op: 'live2d', look: 'daily' });
  assert.deepEqual(files(none), []);
  assert.ok(none.missing.some(m => /「日常装」的正面全身或全身三视图/.test(m)), none.missing.join());
  assert.ok(none.missing.some(m => /正脸/.test(m)));
  assert.doesNotMatch(none.prompt, /图\d/, '没有参考图就不写图几');
  assert.match(sheetPlan({ ...card, looks: card.looks.slice(1) }, { op: 'live2d' }).error, /服装造型/);
});

test('英文标签的模型（NoobAI 这类）：提示词换成英文标签的画面结构，参考图、比例、存到哪不变，说一句角色的样子还要补', () => {
  const ascii = s => /^[\x20-\x7e]+$/.test(s);
  for (const [op, extra, want] of [['turnaround', {}, /multiple views.*front view.*back view.*full body/], ['head-turnaround', {}, /head and shoulders.*profile/],
    ['live2d', {}, /a-pose.*arms away from body/], ['base-body', {}, /grey shorts/], ['base-body', { variant: 'mannequin' }, /mannequin/],
    ['expression', { expression: '闭眼' }, /portrait.*closed eyes/], ['outfit', { outfit: '和服' }, /full body.*front view/]]) {
    const zh = sheetPlan(card, { op, look: 'daily', ...extra });
    const p = sheetPlan(card, { op, look: 'daily', ...extra, style: 'tags-en' });
    assert.ok(ascii(p.prompt), `${op}：${p.prompt}`);
    assert.match(p.prompt, /^masterpiece, best quality, newest, safe, solo, /);
    assert.match(p.prompt, want, op);
    assert.match(p.prompt, /white background/);
    assert.equal(p.style, 'tags-en');
    assert.equal(zh.style, 'multi-ref');
    assert.match(p.promptTodo, /角色的样子.*英文标签/);
    assert.equal(zh.promptTodo, undefined);
    assert.deepEqual([p.refs, p.ratio, p.target, p.missing], [zh.refs, zh.ratio, zh.target, zh.missing], `${op}：只换提示词`);
  }
  assert.match(sheetPlan(card, { op: 'outfit', outfit: '和服', style: 'tags-en' }).promptTodo, /服装尚未写成英文标签/);
  const custom = sheetPlan(card, { op: 'expression', expression: '无奈地叹气', style: 'tags-en' });
  assert.ok(/^[\x20-\x7e]+$/.test(custom.prompt), '自己写的表情不塞中文进标签');
  assert.match(custom.promptTodo, /表情「无奈地叹气」尚未写成英文标签/);
});

test('图几的写法跟模型走；比例取最接近的常用比例', () => {
  assert.equal(toRefSyntax('照图1，脸照图2', '<image1>'), '照<image1>，脸照<image2>');
  assert.equal(toRefSyntax('照图1', ''), '照图1');
  assert.equal(nearRatio(2816, 1584), '16:9');
  assert.equal(nearRatio(1920, 1080), '16:9');
  assert.equal(nearRatio(1000, 1350), '3:4');
});

// 即梦 CLI 的模型列表（dreamina-canvas model ls --type image --format json，CLI 1.5.0 的样子，只留两个）
const mode = (ratios, res, cnt, refs) => ({ name: 'i2i', flags: [{ flag: '--ratio', values: ratios }, { flag: '--resolution', values: res, defaultValue: res[0] }, { flag: '--count', ...cnt }], references: { min: 1, max: refs } });
const CLI_MODELS = { ok: true, data: { items: [
  { type: 'image', model: 'jm_image_model_yc_mj82', displayName: '图片美学模型 V8.2', modes: [mode(['1:1', '16:9', '4:5'], ['1K', '2K'], { min: 4, max: 4 }, 20)] },
  { type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [{ name: 't2i', flags: [] }, mode(['1:1', '16:9', '3:4', '3:2'], ['1.5K', '2K', '3K'], { min: 1, max: 8 }, 10)] },
  { type: 'video', model: 'seedance', displayName: '视频', modes: [] },
] } };

test('即梦模型：按 CLI 列表整理，用带参考图那一档的规格，Seedream 5.5 排第一，视频不要', () => {
  const l = parseJimengModels(CLI_MODELS);
  assert.deepEqual(l.map(x => x.jimengModel), ['seedream_5.5', 'jm_image_model_yc_mj82']);
  assert.deepEqual(l[0].resolutions, ['1.5K', '2K', '3K']);
  assert.equal(l[0].defaultResolution, '2K');
  assert.equal(l[0].maxRefs, 10);
  assert.deepEqual([l[1].countMin, l[1].countMax, l[1].defaultResolution], [4, 4, '2K']);
});

test('即梦模型：CLI 输出前后夹着提示文字也认得出；存着一份时直接用，不等 CLI（问一次要 5 秒）', () => {
  const json = JSON.stringify(CLI_MODELS);
  assert.equal(parseCliOutput(`有新版本可以升级\n${json}\n`).data.items.length, 3);
  assert.equal(parseCliOutput('{"ok":false}\n出错了'), null);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jm-cache-'));
  try {
    fs.mkdirSync(path.join(root, 'tmp', 'quick'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tmp', 'quick', 'jimeng-models.json'), JSON.stringify({ at: Date.now(), list: parseJimengModels(CLI_MODELS) }));
    const r = jimengModels(root);
    assert.equal(r.pending, false, '存着一份就直接用，不等 CLI');
    assert.deepEqual(r.list.map(x => x.jimengModel), ['seedream_5.5', 'jm_image_model_yc_mj82']);
    assert.notDeepEqual(r.list, FALLBACK);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---- 接口：方案、出图任务、存进角色 ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-test-'));
const cliModels = path.join(tmp, 'jimeng-models.json');
fs.writeFileSync(cliModels, JSON.stringify(CLI_MODELS));
// 本机设置用临时的：只选即梦（不读这台电脑自己的 app/settings.local.json）
const settings = path.join(tmp, 'settings.json');
fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
const quick = path.join(tmp, 'quick');
const fakeDraw = path.join(tmp, 'fake-draw.mjs');
// 假的出图命令：--quote 报 6 积分；--resume 出一张图到数据文件夹的草稿（和真的一样）；参数原样记下来给测试看
fs.writeFileSync(fakeDraw, `
import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2), q = process.env.RECIPE_QUICK;
fs.mkdirSync(q, { recursive: true });
fs.appendFileSync(path.join(q, 'args.jsonl'), JSON.stringify(a) + '\\n');
if (a.includes('--quote')) { console.log(JSON.stringify({ ok: true, message: '报价', needsApproval: true, quote: { engine: 'jimeng', credits: 6, balance: 100 }, resume: 'sub-1' })); process.exit(0); }
if (a.includes('--resume')) {
  const dir = path.join(process.env.RECIPE_DATA, 'drafts', 'ArtLoom', '2026-11-28'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'sheet_1.png');
  fs.copyFileSync(process.env.FAKE_PNG, f);
  console.log(JSON.stringify({ ok: true, files: [f], kept: [f] })); process.exit(0);
}
console.log(JSON.stringify({ ok: false, error: '假脚本不认识这些参数' })); process.exit(1);
`);
let srv;
before(async () => {
  srv = await startServer({ RECIPE_DRAW: fakeDraw, RECIPE_QUICK: quick, RECIPE_JIMENG_MODELS: cliModels, RECIPE_SETTINGS: settings, FAKE_PNG: path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png') });
});
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

const waitJob = id => waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + id)).json, { until: j => j.state !== 'running', what: '出图任务', detail: srv.log });

test('接口：方案按角色卡挑图；即梦不报价不能出；报价 → 同意的积分出图 → 存进角色（记好造型、图类，不标「新」）', async () => {
  const plan = await srv.api('GET', '/api/sheets/plan?character=Cirra&op=expression&expression=闭眼&model=jimeng');
  assert.equal(plan.status, 200, plan.text);
  assert.deepEqual(plan.json.refs.map(r => r.file), ['characters/Cirra/refs/cirra_shared_portrait-front.png']);
  assert.ok(plan.json.expressions.includes('闭眼'));
  const turn = await srv.api('GET', '/api/sheets/plan?character=Cirra&op=turnaround&look=daily&model=jimeng');
  assert.ok(turn.json.missing.some(m => /正面全身/.test(m)), '夹具里日常装没有正面全身：要说出来');
  // 写法跟模型走：即梦是「图1」的中文，NoobAI（英文标签）是标签版，带上要补什么
  const jmTurn = await srv.api('GET', '/api/sheets/plan?character=Cirra&op=turnaround&look=daily&model=jimeng:seedream_5.5');
  assert.equal(jmTurn.json.style, 'multi-ref');
  assert.match(jmTurn.json.prompt, /图1/);
  const noob = await srv.api('GET', '/api/sheets/plan?character=Cirra&op=turnaround&look=daily&model=noobai-xl-1.1-pixel-lora');
  assert.equal(noob.status, 200, noob.text);
  assert.equal(noob.json.style, 'tags-en');
  assert.match(noob.json.prompt, /^masterpiece, .*multiple views/);
  assert.doesNotMatch(noob.json.prompt, /图\d|<image/);
  assert.match(noob.json.promptTodo, /英文标签/);
  const head = await srv.api('GET', '/api/sheets/plan?character=Cirra&op=head-turnaround&look=daily&model=jimeng');
  assert.equal(head.status, 200, head.text);
  assert.deepEqual(head.json.target, { look: 'daily', view: 'head-turnaround' });
  assert.ok(head.json.refs[0]?.file.endsWith('portrait-front.png'), '图1 是正脸');
  const l2 = await srv.api('GET', '/api/sheets/plan?character=Cirra&op=live2d&look=daily&model=jimeng');
  assert.equal(l2.status, 200, l2.text);
  assert.deepEqual(l2.json.target, { look: 'daily', view: 'live2d-front' });
  assert.equal(l2.json.ratio, '2:3');
  assert.ok(l2.json.missing.some(m => /正面全身或全身三视图/.test(m)), '夹具里日常装没有正面全身、三视图：要说出来');
  assert.deepEqual(l2.json.refs.map(r => r.file), ['characters/Cirra/refs/cirra_shared_portrait-front.png']);

  const models = await srv.api('GET', '/api/draw/models');
  assert.deepEqual((await srv.api('GET', '/api/draw/models-status')).json, { pending: false, jimengError: null });
  assert.deepEqual(models.json.map(m => m.id), ['jimeng:seedream_5.5', 'jimeng:jm_image_model_yc_mj82'], '即梦按 CLI 一个个列；没选的本机模型不列');
  assert.ok(models.json.every(m => m.kind === 'online'), '即梦的都标成在线模型（对话框按本地 / 在线分组）');
  const req = { prompt: plan.json.prompt, model: 'jimeng:seedream_5.5', ratio: '1:1', refs: plan.json.refs.map(r => r.file), name: 'Cirra-expression' };
  const noQuote = await srv.api('POST', '/api/draw', req);
  assert.equal(noQuote.status, 400, '即梦没报价就出图要拒绝');

  const q = await waitJob((await srv.api('POST', '/api/draw', { ...req, quote: true })).json.job);
  assert.equal(q.state, 'quote');
  assert.equal(q.result.quote.credits, 6);
  const args = fs.readFileSync(path.join(quick, 'args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.ok(args[0].includes('--quote') && args[0].includes('--json'));
  const after = (a, f) => a[a.indexOf(f) + 1];
  assert.equal(after(args[0], '--model'), 'jimeng');
  assert.equal(after(args[0], '--jimeng-model'), 'seedream_5.5', '具体模型传给出图命令');
  assert.equal(after(args[0], '--resolution'), '2K');
  assert.ok(args[0].some(x => x.endsWith('cirra_shared_portrait-front.png')), '参考图换成磁盘上的路径传给出图命令');

  const d = await waitJob((await srv.api('POST', '/api/draw', { resume: q.result.resume, maxCredits: q.result.quote.credits })).json.job);
  assert.equal(d.state, 'done', JSON.stringify(d));
  assert.deepEqual(d.result.files, ['drafts/ArtLoom/2026-11-28/sheet_1.png']);
  assert.deepEqual(fs.readFileSync(path.join(quick, 'args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))[1].slice(0, 4), ['--resume', 'sub-1', '--max-credits', '6']);
  assert.equal((await fetch(srv.base + '/data/drafts/ArtLoom/2026-11-28/sheet_1.png')).status, 200, '出好的图能在页面上看');
  assert.equal((await fetch(srv.base + '/quick/2026-11-28/sheet_1.png')).status, 404, '不再从 tmp/quick 给图');

  // 和夹具里的正脸内容一样会被去重，改几个字节再存
  fs.appendFileSync(path.join(srv.data, 'drafts', 'ArtLoom', '2026-11-28', 'sheet_1.png'), Buffer.from('x'));
  const saved = await srv.api('POST', '/api/characters/Cirra/refs/from-drafts', { file: 'drafts/ArtLoom/2026-11-28/sheet_1.png', look: '', view: 'expressions', note: '表情差分：闭眼' });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.view, 'expressions');
  const c = JSON.parse(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'));
  const ref = c.refs.find(r => r.file === saved.json.file);
  assert.equal(ref.note, '表情差分：闭眼');
  assert.ok(c.analyzedRefs.includes(ref.file), '自己出的设定图不标「新」');
});

test('接口：存进角色只认草稿里的图片，跑出去的路径、不存在的造型都拒绝', async () => {
  for (const file of ['../fake-draw.mjs', '../../x.png', 'drafts/../favorites.json', 'drafts/ArtLoom/2026-11-28/nope.png', 'recipes/x.png']) {
    const r = await srv.api('POST', '/api/characters/Cirra/refs/from-drafts', { file, look: '', view: '' });
    assert.equal(r.status, 400, file);
  }
  const r = await srv.api('POST', '/api/characters/Cirra/refs/from-drafts', { file: 'drafts/ArtLoom/2026-11-28/sheet_1.png', look: 'no-such-look', view: '' });
  assert.equal(r.status, 400);
});

test('接口：比例、张数、参考图张数按所选的即梦模型检查', async () => {
  const base = { prompt: '只把图1里Cirra的眼睛闭上', refs: ['characters/Cirra/refs/cirra_shared_portrait-front.png'], quote: true };
  const badRatio = await srv.api('POST', '/api/draw', { ...base, model: 'jimeng:seedream_5.5', ratio: '21:9' });
  assert.equal(badRatio.status, 400);
  assert.match(badRatio.json.error, /没有 21:9/);
  const bad = await srv.api('POST', '/api/draw', { ...base, model: 'jimeng:no-such', ratio: '1:1' });
  assert.equal(bad.status, 400);
  // 美学 V8.2 一次固定 4 张：写 1 也按 4 张报价；分辨率不在它的范围里就用它的默认
  const j = await waitJob((await srv.api('POST', '/api/draw', { ...base, model: 'jimeng:jm_image_model_yc_mj82', ratio: '4:5', count: 1, resolution: '3K' })).json.job);
  assert.equal(j.state, 'quote');
  const a = fs.readFileSync(path.join(quick, 'args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).pop();
  const after = f => a[a.indexOf(f) + 1];
  assert.deepEqual([after('--jimeng-model'), after('--count'), after('--resolution'), after('--ratio')], ['jm_image_model_yc_mj82', '4', '2K', '4:5']);
});

test('接口：本地模型（出图条）的张数、LoRA 强度、改参数传给出图命令；即梦不能挂 LoRA', async () => {
  // 这一条临时多选一个能挂 LoRA 的本地方案（设置每次现读）
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng', 'noobai-xl-1.1-pixel-lora'] }));
  try {
    const ms = (await srv.api('GET', '/api/draw/models')).json;
    const m = ms.find(x => x.id === 'noobai-xl-1.1-pixel-lora');
    assert.ok(m, ms.map(x => x.id).join());
    assert.equal(m.caps.loras, true);
    assert.deepEqual(m.caps.count, [1, 4]);
    const base = { prompt: 'pixel art, chibi', model: m.id, ratio: '3:4', quote: true };
    const j = await waitJob((await srv.api('POST', '/api/draw', { ...base, count: 9, loras: { 'pixel-art-xl-1.5': 0.4 }, params: { negative: 'blurry', seed: 7, refWeight: 0.6, steps: 99 } })).json.job);
    assert.equal(j.state, 'quote');
    const a = fs.readFileSync(path.join(quick, 'args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).pop();
    const after = f => a[a.indexOf(f) + 1];
    assert.deepEqual([after('--count'), after('--lora'), after('--negative'), after('--seed'), after('--ref-weight')], ['4', 'pixel-art-xl-1.5=0.4', 'blurry', '7', '0.6'], a.join(' '));
    assert.ok(!a.includes('--steps'), '出图命令不认的参数不传');
    const bad = await srv.api('POST', '/api/draw', { ...base, loras: { 'pixel-art-xl-1.5': 5 } });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /-2～2/);
    const jm = await srv.api('POST', '/api/draw', { prompt: 'x', model: 'jimeng:seedream_5.5', ratio: '1:1', quote: true, loras: { 'pixel-art-xl-1.5': 0.4 } });
    assert.equal(jm.status, 400);
    assert.match(jm.json.error, /不能挂 LoRA/);
  } finally { fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] })); }
});
