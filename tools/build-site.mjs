// 生成 GitHub Pages 上的静态网站：介绍页 + 能浏览的演示版 ArtLoom。不手工维护第二份前端。
//   node tools/build-site.mjs [--out 目录]（默认 tmp/site）
// 做的事：
//   1. 演示数据 = examples/data + site/demo-data（只有 JSON），拷到临时文件夹
//   2. 数据里用到的图：site/demo-images.json 里给了地址的下载下来（用户以后挑的真图），其余生成占位图（纯色块 + 文字）
//   3. 用这份临时数据在随机端口起一个真的 ArtLoom 后台，把读的接口（/api/library、工作流）存成 JSON，然后关掉
//   4. 输出：<out>/index.html（介绍页，site/index.html）、<out>/app/（app/public 原样拷过去，<html> 加 data-demo，
//      再加 demo/api/*.json 和 demo/data/ 里的图）、<out>/.nojekyll
// 全部用相对地址，放在任何子路径下都能打开（主站 /仓库名/、PR 预览 /仓库名/pr-preview/pr-N/）。
// 不读用户的数据文件夹，不碰 17567 上的 ArtLoom。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { placeholderPng } from './placeholder-png.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMG = /\.(png|jpe?g|webp|gif)$/i;
// 演示版里只读的接口：除了 /api/library，再存这些（工作流的详情按列表一个个存）
const SNAPSHOT = ['/api/workflows', '/api/model-fit']; // 「适合这台电脑」按下面手填的 8 GB 显存、32 GB 内存算

// 比例（「16:9」「4:3」）→ 占位图尺寸，长边 1024
function sizeFor(ratio, fallback) {
  const m = /^(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)/.exec(String(ratio || ''));
  const [w, h] = m ? [Number(m[1]), Number(m[2])] : fallback;
  return w >= h ? [1024, Math.round(1024 * h / w)] : [Math.round(1024 * w / h), 1024];
}

// 数据里引用到的每张图：{ rel: 相对数据文件夹的路径, size: [w, h], label }
export function referencedImages(data) {
  const out = new Map();
  const add = (rel, size, label) => { rel = rel.split(path.sep).join('/'); if (IMG.test(rel) && !out.has(rel)) out.set(rel, { rel, size, label }); };
  const dirs = kind => { try { return fs.readdirSync(path.join(data, kind), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return []; } };
  const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));
  for (const id of dirs('characters')) {
    const c = json(path.join(data, 'characters', id, 'character.json'));
    // 三视图、表情表是横的一长条，别的人设图是竖的
    for (const r of c.refs || []) add(`characters/${id}/${r.file}`, /turnaround|expressions/.test(r.file) ? [1280, 720] : [768, 1024], `${c.name} ref`);
  }
  for (const id of dirs('styles')) {
    const s = json(path.join(data, 'styles', id, 'style.json'));
    for (const r of s.refs || []) add(`styles/${id}/${r.file}`, [1024, 768], `${s.id} style ref`);
  }
  for (const id of dirs('recipes')) {
    const r = json(path.join(data, 'recipes', id, 'recipe.json'));
    for (const v of r.versions || []) for (const u of v.uploads || []) add(u.file, [768, 1024], 'ref');
    // 转换配方：原图（sources）和转出来的图，按竖图算
    for (const x of Object.values(r.sources || {})) add(`recipes/${id}/${x.file}`, [768, 1024], 'source');
    for (const x of r.runs || []) {
      const v = (r.versions || []).find(v => v.id === x.version);
      add(`recipes/${id}/${x.file}`, r.kind === 'convert' ? [768, 1024] : sizeFor(v?.settings?.['比例'], [4, 3]), `${x.version} ${x.id}`);
    }
  }
  try { for (const f of json(path.join(data, 'favorites.json')).files || []) add(f.path, [1024, 768], 'favorite'); } catch { /* 没有收藏 */ }
  return [...out.values()];
}

