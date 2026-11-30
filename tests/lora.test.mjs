// 角色页「导出训练集」（LoRA）：挑图、标注、导出到文件夹、打包 zip
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './helpers.mjs';
import { refType, defaultTrigger, crc32, makeZip, exportNames, lookOfVersion } from '../app/lora.mjs';

let srv, out;
const lora = (q = '') => srv.api('GET', `/api/characters/Cirra/lora${q}`);

before(async () => {
  srv = await startServer();
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'lora-out-'));
  // fixture 的角色卡只有日常装；临时目录里给它加一套战斗装（配方 look 写的就是战斗装）。
  // 配方中途换衣服：v1-A 用的是日常装的参考图，v2 换成战斗装的（和真实数据里 v1–v6、v7 起一样）。
  // v2 再加：画面要求的构图和标题字、一张修手的图（r4）、一张只有 AI 评分的图（r5）
  const cp = path.join(srv.data, 'characters', 'Cirra', 'character.json');
  const c = JSON.parse(fs.readFileSync(cp, 'utf8'));
  c.looks.push({ id: '战斗装', name: '战斗装', kind: 'outfit', folder: '02-combat', outfit: '', promptBlock: '', pitfalls: [] });
  fs.writeFileSync(cp, JSON.stringify(c));
  const rp = path.join(srv.data, 'recipes', 'silver-blue__painterly-splash__jimeng', 'recipe.json');
  const r = JSON.parse(fs.readFileSync(rp, 'utf8'));
  const v2 = r.versions.find(v => v.id === 'v2');
  v2.uploads[0].file = 'characters/Cirra/refs/02-combat/cirra_combat_fullbody.png';
  v2.intent = { ...(v2.intent || {}), 构图: '近景、斜角，人物在左边', 文字: '右上角写「CIRRA」' };
  r.runs.push({ ...r.runs.find(x => x.id === 'r3'), id: 'r4', score: 10, from: 'r3', op: 'fix-hand' });
  r.runs.push({ ...r.runs.find(x => x.id === 'r3'), id: 'r5', score: null, aiScore: 9 });
  fs.writeFileSync(rp, JSON.stringify(r));
});
after(async () => { await srv?.stop(); fs.rmSync(out, { recursive: true, force: true }); });

test('图类、触发词', () => {
  assert.equal(refType('全身正面（2K），不穿外套'), '全身正面');
  assert.equal(refType('头像，侧面（朝画面左）；看侧脸'), '头像, 侧面');
  assert.equal(refType('半身，看服装'), '半身');
  assert.equal(refType('', '头像正面'), '头像正面');
  assert.equal(defaultTrigger({ id: 'Cirra' }), 'cirra');
  assert.equal(defaultTrigger({ id: '雲', name: '雲' }), 'character');
  assert.equal(defaultTrigger({ id: 'Cirra', trigger: 'crr_yun' }), 'crr_yun');
  assert.deepEqual(exportNames([{ src: 'a/b/x.png' }, { src: 'c/x.png' }]), [{ image: '01_x.png', text: '01_x.txt' }, { image: '02_x.png', text: '02_x.txt' }]);
});

test('一版画的是哪套衣服：按这一版上传的角色参考图认', () => {
  const c = { _dir: 'characters/C', looks: [{ id: 'a', name: 'A', folder: '01-a' }, { id: 'b', name: 'B', folder: '02-b' }, { id: 'base', kind: 'base', folder: '00-base' }] };
  const v = files => ({ uploads: files.map(f => ({ file: 'characters/C/' + f })) });
  assert.equal(lookOfVersion(c, { look: 'b' }, v(['refs/01-a/x.png', 'refs/shared.png']))?.id, 'a', '用了 A 的图就是 A，不管配方写的是 B');
  assert.equal(lookOfVersion(c, { look: 'b' }, v(['refs/shared.png']))?.id, 'b', '只用了共用图：按配方的造型');
  assert.equal(lookOfVersion(c, { look: 'b' }, v(['refs/00-base/x.png', 'refs/02-b/y.png']))?.id, 'b', '素体的图不算');
  assert.equal(lookOfVersion(c, {}, v(['refs/01-a/x.png', 'refs/02-b/y.png'])), null, '用了两套：认不出');
  assert.equal(lookOfVersion(c, {}, { look: 'a', uploads: [] })?.id, 'a', '这一版自己写了 look 就按它');
});

test('日常装：参考图加共用的；出图只算用日常装参考图的那几版（v1-A）', async () => {
  const { status, json } = await lora('?look=daily');
  assert.equal(status, 200);
  assert.equal(json.trigger, 'cirra');
  assert.deepEqual(json.items.map(x => [x.kind, x.caption, x.checked]), [
    ['ref', 'cirra, daily outfit, upper body', true],
    ['ref', 'cirra, portrait, looking at viewer', true], // 共用的头像不写造型
    ['run', 'cirra, daily outfit, painterly splash style', true], // r1：我评了 8 分
  ]);
});

