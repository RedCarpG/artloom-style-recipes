// 设计文档第五节第 6 步（第 5 题 A）：配方的「出图工具」（recipe.target）只当默认，模型随便换；配方名不带工具名。
// 后台和出图命令本来就不看 target（即梦配方用 ComfyUI 出图见 lora-override.test.mjs），这里锁住页面：
// 名字、列表、出图卡「模型」下拉、「给别的模型写」不按 target 拦，只按它排序。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from './helpers.mjs';

const read = f => fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8');
function page(lib) {
  const el = () => ({ append() {}, appendChild() {}, addEventListener() {}, hasAttribute: () => false, getAttribute: () => null, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, style: {} });
  const ctx = { document: { getElementById: el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, documentElement: el(), body: el(), createElement: el },
    window: { fetch() {}, addEventListener() {} }, location: { hash: '' }, addEventListener() {}, localStorage: { getItem: () => null, setItem() {} }, console };
  for (const f of ['lessons.js', 'model-ref.js', 'core.js', 'character.js', 'draw-bar.js', 'sheets.js', 'recipe-diff.js', 'recipe-draw.js', 'recipe.js', 'models.js'])
    vm.runInNewContext(read(f), ctx, { filename: f });
  vm.runInNewContext('LIB = this.lib', Object.assign(ctx, { lib }));
  return ctx;
}
const MODELS = [
  { id: 'seedream-5.5', name: 'Seedream 5.5', tool: '即梦' },
  { id: 'noobai-xl-1.1', name: 'NoobAI-XL 1.1', tool: 'ComfyUI', comfy: { workflow: 'sdxl' } },
  { id: 'mj-7', name: 'Midjourney V7', tool: 'Midjourney' },
];
const rec = (id, extra = {}) => ({ id, character: 'c', style: 's', versions: [{ id: 'v1', settings: { '模型': 'Seedream 5.5' }, intent: { 构图: 'x' } }], runs: [], ...extra });
const LIB0 = { characters: [{ id: 'c', name: 'Cirra', looks: [{ id: 'daily', name: '日常' }, { id: 'winter', name: '冬装' }] }], styles: [{ id: 's', name: '厚涂' }], models: MODELS, modelFiles: [], tools: [] };

test('配方名不带出图工具：同角色、风格、造型的几个配方用用途或（2）分开', () => {
  const a = rec('c__s__jimeng', { target: '即梦' }), b = rec('c__s__comfy', { target: 'ComfyUI' });
  const ctx = page({ ...LIB0, recipes: [a, b] });
  const name = r => vm.runInNewContext('recipeName(this.r)', Object.assign(ctx, { r }));
  assert.equal(name(b), 'Cirra × 厚涂', 'id 排在前面的不加');
  assert.equal(name(a), 'Cirra × 厚涂（2）');
  assert.doesNotMatch(name(a) + name(b), /即梦|ComfyUI/);
  // 有用途：写用途
  a.purpose = '桌面壁纸';
  assert.equal(name(a), 'Cirra × 厚涂 · 桌面壁纸');
  // 造型不同：照旧写造型
  const w = rec('c__s__winter', { look: 'winter', target: '即梦' }), d = rec('c__s', { look: 'daily', target: 'ComfyUI' });
  const ctx2 = page({ ...LIB0, recipes: [w, d] });
  assert.equal(vm.runInNewContext('recipeName(this.w)', Object.assign(ctx2, { w })), 'Cirra × 厚涂（冬装）');
  // 只有一个：就是「角色 × 风格」
  const ctx3 = page({ ...LIB0, recipes: [a] });
  assert.equal(vm.runInNewContext('recipeName(this.a)', Object.assign(ctx3, { a })), 'Cirra × 厚涂');
});

test('出图卡「模型」下拉和「给别的模型写」：别的工具的模型也列，配方默认工具的排前面', () => {
  const r = rec('c__s__comfy', { target: 'ComfyUI', runs: [{ id: 'r1', version: 'v1' }] });
  const ctx = page({ ...LIB0, recipes: [r] });
  const sel = vm.runInNewContext('modelSelect(this.r, this.r.runs[0])', Object.assign(ctx, { r }));
  const opts = [...sel.matchAll(/<option[^>]*>([^<]+)</g)].map(m => m[1]);
  assert.deepEqual(opts, ['即梦 · Seedream 5.5（这一版设置的）', 'NoobAI-XL 1.1', 'Midjourney V7'], '以前只列 ComfyUI 的');
  const v = r.versions[0];
  const tabs = vm.runInNewContext('renderTabs(this.r, this.v, "v1", [{ model: "Seedream 5.5", main: true }], null)', Object.assign(ctx, { v }));
  const more = [...tabs.matchAll(/data-askclaude="[^"]*">([^<]+)/g)].map(m => m[1]);
  assert.deepEqual(more, ['NoobAI-XL 1.1', 'Midjourney V7'], 'ComfyUI（target）的排前面');
});

test('列表卡片、配方页标题不再显示出图工具；新建配方选的是「默认模型」', () => {
  const lists = read('lists.js'), recipe = read('recipe.js');
  assert.doesNotMatch(lists, /esc\(r\.target\)/, '列表卡片没有工具小标');
  assert.doesNotMatch(recipe, /出图工具：\$\{esc\(r\.target\)\}/, '配方页标题下没有「出图工具：」');
  assert.match(lists, /默认模型<select name="model">/);
  assert.doesNotMatch(lists, /name="tool"/);
  assert.doesNotMatch(lists, /一个出图工具/);
});
