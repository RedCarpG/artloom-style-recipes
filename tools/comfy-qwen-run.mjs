// 用本机 ComfyUI 的 Qwen-Image-2.1 Turbo 出一张：上传参考图、按官方模板的节点和参数拼 API 工作流、等结果、存到 out 目录
// 用法：先开 ComfyUI（双击便携版里的 run_nvidia_gpu.bat），再 node tools/comfy-qwen-run.mjs <job.json>
// job = { refs: [参考图路径，按配方 uploads 的顺序], prompt（用 <image1>… 指代参考图）, width, height, seed, resolution, out（存图的文件夹）, prefix }
// 出的 PNG 里带着整个工作流，放进配方的 outputs 文件夹，ArtLoom 会自动认出模型和参数
import fs from 'node:fs';
import path from 'node:path';

const C = 'http://127.0.0.1:8188';
const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const t0 = Date.now();
const lap = m => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);

async function upload(file) {
  const fd = new FormData();
  const ext = path.extname(file).toLowerCase();
  const type = ext === '.webp' ? 'image/webp' : ext === '.png' ? 'image/png' : 'image/jpeg';
  fd.append('image', new Blob([fs.readFileSync(file)], { type }), 'ref_' + path.basename(file).replace(/[^\w.-]/g, '_'));
  fd.append('overwrite', 'true');
  const r = await fetch(C + '/upload/image', { method: 'POST', body: fd });
  if (!r.ok) throw new Error('upload ' + r.status + ' ' + await r.text());
  return (await r.json()).name;
}

const names = [];
for (const f of job.refs) names.push(await upload(f));
lap('上传参考图 ' + names.join(', '));

const g = {
  '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_turbo_int8_convrot.safetensors', weight_dtype: 'default' } },
  '2': { class_type: 'QwenImage21Cache', inputs: { model: ['1', 0], device: 'auto', dtype: 'default' } },
  '3': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_8b_int8_convrot.safetensors', type: 'qwen_image', device: 'default' } },
  '4': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' } },
  '10': { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['3', 0], vae: ['4', 0], prompt: job.prompt, negative_prompt: '', resolution: job.resolution ?? 1024 } },
  '11': { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0' } },
  '12': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
  '13': { class_type: 'RandomNoise', inputs: { noise_seed: job.seed ?? 424242 } },
  '14': { class_type: 'CFGGuider', inputs: { model: ['2', 0], positive: ['10', 0], negative: ['10', 1], cfg: 1 } },
  '15': { class_type: 'EmptyLatentImage', inputs: { width: job.width ?? 1344, height: job.height ?? 768, batch_size: 1 } },
  '16': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['13', 0], guider: ['14', 0], sampler: ['12', 0], sigmas: ['11', 0], latent_image: ['15', 0] } },
  '17': { class_type: 'VAEDecode', inputs: { samples: ['16', 0], vae: ['4', 0] } },
  '18': { class_type: 'SaveImage', inputs: { images: ['17', 0], filename_prefix: job.prefix || 'recipe/qwen' } },
};
names.forEach((n, i) => {
  g[String(20 + i)] = { class_type: 'LoadImage', inputs: { image: n } };
  g['10'].inputs[`images.image_${i + 1}`] = [String(20 + i), 0];
});

const r = await fetch(C + '/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: g, client_id: 'style-recipes' }) });
const body = await r.json();
if (!r.ok || body.error) { console.log(JSON.stringify(body, null, 1).slice(0, 3000)); process.exit(1); }
const id = body.prompt_id;
lap('已提交 ' + id);

let last = '';
for (;;) {
  await new Promise(res => setTimeout(res, 3000));
  const h = await (await fetch(C + '/history/' + id)).json();
  const e = h[id];
  if (!e) { const q = await (await fetch(C + '/queue')).json(); const s = `排队中/运行中 ${q.queue_running.length}/${q.queue_pending.length}`; if (s !== last) { lap(s); last = s; } continue; }
  if (e.status?.status_str === 'error') { console.log(JSON.stringify(e.status.messages, null, 1).slice(0, 3000)); process.exit(1); }
  const imgs = Object.values(e.outputs || {}).flatMap(o => o.images || []);
  if (!imgs.length) continue;
  fs.mkdirSync(job.out, { recursive: true });
  for (const im of imgs) {
    const u = `${C}/view?filename=${encodeURIComponent(im.filename)}&subfolder=${encodeURIComponent(im.subfolder)}&type=${im.type}`;
    const buf = Buffer.from(await (await fetch(u)).arrayBuffer());
    const dst = path.join(job.out, im.filename);
    fs.writeFileSync(dst, buf);
    lap('存好 ' + dst + ' ' + buf.length + 'B');
  }
  const msgs = (e.status?.messages || []).filter(m => m[0] === 'execution_success' || m[0] === 'execution_start');
  if (msgs.length === 2) console.log('ComfyUI 记录的执行耗时', ((msgs[1][1].timestamp - msgs[0][1].timestamp) / 1000).toFixed(1) + 's');
  break;
}
