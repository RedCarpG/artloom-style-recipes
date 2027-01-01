// ComfyUI 的端口（app/comfy-port.mjs）：解析 netsh 的预留端口段、查端口能不能用、被 Windows 预留时自动换、连哪个地址。
// 不跑真的 netsh（RECIPE_NETSH_OUTPUT 给假输出），不改系统设置；本机设置用临时文件
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseExcludedRanges, rangeOf, comfyUrl, checkPort, pickFreePort, prepareComfyPort, comfyLaunchArgs, explainComfyExit, portProblemText, tryListen, FALLBACK_PORTS } from '../app/comfy-port.mjs';
import { startServer } from './helpers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-comfy-port-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const NETSH_EN = `
Protocol tcp Port Exclusion Ranges

Start Port    End Port
----------    --------
      4525        4624
      8125        8224
     50000       50059     *

* - Administered port exclusions.
`;
const NETSH_ZH = `
协议 tcp 端口排除范围

开始端口    结束端口
----------    --------
      8125        8224

* - 管理的端口排除。
`;
const RANGES = parseExcludedRanges(NETSH_EN);
const listenOk = async () => ({ ok: true, code: null });

test('解析 netsh 的预留端口段：英文、中文系统都认，带 * 的也算', () => {
  assert.deepEqual(RANGES, [{ start: 4525, end: 4624 }, { start: 8125, end: 8224 }, { start: 50000, end: 50059 }]);
  assert.deepEqual(parseExcludedRanges(NETSH_ZH), [{ start: 8125, end: 8224 }]);
  assert.deepEqual(parseExcludedRanges(''), []);
  assert.deepEqual(rangeOf(8188, RANGES), { start: 8125, end: 8224 });
  assert.equal(rangeOf(8224, RANGES)?.end, 8224, '两头都算');
  assert.equal(rangeOf(18188, RANGES), null);
});

test('连哪个地址：本机设置的 comfyPort > 档案的 comfy.url > 默认 8188；别的电脑上的 ComfyUI 不改', () => {
  assert.equal(comfyUrl({}), 'http://127.0.0.1:8188');
  assert.equal(comfyUrl({ profileUrl: 'http://127.0.0.1:9000' }), 'http://127.0.0.1:9000');
  assert.equal(comfyUrl({ settings: { comfyPort: 18188 } }), 'http://127.0.0.1:18188');
  assert.equal(comfyUrl({ settings: { comfyPort: 18188 }, profileUrl: 'http://127.0.0.1:8188' }), 'http://127.0.0.1:18188', '默认档案写的本机 8188 也跟着换');
  assert.equal(comfyUrl({ settings: { comfyPort: 18188 }, profileUrl: 'http://localhost:8188' }), 'http://127.0.0.1:18188');
  assert.equal(comfyUrl({ settings: { comfyPort: 18188 }, profileUrl: 'http://192.168.1.5:8188' }), 'http://192.168.1.5:8188');
  assert.equal(comfyUrl({ settings: { comfyPort: 'abc' } }), 'http://127.0.0.1:8188', '写坏的端口当没写');
  assert.equal(comfyUrl({ settings: { comfyPort: 80 } }), 'http://127.0.0.1:8188', '1024 以下不用');
});

test('查端口：在预留段里 = reserved；别的程序占着 = in-use；系统不让听 = denied', async () => {
  assert.deepEqual(await checkPort(8188, { ranges: RANGES, listen: listenOk }), { ok: false, reason: 'reserved', range: { start: 8125, end: 8224 } });
  assert.equal((await checkPort(18188, { ranges: RANGES, listen: listenOk })).ok, true);
  assert.equal((await checkPort(18188, { listen: async () => ({ ok: false, code: 'EADDRINUSE' }) })).reason, 'in-use');
  assert.equal((await checkPort(18188, { listen: async () => ({ ok: false, code: 'EACCES' }) })).reason, 'denied');
});

test('真的试着听：有人在听的端口报 EADDRINUSE，空的能听', async () => {
  const s = net.createServer();
  await new Promise(r => s.listen({ port: 0, host: '127.0.0.1', exclusive: true }, r));
  const busy = s.address().port;
  try {
    assert.deepEqual(await tryListen(busy), { ok: false, code: 'EADDRINUSE' });
    assert.equal((await checkPort(busy)).reason, 'in-use');
  } finally { await new Promise(r => s.close(r)); }
  assert.deepEqual(await tryListen(busy), { ok: true, code: null }, '关掉以后能听');
});

test('找空闲端口：跳过预留段里的、听不了的；都不行是 null', async () => {
  assert.equal(await pickFreePort({ ranges: RANGES, listen: listenOk }), FALLBACK_PORTS[0]);
  assert.equal(await pickFreePort({ ranges: [{ start: 18000, end: 18999 }], listen: listenOk }), 28188);
  assert.equal(await pickFreePort({ listen: async p => ({ ok: p === 38188, code: p === 38188 ? null : 'EACCES' }) }), 38188);
  assert.equal(await pickFreePort({ listen: async () => ({ ok: false, code: 'EACCES' }) }), null);
});

test('启动前：8188 被预留 → 换成能用的端口、记进本机设置（别的键不动），返回新地址', async () => {
  const sf = path.join(tmp, 'switch.json');
  fs.writeFileSync(sf, '\uFEFF' + JSON.stringify({ dataDir: 'D:/data', models: ['a'] }));
  const said = [];
  const url = await prepareComfyPort('http://127.0.0.1:8188', { settingsFile: sf, ranges: RANGES, listen: listenOk, onSwitch: (a, b) => said.push([a, b]) });
  assert.equal(url, 'http://127.0.0.1:18188');
  assert.deepEqual(said, [[8188, 18188]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(sf, 'utf8')), { dataDir: 'D:/data', models: ['a'], comfyPort: 18188 });
});

test('启动前：端口能用原样返回；别的电脑上的不查；被占着、换不了都报人话', async () => {
  assert.equal(await prepareComfyPort('http://127.0.0.1:18188', { ranges: RANGES, listen: listenOk }), 'http://127.0.0.1:18188');
  assert.equal(await prepareComfyPort('http://192.168.1.5:8188', { ranges: RANGES, listen: async () => { throw new Error('不该查'); } }), 'http://192.168.1.5:8188');
  await assert.rejects(prepareComfyPort('http://127.0.0.1:18188', { ranges: [], listen: async () => ({ ok: false, code: 'EADDRINUSE' }) }), /18188 被其他程序占用/);
  await assert.rejects(prepareComfyPort('http://127.0.0.1:8188', { ranges: RANGES, listen: async () => ({ ok: false, code: 'EACCES' }) }),
    /8188 被 Windows 预留了（这台电脑现在预留了 8125–8224.*net stop winnat.*net start winnat.*重启电脑.*换一个/);
});

test('启动前：设置文件写坏了不覆盖，报错里说想换成哪个', async () => {
  const sf = path.join(tmp, 'broken.json');
  fs.writeFileSync(sf, '{ "dataDir": ');
  await assert.rejects(prepareComfyPort('http://127.0.0.1:8188', { settingsFile: sf, ranges: RANGES, listen: listenOk }), /预留了.*想自动换成 18188.*无法读取/);
  assert.equal(fs.readFileSync(sf, 'utf8'), '{ "dataDir": ');
});

test('启动参数带 --port；ComfyUI 自己退出时 WinError 10013 换成人话', () => {
  assert.deepEqual(comfyLaunchArgs('main.py', 'http://127.0.0.1:18188'), ['-s', 'main.py', '--windows-standalone-build', '--disable-auto-launch', '--port', '18188']);
  assert.deepEqual(comfyLaunchArgs('main.py', 'http://192.168.1.5:8188'), ['-s', 'main.py', '--windows-standalone-build', '--disable-auto-launch']);
  const tail = "PermissionError: [WinError 10013] 以一种访问权限不允许的方式做了一个访问套接字的尝试。";
  assert.match(explainComfyExit(tail, 8188), /端口 8188 系统不让用.*net stop winnat/);
  assert.match(explainComfyExit('OSError: [WinError 10048] 通常每个套接字地址只允许使用一次', 8188), /被其他程序占用/);
  assert.match(explainComfyExit('ModuleNotFoundError: No module named torch', 8188), /缺少组件 torch/);
  assert.equal(explainComfyExit('something unknown', 8188), '');
  assert.match(portProblemText(8188, { reason: 'reserved', range: { start: 8125, end: 8224 } }), /8125–8224/);
});

test('ArtLoom：「模型」页换 ComfyUI 端口：存进本机设置，连的地址跟着换；预留段里的、ArtLoom 自己的不让存', async () => {
  const sf = path.join(tmp, 'srv.json'), netsh = path.join(tmp, 'netsh.txt');
  fs.writeFileSync(sf, JSON.stringify({ models: ['qwen-image-2.1-turbo'] }));
  fs.writeFileSync(netsh, NETSH_EN);
  const srv = await startServer({ RECIPE_SETTINGS: sf, RECIPE_NETSH_OUTPUT: netsh, RECIPE_COMFY_DETECT: '0' });
  try {
    let r = await srv.api('GET', '/api/comfy/home');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.port, 8188);
    assert.equal(r.json.portSetting, null);
    r = await srv.api('POST', '/api/comfy/port', { port: 8200 });
    assert.equal(r.status >= 400, true);
    assert.match(r.text, /8125–8224/);
    r = await srv.api('POST', '/api/comfy/port', { port: 70000 });
    assert.match(r.text, /1024～65535/);
    r = await srv.api('POST', '/api/comfy/port', { port: srv.port });
    assert.match(r.text, /ArtLoom 自己的端口/);
    assert.deepEqual(JSON.parse(fs.readFileSync(sf, 'utf8')), { models: ['qwen-image-2.1-turbo'] }, '不让存的没写');
    r = await srv.api('POST', '/api/comfy/port', { port: '28188' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.url, 'http://127.0.0.1:28188');
    assert.equal(r.json.portSetting, 28188);
    assert.deepEqual(JSON.parse(fs.readFileSync(sf, 'utf8')), { models: ['qwen-image-2.1-turbo'], comfyPort: 28188 });
    assert.equal((await srv.api('GET', '/api/comfy/status')).json.url, 'http://127.0.0.1:28188', '顶栏查的也是新地址');
    r = await srv.api('POST', '/api/comfy/port', { port: '' });
    assert.equal(r.json.port, 8188);
    assert.deepEqual(JSON.parse(fs.readFileSync(sf, 'utf8')), { models: ['qwen-image-2.1-turbo'] }, '改回默认就删掉这一项');
  } finally { await srv.stop(); }
});
