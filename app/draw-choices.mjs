// 设置里的「出图模型」：这台电脑用哪些出图模型（app/settings.local.json 的 models，tools/setup.ps1 -ChooseModels 也写这一项）。
// 能选的 = 在线工具里接了出图命令的（现在是即梦）+ 在线接口（app/providers.mjs，一家一项，状态看 key 填没填）+ 有 ComfyUI 工作流的模型档案（本地模型），按 app/tools.mjs 分本地 / 在线。
// models 没写过（null）= 全都能用；写了就只用写了的；空数组 = 一个都没选（出图对话框会指到设置）。
// 本地模型的状态在这里查（ComfyUI 找没找到、工作流和模型文件齐不齐，和「模型」页的检查是同一个函数）；
// 即梦登没登录、装没装 CLI 要问 CLI（几秒），页面另外问 /api/credits?tool=jimeng，不让这个接口等。
import fs from 'node:fs';
import path from 'node:path';
import { listModelFiles, schemeParts, FILE_TYPES } from './schemes.mjs';
import { APP_DIR, DATA, readSettings, updateSettings } from './paths.mjs';
import { listModels } from './cards.mjs';
import { listTools, MODEL_KINDS } from './tools.mjs';
import { comfyHomeFor, loadWorkflow } from './comfy-jobs.mjs';
import { comfyModelsDir, extraModelDirs } from './comfy.mjs';
import { listProviders, providerKey } from './providers.mjs';
import { perSecond, videoModels } from './video-providers.mjs';
import { familyOf, models3d, price3d } from './model3d-providers.mjs';
import { rigPrice, rigsOf } from './rig3d-providers.mjs';
import { jimengModels } from './jimeng-models.mjs';

// 出图命令接了的在线引擎（tools/draw.mjs 的 ENGINES 里除了 comfyui 的）
const ONLINE_ENGINES = new Set(['jimeng']);
const drawable = m => !!(m.comfy?.workflow || m.img2img?.workflow);

// 「模型」页：这个方案装好了没有（GET /api/models/:id/check 用的也是它）。按方案的组成（底模、LoRA、工作流里读的文件，对上模型文件档案）
// 到本机 ComfyUI 的 models 里看在不在；旧格式的档案（还有 files 文字、没登记模型文件）照旧从文字里找文件名（xxx.safetensors）
export function modelCheck(m, { comfy = false, anyway = false } = {}) {
  const home = comfy || m.comfy?.home || m.tool === 'ComfyUI' ? comfyHomeFor(m) : ''; // comfy：设置里的本地模型都是 ComfyUI 出的
  const workflow = !!loadWorkflow(m.comfy?.workflow);
  if (!home && !anyway) return { home: '', workflow, files: [] }; // anyway：没装 ComfyUI 也要知道这个方案要哪些文件（一键安装用）
  const modelsDir = comfyModelsDir(home), extra = extraModelDirs(home);
  if (!m.files) {
    const mf = listModelFiles(DATA), parts = schemeParts(m, mf, loadWorkflow);
    const look = (label, text, file, folder) => {
      // models 里各个文件夹，加 extra_model_paths.yaml 里写的（放在别处共用的模型）
      const hit = [...[folder, ...(fs.existsSync(modelsDir) ? fs.readdirSync(modelsDir) : [])].filter(Boolean).map(d => path.join(modelsDir, d, file)),
        ...[...(extra[folder] || []), ...Object.values(extra).flat()].map(d => path.join(d, file))].find(p => fs.existsSync(p));
      return { label, text, file, found: !!hit, path: hit || path.join(modelsDir, folder || '…', file), bytes: hit ? fs.statSync(hit).size : null };
    };
    const files = !parts ? [] : [
      ...[parts.base, ...parts.others].filter(Boolean).map(f => ({ ...look(FILE_TYPES[f.type]?.name || f.type, `${f.name}：${f.file}`, f.file, f.folder), ...(parts.optional.includes(f.id) ? { optional: true } : {}) })),
      ...parts.loras.map(l => look('LoRA', `${l.file.name}：${l.file.file}，强度 ${l.strength}${l.from === 'workflow' ? '（工作流自带）' : ''}`, l.file.file, l.file.folder)),
      ...parts.unknown.map(f => ({ ...look('未登记的文件', f, f, ''), ...(parts.optional.includes(f) ? { optional: true } : {}) })),
    ];
    return { home, installed: fs.existsSync(modelsDir), workflow, files, ...(parts?.error ? { error: parts.error } : {}) };
  }
  const files = Object.entries(m.files || {}).map(([label, text]) => {
    const file = String(text).match(/[\w.\-]+\.(?:safetensors|ckpt|gguf|pt|pth|bin)\b/i)?.[0];
    if (!file) return { label, text, file: '', found: null }; // 没写文件名，查不了
    const dir = String(text).match(/→\s*ComfyUI[\\/]models[\\/]([\w\-]+)/)?.[1];
    // 写了放哪个文件夹就看那里；没写就在 models 下每个文件夹里找
    const dirs = dir ? [dir] : (fs.existsSync(modelsDir) ? fs.readdirSync(modelsDir) : []);
    const hit = dirs.map(d => path.join(modelsDir, d, file)).find(p => fs.existsSync(p));
    return { label, text, file, found: !!hit, path: hit || path.join(modelsDir, dir || '…', file), bytes: hit ? fs.statSync(hit).size : null };
  });
  return { home, installed: fs.existsSync(modelsDir), workflow, files };
}

