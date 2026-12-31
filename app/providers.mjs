// 在线出图接口：不绑一家。每家一份档案（app/defaults/providers/<id>.json，数据文件夹的 providers/ 里同名的盖过它、多出来的是自己加的），
// 档案写这家用哪种「说法」（protocol）、地址、key 从哪来、有哪些模型；这里按说法把一单出图翻成那家的请求、把回答翻回图。
// 加一家说法一样的（很多家照 OpenAI 的写）只要加一份档案，不用改代码；说法不一样的在 PROTOCOLS 里加一个。
//
// 档案：{ name, protocol, baseUrl, keyEnv, site?, keyPage?, pricePage?, note?, checked?, models: [模型] }
// 模型：{ id（发给接口的名字）, name?, maxRefs?（最多几张参考图，0 = 不收）, price?: { unit: "image", amount, currency, checked }（一张多少钱；没有 = 不知道，报价时照实说）,
//         price 也可以按分辨率写：{ unit: "image", byResolution: { "1K": 0.03, "2K": 0.05 }, approx?: true（按量计费、按平常用量折算的）, … }
//         perRef?（price 里：每张参考图另收多少，按请求次数算）,
//         ratios?, resolutions?（能选的比例、分辨率档；第一档是默认）, single?: true（一次只出一张，要几张就问几次）,
//         megapixels?: { "1K": 1, "2K": 4 }（各档分辨率大概多少百万像素，按比例算宽高用）, sizes?: { "1:1": "1024x1024" }（只收固定尺寸的）,
//         edits?: true（带参考图走另一个地址 /images/edits，OpenAI 自己的）, tokens?: { text, image, output }（每百万 token 多少美元：出完按回答里的用量算实际花了多少）,
//         input?: { prompt, refs, ratio, count, size, sizeObject: true（宽高写成 { width, height }）, … }（fal、Replicate：每个模型的参数名不一样，写这里）, extra?: {…}（原样并进请求） }
// 一单：{ model, prompt, refs: [{ data: Buffer, mime }], ratio: "16:9", resolution: "2K", count, seed? }
// 出完：{ images: [{ data: Buffer, mime }], cost?: { amount, currency }, raw: 那家的回答（去掉图） }
//
// 这个文件只管「怎么跟各家说话」：出图命令（tools/draw.mjs 的 drawApi）、后台（draw-jobs.mjs 列模型、draw-choices.mjs 勾选和 key）都用它。fetch 从外面传进来，测试里用假的。
// 接口的样子照各家 2026-12 的文档写，除了测试里的假回答没有真调过；每种说法旁边写了照的是哪份文档。
import fs from 'node:fs';
import path from 'node:path';
import { layeredFiles, DEFAULTS } from './datadir.mjs';
import { errorHint } from './remote-jobs.mjs';

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));

// [{ id, name, protocol, baseUrl, keyEnv, models, _from }]；读不出来、说法不认识的跳过
export function listProviders(data) {
  const out = [];
  for (const { name: n, file, from } of layeredFiles(data || DEFAULTS, 'providers')) {
    try {
      const p = readJson(file);
      if (!PROTOCOLS[p.protocol] && !(p.modelProtocol && !p.protocol)) continue; // 只做 3D 模型的（Tripo、Meshy）不写 protocol
      out.push({ id: path.basename(n, '.json'), ...p, models: Array.isArray(p.models) ? p.models : [], _from: from });
    } catch { /* 跳过 */ }
  }
  return out;
}
// 模型写「<接口 id>:<模型 id>」，如 openrouter:google/gemini-nano-banana-2.1。档案里没列的模型也能用（新模型不用等档案更新），只是没有价钱和上限
export function findModel(providers, ref) {
  const s = String(ref || ''), i = s.indexOf(':');
  const p = i > 0 ? providers.find(x => x.id === s.slice(0, i)) : null;
  if (!p?.protocol) return null; // 没有这一家，或它不出图片
  const id = s.slice(i + 1);
  return id ? { provider: p, model: p.models.find(m => m.id === id) || { id, single: true } } : null;
}
// key：环境变量优先，再是本机设置的 providerKeys（只在这台电脑上，不进 git）。没有返回 ''
// 要登录的（档案写了 mcp，app/mcp.mjs）：这里只用来看登没登录，真要用时拿 loginToken（会刷新）
export const keyMissing = p => (p.mcp ? `还没有登录${p.name}：在 ArtLoom「模型」页点击「登录」` : `还没填${p.name}的 key：在 ArtLoom「模型」页填，或设环境变量 ${p.keyEnv}`);
export const providerKey = (p, { env = process.env, settings = {} } = {}) => p.mcp ? settings.providerLogins?.[p.id]?.access || '' : String(env[p.keyEnv] || settings.providerKeys?.[p.id] || '').trim();

