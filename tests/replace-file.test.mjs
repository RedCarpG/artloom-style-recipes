// Windows 上文件正被别的程序读着时，改名覆盖会报 EPERM：要等一下再试，不能丢记录
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, waitFor, RECIPE } from './helpers.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
// 后台启动前先换掉 fs.renameSync：覆盖 recipe.json 的头 times 次报 EPERM（计数从 arm 文件出现起算）
async function serverWithBusyFile(t, times) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-busy-')), arm = path.join(tmp, 'arm'), hook = path.join(tmp, 'busy.mjs');
  fs.writeFileSync(hook, `import fs from 'node:fs';
const real = fs.renameSync; let left = ${times};
fs.renameSync = (a, b) => {
  if (left > 0 && String(b).endsWith('recipe.json') && fs.existsSync(${JSON.stringify(arm)})) { left--; throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }); }
  return real(a, b);
};
`);
  const srv = await startServer({ NODE_OPTIONS: `--import=${pathToFileURL(hook)}`, RECIPE_SETTINGS: path.join(tmp, 's.json') });
  t.after(async () => { await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const file = path.join(srv.data, 'recipes', RECIPE, 'recipe.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  await srv.api('GET', '/api/library');
  const had = new Set(read().runs.map(x => x.id)), version = read().versions.at(-1).id;
  fs.writeFileSync(arm, '');
  const res = await srv.api('POST', `/api/recipes/${encodeURIComponent(RECIPE)}/runs`, { version, batch: 'u1', filename: 'busy.png', dataBase64: Buffer.concat([PNG, Buffer.from([7])]).toString('base64') });
  fs.rmSync(arm); // 不占用了
  // 重新整理：文件夹里没有记录的图会被补记。放一个标记图，等它被补记了，说明这一轮整理确实跑过
  fs.writeFileSync(path.join(srv.data, 'recipes', RECIPE, 'outputs', version, 'marker.png'), Buffer.concat([PNG, Buffer.from([8, 8])]));
  await waitFor(async () => { await srv.api('GET', '/api/library'); return read().runs.some(x => x.file.endsWith('marker.png')); }, { what: '补记标记图' });
  return { res, added: read().runs.filter(x => !had.has(x.id) && !x.file.endsWith('marker.png')) };
}

test('存出图时 recipe.json 正被读着：等一下再写，批次不丢', async t => {
  const { res, added } = await serverWithBusyFile(t, 3);
  assert.equal(res.status, 200, res.text);
  assert.equal(added.length, 1);
  assert.equal(added[0].batch, 'u1');
});

test('一直写不进去：报错，图也不留下，免得补记成一张没有批次的', async t => {
  const { res, added } = await serverWithBusyFile(t, 1e6);
  assert.notEqual(res.status, 200);
  assert.equal(added.length, 0);
});
