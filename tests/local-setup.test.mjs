// 「在本机出图」一键安装：装 ComfyUI 便携版、下模型。Hugging Face、安装包都是本机的假服务器，不连网、不碰真的硬盘根目录
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startServer, waitFor } from './helpers.mjs';
import { fetchFile } from '../app/fetch-file.mjs';
import { portableAsset } from '../app/comfy-portable.mjs';
import { explainComfyError, withReason } from '../app/comfy-errors.mjs';
import { explainComfyExit } from '../app/comfy-port.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const tmpDir = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-setup-')); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })); return d; };
async function serve(t, fn) {
  const s = http.createServer(fn);
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${s.address().port}`;
}

test('下载：断了接着下，只补缺的那段；下完才改成正式的名字', async t => {
  const d = tmpDir(t), body = crypto.randomBytes(300000), ranges = [];
  const url = await serve(t, (req, res) => {
    ranges.push(req.headers.range || '');
    const from = Number(/bytes=(\d+)/.exec(req.headers.range || '')?.[1] || 0);
    res.writeHead(from ? 206 : 200, { 'content-length': body.length - from });
    if (ranges.length === 1) return res.write(body.subarray(0, 100000), () => setTimeout(() => req.socket.destroy(), 50)); // 第一次下到一半断开
    res.end(body.subarray(from));
  });
  const dest = path.join(d, 'sub', 'a.bin');
  await fetchFile(url + '/a', dest, { bytes: body.length, sha256: sha(body), waitMs: 5 });
  assert.ok(fs.readFileSync(dest).equals(body));
  assert.equal(ranges.length, 2);
  assert.match(ranges[1], /^bytes=[1-9]\d*-$/);
  assert.ok(!fs.existsSync(dest + '.part'));
});

test('下载：哈希不对就删掉报错；404 不重试；连不上标 offline', async t => {
  const d = tmpDir(t); let n = 0;
  const url = await serve(t, (req, res) => { n++; if (req.url === '/404') { res.statusCode = 404; return res.end(); } if (req.url === '/cut') return req.socket.destroy(); res.end('hello'); });
  await assert.rejects(fetchFile(url + '/x', path.join(d, 'x'), { bytes: 5, sha256: sha('world') }), /校验未通过/);
  assert.deepEqual(fs.readdirSync(d), []);
  n = 0;
  await assert.rejects(fetchFile(url + '/404', path.join(d, 'y'), { waitMs: 1 }), /返回 404/);
  assert.equal(n, 1);
  await assert.rejects(fetchFile(url + '/cut', path.join(d, 'z'), { waitMs: 1, tries: 2 }), e => e.offline === true && /无法连接/.test(e.message));
});

test('按显卡选安装包：新卡、老卡各一份，别家的不一键装', () => {
  for (const g of ['NVIDIA GeForce RTX 3060 Ti', 'RTX 4090', 'NVIDIA GeForce GTX 1660 SUPER']) assert.equal(portableAsset(g), 'ComfyUI_windows_portable_nvidia.7z', g);
  for (const g of ['NVIDIA GeForce GTX 1080', 'Quadro P2000']) assert.equal(portableAsset(g), 'ComfyUI_windows_portable_nvidia_cu126.7z', g);
  for (const g of ['AMD Radeon RX 7800 XT', 'Intel(R) Arc(TM) A770', '']) assert.equal(portableAsset(g), '', g);
});

test('ComfyUI 的英文报错：说清原因和怎么办，认不出的照原文', () => {
  assert.match(explainComfyError('torch.OutOfMemoryError: Allocation on device 0 would exceed allowed memory'), /^显存不足/);
  assert.match(explainComfyError('OSError: [WinError 1455] The paging file is too small'), /^内存不足/);
  assert.match(explainComfyError('SafetensorError: Error while deserializing header: MetadataIncompleteBuffer'), /^模型文件损坏/);
  assert.match(explainComfyError("Traceback\nModuleNotFoundError: No module named 'einops'"), /缺少组件 einops/);
  assert.equal(explainComfyError('something else'), '');
  assert.equal(withReason('something else'), 'something else');
  // 真日志：没有可用显卡的 Windows 上启动（GitHub Actions）。提示行里的 No module named 不是原因
  const log = "[INFO] Found comfy_kitchen backend ascend: {'available': False, 'unavailable_reason': \"torch-npu is not installed: No module named 'torch_npu'\"}\n[INFO] Checkpoint files will always be loaded safely.\n";
  assert.equal(explainComfyExit(log, 8188), '');
  assert.match(explainComfyExit(log + 'Windows fatal exception: access violation\n\nStack (most recent call first):\n  File "D:\\x\\torch\\cuda\\__init__.py", line 591 in _lazy_init', 8188), /更新 NVIDIA 显卡驱动/);
});

// 假的安装包（tar，里面是空的便携版）和假的 Hugging Face；模型文件的档案换成几个字节的
async function world(t) {
  const dir = tmpDir(t), disk = path.join(dir, 'disk'), pack = path.join(dir, 'pack'), home = path.join(pack, 'ComfyUI_windows_portable');
  for (const f of ['python_embeded/python.exe', 'ComfyUI/main.py', 'ComfyUI/models/readme.txt']) { const p = path.join(home, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); }
  fs.mkdirSync(disk);
  const tarBin = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  execFileSync(tarBin, ['-cf', 'pack.tar', 'ComfyUI_windows_portable'], { cwd: pack });
  const st = { mode: 'ok', urls: [], hold: [] };
  const file = name => Buffer.from('model:' + name);
  const url = await serve(t, (req, res) => {
    st.urls.push(req.url);
    if (req.url === '/pack.7z') return res.end(fs.readFileSync(path.join(pack, 'pack.tar')));
    if (st.mode === 'bad') return res.end('x'.repeat(file(path.basename(req.url)).length));
    if (st.mode === 'hold') { res.writeHead(200, { 'content-length': file(path.basename(req.url)).length }); res.write('mod'); return st.hold.push(res); }
    res.end(file(path.basename(req.url)));
  });
  const settings = path.join(dir, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ models: [], hardware: { vram: 12 * 2 ** 30, ram: 32 * 2 ** 30, gpu: 'NVIDIA GeForce RTX 3060' }, hardwareLast: { gpu: 'NVIDIA GeForce RTX 3060', vram: 12 * 2 ** 30, via: 'nvidia-smi', at: Date.now() } }));
  const srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_COMFY_PORTABLE_URL: url + '/pack.7z', RECIPE_COMFY_INSTALL_ROOT: disk, RECIPE_HF_URL: url, RECIPE_JIMENG_MODELS: path.join(dir, 'none.json') });
  t.after(() => srv.stop());
  const over = path.join(srv.data, 'model-files'); fs.mkdirSync(over, { recursive: true });
  const defs = new URL('../app/defaults/model-files/', import.meta.url);
  for (const n of fs.readdirSync(defs)) {
    const m = JSON.parse(fs.readFileSync(new URL(n, defs), 'utf8'));
    if (m.download) { const b = file(path.basename(m.download.path)); fs.writeFileSync(path.join(over, n), JSON.stringify({ ...m, bytes: b.length, sha256: sha(b) })); }
  }
  const ended = () => waitFor(async () => (await srv.api('GET', '/api/local-setup')).json.job, { until: j => j && j.state !== 'running', what: '安装' });
  return { srv, st, disk, settings, ended, home: path.join(disk, 'ComfyUI_windows_portable'), saved: () => JSON.parse(fs.readFileSync(settings, 'utf8')) };
}

test('一键安装：装 ComfyUI、下齐模型、记下位置、启用；失败和取消后能接着来', async t => {
  const w = await world(t), { api } = w.srv, go = b => api('POST', '/api/local-setup/start', { model: 'qwen-image-2.1-turbo', ...b });
  const s0 = (await api('GET', '/api/local-setup')).json;
  assert.equal(s0.home, ''); assert.equal(s0.canInstall, true); assert.equal(s0.recommended, 'qwen-image-2.1-turbo');
  assert.equal((await go({ model: 'nope' })).status >= 400, true);
  assert.match((await go({ root: 'Q:\\' })).json.error, /硬盘/);

  w.st.mode = 'bad';
  await go({ root: w.disk });
  assert.match((await go()).json.error || '正在安装', /正在安装/);
  const bad = await w.ended();
  assert.equal(bad.state, 'error'); assert.match(bad.error, /校验未通过/);
  assert.equal(w.saved().comfyHome, w.home, 'ComfyUI 已经装好，位置先记下');
  assert.ok(!fs.existsSync(path.join(w.disk, 'ArtLoom-setup')), '安装包删掉');

  w.st.mode = 'hold';
  await go();
  await waitFor(() => w.st.hold.length, { what: '开始下载' });
  assert.equal((await api('GET', '/api/busy')).json.download, 1, '重启后台前会提醒');
  await api('POST', '/api/local-setup/cancel');
  assert.equal((await w.ended()).state, 'cancelled');

  w.st.mode = 'ok'; w.st.urls.length = 0;
  await go();
  const j = await w.ended();
  assert.equal(j.state, 'done', j.error);
  assert.ok(!w.st.urls.includes('/pack.7z'), 'ComfyUI 不重装');
  assert.ok(w.st.urls.every(u => /^\/Comfy-Org\/Qwen-Image-2\.1\/resolve\/main\//.test(u)), w.st.urls.join(' '));
  const s1 = (await api('GET', '/api/local-setup')).json;
  assert.equal(s1.models.find(m => m.id === 'qwen-image-2.1-turbo').ready, true);
  assert.deepEqual(w.saved().models, ['qwen-image-2.1-turbo']);
  assert.equal((await api('GET', '/api/draw/choices')).json.choices.find(c => c.id === 'qwen-image-2.1-turbo').status.state, 'on');
  await api('POST', '/api/local-setup/dismiss');
  assert.equal((await api('GET', '/api/local-setup')).json.job, null);
});

test('页面：安装面板从选模型、下载失败、重试到「去出一张」', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async t => {
  const w = await world(t), browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }), errs = [];
  page.setDefaultTimeout(30000); page.on('pageerror', e => errs.push(e.message));
  await page.goto(w.srv.base + '/#/models');
  const panel = page.locator('#ls-panel');
  await panel.waitFor();
  assert.equal(await panel.locator('[name=lsmodel]:checked').getAttribute('value'), 'qwen-image-2.1-turbo');
  // 收起后只留一行，刷新也记得；能再打开
  await panel.locator('[data-lslater]').click();
  await page.locator('.ls-mini').waitFor(); await page.reload();
  await page.locator('.ls-mini [data-lsback]').click();
  w.st.mode = 'bad';
  await panel.locator('[data-lsgo]').click();
  await panel.locator('.ls-err').waitFor();
  assert.match(await panel.locator('.ls-err').innerText(), /校验未通过/);
  w.st.mode = 'hold';
  await panel.locator('[data-lsgo]').click();
  await panel.locator('.ls-bar').waitFor();
  await panel.locator('[data-lscancel]').click();
  await panel.getByRole('button', { name: /继续安装/ }).waitFor();
  w.st.mode = 'ok';
  await panel.locator('[data-lsgo]').click();
  await panel.locator('[data-lstry]').click();
  await page.waitForFunction(() => location.hash === '#/create' && createUi.use === 'qwen-image-2.1-turbo');
  await page.evaluate(() => { location.hash = '#/models'; });
  await page.locator('[data-pickmodel="qwen-image-2.1-turbo"]').waitFor();
  await page.waitForFunction(() => ls.d && !document.querySelector('#ls-panel, .ls-mini')); // 有能用的本地模型了，面板不再出来
  assert.deepEqual(errs, []);
});
