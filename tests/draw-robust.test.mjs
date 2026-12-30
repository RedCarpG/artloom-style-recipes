// 出图命令给别的项目用时容易出事的地方：同时出几张、报价后接着出、参数写错、ComfyUI 正忙不答话。
// ComfyUI、即梦都用假的，数据用临时拷贝
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, FIXTURE } from './helpers.mjs';

const PX = 'noobai-xl-1.1-pixel-lora';
const PY = process.env.RECIPE_PYTHON || 'python';
const PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'draw-robust-'));
const DATA = path.join(DIR, 'data'), LOG = path.join(DATA, 'drafts', 'log.jsonl');
const comfy = { uploads: [], silent: 0, prompts: 0 }; // silent：接下来几次问 /history 不答话
let srv, env;

test.before(async () => {
  fs.cpSync(FIXTURE, DATA, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'settings.json'), '{}');
  srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const send = (o, code = 200) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.url === '/system_stats') return send({ system: {}, devices: [] });
    if (req.url.startsWith('/upload/image')) { const name = /filename="([^"]+)"/.exec(body.toString('latin1'))[1]; comfy.uploads.push(name); return send({ name }); }
    if (req.url === '/prompt') return send({ prompt_id: 'p' + ++comfy.prompts });
    if (req.url.startsWith('/history/')) {
      if (comfy.silent > 0) { comfy.silent--; return; } // 不答话，等对方超时
      const id = req.url.slice(9);
      return send({ [id]: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } });
    }
    if (req.url.startsWith('/view')) return res.end(PNG);
    send({}, 404);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const prof = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', PX + '.json'), 'utf8'));
  fs.mkdirSync(path.join(DATA, 'models'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'models', PX + '.json'), JSON.stringify({ ...prof, comfy: { ...prof.comfy, url: `http://127.0.0.1:${srv.address().port}` } }));
  env = { ...process.env, RECIPE_DATA: DATA, RECIPE_SETTINGS: path.join(DIR, 'settings.json'), RECIPE_QUICK: path.join(DIR, 'quick'),
    RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'), FAKE_JIMENG_STATE: path.join(DIR, 'jimeng'),
    RECIPE_COMFY_POLL_MS: '50', RECIPE_COMFY_WS_MS: '50', RECIPE_COMFY_ASK_MS: '300', RECIPE_JIMENG_POLL_MS: '50', RECIPE_JIMENG_MISS_MS: '300' };
});
test.after(() => { srv.closeAllConnections?.(); srv.close(); fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const draw = (...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args], { cwd: DIR, env });
  let out = '', err = '';
  c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
  c.on('close', code => { let json = null; try { json = JSON.parse(out.trim().split('\n').pop()); } catch { /* 没有 JSON */ } resolve({ code, out, err, json }); });
});
const LOCAL = ['--model', PX, '--ratio', '1:1', '--from', 'game', '--json'];
const JIMENG = ['--model', 'jimeng', '--ratio', '1:1', '--from', 'game', '--json'];

test('同时出几张：文件名不撞，每张都留下，旁边的 .json 是自己的提示词', async () => {
  const out = path.join(DIR, 'out');
  const rs = await Promise.all([1, 2, 3, 4].map(i => draw('猫 ' + i, ...LOCAL, '--out', out)));
  for (const r of rs) assert.equal(r.code, 0, r.err);
  assert.equal(new Set(rs.map(r => r.json.kept[0])).size, 4, '草稿里 4 张');
  assert.equal(new Set(rs.map(r => r.json.files[0])).size, 4, '--out 里 4 张');
  for (const [i, r] of rs.entries()) {
    assert.ok(fs.existsSync(r.json.files[0]));
    assert.equal(JSON.parse(fs.readFileSync(r.json.kept[0].replace(/\.png$/, '.json'), 'utf8')).prompt, '猫 ' + (i + 1));
  }
});

test('不同文件夹里的同名参考图：传给 ComfyUI 的名字不一样，不会互相盖掉', async () => {
  for (const [d, tail] of [['a', '1'], ['b', '2']]) { fs.mkdirSync(path.join(DIR, d)); fs.writeFileSync(path.join(DIR, d, 'front.png'), Buffer.concat([PNG, Buffer.from(tail)])); }
  comfy.uploads.length = 0;
  for (const d of ['a', 'b']) assert.equal((await draw('猫', ...LOCAL, '--ref', path.join(DIR, d, 'front.png'))).code, 0);
  assert.equal(new Set(comfy.uploads).size, 2, comfy.uploads.join('、'));
});

test('即梦报价时写的 --out，照续跑命令 --resume 接着出时还算数', async () => {
  const out = path.join(DIR, 'want');
  const q = await draw('狗', ...JIMENG, '--quote', '--out', out);
  assert.equal(q.code, 0, q.err);
  assert.ok(!fs.existsSync(out), '只报价不建文件夹');
  const r = await draw('--resume', q.json.resume, '--max-credits', '6', '--json');
  assert.equal(r.code, 0, r.err);
  assert.equal(path.dirname(r.json.files[0]), out);
  assert.ok(fs.existsSync(r.json.files[0]) && fs.existsSync(r.json.kept[0]));
});

