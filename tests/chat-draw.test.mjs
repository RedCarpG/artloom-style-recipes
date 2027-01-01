// 「问 AI」出图提议：AI 只写 .chat/draw-plan.json，后台校验、补估时，页面画成卡片；用户点了才出。停下：ComfyUI /interrupt
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { startServer, FIXTURE, ROOT, RECIPE, waitFor, fakeListener } from './helpers.mjs';
import { checkPlan, readDrawPlan, writeDrawOptions, clearDrawPlan, PLAN_FILE, OPTIONS_FILE, PLAN_STATES } from '../app/chat-draw.mjs';
import { createChat } from '../app/chat.mjs';
import { cleanOrigin, hrefOf } from '../app/running-jobs.mjs';

const NOOB = 'noobai-xl-1.1', PX = 'noobai-xl-1.1-pixel-lora', SEED = 'seedream-5.5';
const PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
const readProf = id => ({ id, ...JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'defaults', 'models', id + '.json'), 'utf8')) });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-draw-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ---- 假的 env（和 routes-ai.mjs 的 drawPlanEnv 同一个样子）：勾了 NoobAI（本机）和 Seedream 5.5（在线）；像素 LoRA 方案没勾 ----
const fixtureRecipe = () => JSON.parse(fs.readFileSync(path.join(FIXTURE, 'recipes', RECIPE, 'recipe.json'), 'utf8'));
function fakeEnv(over = {}) {
  const recipe = fixtureRecipe();
  // 最新一版加一份给 NoobAI 的英文标签提示词（主提示词是给即梦的）
  recipe.versions.at(-1).renders = [{ model: 'NoobAI-XL 1.1', prompt: '1girl, silver hair', settings: { '模型': 'NoobAI-XL 1.1' } }];
  return {
    models: [
      { id: NOOB, name: 'NoobAI-XL 1.1（本机 ComfyUI，不花积分）', engine: 'comfyui', profile: NOOB, caps: { kind: 'local', count: [1, 4], maxRefs: 0, loras: true, promptStyle: 'tags-en' } },
      { id: SEED, name: 'Seedream 5.5（即梦）', engine: 'jimeng', profile: SEED, caps: { kind: 'online', count: [1, 4], ratios: ['1:1', '3:4', '16:9'], resolutions: ['2K', '4K'], maxRefs: 10, promptStyle: 'zh-multiref' } },
    ],
    profiles: [readProf(NOOB), readProf(PX), readProf(SEED)],
    readRecipe: id => (id === RECIPE ? recipe : null),
    recipes: () => [recipe],
    loraIds: () => new Set(['pixel-art-xl-1.5']),
    loraName: id => id,
    fitOf: () => ({ fit: '可运行', secs: 20 }),
    comfyUp: false,
    refExists: rel => rel === 'characters/Cirra/refs/cirra_shared_portrait-front.png',
    ...over,
  };
}

test('校验提议：默认用最新一版和它的模型；张数超了按上限、比例分辨率收拢，都算自动纠正（fixed），不算出不了', () => {
  const env = fakeEnv();
  const p = checkPlan({ kind: 'recipe', recipe: RECIPE, count: 9, ratio: '3:4', resolution: '8k', why: '最新一版' }, env);
  assert.equal(p.blocked, '', JSON.stringify(p));
  assert.equal(p.version, fixtureRecipe().versions.at(-1).id, '没写版本 = 最新一版');
  assert.equal(p.model, SEED, '没写模型 = 这一版设置里的模型');
  assert.equal(p.paid, true);
  assert.equal(p.count, 4);
  assert.ok(p.fixed.some(x => /张数超了.*1～4 张，按 4 张/.test(x)), p.fixed.join('\n'));
  assert.deepEqual(p.problems, [], '自动纠正过的不算出不了的问题');
  assert.equal(p.ratio, '3:4');
  assert.equal(p.resolution, '2K');
  assert.ok(p.fixed.some(x => /没有 8k 这一档/.test(x)));
  assert.equal(p.why, '最新一版');
});

