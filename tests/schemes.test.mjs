// 模型分两层：出图方案按 comfy.checkpoint、comfy.loras 把底模、LoRA 接进通用工作流
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, startServer } from './helpers.mjs';
import { readWorkflow, findWorkflow, buildGraph, detectMapping, stripLoras } from '../app/comfy.mjs';
import { listModelFiles, schemeStack, schemeParts, schemeLabel, matchScheme, withBase } from '../app/schemes.mjs';

const WF = path.join(ROOT, 'app', 'defaults', 'workflows');
const LEGACY = path.join(ROOT, 'tests', 'fixtures', 'legacy-workflows'); // 以前写死像素 LoRA 的两份工作流（原样留着对比）
const MODELS = path.join(ROOT, 'app', 'defaults', 'models');
const prof = id => ({ id, ...JSON.parse(fs.readFileSync(path.join(MODELS, id + '.json'), 'utf8')) });
const FILES = listModelFiles('');
const loadWf = id => findWorkflow([WF], id);
const legacy = name => JSON.parse(fs.readFileSync(path.join(LEGACY, name + '.json'), 'utf8'));

// 两张图比结构：LoRA 节点按「第几个 LoRA」改名成 L1、L2…，再比每个节点的类型、连线和参数（占位提示词、存图前缀不比）
function canon(g) {
  const loras = Object.keys(g).filter(k => /^LoraLoader/.test(g[k].class_type));
  // 按串的顺序排：从接着读底模节点的那个开始
  loras.sort((a, b) => (loras.includes(g[a].inputs.model[0]) ? 1 : 0) - (loras.includes(g[b].inputs.model[0]) ? 1 : 0));
  const name = id => loras.includes(id) ? 'L' + (loras.indexOf(id) + 1) : id;
  const out = {};
  for (const [id, n] of Object.entries(g)) {
    const inputs = {};
    for (const [k, v] of Object.entries(n.inputs)) {
      if (k === 'filename_prefix' || (k === 'text' && n.class_type === 'CLIPTextEncode')) continue;
      inputs[k] = Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' ? [name(v[0]), v[1]] : v;
    }
    out[name(id)] = { class_type: n.class_type, inputs };
  }
  return out;
}

test('NoobAI + 像素：按方案拼出来的图和原来写死 LoRA 的工作流一样（LoRA 文件、接线；强度现在是方案的 0.6）——文生图和图生图', () => {
  const p = prof('noobai-xl-1.1-pixel-lora');
  for (const [slot, wid, old] of [['generate', p.comfy.workflow, 'noobai-xl-1.1-pixel-lora'], ['img2img', p.img2img.workflow, 'noobai-xl-1.1-pixel-lora-i2i']]) {
    const w = loadWf(wid);
    const st = schemeStack(p, FILES, { slot, wf: w });
    // 自带方案用 0.6（作者建议 0.75），强度写在方案里
    assert.deepEqual(st.loras.map(l => [l.name, l.strength]), [['illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', 0.6]]);
    const img = slot === 'img2img' ? { images: ['source.png'] } : {}; // 不传图的话读图节点会被去掉
    const built = buildGraph(w.graph, w.mapping, { checkpoint: st.checkpoint, loras: st.loras, ...img });
    const lora = Object.values(built).find(n => n.class_type === 'LoraLoader');
    assert.deepEqual([lora.inputs.strength_model, lora.inputs.strength_clip], [0.6, 0.6], '强度照方案');
    // 强度换回旧工作流写死的 0.75，整张图和旧工作流一样
    const same = buildGraph(w.graph, w.mapping, { checkpoint: st.checkpoint, loras: st.loras.map(l => ({ ...l, strength: 0.75 })), ...img });
    assert.deepEqual(canon(same), canon(legacy(old)), `${slot}：和旧工作流 ${old} 节点等价`);
  }
});

