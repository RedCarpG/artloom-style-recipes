// 代码里自带的模型档案和工作流：档案写的工作流都在，映射指的节点都在；SDXL 文生图、图生图按映射填得进去
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';
import { readWorkflow, findWorkflow, buildGraph, detectMapping } from '../app/comfy.mjs';
import { listModelFiles, schemeStack, FILE_TYPES } from '../app/schemes.mjs';

const MODELS = path.join(ROOT, 'app', 'defaults', 'models');
const WF = path.join(ROOT, 'app', 'defaults', 'workflows');
const FILES = path.join(ROOT, 'app', 'defaults', 'model-files');
const prof = id => ({ id, ...JSON.parse(fs.readFileSync(path.join(MODELS, id + '.json'), 'utf8')) });

test('自带档案写的工作流都在，映射里的节点都在工作流里', () => {
  for (const f of fs.readdirSync(MODELS)) {
    const m = JSON.parse(fs.readFileSync(path.join(MODELS, f), 'utf8'));
    const ids = [m.comfy?.workflow, m.comfy?.refWorkflow, m.img2img?.workflow, ...Object.values(m.operations || {}).map(o => o?.workflow)].filter(Boolean);
    for (const id of ids) {
      const w = readWorkflow(WF, id);
      assert.ok(w, `${f} 用的工作流 ${id} 不在 app/defaults/workflows`);
      for (const [k, t] of Object.entries(w.mapping)) {
        const targets = k === 'images' ? t : k === 'loraAt' ? [[t.model[0], null], ...(t.clip ? [[t.clip[0], null]] : [])] : [t];
        for (const [node, input] of targets) assert.ok(w.graph[node] && (input == null || input in w.graph[node].inputs), `${id} 的 ${k} 指向 #${node}.${input}`);
      }
    }
  }
});

