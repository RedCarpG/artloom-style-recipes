// 「创作」页的「对比模型…」（app/public/create-compare.js）：几个模型各自报价、合计，确认后才出；本地的一个一个做。
// 出图用假脚本（RECIPE_DRAW），不连即梦和 ComfyUI
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, FIXTURE, paneOpen, tray } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const skip = chromium ? false : '没装 playwright，跳过页面测试';
const PNG = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
const at = n => path.join(tmp, n);
const mode = max => ({ name: 'i2i', references: { max }, flags: [{ flag: '--ratio', values: ['1:1', '16:9'] }, { flag: '--resolution', values: ['2K'], defaultValue: '2K' }, { flag: '--count', min: 1, max: 8 }] });
fs.writeFileSync(at('models.json'), JSON.stringify({ ok: true, data: { items: [
  { type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5', modes: [mode(10)] }, { type: 'image', model: 'seedream_4', displayName: 'Seedream 4', modes: [mode(1)] }] } }));
fs.writeFileSync(at('settings.json'), JSON.stringify({ models: ['jimeng', 'qwen-image-2.1-turbo', 'noobai-xl-1.1'], comfyHome: at('没有 ComfyUI') }));
fs.writeFileSync(at('draw.mjs'), `
import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2), v = f => a[a.indexOf(f) + 1], log = x => fs.appendFileSync(${JSON.stringify(at('args.jsonl'))}, JSON.stringify(x) + '\\n');
log({ a });
if (a.includes('--quote')) { console.log(JSON.stringify({ ok: true, needsApproval: true, quote: { engine: 'jimeng', credits: v('--jimeng-model') === 'seedream_4' ? 3 : 8, balance: 100 }, resume: 'sub-' + v('--jimeng-model') })); process.exit(0); }
const local = !a.includes('--resume');
if (local) { log({ on: v('--model') }); await new Promise(r => setTimeout(r, 400)); log({ off: v('--model') }); }
const dir = path.join(process.env.RECIPE_DATA, 'drafts', 'ArtLoom', 'day'), f = path.join(dir, (local ? v('--model') : v('--resume')) + '.png'); fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(${JSON.stringify(PNG)}, f);
console.log(JSON.stringify({ ok: true, files: [f], kept: [f] }));
`);
fs.writeFileSync(at('cli.mjs'), 'console.log(JSON.stringify({ ok: true, data: { loggedIn: true } }))');
let srv;
before(async () => { srv = await startServer({ RECIPE_DRAW: at('draw.mjs'), RECIPE_QUICK: at('quick'), RECIPE_JIMENG_MODELS: at('models.json'), RECIPE_SETTINGS: at('settings.json'), RECIPE_JIMENG_CLI: at('cli.mjs') }); });
after(async () => { await srv?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
const calls = () => { try { return fs.readFileSync(at('args.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };

test('对比模型：先报合计，确认前什么都不做；确认后在线的按各自报价出、本地的一个一个做；能用其中一个继续', { skip }, async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage(), errors = [];
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    await paneOpen(p);
    await p.goto(srv.base);
    await p.waitForFunction(() => createUi.ready);
    // 选了缺东西的本地模型：提醒，不拦；换回能用的就没有了
    await p.selectOption('[data-createuse]', 'qwen-image-2.1-turbo');
    await p.locator('[data-createwarn]:has-text("可能无法生成")').waitFor();
    await p.selectOption('[data-createuse]', 'jimeng:seedream_5.5');
    assert.equal(await p.locator('[data-createwarn]').isHidden(), true);
    await p.click('[data-compare]');
    assert.equal(await p.locator('.cmp-dlg').count(), 0, '没写描述不打开');
    await p.fill('[data-createtext]', '海边的灯塔');
    // 两张参考图：只收一张的模型选不了，写明原因
    await p.evaluate(() => { createUi.refs = ['characters/Cirra/refs/cirra_shared_portrait-front.png', 'characters/Cirra/refs/01-daily/cirra_daily_halfbody.png']; });
    await p.click('[data-compare]');
    const pick = id => p.locator(`.cmp-pick:has(input[value="${id}"])`);
    assert.match(await pick('jimeng:seedream_4').innerText(), /最多 1 张参考图/);
    assert.equal(await pick('jimeng:seedream_4').locator('input').isDisabled(), true);
    await p.click('.cmp-dlg [data-close]');
    await p.evaluate(() => { createUi.refs = []; });
    await p.click('[data-compare]');
    assert.equal(await p.locator('[data-cmpgo]').isDisabled(), true, '至少两个');
    const ids = await p.locator('.cmp-pick input').evaluateAll(l => l.map(x => x.value)), locals = ids.filter(x => !x.startsWith('jimeng:'));
    assert.equal(locals.length, 2);
    for (const id of ids) await pick(id).locator('input').check();
    await p.click('[data-cmpgo]');
    await p.locator('[data-cmpall]:text("合计 11 积分")').waitFor();
    assert.equal(calls().filter(x => x.a && !x.a.includes('--quote')).length, 0, '确认前本地的也不做');
    // 去掉一个，合计跟着变；刷新后还在
    await p.locator('.cmp-cell:has-text("Seedream 4") [data-cmp=drop]').click();
    await p.locator('[data-cmpall]:text("合计 8 积分")').waitFor();
    await p.reload();
    await tray(p);
    await p.locator('[data-cmpall]:text("合计 8 积分")').click();
    await p.waitForFunction(() => document.querySelectorAll('.cmp-cell img').length === 3);
    const run = calls(), resumed = run.filter(x => x.a?.includes('--resume'));
    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].a[resumed[0].a.indexOf('--max-credits') + 1], '8');
    assert.deepEqual(run.filter(x => x.on || x.off).map(x => x.on ? 'on' : 'off'), ['on', 'off', 'on', 'off'], '本地的不同时跑');
    // 别的填着的不动；用其中一个继续
    assert.equal(await p.evaluate(() => createUi.items.length), 3);
    await p.locator(`.cmp-cell:has(img[src*="${encodeURIComponent(locals[1])}"]) [data-cmp=edit]`).click();
    await p.waitForFunction(id => createUi.use === id, locals[1]);
    await tray(p);
    await p.click('[data-cmpclose]');
    await p.waitForFunction(() => !createUi.items.length);
    // 3D 只给一张图、不同时长的视频：检查不出错，设置跟着模型走
    const other = await p.evaluate(() => {
      const u = createUi, m3 = id => ({ id, name: id, engine: 'api', caps: { kind: 'online', maxRefs: 4, views: 'named', text: true, textures: [{ id: 'standard' }], defaultTexture: 'standard' } });
      const v = (id, durations, frames) => ({ id, name: id, engine: 'api', caps: { kind: 'online', maxRefs: 2, frames, durations, ratios: ['16:9'], resolutions: ['720p'] } });
      const pic = 'characters/Cirra/refs/cirra_shared_portrait-front.png';
      Object.assign(u, { kind: '3d', recipe: '', refs: [pic], use: 'a:1', mbar: drawBarState([m3('a:1'), m3('a:2')]) });
      const solid = compareCheck(u.mbar.models[1], null).why || '';
      Object.assign(u, { kind: 'video', use: 'v:1', refs: [pic, pic + '2'], imgUse: 'frames', vbar: drawBarState([v('v:1', [4, 8], 2), v('v:2', [5, 10], 1)], { ratio: '16:9' }) });
      return { solid, frames: compareCheck(u.vbar.models[1], null).why, note: (u.refs = [pic], compareCheck(u.vbar.models[1], null).note), dur: compareWith('v:2', null, () => createItem().req.duration), kept: [u.use, u.vbar.model] };
    });
    assert.deepEqual(other, { solid: '', frames: '最多 1 张首尾帧', note: '时长改为 5 秒', dur: 5, kept: ['v:1', 'v:1'] });
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
