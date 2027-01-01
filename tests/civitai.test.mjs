// Civitai 搜索和下载安装：用测试里起的假 Civitai 服务器（RECIPE_CIVITAI_URL），不连真网站；ComfyUI 用临时文件夹假装
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { startServer, pageJs, PAGE_SCRIPTS, ROOT, waitFor } from './helpers.mjs';
import { safeName, archOf, search } from '../app/civitai.mjs';

const LORA_BYTES = Buffer.from('fake-lora-weights'.repeat(500));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
let mock, mockUrl, srv, home, settings, seen;

const model = (id, type, extra = {}) => ({
  id, name: `模型${id}`, type, nsfw: false, allowCommercialUse: ['Image'], creator: { username: 'tester' }, tags: [{ name: 'anime' }], stats: { downloadCount: 1234, thumbsUpCount: 56 },
  modelVersions: [{ id: id * 10, name: 'v1', baseModel: 'Illustrious', trainedWords: ['pixel_art'], images: [{ url: 'https://image.civitai.com/x/y/width=450/a.jpeg', nsfwLevel: 1, type: 'image' }, { url: 'https://image.civitai.com/x/y/b.jpeg', nsfwLevel: 8, type: 'image' }],
    files: [
      { id: id * 100, name: 'pixel-lora.safetensors', type: 'Model', sizeKB: LORA_BYTES.length / 1024, primary: true, hashes: { SHA256: sha(LORA_BYTES).toUpperCase() }, metadata: { format: 'SafeTensor' }, downloadUrl: `${mockUrl}/api/download/models/${id * 10}` },
      { id: id * 100 + 1, name: 'old.ckpt', type: 'Model', sizeKB: 1, hashes: {}, metadata: { format: 'PickleTensor' }, downloadUrl: `${mockUrl}/api/download/models/${id * 10}?bad=1` },
      { id: id * 100 + 2, name: 'training.zip', type: 'Training Data', sizeKB: 1, hashes: {} },
    ], ...extra }],
});

before(async () => {
  seen = [];
  mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    seen.push({ path: u.pathname, q: u.search, auth: req.headers.authorization || '' });
    const json = o => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (u.pathname === '/api/v1/models') return json({ items: [model(1, 'LORA'), { ...model(2, 'Workflows'), modelVersions: [{ id: 20, name: 'w', files: [{ id: 200, name: 'flow.json', type: 'Model', sizeKB: 1, hashes: {}, downloadUrl: `${mockUrl}/api/download/models/20` }] }] }], metadata: { nextPage: `${mockUrl}/api/v1/models?cursor=abc` } });
    if (u.pathname === '/api/v1/models/1') return json(model(1, 'LORA'));
    if (u.pathname === '/api/v1/model-versions/10') return json({ ...model(1, 'LORA').modelVersions[0], modelId: 1, model: { name: '模型1', type: 'LORA' } });
    if (u.pathname === '/api/v1/model-versions/20') return json({ id: 20, modelId: 2, model: { name: '流程', type: 'Workflows' }, files: [{ id: 200, name: 'flow.json', type: 'Model', sizeKB: 1, hashes: {}, downloadUrl: `${mockUrl}/api/download/models/20` }] });
    if (u.pathname === '/api/download/models/10') {
      if (!req.headers.authorization) { res.statusCode = 401; return res.end('login'); }
      res.setHeader('Content-Length', LORA_BYTES.length); return res.end(LORA_BYTES);
    }
    if (u.pathname === '/api/download/models/20') { res.setHeader('Content-Length', 2); return res.end('{}'); }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  mockUrl = `http://127.0.0.1:${mock.address().port}`;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'style-recipes-civ-'));
  fs.mkdirSync(path.join(home, 'ComfyUI', 'models', 'loras'), { recursive: true });
  settings = path.join(home, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ comfyHome: home }));
  srv = await startServer({ RECIPE_CIVITAI_URL: mockUrl, RECIPE_SETTINGS: settings });
});
after(async () => { await srv?.stop(); mock?.close(); fs.rmSync(home, { recursive: true, force: true }); });

