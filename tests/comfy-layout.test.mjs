// ComfyUI 不只认便携版：自己克隆的、Stability Matrix 装的（main.py + venv）也认；extra_model_paths.yaml 里放在别处共用的模型也找得到
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { comfyLayout, isComfyHome, comfyRoot, comfyModelsDir, parseExtraModelPaths, modelFolderDirs, checkWorkflow } from '../app/comfy.mjs';
import { scanModels } from '../app/schemes.mjs';
import { customNodesDir, comfyPython } from '../app/comfy-plugins.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-layout-'));
const touch = (...p) => { const f = path.join(...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };

test('便携版：models、custom_nodes 在 ComfyUI 那一层，Python 是 python_embeded', t => {
  const d = tmp(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  touch(d, 'python_embeded', 'python.exe'); touch(d, 'ComfyUI', 'main.py');
  assert.equal(comfyLayout(d).kind, 'portable');
  assert.equal(comfyModelsDir(d), path.join(d, 'ComfyUI', 'models'));
  assert.equal(customNodesDir(d), path.join(d, 'ComfyUI', 'custom_nodes'));
  assert.equal(comfyPython(d), path.join(d, 'python_embeded', 'python.exe'));
});

test('官方桌面版：ComfyUI + standalone-env，Python 用 standalone-env 里的', t => {
  const d = tmp(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  touch(d, 'standalone-env', 'python.exe'); touch(d, 'ComfyUI', 'main.py');
  assert.equal(comfyLayout(d).kind, 'desktop');
  assert.equal(comfyPython(d), path.join(d, 'standalone-env', 'python.exe'));
  assert.equal(comfyModelsDir(d), path.join(d, 'ComfyUI', 'models'));
});

test('main.py + venv（自己克隆的、Stability Matrix 装的）：就是这一层，Python 用 venv 里的', t => {
  for (const py of [['venv', 'Scripts', 'python.exe'], ['venv', 'bin', 'python'], ['.venv', 'bin', 'python3']]) {
    const d = tmp(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
    touch(d, 'main.py'); fs.mkdirSync(path.join(d, 'comfy'));
    assert.equal(isComfyHome(d), false, '还没有 venv：不算');
    touch(d, ...py);
    assert.deepEqual(comfyLayout(d), { kind: 'venv', root: d, python: path.join(d, ...py) });
    assert.equal(comfyModelsDir(d), path.join(d, 'models'));
    assert.equal(customNodesDir(d), path.join(d, 'custom_nodes'));
  }
});

test('随便一个有 main.py 的文件夹不算 ComfyUI；认不出时路径按便携版算', t => {
  const d = tmp(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  touch(d, 'main.py'); touch(d, 'venv', 'bin', 'python');
  assert.equal(comfyLayout(d), null);
  assert.equal(comfyRoot(d), path.join(d, 'ComfyUI'));
});

test('extra_model_paths.yaml：一段一个 base_path，路径能写多行，注释和 custom_nodes 不算', () => {
  const got = parseExtraModelPaths([
    '#comfyui:',
    '#     base_path: path/to/comfyui/',
    'stability_matrix:',
    '    base_path: /sm/Data/Models',
    '    checkpoints: StableDiffusion',
    '    loras: |',
    '        Lora',
    '        LyCORIS',
    '    custom_nodes: nodes',
    'other:',
    '  is_default: true',
    '  vae: "rel/vae"',
  ].join('\n'), '/comfy');
  assert.deepEqual(got, {
    checkpoints: [path.resolve('/sm/Data/Models', 'StableDiffusion')],
    loras: [path.resolve('/sm/Data/Models', 'Lora'), path.resolve('/sm/Data/Models', 'LyCORIS')],
    vae: [path.resolve('/comfy', 'rel/vae')],
  });
  assert.deepEqual(parseExtraModelPaths(''), {});
  assert.deepEqual(parseExtraModelPaths('一行乱写的东西\n  还有一行'), {});
});

test('放在别处共用的模型：「模型文件」扫得到，查工作流缺不缺文件时也算有', async t => {
  const d = tmp(), shared = tmp(); t.after(() => { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(shared, { recursive: true, force: true }); });
  touch(d, 'main.py'); fs.mkdirSync(path.join(d, 'comfy')); touch(d, 'venv', 'bin', 'python');
  touch(d, 'models', 'checkpoints', 'local.safetensors');
  touch(shared, 'StableDiffusion', 'shared.safetensors');
  fs.writeFileSync(path.join(d, 'extra_model_paths.yaml'), `stability_matrix:\n    base_path: ${shared.replace(/\\/g, '/')}\n    checkpoints: StableDiffusion\n`);
  assert.deepEqual(modelFolderDirs(d, 'checkpoints'), [path.join(d, 'models', 'checkpoints'), path.join(shared, 'StableDiffusion')]);
  const scan = await scanModels(d);
  assert.deepEqual(scan.files.map(f => f.name).sort(), ['local.safetensors', 'shared.safetensors']);
  const graph = { 1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'shared.safetensors' } } };
  assert.deepEqual(checkWorkflow(graph, {}, null, d).missingFiles, []);
  graph[1].inputs.ckpt_name = 'nope.safetensors';
  assert.equal(checkWorkflow(graph, {}, null, d).missingFiles.length, 1);
});
