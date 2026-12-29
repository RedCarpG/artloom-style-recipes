// 「其他写法」替换段拼成完整提示词（app/public/variant-prompt.js）：用 node:vm 直接跑页面脚本
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ctx = {};
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'variant-prompt.js'), 'utf8') + '\nthis.VP = VariantPrompt;', ctx);
const { compose } = ctx.VP;

const MAIN = '画图1和图2中的女性角色。\n\n角色：银白长发。\n\n画面：便利店门口，捧着咖啡。\n\n风格：厚涂。\n\n不要水彩。';

test('「整段替换主提示词里的「画面：」那一段」：只换那一段，前后原样', () => {
  const c = compose(MAIN, { label: '场景B（斑马线回头）：整段替换主提示词里的「画面：」那一段', text: '画面：斑马线上回头。' });
  assert.equal(c.prompt, '画图1和图2中的女性角色。\n\n角色：银白长发。\n\n画面：斑马线上回头。\n\n风格：厚涂。\n\n不要水彩。');
  assert.equal(c.replaced, '画面：便利店门口，捧着咖啡。');
});

test('「整段替换“构图：”到“……。”」：从开头换到写明的结尾（含），可以跨段', () => {
  const main = '开头。\n构图：低机位。动作：抬手。冰雾层次。\n风格：厚涂。';
  const c = compose(main, { label: '视角B：俯拍。整段替换主提示词里的“构图：”到“冰雾层次。”', text: '构图：俯拍。动作：后仰。冰雾层次。' });
  assert.equal(c.prompt, '开头。\n构图：俯拍。动作：后仰。冰雾层次。\n风格：厚涂。');
});

test('说明里没写换哪段：替换段以「xx：」开头就换主提示词里 xx： 那一段', () => {
  const c = compose(MAIN, { label: '动作B', text: '画面：坐在台阶上。' });
  assert.match(c.prompt, /画面：坐在台阶上。\n\n风格/);
});

test('拼不出来就报原因，不瞎拼', () => {
  assert.match(compose(MAIN, { label: '构图B：整段替换“构图：”到“完。”', text: '构图：新的。' }).error, /找不到「构图：」/);
  assert.match(compose('构图：旧的。\n风格。', { label: '整段替换“构图：”到“没有这句。”', text: '构图：新的。' }).error, /找不到「没有这句。」/);
  assert.match(compose(MAIN, { label: '可选：加招牌道具', text: '加一把冰剑' }).error, /未填写换主提示词的哪一段/);
  assert.ok(compose(MAIN, { label: '场景B', text: '' }).error);
});
