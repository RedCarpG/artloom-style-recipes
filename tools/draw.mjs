#!/usr/bin/env node
// 出一张（临时）图：别的工具或 AI 要图时调这个，不用开 ArtLoom。图存进数据文件夹的草稿 drafts/<来源>/<日期>/（不进 git），
// 旁边一份同名 .json 记着提示词和参数；ArtLoom 的「作品」页按来源分组看，满意的收进配方（app/drafts.mjs）。
//
//   node tools/draw.mjs "提示词" --model <模型> --ratio <比例> [选项]
//   node tools/draw.mjs --prompt-file 提示词.txt --model <模型> --ratio <比例> [选项]
//   node tools/draw.mjs --list        能用哪些模型
//   node tools/draw.mjs --settings    本机设置；密钥和登录只显示填没填（不要直接打开 app/credentials.local.json）
//   node tools/draw.mjs --credits     即梦账户还剩多少积分
//   node tools/draw.mjs --history [--last 20] [--from 名字]   出图记录（drafts/log.jsonl，别的项目要的图也在这里）
//   node tools/draw.mjs --jobs [--json]   其他工具发起的任务：正在做的、24 小时内结束的。只读，不用开 ArtLoom（字段见 docs/jobs-api.md）
//   node tools/draw.mjs --projects    作品里已有哪些项目：要用 --from 时先看这里，属于已有项目的就写它的名字，不另起一个
//   node tools/draw.mjs --discard <文件> [--discard <文件>] --reason "原因"   把明显画错的作品标为弃用：「作品」页默认不列，文件不删
//   node tools/draw.mjs --restore <文件>   取消弃用
//   node tools/draw.mjs --save-model <3D 模型> --character <角色> [--name cirra_head_v1]   把 3D 定稿复制进角色（characters/<角色>/models/，会进数据仓库的 git）
//   node tools/draw.mjs --comfy status|free|stop   本机 ComfyUI：看开着没有、闲了多久；释放显存（不关程序）；关闭。正在出图时不释放、不关
//   node tools/draw.mjs --migrate-quick   把以前存在 tmp/quick/<日期>/ 的图搬进草稿（按来源分好；先复制再删原图，可以反复跑）
//   node tools/draw.mjs "提示词" --kind video --model <接口>:<模型> --ratio 16:9 [选项]   直接生成视频（见下面「视频」）
//   node tools/draw.mjs ["文字描述"] --kind 3d --model <接口>:<模型> [--ref 图] [选项]   生成 3D 模型（见下面「3D 模型」）
//   node tools/draw.mjs --rig <模型.glb> --model <接口>:rig [--topology biped] [--skeleton vrm]   给 3D 模型绑定骨骼（见下面「绑定骨骼」）
//   node tools/draw.mjs --convert <转换配方 id> --input <图> [选项]   按转换配方的做法转一张图（见下面「转换配方」）
//   node tools/draw.mjs --recipes     有哪些配方能调用
//   node tools/draw.mjs --recipe <配方> [--scene "画面内容"] [选项]   按配方里调好的画风、角色出图（见下面「按配方出图」）
//
// 只能在网站上做的平台、做好的图片和视频（ArtLoom 不操作那些网站，由用户自己做，成品都进草稿）：
//   node tools/draw.mjs --task "提示词" --site midjourney [--kind video|3d] [--ratio 16:9] [--ref 图] [--character 角色] [--from 名字]
//                                 建一个「待在网站完成」的任务，用户在「作品」页复制提示词、打开网站、导入成品
//   node tools/draw.mjs --tasks [--for <任务 id>]   看任务做完没有、成品在哪
//   node tools/draw.mjs --import <文件> [--import <文件>] [--for <任务 id>] [--site 平台] [--prompt-file 提示词.txt | "提示词"] [--from 名字]
//                                 把已有的图片、视频、3D 模型登记进草稿（复制，原文件不动）；写了 --for 就算那个任务的成品
//   --site 写工具名（--list 里的在线工具）、「网页」标签里的网页名，或者直接写平台名字
//
// 必填（没有默认值，调用方要想清楚、和用户确认过再写）：
//   --model <名字>        --list 里的一个：在线模型写工具名（jimeng = 即梦，花积分），本地模型写带 ComfyUI 工作流的
//                         模型档案 id（如 qwen-image-2.1-turbo，本机出、不花钱）。出图工具的清单见 app/tools.mjs。
//                         在线接口（自己填 key、按量收费的）写「<接口>:<模型>」，如 google:gemini-nano-banana-2.1（app/providers.mjs）
//   --ratio 16:9          画面比例
// 选项：
//   --ref <图片>          参考图，可写多次，按顺序是图1、图2……
//   --count 2             出几张（即梦一次最多 8，ComfyUI 一张一张跑，默认 1）
//   --quote               只报价、不出图：即梦给出要花多少积分和账户余额（建好节点但不扣分，之后 --resume 接着出），
//                         ComfyUI 给出尺寸和大概要多久
//   --out <文件夹>        另外复制一份到这里（草稿里总会留一份；报价时写了，--resume 接着出时不用再写）
//   --name <名字>         文件名开头（默认按时间起）
//   --from <名字>         谁要的图（别的项目、工具名）：草稿按它分文件夹（drafts/<来源>/），也记进出图记录；页面上改过的显示名也认。
//                         不写就用所在 git 仓库的名字，不在仓库里用当前目录名
//   --character <角色>    画的是 ArtLoom 里的哪个角色（id、名字、别名都行；画了几个就写几次）：这张草稿会列在那个角色的页面上，
//                         用户在那里挑了「存进」才进角色。没有这个角色会报错并列出有哪些；不写就看 --ref 用了谁的参考图
//   --json                最后一行输出 JSON 结果，给程序读
// 即梦：
//   --jimeng-model seedream_5.5   即梦里的模型（默认 seedream_5.5）
//   --resolution 2K               1.5K / 2K / 3K（默认 2K）
//   --max-credits 6               用户同意花的积分上限。不写就只报价（同 --quote），超了也停下、不扣分
//   --resume <submitId>           报过价（或超了上限）停下的那一单：带上 --max-credits 接着出，不会重复建
//                                 已经提交过、因断网没取到图的单子：只取回图，不再提交、不再扣积分
// 在线接口：
//   --resolution 2K               这个模型有的档位（不写用它的第一档）；--count 一批最多 4 张
//   --resume <id> --approve       报过价的那一单，用户同意了：接着出。没有「直接出」的写法，一定先报价（不发请求、不花钱）。
//                                 一份报价只能出一次；实际花多少以那一家的账单为准
// 视频（--kind video；在线接口，自己填 key、按量收费，--list 里标「视频」的模型；一次一段）：
//   --duration 5                  几秒（不写用这个模型默认的）；--resolution 720p 不写用第一档
//   --first-frame <图> [--last-frame <图>]   从这张图动起来（到那张图结束）；--ref <图> 只当参考，两种不能一起用
//   --no-audio                    不要声音（有的模型不能关，有的本来就没有）
//   先报价（不发请求、不花钱），用户同意了 --resume <id> --approve 才交单。单子只交一次：中途断了、没下载到，
//   再跑同一句 --resume 只取回成品，不再计费
// 3D 模型（--kind 3d；在线接口，--list 里标「3D 模型」的；一次一个，存成 .glb；不用 --ratio）：
//   --ref <图>                    照图片生成；可以写 2～4 张同一个物体的不同面。只写文字也行（有的模型只收图片）
//   --views front,back            这几张图各是哪一面：front 正面、left 左侧、back 背面、right 右侧；不写就按这个顺序
//   --texture standard            none 无贴图、standard 标准、detailed 高清、extreme 8K（看模型有哪几档）；--faces 10000 指定面数（不写由模型定）
//   报价、同意、只交一次、断了取回，都和视频一样
// 绑定骨骼（--rig <模型.glb>；--list 里标「绑定骨骼」的，如 tripo-studio:rig；存成新的 .glb，原文件不动）：
//   --topology biped              体型：biped 两足（默认）、quadruped 四足、hexapod、octopod、avian 鸟类、serpentine 蛇形、aquatic 水生、others
//   --skeleton vrm                骨骼命名（只有两足能选）：tripo（默认）、mixamo、unity、unreal、vrm、actorcore
//   Tripo 最多 10 万面；只绑骨骼，没有动作、表情、头发物理。报价、同意、只交一次、断了取回，和 3D 模型一样
// ComfyUI：
//   没开会自动在后台启动，出完还开着（接着出不用再等启动）；闲 10 分钟释放显存、60 分钟关闭，不用开 ArtLoom。
//   时间在「模型」页「资源占用」改；要马上关用 --comfy stop
//   --seed 123                    固定 seed（默认随机）
//   --negative "..."              负向提示词
//   --img2img --denoise 0.5       图生图：用模型档案的 img2img 工作流，第一张 --ref 是要改的原图，--denoise 是改多少（0.05～1）
//   --ref <图> --ref-weight 0.7   文生图带参考图：档案写了 comfy.refWorkflow（IP-Adapter）的模型换用它，--ref-weight 是参考图强度（0.5～0.8）
//   --ref-start 0                 参考图从第几成步数起接（0～1，默认 0.15）：参考图比例和要出的图一样时写 0，连构图一起带
//   --lora pixel-art-xl-1.5=0.5   这次临时改出图方案里 LoRA 的强度（模型文件 id 或文件名=强度，-2～2；可写多个；0 = 这次不挂；
//                                 方案里没有的就加上）。方案不改，实际用的强度记进出图记录
// 按配方出图（模型、比例、提示词、参考图、参数、角色都照配方，不用再写；写了的以这次写的为准。只读配方，图照样进草稿）：
//   --recipe <配方>               配方的 id 或名字（--recipes 列出来的）
//   --version v2                  用哪一版（默认：挑过「最好」或打过 8 分以上的最近一版，没有就用最新的）
//   --scene "画面内容"            只换提示词里写画面的几段（「画面：」「构图：」「动作：」「表情：」……开头的），角色和画风不动
//   --no-title                    去掉配方里写标题字的段落，并写明画面里不要文字（默认保留标题）
//   "提示词" 或 --prompt-file     整份换掉提示词，仍用配方的参考图和参数（和 --scene 只能写一样）
//   --show                        只看最后的提示词、参考图、参数，不出图、不花钱
//   --ref <图片>                  接在配方的参考图后面（配方有 4 张，这张就是图5）
//   报价、同意花钱的规矩和直接出图一样
// 转换配方（ArtLoom 里 kind: "convert" 的配方，做法固定、每次换一张图；结果记进那个转换配方，tmp/quick 里不留）：
//   --convert <id> --input <图>   按这个转换配方最新一版的做法转 <图>（原图复制进配方，同一张图不存两份）
//   --version v2                  用哪一版（默认最新的）
//   --ref <图片>                  这次另换的风格参考图（不写就用做法里的，一般是风格卡的参考图）
//   --reuse                       沿用之前同一张原图、同样 AI 做法出过的中间图，只重跑本机步骤（不花钱）
//   --override '{"model":…}'      这一次临时换 AI 那一步的模型、LoRA、参数（做法不改；JSON：model、resolution、loras、denoise、negative、seed，
//                                 写法见 app/convert.mjs 的 aiOverride），记进这条出图的 AI 那一步（override），不会被沿用
//   --out <文件夹>                结果另外复制一份到这里
//   只有本机步骤（转像素）的直接出；有 AI 改图的照上面的规矩：即梦不写 --max-credits 只报价（退出码 10），同意了 --resume 接着出；
//   ComfyUI 直接出。--json 的结果里 run 是记进配方的那条出图记录（file 相对配方文件夹），files 是结果图的完整路径
//
// 退出码：0 出好了（或 --quote 报完价）；1 出错；10 在线模型要花钱、还没得到同意（没扣，输出里有价钱和续跑命令）。
// 即梦的登录、任务记录：tools/setup.ps1 装好的 .local/bin/dreamina-canvas.exe、tmp/jimeng-state。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveDataDir, layeredFiles, DEFAULTS } from '../app/datadir.mjs';
import { listTools, MODEL_KINDS } from '../app/tools.mjs';
import { comfyUrl, comfyLaunchArgs, explainComfyExit, isLoopbackUrl, prepareComfyPort, urlPort } from '../app/comfy-port.mjs';
import { gpuBusyText, launchReserve } from '../app/gpu-load.mjs';
import { comfyLastJob, comfyQueueLen, freeComfy, freeMinutesOf, startWatch, stopComfy, stopMinutesOf } from '../app/comfy-idle.mjs';
import { findWorkflow, buildGraph, comfyStatus, comfyUpload, comfyRun, objectInfo, samplerChoices, DEFAULT_URL, detectComfyHome, comfyLayout } from '../app/comfy.mjs';
import { readConvert, normSteps, aiStepOf, aiOverride, effectiveAi, aiRefs, reusableRun, addSourceTo, writeJsonAtomic, withRecipeLock, imageSize, nearRatio, runLocalSteps, saveConvertRun, STEP_TYPES, apiAiModel, onlineAiModel } from '../app/convert.mjs';
import { imageProblem } from '../app/image-check.mjs';
import { findLookPy, LOOK_MISSING, CUT_BG_TOL } from '../app/pixel.mjs';
import { draftsDir, draftsLog, ensureDrafts, sourceFolder, MODEL_EXT, VIDEO_EXT, posterName, migrateQuick, quickLeft, draftCharacters, findCharacter, listDrafts, setDiscarded, projectName, knownSource } from '../app/drafts.mjs';
import { listModelFiles, withBase, schemeStack, schemeParts, parseLoraOverrides } from '../app/schemes.mjs';
import { resolveModelRef, cleanHow } from '../app/model-caps.mjs';
import { listRecipes, findRecipe, planRecipe, recipeSummary } from '../app/recipe-call.mjs';
import { a1111Text, embedParameters } from '../app/genmeta.mjs';
import { createTask, importPath, KIND_WORD, listTasks, resolveSite, sniffMedia, sniffModel } from '../app/draft-tasks.mjs';
import { findVideo, videoModels, videoProblem, defaultDuration, quoteVideo, submitVideo, checkVideo, saveVideo } from '../app/video-providers.mjs';
import { loginToken } from '../app/mcp.mjs';
import { maskedSettings, readSettingsFile } from '../app/settings-file.mjs';
import { saveCardModel } from '../app/card-models.mjs';
import { familyOf, find3d, models3d, problem3d, defaultTexture, quote3d, privacyOf, viewsFor, submitModel, checkModel, saveModel, finder3d, TEXTURES, VIEWS } from '../app/model3d-providers.mjs';
import { SKELETONS, TOPOLOGIES, checkRig, finderRig, findRig, problemRig, quoteRig, rigsOf, submitRig } from '../app/rig3d-providers.mjs';
import { listToolJobs, startToolJob } from '../app/tool-jobs.mjs';
import { jobFeed } from '../app/job-feed.mjs';
import { announceOnExit } from '../app/job-announce.mjs';
import { glbInfo } from '../app/glb-info.mjs';
import { listProviders, findModel, keyMissing, providerKey, quoteJob, livePrice, jobProblem, runProvider, extOf, apiCaps, mimeOf, quoteText } from '../app/providers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 数据文件夹（app/datadir.mjs：RECIPE_DATA 或 app/settings.local.json 的 dataDir）：自己加的模型档案和工作流、出好的图（草稿 drafts/）、出图记录。
// 列模型、查积分不用它；出图时还没有默认的 data/ 就建好（和 ArtLoom 第一次启动一样），写了 dataDir 却找不到就报错
let DATA_ERR = null;
let DATA = (() => { try { return resolveDataDir(); } catch (e) { DATA_ERR = e.message; return null; } })();
// tmp/quick：出图命令干活用的（即梦报价单 pending/、参考图缓存、画布记录、转换配方的中间图），图不放这里了
const QUICK = path.resolve(process.env.RECIPE_QUICK || path.join(ROOT, 'tmp', 'quick')); // 测试换成临时文件夹（和 server.mjs 一样）
const SETTINGS = process.env.RECIPE_SETTINGS || path.join(ROOT, 'app', 'settings.local.json'); // 测试换成临时文件
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));
const settings = readSettingsFile(SETTINGS); // 密钥和登录在旁边的凭证文件里，一起读

