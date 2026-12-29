// 出图条（app/public/draw-bar.js）：按 /api/draw/models 的 caps 画出什么。用 node:vm 直接跑页面脚本，esc、LIB 给假的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const store = new Map();
const ctx = {
  esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
  LIB: { models: [
    { id: 'noob-pixel', _parts: { loras: [{ id: 'pixel-art-xl-1.5', name: 'pixel-art-xl.safetensors', short: '像素', strength: 0.6, from: 'scheme' }, { id: 'baked', name: 'baked.safetensors', strength: 1, from: 'workflow' }] }, operations: { inpaint: { workflow: 'sdxl-inpaint', loras: false } } },
    { id: 'noob', _parts: { loras: [] } },
  ] },
};
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'model-ref.js'), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, 'app', 'public', 'draw-bar.js'), 'utf8')
  + '\nthis.api = { drawBarState, drawBarHtml, drawBarBody, drawBarFit, drawBarSetModel, drawBarReset, drawBarBlocked, drawBarLabel, drawBarBind, CHOICES: DB_LORA_CHOICES };', ctx);
const { drawBarState, drawBarHtml, drawBarBody, drawBarSetModel, drawBarReset, drawBarBlocked, drawBarLabel, CHOICES } = ctx.api;

const local = (id, caps = {}) => ({ id, name: `${id}（本机 ComfyUI，不花积分）`, engine: 'comfyui', kind: 'local', profile: id,
  caps: { kind: 'local', engine: 'comfyui', maxRefs: 1, ratios: null, resolutions: null, count: [1, 4], params: ['negative', 'seed', 'refWeight', 'refStart'], loras: true, ...caps } });
const jimeng = { id: 'jimeng:seedream_5.5', name: '即梦 · Seedream 5.5（花积分）', engine: 'jimeng', kind: 'online', profile: 'seedream-5.5',
  caps: { kind: 'online', engine: 'jimeng', maxRefs: 10, ratios: ['1:1', '3:4', '16:9'], resolutions: ['2K', '4K'], defaultResolution: '2K', count: [1, 4], params: ['ratio', 'resolution'], loras: false } };
const MODELS = [local('noob-pixel'), local('noob', { loras: false }), jimeng];
const SHEET = { need: { ratio: true, count: true }, params: ['negative', 'seed', 'refWeight', 'refStart'] };
const main = { attr: 'data-go', label: '出图' };

test('本地模型能挂 LoRA：LoRA 小标「名字 强度 ×」，取出图方案的强度；工作流里写死的不列；没有分辨率', () => {
  const bar = drawBarState(MODELS, { ...SHEET, model: 'noob-pixel', ratio: '16:9' });
  const h = drawBarHtml(bar, { refs: 1, main });
  assert.match(h, /data-dbmodel/);
  assert.match(h, /<optgroup label="本地模型（不花钱）">.*<optgroup label="在线模型（花积分）">/s, '按本地 / 在线分组');
  assert.match(h, /class="db-lora"[^>]*><span>像素<\/span><input type="number"[^>]*value="0.6" data-dblora="pixel-art-xl-1.5"/);
  assert.match(h, /data-dbloraoff="pixel-art-xl-1.5"/);
  assert.doesNotMatch(h, /baked/, '工作流里写死的 LoRA 不列');
  assert.doesNotMatch(h, /data-dbres/, '本地模型没有分辨率');
  assert.match(h, /data-dbcount/, '本地一次 1～4 张');
  assert.match(h, /参考图 1\/1/);
  assert.match(h, /data-dbtoggle aria-expanded="false"/, '「改参数」默认收起');
  assert.doesNotMatch(h, /data-dbparam/);
});

