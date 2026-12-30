// 假的即梦 CLI（dreamina-canvas），给 tests/draw.test.mjs 用：draw.mjs 用 RECIPE_JIMENG 指向这里。
// 每次调用往 FAKE_JIMENG_STATE 追加一行 { cmd, start, end }（几个假进程会同时跑，只追加不改写）；
// FAKE_JIMENG_STATE + '.down' 存在时算断网；FAKE_JIMENG_STATE + '.dropped' 里列的资源 id（一行一个）建节点时当作已失效。
// 资源 id 按第几次上传编：r1、r2……建节点总是停在报价（退出码 10，要 6 积分）；
// 同意以后（node confirm → node run → operation status → resource download）「出」的图是 FAKE_JIMENG_IMAGE 那张（tests/convert-ai.test.mjs 用）。
import fs from 'node:fs';

const STATE = process.env.FAKE_JIMENG_STATE;
const calls = () => { try { return fs.readFileSync(STATE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const dropped = () => { try { return fs.readFileSync(STATE + '.dropped', 'utf8').split(/\s+/).filter(Boolean); } catch { return []; } };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const args = process.argv.slice(2);
const cmd = args.slice(0, args[0] === 'node' && args[1] === 'create' ? 3 : 2).join(' ');
const start = Date.now();
let out, code = 0;
const down = fs.existsSync(STATE + '.down'); // 断网：问状态、下载都失败

if (cmd === 'canvas create') out = { ok: true, data: { project: { projectId: 'p1', webUrl: 'https://example.test/p1' } } };
else if (cmd === 'resource upload') {
  sleep(200);
  out = { ok: true, data: { resourceId: 'r' + (calls().filter(c => c.cmd === cmd).length + 1) } };
} else if (cmd === 'node create image') {
  sleep(200);
  const refs = args.flatMap((a, i) => a === '--ref' ? [args[i + 1].replace(/^res:/, '')] : []);
  const bad = refs.find(r => dropped().includes(r));
  if (bad) { out = { ok: false, error: { message: 'resource not found: ' + bad } }; code = 1; }
  else { out = { ok: false, creditConfirmation: { minimumCreditCeiling: 6 }, data: { submission: { submitId: 's-' + Date.now() }, items: [{ nodeId: 'n1' }] } }; code = 10; }
} else if (cmd === 'node confirm') out = { ok: true, data: { creditConfirmationToken: 'tok-1' } };
else if (cmd === 'node run') out = { ok: true, data: { submitId: 's-run' } };
else if (down && (cmd === 'operation status' || cmd === 'resource download')) { out = { ok: false, error: { message: 'network unreachable' } }; code = 1; }
else if (cmd === 'operation status') out = { ok: true, data: { state: 'succeeded', resources: [{ resourceId: 'img-1', state: 'succeeded', format: 'png', width: 128, height: 160 }] } };
else if (cmd === 'resource download') {
  // 「下载」出好的图：把 FAKE_JIMENG_IMAGE（没给就用一张 1×1 的 PNG）拷到 --output
  const to = args[args.indexOf('--output') + 1];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  fs.writeFileSync(to, process.env.FAKE_JIMENG_IMAGE ? fs.readFileSync(process.env.FAKE_JIMENG_IMAGE) : png);
  out = { ok: true, data: { file: to } };
} else if (cmd === 'auth account') {
  sleep(600);
  out = { ok: true, data: { credits: { available: 100 } } };
} else { out = { ok: false, error: { message: 'fake: unknown ' + cmd } }; code = 1; }

fs.appendFileSync(STATE, JSON.stringify({ cmd, start, end: Date.now() }) + '\n');
if (cmd === 'node run' && fs.existsSync(STATE + '.lag')) sleep(3000); // 已经收下这一单，回话慢：测试在这中间关掉出图命令
console.log(JSON.stringify(out));
process.exit(code);