test('旧名字的工作流（写死 LoRA 的那两份）还认得：没写 comfy.loras 的旧档案照旧挂像素 LoRA 0.75', () => {
  for (const old of ['noobai-xl-1.1-pixel-lora', 'noobai-xl-1.1-pixel-lora-i2i']) {
    const w = loadWf(old);
    assert.ok(w && /^sdxl-/.test(w.id), old + ' 指到通用工作流');
    assert.equal(w.aliasOf, old);
    // 数据文件夹里用户以前覆盖的旧档案：comfy.workflow 写旧名字，没有 checkpoint、loras
    const oldProf = { id: 'noobai-xl-1.1-pixel-lora', name: 'NoobAI-XL 1.1 + 像素 LoRA（ComfyUI）', comfy: { workflow: old } };
    const st = schemeStack(oldProf, FILES, { wf: w });
    assert.deepEqual(st.loras.map(l => [l.name, l.strength]), [['illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', 0.75]]);
    assert.deepEqual(canon(buildGraph(w.graph, w.mapping, { ...st, ...(/i2i/.test(old) ? { images: ['source.png'] } : {}) })), canon(legacy(old)), '出的图和以前一样');
  }
  // 新档案写了 loras: [] 就是不挂（不被别名的 LoRA 顶替）
  assert.deepEqual(schemeStack({ id: 'x', comfy: { workflow: 'noobai-xl-1.1-pixel-lora', loras: [] } }, FILES, { wf: loadWf('noobai-xl-1.1-pixel-lora') }).loras, []);
  assert.equal(loadWf('noobai-xl-1.1').aliasLoras, undefined, '普通 NoobAI 的旧名字不带 LoRA');
});

test('Qwen-Image：文本编码器单独读的，LoRA 用 LoraLoaderModelOnly，接在 UNETLoader 和 QwenImage21Cache 之间', () => {
  const w = readWorkflow(WF, 'qwen-image-2.1-turbo');
  assert.deepEqual(w.mapping.loraAt, { model: ['1', 0], clip: null });
  assert.equal(w.mapping.checkpoint, undefined, '底模是 UNETLoader 读的，方案不填底模');
  const files = [...FILES, { id: 'qwen-style', type: 'lora', arch: 'qwen-image', file: 'qwen-style.safetensors', strength: 0.9 }];
  const st = schemeStack({ id: 'q', comfy: { workflow: 'qwen-image-2.1-turbo', loras: [{ file: 'qwen-style' }] } }, files, { wf: w });
  assert.deepEqual(st.loras, [{ id: 'qwen-style', name: 'qwen-style.safetensors', strength: 0.9 }], '没写强度用模型文件的建议强度');
  const g = buildGraph(w.graph, w.mapping, { ...st, images: ['a.png'] });
  const [id, lora] = Object.entries(g).find(([, n]) => /^LoraLoader/.test(n.class_type));
  assert.equal(lora.class_type, 'LoraLoaderModelOnly');
  assert.deepEqual(lora.inputs, { lora_name: 'qwen-style.safetensors', strength_model: 0.9, model: ['1', 0] });
  assert.deepEqual(g['2'].inputs.model, [id, 0], 'QwenImage21Cache 改接 LoRA');
  assert.deepEqual(g['10'].inputs.clip, ['3', 0], '文本编码不动');
  // SDXL 的 LoRA 挂到 Qwen 上：拒绝
  assert.throws(() => schemeStack({ id: 'q', name: 'Q', comfy: { workflow: 'qwen-image-2.1-turbo', loras: [{ file: 'pixel-art-xl-1.5' }] } }, FILES, { wf: w }), /sdxl 的 LoRA，挂不到/);
});

test('导入的工作流里已经有 LoRA：认出来；方案的 LoRA 接在它后面；同一个文件不重复接；「交给方案管」拿掉后等于通用工作流', () => {
  const g0 = legacy('noobai-xl-1.1-pixel-lora');
  const d = detectMapping(g0);
  assert.deepEqual(d.loras, [{ node: '10', name: 'illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', strength: 0.75, clip: 0.75 }]);
  assert.deepEqual(d.mapping.loraAt, { model: ['10', 0], clip: ['10', 1] }, '接在自带 LoRA 后面');
  assert.deepEqual(d.mapping.checkpoint, ['4', 'ckpt_name']);
  // 方案再挂一个角色 LoRA：串成 底模 → 像素 → 角色 → 采样
  const g = buildGraph(g0, d.mapping, { loras: [{ name: 'cirra-v1.safetensors', strength: 0.8 }, { name: 'illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', strength: 0.5 }] });
  const added = Object.entries(g).filter(([id, n]) => n.class_type === 'LoraLoader' && id !== '10');
  assert.equal(added.length, 1, '像素 LoRA 工作流里已经有了，不再接一个');
  const [cid, cn] = added[0];
  assert.deepEqual([cn.inputs.model, cn.inputs.clip], [['10', 0], ['10', 1]]);
  assert.deepEqual(g['3'].inputs.model, [cid, 0]);
  assert.deepEqual([g['6'].inputs.clip, g['7'].inputs.clip], [[cid, 1], [cid, 1]]);
  assert.equal(g['10'].inputs.strength_model, 0.75, '工作流自带的强度不动');
  assert.match(g._notes.join(), /已经有 illustrious-pixel-art/);
  assert.ok(!JSON.stringify(g).includes('_notes'), '_notes 不进提交给 ComfyUI 的 JSON');
  // 交给方案管：拿掉自带的 LoRA，接线回到底模
  const s = stripLoras(g0);
  assert.ok(!Object.values(s).some(n => /^LoraLoader/.test(n.class_type)));
  assert.deepEqual(canon(s), canon(readWorkflow(WF, 'sdxl-t2i').graph));
  assert.deepEqual(detectMapping(s).mapping.loraAt, { model: ['4', 0], clip: ['4', 1] });
});