test('校验提议：模型没勾、没有这个模型、版本不存在、没给这个模型的提示词，都挡着不能出', () => {
  const env = fakeEnv();
  const one = raw => checkPlan({ kind: 'recipe', recipe: RECIPE, count: 2, ...raw }, env);
  assert.match(one({ model: PX }).blocked, /未启用（请在「模型」页启用）/);
  assert.match(one({ model: '没有的模型' }).blocked, /没有这个出图模型：没有的模型/);
  assert.match(one({ version: 'v9' }).blocked, /配方里没有版本 v9/);
  assert.match(checkPlan({ recipe: 'nope' }, env).blocked, /没有这个配方：nope/);
  // 旧的一版只有即梦的提示词：用本机 NoobAI 出不了
  const first = fixtureRecipe().versions[0].id;
  assert.match(one({ version: first, model: NOOB }).blocked, /这一版没有给 NoobAI-XL 1.1 的提示词/);
  // 最新一版有 NoobAI 那份：能出，带估时、ComfyUI 没开要先启动
  const ok = one({ model: NOOB, loras: { 'pixel-art-xl-1.5': 0.5, 'no-such-lora': 1 } });
  assert.equal(ok.blocked, '', ok.problems.join('\n'));
  assert.equal(ok.local, true);
  assert.equal(ok.render, 'NoobAI-XL 1.1');
  assert.deepEqual([ok.fit, ok.secs, ok.startComfy], ['可运行', 40, true]);
  assert.deepEqual(ok.loras, { 'pixel-art-xl-1.5': 0.5 }, '不认识的 LoRA 去掉');
  assert.ok(ok.fixed.some(x => /no-such-lora/.test(x)));
  assert.deepEqual(ok.problems, []);
  // 出不了的：problems 里有原因，第一条就是 blocked
  const bad = one({ version: 'v9' });
  assert.deepEqual(bad.problems, [bad.blocked]);
});

test('校验提议：写了积分上限、报价也不算数（记进 fixed，计划里没有）', () => {
  const p = checkPlan({ kind: 'recipe', recipe: RECIPE, count: 1, maxCredits: 9999, resume: 'abc', quote: { credits: 1 } }, fakeEnv());
  assert.equal(p.blocked, '');
  assert.ok(p.fixed.some(x => /积分上限、报价不算数/.test(x)));
  for (const k of ['maxCredits', 'resume', 'quote', 'credits']) assert.ok(!(k in p), `计划里没有 ${k}`);
});

test('随手出图（draft）：要写提示词；参考图要在数据文件夹里', () => {
  const env = fakeEnv();
  assert.match(checkPlan({ kind: 'draft', model: SEED }, env).blocked, /要写提示词/);
  assert.match(checkPlan({ kind: 'draft', model: SEED, prompt: '一只猫', refs: ['nope.png'] }, env).blocked, /找不到参考图：nope.png/);
  const p = checkPlan({ kind: 'draft', model: SEED, prompt: '一只猫', refs: ['characters/Cirra/refs/cirra_shared_portrait-front.png'], count: 2 }, env);
  assert.equal(p.blocked, '');
  assert.equal(p.kind, 'draft');
  assert.equal(p.count, 2);
});

test('读提议文件：读完就删；最多 3 份；写坏了也删、说一句；上一句留下的开头先删', () => {
  const data = fs.mkdtempSync(path.join(tmp, 'plan-')), file = path.join(data, PLAN_FILE), env = fakeEnv();
  assert.equal(readDrawPlan(data, env), null, '没写就没有');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ plans: [1, 2, 3, 4].map(n => ({ kind: 'recipe', recipe: RECIPE, count: n })) }));
  const r = readDrawPlan(data, env);
  assert.equal(r.plans.length, 3);
  assert.ok(r.plans.every(x => x.state === 'proposed'));
  assert.match(r.note, /多的 1 份已忽略/);
  assert.ok(!fs.existsSync(file), '读完删了');
  fs.writeFileSync(file, '{坏的');
  const bad = readDrawPlan(data, env);
  assert.deepEqual(bad.plans, []);
  assert.match(bad.note, /格式有误/);
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, '{}');
  clearDrawPlan(data);
  assert.ok(!fs.existsSync(file));
});

test('出图参考 draw-options.json：勾了的模型、能力、相关配方每版的默认出法；内容没变不重写', () => {
  const data = fs.mkdtempSync(path.join(tmp, 'opts-')), env = fakeEnv();
  assert.equal(writeDrawOptions(data, `recipe:${RECIPE}`, env), true);
  const o = JSON.parse(fs.readFileSync(path.join(data, OPTIONS_FILE), 'utf8'));
  assert.deepEqual(o.models.map(m => [m.id, m.kind]), [[NOOB, 'local'], [SEED, 'online']]);
  assert.equal(o.models[0].fit, '可运行');
  assert.deepEqual(o.models[0].loraChoices, [{ id: 'pixel-art-xl-1.5', name: 'pixel-art-xl-1.5' }]);
  assert.equal(o.models[1].paid, true);
  assert.equal(o.recipes.length, 1);
  assert.equal(o.recipes[0].versions.at(-1).default.model, SEED);
  assert.match(o.comfy, /未运行/);
  assert.equal(writeDrawOptions(data, `recipe:${RECIPE}`, env), false, '一样就不写');
  // 角色页：用到这个角色的配方
  const char = fixtureRecipe().character;
  writeDrawOptions(data, `character:${char}`, env);
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, OPTIONS_FILE), 'utf8')).recipes.length, 1);
});

