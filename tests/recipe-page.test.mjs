// 配方页精简（只放「看图、出图、打分」，别的收进抽屉和「⋯」菜单）：用 node:vm 跑页面脚本，查画出来的 HTML。
// 原来的入口一个都不能丢，只是换了位置：版本说明和小标 → 「版本详情」抽屉、标题悬停；出图页签 → 「改设置」抽屉；
// 经验、让 AI 改下一版、挑参考图、换造型、拆开 → 「⋯」；「下一步」横条去掉，待打分进出图区标题。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from './helpers.mjs';

const read = f => fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8');
// 假 DOM：getElementById('view') 每次给同一个元素，createElement 给的元素记下来（抽屉就是 createElement('aside')）
function page(lib) {
  const made = [];
  const el = (tag = 'div') => { const e = { tag, innerHTML: '', append() {}, appendChild() {}, addEventListener() {}, removeAttribute() {}, hasAttribute: () => false, getAttribute: () => null, setAttribute() {},
    querySelector: () => null, querySelectorAll: () => [], contains: () => false, matches: () => false, closest: () => null, classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, style: { setProperty() {} } }; made.push(e); return e; };
  const view = el(), modal = el();
  // 后台请求一律不回（fetch 永远等着）：页面脚本启动时问的那些不来打扰
  const ctx = { document: { getElementById: id => id === 'view' ? view : id === 'modal' ? modal : el(), querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, documentElement: el(), body: el(), createElement: el },
    window: { fetch: () => new Promise(() => {}), addEventListener() {} }, fetch: () => new Promise(() => {}), location: { hash: '#/recipe/c__s' }, addEventListener() {}, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, requestIdleCallback: undefined,
    MutationObserver: class { observe() {} }, IntersectionObserver: class { observe() {} },
    localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false }), console };
  // index.html 里的页面脚本按顺序都跑一遍（app.js 是启动、chat.js 是对话面板，不跑）
  const files = [...read('index.html').matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(f => !['app.js', 'chat.js'].includes(f));
  for (const f of files)
    vm.runInNewContext(read(f), ctx, { filename: f });
  vm.runInNewContext('LIB = this.lib; var keptFor = ""; drawModelsCache = this.models; FAV = new Set();', Object.assign(ctx, { lib, models: [] }));
  const drawer = made.find(e => e.tag === 'aside');
  return { ctx, view, drawer, run: code => vm.runInNewContext(code, ctx) };
}
const LIB0 = {
  characters: [{ id: 'c', name: 'Cirra', _dir: 'characters/c', looks: [{ id: 'daily', name: '日常' }, { id: 'winter', name: '冬装' }] }],
  styles: [{ id: 's', name: '厚涂', _dir: 'styles/s' }], models: [{ id: 'seedream-5.5', name: 'Seedream 5.5', tool: '即梦' }], modelFiles: [], tools: [],
};
const recipe = () => ({ id: 'c__s', _dir: 'recipes/c__s', character: 'c', style: 's', look: 'daily', purpose: '壁纸', status: '已验证',
  lessons: [{ text: '少写形容词', scope: '通用' }],
  versions: [
    { id: 'v1', summary: '第一版', settings: { '模型': 'Seedream 5.5' }, prompt: 'a', uploads: [{ slot: '图1', file: 'characters/c/a.png', use: '角色' }] },
    { id: 'v2', summary: '改了构图', basedOn: 'v1', settings: { '模型': 'Seedream 5.5' }, prompt: 'b', intent: { 构图: '靠右' }, changes: [{ problem: '太挤', fix: '留白' }],
      uploads: [1, 2, 3, 4].map(i => ({ slot: `图${i}`, file: `characters/c/${i}.png`, use: '角色' })) },
  ],
  runs: [
    { id: 'r1', version: 'v1', file: 'outputs/v1/1.png', date: '2026-12-01', score: 7 },
    { id: 'r2', version: 'v2', file: 'outputs/v2/2.png', date: '2026-12-02', score: 8, aiScore: 6 },
    { id: 'r3', version: 'v2', file: 'outputs/v2/3.png', date: '2026-12-02' },
    { id: 'r4', version: 'v2', file: 'outputs/v2/4.png', date: '2026-12-02' },
  ],
});