test('不能挂 LoRA 的本地模型、在线模型：没有 LoRA 小标；即梦有比例、分辨率，没有「改参数」', () => {
  const bar = drawBarState(MODELS, { ...SHEET, model: 'noob', ratio: '2:3' });
  assert.doesNotMatch(drawBarHtml(bar, { main }), /db-lora/);
  drawBarSetModel(bar, 'jimeng:seedream_5.5');
  const h = drawBarHtml(bar, { refs: 3, main });
  assert.doesNotMatch(h, /db-lora/);
  assert.match(h, /data-dbres[^>]*><option selected>2K<\/option><option >4K<\/option>/);
  assert.match(h, /data-dbratio[^>]*><option >1:1<\/option><option selected>3:4<\/option>/, '比例换成这个模型有的、最接近的（2:3 → 3:4）');
  assert.doesNotMatch(h, /data-dbtoggle/, '即梦能改的比例、分辨率都在第一行，不用「改参数」');
  assert.match(h, /参考图 3\/10/);
  assert.deepEqual(JSON.parse(JSON.stringify(drawBarBody(bar))), { model: 'jimeng:seedream_5.5', ratio: '3:4', count: 1, resolution: '2K' });
});

test('参考图超了上限：计数标红，主按钮变灰，title 写原因', () => {
  const bar = drawBarState(MODELS, { ...SHEET, model: 'noob-pixel' });
  const h = drawBarHtml(bar, { refs: 3, main });
  assert.match(h, /class="db-refs small over"[^>]*>参考图 3\/1</);
  assert.match(h, /<button type="button" class="btn primary" data-go disabled title="noob-pixel 最多 1 张参考图，现在 3 张">/);
  assert.equal(drawBarBlocked(bar, 1), '');
  assert.match(drawBarHtml(bar, { refs: 1, main }), /data-go  title=""/, '没超就能点');
  assert.doesNotMatch(drawBarHtml(bar, { refs: null, main }), /db-refs/, '页面不管参考图时不显示');
});

test('改了 LoRA 强度、去掉、参数：标 .changed，只把改过的发给后台；换模型 LoRA 改动不跟过去', () => {
  const bar = drawBarState(MODELS, { ...SHEET, model: 'noob-pixel' });
  assert.equal(drawBarBody(bar).loras, undefined, '没改不发');
  bar.loras['pixel-art-xl-1.5'] = 0.4;
  let h = drawBarHtml(bar, { main });
  assert.match(h, /class="db-lora changed"/);
  assert.deepEqual({ ...drawBarBody(bar).loras }, { 'pixel-art-xl-1.5': 0.4 });
  assert.equal(drawBarLabel(bar), 'noob-pixel + 像素 0.4');
  bar.loras['pixel-art-xl-1.5'] = 0;
  h = drawBarHtml(bar, { main });
  assert.match(h, /class="db-lora off changed"[^>]*><s>像素<\/s><button[^>]*data-dbloraon="pixel-art-xl-1.5"/, '去掉的留一个能挂回去的');
  assert.deepEqual({ ...drawBarBody(bar).loras }, { 'pixel-art-xl-1.5': 0 });
  assert.equal(drawBarLabel(bar), 'noob-pixel');
  bar.open = true; bar.params.seed = '7'; bar.params.negative = '  ';
  h = drawBarHtml(bar, { main });
  assert.match(h, /data-dbparam="seed" class="changed"/);
  assert.match(h, /改了 2 项/, 'LoRA 和 seed');
  assert.match(drawBarHtml(bar, { main, compact: true }), /改了 2 项.*data-dbreset/s, '一行的也看得出改过，能改回');
  assert.match(h, /data-dbparam="refWeight"/);
  assert.deepEqual({ ...drawBarBody(bar).params }, { seed: 7 }, '空的不发');
  drawBarSetModel(bar, 'noob');
  assert.equal(drawBarBody(bar).loras, undefined);
  assert.deepEqual({ ...drawBarBody(bar).params }, { seed: 7 }, '新模型也能改的参数留着');
});