// 一个模型的能力，和 app/model-caps.mjs 的 profileCaps 同一个形状（出图条照它画）。一批最多 4 张：每张都花钱
export const API_COUNT = [1, 4];
export function apiCaps(p, m) {
  const resolutions = m.resolutions || (m.megapixels ? Object.keys(m.megapixels) : null);
  return { id: `${p.id}:${m.id}`, name: m.name || m.id, kind: 'online', engine: 'api', drawable: true, maxRefs: m.maxRefs ?? null,
    ratios: m.ratios || (m.sizes ? Object.keys(m.sizes) : null), resolutions, ...(resolutions ? { defaultResolution: resolutions[0] } : {}), count: [...API_COUNT],
    promptLimit: null, params: ['ratio', 'resolution'], loras: false, promptStyle: 'multi-ref' };
}
// /api/draw/models 的一项。name 不带哪一家，哪一家在 providerName（同一个模型几家都有）
export const apiModelItem = (p, m) => ({ id: `${p.id}:${m.id}`, name: m.name || m.id, engine: 'api', kind: 'online', provider: p.id, providerName: p.name, profile: null,
  maxRefs: m.maxRefs ?? null, caps: apiCaps(p, m) });

// ---- 小工具 ----
export const dataUrl = r => `data:${r.mime || 'image/png'};base64,${r.data.toString('base64')}`;
// 比例 + 分辨率档 → 宽高（16 的倍数）。模型写了固定尺寸的按最接近的比例挑一个
export function sizeFor(model, ratio, resolution) {
  const [a, b] = String(ratio || '1:1').split(':').map(Number);
  const want = a > 0 && b > 0 ? a / b : 1;
  if (model.sizes) {
    const best = Object.entries(model.sizes).map(([r, s]) => { const [x, y] = r.split(':').map(Number); return { s, d: Math.abs(Math.log(x / y / want)) }; }).sort((p, q) => p.d - q.d)[0];
    if (best) return best.s;
  }
  const mp = model.megapixels?.[resolution] ?? Object.values(model.megapixels || {})[0] ?? 1;
  const px = mp * 1024 * 1024, w = Math.sqrt(px * want), r16 = x => Math.max(256, Math.round(x / 16) * 16);
  return `${r16(w)}x${r16(px / w)}`;
}
export const mimeOf = buf => (buf[0] === 0x89 ? 'image/png' : buf[0] === 0xff ? 'image/jpeg' : buf.slice(0, 4).toString('latin1') === 'RIFF' ? 'image/webp' : buf.slice(0, 3).toString('latin1') === 'GIF' ? 'image/gif' : 'image/png');
export const extOf = mime => ({ 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }[mime] || '.png');
const fromB64 = (b64, mime) => { const data = Buffer.from(b64, 'base64'); return { data, mime: mime || mimeOf(data) }; };
const join = (base, p) => String(base).replace(/\/+$/, '') + p;
const bearer = key => ({ Authorization: 'Bearer ' + key });
const jsonReq = (url, headers, body) => ({ url, method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
// 回答里的图太长，留一份不带图的给出图记录、报错用
function strip(v, depth = 0) {
  if (typeof v === 'string') return v.length > 300 ? `（${v.length} 个字符，略）` : v;
  if (!v || typeof v !== 'object' || depth > 6) return v;
  return Array.isArray(v) ? v.map(x => strip(x, depth + 1)) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'b64_json' && typeof x === 'string' ? '（图，略）' : strip(x, depth + 1)]));
}
// 各家报错的样子不一样：尽量挑出那句人话
function errorText(json, status) {
  const e = json?.error ?? json?.detail ?? json?.message ?? json?.title;
  const msg = typeof e === 'string' ? e : e?.message || (Array.isArray(e) ? e.map(x => x?.msg || x?.message).filter(Boolean).join('；') : '');
  return (msg || `HTTP ${status}`).slice(0, 300);
}

