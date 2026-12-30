// 「创作」页（app/public/create.js）：直接生成、先报价再出、建网站任务，选配方只换画面；导航四项。
// 出图用假脚本（RECIPE_DRAW），不连即梦和 ComfyUI
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, FIXTURE, RECIPE } from './helpers.mjs';
import { cleanOrigin, hrefOf } from '../app/running-jobs.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const PNG = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'create-test-'));
const at = n => path.join(tmp, n);
const mode = { name: 'i2i', references: { max: 10 }, flags: [{ flag: '--ratio', values: ['1:1', '16:9'] }, { flag: '--resolution', values: ['1.5K', '2K'], defaultValue: '2K' }, { flag: '--count', min: 1, max: 8 }] };
fs.writeFileSync(at('models.json'), JSON.stringify({ ok: true, data: { items: [{ type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [mode] }] } }));
fs.writeFileSync(at('settings.json'), JSON.stringify({ models: ['jimeng'] }));
fs.writeFileSync(at('draw.mjs'), `
import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(at('args.jsonl'))}, JSON.stringify(a) + '\\n');
if (a.includes('--quote')) { console.log(JSON.stringify({ ok: true, needsApproval: true, quote: { engine: 'jimeng', credits: 8, balance: 100 }, resume: 'sub-9' })); process.exit(0); }
const dir = path.join(process.env.RECIPE_DATA, 'drafts', 'ArtLoom', 'day'), f = path.join(dir, 'x.png'); fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(${JSON.stringify(PNG)}, f);
console.log(JSON.stringify({ ok: true, files: [f], kept: [f] }));
`);
fs.writeFileSync(at('cli.mjs'), 'console.log(JSON.stringify({ ok: true, data: { loggedIn: true } }))');
let srv;
before(async () => { srv = await startServer({ RECIPE_DRAW: at('draw.mjs'), RECIPE_QUICK: at('quick'), RECIPE_JIMENG_MODELS: at('models.json'), RECIPE_SETTINGS: at('settings.json'), RECIPE_JIMENG_CLI: at('cli.mjs') }); });
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
const calls = () => { try { return fs.readFileSync(at('args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
const val = (a, f) => a[a.indexOf(f) + 1];

test('接口：配方预览只换画面；不认识的配方报错；网站任务能带参考图，数据文件夹外的不收', async () => {
  const p = (await srv.api('POST', '/api/create/plan', { recipe: RECIPE, scene: '在海边看书' })).json;
  assert.equal(p.scenable, true);
  assert.match(p.prompt, /画面：在海边看书/);
  assert.match(p.prompt, /角色（严格保持/);
  assert.ok(p.refs.length);
  assert.equal((await srv.api('POST', '/api/create/plan', { recipe: 'nope' })).status, 400);
  const t = await srv.api('POST', '/api/drafts/tasks', { site: 'midjourney', prompt: 'x', refs: ['characters/Cirra/refs/cirra_shared_portrait-front.png'] });
  assert.equal(t.status, 200, t.text);
  const got = (await srv.api('GET', '/api/drafts')).json.tasks[0];
  assert.equal(got.refs[0].rel, 'characters/Cirra/refs/cirra_shared_portrait-front.png');
  for (const bad of ['../x.png', 'characters/Cirra/character.json']) assert.equal((await srv.api('POST', '/api/drafts/tasks', { site: 'midjourney', prompt: 'x', refs: [bad] })).status, 400);
  await srv.api('POST', '/api/drafts/tasks/' + t.json.id, { status: 'cancelled' });
  assert.equal(hrefOf(cleanOrigin({ kind: 'create', recipe: RECIPE, version: 'v2' })), '#/create', '选了配方，进度也回创作页看');
});

test('页面：描述 → 报价 → 确认后才出图；刷新后报价还在；按配方出；没填视频接口的 key 时视频只建网站任务；导航四项', { skip }, async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage(), errors = [];
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base);
    assert.deepEqual(await p.locator('header nav a').allTextContents(), ['创作', '作品', '配方', '角色与风格']);
    const go = p.locator('[data-creatego]');
    await go.filter({ hasText: '获取报价' }).waitFor();
    assert.equal(await go.isDisabled(), true, '没写描述不能报价');
    await p.fill('[data-createtext]', '海边 <b>日落</b>');
    await p.selectOption('[data-createwho]', 'Cirra');
    await p.locator('.create-ref img').waitFor();
    await go.click();
    const item = p.locator('[data-citem]').first();
    await item.locator('[data-ci=approve]').waitFor();
    assert.match(await item.textContent(), /海边 <b>日落<\/b>/);
    let c = calls();
    assert.equal(c.length, 1);
    assert.ok(c[0].includes('--quote'));
    assert.match(c[0][0], /^海边[^]*角色：外貌以图1为准/);
    assert.equal(val(c[0], '--character'), 'Cirra');
    await p.reload();
    await item.locator('[data-ci=approve]').click();
    await item.locator('.create-done img').waitFor();
    c = calls();
    assert.equal(c.length, 2);
    assert.equal(val(c[1], '--max-credits'), '8');
    // 按配方出：交给出图命令的是配方和画面，不是拼好的提示词
    await p.selectOption('[data-createrecipe]', RECIPE);
    await p.waitForFunction(() => createUi.plan);
    await p.fill('[data-createtext]', '在窗边看书');
    await go.click();
    await item.locator('[data-ci=approve]').waitFor();
    c = calls().at(-1);
    assert.equal(val(c, '--recipe'), RECIPE);
    assert.equal(val(c, '--scene'), '在窗边看书');
    await item.locator('[data-ci=drop]').click(); // 不出：不花钱
    // 视频：没填 key，没有能直接生成的模型，只建任务
    await p.click('[data-createkind=video]');
    assert.equal(await p.locator('[data-createuse] option:not([value^="site:"])').count(), 0);
    await p.selectOption('[data-createuse]', 'site:midjourney');
    await go.filter({ hasText: '创建任务' }).click();
    await p.locator('.task-row[data-task]', { hasText: 'Midjourney' }).waitFor();
    assert.equal((await srv.api('GET', '/api/drafts')).json.tasks.find(t => t.status === 'open').kind, 'video');
    assert.equal(calls().filter(a => a.includes('--resume')).length, 1, '只有确认过的那一次真的出图');
    // 角色 / 风格、作品 / 收藏切换
    await p.click('header [data-nav=cards]'); await p.click('.page-tabs a:text-is("风格")');
    await p.waitForFunction(() => location.hash === '#/styles' && document.querySelector('[data-nav=cards]').classList.contains('on'));
    await p.click('header [data-nav=drafts]'); await p.click('.page-tabs a:text-is("收藏")');
    await p.waitForFunction(() => location.hash === '#/favorites' && document.querySelector('[data-nav=drafts]').classList.contains('on'));
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
