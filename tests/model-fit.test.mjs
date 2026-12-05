// 「按这台电脑推荐模型」：判断规则（几种硬件 × 几个模型的期望）、推荐量化、速度、Civitai 标注、读硬件、接口
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCatalog, rateModel, judge, pickQuant, quantQuality, measuredSpeeds, annotateCivitai, fitCivitaiFile, readHardware, cleanGpu, gpuMatches, archKey, estimate } from '../app/model-fit.mjs';
import { startServer, pageJs, PAGE_SCRIPTS } from './helpers.mjs';

const G = 2 ** 30;
const cat = loadCatalog(null);
const byId = id => cat.models.find(m => m.id === id);
// 几台典型的电脑
const PC = {
  '8g': { gpu: 'RTX 3060 Ti', vram: 8 * G, ram: 32 * G, diskFree: 300 * G },
  '24g': { gpu: 'RTX 4090', vram: 24 * G, ram: 64 * G, diskFree: 500 * G },
  '4g': { gpu: 'RTX 3050 Laptop', vram: 4 * G, ram: 16 * G, diskFree: 300 * G },
  '12g16': { gpu: 'RTX 3060', vram: 12 * G, ram: 16 * G, diskFree: 300 * G },
};
const rate = (id, pc) => rateModel(byId(id), PC[pc]);
const recOf = r => r.quants[r.rec];

test('清单：每条都有用途、量化、大小，用途都认得', () => {
  assert.ok(cat.models.length >= 10);
  for (const m of cat.models) {
    assert.ok(m.uses?.length && m.uses.every(u => ['anime', 'real', 'pixel', 'edit', 'video'].includes(u)), m.id);
    assert.ok(m.quants.length && m.quants.every(q => q.bytes > 0 && q.label), m.id);
    assert.ok(m.license && m.licenseShort && m.released, m.id);
  }
  for (const u of ['anime', 'real', 'pixel', 'edit', 'video']) assert.ok(cat.models.some(m => m.uses.includes(u)), u);
});

test('8 GB 显存 + 32 GB 内存：小模型流畅，大模型能跑并说原因，超大的跑不动', () => {
  assert.equal(rate('noobai-xl-1.1', '8g').status, 'smooth');
  assert.equal(rate('wan2.1-t2v-1.3b', '8g').status, 'smooth');
  const zi = rate('z-image-turbo', '8g');
  assert.equal(zi.status, 'smooth'); assert.equal(recOf(zi).label, 'INT8'); // BF16 放不下、NVFP4 只有 RTX 50 能用
  assert.equal(zi.quants.find(q => q.label === 'NVFP4').fit.status, 'no');
  const qw = rate('qwen-image-2.1-turbo', '8g');
  assert.equal(qw.status, 'runs');
  assert.ok(qw.quants[0].fit.reasons.some(r => r.startsWith('文本编码器放内存')), qw.quants[0].fit.reasons.join('；'));
  // Wan 2.2 5B：推荐 Q4_K_M（FP16、Q8 都要放内存）
  const w5 = rate('wan2.2-ti2v-5b', '8g');
  assert.equal(recOf(w5).label, 'Q4_K_M');
  assert.equal(w5.quants.find(q => q.label === 'FP16').fit.status, 'runs');
  const w14 = rate('wan2.1-i2v-14b-480p', '8g');
  assert.equal(w14.status, 'runs');
  assert.match(recOf(w14).fit.reasons[0], /主模型约 .* GB 放内存/);
  const hf = rate('hyperflow-h3-flash', '8g');
  assert.equal(hf.status, 'no'); assert.match(recOf(hf).fit.reasons[0], /显存至少要 16 GB/);
});

test('24 GB 显存：都流畅，推荐画质最好的', () => {
  for (const m of cat.models) assert.equal(rateModel(m, PC['24g']).status, 'smooth', m.id);
  assert.equal(recOf(rate('flux1-dev', '24g')).label, 'Q8_0');
  assert.equal(recOf(rate('z-image-turbo', '24g')).label, 'BF16');
});

