// 在线 3D 模型接口（图片或文字 → 带贴图的 3D 模型）：和 app/providers.mjs（图片）、video-providers.mjs（视频）同一批档案、同一个 key，另写一栏 models3d。
// 不绑一家：每家的「说法」（modelProtocol）在 MODEL3D_PROTOCOLS 里，说法一样的只加档案。出图命令（tools/draw.mjs 的 --kind 3d）和后台都用这里。
//
// 档案：{ modelProtocol, models3d: [模型] }
// 模型：{ id, name?, family?: "hd" | "smart_mesh"（Tripo 网站上的 HD Model、Smart Mesh；同一家两种都有时创作页能切换）, text: true（能只给文字）, promptLimit?, maxRefs（图片最多几张，1 = 只收正面）,
//         views: "named"（每张图注明是哪一面，可以跳过）| "ordered"（按正面、左、背、右的顺序，中间不能跳）| "any"（同一物体的几张图，不分面）,
//         textures: { none | standard | detailed | extreme: {这一档要并进请求的参数} }（第一个写了 standard 的是默认）, faces?: { min, max }（能不能指定面数）,
//         price?: { unit: "model", byTexture, text?（只给文字时）, multi?（多张图时）, currency, checked, perCredit?（写了 = 上面的数是积分，一个积分约多少钱）, approx?, estimate?（true = 官方只给参考值，currency 写「积分」、不折算成钱） },
//         paths?: { text, image, multi? }、input?: { image, images, viewList, faces, promptWithImages }（fal：每个模型的地址、参数名不一样）, extra?: {…}, note? }
// 一单：{ prompt, refs: [{ data, mime }], views: ['front', …]（和 refs 一一对应）, texture, faces?, seed? }
//
// 做一个要几分钟，分两步：submitModel 交单，返回能存盘的 remote（单号）；checkModel 问好了没有。只交一次（app/remote-jobs.mjs）。
// 接口的样子照各家 2026-12 的文档写，除了测试里的假回答没有真调过。
import { dataUrl } from './providers.mjs';
import { checkTask, findTask, submitTask } from './tripo-studio.mjs';
import { bearer, checkRemote, errorHint, failure, join, post, readBody, reason, saveRemote, submitRemote, words } from './remote-jobs.mjs';

export const VIEWS = { front: '正面', left: '左侧', back: '背面', right: '右侧' };
// Tripo 官方的叫法：H 系列（H3.5、H3.1）是 HD Model，P 系列（P1、P2）是 Smart Mesh。界面照用英文名，和网站对得上
export const FAMILIES = { hd: 'HD Model', smart_mesh: 'Smart Mesh' };
export const familyOf = m => FAMILIES[m.family] || '';
const ORDER = Object.keys(VIEWS);
export const TEXTURES = { none: '无贴图', standard: '标准贴图', detailed: '高清贴图', extreme: '8K 贴图' };
const sorted = job => job.refs.map((r, i) => ({ r, v: job.views[i] })).sort((a, b) => ORDER.indexOf(a.v) - ORDER.indexOf(b.v));
const tex = (m, job) => m.textures[job.texture];

