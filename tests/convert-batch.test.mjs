// 转换配方第三期：批量重转（本机直接跑、ComfyUI 排队、即梦先合计报价再出）、转换配方的 AI 盲评（原图和结果成对看）。
// 即梦用假的 CLI，ComfyUI 用这里起的假服务，不出真图、不花积分。转像素要可选的 look.py + Python，没有时断言跟着换
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { startServer, ROOT, FIXTURE, waitFor } from './helpers.mjs';
import { findLookPy } from '../app/pixel.mjs';

const CONVERT = 'convert__pixel', TINY_KEY = '3bd00db7';
const PY = process.env.RECIPE_PYTHON || 'python';
const CAN_PIXEL = !!findLookPy().path && (() => { try { execFileSync(PY, ['-c', 'import numpy, PIL'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'convert-batch-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

// 两张 128×160 的「像素风」小人（颜色不同，内容不同）：自己编 PNG，不靠 Python
function crc32(buf) { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; }
function png(w, h, px) {
  const chunk = (type, data) => { const t = Buffer.from(type), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(px(x, y), y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const sprite = body => png(128, 160, (x, y) => { const cx = x >> 3, cy = y >> 3; return cx >= 4 && cx < 12 && cy >= 3 && cy < 17 ? (cx === 4 || cx === 11 ? [30, 30, 40] : body) : [67, 117, 95]; });
const SPRITE_A = path.join(tmp, 'a.png'), SPRITE_B = path.join(tmp, 'b.png');
fs.writeFileSync(SPRITE_A, sprite([220, 80, 60]));
fs.writeFileSync(SPRITE_B, sprite([60, 120, 220]));

function envFor(name) {
  const dir = fs.mkdtempSync(path.join(tmp, name + '-'));
  const settings = path.join(dir, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({}));
  return { RECIPE_QUICK: path.join(dir, 'quick'), RECIPE_SETTINGS: settings, RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'),
    FAKE_JIMENG_STATE: path.join(dir, 'jimeng.jsonl'), FAKE_JIMENG_IMAGE: SPRITE_A, RECIPE_JIMENG_POLL_MS: '10', RECIPE_COMFY_DETECT: '0' };
}
const calls = env => { try { return fs.readFileSync(env.FAKE_JIMENG_STATE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l).cmd); } catch { return []; } };
const addVersion = (data, steps) => {
  const p = path.join(data, 'recipes', CONVERT, 'recipe.json'), r = JSON.parse(fs.readFileSync(p, 'utf8'));
  const id = 'v' + (r.versions.length + 1);
  r.versions.push({ id, date: '2026-11-30', basedOn: r.versions.at(-1).id, summary: '', steps });
  fs.writeFileSync(p, JSON.stringify(r, null, 2));
  return id;
};
async function addSources(s) {
  const keys = [];
  for (const f of [SPRITE_A, SPRITE_B]) keys.push((await s.api('POST', `/api/recipes/${CONVERT}/sources`, { filename: path.basename(f), dataBase64: fs.readFileSync(f).toString('base64') })).json.key);
  return keys;
}
const waitBatch = (s, id, until = st => !['running', 'quoting'].includes(st)) =>
  waitFor(async () => (await s.api('GET', '/api/convert-batches/' + id)).json, { until: b => until(b.state), what: '这一批转完', detail: s.log });
const JIMENG = [{ type: 'ai', model: 'jimeng', prompt: '把图1改成像素风小人', refs: [] }, { type: 'pixel', cell: 8, colors: 4, cutBg: true }];

test('批量重转（只有本机步骤）：一张张直接转，转不了的记「没成功」、别的照转；同一个配方不能同时开两批', async () => {
  const s = await startServer(envFor('local'));
  try {
    const [a, b] = await addSources(s);
    const start = await s.api('POST', `/api/recipes/${CONVERT}/batch`, { sources: [a, TINY_KEY, b] });
    assert.equal(start.status, 200, start.text);
    assert.equal(start.json.engine, 'local');
    // 第一批还在跑就报「已经有一批」；转得太快（没有 look.py 时每张立刻失败）第一批已经完了，第二批就开成了，后面认最近的那一批
    const second = await s.api('POST', `/api/recipes/${CONVERT}/batch`, { sources: [a] });
    assert.match(second.json.error || 'done-already', /已经有一批|done-already/);
    const latestId = second.json.id || start.json.id;
    const done = await waitBatch(s, start.json.id);
    assert.equal(done.state, 'done');
    assert.equal(done.done, 3);
    const st = Object.fromEntries(done.items.map(x => [x.key, x.state]));
    assert.equal(st[TINY_KEY], 'failed', '1×1 的图按 8 像素一格缩不了');
    assert.equal(st[a], CAN_PIXEL ? 'done' : 'failed');
    const lib = (await s.api('GET', '/api/library')).json.recipes.find(x => x.id === CONVERT);
    assert.equal(lib.runs.filter(x => x.version === 'v1' && [a, b].includes(x.source)).length, CAN_PIXEL ? 2 : 0);
    // 这个配方最近的一批（页面重新打开时接着看）
    assert.equal((await s.api('GET', `/api/recipes/${CONVERT}/batch`)).json.id, latestId);
    // 没选原图、原图不存在
    assert.match((await s.api('POST', `/api/recipes/${CONVERT}/batch`, { sources: [] })).json.error, /未选择/);
    assert.match((await s.api('POST', `/api/recipes/${CONVERT}/batch`, { sources: ['nope'] })).json.error, /没有这张原图/);
  } finally { await s.stop(); }
});

test('批量重转（即梦）：先给每张报价、合计；确认的数和合计一样才出；「不出了」不扣分；只改本机步骤的新版本沿用 AI 结果、不报价', async () => {
  const env = envFor('jimeng');
  const s = await startServer(env);
  try {
    const v = addVersion(s.data, JIMENG);
    const [a, b] = await addSources(s);
    const start = await s.api('POST', `/api/recipes/${CONVERT}/batch`, { version: v, sources: [a, b] });
    assert.equal(start.json.engine, 'jimeng');
    const q = await waitBatch(s, start.json.id);
    assert.equal(q.state, 'quote', JSON.stringify(q));
    assert.deepEqual(q.quote, { total: 12, count: 2, balance: 100 });
    assert.deepEqual(q.items.map(x => [x.state, x.credits]), [['quote', 6], ['quote', 6]]);
    assert.ok(!calls(env).includes('node run'), '报价不出图');
    assert.match((await s.api('POST', `/api/convert-batches/${q.id}/confirm`, { total: 6 })).json.error, /合计是 12/);
    const ok = await s.api('POST', `/api/convert-batches/${q.id}/confirm`, { total: 12 });
    assert.equal(ok.status, 200, ok.text);
    const done = await waitBatch(s, q.id);
    assert.equal(done.state, 'done', JSON.stringify(done));
    assert.equal(calls(env).filter(c => c === 'node run').length, 2, '两张各出一次');
    assert.ok(done.items.every(x => x.run), '两张都记进了配方');
    const runs = JSON.parse(fs.readFileSync(path.join(s.data, 'recipes', CONVERT, 'recipe.json'), 'utf8')).runs.filter(x => x.version === v);
    assert.equal(runs.length, 2);
    assert.ok(runs.every(x => x.steps[0].type === 'ai' && x.steps[0].file.includes('/_steps/')));
    // 不出了：报过价的不扣分，一张都不出
    const runsBefore = calls(env).filter(c => c === 'node run').length;
    const again = await waitBatch(s, (await s.api('POST', `/api/recipes/${CONVERT}/batch`, { version: v, sources: [a], reuse: false })).json.id);
    assert.equal(again.state, 'quote');
    const stop = await s.api('POST', `/api/convert-batches/${again.id}/stop`);
    assert.equal(stop.status, 200);
    const stopped = await waitBatch(s, again.id, st => st === 'stopped');
    assert.deepEqual(stopped.items.map(x => x.state), ['skipped']);
    assert.equal(calls(env).filter(c => c === 'node run').length, runsBefore);
    // 新版本只改本机步骤：沿用 AI 结果，不报价、不调即梦
    const v2 = addVersion(s.data, [JIMENG[0], { type: 'pixel', cell: 8, colors: 3, cutBg: true }]);
    const creates = calls(env).filter(c => c === 'node create image').length;
    const reuse = await waitBatch(s, (await s.api('POST', `/api/recipes/${CONVERT}/batch`, { version: v2, sources: [a, b] })).json.id);
    assert.equal(reuse.state, 'done', JSON.stringify(reuse));
    assert.ok(reuse.items.every(x => x.reuse), '两张都沿用');
    assert.equal(reuse.quote, null, '没报价');
    assert.equal(calls(env).filter(c => c === 'node create image').length, creates, '没调即梦');
  } finally { await s.stop(); }
});

test('批量重转（本机 ComfyUI）：排队一张张跑，跑的时候 /api/busy 算它', async () => {
  const st = { prompts: 0 };
  const comfy = http.createServer(async (req, res) => {
    const send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    for await (const c of req) void c;
    if (req.url === '/system_stats') return send({ system: {}, devices: [] });
    if (req.url === '/object_info') return send({});
    if (req.url.startsWith('/upload/image')) return send({ name: 'up.png' });
    if (req.method === 'POST' && req.url === '/prompt') return send({ prompt_id: 'p' + ++st.prompts });
    if (req.url.startsWith('/history/')) { await new Promise(r => setTimeout(r, 300)); const id = req.url.slice(9); return send({ [id]: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } }); }
    if (req.url.startsWith('/view')) { res.setHeader('content-type', 'image/png'); return res.end(fs.readFileSync(SPRITE_B)); }
    send({});
  });
  await new Promise(r => comfy.listen(0, '127.0.0.1', r));
  const s = await startServer(envFor('comfy'));
  try {
    const prof = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', 'noobai-xl-1.1-pixel-lora.json'), 'utf8'));
    fs.mkdirSync(path.join(s.data, 'models'), { recursive: true });
    fs.writeFileSync(path.join(s.data, 'models', 'noobai-xl-1.1-pixel-lora.json'), JSON.stringify({ ...prof, comfy: { ...prof.comfy, url: `http://127.0.0.1:${comfy.address().port}` } }));
    const v = addVersion(s.data, [{ type: 'ai', model: 'noobai-xl-1.1-pixel-lora', prompt: 'pixelart, pixel', denoise: 0.5, refs: [] }, { type: 'pixel', cell: 8, colors: 4 }]);
    const [a, b] = await addSources(s);
    const start = await s.api('POST', `/api/recipes/${CONVERT}/batch`, { version: v, sources: [a, b] });
    assert.equal(start.json.engine, 'comfyui');
    // 转的时候算「有图在出」，重启前会问
    await waitFor(async () => (await s.api('GET', '/api/busy')).json.running > 0, { what: '/api/busy 报有图在出' });
    const done = await waitBatch(s, start.json.id);
    assert.equal(done.state, 'done', JSON.stringify(done));
    assert.equal(st.prompts, 2, '一张一张交给 ComfyUI');
    assert.ok(done.items.every(x => x.run));
  } finally { await s.stop(); comfy.close(); }
});

// 页面脚本放进 node:vm 跑：只用到拼话的那几个函数，用不到 DOM
function pageCtx() {
  const ctx = { LIB: { models: [], recipes: [], convertSteps: { ai: { name: 'AI 改图', local: false }, pixel: { name: '转像素', local: true } } },
    byId: (list, id) => (list || []).find(x => x.id === id), recipeName: r => r.name, esc: s => String(s ?? ''), console };
  vm.createContext(ctx);
  for (const f of ['score-rules.js', 'model-ref.js', 'convert.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8'), ctx, { filename: f });
  return ctx;
}

test('AI 盲评细则（转换配方）：原图保住没有排第一；有转像素才有像素规格（带颜色数、去背景）；有 AI 改图才讲中间图', () => {
  const { ConvertRules } = pageCtx();
  const both = ConvertRules.rulesText([{ type: 'ai', model: 'jimeng' }, { type: 'pixel', colors: 12, cutBg: true }]);
  assert.match(both, /^转换配方的评分细则/);
  assert.ok(both.indexOf('原图保住没有') < both.indexOf('转得对不对'), '原图保住没有排第一');
  assert.match(both, /像素规格.*不超过 12 种颜色.*背景干净透明/s);
  assert.match(both, /中间图只用来分清/);
  const pxOnly = ConvertRules.rulesText([{ type: 'pixel', colors: 16 }]);
  assert.doesNotMatch(pxOnly, /中间图|去背景|背景干净/);
  assert.doesNotMatch(ConvertRules.rulesText([{ type: 'ai', model: 'noobai' }]), /像素规格/);
});

test('AI 盲评的话（转换配方）：每张附原图、中间图、结果；话里写明不打开 recipe.json；不裁手脸；转像素没成功的不打；一次最多 5 张', () => {
  const ctx = pageCtx();
  const r = { id: CONVERT, name: '转像素', _dir: `recipes/${CONVERT}`, style: 'pixel-sprite',
    sources: { s1: { file: 'inputs/s1.png' }, s2: { file: 'inputs/s2.png' } },
    versions: [{ id: 'v2', steps: [{ type: 'ai', model: 'jimeng', prompt: '改成像素风', refs: 'style' }, { type: 'pixel', colors: 8, cell: 8 }] }],
    runs: [] };
  const mk = (id, src, extra = {}) => ({ id, version: 'v2', source: src, file: `outputs/v2/${src}-1.png`, steps: [{ type: 'ai', file: `outputs/v2/_steps/${src}-1-ai.png` }, { type: 'pixel' }], score: 9, notes: '用户的评价', ...extra });
  const runs = [mk('r1', 's1'), mk('r2', 's2'), mk('r3', 's1', { failed: { step: 1, error: 'x' }, file: 'outputs/v2/_steps/s1-2-ai.png' }), ...[4, 5, 6, 7, 8].map(n => mk('r' + n, 's2'))];
  const b = { dataset: { askcrops: '' } };
  ctx.fillConvertScore(b, r, runs);
  assert.ok(!('askcrops' in b.dataset), '像素画不裁手脸');
  const imgs = JSON.parse(b.dataset.askimages);
  assert.deepEqual(imgs.slice(0, 3), [`recipes/${CONVERT}/inputs/s1.png`, `recipes/${CONVERT}/outputs/v2/_steps/s1-1-ai.png`, `recipes/${CONVERT}/outputs/v2/s1-1.png`]);
  const ask = b.dataset.askclaude;
  assert.match(ask, /不要打开 recipes\/convert__pixel\/recipe\.json/);
  assert.doesNotMatch(ask, /用户的评价|"score"|9 分/, '话里不带用户的分和评价');
  assert.doesNotMatch(ask, /出图 r3/, '转像素没成功的不打');
  assert.equal((ask.match(/^出图 r\d+/gm) || []).length, 5, '一次最多 5 张');
  assert.match(ask, /提示词：改成像素风/);
  assert.match(ask, /styles\/pixel-sprite\/style\.json/);
  assert.match(ask, /ai-scores\.json/);
  assert.match(ask, /像素规格/);
  assert.match(JSON.parse(b.dataset.askconfirm).text, /连原图一起发/);
});

test('改做法加一步「去背景」：收边 2 圈，不去被围住的背景（holes 不写）；已有做法的 holes 照原值；悬停提示写明什么时候别开', async () => {
  const ctx = pageCtx();
  const add = vm.runInContext('CONVERT_NEW_STEP', ctx);
  assert.deepEqual({ ...add['cut-bg'] }, { type: 'cut-bg', edge: 2 });
  const { normSteps } = await import('../app/convert.mjs');
  assert.deepEqual(normSteps([{ ...add['cut-bg'] }]), [{ type: 'cut-bg', tol: 30, edge: 2 }], '后台存下来也没有 holes');
  assert.deepEqual(normSteps([{ type: 'cut-bg', tol: 40, holes: 64 }]), [{ type: 'cut-bg', tol: 40, holes: 64 }], '已经写了 holes 的照原值');
  const src = fs.readFileSync(path.join(ROOT, 'app', 'public', 'convert.js'), 'utf8');
  assert.match(src, /title="[^"]*白底白衣[^"]*别开[^"]*">去被围住的背景/);
});

test('做法那一行：模型名里已经带着的 LoRA 只写一遍，强度跟在它后面；另外加的照样列', () => {
  const ctx = pageCtx();
  ctx.LIB.models = [{ id: 'px', name: 'NoobAI-XL 1.1 + 像素 LoRA（ComfyUI）' }];
  ctx.LIB.modelFiles = [{ id: 'pixel', short: '像素 LoRA' }, { id: 'c', short: 'Cirra' }];
  const label = loras => vm.runInContext(`stepLabel(${JSON.stringify({ type: 'ai', model: 'px', denoise: 0.6, loras })})`, ctx);
  assert.equal(label({ pixel: 0.5 }), 'AI 改图 · NoobAI-XL 1.1 + 像素 LoRA 0.5 · 改动幅度 0.6');
  assert.equal(label({ pixel: 0.5, c: 0.8 }), 'AI 改图 · NoobAI-XL 1.1 + 像素 LoRA 0.5 · 改动幅度 0.6 · LoRA Cirra 0.8');
  assert.equal(label(undefined), 'AI 改图 · NoobAI-XL 1.1 + 像素 LoRA · 改动幅度 0.6');
});

test('日期按本机时区写：巴黎半夜 0 点半是当天，不是前一天', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { localDay } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'app', 'convert.mjs')).href)}; console.log(localDay(new Date('2026-12-22T23:30:00Z')))`],
    { encoding: 'utf8', env: { ...process.env, TZ: 'Europe/Paris' } });
  assert.equal(r.stdout.trim(), '2026-12-23', r.stderr);
});
