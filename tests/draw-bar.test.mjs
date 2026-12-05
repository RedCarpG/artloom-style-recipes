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
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'draw-bar.js'), 'utf8')
  + '\nthis.api = { drawBarState, drawBarHtml, drawBarBody, drawBarFit, drawBarSetModel, drawBarBlocked, drawBarLabel };', ctx);
const { drawBarState, drawBarHtml, drawBarBody, drawBarSetModel, drawBarBlocked, drawBarLabel } = ctx.api;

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
  assert.match(h, /<optgroup label="本地模型">.*<optgroup label="在线模型">/s, '按本地 / 在线分组');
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
  assert.match(h, /改了 1 项/);
  assert.match(h, /data-dbparam="refWeight"/);
  assert.deepEqual({ ...drawBarBody(bar).params }, { seed: 7 }, '空的不发');
  drawBarSetModel(bar, 'noob');
  assert.equal(drawBarBody(bar).loras, undefined);
  assert.deepEqual({ ...drawBarBody(bar).params }, { seed: 7 }, '新模型也能改的参数留着');
});

test('局部重绘：参数有默认值（强度 0.9），不列比例、张数；操作写了 loras: false 的不挂 LoRA', () => {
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
  drawBarSetModel(bar, 'noob-pixel');
  assert.doesNotMatch(drawBarHtml(bar, { main }), /db-lora/, 'loras: false 的操作不挂');
});

test('正在出图：出图条的选项都锁住', () => {
  const bar = drawBarState(MODELS, { ...SHEET, model: 'noob-pixel' });
  const h = drawBarHtml(bar, { main, busy: true });
  assert.match(h, /data-dbmodel disabled/);
  assert.match(h, /data-dblora="pixel-art-xl-1.5"[^>]*disabled/);
});