// ---- 各种说法 ----
// 每种：request(p, m, job, key) → 请求；done(json) → 出完了没（不写 = 一问就有）；poll(p, m, json, key) → 再问一次的请求；
//       images(json) → [{ b64, mime } | { url, auth? }]；cost(json) → { amount, currency } | null
export const PROTOCOLS = {
  // OpenAI 的 Images：POST <baseUrl>/images/generations，JSON。https://developers.openai.com/api/reference/resources/images/methods/generate
  // 火山方舟（Seedream）是同一个地址、同一个样子，参考图放 image（网址或 data URL）：https://docs.byteplus.com/docs/en/modelark/image-generation-api
  // OpenAI 自己带参考图走另一个地址 POST <baseUrl>/images/edits，JSON 里 images: [{ image_url: data URL }]（模型写 edits: true 的）：
  // https://developers.openai.com/api/reference/resources/images/methods/edit
  'openai-images': {
    request(p, m, job, key) {
      const body = { model: m.id, prompt: job.prompt, size: sizeFor(m, job.ratio, job.resolution), ...m.extra };
      if ((job.count || 1) > 1) body.n = job.count;
      if (job.seed != null && m.seed) body.seed = job.seed;
      if (job.refs?.length && m.edits) return jsonReq(join(p.baseUrl, '/images/edits'), bearer(key), { ...body, images: job.refs.map(r => ({ image_url: dataUrl(r) })) });
      if (job.refs?.length) body.image = job.refs.length === 1 ? dataUrl(job.refs[0]) : job.refs.map(dataUrl);
      return jsonReq(join(p.baseUrl, '/images/generations'), bearer(key), body);
    },
    images: j => (j.data || []).filter(d => d.b64_json || d.url).map(d => (d.b64_json ? { b64: d.b64_json } : { url: d.url })),
    // 回答里只有用量没有价钱：档案写了每百万 token 的价就算出来
    cost(j, m) {
      const t = m.tokens, u = j.usage, d = u?.input_tokens_details;
      if (!t || typeof u?.output_tokens !== 'number') return null;
      const image = d?.image_tokens || 0, text = d?.text_tokens ?? Math.max(0, (u.input_tokens || 0) - image);
      return { amount: Math.round((text * t.text + image * t.image + u.output_tokens * t.output) / 100) / 1e4, currency: 'USD' };
    },
  },
  // OpenRouter 的图像接口：POST <baseUrl>/images。https://openrouter.ai/docs/guides/overview/multimodal/image-generation
  'openrouter-images': {
    request(p, m, job, key) {
      const body = { model: m.id, prompt: job.prompt, ...m.extra };
      if (job.ratio) body.aspect_ratio = job.ratio;
      if (job.resolution) body.resolution = job.resolution;
      if ((job.count || 1) > 1) body.n = job.count;
      if (job.refs?.length) body.input_references = job.refs.map(r => ({ type: 'image_url', image_url: { url: dataUrl(r) } }));
      return jsonReq(join(p.baseUrl, '/images'), bearer(key), body);
    },
    images: j => (j.data || []).filter(d => d.b64_json).map(d => ({ b64: d.b64_json, mime: d.media_type })),
    cost: j => (typeof j.usage?.cost === 'number' ? { amount: j.usage.cost, currency: 'USD' } : null),
  },
  // 谷歌 Gemini（Nano Banana）：POST <baseUrl>/interactions。https://ai.google.dev/gemini-api/docs/image-generation
  // 一次出一张；要几张就问几次（runProvider 管）
  'gemini-interactions': {
    single: true,
    request(p, m, job, key) {
      const fmt = { type: 'image' };
      if (job.ratio) fmt.aspect_ratio = job.ratio;
      if (job.resolution) fmt.image_size = job.resolution;
      const input = [{ type: 'text', text: job.prompt }, ...(job.refs || []).map(r => ({ type: 'image', mime_type: r.mime || 'image/png', data: r.data.toString('base64') }))];
      return jsonReq(join(p.baseUrl, '/interactions'), { 'x-goog-api-key': key }, { model: m.id, input, response_format: fmt, ...m.extra });
    },
    // 图在 steps[].content[] 里 type 是 image 的块（文档只给了 SDK 的写法，这里把回答翻一遍找，位置变了也找得到）；想的过程里的草图不算
    images(j) {
      const out = [];
      const walk = (v, depth) => {
        if (!v || typeof v !== 'object' || depth > 8) return;
        if (Array.isArray(v)) return v.forEach(x => walk(x, depth + 1));
        if (v.type === 'thought') return;
        if (v.type === 'image' && typeof v.data === 'string') return void out.push({ b64: v.data, mime: v.mime_type });
        for (const x of Object.values(v)) walk(x, depth + 1);
      };
      walk(j.steps ?? j.outputs ?? j, 0);
      return out;
    },
    cost: () => null,
  },
  // fal：排队，交单 → 问状态 → 取结果。https://fal.ai/docs/documentation/model-apis/inference/queue
  // 每个模型的参数名不一样，写在档案的 input 里（{ prompt: "prompt", refs: "image_urls", ratio: "aspect_ratio", count: "num_images" }）
  'fal-queue': {
    request(p, m, job, key) {
      return jsonReq(join(p.baseUrl, '/' + m.id), { Authorization: 'Key ' + key }, mappedInput(m, job));
    },
    done: j => !!(j.images || j.image), // 状态说好了还要再取一次结果，拿到图才算完
    // 没出成的状态也是 COMPLETED，多一句 error
    failed: j => (typeof j.error === 'string' && j.error ? j.error : /FAIL|ERROR|CANCEL/i.test(j.status || '') ? j.status : ''),
    // 交单的回答里带着问状态、取结果的地址（status_url、response_url）；状态好了再取一次结果
    poll(p, m, j, key, first) {
      const headers = { Authorization: 'Key ' + key };
      if (j.status === 'COMPLETED' && (j.response_url || first?.response_url)) return { url: j.response_url || first.response_url, method: 'GET', headers, final: true };
      return { url: first?.status_url || j.status_url, method: 'GET', headers };
    },
    images: j => (j.images || (j.image ? [j.image] : [])).filter(x => x?.url).map(x => ({ url: x.url, mime: x.content_type })),
    cost: () => null,
  },
  // Replicate：POST <baseUrl>/models/<owner>/<name>/predictions，带 Prefer: wait 最多等 60 秒，没好就拿 urls.get 接着问。https://replicate.com/docs/reference/http
  // 参数名也是每个模型不一样（档案的 input）。结果是网址，下载要带同一个 key
  replicate: {
    request(p, m, job, key) {
      return jsonReq(join(p.baseUrl, `/models/${m.id}/predictions`), { ...bearer(key), Prefer: 'wait=60' }, { input: mappedInput(m, job) });
    },
    done: j => j.status === 'succeeded',
    failed: j => (/^(failed|canceled|aborted)$/.test(j.status) ? (j.error || j.status) : ''),
    poll: (p, m, j, key) => ({ url: j.urls?.get, method: 'GET', headers: bearer(key) }),
    images: j => [j.output].flat().filter(u => typeof u === 'string' && /^https?:/.test(u)).map(url => ({ url, auth: true })),
    cost: () => null,
  },
};
// fal、Replicate：按档案里的参数名摆。没写的参数不发（那个模型不收）
function mappedInput(m, job) {
  const k = m.input || { prompt: 'prompt' }, out = { ...m.extra };
  if (k.prompt) out[k.prompt] = job.prompt;
  if (k.ratio && job.ratio) out[k.ratio] = job.ratio;
  if (k.size) {
    const size = sizeFor(m, job.ratio, job.resolution), [width, height] = size.split('x').map(Number);
    out[k.size] = k.sizeObject ? { width, height } : size;
  }
  if (k.resolution && job.resolution) out[k.resolution] = job.resolution;
  if (k.count && (job.count || 1) > 1) out[k.count] = job.count;
  if (k.seed && job.seed != null) out[k.seed] = job.seed;
  if (job.refs?.length) {
    if (k.refs) out[k.refs] = job.refs.map(dataUrl);
    else if (k.ref) out[k.ref] = dataUrl(job.refs[0]);
  }
  return out;
}

