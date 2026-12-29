// 模型能力收成一份（app/model-caps.mjs）和「名字 / 旧写法 → 档案 id」（app/public/model-ref.js，页面和后台共用）。
// 用自带的真实结构的档案锁住：即梦（CLI 报的规格盖过档案）、NoobAI + LoRA（带 IP-Adapter 参考图工作流）、Qwen-Image（多图参考、没有步数）、
// Midjourney 这类只能复制提示词的（档案写在测试里）。最后起一个 server 看 /api/draw/models 每个模型带上 profile 和 caps。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, PAGE_SCRIPTS, startServer } from './helpers.mjs';
import { DEFAULTS } from '../app/datadir.mjs';
import { listTools } from '../app/tools.mjs';
import { findWorkflow } from '../app/comfy.mjs';
import { parseJimengModels } from '../app/jimeng-models.mjs';
import { profileCaps, jimengCaps, jimengProfileId, modelCaps, resolveModelRef, promptStyleOf } from '../app/model-caps.mjs';

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const MODELS_DIR = path.join(DEFAULTS, 'models');
const MJ = { id: 'midjourney-v7', name: 'Midjourney V7', aliases: ['MJ V7'], tool: 'Midjourney', maxRefs: 3, promptStyle: '英文自然语言短句，比例写在最后（--ar 3:4）' };
const profiles = [...fs.readdirSync(MODELS_DIR).filter(f => f.endsWith('.json')).map(f => ({ id: f.slice(0, -5), ...readJson(path.join(MODELS_DIR, f)) })), MJ];
const tools = listTools(DEFAULTS);
const workflow = id => findWorkflow([path.join(DEFAULTS, 'workflows')], id);
// 即梦 CLI 的输出（结构照真的 model ls --format json；名字也是 CLI 真报的那种：有的和档案名一样，有的是 CLI 自己的叫法）
const cliJson = { ok: true, data: { items: [
  { type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [{ name: 't2i', flags: [] }, { name: 'i2i', flags: [
    { flag: '--ratio', values: ['1:1', '3:4', '16:9'] }, { flag: '--resolution', values: ['1.5K', '2K', '3K'], defaultValue: '2K' }, { flag: '--count', min: 1, max: 8 }], references: { max: 10 } }] },
  { type: 'image', model: 'high_aes_general_v50_flash', displayName: 'Seedream 5.0 Flash', modes: [{ name: 'i2i', flags: [
    { flag: '--resolution', values: ['1.5K', '2K', '4K'] }, { flag: '--count', min: 1, max: 4 }], references: { max: 10 } }] },
  { type: 'image', model: 'jimeng_smart_image_v1', displayName: '即梦 ImageMax 1.0', modes: [{ name: 'i2i', flags: [
    { flag: '--resolution', values: ['1K', '2K'] }, { flag: '--count', min: 1, max: 4 }], references: { max: 4 } }] },
  { type: 'video', model: 'seedance', displayName: 'Seedance', modes: [{ name: 'i2v', flags: [] }] },
] } };
const jimeng = parseJimengModels(cliJson);
const ctx = { profiles, tools, workflow, jimeng };
const caps = id => profileCaps(profiles.find(m => m.id === id), ctx);

test('即梦：档案 id，规格按 CLI 报的（比例、分辨率、张数、参考图上限），提示词字数上限按档案', () => {
  assert.deepEqual(caps('seedream-5.5'), {
    id: 'seedream-5.5', name: 'Seedream 5.5', kind: 'online', engine: 'jimeng', drawable: true,
    jimengModel: 'seedream_5.5', maxRefs: 10, ratios: ['1:1', '3:4', '16:9'], resolutions: ['1.5K', '2K', '3K'], defaultResolution: '2K', count: [1, 8],
    promptLimit: 300, params: ['ratio', 'resolution'], loras: false, promptStyle: 'multi-ref',
  });
  // CLI 的叫法和档案不一样（high_aes_general_v50_flash），按显示的名字找回档案
  assert.equal(jimengProfileId(jimeng[1], profiles, tools), 'seedream-5.0-flash');
  assert.deepEqual(caps('seedream-5.0-flash').count, [1, 4]);
  // CLI 现在不报的（下线了）：照档案写的，不能直接出
  const old = caps('seedream-4.0');
  assert.equal(old.drawable, false);
  assert.equal(old.engine, 'jimeng');
  assert.equal(old.maxRefs, 14);
  assert.deepEqual(old.resolutions, ['1K', '2K', '4K']);
  assert.equal(old.count, null);
  // 即梦新出的、还没建档案的：id 是 jimeng:<模型名>，能出图，写法照即梦
  assert.equal(jimengProfileId(jimeng[2], profiles, tools), null);
  const fresh = jimengCaps(jimeng[2], ctx);
  assert.equal(fresh.id, 'jimeng:jimeng_smart_image_v1');
  assert.equal(fresh.maxRefs, 4);
  assert.equal(fresh.promptStyle, 'multi-ref');
  assert.equal(jimeng.length, 3, '视频模型不算');
});

