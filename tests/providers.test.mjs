// 在线出图接口（app/providers.mjs）：各家的请求摆得对不对、回答读不读得出图。全用假的 fetch，不连网、不花钱
import test from 'node:test';
import { errorHint } from '../app/remote-jobs.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from './helpers.mjs';
import { PROTOCOLS, listProviders, findModel, providerKey, sizeFor, quoteJob, quoteText, livePrice, jobProblem, runProvider, extOf } from '../app/providers.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==', 'base64');
const B64 = PNG.toString('base64');
const providers = listProviders();
const P = id => providers.find(p => p.id === id);
const ref = { data: PNG, mime: 'image/png' };
// 假 fetch：按顺序给回答，记下每次请求
function fake(...answers) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    const a = answers.shift();
    assert.ok(a, '多发了一次请求：' + url);
    const status = a.http || 200, body = a.bytes ?? JSON.stringify(a.json ?? a);
    return { ok: status < 400, status, text: async () => String(body), json: async () => JSON.parse(body), arrayBuffer: async () => (a.bytes ? a.bytes.buffer.slice(a.bytes.byteOffset, a.bytes.byteOffset + a.bytes.length) : Buffer.from(body)) };
  };
  return { fetch, calls };
}
const opts = f => ({ key: 'k', fetch: f.fetch, pollMs: 1 });

test('自带的档案：说法都认识、地址是 https、没把 key 写进去、模型不重名', () => {
  assert.deepEqual(providers.map(p => p.id).sort(), ['fal', 'google', 'meshy', 'openai', 'openrouter', 'replicate', 'tripo', 'tripo-studio', 'volcengine']);
  for (const p of providers) {
    assert.ok(p.protocol ? PROTOCOLS[p.protocol] : p.modelProtocol, p.id); // 只做 3D 模型的不写 protocol（tests/model3d-providers.test.mjs）
    assert.match(p.baseUrl, /^https:\/\/[^/]+/, p.id);
    if (p.mcp) assert.ok(/^https:/.test(p.mcp) && /^https:/.test(p.oauth) && !p.keyEnv, p.id); // 要登录的，不用 key（tests/tripo-studio.test.mjs）
    else assert.match(p.keyEnv, /^[A-Z][A-Z0-9_]+$/, p.id);
    assert.ok(p.name && p.note && (p.models.length || p.models3d?.length), p.id);
    assert.equal(new Set(p.models.map(m => m.id)).size, p.models.length, p.id);
    const text = fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'providers', p.id + '.json'), 'utf8');
    assert.doesNotMatch(text, /"(key|token|apiKey|secret)"\s*:/i, p.id + ' 的档案里不放 key');
  }
});

test('模型写成「接口:模型」；档案里没列的模型也能用；key 先看环境变量再看本机设置', () => {
  const hit = findModel(providers, 'openrouter:google/gemini-nano-banana-2.1');
  assert.equal(hit.provider.id, 'openrouter');
  assert.equal(hit.model.name, 'Nano Banana 2.1');
  assert.deepEqual(findModel(providers, 'openrouter:some/new-model').model, { id: 'some/new-model', single: true }, '没列的不知道能不能一次几张，一张一张问');
  assert.equal(findModel(providers, 'nobody:x'), null);
  assert.equal(findModel(providers, 'jimeng'), null);
  const p = P('fal');
  assert.equal(providerKey(p, { env: {}, settings: {} }), '');
  assert.equal(providerKey(p, { env: {}, settings: { providerKeys: { fal: ' abc ' } } }), 'abc');
  assert.equal(providerKey(p, { env: { FAL_KEY: 'env' }, settings: { providerKeys: { fal: 'abc' } } }), 'env');
});

