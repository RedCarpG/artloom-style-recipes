// 本机出图少占显卡（app/gpu-load.mjs）：读占用、判断是不是被别的程序占着、给别的程序留显存的启动参数、「资源占用」设置、出图前拦一下。
// 不碰真显卡：nvidia-smi 的输出用 RECIPE_GPU_LOAD 指的文本文件代替
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './helpers.mjs';
import { parseGpuLoad, computing, gpuBusyText, reserveArgs, reserveGB } from '../app/gpu-load.mjs';
import { comfyLaunchArgs } from '../app/comfy-port.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-load-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const one = t => parseGpuLoad(t)[0];
const IDLE = 'Test GPU, 8192, 1930, 37, 18.04, 200.00'; // 桌面闲着、降频时利用率也会到 37%
const GAME = 'Test GPU, 8192, 3000, 96, 180.5, 200.00';
const FULL = 'Test GPU, 8192, 6144, 3, 20, 200';

test('读 nvidia-smi：读不到的项是 null，坏的行不要', () => {
  const g = one('Test, GPU, 8192, 2048, [N/A], [N/A], 200.00\n坏的行');
  assert.deepEqual([g.name, g.total, g.used, g.util, g.power, g.powerLimit], ['Test, GPU', 8192 * 2 ** 20, 2048 * 2 ** 20, null, null, 200]);
  assert.deepEqual(parseGpuLoad(''), []);
});

test('判断占用：利用率和功耗都高才算；ComfyUI 开着时不看显存；一下子的峰值不算；读不到不拦', async () => {
  assert.equal(computing(one(IDLE)), false);
  assert.equal(computing(one('G, 8192, 1000, 90, 30, 200')), false, '利用率高但功耗低：降频');
  assert.equal(computing(one(GAME)), true);
  assert.equal(computing(one('G, 8192, 1000, 90, [N/A], [N/A]')), true, '没有功耗只看利用率');
  const seq = (...xs) => { let i = 0; return async () => (xs[i] ? one(xs[i++]) : null); };
  assert.equal(await gpuBusyText({ read: seq(IDLE), waitMs: 0 }), '');
  assert.match(await gpuBusyText({ read: seq(GAME, GAME), waitMs: 0 }), /使用率 96%/);
  assert.equal(await gpuBusyText({ read: seq(GAME, IDLE), waitMs: 0 }), '');
  assert.match(await gpuBusyText({ read: seq(FULL), waitMs: 0 }), /6 GB 显存（共 8 GB）/);
  assert.equal(await gpuBusyText({ comfyUp: true, read: seq(FULL), waitMs: 0 }), '');
  assert.equal(await gpuBusyText({ read: seq(), waitMs: 0 }), '');
});

test('预留显存的启动参数：只用这份 ComfyUI 认识的，不预留就和以前一样', () => {
  const root = path.join(tmp, 'ComfyUI');
  fs.mkdirSync(path.join(root, 'comfy'), { recursive: true });
  const cli = path.join(root, 'comfy', 'cli_args.py');
  assert.deepEqual(reserveArgs(root, 2, { nvidia: true }), [], '找不到 cli_args.py：不加');
  fs.writeFileSync(cli, 'parser.add_argument("--reserve-vram", type=float)\nparser.add_argument("--vram-headroom", type=float)');
  assert.deepEqual(reserveArgs(root, 2, { nvidia: true }), ['--vram-headroom', '2']);
  assert.deepEqual(reserveArgs(root, 2), ['--reserve-vram', '2']);
  assert.deepEqual(reserveArgs(root, 0, { nvidia: true }), []);
  fs.writeFileSync(cli, 'parser.add_argument("--reserve-vram", type=float)');
  assert.deepEqual(reserveArgs(root, 1.5, { nvidia: true }), ['--reserve-vram', '1.5'], '旧版');
  assert.deepEqual([reserveGB({}), reserveGB({ comfyReserveVramGB: 2 }), reserveGB({ comfyReserveVramGB: 'x' }), reserveGB({ comfyReserveVramGB: 99 })], [0, 2, 0, 0]);
  assert.deepEqual(comfyLaunchArgs('main.py', 'http://127.0.0.1:8188', ['--reserve-vram', '1']).slice(-4), ['--port', '8188', '--reserve-vram', '1']);
});

test('「资源占用」设置只改给的几项；显卡被占时出图回 409，带 gpuOk 或关掉提醒就放行', async () => {
  const settings = path.join(tmp, 'settings.json'), load = path.join(tmp, 'gpu.txt');
  // 这个端口上没有 ComfyUI；不自动找本机的 ComfyUI，放行后停在「未运行」这类报错，不会真启动
  fs.writeFileSync(settings, JSON.stringify({ comfyPort: 59999, custom: 1 }));
  fs.writeFileSync(load, FULL);
  const srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_GPU_LOAD: load, RECIPE_COMFY_DETECT: '0' });
  try {
    let r = await srv.api('GET', '/api/comfy/resource');
    assert.deepEqual(r.json, { reserveGB: 0, freeMinutes: 10, stopMinutes: 60, gpuCheck: true, gpu: { used: 6 * 2 ** 30, total: 8 * 2 ** 30 } });
    r = await srv.api('POST', '/api/comfy/resource', { reserveGB: 2, freeMinutes: 0 });
    assert.deepEqual([r.json.reserveGB, r.json.freeMinutes, r.json.stopMinutes], [2, 0, 60]);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { comfyPort: 59999, custom: 1, comfyReserveVramGB: 2, comfyIdleFreeMinutes: 0 });
    for (const bad of [{ reserveGB: 99 }, { stopMinutes: -1 }, { freeMinutes: 'x' }, { freeMinutes: '' }]) assert.equal((await srv.api('POST', '/api/comfy/resource', bad)).status, 400);

    const tryIt = b => srv.api('POST', '/api/workflows/none/try', b);
    r = await tryIt({ prompt: 'x' });
    assert.equal(r.status, 409);
    assert.match(r.json.gpuBusy, /6 GB 显存/);
    assert.equal((await tryIt({ prompt: 'x', gpuOk: true })).status, 404, '放行：走到「没有这个工作流」');
    await srv.api('POST', '/api/comfy/resource', { gpuCheck: false });
    assert.equal((await tryIt({ prompt: 'x' })).status, 404, '关掉提醒');
    await srv.api('POST', '/api/comfy/resource', { gpuCheck: true });
    fs.writeFileSync(load, IDLE);
    assert.equal((await tryIt({ prompt: 'x' })).status, 404, '显卡空闲');
  } finally { await srv.stop(); }
});