// ---- 报价 ----
// 出之前能说的：{ count, perImage?, total?, currency?, known, note }。只按档案里写的单价算，不知道就 known: false，照实说去哪看价
export function quoteJob(p, m, job) {
  const count = job.count || 1, pr = m.price;
  const per = pr?.unit !== 'image' ? null : pr.byResolution ? pr.byResolution[job.resolution] ?? Object.values(pr.byResolution)[0] : pr.amount;
  if (typeof per === 'number') {
    const refs = (job.refs?.length || 0) * (pr.perRef || 0); // 参考图另收钱的：每问一次收一次
    const asks = PROTOCOLS[p.protocol]?.single || m.single ? count : 1;
    return { count, perImage: per, total: Math.round((per * count + refs * asks) * 1e4) / 1e4, ...(refs ? { refsTotal: Math.round(refs * asks * 1e4) / 1e4 } : {}), currency: pr.currency || 'USD', known: true, ...(pr.approx ? { approx: true } : {}),
      note: `${pr.approx ? '按用量计费，这是折算的，参考图和提示词另算一点；' : ''}${refs ? '已包含参考图费用；' : ''}单价是 ${pr.checked || p.checked || '以前'} 查的，以${p.name}的账单为准` };
  }
  return { count, known: false, note: `${p.name}这个模型没有按张的定价（或档案中未填写）${p.pricePage ? '，价钱看 ' + p.pricePage : ''}` };
}
// 报价写成一句：约 $0.05 / ¥0.2 / 按用量计费。页面上的写法在 app/public/recipe-draw.js 的 priceText，两边一样
export function quoteText(q) {
  if (!q?.known) return '按用量计费，价钱不确定';
  const sign = { USD: '$', CNY: '¥' }[q.currency], n = Number(q.total.toFixed(q.total < 0.1 ? 3 : 2));
  return `约 ${sign ? sign + n : `${n} ${q.currency}`}`;
}
// OpenRouter 能现查单价：GET <baseUrl>/images/models/<id>/endpoints → endpoints[].pricing[]（{ billable, unit, cost_usd, variant? }）。取最便宜那家的按张价。
// variant 是分辨率档（2k、4k）；input_image / input_reference 是每张参考图另收的
export async function livePrice(p, m, key, { fetch = globalThis.fetch } = {}) {
  if (p.protocol !== 'openrouter-images') return null;
  const res = await fetch(join(p.baseUrl, `/images/models/${m.id}/endpoints`), { headers: key ? bearer(key) : {} });
  if (!res.ok) return null;
  const j = await res.json().catch(() => null);
  const found = (j?.endpoints || []).map(e => {
    const lines = (e.pricing || []).filter(x => x.unit === 'image' && typeof x.cost_usd === 'number');
    const out = lines.filter(x => x.billable === 'output_image'), plain = out.find(x => !x.variant);
    const tiers = Object.fromEntries(out.filter(x => /^[\d.]+k?$/i.test(x.variant || '')).map(x => [x.variant.toUpperCase(), x.cost_usd]));
    const ref = Math.max(0, ...lines.filter(x => /^input_(image|reference)$/.test(x.billable) && !x.variant).map(x => x.cost_usd));
    // 模型有的分辨率档没全标价、又没有不分档的价：不猜
    const byResolution = Object.keys(tiers).length && (m.resolutions || []).length && m.resolutions.every(r => (tiers[r] ?? plain?.cost_usd) != null)
      ? Object.fromEntries(m.resolutions.map(r => [r, tiers[r] ?? plain.cost_usd])) : null;
    if (!plain && !byResolution) return null;
    return { sort: plain ? plain.cost_usd : Math.min(...Object.values(byResolution)), price: { ...(byResolution ? { byResolution } : { amount: plain.cost_usd }), ...(ref ? { perRef: ref } : {}) } };
  }).filter(Boolean).sort((a, b) => a.sort - b.sort)[0];
  return found ? { unit: 'image', ...found.price, currency: 'USD', checked: new Date().toISOString().slice(0, 10) } : null;
}

