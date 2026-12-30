// 在线 3D 模型接口的几种「说法」（app/model3d-providers.mjs）：请求长什么样、回答怎么读、报价、交没交成。假 fetch，不连网
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODEL3D_PROTOCOLS, checkModel, defaultTexture, find3d, item3d, models3d, price3d, problem3d, quote3d, saveModel, submitModel, texturesOf, viewsFor } from '../app/model3d-providers.mjs';
import { findModel, listProviders } from '../app/providers.mjs';
import { DEFAULTS } from '../app/datadir.mjs';

const KEY = 'secret-key-1', providers = listProviders(DEFAULTS), by = id => providers.find(p => p.id === id);
const img = n => ({ data: Buffer.from('img' + n), mime: 'image/png' });
const job = x => { const refs = x?.refs || []; return { prompt: '小木屋', texture: 'standard', refs, views: viewsFor(refs.length) || [], ...x }; };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const fake = (...answers) => { const calls = []; const f = async (url, o = {}) => { calls.push({ url: String(url), headers: o.headers || {}, body: typeof o.body === 'string' ? JSON.parse(o.body) : o.body }); const a = answers.shift(); if (a instanceof Error) throw a; return a; }; return Object.assign(f, { calls }); };
const send = async (ref, j, ...answers) => { const { provider: p, model: m } = find3d(providers, ref), f = fake(...answers); return { remote: await submitModel(p, m, job(j), { key: KEY, fetch: f }), calls: f.calls }; };
const fails = async (ref, j, ...answers) => { try { await send(ref, j, ...answers); } catch (e) { return e; } assert.fail('应该出错'); };
const upload = t => reply({ code: 0, data: { file_token: t } }), created = id => reply({ code: 0, data: { task_id: id, status: 'queued' } });

test('默认档案：Tripo、Tripo 会员、Meshy、fal 都有；每个模型写全了，每一档贴图都报得出价', () => {
  assert.deepEqual(providers.filter(p => models3d(p).length).map(p => p.id).sort(), ['fal', 'meshy', 'tripo', 'tripo-studio']);
  for (const p of providers) for (const m of models3d(p)) {
    const at = `${p.id}:${m.id}`;
    assert.ok(MODEL3D_PROTOCOLS[p.modelProtocol], at);
    assert.ok(['named', 'ordered', 'any'].includes(m.views) && texturesOf(m).includes(defaultTexture(m)), at);
    assert.equal(texturesOf(m).length, Object.keys(m.textures).length, at + ' 有不认识的贴图档');
    for (const texture of texturesOf(m)) for (const refs of [[1], ...(m.text ? [[]] : [])]) {
      assert.equal(problem3d(p, m, job({ refs, texture })), '', at);
      const q = quote3d(p, m, job({ refs, texture }));
      assert.ok(q.known && q.total > 0 && q.total < (q.currency === '积分' ? 200 : 3), at);
    }
    assert.ok(price3d(m).low > 0);
    assert.equal(item3d(p, m).media, '3d');
  }
  assert.equal(findModel(providers, 'tripo:whatever'), null, '只做 3D 的不当成出图接口');
});

test('Tripo：图片先上传，一张、几张、纯文字是三个地址；几张图各写明是哪一面', async () => {
  let { remote, calls } = await send('tripo:v3.5-20261108', { refs: [img(1)], faces: 5000 }, upload('t1'), created('a'));
  assert.deepEqual(remote, { id: 'a' });
  assert.equal(calls[0].url, 'https://openapi.tripo3d.ai/v3/files');
  assert.ok(calls[0].body.get('file').size > 0);
  assert.equal(calls[1].url, 'https://openapi.tripo3d.ai/v3/generation/image-to-model');
  assert.deepEqual(calls[1].body, { model: 'v3.5-20261108', texture: true, pbr: true, texture_quality: 'standard', face_limit: 5000, input: 't1' });
  assert.equal(calls[1].headers.Authorization, 'Bearer ' + KEY);
  ({ calls } = await send('tripo:v3.5-20261108', { refs: [img(1), img(2)], views: ['back', 'front'] }, upload('b'), upload('f'), created('a')));
  assert.match(calls[2].url, /multiview-to-model$/);
  assert.deepEqual(calls[2].body.inputs, [{ front: 'f' }, { back: 'b' }]);
  ({ calls } = await send('tripo:v3.5-20261108', { texture: 'none' }, created('a')));
  assert.match(calls[0].url, /text-to-model$/);
  assert.deepEqual([calls[0].body.prompt, calls[0].body.texture, calls[0].body.pbr], ['小木屋', false, false]);
});