// ---------- 参数 ----------
const FLAGS = new Set(['json', 'list', 'help', 'credits', 'history', 'jobs', 'quote', 'img2img', 'reuse', 'migrate-quick', 'approve', 'recipes', 'show', 'no-title', 'task', 'tasks', 'no-audio', 'projects', 'settings']);
// 后面要跟一个值的选项。写错的选项名（--raito、--max-credit）直接报错：以前悄悄忽略，照默认出了图、花了时间才发现
const VALUES = new Set(['model', 'ratio', 'ref', 'count', 'out', 'name', 'from', 'last', 'character', 'prompt-file', 'jimeng-model', 'resolution', 'max-credits', 'resume',
  'seed', 'negative', 'denoise', 'ref-weight', 'ref-start', 'lora', 'convert', 'input', 'version', 'override', 'recipe', 'scene', 'site', 'kind', 'for', 'import', 'duration', 'first-frame', 'last-frame', 'views', 'texture', 'faces', 'rig', 'topology', 'skeleton', 'comfy', 'discard', 'restore', 'reason', 'save-model']);
function parseArgs(argv) {
  const o = { ref: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { o.prompt = o.prompt ? o.prompt + ' ' + a : a; continue; }
    const k = a.slice(2);
    if (FLAGS.has(k)) { o[k] = true; continue; }
    if (!VALUES.has(k)) fail(`没有 ${a} 这个选项（--help 看全部选项）`);
    const v = argv[++i];
    // 忘了写值、后面直接是下一个选项（--name --quote）：不把选项当成值吃掉
    if (v === undefined || (v.startsWith('--') && (FLAGS.has(v.slice(2)) || VALUES.has(v.slice(2))))) fail(`${a} 后面要跟一个值`);
    if (k === 'ref') o.ref.push(v); else if (k === 'lora' || ['character', 'import', 'discard', 'restore'].includes(k)) (o[k] ||= []).push(v); else o[k] = v;
  }
  return o;
}
let asJson = process.argv.includes('--json'); // 先看一眼：参数写错时也按 JSON 报
function log(...m) { (asJson ? console.error : console.log)(...m); }

// 出图记录：每一单（报价、出好、出错）一行记进数据文件夹的 drafts/log.jsonl，别的项目要的图也在这里查（--history）。
// 每台电脑自己的、改得勤，跟草稿图一样不进 git（drafts/.gitignore）
let LOG = DATA ? draftsLog(DATA) : null;
let current = null; // 这一单：{ id, from, cwd, model, prompt, ratio, count, refs, ... }
let T0 = null; // 开始出图（或报价）的时间：报价、出错也记用了多少秒
function record(status, extra = {}) {
  endLive(status, extra);
  if (!current || !LOG) return;
  ensureDrafts(DATA);
  const seconds = T0 != null && extra.seconds == null ? { seconds: Math.round((Date.now() - T0) / 1000) } : {};
  fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), status, ...current, ...seconds, ...extra }) + '\n');
  current = null;
}
// 正在做的这一单，写给 ArtLoom 的页面看（app/tool-jobs.mjs）。ArtLoom 自己发起的不用写，本机 ComfyUI 的报价马上就好、不花钱，也不写
let live = null, liveQuoting = false;
function goLive(o, job, engine) {
  if (live || !DATA || !current || process.env.RECIPE_APP_JOB || (o.quote && engine === 'comfyui')) return;
  let pend = null;
  if (o.resume) try { pend = readJson(pendingFile(o.resume)); } catch { return; } // 没有这一单：马上就会报错
  if (pend && !(engine === 'jimeng' ? o['max-credits'] != null || pend.submitted || pend.submitting : o.approve)) return; // 还没得到同意：不会往下做，报价那条留着
  const x = { ...pend?.record, ...current, ...(pend?.job ? { convert: pend.job.convert, kind: pend.job.kind, rig: pend.job.rig } : { convert: job.convert }) };
  const online = !!engine && engine !== 'comfyui';
  const quoting = !o.resume && online && !!(o.quote || engine !== 'jimeng' || o['max-credits'] == null);
  liveQuoting = quoting;
  live = startToolJob(DATA, { state: quoting ? 'quoting' : 'running', from: pend?.record?.from || from, online, ...(o.resume ? { resume: o.resume } : {}), ...(pend?.submitted ? { submitted: true } : {}),
    media: engine === 'rig' || x.rig ? 'rig' : engine === 'video' || engine === '3d' ? engine : '', model: x.model === 'local' ? '' : x.model, jimengModel: x.jimengModel || (engine === 'jimeng' ? o['jimeng-model'] : undefined), prompt: String(x.prompt || '').slice(0, 300), count: x.count, characters: x.characters,
    recipe: x.convert?.id || x.recipe?.id, version: x.convert?.version || x.recipe?.version, convert: x.convert ? true : undefined });
}
function endLive(status, { kept, error, quote, resume, unfinished } = {}) {
  if (!live) return;
  const l = live; live = null;
  if (status === 'quote') return l.end('quote', { ...(quote ? { quote } : {}), ...(resume ? { resume } : {}) });
  // 登记过的软件，退出前告诉它们一声（app/job-announce.mjs）
  const tell = () => announceOnExit(() => jobFeed(DATA, listToolJobs(DATA).filter(x => x.id === l.id)).jobs[0]);
  if (status === 'done') { l.end('done', { files: kept || [] }); return tell(); }
  if (liveQuoting) return l.drop(); // 报价没成：没花钱，工具自己会改了再报
  // 怎么续跑的命令是给工具看的，页面上只留原因
  l.end('failed', { error: String(error || '').split(/。(?:这一单已提交，成品|图可能已经生成)/)[0], unfinished: !!unfinished, files: kept || [] });
  tell();
}
let fromRecipe = null; // 按配方出的：{ recipe, version }，--json 的结果（报价、出错也算）里带上
function fail(msg, code = 1, extra = {}) {
  record(code === 10 ? 'quote' : 'failed', { error: code === 10 ? undefined : msg, ...extra });
  if (asJson) console.log(JSON.stringify({ ok: false, error: msg, ...fromRecipe, ...extra }));
  else console.error((code === 10 ? '' : '出错：') + msg);
  process.exit(code);
}
// 只报价时正常结束（退出码 0）
function done(status, msg, extra = {}) {
  record(status, extra);
  if (asJson) console.log(JSON.stringify({ ok: true, message: msg, ...fromRecipe, ...extra }));
  else console.log(msg);
  process.exit(0);
}
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return { day: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}` }; };

// 数字选项写错了就停下，不当成别的数照样出（--seed abc 以前成了 NaN，--max-credits 6x 成了 6）。没写返回 null
function numOpt(o, key, lo, hi, { int = false } = {}) {
  if (o[key] == null) return null;
  const n = String(o[key]).trim() === '' ? NaN : Number(o[key]);
  if (!Number.isFinite(n) || n < lo || n > hi || (int && !Number.isInteger(n))) fail(`--${key} 要写 ${hi > 1e6 ? `${lo} 以上` : `${lo}～${hi}`}的${int ? '整数' : '数'}（现在是 ${o[key]}）`);
  return n;
}
const countOf = o => numOpt(o, 'count', 1, 8, { int: true }) ?? 1;
// 读提示词文件：Windows PowerShell 的 > 默认写 UTF-16，按 UTF-8 读会变成乱码
function readText(p) {
  let b;
  try { b = fs.readFileSync(p); } catch (e) { fail(e.code === 'ENOENT' ? '找不到提示词文件：' + p : `读不了提示词文件 ${p}：${e.message}`); }
  return b.toString(b[0] === 0xff && b[1] === 0xfe ? 'utf16le' : 'utf8').trim();
}
// 占一个没人用的文件名：时间只到秒，同时跑的几单（别的项目一次要好几张）会撞上同一个名字、互相盖掉。
// 用「独占新建」写同名 .json 来占（两个进程同时来也只有一个成功），被占了就在后面加 -2、-3……返回不带扩展名的完整路径
const claimed = [], OUT_EXT = ['.png', '.jpg', '.jpeg', '.webp', ...VIDEO_EXT, ...MODEL_EXT];
function claimName(dir, base) {
  fs.mkdirSync(dir, { recursive: true });
  for (let k = 1; ; k++) {
    const stem = path.join(dir, k > 1 ? `${base}-${k}` : base);
    if (OUT_EXT.some(x => fs.existsSync(stem + x))) continue;
    try { fs.writeFileSync(stem + '.json', '{}', { flag: 'wx' }); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    claimed.push(stem);
    return stem;
  }
}
// 占了名字却没出成图（下载失败、中途出错）：把占位的 .json 删掉
process.on('exit', () => {
  for (const s of claimed) if (!OUT_EXT.some(x => fs.existsSync(s + x))) try { fs.rmSync(s + '.json', { force: true }); } catch { /* 删不掉就算了 */ }
});

// ---------- 模型 ----------
// 本地出图方案（模型档案，写了 basedOn 的沿用那个方案没写的栏）；底模、LoRA 在模型文件档案（app/schemes.mjs）
// 全部模型档案（在线的也要：转换配方记 how 时按名字、即梦模型找档案 id）
const allProfiles = () => layeredFiles(DATA || DEFAULTS, 'models').map(({ name, file }) => { try { return { id: name.slice(0, -5), ...readJson(file) }; } catch { return null; } }).filter(Boolean);
function comfyModels() {
  return withBase(layeredFiles(DATA || DEFAULTS, 'models').map(({ name, file }) => { try { return { id: name.slice(0, -5), ...readJson(file) }; } catch { return null; } }).filter(Boolean))
    .filter(m => m?.comfy?.workflow || m?.img2img?.workflow);
}
const WF_DIRS = [...(DATA ? [path.join(DATA, 'workflows')] : []), path.join(DEFAULTS, 'workflows')];
const loadWf = id => { try { return findWorkflow(WF_DIRS, id); } catch { return null; } }; // 改过名的旧名字也认（map.json 的 aliases）
const partsLabel = m => { try { return schemeParts(m, listModelFiles(DATA), loadWf)?.label || ''; } catch { return ''; } };
// 这台电脑选了哪些模型（ArtLoom 设置的「出图模型」或 tools/setup.ps1 -ChooseModels 记在 app/settings.local.json 的 models）；没选过 = null，全都能用
const chosen = Array.isArray(settings.models) ? settings.models : null;
// 在线接口按「哪一家」勾（openrouter），模型写 openrouter:<模型名>
const isChosen = id => !chosen || chosen.includes(id) || (providers.some(p => String(id).startsWith(p.id + ':')) ? chosen.includes(String(id).split(':')[0]) : false);
const providers = listProviders(DATA);
const apiModel = id => findModel(providers, id);
// 出图命令能出的：本地模型按有 ComfyUI 工作流的模型档案；在线模型按工具（接了引擎的，现在是即梦，具体模型用 --jimeng-model 选）。
// 再接一个在线工具 = 在 app/defaults/tools（或数据文件夹的 tools/）给它写 draw，在下面 ENGINES 里加一个出图函数。
// 没接的在线工具（如 Midjourney）列出来，但不能选
const ENGINES = { jimeng: (o, job) => drawJimeng(o, job), comfyui: (o, job, prof) => drawComfy(o, job, prof), api: (o, job) => drawApi(o, job), video: (o, job) => drawRemote(o, job), '3d': (o, job) => drawRemote(o, job), rig: (o, job) => drawRemote(o, job) };
function catalog() {
  const online = listTools(DATA).filter(t => t.kind === 'online');
  return [
    ...comfyModels().map(m => ({ id: m.id, kind: 'local', engine: 'comfyui', prof: m, text: `${m.name || ''}（${partsLabel(m) ? partsLabel(m) + '；' : ''}本机 ComfyUI，不花钱，工作流 ${[m.comfy?.workflow, m.img2img?.workflow && `图生图 ${m.img2img.workflow}`].filter(Boolean).join('，')}）` })),
    ...online.filter(t => ENGINES[t.draw]).map(t => ({ id: t.id, kind: 'online', engine: t.draw, text: `${t.name}（${t.cost || '在线'}${t.id === 'jimeng' ? '；--jimeng-model 选具体模型，默认 seedream_5.5' : ''}）` })),
    ...providers.flatMap(p => p.models.map(m => ({ id: `${p.id}:${m.id}`, kind: 'online', engine: 'api', name: m.name || m.id,
      text: `${m.name || m.id}（${p.name}，按量收费${providerKey(p, { settings }) ? '' : `；还没填 key：在 ArtLoom「模型」页填，或设环境变量 ${p.keyEnv}`}）` }))),
    ...online.filter(t => !ENGINES[t.draw]).map(t => ({ id: t.id, kind: 'online', engine: null, name: t.name, text: `${t.name}（${t.cost || '在线'}）` })),
  ];
}
function listModels() {
  const all = catalog(), usable = all.filter(m => m.engine);
  log(chosen ? '本机已启用的模型：' : '能用的模型（本机尚未设置，可在 ArtLoom「模型」页启用，或运行 tools\\setup.ps1）：');
  for (const kind of ['local', 'online']) {
    const list = usable.filter(m => m.kind === kind && isChosen(m.id));
    if (list.length) { log(`  【${MODEL_KINDS[kind].name}】${MODEL_KINDS[kind].hint}`); for (const m of list) log(`  ${m.id.padEnd(22)}${m.text}`); }
  }
  const videos = providers.filter(p => isChosen(p.id)).flatMap(p => videoModels(p).map(m => `  ${`${p.id}:${m.id}`.padEnd(22)}  ${m.name}（${p.name}，按量收费${providerKey(p, { settings }) ? '' : '；还没填 key'}）`));
  if (videos.length) log('  【视频】加 --kind video，先报价：\n' + videos.join('\n'));
  const solids = providers.filter(p => isChosen(p.id)).flatMap(p => models3d(p).map(m => `  ${`${p.id}:${m.id}`.padEnd(22)}  ${m.name}（${familyOf(m) ? familyOf(m) + '，' : ''}${p.name}，${p.mcp ? '扣会员积分' : '按量收费'}${providerKey(p, { settings }) ? '' : p.mcp ? '；还没登录' : '；还没填 key'}）`));
  if (solids.length) log('  【3D 模型】加 --kind 3d，先报价：\n' + solids.join('\n'));
  const rigs = providers.filter(p => isChosen(p.id)).flatMap(p => rigsOf(p).map(m => `  ${`${p.id}:${m.id}`.padEnd(22)}  ${m.name}（${p.name}${providerKey(p, { settings }) ? '' : p.mcp ? '；还没登录' : '；还没填 key'}）`));
  if (rigs.length) log('  【绑定骨骼】--rig <模型.glb>，先报价：\n' + rigs.join('\n'));
  const off = usable.filter(m => !isChosen(m.id));
  if (off.length) log('未启用的（如需使用，请先在 ArtLoom「模型」页启用，或运行 tools\\setup.ps1 -ChooseModels）：' + off.map(m => m.id).join('、'));
  const manual = all.filter(m => !m.engine);
  if (manual.length) log('没接出图命令的在线工具（在它的网站出，图拖回 ArtLoom）：' + manual.map(m => m.text).join('、'));
}

// ---------- 即梦 ----------
// 测试用 RECIPE_JIMENG 换成假的 CLI（.mjs 脚本，用 node 跑）
const JIMENG_EXE = process.env.RECIPE_JIMENG || (() => { const p = path.join(ROOT, '.local', 'bin', 'dreamina-canvas.exe'); return fs.existsSync(p) ? p : 'dreamina-canvas'; })();
const jimengCmd = args => JIMENG_EXE.endsWith('.mjs') ? [process.execPath, [JIMENG_EXE, ...args]] : [JIMENG_EXE, args];
const JIMENG_ENV = { ...process.env, DREAMINA_CANVAS_STATE_DIR: process.env.DREAMINA_CANVAS_STATE_DIR || path.join(ROOT, 'tmp', 'jimeng-state') };
function jimeng(args) {
  const r = spawnSync(...jimengCmd([...args, '--format', 'json', '--non-interactive']), { encoding: 'utf8', env: JIMENG_ENV, maxBuffer: 32 << 20, windowsHide: true });
  if (r.error) fail(r.error.code === 'ENOENT' ? '未找到即梦 CLI：先运行 tools\\setup.ps1（双击 安装作图环境.cmd）' : '即梦 CLI 运行不了：' + r.error.message);
  const line = String(r.stdout || '').trim().split(/\r?\n/).reverse().find(l => l.startsWith('{')) || String(r.stderr || '').trim().split(/\r?\n/).reverse().find(l => l.startsWith('{'));
  let json = null;
  try { json = JSON.parse(line); } catch {}
  return { code: r.status, json, raw: (r.stdout || '') + (r.stderr || '') };
}
const jimengError = res => {
  const e = res.json?.error;
  if (res.code === 11) return '即梦未登录：运行 dreamina-canvas auth login（或双击 安装作图环境.cmd）';
  return e ? `${e.message}${e.reason ? '（' + e.reason + '）' : ''}${e.diagnostics?.[0]?.detail && e.diagnostics[0].detail !== e.message ? '：' + e.diagnostics[0].detail : ''}` : res.raw.trim().slice(0, 400);
};
const findKey = (o, k) => { if (!o || typeof o !== 'object') return undefined; if (o[k] !== undefined) return o[k]; for (const v of Object.values(o)) { const x = findKey(v, k); if (x !== undefined) return x; } };

// 临时图都放进同一张画布「ArtLoom·临时图」，id 记在 tmp/quick/jimeng-canvas.json；不改你当前绑定的画布
function jimengCanvas() {
  const f = path.join(QUICK, 'jimeng-canvas.json');
  try { const c = readJson(f); if (c.projectId) return c; } catch {}
  const r = jimeng(['canvas', 'create', 'ArtLoom·临时图']);
  const p = r.json?.data?.project;
  if (!r.json?.ok || !p?.projectId) fail('建即梦画布失败：' + jimengError(r));
  const c = { projectId: p.projectId, webUrl: p.webUrl };
  fs.mkdirSync(QUICK, { recursive: true });
  fs.writeFileSync(f, JSON.stringify(c, null, 2));
  return c;
}

const pendingFile = id => path.join(QUICK, 'pending', id + '.json');
function savePending(pend) {
  const f = pendingFile(pend.submitId);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(pend, null, 2));
  fs.renameSync(f + '.tmp', f);
  if (pend.submitted) live?.set({ resume: pend.submitId, submitted: true });
}
const dropPending = pend => { try { fs.unlinkSync(pendingFile(pend.submitId)); } catch { /* 没有 */ } };

// 2～4 MB 的 PNG 传给即梦常常超时（实测：素体三视图连试 6 次都没传上）：超过 2 MB 的参考图先用 Python（Pillow）
// 另存成同尺寸、质量 92 的 JPG（约 500 KB），放 tmp/quick/ref-cache，按内容缓存；没装 Pillow 就照原图传
const REF_LIMIT = 2 << 20;
function smallerRef(f) {
  let st;
  try { st = fs.statSync(f); } catch { return f; }
  if (st.size <= REF_LIMIT) return f;
  const key = crypto.createHash('sha1').update(`${f}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
  const out = path.join(QUICK, 'ref-cache', key + '.jpg');
  if (fs.existsSync(out)) return out;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const code = 'import sys\nfrom PIL import Image\nim=Image.open(sys.argv[1])\nif im.mode in ("RGBA","LA","P"):\n  im=im.convert("RGBA");bg=Image.new("RGB",im.size,"white");bg.paste(im,mask=im.split()[-1]);im=bg\nim.convert("RGB").save(sys.argv[2],quality=92)';
  for (const py of ['python', 'py']) {
    const r = spawnSync(py, ['-c', code, f, out], { windowsHide: true, encoding: 'utf8' });
    if (r.status === 0 && fs.existsSync(out)) { log(`参考图 ${path.basename(f)} 有 ${(st.size / 1048576).toFixed(1)} MB，压成 JPG 再传（${Math.round(fs.statSync(out).size / 1024)} KB）`); return out; }
  }
  return f;
}