// 演示数据的 JSON：examples/data + site/demo-data。内置风格（app/defaults/styles，只有文字）也拷进来，
// 没有参考图的补两张占位的，演示版里每个能放图的地方都有图
export function assembleDemoData(dest) {
  fs.cpSync(path.join(ROOT, 'examples', 'data'), dest, { recursive: true });
  fs.cpSync(path.join(ROOT, 'site', 'demo-data'), dest, { recursive: true });
  const builtin = path.join(ROOT, 'app', 'defaults', 'styles');
  for (const id of fs.readdirSync(builtin)) {
    const to = path.join(dest, 'styles', id, 'style.json');
    if (fs.existsSync(to) || !fs.existsSync(path.join(builtin, id, 'style.json'))) continue;
    const s = JSON.parse(fs.readFileSync(path.join(builtin, id, 'style.json'), 'utf8'));
    if (!(s.refs || []).length) {
      s.refs = [1, 2].map(n => ({ file: `refs/0${n}-${id}-example.png`, note: '示例参考图（演示版的占位图）' }));
      s.analyzedRefs = s.refs.map(r => r.file);
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, JSON.stringify(s, null, 2));
  }
}

// 演示数据：assembleDemoData，图片按 site/demo-images.json 下载，没给的生成占位图
export async function makeDemoData(dest, { images = readImageMap(), log = () => {} } = {}) {
  assembleDemoData(dest);
  for (const img of referencedImages(dest)) {
    const abs = path.join(dest, ...img.rel.split('/'));
    if (fs.existsSync(abs)) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const url = images[img.rel];
    if (url) {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`下载演示图失败（${r.status}）：${url}`);
      fs.writeFileSync(abs, Buffer.from(await r.arrayBuffer()));
      log(`  下载 ${img.rel}`);
    } else {
      const name = path.basename(img.rel).replace(IMG, '');
      fs.writeFileSync(abs, placeholderPng(img.size[0], img.size[1], [name, 'demo placeholder']));
    }
  }
}
// 真图（用户以后挑的）：{ "images": { "数据里的相对路径": "https://…" } }，见 site/README.md
export function readImageMap(key = 'images') {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'site', 'demo-images.json'), 'utf8'))[key] || {}; } catch { return {}; }
}
// 介绍页的截图位置（site/index.html 里的 {{shot:名字}}）：给了网址就用网址，没给就生成占位图 shots/<名字>.png
export function fillShots(html, out, shots = readImageMap('screenshots')) {
  return html.replace(/\{\{shot:([a-z0-9-]+)\}\}/g, (_, name) => {
    if (shots[name]) return shots[name];
    fs.mkdirSync(path.join(out, 'shots'), { recursive: true });
    fs.writeFileSync(path.join(out, 'shots', name + '.png'), placeholderPng(1280, 720, ['screenshot: ' + name, 'demo placeholder']));
    return 'shots/' + name + '.png';
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer(); s.unref(); s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

// 用演示数据起一个后台，问一遍读的接口，存下回答
export async function snapshotApi(data, tmp) {
  const port = await freePort();
  const settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ hardware: { vramGB: 8, ramGB: 32 } }));
  const child = spawn(process.execPath, [path.join(ROOT, 'app', 'server.mjs')], {
    env: { ...process.env, RECIPE_DATA: data, RECIPE_SETTINGS: settings, PORT: String(port), RECIPE_WARM: '0', RECIPE_COMFY_DETECT: '0', RECIPE_LOOK_PY: path.join(tmp, 'no-look.py') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  const get = async p => { const r = await fetch(base + p); if (!r.ok) throw new Error(`${p}：${r.status} ${await r.text()}`); return r.json(); };
  try {
    const end = Date.now() + 60000;
    for (;;) {
      try { await get('/api/library'); break; } catch (e) {
        if (child.exitCode != null || Date.now() > end) throw new Error('演示用的后台没起来：' + e.message + '\n' + out);
        await new Promise(r => setTimeout(r, 200));
      }
    }
    const res = { '/api/library': await get('/api/library') };
    for (const p of SNAPSHOT) res[p] = await get(p);
    for (const w of res['/api/workflows'].workflows || []) res[`/api/workflows/${w.id}`] = await get(`/api/workflows/${encodeURIComponent(w.id)}`);
    return res;
  } finally { child.kill(); }
}

// 存下来的回答里去掉本机才有意义的东西（数据文件夹位置、本机的转像素工具）
export function scrub(res) {
  const lib = res['/api/library'];
  lib.dataDir = '';
  const fitHw = res['/api/model-fit']?.hw;
  if (fitHw) Object.assign(fitHw, { diskFree: null, diskPath: '', at: null }); // 生成网站那台电脑的硬盘
  lib.pixelTool = { found: false, hint: '演示版不能用，下载到本机运行' };
  return res;
}

// 存成的文件：/api/workflows/x → demo/api/workflows/x.json（文件名不编码；页面请求时编码，静态服务器解码后对上）
const apiFile = p => p.replace(/^\/api\//, '') + '.json';

// images、shots：真图的网址（默认读 site/demo-images.json）；测试传 {} 全用占位图，不连网
export async function buildSite(out, { log = console.log, images = readImageMap(), shots = readImageMap('screenshots') } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-site-'));
  try {
    const data = path.join(tmp, 'data');
    log('演示数据 → 临时文件夹');
    await makeDemoData(data, { log, images });
    log('起后台，存读的接口');
    const res = scrub(await snapshotApi(data, tmp));

    fs.rmSync(out, { recursive: true, force: true });
    const app = path.join(out, 'app');
    fs.mkdirSync(app, { recursive: true });
    // 前端：app/public 原样拷（UI.md 是写给开发看的，不放），index.html 的 <html> 加 data-demo
    fs.cpSync(path.join(ROOT, 'app', 'public'), app, { recursive: true, filter: src => path.basename(src) !== 'UI.md' });
    const html = fs.readFileSync(path.join(app, 'index.html'), 'utf8');
    if (!/<html lang="zh-CN">/.test(html)) throw new Error('app/public/index.html 的 <html> 标签变了，build-site.mjs 要跟着改');
    fs.writeFileSync(path.join(app, 'index.html'), html.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-demo>').replace('<title>ArtLoom</title>', '<title>ArtLoom 演示版</title>'));
    for (const [p, body] of Object.entries(res)) {
      const f = path.join(app, 'demo', 'api', ...apiFile(p).split('/'));
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, JSON.stringify(body));
    }
    // 存了哪些接口：页面只请求列在这里的，别的直接说演示版不能用
    fs.writeFileSync(path.join(app, 'demo', 'api', 'index.json'), JSON.stringify(Object.keys(res)));
    // 图：只拷图片，JSON 已经在 library.json 里
    fs.cpSync(data, path.join(app, 'demo', 'data'), { recursive: true, filter: src => fs.statSync(src).isDirectory() || IMG.test(src) });
    // 介绍页
    fs.writeFileSync(path.join(out, 'index.html'), fillShots(fs.readFileSync(path.join(ROOT, 'site', 'index.html'), 'utf8'), out, shots));
    fs.cpSync(path.join(ROOT, 'app', 'public', 'icon.svg'), path.join(out, 'icon.svg'));
    fs.writeFileSync(path.join(out, '.nojekyll'), '');
    log(`好了：${out}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--list-images')) {
    // 演示数据用到的全部图片路径（换真图时写进 site/demo-images.json 的 images）
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-site-'));
    assembleDemoData(tmp);
    for (const x of referencedImages(tmp)) console.log(`${x.rel}  (${x.size.join('×')})`);
    fs.rmSync(tmp, { recursive: true, force: true });
  } else {
    const i = process.argv.indexOf('--out');
    const out = path.resolve(i > 0 ? process.argv[i + 1] : path.join(ROOT, 'tmp', 'site'));
    buildSite(out).catch(e => { console.error(e.message); process.exit(1); });
  }
}
