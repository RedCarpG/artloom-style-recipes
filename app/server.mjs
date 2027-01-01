// ArtLoom 本机小应用：零依赖 Node 服务器。
// 读 data/ 下的角色、风格、配方 JSON，提供网页界面和少量写接口（存出图、改打分、改名、管参考图）。
//
// 代码按功能拆在几个模块里（都是从原来一个大文件拆出来的，每个文件开头一行说明管什么）：
//   paths 路径、数据文件夹、设置、读写 JSON（最底层，不依赖别的）· http 发响应和文件、读请求体、撤销记录
//   cards 收藏、角色卡、风格卡 · charfiles 参考图按造型分文件夹、自动命名 · recipes 配方、出图整理、读整个库（library）
//   draw-jobs 出图任务、出图模型列表 · model-caps 模型能力（参考图、比例、分辨率、张数、能改的参数、LoRA，名字和旧写法 → 档案 id）· draw-choices 设置里选出图模型 · drafts 草稿（出图命令出的图，按来源分组；draw.mjs 也用）· jimeng 即梦登录、余额 · civitai-jobs Civitai 下载 · comfy-idle ComfyUI 闲置释放、关闭（没开后台时由 tools/comfy-watch 看守）· comfy-jobs 本机 ComfyUI 出图、工作流、模型文件 · comfy-plugins ComfyUI 插件（可信名单、装、更新、卸载）
//   local-setup 一键安装 ComfyUI 和模型（comfy-portable 下载解压便携版，fetch-file 断点续传和校验）· comfy-errors ComfyUI 的英文报错 → 原因和怎么办
//   tool-jobs 其他工具直接跑出图命令的任务（写进 drafts/_running/，页面照着显示）
//   running-jobs 正在出的图（几种任务合成一张表，页面角落的「出图中」小卡用）· ops AI 改图 · convert-jobs 转换配方 · lora-split 导出训练集、按造型拆配方 · wallpaper 桌面壁纸 · app-window 应用窗口
//   web-pages「网页」标签的列表（自己加的外部网页，查能不能嵌）· routes 大部分接口 · routes-ai「问 AI」和其余接口（接在 routes 后面，路由表先到先得）· region 局部重绘（自己圈范围，裁出来重画、只在圈里贴回）· external-edit 用外部软件打开出图、存盘后收成后续 · open-model 用外部软件打开 3D 模型（两个共用 external-app：选软件、启动）· lan 局域网访问（单独的监听、单独的小页面 app/lan/，只能看图、挑图、打分、收藏）
// 这个文件只剩路由匹配、请求入口和启动。加接口：写进 routes.mjs 或 routes-ai.mjs 的路由表。
// 只有直接运行（node app/server.mjs）才 listen，被导入不占端口；别的模块也不要反向导入这个入口（tests/no-listen.test.mjs 查）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDERS } from './chat.mjs';
import { makeZip } from './lora.mjs';
import { jimengModels } from './jimeng-models.mjs';
import { createdDataDirs } from './datadir.mjs';
import { draftRefFile } from './drafts.mjs';
import { APP_DIR, DATA, PORT, PUBLIC, SETTINGS, inside } from './paths.mjs';
import { moveCredentials } from './settings-file.mjs';
import { listenErrorMessage } from './listen-error.mjs';
import { resolveData } from './cards.mjs';
import { tidyIfChanged } from './recipes.mjs';
import { body, send, sendFile, sendThumb, sendThumbOf, warmThumbs } from './http.mjs';
import { credits } from './jimeng.mjs';
import { finishLogin } from './mcp.mjs';
import { routes } from './routes.mjs';
import { comfyIdleCheck } from './comfy-jobs.mjs';
import { modelChosen, recoverDrawJobs } from './draw-jobs.mjs';
import { chat, saveToRecipe } from './routes-ai.mjs';
import './region.mjs'; // 局部重绘的接口（接在 routes-ai 后面）
import { lanBoot } from './lan.mjs';
import './external-edit.mjs'; // 用外部软件打开、收回改过的图
import './open-model.mjs'; // 用外部软件打开 3D 模型
import { loraFiles } from './lora-split.mjs';
export function match(method, url) {
  for (const key of Object.keys(routes)) {
    const [m, pattern] = key.split(' ');
    if (m !== method) continue;
    const a = pattern.split('/'), b = url.split('/');
    if (a.length !== b.length) continue;
    const params = {};
    if (a.every((seg, i) => seg.startsWith(':') ? (params[seg.slice(1)] = decodeURIComponent(b[i]), true) : seg === b[i]))
      return { fn: routes[key], params };
  }
  return null;
}

