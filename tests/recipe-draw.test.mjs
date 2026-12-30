// 配方页「用即梦出图」：报价 → 同意的积分出图 → 出好的图记进这一版的出图记录（POST /api/recipes/:id/runs/from-drafts）
// 真出图花积分、要登录，这里用假的出图脚本（RECIPE_DRAW）代替 tools/draw.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, FIXTURE, waitFor } from './helpers.mjs';

const RID = 'silver-blue__painterly-splash__jimeng';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-draw-test-'));
const cliModels = path.join(tmp, 'jimeng-models.json');
const mode = { name: 'i2i', references: { max: 10 }, flags: [{ flag: '--ratio', values: ['1:1', '16:9'] }, { flag: '--resolution', values: ['1.5K', '2K'], defaultValue: '2K' }, { flag: '--count', min: 1, max: 8 }] };
fs.writeFileSync(cliModels, JSON.stringify({ ok: true, data: { items: [{ type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [mode] }] } }));
const settings = path.join(tmp, 'settings.json');
fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
const quick = path.join(tmp, 'quick');
const fakeDraw = path.join(tmp, 'fake-draw.mjs');
// --quote 报 8 积分；--resume 出两张内容不同的图；参数记进 args.jsonl
fs.writeFileSync(fakeDraw, `
import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2), q = process.env.RECIPE_QUICK;
fs.mkdirSync(q, { recursive: true });
fs.appendFileSync(path.join(q, 'args.jsonl'), JSON.stringify(a) + '\\n');
if (a.includes('--quote')) { console.log(JSON.stringify({ ok: true, needsApproval: true, quote: { engine: 'jimeng', credits: 8, balance: 100 }, resume: 'sub-9' })); process.exit(0); }
if (a.includes('--resume')) {
  const dir = path.join(process.env.RECIPE_DATA, 'drafts', 'ArtLoom', 'day'); fs.mkdirSync(dir, { recursive: true }); // 出好的图放草稿（和真的出图命令一样）
  const fs2 = [1, 2].map(k => { const tag = a[1] === 'sub-9' ? '' : a[1]; const f = path.join(dir, 'recipe_' + k + '.png'); fs.writeFileSync(f, Buffer.concat([fs.readFileSync(process.env.FAKE_PNG), Buffer.from('extra-' + tag + k)])); return f; });
  console.log(JSON.stringify({ ok: true, files: fs2, kept: fs2 })); process.exit(0);
}
console.log(JSON.stringify({ ok: false, error: '假脚本不认识这些参数' })); process.exit(1);
`);
// 假的即梦 CLI（登录用）：一开始没登录；auth login 给授权链接；auth wait 过 300ms 当作用户确认了，记下已登录
const fakeCli = path.join(tmp, 'fake-cli.mjs'), loggedFlag = path.join(tmp, 'logged-in');
fs.writeFileSync(fakeCli, `
import fs from 'node:fs';
const a = process.argv.slice(2), flag = ${JSON.stringify(loggedFlag)};
fs.appendFileSync(flag + '.log', JSON.stringify(a) + '\\n');
const out = o => { console.log(JSON.stringify(o)); process.exit(0); };
if (a[0] === 'auth' && a[1] === 'status') out({ ok: true, data: { loggedIn: fs.existsSync(flag) } });
if (a[0] === 'auth' && a[1] === 'login') out(fs.existsSync(flag) ? { ok: true, data: { status: 'reused' } } : { ok: true, data: { status: 'authorization_required', challenge: { deviceCode: 'dev-1', userCode: 'ABCD', verificationUriComplete: 'https://example.invalid/auth?code=ABCD' } } });
if (a[0] === 'auth' && a[1] === 'wait') { await new Promise(r => setTimeout(r, 300)); fs.writeFileSync(flag, '1'); out({ ok: true, data: { status: 'logged_in' } }); }
console.log(JSON.stringify({ ok: false, error: { message: 'unknown' } })); process.exit(1);
`);
let srv;
before(async () => {
  srv = await startServer({ RECIPE_DRAW: fakeDraw, RECIPE_QUICK: quick, RECIPE_JIMENG_MODELS: cliModels, RECIPE_SETTINGS: settings, RECIPE_JIMENG_CLI: fakeCli, FAKE_PNG: path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png') });
});
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

const waitJob = id => waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + id)).json, { until: j => j.state !== 'running', what: '出图任务', detail: srv.log });
const recipe = () => JSON.parse(fs.readFileSync(path.join(srv.data, 'recipes', RID, 'recipe.json'), 'utf8'));

