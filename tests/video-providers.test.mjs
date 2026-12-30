// 在线视频接口的几种「说法」（app/video-providers.mjs）：请求长什么样、回答怎么读、报价、key 不外泄。假 fetch，不连网
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VIDEO_PROTOCOLS, checkVideo, defaultDuration, durationsOf, findVideo, perSecond, quoteVideo, saveVideo, submitVideo, videoModels, videoProblem } from '../app/video-providers.mjs';
import { ROOT } from './helpers.mjs';

const KEY = 'secret-key-1', DIR = path.join(ROOT, 'app', 'defaults', 'providers');
const providers = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => ({ id: f.slice(0, -5), ...JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) }));
const by = id => providers.find(p => p.id === id);
const img = n => ({ data: Buffer.from('img' + n), mime: 'image/png' });
const job = x => ({ prompt: '走路', ratio: '16:9', resolution: '720p', duration: 5, audio: true, frames: [], refs: [], ...x });
const reply = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
// 依次回答，记下请求
const fake = (...answers) => { const calls = []; const f = async (url, o = {}) => { calls.push({ url: String(url), headers: o.headers || {}, body: o.body ? JSON.parse(o.body) : null }); const a = answers.shift(); if (a instanceof Error) throw a; return a; }; return Object.assign(f, { calls }); };
const submit = async (id, j, answer = { id: 'job-1' }) => { const p = by(id), f = fake(reply(answer)); const remote = await submitVideo(p, videoModels(p)[0], j, { key: KEY, fetch: f }); return { remote, call: f.calls[0] }; };

test('默认档案：每个视频模型都写全了，默认时长在能选的里面，报得出价', () => {
  const all = providers.flatMap(p => videoModels(p).map(m => [p, m]));
  assert.ok(all.length >= 4);
  for (const [p, m] of all) {
    const at = `${p.id}:${m.id}`;
    assert.ok(VIDEO_PROTOCOLS[p.videoProtocol], at);
    assert.ok(durationsOf(m).includes(defaultDuration(m)), at);
    for (const r of m.resolutions) assert.ok(perSecond(m, r) > 0, `${at} ${r} 没有单价`);
    assert.equal(videoProblem(p, m, job({ duration: defaultDuration(m), resolution: m.resolutions[0], audio: !!m.audio })), '', at);
    assert.equal(findVideo(providers, at).model, m);
  }
});

test('OpenRouter：首尾帧、参考图分开放；回答带花了多少', async () => {
  const { remote, call } = await submit('openrouter', job({ frames: [img(1), img(2)], seed: 7 }));
  assert.deepEqual([call.url, call.headers.Authorization, call.body.duration, call.body.aspect_ratio, call.body.generate_audio, call.body.seed], ['https://openrouter.ai/api/v1/videos', 'Bearer ' + KEY, 5, '16:9', true, 7]);
  assert.deepEqual(call.body.frame_images.map(x => x.frame_type), ['first_frame', 'last_frame']);
  assert.equal((await submit('openrouter', job({ refs: [img(1)] }))).call.body.input_references.length, 1);
  const p = by('openrouter');
  const f = fake(reply({ status: 'pending' }), reply({ status: 'completed', unsigned_urls: ['https://openrouter.ai/x.mp4'], usage: { cost: 0.42 } }), reply({ status: 'failed', error: 'nsfw' }));
  assert.equal((await checkVideo(p, remote, { key: KEY, fetch: f })).state, 'queued');
  const d = await checkVideo(p, remote, { key: KEY, fetch: f });
  assert.deepEqual([d.state, d.url, d.cost], ['done', 'https://openrouter.ai/x.mp4', { amount: 0.42, currency: 'USD' }]);
  const bad = await checkVideo(p, remote, { key: KEY, fetch: f });
  assert.deepEqual([bad.state, bad.error], ['failed', 'nsfw']);
});

test('火山方舟：有首帧时比例跟着图；按实际用量算花了多少', async () => {
  const { remote, call } = await submit('volcengine', job({ frames: [img(1)] }));
  assert.equal(call.body.ratio, 'adaptive');
  assert.deepEqual(call.body.content.map(c => c.role || c.type), ['text', 'first_frame']);
  assert.equal(remote.perMillion, 28);
  const d = await checkVideo(by('volcengine'), remote, { key: KEY, fetch: fake(reply({ status: 'succeeded', content: { video_url: 'https://cdn/x.mp4' }, usage: { completion_tokens: 100000 } })) });
  assert.deepEqual([d.state, d.cost], ['done', { amount: 2.8, currency: 'CNY' }]);
});

