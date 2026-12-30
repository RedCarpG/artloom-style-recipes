// 在 Civitai 上搜模型、LoRA、工作流，下载装进本机 ComfyUI（「Civitai」页）。
// 只用官方公开接口（https://civitai.com/api/v1，文档 https://developer.civitai.com/docs/api/public-rest）。
// 下载的文件名、大小、哈希都不信页面传来的：页面只传版本 id 和文件 id，这里重新向 Civitai 查一遍再下。
// 网址可以用 RECIPE_CIVITAI_URL 换掉（测试用假服务器）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const CIVITAI_URL = 'https://civitai.com';

// Civitai 的模型类型 → 页面叫法、放进 ComfyUI/models 的哪个文件夹（folder 空 = 不是模型文件，工作流放 ComfyUI 的用户工作流文件夹）
export const TYPES = {
  Checkpoint: { name: '底模', folder: 'checkpoints' },
  LORA: { name: 'LoRA', folder: 'loras' },
  LoCon: { name: 'LoRA（LoCon）', folder: 'loras' },
  DoRA: { name: 'LoRA（DoRA）', folder: 'loras' },
  TextualInversion: { name: 'Embedding', folder: 'embeddings' },
  Controlnet: { name: 'ControlNet', folder: 'controlnet' },
  VAE: { name: 'VAE', folder: 'vae' },
  Upscaler: { name: '放大', folder: 'upscale_models' },
  Hypernetwork: { name: 'Hypernetwork', folder: 'hypernetworks' },
  Workflows: { name: '工作流', folder: '', workflow: true },
};
// 页面可以改去哪个文件夹的（新架构的底模常常只有画图部分，要放 diffusion_models）；文件夹 → 模型文件档案的类型
export const FOLDER_TYPE = {
  checkpoints: 'checkpoint', diffusion_models: 'diffusion', text_encoders: 'text-encoder', vae: 'vae', loras: 'lora', upscale_models: 'upscale',
  embeddings: '', controlnet: '', hypernetworks: '',
};
export const SORTS = { downloads: 'Most Downloaded', new: 'Newest', liked: 'Most Liked', rating: 'Highest Rated' };
// 下载哪些文件：模型本体（Model、Pruned Model）、VAE、embedding 的 Negative、工作流的压缩包。训练数据、配置文件不下
const FILE_KINDS = new Set(['Model', 'Pruned Model', 'VAE', 'Negative', 'Archive']);
const SAFE_EXT = /\.(safetensors|gguf|sft|json|zip)$/i;
const OLD_EXT = /\.(ckpt|pt|pth|bin)$/i; // 旧的 pickle 格式：打开时能跑代码，要用户明确同意

const baseOf = () => (process.env.RECIPE_CIVITAI_URL || CIVITAI_URL).replace(/\/+$/, '');
export const apiKeyFrom = settings => String(settings?.civitaiKey || process.env.CIVITAI_API_KEY || '').trim();