export const MODEL3D_PROTOCOLS = {
  // https://developers.tripo3d.ai/en/docs/generation-image-to-model 。图片先免费上传换成 file_token，再交单
  'tripo-v3': {
    async prepare(p, m, job, key, fetch) {
      const refs = [];
      for (const r of job.refs) {
        const form = new FormData(), mime = r.mime || 'image/png';
        form.append('file', new Blob([r.data], { type: mime }), 'image.' + mime.split('/')[1].replace('jpeg', 'jpg'));
        const res = await fetch(join(p.baseUrl, '/files'), { method: 'POST', headers: bearer(key), body: form, signal: AbortSignal.timeout(120e3) }), j = await readBody(res);
        if (!res.ok || !j.data?.file_token) throw new Error(`${p.name}未接受图片（${res.status}）：${reason(j, res)}${errorHint(res.status, reason(j, res))}`);
        refs.push(j.data.file_token);
      }
      return { ...job, refs };
    },
    submit(p, m, job, key) {
      const views = sorted(job), body = { model: m.id, ...m.extra, ...tex(m, job), ...(job.faces ? { face_limit: job.faces } : {}), ...(job.seed != null ? { model_seed: job.seed } : {}) };
      if (!views.length) return post(join(p.baseUrl, '/generation/text-to-model'), bearer(key), { prompt: job.prompt, ...body });
      if (views.length === 1) return post(join(p.baseUrl, '/generation/image-to-model'), bearer(key), { input: views[0].r, ...body });
      return post(join(p.baseUrl, '/generation/multiview-to-model'), bearer(key), { inputs: views.map(x => ({ [x.v]: x.r })), ...body });
    },
    refused: j => (j.code ? j.message || `错误码 ${j.code}` : ''),
    remote: j => j.data?.task_id && { id: j.data.task_id },
    poll: (p, r, key) => ({ url: join(p.baseUrl, '/tasks/' + encodeURIComponent(r.id)), headers: bearer(key) }),
    read({ data: d = {} }) {
      const cost = d.cost_amount != null && Number(d.cost_amount) >= 0 ? { amount: Number(d.cost_amount), currency: d.currency || 'USD' } : null;
      return { state: { queued: 'queued', running: 'running', success: 'done' }[d.status] || (d.status ? 'failed' : 'running'), ...(typeof d.progress === 'number' ? { progress: d.progress / 100 } : {}),
        error: d.error_message || d.status, url: d.output?.model_url, preview: d.output?.rendered_image_url, ...(cost ? { cost } : {}) };
    },
  },
  // Tripo 会员（官方 Studio MCP，登录后扣会员积分）：一单要好几步，自己管交单和问状态（tripo-studio.mjs）
  'tripo-mcp': { send: submitTask, ask: checkTask, find: findTask },
  // https://docs.meshy.ai/en/api/image-to-3d 。扣 Meshy 账户的积分
  'meshy-v2': {
    submit(p, m, job, key) {
      const imgs = sorted(job).map(x => dataUrl(x.r)), body = { ai_model: m.id, target_formats: ['glb'], ...m.extra, ...tex(m, job), ...(job.faces ? { should_remesh: true, target_polycount: job.faces } : {}) };
      if (!imgs.length) return post(join(p.baseUrl, '/text-to-3d'), bearer(key), { prompt: job.prompt, ...body });
      return imgs.length === 1 ? post(join(p.baseUrl, '/image-to-3d'), bearer(key), { image_url: imgs[0], ...body }) : post(join(p.baseUrl, '/multi-image-to-3d'), bearer(key), { image_urls: imgs, ...body });
    },
    remote: j => { const id = j.id || (typeof j.result === 'string' ? j.result : j.result?.id); return id && { id }; },
    poll: (p, r, key) => ({ url: join(p.baseUrl, '/tasks/' + encodeURIComponent(r.id)), headers: bearer(key) }),
    read: (j, p, r) => ({ state: { PENDING: 'queued', IN_PROGRESS: 'running', SUCCEEDED: 'done' }[j.status] || (j.status ? 'failed' : 'running'), ...(typeof j.progress === 'number' ? { progress: j.progress / 100 } : {}),
      error: words(j.task_error) || j.status, url: j.output?.model_urls?.glb, preview: j.output?.thumbnail_url,
      ...(r.perCredit && j.consumed_credits != null ? { cost: { amount: Math.round(j.consumed_credits * r.perCredit * 100) / 100, currency: r.currency || 'USD', credits: j.consumed_credits } } : {}) }),
  },
  // fal：排队。https://fal.ai/docs/documentation/model-apis/inference/queue 。每个模型的地址（paths）、参数名（input）写在档案里
  'fal-3d': {
    submit(p, m, job, key) {
      const views = sorted(job), k = m.input || {}, body = { ...m.extra, ...tex(m, job), ...(job.faces && k.faces ? { [k.faces]: job.faces } : {}), ...(job.seed != null && k.seed ? { [k.seed]: job.seed } : {}) };
      if (!views.length || (k.promptWithImages && job.prompt)) body.prompt = job.prompt;
      if (k.viewList || (k.image && views.length === 1)) {
        if (views.length) body[k.image] = dataUrl(views[0].r);
        if (views.length > 1) body[k.viewList] = views.slice(1).map(x => ({ view: x.v, image_url: dataUrl(x.r) }));
      } else if (views.length) body[k.images] = views.map(x => dataUrl(x.r));
      return post(join(p.baseUrl, '/' + (!views.length ? m.paths.text : views.length > 1 && m.paths.multi ? m.paths.multi : m.paths.image)), { Authorization: 'Key ' + key }, body);
    },
    remote: j => j.request_id && j.status_url && j.response_url && { id: j.request_id, status: j.status_url, result: j.response_url },
    poll: (p, r, key) => ({ url: r.status, headers: { Authorization: 'Key ' + key } }),
    read(j, p, r) {
      const url = j.model_glb?.url || j.model_mesh?.url || j.model_urls?.glb?.url;
      if (url) return { state: 'done', url, preview: (j.rendered_image || j.thumbnail)?.url };
      if (typeof j.error === 'string' && j.error) return { state: 'failed', error: j.error };
      if (j.status === 'COMPLETED') return { state: 'running', next: r.result };
      return { state: j.status === 'IN_QUEUE' ? 'queued' : 'running' };
    },
  },
};