test('谷歌：key 放在头里不进地址；首帧用标记；视频可能直接在回答里', async () => {
  const { remote, call } = await submit('google', job({ frames: [img(1)] }));
  assert.ok(!call.url.includes(KEY) && call.headers['x-goog-api-key'] === KEY);
  assert.match(call.body.input.at(-1).text, /^<FIRST_FRAME>\n走路$/);
  assert.equal(call.body.generation_config.video_config.task, 'image_to_video');
  const d = await checkVideo(by('google'), remote, { key: KEY, fetch: fake(reply({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', data: 'QUJD' }] }] })) });
  assert.deepEqual([d.state, d.b64], ['done', 'QUJD']);
});

test('fal：文生、图生是两个地址；做完再问一次结果', async () => {
  const ans = { request_id: 'r', status_url: 'https://queue.fal.run/s', response_url: 'https://queue.fal.run/r' };
  const a = await submit('fal', job(), ans), b = await submit('fal', job({ frames: [img(1), img(2)] }), ans);
  assert.match(a.call.url, /text-to-video$/); assert.equal(a.call.body.aspect_ratio, '16:9');
  assert.match(b.call.url, /image-to-video$/); assert.ok(b.call.body.image_url && b.call.body.end_image_url && !b.call.body.aspect_ratio);
  const f = fake(reply({ status: 'COMPLETED' }), reply({ video: { url: 'https://cdn/x.mp4' } }));
  assert.equal((await checkVideo(by('fal'), a.remote, { key: KEY, fetch: f })).url, 'https://cdn/x.mp4');
  assert.deepEqual(f.calls.map(c => c.url), ['https://queue.fal.run/s', 'https://queue.fal.run/r']);
});

test('交单出错：分清「肯定没交成」和「说不准」；问状态出错：分清能不能再问', async () => {
  const p = by('openrouter'), m = videoModels(p)[0];
  const sent = async a => { try { await submitVideo(p, m, job(), { key: KEY, fetch: fake(a) }); } catch (e) { return e.sent; } };
  const net = code => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
  assert.equal(await sent(reply({ error: { message: 'no credits' } }, 402)), 'no');
  assert.equal(await sent(net('ECONNREFUSED')), 'no');
  assert.equal(await sent(net('ECONNRESET')), 'maybe');
  assert.equal(await sent(reply('oops', 502)), 'maybe');
  assert.equal(await sent(reply({ ok: 1 })), 'maybe', '收下了但没给单号');
  const retry = async a => { try { await checkVideo(p, { id: 'x' }, { key: KEY, fetch: fake(a) }); } catch (e) { return !!e.retry; } };
  assert.deepEqual([await retry(net('ECONNRESET')), await retry(reply('x', 503)), await retry(reply({}, 401)), await retry(reply({}, 404))], [true, true, false, false]);
});

test('报价按秒算；不收的组合先说', () => {
  const p = by('openrouter'), veo = videoModels(p).find(m => m.id === 'google/veo-3.1-fast');
  const q = quoteVideo(p, veo, job({ duration: 8 }));
  assert.deepEqual([q.kind, q.total, q.currency, q.approx], ['video', 0.8, 'USD', true]);
  assert.equal(quoteVideo(p, veo, job({ duration: 8, audio: false })).total, 0.64);
  assert.equal(quoteVideo(p, { ...veo, price: undefined }, job()).known, false);
  // Seedance：1280×720×24×5/1024 = 108000 token
  assert.equal(quoteVideo(by('volcengine'), videoModels(by('volcengine'))[0], job()).total, 3.024);
  assert.match(videoProblem(p, veo, job({ duration: 5 })), /不能做 5 秒，能选：4、6、8/);
  assert.match(videoProblem(p, veo, job({ duration: 4, refs: [img(1)] })), /不支持参考图/);
  assert.match(videoProblem(p, videoModels(p)[0], job({ frames: [img(1)], refs: [img(2)] })), /不能一起用/);
  const gen = videoModels(p).find(m => m.id === 'runway/gen-4.5');
  assert.match(videoProblem(p, gen, job({ audio: false, frames: [img(1), img(2)] })), /只支持首帧/);
});

test('下载：key 只给那一家自己的地址，跳到别处、存视频的网站都不带', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-save-')), out = path.join(dir, 'x');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const p = by('openrouter'), go = async (url, ...a) => { const f = fake(...a); await saveVideo(p, { url }, out, { key: KEY, fetch: f }); return f.calls.map(c => !!c.headers.Authorization); };
  assert.deepEqual(await go('https://openrouter.ai/v', reply('', 302, { location: 'https://cdn.example/x' }), reply('VID')), [true, false]);
  assert.equal(fs.readFileSync(out, 'utf8'), 'VID');
  assert.deepEqual(await go('https://eu.openrouter.ai/v', reply('VID')), [true]);
  assert.deepEqual(await go('https://notopenrouter.ai/v', reply('VID')), [false]);
  assert.deepEqual(await go('http://eu.openrouter.ai/v', reply('VID')), [false]);
  await assert.rejects(go('https://cdn.example/x', reply('no', 403)), /下载失败（403）/);
});
