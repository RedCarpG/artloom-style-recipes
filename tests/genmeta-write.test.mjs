// 在线模型出的图里写出图参数（A1111 的 parameters）：写进去的自己读得回来，不盖别的软件写的，不是 PNG 的不动
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { a1111Text, embedParameters, genMeta, pngText } from '../app/genmeta.mjs';
import { FIXTURE } from './helpers.mjs';

const PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));

// PNG 每一块的 CRC 都对、IHDR 还是第一块、IEND 还是最后一块
function chunksOk(buf) {
  const types = [];
  for (let i = 8; i < buf.length;) {
    const len = buf.readUInt32BE(i), type = buf.toString('latin1', i + 4, i + 8);
    assert.equal(zlib.crc32(buf.subarray(i + 4, i + 8 + len)), buf.readUInt32BE(i + 8 + len), type + ' 的 CRC');
    types.push(type);
    i += 12 + len;
  }
  assert.equal(types[0], 'IHDR');
  assert.equal(types.at(-1), 'IEND');
  return types;
}

test('中文提示词写进 PNG，读回来一样', () => {
  const text = a1111Text({ prompt: '银发少女，水彩\n第二行', model: 'Seedream 5.5', tool: 'jimeng', width: 1344, height: 768 });
  const out = embedParameters(PNG, text);
  assert.notEqual(out, PNG);
  assert.ok(chunksOk(out).includes('iTXt'));
  assert.equal(pngText(out).parameters, text);
  assert.deepEqual(genMeta(out), { tool: 'jimeng', positive: '银发少女，水彩\n第二行', checkpoint: 'Seedream 5.5', size: '1344×768' });
});

test('英文提示词用 tEXt；负向、seed 也带上', () => {
  const out = embedParameters(PNG, a1111Text({ prompt: 'a cat', negative: 'blurry', model: 'GPT Image', tool: 'openrouter', width: 1024, height: 1024, seed: 7 }));
  assert.ok(chunksOk(out).includes('tEXt'));
  const m = genMeta(out);
  assert.equal(m.positive, 'a cat');
  assert.equal(m.negative, 'blurry');
  assert.equal(m.seed, 7);
});

test('带逗号的模型名加引号，不把参数行切错', () => {
  const m = genMeta(embedParameters(PNG, a1111Text({ prompt: 'x', model: 'A, B', tool: 't', width: 8, height: 8 })));
  assert.equal(m.checkpoint, 'A, B');
  assert.equal(m.size, '8×8');
});

test('已经带参数的图、不是 PNG 的、没东西可写的：原样返回', () => {
  const once = embedParameters(PNG, a1111Text({ prompt: 'a', model: 'm', tool: 't' }));
  assert.equal(embedParameters(once, a1111Text({ prompt: 'b', model: 'm', tool: 't' })), once);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).fill(0)]);
  assert.equal(embedParameters(jpg, 'x\nModel: m, Tool: t, Version: ArtLoom'), jpg);
  assert.equal(a1111Text({ prompt: '只有提示词' }), ''); // 不够 3 项：不写，不编数字进去
  assert.equal(embedParameters(PNG, ''), PNG);
});

test('同样的参数写两次，结果一模一样（配方按内容认重复的图）', () => {
  const t = a1111Text({ prompt: '猫', model: 'm', tool: 't' });
  assert.ok(embedParameters(PNG, t).equals(embedParameters(PNG, t)));
});