// ---- 有哪些模型、能选什么 ----
export const models3d = p => (MODEL3D_PROTOCOLS[p.modelProtocol] && Array.isArray(p.models3d) ? p.models3d : []);
export function find3d(providers, ref) {
  const s = String(ref || ''), i = s.indexOf(':'), p = i > 0 ? providers.find(x => x.id === s.slice(0, i)) : null;
  const m = p && models3d(p).find(x => x.id === s.slice(i + 1));
  return m ? { provider: p, model: m } : null;
}
export const texturesOf = m => Object.keys(TEXTURES).filter(k => m.textures[k]);
export const defaultTexture = m => (m.textures.standard ? 'standard' : texturesOf(m)[0]);
// 生成的模型公不公开：档案写了 privacy（要有官方依据）就照它，没写就请用户看那家的说明
export const privacyOf = p => p.privacy?.text ? { text: p.privacy.text, why: `依据 ${p.name}官方说明（${p.privacy.checked} 查）：${p.privacy.source}`, known: true } : { text: '是否公开以该服务的说明为准', why: `ArtLoom 未核对${p.name}是否公开生成的模型，请查看其网站的说明`, known: false };
export const item3d = (p, m) => ({ id: `${p.id}:${m.id}`, name: m.name || m.id, engine: 'api', kind: 'online', media: '3d', provider: p.id, providerName: p.name, note: m.note || '',
  caps: { id: `${p.id}:${m.id}`, name: m.name || m.id, kind: 'online', engine: 'api', maxRefs: m.maxRefs || 0, views: m.views || 'any', family: familyOf(m) ? m.family : '', privacy: privacyOf(p), text: !!m.text, promptWithImages: !!m.input?.promptWithImages, textures: texturesOf(m).map(id => ({ id, name: TEXTURES[id] })), defaultTexture: defaultTexture(m),
    faces: m.faces || null, ratios: null, resolutions: null, count: null, params: [], loras: false } });
// 图没写是哪一面的：按正面、左、背、右的顺序。写错了返回 null
export function viewsFor(n, given) {
  const list = given?.length ? given : ORDER.slice(0, n);
  return list.length === n && list.every(v => VIEWS[v]) && new Set(list).size === n ? list : null;
}
// 这一单这家收不收（不发请求）：有问题返回一句话。refs 只看张数
export function problem3d(p, m, job) {
  const n = m.name || m.id, r = job.refs?.length || 0, v = job.views || [];
  if (!r && !String(job.prompt || '').trim()) return '请提供图片或文字描述';
  if (!r && !m.text) return `${n} 需要图片，不能只用文字生成`;
  if (!r && m.promptLimit && [...job.prompt].length > m.promptLimit) return `文字描述太长，${n} 最多 ${m.promptLimit} 字`;
  if (r > (m.maxRefs || 0)) return m.maxRefs ? `图片 ${r} 张，${n} 最多 ${m.maxRefs} 张` : `${n} 不支持图片`;
  if (m.views !== 'any') {
    if (r && !viewsFor(r, v)) return '每张图片要对应不同的面：正面、左侧、背面、右侧';
    if (r && !v.includes('front')) return '需要一张正面图片';
    if (m.views === 'ordered' && r && ORDER.slice(0, r).some(x => !v.includes(x))) return `${n} 的图片要按正面、左侧、背面、右侧依次提供，中间不能缺`;
  }
  if (!m.textures[job.texture]) return `${n} 没有这一档贴图，能选：${texturesOf(m).map(x => `${x}（${TEXTURES[x]}）`).join('、')}`;
  if (job.faces && !m.faces) return `${n} 不支持指定面数`;
  if (job.faces && (job.faces < m.faces.min || job.faces > m.faces.max)) return `${n} 的面数范围是 ${m.faces.min}～${m.faces.max}`;
  return '';
}

