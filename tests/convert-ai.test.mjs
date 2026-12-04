// 转换配方第二期：AI 改图那一步（即梦先报价再出；本机 ComfyUI 图生图）、这次换参考图、中间图、沿用 AI 结果、只重跑本机步骤，
// 和出图命令 tools/draw.mjs --convert。即梦用假的 CLI（tests/fixtures/fake-dreamina.mjs），ComfyUI 用这里起的假服务，不出真图、不花积分。
// 转像素那一步要可选的 look.py 和 Python（Pillow + NumPy）：本机没有时，结果会记成「本机步骤没成功」，断言跟着换。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { startServer, ROOT, FIXTURE, waitFor } from './helpers.mjs';
import { normSteps, aiStepOf, nearRatio } from '../app/convert.mjs';
import { findLookPy } from '../app/pixel.mjs';

const CONVERT = 'convert__pixel';
const PY = process.env.RECIPE_PYTHON || 'python';
const LOOK = findLookPy().path;
const pyOk = (() => { try { execFileSync(PY, ['-c', 'import numpy, PIL'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const CAN_PIXEL = !!LOOK && pyOk;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'convert-ai-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// 一张 128×160 的「像素风」小人（每格 8 像素、3 种颜色、绿底）：不靠 Python，自己编 PNG
function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function png(w, h, px) {
  const chunk = (type, data) => { const t = Buffer.from(type), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = px(x, y); raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3); }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const SPRITE = path.join(tmp, 'sprite.png');
fs.writeFileSync(SPRITE, png(128, 160, (x, y) => { const cx = x >> 3, cy = y >> 3; return cx >= 4 && cx < 12 && cy >= 3 && cy < 17 ? (cx === 4 || cx === 11 ? [30, 30, 40] : [220, 80, 60]) : [67, 117, 95]; }));
const TINY = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'); // 1×1：按 8 像素一格缩不了，转像素一定出错

// ---- 假的 ComfyUI：/system_stats、/object_info、/upload/image、/prompt、/history、/view；不接 websocket（draw.mjs 照样靠 /history 拿图）----
async function fakeComfy(outPng) {
  const st = { prompts: [], uploads: 0 };
  const srv = http.createServer(async (req, res) => {
    const send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    let body = ''; for await (const c of req) body += c;
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    if (req.url === '/object_info') return send({ KSampler: { input: { required: { sampler_name: [['euler', 'euler_ancestral']] } } } });
    if (req.url.startsWith('/upload/image')) { st.uploads++; return send({ name: `up${st.uploads}.png` }); }
    if (req.method === 'POST' && req.url === '/prompt') { const id = 'p' + (st.prompts.length + 1); st.prompts.push({ id, graph: JSON.parse(body).prompt }); return send({ prompt_id: id }); }
    if (req.url.startsWith('/history/')) { const id = req.url.slice(9); return send({ [id]: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } }); }
    if (req.url.startsWith('/history') || req.url === '/queue') return send({});
    if (req.url.startsWith('/view')) { res.setHeader('content-type', 'image/png'); return res.end(fs.readFileSync(outPng)); }
    res.statusCode = 404; send({ error: 'not found' });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { st, url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}

// 一套测试环境：临时 quick、设置文件（lookPy 能改）、假即梦
function envFor(name, extra = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, name + '-'));
  const settings = path.join(dir, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ lookPy: LOOK || path.join('no', 'such', 'look.py') }));
  return { dir, settings, env: { RECIPE_QUICK: path.join(dir, 'quick'), RECIPE_SETTINGS: settings, RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'),
    FAKE_JIMENG_STATE: path.join(dir, 'jimeng.jsonl'), FAKE_JIMENG_IMAGE: SPRITE, RECIPE_JIMENG_POLL_MS: '10', RECIPE_COMFY_DETECT: '0', RECIPE_LOOK_PY: '', ...extra } };
}
const jimengCalls = e => { try { return fs.readFileSync(e.env.FAKE_JIMENG_STATE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l).cmd); } catch { return []; } };
const readRecipe = (data, id = CONVERT) => JSON.parse(fs.readFileSync(path.join(data, 'recipes', id, 'recipe.json'), 'utf8'));
// 给 fixture 的转换配方加一版：AI 改图（即梦，风格卡的参考图）→ 转像素
function addAiVersion(data, steps) {
  const p = path.join(data, 'recipes', CONVERT, 'recipe.json'), r = JSON.parse(fs.readFileSync(p, 'utf8'));
  const id = 'v' + (r.versions.length + 1);
  r.versions.push({ id, date: '2026-11-30', basedOn: r.versions.at(-1).id, summary: 'AI', steps });
  fs.writeFileSync(p, JSON.stringify(r, null, 2));
  return id;
}
const JIMENG_STEPS = [{ type: 'ai', model: 'jimeng', prompt: '把图1改成像素风小人', refs: 'style' }, { type: 'pixel', cell: 8, colors: 4, cutBg: true }];
const waitJob = (s, id) => waitFor(async () => (await s.api('GET', '/api/draw/jobs/' + id)).json, { until: j => j.state !== 'running', what: '出图任务', detail: s.log });

test('AI 改图的做法：要写模型和提示词，即梦不带强度，本地模型强度默认 0.55；只能是第一步；原图宽高认成最近的比例', () => {
  assert.deepEqual(normSteps([{ type: 'ai', model: 'jimeng', prompt: 'x', denoise: 0.3 }]), [{ type: 'ai', model: 'jimeng', prompt: 'x', refs: 'style' }]);
  assert.deepEqual(normSteps([{ type: 'ai', model: 'noobai-xl-1.1', prompt: 'x', refs: [] }])[0], { type: 'ai', model: 'noobai-xl-1.1', prompt: 'x', denoise: 0.55, refs: [] });
  assert.throws(() => normSteps([{ type: 'ai', prompt: 'x' }]), /模型/);
  assert.throws(() => normSteps([{ type: 'ai', model: 'jimeng' }]), /提示词/);
  assert.throws(() => normSteps([{ type: 'ai', model: 'noobai-xl-1.1', prompt: 'x', denoise: 2 }]), /0\.05～1/);
  assert.throws(() => normSteps([{ type: 'pixel' }, { type: 'ai', model: 'jimeng', prompt: 'x' }]), /只能是第一步/);
  assert.equal(aiStepOf(normSteps(JIMENG_STEPS)).model, 'jimeng');
  assert.equal(nearRatio([1024, 1365]), '3:4');
  assert.equal(nearRatio([1920, 1080]), '16:9');
});

test('出图命令 --convert：只有本机步骤的直接转，结果记进转换配方，--out 另复制一份，出图记录写着是哪个配方', () => {
  const e = envFor('cli-local');
  const data = path.join(e.dir, 'data');
  fs.cpSync(FIXTURE, data, { recursive: true });
  const out = path.join(e.dir, 'out');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '--convert', CONVERT, '--input', SPRITE, '--out', out, '--from', '游戏项目', '--json'],
    { encoding: 'utf8', env: { ...process.env, RECIPE_DATA: data, ...e.env } });
  const res = JSON.parse(r.stdout.trim().split('\n').pop());
  if (!CAN_PIXEL) { assert.equal(r.status, 1); assert.match(res.error, /look\.py|Python/); return; }
  assert.equal(r.status, 0, r.stderr);
  assert.equal(res.recipe, CONVERT);
  assert.match(res.run.file, /^outputs\/v1\/[0-9a-f]{8}-1\.png$/);
  assert.deepEqual(res.run.steps[0].pixel.size, [16, 20]);
  assert.ok(fs.existsSync(res.files[0]) && res.files[0].startsWith(out), '--out 另复制了一份');
  const rec = readRecipe(data);
  assert.deepEqual(rec.sources[res.run.source].from, { project: '游戏项目' }, '记下是哪个项目送来的');
  assert.equal(rec.runs.at(-1).id, res.run.id);
  assert.ok(!fs.existsSync(path.join(e.env.RECIPE_QUICK, 'log.jsonl')), '出图记录不再写 tmp/quick');
  const log = fs.readFileSync(path.join(data, 'drafts', 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).at(-1);
  assert.equal(log.convert, `${CONVERT}@v1`);
  assert.equal(log.status, 'done');
  // 没写 --input、配方不是转换配方
  const bad = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '--convert', CONVERT], { encoding: 'utf8', env: { ...process.env, RECIPE_DATA: data, ...e.env } });
  assert.match(bad.stderr, /--input/);
  const notConv = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '--convert', 'silver-blue__painterly-splash__jimeng', '--input', SPRITE], { encoding: 'utf8', env: { ...process.env, RECIPE_DATA: data, ...e.env } });
  assert.match(notConv.stderr, /不是转换配方/);
});