test('比例 → 宽高：按像素预算算成 16 的倍数；只收固定尺寸的挑最接近的', () => {
  assert.equal(sizeFor({ megapixels: { '2K': 4 } }, '1:1', '2K'), '2048x2048');
  const [w, h] = sizeFor({ megapixels: { '1K': 1 } }, '16:9', '1K').split('x').map(Number);
  assert.ok(w % 16 === 0 && h % 16 === 0 && Math.abs(w / h - 16 / 9) < 0.03 && Math.abs(w * h - 1048576) < 40000, `${w}x${h}`);
  const fixed = { sizes: { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' } };
  assert.equal(sizeFor(fixed, '16:9'), '1536x1024');
  assert.equal(sizeFor(fixed, '3:4'), '1024x1536');
  assert.equal(sizeFor(fixed, '1:1'), '1024x1024');
});

test('OpenRouter：比例、分辨率、参考图照它的字段摆；图从 b64_json 读，花了多少从 usage.cost 读', async () => {
  const f = fake({ created: 1, data: [{ b64_json: B64, media_type: 'image/png' }], usage: { cost: 0.04 } });
  const { provider, model } = findModel(providers, 'openrouter:bytedance-seed/seedream-4.5');
  const r = await runProvider(provider, { ...model, single: false }, { prompt: '猫', ratio: '16:9', resolution: '2K', count: 2, refs: [ref] }, opts(f));
  const c = f.calls[0];
  assert.equal(c.url, 'https://openrouter.ai/api/v1/images');
  assert.equal(c.headers.Authorization, 'Bearer k');
  assert.deepEqual(c.body, { model: 'bytedance-seed/seedream-4.5', prompt: '猫', aspect_ratio: '16:9', resolution: '2K', n: 2,
    input_references: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + B64 } }] });
  assert.ok(r.images[0].data.equals(PNG));
  assert.deepEqual(r.cost, { amount: 0.04, currency: 'USD' });
  assert.doesNotMatch(JSON.stringify(r.raw), new RegExp(B64.slice(0, 40)), '留下的回答里不带图');
});

test('OpenRouter 现查单价：取按张的、最便宜那家；别家不查', async () => {
  const f = fake({ id: 'x', endpoints: [{ pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.05 }] }, { pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.04 }, { billable: 'input_image', unit: 'image', cost_usd: 0.001 }] }] });
  const { provider, model } = findModel(providers, 'openrouter:bytedance-seed/seedream-4.5');
  const pr = await livePrice(provider, model, 'k', { fetch: f.fetch });
  assert.equal(f.calls[0].url, 'https://openrouter.ai/api/v1/images/models/bytedance-seed/seedream-4.5/endpoints');
  assert.equal(pr.amount, 0.04);
  assert.deepEqual(quoteJob(provider, { ...model, price: pr }, { count: 3 }).total, 0.12);
  const tiered = fake({ endpoints: [{ pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.03, variant: '2k' }, { billable: 'output_image', unit: 'image', cost_usd: 0.06, variant: '4k' }, { billable: 'input_image', unit: 'image', cost_usd: 0.008 }] }] });
  const t = await livePrice(provider, model, 'k', { fetch: tiered.fetch });
  assert.deepEqual([t.byResolution, t.perRef], [{ '2K': 0.03, '4K': 0.06 }, 0.008], '按分辨率分档的价也认');
  const half = fake({ endpoints: [{ pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.03, variant: '2k' }] }] });
  assert.equal(await livePrice(provider, model, 'k', { fetch: half.fetch }), null, '有的档没标价：不猜');
  assert.equal(await livePrice(P('fal'), { id: 'x' }, 'k', { fetch: f.fetch }), null);
});

test('报价：档案里没有单价就照实说不知道，不编', () => {
  const q = quoteJob(P('openai'), P('openai').models[0], { count: 2 });
  assert.equal(q.known, false);
  assert.equal(q.total, undefined);
  assert.match(q.note, /pricing/);
});

test('报价：按分辨率写的单价挑那一档；折算的写「约」、说明另算；页面上和命令行一个写法', () => {
  const g = P('google'), q = quoteJob(g, g.models[0], { count: 2, resolution: '2K' });
  assert.deepEqual([q.known, q.approx, q.perImage, q.total], [true, true, 0.0504, 0.1008]);
  assert.match(q.note, /折算/);
  const page = {};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'draw-bar.js'), 'utf8') + '\nthis.f = priceText; this.r = resumeBody;', page);
  for (const [x, want] of [[q, '约 $0.1'], [{ known: true, total: 0.0336, currency: 'USD' }, '约 $0.034'], [{ known: true, total: 1.5, currency: 'EUR' }, '约 1.5 EUR']]) {
    assert.equal(quoteText(x), want); assert.equal(page.f({ ...x, engine: 'api' }), want);
  }
  assert.match(quoteText({ known: false }), /按用量计费/);
  assert.equal(page.f({ engine: 'api', known: false }), '按用量计费');
  assert.equal(page.f({ engine: 'jimeng', credits: 6 }), '6 积分');
  assert.deepEqual({ ...page.r('a', { engine: 'api' }) }, { resume: 'a', approve: true });
  assert.deepEqual({ ...page.r('a', { credits: 6 }) }, { resume: 'a', maxCredits: 6 });
});

