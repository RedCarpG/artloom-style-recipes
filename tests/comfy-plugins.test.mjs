// ComfyUI 插件一键装：可信名单（模型档案、工作流里写明的 plugins）、装、更新、卸载。
// ComfyUI 用临时文件夹假装（假的 custom_nodes、假的 python_embeded），插件源是本地临时 git 仓库，ComfyUI 的网页是测试里起的假服务：
// 不联网、不碰本机真的 ComfyUI
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { startServer, waitFor, pageJs, PAGE_SCRIPTS, ROOT } from './helpers.mjs';
import { normRepo, pluginDirName, cleanPlugins, trustedPlugins, pluginsForNodes, pluginEnv, doPluginTask, comfyPython } from '../app/comfy-plugins.mjs';

let HAS_GIT = true;
try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { HAS_GIT = false; }
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=tester', '-c', 'user.email=tester', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a], { cwd, stdio: 'pipe' });
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), `artloom-${name}-`));
// 假的 ComfyUI 便携版：ComfyUI/main.py、ComfyUI/custom_nodes、python_embeded/python.exe（空文件，跑不起来）
function fakeHome() {
  const home = tmp('comfyhome');
  fs.mkdirSync(path.join(home, 'ComfyUI', 'custom_nodes'), { recursive: true });
  fs.writeFileSync(path.join(home, 'ComfyUI', 'main.py'), '');
  fs.mkdirSync(path.join(home, 'python_embeded'));
  fs.writeFileSync(path.join(home, 'python_embeded', 'python.exe'), '');
  return home;
}
// 本地 git 仓库当插件源
function fakeRepo(name, files) {
  const dir = path.join(tmp('plugsrc'), name);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q');
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

test('可信名单的写法：仓库只认 https 和 file，文件夹名从仓库来，写错的不收', () => {
  assert.equal(normRepo('https://github.com/a/B_plus/'), 'https://github.com/a/B_plus');
  for (const bad of ['http://x/y', '-c x', 'ssh://x/a/b', 'https://a b', '']) assert.equal(normRepo(bad), '', bad);
  assert.equal(pluginDirName({ repo: 'https://github.com/a/ComfyUI_IPAdapter_plus.git' }), 'ComfyUI_IPAdapter_plus');
  assert.equal(pluginDirName({ repo: 'https://x/a', dir: '..' }), '');
  assert.equal(pluginDirName({ repo: 'https://x/a', dir: 'a/b' }), '');
  const r = cleanPlugins([{ name: 'ok', repo: 'https://x/ok', nodes: ['A', 1, ' B '] }, { name: 'bad', repo: 'http://x/bad' }], 'models/x');
  assert.deepEqual(r.ok, [{ name: 'ok', repo: 'https://x/ok', dir: 'ok', nodes: ['A', 'B'], from: ['models/x'] }]);
  assert.equal(r.bad[0].name, 'bad');
});

test('可信名单：默认档案带 IPAdapter_plus；数据文件夹同名档案盖过默认的；工作流映射里写的也算，同仓库合并、同文件夹不同仓库不收', () => {
  const data = tmp('data');
  try {
    let t = trustedPlugins(data);
    const ipa = t.plugins.find(p => p.dir === 'ComfyUI_IPAdapter_plus');
    assert.ok(ipa, JSON.stringify(t));
    assert.equal(ipa.repo, 'https://github.com/cubiq/ComfyUI_IPAdapter_plus');
    assert.ok(ipa.nodes.includes('IPAdapterAdvanced') && ipa.nodes.includes('IPAdapterModelLoader'));
    assert.deepEqual(ipa.from, ['model-files/noob-ipadapter']);
    // 默认工作流 sdxl-t2i-ref 里用到的插件节点都在名单里
    const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'workflows', 'sdxl-t2i-ref.json'), 'utf8'));
    assert.deepEqual(pluginsForNodes(Object.values(g).map(n => n.class_type).filter(c => c.startsWith('IPAdapter')), t.plugins).unknown, []);

    fs.mkdirSync(path.join(data, 'model-files'));
    fs.writeFileSync(path.join(data, 'model-files', 'noob-ipadapter.json'), JSON.stringify({ name: 'x', plugins: [{ name: '我的', repo: 'https://example.org/me/My_Nodes', nodes: ['MyNode'] }] }));
    fs.mkdirSync(path.join(data, 'workflows'));
    fs.writeFileSync(path.join(data, 'workflows', 'w.map.json'), JSON.stringify({ mapping: {}, plugins: [{ repo: 'https://example.org/me/My_Nodes.git', nodes: ['Other'] }, { repo: 'https://evil.example/My_Nodes' }] }));
    t = trustedPlugins(data);
    assert.equal(t.plugins.find(p => p.dir === 'ComfyUI_IPAdapter_plus'), undefined, '同名档案盖过了默认的');
    const mine = t.plugins.find(p => p.dir === 'My_Nodes');
    assert.deepEqual(mine.nodes, ['MyNode', 'Other']);
    assert.deepEqual(mine.from, ['model-files/noob-ipadapter', 'workflows/w']);
    assert.match(t.bad.map(b => b.why).join(), /已经是/);
    assert.deepEqual(pluginsForNodes(['MyNode', 'Nope'], t.plugins), { plugins: [{ dir: 'My_Nodes', name: '我的', repo: 'https://example.org/me/My_Nodes', nodes: ['MyNode'] }], unknown: ['Nope'] });
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
});

