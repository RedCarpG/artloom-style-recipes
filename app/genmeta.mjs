// 从出图文件里读出图参数：ComfyUI 写进 PNG 的 prompt（API 格式的节点图），A1111 / Forge 写的 parameters。
// 读不出来返回 null。即梦、网页下载的图一般没有这些（只有 AIGC 标识），也返回 null。
import zlib from 'node:zlib';

// PNG 里的文字块：tEXt、iTXt（可能压缩）、zTXt → { 关键字: 文字 }
export function pngText(buf) {
  if (!buf || buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return {};
  const out = {};
  let i = 8;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i), type = buf.toString('latin1', i + 4, i + 8), data = buf.subarray(i + 8, i + 8 + len);
    try {
      if (type === 'tEXt') {
        const z = data.indexOf(0);
        out[data.toString('latin1', 0, z)] = data.toString('utf8', z + 1);
      } else if (type === 'zTXt') {
        const z = data.indexOf(0);
        out[data.toString('latin1', 0, z)] = zlib.inflateSync(data.subarray(z + 2)).toString('utf8');
      } else if (type === 'iTXt') {
        const z = data.indexOf(0), compressed = data[z + 1];
        let p = z + 3;
        p = data.indexOf(0, p) + 1; // 语言标签
        p = data.indexOf(0, p) + 1; // 翻译后的关键字
        const body = data.subarray(p);
        out[data.toString('latin1', 0, z)] = (compressed ? zlib.inflateSync(body) : body).toString('utf8');
      }
    } catch { /* 坏块跳过 */ }
    if (type === 'IEND') break;
    i += 12 + len;
  }
  return out;
}

const base = s => String(s || '').split(/[\\/]/).pop().replace(/\.(safetensors|ckpt|pt|pth|gguf|bin)$/i, '');
const num = v => (typeof v === 'number' ? v : undefined);

// ComfyUI 的 prompt（API 格式）：{ 节点id: { class_type, inputs } }，连线写成 [节点id, 输出序号]
export function parseComfy(prompt) {
  const g = typeof prompt === 'string' ? JSON.parse(prompt) : prompt;
  if (!g || typeof g !== 'object') return null;
  const nodes = Object.entries(g).map(([id, n]) => ({ id, type: String(n?.class_type || ''), in: n?.inputs || {} }));
  if (!nodes.some(n => n.type)) return null;
  const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
  const link = v => (Array.isArray(v) && v.length === 2 && byId[v[0]]) ? byId[v[0]] : null;
  // 顺着连线往上找文字：CLIPTextEncode 的 text，或者别的节点里的字符串（有的工作流把提示词放在 primitive / 拼接节点里）
  const textOf = (v, seen = new Set()) => {
    if (typeof v === 'string') return v;
    const n = link(v);
    if (!n || seen.has(n.id)) return '';
    seen.add(n.id);
    // 一个节点同时出正向和负向（如 TextEncodeQwenImage21：输出 0 正向、1 负向）：按连的是第几个输出取
    if (Array.isArray(v) && 'negative_prompt' in n.in && 'prompt' in n.in) {
      const t = v[1] === 1 ? n.in.negative_prompt : n.in.prompt;
      return typeof t === 'string' ? t : textOf(t, seen);
    }
    // 正向、负向一起穿过的节点（InpaintModelConditioning、ControlNetApplyAdvanced：输出 0 正向、1 负向）：也按第几个输出取
    if (Array.isArray(v) && 'positive' in n.in && 'negative' in n.in) return textOf(v[1] === 1 ? n.in.negative : n.in.positive, seen);
    for (const k of ['text', 'text_g', 'prompt', 'string', 'value', 'conditioning', 'conditioning_1', 'positive', 'negative']) {
      if (k in n.in) { const t = textOf(n.in[k], seen); if (t) return t; }
    }
    return '';
  };
  const out = { tool: 'ComfyUI' };
  const ck = nodes.find(n => /CheckpointLoader|UNETLoader|UnetLoaderGGUF|DiffusersLoader/i.test(n.type));
  if (ck) out.checkpoint = base(ck.in.ckpt_name || ck.in.unet_name || ck.in.model_path);
  // 真正出图的采样节点（KSamplerSelect 只是选采样器的小节点，不算）
  const ks = nodes.find(n => /^(KSampler|KSamplerAdvanced|SamplerCustom|SamplerCustomAdvanced)$/.test(n.type))
    || nodes.find(n => /Sampler/i.test(n.type) && !/Select/i.test(n.type) && (n.in.positive || n.in.guider || n.in.noise));
  if (ks) {
    out.seed = num(ks.in.seed) ?? num(ks.in.noise_seed);
    out.steps = num(ks.in.steps);
    out.cfg = num(ks.in.cfg);
    if (typeof ks.in.sampler_name === 'string') out.sampler = ks.in.sampler_name;
    if (typeof ks.in.scheduler === 'string') out.scheduler = ks.in.scheduler;
    if (num(ks.in.denoise) != null && ks.in.denoise !== 1) out.denoise = ks.in.denoise;
    // 新式采样（SamplerCustomAdvanced）：seed、引导、采样器、步数各在一个节点里，顺着连线取
    const guider = link(ks.in.guider);
    const cond = guider ? guider.in : ks.in;
    if (guider && out.cfg == null) out.cfg = num(guider.in.cfg);
    out.positive = textOf(cond.positive ?? cond.conditioning) || undefined;
    out.negative = textOf(cond.negative) || undefined;
    const sm = link(ks.in.sampler);
    if (sm && !out.sampler && typeof sm.in.sampler_name === 'string') out.sampler = sm.in.sampler_name;
    const sg = link(ks.in.sigmas);
    if (sg) {
      if (out.steps == null) out.steps = num(sg.in.steps) ?? (typeof sg.in.sigmas === 'string' ? sg.in.sigmas.split(',').length - 1 : undefined);
      if (!out.scheduler && typeof sg.in.scheduler === 'string') out.scheduler = sg.in.scheduler;
      if (!out.scheduler && sg.type === 'ManualSigmas') out.scheduler = '手动 sigmas';
    }
    // seed 放在单独的节点里（RandomNoise、primitive）时连线过去取
    if (out.seed == null) { const n = link(ks.in.seed ?? ks.in.noise_seed ?? ks.in.noise); if (n) out.seed = num(n.in.noise_seed) ?? num(n.in.seed) ?? num(n.in.value); }
  }
  const lat = nodes.find(n => /EmptyLatentImage|EmptySD3LatentImage|EmptyHunyuanLatent/i.test(n.type));
  if (lat && num(lat.in.width)) out.size = `${lat.in.width}×${lat.in.height}`;
  const loras = nodes.filter(n => /LoraLoader/i.test(n.type) && n.in.lora_name)
    .map(n => ({ name: base(n.in.lora_name), weight: num(n.in.strength_model) ?? num(n.in.strength) }));
  if (loras.length) out.loras = loras;
  const ipa = nodes.filter(n => /IPAdapter/i.test(n.type) && num(n.in.weight) != null)
    .map(n => ({ node: n.type, weight: n.in.weight, ...(typeof n.in.weight_type === 'string' ? { type: n.in.weight_type } : {}) }));
  if (ipa.length) out.ipadapter = ipa;
  const imgs = nodes.filter(n => n.type === 'LoadImage' && n.in.image).map(n => String(n.in.image));
  if (imgs.length) out.images = imgs;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return Object.keys(out).length > 1 ? out : null;
}