// 即梦账户余额：{ available, details: [{ available, expiresAt }] }，查不到返回 null
function jimengBalance() {
  return balanceFrom(jimeng(['auth', 'account']));
}
const balanceFrom = r => {
  if (!r.json?.ok) return null;
  const d = r.json.data;
  return { available: d.credits?.available ?? d.availableCredits, details: d.credits?.details || [], vip: d.isVip, vipLevel: d.vipLevel, vipExpiresAt: d.vipLevelExpiresAt };
};
// 同上，但在后台跑（不挡着上传、建节点）；出什么错都当查不到
function jimengBalanceAsync() {
  return new Promise(resolve => {
    let out = '';
    let p;
    try { p = spawn(...jimengCmd(['auth', 'account', '--format', 'json', '--non-interactive']), { env: JIMENG_ENV, windowsHide: true }); } catch { return resolve(null); }
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', s => { out += s; });
    p.on('error', () => resolve(null));
    p.on('close', code => {
      const line = out.trim().split(/\r?\n/).reverse().find(l => l.startsWith('{'));
      let json = null;
      try { json = JSON.parse(line); } catch {}
      resolve(balanceFrom({ code, json }));
    });
  });
}

// 传过的参考图记在 tmp/quick/jimeng-uploads.json（按画布、按图片内容），同一张图再报价、再出图就不用重传。
// 记 7 天；即梦那边清掉了也不怕，建节点失败会重传一次
const UPLOADS = path.join(QUICK, 'jimeng-uploads.json');
const UPLOAD_DAYS = 7;
const fileHash = f => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
const readUploads = () => { try { return readJson(UPLOADS); } catch { return {}; } };
function saveUploads(u) { fs.mkdirSync(QUICK, { recursive: true }); fs.writeFileSync(UPLOADS, JSON.stringify(u, null, 2)); }
function forgetUploads(canvas, files) {
  const u = readUploads();
  for (const f of files) delete u[canvas.projectId]?.[fileHash(f)];
  saveUploads(u);
}
function uploadRef(canvas, f) {
  const hash = fileHash(f);
  const u = readUploads();
  const hit = u[canvas.projectId]?.[hash];
  if (hit?.resourceId && Date.now() - Date.parse(hit.at) < UPLOAD_DAYS * 864e5) return { id: hit.resourceId, cached: true };
  // 上传偶尔超时（结果未知）：同一个 --resource-id 重试，CLI 认作同一次上传，不会重复登记
  const rid = crypto.randomUUID();
  let r;
  for (let i = 1; i <= 3; i++) {
    r = jimeng(['resource', 'upload', '--project-id', canvas.projectId, '--file', f, '--resource-id', rid]);
    if (r.json?.ok) break;
    if (i < 3) log(`上传参考图 ${path.basename(f)} 失败（${jimengError(r).slice(0, 60)}），第 ${i + 1} 次重试`);
  }
  if (!r.json?.ok) fail(`上传参考图 ${f} 失败（试了 3 次）：` + jimengError(r));
  const id = r.json.data.resourceId;
  const now = readUploads();
  (now[canvas.projectId] ||= {})[hash] = { resourceId: id, file: path.basename(f), at: new Date().toISOString() };
  saveUploads(now);
  return { id, cached: false };
}

async function drawJimeng(o, job) {
  const count = countOf(o);
  // 没写 --max-credits（或 --quote）就只报价：上限 0，CLI 报完价停在扣分前
  const quoteOnly = !!o.quote || o['max-credits'] == null;
  const ceiling = quoteOnly ? 0 : numOpt(o, 'max-credits', 0, Infinity, { int: true });
  let pend;
  if (o.resume) {
    try { pend = readJson(pendingFile(o.resume)); } catch { fail('未找到这一单：' + o.resume); }
    if (quoteOnly && !pend.submitted && !pend.submitting) fail(`这一单要 ${pend.need ?? '?'} 积分：用户同意后加上 --max-credits ${pend.need ?? '<积分>'} 再运行`);
    Object.assign(job, pend.job);
    // 报价单里记的文件夹可能是以前的 tmp/quick/<日期>：普通出图一律放草稿（报价那天的日期、报价时的来源），转换配方的照旧
    if (!job.convert) { const d = path.basename(job.out || ''); job.out = path.join(draftsDir(DATA), sourceFolder(job.from || pend.record?.from || from), /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : stamp().day); ensureDrafts(DATA); }
    current = { ...(pend.record || current), credits: pend.need, resume: o.resume };
    if (!o.out && pend.outDir) o.out = pend.outDir; // 报价时写了 --out：续跑命令里没有它，照报价时的放
    checkOut(o);
    // 上次已经交出去、没取到图的：只问状态、下载，不再提交
    if (pend.submitted) log('这一单已提交给即梦，只取回图，不再扣积分');
    else if (pend.submitting) log('上次提交到一半中断了，不确定是否已提交：先向即梦查这一单，不再提交');
    else {
    log(`接着出报过价的那一单（要 ${pend.need ?? '?'} 积分，同意的上限 ${ceiling}）`);
    const c = jimeng(['node', 'confirm', '--project-id', pend.projectId, '--node-id', pend.nodeId, '--credit-ceiling', String(ceiling)]);
    const token = findKey(c.json?.data, 'creditConfirmationToken') || findKey(c.json?.data, 'token');
    if (!c.json?.ok || !token) fail(`上限 ${ceiling} 不够或批准失败：` + jimengError(c), c.code === 10 ? 10 : 1);
    // 先记下「正在提交」再提交：这中间被关掉（Windows 上关后台会连带关掉它）也知道可能已经扣了积分
    savePending({ ...pend, submitting: true });
    const r = jimeng(['node', 'run', '--project-id', pend.projectId, '--node-id', pend.nodeId, '--submit-id', pend.submitId, '--credit-token', token]);
    if (r.json && !r.json.ok) savePending(pend); // 即梦明说没成：还能再提交
    if (!r.json?.ok) fail('提交失败：' + jimengError(r));
    pend.submitted = true;
    savePending(pend);
    }
  } else {
    // 余额查询要 5～7 秒：只报价时一开始就在后台查，和上传、建节点同时跑
    const balanceLater = quoteOnly ? jimengBalanceAsync() : null;
    const model = o['jimeng-model'] || 'seedream_5.5';
    Object.assign(job, { jimengModel: model, resolution: o.resolution || '2K', count });
    Object.assign(current, { jimengModel: model, resolution: job.resolution, count });
    // 进度：报价按以前报价用了多少秒估（主要花在上传参考图和建节点上），直接出图按以前出图的
    const estimate = typicalSeconds(job, quoteOnly ? { status: 'quote' } : {});
    const step = (stage, label) => progress({ stage, label, estimate, ...(quoteOnly ? { kind: 'quote' } : {}) });
    step('canvas', '准备即梦画布');
    const canvas = jimengCanvas();
    const files = job.refs.map(smallerRef);
    let fromCache = 0;
    const refs = files.map((f, i) => {
      step('upload', `上传参考图 ${i + 1}/${files.length}`);
      const c = uploadRef(canvas, f);
      if (c.cached) fromCache++;
      return c.id;
    });
    if (refs.length) log(fromCache ? `参考图 ${refs.length} 张：${fromCache} 张之前传过、直接用，${refs.length - fromCache} 张新传` : `上传了 ${refs.length} 张参考图`);
    step('create', quoteOnly ? '问即梦要多少积分' : '提交给即梦');
    const create = ids => jimeng(['node', 'create', 'image', '--project-id', canvas.projectId, '--mode', ids.length ? 'i2i' : 't2i', '--model', model,
      '--ratio', job.ratio, '--resolution', job.resolution, '--count', String(count), '--prompt', job.prompt,
      '--title', (o.name || job.prompt).slice(0, 40), '--run', '--credit-ceiling', String(ceiling), ...ids.flatMap(id => ['--ref', 'res:' + id])]);
    let r = create(refs);
    // 用了之前传过的参考图却建不成（可能即梦那边已经清掉了）：全部重新传一遍再试一次
    if (fromCache && !r.json?.ok && r.code !== 10 && !r.json?.creditConfirmation) {
      log(`用之前传过的参考图没建成（${jimengError(r).slice(0, 60)}），重新上传再试一次`);
      forgetUploads(canvas, files);
      r = create(files.map((f, i) => { step('upload', `重新上传参考图 ${i + 1}/${files.length}`); return uploadRef(canvas, f).id; }));
    }
    const items = r.json?.partialData?.items || r.json?.data?.items;
    const ids = { projectId: canvas.projectId, webUrl: canvas.webUrl, nodeId: findKey(items, 'nodeId') || findKey(r.json?.data, 'nodeId'), submitId: findKey(r.json?.data?.submission, 'submitId') || findKey(items, 'submitId') || findKey(r.json?.data, 'submitId') };
    if (r.code === 10 || r.json?.creditConfirmation) {
      const need = r.json?.creditConfirmation?.minimumCreditCeiling;
      step('balance', '查账户还剩多少积分');
      const bal =balanceLater ? await balanceLater : jimengBalance();
      savePending({ ...ids, need, job, record: current, ...(o.out ? { outDir: path.resolve(o.out) } : {}) });
      const what = `即梦 ${model} · ${job.resolution} · ${job.ratio} · ${count} 张`;
      const head = quoteOnly ? `报价：${what}，要 ${need ?? '（算不出）'} 积分` : `${what} 要 ${need ?? '（算不出）'} 积分，超过同意的上限 ${ceiling}`;
      const msg = `${head}（账户剩余 ${bal?.available ?? '查不到'}）。还没扣分。用户同意后运行：node "${path.join(ROOT, 'tools', 'draw.mjs')}" --resume ${ids.submitId} --max-credits ${need ?? '<积分>'}`;
      const extra = { needsApproval: true, quote: { engine: 'jimeng', model, resolution: job.resolution, ratio: job.ratio, count, credits: need ?? null, balance: bal?.available ?? null }, resume: ids.submitId };
      if (o.quote) done('quote', msg, extra);
      fail(msg, 10, extra);
    }
    if (!r.json?.ok) fail('提交失败：' + jimengError(r));
    pend = { ...ids, submitted: true, job, record: current, ...(o.out ? { outDir: path.resolve(o.out) } : {}) };
    savePending(pend);
  }
  log('已提交，等即梦出图……');
  const w = await waitJimeng(pend, job);
  // 没等到（断网、排队太久）：单子留着，之后 --resume 只取图、不再提交。unfinished 给 ArtLoom 看，它会自己再取
  const state = w.json?.ok ? w.json.data?.state : null;
  const later = `图可能已经生成。稍后运行：node "${path.join(ROOT, 'tools', 'draw.mjs')}" --resume ${pend.submitId}，只取回图，不再扣积分`;
  if (!state || JIMENG_STATES[state]) fail(`${state ? `等了 15 分钟仍未完成（${JIMENG_STATES[state]}）` : '暂时无法从即梦取回结果：' + jimengError(w)}。${later}`, 1, { unfinished: pend.submitId });
  if (state !== 'succeeded') { dropPending(pend); fail(`即梦出图失败（${state}）。到画布上看看：${pend.webUrl || pend.projectId}`); }
  const files = [];
  const ready = (w.json.data.resources || []).filter(x => x.state === 'succeeded');
  if (!ready.length) dropPending(pend);
  if (!ready.length) fail(`即梦说出完了，但没有一张成功的图。到画布上看看：${pend.webUrl || pend.projectId}`);
  for (const [i, res] of ready.entries()) {
    // 上次下载到一半断的：下好的那几张不再下
    const got = pend.got?.[res.resourceId];
    if (got && fs.existsSync(got.file)) { files.push(got); continue; }
    // --resume 时 job.out 是报价那天的文件夹，可能还不存在：claimName 会建
    const file = `${claimName(job.out, `${job.base}${i ? '_' + (i + 1) : ''}`)}.${res.format || 'png'}`;
    // 下载偶尔超时：图已经生成好了，只重下，不重新提交
    let d;
    for (let i = 1; i <= 3; i++) {
      d = jimeng(['resource', 'download', res.resourceId, '--project-id', pend.projectId, '--output', file]);
      if (d.json?.ok) break;
      if (i < 3) log(`下载失败（${jimengError(d).slice(0, 60)}），第 ${i + 1} 次重试`);
    }
    if (!d.json?.ok) fail(`下载失败（试了 3 次）：${jimengError(d)}。${later}`, 1, { unfinished: pend.submitId });
    files.push({ file, width: res.width, height: res.height, resourceId: res.resourceId });
    (pend.got ||= {})[res.resourceId] = files.at(-1);
    savePending(pend);
    progress({ stage: 'download', label: `下载好了 ${files.length} 张`, done: files.length, total: w.json.data.resources.length });
  }
  dropPending(pend);
  job.jimeng = { canvas: pend.projectId, webUrl: pend.webUrl, nodeId: pend.nodeId, submitId: pend.submitId };
  return files;
}