test('本机环境：没找到 ComfyUI、不是便携版（没自带 Python）、没 git 都说清楚', async () => {
  assert.match((await pluginEnv('')).reason, /没找到 ComfyUI/);
  const home = fakeHome();
  try {
    const old = process.env.RECIPE_GIT;
    process.env.RECIPE_GIT = path.join(home, 'no-such-git');
    try { assert.match((await pluginEnv(home)).reason, /没找到 git/); } finally { if (old == null) delete process.env.RECIPE_GIT; else process.env.RECIPE_GIT = old; }
    fs.rmSync(path.join(home, 'python_embeded'), { recursive: true });
    assert.match((await pluginEnv(home)).reason, /自带的 Python/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('装：clone 进 custom_nodes，有 requirements.txt 就用 python_embeded 的 Python -m pip install -r', async () => {
  const home = fakeHome(), calls = [];
  try {
    const runner = async (cmd, args, o) => {
      calls.push({ cmd, args, cwd: o.cwd });
      if (args[0] === 'clone') { const d = args.at(-1); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'requirements.txt'), 'x\n'); }
      return { out: '' };
    };
    const r = await doPluginTask('install', { dir: 'Foo', repo: 'https://example.org/Foo' }, home, { runner });
    assert.equal(r.pip, true);
    assert.deepEqual(calls[0].args, ['clone', '--depth', '1', '--progress', '--', 'https://example.org/Foo', path.join(home, 'ComfyUI', 'custom_nodes', 'Foo')]);
    assert.equal(calls[1].cmd, comfyPython(home));
    assert.equal(calls[1].cmd, path.join(home, 'python_embeded', 'python.exe'));
    assert.deepEqual(calls[1].args, ['-m', 'pip', 'install', '-r', 'requirements.txt']);
    assert.equal(calls[1].cwd, path.join(home, 'ComfyUI', 'custom_nodes', 'Foo'));
    await assert.rejects(doPluginTask('install', { dir: 'Foo', repo: 'https://example.org/Foo' }, home, { runner }), /已经有/);
    // clone 失败：不留半个文件夹
    const fail = async (cmd, args) => { if (args[0] === 'clone') { fs.mkdirSync(args.at(-1)); throw new Error('网断了'); } return { out: '' }; };
    await assert.rejects(doPluginTask('install', { dir: 'Bar', repo: 'https://example.org/Bar' }, home, { runner: fail }), /下载没成功：网断了/);
    assert.ok(!fs.existsSync(path.join(home, 'ComfyUI', 'custom_nodes', 'Bar')));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// ---- 接口：起一个 ArtLoom，ComfyUI 位置指到假的便携版，ComfyUI 网页是假服务 ----
let srv, home, settings, comfy, queue = 0, repoA, repoB;
const NODES = ['KSampler', 'CheckpointLoaderSimple', 'EmptyLatentImage', 'CLIPTextEncode', 'VAEDecode', 'SaveImage', 'LoadImage', 'CLIPVisionLoader'];
before(async () => {
  if (!HAS_GIT) return;
  home = fakeHome();
  repoA = fakeRepo('Plug_A', { '__init__.py': 'A = 1\n' });
  repoB = fakeRepo('Plug_B', { '__init__.py': '', 'requirements.txt': 'something\n' });
  comfy = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/queue')) return res.end(JSON.stringify({ queue_running: queue ? [[1]] : [], queue_pending: [] }));
    if (req.url.startsWith('/object_info')) return res.end(JSON.stringify(Object.fromEntries(NODES.map(n => [n, { input: { required: {} } }]))));
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(r => comfy.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${comfy.address().port}`;
  settings = path.join(home, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ comfyHome: home }));
  srv = await startServer({ RECIPE_SETTINGS: settings });
  // 数据文件夹（临时拷贝）：档案的 ComfyUI 地址指向假服务；IP-Adapter 档案换成本地仓库当插件源（数据文件夹同名的优先）
  fs.mkdirSync(path.join(srv.data, 'models'), { recursive: true });
  for (const n of ['qwen-image-2.1-turbo', 'noobai-xl-1.1-pixel-lora']) {
    const prof = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', n + '.json'), 'utf8'));
    fs.writeFileSync(path.join(srv.data, 'models', n + '.json'), JSON.stringify({ ...prof, comfy: { ...prof.comfy, url } }));
  }
  fs.mkdirSync(path.join(srv.data, 'model-files'), { recursive: true });
  const def = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'model-files', 'noob-ipadapter.json'), 'utf8'));
  fs.writeFileSync(path.join(srv.data, 'model-files', 'noob-ipadapter.json'), JSON.stringify({ ...def, plugins: [
    { name: '插件 A', repo: pathToFileURL(repoA).href, nodes: ['IPAdapterModelLoader', 'IPAdapterAdvanced'] },
    { name: '插件 B', repo: pathToFileURL(repoB).href, nodes: ['NodeB'] }] }));
});
after(async () => {
  await srv?.stop(); comfy?.close();
  for (const d of [home, repoA && path.dirname(repoA), repoB && path.dirname(repoB)]) if (d) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});
const jobDone = id => waitFor(async () => (await srv.api('GET', '/api/comfy/plugins/jobs')).json.find(j => j.id === id), { until: j => j && j.state !== 'running', what: '插件任务', detail: srv.log });
const plugin = async dir => (await srv.api('GET', '/api/comfy/plugins')).json.plugins.find(p => p.dir === dir);

test('接口：检查本机时缺的节点带上可信插件；装、更新、卸载；出图时不装；名单外的不装；依赖装不上说清楚', { skip: !HAS_GIT && '没有 git' }, async () => {
  const nodes = path.join(home, 'ComfyUI', 'custom_nodes');
  let r = await srv.api('GET', '/api/comfy/plugins');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.reason, '', '假便携版 + git：能装');
  assert.deepEqual(r.json.plugins.map(p => [p.dir, p.installed]), [['Plug_A', false], ['Plug_B', false]]);

  r = await srv.api('GET', '/api/workflows/sdxl-t2i-ref/check');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.missingNodes.sort(), ['IPAdapterAdvanced', 'IPAdapterModelLoader']);
  assert.deepEqual(r.json.plugins.map(p => [p.dir, p.nodes.sort(), p.installed]), [['Plug_A', ['IPAdapterAdvanced', 'IPAdapterModelLoader'], false]]);
  assert.deepEqual(r.json.unknownNodes, []);

  // ComfyUI 队列里有活：不装
  queue = 1;
  r = await srv.api('POST', '/api/comfy/plugins/install', { dir: 'Plug_A' });
  assert.equal(r.status, 400); assert.match(r.json.error, /等出完/);
  queue = 0;
  // 名单外的、不认识的操作：不做
  assert.match((await srv.api('POST', '/api/comfy/plugins/install', { dir: 'ComfyUI-Manager' })).json.error, /可信名单/);
  assert.match((await srv.api('POST', '/api/comfy/plugins/rm', { dir: 'Plug_A' })).json.error, /不认识/);

  // 装：没有 requirements.txt，只 clone
  r = await srv.api('POST', '/api/comfy/plugins/install', { dir: 'Plug_A' });
  assert.equal(r.status, 200, r.text);
  let j = await jobDone(r.json.id);
  assert.equal(j.state, 'done', JSON.stringify(j));
  assert.equal(j.pip, false);
  assert.match(fs.readFileSync(path.join(nodes, 'Plug_A', '__init__.py'), 'utf8'), /^A = 1\r?\n$/); // Windows 上 git 可能把换行改成 CRLF
  assert.deepEqual(await plugin('Plug_A').then(p => [p.installed, p.git]), [true, true]);
  assert.match((await srv.api('POST', '/api/comfy/plugins/install', { dir: 'Plug_A' })).json.error, /已经有/);
  assert.match((await srv.api('POST', '/api/comfy/plugins/update', { dir: 'Plug_B' })).json.error, /还没装/);
  assert.equal((await srv.api('GET', '/api/workflows/sdxl-t2i-ref/check')).json.plugins[0].installed, true, '装了，ComfyUI 还没重启：页面显示「要重启」');

  // 更新：作者加了新文件 → git pull 拉下来
  fs.writeFileSync(path.join(repoA, 'new.py'), 'B = 2\n');
  git(repoA, 'add', '-A'); git(repoA, 'commit', '-q', '-m', 'second');
  r = await srv.api('POST', '/api/comfy/plugins/update', { dir: 'Plug_A' });
  j = await jobDone(r.json.id);
  assert.equal(j.state, 'done', JSON.stringify(j));
  assert.ok(fs.existsSync(path.join(nodes, 'Plug_A', 'new.py')));

  // 有 requirements.txt：代码下好了，用假 python_embeded 装依赖失败 → 说清楚，插件留着（能点「更新」重试）
  r = await srv.api('POST', '/api/comfy/plugins/install', { dir: 'Plug_B' });
  j = await jobDone(r.json.id);
  assert.equal(j.state, 'error');
  assert.match(j.error, /装依赖没成功/);
  assert.match(j.error, /python/i);
  assert.ok(fs.existsSync(path.join(nodes, 'Plug_B', 'requirements.txt')));

  // 卸载：整个文件夹删掉（.git 里有只读文件也删得掉）
  for (const d of ['Plug_A', 'Plug_B']) {
    j = await jobDone((await srv.api('POST', '/api/comfy/plugins/uninstall', { dir: d })).json.id);
    assert.equal(j.state, 'done', JSON.stringify(j));
    assert.ok(!fs.existsSync(path.join(nodes, d)), d);
  }
  assert.equal((await srv.api('GET', '/api/busy')).json.plugin, 0);
});

test('页面：插件面板和缺节点旁的按钮先弹确认框（说明是在本机跑别人的代码）；演示版有现成的「没开」回答', () => {
  assert.ok(PAGE_SCRIPTS().includes('comfy-plugins.js'));
  const js = pageJs();
  assert.match(js, /装插件就是在这台电脑上跑别人写的代码/);
  assert.match(js, /askConfirm\(`\$\{PLUG_ACT\[act\]\}插件/);
  assert.match(js, /'\/api\/comfy\/plugins': \{ home: '', reason: DEMO_MSG/);
  assert.match(js, /plugCheckHtml\(c\)/);
});
