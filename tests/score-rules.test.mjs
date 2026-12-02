// 设定图打分细则（app/public/score-rules.js）：用 node:vm 直接跑页面脚本，不开浏览器
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, FIXTURE } from './helpers.mjs';

const ctx = {};
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'score-rules.js'), 'utf8'), ctx);
const { SheetRules } = ctx;
const cirra = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'character.json'), 'utf8'));
// 战斗装：fixture 里没有，照 data/ 里的角色卡摘两句（服装描述和提示词段里各写了一次左上臂的绷带）
const combat = { id: '战斗装', name: '战斗装', kind: 'outfit',
  outfit: '底层：白色方领露脐吊带，脖子上棕色皮革项圈配一条金色细链，左上臂缠白色绷带；黑色不对称破边短裙（右侧短、左侧垂下一长片，边缘是毛边和铆钉），腰上两道棕色皮带。盔甲是暗金属色，带雕花。',
  promptBlock: '白色方领露脐吊带，脖子上戴棕色皮革项圈和一条金色细链，左上臂缠白色绷带；黑色不对称破边短裙，腰上两道棕色皮带。' };

test('普通出图的细则一个字没改', () => {
  // Windows 上 git 签出成 CRLF，先统一成 LF 再算 hash
  const app = fs.readFileSync(path.join(ROOT, 'app', 'public', 'recipe.js'), 'utf8').replace(/\r\n/g, '\n');
  const rules = app.match(/const SCORE_RULES = `([\s\S]*?)`;/)[1];
  assert.equal(crypto.createHash('sha256').update(rules).digest('hex'), '8214f0d48b90497cb2dcd3cb7bc26cbaf8b7dfb45d92c1a48a827a2e5d00a0c3');
});

test('看用途认出是不是设定图', () => {
  const k = (purpose, use, runs) => SheetRules.kindOf({ purpose }, use ? { intent: { 用途: use } } : {}, runs);
  assert.equal(k('16:9 桌面壁纸'), null);
  assert.equal(k('16:9 桌面壁纸', '16:9 桌面壁纸，游戏英雄宣传海报的感觉'), null);
  assert.equal(k('三视图'), 'turnaround');
  assert.equal(k('角色设定', '战斗装全身三视图：正面、侧面、背面'), 'turnaround');
  assert.equal(k('素体三视图'), 'base-body', '素体优先');
  assert.equal(k('', '浅灰色美术人台'), 'base-body');
  assert.equal(k('表情差分'), 'expression');
  assert.equal(k('', '日常装头部三视图'), 'head-turnaround', '头部三视图不算全身三视图');
  assert.equal(k('头像三视图'), 'head-turnaround');
  assert.equal(k('', '', [{ op: 'head-turnaround' }]), 'head-turnaround');
  assert.equal(k('设定表'), 'sheet');
  assert.equal(k('三视图', '16:9 壁纸'), 'turnaround', '这一版的用途不是设定图时还看配方的用途');
  assert.equal(k('16:9 桌面壁纸', '', [{ op: 'fix-hand' }]), null, '修手不算');
  assert.equal(k('', '', [{ op: 'expression' }]), 'expression', '「表情差分」操作出的图算');
  assert.equal(k('Live2D 立绘'), 'live2d');
  assert.equal(k('', '日常装立绘，给 Live2D 拆图层'), 'live2d', '只写「立绘」也认');
  assert.equal(k('live2d 正面'), 'live2d');
  assert.equal(k('', '', [{ op: 'live2d' }]), 'live2d');
  assert.ok(SheetRules.KINDS.some(x => x.id === 'live2d' && x.name === 'Live2D 立绘'));
});

test('从角色卡里找出左右不对称的特征', () => {
  const look = combat;
  const list = SheetRules.asymTraits(cirra, look);
  const text = list.map(t => `${t.where}：${t.text}`).join('\n');
  assert.match(text, /标志：.*泪痣.*左眼下方/, '泪痣整条带上');
  assert.match(text, /画面右侧/, '括号里的画面方向也带上');
  assert.match(text, /左上臂缠白色绷带/);
  assert.match(text, /右侧短、左侧垂下一长片/, '括号里的顿号、逗号没有切断');
  assert.ok(!/头发：/.test(text), '没写左右的特征不列');
  assert.equal(list.filter(t => /左上臂/.test(t.text)).length, 1, '服装描述和提示词段重复的只列一次');
  assert.equal(SheetRules.asymTraits({ traits: [{ part: '脸', text: '左右对称的脸' }] }, null).length, 0, '「左右对称」不算');
});

test('设定图细则：三视图、素体、表情差分各有自己的要点', () => {
  const look = combat;
  const t = SheetRules.rulesText('turnaround', cirra, look);
  assert.match(t, /第 1 条（人体结构和封顶）、第 5 条（改过的图）照旧/);
  assert.match(t, /视图对照/);
  assert.match(t, /头身比/);
  assert.match(t, /左右核对/);
  assert.match(t, /正面视图里，角色的左边在画面右边/);
  assert.match(t, /泪痣/);
  assert.match(t, /画反了 → 总分最多 6/);
  assert.match(t, /「视图」「左右」两栏/);

  const b = SheetRules.rulesText('base-body', cirra, look);
  assert.match(b, /画成了人偶、衣服宽松看不清身材.*总分最多 3/);
  assert.match(b, /合身的基础训练服/);
  assert.match(b, /素体不看衣服/);

  const e = SheetRules.rulesText('expression', cirra, null);
  assert.match(e, /各格对照/);
  assert.ok(!/视图对照/.test(e));
  assert.ok(!/绷带/.test(e), '没给造型就不列服装里的左右');

  const h = SheetRules.rulesText('head-turnaround', cirra, look);
  assert.match(h, /这一版是头部三视图/);
  assert.match(h, /后脑的头发怎么走/);
  assert.match(h, /发饰、耳饰/);
  assert.match(h, /泪痣/, '左右核对照样列');
  assert.match(h, /表情不一样 → 总分最多 7/);
  assert.match(h, /衣服只看领口/);
  assert.ok(!/头身比/.test(h), '头部不数头身比');

  const l2 = SheetRules.rulesText('live2d', cirra, look);
  assert.match(l2, /这一版是Live2D 立绘/);
  assert.match(l2, /拆图层对照/);
  assert.match(l2, /A 字站姿/);
  assert.match(l2, /头发没飘到身体前面/);
  assert.match(l2, /纯白，没有投影/);
  assert.match(l2, /不是 A 字站姿.*总分最多 5/);
  assert.match(l2, /有遮挡.*总分最多 6；两处以上 → 最多 4/);
  assert.match(l2, /泪痣/, '左右核对照样列');
  assert.match(l2, /「拆图层」「左右」两栏/);
  assert.ok(!/视图对照|头身比/.test(l2), '只有一个视图，不比几个视图');

  assert.match(SheetRules.rulesText('turnaround', { traits: [] }, null), /角色卡里没写左右不对称的特征/);
  assert.equal(SheetRules.rulesText(null, cirra, look), '');
});