// 本地模型能不能用：{ state: on|bad, text（小标上的一两个词）, why（悬停：缺什么、怎么办） }
export function localStatus(m) {
  const c = modelCheck(m, { comfy: true });
  // 只有图生图工作流的方案（转换配方的「AI 改图」用）：看图生图那份
  if (m.comfy?.workflow ? !c.workflow : !loadWorkflow(m.img2img?.workflow)) return { state: 'bad', text: '缺工作流', why: `模型档案写的 ComfyUI 工作流「${m.comfy?.workflow || m.img2img?.workflow}」找不到：在「模型」页重新导入工作流` };
  if (!c.home) return { state: 'bad', text: '未找到 ComfyUI', why: '请在「模型」页安装 ComfyUI，或指定它的位置' };
  if (c.installed === false) return { state: 'bad', text: '未找到 ComfyUI', why: `${c.home} 下面没有 ComfyUI\\models 文件夹：在「模型」页重新选 ComfyUI 的文件夹` };
  if (c.error) return { state: 'bad', text: '档案有问题', why: c.error };
  const missing = c.files.filter(f => f.found === false && !f.optional);
  if (missing.length) return { state: 'bad', text: `缺 ${missing.length} 个文件`, why: `ComfyUI 中缺少：${missing.map(f => f.file).join('、')}。在「模型」页看去哪下、放进哪个文件夹（也可以双击 安装作图环境.cmd 看清单）` };
  return { state: 'on', text: '能用', why: `ComfyUI 在 ${c.home}，要的模型文件都在` };
}

// 一张大概多少钱（给「模型」页看的）：{ low, high, currency, approx }；档案里没写按张的定价就是 null
export function priceRange(pr) {
  const n = pr?.unit === 'image' ? (pr.byResolution ? Object.values(pr.byResolution) : [pr.amount]).map(Number).filter(x => x > 0) : [];
  return n.length ? { low: Math.min(...n), high: Math.max(...n), currency: pr.currency || 'USD', approx: !!pr.approx } : null;
}

// 视频一秒大概多少钱（各档分辨率的最低、最高）
function videoPrice(m) {
  const n = m.resolutions.map(r => perSecond(m, r)).filter(Boolean);
  return n.length ? { low: Math.min(...n), high: Math.max(...n), currency: m.price.currency || 'USD', approx: true, unit: '秒' } : null;
}