test('↺ 改回：LoRA、加的 LoRA、参数、比例、分辨率回到默认，模型和张数不动', () => {
  const bar = drawBarState(MODELS, { ...SHEET, model: jimeng.id, ratio: '3:4' });
  bar.def = { ratio: bar.ratio, resolution: bar.resolution };
  assert.doesNotMatch(drawBarHtml(bar, { main }), /data-dbreset/);
  bar.ratio = '16:9'; bar.resolution = '4K'; bar.count = 3;
  assert.match(drawBarHtml(bar, { main }), /改了 2 项/);
  drawBarReset(bar);
  assert.deepEqual([bar.model, bar.ratio, bar.resolution, bar.count], [jimeng.id, '3:4', '2K', 3]);
  drawBarSetModel(bar, 'noob-pixel');
  bar.opts.defaults = { prompt: 'p' }; bar.loras['pixel-art-xl-1.5'] = 0.4; bar.added = [{ id: 'x', name: 'x', strength: 1 }]; bar.params.seed = '7';
  drawBarReset(bar);
  assert.equal(drawBarBody(bar).loras, undefined);
  assert.equal(bar.params.seed, undefined);
  assert.equal(bar.params.prompt, 'p', '预填的正向提示词填回去');
});

test('局部重绘：参数有默认值（改动幅度 0.9），不列比例、张数；操作写了 loras: false 的不挂 LoRA', () => {
  const inpaint = [local('noob-pixel', { count: [1, 1], params: ['negative', 'seed', 'denoise'] }), local('noob', { count: [1, 1], params: ['negative', 'seed', 'denoise'] })];
  const bar = drawBarState(inpaint, { model: 'noob', slot: 'inpaint', params: ['denoise', 'negative', 'seed'], defaults: { denoise: 0.9 } });
  bar.open = true;
  let h = drawBarHtml(bar, { main });
  assert.doesNotMatch(h, /data-dbratio|data-dbcount/);
  assert.match(h, /data-dbparam="denoise" class=""[^>]*placeholder="0.9"/);
  bar.params.denoise = '0.9';
  assert.doesNotMatch(drawBarHtml(bar, { main }), /改了 1 项/, '和默认一样不算改');
  bar.params.denoise = '0.6';
  assert.match(drawBarHtml(bar, { main }), /改了 1 项/);
  // 修图「自己圈」：改动幅度放第一行、写着默认值，不收进「改参数」；在线模型没有
  const inl = drawBarState([...inpaint, ...MODELS], { model: 'noob', slot: 'inpaint', params: ['denoise', 'negative', 'seed'], defaults: { denoise: 0.9 }, inline: ['denoise'] });
  inl.open = false;
  assert.match(drawBarHtml(inl, { main }), /改动幅度 <input type="number" data-dbparam="denoise" class=""[^>]*value="0.9"/);
  assert.equal(drawBarBody(inl).params, undefined, '没改就不传，后台用默认');
  drawBarSetModel(inl, MODELS.find(m => m.kind === 'online').id);
  assert.doesNotMatch(drawBarHtml(inl, { main }), /改动幅度/);
  drawBarSetModel(bar, 'noob-pixel');
  assert.doesNotMatch(drawBarHtml(bar, { main }), /db-lora/, 'loras: false 的操作不挂');
});

test('正在出图：出图条的选项都锁住', () => {
  const bar = drawBarState(MODELS, { ...SHEET, model: 'noob-pixel' });
  const h = drawBarHtml(bar, { main, busy: true });
  assert.match(h, /data-dbmodel disabled/);
  assert.match(h, /data-dblora="pixel-art-xl-1.5"[^>]*disabled/);
});