test('Tripo：排队、做好、失败怎么读；花了多少照回答', async () => {
  const ask = d => checkModel(by('tripo'), { id: 'a' }, { key: KEY, fetch: fake(reply({ code: 0, data: d })) });
  assert.equal((await ask({ status: 'queued' })).state, 'queued');
  assert.equal((await ask({ status: 'running', progress: 40 })).progress, 0.4);
  const ok = await ask({ status: 'success', progress: 100, cost_amount: '0.40', currency: 'USD', output: { model_url: 'https://cdn.example/m.glb', rendered_image_url: 'https://cdn.example/m.webp' } });
  assert.deepEqual([ok.state, ok.url, ok.preview, ok.cost], ['done', 'https://cdn.example/m.glb', 'https://cdn.example/m.webp', { amount: 0.4, currency: 'USD' }]);
  const bad = await ask({ status: 'failed', error_message: 'bad image' });
  assert.deepEqual([bad.state, bad.error], ['failed', 'bad image']);
});

test('交没交成：上传失败、那家说不收算没交成；发出去没回答算说不准', async () => {
  const one = { refs: [img(1)] }, id = 'tripo:v3.5-20261108';
  assert.equal((await fails(id, one, reply({ code: 1, message: 'bad file' }, 400))).sent, 'no');
  assert.equal((await fails(id, one, new Error('reset'))).sent, 'no');
  const poor = await fails(id, one, upload('t'), reply({ code: 2010, message: 'not enough credit' }));
  assert.deepEqual([poor.sent, /not enough credit/.test(poor.message)], ['no', true]);
  assert.equal((await fails(id, one, upload('t'), reply({ code: 1, message: 'no' }, 403))).sent, 'no');
  assert.equal((await fails(id, one, upload('t'), reply({}, 502))).sent, 'maybe');
  assert.equal((await fails(id, one, upload('t'), new Error('reset'))).sent, 'maybe');
});

test('Meshy：一张、几张、纯文字；按积分报价并折算；实际积分从回答里读', async () => {
  const id = 'meshy:meshy-7.5';
  let { remote, calls } = await send(id, { refs: [img(1)], texture: 'detailed', faces: 9000 }, reply({ id: 'm1', status: 'PENDING' }, 202));
  assert.match(calls[0].url, /openapi\/v2\/image-to-3d$/);
  assert.deepEqual({ ...calls[0].body, image_url: calls[0].body.image_url.slice(0, 22) }, { ai_model: 'meshy-7.5', target_formats: ['glb'], should_texture: true, texture_model: 'meshy-7', enable_pbr: true, texture_resolution: '4k', should_remesh: true, target_polycount: 9000, image_url: 'data:image/png;base64,' });
  assert.equal(remote.perCredit, 0.02);
  ({ calls } = await send(id, { refs: [img(1), img(2)], views: ['left', 'front'] }, reply({ result: 'm2' })));
  assert.match(calls[0].url, /multi-image-to-3d$/);
  assert.equal(Buffer.from(calls[0].body.image_urls[0].split(',')[1], 'base64').toString(), 'img2', '正面排第一张');
  ({ calls } = await send(id, { texture: 'none' }, reply({ id: 'm3' })));
  assert.deepEqual(calls[0].body, { ai_model: 'meshy-7.5', target_formats: ['glb'], should_texture: false, prompt: '小木屋' });
  const { provider: p, model: m } = find3d(providers, id), q = quote3d(p, m, job({ texture: 'extreme' }));
  assert.deepEqual([q.credits, q.total], [35, 0.7]);
  assert.match(q.note, /35 积分/);
  const s = await checkModel(p, remote, { key: KEY, fetch: fake(reply({ status: 'SUCCEEDED', progress: 100, consumed_credits: 30, output: { model_urls: { glb: 'https://x.example/a.glb' }, thumbnail_url: 'https://x.example/a.png' } })) });
  assert.deepEqual([s.state, s.url, s.preview, s.cost.amount, s.cost.credits], ['done', 'https://x.example/a.glb', 'https://x.example/a.png', 0.6, 30]);
  assert.equal((await checkModel(p, remote, { key: KEY, fetch: fake(reply({ status: 'FAILED', task_error: { message: 'too dark' } })) })).error, 'too dark');
});

