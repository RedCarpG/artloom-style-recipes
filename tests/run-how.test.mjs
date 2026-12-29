// 设计文档第五节第 3 步：配方页出图条出的图记 run.how（模型、LoRA 和强度、改过的参数），旧记录读的时候推出来；
// 出图条的「＋ LoRA」只列装好的、和底模同一系的。ComfyUI 用假的（只收工作流、马上给一张 1×1 的图），不碰本机的 ComfyUI
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { ROOT, FIXTURE, startServer, RECIPE, waitFor } from './helpers.mjs';
import { listModelFiles, loraChoices } from '../app/schemes.mjs';
import { runHowOf, cleanHow } from '../app/model-caps.mjs';

const PX = 'noobai-xl-1.1-pixel-lora', NOOB = 'noobai-xl-1.1';
const PX_FILE = 'illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors';
const PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
const readProf = id => ({ id, ...JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', id + '.json'), 'utf8')) });
const PROFILES = [readProf(PX), readProf(NOOB), readProf('seedream-5.5')];

async function fakeComfy() {
  const graphs = [];
  const srv = http.createServer(async (req, res) => {
    const send = (o, code = 200) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    let body = ''; for await (const c of req) body += c;
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    if (req.url.startsWith('/upload/image')) return send({ name: 'up.png' });
    if (req.method === 'POST' && req.url === '/prompt') { graphs.push(JSON.parse(body).prompt); return send({ prompt_id: 'p' + graphs.length }); }
    if (req.url.startsWith('/history/')) { const id = req.url.slice(9); return send({ [id]: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } }); }
    if (req.url.startsWith('/view')) { res.setHeader('content-type', 'image/png'); return res.end(Buffer.concat([PNG, Buffer.from(String(graphs.length))])); }
    if (req.url === '/queue') return send({ queue_running: [], queue_pending: [] });
    send({ error: 'not found' }, 404);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { graphs, url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}
const loraNodes = g => Object.values(g).filter(n => /^LoraLoader/.test(n.class_type)).map(n => [n.inputs.lora_name, n.inputs.strength_model]);

test('旧记录没有 how：读的时候按 run.comfy、run.model、这一版设置推出来；有 how 的照 how', () => {
  const v = { id: 'v1', settings: { '模型': 'Seedream 5.5' } };
  assert.deepEqual(runHowOf({ version: 'v1' }, v, PROFILES), { model: 'seedream-5.5', loras: [], params: {}, derived: true }, '只认得这一版的设置');
  assert.equal(runHowOf({ model: 'NoobAI-XL 1.1 + 像素 LoRA（ComfyUI）' }, v, PROFILES).model, PX, '旧的 run.model 写的是名字');
  const comfy = runHowOf({ model: 'NoobAI-XL 1.1', comfy: { scheme: PX, loras: [{ file: 'pixel-art-xl-1.5', name: PX_FILE, strength: 0.35 }] } }, v, PROFILES);
  assert.deepEqual(comfy, { model: PX, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.35 }], params: {}, derived: true }, 'ComfyUI 出的按当时的方案和 LoRA');
  assert.equal(runHowOf({}, { settings: { '模型': '没有这个模型' } }, PROFILES).model, '', '认不出来的照旧显示，model 空着');
  assert.equal(runHowOf({}, undefined, PROFILES).model, '');
  const how = { model: NOOB, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.5 }], params: { steps: 20 } };
  assert.deepEqual(runHowOf({ how, model: 'x' }, v, PROFILES), { ...how, derived: false });
});

test('cleanHow：页面发来的 how 先整理，乱写的不记', () => {
  assert.equal(cleanHow(null), null);
  assert.equal(cleanHow({ loras: [] }), null, '没有模型不记');
  assert.deepEqual(cleanHow({ model: 'jimeng:seedream_5.5', params: { ratio: '16:9', resolution: '2K', bad: { x: 1 }, 'no-pe': 1 } }), { model: 'jimeng:seedream_5.5', params: { ratio: '16:9', resolution: '2K' } });
  assert.deepEqual(cleanHow({ model: NOOB, loras: [{ file: 'a', strength: '0.5' }, { file: 'b', strength: 0 }, { strength: 1 }, { file: 'c', strength: 'x' }] }), { model: NOOB, loras: [{ file: 'a', strength: 0.5 }] }, '0 = 没挂，不记');
});