// A1111 / Forge 的 parameters：第一段正向，「Negative prompt:」之后负向，最后一行「Steps: 20, Sampler: …」
export function parseA1111(t) {
  t = String(t || '').trim();
  if (!t) return null;
  const lines = t.split('\n');
  const li = lines.findLastIndex(l => /^Steps:\s*\d+/.test(l.trim()));
  const head = (li >= 0 ? lines.slice(0, li) : lines).join('\n');
  const [pos, neg] = head.split(/\n?Negative prompt:\s*/);
  const out = { tool: 'A1111', positive: pos.trim() || undefined, negative: neg?.trim() || undefined };
  if (li >= 0) {
    const kv = {};
    for (const m of lines[li].matchAll(/([A-Za-z][\w ]*?):\s*("(?:[^"\\]|\\.)*"|[^,]*)/g)) kv[m[1].trim()] = m[2].trim().replace(/^"|"$/g, '');
    if (kv.Model) out.checkpoint = kv.Model;
    if (kv.Seed) out.seed = Number(kv.Seed);
    if (kv.Steps) out.steps = Number(kv.Steps);
    if (kv['CFG scale']) out.cfg = Number(kv['CFG scale']);
    if (kv.Sampler) out.sampler = kv.Sampler;
    if (kv['Schedule type']) out.scheduler = kv['Schedule type'];
    if (kv.Size) out.size = kv.Size.replace('x', '×');
    if (kv['Denoising strength']) out.denoise = Number(kv['Denoising strength']);
    if (/Forge/i.test(kv.Version || '')) out.tool = 'Forge';
  }
  const loras = [...(out.positive || '').matchAll(/<lora:([^:>]+):([\d.]+)>/g)].map(m => ({ name: m[1], weight: Number(m[2]) }));
  if (loras.length) out.loras = loras;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

// 出图文件 → 出图参数（读不出来 null）
export function genMeta(buf) {
  const t = pngText(buf);
  try { if (t.prompt) { const m = parseComfy(t.prompt); if (m) return m; } } catch { /* 不是 ComfyUI 的 JSON */ }
  if (t.parameters) return parseA1111(t.parameters);
  return null;
}
