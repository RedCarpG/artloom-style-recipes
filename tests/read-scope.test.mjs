// 「问 AI」只能读规定的地方：钩子（chat-hook.mjs）对 Read / Glob / Grep 判路径。直接喂钩子 JSON，不用真起 Claude
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers.mjs';

const HOOK = path.join(ROOT, 'app', 'chat-hook.mjs');
let tmp, data, ref, skill, outside, thumbs;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'read-scope-'));
  [data, ref, skill, outside] = ['data', 'ref', 'skills', 'outside'].map(n => path.join(tmp, n));
  thumbs = path.join(data, '.chat', 'thumbs');
  for (const d of [data, ref, skill, outside, thumbs, path.join(data, 'characters', 'A')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(data, 'characters', 'A', 'character.json'), '{}');
  fs.writeFileSync(path.join(ref, 'note.txt'), 'hi');
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '# s');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  // 数据文件夹里一个指到外面的目录联接（Windows 不用管理员）/ 符号链接
  fs.symlinkSync(outside, path.join(data, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function hook(tool, input, { blind = false, cwd = data } = {}) {
  const r = spawnSync(process.execPath, [HOOK, thumbs, ...(blind ? ['--blind'] : []), '--root', data, '--root', ref, '--root', skill],
    { input: JSON.stringify({ tool_name: tool, tool_input: input, cwd }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}
const read = (fp, o) => hook('Read', { file_path: fp }, o);
const denied = h => h?.permissionDecision === 'deny';

test('允许：数据文件夹（相对、绝对）、参考图文件夹、skill；Glob / Grep 不给 path 算当前目录', () => {
  assert.equal(read('characters/A/character.json'), null);
  assert.equal(read(path.join(data, 'characters', 'A', 'character.json')), null);
  assert.equal(read(path.join(ref, 'note.txt')), null);
  assert.equal(read(path.join(skill, 'SKILL.md').replace(/\\/g, '/')), null, '正斜杠');
  assert.equal(read('./characters/../characters/A/character.json'), null, '.. 没出去');
  assert.equal(hook('Glob', { pattern: '**/*.json' }), null);
  assert.equal(hook('Grep', { pattern: 'x' }), null);
  assert.equal(hook('Grep', { pattern: 'x', path: '' }), null);
  assert.equal(hook('Glob', { pattern: '*.txt', path: ref }), null);
  assert.equal(hook('Grep', { pattern: 'x', path: skill, glob: '*.md' }), null);
});

test('拒绝：数据文件夹外面的路径，原因说得清', () => {
  const h = read(path.join(outside, 'secret.txt'));
  assert.ok(denied(h));
  assert.match(h.permissionDecisionReason, /只能读/);
  assert.ok(denied(read(process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/hosts')));
  assert.ok(denied(read('~/.ssh/id_rsa')));
  assert.ok(denied(hook('Glob', { pattern: '*', path: outside })));
  assert.ok(denied(hook('Grep', { pattern: 'x', path: outside })));
  assert.ok(denied(read('')), '空路径');
  assert.ok(denied(read(tmp + path.sep + 'data-evil/x.txt')), '名字是 data 开头的兄弟文件夹不算');
});

test('拒绝：.. 绕出去、链接指到外面', () => {
  assert.ok(denied(read('../outside/secret.txt')));
  assert.ok(denied(read('characters/../../outside/secret.txt')));
  assert.ok(denied(read(data + '\\..\\outside\\secret.txt')));
  assert.ok(denied(read('link/secret.txt')), '目录联接 / 符号链接');
  assert.ok(denied(hook('Grep', { pattern: 'x', path: 'link' })));
  assert.ok(denied(hook('Glob', { pattern: '../outside/*' })));
  assert.ok(denied(hook('Glob', { pattern: '**/../../*' })));
  assert.ok(denied(hook('Glob', { pattern: path.join(outside, '*').replace(/\\/g, '/') })), 'pattern 写绝对路径');
  assert.ok(denied(hook('Glob', { pattern: '{/etc,C:/Windows}/*' })), '大括号里写路径');
  assert.ok(denied(hook('Grep', { pattern: 'x', glob: '../**' })));
});

test('::full：允许的照样换回原图，外面的拒绝；盲评仍拦 recipe.json', () => {
  const h = read('characters/A/character.json::full');
  assert.equal(h?.permissionDecision, 'allow');
  assert.equal(h.updatedInput.file_path, 'characters/A/character.json');
  assert.ok(denied(read(path.join(outside, 'secret.txt') + '::full')));
  assert.ok(denied(read('../outside/secret.txt::full')));
  assert.ok(denied(read('recipes/x/recipe.json', { blind: true })));
  assert.equal(read('recipes/x/recipe.json'), null);
});

test('Windows：盘符大小写、斜杠方向不同也认得；UNC、\\\\?\\、X:相对这些写法拒绝', { skip: process.platform !== 'win32' && '只在 Windows 上' }, () => {
  const fp = path.join(data, 'characters', 'A', 'character.json');
  const flip = fp[0] === fp[0].toUpperCase() ? fp[0].toLowerCase() : fp[0].toUpperCase();
  assert.equal(read(flip + fp.slice(1)), null, '盘符小写');
  assert.equal(read(fp.toUpperCase()), null, '整条大写');
  assert.equal(read(fp.replace(/\\/g, '/')), null);
  assert.ok(denied(read((flip + path.join(outside, 'secret.txt').slice(1)))));
  assert.ok(denied(read('\\\\?\\' + path.join(outside, 'secret.txt'))));
  assert.ok(denied(read('\\\\localhost\\' + outside[0] + '$' + outside.slice(2) + '\\secret.txt')));
  assert.ok(denied(read(outside[0] + ':secret.txt')));
  assert.ok(denied(read('\\Windows\\win.ini')));
});

test('钩子输入读不懂：退出码 2（Claude Code 当拒绝），不放行', () => {
  const r = spawnSync(process.execPath, [HOOK, thumbs, '--root', data], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 2);
});
