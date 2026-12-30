// 本机出图时少占显卡：出图前看显卡是不是正被别的程序（游戏、视频、别的 AI 工具）占着，启动 ComfyUI 时给别的程序留显存。
// 只读 nvidia-smi，不改显卡设置；没有 NVIDIA 显卡、读不到就当不知道，不拦出图。
// Windows 上（WDDM）nvidia-smi 给不出每个进程占多少显存，只能看总数，所以 ComfyUI 开着时不按显存判断（分不清是不是它自己占的）。
// RECIPE_HW_DETECT=0 不读；测试用 RECIPE_GPU_LOAD 指一个文本文件代替 nvidia-smi 的输出。
import fs from 'node:fs';
import path from 'node:path';
import { runCmd } from './hw-detect.mjs';

const MB = 2 ** 20, GB = 2 ** 30;
const QUERY = ['--query-gpu=name,memory.total,memory.used,utilization.gpu,power.draw,power.limit', '--format=csv,noheader,nounits'];
export const RESERVE_MAX_GB = 8;

// → [{ name, total, used（字节）, util（%）, power, powerLimit（瓦，读不到是 null） }]
export function parseGpuLoad(text) {
  const num = s => (/^\d+(\.\d+)?$/.test(s) ? Number(s) : null);
  return String(text || '').split(/\r?\n/).map(l => l.split(',').map(s => s.trim())).filter(a => a.length >= 6).map(a => {
    const [total, used, util, power, powerLimit] = a.slice(-5).map(num);
    return { name: a.slice(0, -5).join(', '), total: total * MB, used: used == null ? null : used * MB, util, power, powerLimit };
  }).filter(g => g.total > 0);
}
// 现在的占用（几张卡取显存最大的那张）；读不到是 null
export async function gpuLoad({ run = runCmd, env = process.env } = {}) {
  let text;
  if (env.RECIPE_GPU_LOAD) { try { text = fs.readFileSync(env.RECIPE_GPU_LOAD, 'utf8'); } catch { return null; } }
  else if (env.RECIPE_HW_DETECT === '0') return null;
  else text = await run('nvidia-smi', QUERY);
  return parseGpuLoad(text).sort((a, b) => b.total - a.total)[0] || null;
}
// 显卡是不是在认真算东西。只看利用率不准：桌面闲着、显卡降频时也会报 30%～40%，所以同时要功耗过半；读不到功耗才只看利用率
export const computing = g => g?.util != null && (g.power != null && g.powerLimit ? g.util >= 50 && g.power >= g.powerLimit * 0.5 : g.util >= 80);
const gb = n => (n / GB).toFixed(1).replace(/\.0$/, '');
// 别的程序正占着显卡 → 一句说明；没有、不知道返回 ''。
// comfyUp：ComfyUI 开着（显存不算）。调用前先确认 ComfyUI 没在出图。利用率隔一会儿再看一次，两次都高才算，免得碰上一下子的峰值
export async function gpuBusyText({ comfyUp = false, read = gpuLoad, waitMs = 800 } = {}) {
  let g = await read();
  if (!g) return '';
  if (!comfyUp && g.used != null && g.used >= g.total * 0.5) return `其他程序已占用 ${gb(g.used)} GB 显存（共 ${gb(g.total)} GB）`;
  if (!computing(g)) return '';
  await new Promise(r => setTimeout(r, waitMs));
  g = await read();
  return computing(g) ? `显卡使用率 ${Math.round(g.util)}%，正在运行其他任务` : '';
}

// 预留多少显存（GB）：本机设置的 comfyReserveVramGB，没写、写错是 0（不预留，ComfyUI 自己定）
export const reserveGB = settings => { const v = Number(settings?.comfyReserveVramGB); return v > 0 && v <= RESERVE_MAX_GB ? v : 0; };
// 启动 ComfyUI 时加的参数。写了它不认识的参数 ComfyUI 会直接退出，所以先在它的 cli_args.py 里找有没有。
// N 卡、新版：--vram-headroom（动态显存用，别的程序占的也算进去，一直留出这么多空的）；别的情况：--reserve-vram
export function reserveArgs(root, amount, { nvidia = false } = {}) {
  if (!amount) return [];
  let src = '';
  try { src = fs.readFileSync(path.join(root, 'comfy', 'cli_args.py'), 'utf8'); } catch { return []; }
  const flag = (nvidia ? ['--vram-headroom', '--reserve-vram'] : ['--reserve-vram']).find(f => src.includes(`"${f}"`));
  return flag ? [flag, String(amount)] : [];
}
export async function launchReserve(root, settings) {
  const n = reserveGB(settings);
  return n ? reserveArgs(root, n, { nvidia: !!(await gpuLoad()) }) : [];
}