test('NoobAI + 像素 LoRA：本地、能挂 LoRA；参考图按 IP-Adapter 工作流只接 1 张；能改的参数按两份工作流的映射', () => {
  assert.deepEqual(caps('noobai-xl-1.1-pixel-lora'), {
    id: 'noobai-xl-1.1-pixel-lora', name: 'NoobAI-XL 1.1 + 像素 LoRA（ComfyUI）', kind: 'local', engine: 'comfyui', drawable: true,
    maxRefs: 1, ratios: null, resolutions: null, count: [1, 4], promptLimit: null,
    params: ['negative', 'seed', 'steps', 'cfg', 'sampler', 'size', 'refWeight', 'refStart'], loras: true, promptStyle: 'tags-en',
    img2imgParams: ['negative', 'seed', 'steps', 'cfg', 'sampler', 'denoise'],
  });
  // 没有参考图工作流的底模方案：不接参考图，也没有参考图强度
  const plain = caps('noobai-xl-1.1');
  assert.equal(plain.maxRefs, 0);
  assert.equal(plain.loras, true);
  assert.ok(!plain.params.includes('refWeight'));
  assert.equal(plain.promptStyle, 'tags-en', '和像素 LoRA 那份是同一种写法，主提示词能共用');
});

test('Qwen-Image 改图：多图参考按档案的 10 张；工作流没有步数这一项；不是底模 + LoRA 的工作流；分辨率是说明文字，不当档位', () => {
  const q = caps('qwen-image-2.1-turbo');
  assert.equal(q.kind, 'local');
  assert.equal(q.maxRefs, 10);
  assert.deepEqual(q.params, ['negative', 'seed', 'cfg', 'sampler', 'size', 'resolution']);
  assert.equal(q.loras, false);
  assert.equal(q.resolutions, null);
  assert.equal(q.promptStyle, 'multi-ref', '和即梦同一种写法（「图1」会换成 <image1>）');
  assert.equal(q.promptStyle, caps('seedream-5.5').promptStyle);
});

test('Midjourney 这类只能复制提示词的：在线、没有出图引擎、不能在 ArtLoom 里出，参数一个都不给；写法只认自己的', () => {
  assert.deepEqual(caps('midjourney-v7'), {
    id: 'midjourney-v7', name: 'Midjourney V7', kind: 'online', engine: null, drawable: false,
    maxRefs: 3, ratios: null, resolutions: null, count: null, promptLimit: null, params: [], loras: false, promptStyle: 'own:midjourney-v7',
  });
  assert.equal(promptStyleOf({ id: 'x', tool: 'ComfyUI', promptStyle: 'English booru tags' }), 'tags-en');
});

