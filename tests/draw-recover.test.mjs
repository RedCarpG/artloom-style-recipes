// 花了积分的图不能丢：断网时后台自己再取；出图途中后台被关掉，下次启动接上、记进配方。即梦用假的，真的出图命令
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, FIXTURE, RECIPE, waitFor } from './helpers.mjs';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'draw-recover-'));
after(() => fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

// 起一个数据文件夹留着不删的后台（helpers 的 startServer 关掉时会删）
function setup(name, extra = {}) {
  const dir = path.join(DIR, name), data = path.join(dir, 'data');
  fs.cpSync(FIXTURE, data, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ models: ['jimeng'] }));
  const mode = { name: 't2i', references: { max: 0 }, flags: [{ flag: '--ratio', values: ['1:1'] }, { flag: '--resolution', values: ['2K'], defaultValue: '2K' }, { flag: '--count', min: 1, max: 8 }] };
  fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ ok: true, data: { items: [{ type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [mode, { ...mode, name: 'i2i', references: { max: 10 } }] }] } }));
  const state = path.join(dir, 'jimeng'), down = state + '.down';
  const env = { ...process.env, PORT: '0', RECIPE_WARM: '0', RECIPE_GPU_LOAD: 'none', RECIPE_DATA: data, RECIPE_SETTINGS: path.join(dir, 'settings.json'), RECIPE_QUICK: path.join(dir, 'quick'),
    RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'), RECIPE_JIMENG_MODELS: path.join(dir, 'models.json'), FAKE_JIMENG_STATE: state,
    RECIPE_JIMENG_POLL_MS: '50', RECIPE_JIMENG_MISS_MS: '300', RECIPE_DRAW_RETRY_MS: '300', ...extra };
  const start = async () => {
    const child = spawn(process.execPath, [path.join(ROOT, 'app', 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
    const port = await waitFor(() => /localhost:(\d+)/.exec(log)?.[1], { what: '后台启动', detail: () => log });
    const base = 'http://127.0.0.1:' + port;
    const api = async (method, url, body) => (await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();
    const kill = () => new Promise(r => { child.once('exit', r); child.kill('SIGKILL'); });
    const job = (id, until) => waitFor(() => api('GET', '/api/draw/jobs/' + id), { until, what: '出图任务', detail: () => log });
    return { api, kill, job };
  };
  const recipe = () => JSON.parse(fs.readFileSync(path.join(data, 'recipes', RECIPE, 'recipe.json'), 'utf8'));
  const submits = () => fs.readFileSync(state, 'utf8').split('\n').filter(l => l.includes('"node run"')).length;
  const slips = () => { try { return fs.readdirSync(path.join(dir, 'quick', 'sent')); } catch { return []; } };
  const slipPid = () => readSlip().pid, readSlip = () => JSON.parse(fs.readFileSync(path.join(dir, 'quick', 'sent', slips().find(n => n.endsWith('.json'))), 'utf8'));
  return { start, recipe, submits, slips, slipPid, down, lag: state + '.lag' };
}
const ended = j => j.state !== 'running';
async function send(s, version) {
  const origin = { kind: 'recipe', recipe: RECIPE, version };
  const q = await s.job((await s.api('POST', '/api/draw', { prompt: '海', model: 'jimeng:seedream_5.5', ratio: '1:1', count: 1, quote: true, origin })).job, ended);
  assert.equal(q.state, 'quote', JSON.stringify(q));
  return (await s.api('POST', '/api/draw', { resume: q.result.resume, maxCredits: 6, origin, save: { recipe: RECIPE, version } })).job;
}

test('断网：任务不算失败，网络恢复后自己取回来、记进配方，只提交过一次', async () => {
  const t = setup('net'), s = await t.start(), r0 = t.recipe();
  try {
    fs.writeFileSync(t.down, '');
    const id = await send(s, r0.versions.at(-1).id);
    await s.job(id, j => j.log?.some(l => /秒后再取/.test(l)));
    fs.rmSync(t.down);
    const d = await s.job(id, ended);
    assert.equal(d.state, 'done', JSON.stringify(d));
    assert.equal(t.recipe().runs.length, r0.runs.length + 1);
    assert.equal(t.submits(), 1);
    assert.deepEqual(t.slips(), []);
  } finally { await s.kill(); }
});

for (const [name, extra, what] of [
  ['later', {}, '出图命令已经退出、图没取回：再取一次'],
  ['midway', {}, '刚提交、还没记下就一起被关掉（Windows 上关后台会连带关掉出图命令）：去查这一单，不再提交'],
  ['orphan', { RECIPE_JIMENG_MISS_MS: '60000' }, '出图命令还在跑：等它出完，不取两份'],
]) test(`出图途中后台被关掉，重启后接上（任务 id 不变）：${what}`, async () => {
  const t = setup(name, extra), r0 = t.recipe(), v = r0.versions.at(-1).id;
  let s = await t.start();
  try {
    fs.writeFileSync(t.down, '');
    if (name === 'midway') fs.writeFileSync(t.lag, '');
    const id = await send(s, v);
    await waitFor(() => { try { return t.submits(); } catch { return 0; } }, { what: '提交给即梦' });
    if (name === 'later') await s.job(id, j => j.log?.some(l => /秒后再取/.test(l)));
    const pid = name === 'midway' ? t.slipPid() : 0;
    await s.kill();
    if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* 已经跟着关了 */ }
    s = await t.start();
    const j = await s.api('GET', '/api/draw/jobs/' + id);
    assert.equal(j.state, 'running', JSON.stringify(j));
    fs.rmSync(t.down);
    const d = await s.job(id, ended);
    assert.equal(d.state, 'done', JSON.stringify(d));
    assert.equal(d.result.files.length, 1);
    assert.equal(t.recipe().runs.length, r0.runs.length + 1);
    assert.equal(t.recipe().runs.at(-1).version, v);
    assert.equal(t.submits(), 1, '只提交过一次');
    assert.deepEqual(t.slips(), []);
  } finally { await s.kill(); }
});
