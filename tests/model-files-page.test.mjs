// 模型分两层第 2 步（页面）的接口：扫本机 models、登记、算哈希、改组成、另存为新方案、导入带 LoRA 的工作流、触发词加到提示词开头。
// 本机 ComfyUI 用临时文件夹假装（只放几个小文件），不碰真的 ComfyUI 和真实数据文件夹
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT, startServer, RECIPE } from './helpers.mjs';
import { installState, fileIdFor, fileEntryFrom, hasTrigger } from '../app/schemes.mjs';

const LEGACY = path.join(ROOT, 'tests', 'fixtures', 'legacy-workflows');

function fakeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-comfyhome-'));
  const put = (rel, text) => { const p = path.join(home, 'ComfyUI', 'models', ...rel.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  put('checkpoints/NoobAI-XL-v1.1.safetensors', 'ckpt');
  put('loras/illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', 'pixel');
  put('loras/chars/cirra-v1.safetensors', 'cirra-lora');
  put('vae_approx/taesdxl_decoder.safetensors', 'skip me');
  put('loras/readme.txt', 'not a model');
  const settings = path.join(home, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ comfyHome: home }));
  return { home, settings };
}

test('小工具：扫描结果对上档案、文件名变 id、登记表单、触发词认法', () => {
  const files = [{ id: 'a', file: 'A.safetensors', folder: 'checkpoints' }, { id: 'b', file: 'b.safetensors', folder: 'loras' }];
  const scan = { found: true, files: [{ type: 'checkpoint', folder: 'checkpoints', rel: 'A.safetensors', name: 'A.safetensors', bytes: 3 }, { type: 'lora', folder: 'loras', rel: 'x/new.safetensors', name: 'new.safetensors', bytes: 5 }] };
  const { state, extra } = installState(files, scan);
  assert.deepEqual(state.a, { found: true, folder: 'checkpoints', rel: 'A.safetensors', bytes: 3 });
  assert.equal(state.b.found, false);
  assert.deepEqual(extra.map(x => x.rel), ['x/new.safetensors']);
  assert.equal(installState(files, { found: false, files: [] }).state.a.found, null, '没找到 ComfyUI：不说缺');
  assert.equal(fileIdFor('Cirra_V1.safetensors', new Set()), 'cirra-v1');
  assert.equal(fileIdFor('cirra-v1.safetensors', new Set(['cirra-v1'])), 'cirra-v1-2');
  const e = fileEntryFrom({ name: 'Cirra', type: 'lora', arch: 'sdxl', trigger: 'cirra, white hair', strength: '0.8', license: '' }, scan.files[1]);
  assert.deepEqual([e.file, e.folder, e.trigger, e.strength, e.bytes, 'license' in e], ['x/new.safetensors', 'loras', ['cirra', 'white hair'], 0.8, 5, false]);
  assert.throws(() => fileEntryFrom({ type: 'lora' }, scan.files[1]), /架构/);
  assert.throws(() => fileEntryFrom({ type: 'nope', arch: 'sdxl' }, scan.files[1]), /类型不对/);
  assert.ok(hasTrigger('pixelart, pixel, 1girl', 'pixel'));
  assert.ok(hasTrigger('(Cirra:1.2), white hair', 'cirra'));
  assert.ok(!hasTrigger('pixelart, 1girl', 'pixel'), 'pixelart 不算写了 pixel');
});

