// 页面脚本的字符串、模板字符串里，单个「\」后面直接跟字母（Windows 路径写成 `tools\setup.ps1`）会被当成转义吃掉，
// 页面上显示成 toolssetup.ps1。\n \t \u \x 这类真转义、\\ 不算。正则、注释里的不管。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';

const REAL = new Set('nrtbfvux'.split(''));
const KW = /(?:^|[^\w$.])(?:return|typeof|case|do|else|in|of|new|delete|void|throw|instanceof|yield|await)$/;
// 很小的词法扫描：分出注释、字符串、模板字符串（含 ${} 嵌套）、正则，只看字符串和模板里的转义
function badEscapes(src) {
  const out = [];
  let i = 0, last = ''; // last：上一个有意义的字符（判断「/」是除号还是正则开头）
  const stack = []; // 模板里每层 ${ 里面又开了几个 {
  const line = k => src.slice(0, k).split('\n').length;
  // 从 from 扫到字符串结束；q 是 ' " 或 `；模板遇到 ${ 返回 { at, open: true }
  const scanStr = (q, from) => {
    let k = from;
    while (k < src.length) {
      const c = src[k];
      if (c === '\\') {
        const n = src[k + 1];
        if (/[A-Za-z]/.test(n) && !REAL.has(n)) out.push(`${line(k)}: ${src.slice(Math.max(0, k - 20), k + 12).replace(/\s+/g, ' ')}`);
        k += 2; continue;
      }
      if (c === q) return { at: k + 1 };
      if (q === '`' && c === '$' && src[k + 1] === '{') return { at: k + 2, open: true };
      k++;
    }
    return { at: k };
  };
  const afterStr = r => { i = r.at; last = 'a'; if (r.open) { stack.push(0); last = '('; } };
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '/' && n === '*') { i = src.indexOf('*/', i + 2) + 2; if (i < 2) break; continue; }
    if (c === '\'' || c === '"' || c === '`') { afterStr(scanStr(c, i + 1)); continue; }
    if (c === '/') {
      const before = src.slice(Math.max(0, i - 12), i).replace(/\s+$/, '');
      if (!last || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) || KW.test(before)) { // 正则：跳到结尾的 /
        let k = i + 1, cls = false;
        while (k < src.length && src[k] !== '\n') {
          const d = src[k];
          if (d === '\\') { k += 2; continue; }
          if (d === '[') cls = true; else if (d === ']') cls = false; else if (d === '/' && !cls) break;
          k++;
        }
        i = k + 1; last = 'a'; continue;
      }
    }
    if (stack.length && c === '{') stack[stack.length - 1]++;
    if (stack.length && c === '}') {
      if (stack[stack.length - 1] === 0) { stack.pop(); afterStr(scanStr('`', i + 1)); continue; }
      stack[stack.length - 1]--;
    }
    if (!/\s/.test(c)) last = /[\w$]/.test(c) ? 'a' : c;
    i++;
  }
  return out;
}

test('扫描器自己：认出路径里的单个反斜杠，放过真转义、正则、注释', () => {
  assert.equal(badEscapes('const a = `${h}\\ComfyUI\\models`;').length, 2);
  assert.equal(badEscapes("x = '<code>tools\\setup.ps1</code>';").length, 1);
  assert.equal(badEscapes('x = `a ${f(`b\\Cd`)} e`;').length, 1);
  assert.deepEqual(badEscapes('a = "x\\ny\\t\\u00e9\\\\C"; b = /\\d+\\s/.test(s); // \\C 注释\nc = `${ {a: 1}.a }\\n`; d = 4 / 2 / 1;'), []);
});

test('模型页「ComfyUI 位置」：模型文件夹按 home 的分隔符拼', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app', 'public', 'models.js'), 'utf8');
  const def = src.match(/^const comfyModelsDir = .*;$/m)[0];
  const f = new Function(`${def} return comfyModelsDir;`)();
  assert.equal(f('E:\\AI\\Comfy'), 'E:\\AI\\Comfy\\ComfyUI\\models');
  assert.equal(f('E:\\Tools\\Comfy\\'), 'E:\\Tools\\Comfy\\ComfyUI\\models');
  assert.equal(f('/opt/comfy'), '/opt/comfy/ComfyUI/models');
  assert.equal(f('E:/AI/Comfy'), 'E:/AI/Comfy/ComfyUI/models');
});

test('页面脚本的字符串里没有被吃掉的反斜杠（Windows 路径要写 \\\\）', () => {
  const dir = path.join(ROOT, 'app', 'public');
  const bad = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) for (const b of badEscapes(fs.readFileSync(path.join(dir, f), 'utf8'))) bad.push(`${f}:${b}`);
  assert.deepEqual(bad, []);
});