// ---- 报价 ----
// 这一单多少（钱，写了 perCredit 的是积分）；不知道返回 null
const rate3d = (m, texture, refs) => { const pr = m.price; return (refs ? refs > 1 && pr?.multi : pr?.text)?.[texture] ?? pr?.byTexture?.[texture] ?? null; };
export function price3d(m) {
  const pr = m.price, n = pr ? [pr.byTexture, pr.text, pr.multi].flatMap(t => Object.values(t || {})).map(x => x * (pr.perCredit || 1)) : [];
  return n.length ? { low: Math.min(...n), high: Math.max(...n), currency: pr.currency || 'USD', approx: !!(pr.approx || pr.perCredit), unit: '个' } : null;
}
export function quote3d(p, m, job) {
  const n = rate3d(m, job.texture, job.refs?.length || 0), pr = m.price, base = { kind: '3d', count: 1 };
  const ignored = job.refs?.length && String(job.prompt || '').trim() && !m.input?.promptWithImages ? '；按图片生成，文字描述只作备注，不会发送' : '';
  if (n == null) return { ...base, known: false, note: `档案中没有${p.name}这个模型的单价${p.pricePage ? '，价钱看 ' + p.pricePage : ''}${ignored}` };
  if (pr.estimate) return { ...base, known: true, approx: true, total: n, currency: pr.currency, note: `这是 ${pr.checked} 查的官方参考值，实际扣除以${p.name}账户为准，ArtLoom 查不到余额${ignored}` };
  return { ...base, known: true, approx: true, total: Math.round(n * (pr.perCredit || 1) * 1e4) / 1e4, currency: pr.currency || 'USD', ...(pr.perCredit ? { credits: n } : {}),
    note: `${pr.perCredit ? `从${p.name}账户扣 ${n} 积分，金额是折算的；` : ''}单价是 ${pr.checked || p.checked || '以前'} 查的，以${p.name}的账单为准${ignored}` };
}

// ---- 交单、问状态、下载 ----
export async function submitModel(p, m, job, { key, fetch = globalThis.fetch, ...x } = {}) {
  const proto = MODEL3D_PROTOCOLS[p.modelProtocol];
  if (proto.send) return proto.send(p, m, job, tex(m, job), { key, fetch, id: x.id });
  // 上传图片不花钱、也还没交单：在这里失败的都算没交成
  if (proto.prepare) try { job = await proto.prepare(p, m, job, key, fetch); } catch (e) { throw failure(e.cause || e.name === 'TimeoutError' ? `上传图片时连不上${p.name}：${e.cause?.message || e.message}` : e.message, { sent: 'no' }); }
  const remote = await submitRemote(p, proto, () => proto.submit(p, m, job, key), { fetch, ...x });
  return m.price?.perCredit ? { ...remote, perCredit: m.price.perCredit, currency: m.price.currency } : remote;
}
// 说不准交没交成时查一查：能查的那家返回 (key) => 单号或 null；不能查的返回 null
export const finder3d = (p, m, job, id) => { const f = MODEL3D_PROTOCOLS[p.modelProtocol].find; return f ? key => f(p, m, job, { key, id }) : null; };
export const checkModel = (p, remote, x) => MODEL3D_PROTOCOLS[p.modelProtocol].ask ? MODEL3D_PROTOCOLS[p.modelProtocol].ask(p, remote, x) : checkRemote(p, MODEL3D_PROTOCOLS[p.modelProtocol], remote, { what: '3D 模型', ...x });
export const saveModel = (p, got, file, { key, ...x } = {}) => saveRemote(p, got, file, { what: '3D 模型', h2: !!p.mcp, headers: p.mcp ? {} : p.modelProtocol === 'fal-3d' ? { Authorization: 'Key ' + key } : bearer(key), ...x });
