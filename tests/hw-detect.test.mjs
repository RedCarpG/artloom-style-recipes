// 从系统读显卡：nvidia-smi、Windows 注册表、macOS 的输出解析，用假的命令输出测，不依赖本机有没有显卡
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNvidiaSmi, parseDisplayRegistry, parseMacDisplays, detectGpu, runCmd, DISPLAY_CLASS } from '../app/hw-detect.mjs';

const G = 2 ** 30;
const KEY = 'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';
const reg = blocks => blocks.map(([sub, lines]) => `${KEY}\\${sub}\r\n${lines.map(l => `    ${l}`).join('\r\n')}\r\n`).join('\r\n') + '\r\nEnd of search: 2 match(es) found.\r\n';
// 假的命令：按程序名给输出；没写的当没有这个命令（null）
const fakeRun = outs => async (bin, args) => {
  const v = outs[bin];
  return typeof v === 'function' ? v(args) : v ?? null;
};

test('nvidia-smi：单卡、多卡取显存最大的、没有命令', async () => {
  assert.deepEqual(parseNvidiaSmi('NVIDIA GeForce RTX 4060, 8188\r\n'), [{ name: 'NVIDIA GeForce RTX 4060', vram: 8188 * 2 ** 20 }]);
  assert.deepEqual(parseNvidiaSmi('NVIDIA-SMI has failed because it couldn\'t communicate with the NVIDIA driver.'), []);
  const multi = 'NVIDIA GeForce RTX 3060, 12288\nNVIDIA GeForce RTX 4090, 24564\nNVIDIA T400, 2048\n';
  const g = await detectGpu({ platform: 'linux', run: fakeRun({ 'nvidia-smi': multi }), env: {} });
  assert.equal(g.gpu, 'NVIDIA GeForce RTX 4090'); assert.equal(g.vram, 24564 * 2 ** 20); assert.equal(g.via, 'nvidia-smi');
  assert.equal(await detectGpu({ platform: 'linux', run: fakeRun({}), env: {} }), null); // Linux 没有 nvidia-smi：读不到
  assert.equal(await detectGpu({ platform: 'win32', run: fakeRun({ 'nvidia-smi': multi }), env: { RECIPE_HW_DETECT: '0' } }), null);
});

test('注册表：独显用 qwMemorySize（超过 4 GB 也准），核显标 shared；分几次查的输出拼起来', async () => {
  const desc = reg([['0000', ['DriverDesc    REG_SZ    Intel(R) UHD Graphics 770']], ['0001', ['DriverDesc    REG_SZ    AMD Radeon RX 7800 XT']], ['0001\\Settings', ['DriverDesc    REG_SZ    不是这张']]]);
  const qw = reg([['0001', ['HardwareInformation.qwMemorySize    REG_QWORD    0x400000000']]]);
  const dw = reg([['0000', ['HardwareInformation.MemorySize    REG_BINARY    00000008']], ['0001', ['HardwareInformation.MemorySize    REG_DWORD    0xfff00000']]]);
  const cards = parseDisplayRegistry([desc, qw, dw].join('\n'));
  assert.deepEqual(cards, [{ name: 'Intel(R) UHD Graphics 770', vram: null, shared: true }, { name: 'AMD Radeon RX 7800 XT', vram: 16 * G, shared: false }]);
  // 没有 nvidia-smi 的 Windows：走注册表，按值名分开查
  const asked = [];
  const run = fakeRun({ 'reg.exe': args => { asked.push(args.at(-1)); assert.equal(args[1], DISPLAY_CLASS); return { DriverDesc: desc, 'HardwareInformation.qwMemorySize': qw, 'HardwareInformation.MemorySize': dw }[args.at(-1)]; } });
  const g = await detectGpu({ platform: 'win32', run, env: {} });
  assert.deepEqual(g, { gpu: 'AMD Radeon RX 7800 XT', vram: 16 * G, via: 'registry' });
  assert.ok(asked.includes('DriverDesc') && asked.includes('HardwareInformation.qwMemorySize'));
  // 老驱动只有 4 字节的 MemorySize（REG_BINARY 小端）
  const old = parseDisplayRegistry(reg([['0000', ['DriverDesc    REG_SZ    Intel(R) Arc(TM) A380 Graphics', 'HardwareInformation.MemorySize    REG_BINARY    000000C0']]]));
  assert.deepEqual(old, [{ name: 'Intel(R) Arc(TM) A380 Graphics', vram: 3 * G, shared: false }]);
});

test('注册表：只有核显、虚拟显卡 → shared，显存不算', async () => {
  const out = reg([['0000', ['DriverDesc    REG_SZ    AMD Radeon(TM) Graphics', 'HardwareInformation.qwMemorySize    REG_QWORD    0x20000000']], ['0001', ['DriverDesc    REG_SZ    Microsoft Basic Display Adapter']]]);
  const g = await detectGpu({ platform: 'win32', run: fakeRun({ 'reg.exe': out }), env: {} });
  assert.deepEqual(g, { gpu: 'AMD Radeon(TM) Graphics', vram: null, shared: true, via: 'registry' });
  assert.equal(await detectGpu({ platform: 'win32', run: fakeRun({}), env: {} }), null);
});

test('macOS：Apple 芯片按统一内存算，读不到返回 null', async () => {
  const apple = JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'Apple M2 Pro', sppci_vendor: 'sppci_vendor_Apple', sppci_cores: '19' }] });
  const g = await detectGpu({ platform: 'darwin', run: fakeRun({ system_profiler: apple }), totalmem: 32 * G, env: {} });
  assert.deepEqual(g, { gpu: 'Apple M2 Pro', vram: 24 * G, unified: true, via: 'macos' });
  const intelMac = JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'Intel UHD Graphics 770', spdisplays_vram_shared: '1536 MB' }, { sppci_model: 'AMD Radeon Pro 5500M', spdisplays_vram: '8 GB' }] });
  assert.deepEqual(parseMacDisplays(intelMac, 16 * G), { name: 'AMD Radeon Pro 5500M', vram: 8 * G, shared: false });
  assert.equal(parseMacDisplays('不是 JSON'), null);
  assert.equal(await detectGpu({ platform: 'darwin', run: fakeRun({}), env: {} }), null);
});

test('命令超时、找不到命令：返回 null，不报错', async () => {
  const t = Date.now();
  assert.equal(await runCmd(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeout: 300 }), null);
  assert.ok(Date.now() - t < 5000);
  assert.equal(await runCmd('no-such-command-artloom-test', []), null);
  assert.equal((await runCmd(process.execPath, ['-e', 'console.log("NVIDIA X, 1024")'])).trim(), 'NVIDIA X, 1024');
});