test('旧写法都解析到同一个档案 id：名字、别名、jimeng:xxx、jimeng + jimengModel、只写 jimeng、出图对话框的显示名', () => {
  const same = (id, refs) => { for (const r of refs) assert.equal(resolveModelRef(r, profiles), id, JSON.stringify(r)); };
  same('seedream-5.5', ['seedream-5.5', 'Seedream 5.5', 'seedream 5.5', ' SEEDREAM 5.5 ', '即梦 5.5', 'doubao-seedream-5-5-261028',
    'jimeng:seedream_5.5', 'jimeng|seedream_5.5', { model: 'jimeng', jimengModel: 'seedream_5.5' }, { model: 'jimeng' }, 'jimeng', '即梦',
    '即梦 · Seedream 5.5（花积分）']);
  same('seedream-5.0-lite', ['Seedream 5.0', 'jimeng:seedream_5.0_lite', 'Seedream 5.0 Lite']);
  same('seedream-5.0-pro', ['jimeng:seedream_5.0_pro']);
  same('noobai-xl-1.1-pixel-lora', ['noobai-xl-1.1-pixel-lora', 'NoobAI-XL 1.1 + 像素 LoRA（ComfyUI）', 'NoobAI-XL 1.1 + 像素 LoRA',
    'NoobAI-XL 1.1 + 像素 LoRA（本机 ComfyUI，不花积分）', { model: 'noobai-xl-1.1-pixel-lora' }]);
  same('noobai-xl-1.1', ['NoobAI-XL 1.1（ComfyUI）', 'NoobAI-XL 1.1', 'noobaiXL_v11']);
  same('qwen-image-2.1-turbo', ['Qwen-Image-2.1 Turbo（ComfyUI）', 'qwen_image_2.1_turbo_bf16', 'Qwen-Image-2.1-Turbo']);
  same('midjourney-v7', ['Midjourney V7', 'mj v7']);
  // 即梦没建档案的模型照旧是 jimeng:xxx；别的对不上是空的
  assert.equal(resolveModelRef('jimeng:jimeng_smart_image_v1', profiles), 'jimeng:jimeng_smart_image_v1');
  assert.equal(resolveModelRef('google:gemini-nano-banana-2.1', profiles), 'google:gemini-nano-banana-2.1', '在线接口的模型原样认');
  assert.equal(resolveModelRef('https://example.com', profiles), '');
  assert.equal(resolveModelRef('没有这个模型', profiles), '');
  assert.equal(resolveModelRef('', profiles), '');
  assert.equal(resolveModelRef(null, profiles), '');
  // 任意写法拿能力
  assert.equal(modelCaps('即梦 · Seedream 5.5（花积分）', ctx).jimengModel, 'seedream_5.5');
  assert.equal(modelCaps({ model: 'jimeng' }, ctx).id, 'seedream-5.5');
  assert.equal(modelCaps('jimeng:jimeng_smart_image_v1', ctx).id, 'jimeng:jimeng_smart_image_v1');
  assert.equal(modelCaps('没有这个模型', ctx), null);
});

test('页面用的是同一个解析函数：model-ref.js 是普通脚本，在 core.js 前面加载，core.js 的 modelProfile 用它', () => {
  const scripts = PAGE_SCRIPTS();
  assert.ok(scripts.indexOf('model-ref.js') >= 0 && scripts.indexOf('model-ref.js') < scripts.indexOf('core.js'));
  const page = {};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'model-ref.js'), 'utf8') + '\nthis.f = resolveModelRef;', page);
  for (const r of ['jimeng:seedream_5.5', 'NoobAI-XL 1.1 + 像素 LoRA', 'Seedream 5.0', 'x']) assert.equal(page.f(r, profiles), resolveModelRef(r, profiles));
  assert.match(fs.readFileSync(path.join(ROOT, 'app', 'public', 'core.js'), 'utf8'), /const modelProfile = [^\n]*resolveModelRef/);
});

// ---- 接口 ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'model-caps-test-'));
const cliFile = path.join(tmp, 'jimeng-models.json');
const settings = path.join(tmp, 'settings.json');
let srv;
before(async () => {
  fs.writeFileSync(cliFile, JSON.stringify(cliJson));
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng', 'noobai-xl-1.1-pixel-lora', 'qwen-image-2.1-turbo'] }));
  srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_JIMENG_MODELS: cliFile, RECIPE_COMFY_DETECT: '0' });
});
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('/api/draw/models：每个模型带 profile（档案 id）和 caps；id 照旧（即梦 jimeng:xxx），只列设置里勾了的', async () => {
  const r = await srv.api('GET', '/api/draw/models');
  assert.equal(r.status, 200, r.text);
  const by = id => r.json.find(m => m.id === id);
  assert.deepEqual(r.json.map(m => m.id), ['jimeng:seedream_5.5', 'jimeng:high_aes_general_v50_flash', 'jimeng:jimeng_smart_image_v1', 'noobai-xl-1.1-pixel-lora', 'qwen-image-2.1-turbo']);
  const s = by('jimeng:seedream_5.5');
  assert.equal(s.profile, 'seedream-5.5');
  assert.equal(s.caps.id, 'seedream-5.5');
  assert.deepEqual(s.caps.count, [1, 8]);
  assert.equal(s.maxRefs, 10, '老的字段照旧在（设定图、局部重绘还在用）');
  assert.equal(by('jimeng:high_aes_general_v50_flash').profile, 'seedream-5.0-flash');
  assert.equal(by('jimeng:jimeng_smart_image_v1').profile, null);
  const n = by('noobai-xl-1.1-pixel-lora');
  assert.equal(n.profile, 'noobai-xl-1.1-pixel-lora');
  assert.equal(n.caps.loras, true);
  assert.equal(n.caps.maxRefs, 1);
  assert.equal(by('qwen-image-2.1-turbo').caps.promptStyle, 'multi-ref');
  assert.ok(!r.json.some(m => m.id === 'noobai-xl-1.1'), '设置里没勾的不列');
});
