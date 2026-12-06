// 模型分两层第 3 步：出图时临时改 LoRA 强度（出图命令 --lora、配方页出图框、转换配方 ai 步骤的 loras），方案不改，实际用的强度记进出图记录。
// ComfyUI 用假的（只收工作流、马上给一张 1×1 的图），不碰本机的 ComfyUI
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { ROOT, FIXTURE, startServer, RECIPE, PAGE_SCRIPTS, waitFor } from './helpers.mjs';
import { listModelFiles, schemeStack, parseLoraOverrides } from '../app/schemes.mjs';
import { findWorkflow } from '../app/comfy.mjs';
import { normSteps } from '../app/convert.mjs';

const PX = 'noobai-xl-1.1-pixel-lora';
const PX_FILE = 'illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors';
const PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
const FILES = listModelFiles('');
const prof = () => ({ id: PX, ...JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', PX + '.json'), 'utf8')) });
const wf = findWorkflow([path.join(ROOT, 'app', 'defaults', 'workflows')], 'sdxl-t2i');
const loraNodes = g => Object.values(g).filter(n => /^LoraLoader/.test(n.class_type)).map(n => [n.inputs.lora_name, n.inputs.strength_model, n.inputs.strength_clip]);

async function fakeComfy() {
  const graphs = [];
  const srv = http.createServer(async (req, res) => {
    const send = (o, code = 200) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    let body = ''; for await (const c of req) body += c;
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    if (req.url.startsWith('/upload/image')) return send({ name: 'up.png' });
    if (req.method === 'POST' && req.url === '/prompt') { graphs.push(JSON.parse(body).prompt); return send({ prompt_id: 'p' + graphs.length }); }
    if (req.url.startsWith('/history/')) { const id = req.url.slice(9); return send({ [id]: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } }); }
    if (req.url.startsWith('/view')) { res.setHeader('content-type', 'image/png'); return res.end(PNG); }
    if (req.url === '/queue') return send({ queue_running: [], queue_pending: [] });
    send({ error: 'not found' }, 404); // /object_info 没有：不查节点
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { graphs, url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}
// 数据文件夹里放一份像素方案，ComfyUI 地址指向假的
function pointTo(data, url) {
  fs.mkdirSync(path.join(data, 'models'), { recursive: true });
  const p = prof();
  fs.writeFileSync(path.join(data, 'models', PX + '.json'), JSON.stringify({ ...p, comfy: { ...p.comfy, url } }));
}

test('LoRA 强度的写法：id=强度（可多个、逗号分开、对象都行），0 = 不挂，范围 -2～2', () => {
  assert.deepEqual(parseLoraOverrides(['pixel-art-xl-1.5=0.5', 'cirra-v1=0']), { 'pixel-art-xl-1.5': 0.5, 'cirra-v1': 0 });
  assert.deepEqual(parseLoraOverrides('a=0.5，b: -0.2'), { a: 0.5, b: -0.2 });
  assert.deepEqual(parseLoraOverrides({ a: '0.7' }), { a: 0.7 });
  assert.deepEqual(parseLoraOverrides(undefined), {});
  assert.throws(() => parseLoraOverrides(['pixel-art-xl-1.5']), /id=强度/);
  assert.throws(() => parseLoraOverrides(['a=3']), /-2～2/);
});

test('方案 + 临时强度：改方案里的、0 去掉、方案里没有的加上；没登记、架构不搭照样拒绝；方案本身不变', () => {
  const p = prof();
  const st = o => schemeStack(p, FILES, { wf, overrides: parseLoraOverrides(o) }).loras.map(l => [l.id, l.strength]);
  assert.deepEqual(st(), [['pixel-art-xl-1.5', 0.6]], '不写就照方案');
  assert.deepEqual(st(['pixel-art-xl-1.5=0.4']), [['pixel-art-xl-1.5', 0.4]]);
  assert.deepEqual(st([PX_FILE + '=0.3']), [['pixel-art-xl-1.5', 0.3]], '写文件名也认');
  assert.deepEqual(st(['pixel-art-xl-1.5=0']), [], '0 = 这次不挂');
  const files = [...FILES, { id: 'cirra-v1', type: 'lora', arch: 'sdxl', file: 'cirra-v1.safetensors', strength: 0.8 }, { id: 'q', type: 'lora', arch: 'qwen-image', file: 'q.safetensors' }];
  assert.deepEqual(schemeStack(p, files, { wf, overrides: { 'cirra-v1': 0.7 } }).loras.map(l => [l.id, l.strength]), [['pixel-art-xl-1.5', 0.6], ['cirra-v1', 0.7]], '方案里没有的加上');
  assert.throws(() => schemeStack(p, files, { wf, overrides: { nope: 1 } }), /nope 没登记/);
  assert.throws(() => schemeStack(p, files, { wf, overrides: { q: 1 } }), /挂不到/);
  const withClip = { ...p, comfy: { ...p.comfy, loras: [{ file: 'pixel-art-xl-1.5', strength: 0.6, clip: 0.3 }] } };
  assert.equal(schemeStack(withClip, FILES, { wf, overrides: { 'pixel-art-xl-1.5': 0.5 } }).loras[0].clip, undefined, '临时改的强度模型、文本编码一起改');
  assert.equal(prof().comfy.loras[0].strength, 0.6, '方案文件没动');
});

test('转换配方 ai 步骤的 loras：本机模型才留，写法和出图命令一样', () => {
  const [ai] = normSteps([{ type: 'ai', model: PX, prompt: 'x', refs: [], loras: { 'pixel-art-xl-1.5': '0.45' } }]);
  assert.deepEqual(ai.loras, { 'pixel-art-xl-1.5': 0.45 });
  assert.equal(normSteps([{ type: 'ai', model: PX, prompt: 'x', refs: [] }])[0].loras, undefined, '没写就不写');
  assert.equal(normSteps([{ type: 'ai', model: 'jimeng', prompt: 'x', loras: { a: 1 } }])[0].loras, undefined, '即梦不用');
  assert.throws(() => normSteps([{ type: 'ai', model: PX, prompt: 'x', loras: { a: 9 } }]), /-2～2/);
});

function draw(args, env) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args, '--json'], { env: { ...process.env, ...env } });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => stdout += d); p.stderr.on('data', d => stderr += d);
    p.on('close', status => resolve({ status, stdout, stderr, json: (() => { try { return JSON.parse(stdout.trim().split('\n').pop()); } catch { return null; } })() }));
  });
}

