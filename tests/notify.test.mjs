// 出图完成提醒（app/public/notify.js）：用 node:vm 跑页面脚本，假的 document、Notification、localStorage，不开浏览器。
// 页面不在前台才提醒：标题前加「✓ 出好了 · 」（几件计数），回到前台恢复；有 Notification 就弹系统通知，点了拉回窗口、跳过去；
// 弹不了通知的（浏览器阻止、没有 Notification、嵌在别的软件里）在页面里放提醒卡；演示版只改标题。各处出图完成的地方都接上了。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, PAGE_SCRIPTS } from './helpers.mjs';

const pub = f => fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8');
const NOTIFY = pub('notify.js');

// perm：'granted' | 'default' | 'denied' | null（没有 Notification）；answer：requestPermission 回什么
function load({ perm = 'granted', answer = 'granted', demo = false, hidden = true, focused = false, framed = false, stored = {} } = {}) {
  const shown = [], asked = [], listeners = { window: {}, document: {} };
  const store = { ...stored };
  const document = {
    title: 'ArtLoom', hidden,
    hasFocus: () => focused,
    addEventListener: (t, f) => (listeners.document[t] = f),
  };
  let focusCalls = 0;
  const ctx = {
    document, console, Promise, String, Object, JSON, encodeURIComponent,
    DEMO: demo, pageUnseen: () => false, seen: [],
    api: (m, u) => { ctx.seen.push(decodeURIComponent(u.split('/')[3])); return Promise.resolve(); },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => (store[k] = String(v)) },
    location: { hash: '#/', host: 'localhost:17567' },
    modal: { open: false },
    ui: { version: {} },
    LIB: { recipes: [{ id: 'cirra__wc', name: 'Cirra × 水彩' }] },
    byId: (list, id) => list.find(x => x.id === id),
    recipeName: r => r.name,
    render: () => { ctx.rendered = (ctx.rendered || 0) + 1; },
  };
  ctx.window = ctx;
  ctx.addEventListener = (t, f) => (listeners.window[t] = f);
  ctx.focus = () => { focusCalls++; };
  if (perm) {
    ctx.Notification = class {
      constructor(title, opts) { this.title = title; this.opts = opts; this.closed = false; shown.push(this); }
      close() { this.closed = true; }
      static requestPermission() { asked.push(1); ctx.Notification.permission = answer; return Promise.resolve(answer); }
    };
    ctx.Notification.permission = perm;
  }
  ctx.top = framed ? {} : ctx;
  vm.createContext(ctx);
  // 顶层的 const 不挂在全局对象上，结尾交出来
  vm.runInContext(NOTIFY + '\n;Object.assign(globalThis, { notifyOn, setNotifyOn, notifyPerm, notifyWay, notices });\nnoticePaint = () => {};', ctx, { filename: 'notify.js' });
  const back = () => { document.hidden = false; listeners.window.focus?.(); };
  return { ctx, document, shown, asked, store, back, focusCalls: () => focusCalls, listeners };
}
const tick = () => new Promise(r => setTimeout(r, 0));

test('页面在前台：什么都不做', () => {
  const t = load({ hidden: false, focused: true });
  t.ctx.notifyDone({ ok: true, text: '出好 2 张' });
  assert.equal(t.document.title, 'ArtLoom');
  assert.equal(t.shown.length, 0);
});