// 出图进度：--json 时往 stderr 写一行「@progress {…}」，ArtLoom 拿去画进度条（不进日志）。
// 即梦只给状态（pending 排队、running 生成中），没有百分比：按这台电脑以前出同一个模型用了多少秒来估
const STARTED = Date.now();
function progress(p) { p = { startedAt: STARTED, ...p }; if (asJson) console.error('@progress ' + JSON.stringify(p)); live?.progress(p); }
// status：按哪种记录估（done 出图、quote 报价）；perImage：按每张多少秒（ComfyUI 一张一张跑）；没有记录就用 fallback
function typicalSeconds(job, { status = 'done', perImage = false, fallback = status === 'quote' ? 20 : 90 } = {}) {
  let rows = [];
  try { rows = fs.readFileSync(LOG || '', 'utf8').trim().split(/\r?\n/).map(l => { try { return JSON.parse(l); } catch { return null; } }); } catch {}
  const done = rows.filter(e => e?.status === status && e.model === job.model && e.seconds > 0);
  const same = done.filter(e => e.jimengModel === job.jimengModel && e.resolution === job.resolution);
  const secs = e => perImage ? e.seconds / Math.max(1, (e.kept?.length || e.count || 1)) : e.seconds;
  const pick = (same.length >= 3 ? same : done).slice(-20).map(secs).sort((a, b) => a - b);
  return pick.length ? Math.round(pick[Math.floor(pick.length / 2)]) : fallback;
}
// 等即梦出完：每 4 秒问一次状态（只读，不会重复提交），状态变了记一行，每次都报进度；最多等 15 分钟
const JIMENG_STATES = { pending: '排队中', running: '生成中' };
async function waitJimeng(pend, job) {
  const estimate = typicalSeconds(job), until = Date.now() + 15 * 60e3;
  let last = null, missAt = 0, w;
  const patience = Number(process.env.RECIPE_JIMENG_MISS_MS) || 3 * 60e3; // 问不到（断网）最多忍多久
  for (;;) {
    w = jimeng(['operation', 'status', pend.submitId, '--project-id', pend.projectId]);
    const st = w.json?.ok ? w.json.data?.state : null;
    if (st && !JIMENG_STATES[st]) return w; // succeeded、failed……都是出完了
    if (!st) {
      // 登录、权限这类问题等也没用；断网就接着问
      if (!missAt) { missAt = Date.now(); log(`暂时问不到即梦的进度（${jimengError(w).slice(0, 60)}），接着等`); }
      if (w.code === 11 || Date.now() - missAt >= patience) return w;
    } else {
      missAt = 0;
      if (st !== last) { log('即梦：' + JIMENG_STATES[st]); last = st; }
      progress({ stage: st, label: '即梦' + JIMENG_STATES[st], estimate, limit: '15 分钟' });
    }
    if (Date.now() > until) return w;
    await new Promise(r => setTimeout(r, Number(process.env.RECIPE_JIMENG_POLL_MS) || 4000));
  }
}

// ---------- 在线接口（app/providers.mjs：OpenRouter、谷歌……，自己填 key、按量收费）----------
// 先报价：不发出图请求，这一单写进 tmp/quick/pending/api-xxx.json，退出码 10；用户同意了 --resume <id> --approve 才真的发。
// 发之前先删掉报价单：同一份报价跑两次，第二次找不到单子，不会花两份钱
async function drawApi(o, job) {
  if (o.resume) {
    if (!o.approve) fail('这一单还没得到同意：用户看过报价、同意后加上 --approve 再运行');
    let pend;
    try { pend = readJson(pendingFile(o.resume)); fs.unlinkSync(pendingFile(o.resume)); } catch { fail('未找到这一单（已出图或报价单已失效），请重新报价：' + o.resume); }
    Object.assign(job, pend.job);
    current = { ...pend.record, quote: pend.quote, resume: o.resume };
    if (!o.out && pend.outDir) o.out = pend.outDir;
    checkOut(o);
    const { provider: p, model: m } = apiModel(job.model) || {};
    if (!p) fail('没有这个在线接口了：' + job.model);
    const key = providerKey(p, { settings });
    // 出错的话里别带 key
    const clean = t => (key ? String(t).split(key).join('（key）') : String(t));
    const lost = job.refs.filter(f => !fs.existsSync(f));
    if (lost.length) fail('找不到参考图：' + lost.join('、'));
    const estimate = typicalSeconds(job, { fallback: 40 }) || 40;
    const step = label => progress({ stage: 'running', label, estimate, limit: '10 分钟' });
    step(`${p.name}出图中`);
    log(`交给${p.name}出了，等它出图……`);
    let r;
    try {
      r = await runProvider(p, m, { ...job, refs: apiRefs(job.refs) }, { key, onStep: step, ...(process.env.RECIPE_API_POLL_MS ? { pollMs: Number(process.env.RECIPE_API_POLL_MS) } : {}) });
    } catch (e) { fail(clean(e.message)); }
    if (r.stopped) log(`仅完成 ${r.images.length} 张，其余失败：${clean(r.stopped)}`);
    const files = r.images.map((im, i) => {
      const file = claimName(job.out, `${job.base}${i ? '_' + (i + 1) : ''}`) + extOf(im.mime);
      fs.writeFileSync(file, im.data);
      const d = imageSize(file);
      return { file, ...(d ? { width: d.width, height: d.height } : {}) };
    });
    job.api = { provider: p.id, name: p.name, model: m.id, ...(r.cost ? { cost: r.cost } : {}), ...(r.stopped ? { stopped: clean(r.stopped) } : {}) };
    if (r.cost) log(`实际花了 ${quoteText({ known: true, total: r.cost.amount, currency: r.cost.currency })}`);
    return files;
  }
  if (o.approve) fail('在线接口要先报价：去掉 --approve 运行一次，用户同意后照续跑命令出');
  const { provider: p, model: m } = apiModel(job.model), caps = apiCaps(p, m), count = countOf(o);
  const key = providerKey(p, { settings });
  if (!key) fail(keyMissing(p));
  if (count > caps.count[1]) fail(`一批最多 ${caps.count[1]} 张`);
  if (caps.ratios && !caps.ratios.includes(job.ratio)) fail(`${caps.name} 没有 ${job.ratio} 这个比例，能选：${caps.ratios.join('、')}`);
  if (o.resolution && caps.resolutions && !caps.resolutions.includes(o.resolution)) fail(`${caps.name} 没有 ${o.resolution} 这一档，能选：${caps.resolutions.join('、')}`);
  const resolution = o.resolution || caps.defaultResolution;
  Object.assign(job, { count, ...(resolution ? { resolution } : {}), ...(o.seed != null ? { seed: Number(o.seed) } : {}) });
  Object.assign(current, { resolution, count });
  const bad = jobProblem(p, m, { ...job, refs: job.refs.map(() => ({})) });
  if (bad) fail(bad);
  progress({ stage: 'price', label: '查价钱', estimate: 3, kind: 'quote' });
  // OpenRouter 的单价能现查；查不到（连不上、超过 8 秒）就用档案里写的，档案也没写就照实说不知道
  let price = null;
  try { price = await livePrice(p, m, key, { fetch: (u, x) => fetch(u, { ...x, signal: AbortSignal.timeout(8000) }) }); } catch { /* 用档案里的 */ }
  const quote = { engine: 'api', provider: p.id, providerName: p.name, model: job.model, resolution, ratio: job.ratio, ...quoteJob(p, price ? { ...m, price } : m, job) };
  const id = 'api-' + crypto.randomUUID().slice(0, 12);
  fs.mkdirSync(path.dirname(pendingFile(id)), { recursive: true });
  fs.writeFileSync(pendingFile(id), JSON.stringify({ engine: 'api', quote, job, record: current, ...(o.out ? { outDir: path.resolve(o.out) } : {}) }, null, 2));
  const msg = `报价：${p.name} · ${caps.name} · ${[resolution, job.ratio].filter(Boolean).join(' · ')} · ${count} 张，${quoteText(quote)}。${quote.note}。还没花钱。用户同意后运行：node "${path.join(ROOT, 'tools', 'draw.mjs')}" --resume ${id} --approve`;
  const extra = { needsApproval: true, quote, resume: id };
  if (o.quote) done('quote', msg, extra);
  fail(msg, 10, extra);
}
// ---------- 视频（app/video-providers.mjs）、3D 模型（app/model3d-providers.mjs）----------
// 报价和在线出图一样（不发请求，单子写进 pending/vid-xxx.json）。同意后分两步，每一步都先存盘：
// 1. 交单（花钱的就这一下）：先用「独占新建」写 vid-xxx.sent（3D 是 m3d-xxx，绑骨是 rig-xxx），再发请求。这个文件在，就不会再交第二次——两个进程同时来、交到一半断电都一样；
//    只有那家明确没收（拒绝、根本没连上）才删掉
// 2. 拿到单号写进单子（submitted），之后只问状态、下载，断了重跑同一句 --resume 接着来，不再计费
// .sent 里是正在处理的进程号，处理时一直更新文件时间：只看进程号不够，关机重启后同一个号可能是别的程序
const heldBy = f => { try { const pid = Number(fs.readFileSync(f, 'utf8')); if (!pid || pid === process.pid || Date.now() - fs.statSync(f).mtimeMs > 150e3) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } } catch { return false; } };
const REMOTE = {
  video: { quote: quoteVideoJob, find: findVideo, submit: submitVideo, check: checkVideo, save: saveVideo, what: '视频', one: '这段视频', sniff: f => { const x = sniffMedia(f); return VIDEO_EXT.has(x) ? x : ''; } },
  '3d': { quote: quote3dJob, find: find3d, submit: submitModel, check: checkModel, save: saveModel, finder: finder3d, what: ' 3D 模型', one: '这个 3D 模型', sniff: f => sniffModel(f) },
  rig: { quote: quoteRigJob, find: findRig, submit: submitRig, check: checkRig, save: saveModel, finder: finderRig, what: '绑定好的模型', one: '这个模型的骨骼', sniff: f => sniffModel(f) },
};
async function drawRemote(o, job) {
  const R = REMOTE[pendEngine || job.engine];
  if (!o.resume) return R.quote(o, job);
  if (!o.approve) fail('这一单还没得到同意：用户看过报价、同意后加上 --approve 再运行');
  const mark = path.join(QUICK, 'pending', o.resume + '.sent');
  let pend;
  try { pend = readJson(pendingFile(o.resume)); } catch { fail('未找到这一单（已完成或报价单已失效），请重新报价：' + o.resume); }
  Object.assign(job, pend.job);
  current = { ...pend.record, quote: pend.quote, resume: o.resume };
  if (!o.out && pend.outDir) o.out = pend.outDir;
  checkOut(o);
  const { provider: p, model: m } = R.find(providers, job.model) || {};
  if (!p) fail(`找不到这个模型了：` + job.model);
  let key = providerKey(p, { settings });
  if (!key && !(p.mcp && pend.submitted)) fail(keyMissing(p));
  // 要登录的那家：令牌会过期，每次要用前拿一次（多半直接是手上这个）
  const secrets = new Set([key]), renew = async () => { if (p.mcp) secrets.add(key = await loginToken(p, { file: SETTINGS })); };
  const clean = t => [...secrets].filter(Boolean).reduce((s, k) => s.split(k).join('（key）'), String(t));
  const estimate = typicalSeconds(job, { fallback: 180 }) || 180, step = (stage, label, x = {}) => progress({ stage, label, estimate, limit: '30 分钟', ...x });
  const drop = () => { dropPending({ submitId: o.resume }); fs.rmSync(mark, { force: true }); };
  // 还能取回的失败：带上 unfinished，后台过一会儿自己再取；单子留着
  const later = msg => fail(`${msg}。这一单已提交，成品可以稍后取回，不再计费：node "${path.join(ROOT, 'tools', 'draw.mjs')}" --resume ${o.resume} --approve`, 1, { unfinished: true, resume: o.resume });

  const frames = job.frames || [];
  if (!pend.submitted) {
    const lost = [...frames, ...job.refs].filter(f => !fs.existsSync(f));
    if (lost.length) fail('找不到图片：' + lost.join('、'));
    if (job.rig && !fs.existsSync(job.rig.source)) fail('找不到 3D 模型：' + job.rig.source);
    const input = { ...job, frames: apiRefs(frames), refs: apiRefs(job.refs) };
    const find = R.finder?.(p, m, input, o.resume), unsure = find ? `提交${p.name}时中断，也没有查到这一单。为避免重复扣除积分，不会自动重新提交：请先在${p.name}账户查看积分有没有减少，没有再重新报价` : `提交${p.name}时中断，不确定是否已提交。为避免重复计费，不会自动重新提交：请先到${p.name}的网站查看有没有这一单，没有再重新报价`;
    let again = false; // 上次交到一半断了，而这家能查有没有收到
    try { fs.writeFileSync(mark, String(process.pid), { flag: 'wx' }); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (heldBy(mark)) fail('这一单正在处理');
      if (!find) fail(unsure);
      again = true;
      fs.writeFileSync(mark, String(process.pid));
    }
    step('pending', `提交给${p.name}`);
    let remote;
    try { await renew(); } catch (e) { if (again) fail(clean(e.message), 1, { unfinished: true, resume: o.resume }); fs.rmSync(mark, { force: true }); fail(clean(e.message) + '。尚未提交，不计费'); }
    if (again) {
      try { remote = await find(key); } catch (e) { fail(`暂时查不到这一单的状态：${clean(e.message)}`, 1, { unfinished: true, resume: o.resume }); }
      if (!remote) fail(unsure);
      log('上次已提交成功，接着取回，不再计费');
    } else if (find) savePending({ ...pend, submitId: o.resume, submitting: true }); // 后台中途关了：重新打开后先去查（draw-jobs.mjs 的 recoverDrawJobs）
    if (!again) try { remote = await R.submit(p, m, input, { key, id: o.resume }); } catch (e) {
      if (e.sent === 'no') { drop(); fail(clean(e.message) + '。未提交成功，不计费'); }
      log(clean(e.message));
      fail(unsure);
    }
    Object.assign(pend, { submitted: true, submitting: false, submitId: o.resume, remote, submittedAt: Date.now() });
    savePending(pend);
    log(`已提交给${p.name}，等待生成……`);
  } else {
    if (heldBy(mark)) fail('这一单正在处理');
    fs.writeFileSync(mark, String(process.pid));
    log('这一单已提交，只取回成品，不再计费');
  }

  // 问状态：断网、那家临时出错接着问（一共约两分钟都不行就先放下）；最多等 30 分钟
  const wait = Number(process.env.RECIPE_API_POLL_MS) || 8000, until = Date.now() + 30 * 60e3;
  let got, misses = 0;
  const beat = setInterval(() => { try { fs.utimesSync(mark, new Date(), new Date()); } catch { /* 删了 */ } }, 30e3);
  beat.unref();
  for (;;) {
    try { await renew(); got = await R.check(p, pend.remote, { key }); misses = 0; } catch (e) {
      if (!e.retry || ++misses > 15) later(clean(e.message));
      got = null;
    }
    if (got?.state === 'failed') { drop(); fail(`${p.name}未能生成${R.one}：${clean(got.error || '未返回原因').slice(0, 300)}`); }
    if (got?.state === 'done') break;
    if (Date.now() > until) later(`等了 30 分钟，${p.name}仍未完成`);
    if (got) step(got.state === 'queued' ? 'pending' : 'running', `${p.name}${got.state === 'queued' ? '排队中' : '生成中'}${got.progress > 0 && got.state === 'running' ? ` ${Math.round(got.progress * 100)}%` : ''}`);
    await new Promise(r => setTimeout(r, wait));
  }
  step('download', '下载' + R.what);
  // 先下到旁边的 .part，认出格式再改成正式名字：半截文件、报错网页不会混进作品
  fs.mkdirSync(job.out, { recursive: true });
  const stem = claimName(job.out, job.base), part = stem + '.part';
  let file = '';
  for (let n = 1; !file; n++) {
    try {
      await R.save(p, got, part, { key });
      const ext = R.sniff(part);
      if (!ext) throw new Error(`下载到的文件不是${R.what}`);
      fs.renameSync(part, stem + ext);
      file = stem + ext;
    } catch (e) {
      fs.rmSync(part, { force: true });
      if (n >= 4) later(R.what.trim() + '已生成，但下载失败：' + clean(e.cause?.message || e.message));
      await new Promise(r => setTimeout(r, wait));
      try { const g = await R.check(p, pend.remote, { key }); if (g.state === 'done') got = g; } catch { /* 用刚才的地址再试 */ } // 下载地址可能过期：换个新的
    }
  }
  // 3D 模型的预览图（「作品」页当缩略图）：没有、下不到都不影响成品，打开预览时页面会自己截一张
  if (got.preview) try {
    await R.save(p, { url: got.preview }, part, { key });
    const ext = sniffMedia(part);
    if (['.png', '.jpg', '.webp'].includes(ext)) fs.renameSync(part, posterName(file, ext));
  } catch { /* 没有就算了 */ } finally { fs.rmSync(part, { force: true }); }
  job.api = { provider: p.id, name: p.name, model: m.id, ...(got.asset ? { asset: got.asset } : {}), ...(got.cost ? { cost: got.cost } : {}) };
  if (job.rig) { const n = glbInfo(file)?.bones ?? 0; job.rig.bones = n; log(n ? `骨架：${n} 根骨骼` : '成品中没有检测到骨架，请打开模型检查'); }
  if (got.cost) log(`实际花了 ${quoteText({ known: true, total: got.cost.amount, currency: got.cost.currency })}`);
  job.refs = [...frames, ...job.refs]; // 「作品」页、认角色都看 refs；哪几张是首尾帧记在 frames
  process.once('exit', drop); // 草稿、出图记录都写好了再删单子
  return [{ file }];
}
async function quoteVideoJob(o, job) {
  if (o.approve) fail('要先报价：去掉 --approve 运行一次，用户同意后照续跑命令生成');
  const { provider: p, model: m } = findVideo(providers, job.model), key = providerKey(p, { settings });
  if (!key) fail(keyMissing(p));
  Object.assign(job, { kind: 'video', resolution: o.resolution || m.resolutions[0], duration: numOpt(o, 'duration', 1, 60, { int: true }) ?? defaultDuration(m), audio: !!m.audio && !o['no-audio'], ...(o.seed != null ? { seed: Number(o.seed) } : {}) });
  const bad = videoProblem(p, m, job);
  if (bad) fail(bad);
  Object.assign(current, { kind: 'video', resolution: job.resolution, duration: job.duration, audio: job.audio, count: 1, ...(job.frames.length ? { frames: job.frames } : {}) });
  const quote = { engine: 'api', provider: p.id, providerName: p.name, model: job.model, resolution: job.resolution, ratio: job.ratio, ...quoteVideo(p, m, job) };
  const id = 'vid-' + crypto.randomUUID().slice(0, 12);
  savePending({ submitId: id, engine: 'video', quote, job, record: current, ...(o.out ? { outDir: path.resolve(o.out) } : {}) });
  const msg = `报价：${p.name} · ${m.name} · 视频 ${job.duration} 秒 · ${job.resolution} · ${job.ratio} · ${job.audio ? '有声音' : '无声音'}，${quoteText(quote)}。${quote.note}。还没花钱。用户同意后运行：node "${path.join(ROOT, 'tools', 'draw.mjs')}" --resume ${id} --approve`;
  const extra = { needsApproval: true, quote, resume: id };
  if (o.quote) done('quote', msg, extra);
  fail(msg, 10, extra);
}
async function quote3dJob(o, job) {
  if (o.approve) fail('要先报价：去掉 --approve 运行一次，用户同意后照续跑命令生成');
  const { provider: p, model: m } = find3d(providers, job.model), key = providerKey(p, { settings });
  if (!key) fail(keyMissing(p));
  const given = o.views ? String(o.views).split(/[,，]/).map(x => x.trim()).map(x => Object.keys(VIEWS).find(k => k === x.toLowerCase() || VIEWS[k] === x) || x) : null;
  const views = m.views === 'any' ? [] : given || viewsFor(job.refs.length) || [];
  const faces = numOpt(o, 'faces', 1, 1e7, { int: true });
  Object.assign(job, { kind: '3d', texture: o.texture || defaultTexture(m), ...(views.length ? { views } : {}), ...(faces ? { faces } : {}), ...(o.seed != null ? { seed: numOpt(o, 'seed', 0, 2 ** 31 - 1, { int: true }) } : {}) });
  const bad = problem3d(p, m, job);
  if (bad) fail(bad);
  Object.assign(current, { kind: '3d', texture: job.texture, count: 1, ...(faces ? { faces } : {}), ...(views.length ? { views } : {}) });
  const quote = { engine: 'api', provider: p.id, providerName: p.name, model: job.model, texture: job.texture, ...quote3d(p, m, job), privacy: privacyOf(p) };
  const id = 'm3d-' + crypto.randomUUID().slice(0, 12);
  savePending({ submitId: id, engine: '3d', quote, job, record: current, ...(o.out ? { outDir: path.resolve(o.out) } : {}) });
  const src = job.refs.length ? (views.length ? views.map(v => VIEWS[v]).join('、') + '图' : `图片 ${job.refs.length} 张`) : '文字描述';
  const msg = `报价：${p.name} · ${m.name} · 3D 模型 · ${src} · ${TEXTURES[job.texture]}${faces ? ` · ${faces} 面` : ''}，${quoteText(quote)}。${quote.note}。${quote.privacy.text}。还没花钱。用户同意后运行：node "${path.join(ROOT, 'tools', 'draw.mjs')}" --resume ${id} --approve`;
  const extra = { needsApproval: true, quote, resume: id };
  if (o.quote) done('quote', msg, extra);
  fail(msg, 10, extra);
}
// 体型默认两足；角色照原模型那件作品的。在同一家生成的记着编号（api.asset），不用再上传
async function quoteRigJob(o, job) {
  if (o.approve) fail('要先报价：去掉 --approve 运行一次，用户同意后照续跑命令生成');
  const { provider: p, model: m } = findRig(providers, job.model), key = providerKey(p, { settings });
  if (!key) fail(keyMissing(p));
  const src = job.rig.source, topology = o.topology || 'biped', skeleton = o.skeleton || (topology === 'biped' ? m.skeletons?.[0] : ''), info = glbInfo(src);
  const rig = { source: src, topology, ...(skeleton ? { skeleton } : {}) }, bad = problemRig(p, m, rig, info, fs.statSync(src).size);
  if (bad) fail(bad);
  let made = null;
  try { made = readJson(src.replace(/\.[^.]+$/, '.json')); } catch { /* 外面来的文件，没有记录 */ }
  if (made?.api?.provider === p.id && made.api.asset) rig.asset = String(made.api.asset);
  if (!characters && Array.isArray(made?.characters)) job.characters = current.characters = made.characters;
  Object.assign(job, { kind: '3d', rig, ...(made?.texture ? { texture: made.texture } : {}), faces: info.faces });
  Object.assign(current, { kind: '3d', rig, count: 1 });
  const quote = { engine: 'api', provider: p.id, providerName: p.name, model: job.model, ...quoteRig(p, m) }, id = 'rig-' + crypto.randomUUID().slice(0, 12);
  savePending({ submitId: id, engine: 'rig', quote, job, record: current, ...(o.out ? { outDir: path.resolve(o.out) } : {}) });
  const msg = `报价：${m.name}（${p.name}） · ${path.basename(src)} · ${TOPOLOGIES[topology]}${skeleton ? ` · ${SKELETONS[skeleton]} 骨骼` : ''}，${quoteText(quote)}。${quote.note}。还没花钱。用户同意后运行：node "${path.join(ROOT, 'tools', 'draw.mjs')}" --resume ${id} --approve`;
  const extra = { needsApproval: true, quote, resume: id };
  if (o.quote) done('quote', msg, extra);
  fail(msg, 10, extra);
}
// 参考图读成 { data, mime }；太大的先压小（和传即梦一样）
const apiRefs = files => files.map(smallerRef).map(f => { const data = fs.readFileSync(f); return { data, mime: mimeOf(data) }; });

