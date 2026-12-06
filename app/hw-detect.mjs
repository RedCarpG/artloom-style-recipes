// 从系统读显卡和显存（不用开 ComfyUI）：NVIDIA 用 nvidia-smi；Windows 上没有 nvidia-smi（AMD、Intel 独显）读注册表显示适配器类；
// macOS（Apple 芯片）显存按统一内存算。每个命令最多等 3 秒，失败只是读不到、不报错。model-fit.mjs 的 readHardware 调它。
// 解析函数都是纯函数（命令输出从参数进来），tests/hw-detect.test.mjs 用假的输出测。RECIPE_HW_DETECT=0 不读（测试用）。
import os from 'node:os';
import { execFile } from 'node:child_process';

const MB = 2 ** 20;
export const TIMEOUT_MS = 3000;
// 显示适配器类：各子键（0000、0001…）是一张卡，HardwareInformation.qwMemorySize 是 64 位显存（WMI 的 AdapterRAM 是 32 位，超过 4 GB 读错，不用）
export const DISPLAY_CLASS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';
// 核显、虚拟显卡：显存是从内存里分的，按「没有独立显存」算。Intel Arc 是独显，不算在内
const SHARED_RE = /\b(UHD|Iris|HD Graphics)\b|Intel\(R\) Graphics|Radeon\(TM\) (\d+M )?Graphics|Radeon Vega \d* ?Graphics|Basic Display|Basic Render|Virtual|Remote Display|Parsec|Hyper-V|VMware|VirtualBox|Citrix|Meta Virtual/i;
// 独显显存至少这么多才算（核显在注册表里常报 128 MB、512 MB 的预留）
const MIN_DEDICATED = 1024 * MB;
export const REG_VALUES = ['DriverDesc', 'HardwareInformation.qwMemorySize', 'HardwareInformation.MemorySize'];

// 跑一个命令拿 stdout；找不到命令、超时没输出返回 null。退出码不是 0 但有输出的照样返回（reg /s 碰到没权限的子键会报错退出，前面读到的还能用）
export function runCmd(bin, args, { timeout = TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    try {
      execFile(bin, args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 4 * MB }, (err, out) => resolve(out ? String(out) : null));
    } catch { resolve(null); }
  });
}

// nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits → [{ name, vram 字节 }]（memory.total 单位 MiB）
export function parseNvidiaSmi(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(.+?)\s*,\s*(\d+(?:\.\d+)?)\s*$/.exec(line);
    if (m) out.push({ name: m[1], vram: Math.round(Number(m[2]) * MB) });
  }
  return out;
}

// reg query <DISPLAY_CLASS> /s /v <值名> 的输出（几次的拼在一起） → [{ name, vram 字节 | null, shared }]，只要有 DriverDesc 的子键
export function parseDisplayRegistry(text) {
  const keys = new Map();
  let cur = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const head = /^HKEY_\S*\\\{4d36e968-e325-11ce-bfc1-08002be10318\}\\(\d{4})(\\.*)?$/i.exec(line.trim());
    if (head) { cur = head[2] ? null : (keys.get(head[1]) || keys.set(head[1], {}).get(head[1])); continue; }
    if (/^HKEY_/.test(line.trim())) { cur = null; continue; }
    if (!cur) continue;
    const v = /^\s+(\S[^\t]*?)\s{2,}(REG_\w+)\s{2,}(.*)$/.exec(line) || /^\s+(\S+)\s+(REG_\w+)\s+(.*)$/.exec(line);
    if (!v) continue;
    const [, name, type, raw] = v;
    if (name === 'DriverDesc') cur.name = raw.trim();
    else if (name === 'HardwareInformation.qwMemorySize') cur.qw = regNumber(type, raw);
    else if (name === 'HardwareInformation.MemorySize') cur.dw = regNumber(type, raw);
  }
  return [...keys.values()].filter(k => k.name).map(k => {
    const vram = k.qw || k.dw || null;
    const shared = SHARED_RE.test(k.name) || !vram || vram < MIN_DEDICATED;
    return { name: k.name, vram: shared ? null : vram, shared };
  });
}
// REG_QWORD / REG_DWORD 是 0x 十六进制；REG_BINARY 是小端字节串（老驱动把显存写成 4 字节二进制）
function regNumber(type, raw) {
  const s = raw.trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return Number(BigInt(s));
  if (type === 'REG_BINARY' && /^[0-9a-f]+$/i.test(s) && s.length % 2 === 0) {
    let n = 0n;
    for (let i = s.length - 2; i >= 0; i -= 2) n = (n << 8n) | BigInt(parseInt(s.slice(i, i + 2), 16));
    return Number(n);
  }
  return null;
}