test('出图命令 --lora：这次的强度接进工作流、记进出图记录；0 不挂；写错了、给即梦用都先报错', async () => {
  const c = await fakeComfy();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-lora-'));
  try {
    const data = path.join(tmp, 'data'), quick = path.join(tmp, 'quick'), settings = path.join(tmp, 'settings.json');
    fs.cpSync(FIXTURE, data, { recursive: true });
    pointTo(data, c.url);
    fs.writeFileSync(settings, JSON.stringify({ models: [PX, 'jimeng'], comfyHome: tmp }));
    const env = { RECIPE_DATA: data, RECIPE_QUICK: quick, RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0' };
    const base = ['pixel art, 1girl', '--model', PX, '--ratio', '3:4'];
    let r = await draw([...base, '--lora', 'pixel-art-xl-1.5=0.4'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(loraNodes(c.graphs.at(-1)), [[PX_FILE, 0.4, 0.4]]);
    const log = fs.readFileSync(path.join(data, 'drafts', 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(x => x.status === 'done').at(-1);
    assert.deepEqual(log.comfy.loras, [{ file: 'pixel-art-xl-1.5', name: PX_FILE, strength: 0.4 }], '出图记录里是这次实际的强度');
    r = await draw([...base, '--lora', 'pixel-art-xl-1.5=0'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(loraNodes(c.graphs.at(-1)), [], '0 = 这次不挂');
    r = await draw(base, env);
    assert.deepEqual(loraNodes(c.graphs.at(-1)), [[PX_FILE, 0.6, 0.6]], '不写照方案');
    const n = c.graphs.length;
    r = await draw([...base, '--lora', 'pixel-art-xl-1.5'], env);
    assert.notEqual(r.status, 0);
    assert.match(r.json?.error || r.stderr, /id=强度/);
    r = await draw(['一只猫', '--model', 'jimeng', '--ratio', '1:1', '--lora', 'a=1'], env);
    assert.match(r.json?.error || r.stderr, /只能给本机 ComfyUI/);
    assert.equal(c.graphs.length, n, '报错的都没去出图');
  } finally { c.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('配方页出图框：带 loras 的这一批按临时强度出、记进出图记录（run.comfy），方案不改；不带就照方案', async () => {
  const c = await fakeComfy();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-lora-'));
  const settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ comfyHome: tmp }));
  const s = await startServer({ RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0' });
  try {
    pointTo(s.data, c.url);
    const p = path.join(s.data, 'recipes', RECIPE, 'recipe.json');
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    const v = r.versions.at(-1);
    v.uploads = []; // SDXL 文生图不接参考图
    v.renders = [{ model: PX, prompt: 'pixelart, pixel, 1girl', settings: { '模型': PX, '尺寸': '880×1184' } }];
    fs.writeFileSync(p, JSON.stringify(r));
    const run = async loras => {
      const j = await s.api('POST', `/api/recipes/${RECIPE}/comfy`, { version: v.id, model: PX, count: 1, ...(loras ? { loras } : {}) });
      assert.equal(j.status, 200, j.text);
      const x = await waitFor(async () => (await s.api('GET', '/api/comfy/jobs')).json.find(y => y.id === j.json.id), { until: y => y && y.state !== 'running', what: '出图', detail: s.log });
      assert.equal(x.state, 'done', JSON.stringify(x));
      return x;
    };
    const j1 = await run({ 'pixel-art-xl-1.5': 0.35 });
    assert.deepEqual(loraNodes(c.graphs.at(-1)), [[PX_FILE, 0.35, 0.35]]);
    const runs = JSON.parse(fs.readFileSync(p, 'utf8')).runs;
    const x = runs.find(y => y.id === j1.runs[0]);
    assert.deepEqual(x.comfy.loras, [{ file: 'pixel-art-xl-1.5', name: PX_FILE, strength: 0.35 }]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.data, 'models', PX + '.json'), 'utf8')).comfy.loras[0].strength, 0.6, '方案不改');
    await run();
    assert.deepEqual(loraNodes(c.graphs.at(-1)), [[PX_FILE, 0.6, 0.6]]);
    const bad = await s.api('POST', `/api/recipes/${RECIPE}/comfy`, { version: v.id, model: PX, loras: { nope: 0.5 } });
    assert.match(bad.json.error, /nope 没登记/);
  } finally { await s.stop(); c.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('页面脚本：几个普通 <script> 共用全局，顶层的 const / let / function 名字不能重（重了整个脚本加载失败）', () => {
  const seen = new Map(), dup = [];
  for (const f of PAGE_SCRIPTS()) {
    const src = fs.readFileSync(path.join(ROOT, 'app', 'public', f), 'utf8');
    for (const m of src.matchAll(/^(?:const|let|class|(?:async\s+)?function\*?)\s+([A-Za-z_$][\w$]*)/gm)) {
      if (seen.has(m[1]) && seen.get(m[1]) !== f) dup.push(`${m[1]}（${seen.get(m[1])}、${f}）`);
      else seen.set(m[1], f);
    }
  }
  assert.deepEqual(dup, []);
});

test('页面脚本：配方页、转换配方的 AI 一步都用出图条（LoRA 强度、＋ LoRA），转换配方的做法能改 LoRA 强度', () => {
  const js = n => fs.readFileSync(path.join(ROOT, 'app', 'public', n), 'utf8');
  assert.ok(js('recipe-draw.js').includes('drawBarHtml(bar') && js('draw-bar.js').includes('data-dblora') && js('draw-bar.js').includes('data-dbloraadd'));
  assert.ok(js('convert.js').includes('drawBarHtml(bar') && js('convert.js').includes("loras: 'LoRA 强度'"));
});
