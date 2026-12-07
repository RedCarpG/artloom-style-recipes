// 「问 AI」面板的宽度：左边缘拖宽、「放大 / 还原」，记在本机浏览器；页面让位、配方抽屉跟着 --chat-w 走。
// 真拖、真放大在本机预览里看（见 PR）；这里查写法别被改回固定宽度。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';

const css = fs.readFileSync(path.join(ROOT, 'app', 'public', 'style.css'), 'utf8');
const js = fs.readFileSync(path.join(ROOT, 'app', 'public', 'chat.js'), 'utf8');

test('面板、页面让位、抽屉都跟着 --chat-w，不写死 460', () => {
  assert.match(css, /#chat \{[^}]*width: min\(var\(--chat-w, 460px\), 100vw\)/);
  assert.match(css, /body\.chat-open main \{ margin-right: var\(--chat-w, 460px\); \}/);
  assert.match(css, /body\.chat-open \.rdrawer \{ right: var\(--chat-w, 460px\); \}/);
  assert.doesNotMatch(css, /(margin-right|right): (460|980)px/, '让位的宽度不能再写死');
  // 让位不做动画（会闪）：main 上不加 transition
  assert.doesNotMatch(css, /main \{[^}]*transition/);
  // 窄窗口照旧占满宽，不拖、不放大
  assert.match(css, /@media \(max-width: 600px\) \{ #chat \{ width: 100vw; \} \.chat-resize, #chat-max \{ display: none; \} \}/);
});

test('拖宽、放大：有上下限，记在本机浏览器', () => {
  assert.match(js, /const CHAT_W = \{ def: 460, min: 360, maxFrac: 0\.7/);
  assert.match(js, /aiPrefs\.set\('chatWidth'/);
  assert.match(js, /aiPrefs\.set\('chatMax'/);
  assert.match(js, /setProperty\('--chat-w'/);
  assert.match(js, /class="chat-resize" role="separator"[^>]*tabindex="0"/, '把手能用键盘');
  assert.match(js, /id="chat-max"/);
});