test('--out 放不了图：花积分之前就说，报价单还在', async () => {
  const bad = path.join(DIR, 'a-file');
  fs.writeFileSync(bad, 'x');
  const q = await draw('狗', ...JIMENG, '--quote');
  const calls = () => fs.readFileSync(env.FAKE_JIMENG_STATE, 'utf8').split('\n').filter(l => l.includes('"node run"')).length;
  const before = calls();
  const r = await draw('--resume', q.json.resume, '--max-credits', '6', '--json', '--out', bad);
  assert.equal(r.code, 1);
  assert.match(r.json.error, /--out/);
  assert.equal(calls(), before, '没有提交给即梦');
  assert.equal((await draw('--resume', q.json.resume, '--max-credits', '6', '--json')).code, 0, '改好了还能接着出');
});

test('交给即梦以后断网：说清楚图还能取；--resume 只取回图，不再提交、不用再写积分；取完单子就没了', async () => {
  const runs = () => fs.readFileSync(env.FAKE_JIMENG_STATE, 'utf8').split('\n').filter(l => l.includes('"node run"')).length;
  const down = env.FAKE_JIMENG_STATE + '.down';
  const q = await draw('海', ...JIMENG, '--quote'), before = runs();
  fs.writeFileSync(down, '');
  const r = await draw('--resume', q.json.resume, '--max-credits', '6', '--json');
  assert.equal(r.code, 1);
  assert.equal(r.json.unfinished, q.json.resume);
  assert.match(r.json.error, /只取回图，不再扣积分/);
  assert.equal(runs(), before + 1);
  fs.rmSync(down);
  const r2 = await draw('--resume', q.json.resume, '--json');
  assert.equal(r2.code, 0, r2.json?.error || r2.err);
  assert.ok(fs.existsSync(r2.json.kept[0]));
  assert.equal(runs(), before + 1, '没有再提交');
  assert.match((await draw('--resume', q.json.resume, '--max-credits', '6', '--json')).json.error, /未找到这一单/);
});

test('参数写错：直接报错（--json 时是 JSON），不照默认出图', async () => {
  const n = comfy.prompts;
  for (const [args, re] of [
    [['--sead', '5'], /没有 --sead/], [['--name', '--quote'], /--name 后面要跟一个值/], [['--seed', 'abc'], /--seed/],
    [['--count', '20'], /1～8/], [['--denoise', '3'], /--denoise/], [['--prompt-file', path.join(DIR, 'nope.txt')], /找不到提示词文件/],
  ]) {
    const r = await draw('猫', ...LOCAL, ...args);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.json?.error || '', re);
  }
  assert.equal((await draw('狗', ...JIMENG, '--max-credits', '6x')).json.ok, false);
  assert.equal(comfy.prompts, n, '一张都没交给 ComfyUI');
});

test('提示词文件是 UTF-16（PowerShell 的 > 写出来的）：读得对', async () => {
  const f = path.join(DIR, 'p.txt');
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('银发少女\r\n', 'utf16le')]));
  const r = await draw('--prompt-file', f, ...LOCAL);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(fs.readFileSync(r.json.kept[0].replace(/\.png$/, '.json'), 'utf8')).prompt, '银发少女');
});

test('ComfyUI 正忙、几次不答话：接着等，图照样拿到', async () => {
  comfy.silent = 3;
  const r = await draw('慢', ...LOCAL);
  assert.equal(r.code, 0, r.json?.error);
  assert.equal(comfy.silent, 0);
});

test('出图记录坏了一行：别的照样列出来', async () => {
  fs.appendFileSync(LOG, '{"at":"2026-\n');
  const r = await draw('--history', '--json', '--last', '500');
  assert.ok(r.json.entries.length > 5);
});

test('同一个转换配方同时转几张：原图和出图记录一条都不丢', { skip: spawnSync(PY, ['-c', 'import PIL, numpy'], { windowsHide: true }).status !== 0 && '没装 Python + Pillow + NumPy' }, async () => {
  const id = 'convert__parallel', dir = path.join(DATA, 'recipes', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'recipe.json'), JSON.stringify({ kind: 'convert', name: '补边', versions: [{ id: 'v1', steps: [{ type: 'pad', px: 1 }] }], runs: [], sources: {} }));
  // 内容不同的 6 张：1×1 的 PNG 后面多几个字节，照样读得出来
  const files = [1, 2, 3, 4, 5, 6].map(i => { const f = path.join(DIR, `in-${i}.png`); fs.writeFileSync(f, Buffer.concat([PNG, Buffer.from('n' + i)])); return f; });
  const rs = await Promise.all(files.map(f => draw('--convert', id, '--input', f, '--json')));
  for (const r of rs) assert.equal(r.code, 0, r.json?.error || r.err);
  const r = JSON.parse(fs.readFileSync(path.join(dir, 'recipe.json'), 'utf8'));
  assert.equal(Object.keys(r.sources).length, 6);
  assert.equal(new Set(r.runs.map(x => x.id)).size, 6);
  assert.ok(r.runs.every(x => r.sources[x.source]));
});
