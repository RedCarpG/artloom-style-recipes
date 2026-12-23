// 设定图「生成…」窗口（app/public/sheets.js）里不碰页面的几件事：主按钮（本地模型一次就出、在线模型先报价）、
// 提示词写法是不是一样（换模型要不要重新生成）、参考图按模型上限预填。用 node:vm 跑 draw-bar.js + sheets.js，esc、LIB 给假的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ctx = { esc: s => String(s ?? ''), LIB: { models: [] }, localStorage: { getItem: () => null, setItem: () => {} } };
const src = f => fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8');
vm.runInNewContext(src('model-ref.js') + '\n' + src('draw-bar.js') + '\n' + src('sheets.js') + '\nthis.api = { sheetMain, sheetStyleKey, sheetFitRefs, sheetModelName, drawBarState, drawBarHtml };', ctx);
const { sheetMain, sheetStyleKey, sheetFitRefs, sheetModelName, drawBarState, drawBarHtml } = ctx.api;

const local = (id, caps = {}) => ({ id, name: `${id}（本机 ComfyUI，不花积分）`, engine: 'comfyui', kind: 'local', profile: id,
  caps: { kind: 'local', engine: 'comfyui', maxRefs: 1, count: [1, 4], params: [], loras: false, promptStyle: 'tags-en', ...caps } });
const jimeng = { id: 'jimeng:seedream_5.5', name: '即梦 · Seedream 5.5（花积分）', engine: 'jimeng', kind: 'online',
  caps: { kind: 'online', engine: 'jimeng', maxRefs: 10, ratios: ['16:9'], resolutions: ['2K'], count: [1, 4], params: [], promptStyle: 'multi-ref' } };
const noob = local('noobai-xl-1.1-pixel-lora'), noobPlain = local('noobai-xl-1.1', { maxRefs: 0 });
const qwen = local('qwen-image-2.1-turbo', { maxRefs: 4, promptStyle: 'multi-ref' });

test('主按钮：本地模型直接「出图」，不报价；在线模型先「报价」，报好了「出图（最多 N 积分）」', () => {
  assert.deepEqual({ ...sheetMain(noob) }, { attr: 'data-go', label: '出图', disabled: false, why: '本机 ComfyUI 出，不花钱' });
  assert.equal(sheetMain(noob, { busy: true }).label, '正在出图…');
  assert.equal(sheetMain(noob, { why: '先写提示词' }).disabled, true);
  assert.equal(sheetMain(noob, { quote: { quote: { credits: 0 } } }).attr, 'data-go', '本地模型手里有旧报价也不走报价');
  assert.equal(sheetMain(jimeng).attr, 'data-quote');
  assert.equal(sheetMain(jimeng).label, '报价');
  assert.equal(sheetMain(jimeng, { busy: true }).label, '正在报价…');
  const paid = sheetMain(jimeng, { quote: { quote: { credits: 6 } } });
  assert.deepEqual([paid.attr, paid.label], ['data-go', '出图（最多 6 积分）']);
  // 画进出图条：本地模型的窗口里没有「报价」
  const bar = drawBarState([noob, jimeng], { model: noob.id, need: { ratio: true, count: true } });
  const h = drawBarHtml(bar, { refs: 1, main: sheetMain(noob) });
  assert.match(h, /data-go[^>]*>出图<\/button>/);
  assert.doesNotMatch(h, /报价/);
});

test('提示词写法：即梦 → NoobAI 不一样（要换）；两个 NoobAI 方案一样（不换）；即梦和 Qwen 都是多图但「图1」写法不同（要换）', () => {
  assert.notEqual(sheetStyleKey(jimeng), sheetStyleKey(noob));
  assert.equal(sheetStyleKey(noob), sheetStyleKey(noobPlain));
  assert.notEqual(sheetStyleKey(jimeng), sheetStyleKey(qwen));
  assert.equal(sheetModelName(noob), 'noobai-xl-1.1-pixel-lora');
  assert.equal(sheetModelName(jimeng), 'Seedream 5.5');
});

test('参考图按模型上限预填：多的不带、说没带哪几张；上限不知道全带', () => {
  const refs = [{ file: 'a', role: '正面全身：服装照它' }, { file: 'b', role: '背面全身' }, { file: 'c' }, { file: 'd' }];
  const one = sheetFitRefs(refs, 1);
  assert.deepEqual(one.refs.map(r => r.file), ['a']);
  assert.deepEqual(one.cut.map(r => r.file), ['b', 'c', 'd']);
  assert.deepEqual(sheetFitRefs(refs, 0).refs, []);
  assert.equal(sheetFitRefs(refs, null).refs.length, 4);
  assert.equal(sheetFitRefs(refs, 10).cut.length, 0);
  one.refs[0].file = 'x';
  assert.equal(refs[0].file, 'a', '拷一份，换图不改方案');
  // 截好的张数不超上限：出图条不会因为「参考图 4/1」变灰
  const bar = drawBarState([noob], { model: noob.id });
  assert.doesNotMatch(drawBarHtml(bar, { refs: one.refs.length, main: sheetMain(noob) }), /disabled title="[^"]*最多 1 张参考图/);
});