test('自带的模型文件档案：类型认得、写了文件名和架构；方案写的底模、LoRA 都登记了，不写本机路径', () => {
  const files = listModelFiles('');
  assert.ok(files.length >= 5);
  for (const f of files) {
    assert.ok(FILE_TYPES[f.type], `${f.id} 的类型 ${f.type}`);
    assert.ok(f.file && f.arch && f.name, `${f.id} 要有 file、arch、name`);
    assert.doesNotMatch(fs.readFileSync(path.join(FILES, f.id + '.json'), 'utf8'), /[A-Z]:\\\\|\/Users\/|\/home\//, `${f.id} 不写本机路径`);
  }
  for (const n of fs.readdirSync(MODELS)) {
    const m = prof(n.slice(0, -5));
    if (!m.comfy) continue;
    assert.ok(!m.files, `${n}：文件搬进了 model-files，档案不再写 files`);
    for (const slot of ['generate', 'img2img']) {
      const wid = slot === 'generate' ? m.comfy.workflow : m.img2img?.workflow;
      if (wid) schemeStack(m, files, { slot, wf: findWorkflow([WF], wid) }); // 没登记、架构不搭会抛错
    }
  }
});

test('SDXL 文生图（NoobAI 用的）：底模由方案填，提示词、seed、尺寸、步数填进去；没传负向就用官方负向；不接参考图', () => {
  const w = readWorkflow(WF, 'sdxl-t2i');
  const st = schemeStack(prof('noobai-xl-1.1'), listModelFiles(''), { wf: w });
  assert.equal(st.checkpoint, 'NoobAI-XL-v1.1.safetensors');
  assert.deepEqual(st.loras, []);
  const g = buildGraph(w.graph, w.mapping, { ...st, prompt: 'pixel art, 1girl', seed: 42, width: 1024, height: 1024, steps: 25, cfg: 6, sampler: 'euler_ancestral' }, { samplers: ['euler', 'euler_ancestral'] });
  assert.equal(g['6'].inputs.text, 'pixel art, 1girl');
  assert.match(g['7'].inputs.text, /^nsfw, worst quality/);
  assert.equal(g['3'].inputs.seed, 42);
  assert.deepEqual([g['5'].inputs.width, g['5'].inputs.height, g['3'].inputs.steps, g['3'].inputs.cfg], [1024, 1024, 25, 6]);
  assert.equal(g['4'].inputs.ckpt_name, 'NoobAI-XL-v1.1.safetensors');
  assert.equal(buildGraph(w.graph, w.mapping, { checkpoint: 'other-sdxl.safetensors' })['4'].inputs.ckpt_name, 'other-sdxl.safetensors', '换个 SDXL 底模不用另导工作流');
  assert.throws(() => buildGraph(w.graph, w.mapping, { prompt: 'x', images: ['a.png'] }), /接不了参考图/);
  assert.equal(findWorkflow([WF], 'noobai-xl-1.1').id, 'sdxl-t2i', '旧名字（出图记录里记的）还认得');
});

test('SDXL 图生图（转换配方的 AI 改图）：原图接 LoadImage、缩到约 100 万像素再编码，强度接 KSampler 的 denoise；两个 NoobAI 方案都写了 img2img', () => {
  for (const id of ['noobai-xl-1.1', 'noobai-xl-1.1-pixel-lora']) assert.equal(prof(id).img2img?.workflow, 'sdxl-i2i');
  const w = readWorkflow(WF, 'sdxl-i2i');
  assert.ok(!Object.values(w.graph).some(n => n.class_type === 'EmptyLatentImage'), '没有空白画布');
  const g = buildGraph(w.graph, w.mapping, { prompt: 'pixelart, pixel', images: ['src.png'], denoise: 0.4, seed: 5 });
  const load = Object.entries(g).find(([, n]) => n.class_type === 'LoadImage');
  assert.equal(load[1].inputs.image, 'src.png');
  const ks = Object.values(g).find(n => n.class_type === 'KSampler');
  assert.equal(ks.inputs.denoise, 0.4);
  assert.equal(g[ks.inputs.latent_image[0]].class_type, 'VAEEncode');
  assert.throws(() => buildGraph(w.graph, w.mapping, { prompt: 'x', images: ['a.png', 'b.png'] }), /最多接 1 张/, '只有原图一个槽');
  assert.deepEqual(detectMapping(w.graph).mapping.denoise, w.mapping.denoise, '导入时也认得出强度');
  assert.deepEqual(detectMapping(w.graph).mapping.loraAt, w.mapping.loraAt, '导入时也认得出 LoRA 接在哪');
  assert.equal(w.graph['4'].inputs.ckpt_name, readWorkflow(WF, 'sdxl-t2i').graph['4'].inputs.ckpt_name, '和文生图同一个底模');
  assert.equal(findWorkflow([WF], 'noobai-xl-1.1-i2i').id, 'sdxl-i2i');
});

test('SDXL 文生图 + 参考图（IP-Adapter）：认得出映射；LoRA 接在 IP-Adapter 前面；参考图、参考图强度填进去', () => {
  const w = readWorkflow(WF, 'sdxl-t2i-ref');
  const auto = detectMapping(w.graph).mapping;
  for (const k of ['prompt', 'negative', 'seed', 'images', 'refWeight', 'refStart', 'checkpoint', 'loraAt']) assert.deepEqual(auto[k], w.mapping[k], `自动认的 ${k} 和 map 里写的一样`);
  const st = schemeStack(prof('noobai-xl-1.1-pixel-lora'), listModelFiles(''), { slot: 'generate', wf: w });
  const g = buildGraph(w.graph, w.mapping, { ...st, images: ['cirra.png'], refWeight: '0.55', prompt: 'pixel art' });
  assert.equal(g['11'].inputs.image, 'cirra.png');
  assert.equal(g['13'].inputs.weight, 0.55);
  assert.equal(g['13'].inputs.start_at, 0.15, '没写起始照工作流的 0.15');
  assert.equal(buildGraph(w.graph, w.mapping, { ...st, images: ['a.png'], refStart: '0' })['13'].inputs.start_at, 0, '写 0 就从第一步接');
  const lora = Object.entries(g).find(([, n]) => n.class_type === 'LoraLoader');
  assert.ok(lora, '像素 LoRA 接上了');
  assert.deepEqual(g['13'].inputs.model, [lora[0], 0], 'IP-Adapter 吃的是挂了 LoRA 的模型');
  assert.deepEqual(g['3'].inputs.model, ['13', 0], '采样用 IP-Adapter 之后的模型');
  assert.equal(prof('noobai-xl-1.1-pixel-lora').comfy.refWorkflow, 'sdxl-t2i-ref');
});