test('出图命令 --convert 带即梦：不写 --max-credits 只报价（退出码 10，原图是图1、风格卡的参考图接在后面）；--resume 接着出，中间图进 _steps', () => {
  const e = envFor('cli-jimeng');
  const data = path.join(e.dir, 'data');
  fs.cpSync(FIXTURE, data, { recursive: true });
  const v = addAiVersion(data, JIMENG_STEPS);
  const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...a, '--json'], { encoding: 'utf8', env: { ...process.env, RECIPE_DATA: data, ...e.env } });
  const q = run('--convert', CONVERT, '--input', SPRITE);
  assert.equal(q.status, 10, q.stderr);
  const quote = JSON.parse(q.stdout.trim().split('\n').pop());
  assert.equal(quote.quote.credits, 6);
  assert.equal(quote.quote.ratio, '3:4', '比例按原图（128×160）');
  assert.equal(jimengCalls(e).filter(c => c === 'resource upload').length, 3, '原图 + 风格卡的 2 张参考图');
  assert.ok(!jimengCalls(e).includes('node run'), '报价不出图');
  assert.equal(readRecipe(data).runs.length, 1, '报价不记出图');
  const done = run('--resume', quote.resume, '--max-credits', '6');
  assert.equal(done.status, 0, done.stderr);
  const res = JSON.parse(done.stdout.trim().split('\n').pop());
  assert.equal(res.run.version, v);
  assert.equal(res.run.steps[0].type, 'ai');
  assert.match(res.run.steps[0].file, new RegExp(`^outputs/${v}/_steps/[0-9a-f]{8}-1-ai\\.png$`));
  assert.ok(fs.existsSync(path.join(data, 'recipes', CONVERT, res.run.steps[0].file)));
  if (CAN_PIXEL) { assert.ok(!res.run.failed); assert.match(res.run.file, new RegExp(`^outputs/${v}/[0-9a-f]{8}-1\\.png$`)); assert.deepEqual(res.run.steps[1].pixel.size, [16, 20]); }
  else { assert.ok(res.run.failed); assert.equal(res.run.file, res.run.steps[0].file, '本机步骤出错：先指着中间图'); }
  assert.deepEqual(fs.readdirSync(path.join(e.env.RECIPE_QUICK)).filter(f => /^\d{4}-/.test(f)).flatMap(d => fs.readdirSync(path.join(e.env.RECIPE_QUICK, d))), [], 'tmp/quick 不留');
});