const waitJob = id => waitFor(async () => (await srv.api('GET', '/api/civitai/jobs')).json.find(x => x.id === id), { until: j => j && j.state !== 'running', what: '下载', detail: srv.log });

test('小工具：文件名清理、架构认法', () => {
  assert.equal(safeName('../../evil/..\\x:y.safetensors'), 'x_y.safetensors');
  assert.equal(safeName('a/b/ok.safetensors'), 'ok.safetensors');
  assert.equal(archOf('Illustrious'), 'sdxl'); assert.equal(archOf('Pony'), 'sdxl'); assert.equal(archOf('Flux.1 D'), 'flux'); assert.equal(archOf('SD 1.5'), 'sd15');
});

test('搜：整理结果，LoRA 带上 LoCon/DoRA，关着成人内容只用无害的图，旧格式标出来，训练数据不列', async () => {
  const r = await srv.api('GET', '/api/civitai/search?q=pixel&types=LORA&base=Illustrious&sort=new');
  assert.equal(r.status, 200, r.text);
  const q = new URLSearchParams(seen.at(-1).q);
  assert.deepEqual(q.getAll('types'), ['LORA', 'LoCon', 'DoRA']);
  assert.equal(q.get('query'), 'pixel'); assert.equal(q.get('baseModels'), 'Illustrious'); assert.equal(q.get('sort'), 'Newest'); assert.equal(q.get('nsfw'), 'false');
  assert.deepEqual(r.json.next, { cursor: 'abc' });
  const m = r.json.items[0];
  assert.equal(m.typeName, 'LoRA'); assert.equal(m.folder, 'loras'); assert.equal(m.license, '生成的图可商用');
  assert.equal(m.versions[0].image.url, 'https://image.civitai.com/x/y/width=450/a.jpeg');
  assert.deepEqual(m.versions[0].files.map(f => [f.name, f.pickle]), [['pixel-lora.safetensors', false], ['old.ckpt', true]]);
  assert.deepEqual(m.versions[0].files.map(f => f.recommended), [true, false]); // 只推荐一个：safetensors 的主文件
  assert.equal(r.json.items[1].workflow, true);
});

test('小工具：版本没有能下的文件也列出来；推荐文件优先主文件、safetensors、fp16，旧格式不推荐', async () => {
  const { modelInfo, recommendedFile, fileInfo } = await import('../app/civitai.mjs');
  const m = modelInfo({ id: 9, name: 'x', type: 'Checkpoint', modelVersions: [{ id: 1, name: 'new', files: [] }, { id: 2, name: 'old', files: [
    { id: 1, name: 'a-fp32.safetensors', type: 'Model', sizeKB: 8, metadata: { format: 'SafeTensor', fp: 'fp32' } },
    { id: 2, name: 'a-fp16.safetensors', type: 'Model', sizeKB: 4, metadata: { format: 'SafeTensor', fp: 'fp16' } },
    { id: 3, name: 'a.ckpt', type: 'Model', sizeKB: 4, primary: true, metadata: { format: 'PickleTensor' } }] }] });
  assert.equal(m.versions.length, 2); assert.equal(m.versions[0].files.length, 0);
  assert.equal(m.versions[1].files.find(f => f.recommended).name, 'a-fp16.safetensors');
  assert.equal(recommendedFile([fileInfo({ id: 1, name: 'only.ckpt', type: 'Model', sizeKB: 1 })]), null);
});

test('搜：贴 Civitai 网址直接打开那个模型；没填 Key 不带 Authorization', async () => {
  const r = await srv.api('GET', '/api/civitai/search?q=' + encodeURIComponent('https://civitai.com/models/1/some-name'));
  assert.equal(r.json.items.length, 1); assert.equal(seen.at(-1).path, '/api/v1/models/1'); assert.equal(seen.at(-1).auth, '');
});

