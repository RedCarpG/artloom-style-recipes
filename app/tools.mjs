// 出图工具：模型分两大类——本地模型（本机显卡出，如 ComfyUI）和在线模型（网站、订阅或积分，如即梦、Midjourney）。
// 每个工具一份 <id>.json：默认的在 app/defaults/tools，数据文件夹的 tools/ 里同名的盖过它、多出来的是自己加的（和 models/ 一样）。
//   { name, kind: "local" | "online", aliases: [模型档案 tool 里可能写的名字], cost: 怎么收费, site?, draw: 出图命令接的引擎（"jimeng" | "comfyui" | null）, kinds?: 只做这几类的（如 ["3d"]：不列进画图、做视频的平台）, balance?: 查余额的引擎（现在只有 "jimeng"，见 server.mjs 的 BALANCE_ENGINES；没写的页面上说「去网站看」）, note }
// 模型档案的 tool 写工具名（或别名）；档案自己写了 kind 就按档案的。换在线工具不用改代码：加一份工具、给它的模型建档案就能在 ArtLoom 里记、比、打分；
// 只有「出图命令直接出图」要在 tools/draw.mjs 里接一个引擎（现在接了 jimeng 和 comfyui）。
import fs from 'node:fs';
import path from 'node:path';
import { layeredFiles, DEFAULTS } from './datadir.mjs';

export const MODEL_KINDS = {
  local: { name: '本地模型', hint: '使用本机显卡出图，免费' },
  online: { name: '在线模型', hint: '在网站或接口上出图，花积分或订阅' },
};

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));

// [{ id, name, kind, aliases, cost, site, draw, note, _from }]
export function listTools(data) {
  const out = [];
  for (const { name: n, file, from } of layeredFiles(data || DEFAULTS, 'tools')) {
    try { const t = readJson(file); out.push({ id: path.basename(n, '.json'), ...t, kind: t.kind === 'local' ? 'local' : 'online', _from: from }); }
    catch { /* 读不出来的跳过 */ }
  }
  return out;
}

const norm = s => String(s || '').trim().toLowerCase();
// 能不能做这一类（image、video、3d）。没写 kinds 的是画图、做视频的网站
export const doesKind = (t, kind) => (t.kinds || ['image', 'video']).includes(kind);

// 模型档案（或配方的 target）写的工具名 → 工具；对不上返回 null
export function toolByName(name, tools) {
  const k = norm(name);
  return k ? tools.find(t => [t.id, t.name, ...(t.aliases || [])].some(a => norm(a) === k)) || null : null;
}
// 模型是本地还是在线：档案写了 kind 按档案；否则看它的工具；有 ComfyUI 工作流的算本地；都不知道算在线
export function kindOf(m, tools) {
  if (m.kind === 'local' || m.kind === 'online') return m.kind;
  const t = toolByName(m.tool, tools);
  if (t) return t.kind;
  return m.comfy ? 'local' : 'online';
}