test('页面：即梦先报价、按同意的积分出；这次换参考图记在结果上；新版本只改本机步骤时沿用 AI 结果（不再调即梦）；读库不把 _steps 当出图', async () => {
  const e = envFor('srv-jimeng');
  const s = await startServer(e.env);
  try {
    const v = addAiVersion(s.data, JIMENG_STEPS);
    const src = await s.api('POST', `/api/recipes/${CONVERT}/sources`, { filename: 'sprite.png', dataBase64: fs.readFileSync(SPRITE).toString('base64') });
    const key = src.json.key;
    const url = `/api/recipes/${CONVERT}/convert`;
    assert.match((await s.api('POST', url, { source: key })).json.error, /先报价/);
    const q = await s.api('POST', url, { source: key, quote: true });
    assert.equal(q.status, 200, q.text);
    const qj = await waitJob(s, q.json.job);
    assert.equal(qj.state, 'quote', JSON.stringify(qj));
    assert.equal(qj.result.quote.credits, 6);
    const d = await s.api('POST', url, { resume: qj.result.resume, maxCredits: 6 });
    const dj = await waitJob(s, d.json.job);
    assert.equal(dj.state, 'done', JSON.stringify(dj));
    const first = dj.result.run;
    assert.equal(first.source, key);
    assert.equal(first.version, v);
    assert.ok(first.steps[0].file.includes('/_steps/'));
    let lib = (await s.api('GET', '/api/library')).json;
    let rec = lib.recipes.find(x => x.id === CONVERT);
    assert.equal(rec.runs.length, 2, '读库没把 _steps 里的中间图记成出图');
    // 这次换参考图：只传原图 + 角色卡那一张，结果上记着
    const ref = 'characters/Cirra/refs/01-daily/cirra_daily_halfbody.png';
    const uploadsBefore = jimengCalls(e).filter(c => c === 'resource upload').length;
    const q2 = await waitJob(s, (await s.api('POST', url, { source: key, quote: true, refs: [ref] })).json.job);
    assert.equal(q2.state, 'quote');
    const d2 = await waitJob(s, (await s.api('POST', url, { resume: q2.result.resume, maxCredits: 6 })).json.job);
    assert.deepEqual(d2.result.run.refs, [ref]);
    assert.ok(jimengCalls(e).filter(c => c === 'resource upload').length - uploadsBefore <= 1, '原图传过了，只多传角色卡那一张');
    assert.match((await s.api('POST', url, { source: key, quote: true, refs: ['characters/nope.png'] })).json.error, /找不到参考图/);
    // 新的一版只改了本机步骤：沿用第一次的 AI 结果，不再调即梦
    const v2 = await s.api('POST', `/api/recipes/${CONVERT}/versions`, { basedOn: v, steps: [JIMENG_STEPS[0], { type: 'pixel', cell: 8, colors: 3, cutBg: true }] });
    assert.equal(v2.json.created, true);
    const creates = jimengCalls(e).filter(c => c === 'node create image').length;
    const rj = await waitJob(s, (await s.api('POST', url, { source: key, reuse: true })).json.job);
    assert.equal(rj.state, 'done', JSON.stringify(rj));
    assert.deepEqual(rj.result.run.reused, { run: first.id }, '换过参考图的那次不算');
    assert.equal(rj.result.run.steps[0].file, first.steps[0].file, '用的就是那张中间图');
    assert.equal(rj.result.run.version, v2.json.version);
    assert.equal(jimengCalls(e).filter(c => c === 'node create image').length, creates, '没再调即梦');
    // AI 那一步改了：没有能沿用的
    await s.api('POST', `/api/recipes/${CONVERT}/versions`, { steps: [{ ...JIMENG_STEPS[0], prompt: '别的提示词' }, JIMENG_STEPS[1]] });
    assert.match((await s.api('POST', url, { source: key, reuse: true })).json.error, /没有能沿用/);
    rec = readRecipe(s.data);
    assert.equal(rec.runs.filter(x => x.source === key).length, CAN_PIXEL ? 3 : 2); // 没有 look.py 时转像素那一步失败，不多出结果
  } finally { await s.stop(); }
});

