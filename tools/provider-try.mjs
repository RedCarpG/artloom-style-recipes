#!/usr/bin/env node
// 试一家在线出图接口（app/providers.mjs）：先看报价，加 --yes 才真出一张。和出图命令（tools/draw.mjs）是分开的，
// 不记草稿、不记出图记录，图存到 tmp/provider-try/。用来在把某一家接进出图命令之前，先在自己电脑上确认它真能出图。
//
//   node tools/provider-try.mjs --list                                   有哪几家、各有哪些模型、key 设了没有
//   node tools/provider-try.mjs <接口>:<模型> "提示词" [--ratio 1:1] [--resolution 2K] [--count 1] [--ref 图片]…   只报价
//   node tools/provider-try.mjs <接口>:<模型> "提示词" … --yes            真出图（花钱）
// key：环境变量（--list 里写着叫什么），或 app/settings.local.json 的 providerKeys.<接口>
import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir, ROOT, SETTINGS_FILE } from '../app/datadir.mjs';
import { readSettingsFile } from '../app/settings-file.mjs';
import { listProviders, findModel, providerKey, quoteJob, livePrice, jobProblem, runProvider, extOf } from '../app/providers.mjs';

const argv = process.argv.slice(2), o = { ref: [], _: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--list' || a === '--yes') o[a.slice(2)] = true;
  else if (a === '--ref') o.ref.push(argv[++i]);
  else if (a.startsWith('--')) o[a.slice(2)] = argv[++i];
  else o._.push(a);
}
const fail = m => { console.error(m); process.exit(1); };
let data = null;
try { data = resolveDataDir(); } catch { /* 没有数据文件夹也能试：只用自带的档案 */ }
const settingsFile = process.env.RECIPE_SETTINGS || SETTINGS_FILE;
let settings = {};
try { settings = readSettingsFile(settingsFile) || {}; } catch { /* 没有设置文件 */ }
const providers = listProviders(data);

if (o.list || !o._.length) {
  for (const p of providers) {
    console.log(`${p.id}  ${p.name}  key：${providerKey(p, { settings }) ? '有' : `没有（环境变量 ${p.keyEnv}）`}`);
    if (p.note) console.log('  ' + p.note);
    for (const m of p.models) console.log(`  ${p.id}:${m.id}${m.name ? '  ' + m.name : ''}${m.maxRefs === 0 ? '  不收参考图' : m.maxRefs ? `  参考图最多 ${m.maxRefs} 张` : ''}`);
  }
  process.exit(0);
}
const hit = findModel(providers, o._[0]);
if (!hit) fail(`没有这个接口：${o._[0]}。写成 <接口>:<模型>，--list 看有哪些`);
const { provider: p, model: m } = hit;
const mimes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const job = { prompt: o._[1] || '', ratio: o.ratio || '1:1', resolution: o.resolution, count: Number(o.count) || 1,
  refs: o.ref.map(f => { if (!fs.existsSync(f)) fail('找不到参考图：' + f); return { data: fs.readFileSync(f), mime: mimes[path.extname(f).toLowerCase()] || 'image/png' }; }) };
const bad = jobProblem(p, m, job);
if (bad) fail(bad);
const key = providerKey(p, { settings });
if (!m.price) { try { const live = await livePrice(p, m, key); if (live) m.price = live; } catch { /* 查不到就照实说不知道 */ } }
const q = quoteJob(p, m, job);
console.log(`${p.name} · ${m.name || m.id} · ${job.ratio} · ${job.count} 张`);
console.log(q.known ? `大约 ${q.total} ${q.currency}（一张 ${q.perImage}）。${q.note}` : `价钱不知道：${q.note}`);
if (!o.yes) { console.log('只报了价，没有出图。确认要出就加 --yes'); process.exit(10); }
try {
  const r = await runProvider(p, m, job, { key, onStep: t => console.log(t) });
  const dir = path.join(ROOT, 'tmp', 'provider-try');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  r.images.forEach((im, i) => { const f = path.join(dir, `${p.id}_${stamp}${i ? '_' + (i + 1) : ''}${extOf(im.mime)}`); fs.writeFileSync(f, im.data); console.log('存好了：' + f); });
  if (r.cost) console.log(`实际花了 ${r.cost.amount} ${r.cost.currency}`);
} catch (e) { fail(e.message); }