// system_profiler SPDisplaysDataType -json → 第一张卡的型号；Apple 芯片（统一内存）标 unified，独显（老 Intel Mac）读 spdisplays_vram
export function parseMacDisplays(text, totalmem = os.totalmem()) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  const cards = j?.SPDisplaysDataType || [];
  const apple = cards.find(c => /apple/i.test(`${c.sppci_vendor || ''} ${c.sppci_model || ''}`));
  // 统一内存：macOS 默认让显卡用到大约 3/4 的内存
  if (apple) return { name: apple.sppci_model || 'Apple', vram: Math.round(totalmem * 0.75), unified: true };
  const vramOf = c => { const m = /(\d+)\s*(GB|MB)/i.exec(c.spdisplays_vram || c.spdisplays_vram_shared || ''); return m ? Number(m[1]) * (m[2].toUpperCase() === 'GB' ? 1024 : 1) * MB : 0; };
  const best = cards.map(c => ({ name: c.sppci_model || '', vram: c.spdisplays_vram ? vramOf(c) : 0 })).sort((a, b) => b.vram - a.vram)[0];
  if (!best) return null;
  const shared = SHARED_RE.test(best.name) || best.vram < MIN_DEDICATED;
  return { name: best.name, vram: shared ? null : best.vram, shared };
}

// 多张卡取显存最大的那张；只有核显的返回核显（shared: true，vram: null）
function pick(cards) {
  const dedicated = cards.filter(c => c.vram && !c.shared).sort((a, b) => b.vram - a.vram);
  return dedicated[0] || cards.find(c => c.shared) || null;
}

// 读这台电脑的显卡：→ { gpu, vram 字节 | null, shared?, unified?, via: 'nvidia-smi' | 'registry' | 'macos' } 或 null（读不到）
// run 换成假的就能测（run(bin, args) → stdout | null）
export async function detectGpu({ platform = process.platform, run = runCmd, totalmem = os.totalmem(), env = process.env } = {}) {
  if (env.RECIPE_HW_DETECT === '0') return null;
  if (platform === 'darwin') {
    const card = parseMacDisplays(await run('system_profiler', ['SPDisplaysDataType', '-json']), totalmem);
    return card ? { gpu: card.name, vram: card.vram, ...(card.unified ? { unified: true } : {}), ...(card.shared ? { shared: true } : {}), via: 'macos' } : null;
  }
  const nv = pick(parseNvidiaSmi(await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'])));
  if (nv) return { gpu: nv.name, vram: nv.vram, via: 'nvidia-smi' };
  if (platform === 'win32') {
    // 按值名分开查（/s /v，各几十毫秒）；不带 /v 的 /s 要把驱动的子键全列一遍，能慢到几十秒
    const outs = await Promise.all(REG_VALUES.map(v => run('reg.exe', ['query', DISPLAY_CLASS, '/s', '/v', v])));
    const card = pick(parseDisplayRegistry(outs.filter(Boolean).join('\n')));
    if (card) return { gpu: card.name, vram: card.vram, ...(card.shared ? { shared: true } : {}), via: 'registry' };
  }
  return null;
}