test('页面：本机 ComfyUI 图生图（原图 + 强度）；后面的转像素出错时记下来，中间图留着，「重试」只重跑本机步骤', async () => {
  const comfy = await fakeComfy(TINY); // ComfyUI「出」一张 1×1 的图：按 8 像素一格缩不了，转像素一定出错
  const e = envFor('srv-comfy');
  const s = await startServer(e.env);
  try {
    // 数据文件夹里放一份档案，ComfyUI 地址指向假服务（不碰本机的 ComfyUI）
    const prof = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', 'noobai-xl-1.1-pixel-lora.json'), 'utf8'));
    fs.mkdirSync(path.join(s.data, 'models'), { recursive: true });
    fs.writeFileSync(path.join(s.data, 'models', 'noobai-xl-1.1-pixel-lora.json'), JSON.stringify({ ...prof, comfy: { ...prof.comfy, url: comfy.url } }));
    const c = await s.api('POST', '/api/converts', { name: 'AI 像素', slug: 'ai-pixel', template: 'pixel-ai-noobai' });
    assert.equal(c.status, 200, c.text);
    const id = c.json.id;
    const src = await s.api('POST', `/api/recipes/${id}/sources`, { filename: 'sprite.png', dataBase64: fs.readFileSync(SPRITE).toString('base64') });
    const j = await waitJob(s, (await s.api('POST', `/api/recipes/${id}/convert`, { source: src.json.key })).json.job);
    assert.equal(j.state, 'done', JSON.stringify(j));
    const g = comfy.st.prompts.at(-1).graph;
    const ks = Object.values(g).find(n => n.class_type === 'KSampler');
    assert.equal(ks.inputs.denoise, 0.5, '强度照做法');
    assert.match(Object.values(g).find(n => n.class_type === 'LoadImage').inputs.image, /^up\d+\.png$/, '原图传上去接 LoadImage');
    assert.match(Object.values(g).find(n => n.class_type === 'CLIPTextEncode').inputs.text, /^pixelart, pixel/);
    const run = j.result.run;
    assert.equal(run.steps[0].type, 'ai');
    assert.equal(run.steps[0].workflow, 'sdxl-i2i', '通用的 SDXL 图生图（以前叫 noobai-xl-1.1-pixel-lora-i2i）');
    // 像素 LoRA 由方案接进去（以前写死在工作流里）：强度 0.6（方案里的），模型和文本编码都过它；记进出图记录
    const lora = Object.entries(g).find(([, n]) => n.class_type === 'LoraLoader');
    assert.ok(lora, '提交给 ComfyUI 的图里有 LoRA');
    assert.deepEqual([lora[1].inputs.lora_name, lora[1].inputs.strength_model, lora[1].inputs.strength_clip], ['illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', 0.6, 0.6]);
    assert.deepEqual(ks.inputs.model, [lora[0], 0]);
    assert.deepEqual(run.steps[0].loras, [{ file: 'pixel-art-xl-1.5', name: 'illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', strength: 0.6 }]);
    assert.ok(run.failed, '转像素没成功');
    assert.equal(run.failed.step, 1);
    assert.equal(run.file, run.steps[0].file);
    assert.ok(fs.existsSync(path.join(s.data, 'recipes', id, run.steps[0].file)));
    const promptsBefore = comfy.st.prompts.length;
    const retry = await s.api('POST', `/api/recipes/${id}/runs/${run.id}/retry`);
    assert.notEqual(retry.status, 200, '1×1 的图还是转不了');
    assert.equal(comfy.st.prompts.length, promptsBefore, '重试不再调 ComfyUI');
    assert.match((await s.api('POST', `/api/recipes/${CONVERT}/runs/r1/retry`)).json.error, /没出错/);
    // 换成转得了的中间图（像用户修好了 look.py 那样），重试就成了正常的结果
    if (CAN_PIXEL) {
      fs.copyFileSync(SPRITE, path.join(s.data, 'recipes', id, run.steps[0].file));
      const ok = await s.api('POST', `/api/recipes/${id}/runs/${run.id}/retry`);
      assert.equal(ok.status, 200, ok.text);
      assert.ok(!ok.json.failed);
      assert.match(ok.json.file, /^outputs\/v1\/[0-9a-f]{8}-1\.png$/);
      assert.equal(ok.json.steps[1].type, 'pixel');
      assert.equal(ok.json.steps[0].file, run.steps[0].file, '中间图还记着');
    }
  } finally { await s.stop(); comfy.close(); }
});