// ---------- ComfyUI ----------
function sizeFor(ratio, mp = 1) {
  const [a, b] = ratio.split(':').map(Number);
  if (!(a > 0 && b > 0)) fail('比例写成 16:9 这样');
  const px = mp * 1024 * 1024, w = Math.sqrt(px * a / b), h = px / w, r16 = x => Math.max(256, Math.round(x / 16) * 16);
  return { width: r16(w), height: r16(h) };
}
// 出完提醒一句 ComfyUI 还开着、什么时候自动关。不是这次启动的，不知道有没有人看着（用户自己开的就没有），不说死
let comfyStarted = false;
function comfyLeftNote() {
  const free = freeMinutesOf(settings), stop = stopMinutesOf(settings);
  const auto = [free && `空闲 ${free} 分钟后释放显存`, stop && `空闲 ${stop} 分钟后关闭`].filter(Boolean).join('，');
  return `ComfyUI 仍在运行${auto ? `，${comfyStarted ? '' : '由 ArtLoom 或出图命令启动的会在'}${auto}` : '，本机设置为不自动释放和关闭'}。立即关闭：--comfy stop`;
}
// 和 ArtLoom（comfy-jobs.mjs 的 ensureComfy）一样：先查端口，被 Windows 预留就换一个、记进本机设置的 comfyPort。返回实际连的地址
async function startComfy(url, home) {
  if (await comfyStatus(url)) return url;
  if (!home) fail('未找到 ComfyUI，无法出图：在 ArtLoom「模型」页安装，或运行 tools\\setup.ps1 -ComfyHome <ComfyUI 文件夹>');
  const lay = comfyLayout(home);
  if (!lay) fail(`在 ${home} 未找到 ComfyUI（便携版那一层，或有 main.py 和 venv 的那一层）`);
  const py = lay.python, main = path.join(lay.root, 'main.py');
  try { url = await prepareComfyPort(url, { settingsFile: SETTINGS, onSwitch: (a, b) => log(`端口 ${a} 被 Windows 预留了，ComfyUI 改用 ${b}（已保存到本机设置）`) }); } catch (e) { fail(e.message); }
  if (await comfyStatus(url)) return url;
  log('ComfyUI 没开，正在后台启动（第一次要多等一会儿）……');
  progress({ stage: 'starting', label: '正在启动 ComfyUI', estimate: 90, startedAt: Date.now(), limit: '3 分钟' });
  const logFile = path.join(ROOT, 'app', 'comfyui.log'), logFd = fs.openSync(logFile, 'w');
  const child = spawn(py, comfyLaunchArgs(main, url, await launchReserve(lay.root, settings)), { cwd: home, windowsHide: true, detached: true, stdio: ['ignore', logFd, logFd] });
  let exited = null;
  child.on('exit', code => { exited = code; });
  child.unref();
  fs.closeSync(logFd);
  startWatch({ url, pid: child.pid, settingsFile: SETTINGS }); // 没开 ArtLoom 时也按设置自动释放、关闭
  comfyStarted = true;
  for (const t0 = Date.now(); Date.now() - t0 < 180000;) {
    await new Promise(r => setTimeout(r, 2000));
    if (await comfyStatus(url)) return url;
    if (exited !== null) {
      const tail = fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-3).join(' / ');
      fail((explainComfyExit(fs.readFileSync(logFile, 'utf8').slice(-4000), urlPort(url)) || 'ComfyUI 启动失败：' + tail.slice(0, 300)) + '（完整的在 app\\comfyui.log）');
    }
  }
  fail('ComfyUI 3 分钟还没开好，看 app\\comfyui.log');
}
// 显卡正被别的程序（游戏等）占着：返回一句提醒，照样出（要不要等由叫它的人定）。ComfyUI 自己在出图时不看
async function gpuBusyNote(url) {
  if (settings.comfyGpuCheck === false) return '';
  let queue = null;
  try { const q = await (await fetch(url + '/queue', { signal: AbortSignal.timeout(2000) })).json(); queue = (q.queue_running?.length || 0) + (q.queue_pending?.length || 0); } catch { /* 没开 */ }
  const text = queue ? '' : await gpuBusyText({ comfyUp: queue !== null });
  return text && `显卡正被其他程序占用（${text}），现在出图会变慢，也会影响那个程序`;
}
async function drawComfy(o, job, prof) {
  // 连哪个地址：本机设置的 comfyPort → 档案的 comfy.url → 默认 8188（app/comfy-port.mjs）
  const comfy = prof.comfy || {};
  let url = comfyUrl({ settings, profileUrl: comfy.url || prof.img2img?.url, defaultUrl: DEFAULT_URL });
  // 图生图（--img2img）：用档案的 img2img 工作流，第一张参考图是要改的原图
  // 文生图带了 --ref、档案写了 comfy.refWorkflow（接 IP-Adapter）就换用它
  const wfId = o.img2img ? prof.img2img?.workflow : (job.refs.length && comfy.refWorkflow) || comfy.workflow;
  if (!wfId) fail(o.img2img ? `「${prof.name || prof.id}」没有图生图工作流（模型档案的 img2img.workflow）` : `「${prof.name || prof.id}」只有图生图工作流：加上 --img2img，第一张 --ref 是原图`);
  if (o.img2img && !job.refs.length) fail('图生图要用 --ref 给原图');
  if (o.quote) {
    const count = countOf(o), { width, height } = o.plan?.size || sizeFor(job.ratio);
    const running = !!(await comfyStatus(url)), busy = await gpuBusyNote(url);
    const msg = `报价：本机 ComfyUI · ${prof.name || prof.id} · ${width}×${height}（${job.ratio}）· ${count} 张，不花积分。` +
      `本机出图，不花钱${running ? '' : '；ComfyUI 没开，要先在后台启动（第一次要多等一会儿）'}，出图时占显存。` + (busy ? `\n注意：${busy}` : '');
    done('quote', msg, { ...(busy ? { gpuBusy: busy } : {}), quote: { engine: 'comfyui', model: prof.id, width, height, count, credits: 0, comfyRunning: running } });
  }
  const busy = await gpuBusyNote(url);
  if (busy) log('注意：' + busy);
  // 和 ArtLoom 一样：本机设置 → 这个档案 → 第一个写了 comfy.home 的档案（如 NoobAI 只写了工作流）→ 到常见位置找
  url = await startComfy(url, settings.comfyHome || comfy.home || comfyModels().find(m => m.comfy?.home)?.comfy.home || detectComfyHome());
  const wf = loadWf(wfId);
  if (!wf) fail(`找不到工作流 ${wfId}（数据文件夹的 workflows/ 和 app/defaults/workflows 里都没有）`);
  // 出图方案的底模、LoRA（schemeStack）：出图时接进通用工作流
  let stack;
  try { stack = schemeStack(prof, listModelFiles(DATA), { slot: o.img2img ? 'img2img' : 'generate', wf, overrides: parseLoraOverrides(o.lora) }); } catch (e) { fail(e.message); }
  if (stack.loras.length) log('挂 LoRA：' + stack.loras.map(l => `${l.name} ${l.strength}`).join('、'));
  progress({ stage: 'prepare', label: job.refs.length ? '检查 ComfyUI、上传参考图' : '检查 ComfyUI' });
  const info = await objectInfo(url);
  const names = [];
  for (const [i, f] of job.refs.entries()) names.push(await comfyUpload(url, fs.readFileSync(f), `quick_${i + 1}_${path.basename(f).replace(/[^\w.-]/g, '_')}`));
  const count = countOf(o);
  const { width, height } = o.plan?.size || sizeFor(job.ratio); // 配方写了「尺寸」照它的
  // 配方把负向写成空的：传一个空格，不然照工作流原来的（和配方页一样）
  Object.assign(job, { width, height, negative: o.negative || (o.plan?.negative === '' ? ' ' : '') });
  const gen = o.plan?.gen || {}; // 配方写的步数、CFG、采样器、参考图强度和起始
  const files = [];
  // 一张多少秒：按以前出好的（每单秒数 ÷ 张数）估。读模型的时候 ComfyUI 不报进度，先按时间走；收到采样步数就按真实步数走
  const perImage = typicalSeconds(job, { perImage: true, fallback: 60 });
  for (let i = 0; i < count; i++) {
    const seed = o.seed != null ? Number(o.seed) + i : crypto.randomInt(1, 2 ** 31);
    log(`ComfyUI 出第 ${i + 1}/${count} 张（seed ${seed}）……`);
    const label = count > 1 ? `ComfyUI 出第 ${i + 1}/${count} 张` : 'ComfyUI 出图';
    const base = { label, estimate: perImage, startedAt: Date.now(), done: i, total: count };
    let stepsAt = null;
    progress({ ...base, stage: 'loading' });
    const graph = buildGraph(wf.graph, wf.mapping, { checkpoint: stack.checkpoint, loras: stack.loras, images: names, prompt: job.prompt, negative: job.negative, seed, width, height, denoise: o.denoise, ...gen, refWeight: o['ref-weight'] ?? gen.refWeight, refStart: o['ref-start'] ?? gen.refStart }, { samplers: samplerChoices(info) });
    for (const n of graph._notes) log(n);
    const outs = await comfyRun(url, graph, { onProgress: ({ value, max }) => {
      stepsAt ??= Math.round((Date.now() - base.startedAt) / 1000);
      progress({ ...base, stage: 'steps', value, max, stepsAt });
    } });
    for (const im of outs) {
      const file = claimName(job.out, `${job.base}${files.length ? '_' + (files.length + 1) : ''}`) + (path.extname(im.filename) || '.png');
      fs.writeFileSync(file, im.buf);
      files.push({ file, seed });
    }
  }
  // 记下这一单的组成：工作流（改过名的记新名字）、底模、LoRA 和强度
  job.comfy = { workflow: wf.id, url, ...(stack.checkpoint ? { checkpoint: stack.checkpoint } : {}), ...(stack.loras.length ? { loras: stack.loras.map(l => ({ file: l.id, name: l.name, strength: l.strength })) } : {}) };
  return files;
}