// ---- 出图 ----
// 检查这一单这家收不收（不发请求）：有问题返回一句话，没问题返回 ''
export function jobProblem(p, m, job) {
  if (!String(job.prompt || '').trim()) return '没有提示词';
  const n = job.refs?.length || 0;
  if (n && m.maxRefs === 0) return `${m.name || m.id} 在${p.name}这条接口上不收参考图`;
  if (n && m.maxRefs && n > m.maxRefs) return `参考图 ${n} 张，${m.name || m.id} 最多 ${m.maxRefs} 张`;
  if (n && (p.protocol === 'fal-queue' || p.protocol === 'replicate') && !(m.input?.refs || m.input?.ref)) return `档案中未填写 ${m.name || m.id} 的参考图参数名（input.refs），不知道怎么传参考图`;
  return '';
}
// 出一单。{ key, fetch, pollMs, timeoutMs, onStep } → { images, cost, raw }。出错抛一句人话（带上那家的原话）
export async function runProvider(p, m, job, { key, fetch = globalThis.fetch, pollMs = 2000, timeoutMs = 10 * 60e3, onStep } = {}) {
  const proto = PROTOCOLS[p.protocol];
  if (!proto) throw new Error('不认识的接口说法：' + p.protocol);
  if (!key) throw new Error(`未填写${p.name}的密钥（API Key）：设环境变量 ${p.keyEnv}，或写进本机设置的 providerKeys.${p.id}`);
  const bad = jobProblem(p, m, job);
  if (bad) throw new Error(bad);
  // 问状态、取结果、下载图都不另外花钱，断了、那家临时出错就接着试，一共约两分钟：单子已经交了，不能因为一次断网白花钱。交单的 POST 不重试，免得花两份
  const again = async (url, init) => {
    for (let n = 0; ; n++) {
      try {
        const res = await fetch(url, init);
        if (n >= 10 || !(res.status === 429 || res.status >= 500)) return res;
      } catch (e) { if (n >= 10) throw e; }
      await new Promise(r => setTimeout(r, Math.min(pollMs * (n + 1), 15e3)));
    }
  };
  const call = async r => {
    let res;
    try { res = await (r.method === 'GET' ? again : fetch)(r.url, { method: r.method, headers: r.headers, body: r.body }); } catch (e) { throw new Error(`连不上${p.name}：${e.cause?.message || e.message}。要走代理才能上的话，设环境变量 HTTPS_PROXY 和 NODE_USE_ENV_PROXY=1，再重启 ArtLoom`); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    if (!res.ok) throw new Error(`${p.name}未接受此请求（${res.status}）：${json ? errorText(json, res.status) : text.slice(0, 200)}${errorHint(res.status, text)}`);
    if (!json) throw new Error(`${p.name}的回答看不懂：${text.slice(0, 200)}`);
    return json;
  };
  const one = async j1 => {
    const first = await call(proto.request(p, m, j1, key));
    let json = first;
    const t0 = Date.now();
    while (proto.done && !proto.done(json)) {
      const why = proto.failed?.(json);
      if (why) throw new Error(`${p.name}出图失败：${String(why).slice(0, 300)}`);
      if (Date.now() - t0 > timeoutMs) throw new Error(`等了 ${Math.round(timeoutMs / 60e3)} 分钟${p.name}仍未完成`);
      const next = proto.poll(p, m, json, key, first);
      if (!next?.url) throw new Error(`${p.name}的回答里没有接着问的地址`);
      if (!next.final) { onStep?.(`${p.name}出图中，已经 ${Math.round((Date.now() - t0) / 1000)} 秒`); await new Promise(r => setTimeout(r, pollMs)); }
      json = await call(next);
      if (next.final) break;
    }
    const why = proto.failed?.(json);
    if (why) throw new Error(`${p.name}出图失败：${String(why).slice(0, 300)}`);
    const got = proto.images(json);
    if (!got.length) throw new Error(`${p.name}返回已完成，但结果中没有图片：${JSON.stringify(strip(json)).slice(0, 300)}`);
    const images = [];
    for (const g of got) {
      if (g.b64) { images.push(fromB64(g.b64, g.mime)); continue; }
      let res;
      try { res = await again(g.url, g.auth ? { headers: bearer(key) } : {}); } catch (e) { throw new Error(`图片已生成但下载失败：${e.message}`); }
      if (!res.ok) throw new Error(`图片已生成但下载失败（${res.status}）：${g.url}`);
      const data = Buffer.from(await res.arrayBuffer());
      images.push({ data, mime: g.mime || mimeOf(data) });
    }
    return { images, cost: proto.cost(json, m), raw: strip(json) };
  };
  // 一次只出一张的（谷歌，或档案写了 single）：要几张问几次，花的钱加起来。中途有一张没成：已经出好的（花过钱了）照样给，原因放 stopped
  if (!(proto.single || m.single) || (job.count || 1) <= 1) return one(job);
  const all = { images: [], cost: null, raw: [] };
  for (let i = 0; i < job.count; i++) {
    onStep?.(`${p.name}出第 ${i + 1}/${job.count} 张`);
    let r;
    try { r = await one({ ...job, count: 1, ...(job.seed != null ? { seed: job.seed + i } : {}) }); } catch (e) { if (!all.images.length) throw e; all.stopped = e.message; break; }
    all.images.push(...r.images); all.raw.push(r.raw);
    if (r.cost) all.cost = { amount: (all.cost?.amount || 0) + r.cost.amount, currency: r.cost.currency };
  }
  return all;
}