test('「＋ LoRA」：列装好的、和底模同一系的（方案里已经挂着的不重复列），挂上的取 LoRA 自带的强度、发给后台、写进标签；去掉就拿掉', () => {
  CHOICES['noob'] = { list: [{ id: 'pixel-art-xl-1.5', name: '像素', file: 'pixel-art-xl.safetensors', strength: 0.75, trigger: ['pixelart'] }, { id: 'cirra', name: 'Cirra', file: 'cirra.safetensors', strength: 1, trigger: [] }], checked: true };
  CHOICES['noob-pixel'] = { list: [{ id: 'pixel-art-xl-1.5', name: '像素', file: 'pixel-art-xl.safetensors', strength: 0.75 }], checked: false };
  const models = [local('noob'), local('noob-pixel')];
  const bar = drawBarState(models, { ...SHEET, model: 'noob' });
  let h = drawBarHtml(bar, { main });
  assert.match(h, /<select class="db-plus" data-dbloraadd[^>]*><option value="">＋<\/option><option value="pixel-art-xl-1.5"[^>]*>像素 0.75<\/option><option value="cirra"/);
  // 挑了一个（drawBarBind 的 onchange 做的事）
  bar.added.push({ id: 'pixel-art-xl-1.5', name: '像素', file: 'pixel-art-xl.safetensors', strength: 0.75, trigger: ['pixelart'] });
  h = drawBarHtml(bar, { main });
  assert.match(h, /class="db-lora changed" title="[^"]*方案里没有，这一批加上[^"]*触发词 pixelart"><span>像素<\/span><input[^>]*value="0.75" data-dblora="pixel-art-xl-1.5"[^>]*><button[^>]*data-dbloradrop="pixel-art-xl-1.5"/);
  assert.doesNotMatch(h, /<option value="pixel-art-xl-1.5"/, '挂上了就不在「＋」里');
  assert.deepEqual({ ...drawBarBody(bar).loras }, { 'pixel-art-xl-1.5': 0.75 }, '加的 LoRA 都发，强度没改也发');
  assert.equal(drawBarLabel(bar), 'noob + 像素 0.75');
  bar.loras['pixel-art-xl-1.5'] = 0.5;
  assert.deepEqual({ ...drawBarBody(bar).loras }, { 'pixel-art-xl-1.5': 0.5 });
  bar.loras['pixel-art-xl-1.5'] = 0;
  assert.equal(drawBarBody(bar).loras, undefined, '强度 0 的加的不发');
  // 换模型：加的不跟过去；方案里已经挂着的不再列
  drawBarSetModel(bar, 'noob-pixel');
  assert.equal(bar.added.length, 0);
  h = drawBarHtml(bar, { main });
  assert.match(h, /class="db-plus" disabled title="装好的、和底模同一系的 LoRA 都挂上了"/);
  // 不能挂 LoRA 的：没有「＋」
  assert.doesNotMatch(drawBarHtml(drawBarState([local('x', { loras: false })], { ...SHEET }), { main }), /db-plus/);
});

test('配方页「改参数」里的正向提示词：只给本地模型，页面要了才列', () => {
  const bar = drawBarState(MODELS, { ...SHEET, params: ['prompt', 'negative'], model: 'noob-pixel', defaults: { prompt: 'pixelart, 1girl' } });
  bar.open = true; bar.params.prompt = 'pixelart, 1girl';
  const h = drawBarHtml(bar, { main });
  assert.match(h, /<span>正向提示词<\/span><textarea rows="4" data-dbparam="prompt" class=""/);
  assert.doesNotMatch(h, /改了 \d 项/, '和这一版一样不算改');
  bar.params.prompt = 'pixelart, 1girl, smile';
  assert.match(drawBarHtml(bar, { main }), /改了 1 项/);
  drawBarSetModel(bar, 'jimeng:seedream_5.5');
  assert.doesNotMatch(drawBarHtml(bar, { main }), /data-dbparam="prompt"/, '在线模型不在这里改提示词');
  assert.doesNotMatch(drawBarHtml(drawBarState(MODELS, { ...SHEET, model: 'noob-pixel' }), { main }), /data-dbparam="prompt"/, '设定图没要');
});

test('模型下拉里模型名后面的小字（配方页标「没提示词」）', () => {
  const bar = drawBarState(MODELS, { ...SHEET, model: 'noob', optNote: m => m.id === 'noob' ? '' : '没提示词' });
  const h = drawBarHtml(bar, { main });
  assert.match(h, /<option value="noob-pixel" >noob-pixel　没提示词<\/option>/);
  assert.match(h, /<option value="noob" selected>noob<\/option>/);
});