test('下载：没 Key 提示登录；有 Key 才下，哈希对、放对文件夹、登记成模型文件；Key 不回传', async () => {
  const body = { versionId: 10, fileId: 100, name: 'pixel-lora.safetensors' };
  let j = await waitJob((await srv.api('POST', '/api/civitai/install', body)).json.id);
  assert.equal(j.state, 'error'); assert.match(j.error, /API Key/);
  assert.ok(!fs.existsSync(path.join(home, 'ComfyUI', 'models', 'loras', 'pixel-lora.safetensors.part')));

  const k = await srv.api('POST', '/api/civitai/key', { key: 'secret-key-123' });
  assert.equal(k.json.keySet, true);
  assert.ok(!(await srv.api('GET', '/api/civitai/config')).text.includes('secret-key-123'));
  j = await waitJob((await srv.api('POST', '/api/civitai/install', body)).json.id);
  assert.equal(j.state, 'done', j.error);
  assert.equal(seen.at(-1).auth, 'Bearer secret-key-123');
  const dest = path.join(home, 'ComfyUI', 'models', 'loras', 'pixel-lora.safetensors');
  assert.deepEqual(fs.readFileSync(dest), LORA_BYTES);
  // 登记成模型文件，带触发词、架构、下载页
  const lib = (await srv.api('GET', '/api/library')).json;
  const f = lib.modelFiles.find(x => x.file === 'pixel-lora.safetensors');
  assert.equal(f.type, 'lora'); assert.equal(f.arch, 'sdxl'); assert.deepEqual(f.trigger, ['pixel_art']); assert.match(f.source[0], /civitai\.com\/models\/1/);
  // 再下一次：已经有了
  j = await waitJob((await srv.api('POST', '/api/civitai/install', body)).json.id);
  assert.equal(j.state, 'error'); assert.match(j.error, /已经有/);
});

test('下载：旧格式要明确允许；不是这个版本的文件、不让用的文件夹都拒绝', async () => {
  let j = await waitJob((await srv.api('POST', '/api/civitai/install', { versionId: 10, fileId: 101 })).json.id);
  assert.match(j.error, /pickle/);
  j = await waitJob((await srv.api('POST', '/api/civitai/install', { versionId: 10, fileId: 999 })).json.id);
  assert.match(j.error, /没有这个文件/);
  j = await waitJob((await srv.api('POST', '/api/civitai/install', { versionId: 10, fileId: 100, folder: '../../etc' })).json.id);
  assert.match(j.error, /不能放进/);
  j = await waitJob((await srv.api('POST', '/api/civitai/install', { versionId: 'x', fileId: 1 })).json.id);
  assert.match(j.error, /版本 id/);
});

test('下载工作流：放进 ComfyUI 的用户工作流文件夹', async () => {
  const j = await waitJob((await srv.api('POST', '/api/civitai/install', { versionId: 20, fileId: 200 })).json.id);
  assert.equal(j.state, 'done', j.error); assert.equal(j.workflow, true);
  assert.equal(fs.readFileSync(path.join(home, 'ComfyUI', 'user', 'default', 'workflows', 'flow.json'), 'utf8'), '{}');
});

test('搜：Civitai 连不上时报一句人话', async () => {
  await assert.rejects(search({ q: 'x' }, { fetchFn: async () => { throw Object.assign(new Error('fail'), { cause: { code: 'ENOTFOUND' } }); } }), /连不上 Civitai/);
});

test('页面：civitai.js 在 index.html 里，路由和入口都在', () => {
  assert.ok(PAGE_SCRIPTS().includes('civitai.js'));
  const js = pageJs();
  assert.match(js, /kind === 'civitai'\) pageCivitai\(\)/); assert.match(js, /href="\$\{esc\(s\.search\)\}"/, '入口在「模型来源」那张卡');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'sources', 'civitai.json'), 'utf8')).search, '#/civitai');
});