// ---------- 主流程 ----------
const o = parseArgs(process.argv.slice(2));
if (o.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^#!.*\n/, '').replace(/^\/\/ ?/gm, '')); process.exit(0); }
if (o.list) { listModels(); process.exit(0); }
if (o.settings) { try { console.log(JSON.stringify(asJson ? { ok: true, settings: maskedSettings(SETTINGS) } : maskedSettings(SETTINGS), null, asJson ? 0 : 2)); } catch (e) { fail(e.message); } process.exit(0); }
if (o.credits) {
  const b = jimengBalance();
  if (!b) fail('查不到即梦余额：未安装即梦 CLI 或未登录（双击 安装作图环境.cmd）');
  if (asJson) { console.log(JSON.stringify({ ok: true, ...b })); process.exit(0); }
  log(`即梦剩余 ${b.available} 积分${b.vip ? `（会员 ${b.vipLevel || ''}，到 ${String(b.vipExpiresAt || '').slice(0, 10)}）` : ''}`);
  for (const d of b.details) log(`  ${d.available} 积分，${String(d.expiresAt).slice(0, 10)} 过期`);
  process.exit(0);
}
if (o.comfy) {
  const act = o.comfy, extra = Object.keys(o).find(k => !['json', 'comfy', 'ref'].includes(k) || (k === 'ref' && o.ref.length));
  if (!['status', 'free', 'stop'].includes(act)) fail('--comfy 后面写 status（查看状态）、free（释放显存）或 stop（关闭）');
  if (extra) fail(`--${extra} 不能和 --comfy 一起用`);
  const ms = comfyModels(), url = comfyUrl({ settings, profileUrl: ms.find(m => m.comfy?.home)?.comfy.url || ms.find(m => m.comfy?.url)?.comfy.url, defaultUrl: DEFAULT_URL });
  const st = await comfyStatus(url), out = { running: !!st, url };
  const say = (msg, more = {}) => { if (asJson) console.log(JSON.stringify({ ok: true, message: msg, ...out, ...more })); else log(msg); process.exit(0); };
  if (!st) say('ComfyUI 未运行');
  const queue = await comfyQueueLen(url);
  if (act === 'status') {
    const last = queue ? 0 : await comfyLastJob(url), idle = last ? Math.max(0, Math.round((Date.now() - last) / 60e3)) : null;
    say(`ComfyUI 正在运行（${url}）：${queue ? `正在出图，队列中 ${queue} 项` : queue === null ? '暂时没有响应' : idle != null ? `空闲 ${idle} 分钟` : '启动后未出过图'}`, { queue, idleMinutes: idle, freeMinutes: freeMinutesOf(settings), stopMinutes: stopMinutesOf(settings) });
  }
  if (queue !== 0) fail(queue ? `正在出图（队列中 ${queue} 项），完成后再${act === 'free' ? '释放' : '关闭'}` : 'ComfyUI 没有响应，无法确认是否正在出图，未操作');
  try {
    if (act === 'free') { await freeComfy(url); say('已释放显存和内存，ComfyUI 仍在运行', { freed: true }); }
    if (!isLoopbackUrl(url)) fail(`ComfyUI 在另一台电脑上（${url}），请在那台电脑上关闭`);
    const { stopped } = await stopComfy(url);
    if (!stopped) fail('未找到要关闭的 ComfyUI 进程');
  } catch (e) { fail(e.message); }
  out.running = false;
  say('已关闭 ComfyUI', { stopped: true });
}
if (o['migrate-quick']) {
  if (!DATA) fail('找不到数据文件夹：' + DATA_ERR);
  const n = quickLeft(QUICK);
  let r;
  try { r = migrateQuick(QUICK, DATA); } catch (e) { fail(e.message); }
  if (asJson) { console.log(JSON.stringify({ ok: true, ...r })); process.exit(0); }
  if (!n && !r.log) log('tmp/quick 里没有要搬的图了');
  else log(`搬进了草稿 ${r.moved} 张：${Object.entries(r.groups).map(([k, v]) => `${k} ${v} 张`).join('，') || '无'}${r.log ? `；出图记录 ${r.log} 条并进了 drafts/log.jsonl` : ''}\n草稿在：${draftsDir(DATA)}`);
  process.exit(0);
}
if (o.from && DATA) o.from = knownSource(DATA, o.from); // 页面上的显示名也认
if (o.projects) {
  if (!DATA) fail('找不到数据文件夹：' + DATA_ERR);
  const list = listDrafts(DATA).groups.map(g => ({ name: g.name, from: g.id, folders: g.folders, count: g.count, latest: g.latest, minor: !!g.minor }));
  if (asJson) { console.log(JSON.stringify({ ok: true, projects: list })); process.exit(0); }
  log(list.length ? '已有的项目（属于其中一个时，--from 写它的名字）：' : '还没有作品');
  for (const g of list) log(`  ${g.name}  ${g.count} 件${g.folders.length > 1 || g.folders[0] !== g.name ? `  来源：${g.folders.join('、')}` : ''}${g.minor ? '  （页面上归在「其他」）' : ''}`);
  process.exit(0);
}
if (o['save-model']) {
  if (!DATA) fail('找不到数据文件夹：' + DATA_ERR);
  if (o.character?.length !== 1) fail('--save-model 要用 --character 写明存进哪个角色（一个）');
  const extra = Object.keys(o).find(k => !['save-model', 'character', 'name', 'json', 'from', 'ref'].includes(k) || (k === 'ref' && o.ref.length));
  if (extra) fail(`--${extra} 不能和 --save-model 一起用`);
  const id = findCharacter(draftCharacters(DATA), o.character[0]);
  if (!id) fail(`找不到这个角色：${o.character[0]}`);
  try {
    const r = saveCardModel(DATA, id, path.resolve(o['save-model']), { name: o.name }), msg = r.duplicate ? `角色里已有相同的模型：${r.file}` : `已存进 ${r.file}${r.git ? '。提交并推送数据仓库后才有备份' : '。数据文件夹不是 git 仓库，目前没有备份'}`;
    if (asJson) console.log(JSON.stringify({ ok: true, message: msg, ...r })); else log(msg);
  } catch (e) { fail(e.message); }
  process.exit(0);
}
if (o.reason != null && !o.discard) fail('--reason 要和 --discard 一起用');
if (o.discard || o.restore) {
  if (!DATA) fail('找不到数据文件夹：' + DATA_ERR);
  if (o.discard && o.restore) fail('--discard、--restore 一次只能写一样');
  if (o.discard && !o.reason?.trim()) fail('要用 --reason 写明为什么弃用，如 --reason "左手多一根手指"');
  const extra = Object.keys(o).find(k => !['json', 'discard', 'restore', 'reason', 'from', 'ref'].includes(k) || (k === 'ref' && o.ref.length));
  if (extra) fail(`--${extra} 不能和 --${o.discard ? 'discard' : 'restore'} 一起用`);
  // 路径：出图命令给的完整路径，或 drafts/<来源>/… 都行
  const files = (o.discard || o.restore).map(f => (path.isAbsolute(f) || !/^drafts[\\/]/.test(f) ? path.relative(DATA, path.resolve(f)) : f).split(path.sep).join('/'));
  try { setDiscarded(DATA, files, { on: !!o.discard, reason: o.reason, by: o.from || callerName() }); } catch (e) { fail(e.message + '（要写作品里的那份，出图结果 JSON 的 kept）'); }
  if (asJson) console.log(JSON.stringify({ ok: true, [o.discard ? 'discarded' : 'restored']: files }));
  else log(o.discard ? `已弃用 ${files.length} 件（文件保留，可在「作品」页的「已弃用」中恢复）` : `已恢复 ${files.length} 件`);
  process.exit(0);
}
if (o.jobs) {
  if (!DATA) fail('找不到数据文件夹：' + DATA_ERR);
  const feed = jobFeed(DATA, listToolJobs(DATA));
  if (asJson) { console.log(JSON.stringify({ ok: true, ...feed })); process.exit(0); }
  const word = { running: '生成中', quoting: '报价中', quote: '待确认', done: '已完成', failed: '失败' };
  log(feed.jobs.length ? '其他工具发起的任务：' : '24 小时内没有其他工具发起的任务');
  for (const x of feed.jobs) log(`  ${word[x.state] || x.state}  ${x.title}${x.error ? '：' + x.error : ''}`);
  process.exit(0);
}
if (o.history) {
  let lines = [];
  // 一行坏了（写到一半断电）只跳过那一行，不把整份记录当成没有
  try { lines = fs.readFileSync(LOG || '', 'utf8').split(/\r?\n/).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
  const n = numOpt(o, 'last', 1, Infinity, { int: true }) ?? 20;
  lines = lines.filter(e => !o.from || e.from === o.from).slice(-n);
  if (asJson) { console.log(JSON.stringify({ ok: true, entries: lines })); process.exit(0); }
  if (!lines.length) log('还没有出图记录');
  const word = { done: '出好', quote: '报价', failed: '出错' };
  for (const e of lines) {
    const cost = e.quote?.engine === 'api' ? ` ${e.cost ? quoteText({ known: true, total: e.cost.amount, currency: e.cost.currency }) : quoteText(e.quote)}` : e.engine === 'jimeng' || e.model === 'jimeng' ? ` ${e.credits ?? e.quote?.credits ?? '?'} 积分` : '';
    const t = new Date(e.at), p2 = n => String(n).padStart(2, '0');
    log(`${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())} ${p2(t.getHours())}:${p2(t.getMinutes())}  ${(word[e.status] || e.status).padEnd(2, '　')}  ${e.from}  ${e.model}${e.jimengModel ? '/' + e.jimengModel : ''}  ${e.ratio}${cost}${e.seconds != null ? `  ${e.seconds} 秒` : ''}  ${String(e.prompt || '').replace(/\s+/g, ' ').slice(0, 40)}`);
    for (const f of e.kept || []) log('      ' + f);
    if (e.error) log('      ' + e.error);
  }
  process.exit(0);
}
// 按配方出图：能调用哪些配方；--recipe 把配方翻成下面普通出图要的那几项（没写的才填）
const recipeCtx = () => ({ tools: listTools(DATA), jimeng: (() => { try { return readJson(path.join(QUICK, 'jimeng-models.json')).list || []; } catch { return []; } })(), profiles: withBase(allProfiles()).map(m => ({ ...m, _loras: m.comfy?.loras || [] })) });
if (o.recipes) {
  if (!DATA) fail('找不到数据文件夹：' + DATA_ERR);
  const ctx = recipeCtx(), list = listRecipes(DATA).map(r => recipeSummary(r, ctx));
  if (asJson) { console.log(JSON.stringify({ ok: true, recipes: list })); process.exit(0); }
  const normal = list.filter(x => x.kind !== 'convert'), conv = list.filter(x => x.kind === 'convert');
  log(normal.length ? '能调用的配方（--recipe <id>）：' : '还没有配方');
  for (const x of normal) {
    log(`  ${x.id}\n      ${[x.name, x.purpose, x.status].filter(Boolean).join(' · ')}`);
    log('      ' + (x.error ? '现在用不了：' + x.error : `默认用 ${x.version}（共 ${x.versions.length} 版） · ${x.model}${x.jimengModel ? '/' + x.jimengModel : ''}${isChosen(x.model) ? '' : '（本机未启用）'} · ${x.ratio} · 参考图 ${x.refs} 张 · ${x.scene ? '能用 --scene 换画面' : '换画面要自己写整份提示词'}`));
  }
  if (conv.length) log('转换配方（--convert <id> --input <图>）：\n' + conv.map(x => `  ${x.id}  ${x.name}`).join('\n'));
  process.exit(0);
}
if (o['prompt-file']) o.prompt = readText(o['prompt-file']);
// 数字写错的先说，不等 ComfyUI 启动、不等上传参考图
numOpt(o, 'max-credits', 0, Infinity, { int: true });
numOpt(o, 'seed', 0, Number.MAX_SAFE_INTEGER, { int: true });
numOpt(o, 'denoise', 0.05, 1);
numOpt(o, 'ref-weight', 0, 2);
numOpt(o, 'ref-start', 0, 1);
countOf(o);
// --out 指的地方放不了图：出图、花积分之前就说
function checkOut(o) {
  if (!o.out) return;
  const dir = path.resolve(o.out);
  try { if (o.quote || o.show) { if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) throw new Error('那是一个文件'); } else fs.mkdirSync(dir, { recursive: true }); }
  catch (e) { fail(`--out 的文件夹用不了：${dir}（${e.code === 'EEXIST' ? '那是一个文件' : e.message}）`); }
}
checkOut(o);

// 谁要的图：--from 写明；没写就看从哪个项目调的（在 ArtLoom 里调就是「ArtLoom」）
function callerName() {
  const cwd = process.cwd(), rel = path.relative(ROOT, cwd);
  return rel.startsWith('..') || path.isAbsolute(rel) ? projectName(cwd) : 'ArtLoom';
}
const cwd = process.cwd();
const from = o.from || callerName();
const { day, time } = stamp();
const job = {};
// 出的图放草稿 drafts/<来源>/<日期>/（转换配方的结果记进配方，不放草稿）
if (o.recipe && !DATA) fail('找不到数据文件夹：' + DATA_ERR);
if (!o.convert && !DATA) {
  try { DATA = resolveDataDir({ create: true }); LOG = draftsLog(DATA); } catch (e) { fail('出好的图要存进数据文件夹的草稿，可是' + e.message); }
}
const draftOut = () => { ensureDrafts(DATA); return path.join(draftsDir(DATA), sourceFolder(from), day); };
// 新的来源名字：不拦，提醒一句，免得同一个项目越分越多
if (!o.convert && !o.tasks && !o.resume && DATA && !fs.existsSync(path.join(draftsDir(DATA), sourceFolder(from)))) {
  const names = listDrafts(DATA).groups.filter(g => !g.minor).map(g => g.name);
  if (names.length) log(`「${from}」是新的项目名。已有：${names.join('、')}。属于其中一个时，请用 --from 写它的名字。`);
}
// 画的是哪个角色：写错了先说，不等花了积分才发现归不到人
let characters = null;
if (o.character) {
  if (o.convert) fail('--character 用不上：转换配方的结果记进那个配方，不进草稿');
  const chars = draftCharacters(DATA);
  characters = [...new Set(o.character.map(n => findCharacter(chars, n) || fail(`ArtLoom 里没有角色「${n}」${chars.length ? `，有：${chars.map(c => c.id === c.name ? c.id : `${c.name}（${c.id}）`).join('、')}` : ''}`)))];
}
// 待在网站完成的任务、登记成品：不出图、不花钱，做完就结束
if (o.task || o.tasks || o.import) await siteWork();
else for (const k of ['site', 'for']) if (o[k] != null) fail(`--${k} 要和 --task、--tasks 或 --import 一起用`);
if (!['image', 'video', '3d', undefined].includes(o.kind)) fail('--kind 只能是 image（图片）、video（视频）或 3d（3D 模型）');
if (o.rig) { const k = Object.keys(o).find(k => !['rig', 'model', 'topology', 'skeleton', 'name', 'from', 'out', 'character', 'quote', 'json', 'approve'].includes(k) && !(k === 'ref' && !o.ref.length)); if (k) fail(k === 'prompt' ? '绑定骨骼不用写提示词' : `--${k} 不能和 --rig 一起用`); }
else for (const k of ['topology', 'skeleton']) if (o[k] != null) fail(`--${k} 要和 --rig <模型.glb> 一起用`);
const wantVideo = o.kind === 'video', want3d = o.kind === '3d';
if (want3d) { const k = ['ratio', 'resolution', 'recipe', 'convert', 'img2img', 'lora', 'negative', 'denoise', 'ref-weight', 'ref-start', 'max-credits', 'jimeng-model'].find(x => o[x] != null); if (k) fail(`--${k} 不能用在 3D 模型上`); if (countOf(o) > 1) fail('3D 模型一次只能生成一个'); }
else for (const k of ['views', 'texture', 'faces']) if (o[k] != null) fail(`--${k} 要和 --kind 3d 一起用`);
if (wantVideo) { const k = ['recipe', 'convert', 'img2img', 'lora', 'negative', 'denoise', 'ref-weight', 'ref-start', 'max-credits', 'jimeng-model'].find(x => o[x] != null); if (k) fail(`--${k} 不能用在视频上`); if (countOf(o) > 1) fail('视频一次只能生成一段'); }
else for (const k of ['duration', 'first-frame', 'last-frame', 'no-audio']) if (o[k] != null) fail(`--${k} 要和 --kind video 一起用`);
async function siteWork() {
  if ([o.task, o.tasks, o.import].filter(Boolean).length > 1) fail('--task、--tasks、--import 一次只能写一样');
  // 写了用不上的选项就说，免得以为会出图、会按它做
  const ok = { task: ['task', 'prompt', 'prompt-file', 'site', 'kind', 'ratio', 'ref', 'views', 'character', 'from'], tasks: ['tasks', 'for', 'from'], import: ['import', 'for', 'site', 'prompt', 'prompt-file', 'character', 'from'] }[o.task ? 'task' : o.tasks ? 'tasks' : 'import'];
  const extra = Object.keys(o).find(k => !['json', ...ok].includes(k) && !(k === 'ref' && !o.ref.length));
  if (extra) fail(`--${extra} 不能和 --${ok[0]} 一起用`);
  const say = (obj, text) => { if (asJson) console.log(JSON.stringify({ ok: true, ...obj })); else log(text); process.exit(0); };
  const abs = t => ({ ...t, outputs: t.outputs.map(f => path.join(DATA, f)) });
  const word = { open: '待完成', done: '已完成', cancelled: '已取消' };
  try {
    if (o.tasks) {
      const list = listTasks(DATA, { closed: o.for ? Infinity : 20 }).filter(t => (!o.for || t.id === o.for) && (!o.from || t.from === o.from)).map(abs);
      if (o.for && !list.length) throw new Error('找不到这个任务：' + o.for);
      say({ tasks: list }, list.length ? list.map(t => [`${t.id}  ${word[t.status] || t.status}  ${t.site.name}  ${KIND_WORD[t.kind] || '图片'}  ${t.from}  ${t.prompt.replace(/\s+/g, ' ').slice(0, 40)}`, ...t.outputs.map(f => '      ' + f)].join('\n')).join('\n') : '暂无任务');
    }
    const site = resolveSite(DATA, o.site, Array.isArray(settings.webPages) ? settings.webPages : []);
    if (o.task) {
      if (!site) throw new Error('--site 要写在哪个平台做（--list 里的在线工具、「网页」标签里的网页，或平台名字）');
      const refs = o.ref.map(r => path.resolve(r)), miss = refs.find(r => !fs.existsSync(r));
      if (miss) throw new Error('找不到参考图：' + miss);
      const t = createTask(DATA, { site, kind: o.kind, prompt: o.prompt, ratio: o.ratio, from, refs, views: o.views ? String(o.views).split(/[,，]/).map(x => x.trim()) : null, characters });
      say({ task: t }, `已建任务 ${t.id}（${t.site.name}）：请用户在 ArtLoom「作品」页按提示完成。\n做完没有：node tools/draw.mjs --tasks --for ${t.id}`);
    }
    if (o.for && (o.site || o.prompt || o.character || o.from)) throw new Error('写了 --for 就照任务的平台、提示词、角色和来源，不用再写');
    const files = [];
    for (const f of o.import) files.push(await importPath(DATA, path.resolve(f), { task: o.for, site, prompt: o.prompt, from, characters }));
    say({ files: files.map(f => path.join(DATA, f.file)), duplicates: files.filter(f => f.duplicate).length }, files.map(f => `${f.duplicate ? '草稿中已有' : '已导入'}  ${path.join(DATA, f.file)}`).join('\n'));
  } catch (e) { fail(e.message); }
}
let prof = null;
if (!o.recipe) { for (const k of ['scene', 'show', 'no-title']) if (o[k] != null) fail(`--${k} 要和 --recipe <配方> 一起用`); } else if (!o.resume) useRecipe();
function useRecipe() {
  if (o.convert) fail('--recipe 和 --convert 只能写一个');
  if (o.img2img) fail('--img2img 不能和 --recipe 一起用：配方的参考图不是要改的原图');
  if (o.ratio && !/^\d+:\d+$/.test(o.ratio)) fail('比例写成 16:9 这样');
  const all = listRecipes(DATA), r = findRecipe(all, o.recipe);
  if (!r) fail(`没有这个配方：${o.recipe}。${all.length ? '有：' + all.filter(x => x.kind !== 'convert').map(x => x.id).join('、') : '还没有配方'}`);
  let p;
  try { p = planRecipe(r, { version: o.version, model: o.model, jimengModel: o['jimeng-model'], ratio: o.ratio, resolution: o.resolution, scene: o.scene, noTitle: !!o['no-title'], prompt: o.prompt }, recipeCtx()); } catch (e) { fail(e.message); }
  fromRecipe = { recipe: p.recipe.id, version: p.recipe.version };
  const extraRefs = o.ref;
  Object.assign(o, { plan: p, model: p.model, ratio: p.ratio, prompt: p.prompt, ref: [...p.refs.map(x => path.resolve(DATA, x.file)), ...extraRefs] });
  if (p.jimengModel) o['jimeng-model'] = p.jimengModel;
  if (p.resolution) o.resolution = p.resolution;
  o.negative ??= p.negative;
  // 这一版默认出法的 LoRA 强度在前，这次写的 --lora 在后（后写的算数）
  const loras = Object.entries(p.loras).map(([k, s]) => `${k}=${s}`);
  if (loras.length) o.lora = [...loras, ...(o.lora || [])];
  const who = !characters && p.character ? findCharacter(draftCharacters(DATA), p.character) : null;
  if (who) characters = [who];
  o.name ||= `${p.recipe.id}_${p.recipe.version}`;
  log(`配方「${p.name}」${p.recipe.version}（${p.why}${p.latest === p.recipe.version ? '' : `；最新的是 ${p.latest}`}）`);
  for (const n of p.notes) log('注意：' + n);
  if (!o.show) return;
  const refs = [...p.refs, ...extraRefs.map((f, i) => ({ slot: `图${p.refs.length + i + 1}`, file: f, use: '这次加的' }))].map((x, i) => ({ ...x, path: path.resolve(o.ref[i]) }));
  if (asJson) console.log(JSON.stringify({ ok: true, ...fromRecipe, model: p.model, jimengModel: p.jimengModel, ratio: p.ratio, resolution: p.resolution, size: p.size, prompt: p.prompt, negative: o.negative, refs, characters: characters || [], replaced: p.removed, notes: p.notes }));
  else {
    log(`模型：${p.model}${p.jimengModel ? '/' + p.jimengModel : ''} · ${p.ratio}${p.resolution ? ' · ' + p.resolution : ''}${p.size ? ` · ${p.size.width}×${p.size.height}` : ''}${isChosen(p.model) ? '' : '（本机未启用）'}`);
    for (const x of refs) log(`${x.slot}：${x.file}${x.use ? `（${x.use}）` : ''}${fs.existsSync(x.path) ? '' : '（找不到文件）'}`);
    log('提示词：\n' + p.prompt + (o.negative ? '\n负向：\n' + o.negative : ''));
    if (p.removed.length) log('换掉、去掉的段落：\n' + p.removed.join('\n'));
  }
  process.exit(0);
}
const pendEngine = o.resume ? (() => { if (!/^[\w.-]+$/.test(o.resume)) fail('单号写得不对：' + o.resume); return /^api-/.test(o.resume) ? 'api' : /^vid-/.test(o.resume) ? 'video' : /^m3d-/.test(o.resume) ? '3d' : /^rig-/.test(o.resume) ? 'rig' : 'jimeng'; })() : '';
if (o.approve && !['api', 'video', '3d', 'rig'].includes(pendEngine)) fail(o.resume ? '即梦的单子用 --max-credits 写同意的积分' : '--approve 要和 --resume <报价单号> 一起用：先报价');
if (o.resume) {
  // 接着出报过价的单：模型、比例、提示词都按报价时的（转换配方的单子，job.convert 也在报价单里）
  current = { id: o.resume, from, cwd };
  job.out = draftOut();
} else if (o.convert) {
  const local = await setupConvert(o, job, { from, cwd, day, time });
  if (local) { goLive(o, job, ''); await finishConvert(o, job, null); } // 只有本机步骤，或者沿用了以前的 AI 结果：不用出图模型
  prof = job.prof || null; delete job.prof;
} else if (o.rig) {
  const all = providers.flatMap(p => rigsOf(p).map(m => `${p.id}:${m.id}`));
  if (!o.model) fail(`要用 --model 指定用哪家绑定骨骼：${all.join('、')}`);
  if (!findRig(providers, o.model)) fail(`「${o.model}」不能绑定骨骼。能用的：${all.join('、')}`);
  if (!isChosen(o.model)) fail(`本机未启用「${o.model}」：如需使用，请先在 ArtLoom「模型」页启用`);
  const source = path.resolve(o.rig);
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) fail('找不到 3D 模型：' + o.rig);
  Object.assign(job, { engine: 'rig', prompt: '', model: o.model, refs: [], ratio: '', from, rig: { source }, out: draftOut(), base: (o.name || 'rigged').replace(/[\\/:*?"<>|\s]+/g, '_') + '_' + day.replace(/-/g, '') + '-' + time });
  current = { id: job.base, from, cwd, model: job.model, prompt: '', count: 1, refs: [] };
  if (characters) job.characters = current.characters = characters;
} else {
  if (!o.prompt && !(want3d && o.ref.length)) fail('要写提示词：node tools/draw.mjs "提示词" --model <模型> --ratio <比例>（--help 看用法）');
  if (!o.model) { listModels(); fail('要用 --model 指定模型（没有默认值）：在线模型花积分或订阅，本地模型不花钱。先问用户用哪个'); }
  if (!o.ratio && !want3d) fail('要用 --ratio 指定画面比例，如 1:1、3:4、16:9');
  if (!want3d && !/^\d+:\d+$/.test(o.ratio)) fail('比例写成 16:9 这样');
  // 在线接口：档案里没列的模型也能用（只要写对 <接口>:<模型>）
  if (!wantVideo && findVideo(providers, o.model)) fail(`${o.model} 是视频模型：加上 --kind video`);
  if (!want3d && find3d(providers, o.model)) fail(`${o.model} 是 3D 模型：加上 --kind 3d`);
  if (want3d && !find3d(providers, o.model)) { const all = providers.flatMap(p => models3d(p).map(m => `${p.id}:${m.id}`)); fail(`「${o.model}」不能生成 3D 模型。能用的：${all.join('、')}；其他平台用 --task 建网站任务`); }
  if (wantVideo && !findVideo(providers, o.model)) { const all = providers.flatMap(p => videoModels(p).map(m => `${p.id}:${m.id}`)); fail(`「${o.model}」不能直接生成视频。能用的：${all.join('、')}；其他平台用 --task 建网站任务`); }
  const pick = wantVideo || want3d ? { id: o.model, kind: 'online', engine: o.kind } : catalog().find(m => m.id === o.model) || (apiModel(o.model) ? { id: o.model, kind: 'online', engine: 'api', name: o.model } : null);
  if (!pick) { listModels(); fail(`没有「${o.model}」这个模型（本地模型要有 ComfyUI 工作流）`); }
  if (!pick.engine) fail(`${pick.name} 还没接出图命令：在它的网站里出图，下载后拖回 ArtLoom`);
  prof = pick.prof || null;
  job.engine = pick.engine;
  if (o.lora && pick.engine !== 'comfyui') fail('--lora 只能给本机 ComfyUI 的出图方案用（改方案里 LoRA 的强度）');
  try { parseLoraOverrides(o.lora); } catch (e) { fail(e.message); } // 写错了先说，不等 ComfyUI 启动
  // 配方默认的模型没启用：这份提示词还能给哪些已启用的模型用，直接写出来
  const otherModels = () => {
    if (!o.recipe) return '';
    const r = findRecipe(listRecipes(DATA), o.recipe), ctx = recipeCtx();
    const ids = catalog().filter(m => m.engine && isChosen(m.id) && (m.kind === 'local' || m.engine !== 'api' || providerKey(apiModel(m.id).provider, { settings }))).map(m => m.id)
      .filter(id => { try { return planRecipe(r, { version: o.version, model: id, ratio: o.ratio, scene: o.scene, noTitle: !!o['no-title'] }, ctx).refs.length === o.plan.refs.length && !(o.ref.length > (apiModel(id)?.model.maxRefs ?? Infinity)); } catch { return false; } });
    return ids.length ? `。这个配方也能用已启用的模型出：${ids.slice(0, 4).map(id => `--model ${id}`).join('、')}（效果没有验证过，先问用户用哪个）` : '';
  };
  if (!isChosen(o.model)) { listModels(); fail(`本机未启用「${o.model}」：如需使用，请先在 ArtLoom「模型」页启用，或运行 tools\\setup.ps1 -ChooseModels（会同时安装所需组件）${otherModels()}`); }
  for (const f of o.ref) if (!fs.existsSync(f)) fail('找不到参考图：' + f);
  if (o['last-frame'] && !o['first-frame']) fail('--last-frame 要和 --first-frame 一起用');
  const frames = [o['first-frame'], o['last-frame']].filter(Boolean).map(f => path.resolve(f));
  for (const f of frames) if (!fs.existsSync(f)) fail('找不到图片：' + f);
  if (prof?.maxRefs && o.ref.length > prof.maxRefs) fail(`参考图 ${o.ref.length} 张，这个模型最多 ${prof.maxRefs} 张`);
  Object.assign(job, { prompt: o.prompt || '', model: o.model, refs: o.ref.map(f => path.resolve(f)), ratio: o.ratio || '', from, ...(wantVideo ? { frames } : {}),
    out: draftOut(), base: (o.name || 'quick').replace(/[\\/:*?"<>|\s]+/g, '_') + '_' + day.replace(/-/g, '') + '-' + time });
  current = { id: job.base, from, cwd, model: job.model, prompt: job.prompt, ratio: job.ratio, count: countOf(o), refs: job.refs };
  if (characters) job.characters = current.characters = characters;
  if (o.plan) job.recipe = current.recipe = o.plan.recipe; // 草稿、出图记录里记着是哪个配方的哪一版；接着出报过价的单时跟着报价单走
}

T0 = Date.now();
let files;
try {
  goLive(o, job, pendEngine || job.engine);
  if (!o.quote) fs.mkdirSync(job.out, { recursive: true });
  files = await ENGINES[pendEngine || job.engine](o, job, prof);
} catch (e) { fail(e.message); }
// 文件损坏、全黑、空白的不留；全都是这样就算出错（只留出图记录）
if (!job.convert && !REMOTE[pendEngine || job.engine]) {
  const bad = files.map(f => [f, imageProblem(f.file)]).filter(([, why]) => why);
  for (const [f] of bad) fs.rmSync(f.file, { force: true });
  const text = bad.map(([f, why]) => `${path.basename(f.file)}：${why}`).join('；');
  if (bad.length && bad.length === files.length) fail(`出的图不能用，没有存进作品（${text}）`);
  if (bad.length) { log(`有 ${bad.length} 张不能用，没有存进作品（${text}）`); files = files.filter(f => !bad.some(([b]) => b === f)); job.dropped = bad.map(([, why]) => why); }
}
if (job.convert) await finishConvert(o, job, files[0]?.file); // 转换配方：AI 那一步出好了，接着跑本机步骤、记进配方
if (characters) job.characters = characters; // 接着出报过价的单时才写 --character：照这次写的
fs.mkdirSync(job.out, { recursive: true }); // --resume 时 job.out 换成了报价那天的文件夹
const meta = { createdAt: new Date().toISOString(), seconds: Math.round((Date.now() - T0) / 1000), ...job, files };
delete meta.out; delete meta.base;
for (const f of files) fs.writeFileSync(f.file.replace(/\.[^.]+$/, '.json'), JSON.stringify(meta, null, 2));
// 在线模型出的 PNG 本身不带出图参数：写一份进图里（A1111 的 parameters 格式），别的看图、管图软件也读得到。
// ComfyUI 出的已经带着节点图，不动；写不进去不算失败（参数在旁边的 .json 里）
for (const f of files) {
  if (!/\.png$/i.test(f.file)) continue;
  try {
    const buf = fs.readFileSync(f.file);
    const out = embedParameters(buf, a1111Text({ prompt: job.prompt, negative: job.negative, model: job.jimengModel || prof?.name || job.api?.model || job.model, tool: job.api?.name || job.engine, width: f.width, height: f.height, seed: f.seed }));
    if (out !== buf) fs.writeFileSync(f.file, out);
  } catch { /* 图照样能用 */ }
}
// 复制到 dir，不盖掉已经有的同名文件（不同来源同一秒出的图名字一样）
function copyNew(f, dir) {
  const { name, ext } = path.parse(f);
  for (let k = 1; ; k++) {
    const d = path.join(dir, k > 1 ? `${name}-${k}${ext}` : name + ext);
    try { fs.copyFileSync(f, d, fs.constants.COPYFILE_EXCL); return d; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}
// 调用方要的位置（--out）另外复制一份；草稿里的那份留着，ArtLoom 的「作品」页和出图记录里查得到
const kept = files.map(f => f.file);
let delivered = kept;
if (o.out) {
  const dir = path.resolve(o.out);
  fs.mkdirSync(dir, { recursive: true });
  delivered = kept.map(f => copyNew(f, dir));
}
const credits = job.jimeng ? (o['max-credits'] != null ? Number(o['max-credits']) : null) : 0;
record('done', { kept, delivered: o.out ? delivered : undefined, seconds: meta.seconds, dropped: job.dropped, creditCeiling: job.jimeng ? credits : undefined, jimeng: job.jimeng, cost: job.api?.cost, comfy: job.comfy && { workflow: job.comfy.workflow, checkpoint: job.comfy.checkpoint, loras: job.comfy.loras } });
if (asJson) console.log(JSON.stringify({ ok: true, files: delivered, kept, model: job.model, ...(job.recipe ? { recipe: job.recipe.id, version: job.recipe.version } : {}), ...(job.jimeng ? { jimeng: job.jimeng } : {}), ...(job.api ? { api: job.api } : {}), ...(job.comfy ? { comfyNote: comfyLeftNote() } : {}) }));
else {
  log(`${REMOTE[pendEngine] ? '已生成' : '出好了'}（${meta.seconds} 秒）：`); for (const f of delivered) log('  ' + f);
  log(o.out ? '草稿里也留了一份：' + path.dirname(kept[0]) : '在 ArtLoom 的「作品」页能看到，满意的收进配方');
  if (job.jimeng?.webUrl) log('即梦画布：' + job.jimeng.webUrl);
  if (job.comfy) log(comfyLeftNote());
}

// ---------- 转换配方（--convert）----------
// 准备：登记原图、按这一版的做法定下 AI 那一步怎么出（job、o 填好，交给上面的即梦 / ComfyUI 出图）。
// 返回 true = 不用出图模型（只有本机步骤，或 --reuse 找到了能沿用的 AI 结果），直接 finishConvert
async function setupConvert(o, job, { from, cwd, day, time }) {
  if (!DATA) fail('找不到 ArtLoom 的数据文件夹（RECIPE_DATA 或 app/settings.local.json 的 dataDir）');
  if (!o.input) fail('要用 --input 指定要转的图');
  const input = path.resolve(o.input);
  if (!fs.existsSync(input) || !fs.statSync(input).isFile()) fail('找不到要转的图：' + o.input);
  let c;
  try { c = readConvert(DATA, o.convert); } catch (e) { fail(e.message); }
  let { r } = c;
  const { p, dir } = c;
  const v = o.version ? r.versions.find(x => x.id === o.version) : r.versions.at(-1);
  if (!v) fail(`转换配方 ${o.convert} 没有${o.version ? '这个版本：' + o.version : '版本'}`);
  let steps;
  try { steps = normSteps(v.steps); } catch (e) { fail(`${o.convert} 的 ${v.id} 做法写坏了：${e.message}`); }
  // 原图复制进配方（同一张图不存两份）；来历：数据文件夹里的图记路径，别的项目送来的记是谁要的
  const rel = path.relative(DATA, input);
  const inData = !rel.startsWith('..') && !path.isAbsolute(rel);
  let src;
  const origin = inData ? (rel.startsWith(`recipes${path.sep}${o.convert}${path.sep}inputs`) ? null : { path: rel.split(path.sep).join('/') }) : { project: from };
  // 同时转好几张时排队登记（重新读一次再写），不把别人刚登记的原图盖掉
  try {
    src = withRecipeLock(p, () => {
      ({ r } = readConvert(DATA, o.convert));
      const s = addSourceTo(dir, r, fs.readFileSync(input), path.basename(input), origin);
      if (!s.existed) writeJsonAtomic(p, r);
      return s;
    });
  } catch (e) { fail(e.message); }
  const ai0 = aiStepOf(steps);
  let ov = null;
  if (o.override) { try { ov = aiOverride(ai0, JSON.parse(o.override)); } catch (e) { fail('--override 写得不对：' + e.message); } }
  if (o.override && !ai0) fail('这一版没有 AI 改图，用不上 --override');
  if (ov && o.reuse) fail('--override 改了模型、LoRA 或参数，不能 --reuse 沿用以前的 AI 结果');
  const ai = effectiveAi(ai0, ov);
  const override = o.ref.map(f => path.resolve(f));
  for (const f of override) if (!fs.existsSync(f)) fail('找不到参考图：' + f);
  const relOf = f => { const x = path.relative(DATA, f); return !x.startsWith('..') && !path.isAbsolute(x) ? x.split(path.sep).join('/') : f; };
  job.convert = { id: o.convert, version: v.id, key: src.key, input: path.join(dir, src.source.file), ...(override.length ? { refs: override.map(relOf) } : {}), ...(ov ? { override: ov } : {}) };
  Object.assign(job, { from, out: path.join(QUICK, day), base: `convert_${src.key}_${day.replace(/-/g, '')}-${time}` });
  current = { id: job.base, from, cwd, model: ai ? ai.model : 'local', prompt: ai?.prompt || '', convert: `${o.convert}@${v.id}`, source: src.key, count: 1 };
  if (!ai) { if (override.length) fail('这一版没有 AI 改图，用不上参考图'); return true; }
  if (o.reuse) {
    const old = override.length ? null : reusableRun(r, dir, src.key, ai);
    if (!old) fail('没有能沿用的 AI 结果：要同一张原图、AI 那一步一样、没换过参考图，中间图还在');
    job.convert.reused = { run: old.id, file: old.steps[0].file, record: old.steps[0], ...(old.how ? { how: old.how } : {}) };
    return true;
  }
  // AI 改图：原图是图1，在线模型后面接风格参考图；ComfyUI 图生图只接原图（风格参考图要 IP-Adapter，还没做）
  const refs = override.length ? override : aiRefs(DATA, r, ai).map(x => x.abs);
  const api = apiAiModel(ai.model) ? apiModel(ai.model) : null; // 档案里没列的模型也能用，和直接出图一样
  const pick = catalog().find(m => m.id === ai.model) || (api ? { id: ai.model, engine: 'api' } : null);
  if (!pick?.engine) fail(`转换配方用的模型「${ai.model}」这台电脑出不了（--list 看能用哪些）`);
  if (!isChosen(ai.model)) fail(`本机未启用「${ai.model}」：如需使用，请先在 ArtLoom「模型」页启用，或运行 tools\\setup.ps1 -ChooseModels`);
  const dims = imageSize(job.convert.input);
  Object.assign(job, { engine: pick.engine, model: ai.model, prompt: ai.prompt, ratio: dims ? nearRatio(dims, (api && apiCaps(api.provider, api.model).ratios) || undefined) : '1:1' });
  o.count = '1';
  if (ai.negative) o.negative = ai.negative;
  if (ov?.seed != null) o.seed = String(ov.seed);
  if (pick.engine === 'jimeng') {
    job.refs = [job.convert.input, ...refs];
    if (ai.jimengModel) o['jimeng-model'] = ai.jimengModel;
    if (ai.resolution) o.resolution = ai.resolution;
    o.name ||= `转换-${src.key}`;
  } else if (api) {
    job.refs = [job.convert.input, ...refs];
    if (ai.resolution) o.resolution = ai.resolution;
  } else {
    job.refs = [job.convert.input];
    if (refs.length) log(`${pick.prof?.name || ai.model} 的图生图只接原图，${refs.length} 张风格参考图这次用不上`);
    o.img2img = true;
    o.denoise = ai.denoise;
    job.prof = pick.prof;
  }
  if (ai.loras && pick.engine === 'comfyui') o.lora = Object.entries(ai.loras).map(([k, s]) => `${k}=${s}`); // 做法里写的 LoRA 强度
  Object.assign(current, { model: ai.model, refs: job.refs, ratio: job.ratio });
  return false;
}
// 这张图是怎么出的（run.how，和配方页一样）：模型（档案 id）、实际挂的 LoRA 和强度、参数。
// 在线模型记比例、分辨率（这一单的选择）；本地记和做法不一样的强度、负向提示词和固定的 seed
function convertHow(ai0, ai, ov, job) {
  const params = {};
  if (onlineAiModel(ai.model)) Object.assign(params, { ratio: job.ratio, ...(job.resolution ? { resolution: job.resolution } : {}) });
  else for (const k of ['denoise', 'negative']) if (ai0.model !== ai.model || (ai[k] ?? '') !== (ai0[k] ?? '')) if (ai[k] != null || ai0[k] != null) params[k] = ai[k] ?? '';
  if (ov?.seed != null) params.seed = ov.seed;
  return cleanHow({ model: resolveModelRef(ai, allProfiles()) || (ai.model === 'jimeng' ? 'jimeng:' + (ai.jimengModel || 'seedream_5.5') : ai.model),
    loras: (job.comfy?.loras || []).map(l => ({ file: l.file, strength: l.strength })), params });
}
// AI 那一步出好了（aiFile；只有本机步骤、或沿用时是 null）：跑本机步骤，记进转换配方，输出结果后退出
async function finishConvert(o, job, aiFile) {
  const cv = job.convert;
  let r;
  try { ({ r } = readConvert(DATA, cv.id)); } catch (e) { fail(e.message); }
  const v = r.versions.find(x => x.id === cv.version);
  if (!v) fail('这一版不见了：' + cv.version);
  const steps = normSteps(v.steps), ai0 = aiStepOf(steps), ai = effectiveAi(ai0, cv.override);
  const local = steps.filter(s => STEP_TYPES[s.type].local);
  let aiIn = null, aiRecord = null, reused = null, how = null;
  if (cv.reused) {
    const dir = path.dirname(path.join(DATA, 'recipes', cv.id, 'recipe.json'));
    aiIn = path.join(dir, cv.reused.file); aiRecord = cv.reused.record; reused = { run: cv.reused.run };
    how = cv.reused.how || null; // 沿用的那张怎么出的（以前的没记，读的时候推）
  } else if (ai) {
    if (!aiFile) fail('AI 那一步没出图');
    aiIn = aiFile;
    aiRecord = { type: 'ai', model: ai.model, ...(job.jimeng ? { jimeng: { submitId: job.jimeng.submitId, nodeId: job.jimeng.nodeId } } : {}), ...(job.api ? { api: job.api } : {}), ...(job.comfy ? { workflow: job.comfy.workflow, ...(job.comfy.loras ? { loras: job.comfy.loras } : {}) } : {}),
      ...(cv.override ? { override: cv.override } : {}) };
    how = convertHow(ai0, ai, cv.override, job);
  }
  const opts = { lookPy: findLookPy({ settings }), missing: LOOK_MISSING, cutTol: CUT_BG_TOL, python: process.env.RECIPE_PYTHON || 'python' };
  const res = await runLocalSteps(local, aiIn || cv.input, path.join(QUICK, 'convert-tmp'), opts);
  let run;
  try {
    if (res.error && !aiIn) fail(res.error.message);
    run = saveConvertRun(DATA, cv.id, { version: cv.version, key: cv.key, final: res.file, ai: aiIn, aiRecord, localDone: res.done, ...(how ? { how } : {}),
      ...(res.error ? { failed: { step: (ai ? 1 : 0) + res.error.step, error: res.error.message } } : {}), ...(cv.refs ? { refs: cv.refs } : {}), ...(reused ? { reused } : {}) });
  } catch (e) { fail(e.message); }
  finally { for (const t of res.tmps) fs.rmSync(t, { force: true }); }
  if (aiFile) { fs.rmSync(aiFile, { force: true }); fs.rmSync(aiFile.replace(/\.[^.]+$/, '.json'), { force: true }); } // 结果在配方里了，tmp/quick 不留
  const file = path.join(DATA, 'recipes', cv.id, run.file);
  let delivered = [file];
  if (o.out && !run.failed) {
    const dir = path.resolve(o.out);
    fs.mkdirSync(dir, { recursive: true });
    delivered = [path.join(dir, `${cv.id.replace(/^convert__/, '')}_${path.basename(file)}`)];
    fs.copyFileSync(file, delivered[0]);
  }
  const msg = run.failed ? `AI 那一步出好了，但「${STEP_TYPES[steps[run.failed.step]?.type]?.name || '本机步骤'}」失败：${run.failed.error}。记成 ${cv.id} 的 ${run.id}，修好后在 ArtLoom 里点「重试」（只重跑本机步骤，不再花钱）`
    : `转好了，记成 ${cv.id} 的 ${run.id}（${cv.version}）：${delivered[0]}`;
  record(run.failed ? 'failed' : 'done', { kept: [file], delivered: o.out ? delivered : undefined, run: run.id, error: run.failed?.error, creditCeiling: job.jimeng ? (o['max-credits'] != null ? Number(o['max-credits']) : null) : undefined, jimeng: job.jimeng, cost: job.api?.cost });
  if (asJson) console.log(JSON.stringify({ ok: true, run, files: delivered, kept: [], recipe: cv.id, message: msg, ...(job.jimeng ? { jimeng: job.jimeng } : {}), ...(job.comfy ? { comfyNote: comfyLeftNote() } : {}) }));
  else { log(msg); if (job.comfy) log(comfyLeftNote()); }
  process.exit(0);
}
