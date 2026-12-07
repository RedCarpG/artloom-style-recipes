// 配方页「用 ComfyUI 出图」框里出图前临时改参数：正向、负向提示词、seed、步数、CFG、参考图强度和起始。
// 只管这一批，实际用的值记进每张图的 gen；改过提示词的那一批能存成版本。ComfyUI 用假的（只收工作流、马上给一张 1×1 的图），不碰本机的
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { ROOT, FIXTURE, startServer, RECIPE, pageJs, waitFor } from './helpers.mjs';
import { findWorkflow } from '../app/comfy.mjs';
import { comfyDefaults, parseOverrides, editedFields, seedFor, tagDiff, promptChangeText, wfValue, runMismatch, settingSize } from '../app/comfy-overrides.mjs';

const PX = 'noobai-xl-1.1-pixel-lora';
const PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
const WF = [path.join(ROOT, 'app', 'defaults', 'workflows')];

test('预填的值：设置里写了的优先，没写照工作流；参考图两项只在接参考图时有', () => {
  const t2i = findWorkflow(WF, 'sdxl-t2i'), ref = findWorkflow(WF, 'sdxl-t2i-ref');
  const d = comfyDefaults({ prompt: 'a', settings: {} }, t2i, false);
  assert.equal(d.steps, wfValue(t2i, 'steps'));
  assert.equal(d.cfg, wfValue(t2i, 'cfg'));
  assert.equal(d.negative, wfValue(t2i, 'negative'), '这一版没写负向就是工作流里的');
  assert.ok(!('refWeight' in d));
  const r = comfyDefaults({ prompt: 'a', negative: '', settings: { '步数': '20', 'CFG': '4.5', '参考图强度': '0.6' } }, ref, true);
  assert.deepEqual([r.steps, r.cfg, r.negative, r.refWeight, r.refStart], [20, 4.5, '', 0.6, 0.15]);
});

test('覆盖值的范围：写错了报错；负向能改成空的；参考图两项不接参考图时不能写', () => {
  assert.deepEqual(parseOverrides({ prompt: 'x', negative: '', seed: '7', steps: 20, cfg: '5.5' }), { prompt: 'x', negative: '', seed: 7, steps: 20, cfg: 5.5 });
  assert.deepEqual(parseOverrides({ steps: '', seed: null }), {}, '空的不算');
  assert.throws(() => parseOverrides({ prompt: '  ' }), /正向提示词是空的/);
  assert.throws(() => parseOverrides({ steps: 0 }), /步数要在 1～150/);
  assert.throws(() => parseOverrides({ steps: 2.5 }), /整数/);
  assert.throws(() => parseOverrides({ cfg: 31 }), /CFG/);
  assert.throws(() => parseOverrides({ seed: -1 }), /seed/);
  assert.throws(() => parseOverrides({ refWeight: 0.5 }), /不接参考图/);
  assert.throws(() => parseOverrides({ refStart: 1.5 }, { withRef: true }), /参考图起始要在 0～1/);
  assert.deepEqual(parseOverrides({ refWeight: '0.7', refStart: 0 }, { withRef: true }), { refWeight: 0.7, refStart: 0 });
});

test('哪几项和这一版不一样、seed 往上加 1、改了哪些词', () => {
  assert.deepEqual(editedFields({ prompt: 'a, b ', steps: 28, cfg: 4, seed: 1 }, { prompt: 'a, b', steps: 28, cfg: 5.5 }), ['cfg']);
  assert.deepEqual([0, 1, 2].map(i => seedFor(100, i)), [100, 101, 102]);
  assert.notEqual(seedFor(undefined, 0), seedFor(undefined, 0));
  assert.deepEqual(tagDiff('a, b, c', 'a，c，(d:1.2)'), { added: ['(d:1.2)'], removed: ['b'] });
  assert.equal(promptChangeText({ prompt: 'a, b', negative: 'x' }, { prompt: 'a, c', negative: 'x, y' }), '正向加了 c；去掉 b。负向加了 y');
  assert.equal(promptChangeText({ prompt: 'a, b', negative: '' }, { prompt: 'b, a', negative: '' }), '正向改了顺序或写法');
  assert.equal(promptChangeText({ prompt: 'a', negative: '' }, { prompt: 'a ', negative: '' }), '');
});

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
const node = (g, type) => Object.values(g).find(n => n.class_type === type);
const texts = g => Object.values(g).filter(n => n.class_type === 'CLIPTextEncode').map(n => n.inputs.text);