test('4 GB 显存 + 16 GB 内存：视频跑不动（光算视频就不够），文本编码器大的也不行', () => {
  for (const m of cat.models.filter(m => m.uses.includes('video'))) assert.equal(rateModel(m, PC['4g']).status, 'no', m.id);
  assert.match(recOf(rate('wan2.1-t2v-1.3b', '4g')).fit.reasons[0], /光算视频/);
  const qw = rate('qwen-image-2.1-turbo', '4g');
  assert.equal(qw.status, 'no'); assert.match(recOf(qw).fit.reasons[0], /显存和内存都不够/);
  assert.equal(rate('noobai-xl-1.1', '4g').status, 'runs'); // SDXL 打包的底模：画图部分放不下一点
});

test('内存少（12 GB 显存 + 16 GB 内存）：放得下显存但内存缓存不下，标「每次要从硬盘重读」', () => {
  const r = rate('wan2.2-i2v-a14b', '12g16'); // 两个 14B 专家都要缓存
  assert.ok(r.quants.some(q => q.fit.reasons.some(x => x.includes('硬盘重读')) || q.fit.status === 'no'));
  assert.equal(rate('noobai-xl-1.1', '12g16').status, 'smooth');
});

test('不知道显存：状态「不知道」，不推测', () => {
  const r = rateModel(byId('noobai-xl-1.1'), { gpu: '', vram: null, ram: 32 * G });
  assert.equal(r.status, 'unknown');
  assert.match(r.quants[0].fit.reasons[0], /开一次 ComfyUI/);
  assert.equal(r.quants[0].secs, null);
  assert.equal(rateModel(byId('flux1-dev'), { vram: null }).rec, -1); // 不知道就不推荐
});