test('LoRA 写错了说清楚：没登记、不是 LoRA、强度不对；认不出 LoRA 接在哪的工作流拒绝', () => {
  const w = loadWf('sdxl-t2i');
  const bad = loras => schemeStack({ id: 'x', name: 'X', comfy: { workflow: 'sdxl-t2i', checkpoint: 'noobai-xl-1.1', loras } }, FILES, { wf: w });
  assert.throws(() => bad([{ file: 'nope' }]), /nope 没登记/);
  assert.throws(() => bad([{ file: 'noobai-xl-1.1' }]), /不是 LoRA/);
  assert.throws(() => bad([{ file: 'pixel-art-xl-1.5', strength: 5 }]), /-2～2/);
  assert.deepEqual(bad([{ file: 'illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', strength: 0.6, clip: 0.3 }]).loras,
    [{ id: 'pixel-art-xl-1.5', name: 'illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors', strength: 0.6, clip: 0.3 }], '也能直接写文件名');
  assert.throws(() => schemeStack({ id: 'x', comfy: { checkpoint: 'nope' } }, FILES), /底模 nope 没登记/);
  const weird = { 1: { class_type: 'Mystery', inputs: { seed: 1 } }, 2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } } };
  assert.throws(() => buildGraph(weird, {}, { loras: [{ name: 'a.safetensors', strength: 1 }] }), /认不出 LoRA 接在哪/);
  assert.throws(() => buildGraph(weird, {}, { checkpoint: 'a.safetensors' }), /认不出底模填在哪/);
  // 操作在方案里写了 loras: false：不挂
  assert.deepEqual(schemeStack({ id: 'x', comfy: { loras: [{ file: 'pixel-art-xl-1.5' }] }, operations: { 'fix-face': { loras: false } } }, FILES, { slot: 'fix-face' }).loras, []);
});

test('方案的组成：label、底模、LoRA、别的文件；在线模型没有组成；拖进来的图按底模 + LoRA 认方案', () => {
  const px = schemeParts(prof('noobai-xl-1.1-pixel-lora'), FILES, loadWf);
  assert.equal(px.label, 'NoobAI-XL 1.1 + 像素 LoRA 0.6');
  assert.equal(px.base.id, 'noobai-xl-1.1');
  assert.deepEqual(px.loras.map(l => [l.file.id, l.strength, l.from]), [['pixel-art-xl-1.5', 0.6, 'scheme']]);
  assert.deepEqual(px.workflows, { generate: 'sdxl-t2i', ref: 'sdxl-t2i-ref', img2img: 'sdxl-i2i', inpaint: 'sdxl-inpaint' });
  assert.deepEqual(px.optional, ['noob-ipadapter', 'clip-vit-h'], '带参考图的工作流多出的 IP-Adapter 文件是可选的');
  assert.equal(schemeParts(prof('noobai-xl-1.1'), FILES, loadWf).label, 'NoobAI-XL 1.1');
  const q = schemeParts(prof('qwen-image-2.1-turbo'), FILES, loadWf);
  assert.equal(q.base.id, 'qwen-image-2.1-turbo-int8');
  assert.deepEqual(q.others.map(f => f.type).sort(), ['text-encoder', 'vae']);
  assert.deepEqual(q.unknown, []);
  assert.equal(schemeParts(prof('seedream-5.5'), FILES, loadWf), null);
  assert.equal(schemeLabel(prof('seedream-5.5'), null), 'Seedream 5.5');
  const models = ['noobai-xl-1.1', 'noobai-xl-1.1-pixel-lora', 'qwen-image-2.1-turbo', 'seedream-5.5'].map(prof);
  assert.equal(matchScheme({ checkpoint: 'NoobAI-XL-v1.1', loras: [{ name: 'illustrious-pixel-art-xl-1.5-by-creativehotia', weight: 0.75 }] }, models, FILES, loadWf).scheme.id, 'noobai-xl-1.1-pixel-lora');
  assert.equal(matchScheme({ checkpoint: 'NoobAI-XL-v1.1' }, models, FILES, loadWf).scheme.id, 'noobai-xl-1.1');
  assert.equal(matchScheme({ checkpoint: 'something-else' }, models, FILES, loadWf), null);
});