test('页面接口：扫本机 models、登记没登记的、算哈希；只写数据文件夹的 model-files/', async () => {
  const { home, settings } = fakeHome();
  const s = await startServer({ RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0' });
  try {
    const sc = (await s.api('GET', '/api/model-files/scan')).json;
    assert.equal(sc.found, true);
    assert.equal(sc.state['noobai-xl-1.1'].found, true);
    assert.equal(sc.state['pixel-art-xl-1.5'].found, true);
    assert.equal(sc.state['qwen3vl-8b-int8'].found, false);
    assert.deepEqual(sc.extra.map(x => `${x.folder}/${x.rel}`), ['loras/chars/cirra-v1.safetensors'], 'vae_approx、txt 不列');
    // 登记
    const bad = await s.api('POST', '/api/model-files', { folder: 'loras', rel: 'chars/cirra-v1.safetensors', type: 'lora' });
    assert.match(bad.json.error, /架构/);
    const reg = await s.api('POST', '/api/model-files', { folder: 'loras', rel: 'chars/cirra-v1.safetensors', type: 'lora', name: 'Cirra 角色 LoRA v1', short: 'Cirra', arch: 'sdxl', trigger: 'cirra', strength: 0.8 });
    assert.equal(reg.status, 200, reg.text);
    assert.equal(reg.json.id, 'cirra-v1');
    const saved = JSON.parse(fs.readFileSync(path.join(s.data, 'model-files', 'cirra-v1.json'), 'utf8'));
    assert.deepEqual([saved.file, saved.folder, saved.trigger, saved.strength, saved.bytes], ['chars/cirra-v1.safetensors', 'loras', ['cirra'], 0.8, 10]);
    assert.match((await s.api('POST', '/api/model-files', { folder: 'loras', rel: 'chars/cirra-v1.safetensors', type: 'lora', arch: 'sdxl' })).json.error, /登记过了/);
    assert.match((await s.api('POST', '/api/model-files', { folder: 'loras', rel: '../../x.safetensors', type: 'lora', arch: 'sdxl' })).json.error, /未找到/, '只能登记扫到的文件');
    const sc2 = (await s.api('GET', '/api/model-files/scan')).json;
    assert.deepEqual(sc2.extra, []);
    assert.equal(sc2.state['cirra-v1'].found, true);
    assert.ok((await s.api('GET', '/api/library')).json.modelFiles.some(f => f.id === 'cirra-v1'));
    // 哈希
    const h = await s.api('POST', '/api/model-files/hash', { folder: 'loras', rel: 'chars/cirra-v1.safetensors' });
    assert.equal(h.json.sha256, crypto.createHash('sha256').update('cirra-lora').digest('hex'));
    // 刷新：新放进去的文件
    fs.writeFileSync(path.join(home, 'ComfyUI', 'models', 'loras', 'later.safetensors'), 'x');
    assert.equal((await s.api('GET', '/api/model-files/scan')).json.extra.length, 0, '没点 ↻ 用记着的');
    assert.equal((await s.api('GET', '/api/model-files/scan?fresh=1')).json.extra.length, 1, '点了 ↻ 重扫');
  } finally { await s.stop(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('方案的组成：改强度、加减 LoRA、架构不搭拒绝；另存为新方案写 basedOn；都存进数据文件夹，默认档案不动', async () => {
  const s = await startServer({ RECIPE_COMFY_DETECT: '0' });
  const def = path.join(ROOT, 'app', 'defaults', 'models', 'noobai-xl-1.1-pixel-lora.json');
  const before = fs.readFileSync(def, 'utf8');
  try {
    const put = b => s.api('PUT', '/api/models/noobai-xl-1.1-pixel-lora/composition', b);
    const r = await put({ loras: [{ file: 'pixel-art-xl-1.5', strength: 0.5 }] });
    assert.equal(r.status, 200, r.text);
    let lib = (await s.api('GET', '/api/library')).json;
    assert.equal(lib.models.find(m => m.id === 'noobai-xl-1.1-pixel-lora')._parts.label, 'NoobAI-XL 1.1 + 像素 LoRA 0.5');
    assert.ok(fs.existsSync(path.join(s.data, 'models', 'noobai-xl-1.1-pixel-lora.json')));
    assert.equal(fs.readFileSync(def, 'utf8'), before, '代码里的默认档案不动');
    assert.match((await put({ loras: [{ file: 'pixel-art-xl-1.5', strength: 9 }] })).json.error, /-2～2/);
    assert.match((await put({ loras: [{ file: 'nope', strength: 1 }] })).json.error, /未登记/);
    assert.match((await put({ checkpoint: 'pixel-art-xl-1.5' })).json.error, /底模要选/);
    fs.mkdirSync(path.join(s.data, 'model-files'), { recursive: true });
    fs.writeFileSync(path.join(s.data, 'model-files', 'qwen-style.json'), JSON.stringify({ name: 'Qwen 风格', type: 'lora', arch: 'qwen-image', file: 'qwen-style.safetensors' }));
    assert.match((await put({ loras: [{ file: 'qwen-style', strength: 1 }] })).json.error, /挂不到/);
    // 去掉 LoRA
    assert.equal((await put({ loras: [] })).status, 200);
    lib = (await s.api('GET', '/api/library')).json;
    assert.equal(lib.models.find(m => m.id === 'noobai-xl-1.1-pixel-lora')._parts.label, 'NoobAI-XL 1.1');
    // 另存为
    const sa = await s.api('POST', '/api/models/noobai-xl-1.1/save-as', { name: 'NoobAI + Cirra', id: 'noobai-cirra' });
    assert.equal(sa.status, 200, sa.text);
    assert.equal(sa.json.id, 'noobai-cirra');
    const saved = JSON.parse(fs.readFileSync(path.join(s.data, 'models', 'noobai-cirra.json'), 'utf8'));
    assert.deepEqual([saved.basedOn, saved.comfy.workflow, saved.comfy.checkpoint, saved.img2img.workflow], ['noobai-xl-1.1', 'sdxl-t2i', 'noobai-xl-1.1', 'sdxl-i2i']);
    lib = (await s.api('GET', '/api/library')).json;
    const kid = lib.models.find(m => m.id === 'noobai-cirra');
    assert.equal(kid.promptStyle, lib.models.find(m => m.id === 'noobai-xl-1.1').promptStyle, '没写的栏沿用');
    assert.match((await s.api('POST', '/api/models/noobai-xl-1.1/save-as', { name: 'NoobAI + Cirra' })).json.error, /已经有/);
    const auto = await s.api('POST', '/api/models/noobai-xl-1.1/save-as', { name: '中文名' });
    assert.equal(auto.json.id, 'noobai-xl-1.1-2', '中文名字用原 id 加编号');
    // 图生图也能在页面上换工作流
    const wf = await s.api('POST', '/api/models/noobai-cirra/workflow', { slot: 'img2img', workflow: 'sdxl-i2i' });
    assert.equal(wf.status, 200, wf.text);
  } finally { await s.stop(); }
});

test('导入带 LoRA 的工作流：默认交给方案管（图里拿掉、写进组成）；选留在工作流里就不动', async () => {
  const s = await startServer({ RECIPE_COMFY_DETECT: '0' });
  try {
    const text = fs.readFileSync(path.join(LEGACY, 'noobai-xl-1.1-pixel-lora.json'), 'utf8');
    await s.api('PUT', '/api/models/noobai-xl-1.1/composition', { loras: [] });
    const d = await s.api('POST', '/api/workflows/import', { text, filename: 'my-pixel.json', model: 'noobai-xl-1.1', slot: 'generate' });
    assert.equal(d.status, 200, d.text);
    assert.deepEqual(d.json.handed, [{ file: 'pixel-art-xl-1.5', strength: 0.75 }]);
    const g = JSON.parse(fs.readFileSync(path.join(s.data, 'workflows', 'my-pixel.json'), 'utf8'));
    assert.ok(!Object.values(g).some(n => /^LoraLoader/.test(n.class_type)), '存下的工作流里没有 LoRA 了');
    const prof = JSON.parse(fs.readFileSync(path.join(s.data, 'models', 'noobai-xl-1.1.json'), 'utf8'));
    assert.equal(prof.comfy.workflow, 'my-pixel');
    assert.deepEqual(prof.comfy.loras, [{ file: 'pixel-art-xl-1.5', strength: 0.75 }]);
    // 留在工作流里
    const k = await s.api('POST', '/api/workflows/import', { text, filename: 'keep.json', model: 'qwen-image-2.1-turbo', slot: 'fix-face', loras: 'workflow' });
    assert.equal(k.status, 200, k.text);
    assert.deepEqual(k.json.handed, []);
    assert.equal(k.json.loras.length, 1);
    assert.ok(Object.values(JSON.parse(fs.readFileSync(path.join(s.data, 'workflows', 'keep.json'), 'utf8'))).some(n => n.class_type === 'LoraLoader'));
    // 没登记的 LoRA：顺手登记，架构照方案的底模
    const other = JSON.parse(text);
    other['10'].inputs.lora_name = 'brand-new.safetensors';
    const n = await s.api('POST', '/api/workflows/import', { text: JSON.stringify(other), filename: 'new-lora.json', model: 'noobai-xl-1.1', slot: 'generate' });
    assert.equal(n.status, 200, n.text);
    const reg = JSON.parse(fs.readFileSync(path.join(s.data, 'model-files', 'brand-new.json'), 'utf8'));
    assert.deepEqual([reg.type, reg.arch, reg.file], ['lora', 'sdxl', 'brand-new.safetensors']);
  } finally { await s.stop(); }
});

test('触发词一键加到提示词开头：主提示词或给别的模型那份', async () => {
  const s = await startServer({ RECIPE_COMFY_DETECT: '0' });
  try {
    const p = path.join(s.data, 'recipes', RECIPE, 'recipe.json');
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    const v = r.versions.at(-1);
    v.renders = [{ model: 'NoobAI-XL 1.1 + 像素 LoRA（ComfyUI）', prompt: '1girl, white hair' }];
    fs.writeFileSync(p, JSON.stringify(r));
    const a = await s.api('POST', `/api/recipes/${RECIPE}/prompt-prefix`, { version: v.id, model: 'NoobAI-XL 1.1 + 像素 LoRA（ComfyUI）', text: 'pixelart, pixel' });
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.prompt, 'pixelart, pixel, 1girl, white hair');
    const main = await s.api('POST', `/api/recipes/${RECIPE}/prompt-prefix`, { version: v.id, text: 'cirra,' });
    assert.ok(main.json.prompt.startsWith('cirra, '));
    assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).versions.at(-1).prompt, main.json.prompt);
    assert.match((await s.api('POST', `/api/recipes/${RECIPE}/prompt-prefix`, { version: v.id, model: '不存在', text: 'x' })).json.error, /没有给/);
  } finally { await s.stop(); }
});

test('页面脚本：模型页分「本地模型」「在线模型」、有「添加本地模型」「模型文件」，方案页有「组成」，配方页提醒缺触发词', () => {
  const js = fs.readFileSync(path.join(ROOT, 'app', 'public', 'models.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'app', 'public', 'model-files.js'), 'utf8');
  for (const t of ["'本地模型'", "'在线模型'", "'添加本地模型'", '高级：工作流', '模型文件', 'id="model-files"', 'id="model-comp"', '另存为新方案', '算哈希', '登记…', 'LoRA 交给方案管']) assert.ok(js.includes(t), t);
  assert.ok(fs.readFileSync(path.join(ROOT, 'app', 'public', 'recipe-draw.js'), 'utf8').includes('data-addtrigger'));
});
