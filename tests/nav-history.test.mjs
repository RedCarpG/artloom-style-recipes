// 顶栏的「后退」「前进」（app/public/nav-history.js）：用 node:vm 跑页面脚本，假的 document、history、navigation，不开浏览器。
// 按钮就是 history.back()/forward()；有 Navigation API 时按 canGoBack/canGoForward 变灰，没有就保持能点；
// 滚动位置记进当前这条历史（切了页就不记到新的一条上），savedScroll() 读回来给 app.js 切页时用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, PAGE_SCRIPTS, pageJs } from './helpers.mjs';

const SRC = fs.readFileSync(path.join(ROOT, 'app', 'public', 'nav-history.js'), 'utf8');

function load({ navigation } = {}) {
  const els = { 'hist-back': { disabled: false, title: '' }, 'hist-fwd': { disabled: false, title: '' } };
  const calls = [], timers = [], listeners = {};
  const history = {
    state: null, scrollRestoration: 'auto',
    back: () => calls.push('back'), forward: () => calls.push('forward'),
    replaceState(s) { this.state = s; calls.push('replace'); },
  };
  const ctx = {
    document: { getElementById: id => els[id] || null },
    history, location: { hash: '#/' }, scrollY: 0, Number, Math, console,
    setTimeout: f => { timers.push(f); return timers.length; }, clearTimeout: () => {},
    addEventListener: (t, f) => (listeners[t] = f),
  };
  if (navigation) ctx.navigation = navigation;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { ctx, els, calls, timers, listeners, history };
}

test('按钮点了就是 history.back() / forward()，SVG 图标装上', () => {
  const { els, calls } = load();
  els['hist-back'].onclick();
  els['hist-fwd'].onclick();
  assert.deepEqual(calls, ['back', 'forward']);
  assert.match(els['hist-back'].innerHTML, /<svg/);
});

test('没有 Navigation API：两个都保持能点，提示写快捷键', () => {
  const { els } = load();
  assert.equal(els['hist-back'].disabled, false);
  assert.equal(els['hist-fwd'].disabled, false);
  assert.equal(els['hist-back'].title, '后退（Alt+←）');
  assert.equal(els['hist-fwd'].title, '前进（Alt+→）');
});

test('有 Navigation API：没得退、没得进就变灰，切页后跟着变', () => {
  let onChange;
  const navigation = { canGoBack: false, canGoForward: false, addEventListener: (t, f) => { if (t === 'currententrychange') onChange = f; } };
  const { els } = load({ navigation });
  assert.equal(els['hist-back'].disabled, true);
  assert.equal(els['hist-fwd'].disabled, true);
  assert.match(els['hist-back'].title, /后退（Alt\+←） · 没有上一页/);
  navigation.canGoBack = true;
  onChange();
  assert.equal(els['hist-back'].disabled, false);
  assert.equal(els['hist-back'].title, '后退（Alt+←）');
  assert.equal(els['hist-fwd'].disabled, true);
});

test('滚动位置记进这一条历史；停下来之前切了页就不记', () => {
  const { ctx, listeners, timers, history } = load();
  assert.equal(history.scrollRestoration, 'manual');
  assert.equal(vm.runInContext('savedScroll()', ctx), 0);
  ctx.scrollY = 420;
  listeners.scroll();
  timers.at(-1)();
  assert.equal(history.state.y, 420);
  assert.equal(vm.runInContext('savedScroll()', ctx), 420);
  // 滚了一下就点了别的页：计时到了也不往新的一条上写
  history.state = null;
  ctx.scrollY = 900;
  listeners.scroll();
  ctx.location.hash = '#/characters';
  timers.at(-1)();
  assert.equal(history.state, null);
  assert.equal(vm.runInContext('savedScroll()', ctx), 0);
});

test('页面加载了它，顶栏有两个按钮，切页用记下的位置', () => {
  const scripts = PAGE_SCRIPTS();
  assert.ok(scripts.includes('nav-history.js'));
  assert.ok(scripts.indexOf('nav-history.js') < scripts.indexOf('app.js'), 'app.js 用到 savedScroll，要排在它前面');
  const html = fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8');
  assert.match(html, /id="hist-back"[^>]*title="后退（Alt\+←）"/);
  assert.match(html, /id="hist-fwd"[^>]*title="前进（Alt\+→）"/);
  assert.match(pageJs(), /scrollTo\(0, savedScroll\(\)\)/);
});
