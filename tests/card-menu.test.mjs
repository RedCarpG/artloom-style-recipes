// 卡片上不放删除按钮：都在「⋯」里，标着 data-danger（菜单里排最后、红字）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(new URL('../app/public/' + f, import.meta.url), 'utf8');

test('出图卡、转换结果卡、参考图、草稿、造型行：删除都收在「⋯」里', () => {
  for (const [f, attr, n = 1] of [['recipe.js', 'data-del'], ['convert.js', 'data-del'], ['character.js', 'data-refdel'], ['character.js', 'data-dellook'], ['drafts.js', 'data-draftdel', 2]]) { // 角色页、作品页的格子各一处
    const lines = read(f).split('\n').filter(l => l.includes(attr + '="'));
    assert.equal(lines.length, n, `${f} 里 ${attr} 有 ${n} 处`);
    for (const l of lines) assert.match(l, new RegExp(`<button[^>]*data-danger ${attr}=`), `${f} 的 ${attr} 标着 data-danger`);
  }
  assert.doesNotMatch(read('images.js'), /trashBtn/);
});
test('造型行的小缩略图不挂悬停按钮（会飘到行尾压住「⋯」）', () => {
  assert.match(read('images.js'), /:not\(\.look-thumb\)/);
});