test('「＋ LoRA」能挑的：登记过的 LoRA，和底模同一系、本机装了的，方案里已经挂着的不列，默认强度取 LoRA 自带的', () => {
  const files = [...listModelFiles(''),
    { id: 'cirra-v1', name: 'Cirra v1', short: 'Cirra', type: 'lora', arch: 'sdxl', file: 'cirra-v1.safetensors', strength: 0.8, trigger: ['cirra'] },
    { id: 'no-strength', type: 'lora', arch: 'sdxl', file: 'ns.safetensors' },
    { id: 'qwen-lora', type: 'lora', arch: 'qwen-image', file: 'q.safetensors' },
    { id: 'no-arch', type: 'lora', file: 'na.safetensors' }];
  const ids = r => r.loras.map(l => l.id).sort();
  const noob = loraChoices(readProf(NOOB), files, null);
  assert.equal(noob.arch, 'sdxl');
  assert.deepEqual(ids(noob), ['cirra-v1', 'no-strength', 'pixel-art-xl-1.5'], '同一系的；qwen 的、没写系的不列');
  assert.deepEqual(noob.loras.find(l => l.id === 'pixel-art-xl-1.5'), { id: 'pixel-art-xl-1.5', name: '像素 LoRA', file: PX_FILE, strength: 0.75, trigger: ['pixelart', 'pixel'], installed: null }, '没看本机：installed 是 null');
  assert.equal(noob.loras.find(l => l.id === 'no-strength').strength, 1, '没写强度 = 1');
  assert.deepEqual(ids(loraChoices(readProf(PX), files, null)), ['cirra-v1', 'no-strength'], '方案里已经挂着的不列');
  const state = { 'cirra-v1': { found: true }, 'pixel-art-xl-1.5': { found: false } };
  assert.deepEqual(loraChoices(readProf(NOOB), files, state).loras.map(l => [l.id, l.installed]), [['cirra-v1', true]], '看了本机：只列装了的');
});