test('火山方舟（和 OpenAI 一个样子）：尺寸算成宽高，参考图放 image，一张是字符串、几张是数组', async () => {
  const { provider, model } = findModel(providers, 'volcengine:doubao-seedream-5-5-261028');
  let f = fake({ data: [{ b64_json: B64, size: '2048x2048' }], usage: { generated_images: 1 } });
  await runProvider(provider, model, { prompt: '猫', ratio: '1:1', resolution: '2K', refs: [ref] }, opts(f));
  assert.equal(f.calls[0].url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations');
  assert.deepEqual(f.calls[0].body, { model: 'doubao-seedream-5-5-261028', prompt: '猫', size: '2048x2048', response_format: 'b64_json', watermark: false, image: 'data:image/png;base64,' + B64 });
  f = fake({ data: [{ url: 'https://img.example/1.png' }] }, { bytes: PNG });
  const r = await runProvider(provider, model, { prompt: '猫', refs: [ref, ref] }, opts(f));
  assert.equal(f.calls[0].body.image.length, 2);
  assert.equal(f.calls[1].url, 'https://img.example/1.png');
  assert.equal(f.calls[1].headers.Authorization, undefined, '下载图不带 key');
  assert.ok(r.images[0].data.equals(PNG));
});

test('火山方舟一次只出一张：要两张问两次；报价按档位，参考图每次另收', async () => {
  const { provider, model } = findModel(providers, 'volcengine:doubao-seedream-5-5-261028');
  const f = fake({ data: [{ b64_json: B64 }] }, { data: [{ b64_json: B64 }] });
  const r = await runProvider(provider, model, { prompt: '猫', count: 2 }, opts(f));
  assert.equal(r.images.length, 2);
  assert.equal(f.calls[0].body.n, undefined);
  const q = quoteJob(provider, model, { count: 2, resolution: '2K', refs: [ref, ref, ref] });
  assert.deepEqual([q.total, q.refsTotal, q.currency], [0.76, 0.3, 'CNY']);
  assert.match(q.note, /含参考图/);
  assert.equal(quoteJob(provider, model, { count: 1, resolution: '1K' }).total, 0.13);
  // 总像素 921600～8294400
  for (const ratio of model.ratios) for (const res of Object.keys(model.megapixels)) {
    const [w, h] = sizeFor(model, ratio, res).split('x').map(Number);
    assert.ok(w * h >= 921600 && w * h <= 8294400, `${ratio} ${res}：${w}x${h}`);
  }
});

test('单子交了以后断网、那家临时出错：再问，不白花钱；交单本身不重发', async () => {
  const { provider, model } = findModel(providers, 'replicate:black-forest-labs/flux-schnell');
  const get = 'https://api.replicate.com/v1/predictions/p1';
  const f = fake({ status: 'starting', urls: { get } }, { http: 502, json: {} }, { status: 'succeeded', output: ['https://replicate.delivery/a.png'] }, { http: 503, json: {} }, { bytes: PNG });
  let drop = true;
  const flaky = async (u, init) => { if (init?.method === 'GET' && drop) { drop = false; throw new Error('断了'); } return f.fetch(u, init); };
  const r = await runProvider(provider, model, { prompt: 'x' }, { key: 'k', fetch: flaky, pollMs: 1 });
  assert.ok(r.images[0].data.equals(PNG));
  assert.equal(f.calls.filter(c => c.method === 'POST').length, 1);
  const bad = fake({ http: 503, json: { detail: 'busy' } });
  await assert.rejects(runProvider(provider, model, { prompt: 'x' }, opts(bad)), /503/);
  assert.equal(bad.calls.length, 1);
});

test('fal 没出成：状态是 COMPLETED 但带 error，说原话', async () => {
  const { provider, model } = findModel(providers, 'fal:fal-ai/flux/schnell');
  const f = fake({ status: 'IN_QUEUE', status_url: 'https://queue.fal.run/s', response_url: 'https://queue.fal.run/r' }, { status: 'COMPLETED', error: 'Invalid prompt', error_type: 'bad_request' });
  await assert.rejects(runProvider(provider, model, { prompt: 'x' }, opts(f)), /Invalid prompt/);
});

test('不收参考图的模型：出之前就说，不发请求', async () => {
  const { provider, model: m } = findModel(providers, 'openai:gpt-image-2.6-sunburst'), model = { ...m, maxRefs: 0 };
  assert.match(jobProblem(provider, model, { prompt: 'x', refs: [ref] }), /不收参考图/);
  const f = fake();
  await assert.rejects(runProvider(provider, model, { prompt: 'x', refs: [ref] }, opts(f)), /不收参考图/);
  assert.equal(f.calls.length, 0);
});

test('OpenAI：没参考图走 generations，带参考图走 edits；尺寸合它的规矩；按用量算出实际花的钱', async () => {
  const { provider, model } = findModel(providers, 'openai:gpt-image-2.6-sunburst');
  const usage = { input_tokens: 1100, input_tokens_details: { text_tokens: 100, image_tokens: 1000 }, output_tokens: 1000 };
  const g = fake({ data: [{ b64_json: B64 }], usage });
  let r = await runProvider(provider, model, { prompt: 'x', ratio: '2:3', count: 2 }, opts(g));
  assert.equal(g.calls[0].url, 'https://api.openai.com/v1/images/generations');
  assert.equal(g.calls[0].body.images, undefined);
  assert.equal(g.calls[0].body.n, 2);
  assert.deepEqual(r.cost, { amount: 0.0385, currency: 'USD' }); // 100×5 + 1000×8 + 1000×30，每百万
  const e = fake({ data: [{ b64_json: B64 }] });
  r = await runProvider(provider, model, { prompt: 'x', ratio: '1:1', refs: [ref, ref] }, opts(e));
  assert.equal(e.calls[0].url, 'https://api.openai.com/v1/images/edits');
  const url = 'data:image/png;base64,' + B64;
  assert.deepEqual([e.calls[0].body.images, e.calls[0].body.image], [[{ image_url: url }, { image_url: url }], undefined]);
  assert.equal(r.cost, null, '没给用量就不知道');
  // 边是 16 的倍数、不超过 3840，总像素 655360～8294400
  for (const ratio of model.ratios) for (const resolution of Object.keys(model.megapixels)) {
    const f = fake({ data: [{ b64_json: B64 }] });
    await runProvider(provider, model, { prompt: 'x', ratio, resolution }, opts(f));
    const [w, h] = f.calls[0].body.size.split('x').map(Number);
    assert.ok(w % 16 === 0 && h % 16 === 0 && Math.max(w, h) <= 3840 && w * h >= 655360 && w * h <= 8294400, `${ratio} ${resolution}：${w}x${h}`);
  }
});

test('谷歌：key 放 x-goog-api-key；一次一张，要两张问两次；想的过程里的草图不算', async () => {
  const answer = { steps: [{ type: 'thought', summary: [{ type: 'image', data: 'AAAA' }] }, { type: 'model_output', content: [{ type: 'text', text: '好了' }, { type: 'image', mime_type: 'image/png', data: B64 }] }] };
  const f = fake(answer, answer);
  const { provider, model } = findModel(providers, 'google:gemini-nano-banana-2.1');
  const r = await runProvider(provider, model, { prompt: '猫', ratio: '16:9', resolution: '2K', count: 2, refs: [ref] }, opts(f));
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(f.calls[0].headers['x-goog-api-key'], 'k');
  assert.deepEqual(f.calls[0].body, { model: 'gemini-nano-banana-2.1', input: [{ type: 'text', text: '猫' }, { type: 'image', mime_type: 'image/png', data: B64 }], response_format: { type: 'image', aspect_ratio: '16:9', image_size: '2K' } });
  assert.equal(r.images.length, 2);
  assert.ok(r.images[1].data.equals(PNG));
});

test('fal：交单 → 问状态 → 好了再取结果 → 下载', async () => {
  const f = fake(
    { request_id: 'r1', status: 'IN_QUEUE', status_url: 'https://queue.fal.run/fal-ai/flux/requests/r1/status', response_url: 'https://queue.fal.run/fal-ai/flux/requests/r1' },
    { status: 'IN_PROGRESS' }, { status: 'COMPLETED' },
    { images: [{ url: 'https://v3.fal.media/files/a.png', content_type: 'image/png' }], seed: 5 },
    { bytes: PNG });
  const { provider, model } = findModel(providers, 'fal:fal-ai/flux/schnell');
  const steps = [];
  const r = await runProvider(provider, model, { prompt: 'a cat', count: 2, seed: 5 }, { ...opts(f), onStep: t => steps.push(t) });
  assert.deepEqual(f.calls.map(c => `${c.method} ${c.url}`), [
    'POST https://queue.fal.run/fal-ai/flux/schnell',
    'GET https://queue.fal.run/fal-ai/flux/requests/r1/status', 'GET https://queue.fal.run/fal-ai/flux/requests/r1/status',
    'GET https://queue.fal.run/fal-ai/flux/requests/r1', 'GET https://v3.fal.media/files/a.png']);
  assert.equal(f.calls[0].headers.Authorization, 'Key k');
  assert.deepEqual(f.calls[0].body, { prompt: 'a cat', num_images: 2, seed: 5, image_size: { width: 1024, height: 1024 }, output_format: 'png' });
  assert.ok(r.images[0].data.equals(PNG));
  assert.ok(steps.length >= 1);
});

test('Replicate：先等 60 秒，没好拿 urls.get 接着问；下载图带 key；失败说原话', async () => {
  const { provider, model } = findModel(providers, 'replicate:black-forest-labs/flux-schnell');
  const f = fake({ id: 'p1', status: 'starting', urls: { get: 'https://api.replicate.com/v1/predictions/p1' } },
    { id: 'p1', status: 'succeeded', output: ['https://replicate.delivery/x/out-0.webp'], urls: {} }, { bytes: PNG });
  const r = await runProvider(provider, model, { prompt: 'a cat', ratio: '3:2' }, opts(f));
  assert.equal(f.calls[0].url, 'https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions');
  assert.equal(f.calls[0].headers.Prefer, 'wait=60');
  assert.deepEqual(f.calls[0].body, { input: { prompt: 'a cat', aspect_ratio: '3:2', output_format: 'png' } });
  assert.equal(f.calls[2].headers.Authorization, 'Bearer k');
  assert.equal(r.images.length, 1);
  const g = fake({ id: 'p2', status: 'failed', error: 'NSFW content detected', urls: {} });
  await assert.rejects(runProvider(provider, model, { prompt: 'x' }, opts(g)), /Replicate出图失败：NSFW content detected/);
});

test('出错说人话：没 key、那家不接（带原话）、回答里没图、等太久', async () => {
  const { provider, model } = findModel(providers, 'openrouter:bytedance-seed/seedream-4.5');
  await assert.rejects(runProvider(provider, model, { prompt: 'x' }, { key: '', fetch: fake().fetch }), /未填写OpenRouter的密钥.*OPENROUTER_API_KEY/);
  await assert.rejects(runProvider(provider, model, { prompt: '' }, opts(fake())), /没有提示词/);
  await assert.rejects(runProvider(provider, model, { prompt: 'x' }, opts(fake({ http: 402, json: { error: { message: 'Insufficient credits' } } }))), /未接受此请求（402）：Insufficient credits/);
  await assert.rejects(runProvider(provider, model, { prompt: 'x' }, opts(fake({ data: [] }))), /没有图/);
  const rep = findModel(providers, 'replicate:black-forest-labs/flux-schnell');
  const slow = { fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: 'processing', urls: { get: 'https://api.replicate.com/v1/predictions/p' } }) }) };
  await assert.rejects(runProvider(rep.provider, rep.model, { prompt: 'x' }, { key: 'k', fetch: slow.fetch, pollMs: 1, timeoutMs: 30 }), /仍未完成/);
});