// 转换配方的 AI 一步（convert.js）：出图条默认照这一版的做法；改了的才发给后台（override）
test('转换配方的 AI 一步：LoRA 默认取这一版写的强度（不标黄）；改了模型、LoRA、强度、负向提示词才发 override，一样的不发', () => {
  const c = { ...ctx, drawModelsCache: [{ ...local('noob-pixel', { img2imgParams: ['negative', 'seed', 'denoise'] }), img2img: true }, jimeng, { id: 'x2', engine: 'comfyui', kind: 'local', caps: { kind: 'local' } }],
    loadDrawModels: async () => ({}), byId: (l, id) => (l || []).find(x => x.id === id), toast: () => {} };
  c.LIB = { ...ctx.LIB, models: [...ctx.LIB.models], convertSteps: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'model-ref.js'), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, 'app', 'public', 'draw-bar.js'), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, 'app', 'public', 'convert.js'), 'utf8')
    + '\nthis.cv = { cvBarNew, cvSpec, cvModels, cvOnModel, drawBarHtml, drawBarSetModel, drawBarReset, drawBarModel };', c);
  const { cvBarNew, cvSpec, cvModels, cvOnModel, drawBarHtml: html, drawBarSetModel: setModel } = c.cv;
  assert.deepEqual(cvModels().map(m => m.id), ['noob-pixel', 'jimeng:seedream_5.5'], '只列能图生图的（即梦、写了 img2img 的本地模型）');
  assert.deepEqual([...cvModels()[0].caps.params], ['negative', 'seed', 'denoise'], '能改的参数按图生图工作流');
  const step = { type: 'ai', model: 'noob-pixel', prompt: 'p', negative: 'bad', denoise: 0.5, loras: { 'pixel-art-xl-1.5': 0.45 } };
  const bar = cvBarNew(step);
  const h = html(bar, {});
  assert.match(h, /class="db-lora"[^>]*><span>像素<\/span><input type="number"[^>]*value="0.45"/, '这一版写的强度，不是方案的 0.6，也不标黄');
  assert.match(h, /这一版是 0.45/);
  assert.doesNotMatch(h, /data-dbcount|data-dbratio/, '一张原图转一张，比例跟原图');
  assert.equal(cvSpec(bar), null, '没改：不发');
  bar.loras['pixel-art-xl-1.5'] = 0.3;
  assert.deepEqual(JSON.parse(JSON.stringify(cvSpec(bar))), { model: 'noob-pixel', loras: { 'pixel-art-xl-1.5': 0.3 } });
  bar.loras = {}; bar.params.denoise = '0.8'; bar.params.seed = '7';
  assert.deepEqual(JSON.parse(JSON.stringify(cvSpec(bar))), { model: 'noob-pixel', denoise: 0.8, seed: 7 });
  bar.params = { negative: '' };
  assert.deepEqual(JSON.parse(JSON.stringify(cvSpec(bar))), { model: 'noob-pixel', negative: '' }, '清空负向提示词也算改');
  bar.params = { negative: 'bad' };
  setModel(bar, 'jimeng:seedream_5.5'); cvOnModel(bar);
  assert.deepEqual(JSON.parse(JSON.stringify(cvSpec(bar))), { model: 'jimeng:seedream_5.5', resolution: '2K' }, '换到即梦：只发模型和分辨率');
  setModel(bar, 'noob-pixel'); cvOnModel(bar);
  assert.equal(cvSpec(bar), null, '换回来：负向提示词还是这一版的，又一样了');
  // 这一版写的模型这台电脑用不了：下拉里照样放着、标出来
  const miss = cvBarNew({ type: 'ai', model: 'gone', prompt: 'p' });
  assert.equal(miss.model, 'gone');
  assert.match(html(miss, {}), /这台电脑用不了/);
});