test('页面隐藏：标题加「✓ 出好了 · 」，多件计数，失败另算；回到前台恢复', () => {
  const t = load();
  t.ctx.notifyDone({ ok: true, text: '出好 2 张' });
  assert.equal(t.document.title, '✓ 已完成 · ArtLoom');
  t.ctx.notifyDone({ ok: true, text: '转好了' });
  t.ctx.notifyDone({ ok: true, text: '出好 1 张' });
  assert.equal(t.document.title, '✓ 完成 3 件 · ArtLoom');
  t.ctx.notifyDone({ ok: false, text: '没出成：显存不够' });
  assert.equal(t.document.title, '✗ 出图失败 1 件 · ✓ 完成 3 件 · ArtLoom');
  t.back();
  assert.equal(t.document.title, 'ArtLoom');
  // 只失败一件
  t.document.hidden = true;
  t.ctx.notifyDone({ ok: false, text: '没出成' });
  assert.equal(t.document.title, '✗ 出图失败 · ArtLoom');
  // visibilitychange 回来、但窗口没焦点：不恢复（任务栏上还看得到）；有焦点才恢复
  t.document.hidden = false;
  t.listeners.document.visibilitychange();
  assert.equal(t.document.title, '✗ 出图失败 · ArtLoom');
  t.document.hasFocus = () => true;
  t.listeners.document.visibilitychange();
  assert.equal(t.document.title, 'ArtLoom');
});

test('窗口没焦点（没隐藏）也算不在前台', () => {
  const t = load({ hidden: false, focused: false });
  t.ctx.notifyDone({ ok: true, text: '出好 1 张' });
  assert.equal(t.document.title, '✓ 已完成 · ArtLoom');
});

test('系统通知：标题是那句话、正文是在哪；点了拉回窗口、切到那一版、跳到配方页', () => {
  const t = load();
  t.ctx.notifyDone({ ok: true, text: '出好 2 张', where: t.ctx.recipeWhere('cirra__wc', 'v3'), recipe: 'cirra__wc', version: 'v3' });
  assert.equal(t.shown.length, 1);
  assert.equal(t.shown[0].title, '出好 2 张');
  assert.equal(t.shown[0].opts.body, 'Cirra × 水彩 · v3');
  t.shown[0].onclick();
  assert.equal(t.focusCalls(), 1);
  assert.equal(t.shown[0].closed, true);
  assert.equal(t.ctx.ui.version.cirra__wc, 'v3');
  assert.equal(t.ctx.location.hash, '#/recipe/cirra__wc');
  // 已经在这一页：不改地址，重画（切到那一版）
  t.ctx.notifyDone({ ok: false, text: '没出成：显存不够', recipe: 'cirra__wc', version: 'v4' });
  t.shown[1].onclick();
  assert.equal(t.ctx.ui.version.cirra__wc, 'v4');
  assert.equal(t.ctx.rendered, 1);
  // 给了 href 就跳 href；有对话框开着不跳
  t.ctx.notifyDone({ ok: true, text: '试跑出好了', href: '#/model/qwen' });
  t.ctx.modal.open = true;
  t.shown[2].onclick();
  assert.equal(t.ctx.location.hash, '#/recipe/cirra__wc');
  t.ctx.modal.open = false;
  t.shown[2].onclick();
  assert.equal(t.ctx.location.hash, '#/model/qwen');
});

test('授权：打开页面时不问；第一次要通知时才问，同意了就弹', async () => {
  const t = load({ perm: 'default', answer: 'granted' });
  assert.equal(t.asked.length, 0, '加载时不问');
  t.ctx.notifyDone({ ok: true, text: '出好 1 张' });
  assert.equal(t.asked.length, 1);
  await tick(); await tick();
  assert.equal(t.shown.length, 1);
});

test('授权：拒绝了不弹也不再问，标题照改', async () => {
  const t = load({ perm: 'default', answer: 'denied' });
  t.ctx.notifyDone({ ok: true, text: '出好 1 张' });
  await tick(); await tick();
  assert.equal(t.shown.length, 0);
  t.ctx.notifyDone({ ok: true, text: '出好 1 张' });
  assert.equal(t.asked.length, 1, '拒绝过不再问');
  assert.equal(t.document.title, '✓ 完成 2 件 · ArtLoom');
  assert.equal(t.ctx.notifyPerm(), 'denied');
  assert.equal(t.ctx.notifyWay(), 'blocked');
  assert.equal(t.ctx.notices.list.length, 2, '改在页面里提醒');
});

