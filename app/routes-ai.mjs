// 「问 AI」对话，加上 ComfyUI、模型文件、转换配方、设定图等其余接口（接在 routes 后面）（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createChat, PROVIDERS } from './chat.mjs';
import { PLAN_STATES, clearDrawPlan, readDrawPlan, writeDrawOptions } from './chat-draw.mjs';
import { DEFAULT_COMFY_PORT, FALLBACK_PORTS, excludedRanges, rangeOf, urlPort, validPort } from './comfy-port.mjs';
import { FIELDS as WF_FIELDS, comfyStatus, comfyUpload, comfyRun, saveWorkflow, workflowId, parseWorkflowText, detectMapping, buildGraph, objectInfo, samplerChoices, checkWorkflow, problemText, isComfyHome, stripLoras } from './comfy.mjs';
import { listModelFiles, schemeParts, parseLoraOverrides, FILE_TYPES, fileByRef, installState, hashFile, fileIdFor, fileEntryFrom, loraChoices } from './schemes.mjs';
import { parseOverrides, editedFields, FIELD_NAMES, settingSize } from './comfy-overrides.mjs';
import { OPERATIONS, refOf, opDetail, faceRefOf } from './operations.mjs';
import { retryConvertRun, cutAtRun } from './convert.mjs';
import { quoteText } from './providers.mjs';
import { sheetPlan, toRefSyntax, EXPRESSIONS } from './sheets.mjs';
import { layeredPath } from './datadir.mjs';
import { codeVersion, compareVersions, backendFilesChanged } from './version.mjs';
import { search as civitaiSearch, modelDetail as civitaiModel, FOLDER_TYPE, TYPES as CIVITAI_TYPES } from './civitai.mjs';
import { SETTINGS, APP_DIR, BOOT, DATA, IMAGE_EXT, STARTED_AT, inside, setOnJsonWrite, readJson, readSettings, settingsProblem, updateSettings, writeJsonAtomic } from './paths.mjs';
import { listRecipes, findRecipe, planRecipe, canScene } from './recipe-call.mjs';
import { addCardRef, listKind, listModels, listStyles, relData, resolveData, safeName } from './cards.mjs';
import { body, imageDims } from './http.mjs';
import { addDraftRuns, recipePath } from './recipes.mjs';
import { openWindow } from './app-window.mjs';
import { loginState, logout, startLogin } from './mcp.mjs';
import { listProviders } from './providers.mjs';
import { capsContext, drawJobs, drawModels, draw3dModels, drawRigModels, drawVideoModels, modelCaps, startDrawJob, cancelDrawJob } from './draw-jobs.mjs';
import { cleanOrigin, runningJobs } from './running-jobs.mjs';
import { jobFeed } from './job-feed.mjs';
import { jobEnded, setJobSource } from './job-announce.mjs';
import { dismissToolJob, listToolJobs } from './tool-jobs.mjs';
import { drawChoices, saveDrawChoices, modelCheck, saveProviderKey } from './draw-choices.mjs';
import { glbInfo } from './glb-info.mjs';
import { draftFile, ensureDrafts, noteSaved } from './drafts.mjs';
import { credits } from './jimeng.mjs';
import { cancelSetup, dismissSetup, setupBusy, setupState, startSetup } from './local-setup.mjs';
import { civitaiDirs, civitaiJobView, civitaiJobs, civitaiKey, startCivitaiInstall } from './civitai-jobs.mjs';
import { RESERVE_MAX_GB, gpuLoad, reserveGB } from './gpu-load.mjs';
import { routes } from './routes.mjs';
import { resolveModelRef } from './model-caps.mjs';
import { WF_DIR, checkGpuFree, allWorkflows, cancelComfyJob, defaultLoras, comfyBusy, setComfyBusy, comfyConfig, comfyHomeFor, comfyUrlFor, comfyIdle, comfyIdleCheck, comfyIdleMinutes, comfyJobView, comfyJobs, comfyPlan, comfyRecord, comfyStartStep, comfyStarting, comfyStep, comfyStopMinutes, comfyTrack, ensureComfy, hashCache, loadWorkflow, localDay, mustWorkflow, normModel, preflight, runComfyJob, saveComfyBatch, saveSchemeAs, saveWorkflowMeta, scanModelFiles, scannedItem, setComposition, setModelWorkflow, stackFor, workflowDetail, workflowSlots, workflowUsers } from './comfy-jobs.mjs';
import { comfyQueueLen, freeComfy, stopComfy } from './comfy-idle.mjs';
import { modelLabel } from './region.mjs';
import { PATCH_DIR, PATCH_PY, addPatchedRun, findRun, opFor, readCharacter, runPy } from './ops.mjs';
import { addSource, removeSource, batchOf, batchView, convertBatches, convertRun, createConvert, localOpts, saveConvertVersion, startBatch } from './convert-jobs.mjs';
import { USES as FIT_USES, loadCatalog, rateModel, readHardware, measuredSpeeds, readLog, annotateCivitai } from './model-fit.mjs';
import { trustedPlugins, pluginsForNodes, pluginEnv, pluginStates, pluginJobs, pluginJobView, pluginBusy, startPluginJob } from './comfy-plugins.mjs';

const jobsSeen = new Set(); // 用户已经知道结果的任务（GET /api/jobs 的 seen）
// 页面发起的、本机 ComfyUI、批量转换做完时告诉登记过的软件；其他工具的由出图命令自己发
setJobSource(() => jobFeed(DATA, runningJobs({ drawJobs, comfyJobs, convertBatches })).jobs);

// 「按这台电脑推荐」用的硬件（model-fit.mjs 的 readHardware：手填 > 从系统读 > ComfyUI > 上次存下的），记 30 秒。
// 读到了就存进本机设置的 hardwareLast，一天内不再跑命令；fresh（模型页的 ↻、改了手填）强制重读
let hwCache = null;
async function currentHardware(fresh = false) {
  if (!fresh && hwCache && Date.now() - hwCache.at < 30000) return hwCache.hw;
  const c = comfyConfig();
  const { hw, last } = await readHardware({ url: c.url, diskDir: c.home || DATA, settings: readSettings(), fresh });
  // 设置文件读不出来就不存（updateSettings 会报错、不动原文件）：硬件照样能用，只是下次还要再读一遍
  if (last) try { updateSettings(s => { s.hardwareLast = last; }); } catch (e) { console.log(e.message); }
  hwCache = { hw, at: Date.now() };
  return hw;
}
// 「模型」页的 ComfyUI 位置和端口（GET /api/comfy/home）
// 视频（POST /api/draw，kind: 'video'）：{ prompt, model, ratio, resolution, duration, audio, frames: [首帧, 尾帧], refs, origin }，图是相对数据文件夹的路径。
// 只报价；同意了和在线出图一样 { resume, approve: true }。能不能做由出图命令查（app/video-providers.mjs 的 videoProblem）
const refFiles = l => (Array.isArray(l) ? l : []).map(r => { const f = resolveData(String(r)); if (!f || !fs.existsSync(f) || !IMAGE_EXT.has(path.extname(f).toLowerCase())) throw new Error('找不到图片：' + r); return f; });
function startVideoQuote(b) {
  const m = drawVideoModels().find(x => x.id === b.model);
  if (!m) throw new Error('本机没有启用这个视频模型：' + b.model);
  if (!b.quote) throw new Error('视频要先报价，同意了再生成');
  if (!String(b.prompt || '').trim() || !/^\d+:\d+$/.test(b.ratio || '')) throw new Error('要有提示词和比例');
  const [first, last, more] = refFiles(b.frames), refs = refFiles(b.refs);
  if (more) throw new Error('首尾帧最多两张');
  const origin = cleanOrigin(b.origin), who = origin?.character;
  return startDrawJob([String(b.prompt).replace(/^--/, ' --'), '--kind', 'video', '--model', m.id, '--ratio', b.ratio, '--name', 'video', '--quote',
    ...(b.resolution ? ['--resolution', String(b.resolution)] : []), ...(b.duration ? ['--duration', String(b.duration)] : []), ...(b.audio === false && m.caps.audio === 'optional' ? ['--no-audio'] : []),
    ...(first ? ['--first-frame', first] : []), ...(last ? ['--last-frame', last] : []), ...refs.flatMap(f => ['--ref', f]),
    ...(who && fs.existsSync(path.join(DATA, 'characters', who, 'character.json')) ? ['--character', who] : [])], { origin, model: m.name, count: 1, engine: 'api', media: 'video' });
}
// 3D 模型（kind: '3d'）：{ prompt?, model, texture, faces?, refs, views?, origin }。同样只报价，同意了 { resume, approve: true }；收不收由出图命令查（model3d-providers.mjs 的 problem3d）
const loginProvider = id => { const p = listProviders(DATA).find(x => x.id === id && x.mcp); if (!p) throw new Error('没有这个可登录的服务：' + id); return p; };
function start3dQuote(b) {
  const m = draw3dModels().find(x => x.id === b.model);
  if (!m) throw new Error('本机没有启用这个 3D 模型接口：' + b.model);
  if (!b.quote) throw new Error('3D 模型要先报价，同意了再生成');
  const refs = refFiles(b.refs), prompt = String(b.prompt || '').trim(), origin = cleanOrigin(b.origin), who = origin?.character;
  if (!refs.length && !prompt) throw new Error('请提供图片或文字描述');
  return startDrawJob([...(prompt ? [prompt.replace(/^--/, ' --')] : []), '--kind', '3d', '--model', m.id, '--name', 'model', '--quote',
    ...(b.texture ? ['--texture', String(b.texture)] : []), ...(b.faces ? ['--faces', String(b.faces)] : []), ...refs.flatMap(f => ['--ref', f]),
    ...(refs.length && Array.isArray(b.views) && b.views.length ? ['--views', b.views.map(String).join(',')] : []),
    ...(who && fs.existsSync(path.join(DATA, 'characters', who, 'character.json')) ? ['--character', who] : [])], { origin, model: m.name, count: 1, engine: 'api', media: '3d' });
}
// 绑定骨骼（kind: 'rig'）：{ file: 作品里的 GLB, model, topology, skeleton?, origin }。同样只报价；收不收由出图命令查（rig3d-providers.mjs 的 problemRig）
const rigFile = rel => { const f = draftFile(DATA, String(rel || ''), { video: true }); if (!f || !/\.glb$/i.test(f) || !fs.existsSync(f)) throw new Error('找不到这个 GLB 模型：' + rel); return f; };
function startRigQuote(b) {
  const m = drawRigModels().find(x => x.id === b.model), f = rigFile(b.file);
  if (!m) throw new Error('本机没有启用这个绑定骨骼的服务：' + b.model);
  if (!b.quote) throw new Error('绑定骨骼要先报价，同意了再开始');
  return startDrawJob(['--rig', f, '--model', m.id, '--quote', ...(b.topology ? ['--topology', String(b.topology)] : []), ...(b.skeleton ? ['--skeleton', String(b.skeleton)] : [])], { origin: cleanOrigin(b.origin), model: m.name, count: 1, engine: 'api', media: 'rig' });
}
function comfyHomeView() {
  const c = comfyConfig(), s = readSettings(), port = Number(s.comfyPort);
  return { home: c.home || '', setting: s.comfyHome || '', url: c.url, port: urlPort(c.url), portSetting: validPort(port) ? port : null, defaultPort: DEFAULT_COMFY_PORT };
}
async function comfyResourceView() {
  const s = readSettings(), g = await gpuLoad();
  return { reserveGB: reserveGB(s), freeMinutes: comfyIdleMinutes(), stopMinutes: comfyStopMinutes(), gpuCheck: s.comfyGpuCheck !== false,
    gpu: g && g.used != null ? { used: g.used, total: g.total } : null };
}
// 本机 ComfyUI models 里有哪些文件（小写文件名）；没找到 ComfyUI 返回 null
async function installedNames() {
  try { const sc = await scanModelFiles(); return sc.found ? new Set(sc.files.map(f => String(f.name).toLowerCase())) : null; } catch { return null; }
}