test('数据文件夹里能加自己的接口、盖过自带的；说法不认识的不列', t => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-prov-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.mkdirSync(path.join(d, 'providers'));
  fs.writeFileSync(path.join(d, 'providers', 'mine.json'), JSON.stringify({ name: '我的中转', protocol: 'openai-images', baseUrl: 'https://my.example/v1', keyEnv: 'MY_KEY', models: [{ id: 'm1' }] }));
  fs.writeFileSync(path.join(d, 'providers', 'odd.json'), JSON.stringify({ name: '怪的', protocol: 'nope', baseUrl: 'https://x.example', keyEnv: 'X' }));
  fs.writeFileSync(path.join(d, 'providers', 'fal.json'), JSON.stringify({ name: 'fal（我改的）', protocol: 'fal-queue', baseUrl: 'https://queue.fal.run', keyEnv: 'FAL_KEY', models: [] }));
  const list = listProviders(d);
  assert.ok(list.find(p => p.id === 'mine'));
  assert.equal(list.find(p => p.id === 'odd'), undefined);
  assert.equal(list.find(p => p.id === 'fal').name, 'fal（我改的）');
  assert.equal(extOf('image/webp'), '.webp');
});

test('常见的英文报错后面补一句中文：没有余额、密钥不对、太频繁；别的原样', () => {
  assert.match(errorHint(402, ''), /余额/);
  assert.match(errorHint(429, 'You exceeded your current quota, please check your plan and billing details'), /余额或额度/);
  assert.match(errorHint(429, 'Too many requests'), /稍后重试/);
  assert.match(errorHint(401, 'bad key'), /更换密钥/);
  assert.equal(errorHint(400, 'prompt blocked'), '');
  assert.equal(errorHint(500, 'quota service down'), '');
});