async function civitaiGet(pathAndQuery, { key, fetchFn = fetch } = {}) {
  let r;
  try {
    r = await fetchFn(baseOf() + pathAndQuery, { headers: { Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, signal: AbortSignal.timeout(20000) });
  } catch (e) { throw new Error(`连不上 Civitai：检查一下网络或代理（${e.cause?.code || e.message}）`); }
  if (r.status === 404) throw new Error('Civitai 上没有这个');
  if (r.status === 429) throw new Error('Civitai 说请求太频繁，等一会儿再搜');
  if (!r.ok) throw new Error(`Civitai 回了 ${r.status}`);
  try { return await r.json(); } catch { throw new Error('Civitai 回的不是 JSON（可能在维护）'); }
}

// ---- 整理 Civitai 回的数据，只留页面要的 ----
const licenseText = c => {
  const list = Array.isArray(c) ? c : c === true ? ['Image', 'Rent', 'Sell'] : [];
  if (!list.length || list.includes('None')) return '禁止商用';
  if (list.includes('Sell')) return '可商用，包括卖模型';
  if (list.includes('Rent') || list.includes('RentCivit')) return '可商用出图和租用';
  return '生成的图可商用';
};
// 缩略图：关着成人内容时只用级别 1（无）的图，没有就不放图。nsfwLevel：1 无、2 轻微、4 成熟、8 成人、16 露骨
function pickImage(v, allowNsfw) {
  const im = (v.images || []).find(i => i?.url && (i.type || 'image') === 'image' && (allowNsfw || (i.nsfwLevel ?? 1) <= 1));
  return im ? { url: im.url, nsfw: (im.nsfwLevel ?? 1) > 1 } : null;
}
export function fileInfo(f) {
  const name = String(f.name || '');
  return {
    id: f.id, name, bytes: Math.round((Number(f.sizeKB) || 0) * 1024), kind: f.type || 'Model', primary: !!f.primary,
    format: f.metadata?.format || '', fp: f.metadata?.fp || '', size: f.metadata?.size || '', sha256: String(f.hashes?.SHA256 || '').toLowerCase(),
    pickle: OLD_EXT.test(name) || f.metadata?.format === 'PickleTensor',
    danger: f.virusScanResult === 'Danger' || f.pickleScanResult === 'Danger',
    wanted: FILE_KINDS.has(f.type || 'Model') && (SAFE_EXT.test(name) || OLD_EXT.test(name)),
  };
}
// 一个版本里最该下的文件：能下的、没危险、不是旧格式里挑；主文件优先，再 safetensors、再 fp16（小）、模型本体优先于精简版。没得选返回 null
export function recommendedFile(files) {
  const ok = files.filter(f => f.wanted && !f.danger && !f.pickle);
  const score = f => (f.primary ? 8 : 0) + (/safetensor/i.test(f.format) || /\.safetensors$/i.test(f.name) ? 4 : 0) + (/fp16|bf16/i.test(f.fp) ? 2 : 0) + (f.kind === 'Model' ? 1 : 0);
  return ok.slice().sort((a, b) => score(b) - score(a))[0] || null;
}
export function versionInfo(v, allowNsfw = false) {
  const files = (v.files || []).map(fileInfo).filter(f => f.wanted);
  const rec = recommendedFile(files);
  for (const f of files) f.recommended = f === rec;
  return {
    id: v.id, name: v.name || '', baseModel: v.baseModel || '', trained: (v.trainedWords || []).map(String), published: v.publishedAt || '',
    early: !!v.earlyAccessEndsAt || v.availability === 'EarlyAccess', image: pickImage(v, allowNsfw),
    files,
  };
}
export function modelInfo(m, allowNsfw = false) {
  const t = TYPES[m.type];
  return {
    id: m.id, name: m.name || '', type: m.type || '', typeName: t?.name || m.type || '', folder: t?.folder ?? '', workflow: !!t?.workflow,
    creator: m.creator?.username || '', tags: (m.tags || []).map(x => (typeof x === 'string' ? x : x?.name)).filter(Boolean).slice(0, 8),
    downloads: m.stats?.downloadCount ?? 0, likes: m.stats?.thumbsUpCount ?? m.stats?.favoriteCount ?? 0, nsfw: !!m.nsfw,
    license: licenseText(m.allowCommercialUse), link: `https://civitai.com/models/${m.id}`,
    versions: (m.modelVersions || []).map(v => versionInfo(v, allowNsfw)), // 没有能下的文件的版本也列出来（页面上灰着），免得以为版本不见了
  };
}

// 搜：q 可以是关键词，也可以是 Civitai 模型页的网址或纯数字 id（直接打开那个模型）。
// 返回 { items, next }：next 是下一页要带的 { page } 或 { cursor }，没有就是到头了
export async function search(o, { key, fetchFn } = {}) {
  const q = String(o.q || '').trim();
  const allowNsfw = !!o.nsfw;
  const direct = /^(?:https?:\/\/)?(?:www\.)?civitai\.(?:com|red)\/models\/(\d+)|^(\d{2,})$/i.exec(q);
  if (direct) {
    const m = await civitaiGet(`/api/v1/models/${direct[1] || direct[2]}`, { key, fetchFn });
    return { items: [modelInfo(m, allowNsfw)], next: null };
  }
  const p = new URLSearchParams();
  if (q) p.set('query', q);
  const types = (Array.isArray(o.types) ? o.types : String(o.types || '').split(',')).map(s => s.trim()).filter(t => TYPES[t]);
  // 选 LoRA 时 LoCon、DoRA 也算
  const wantTypes = types.flatMap(t => (t === 'LORA' ? ['LORA', 'LoCon', 'DoRA'] : [t]));
  for (const t of wantTypes) p.append('types', t);
  for (const b of (Array.isArray(o.base) ? o.base : String(o.base || '').split(',')).map(s => s.trim()).filter(Boolean)) p.append('baseModels', b);
  p.set('sort', SORTS[o.sort] || SORTS.downloads);
  if (o.sort !== 'new' && o.period && /^(Day|Week|Month|Year|AllTime)$/.test(o.period)) p.set('period', o.period);
  p.set('limit', String(Math.min(40, Math.max(1, Number(o.limit) || 20))));
  p.set('nsfw', allowNsfw ? 'true' : 'false');
  if (o.cursor) p.set('cursor', String(o.cursor));
  else if (Number(o.page) > 1) p.set('page', String(Math.floor(Number(o.page))));
  const j = await civitaiGet('/api/v1/models?' + p, { key, fetchFn });
  let next = null;
  try {
    const u = j.metadata?.nextPage && new URL(j.metadata.nextPage);
    if (u) next = u.searchParams.get('cursor') ? { cursor: u.searchParams.get('cursor') } : u.searchParams.get('page') ? { page: Number(u.searchParams.get('page')) } : null;
  } catch { /* 下一页地址认不出就当到头了 */ }
  return { items: (j.items || []).map(m => modelInfo(m, allowNsfw)).filter(m => m.versions.some(v => v.files.length)), next };
}
export async function modelDetail(id, { key, fetchFn, nsfw } = {}) {
  if (!/^\d+$/.test(String(id))) throw new Error('模型 id 不对：' + id);
  return modelInfo(await civitaiGet(`/api/v1/models/${id}`, { key, fetchFn }), !!nsfw);
}

// ---- 下载安装 ----
// 文件名只留最后一段，去掉 Windows 不让用的字符
export const safeName = s => path.basename(String(s || '').replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 200);
// Civitai 的底模名 → 模型文件档案的架构（arch）：LoRA 要和底模架构一样才挂得上
export function archOf(base) {
  const b = String(base || '').toLowerCase();
  if (/sdxl|pony|illustrious|noobai|animagine/.test(b)) return 'sdxl';
  if (/sd 1\.|sd1/.test(b)) return 'sd15';
  if (/sd 3/.test(b)) return 'sd3';
  if (/flux/.test(b)) return 'flux';
  if (/qwen/.test(b)) return 'qwen-image';
  return b.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown';
}

// 下载一个文件。ctx：{ modelsDir（ComfyUI\models）, workflowsDir, key, fetchFn, job（{ bytes, total }，边下边更新）, signal }
// 返回 { rel, folder, abs, bytes, sha256, model, version, file }；文件已经有了、要登录、哈希对不上都抛错
export async function installFile(b, ctx) {
  const { key, fetchFn = fetch, job, signal } = ctx;
  const vid = String(b.versionId || '');
  if (!/^\d+$/.test(vid)) throw new Error('版本 id 不对');
  const v = await civitaiGet(`/api/v1/model-versions/${vid}`, { key, fetchFn });
  const f = (v.files || []).find(x => String(x.id) === String(b.fileId));
  if (!f) throw new Error('这个版本里没有这个文件');
  const fi = fileInfo(f);
  if (!fi.wanted) throw new Error('这种文件不下载：' + fi.name);
  if (fi.danger) throw new Error('Civitai 的扫描说这个文件有危险，不下载');
  if (fi.pickle && !b.allowPickle) throw new Error('这是旧的 pickle 格式（.ckpt/.pt），打开时可能执行其中的代码。如仍需下载，请勾选「允许旧格式」；建议优先使用 safetensors 版本');
  const type = TYPES[v.model?.type] || TYPES.Checkpoint, wf = !!type.workflow;
  let folder = wf ? '' : String(b.folder || type.folder);
  if (!wf && !(folder in FOLDER_TYPE)) throw new Error('不能放进这个文件夹：' + folder);
  const root = wf ? ctx.workflowsDir : path.join(ctx.modelsDir, folder);
  if (!root) throw new Error(wf ? '不知道 ComfyUI 的工作流文件夹在哪' : '不知道 ComfyUI 的 models 文件夹在哪');
  const name = safeName(fi.name);
  if (!name) throw new Error('文件名不对');
  const abs = path.join(root, name), tmp = abs + '.part';
  if (path.dirname(abs) !== root) throw new Error('文件名不对');
  if (fs.existsSync(abs)) throw new Error(`${folder || '工作流'} 里已经有 ${name} 了`);
  if (fs.existsSync(tmp)) throw new Error('这个文件正在下载（或上次下载未完成并留有 .part 文件，请删除后重新下载）');
  // 只下 Civitai 自己的地址（和我们查接口的是同一个网站），别的主机不信
  const dl = new URL(f.downloadUrl || `${baseOf()}/api/download/models/${vid}`, baseOf());
  if (dl.origin !== new URL(baseOf()).origin) throw new Error('下载地址不是 Civitai 的：' + dl.host);
  let r;
  try { r = await fetchFn(dl, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? '取消了' : '下载连不上：' + (e.cause?.code || e.message)); }
  if (r.status === 401 || r.status === 403) throw new Error('这个文件要登录才能下：到「设置 Civitai」里填 API Key（civitai.com 的账号设置里生成）；抢先体验的模型还要买或等公开');
  if (!r.ok || !r.body) throw new Error(`下载失败（${r.status}）`);
  if (/text\/html/i.test(r.headers.get('content-type') || '')) throw new Error('Civitai 回了一个网页而不是文件：多半要登录，填 API Key 再试');
  const total = Number(r.headers.get('content-length')) || fi.bytes || 0;
  if (job) { job.total = total; job.bytes = 0; }
  fs.mkdirSync(root, { recursive: true });
  const hash = crypto.createHash('sha256');
  let n = 0;
  const tap = new Transform({ transform(chunk, _e, cb) { hash.update(chunk); n += chunk.length; if (job) job.bytes = n; cb(null, chunk); } });
  try {
    await pipeline(Readable.fromWeb(r.body), tap, fs.createWriteStream(tmp), signal ? { signal } : {});
    const sha = hash.digest('hex');
    if (fi.sha256 && sha !== fi.sha256) throw new Error('下完了但哈希对不上（可能下坏了），已删掉');
    if (total && n !== total && !r.headers.get('content-encoding')) throw new Error(`下载不完整：${n} / ${total} 字节`);
    fs.renameSync(tmp, abs);
    return { abs, name, folder, bytes: n, sha256: sha, model: v.model || {}, version: v, file: fi, workflow: wf };
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 删不掉就留着，下次会提示 */ }
    throw e.name === 'AbortError' || e.code === 'ABORT_ERR' ? new Error('取消了') : e;
  }
}