test('战斗装：只算换成战斗装以后的版本；我评 8 分以上的默认选上，只有 AI 评分的、分低的不选，修过的不列', async () => {
  const { json } = await lora('?look=' + encodeURIComponent('战斗装') + '&trigger=crr');
  const runs = json.items.filter(x => x.kind === 'run');
  assert.deepEqual(runs.map(x => [x.from.split(' · ').pop(), x.score, x.mine, x.checked]),
    [['r3', 9, true, true], ['r5', 9, false, false], ['r2', 7, true, false]], 'v1-A 的 r1 不在这里，修手的 r4 不列');
  assert.ok(runs.every(x => x.caption === 'crr, combat outfit, painterly splash style, text'), runs[0].caption);
  assert.ok(runs.every(x => /画面有文字/.test(x.type)), '页面上的中文说明写了画面有文字');
  assert.ok(json.items.some(x => x.kind === 'ref' && x.caption === 'crr, portrait, looking at viewer'), '共用的参考图也在');
  assert.ok(!json.items.some(x => /halfbody/.test(x.src)), '日常装的参考图不在');
});

test('导出到文件夹：图和同名 .txt，标注用页面上改过的', async () => {
  const { json } = await lora('?look=daily');
  const items = json.items.filter(x => x.kind === 'ref').map((x, i) => ({ src: x.src, caption: i ? x.caption : 'cirra, 黑色机能装, 半身, 侧光' }));
  const r = await srv.api('POST', '/api/characters/Cirra/lora/export', { look: 'daily', trigger: 'cirra', dest: out, items });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.count, 2);
  assert.ok(r.json.dir.startsWith(out + path.sep));
  assert.deepEqual(fs.readdirSync(r.json.dir).sort(), ['01_cirra_daily_halfbody.png', '01_cirra_daily_halfbody.txt', '02_cirra_shared_portrait-front.png', '02_cirra_shared_portrait-front.txt']);
  assert.equal(fs.readFileSync(path.join(r.json.dir, '01_cirra_daily_halfbody.txt'), 'utf8'), 'cirra, 黑色机能装, 半身, 侧光\n');
  const again = await srv.api('POST', '/api/characters/Cirra/lora/export', { look: 'daily', dest: out, items });
  assert.notEqual(again.json.dir, r.json.dir, '再导一次新建 -2 文件夹，不覆盖');
});

test('导出的护栏：不能导进数据文件夹，不能夹带别的文件，没选图要报错', async () => {
  const { json } = await lora('?look=daily');
  const items = json.items.map(x => ({ src: x.src, caption: x.caption }));
  const inData = await srv.api('POST', '/api/characters/Cirra/lora/export', { look: 'daily', dest: srv.data, items });
  assert.equal(inData.status, 400);
  assert.match(inData.json.error, /ArtLoom 自己的文件夹/);
  const rel = await srv.api('POST', '/api/characters/Cirra/lora/export', { look: 'daily', dest: 'relative/dir', items });
  assert.equal(rel.status, 400);
  const sneaky = await srv.api('POST', '/api/characters/Cirra/lora/export', { look: 'daily', dest: out, items: [{ src: 'favorites.json', caption: 'x' }, { src: '../package.json', caption: 'x' }] });
  assert.equal(sneaky.status, 400);
  assert.match(sneaky.json.error, /一张图都没选/);
  assert.equal((await srv.api('GET', '/api/characters/NoSuch/lora')).status, 404);
});

test('打包成 zip：文件齐、CRC 对得上、中文名按 UTF-8 存', async () => {
  const { json } = await lora('?look=daily');
  const res = await fetch(`${srv.base}/api/characters/Cirra/lora/zip`, {
    method: 'POST', headers: { Origin: srv.base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ look: 'daily', items: json.items.map(x => ({ src: x.src, caption: x.caption })) }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.match(decodeURIComponent(res.headers.get('content-disposition')), /cirra-黑色机能装-训练集-\d{8}\.zip/);
  const buf = Buffer.from(await res.arrayBuffer());
  // 读中央目录，逐个对 CRC
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const n = buf.readUInt16LE(end + 10);
  assert.equal(n, json.items.length * 2, '每张图一个 .txt');
  let p = buf.readUInt32LE(end + 16);
  const names = [];
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    assert.equal(buf.readUInt16LE(p + 8) & 0x0800, 0x0800, 'UTF-8 标志');
    const crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
    names.push(buf.subarray(p + 46, p + 46 + nl).toString('utf8'));
    const ln = buf.readUInt16LE(off + 26);
    assert.equal(crc32(buf.subarray(off + 30 + ln, off + 30 + ln + size)), crc);
    p += 46 + nl;
  }
  assert.ok(names.every(x => /^cirra-黑色机能装-训练集-\d{8}\//.test(x)), names.join());
  assert.ok(names.some(x => x.endsWith('01_cirra_daily_halfbody.txt')));
});

test('crc32 和空 zip', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(makeZip([]).length, 22);
});
