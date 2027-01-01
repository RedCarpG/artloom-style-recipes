// 直接生成视频（tools/draw.mjs 的 --kind video、POST /api/draw 的 kind: 'video'、创作页）：先报价不发请求；同意才交单，一单只交一次；
// 断了只取回；视频进作品。接口用本机假服务器，不连外网、不花钱
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { startServer, ROOT, waitFor, paneOpen, tray } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'video-draw-test-'));
const settings = path.join(tmp, 'settings.json'), quick = path.join(tmp, 'quick'), pending = path.join(quick, 'pending');
const KEY = 'test-key-0123456789', REL = 'characters/Cirra/refs/cirra_shared_portrait-front.png', ID = 'fakevid:lab/v1';
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64)]);
let posts, polls, how, fake, srv, seq = 0;
beforeEach(() => { posts = []; polls = 0; how = {}; });
before(async () => {
  fs.writeFileSync(settings, JSON.stringify({ models: ['fakevid'], providerKeys: { fakevid: KEY } }));
  fake = http.createServer((req, res) => {
    let b = '';
    req.on('data', d => b += d).on('end', () => {
      const out = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.method === 'POST') { posts.push(JSON.parse(b)); if (how.cut) return req.socket.destroy(); return how.refuse ? out(402, { error: { message: `no credits ${KEY}` } }) : out(200, { id: 'v' + ++seq }); }
      if (req.url.startsWith('/file')) { if (how.html) { res.writeHead(200); return res.end('<html>登录后查看，这不是视频</html>'); } res.writeHead(200); return res.end(MP4); }
      polls++;
      if (how.down) return out(503, {});
      if (how.gone) return out(404, { error: 'gone' });
      if (how.failed) return out(200, { status: 'failed', error: 'blocked by policy' });
      if (how.hold || polls < 2) return out(200, { status: 'in_progress' });
      out(200, { status: 'completed', unsigned_urls: [`http://127.0.0.1:${fake.address().port}/file`], usage: { cost: 0.5 } });
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '', RECIPE_API_POLL_MS: '30', RECIPE_DRAW_RETRY_MS: '100' });
  fs.mkdirSync(path.join(srv.data, 'providers'), { recursive: true });
  fs.writeFileSync(path.join(srv.data, 'providers', 'fakevid.json'), JSON.stringify({ name: '假视频', protocol: 'openrouter-images', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, keyEnv: 'FAKEVID_KEY', models: [], videoProtocol: 'openrouter-videos',
    videos: [{ id: 'lab/v1', name: 'V1', durations: [4, 8], resolutions: ['720p', '1080p'], ratios: ['16:9', '1:1'], frames: 2, maxRefs: 2, audio: 'optional', price: { unit: 'second', amount: 0.1, currency: 'USD', checked: '2026-12-30' } }] }));
});
after(async () => { await srv?.stop(); fake?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const start = async b => { const r = await srv.api('POST', '/api/draw', b); assert.equal(r.status, 200, r.text); return r.json.job; };
const waitJob = id => waitFor(async () => (await srv.api('GET', '/api/draw/jobs/' + id)).json, { until: j => j.state !== 'running', what: '视频任务', detail: srv.log });
const draw = async b => waitJob(await start(b));
const cli = (...a) => new Promise(ok => {
  const c = spawn(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...a, '--json', '--from', 'test'], { env: { ...process.env, RECIPE_DATA: srv.data, RECIPE_SETTINGS: settings, RECIPE_QUICK: quick, NODE_USE_ENV_PROXY: '', RECIPE_API_POLL_MS: '20' } });
  let out = '', err = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
  c.on('close', code => ok({ code, err, out, json: JSON.parse(out.trim().split('\n').pop()) }));
});
const VID = ['走路', '--kind', 'video', '--model', ID, '--ratio', '16:9'];
const quote = async (...x) => { const q = await cli(...VID, ...x); assert.equal(q.code, 10, q.out + q.err); return q.json.resume; };

test('后台：先报价不发请求；同意后交一次单，视频进作品，记着首帧、角色、花费；同一单不能再来', async () => {
  const m = (await srv.api('GET', '/api/draw/video-models')).json.find(x => x.id === ID);
  assert.deepEqual([m.media, m.caps.durations, m.caps.frames], ['video', [4, 8], 2]);
  const req = { kind: 'video', prompt: '走路', model: ID, ratio: '16:9', resolution: '1080p', duration: 8, audio: false, frames: [REL], origin: { kind: 'create' } };
  assert.match((await srv.api('POST', '/api/draw', req)).text, /先报价/);
  assert.equal((await srv.api('POST', '/api/draw', { ...req, frames: ['../x.png'], quote: true })).status, 400);
  const q = await draw({ ...req, quote: true });
  assert.equal(q.state, 'quote', JSON.stringify(q));
  assert.deepEqual([q.result.quote.kind, q.result.quote.total, posts.length], ['video', 0.8, 0]);
  const resume = q.result.resume;
  assert.match((await srv.api('POST', '/api/draw', { resume })).text, /同意/);
  const d = await draw({ resume, approve: true });
  assert.equal(d.state, 'done', JSON.stringify(d));
  assert.match(d.result.files[0], /\.mp4$/);
  assert.deepEqual([posts.length, posts[0].duration, posts[0].generate_audio, posts[0].frame_images.length], [1, 8, false, 1]);
  const meta = JSON.parse(fs.readFileSync(path.join(srv.data, d.result.files[0].replace(/\.mp4$/, '.json')), 'utf8'));
  assert.deepEqual([meta.model, meta.api.cost.amount, meta.refs.length], [ID, 0.5, 1]);
  assert.ok(!JSON.stringify(meta).includes(KEY) && !fs.readFileSync(path.join(srv.data, 'drafts', 'log.jsonl'), 'utf8').includes(KEY));
  const seen = JSON.stringify((await srv.api('GET', '/api/drafts')).json);
  assert.ok(seen.includes(path.basename(d.result.files[0])), '「作品」页看得到');
  assert.equal((await draw({ resume, approve: true })).state, 'failed');
  assert.equal(posts.length, 1, '没再交一次');
  assert.deepEqual(fs.readdirSync(pending).filter(f => f.startsWith(resume)), []);
});

test('命令行：没同意不交；写错的先说；视频模型忘了 --kind video 会提示', async () => {
  const id = await quote('--duration', '4');
  assert.match((await cli('--resume', id)).json.error, /--approve/);
  assert.match((await cli(...VID, '--approve')).json.error, /先报价/);
  assert.match((await cli(...VID, '--duration', '5')).json.error, /能选：4、8/);
  assert.match((await cli(...VID, '--last-frame', path.join(srv.data, REL))).json.error, /--first-frame/);
  assert.match((await cli(...VID, '--count', '2')).json.error, /一段/);
  assert.match((await cli('走路', '--model', ID, '--ratio', '16:9')).json.error, /--kind video/);
  assert.match((await cli('走路', '--model', ID, '--ratio', '16:9', '--duration', '4')).json.error, /--kind video/);
  assert.equal(posts.length, 0);
});

test('那家拒绝：说未计费、不带 key，单子作废；交到一半断了：说不确定，不会自动再交', async () => {
  let id = await quote(); how.refuse = true;
  let r = await cli('--resume', id, '--approve');
  assert.match(r.json.error, /no credits.*不计费/);
  assert.ok(!(r.out + r.err).includes(KEY));
  assert.match((await cli('--resume', id, '--approve')).json.error, /重新报价/);
  how = { cut: true }; posts = []; id = await quote();
  r = await cli('--resume', id, '--approve');
  assert.match(r.json.error, /不确定是否已提交/);
  assert.ok(!r.json.unfinished);
  how = {};
  assert.match((await cli('--resume', id, '--approve')).json.error, /不确定是否已提交/);
  assert.equal(posts.length, 1, '没有第二次提交');
});

test('两个进程同时来：只交一次', async () => {
  const id = await quote();
  const rs = await Promise.all([1, 2, 3].map(() => cli('--resume', id, '--approve')));
  assert.equal(posts.length, 1);
  assert.equal(rs.filter(r => r.json.ok).length, 1, rs.map(r => r.out).join('\n'));
});

test('交了没取回：查不到、下到的不是视频都能再取，不再交单；做失败了说原因', async () => {
  let id = await quote(); how.gone = true;
  let r = await cli('--resume', id, '--approve');
  assert.deepEqual([r.json.unfinished, r.json.resume], [true, id]);
  how = { html: true }; r = await cli('--resume', id, '--approve');
  assert.match(r.json.error, /不是视频/); assert.equal(r.json.unfinished, true);
  how = {}; r = await cli('--resume', id, '--approve');
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(posts.length, 1);
  const dir = path.dirname(r.json.files[0]);
  assert.ok(!fs.readdirSync(dir).some(f => f.endsWith('.part')), '没留半截文件');
  id = await quote(); how = { failed: true };
  r = await cli('--resume', id, '--approve');
  assert.match(r.json.error, /blocked by policy/); assert.ok(!r.json.unfinished);
});

test('后台：临时断网自己再取；一直取不到给「重新取回」用的单号，取回不再交单', async () => {
  const q = await draw({ kind: 'video', prompt: '走路', model: ID, ratio: '16:9', quote: true });
  how.gone = true;
  const bad = await draw({ resume: q.result.resume, approve: true });
  assert.deepEqual([bad.state, bad.resumable], ['failed', q.result.resume]);
  how = {};
  const d = await draw({ resume: q.result.resume, approve: true });
  assert.equal(d.state, 'done', JSON.stringify(d));
  assert.equal(posts.length, 1);
});

test('创作页：视频选模型、时长，首帧；报价后确认才交；做好能播放；没取回的给「重新取回」', { skip }, async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage(), errors = [];
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    await paneOpen(p);
    await p.goto(srv.base);
    await p.click('[data-createkind=video]');
    await p.waitForFunction(id => [...document.querySelectorAll('[data-createuse] option')].some(o => o.value.includes(id)), ID);
    await p.locator('[data-dbduration]').selectOption('8');
    await p.fill('[data-createtext]', '镜头推近');
    await p.evaluate(rel => { createUi.refs.push(rel); createPaintGo(); }, REL);
    await p.locator('.create-ref', { hasText: '首帧' }).waitFor();
    const go = p.locator('[data-creatego]'), item = p.locator('[data-citem]').first();
    await go.click();
    await tray(p);
    await item.locator('[data-ci=approve]').waitFor();
    assert.match(await item.textContent(), /视频 8 秒/);
    assert.match(await item.locator('[data-ci=approve]').textContent(), /生成视频（约 \$0\.8/);
    assert.equal(posts.length, 0);
    how.gone = true;
    await item.locator('[data-ci=approve]').click();
    await item.locator('[data-ci=fetch]').waitFor();
    how = {};
    await item.locator('[data-ci=fetch]').click();
    await item.locator('.create-done video').waitFor();
    assert.deepEqual([posts.length, posts[0].duration, posts[0].frame_images.length], [1, 8, 1]);
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