test('方案继承 basedOn：没写的栏沿用（只一层），实测结果不继承', () => {
  const base = prof('noobai-xl-1.1-pixel-lora');
  const [, kid] = withBase([base, { id: 'cirra-pixel', name: 'NoobAI + Cirra + 像素', basedOn: base.id, comfy: { workflow: 'sdxl-t2i', checkpoint: 'noobai-xl-1.1', loras: [] } }]);
  assert.equal(kid.promptStyle, base.promptStyle);
  assert.equal(kid.name, 'NoobAI + Cirra + 像素');
  assert.deepEqual(kid.comfy.loras, []);
  assert.equal(kid.strengths, undefined);
  assert.equal(kid.status, undefined);
  assert.ok(kid._inherited.includes('promptStyle'));
});

test('出图方案的命令行 --needs（tools/setup.ps1 查缺文件用）', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'app', 'schemes.mjs'), '--needs', 'noobai-xl-1.1-pixel-lora', 'nope'], { encoding: 'utf8' }));
  assert.deepEqual(out[0].files.map(f => [f.type, f.folder, !!f.optional]), [['底模', 'checkpoints', false], ['LoRA', 'loras', false], ['IP-Adapter', 'ipadapter', true], ['图像编码器', 'clip_vision', true]]);
  assert.equal(out[1].error, '没有这个方案');
});

test('页面接口：模型列表带组成和模型文件；「检查本机」按组成查文件，旧格式档案照旧按 files 文字查', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-comfyhome-'));
  fs.mkdirSync(path.join(home, 'ComfyUI', 'models', 'loras'), { recursive: true });
  fs.writeFileSync(path.join(home, 'ComfyUI', 'models', 'loras', 'illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors'), 'x');
  const settings = path.join(home, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ comfyHome: home }));
  const s = await startServer({ RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0' });
  try {
    // 旧格式：数据文件夹里用户自己的档案还写着 files 文字
    fs.mkdirSync(path.join(s.data, 'models'), { recursive: true });
    fs.writeFileSync(path.join(s.data, 'models', 'old-style.json'), JSON.stringify({ name: '旧档案', tool: 'ComfyUI', comfy: { workflow: 'noobai-xl-1.1' }, files: { 底模: 'NoobAI-XL-v1.1.safetensors（7GB）→ ComfyUI\\models\\checkpoints' } }));
    const lib = (await s.api('GET', '/api/library')).json;
    const px = lib.models.find(m => m.id === 'noobai-xl-1.1-pixel-lora');
    assert.equal(px._parts.label, 'NoobAI-XL 1.1 + 像素 LoRA 0.6');
    assert.equal(lib.models.find(m => m.id === 'seedream-5.5')._parts, null);
    assert.ok(lib.modelFiles.some(f => f.id === 'pixel-art-xl-1.5'));
    const c = (await s.api('GET', '/api/models/noobai-xl-1.1-pixel-lora/check')).json;
    assert.deepEqual(c.files.map(f => [f.label, f.found, !!f.optional]), [['底模', false, false], ['IP-Adapter', false, true], ['图像编码器', false, true], ['LoRA', true, false]], 'IP-Adapter 的两个文件只有用参考图时要，标可选');
    const old = (await s.api('GET', '/api/models/old-style/check')).json;
    assert.deepEqual(old.files.map(f => [f.label, f.found]), [['底模', false]]);
    assert.equal(old.workflow, true, '旧工作流名字也找得到');
  } finally { await s.stop(); fs.rmSync(home, { recursive: true, force: true }); }
});