// 只接受本机页面发来的请求：Host 必须是本机（防 DNS 重绑定）；写操作的 Origin 必须是本应用（防别的网页冒用，让 Claude 乱改文件）
// PORT=0（测试、build-site 让系统给一个空端口）时，listen 好了再按实际端口换
const localHosts = port => new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
let LOCAL_HOSTS = localHosts(PORT);
function trusted(req) {
  if (!LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase())) return false;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  return origin ? LOCAL_HOSTS.has(origin.replace(/^https?:\/\//, '').toLowerCase()) : false;
}

export const server = http.createServer(async (req, res) => {
  try {
    // 解码放在 try 里：地址里有坏的百分号编码（比如 /data/%E0%A4%A）时回 400，不能让整个进程退出
    const url = new URL(req.url, 'http://x');
    const pathname = decodeURIComponent(url.pathname);
    if (!trusted(req)) return send(res, 403, { error: '只接受从 ArtLoom 页面发来的请求' });
    // 对话是一边说一边往回传，单独处理
    if (req.method === 'POST' && url.pathname === '/api/chat') {
      const b = await body(req);
      const text = String(b.text || '').trim();
      if (!text) throw new Error('说点什么再发');
      // 用哪家的 AI：chat.mjs 里的 PROVIDERS（claude、codex）。以后再接别的，在 chat.mjs 加，前端 chat.js 的 AI_PROVIDERS 同时打开
      const provider = b.provider || 'claude';
      if (!PROVIDERS.includes(provider)) throw new Error('暂不支持此 AI：' + provider);
      return chat.send(String(b.ctx || 'home'), text, res, req, { fresh: b.fresh === true, images: Array.isArray(b.images) ? b.images : [], model: String(b.model || 'sonnet'), show: String(b.show || '').trim().slice(0, 200), provider, crops: b.crops === true, blind: b.blind === true });
    }
    // 导出训练集打包成 zip：直接回文件，不是 JSON
    const zipM = req.method === 'POST' && /^\/api\/characters\/([^/]+)\/lora\/zip$/.exec(url.pathname);
    if (zipM) {
      const { files, folder } = loraFiles(decodeURIComponent(zipM[1]), await body(req));
      const buf = makeZip(files.map(f => ({ name: `${folder}/${f.name}`, data: f.data })));
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'Content-Length': buf.length,
        'Content-Disposition': `attachment; filename="lora.zip"; filename*=UTF-8''${encodeURIComponent(folder + '.zip')}` });
      return res.end(buf);
    }
    // 在线服务登录后，浏览器跳回这里（app/mcp.mjs）：直接回一页，不是 JSON
    if (req.method === 'GET' && url.pathname === '/oauth/callback') {
      const r = await finishLogin(url.searchParams), safe = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      return res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>ArtLoom</title><body style="font:16px/1.7 system-ui,sans-serif;max-width:32em;margin:20vh auto;padding:0 1.5em;color:#222;background:#fff"><h1 style="font-size:1.3em">${r.ok ? `已登录${safe(r.name)}` : '登录未完成'}</h1><p>${r.ok ? '可以关闭此页面，回到 ArtLoom 继续使用。' : safe(r.error)}</p></body></html>`);
    }
    const r = match(req.method, url.pathname);
    if (r) return send(res, 200, await r.fn(req, r.params, url));
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/data/')) return sendFile(res, resolveData(pathname.slice(6)), req);
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/thumb/')) return await sendThumb(res, req, pathname.slice(7));
    // 作品用过的、在数据文件夹外面的参考图：/draft-ref/<第几张>/<作品>，小图是 /draft-thumb/…（drafts.mjs 的 draftRefFile）
    const refM = (req.method === 'GET' || req.method === 'HEAD') && /^\/draft-(ref|thumb)\/(\d+)\/(.+)$/.exec(pathname);
    if (refM) { const f = draftRefFile(DATA, refM[3], Number(refM[2])); return refM[1] === 'ref' ? sendFile(res, f, req) : await sendThumbOf(res, req, f); }
    if (req.method === 'GET') return sendFile(res, inside(PUBLIC, pathname === '/' ? 'index.html' : pathname.slice(1)), req);
    send(res, 404, { error: '没有这个接口' });
  } catch (e) {
    send(res, e.code === 404 ? 404 : e.gpuBusy ? 409 : 400, { error: e.message, ...(e.gpuBusy ? { gpuBusy: e.gpuBusy } : {}) });
  }
});

// 端口起不来（被 Windows 预留、被别的程序占着）：说人话、退出码 1，不抛未处理的 error（start.ps1 会把这段弹窗）
server.on('error', e => {
  if (server.listening) { console.error('后台出错：', e); return; }
  console.error(listenErrorMessage(e, PORT));
  process.exit(1);
});
// 是不是被直接运行的（node app/server.mjs、node --watch-path=app app/server.mjs）。Node 24 有 import.meta.main，22 还得自己比路径
function isMain() {
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  if (!process.argv[1]) return false;
  const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const a = real(fileURLToPath(import.meta.url)), b = real(process.argv[1]);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
if (isMain()) server.listen(PORT, '127.0.0.1', () => {
  // 选了即梦的话，开着就先在后台问一遍有哪些模型（要 5 秒左右），点「生成…」时就不用等。之后在设置里才勾上的，存的时候再问（app/draw-choices.mjs）
  const jimengOn = modelChosen('jimeng');
  if (!process.env.RECIPE_JIMENG_MODELS && jimengOn) jimengModels(path.join(APP_DIR, '..'));
  const port = server.address().port;
  try { moveCredentials(SETTINGS); } catch (e) { console.error('移动本机凭证时出错：', e.message); }
  LOCAL_HOSTS = localHosts(port);
  console.log(`ArtLoom 已打开：http://localhost:${port}`); // tests/helpers.mjs、tools/build-site.mjs 从这行读实际端口
  console.log(`数据文件夹：${DATA}${createdDataDirs.has(DATA) ? '（第一次启动，新建的，里面有一张示例角色卡）' : ''}`);
  // 先在后台查一遍 Claude、Codex 装了没有、登录了没有（要一两秒），第一次打开设置就不用等；选了即梦就顺便查还剩多少积分。
  // 测试里关掉（RECIPE_WARM=0），免得每个测试都去跑真的 claude 和即梦 CLI
  recoverDrawJobs(saveToRecipe); // 上次关掉时还没取回、没记进配方的在线出图，接着做
  lanBoot(); // 设置里开了局域网访问才有
  if (process.env.RECIPE_WARM !== '0') { chat.warm(); if (jimengOn) credits('jimeng').catch(() => {}); }
  // 一启动就先把数据理一遍（真实数据上约 250 毫秒，之后没改动就不再理）：不然第一次打开页面要等它
  if (process.env.RECIPE_WARM !== '0') setTimeout(() => { try { tidyIfChanged(); } catch (e) { console.error('整理卡片时出错：', e.message); } }, 0);
  setTimeout(() => warmThumbs().catch(() => {}), 3000);
  setInterval(() => comfyIdleCheck().catch(() => {}), 60e3).unref();
});

