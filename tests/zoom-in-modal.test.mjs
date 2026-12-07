// 对话框里的图点了要能放大：用 ArtLoom 自己的看图器（叠在对话框上面一层），不是「新标签页里看原图」的链接
// （在 Edge 的应用窗口里新标签页看不到，点了像没反应）。页面脚本没有 DOM 可跑，这里查写法，真点一下的验证见 PR。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, pageJs } from './helpers.mjs';

const js = n => fs.readFileSync(path.join(ROOT, 'app', 'public', n), 'utf8').replace(/\r\n/g, '\n');

test('页面里没有包着图的「新标签页打开」链接（图要用 data-zoom 放大）', () => {
  const bad = pageJs().match(/<a [^>]*target="_blank"[^>]*>\s*<img[^>]*>/g) || [];
  assert.deepEqual(bad, []);
});

test('生成设定图的窗口：参考图、出好的图都带 data-zoom，各自一组左右切换', () => {
  const s = js('sheets.js');
  assert.match(s, /<div class="sheet-refs" data-zoomset>[^\n]*<img src="\$\{thumbUrl\(r\.file\)\}" data-zoom="\$\{dataUrl\(r\.file\)\}"/);
  assert.match(s, /<div class="sheet-results" data-zoomset>[^\n]*<img src="\$\{dataUrl\(f\)\}" data-zoom="\$\{dataUrl\(f\)\}"/);
});

test('对话框里的图点了开在叠上去的看图层，不冲掉下面的对话框', () => {
  const img = js('images.js'), app = js('app.js');
  // 叠的那一层是另一个 <dialog>，showImage 先选开在哪
  assert.match(img, /const viewerLayer = document\.createElement\('dialog'\)/);
  assert.match(img, /function showImage\([^)]*\) \{\n  const dlg = viewerDialog\(\);/);
  const body = img.slice(img.indexOf('function showImage('), img.indexOf('\n}\n', img.indexOf('function showImage(')));
  assert.ok(!/\bmodal\b/.test(body), 'showImage 里不再直接写 modal（会冲掉生成窗口）');
  // 全局点击：对话框里的 data-zoom 要接住，不能直接 return
  assert.match(app, /if \(modal\.contains\(t\) \|\| viewerLayer\.contains\(t\)\) \{\n\s+if \(t\.dataset\.zoom && !t\.closest\('\.viewer'\)\)/);
  // 左右切换只在同一个对话框、同一组里
  assert.match(img, /const root = modal\.contains\(el\) \? \(el\.closest\('\[data-zoomset\]'\) \|\| modal\) : document;/);
});

test('对话框、大图开着时弹的表单（如右键「新建转换配方…」）叠在上面一层，不冲掉下面的窗口', () => {
  const core = js('core.js'), img = js('images.js'), conv = js('convert.js');
  assert.match(core, /formLayer = document\.createElement\('dialog'\);/);
  const body = core.slice(core.indexOf('function askForm('), core.indexOf('\n}\n', core.indexOf('function askForm(')));
  assert.match(body, /const dlg = formLayerOpen\(\) \|\| anyDialogOpen\(\) \? getFormLayer\(\) : modal;/);
  assert.ok(!/\bmodal\.(innerHTML|showModal|onclose)/.test(body), 'askForm 里不再直接写 modal');
  // 取消按钮（data-close）和点背景要能关掉叠的那层
  assert.match(core, /formLayer\.addEventListener\('click', e => \{ if \(e\.target === formLayer \|\| e\.target\.closest\('\[data-close\]'\)\) formLayer\.close\(\); \}\);/);
  // 表单开着时，下面大图的方向键、打分、F、C 快捷键不动
  assert.equal((img.match(/formLayerOpen\(\)/g) || []).length, 3);
  // 从对话框里新建转换配方：不跳页，留在原来的窗口
  assert.match(conv, /if \(!anyDialogOpen\(\)\) location\.hash = `#\/recipe\/\$\{encodeURIComponent\(r\.id\)\}`;/);
});