test('配方页：标题行一行（名字、版本、版本详情、⋯），小标和版本说明不常显，没有「下一步」和三个页签', () => {
  const r = recipe(), p = page({ ...LIB0, recipes: [r] });
  p.run('pageRecipe("c__s")');
  const h = p.view.innerHTML;
  assert.match(h, /<div class="rhead">[\s\S]*<h1 title="角色：Cirra · 造型：日常 · 风格：厚涂 · 用途：壁纸 · 已验证">/, '小标进了标题的悬停');
  assert.match(h, /data-version="v1"[^>]*title="第一版"/, '版本说明在版本按钮的悬停里');
  assert.match(h, /data-drawer="ver"[^>]*>版本详情</);
  assert.match(h, /<details class="head-menu right"><summary class="btn"[^>]*>⋯<\/summary>/);
  assert.doesNotMatch(h, /class="nextstep"|class="rtabs"|data-rtabbtn/, '「下一步」横条、右栏页签都去掉了');
  assert.doesNotMatch(h, /class="tags"/, '小标不在页面上');
  assert.doesNotMatch(h, /class="muted vsum"/, '版本说明长句不在页面上');
  assert.doesNotMatch(h, /class="split"/, '不再左右两栏');
});

test('出图区标题：当前版本的均分和「没挑的 N」（点了从第一张开始挑）；参考图一排小缩略图', () => {
  const r = recipe(), p = page({ ...LIB0, recipes: [r] });
  p.run('pageRecipe("c__s")');
  const h = p.view.innerHTML;
  assert.match(h, /<h2>出图 <span class="muted small rd-avg"[^>]*>v2 · 均分 8</);
  assert.match(h, /<button type="button" class="chip todo-chip" data-nextscore[^>]*>没挑的 2<\/button>/);
  assert.equal((h.match(/class="upload"/g) || []).length, 4);
  assert.match(h, /class="panel recipe-refs"/);
  assert.match(read('style.css'), /\.recipe-refs \.uploads \{ grid-template-columns: repeat\(auto-fill, 96px\)/, '参考图缩成小图，第一屏看得到出图');
  // 都打完了就不显示
  r.runs.forEach(x => { x.score ??= 6; });
  p.run('pageRecipe("c__s")');
  assert.doesNotMatch(p.view.innerHTML, /没挑的 \d/);
});

test('出图条：顶上一行「模型 · 比例 · 张数 · 改设置 · 主按钮」，用的是出图条组件的 compact；抽屉里那条没有主按钮', () => {
  const r = recipe(), p = page({ ...LIB0, recipes: [r] });
  const jimeng = { id: 'jimeng:seedream_5.5', profile: 'seedream-5.5', name: '即梦 · Seedream 5.5', kind: 'online', caps: { kind: 'online', count: [1, 4], resolutions: ['2K'], params: [] } };
  p.ctx.m = [jimeng];
  p.run('drawModelsCache = this.m');
  p.run('pageRecipe("c__s")');
  const h = p.view.innerHTML;
  const strip = h.slice(h.indexOf('class="panel rd-strip"'), h.indexOf('class="panel recipe-refs"'));
  assert.match(strip, /data-rdmode="strip"/);
  assert.match(strip, /class="draw-bar compact"/);
  assert.match(strip, /data-dbmodel/);
  assert.match(strip, /data-dbcount/);
  assert.match(strip, /data-dbratio/);
  assert.match(strip, /data-drawer="use"[^>]*>改设置</);
  assert.match(strip, /data-rdquote/, '即梦先报价');
  assert.doesNotMatch(strip, /db-loras|data-dbtoggle/, 'LoRA、改参数在抽屉里');
  const d = p.drawer.innerHTML;
  assert.match(d, /data-rdmode="set"/);
  const set = d.slice(d.indexOf('data-rdmode="set"'), d.indexOf('</div></div>', d.indexOf('data-rdmode="set"')) + 12);
  assert.match(set, /data-dbratio/);
  assert.doesNotMatch(set, /data-dbmodel|data-dbcount/, '选模型只在顶上那一行');
  assert.doesNotMatch(set, /data-rdquote|data-rdgo|data-rddraw/, '抽屉里不放第二个出图按钮');
});

test('「改设置」「版本详情」「经验」三个抽屉都在，原来右栏的东西一样不少；默认收着，点了打开', () => {
  const r = recipe(), p = page({ ...LIB0, recipes: [r] });
  p.run('pageRecipe("c__s")');
  const d = p.drawer.innerHTML;
  // 改设置 = 原来的「出图」页签
  const use = d.slice(d.indexOf('data-rtab="use"'), d.indexOf('data-rtab="ver"'));
  for (const [what, re] of [['提示词写给哪个模型', /提示词写给/], ['设置', /<h2>设置<\/h2>/], ['提示词和复制', /data-copy="b"/], ['字数和档案检查', /class="checks"|模型档案|没法检查/]])
    assert.match(use, re, `改设置里有${what}`);
  // 版本详情 = 原来的「这一版」页签 + 小标 + 版本说明
  const ver = d.slice(d.indexOf('data-rtab="ver"'), d.indexOf('data-rtab="lessons"'));
  for (const re of [/href="#\/character\/c">角色：Cirra/, /造型：日常/, /href="#\/style\/s">风格：厚涂/, /用途：壁纸/, /已验证/, /改了构图/, /在 v1 基础上改/, /画面要求/, /这一版改了什么/, /和 v1 对比/])
    assert.match(ver, re);
  assert.match(d.slice(d.indexOf('data-rtab="lessons"')), /少写形容词/);
  assert.match(d, /data-drawerclose/);
  assert.equal(p.drawer.dataset.open, undefined, '新打开配方时抽屉收着');
  // 点开：同一时间只开一个，再点同一个收起
  p.run('setRecipeDrawer("use")');
  assert.equal(p.drawer.dataset.open, 'use');
  p.run('setRecipeDrawer("ver")');
  assert.equal(p.drawer.dataset.open, 'ver');
  p.run('setRecipeDrawer("ver")');
  assert.equal(p.drawer.dataset.open, undefined);
  // 同一页重画（打分、存东西）：开着的还开着
  p.run('setRecipeDrawer("lessons"); keptFor = location.hash; pageRecipe("c__s")');
  assert.equal(p.drawer.dataset.open, 'lessons');
  assert.match(p.drawer.innerHTML, /data-rtab="lessons" >/, '经验那块没藏');
  // 换了配方就收起
  p.run('keptFor = "#/recipe/other"; pageRecipe("c__s")');
  assert.equal(p.drawer.dataset.open, undefined);
});

test('「⋯」菜单：经验、让 AI 改下一版、让 AI 挑参考图、换造型（有别的造型时）', () => {
  const r = recipe(), p = page({ ...LIB0, recipes: [r] });
  p.run('pageRecipe("c__s")');
  const h = p.view.innerHTML, menu = h.slice(h.indexOf('class="head-menu-pop"'), h.indexOf('</details>', h.indexOf('class="head-menu-pop"')));
  assert.match(menu, /data-drawer="lessons">经验（1 条）/);
  assert.match(menu, /data-nextround[^>]*>让 AI 改下一版/);
  assert.match(menu, /data-askclaude="看看这个配方当前这一版（v2）的参考图[^"]*">让 AI 挑参考图/);
  assert.match(menu, /id="changelook"[^>]*>换造型/);
  // 让 AI 打分还在每一版出图的标题上
  assert.match(h, /data-aiscore=[^>]*>让 AI 打分（2 张）/);
});

test('参考图是一排小缩略图：「复制图片」「换一张」在图片的右键菜单里，不常显', () => {
  const r = recipe(), p = page({ ...LIB0, recipes: [r] });
  p.run('pageRecipe("c__s")');
  const h = p.view.innerHTML, refs = h.slice(h.indexOf('class="panel recipe-refs"'), h.indexOf('<h2>出图'));
  assert.equal((refs.match(/class="upload"/g) || []).length, 4);
  assert.doesNotMatch(refs, /data-copyimg/, '复制图片用右键菜单里的');
  assert.match(refs, /<span class="menu-acts" hidden><button class="btn" data-swap="图1"[^>]*>换一张/, '换一张收进右键菜单');
});
