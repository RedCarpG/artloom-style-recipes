// 参考图的图类：按说明认（views.mjs）；整理文件名时，文件名和说明方向对不上的按说明改
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './helpers.mjs';
import { viewFromNote, fixViewByNote, VIEW_TAGS } from '../app/views.mjs';

test('从说明认图类（用的是 data/ 里 Cirra 参考图的真实说明）', () => {
  const cases = [
    ['半身，看服装', 'halfbody'],
    ['脸部特写，看五官', 'portrait-front'],
    ['全身，斜侧面，不穿外套；看靴子、腿侧口袋和腿带', 'fullbody-45'],
    ['全身背面；看发尾的蓝色渐变和裤子后面的样子', 'fullbody-back'],
    ['全身正面（2K），不穿外套；看整体比例和服装细节', 'fullbody-front'],
    ['全身正侧面（朝画面左）；看身形侧面和靴子', 'fullbody-side'],
    ['头像三视图：正面、斜侧、侧面；看五官、泪痣、耳饰、挑染位置', 'head-turnaround'],
    ['头部三视图（冬装）：正面、四分之三侧、正侧面朝画面左、背面', 'head-turnaround'],
    ['头像，斜侧 45 度；看脸型、鼻子、泪痣位置', 'portrait-45'],
    ['头像，正侧面（朝画面左）；看侧脸轮廓、耳饰', 'portrait-side'],
    ['全身正面，战斗装的底层：白色露脐吊带 + 黑色破边裙 + 长靴', 'fullbody-front'],
    ['Live2D 立绘（日常装）：正面全身，A 字站姿，手离开身体，头发不挡身体，白底无投影', 'live2d-front'],
    ['拼好的设定表（日常装）：头部、全身、色板', 'character-sheet'],
    ['设定表：正面、侧面、局部特写', 'sheet'],
    ['', null],
    ['看看就好', null],
  ];
  for (const [note, view] of cases) assert.equal(viewFromNote(note), view, note);
  for (const [, view] of cases) if (view) assert.equal(typeof VIEW_TAGS[view], 'string', view);
});

test('整理文件名：同一类里方向对不上才按说明改，不同类的不改', () => {
  assert.equal(fixViewByNote('fullbody-back', '全身正面，底层 + 双肩肩甲'), 'fullbody-front', '文件名写 back、说明写正面');
  assert.equal(fixViewByNote('scene', '半身，侧面，穿外套'), 'scene', '场景图说明写半身：不改');
  assert.equal(fixViewByNote('portrait-front', '头像，斜侧 45 度'), 'portrait-45');
  assert.equal(fixViewByNote('fullbody-front', '全身正面'), 'fullbody-front');
  assert.equal(fixViewByNote('fullbody-back', ''), 'fullbody-back', '没写说明：照文件名');
  assert.equal(fixViewByNote(null, '全身正面'), null, '文件名认不出的不在这里管');
});

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

test('「整理文件名」的清单里，名字写着 back 的正面图会改成 front', async () => {
  // 临时目录里放一张战斗装的图：文件名写 back，说明写「全身正面」（和真实数据里那五张一样）
  const dir = path.join(srv.data, 'characters', 'Cirra');
  const cp = path.join(dir, 'character.json');
  const c = JSON.parse(fs.readFileSync(cp, 'utf8'));
  c.looks.push({ id: '战斗装', name: '战斗装', kind: 'outfit', folder: '02-combat', outfit: '', promptBlock: '', pitfalls: [] });
  fs.mkdirSync(path.join(dir, 'refs', '02-combat'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'refs', 'cirra_shared_portrait-front.png'), path.join(dir, 'refs', '02-combat', 'cirra_combat_fullbody-back.png'));
  c.refs.push({ file: 'refs/02-combat/cirra_combat_fullbody-back.png', note: '全身正面，战斗装的底层', look: '战斗装' });
  fs.writeFileSync(cp, JSON.stringify(c));
  const r = await srv.api('GET', '/api/characters/Cirra/rename-plan');
  assert.equal(r.status, 200, r.text);
  const f = r.json.files.find(x => x.from === 'refs/02-combat/cirra_combat_fullbody-back.png');
  assert.ok(f, '在清单里：' + JSON.stringify(r.json.files));
  assert.match(f.to, /fullbody-front/);
  // 本来就对的图不在清单里（不会被改名）
  assert.ok(!r.json.files.some(x => /portrait-front/.test(x.from) && !/portrait-front/.test(x.to)));
});

test('设定图：没关联文件夹也能建素体造型；拖进素体格子的图记好造型和图类，页面拿到的参考图带 _view', async () => {
  const look = await srv.api('POST', '/api/characters/Cirra/looks', { name: '素体', kind: 'base', slug: 'base' });
  assert.equal(look.status, 200, look.text);
  assert.equal(look.json.kind, 'base');
  // 和已有的图内容一样会被去重，末尾多几个字节（PNG 结尾后面的字节不影响读图）
  const png = Buffer.concat([fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png')), Buffer.from('base')]).toString('base64');
  const up = await srv.api('POST', '/api/characters/Cirra/refs', { filename: 'base-sheet.png', note: '', look: look.json.id, view: 'body-turnaround', dataBase64: png });
  assert.equal(up.status, 200, up.text);
  const lib = await srv.api('GET', '/api/library');
  const c = lib.json.characters.find(x => x.id === 'Cirra');
  const ref = f => c.refs.find(r => r.file.endsWith(f));
  assert.equal(ref('base-sheet.png')?.look, look.json.id);
  assert.equal(ref('base-sheet.png')?._view, 'body-turnaround', '写了 view 的按 view');
  assert.equal(ref('cirra_shared_portrait-front.png')?._view, 'portrait-front', '没写 view 的按文件名认');
  // _view 只给页面看，不写回卡片
  const saved = JSON.parse(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'));
  assert.ok(saved.refs.every(r => !('_view' in r)));
});