async function setup() {
  const c = await fakeComfy();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-cp-'));
  const settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ comfyHome: tmp }));
  const s = await startServer({ RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0' });
  fs.mkdirSync(path.join(s.data, 'models'), { recursive: true });
  const prof = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', PX + '.json'), 'utf8'));
  fs.writeFileSync(path.join(s.data, 'models', PX + '.json'), JSON.stringify({ ...prof, comfy: { ...prof.comfy, url: c.url } }));
  const p = path.join(s.data, 'recipes', RECIPE, 'recipe.json');
  const read = () => JSON.parse(fs.readFileSync(p, 'utf8'));
  const write = r => fs.writeFileSync(p, JSON.stringify(r));
  const draw = async b => {
    const j = await s.api('POST', `/api/recipes/${RECIPE}/comfy`, { model: PX, count: 1, ...b });
    assert.equal(j.status, 200, j.text);
    const x = await waitFor(async () => (await s.api('GET', '/api/comfy/jobs')).json.find(y => y.id === j.json.id), { until: y => y && y.state !== 'running', what: '出图', detail: s.log });
    assert.equal(x.state, 'done', JSON.stringify(x));
    return x;
  };
  return { c, s, read, write, draw, done: async () => { await s.stop(); c.close(); fs.rmSync(tmp, { recursive: true, force: true }); } };
}

test('出图框改参数：这一批按改的出（seed 固定往上加 1、负向清空），实际用的值记进每张图的 gen；不改照这一版', async () => {
  const t = await setup();
  try {
    const r = t.read(), v = r.versions.at(-1);
    v.uploads = []; // 不接参考图 → sdxl-t2i
    v.renders = [{ model: PX, prompt: 'pixelart, pixel, 1girl', negative: 'text, numbers', settings: { '模型': PX, '尺寸': '880×1184', '步数': '28' } }];
    t.write(r);
    const pre = await t.s.api('GET', `/api/recipes/${RECIPE}/comfy-params?version=${v.id}&model=${PX}`);
    assert.equal(pre.status, 200, pre.text);
    assert.deepEqual({ ...pre.json, cfg: undefined }, { prompt: 'pixelart, pixel, 1girl', negative: 'text, numbers', steps: 28, cfg: undefined, withRef: false });
    assert.equal(typeof pre.json.cfg, 'number', 'CFG 设置里没写，照工作流');

    const job = await t.draw({ version: v.id, count: 2, prompt: 'pixelart, pixel, 1girl, chibi', negative: '', seed: 100, steps: 20, cfg: 4 });
    assert.deepEqual(job.edited, ['正向提示词', '负向提示词', '步数', 'CFG']);
    const [g1, g2] = t.c.graphs.slice(-2);
    assert.deepEqual([node(g1, 'KSampler').inputs.seed, node(g2, 'KSampler').inputs.seed], [100, 101]);
    assert.deepEqual([node(g1, 'KSampler').inputs.steps, node(g1, 'KSampler').inputs.cfg], [20, 4]);
    assert.deepEqual([node(g1, 'EmptyLatentImage').inputs.width, node(g1, 'EmptyLatentImage').inputs.height], [880, 1184], '照设置里的「尺寸」出，不是工作流默认的 832×1216');
    assert.ok(texts(g1).includes('pixelart, pixel, 1girl, chibi'));
    assert.ok(texts(g1).includes(' '), '负向清空了（传一个空格，不然照工作流原来的）');
    const runs = t.read().runs.filter(x => job.runs.includes(x.id));
    assert.equal(runs.length, 2);
    assert.deepEqual(runs.map(x => x.gen.seed), [100, 101]);
    assert.deepEqual({ ...runs[0].gen, seed: 0 }, { ...runs[0].gen, tool: 'ComfyUI', positive: 'pixelart, pixel, 1girl, chibi', negative: '', seed: 0, steps: 20, cfg: 4,
      loras: [{ name: 'illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', weight: 0.6 }] });
    assert.equal(runs[0].comfy.batch, job.id);
    assert.deepEqual(runs[0].comfy.edited, job.edited);

    const j2 = await t.draw({ version: v.id });
    const g3 = t.c.graphs.at(-1), x3 = t.read().runs.find(x => x.id === j2.runs[0]);
    assert.equal(node(g3, 'KSampler').inputs.steps, 28);
    assert.ok(texts(g3).includes('text, numbers'));
    assert.equal(j2.edited, undefined, '没改就不标');
    assert.equal(x3.gen.positive, 'pixelart, pixel, 1girl');
    assert.equal(x3.comfy.edited, undefined);

    const n = t.c.graphs.length;
    for (const [b, re] of [[{ steps: 999 }, /步数要在/], [{ refWeight: 0.5 }, /不接参考图/], [{ prompt: ' ' }, /正向提示词是空的/]]) {
      const bad = await t.s.api('POST', `/api/recipes/${RECIPE}/comfy`, { version: v.id, model: PX, ...b });
      assert.equal(bad.status, 400); assert.match(bad.json.error, re);
    }
    assert.equal(t.c.graphs.length, n, '报错的都没去出图');
  } finally { await t.done(); }
});

test('这一版有参考图、方案接 IP-Adapter：参考图强度和起始能改，接进工作流、记进 gen', async () => {
  const t = await setup();
  try {
    const r = t.read(), v = r.versions.at(-1);
    v.uploads = v.uploads.slice(0, 1);
    v.renders = [{ model: PX, prompt: 'pixelart, 1girl', settings: { '模型': PX, '参考图强度': '0.6' } }];
    t.write(r);
    const pre = (await t.s.api('GET', `/api/recipes/${RECIPE}/comfy-params?version=${v.id}&model=${PX}`)).json;
    assert.deepEqual([pre.withRef, pre.refWeight, pre.refStart], [true, 0.6, 0.15]);
    const job = await t.draw({ version: v.id, refWeight: 0.75, refStart: 0 });
    assert.deepEqual(job.edited, ['参考图强度', '参考图起始']);
    const ip = node(t.c.graphs.at(-1), 'IPAdapterAdvanced').inputs;
    assert.deepEqual([ip.weight, ip.start_at], [0.75, 0]);
    const x = t.read().runs.find(y => y.id === job.runs[0]);
    assert.deepEqual([x.gen.refWeight, x.gen.refStart], [0.75, 0]);
    await t.draw({ version: v.id });
    assert.equal(node(t.c.graphs.at(-1), 'IPAdapterAdvanced').inputs.weight, 0.6, '不改照这一版的设置');
  } finally { await t.done(); }
});

test('改过提示词的那一批存成版本：这一版还有别的出图 → 另存一版（basedOn、changes）；只有这一批 → 直接改这一版', async () => {
  const t = await setup();
  try {
    const r = t.read(), v = r.versions.at(-1);
    v.uploads = [];
    v.renders = [{ model: PX, prompt: 'pixelart, 1girl, smile', negative: 'x', settings: { '模型': PX } }];
    t.write(r);
    assert.ok(r.runs.some(x => x.version === v.id), 'fixture 这一版本来就有出图');
    const job = await t.draw({ version: v.id, prompt: 'pixelart, 1girl, chibi', negative: 'x, text' });
    const save = b => t.s.api('POST', `/api/recipes/${RECIPE}/comfy-save`, { version: v.id, model: PX, batch: job.id, ...b });
    const dry = (await save({ dry: true })).json;
    assert.equal(dry.created, true);
    assert.equal(dry.fix, '正向加了 chibi；去掉 smile。负向加了 text');
    assert.equal(t.read().versions.length, r.versions.length, 'dry 不写');
    const res = (await save({ summary: '试 chibi' })).json;
    assert.deepEqual(res, { version: dry.version, created: true });
    const after = t.read(), nv = after.versions.at(-1);
    assert.equal(nv.id, dry.version);
    assert.equal(nv.basedOn, v.id);
    assert.equal(nv.summary, '试 chibi');
    assert.deepEqual(nv.changes, [{ problem: '出图框里试了改提示词', fix: dry.fix }]);
    const rd = nv.renders.find(x => x.model === PX);
    assert.deepEqual([rd.prompt, rd.negative], ['pixelart, 1girl, chibi', 'x, text']);
    assert.equal(after.versions.find(x => x.id === v.id).renders[0].prompt, 'pixelart, 1girl, smile', '原来那版不动');
    assert.ok(after.runs.filter(x => job.runs.includes(x.id)).every(x => x.comfy.savedAs === nv.id));

    // 新的一版还没出过图：出一批改了提示词的，再存 → 直接改这一版
    const j2 = await t.draw({ version: nv.id, prompt: 'pixelart, 1girl, chibi, sword' });
    const res2 = (await t.s.api('POST', `/api/recipes/${RECIPE}/comfy-save`, { version: nv.id, model: PX, batch: j2.id })).json;
    assert.deepEqual(res2, { version: nv.id, created: false });
    const nv2 = t.read().versions.find(x => x.id === nv.id);
    assert.equal(nv2.renders.find(x => x.model === PX).prompt, 'pixelart, 1girl, chibi, sword');
    assert.equal(nv2.changes.at(-1).fix, '正向加了 sword');
    const again = await t.s.api('POST', `/api/recipes/${RECIPE}/comfy-save`, { version: nv.id, model: PX, batch: j2.id });
    assert.match(again.json.error, /一样，不用存/);
  } finally { await t.done(); }
});

test('页面脚本：出图条有改参数（配方页预填这一版的），出图组有「另存成新的一版」，看图时出图参数有参考图强度和起始', () => {
  const js = pageJs();
  for (const s of ['data-dbtoggle', 'data-dbparam', 'comfy-params?version=', 'data-savebatch', '另存成新的一版', '提示词和这一版不一样', "['参考图起始', g.refStart]", '出图时记下的'])
    assert.ok(js.includes(s), s);
});

test('出图记录和这一版对不上的参数：提示词、负向、步数、CFG、参考图算，seed、LoRA 不算；两边都写了才比', () => {
  const v = { id: 'v1', prompt: 'a, b', negative: 'x', settings: { '模型': 'M', '步数': '28', '参考图强度': '0.6' } };
  const f = x => runMismatch({ version: 'v1', ...x }, v).map(o => o.field);
  assert.deepEqual(f({ gen: { positive: 'a, b ', negative: 'x', seed: 5, steps: 28, cfg: 9 } }), [], 'seed 不比；这一版没写 CFG 不比；空白不算');
  assert.deepEqual(f({ gen: { positive: '<lora:pix:0.6> a, b', negative: 'x' } }), [], 'A1111 写在提示词里的 LoRA 标签不算');
  assert.deepEqual(f({ gen: { positive: 'a, c', negative: 'y', steps: 20, refWeight: 0.8 } }), ['正向提示词', '负向提示词', '步数', '参考图强度']);
  assert.deepEqual(f({ variant: '动作B', gen: { positive: 'other' } }), [], '分支的正向本来就不一样');
  assert.deepEqual(f({ from: 'r1', gen: { positive: 'zzz' } }), [], '修过的另算');
  assert.deepEqual(f({ gen: { positive: 'zzz' }, model: 'Other' }), [], '这一版没有这个模型的提示词，不比');
  // LoRA 加了、改了强度、没挂：按模型 + LoRA 分组算进自己那组（model-ref.js 的 howGroups），不算「和这一版不一样」
  assert.deepEqual(f({ gen: { positive: 'a, b' }, comfy: { loras: [{ file: 'px', strength: 0.4 }] } }), []);
  assert.deepEqual(f({ gen: { positive: 'a, b' }, comfy: {}, how: { model: 'M', loras: [{ file: 'detail', strength: 0.5 }] } }), []);
});

test('读库时每张出图带上 _off：改过参数的有，照这一版出的没有；不写进文件', async () => {
  const t = await setup();
  try {
    const r = t.read(), v = r.versions.at(-1);
    v.uploads = [];
    v.renders = [{ model: PX, prompt: 'pixelart, 1girl', settings: { '模型': PX, '步数': '28' } }];
    t.write(r);
    const plain = await t.draw({ version: v.id, seed: 3 });
    const edited = await t.draw({ version: v.id, steps: 20 });
    const lora = await t.draw({ version: v.id, loras: { 'pixel-art-xl-1.5': 0.3 } });
    const lib = (await t.s.api('GET', '/api/library')).json;
    const runs = lib.recipes.find(x => x.id === RECIPE).runs;
    const off = id => (runs.find(x => x.id === id)._off || []).map(o => o.field);
    assert.deepEqual(off(plain.runs[0]), [], 'seed 固定不算改参数');
    assert.deepEqual(off(edited.runs[0]), ['步数']);
    assert.deepEqual(runs.find(x => x.id === edited.runs[0])._off[0], { field: '步数', run: 20, version: 28 });
    assert.deepEqual(off(lora.runs[0]), [], '改了 LoRA 强度的算进它自己那组（平均分按模型 + LoRA 分组），不标改过参数');
    assert.ok(!JSON.stringify(t.read()).includes('"_off"'), '_off 只给页面看，不写进文件');
  } finally { await t.done(); }
});

test('页面脚本：平均分用 scoredRuns（去掉 _off 的），出图组、对比页、看图时标出来', () => {
  const js = pageJs();
  for (const s of ['const scoredRuns', 'scoredRuns(rs).map(f)', '张不算平均分', 'offNote(s.runs)', '和这一版不一样：', '!x._off?.length'])
    assert.ok(js.includes(s), s);
});

test('设置里的「尺寸」：880×1184、880 x 1184、880*1184 都认，写不出数就不管', () => {
  for (const t of ['880×1184', '880 x 1184', '880X1184', '880 * 1184（3:4）']) assert.deepEqual(settingSize(t), { width: 880, height: 1184 }, t);
  for (const t of ['', undefined, '3:4', '大概竖的']) assert.equal(settingSize(t), null, String(t));
});