test('fal：每个模型的参数名照档案；排队、取结果；几张图的写法各不相同', async () => {
  const q = { request_id: 'r', status_url: 'https://queue.fal.run/s', response_url: 'https://queue.fal.run/r' };
  let { remote, calls } = await send('fal:tripo3d/h3.5', { refs: [img(1)], faces: 2000 }, reply(q));
  assert.equal(calls[0].url, 'https://queue.fal.run/tripo3d/h3.5/image-to-3d');
  assert.ok(calls[0].body.image_url && calls[0].body.face_limit === 2000 && !('prompt' in calls[0].body));
  assert.equal(calls[0].headers.Authorization, 'Key ' + KEY);
  ({ calls } = await send('fal:tripo3d/h3.5', { refs: [img(1), img(2)] }, reply(q)));
  assert.match(calls[0].url, /multiview-to-3d$/); assert.equal(calls[0].body.image_urls.length, 2);
  ({ calls } = await send('fal:hunyuan-3d/v3.6', { refs: [img(1), img(2)], views: ['front', 'back'], texture: 'extreme' }, reply(q)));
  assert.deepEqual([calls[0].body.generate_type, calls[0].body.texture_resolution, calls[0].body.view_images[0].view], ['Normal', '8k', 'back']);
  ({ calls } = await send('fal:fal-ai/hyper3d/rodin/v2.5', { refs: [img(1)], views: [] }, reply(q)));
  assert.deepEqual([calls[0].body.prompt, calls[0].body.image_urls.length, calls[0].body.material], ['小木屋', 1, 'PBR']);
  const f = fake(reply({ status: 'COMPLETED' }), reply({ model_mesh: { url: 'https://v.example/a.glb' }, rendered_image: { url: 'https://v.example/a.png' } }));
  const s = await checkModel(by('fal'), remote, { key: KEY, fetch: f });
  assert.deepEqual([s.state, s.url, s.preview, f.calls[1].url], ['done', 'https://v.example/a.glb', 'https://v.example/a.png', q.response_url]);
});

test('不收的先说：没图没字、只收图片、哪一面、面数、贴图；有图时说明文字不发送', () => {
  const of = (ref, x) => { const { provider: p, model: m } = find3d(providers, ref); return problem3d(p, m, job(x)); };
  const T = 'tripo:v3.5-20261108', two = [1, 2];
  assert.match(of(T, { prompt: ' ' }), /图片或文字/);
  assert.match(of('fal:hunyuan-3d/v3.6', {}), /需要图片/);
  assert.match(of('meshy:meshy-7.5', { prompt: '长'.repeat(801) }), /800/);
  assert.match(of(T, { refs: [1, 2, 3, 4, 5] }), /最多 4 张/);
  assert.match(of(T, { refs: two, views: ['left', 'back'] }), /正面/);
  assert.match(of(T, { refs: two, views: ['front', 'front'] }), /不同的面/);
  assert.equal(of(T, { refs: two, views: ['front', 'back'] }), '');
  assert.match(of('fal:tripo3d/h3.5', { refs: two, views: ['front', 'back'] }), /不能缺/);
  assert.match(of('tripo:P1-20260311', { faces: 50000 }), /50～20000/);
  assert.match(of('fal:fal-ai/hyper3d/rodin/v2.5', { faces: 5000 }), /不支持指定面数/);
  assert.match(of('tripo:P1-20260311', { texture: 'extreme' }), /没有这一档/);
  const { provider: p, model: m } = find3d(providers, T);
  assert.match(quote3d(p, m, job({ refs: [1] })).note, /不会发送/);
  assert.doesNotMatch(quote3d(p, m, job({})).note, /不会发送/);
});

test('下载：key 不发给存文件的网站', async () => {
  const file = path.join(os.tmpdir(), `m3d-${process.pid}.glb`), f = fake(new Response('glTFxxxx'));
  try { await saveModel(by('tripo'), { url: 'https://cdn.example/m.glb' }, file, { key: KEY, fetch: f }); assert.deepEqual(f.calls[0].headers, {}); assert.equal(fs.readFileSync(file, 'utf8'), 'glTFxxxx'); } finally { fs.rmSync(file, { force: true }); }
});