test('用哪种方式提醒：嵌在别的软件里被拒的只能在页面里，没有可改的地方；能弹的照常弹，弹失败了退回页面里', () => {
  assert.equal(load({ perm: 'denied', framed: true }).ctx.notifyWay(), 'page');
  assert.equal(load({ perm: null }).ctx.notifyWay(), 'page');
  const t = load();
  assert.equal(t.ctx.notifyWay(), 'sys');
  t.ctx.notifyDone({ ok: true, text: '出好 1 张', job: 'draw:1' });
  t.ctx.notifyDone({ ok: true, text: '出好 1 张', job: 'draw:1' });
  assert.equal(t.shown.length, 1, '同一个任务只提醒一次');
  assert.equal(t.ctx.notices.list.length, 0, '弹得了就不放卡');
  assert.deepEqual(t.ctx.seen, ['draw:1'], '弹过了：告诉后台，别的软件不用再提醒');
  const u = load({ perm: 'denied', framed: true });
  u.ctx.notifyDone({ ok: true, text: '出好 1 张', job: 'draw:2' });
  assert.deepEqual(u.ctx.seen, [], '弹不了：留给别的软件提醒');
  const v = load({ hidden: false, focused: true });
  v.ctx.notifyDone({ ok: true, text: '出好 1 张', job: 'draw:3' });
  assert.deepEqual(v.ctx.seen, ['draw:3'], '正看着页面');
  t.shown[0].onerror();
  assert.equal(t.ctx.notices.list.length, 1);
});

test('演示版、没有 Notification：改标题，不问授权；演示版不放提醒卡', () => {
  for (const opts of [{ demo: true, perm: 'default' }, { perm: null }]) {
    const t = load(opts);
    t.ctx.notifyDone({ ok: true, text: '出好 1 张' });
    assert.equal(t.document.title, '✓ 已完成 · ArtLoom');
    assert.equal(t.asked.length, 0);
    assert.equal(t.shown.length, 0);
    assert.equal(t.ctx.notifyPerm(), 'unsupported');
    assert.equal(t.ctx.notices.list.length, opts.demo ? 0 : 1);
  }
});

test('开关关了：标题和通知都不做；开关默认开，存在 localStorage', () => {
  const t = load({ stored: { notifyDone: '0' } });
  assert.equal(t.ctx.notifyOn(), false);
  t.ctx.notifyDone({ ok: true, text: '出好 1 张' });
  assert.equal(t.document.title, 'ArtLoom');
  assert.equal(t.shown.length, 0);
  t.ctx.setNotifyOn(true);
  assert.equal(t.store.notifyDone, '1');
  assert.equal(load().ctx.notifyOn(), true, '没存过 = 开');
});

test('notify.js 排在 core.js 后面、settings.js 前面，app.js 开头登记了', () => {
  const s = PAGE_SCRIPTS();
  assert.ok(s.indexOf('notify.js') > s.indexOf('core.js'), '用到 core.js 的 DEMO');
  assert.ok(s.indexOf('notify.js') < s.indexOf('settings.js'));
  assert.match(pub('app.js').split("'use strict'")[0], /notify\.js/);
});

test('各处出图完成的地方都接上了 notifyDone，设置里有「出图完成时提醒」', () => {
  const count = f => (pub(f).match(/notifyDone\(/g) || []).length;
  assert.ok(count('recipe-draw.js') >= 3, 'ComfyUI 出图（含修手修脸）、即梦出好、即梦没出成');
  assert.ok(count('convert.js') >= 5, '转换、重试、送去转换、批量重转');
  assert.ok(count('models.js') >= 1, '工作流试跑');
  assert.ok(count('sheets.js') >= 2, '设定图「生成…」出好、没出成');
  assert.match(pub('region.js'), /const tell = \(ok, text, job = ''\) => notifyDone\(/, '局部重绘：出好、没出成都走 tell');
  assert.ok((pub('region.js').match(/\btell\((true|false)/g) || []).length >= 3, '局部重绘：本机贴回好了、在线出好了、没出成');
  assert.ok(count('create.js') >= 2, '创作页：单件、一组对比');
  assert.ok(count('chat-draw.js') >= 1, '问 AI 里出的图');
  assert.match(pub('settings.js'), /出图完成时提醒/);
});