test('配方页用即梦出图：配方的参考图按顺序传、比例和分辨率照设置；报价后按同意的积分出；出好的图记进这一版', async () => {
  const r0 = recipe(), v = r0.versions.at(-1);
  const req = { prompt: v.prompt, model: 'jimeng:seedream_5.5', ratio: '16:9', resolution: '1.5K', count: 2, refs: v.uploads.map(u => u.file), name: `${RID}-${v.id}` };
  const q = await waitJob((await srv.api('POST', '/api/draw', { ...req, quote: true })).json.job);
  assert.equal(q.state, 'quote', JSON.stringify(q));
  assert.equal(q.result.quote.credits, 8);
  const args = fs.readFileSync(path.join(quick, 'args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const after = (a, f) => a[a.indexOf(f) + 1];
  assert.equal(after(args[0], '--resolution'), '1.5K');
  assert.equal(after(args[0], '--count'), '2');
  assert.deepEqual(args[0].filter((x, i) => args[0][i - 1] === '--ref').map(f => path.basename(f)), v.uploads.map(u => path.basename(u.file)), '参考图按上传顺序传');

  const d = await waitJob((await srv.api('POST', '/api/draw', { resume: q.result.resume, maxCredits: q.result.quote.credits })).json.job);
  assert.equal(d.state, 'done', JSON.stringify(d));
  assert.deepEqual(d.result.files, ['drafts/ArtLoom/day/recipe_1.png', 'drafts/ArtLoom/day/recipe_2.png'], '相对数据文件夹的草稿路径');

  // 出图条带上 how（出图当时的模型、比例、分辨率），记进出图记录
  const how = { model: 'seedream-5.5', params: { ratio: '16:9', resolution: '1.5K' } };
  const saved = await srv.api('POST', `/api/recipes/${RID}/runs/from-drafts`, { files: d.result.files, version: v.id, model: '', how });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.length, 2);
  const r1 = recipe();
  assert.equal(r1.runs.length, r0.runs.length + 2);
  for (const run of saved.json) {
    const got = r1.runs.find(x => x.id === run.id);
    assert.equal(got.version, v.id);
    assert.equal(got.model, undefined, '主提示词用的就是设置里的模型，不另记');
    assert.deepEqual(got.how, how);
    assert.ok(fs.existsSync(path.join(srv.data, 'recipes', RID, got.file)), '图复制进了配方的出图文件夹');
  }

  // 同一批再记一次：内容一样，跳过
  const again = await srv.api('POST', `/api/recipes/${RID}/runs/from-drafts`, { files: d.result.files, version: v.id });
  assert.ok(again.json.every(x => x.duplicate));
  assert.equal(recipe().runs.length, r0.runs.length + 2);
});

test('带 save 出图：出好由后台记进这一版，不靠页面开着；重复的跳过；版本不对不出图；记不进去图留在草稿', async () => {
  const r0 = recipe(), v = r0.versions.at(-1).id, how = { model: 'seedream-5.5', params: { ratio: '1:1' } };
  const origin = { kind: 'recipe', recipe: RID, version: v };
  const draw = (resume, save) => srv.api('POST', '/api/draw', { resume, maxCredits: 8, origin, save: { recipe: RID, version: v, how, ...save } });
  const bad = await draw('sub-bad', { version: 'v404' });
  assert.equal(bad.status, 400);
  assert.ok(!fs.readFileSync(path.join(quick, 'args.jsonl'), 'utf8').includes('sub-bad'), '没有去出图');

  const d = await waitJob((await draw('sub-a')).json.job);
  assert.equal(d.state, 'done', JSON.stringify(d));
  assert.equal(d.result.runs.length, 2);
  const got = d.result.runs.map(x => recipe().runs.find(y => y.id === x.id));
  assert.ok(got.every(x => x.version === v && x.how.model === how.model), JSON.stringify(got));
  assert.ok(got[0].batch && got[0].batch === got[1].batch, '算一批');
  const d2 = await waitJob((await draw('sub-a')).json.job);
  assert.ok(d2.result.runs.every(x => x.duplicate));
  assert.equal(recipe().runs.length, r0.runs.length + 2);

  // 出图途中这一版没了：任务照样算完成，说明原因，小卡指到草稿页
  const p = path.join(srv.data, 'recipes', RID, 'recipe.json'), keep = fs.readFileSync(p, 'utf8');
  const started = await draw('sub-c');
  fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(keep), versions: [] }));
  const d3 = await waitJob(started.json.job);
  fs.writeFileSync(p, keep);
  assert.equal(d3.state, 'done');
  assert.ok(d3.result.saveError && d3.result.files.length === 2, JSON.stringify(d3));
  const card = (await srv.api('GET', '/api/jobs')).json.jobs.find(x => x.id === 'draw:' + started.json.job);
  assert.equal(card.doneHref, '#/drafts');
});