test('配方页出图条用本地模型出图：记 run.how（模型 id、实际挂的 LoRA 和强度、改过的参数）；「＋」加的 LoRA 接进工作流；替换段记进那个分支；能改的接口照旧', async () => {
  const c = await fakeComfy();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-how-'));
  const settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ comfyHome: tmp }));
  const s = await startServer({ RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0' });
  try {
    fs.mkdirSync(path.join(s.data, 'models'), { recursive: true });
    for (const id of [PX, NOOB]) { const p = readProf(id); fs.writeFileSync(path.join(s.data, 'models', id + '.json'), JSON.stringify({ ...p, comfy: { ...p.comfy, url: c.url } })); }
    const p = path.join(s.data, 'recipes', RECIPE, 'recipe.json');
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    const v = r.versions.at(-1);
    v.uploads = [];
    v.renders = [{ model: 'NoobAI-XL 1.1 + 像素 LoRA', prompt: 'pixelart, 1girl', settings: { '模型': 'NoobAI-XL 1.1 + 像素 LoRA', '尺寸': '880×1184', '步数': '28' } }];
    fs.writeFileSync(p, JSON.stringify(r));
    const run = async b => {
      const j = await s.api('POST', `/api/recipes/${RECIPE}/comfy`, { version: v.id, count: 1, ...b });
      assert.equal(j.status, 200, j.text);
      const x = await waitFor(async () => (await s.api('GET', '/api/comfy/jobs')).json.find(y => y.id === j.json.id), { until: y => y && y.state !== 'running', what: '出图', detail: s.log });
      assert.equal(x.state, 'done', JSON.stringify(x));
      const runs = JSON.parse(fs.readFileSync(p, 'utf8')).runs;
      return runs.find(y => y.id === x.runs[0]);
    };
    // 1) 档案 id 选模型，用给它写的那份（按名字找回 renders 里那份），改步数、固定 seed、LoRA 改强度
    let x = await run({ model: PX, loras: { 'pixel-art-xl-1.5': 0.4 }, steps: 20, seed: 7 });
    assert.deepEqual(x.how, { model: PX, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.4 }], params: { steps: 20, seed: 7 } });
    assert.equal(x.model, 'NoobAI-XL 1.1 + 像素 LoRA', '不是这一版设置里的模型：照旧记模型名');
    assert.equal(c.graphs.at(-1)[Object.keys(c.graphs.at(-1)).find(k => c.graphs.at(-1)[k].class_type === 'CLIPTextEncode')].inputs.text.includes('pixelart'), true);
    // 2) 换成不带 LoRA 的底模方案，用那份英文提示词（render），「＋」加一个 LoRA
    x = await run({ model: NOOB, render: 'NoobAI-XL 1.1 + 像素 LoRA', loras: { 'pixel-art-xl-1.5': 0.75 } });
    assert.deepEqual(loraNodes(c.graphs.at(-1)), [[PX_FILE, 0.75]], '方案里没有的 LoRA 这一批加上');
    assert.deepEqual(x.how, { model: NOOB, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.75 }] }, '没改参数就不写 params');
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.data, 'models', NOOB + '.json'), 'utf8')).comfy.loras, undefined, '方案不改');
    // 3) 替换段：页面拼好的完整提示词，图记进那个分支的文件夹，不算改过提示词
    x = await run({ model: PX, render: 'NoobAI-XL 1.1 + 像素 LoRA', variant: '动作B', variantPrompt: 'pixelart, 1girl, jumping' });
    assert.equal(x.variant, '动作B');
    assert.match(x.file, /^outputs\/[^/]+\/动作B\//);
    assert.equal(x.comfy.edited, undefined, '替换段的提示词就是这一份的原样');
    assert.equal(x.gen.positive, 'pixelart, 1girl, jumping');
    // 4) 没写 render：按名字找给这个模型的那份（以前的页面这样调）
    x = await run({ model: 'NoobAI-XL 1.1 + 像素 LoRA' });
    assert.equal(x.how.model, PX);
    // 5) 主提示词写的是即梦的：给没写过提示词的模型出图要报错
    const bad = await s.api('POST', `/api/recipes/${RECIPE}/comfy`, { version: v.id, model: NOOB });
    assert.match(bad.json.error, /此版本尚无「NoobAI-XL 1\.1/);
    // 「改参数」预填的：按 render 取那一份
    const d = await s.api('GET', `/api/recipes/${RECIPE}/comfy-params?version=${encodeURIComponent(v.id)}&model=${NOOB}&render=${encodeURIComponent('NoobAI-XL 1.1 + 像素 LoRA')}`);
    assert.equal(d.status, 200, d.text);
    assert.equal(d.json.prompt, 'pixelart, 1girl');
    assert.equal(d.json.steps, 28);
    // 「＋ LoRA」的接口：没找到本机 ComfyUI → 登记过的同一系都列，checked: false
    const l = await s.api('GET', `/api/draw/loras?model=${NOOB}`);
    assert.equal(l.status, 200, l.text);
    assert.equal(l.json.checked, false);
    assert.deepEqual(l.json.loras.map(y => y.id), ['pixel-art-xl-1.5']);
    assert.deepEqual((await s.api('GET', `/api/draw/loras?model=${PX}`)).json.loras, [], '方案里已经挂着');
    assert.deepEqual((await s.api('GET', '/api/draw/loras?model=seedream-5.5')).json.loras, [], '在线模型不能挂');
    assert.equal((await s.api('GET', '/api/draw/loras?model=nope')).status, 400);
  } finally { await s.stop(); c.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('模型叫法：短名、长名各一种，名字、id、即梦的旧写法都一样；没建档案的即梦模型整理成人看的名字', () => {
  const c = {}; vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'model-ref.js'), 'utf8') + '\nthis.f = modelLabel;', c);
  const P = [{ id: 'seedream-5.5', name: 'Seedream 5.5', tool: '即梦', aliases: ['即梦 5.5'] }, { id: 'qwen', name: 'Qwen-Image-2.1 Turbo（ComfyUI）', tool: 'ComfyUI' }];
  for (const ref of ['seedream-5.5', '即梦 5.5', 'jimeng:seedream_5.5', { jimengModel: 'seedream_5.5' }, { id: 'jimeng:seedream_5.5', name: '即梦 · Seedream 5.5（花积分）', profile: 'seedream-5.5' }]) {
    assert.equal(c.f(ref, 'short', P), 'Seedream 5.5'); assert.equal(c.f(ref, 'long', P), '即梦 · Seedream 5.5');
  }
  assert.equal(c.f('qwen', 'long', P), 'Qwen-Image-2.1 Turbo');
  assert.equal(c.f('jimeng:seedream_9.0_flash', 'long', P), '即梦 · Seedream 9.0 flash');
  assert.equal(c.f('某个没档案的模型', 'long', P), '某个没档案的模型');
  assert.equal(c.f({ id: 'jimeng:seedream_3.1', name: '即梦 · 3.1（花积分）', engine: 'jimeng' }, 'short', P), '即梦 3.1');
  assert.equal(c.f('', 'long', P), '');
});