test('硬盘不够：说要多少、剩多少，装好的文件不算', () => {
  const pc = { ...PC['8g'], diskFree: 5 * G };
  const r = rateModel(byId('wan2.1-t2v-1.3b'), pc);
  assert.ok(r.quants[0].fit.reasons.some(x => /硬盘不够：要 .* GB，剩 5\.0 GB/.test(x)));
  const names = new Set(['wan2.1_t2v_1.3b_fp16.safetensors', 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', 'wan_2.1_vae.safetensors']);
  const inst = rateModel(byId('wan2.1-t2v-1.3b'), pc, { names });
  assert.equal(inst.installed, 'FP16'); assert.equal(inst.missingExtras, 0);
  assert.equal(inst.quants[0].fit.download, 0);
  assert.ok(!inst.quants[0].fit.reasons.some(x => x.includes('硬盘')));
  const part = rateModel(byId('wan2.1-t2v-1.3b'), pc, { names: new Set(['wan2.1_t2v_1.3b_fp16.safetensors']) });
  assert.equal(part.missingExtras, 2);
});

test('量化画质、推荐规则、显卡代数', () => {
  assert.equal(quantQuality('BF16'), 1); assert.equal(quantQuality('Q8_0'), 0.97); assert.equal(quantQuality('Q4_K_M'), 0.9); assert.ok(quantQuality('Q3_K_M') < 0.88);
  // 都跑不动：推荐最小的
  const e = { quants: [{ label: 'Q8_0', bytes: 9 }, { label: 'Q3_K_M', bytes: 3 }] };
  assert.equal(pickQuant(e, [{ status: 'no', offload: 0 }, { status: 'no', offload: 0 }]), 1);
  // 画质底线以下的只在别的都不行时推荐
  assert.equal(pickQuant(e, [{ status: 'runs', offload: 0.5 }, { status: 'smooth', offload: 0 }]), 0);
  assert.equal(gpuMatches('RTX 50', 'RTX 5070 Ti'), true); assert.equal(gpuMatches('RTX 50', 'RTX 3060 Ti'), false);
  assert.equal(cleanGpu('cuda:0 NVIDIA GeForce RTX 3060 Ti : cudaMallocAsync'), 'RTX 3060 Ti');
});

test('速度：实测优先（只给装好的），没测按参数量估，显卡越快越短', () => {
  const rows = [
    { status: 'done', model: 'qwen-image-2.1-turbo', seconds: 120, kept: ['a', 'b'] },
    { status: 'done', model: 'qwen-image-2.1-turbo', seconds: 57 },
    { status: 'quote', model: 'qwen-image-2.1-turbo', seconds: 3 },
    { status: 'done', model: 'jimeng', seconds: 40 },
  ];
  const ms = measuredSpeeds(rows);
  assert.deepEqual(ms['qwen-image-2.1-turbo'], { secs: 60, n: 2 });
  const names = new Set(['qwen_image_2.1_turbo_int8_convrot.safetensors']);
  assert.equal(rateModel(byId('qwen-image-2.1-turbo'), PC['8g'], { names, measured: ms }).quants[0].secs, 60);
  assert.notEqual(rateModel(byId('qwen-image-2.1-turbo'), PC['8g'], { measured: ms }).quants[0].secs, 60); // 没装：估计
  const sdxl = byId('noobai-xl-1.1'), f = judge(sdxl, sdxl.quants[0], PC['8g']);
  assert.ok(estimate(sdxl, f, 'RTX 4090') < estimate(sdxl, f, 'RTX 3060 Ti'));
  assert.ok(estimate(sdxl, f, 'RTX 3060 Ti') >= 10 && estimate(sdxl, f, 'RTX 3060 Ti') <= 40);
});

test('Civitai：底模按文件大小判断，LoRA 按它的底模，挑最合适的文件', () => {
  assert.equal(archKey('Illustrious'), 'sdxl'); assert.equal(archKey('Wan Video 2.2 TI2V-5B'), 'wan'); assert.equal(archKey('ZImageTurbo'), 'z-image'); assert.equal(archKey('Hunyuan 1'), '');
  const items = [
    { type: 'Checkpoint', versions: [{ baseModel: 'Flux.1 D', files: [{ id: 1, name: 'big-fp16.safetensors', fp: 'fp16', bytes: 23.8e9 }, { id: 2, name: 'small-fp8.safetensors', fp: 'fp8', bytes: 11.9e9 }, { id: 3, name: 'q4.gguf', bytes: 6.8e9 }] }] },
    { type: 'LORA', versions: [{ baseModel: 'Illustrious', files: [{ id: 4, name: 'l.safetensors', bytes: 2e8 }] }] },
    { type: 'VAE', versions: [{ baseModel: 'SDXL 1.0', files: [{ id: 5, name: 'v.safetensors', bytes: 3e8 }] }] },
    { type: 'Checkpoint', versions: [{ baseModel: 'Other', files: [{ id: 6, name: 'x.safetensors', bytes: 5e9 }] }] },
  ];
  annotateCivitai(items, PC['8g'], cat);
  const [flux, lora, vae, other] = items.map(m => m.versions[0]);
  assert.equal(flux.files[0].fit.status, 'runs'); assert.ok(flux.files[0].fit.offload > 0.5); // FP16 大半放内存
  assert.equal(flux.fitBest, 3); // 8 GB 上 Q4 最合适
  assert.equal(lora.files[0].fit.status, 'smooth'); assert.equal(lora.files[0].fit.onBase, 'NoobAI-XL 1.1');
  assert.equal(vae.files[0].fit, null); assert.equal(other.files[0].fit, null);
  assert.equal(fitCivitaiFile({ type: 'Checkpoint', base: 'SDXL 1.0', file: { bytes: 6.9e9 } }, PC['8g'], cat).status, 'smooth');
});

test('读硬件：ComfyUI 读到的优先并要存；没开用上次的；手填的显存优先、不去问 ComfyUI', async () => {
  const stats = { system: { ram_total: 32 * G }, devices: [{ name: 'cuda:0 NVIDIA GeForce RTX 3060 Ti : cudaMallocAsync', type: 'cuda', vram_total: 8 * G }] };
  let asked = 0;
  const ok = async () => { asked++; return { ok: true, json: async () => stats }; };
  const down = async () => { asked++; throw new Error('ECONNREFUSED'); };
  const statfs = () => ({ bavail: 1000, bsize: 4096 });
  const a = await readHardware({ url: 'http://x', diskDir: '.', fetchFn: ok, statfs, now: 1000 });
  assert.equal(a.hw.gpu, 'RTX 3060 Ti'); assert.equal(a.hw.from, 'comfyui'); assert.equal(a.hw.diskFree, 4096000);
  assert.ok(a.last);
  const same = await readHardware({ url: 'http://x', settings: { hardwareLast: a.last }, fetchFn: ok, now: 2000 });
  assert.equal(same.last, null); // 没变就不重写设置
  const b = await readHardware({ url: 'http://x', settings: { hardwareLast: a.last }, fetchFn: down, totalmem: 16 * G });
  assert.equal(b.hw.from, 'last'); assert.equal(b.hw.vram, 8 * G); assert.equal(b.last, null);
  const none = await readHardware({ url: 'http://x', fetchFn: down, totalmem: 16 * G });
  assert.equal(none.hw.vram, null); assert.equal(none.hw.ram, 16 * G); assert.equal(none.hw.from, 'none');
  asked = 0;
  const m = await readHardware({ url: 'http://x', settings: { hardware: { vramGB: 12, ramGB: 64 } }, fetchFn: ok });
  assert.equal(asked, 0); assert.equal(m.hw.vram, 12 * G); assert.equal(m.hw.ram, 64 * G); assert.equal(m.hw.from, 'manual');
});

test('数据文件夹的 model-catalog.json：同 id 换掉、hidden 去掉、新加的排进去', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-fit-'));
  try {
    fs.writeFileSync(path.join(dir, 'model-catalog.json'), JSON.stringify({ models: [
      { id: 'flux1-dev', hidden: true },
      { id: 'my-model', name: '我的', uses: ['anime'], quants: [{ label: 'FP16', bytes: 1e9 }], extras: [] },
    ] }));
    const c = loadCatalog(dir);
    assert.ok(!c.models.some(m => m.id === 'flux1-dev'));
    assert.equal(c.models.find(m => m.id === 'my-model')._from, 'data');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('接口：/api/model-fit 按手填的硬件判断，手填能改能清；页面脚本在 index.html 里', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-fit-'));
  const settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ hardware: { vramGB: 8, ramGB: 32 } }));
  const srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0' });
  try {
    const r = (await srv.api('GET', '/api/model-fit')).json;
    assert.equal(r.manual, true); assert.equal(r.hw.vram, 8 * G); assert.equal(r.hw.from, 'manual');
    assert.equal(r.uses.video, '视频');
    assert.equal(r.models.find(m => m.id === 'wan2.1-t2v-1.3b').status, 'smooth');
    assert.equal(r.models.find(m => m.id === 'hyperflow-h3-flash').status, 'no');
    const big = await srv.api('POST', '/api/model-fit/hardware', { vramGB: 32, ramGB: 128 });
    assert.equal(big.status, 200); assert.equal(big.json.hw.vram, 32 * G);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')).hardware, { vramGB: 32, ramGB: 128 });
    assert.equal((await srv.api('GET', '/api/model-fit')).json.models.find(m => m.id === 'hyperflow-h3-flash').status, 'smooth');
    assert.equal((await srv.api('POST', '/api/model-fit/hardware', { vramGB: -1 })).status, 400);
    const clr = await srv.api('POST', '/api/model-fit/hardware', {});
    assert.equal(clr.json.manual, false);
    assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).hardware, undefined);
  } finally { await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
  assert.ok(PAGE_SCRIPTS().includes('model-fit.js'));
  assert.match(pageJs(), /function paintModelFit/);
});