test('记出图只认草稿里的图片和配方里有的版本', async () => {
  for (const file of ['../fake-draw.mjs', '../../x.png', 'drafts/../recipes/x.png', 'drafts/ArtLoom/day/nope.png', 'drafts/log.jsonl', 'characters/Cirra/refs/cirra_shared_portrait-front.png', 'drafts/ArtLoom/_deleted/recipe_1.png']) {
    const r = await srv.api('POST', `/api/recipes/${RID}/runs/from-drafts`, { files: [file], version: 'v1-A' });
    assert.equal(r.status, 400, file);
  }
  assert.equal((await srv.api('POST', `/api/recipes/${RID}/runs/from-drafts`, { files: [], version: 'v1-A' })).status, 400);
  assert.equal((await srv.api('POST', `/api/recipes/${RID}/runs/from-drafts`, { files: ['drafts/ArtLoom/day/recipe_1.png'], version: 'v99' })).status, 400);
});

test('上传出图（改成共用函数以后）照旧能存', async () => {
  const png = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
  const r = await srv.api('POST', `/api/recipes/${RID}/runs`, { version: 'v1-A', filename: 'up.png', dataBase64: Buffer.concat([png, Buffer.from('up')]).toString('base64'), score: 7, notes: '好：脸对' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.score, 7);
  assert.equal(r.json.notes, '好：脸对');
  assert.equal(r.json.how, undefined, '拖进来的图不知道怎么出的，不写 how');
});

test('登录即梦：没登录 → 登录给授权链接、后台等确认 → 登上了；再点登录直接说已登录', async () => {
  assert.equal((await srv.api('GET', '/api/jimeng/auth')).json.loggedIn, false);
  const l = await srv.api('POST', '/api/jimeng/login');
  assert.equal(l.status, 200, l.text);
  assert.equal(l.json.loggedIn, false);
  assert.equal(l.json.login.state, 'waiting');
  assert.equal(l.json.login.url, 'https://example.invalid/auth?code=ABCD');
  assert.equal(l.json.login.userCode, 'ABCD');
  // 等的时候再点：不重发 login
  assert.equal((await srv.api('POST', '/api/jimeng/login')).json.login.state, 'waiting');
  await waitFor(async () => (await srv.api('GET', '/api/jimeng/auth')).json.loggedIn, { every: 100, what: '即梦登上', detail: () => 'CLI 调用：' + fs.readFileSync(loggedFlag + '.log', 'utf8') + '\n' + srv.log() });
  const calls = fs.readFileSync(loggedFlag + '.log', 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(calls.filter(c => c[1] === 'login').length, 1, '等确认的时候只发一次 login');
  const w = calls.find(c => c[1] === 'wait');
  assert.equal(w[w.indexOf('--device-code') + 1], 'dev-1', 'wait 用的是 deviceCode，不是 userCode');
  assert.equal((await srv.api('POST', '/api/jimeng/login')).json.loggedIn, true);
  assert.ok(calls.find(c => c[1] === 'login').includes('--no-browser'), '浏览器由页面开，CLI 不开');
  // 登上以后记着：再问不再调 CLI
  const cliCalls = () => fs.readFileSync(loggedFlag + '.log', 'utf8').trim().split('\n').length;
  const before = cliCalls();
  assert.equal((await srv.api('GET', '/api/jimeng/auth')).json.loggedIn, true);
  assert.equal(cliCalls(), before, '记着的结果，不再调 CLI');
  // ?fresh=1 强制重问
  await srv.api('GET', '/api/jimeng/auth?fresh=1');
  assert.equal(cliCalls(), before + 1);
});
