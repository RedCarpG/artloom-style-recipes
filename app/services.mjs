// 顶栏「模型与服务」菜单列哪些：只列在用的，没用过的留在「模型」页。三类东西分开放：
//   在线服务（填了密钥、登录了的接口，app/providers.mjs）和网站（工具清单里没接出图命令的，如 Midjourney，加上自己添加的网页）→ 菜单
//   模型来源（Civitai、哩布哩布这类下载模型的网站，app/defaults/sources，数据文件夹的 sources/ 同名的优先）→「模型」页「添加本地模型」，不进菜单
// 网站算不算在用：自己开关过（本机设置的 menuSites: { 工具 id 或 page:<网页 id>: true|false }）按开关；
// 没动过的，建过它的网站任务、作品注明过是它做的就算。自己添加的网页默认算，是模型来源的不算。
// 配方里用它的模型出过图的也算，那一条由页面按资料算（topbar.js 的 siteOn）。
import fs from 'node:fs';
import path from 'node:path';
import { layeredFiles } from './datadir.mjs';
import { DATA, readSettings, updateSettings } from './paths.mjs';
import { listTools } from './tools.mjs';
import { listProviders, providerKey } from './providers.mjs';
import { listPages } from './web-pages.mjs';
import { listDrafts } from './drafts.mjs';
import { listTasks } from './draft-tasks.mjs';

// [{ id, name, site, hosts, goodFor, has: [能找到什么], note?, search?（ArtLoom 里的搜索页） }]；写 "hidden": true 去掉默认的一条
export function listSources(data) {
  const out = [];
  for (const { name: n, file } of layeredFiles(data, 'sources')) {
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (!s.hidden && s.name && /^https?:\/\//i.test(s.site || '')) out.push({ id: path.basename(n, '.json'), ...s, has: Array.isArray(s.has) ? s.has : [], hosts: Array.isArray(s.hosts) ? s.hosts : [new URL(s.site).hostname] });
    } catch { /* 读不出来的跳过 */ }
  }
  return out.sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
}
export function isSource(url, sources) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return sources.some(s => s.hosts.some(h => host === h || host.endsWith('.' + h)));
}

// 作品里注明过的平台：要翻一遍草稿，记一分钟
let worksSites = null;
function usedSites(data) {
  if (!worksSites || worksSites.data !== data || Date.now() - worksSites.at > 60e3)
    worksSites = { data, at: Date.now(), ids: new Set(listDrafts(data).groups.flatMap(g => g.items.map(i => i.site?.id)).filter(Boolean)) };
  return new Set([...worksSites.ids, ...listTasks(data, { closed: 1e6 }).map(t => t.site?.id).filter(Boolean)]);
}

// { sites: { id: true | false | null（还没用过，也没开关过） }, apis: [连上了并且启用的接口], sources, sourcePages: [是模型来源的网页 id] }；不带密钥
export function services(data = DATA) {
  const settings = readSettings(), set = settings.menuSites || {}, models = Array.isArray(settings.models) ? settings.models : null;
  const sources = listSources(data), used = usedSites(data), sites = {};
  for (const t of listTools(data).filter(t => t.kind === 'online')) {
    // 接了出图命令的（即梦）跟着「启用」开关；没选过模型的是 null，页面看它装没装
    if (t.draw) sites[t.id] = models ? models.includes(t.id) : null;
    else sites[t.id] = set[t.id] ?? (used.has(t.id) || null);
  }
  for (const p of listPages()) sites['page:' + p.id] = set['page:' + p.id] ?? !isSource(p.url, sources);
  const apis = listProviders(data).filter(p => (!models || models.includes(p.id)) && providerKey(p, { settings }))
    .map(p => ({ id: p.id, name: p.name, tool: p.tool || '', login: !!p.mcp, site: p.site || '', pricePage: p.pricePage || '' }));
  return { sites, apis, sources, sourcePages: listPages().filter(p => isSource(p.url, sources)).map(p => p.id) };
}

// 一个网站要不要放进菜单
export function setMenuSite(id, on, data = DATA) {
  const ok = listTools(data).some(t => t.id === id && t.kind === 'online' && !t.draw) || listPages().some(p => 'page:' + p.id === id);
  if (!ok) throw new Error('没有这个网站：' + id);
  updateSettings(s => { s.menuSites = { ...(s.menuSites || {}), [id]: !!on }; });
  return services(data);
}
