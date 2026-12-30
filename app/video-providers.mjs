// 在线视频接口：和 app/providers.mjs（图片）同一批档案、同一个 key，另写一栏 videos。不绑一家：每家的「说法」（videoProtocol）在 VIDEO_PROTOCOLS 里，
// 说法一样的只加档案。出图命令（tools/draw.mjs 的 --kind video）和后台都用这里。
//
// 档案：{ videoProtocol, videos: [模型] }
// 模型：{ id, name?, durations: [4, 6, 8] 或 { min, max }, defaultDuration?, resolutions: ["720p", …]（第一档是默认）, ratios,
//         frames: 0 | 1 | 2（能不能给首帧、首尾帧）, maxRefs（参考图最多几张；和首尾帧不能一起用）, audio: "optional" | "always" | false,
//         price?: { unit: "second", byResolution | amount, silent?（不要声音时的单价，同样写法）, currency, checked }
//               | { unit: "token", byResolution | amount（每百万 token）, currency, checked }（Seedance：token = 宽 × 高 × 24 帧 × 秒数 / 1024）,
//         paths?: { text, image }（fal：文生、图生是两个地址）, note? }
// 一单：{ prompt, ratio, resolution, duration, audio, seed?, frames: [{ data, mime }]（首帧、尾帧）, refs: [{ data, mime }] }
//
// 做一段要几分钟，中途断网、重启是常事，所以分两步：submitVideo 交单，返回能存盘的 remote（单号）；checkVideo 拿 remote 问好了没有。
// 交单只交一次（花钱的是它）；问状态、下载不花钱，断了照 remote 接着来。
// 接口的样子照各家 2026-12 的文档写，除了测试里的假回答没有真调过。
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dataUrl } from './providers.mjs';

