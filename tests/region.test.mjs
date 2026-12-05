// 局部重绘（app/region.mjs、app/patch.py 的 region / paste-mask、默认工作流 sdxl-inpaint）：
// 用户圈的范围 → 裁块 → 贴回时只改圈里的；本地 ComfyUI（假的）一键重画自动贴回；即梦（假的 CLI）不给积分上限只报价，同意了才出，挑一张贴回。
// 图是现场生成的小图；没有 Python + Pillow + NumPy 的（CI）只跑工作流映射、模型列表和即梦报价这几条。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { startServer, ROOT, FIXTURE, RECIPE, waitFor } from './helpers.mjs';
import { readWorkflow, buildGraph, detectMapping } from '../app/comfy.mjs';
import { listModelFiles, schemeStack } from '../app/schemes.mjs';
import { OPERATIONS, refOf } from '../app/operations.mjs';

const PY = process.env.RECIPE_PYTHON || 'python';
const pyOk = (() => { try { execFileSync(PY, ['-c', 'import numpy, PIL'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const NEED_PY = { skip: !pyOk && '没有 Python + Pillow + NumPy' };
const WF = path.join(ROOT, 'app', 'defaults', 'workflows');
const MODELS = path.join(ROOT, 'app', 'defaults', 'models');
const prof = id => ({ id, ...JSON.parse(fs.readFileSync(path.join(MODELS, id + '.json'), 'utf8')) });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'region-test-'));
const PNG1 = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// 现场生成小图：src = 80×60 的随机噪点，green = 一张纯绿的「重画好的图」
const py = code => execFileSync(PY, ['-c', code], { encoding: 'utf8' });
const SRC = path.join(tmp, 'src.png'), GREEN = path.join(tmp, 'green.png');
if (pyOk) py(`
import numpy as np
from PIL import Image
Image.fromarray(np.random.default_rng(3).integers(0, 255, (60, 80, 3), dtype=np.uint8)).save(r'${SRC}')
Image.new('RGB', (256, 192), (0, 255, 0)).save(r'${GREEN}')
`);
// 原图和结果比：遮罩（box 矩形，或 maskFile 的不透明处）外面变了几个像素、里面变了几个
function diff(a, b, { box, maskFile } = {}) {
  return JSON.parse(py(`
import json, numpy as np
from PIL import Image
a = np.asarray(Image.open(r'${a}').convert('RGB')).astype(int); b = np.asarray(Image.open(r'${b}').convert('RGB')).astype(int)
m = np.zeros(a.shape[:2], bool)
${maskFile ? `m = np.asarray(Image.open(r'${maskFile}').convert('RGBA').getchannel('A')) > 127` : `x0, y0, x1, y1 = ${JSON.stringify(box)}; m[y0:y1, x0:x1] = True`}
d = np.abs(a - b).sum(-1) > 0
print(json.dumps({'size': list(b.shape[:2]), 'outside': int(d[~m].sum()), 'inside': int(d[m].sum()), 'n': int(m.sum())}))
`));
}

test('默认工作流 sdxl-inpaint：只用 ComfyUI 自带节点，映射字段齐全，裁块接 LoadImage（透明处就是遮罩），强度接 denoise，LoRA 接在 DifferentialDiffusion 前面', () => {
  const w = readWorkflow(WF, 'sdxl-inpaint');
  const BUILTIN = new Set(['KSampler', 'CheckpointLoaderSimple', 'CLIPTextEncode', 'VAEDecode', 'SaveImage', 'LoadImage', 'InpaintModelConditioning', 'DifferentialDiffusion']);
  for (const n of Object.values(w.graph)) assert.ok(BUILTIN.has(n.class_type), '不用第三方节点：' + n.class_type);
  for (const k of ['prompt', 'negative', 'seed', 'steps', 'cfg', 'sampler', 'denoise', 'images', 'checkpoint', 'loraAt']) assert.ok(w.mapping[k], '映射里要有 ' + k);
  assert.equal(w.mapping.images.length, 1, '只有裁块一个读图槽');
  // 遮罩从 LoadImage 的第二个输出（透明度）来
  const cond = Object.values(w.graph).find(n => n.class_type === 'InpaintModelConditioning');
  assert.deepEqual(cond.inputs.mask, [w.mapping.images[0][0], 1]);
  assert.equal(cond.inputs.noise_mask, true, '只在遮罩里加噪');
  const auto = detectMapping(w.graph).mapping;
  for (const k of ['prompt', 'negative', 'seed', 'denoise', 'images', 'checkpoint', 'loraAt']) assert.deepEqual(auto[k], w.mapping[k], `导入时也认得出 ${k}`);
  // 两个 NoobAI 方案都挂了它；像素 LoRA 的方案接上 LoRA
  for (const id of ['noobai-xl-1.1', 'noobai-xl-1.1-pixel-lora']) assert.equal(prof(id).operations?.inpaint?.workflow, 'sdxl-inpaint');
  const st = schemeStack(prof('noobai-xl-1.1-pixel-lora'), listModelFiles(''), { slot: 'inpaint', wf: w });
  const g = buildGraph(w.graph, w.mapping, { ...st, images: ['up.png'], prompt: 'open hand', denoise: 0.7, seed: 9 });
  assert.equal(g['11'].inputs.image, 'up.png');
  assert.equal(g['3'].inputs.denoise, 0.7);
  assert.equal(g['6'].inputs.text, 'open hand');
  const lora = Object.entries(g).find(([, n]) => n.class_type === 'LoraLoader');
  assert.ok(lora, '像素 LoRA 接上了');
  const dd = Object.values(g).find(n => n.class_type === 'DifferentialDiffusion');
  assert.deepEqual(dd.inputs.model, [lora[0], 0], 'DifferentialDiffusion 吃的是挂了 LoRA 的模型');
});

test('在线模型的提示词：说清楚图2 的红色只指范围、范围外不变；只能传一张图时不提图2', () => {
  const p = OPERATIONS.inpaint.prompt({ ref: refOf({}), text: '右手画成张开的手。', marked: true });
  assert.match(p, /只改图1里图2用红色涂出来的那块：右手画成张开的手。/);
  assert.match(p, /不要画出红色/);
  assert.match(p, /全部照图1不变/);
  assert.doesNotMatch(OPERATIONS.inpaint.prompt({ ref: refOf({}), text: 'x', marked: false }), /图2/);
});

test('patch.py：矩形和画笔的遮罩都只改圈里的，圈外一个像素都不变；凑成常见比例，宽高是 8 的倍数', NEED_PY, () => {
  const run = args => JSON.parse(execFileSync(PY, [path.join(ROOT, 'app', 'patch.py'), ...args], { encoding: 'utf8' }));
  // 矩形
  const pre = path.join(tmp, 'rect');
  const r = run(['region', SRC, '30,20,50,35', pre]);
  assert.deepEqual(r.bbox, [30, 20, 50, 35]);
  assert.ok(r.box[0] <= 30 && r.box[1] <= 20 && r.box[2] >= 50 && r.box[3] >= 35, '裁的范围包住圈的范围');
  assert.ok(r.size.every(n => n % 8 === 0) && Math.max(...r.size) === 1024, JSON.stringify(r.size));
  assert.match(r.ratio, /^\d+:\d+$/);
  for (const k of ['crop', 'mask', 'comfy', 'mark']) assert.ok(fs.existsSync(`${pre}-${k}.png`), k);
  const out = path.join(tmp, 'rect-out.png');
  run(['paste-mask', SRC, GREEN, r.box.join(','), pre + '-mask.png', out]);
  const d = diff(SRC, out, { box: [30, 20, 50, 35] });
  assert.deepEqual(d.size, [60, 80]);
  assert.equal(d.outside, 0, '圈外不变');
  assert.ok(d.inside > d.n * 0.6, '圈里换了：' + JSON.stringify(d));
  // 画笔：和原图一样大的透明 PNG，涂的地方不透明
  const brush = path.join(tmp, 'brush.png');
  py(`
from PIL import Image, ImageDraw
m = Image.new('RGBA', (80, 60), (0, 0, 0, 0)); ImageDraw.Draw(m).ellipse((10, 10, 40, 45), fill=(255, 64, 64, 255)); m.save(r'${brush}')`);
  const b = run(['region', SRC, brush, path.join(tmp, 'brush')]);
  const out2 = path.join(tmp, 'brush-out.png');
  run(['paste-mask', SRC, GREEN, b.box.join(','), path.join(tmp, 'brush-mask.png'), out2]);
  const d2 = diff(SRC, out2, { maskFile: brush });
  assert.equal(d2.outside, 0, '涂的范围外不变');
  assert.ok(d2.inside > d2.n * 0.6, JSON.stringify(d2));
});

// ---- 起 server：设置里选了 NoobAI 和即梦；即梦用假的 CLI；NoobAI 的 ComfyUI 指到假的服务 ----
const cliModels = path.join(tmp, 'jimeng-models.json');
fs.writeFileSync(cliModels, JSON.stringify({ ok: true, data: { items: [
  { type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [{ name: 'i2i', flags: [{ flag: '--ratio', values: ['1:1', '4:3', '3:4', '16:9'] }, { flag: '--resolution', values: ['2K'] }, { flag: '--count', min: 1, max: 4 }], references: { max: 10 } }] },
] } }));
const settings = path.join(tmp, 'settings.json');
fs.writeFileSync(settings, JSON.stringify({ models: ['noobai-xl-1.1', 'jimeng'], comfyIdleFreeMinutes: 0, comfyIdleStopMinutes: 0 }));
const jmState = path.join(tmp, 'jimeng.jsonl');
const comfy = { prompts: [], uploads: 0 };
let comfySrv, comfyUrl, srv;
before(async () => {
  const graph = JSON.parse(fs.readFileSync(path.join(WF, 'sdxl-inpaint.json'), 'utf8'));
  const info = Object.fromEntries([...Object.values(graph).map(n => n.class_type), 'LoraLoader'].map(t => [t, { input: { required: {} } }]));
  comfySrv = http.createServer(async (req, res) => {
    const send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    let b = ''; for await (const c of req) b += c;
    if (req.url === '/system_stats') return send({ system: {}, devices: [] });
    if (req.url === '/object_info') return send(info);
    if (req.url === '/queue') return send({ queue_running: [], queue_pending: [] });
    if (req.url.startsWith('/upload/image')) { comfy.uploads++; return send({ name: 'inpaint_up.png' }); }
    if (req.method === 'POST' && req.url === '/prompt') { comfy.prompts.push(JSON.parse(b).prompt); return send({ prompt_id: 'p' + comfy.prompts.length }); }
    if (req.url.startsWith('/history/')) { const id = req.url.slice(9); return send({ [id]: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } }); }
    if (req.url.startsWith('/history')) return send({});
    if (req.url.startsWith('/view')) { res.setHeader('content-type', 'image/png'); return res.end(fs.readFileSync(pyOk ? GREEN : PNG1)); }
    send({});
  });
  await new Promise(r => comfySrv.listen(0, '127.0.0.1', r));
  comfyUrl = `http://127.0.0.1:${comfySrv.address().port}`;
  srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_JIMENG_MODELS: cliModels, RECIPE_COMFY_DETECT: '0', RECIPE_QUICK: path.join(tmp, 'quick'),
    RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'), FAKE_JIMENG_STATE: jmState, ...(pyOk ? { FAKE_JIMENG_IMAGE: GREEN } : {}), RECIPE_JIMENG_POLL_MS: '10' });
  const p = prof('noobai-xl-1.1');
  p.comfy = { ...p.comfy, url: comfyUrl, home: tmp };
  delete p.id;
  fs.writeFileSync(path.join(srv.data, 'models', 'noobai-xl-1.1.json'), JSON.stringify(p));
  // 出图 r1 换成生成的 80×60 小图（fixture 里是 1×1）
  if (pyOk) fs.copyFileSync(SRC, path.join(srv.data, 'recipes', RECIPE, 'outputs', 'v1-A', 'v1-A.png'));
});
after(async () => { await srv?.stop(); comfySrv?.close(); });
const recipe = () => JSON.parse(fs.readFileSync(path.join(srv.data, 'recipes', RECIPE, 'recipe.json'), 'utf8'));

test('能做局部重绘的模型：只列设置里选了的；本地的是挂了局部重绘工作流的档案，在线的是即梦', async () => {
  const r = await srv.api('GET', '/api/region/models');
  assert.equal(r.status, 200, r.text);
  const ids = r.json.map(m => m.id);
  assert.ok(ids.includes('noobai-xl-1.1'), ids.join());
  assert.ok(!ids.includes('noobai-xl-1.1-pixel-lora'), '设置里没选的不列');
  assert.ok(!ids.includes('qwen-image-2.1-turbo'));
  assert.ok(ids.includes('jimeng:seedream_5.5'));
  const noob = r.json.find(m => m.id === 'noobai-xl-1.1');
  assert.equal(noob.kind, 'local');
  // 出图条照 caps 画：按局部重绘的工作流算能改哪几项，一次一张、一张裁块；方案写了底模、工作流有 loraAt 就能挂 LoRA
  assert.deepEqual(noob.caps.count, [1, 1]);
  assert.equal(noob.caps.maxRefs, 1);
  assert.ok(['denoise', 'negative', 'seed'].every(k => noob.caps.params.includes(k)), noob.caps.params.join());
  assert.equal(noob.caps.loras, true);
  const pr = await srv.api('GET', '/api/region/prompt?' + new URLSearchParams({ text: '换成一朵花', model: 'jimeng:seedream_5.5' }));
  assert.equal(pr.json.refs, 2);
  assert.match(pr.json.prompt, /换成一朵花/);
  assert.equal((await srv.api('GET', '/api/region/prompt?text=')).status, 400, '没写改成什么不行');
});

test('圈的范围不对：没圈、太小、不是这张图的都报错', async () => {
  assert.equal((await srv.api('POST', '/api/region/crop', { target: { recipe: RECIPE, run: 'r1' } })).status, 400);
  assert.equal((await srv.api('POST', '/api/region/crop', { target: { recipe: RECIPE, run: 'r1' }, box: [1, 1, 2, 2] })).status, 400);
  assert.equal((await srv.api('POST', '/api/region/crop', { target: { recipe: RECIPE, run: 'nope' }, box: [0, 0, 10, 10] })).status, 404);
  assert.equal((await srv.api('POST', '/api/region/crop', { target: { character: 'Cirra', file: 'refs/not-there.png' }, box: [0, 0, 10, 10] })).status, 404);
});

test('即梦：不给积分上限只报价（不扣分、不出图），同意了才出；出好的图贴回，记成原图的后续', async () => {
  const body = { prompt: '只改图1里这块', model: 'jimeng:seedream_5.5', ratio: '1:1', resolution: '2K', count: 1, refs: [path.relative(srv.data, path.join(srv.data, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png')).split(path.sep).join('/')], name: 'inpaint' };
  let crop;
  if (pyOk) {
    const c = await srv.api('POST', '/api/region/crop', { target: { recipe: RECIPE, run: 'r1' }, box: [30, 20, 50, 35] });
    assert.equal(c.status, 200, c.text);
    crop = c.json;
    body.refs = [crop.crop, crop.mark]; body.ratio = crop.ratio;
  }
  const no = await srv.api('POST', '/api/draw', body);
  assert.equal(no.status, 400, '即梦不先报价不能出');
  assert.match(no.json.error, /先报价/);
  const q = await srv.api('POST', '/api/draw', { ...body, quote: true });
  assert.equal(q.status, 200, q.text);
  const job = id => srv.api('GET', '/api/draw/jobs/' + id).then(r => r.json);
  const jq = await waitFor(() => job(q.json.job), { until: j => j.state !== 'running', what: '报价', detail: srv.log });
  assert.equal(jq.state, 'quote', JSON.stringify(jq));
  assert.equal(jq.result.quote.credits, 6);
  const calls = () => fs.readFileSync(jmState, 'utf8').trim().split('\n').map(l => JSON.parse(l).cmd);
  assert.ok(!calls().some(c => c === 'node confirm' || c === 'node run'), '只报价，没出图：' + calls().join('、'));
  assert.equal((await srv.api('POST', '/api/draw', { resume: jq.result.resume })).status, 400, '续跑要写同意的积分上限');
  if (!pyOk) return;
  const go = await srv.api('POST', '/api/draw', { resume: jq.result.resume, maxCredits: jq.result.quote.credits });
  const jd = await waitFor(() => job(go.json.job), { until: j => j.state !== 'running', what: '出图', detail: srv.log });
  assert.equal(jd.state, 'done', JSON.stringify(jd));
  assert.ok(calls().includes('node run'));
  const before = recipe().runs.length;
  const p = await srv.api('POST', '/api/region/paste', { target: { recipe: RECIPE, run: 'r1' }, file: jd.result.files[0], cropBox: crop.cropBox, mask: crop.mask, bbox: crop.bbox, shape: crop.shape, prompt: '换成一朵花', model: 'jimeng:seedream_5.5' });
  assert.equal(p.status, 200, p.text);
  const run = p.json.run;
  assert.equal(recipe().runs.length, before + 1);
  assert.equal(run.from, 'r1');
  assert.equal(run.op, 'inpaint');
  assert.equal(run.version, 'v1-A');
  assert.match(run.file, /^outputs\/v1-A\/v1-A-局部重绘(-\d+)?\.png$/);
  assert.deepEqual(run.region, { box: [30, 20, 50, 35], shape: 'rect', prompt: '换成一朵花' });
  assert.deepEqual(run.box, crop.cropBox);
  // 记下用的在线模型（和这一版设置里的模型一样时不另写，同修手）
  assert.match(run.model || recipe().versions.find(v => v.id === 'v1-A').settings['模型'], /Seedream 5\.5/, '记下用的在线模型');
  const d = diff(SRC, path.join(srv.data, 'recipes', RECIPE, run.file), { box: [30, 20, 50, 35] });
  assert.equal(d.outside, 0, '圈外不变');
  assert.ok(d.inside > d.n * 0.6);
  // 裁块文件夹外面的遮罩不收
  assert.equal((await srv.api('POST', '/api/region/paste', { target: { recipe: RECIPE, run: 'r1' }, file: jd.result.files[0], cropBox: crop.cropBox, mask: 'characters/Cirra/character.json' })).status, 400);
});

test('本机 ComfyUI：裁块上传、强度和提示词填进工作流，出好自动贴回成原图的后续；参考图也能圈，存成同造型的新参考图', NEED_PY, async () => {
  const c = await srv.api('POST', '/api/region/crop', { target: { recipe: RECIPE, run: 'r1' }, box: [5, 5, 25, 30] });
  assert.equal(c.status, 200, c.text);
  const go = await srv.api('POST', '/api/region/comfy', { target: { recipe: RECIPE, run: 'r1' }, model: 'noobai-xl-1.1', prompt: 'a red flower', denoise: 0.75, ...c.json, cropBox: c.json.cropBox });
  assert.equal(go.status, 200, go.text);
  const job = async () => (await srv.api('GET', '/api/comfy/jobs')).json.find(j => j.id === go.json.id);
  const j = await waitFor(job, { until: x => x?.state !== 'running', what: 'ComfyUI 局部重绘', detail: srv.log });
  assert.equal(j.state, 'done', JSON.stringify(j));
  assert.equal(j.op, '局部重绘');
  const g = comfy.prompts.at(-1);
  assert.equal(g['11'].inputs.image, 'inpaint_up.png');
  assert.equal(g['3'].inputs.denoise, 0.75);
  assert.equal(g['6'].inputs.text, 'a red flower');
  assert.equal(g['13'].class_type, 'InpaintModelConditioning');
  const run = recipe().runs.find(x => x.id === j.runs[0]);
  assert.equal(run.from, 'r1');
  assert.equal(run.op, 'inpaint');
  assert.equal(run.region.prompt, 'a red flower');
  const d = diff(SRC, path.join(srv.data, 'recipes', RECIPE, run.file), { box: [5, 5, 25, 30] });
  assert.equal(d.outside, 0, '圈外不变');
  // 角色参考图
  const ref = 'refs/01-daily/cirra_daily_halfbody.png';
  fs.copyFileSync(SRC, path.join(srv.data, 'characters', 'Cirra', ref));
  const c2 = await srv.api('POST', '/api/region/crop', { target: { character: 'Cirra', file: ref }, box: [10, 10, 30, 30] });
  assert.equal(c2.status, 200, c2.text);
  const go2 = await srv.api('POST', '/api/region/comfy', { target: { character: 'Cirra', file: ref }, model: 'noobai-xl-1.1', prompt: 'glove', ...c2.json });
  assert.equal(go2.status, 200, go2.text);
  const j2 = await waitFor(async () => (await srv.api('GET', '/api/comfy/jobs')).json.find(x => x.id === go2.json.id), { until: x => x?.state !== 'running', what: '参考图局部重绘', detail: srv.log });
  assert.equal(j2.state, 'done', JSON.stringify(j2));
  const card = JSON.parse(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'));
  const nr = card.refs.find(r => r.file === j2.runs[0]);
  assert.ok(nr, '存进角色卡：' + j2.runs[0]);
  assert.match(nr.file, /^refs\/01-daily\/cirra_daily_halfbody-局部重绘/);
  assert.equal(nr.look, 'daily', '同一个造型');
  assert.equal(nr.from, ref);
  assert.equal(nr.op, 'inpaint');
  assert.equal(diff(SRC, path.join(srv.data, 'characters', 'Cirra', nr.file), { box: [10, 10, 30, 30] }).outside, 0);
});

test('本机 ComfyUI：出图条临时改的 LoRA、负向、seed 接进工作流，只管这一批，实际用的记进出图记录', NEED_PY, async () => {
  const c = await srv.api('POST', '/api/region/crop', { target: { recipe: RECIPE, run: 'r1' }, box: [8, 8, 28, 28] });
  assert.equal(c.status, 200, c.text);
  const go = await srv.api('POST', '/api/region/comfy', { target: { recipe: RECIPE, run: 'r1' }, model: 'noobai-xl-1.1', prompt: 'a hand', denoise: 0.6, negative: 'blurry', seed: 7,
    loras: { 'pixel-art-xl-1.5': 0.5 }, ...c.json });
  assert.equal(go.status, 200, go.text);
  const j = await waitFor(async () => (await srv.api('GET', '/api/comfy/jobs')).json.find(x => x.id === go.json.id), { until: x => x?.state !== 'running', what: '带 LoRA 的局部重绘', detail: srv.log });
  assert.equal(j.state, 'done', JSON.stringify(j));
  const g = comfy.prompts.at(-1);
  const lora = Object.values(g).find(n => n.class_type === 'LoraLoader');
  assert.ok(lora, '接了 LoRA');
  assert.equal(lora.inputs.strength_model, 0.5);
  assert.equal(g['3'].inputs.seed, 7);
  assert.equal(g['7'].inputs.text, 'blurry');
  const run = recipe().runs.find(x => x.id === j.runs[0]);
  assert.deepEqual(run.comfy.loras.map(l => [l.file, l.strength]), [['pixel-art-xl-1.5', 0.5]]);
  assert.equal(run.comfy.scheme, 'noobai-xl-1.1');
  const p = JSON.parse(fs.readFileSync(path.join(srv.data, 'models', 'noobai-xl-1.1.json'), 'utf8'));
  assert.ok(!(p.comfy.loras || []).length, '方案不改');
  const bad = await srv.api('POST', '/api/region/comfy', { target: { recipe: RECIPE, run: 'r1' }, model: 'noobai-xl-1.1', prompt: 'x', seed: -1, ...c.json });
  assert.equal(bad.status, 400);
});

// 出图记录里的提示词从图片里存的工作流读：正向、负向都要穿过 InpaintModelConditioning（输出 0 正向、1 负向），
// 按连的是第几个输出取，不能两边都读成正向
test('局部重绘的出图读回提示词：负向不会读成正向', async () => {
  const { parseComfy } = await import('../app/genmeta.mjs');
  const g = structuredClone(JSON.parse(fs.readFileSync(path.join(ROOT, 'app/defaults/workflows/sdxl-inpaint.json'), 'utf8')));
  g['6'].inputs.text = 'POS TEXT';
  g['7'].inputs.text = 'NEG TEXT';
  const out = parseComfy(g);
  assert.equal(out.positive, 'POS TEXT');
  assert.equal(out.negative, 'NEG TEXT');
});