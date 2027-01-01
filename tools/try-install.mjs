import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process';
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'try-')), set = path.join(d, 's.json');
fs.cpSync('examples/data', path.join(d, 'data'), { recursive: true });
fs.writeFileSync(set, JSON.stringify({ hardwareLast: { gpu: 'RTX 3060', vram: 12 * 2 ** 30, via: 'nvidia-smi', at: Date.now() } }));
const P = 17580, B = `http://127.0.0.1:${P}`;
const s = spawn(process.execPath, ['app/server.mjs'], { env: { ...process.env, PORT: P, RECIPE_DATA: path.join(d, 'data'), RECIPE_SETTINGS: set, RECIPE_WARM: '0' }, stdio: 'inherit' });
const api = async (m, u, b) => { const r = await fetch(B + u, { method: m, headers: { Origin: B, 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) }); return r.json(); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
await sleep(3000);
const st = await api('GET', '/api/local-setup'); console.log(JSON.stringify(st, null, 1));
console.log('start', await api('POST', '/api/local-setup/start', { model: 'noobai-xl-1.1' }));
let j, last = '', t0 = Date.now();
for (;;) { await sleep(5000); j = (await api('GET', '/api/local-setup')).job; const k = `${j.step}/${j.stage}/${j.file}`; if (k !== last || Math.random() < .1) console.log(Math.round((Date.now() - t0) / 1000), k, j.bytes, j.total, Math.round(j.speed / 1e6) + 'MB/s'); last = k; if (j.state !== 'running') break; }
console.log('end', j, fs.readFileSync(set, 'utf8'));
if (j.state !== 'done') process.exit(1);
const home = JSON.parse(fs.readFileSync(set, 'utf8')).comfyHome;
let size = 0, n = 0; for (const f of fs.readdirSync(home, { recursive: true, withFileTypes: true })) if (f.isFile()) { n++; size += fs.statSync(path.join(f.parentPath, f.name)).size; }
console.log('home', home, n, 'files', (size / 2 ** 30).toFixed(1), 'GB with model', fs.existsSync(path.join(path.parse(home).root, 'ArtLoom-setup')));
console.log('models', (await api('GET', '/api/local-setup')).models);
console.log('start without gpu ->', await api('POST', '/api/comfy/start'));
console.log(fs.readFileSync('app/comfyui.log', 'utf8').slice(-1500));
const c = spawn(path.join(home, 'python_embeded', 'python.exe'), ['-s', path.join(home, 'ComfyUI', 'main.py'), '--windows-standalone-build', '--disable-auto-launch', '--port', '8199', '--cpu'], { stdio: 'inherit', cwd: home });
let ok = null; for (let i = 0; i < 60 && !ok; i++) { await sleep(3000); ok = await fetch('http://127.0.0.1:8199/system_stats').then(r => r.json()).catch(() => null); }
console.log('comfy', ok?.system);
const info = await fetch('http://127.0.0.1:8199/object_info').then(r => r.json()).catch(() => null);
console.log('nodes', info && Object.keys(info).length, 'qwen node', !!info?.TextEncodeQwenImage21, info?.CheckpointLoaderSimple?.input?.required?.ckpt_name);
c.kill(); s.kill(); process.exit(ok ? 0 : 1);