test('卡片状态（setPlan）：只认定好的状态，记任务、出好的图；找不到 404', () => {
  const data = fs.mkdtempSync(path.join(tmp, 'state-'));
  fs.mkdirSync(path.join(data, '.chat'), { recursive: true });
  const ctx = `recipe:${RECIPE}`;
  fs.writeFileSync(path.join(data, '.chat', 'history.json'), JSON.stringify({ threads: { [ctx]: { messages: [
    { role: 'user', text: '出 4 张' }, { role: 'assistant', turn: 't1', text: '好', plans: [{ kind: 'recipe', recipe: RECIPE, state: 'proposed' }] }] } } }));
  const chat = createChat({ DATA: data, readCards: () => [], resolveImage: () => null });
  const p = chat.setPlan({ ctx, turn: 't1', index: 0, state: 'running', job: { type: 'comfy', id: 'c1' } }, PLAN_STATES);
  assert.deepEqual([p.state, p.job], ['running', { type: 'comfy', id: 'c1' }]);
  chat.setPlan({ ctx, turn: 't1', index: 0, state: 'done', runs: ['r9'] }, PLAN_STATES);
  const saved = JSON.parse(fs.readFileSync(path.join(data, '.chat', 'history.json'), 'utf8')).threads[ctx].messages[1].plans[0];
  assert.deepEqual([saved.state, saved.runs], ['done', ['r9']]);
  assert.throws(() => chat.setPlan({ ctx, turn: 't1', index: 0, state: 'paid' }, PLAN_STATES), /卡片状态不对/);
  assert.throws(() => chat.setPlan({ ctx, turn: 't2', index: 0, state: 'done' }, PLAN_STATES), e => e.code === 404);
});

test('「出图中」小卡：对话里发起的认得出，点了回到对话所在的页面', () => {
  const o = cleanOrigin({ kind: 'chat', ctx: `recipe:${RECIPE}`, recipe: RECIPE, version: 'v2' });
  assert.equal(o.kind, 'chat');
  assert.equal(o.ctx, `recipe:${RECIPE}`);
  assert.equal(hrefOf(o), `#/recipe/${encodeURIComponent(RECIPE)}`);
  assert.equal(cleanOrigin({ kind: 'chat', ctx: 'javascript:alert(1)' }).ctx, 'home', '乱写的 ctx 当首页');
  assert.equal(hrefOf({ kind: 'chat', ctx: 'home' }), '#/');
});

// ---- 假的 ComfyUI：第 1 张马上出好；第 2 张一直在算，收到 /interrupt 才以「被打断」结束 ----
async function fakeComfy() {
  const st = { prompts: 0, interrupts: 0, stopped: new Set() };
  const srv = http.createServer(async (req, res) => {
    const send = (o, code = 200) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    let body = ''; for await (const c of req) body += c;
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    if (req.url.startsWith('/upload/image')) return send({ name: 'up.png' });
    if (req.method === 'POST' && req.url === '/prompt') { st.prompts++; return send({ prompt_id: 'p' + st.prompts }); }
    if (req.method === 'POST' && req.url === '/interrupt') { st.interrupts++; st.stopped.add('p' + st.prompts); return send({}); }
    if (req.url.startsWith('/history/')) {
      const id = req.url.slice(9);
      if (id === 'p1') return send({ [id]: { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: id + '.png', subfolder: '', type: 'output' }] } } } });
      if (st.stopped.has(id)) return send({ [id]: { status: { status_str: 'error', messages: [['execution_interrupted', {}]] }, outputs: {} } });
      return send({});
    }
    if (req.url.startsWith('/view')) { res.setHeader('content-type', 'image/png'); return res.end(PNG); }
    if (req.url === '/queue') return send({ queue_running: [], queue_pending: [] });
    if (req.url === '/free') return send({});
    send({ error: 'not found' }, 404);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { st, url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}