// ComfyUI 正在出图（ArtLoom 自己的任务，或者 ComfyUI 队列里有活）：返回说明，闲着返回 ''。装插件前问
async function comfyBusyText() {
  if (comfyBusy) return 'ComfyUI 正在出图，等出完再装插件';
  const n = await comfyQueueLen(comfyConfig().url);
  return n ? `ComfyUI 队列里还有 ${n} 单在出，等出完再装插件` : '';
}

// 本机 ComfyUI 出图（设定图「生成…」的出图条）：张数、LoRA 强度（{ 模型文件 id: 强度 }，只管这一批，出图命令记进出图记录）、
// 改参数（负向、seed、参考图强度和起始）→ tools/draw.mjs 的选项。写错了先报，不等 ComfyUI 启动
export function localDrawArgs(b, m) {
  const out = [];
  const [lo, hi] = m.caps?.count || [1, 1];
  const n = parseInt(b.count, 10);
  if (Number.isFinite(n) && n > 1) out.push('--count', String(Math.min(hi, Math.max(lo, n))));
  if (b.loras && typeof b.loras === 'object' && Object.keys(b.loras).length) {
    if (!m.caps?.loras) throw new Error(`${m.name} 不能挂 LoRA`);
    for (const [k, v] of Object.entries(parseLoraOverrides(b.loras))) out.push('--lora', `${k}=${v}`);
  }
  const ps = b.params && typeof b.params === 'object' ? b.params : {};
  const can = new Set(m.caps?.params || []);
  const numIn = (k, lo2, hi2, flag) => {
    if (ps[k] == null || ps[k] === '') return;
    const v = Number(ps[k]);
    if (!Number.isFinite(v) || v < lo2 || v > hi2) throw new Error(`${k} 要写 ${lo2}～${hi2}`);
    if (can.has(k)) out.push(flag, String(v));
  };
  if (ps.negative != null && String(ps.negative).trim() && can.has('negative')) out.push('--negative', String(ps.negative).slice(0, 4000));
  if (ps.seed != null && ps.seed !== '') {
    const v = Number(ps.seed);
    if (!Number.isInteger(v) || v < 0) throw new Error('seed 要写不小于 0 的整数');
    if (can.has('seed')) out.push('--seed', String(v));
  }
  numIn('refWeight', 0, 2, '--ref-weight');
  numIn('refStart', 0, 1, '--ref-start');
  return out;
}

// 「问 AI」出图提议（app/chat-draw.mjs）要的东西：每句话之前现取一次（硬件、ComfyUI 开没开、本机装了哪些文件要等），
// 写好 .chat/draw-options.json；说完后校验提议用同一份
const FIT_WORDS = { smooth: '流畅', runs: '可运行', no: '无法运行' };
async function drawPlanEnv() {
  const files = listModelFiles(DATA);
  const profiles = listModels().filter(m => !m._error).map(m => ({ ...m, _loras: defaultLoras(m, files) }));
  // 硬件：模型页读过的（hwCache）或存下的、手填的；这里不跑检测命令、不写设置（每句话都要取，不能慢）
  const hwNow = async () => hwCache?.hw || (await readHardware({ settings: readSettings(), detect: async () => null })).hw;
  const [hw, names, comfyUp] = await Promise.all([hwNow().catch(() => null), installedNames(), comfyStatus(comfyConfig().url).then(Boolean, () => null)]);
  const catalog = loadCatalog(DATA).models, measured = measuredSpeeds(readLog(DATA));
  let scan = null;
  try { scan = names ? installState(files, await scanModelFiles()).state : null; } catch { /* 看不了本机装了什么：都列 */ }
  const fits = new Map();
  return {
    models: drawModels().models, profiles,
    readRecipe: id => { const p = typeof id === 'string' && id && recipePath(id); try { return p && fs.existsSync(p) ? readJson(p) : null; } catch { return null; } },
    recipes: () => listKind('recipes', 'recipe.json'),
    loraIds: pid => {
      const prof = profiles.find(m => m.id === pid);
      return new Set([...(prof?._loras || []).map(l => l.file), ...(prof?.comfy?.checkpoint ? loraChoices(prof, files, scan).loras.map(l => l.id) : [])]);
    },
    loraName: id => (f => f?.short || f?.name || id)(files.find(f => f.id === id)),
    fitOf: pid => {
      if (fits.has(pid)) return fits.get(pid);
      const e = catalog.find(x => (x.schemes || []).includes(pid));
      let out = { fit: null, secs: measured[pid]?.secs || null };
      if (e && hw) {
        const r = rateModel(e, hw, { names, measured });
        const q = r.quants.find(x => x.installed) || r.quants[Math.max(0, r.rec)];
        out = { fit: FIT_WORDS[q?.fit?.status] || null, secs: out.secs || q?.secs || null };
      }
      fits.set(pid, out);
      return out;
    },
    comfyUp,
    refExists: rel => { const f = typeof rel === 'string' && resolveData(rel); return !!f && fs.existsSync(f) && IMAGE_EXT.has(path.extname(f).toLowerCase()); },
  };
}
export const chat = createChat({
  DATA,
  drawPlan: {
    prepare: async ctx => { clearDrawPlan(DATA); const env = await drawPlanEnv(); writeDrawOptions(DATA, ctx, env); return env; },
    read: env => readDrawPlan(DATA, env),
  },
  readCards: () => ({ characters: listKind('characters', 'character.json'), styles: listStyles() }),
  resolveImage: rel => { const p = typeof rel === 'string' && resolveData(rel); return p && IMAGE_EXT.has(path.extname(p).toLowerCase()) ? p : null; },
});
setOnJsonWrite(chat.noteWrite);
// 出好的图记进配方（POST /api/draw 的 save）；后台重启后接着记也用它（server.mjs 启动时的 recoverDrawJobs）
export const saveToRecipe = save => ({ files }) => {
  try { return { runs: addDraftRuns(String(save.recipe), { ...save, files }).map(r => r.duplicate ? { id: r.run.id, duplicate: true } : { id: r.id }) }; }
  catch (e) { console.error('出图没有记进配方：', e.message); return { saveError: e.message }; }
};
// 修手、修脸用哪个模型：能直接出图的在线模型（即梦、在线接口，/api/region/models 里 online 的那些）都行，不用在档案里写 operations；别的照档案
function fixModel(opId, model) {
  const online = drawModels().models.find(m => m.id === model && m.kind === 'online' && m.maxRefs !== 0);
  return online && OPERATIONS[opId]?.input === 'region' ? { op: OPERATIONS[opId], prof: { name: online.name, refSyntax: online.refSyntax || '', operations: {} }, online } : opFor(opId, model);
}