// 能选的出图模型：[{ id, name, kind, engine, chosen, status? }]；chosen 是 settings 里的 models（没写过是 null）
export function drawChoices({ status = true } = {}) {
  const settings = readSettings(), saved = settings.models;
  const chosen = Array.isArray(saved) ? saved.map(String) : null;
  const on = id => !chosen || chosen.includes(id);
  const online = listTools(DATA).filter(t => t.kind === 'online' && ONLINE_ENGINES.has(t.draw))
    .map(t => ({ id: t.id, name: t.name, kind: 'online', engine: t.draw, cost: t.cost || '', chosen: on(t.id) }));
  const local = listModels().filter(m => !m._error && drawable(m))
    .map(m => ({ id: m.id, name: String(m.name || m.id).replace(/[（(]ComfyUI[）)]\s*$/, '').trim(), kind: 'local', engine: 'comfyui', chosen: on(m.id),
      ...(status ? { status: (() => { try { return localStatus(m); } catch (e) { return { state: 'bad', text: '查不了', why: e.message }; } })() } : {}) }));
  // key 只说填没填、从哪来的，不给页面看
  const apis = listProviders(DATA).map(p => ({ id: p.id, name: p.name, kind: 'online', engine: 'api', cost: p.mcp ? '会员积分' : '按量收费', chosen: on(p.id), ...(p.mcp ? { login: true } : {}), keyPage: p.keyPage || p.site || '', note: p.note || '',
    goodFor: p.goodFor || '', site: p.site || '', pricePage: p.pricePage || '',
    models: p.models.map(m => m.name || m.id), modelInfo: p.models.map(m => ({ name: m.name || m.id, maxRefs: m.maxRefs ?? null, price: priceRange(m.price), note: m.note || '' })),
    videos: videoModels(p).map(m => ({ name: m.name || m.id, price: videoPrice(m), note: m.note || '' })),
    models3d: models3d(p).map(m => ({ name: m.name || m.id, price: price3d(m), family: familyOf(m), note: m.note || '' })), rigs: rigsOf(p).map(m => ({ name: m.name || m.id, price: rigPrice(m), note: m.note || '' })), ...(status ? { keyFrom: process.env[p.keyEnv] ? 'env' : settings.providerKeys?.[p.id] ? 'settings' : '',
      status: p.mcp ? (providerKey(p, { settings }) ? { state: 'on', text: '已登录', why: '登录信息只保存在本机' } : { state: 'bad', text: '未登录', why: `点击「登录」，在${p.name}的网页中授权` })
        : providerKey(p, { settings }) ? { state: 'on', text: '已填 key', why: process.env[p.keyEnv] ? `key 来自环境变量 ${p.keyEnv}` : 'key 存在本机设置里，不进 git' }
        : { state: 'bad', text: '没填 key', why: `到${p.name}的网站申请一个 key，点「填 key」贴进来` } } : {}) }));
  return { chosen, kinds: MODEL_KINDS, choices: [...local, ...online, ...apis] };
}

// 存一家在线接口的 key（空 = 删掉）：只写本机设置的 providerKeys，不进 git、不回给页面。填了 key 顺手勾上「用」
export function saveProviderKey(id, key) {
  const p = listProviders(DATA).find(x => x.id === id);
  if (!p) throw new Error('没有这个在线接口：' + id);
  if (p.mcp) throw new Error(`${p.name}不用密钥，请点击「登录」`);
  const k = String(key ?? '').trim();
  if (k && (/\s/.test(k) || k.length < 8 || k.length > 500 || /[^\x21-\x7e]/.test(k))) throw new Error('这不像一个 key：整段复制，中间不能有空格');
  updateSettings(s => {
    const keys = { ...(s.providerKeys || {}) };
    if (k) keys[id] = k; else delete keys[id];
    s.providerKeys = keys;
    if (k && Array.isArray(s.models) && !s.models.includes(id)) s.models = [...s.models, id];
  });
  return drawChoices();
}

// 存这台电脑用哪些模型：只改 settings.local.json 的 models，别的键原样保留（原子写入）。
// 列表里没有的 id（比如数据文件夹里暂时删掉的模型档案）本来选着的继续留着，免得一存就丢
export function saveDrawChoices(ids) {
  if (!Array.isArray(ids) || ids.some(x => typeof x !== 'string')) throw new Error('models 要是模型 id 的列表');
  const { choices } = drawChoices({ status: false });
  const known = new Set(choices.map(c => c.id)), want = new Set(ids);
  const bad = ids.filter(id => !known.has(id));
  // 设置文件读不出来时 updateSettings 报错、不动它（以前这里自己查，现在所有改设置的地方都一样）
  const s = updateSettings(s => {
    const kept = (Array.isArray(s.models) ? s.models : []).filter(id => !known.has(id));
    if (bad.some(id => !kept.includes(id))) throw new Error('没有这个出图模型：' + bad.filter(id => !kept.includes(id)).join('、'));
    s.models = [...choices.filter(c => want.has(c.id)).map(c => c.id), ...kept];
  });
  // 选了即梦：马上在后台问一遍即梦有哪些模型（没问过的话），出图对话框不用等、不用重启（测试用 RECIPE_JIMENG_MODELS，不去问 CLI）
  if (s.models.includes('jimeng') && !process.env.RECIPE_JIMENG_MODELS) jimengModels(path.join(APP_DIR, '..'));
  return drawChoices();
}