test('停下本机出图：给 ComfyUI 发 /interrupt，出好的那张照样记进出图记录，任务说「停下了」', async () => {
  const c = await fakeComfy();
  const settings = path.join(tmp, 'cancel-settings.json');
  fs.writeFileSync(settings, JSON.stringify({ comfyHome: tmp, models: [NOOB], comfyIdleFreeMinutes: 0 }));
  const ear = await fakeListener(tmp);
  const s = await startServer({ RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0', ...ear.env });
  try {
    fs.mkdirSync(path.join(s.data, 'models'), { recursive: true });
    const prof = readProf(NOOB);
    fs.writeFileSync(path.join(s.data, 'models', NOOB + '.json'), JSON.stringify({ ...prof, comfy: { ...prof.comfy, url: c.url } }));
    const p = path.join(s.data, 'recipes', RECIPE, 'recipe.json');
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    const v = r.versions.at(-1);
    v.uploads = [];
    v.renders = [{ model: 'NoobAI-XL 1.1', prompt: '1girl', settings: { '模型': 'NoobAI-XL 1.1' } }];
    fs.writeFileSync(p, JSON.stringify(r));
    const before = r.runs.length;
    const origin = { kind: 'chat', ctx: `recipe:${RECIPE}`, recipe: RECIPE, version: v.id };
    const j = await s.api('POST', `/api/recipes/${RECIPE}/comfy`, { version: v.id, model: NOOB, count: 2, origin });
    assert.equal(j.status, 200, j.text);
    const job = async () => (await s.api('GET', '/api/comfy/jobs')).json.find(y => y.id === j.json.id);
    await waitFor(job, { until: x => x?.runs?.length === 1 && c.st.prompts === 2, what: '第 1 张出好、第 2 张交上去', detail: s.log });
    // 「出图中」小卡认得出是对话里发起的
    const running = (await s.api('GET', '/api/jobs')).json;
    const mine = running.jobs.find(x => x.id === `comfy:${j.json.id}`);
    assert.ok(mine?.chat, JSON.stringify(running));
    const stop = await s.api('POST', `/api/comfy/jobs/${j.json.id}/cancel`);
    assert.equal(stop.status, 200, stop.text);
    assert.deepEqual(stop.json, { stopped: true, interrupted: true });
    assert.equal(c.st.interrupts, 1, 'ComfyUI 收到 /interrupt');
    const x = await waitFor(job, { until: y => y.state !== 'running', what: '停下', detail: s.log });
    assert.equal(x.state, 'error');
    assert.match(x.error, /已停止（已完成的 1 张已保存）/);
    const runs = JSON.parse(fs.readFileSync(p, 'utf8')).runs;
    assert.equal(runs.length, before + 1, '出好的那张记下了，停下的那张没记');
    assert.equal(runs.at(-1).id, x.runs[0]);
    assert.equal((await s.api('POST', `/api/comfy/jobs/${j.json.id}/cancel`)).json.stopped, false, '已经停了再点：不用停');
    assert.equal((await s.api('POST', '/api/comfy/jobs/nope/cancel')).status, 404);
    assert.equal((await s.api('POST', '/api/draw/jobs/nope/cancel')).status, 404);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(ear.got.length, 0, '用户自己停下的不通知别的软件');
  } finally { await s.stop(); c.close(); ear.close(); }
});

// ---- 整句话：假的 claude 写提议文件，done 带着校验过的提议 ----
test('一句话：AI 写的提议校验后跟着回复走，提议文件删掉；出图参考说话前就写好了；积分上限不算数',
  { skip: process.platform === 'win32' && '假的 claude 是 shebang 脚本' }, async () => {
  const fakeDir = fs.mkdtempSync(path.join(tmp, 'fake-claude-'));
  const fake = path.join(fakeDir, 'claude'), seen = path.join(fakeDir, 'seen.json');
  const plan = { plans: [
    { kind: 'recipe', recipe: RECIPE, model: NOOB, count: 99, maxCredits: 500, why: '本机不花钱' },
    { kind: 'recipe', recipe: RECIPE, model: PX, count: 1 },
    { kind: 'recipe', recipe: RECIPE, version: 'v404', count: 1 }] };
  fs.writeFileSync(fake, `#!${process.execPath}
const fs = require('fs');
if (process.argv.includes('auth')) { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
let opts = null; try { opts = JSON.parse(fs.readFileSync('.chat/draw-options.json', 'utf8')); } catch {}
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ opts, args: process.argv.slice(2) }));
fs.writeFileSync('.chat/draw-plan.json', ${JSON.stringify(JSON.stringify(plan))});
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '本机出 4 张' }));
`);
  fs.chmodSync(fake, 0o755);
  const settings = path.join(tmp, 'chat-settings.json');
  fs.writeFileSync(settings, JSON.stringify({ comfyHome: tmp, models: [NOOB] }));
  const s = await startServer({ CLAUDE_BIN: fake, RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0' });
  try {
    fs.mkdirSync(path.join(s.data, 'models'), { recursive: true });
    const prof = readProf(NOOB);
    fs.writeFileSync(path.join(s.data, 'models', NOOB + '.json'), JSON.stringify({ ...prof, comfy: { ...prof.comfy, url: 'http://127.0.0.1:9' } }));
    const p = path.join(s.data, 'recipes', RECIPE, 'recipe.json');
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    r.versions.at(-1).renders = [{ model: 'NoobAI-XL 1.1', prompt: '1girl', settings: { '模型': 'NoobAI-XL 1.1' } }];
    fs.writeFileSync(p, JSON.stringify(r));
    const text = await fetch(`${s.base}/api/chat`, { method: 'POST', headers: { Origin: s.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ctx: `recipe:${RECIPE}`, text: '出 4 张', provider: 'claude', fresh: true }) }).then(x => x.text());
    const lines = text.trim().split('\n').map(l => JSON.parse(l));
    const done = lines.find(l => l.type === 'done');
    assert.ok(done, text);
    const seenBy = JSON.parse(fs.readFileSync(seen, 'utf8'));
    assert.deepEqual(seenBy.opts?.models.map(m => m.id), [NOOB], '说话前写好了出图参考，只有勾了的模型');
    assert.ok(!fs.existsSync(path.join(s.data, PLAN_FILE)), '提议文件读完删了');
    const [a, b, c] = done.plans;
    assert.equal(a.state, 'proposed');
    assert.equal(a.blocked, '');
    assert.equal(a.count, 4, '张数按上限');
    assert.ok(a.fixed.some(x => /张数超了/.test(x)) && a.fixed.some(x => /积分上限/.test(x)), a.fixed.join('\n'));
    assert.deepEqual(a.problems, []);
    assert.ok(!('maxCredits' in a));
    assert.equal(a.startComfy, true, 'ComfyUI 没开：点出图会先启动');
    assert.match(b.blocked, /未启用/);
    assert.match(c.blocked, /配方里没有版本 v404/);
    // 存进对话记录：刷新页面卡片还在；状态由页面点了以后改
    const h = await s.api('GET', `/api/chat?ctx=${encodeURIComponent(`recipe:${RECIPE}`)}`);
    const msg = (h.json.messages || []).find(m => m.role === 'assistant' && m.turn === done.turn);
    assert.equal(msg?.plans?.length, 3, h.text);
    const set = await s.api('POST', '/api/chat/plan', { ctx: `recipe:${RECIPE}`, turn: done.turn, index: 0, state: 'dropped' });
    assert.equal(set.status, 200, set.text);
    assert.equal(set.json.state, 'dropped');
  } finally { await s.stop(); }
});

// ---- 页面上的卡片（app/public/chat-draw.js 用 node:vm 跑，别的页面脚本给假的） ----
function loadCards(plans, { ctx = `recipe:${RECIPE}` } = {}) {
  const calls = { api: [], chat: [] };
  const recipe = fixtureRecipe();
  const c = {
    esc: s => String(s ?? '').replace(/[&<>"']/g, x => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[x])),
    chatUi: { ctx, messages: [{ role: 'user', turn: 't1', text: '出几张' }, { role: 'assistant', turn: 't1', plans }] },
    LIB: { recipes: [recipe] }, recipeName: r => r.name, ui: { version: {} },
    drawModelsCache: null, // 出图模型还没读：没有出图条，不报价
    api: async (method, url, body) => { calls.api.push({ method, url, body }); return {}; },
    toast: () => {}, sendChat: (text, o) => calls.chat.push({ text, ...o }),
    panel: { querySelectorAll: () => [] },
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app', 'public', 'model-ref.js'), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, 'app', 'public', 'chat-draw.js'), 'utf8') + '\nthis.T = { cdInner, cdBindOne, cdKey };', c);
  // 只认 [data-xxx] 的假元素：innerHTML 里有这个属性就给一个按钮，点它 = 调 onclick
  const card = i => {
    const key = c.T.cdKey('t1', i), btns = {};
    const el = { dataset: { cd: key }, innerHTML: c.T.cdInner(key), querySelectorAll: () => [],
      querySelector: q => { const a = q.slice(1, -1); return new RegExp(`\\s${a}[\\s=>]`).test(el.innerHTML) ? (btns[a] ||= {}) : null; } };
    c.T.cdBindOne(el);
    return { el, html: el.innerHTML, click: a => el.querySelector(`[${a}]`).onclick() };
  };
  return { card, calls, plans };
}

test('卡片：第一行「N 张 · 模型名 + 估时」；配方名、版本只有出到别处才写；本机/花钱/能跑不显示，跑不动才显示；为什么在模型名的悬停里', () => {
  const env = fakeEnv();
  const seed = { ...checkPlan({ kind: 'recipe', recipe: RECIPE, count: 2, model: SEED, why: '要海报感' }, env), state: 'proposed' };
  const noob = { ...checkPlan({ kind: 'recipe', recipe: RECIPE, count: 2, model: NOOB }, env), state: 'proposed' };
  const slow = { ...noob, fit: '无法运行' };
  const { card } = loadCards([seed, noob, slow]);
  const a = card(0).html, b = card(1).html, c = card(2).html;
  assert.match(a, /<b class="cd-title">2 张 · <span class="cd-model" title="要海报感">Seedream 5\.5<\/span><\/b>/, a);
  assert.doesNotMatch(a, /厚涂动态海报|v2/, '这一页的配方、正在看的那一版：不写');
  assert.doesNotMatch(a + b, /本机|花钱|免费|可运行|cd-why|>\?</, '不显示本机 / 花钱 / 能跑、没有 ? 按钮');
  assert.match(b, /约 40 秒/, '本机的带估时');
  assert.match(c, /data-state="bad"[^>]*>无法运行</, '跑不动才有红色小标');
  // 在别的页面问的：写是哪个配方哪一版
  const other = loadCards([seed], { ctx: 'character:Cirra' }).card(0).html;
  assert.match(other, /cd-where">Cirra × 厚涂动态海报 · v2</, other);
  // 同一页、但出的不是正在看的那一版
  const old = loadCards([{ ...seed, version: 'v1-A' }]).card(0).html;
  assert.match(old, /cd-where">v1-A</, old);
});

test('卡片：自动纠正的不提示；出不了才多一行原因和「让 AI 改」；右上角 ✕ 就是「不要」', async () => {
  const env = fakeEnv();
  const fixed = { ...checkPlan({ kind: 'recipe', recipe: RECIPE, count: 9, model: SEED, maxCredits: 99 }, env), state: 'proposed' };
  const bad = { ...checkPlan({ kind: 'recipe', recipe: RECIPE, version: 'v404', model: SEED }, env), state: 'proposed' };
  assert.ok(fixed.fixed.length >= 2 && !fixed.blocked, '前提：这一份纠正过两处、能出');
  const { card, calls, plans } = loadCards([fixed, bad]);
  const a = card(0), b = card(1);
  assert.match(a.html, /4 张 · /, '按纠正后的张数写');
  assert.doesNotMatch(a.html, /张数超了|积分上限|cd-probs|data-cdfix|让 AI 改/, '自动纠正过的不提示');
  assert.match(b.html, /cd-probs[\s\S]*配方里没有版本 v404[\s\S]*data-cdfix[^>]*>让 AI 改</, b.html);
  // 第二行只剩左边「改设置」（有模型才有）、右边主按钮；「不要」不再是按钮文字
  assert.doesNotMatch(a.html + b.html, />不要</);
  for (const x of [a, b]) assert.match(x.html, /<button type="button" class="cd-x" data-cddrop aria-label="不要"[^>]*>✕<\/button>/);
  b.click('data-cdfix');
  assert.match(calls.chat[0].text, /配方里没有版本 v404/, '「让 AI 改」把原因发给 AI');
  a.click('data-cddrop');
  assert.equal(plans[0].state, 'dropped', '✕ = 不要');
  await new Promise(r => setImmediate(r));
  assert.deepEqual(calls.api.map(x => [x.url, x.body.index, x.body.state]), [['/api/chat/plan', 0, 'dropped']], '记进对话记录');
  assert.doesNotMatch(card(0).html, /data-cddrop/, '不要了以后右上角是「不要了」小标，没有 ✕');
});