const join = (base, p) => String(base).replace(/\/+$/, '') + p;
const bearer = key => ({ Authorization: 'Bearer ' + key });
const post = (url, headers, body) => ({ url, method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const imageUrl = r => ({ type: 'image_url', image_url: { url: dataUrl(r) } });
const words = e => (typeof e === 'string' ? e : e?.message || (Array.isArray(e) ? e.map(x => x?.msg || x?.message).filter(Boolean).join('；') : ''));

// 每种说法：submit(p, m, job, key) → 请求；remote(json, p) → 存盘用的单号；poll(p, remote, key) → 问状态的请求；
//          read(json, p, remote) → { state: 'queued' | 'running' | 'done' | 'failed', progress?（0～1）, url | b64, cost?, error?, next?（再问一个地址） }
export const VIDEO_PROTOCOLS = {
  // https://openrouter.ai/docs/guides/overview/multimodal/video-generation
  'openrouter-videos': {
    submit: (p, m, job, key) => post(join(p.baseUrl, '/videos'), bearer(key), { model: m.id, prompt: job.prompt, duration: job.duration, resolution: job.resolution, aspect_ratio: job.ratio,
      ...(m.audio ? { generate_audio: job.audio } : {}), ...(job.seed != null ? { seed: job.seed } : {}),
      ...(job.frames.length ? { frame_images: job.frames.map((r, i) => ({ ...imageUrl(r), frame_type: i ? 'last_frame' : 'first_frame' })) } : job.refs.length ? { input_references: job.refs.map(imageUrl) } : {}) }),
    remote: j => j.id && { id: j.id },
    poll: (p, r, key) => ({ url: join(p.baseUrl, '/videos/' + encodeURIComponent(r.id)), headers: bearer(key) }),
    read: (j, p, r) => ({ state: { pending: 'queued', in_progress: 'running', completed: 'done', failed: 'failed', cancelled: 'failed', expired: 'failed' }[j.status] || 'running',
      ...(typeof j.progress === 'number' ? { progress: j.progress / 100 } : {}), error: words(j.error) || j.status,
      url: j.urls?.[0]?.url || (typeof j.urls?.[0] === 'string' ? j.urls[0] : '') || j.unsigned_urls?.[0] || join(p.baseUrl, `/videos/${encodeURIComponent(r.id)}/content?index=0`),
      ...(typeof j.usage?.cost === 'number' ? { cost: { amount: j.usage.cost, currency: 'USD' } } : {}) }),
  },
  // 火山方舟（Seedance）：https://docs.byteplus.com/docs/en/modelark/create-video-generation-task-api 。有首帧时比例跟着图走（adaptive）
  'ark-tasks': {
    submit: (p, m, job, key) => post(join(p.baseUrl, '/contents/generations/tasks'), bearer(key), { model: m.id, content: [{ type: 'text', text: job.prompt },
      ...job.frames.map((r, i) => ({ ...imageUrl(r), role: i ? 'last_frame' : 'first_frame' })), ...job.refs.map(r => ({ ...imageUrl(r), role: 'reference_image' }))],
      ratio: job.frames.length ? 'adaptive' : job.ratio, resolution: job.resolution.toLowerCase(), duration: job.duration, generate_audio: job.audio, watermark: false, ...(job.seed != null ? { seed: job.seed } : {}) }),
    remote: j => j.id && { id: j.id },
    poll: (p, r, key) => ({ url: join(p.baseUrl, '/contents/generations/tasks/' + encodeURIComponent(r.id)), headers: bearer(key) }),
    read: (j, p, r) => ({ state: { queued: 'queued', running: 'running', succeeded: 'done', failed: 'failed', expired: 'failed', cancelled: 'failed' }[j.status] || 'running', error: words(j.error) || j.status, url: j.content?.video_url,
      ...(r.perMillion && j.usage?.completion_tokens ? { cost: { amount: Math.round(j.usage.completion_tokens * r.perMillion / 1e4) / 100, currency: r.currency || 'CNY' } } : {}) }),
  },
  // 谷歌 Gemini Omni：https://ai.google.dev/gemini-api/docs/omni 。首尾帧、参考图靠提示词里的标记认。
  // background: true 才有单号能接着问（https://ai.google.dev/gemini-api/docs/background-execution ），文档没写明视频支不支持；
  // 不支持时那家会直接拒绝（不收费），不自动改成一直等着的做法：那样断了就找不回来
  'gemini-omni': {
    submit(p, m, job, key) {
      const tags = job.frames.length ? job.frames.map((_, i) => (i ? '<LAST_FRAME>' : '<FIRST_FRAME>')).join(' ') : job.refs.map((_, i) => `图${i + 1} 是 <IMAGE_REF_${i}>`).join('，');
      return post(join(p.baseUrl, '/interactions'), { 'x-goog-api-key': key }, { model: m.id, background: true,
        input: [...[...job.frames, ...job.refs].map(r => ({ type: 'image', mime_type: r.mime || 'image/png', data: r.data.toString('base64') })), { type: 'text', text: [tags, job.prompt].filter(Boolean).join('\n') }],
        response_format: { type: 'video', aspect_ratio: job.ratio, resolution: job.resolution.toLowerCase(), duration: `${job.duration}s` },
        generation_config: { video_config: { task: job.frames.length ? 'image_to_video' : job.refs.length ? 'reference_to_video' : 'text_to_video' } } });
    },
    remote: j => j.id && { id: j.id },
    poll: (p, r, key) => ({ url: join(p.baseUrl, '/interactions/' + encodeURIComponent(r.id)), headers: { 'x-goog-api-key': key } }),
    read(j) {
      const v = (j.steps || []).filter(s => s?.type !== 'thought' && s?.type !== 'user_input').flatMap(s => s?.content || []).find(c => c?.type === 'video' && (c.data || c.uri));
      const state = { in_progress: 'running', completed: 'done' }[j.status] || (j.status ? 'failed' : 'running');
      return { state, error: words(j.error) || (j.status === 'completed' ? '' : j.status), ...(v?.data ? { b64: v.data } : { url: v?.uri }) };
    },
  },
  // fal：排队。https://fal.ai/docs/documentation/model-apis/inference/queue 。文生、图生是两个地址（paths）；图生的比例跟着首帧
  'fal-video': {
    submit: (p, m, job, key) => post(join(p.baseUrl, '/' + (job.frames.length ? m.paths.image : m.paths.text)), { Authorization: 'Key ' + key }, { prompt: job.prompt, duration: String(job.duration), resolution: job.resolution.toLowerCase(),
      ...(m.audio ? { generate_audio: job.audio } : {}),
      ...(job.frames.length ? { image_url: dataUrl(job.frames[0]), ...(job.frames[1] ? { end_image_url: dataUrl(job.frames[1]) } : {}) } : { aspect_ratio: job.ratio }) }),
    remote: j => j.request_id && j.status_url && j.response_url && { id: j.request_id, status: j.status_url, result: j.response_url },
    poll: (p, r, key) => ({ url: r.status, headers: { Authorization: 'Key ' + key } }),
    read(j, p, r) {
      if (j.video) return { state: 'done', url: j.video.url };
      if (typeof j.error === 'string' && j.error) return { state: 'failed', error: j.error };
      if (j.status === 'COMPLETED') return { state: 'running', next: r.result };
      return { state: j.status === 'IN_QUEUE' ? 'queued' : 'running' };
    },
  },
};

// ---- 有哪些模型、能选什么 ----
export const videoModels = p => (VIDEO_PROTOCOLS[p.videoProtocol] && Array.isArray(p.videos) ? p.videos : []);
export function findVideo(providers, ref) {
  const s = String(ref || ''), i = s.indexOf(':'), p = i > 0 ? providers.find(x => x.id === s.slice(0, i)) : null;
  const m = p && videoModels(p).find(x => x.id === s.slice(i + 1));
  return m ? { provider: p, model: m } : null;
}
export const durationsOf = m => (Array.isArray(m.durations) ? m.durations : Array.from({ length: m.durations.max - m.durations.min + 1 }, (_, i) => m.durations.min + i));
export const defaultDuration = m => m.defaultDuration || durationsOf(m)[0];
export const videoItem = (p, m) => ({ id: `${p.id}:${m.id}`, name: m.name || m.id, engine: 'api', kind: 'online', media: 'video', provider: p.id, providerName: p.name, note: m.note || '',
  caps: { id: `${p.id}:${m.id}`, name: m.name || m.id, kind: 'online', engine: 'api', maxRefs: m.maxRefs || 0, frames: m.frames || 0, ratios: m.ratios, resolutions: m.resolutions, defaultResolution: m.resolutions[0],
    durations: durationsOf(m), defaultDuration: defaultDuration(m), audio: m.audio || false, count: null, params: [], loras: false } });
// 这一单这家收不收（不发请求）：有问题返回一句话。frames、refs 只看张数
export function videoProblem(p, m, job) {
  const n = m.name || m.id, f = job.frames?.length || 0, r = job.refs?.length || 0, ds = durationsOf(m);
  if (!String(job.prompt || '').trim()) return '没有提示词';
  if (!m.ratios.includes(job.ratio)) return `${n} 没有 ${job.ratio} 这个比例，能选：${m.ratios.join('、')}`;
  if (!m.resolutions.includes(job.resolution)) return `${n} 没有 ${job.resolution} 这一档，能选：${m.resolutions.join('、')}`;
  if (!ds.includes(job.duration)) return `${n} 不能做 ${job.duration} 秒，能选：${Array.isArray(m.durations) ? ds.join('、') : `${ds[0]}～${ds.at(-1)}`} 秒`;
  if (f && r) return '首尾帧和参考图不能一起用，请选一种';
  if (f > (m.frames || 0)) return m.frames ? `${n} 只支持首帧，不支持尾帧` : `${n} 不支持首帧图片`;
  if (r > (m.maxRefs || 0)) return m.maxRefs ? `参考图 ${r} 张，${n} 最多 ${m.maxRefs} 张` : `${n} 不支持参考图`;
  if (job.audio && !m.audio) return `${n} 不生成声音`;
  if (!job.audio && m.audio === 'always') return `${n} 总是带声音，不能关闭`;
  return '';
}

// ---- 报价 ----
const PIXELS = { '360p': 640 * 360, '480p': 854 * 480, '720p': 1280 * 720, '768p': 1366 * 768, '1080p': 1920 * 1080, '2K': 2560 * 1440, '4K': 3840 * 2160 };
const rate = (t, res) => t?.byResolution?.[res] ?? t?.amount;
// 一秒大概多少钱；不知道返回 null
export function perSecond(m, res, audio = true) {
  const pr = m.price;
  if (pr?.unit === 'second') return (!audio && rate(pr.silent, res)) || rate(pr, res) || null;
  if (pr?.unit === 'token') { const r = rate(pr, res), px = PIXELS[res]; return r && px ? px * 24 / 1024 * r / 1e6 : null; }
  return null;
}
export function quoteVideo(p, m, job) {
  const per = perSecond(m, job.resolution, job.audio), base = { kind: 'video', count: 1, duration: job.duration, audio: !!job.audio };
  if (!per) return { ...base, known: false, note: `档案中没有${p.name}这个模型的单价${p.pricePage ? '，价钱看 ' + p.pricePage : ''}` };
  return { ...base, known: true, approx: true, perSecond: Math.round(per * 1e4) / 1e4, total: Math.round(per * job.duration * 1e4) / 1e4, currency: m.price.currency || 'USD',
    note: `按 ${job.duration} 秒估算${job.refs?.length ? '，参考图可能另收费' : ''}；单价是 ${m.price.checked || p.checked || '以前'} 查的，以${p.name}的账单为准` };
}

// ---- 交单、问状态、下载 ----
// err.sent：'no' 肯定没交成（那家拒绝了、根本没连上）；'maybe' 说不准（发出去了没等到回答）：不能自动再交
const NOT_SENT = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
const failure = (msg, x) => Object.assign(new Error(msg), x);
async function readBody(res) { const t = await res.text(); try { return JSON.parse(t); } catch { return { error: t.slice(0, 200) }; } }
export async function submitVideo(p, m, job, { key, fetch = globalThis.fetch, timeoutMs = 120e3 } = {}) {
  const proto = VIDEO_PROTOCOLS[p.videoProtocol], r = proto.submit(p, m, job, key);
  let res, j;
  try { res = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body, signal: AbortSignal.timeout(timeoutMs) }); j = await readBody(res); } catch (e) {
    throw failure(`连不上${p.name}：${e.cause?.message || e.message}`, { sent: NOT_SENT.has(e.cause?.code) ? 'no' : 'maybe' });
  }
  if (!res.ok) throw failure(`${p.name}未接受此请求（${res.status}）：${(words(j.error ?? j.detail ?? j.message) || `HTTP ${res.status}`).slice(0, 300)}`, { sent: res.status < 500 && res.status !== 408 ? 'no' : 'maybe' });
  const remote = proto.remote(j, p);
  if (!remote) throw failure(`${p.name}的回答里没有单号：${JSON.stringify(j).slice(0, 200)}`, { sent: 'maybe' });
  // 单价跟着单子走：按 token 收费的，做完用实际用量算
  return m.price?.unit === 'token' ? { ...remote, perMillion: rate(m.price, job.resolution), currency: m.price.currency } : remote;
}
// 问一次。连不上、那家临时出错抛 { retry: true }；单子查不到了、key 不对抛普通错误
export async function checkVideo(p, remote, { key, fetch = globalThis.fetch } = {}) {
  const proto = VIDEO_PROTOCOLS[p.videoProtocol];
  let r = proto.poll(p, remote, key);
  for (let i = 0; i < 2; i++) {
    let res, j;
    try { res = await fetch(r.url, { headers: r.headers, signal: AbortSignal.timeout(120e3) }); j = await readBody(res); } catch (e) { throw failure(`连不上${p.name}：${e.cause?.message || e.message}`, { retry: true }); }
    if (!res.ok) throw failure(`${p.name}查询失败（${res.status}）：${(words(j.error ?? j.detail ?? j.message) || `HTTP ${res.status}`).slice(0, 300)}`, { retry: res.status === 429 || res.status === 408 || res.status >= 500 });
    const s = proto.read(j, p, remote);
    if (!s.next) return s;
    r = { ...r, url: s.next };
  }
  throw failure(`${p.name}说做完了，但没有给出视频`, {});
}
// 存到 file（边下边写，不整个读进内存）。key 只发给那一家自己的地址，不跟着跳转、也不给存视频的网站
export async function saveVideo(p, got, file, { key, fetch = globalThis.fetch } = {}) {
  if (got.b64) return fs.writeFileSync(file, Buffer.from(got.b64, 'base64'));
  if (!got.url) throw new Error(`${p.name}说做完了，但没有给出视频`);
  // 自己的地址：同一个网址，或它的下级域名（OpenRouter 会给 eu.openrouter.ai）
  const base = new URL(p.baseUrl), own = u => { const x = new URL(u); return x.origin === base.origin || (x.protocol === 'https:' && x.hostname.endsWith('.' + base.hostname)); };
  const headers = p.videoProtocol === 'gemini-omni' ? { 'x-goog-api-key': key } : bearer(key);
  let url = got.url, res;
  for (let i = 0; ; i++) {
    res = await fetch(url, { headers: own(url) ? headers : {}, redirect: 'manual' });
    if (!(res.status >= 300 && res.status < 400) || !res.headers.get('location') || i >= 5) break;
    url = new URL(res.headers.get('location'), url).href;
  }
  if (!res.ok || !res.body) throw new Error(`下载失败（${res.status}）`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
}