Object.assign(routes, {
  'GET /api/chat': (req, p, url) => chat.thread(url.searchParams.get('ctx') || 'home', PROVIDERS.includes(url.searchParams.get('provider')) ? url.searchParams.get('provider') : 'claude'),
  // 设置里显示：每家 AI 能不能用；Codex 没登录时可以点「登录 Codex」
  'GET /api/ai/status': async () => Object.fromEntries(await Promise.all(PROVIDERS.map(async p => [p, await chat.status(p)]))),
  'POST /api/codex/login': () => chat.codexLogin(),
  'POST /api/claude/login': () => chat.claudeLogin(),
  'POST /api/claude/login/code': async req => chat.claudeLoginCode((await body(req)).code),
  'POST /api/chat/stop': () => ({ stopped: chat.stop() }),
  'POST /api/chat/undo': async req => { const b = await body(req); return chat.undo(b.ctx, b.turn); },
  'POST /api/chat/reset': async req => { const b = await body(req); return chat.reset(b.ctx); },
  // 对话里的出图卡片：记下状态（点了出图、出好了、不要了、停了……），刷新页面接得上。{ ctx, turn, index, state, job?, runs?, files?, error? }
  // 只记状态，不出图：出图照旧由页面调 POST /api/recipes/:id/comfy、POST /api/draw（用户点了才调）
  'POST /api/chat/plan': async req => chat.setPlan(await body(req), PLAN_STATES),
  // 设置里的「清理缓存」：AI 看图用的缩略图、打分裁的手和脸
  'GET /api/cache': () => chat.cacheInfo(),
  // ComfyUI 开着没有（模型档案里写了 comfy.url 就用那个，默认本机 8188）
  // local：这台电脑选了带 ComfyUI 工作流的模型（顶栏的小圆点只在这时显示）；idleSince：从什么时候开始闲着（后台每分钟看一次时记的）
  // 本机 ComfyUI 装在哪（不去问 ComfyUI）：setting 是本机设置里写的，auto 是自动找到的
  // url、port：现在连的地址和端口；portSetting：本机设置的 comfyPort（没写是 null，用档案或默认 8188）
  'GET /api/comfy/home': () => comfyHomeView(),
  // 「模型」页换 ComfyUI 的端口：{ port }，传空或 0 就是改回默认（档案写的或 8188）。
  // 下次启动 ComfyUI 时用（加 --port）；Windows 预留了的、和 ArtLoom 自己一样的端口不让存
  'POST /api/comfy/port': async req => {
    const raw = (await body(req)).port, port = raw === '' || raw == null ? 0 : Number(raw);
    if (port && !validPort(port)) throw new Error('端口要是 1024～65535 的整数');
    if (port && port === req.socket.localPort) throw new Error('这是 ArtLoom 自己的端口，换一个');
    const r = port && rangeOf(port, await excludedRanges());
    if (r) throw new Error(`${port} 在 Windows 现在预留的 ${r.start}–${r.end} 里，ComfyUI 用不了，换一个（比如 ${FALLBACK_PORTS[0]}）`);
    updateSettings(s => { if (port) s.comfyPort = port; else delete s.comfyPort; });
    return comfyHomeView();
  },
  // 「模型」页选 ComfyUI 的文件夹：{ home }，传空就是改回自动找。要选便携版那一层（里面有 ComfyUI 和 python_embeded）
  'POST /api/comfy/home': async req => {
    const dir = String((await body(req)).home || '').trim().replace(/^"(.*)"$/, '$1');
    let abs = '';
    if (dir) {
      abs = path.resolve(dir);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('找不到这个文件夹：' + dir);
      if (!isComfyHome(abs)) throw new Error('此文件夹中未找到 ComfyUI。便携版选择包含 ComfyUI 和 python_embeded 的文件夹，桌面版选择包含 ComfyUI 和 standalone-env 的文件夹，其他装法选择包含 main.py 和 venv 的文件夹');
    }
    updateSettings(s => { if (abs) s.comfyHome = abs; else delete s.comfyHome; });
    return comfyHomeView();
  },
  'GET /api/comfy/status': async () => {
    const c = comfyConfig(), status = await comfyStatus(c.url), queue = status ? await comfyQueueLen(c.url) : null;
    return { status, url: c.url, home: c.home, starting: !!comfyStarting, busy: !!comfyBusy, queue, local: listModels().some(m => m.comfy?.workflow && (!Array.isArray(readSettings().models) || readSettings().models.includes(m.id))),
      idleFreeMinutes: comfyIdleMinutes(), autoFreedAt: comfyIdle.freedAt || null, idleStopMinutes: comfyStopMinutes(), autoStoppedAt: comfyIdle.stoppedAt || null,
      idleSince: status && !comfyBusy && !queue && comfyIdle.upSince ? comfyIdle.idleSince || null : null };
  },
  // 「模型」页「资源占用」：给别的程序留多少显存、闲多久释放和关闭、出图前看不看显卡；gpu 是现在的显存占用（读不到是 null）
  'GET /api/comfy/resource': () => comfyResourceView(),
  // 改其中几项：{ reserveGB?, freeMinutes?, stopMinutes?, gpuCheck? }；0 = 不预留、不自动。预留的下次启动 ComfyUI 生效
  'POST /api/comfy/resource': async req => {
    const b = await body(req), set = {};
    for (const [k, key, max] of [['reserveGB', 'comfyReserveVramGB', RESERVE_MAX_GB], ['freeMinutes', 'comfyIdleFreeMinutes', 1440], ['stopMinutes', 'comfyIdleStopMinutes', 1440]]) {
      if (b[k] === undefined) continue;
      const n = Number(b[k]);
      if (b[k] === null || b[k] === '' || !(n >= 0 && n <= max)) throw new Error(`数值应为 0～${max}`);
      set[key] = n;
    }
    if (b.gpuCheck !== undefined) set.comfyGpuCheck = b.gpuCheck === true;
    updateSettings(s => { Object.assign(s, set); });
    return comfyResourceView();
  },
  // 测试用：马上按「现在」或给的时间（now）检查一次闲置释放
  'POST /api/comfy/idle-check': async req => { const b = await body(req); return comfyIdleCheck(b.now ? Number(b.now) : undefined); },
  'POST /api/comfy/start': async () => { const c = comfyConfig(); const url = await ensureComfy(c.url, c.home); return { status: await comfyStatus(url), url }; },
  // 释放显存：让 ComfyUI 把模型从显卡和内存里卸掉（不关程序，下次出图重新读，第一张会慢）
  'POST /api/comfy/free': async () => {
    const c = comfyConfig();
    if (comfyBusy || await comfyQueueLen(c.url)) throw new Error('正在出图，等出完再释放');
    if (!(await comfyStatus(c.url))) return { freed: false };
    await freeComfy(c.url);
    return { freed: true };
  },
  'POST /api/comfy/stop': async () => {
    const { url } = comfyConfig();
    if (comfyBusy || await comfyQueueLen(url)) throw new Error('正在出图，等出完再关');
    return stopComfy(url);
  },
  'GET /api/comfy/jobs': () => comfyJobs.slice(-10).map(comfyJobView),
  // 停下本机出图：让 ComfyUI 停掉正在算的那张（/interrupt），这一批后面的不再交；出好的照样记在出图记录里
  'POST /api/comfy/jobs/:id/cancel': (req, { id }) => cancelComfyJob(id),
  // 正在出的图和刚出完的（配方页、设定图、新造型、局部重绘、转换配方、批量重转、修手修脸、试跑）：页面角落的「出图中」小卡轮询这里。
  // 别的软件也读这里来提醒，字段说明在 docs/jobs-api.md
  'GET /api/jobs': () => jobFeed(DATA, runningJobs({ drawJobs, comfyJobs, convertBatches, toolJobs: listToolJobs(DATA) }), jobsSeen),
  // 页面已经让用户看到结果、弹过通知了：别的软件不用再提醒（只记在内存里）
  'POST /api/jobs/:id/seen': (req, { id }) => { jobsSeen.add(String(id).slice(0, 200)); return { ok: true }; },
  // 「其他工具」里结束了的一条：从列表移除（不动作品和出图记录）
  'POST /api/jobs/:id/dismiss': (req, { id }) => dismissToolJob(DATA, id),
  // 正在出的图（只读）：重启 ArtLoom.cmd 先问这里，有的话弹窗确认（在线出图重启后接得上，draw-jobs.mjs 的 recoverDrawJobs；本机 ComfyUI 的任务只在内存里，重启就丢）
  'GET /api/busy': () => {
    const draw = [...drawJobs.values()].filter(j => j.state === 'running').length;
    const comfy = comfyJobs.filter(j => j.state === 'running').length;
    // 批量重转：正在转（不算停在报价等确认的；出图命令那部分已经算在 draw 里，这里只多算本机步骤那种）
    const batch = [...convertBatches.values()].filter(b => b.state === 'running' && !b.job).length;
    const download = civitaiJobs.filter(j => j.state === 'running').length + (setupBusy() ? 1 : 0);
    const plugin = pluginBusy() ? 1 : 0; // 装插件到一半重启，custom_nodes 里会留下装了一半的
    return { draw, comfy, batch, download, plugin, running: draw + comfy + batch + plugin };
  },
  // ---- 本机出图一键安装（app/local-setup.mjs）----
  'GET /api/local-setup': async () => setupState(await currentHardware()),
  'POST /api/local-setup/start': async req => startSetup(await body(req), await currentHardware()),
  'POST /api/local-setup/cancel': () => cancelSetup(),
  'POST /api/local-setup/dismiss': () => dismissSetup(),

  // ---- ComfyUI 插件（app/comfy-plugins.mjs）：只装可信名单里的（模型档案、工作流里写明的 plugins）----
  // { home, reason（不空 = 装、更新做不了，页面按钮变灰）, git, plugins: [{ name, repo, dir, nodes, from, installed, git }], bad, jobs }
  'GET /api/comfy/plugins': async () => {
    const home = comfyConfig().home || '';
    const { plugins, bad } = trustedPlugins(DATA);
    const env = await pluginEnv(home);
    return { home, reason: env.reason, git: env.git, plugins: pluginStates(plugins, home), bad, jobs: pluginJobs.map(pluginJobView) };
  },
  'GET /api/comfy/plugins/jobs': () => pluginJobs.map(pluginJobView),
  // 装、更新、卸载：{ dir }（可信名单里的插件文件夹名）→ 任务。页面先弹确认框才发
  'POST /api/comfy/plugins/:action': async (req, { action }) => {
    const b = await body(req);
    return startPluginJob(action, b.dir, { data: DATA, home: comfyConfig().home || '', comfyBusy: comfyBusyText });
  },
  // 代码有没有更新：后台启动时记下的版本（BOOT）比现在磁盘上的。?page=页面打开时拿到的 public（页面代码的修改时间）
  // restart：后台代码变了，要重启后台；reload：只有页面变了，刷新就行。pid 给「正在重启…」认新后台用（?quick 只回 pid，不查 git）
  // port：后台实际在听的端口（设了 PORT 就是它），设置的「关于」显示本地链接用
  'GET /api/version': async (req, p, url) => {
    const port = req.socket.localPort;
    if (url.searchParams.has('quick')) return { pid: process.pid, startedAt: STARTED_AT, port }; // 「正在重启…」每半秒问一次，只要 pid
    const boot = await BOOT, now = await codeVersion(APP_DIR);
    const changedFiles = boot.head && now.head && boot.head !== now.head ? await backendFilesChanged(path.join(APP_DIR, '..'), boot.head, now.head) : undefined;
    // settingsError：本机设置读不出来（顶栏提示，app/settings-file.mjs）
    return { pid: process.pid, startedAt: STARTED_AT, port, running: boot, now, settingsError: settingsProblem(), ...compareVersions(boot, now, { pageVersion: url.searchParams.get('page'), changedFiles }) };
  },
  // 在页面里重启后台：页面先问过 /api/busy、用户点了确定才发。后台自己退出就没人拉起了，
  // 所以另开一个 tools/start.ps1 -Restart -NoWindow -NoPrompt（不弹「有图在出」的框，不再开窗口），由它关掉这个进程、起新的。
  // 只有 POST，GET 不会触发；和别的写接口一样要本应用的 Origin（trusted()）
  'POST /api/restart': () => {
    const script = path.join(APP_DIR, '..', 'tools', 'start.ps1');
    // 不能用 spawn 的 detached：没有控制台的 PowerShell 5.1 一句不跑就退出（退出码 0）。
    // 所以先开一个短命的 PowerShell，让它用 Start-Process 另起一个隐藏窗口的 PowerShell 跑 start.ps1，那个和这个进程没有关系，关掉这里它照样跑
    const q = s => "'" + s.replace(/'/g, "''") + "'";
    const inner = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `"${script}"`, '-Restart', '-NoWindow', '-NoPrompt'];
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Start-Process powershell.exe -WindowStyle Hidden -ArgumentList ${inner.map(q).join(',')}`];
    if (process.env.RECIPE_RESTART_DRYRUN) return { ok: true, dry: true, args }; // 测试用：不真重启
    if (process.platform !== 'win32') throw new Error('只有 Windows 上能在页面里重启，别的系统请在终端里重开 node app/server.mjs');
    // 等回复发出去再开，免得页面收不到
    setTimeout(() => spawn('powershell.exe', args, { stdio: 'ignore', windowsHide: true, cwd: path.join(APP_DIR, '..') }).on('error', e => console.error('重启失败：', e.message)), 100);
    return { ok: true, pid: process.pid };
  },

  // ---- 角色页「设定图」的「生成…」：按 character-design 的模板挑参考图、写提示词（app/sheets.mjs），出图交给 tools/draw.mjs ----
  // 方案：?character&op&look&variant&expression&model（新造型 op=outfit 加 outfit、inspo 可以写两次）→ { refs, prompt, ratio, target, note, missing, style, promptTodo?, expressions }
  'GET /api/sheets/plan': (req, p, url) => {
    const q = { ...Object.fromEntries(url.searchParams), inspo: url.searchParams.getAll('inspo') };
    const c = listKind('characters', 'character.json').find(x => x.id === q.character);
    if (!c) throw Object.assign(new Error('找不到这个角色'), { code: 404 });
    // 提示词写法照模型能力的 promptStyle：英文标签的（NoobAI 这类）换成标签版
    const caps = q.model ? modelCaps(q.model) : null;
    const plan = sheetPlan(c, { ...q, style: caps?.promptStyle || '', dims: rel => { const f = resolveData(rel); try { return f ? imageDims(f, fs.statSync(f)) : null; } catch { return null; } } });
    if (plan.error) throw new Error(plan.error);
    const prof = listModels().find(m => m.id === (caps?.id || q.model));
    return { ...plan, prompt: toRefSyntax(plan.prompt, prof?.refSyntax), expressions: EXPRESSIONS.map(e => e[0]) };
  },
  // 能出图的模型，只列这台电脑选了的（设置的「出图模型」或 tools/setup.ps1 -ChooseModels 记在 settings.local.json 的 models）：
  // 即梦按 CLI 的模型列表一项一项列（id 写成 jimeng:<即梦里的模型名>，带比例、分辨率、张数、参考图上限），再加有 ComfyUI 工作流的模型档案
  'GET /api/draw/models': () => drawModels().models,
  'GET /api/draw/video-models': () => drawVideoModels(),
  'GET /api/draw/3d-models': () => draw3dModels(),
  // 能绑定骨骼的服务，和这个模型的面数、骨骼数：?file=drafts/…/x.glb
  'GET /api/draw/rig-models': (req, p, url) => ({ models: drawRigModels(), info: glbInfo(rigFile(url.searchParams.get('file'))) }),
  // 出图条的「＋ LoRA」：?model=<档案 id> → { arch, checked: 看过本机装了没有, loras: [{ id, name, file, strength, trigger, installed }] }
  // 只列装好的、和这个方案底模同一系的（schemes.mjs 的 loraChoices）；不能挂 LoRA 的模型给空的
  'GET /api/draw/loras': async (req, p, url) => {
    const prof = listModels().find(m => m.id === url.searchParams.get('model'));
    if (!prof) throw new Error('没有这个模型档案：' + url.searchParams.get('model'));
    if (!prof.comfy?.checkpoint) return { arch: null, checked: false, loras: [] };
    const files = listModelFiles(DATA);
    let sc = null;
    try { sc = await scanModelFiles(); } catch { /* 看不了本机装了什么：都列 */ }
    const state = sc?.found ? installState(files, sc).state : null;
    return { ...loraChoices(prof, files, state), checked: !!state };
  },
  // 设置里的「出图模型」：能选哪些、选了哪些（chosen 没写过是 null = 全都能用），本地模型带状态（ComfyUI、工作流、模型文件）
  'GET /api/draw/choices': () => drawChoices(),
  // 存选了哪些：{ models: [id] }，只改 settings.local.json 的 models；马上生效，不用重启（GET /api/draw/models 每次现读设置）
  'POST /api/draw/choices': async req => saveDrawChoices((await body(req)).models),
  // 在线接口的 key：{ key }（空 = 删掉）。只存本机设置，回答里不带 key
  'POST /api/providers/:id/key': async (req, { id }) => saveProviderKey(id, (await body(req)).key),
  // 要登录的在线服务（app/mcp.mjs）：开始登录 → { url }，页面在浏览器里打开；登录完跳回 /oauth/callback（server.mjs）；页面隔一会儿问一次好了没有
  // { open: true }：页面自己开不了窗口（嵌在别的软件里、弹窗被拦），由后台用 Edge / Chrome 开；opened 是开没开成
  'POST /api/providers/:id/login': async (req, { id }) => {
    const { open } = await body(req);
    const url = await startLogin(loginProvider(id), { file: SETTINGS, redirect: `http://127.0.0.1:${req.socket.localPort}/oauth/callback` });
    return { url, opened: open === true && await openWindow('login:' + id, url) };
  },
  'GET /api/providers/:id/login': (req, { id }) => loginState(loginProvider(id), SETTINGS),
  'POST /api/providers/:id/logout': async (req, { id }) => { await logout(loginProvider(id), { file: SETTINGS }); return drawChoices(); },
  // 即梦的模型列表还在后台问（pending）、上次问失败的原因（jimengError）
  'GET /api/draw/models-status': () => { const d = drawModels(); return { pending: d.pending, jimengError: d.jimengError }; },
  // 「创作」页选了配方：{ recipe, version?, scene?, model?（/api/draw/models 的 id，不写照配方） } → 这一次会用的模型、比例、提示词、参考图。只读，不出图
  // scenable：提示词里单独写了画面，能用 scene 换；不能换时 scene 不起作用
  'POST /api/create/plan': async req => {
    const b = await body(req), ctx = capsContext(), files = listModelFiles(DATA);
    ctx.profiles = ctx.profiles.map(m => ({ ...m, _loras: defaultLoras(m, files) }));
    const r = findRecipe(listRecipes(DATA), b.recipe);
    if (!r) throw new Error('找不到这个配方：' + b.recipe);
    const jm = String(b.model || '').match(/^jimeng:(.+)/)?.[1];
    const want = { version: b.version || undefined, ...(jm ? { jimengModel: jm } : b.model ? { model: String(b.model) } : {}) };
    let p = planRecipe(r, want, ctx);
    const scenable = canScene(p.prompt), scene = String(b.scene || '').trim();
    if (scene && scenable) p = planRecipe(r, { ...want, scene }, ctx);
    return { recipe: r.id, version: p.recipe.version, scenable, profile: p.profile, model: p.jimengModel ? 'jimeng:' + p.jimengModel : p.model, ratio: p.ratio, resolution: p.resolution || '',
      prompt: p.prompt, refs: p.refs, loras: p.loras, character: p.character, notes: p.notes };
  },
  // 出图：{ prompt, model, ratio, resolution?, refs: [数据文件夹里的路径], name?, quote?: true }，
  // 或按配方出 { recipe: { id, version, scene? }, model, ratio… }（提示词、参考图、参数照配方，草稿里记着配方和版本；refs 是另加的参考图），或 { resume, maxCredits }（即梦）、{ resume, approve: true }（在线接口）
  // 即梦先 quote 报价（不扣分），页面上用户点了「出图」才带 maxCredits 续跑。返回任务 id，GET /api/draw/jobs/:id 看进度
  'POST /api/draw': async req => {
    const b = await body(req);
    let args;
    if (!b.resume && b.kind === 'video') return startVideoQuote(b);
    if (!b.resume && b.kind === '3d') return start3dQuote(b);
    if (!b.resume && b.kind === 'rig') return startRigQuote(b);
    const m = b.resume ? null : drawModels().models.find(x => x.id === b.model);
    if (!b.resume && !m) throw new Error('本机没有这个出图模型：' + b.model);
    if (b.resume && /^(api|vid|m3d|rig)-/.test(b.resume)) {
      if (b.approve !== true) throw new Error('先看报价，同意了再出');
      args = ['--resume', String(b.resume), '--approve'];
    } else if (b.resume) {
      const n = parseInt(b.maxCredits, 10);
      if (!(n >= 0)) throw new Error('要写同意花的积分上限');
      args = ['--resume', String(b.resume), '--max-credits', String(n)];
    } else {
      const rc = b.recipe && typeof b.recipe === 'object' ? b.recipe : null;
      if ((!b.prompt && !rc) || !b.model || !/^\d+:\d+$/.test(b.ratio || '')) throw new Error('要有提示词、模型和比例');
      const refs = (b.refs || []).map(r => { const f = resolveData(String(r)); if (!f || !fs.existsSync(f)) throw new Error('找不到参考图：' + r); return f; });
      if (m.maxRefs != null && refs.length > m.maxRefs) throw new Error(`${m.name} 最多传 ${m.maxRefs} 张参考图`);
      args = [...(rc ? ['--recipe', String(rc.id), ...(rc.version ? ['--version', String(rc.version)] : []), ...(String(rc.scene || '').trim() ? ['--scene', String(rc.scene)] : [])] : [String(b.prompt).replace(/^--/, ' --')]), '--model', m.engine === 'jimeng' ? 'jimeng' : m.id, '--ratio', b.ratio, ...refs.flatMap(f => ['--ref', f]),
        ...(rc && !b.name ? [] : ['--name', String(b.name || 'sheet').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)])];
      if (m.engine === 'jimeng') {
        if (m.ratios && !m.ratios.includes(b.ratio)) throw new Error(`${m.name} 没有 ${b.ratio} 这个比例`);
        const res = m.resolutions.includes(b.resolution) ? b.resolution : m.defaultResolution;
        const count = Math.min(m.countMax, Math.max(m.countMin, parseInt(b.count, 10) || m.countMin));
        args.push('--jimeng-model', m.jimengModel, '--resolution', res, '--count', String(count));
        if (b.loras && Object.keys(b.loras).length) throw new Error('即梦不能挂 LoRA');
      } else if (m.engine === 'api') { // 比例、分辨率、张数超没超出图命令会查
        const [lo, hi] = m.caps.count, res = m.caps.resolutions?.includes(b.resolution) ? b.resolution : m.caps.defaultResolution;
        args.push('--count', String(Math.min(hi, Math.max(lo, parseInt(b.count, 10) || lo))), ...(res ? ['--resolution', res] : []));
        if (b.loras && Object.keys(b.loras).length) throw new Error('在线模型不能挂 LoRA');
      } else args.push(...localDrawArgs(b, m));
      // 从角色页发起的（设定图、新造型）：记下画的是谁
      const who = cleanOrigin(b.origin)?.character;
      if (who && fs.existsSync(path.join(DATA, 'characters', who, 'character.json'))) args.push('--character', who);
      if (b.quote) args.push('--quote');
      else if (m.engine === 'comfyui') await checkGpuFree(b, comfyConfig().url);
      else if (m.engine === 'jimeng') throw new Error('即梦先报价，同意了再出');
      else if (m.engine === 'api') throw new Error('在线模型先报价，同意了再出');
    }
    // origin：从哪发起（配方、设定图、新造型、局部重绘），页面角落的「出图中」小卡用（app/running-jobs.mjs）；接着出报过价的单不用再给
    // save：{ recipe, version, variant?, model?, how? }，按报价出图时带上，出好由后台记进这一版的出图记录（result.runs），
    // 页面刷新、关掉也不会漏。记不进去（版本删了……）不算出图失败：图在草稿里，原因写在 result.saveError
    const save = b.resume && b.save ? b.save : null;
    if (save && !readJson(recipePath(String(save.recipe))).versions?.some(v => v.id === save.version)) throw new Error('没有这个版本：' + save.version);
    const onDone = save && saveToRecipe(save);
    return startDrawJob(args, b.resume ? { origin: cleanOrigin(b.origin) } : { origin: cleanOrigin(b.origin), model: m.name.replace(/[（(][^）)]*[）)]\s*$/, ''), count: parseInt(b.count, 10) || 1, engine: m.engine }, onDone, save);
  },
  // 停下出图命令的任务（本机出图、报价）：结束子进程。即梦已经交出去的停不了（照样扣积分），返回 409
  'POST /api/draw/jobs/:id/cancel': (req, { id }) => cancelDrawJob(id, comfyConfig().url),
  'GET /api/draw/jobs/:id': (req, { id }) => {
    const j = drawJobs.get(id);
    if (!j) throw Object.assign(new Error('找不到这个出图任务'), { code: 404 });
    return { id, state: j.state, result: j.result, error: j.error, ...(j.resumable ? { resumable: j.resumable } : {}), log: j.log.slice(-8), progress: j.state === 'running' && j.progress ? { ...j.progress, elapsed: Math.round((Date.now() - j.progress.startedAt) / 1000) } : null };
  },
  // 新造型的衣服参考图（用户自己找的，只学款式）：{ filename, dataBase64 } → { file }。
  // 放在草稿的 _inspo/ 里（不进 git，作品页不列），同样的图只存一份；出图接口只认数据文件夹里的图，所以要先存下来
  'POST /api/draw/inspo': async req => {
    const b = await body(req);
    const ext = path.extname(String(b.filename || '')).toLowerCase() || '.png';
    if (!IMAGE_EXT.has(ext)) throw new Error('只能传图片');
    const buf = Buffer.from(String(b.dataBase64 || ''), 'base64');
    if (!buf.length) throw new Error('图是空的');
    const dir = path.join(ensureDrafts(DATA), '_inspo');
    fs.mkdirSync(dir, { recursive: true });
    const name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16) + ext;
    if (!fs.existsSync(path.join(dir, name))) fs.writeFileSync(path.join(dir, name), buf);
    return { file: `drafts/_inspo/${name}` };
  },
  // 草稿（设定图出好的、角色页「草稿」里挑的，drafts/…）存进角色：{ file（相对数据文件夹的路径）, look, view, note }；复制一份，草稿留着
  'POST /api/characters/:id/refs/from-drafts': async (req, { id }) => {
    const b = await body(req);
    const f = draftFile(DATA, b.file);
    if (!f || !fs.existsSync(f)) throw new Error('找不到这张作品：' + b.file);
    const r = addCardRef('characters', id, { filename: path.basename(f), data: fs.readFileSync(f), note: b.note, look: b.look || '', view: b.view || '', analyzed: true });
    noteSaved(f, `characters/${id}/${r.file}`); // 角色里已经有一样的图也记：都算收过了
    return r;
  },
  // ---- 导入的 ComfyUI 工作流（「模型」页）----
  'GET /api/workflows': () => { const users = workflowUsers(); return { workflows: allWorkflows().map(w => ({ ...w, usedBy: users[w.id] || [] })), fields: WF_FIELDS, slots: workflowSlots() }; },
  'GET /api/workflows/:wid': (req, { wid }) => workflowDetail(wid),
  // 导入：{ text（文件内容）, filename, id?（存成什么名字）, overwrite?, model?, slot?（出图 generate 或操作 id）}
  'POST /api/workflows/import': async req => {
    const b = await body(req);
    const graph = parseWorkflowText(b.text);
    const id = workflowId(b.id || b.filename || 'workflow');
    if (!id) throw new Error('给工作流起个名字');
    if (loadWorkflow(id) && !b.overwrite) throw Object.assign(new Error(`已经有叫「${id}」的工作流了：请更换名称，或勾选「覆盖同名的」`), { code: 409 });
    // 工作流里自带 LoRA、又是从某个方案页导入的：默认「交给方案管」——从图里拿掉，LoRA 和强度写进这个方案的组成
    // （没登记的 LoRA 文件顺手登记成模型文件，架构照方案的底模）。loras: 'workflow' = 留在工作流里
    let g = graph, handed = [];
    const found = detectMapping(graph).loras;
    if (found.length && b.model && b.slot && b.loras !== 'workflow') {
      const prof = listModels().find(x => x.id === b.model);
      if (!prof) throw new Error('没有这个出图方案：' + b.model);
      let files = listModelFiles(DATA);
      const ckpt = Object.values(graph).map(n => n.inputs?.ckpt_name ?? n.inputs?.unet_name).find(v => typeof v === 'string');
      const base = fileByRef(prof.comfy?.checkpoint, files) || fileByRef(ckpt, files);
      for (const l of found) {
        let f = fileByRef(l.name, files);
        if (!f) {
          if (!base?.arch) throw new Error(`工作流里的 LoRA ${l.name} 未登记，也认不出底模的架构：先在「模型」页登记它，或者选「留在工作流里」`);
          const fid = fileIdFor(l.name, new Set(files.map(x => x.id)));
          const entry = { name: l.name.split(/[\\/]/).pop().replace(/\.[^.]+$/, ''), type: 'lora', arch: base.arch, file: l.name, folder: 'loras', strength: l.strength, note: `导入工作流「${id}」时登记的`, checked: localDay() };
          const fp = inside(path.join(DATA, 'model-files'), fid + '.json');
          fs.mkdirSync(path.dirname(fp), { recursive: true });
          writeJsonAtomic(fp, entry);
          files = listModelFiles(DATA);
          f = fileByRef(fid, files);
        }
        handed.push({ file: f.id, strength: l.strength, ...(l.clip != null && l.clip !== l.strength ? { clip: l.clip } : {}) });
      }
      g = stripLoras(graph);
    }
    saveWorkflow(WF_DIR, id, g, { name: String(b.name || id), source: String(b.filename || ''), imported: localDay(), ...detectMapping(g) });
    if (b.model && b.slot) setModelWorkflow(b.model, b.slot, id);
    if (handed.length) {
      const prof = readJson(layeredPath(DATA, 'models', b.model + '.json'));
      const have = prof.comfy?.loras || [];
      setComposition(b.model, { loras: [...have, ...handed.filter(h => !have.some(x => x.file === h.file))] });
    }
    return { ...workflowDetail(id), handed };
  },
  // 改映射：{ mapping: { prompt: [节点, 输入], images: [[节点, 输入], …], … } }，没写的项 = 不传
  'PUT /api/workflows/:wid/mapping': async (req, { wid }) => {
    const b = await body(req);
    const w = mustWorkflow(wid);
    const mapping = {};
    const ok = t => Array.isArray(t) && t.length === 2 && w.graph[t[0]] && (t[1] in w.graph[t[0]].inputs);
    for (const f of WF_FIELDS) {
      const t = b.mapping?.[f.key];
      if (t == null || (Array.isArray(t) && !t.length)) continue;
      if (f.kind === 'image') {
        if (!Array.isArray(t) || !t.every(ok)) throw new Error('参考图的节点不对：' + JSON.stringify(t));
        mapping.images = t;
      } else if (ok(t)) mapping[f.key] = t;
      else throw new Error(`「${f.label}」选的节点或输入在工作流里没有：${JSON.stringify(t)}`);
    }
    const { graph, id, ...meta } = w;
    saveWorkflowMeta(wid, { ...meta, mapping, unsure: [], confirmed: localDay() });
    return workflowDetail(wid);
  },
  'POST /api/workflows/:wid/redetect': (req, { wid }) => {
    const { graph, id, confirmed, ...meta } = mustWorkflow(wid);
    saveWorkflowMeta(wid, { ...meta, ...detectMapping(graph) });
    return workflowDetail(wid);
  },
  // 本机跑不跑得了：ComfyUI 开着就问 /object_info（节点、模型文件、选项都查）；没开只按 models 文件夹查模型文件
  'GET /api/workflows/:wid/check': async (req, { wid }) => {
    const w = mustWorkflow(wid);
    const c = comfyConfig();
    const info = await objectInfo(c.url);
    const r = checkWorkflow(w.graph, w.mapping, info, c.home);
    // 缺的节点里有可信插件能补的：带上插件（名字、仓库、装没装），页面在旁边给「安装」；没有可信来源的进 unknownNodes，照旧只提示
    const trusted = pluginStates(trustedPlugins(DATA).plugins, c.home);
    const { plugins, unknown } = pluginsForNodes(r.missingNodes, trusted);
    return { ...r, home: c.home, url: c.url, plugins: plugins.map(p => ({ ...p, installed: trusted.find(t => t.dir === p.dir)?.installed || false })), unknownNodes: unknown };
  },
  // 试跑一张：{ prompt, negative?, images: [{ filename, dataBase64 }], width?, height?, steps?, cfg?, sampler? }。
  // 出的图放在 data/.chat/workflow-tests，不记进任何配方的出图记录。缺节点或模型文件就不跑
  'POST /api/workflows/:wid/try': async (req, { wid }) => {
    const b = await body(req);
    await checkGpuFree(b, comfyConfig().url);
    if (comfyBusy) throw new Error('ComfyUI 上一批仍在运行，请等待完成');
    const w = mustWorkflow(wid);
    const imgs = Array.isArray(b.images) ? b.images : [];
    let { url, home } = comfyConfig();
    if (!home && !(await comfyStatus(url))) throw new Error('ComfyUI 未运行：请先启动，待网页可打开（' + url + '）再点');
    const job = { id: Date.now().toString(36), try: wid, model: w.name || wid, count: 1, done: 0, state: 'running', runs: [], files: [], startedAt: Date.now(), step: '准备' };
    comfyJobs.push(job);
    setComfyBusy(job);
    (async () => {
      try {
        url = await ensureComfy(url, home, comfyStartStep(job)); // 端口被预留时会换
        comfyStep(job, '检查节点和模型文件');
        const info = await objectInfo(url);
        const c = checkWorkflow(w.graph, w.mapping, info, home);
        if (!c.ok) throw new Error('没有试跑：' + problemText(c));
        comfyStep(job, '上传参考图');
        const names = [];
        for (const [i, im] of imgs.entries()) names.push(await comfyUpload(url, Buffer.from(String(im.dataBase64 || ''), 'base64'), `try_${i + 1}_${safeName(im.filename || 'image.png')}`));
        const seed = Math.floor(Math.random() * 2 ** 48), t0 = Date.now();
        job.step = '出图';
        const onProgress = comfyTrack(job, '试跑');
        const graph = buildGraph(w.graph, w.mapping, { images: names, prompt: b.prompt, negative: b.negative, seed, width: b.width, height: b.height, steps: b.steps, cfg: b.cfg, sampler: b.sampler }, { samplers: samplerChoices(info) });
        const outs = await comfyRun(url, graph, { onProgress, onTick: () => { job.elapsed = Math.round((Date.now() - t0) / 1000); } });
        const dir = path.join(DATA, '.chat', 'workflow-tests');
        fs.mkdirSync(dir, { recursive: true });
        for (const [k, o] of outs.entries()) {
          const f = path.join(dir, `${wid}-${seed}${k ? '-' + (k + 1) : ''}.png`);
          fs.writeFileSync(f, o.buf);
          job.files.push(relData(f));
        }
        job.seed = seed; job.done = 1; job.secs = [Math.round((Date.now() - t0) / 1000)];
        job.state = 'done';
      } catch (e) { job.state = 'error'; job.error = e.message; }
      finally { job.step = ''; job.endedAt = Date.now(); setComfyBusy(null); if (!job.cancelled) jobEnded('comfy:' + job.id); }
    })();
    return job;
  },
  // 模型档案里「出图 / 某个操作用哪个工作流」：{ slot: 'generate' 或操作 id, workflow: 名字（null = 不用工作流，操作改回手动做）, remove?: 不做这个操作 }
  'POST /api/models/:id/workflow': async (req, { id }) => {
    const b = await body(req);
    return setModelWorkflow(id, b.slot, b.workflow || null, !!b.remove);
  },
  // 出图方案的组成：{ checkpoint?, loras: [{ file, strength }] }，存进数据文件夹
  'PUT /api/models/:id/composition': async (req, { id }) => setComposition(id, await body(req)),
  // 另存为新方案：{ name, id?, loras?（配方页出图组「存成方案」：换成这组 LoRA） } → { id, … }
  'POST /api/models/:id/save-as': async (req, { id }) => saveSchemeAs(id, await body(req)),
  // 「模型文件」：登记过的在不在本机、本机有但没登记的。{ home, found, at, state: { 档案 id: { found, folder, rel, bytes } }, extra: [扫到的没登记文件] }
  // ---- 按这台电脑推荐模型（「模型」页）：硬件 + 精选清单里每个模型每个量化的判断 ----
  'GET /api/model-fit': async (req, p, url) => {
    const fresh = url.searchParams.get('fresh') === '1';
    const [hw, names] = await Promise.all([currentHardware(fresh), installedNames()]);
    const cat = loadCatalog(DATA), measured = measuredSpeeds(readLog(DATA));
    return { hw, manual: !!readSettings().hardware, uses: FIT_USES, checked: cat.checked, models: cat.models.map(m => rateModel(m, hw, { names, measured })) };
  },
  // 手填硬件：{ vramGB, ramGB }；都不填（或 0）就是改回自动读的
  'POST /api/model-fit/hardware': async req => {
    const b = await body(req), v = Number(b.vramGB) || 0, r = Number(b.ramGB) || 0;
    if (v < 0 || v > 512 || r < 0 || r > 4096) throw new Error('数字不对');
    const s = updateSettings(s => { if (v || r) s.hardware = { ...(v ? { vramGB: v } : {}), ...(r ? { ramGB: r } : {}) }; else delete s.hardware; });
    return { hw: await currentHardware(true), manual: !!s.hardware };
  },
  // ---- Civitai ----
  'GET /api/civitai/config': () => {
    let home = '', modelsDir = '';
    try { ({ modelsDir } = civitaiDirs()); home = comfyConfig().home; } catch { /* 页面显示没找到 */ }
    return { keySet: !!civitaiKey(), keyFrom: readSettings().civitaiKey ? 'settings' : process.env.CIVITAI_API_KEY ? 'env' : '', home, modelsDir, types: Object.entries(CIVITAI_TYPES).map(([id, t]) => ({ id, name: t.name, folder: t.folder })), folders: Object.keys(FOLDER_TYPE) };
  },
  // 存或清掉 Civitai 的 API Key：{ key }。只存在本机 app/settings.local.json，不会回传给页面
  'POST /api/civitai/key': async req => {
    const key = String((await body(req)).key || '').trim();
    if (/\s/.test(key)) throw new Error('Key 里不能有空格');
    updateSettings(s => { if (key) s.civitaiKey = key; else delete s.civitaiKey; });
    return { keySet: !!civitaiKey() };
  },
  // 搜：?q=&types=LORA,Checkpoint&base=SDXL 1.0,Pony&sort=downloads|new|liked|rating&period=&nsfw=1&page=&cursor=
  'GET /api/civitai/search': async (req, p, url) => {
    const g = k => url.searchParams.get(k) || '';
    const r = await civitaiSearch({ q: g('q'), types: g('types'), base: g('base'), sort: g('sort'), period: g('period'), nsfw: g('nsfw') === '1', page: g('page'), cursor: g('cursor') }, { key: civitaiKey() });
    annotateCivitai(r.items, await currentHardware(), loadCatalog(DATA)); // 每个文件标上合不合适这台电脑（和模型页同一套判断）
    return r;
  },
  'GET /api/civitai/models/:id': async (req, { id }, url) => {
    const m = await civitaiModel(id, { key: civitaiKey(), nsfw: url.searchParams.get('nsfw') === '1' });
    annotateCivitai([m], await currentHardware(), loadCatalog(DATA));
    return m;
  },
  // 下载安装：{ versionId, fileId, folder?, allowPickle?, name?, license? } → 任务
  'POST /api/civitai/install': async req => startCivitaiInstall(await body(req)),
  'GET /api/civitai/jobs': () => civitaiJobs.map(civitaiJobView),
  'POST /api/civitai/jobs/:id/cancel': (req, { id }) => { const j = civitaiJobs.find(x => x.id === id); if (!j) throw new Error('没有这个任务'); if (j.state === 'running') j.ctl.abort(); return civitaiJobView(j); },
  'GET /api/model-files/scan': async (req, p, url) => {
    const sc = await scanModelFiles(url.searchParams.get('fresh') === '1');
    const { state, extra } = installState(listModelFiles(DATA), sc);
    return { home: sc.home || '', found: sc.found, at: sc.at, state, extra };
  },
  // 算哈希：{ folder, rel }（扫到的文件）→ { sha256 }。只在用户点了才算（几 GB 的底模要十几秒）
  'POST /api/model-files/hash': async req => {
    const { sc, item } = await scannedItem(await body(req));
    const abs = path.join(sc.dir, item.folder, ...item.rel.split('/'));
    const key = abs + '|' + item.bytes + '|' + item.mtime;
    if (!hashCache.has(key)) hashCache.set(key, await hashFile(abs));
    return { sha256: hashCache.get(key) };
  },
  // 登记本机的文件：{ folder, rel, type, name, short?, arch, trigger?, strength?, license?, source?, note? } → 写进数据文件夹的 model-files/<id>.json
  'POST /api/model-files': async req => {
    const b = await body(req);
    const { item } = await scannedItem(b);
    const files = listModelFiles(DATA);
    if (files.some(f => f.file && String(f.file).split(/[\/]/).pop().toLowerCase() === item.name.toLowerCase())) throw new Error('这个文件已经登记过了');
    const entry = fileEntryFrom(b, item);
    const id = fileIdFor(item.name, new Set(files.map(f => f.id)));
    const p = inside(path.join(DATA, 'model-files'), id + '.json');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    writeJsonAtomic(p, entry);
    return { id, ...entry };
  },
  // 触发词一键加到提示词开头：{ version, model?（给别的模型写的那份 renders[].model；不写 = 主提示词）, text }
  'POST /api/recipes/:id/prompt-prefix': async (req, { id }) => {
    const b = await body(req);
    const p = recipePath(id);
    const r = readJson(p);
    const v = (r.versions || []).find(x => x.id === b.version);
    if (!v) throw new Error('没有这个版本：' + b.version);
    const text = String(b.text || '').trim().replace(/[,，s]+$/, '');
    if (!text) throw new Error('没有要加的词');
    const target = b.model ? (v.renders || []).find(x => normModel(x.model) === normModel(b.model)) : v;
    if (!target) throw new Error('这一版没有给「' + b.model + '」的提示词');
    target.prompt = text + ', ' + String(target.prompt || '').replace(/^[,，s]+/, '');
    writeJsonAtomic(p, r);
    return { prompt: target.prompt };
  },
  // 「模型」页：这个方案装好了没有。按方案的组成（底模、LoRA、工作流里读的文件，对上模型文件档案）到本机 ComfyUI 的 models 里看在不在；
  // 旧格式的档案（还有 files 文字、没登记模型文件）照旧从文字里找文件名（xxx.safetensors）
  'GET /api/models/:id/check': (req, { id }) => {
    const m = listModels().find(x => x.id === id);
    if (!m) throw new Error('没有这个模型档案：' + id);
    return modelCheck(m);
  },
  // 出图条「改参数」预填的值（?version&model&render?）：这一版的提示词、步数、CFG（设置里没写照工作流）、有参考图时参考图强度和起始 → { prompt, negative, steps, cfg, refWeight?, refStart?, withRef }
  'GET /api/recipes/:id/comfy-params': (req, { id }, url) => {
    const q = url.searchParams;
    const p = comfyPlan(id, { version: q.get('version'), model: q.get('model'), ...(q.has('render') ? { render: q.get('render') } : {}) });
    return { ...p.defaults, withRef: p.withRef };
  },
  // 用 ComfyUI 出图：{ version, model（档案 id 或名字）, render?, variant?, variantPrompt?, count, loras?, prompt?, negative?, seed?, steps?, cfg?, refWeight?, refStart? }。
  // 用这一版给这个模型的那份提示词（render：用哪一份，'' = 主提示词；不写 = 给这个模型写的那份）和这一版的参考图；
  // variant + variantPrompt：「其他写法」里的替换段（页面拼好的完整提示词），出的图记进那个分支。
  // 出图条里改了的几项只管这一批，实际用的值记进每张图的 gen；模型、LoRA 和强度、改过的参数记进 run.how（loras 能加方案里没有的）
  'POST /api/recipes/:id/comfy': async (req, { id }) => {
    const b = await body(req);
    await checkGpuFree(b, comfyConfig().url);
    if (comfyBusy) throw new Error('上一批还在出，等它出完');
    const { v, prof, wf, stack, rd, withRef, defaults } = comfyPlan(id, b);
    const over = parseOverrides(b, { withRef });
    // 这一版设置里写的就是这个模型：出图记录不另写 model（和以前一样）
    const isMain = resolveModelRef(v.settings?.['模型'], listModels()) === prof.id;
    const url = comfyUrlFor(prof); // 本机设置的 comfyPort → 档案的 comfy.url → 默认 8188
    const home = comfyHomeFor(prof);
    if (!home && !(await comfyStatus(url))) throw new Error('ComfyUI 未运行：请先启动，待网页可打开（' + url + '）再点');
    const refs = (v.uploads || []).map(u => resolveData(u.file));
    if (refs.some(p => !p || !fs.existsSync(p))) throw new Error('有参考图找不到，先在配方页看看是哪张');
    if (prof.maxRefs && refs.length > prof.maxRefs) throw new Error(`参考图 ${refs.length} 张，这个模型最多 ${prof.maxRefs} 张`);
    const size = settingSize(rd.settings['尺寸']);
    const resolution = parseInt(rd.settings['参考图分辨率'], 10) || 1024;
    const count = Math.min(4, Math.max(1, parseInt(b.count, 10) || 1));
    // 出图框里临时改的 LoRA 强度（loras: { 模型文件 id: 强度 }，0 = 这次不挂）：只这一批用，记进出图记录，方案不改
    const used = b.loras && Object.keys(b.loras).length ? stackFor(prof, 'generate', wf, b.loras) : stack;
    const origin = cleanOrigin(b.origin); // 对话里的出图卡片点的：{ kind: 'chat', ctx }（「出图中」小卡点了回到对话）
    const job = { id: Date.now().toString(36), recipe: id, version: v.id, model: b.model, count, done: 0, state: 'running', runs: [], startedAt: Date.now(), step: '准备', ...(b.variant ? { variant: String(b.variant) } : {}), ...(origin ? { origin } : {}) };
    const edited = editedFields(over, defaults);
    if (edited.length) job.edited = edited.map(k => FIELD_NAMES[k]);
    // 出法：模型（档案 id）、实际挂的 LoRA 和强度、和这一版不一样的参数（加上固定的 seed）
    const howParams = Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'prompt' && (k === 'seed' || edited.includes(k))));
    const how = { model: prof.id, ...(used.loras.length ? { loras: used.loras.map(l => ({ file: l.id, strength: l.strength })) } : {}), ...(Object.keys(howParams).length ? { params: howParams } : {}) };
    comfyJobs.push(job);
    setComfyBusy(job);
    runComfyJob(job, { url, home, wf, stack: used, record: { ...comfyRecord(prof, wf, used), batch: job.id, ...(job.edited ? { edited: job.edited } : {}) }, refs,
      prompt: over.prompt ?? rd.prompt, negative: over.negative ?? rd.negative, settings: rd.settings, width: size?.width, height: size?.height, resolution, main: rd.main, how,
      // 记的模型名：用的是给它写的那份就照那份的写法（和标签、出图筛选对得上），不然写档案的名字
      modelName: isMain ? '' : !rd.main && resolveModelRef(rd.model, listModels()) === prof.id ? rd.model : (prof.name || prof.id),
      seed: over.seed, gen: { ...defaults, ...over, withRef } });
    return job;
  },
  // 出图框里改过提示词的那一批存成版本：{ version, model, batch, summary?, dry? }。
  // 这一版的出图都是这一批的（没有照原来的提示词出过）就直接改这一版，不然另存成新的一版（basedOn 这一版，changes 写改了哪些词）。
  // dry: true 只回要写的说明和改法，页面先给用户改说明
  'POST /api/recipes/:id/comfy-save': async (req, { id }) => saveComfyBatch(id, await body(req)),
  'POST /api/cache/clear': () => chat.clearCaches(),

  // ---- 操作：修手、修脸（裁出来、修好、贴回去）----
  // 找手或脸、裁好、给提示词：{ op, model } → { regions: [{ kind, conf, unsure, box, cropBox, size, file, thumb }], prompt, refs, workflow }
  'POST /api/recipes/:id/runs/:run/regions': async (req, { id, run }) => {
    const b = await body(req);
    const { r, src } = findRun(id, run);
    const { op, prof, online } = fixModel(b.op, b.model);
    const all = await chat.findCrops([src]);
    const found = all[src] ?? all;
    if (/^找不到检测模型/.test(found?.error || '')) throw new Error('本机未安装识别手和脸的模型：运行「安装作图环境.cmd」安装，或用「局部重绘」自己框选要改的地方');
    if (!Array.isArray(found)) throw new Error('找手和脸失败：' + (found?.error || '未返回原因'));
    const regions = [];
    for (const [n, c] of found.filter(c => c.kind === op.region).entries()) {
      // 文件名带上出图编号和第几只手，用户在文件夹里一眼认得出；后面一截按原图和框算，原图变了就重裁
      const key = crypto.createHash('sha1').update(`${src}|${fs.statSync(src).mtimeMs}|${c.box}`).digest('hex').slice(0, 8);
      const out = path.join(PATCH_DIR, `${safeName(id).slice(0, 40)}-${run}-${c.kind}${n + 1}-${key}.png`);
      let res;
      if (fs.existsSync(out) && fs.existsSync(out + '.json')) res = readJson(out + '.json');
      else { res = await runPy(PATCH_PY, ['crop', src, c.box.join(','), out, op.region]); fs.writeFileSync(out + '.json', JSON.stringify(res)); }
      regions.push({ kind: c.kind, conf: c.conf, unsure: !!c.unsure, box: c.box, cropBox: res.box, size: res.size, file: relData(out), thumb: relData(c.file) });
    }
    const character = readCharacter(r.character);
    const face = op.faceRef && !(online?.maxRefs === 1) ? faceRefOf(character) : null; // 只收一张图的在线模型：只传裁块
    const prompt = op.prompt({ ref: refOf(prof), detail: opDetail(b.op, character), hasFace: !!face });
    return { regions, prompt, refs: face ? [`characters/${r.character}/${face}`] : [], workflow: prof.operations[b.op]?.workflow || null };
  },
  // 转换配方（app/convert.mjs）：新建 { name, slug?, template, style? }
  'POST /api/converts': async req => createConvert(await body(req)),
  // 登记一张原图：{ dataBase64, filename } 或 { path: 数据文件夹里的相对路径 } → { key, existed, source }
  'POST /api/recipes/:id/sources': async (req, { id }) => addSource(id, await body(req)),
  // 移除一张原图（还没转出结果、没在转的）：只从 sources 里拿掉，不删文件 → { key, removed }
  'DELETE /api/recipes/:id/sources/:key': (req, { id, key }) => removeSource(id, key),
  // 转一次：{ source: 原图的键, version? } → 新的出图记录。只有本机步骤，几秒就回
  'POST /api/recipes/:id/convert': async (req, { id }) => convertRun(id, await body(req)),
  // 改做法：{ basedOn, steps, summary?, changes? } → 这一版没出图就改它，有出图就另存一版 → { version, created }
  'POST /api/recipes/:id/versions': async (req, { id }) => saveConvertVersion(id, await body(req)),
  // 批量重转：{ version?, sources: [原图键…], reuse?（能沿用 AI 结果的沿用，默认是） } → 这一批的情况（GET 接着看）
  'POST /api/recipes/:id/batch': async (req, { id }) => startBatch(id, await body(req)),
  // 这个配方最近的一批（页面重新打开时接着看）；没有回 null
  'GET /api/recipes/:id/batch': (req, { id }) => { const e = [...convertBatches.entries()].filter(([, b]) => b.rid === id).pop(); return e ? batchView(...e) : null; },
  'GET /api/convert-batches/:bid': (req, { bid }) => batchView(bid, batchOf(bid)),
  // 在线模型报完价：{ total } 和合计一样才出（用户看到多少就同意多少）；报不准的（按用量计费）合计是 null，要传 { approve: true }
  'POST /api/convert-batches/:bid/confirm': async (req, { bid }) => {
    const b = batchOf(bid), req1 = await body(req), t = Number(req1.total);
    if (b.state !== 'quote') throw new Error('这一批不在等待确认状态');
    if (b.quote.total == null) { if (req1.approve !== true) throw new Error('这一批按用量计费，同意了再出'); }
    else if (req1.total == null || t !== b.quote.total) throw new Error(`合计是 ${b.quote.engine === 'api' ? quoteText(b.quote) : b.quote.total + ' 积分'}，同意的数要一样`);
    b.approve(true);
    return batchView(bid, b);
  },
  // 停下：正在转的那张转完就停，后面的不转；在等确认的就是「不出了」（报过的价不扣分）
  'POST /api/convert-batches/:bid/stop': (req, { bid }) => {
    const b = batchOf(bid);
    b.stop = true;
    if (b.state === 'quote') { b.declined = true; b.approve(false); }
    return batchView(bid, b);
  },
  // AI 那一步出好了、后面的本机步骤出错的：只重跑本机步骤（不再花钱）
  'POST /api/recipes/:id/runs/:run/cut-at': async (req, { id, run }) => cutAtRun(DATA, id, run, await body(req), PATCH_DIR, localOpts()),
  'POST /api/recipes/:id/runs/:run/retry': async (req, { id, run }) => retryConvertRun(DATA, id, run, PATCH_DIR, localOpts()),
  // 修好的图拖回来：{ op, model, cropBox, filename, dataBase64 } → 贴回原图，记成原图的后续
  'POST /api/recipes/:id/runs/:run/patch': async (req, { id, run }) => {
    const b = await body(req);
    const { online } = fixModel(b.op, b.model);
    if (b.file) { // 在线模型直接出的，图在草稿里
      const fixed = resolveData(String(b.file));
      if (!fixed || !IMAGE_EXT.has(path.extname(fixed).toLowerCase()) || !fs.existsSync(fixed)) throw new Error('找不到修好的图：' + b.file);
      return addPatchedRun(id, run, { op: b.op, model: online ? modelLabel(b.model) : b.model, cropBox: b.cropBox, fixed });
    }
    const ext = path.extname(b.filename || '').toLowerCase();
    if (!IMAGE_EXT.has(ext)) throw new Error('只能用 png、jpg、webp 图片');
    fs.mkdirSync(PATCH_DIR, { recursive: true });
    const tmp = path.join(PATCH_DIR, `fixed-${Date.now().toString(36)}${ext}`);
    fs.writeFileSync(tmp, Buffer.from(String(b.dataBase64 || ''), 'base64'));
    try { return await addPatchedRun(id, run, { op: b.op, model: online ? modelLabel(b.model) : b.model, cropBox: b.cropBox, fixed: tmp }); }
    finally { fs.rmSync(tmp, { force: true }); }
  },
  // 用 ComfyUI 跑修手、修脸：{ op, model, cropBox, crop（裁块在 data 里的路径）, prompt, refs? } → 后台任务（和出图一样在 /api/comfy/jobs 看进度）
  'POST /api/recipes/:id/runs/:run/op-comfy': async (req, { id, run }) => {
    const b = await body(req);
    await checkGpuFree(b, comfyConfig().url);
    if (comfyBusy) throw new Error('ComfyUI 上一批仍在运行，请等待完成');
    const { op, prof } = opFor(b.op, b.model);
    const wfId = prof.operations[b.op]?.workflow;
    const wf = loadWorkflow(wfId);
    if (!wf) throw new Error(`「${prof.name}」的「${op.name}」没有 ComfyUI 工作流（模型档案 operations.${b.op}.workflow）`);
    const stack = stackFor(prof, b.op, wf);
    const { x } = findRun(id, run);
    const crop = resolveData(String(b.crop || ''));
    if (!crop || !fs.existsSync(crop)) throw new Error('裁块找不到了，重新点一次「' + op.name + '」');
    const refs = [crop, ...(Array.isArray(b.refs) ? b.refs : []).map(f => resolveData(String(f)))];
    if (refs.some(f => !f || !fs.existsSync(f))) throw new Error('参考图找不到');
    if (!String(b.prompt || '').trim()) throw new Error('提示词是空的');
    let url = comfyUrlFor(prof); const home = comfyHomeFor(prof);
    if (!home && !(await comfyStatus(url))) throw new Error('ComfyUI 未运行：请先启动，待网页可打开（' + url + '）再点');
    const job = { id: Date.now().toString(36), recipe: id, version: x.version, model: prof.name, op: op.name, count: 1, done: 0, state: 'running', runs: [], startedAt: Date.now(), step: '准备' };
    comfyJobs.push(job);
    setComfyBusy(job);
    (async () => {
      try {
        url = await ensureComfy(url, home, comfyStartStep(job)); // 端口被预留时会换
        comfyStep(job, '检查节点和模型文件');
        const info = await preflight(url, wf, stack);
        comfyStep(job, '上传裁块');
        const names = [];
        for (const [i, f] of refs.entries()) names.push(await comfyUpload(url, fs.readFileSync(f), `op_${i + 1}_${safeName(path.basename(f))}`));
        job.step = op.name;
        const onProgress = comfyTrack(job, op.name);
        const t0 = Date.now(), seed = Math.floor(Math.random() * 2 ** 48);
        const outs = await comfyRun(url, buildGraph(wf.graph, wf.mapping, { ...stack, images: names, prompt: String(b.prompt), seed, resolution: 1024 }, { samplers: samplerChoices(info) }), { onProgress, onTick: () => { job.elapsed = Math.round((Date.now() - t0) / 1000); } });
        const tmp = path.join(PATCH_DIR, `comfy-${seed}.png`);
        fs.writeFileSync(tmp, outs[0].buf);
        try {
          const child = await addPatchedRun(id, run, { op: b.op, model: prof.name, cropBox: b.cropBox, fixed: tmp, gen: outs[0].buf });
          job.runs.push(child.id);
        } finally { fs.rmSync(tmp, { force: true }); }
        job.done = 1; job.secs = [Math.round((Date.now() - t0) / 1000)];
        job.state = 'done';
      } catch (e) { job.state = 'error'; job.error = e.message; }
      finally { job.step = ''; job.endedAt = Date.now(); setComfyBusy(null); if (!job.cancelled) jobEnded('comfy:' + job.id); }
    })();
    return job;
  },
});
