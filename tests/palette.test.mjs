// 角色的色板（character.json 的 palette，app/palette.mjs）：读写接口、写坏的整份拒绝；角色页的「色板」「拼设定表」打开不报错
// 页面那条要用无头浏览器（playwright）；没装就跳过
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, waitFor, FIXTURE } from './helpers.mjs';
import { normHex, normPalette } from '../app/palette.mjs';

let srv, chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });
const card = () => JSON.parse(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'));

test('色号整理：#abc、ABCDEF 都认，别的不认', () => {
  assert.equal(normHex('#ABC'), '#aabbcc');
  assert.equal(normHex('C8CCD6'), '#c8ccd6');
  assert.equal(normHex(' #c8ccd6 '), '#c8ccd6');
  for (const bad of ['', 'red', '#12345', '#ggg000', null, 12]) assert.equal(normHex(bad), null, String(bad));
  assert.deepEqual(normPalette([{ name: ' 瞳色 ', hex: '3A6FD8', note: '', from: 'refs/a.png' }], []), [{ name: '瞳色', hex: '#3a6fd8', from: 'refs/a.png' }], '空的 note 不留');
});

test('接口：读、整份写；共用的不带 look，造型的带 look', async () => {
  assert.deepEqual((await srv.api('GET', '/api/characters/Cirra/palette')).json, { palette: [] });
  const palette = [
    { name: '发色（主）', hex: '#C8CCD6', from: 'refs/cirra_shared_portrait-front.png' },
    { name: '挑染', hex: '#2f5fd0' },
    { name: '上衣', hex: '#1d1f24', look: 'daily', note: '黑色立领短上衣' },
  ];
  const r = await srv.api('PUT', '/api/characters/Cirra/palette', { palette });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.palette[0].hex, '#c8ccd6', '色号存成小写');
  assert.deepEqual(card().palette.map(e => [e.name, e.look || '']), [['发色（主）', ''], ['挑染', ''], ['上衣', 'daily']]);
  assert.equal((await srv.api('GET', '/api/characters/Cirra/palette')).json.palette.length, 3);
  const lib = (await srv.api('GET', '/api/library')).json;
  assert.equal(lib.characters.find(c => c.id === 'Cirra').palette.length, 3, '页面从 library 读得到');
  assert.ok(lib.views.some(v => v[0] === 'live2d-front') && lib.views.some(v => v[0] === 'character-sheet'), '图类词表有 Live2D 立绘和拼好的设定表');
});

test('接口：写坏的整份不存，报第几条哪里不对', async () => {
  const before = fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8');
  const cases = [
    [{ palette: 'red' }, /列表/],
    [{}, /列表/],
    [{ palette: [{ name: '发色', hex: '#c8ccd6' }, { name: '瞳色', hex: 'blue' }] }, /第 2 个颜色（瞳色）的色号不对/],
    [{ palette: [{ name: '', hex: '#c8ccd6' }] }, /第 1 个颜色没有名字/],
    [{ palette: [{ name: '外套', hex: '#000000', look: 'no-such' }] }, /造型不存在/],
    [{ palette: [null] }, /写法不对/],
    [{ palette: Array.from({ length: 61 }, (_, i) => ({ name: 'c' + i, hex: '#000000' })) }, /最多 60/],
  ];
  for (const [b, re] of cases) {
    const r = await srv.api('PUT', '/api/characters/Cirra/palette', b);
    assert.equal(r.status, 400, JSON.stringify(b).slice(0, 80));
    assert.match(r.json.error, re);
  }
  assert.equal(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'), before, '一条不对就整份不存');
  assert.equal((await srv.api('PUT', '/api/characters/no-such/palette', { palette: [] })).status, 404);
  assert.equal((await fetch(srv.base + '/api/characters/Cirra/palette', { method: 'PUT', body: '{"palette":[]}' })).status, 403, '没有本应用的 Origin 不让写');
});

test('删造型：那个造型的颜色变成共用的；参考图挪了，色板的 from 跟着改', async () => {
  const look = (await srv.api('POST', '/api/characters/Cirra/looks', { name: '冬装' })).json;
  const r = await srv.api('PUT', '/api/characters/Cirra/palette', { palette: [{ name: '大衣', hex: '#ffffff', look: look.id, from: 'refs/cirra_shared_portrait-front.png' }] });
  assert.equal(r.status, 200, r.text);
  // 把取色那张图挪进冬装：from 跟着改
  const mv = await srv.api('PATCH', '/api/characters/Cirra/refs', { file: 'refs/cirra_shared_portrait-front.png', note: '脸部特写，看五官', look: look.id });
  assert.equal(mv.status, 200, mv.text);
  const moved = card().refs.find(x => x.look === look.id).file;
  assert.equal(card().palette[0].from, moved);
  assert.equal((await srv.api('DELETE', `/api/characters/Cirra/looks/${encodeURIComponent(look.id)}`)).status, 200);
  const e = card().palette[0];
  assert.equal(e.look, undefined, '变成共用的');
  assert.equal(e.name, '大衣');
});

test('角色页：色板、Live2D 立绘格子、拼设定表打开都不报错，拼出来的 canvas 有色板', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  // 日常装放一张全身三视图、一张 Live2D 立绘（1×1 的测试图，内容改一点免得去重），再放两个颜色
  const dir = path.join(srv.data, 'characters', 'Cirra');
  const png = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
  const c = card();
  const daily = c.looks.find(l => l.id === 'daily');
  const sub = daily.folder || '01-daily';
  for (const [name, view] of [['turn.png', 'body-turnaround'], ['l2d.png', 'live2d-front']]) {
    fs.writeFileSync(path.join(dir, 'refs', sub, name), Buffer.concat([png, Buffer.from(name)]));
    c.refs.push({ file: `refs/${sub}/${name}`, note: '', look: 'daily', view });
  }
  c.palette = [{ name: '发色（主）', hex: '#c8ccd6' }, { name: '上衣', hex: '#1d1f24', look: 'daily' }, { name: '坏的', hex: 'oops' }];
  fs.writeFileSync(path.join(dir, 'character.json'), JSON.stringify(c, null, 2));

  const b = await chromium.launch();
  try {
    for (const scheme of ['light', 'dark']) {
      const pg = await b.newPage({ colorScheme: scheme, viewport: scheme === 'dark' ? { width: 420, height: 900 } : { width: 1400, height: 900 } });
      const errors = [];
      pg.on('pageerror', e => errors.push(e.message));
      pg.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await pg.goto(srv.base + '/#/character/Cirra');
      await pg.waitForSelector('#sec-palette');
      const out = await pg.evaluate(() => ({
        rows: [...document.querySelectorAll('#sec-palette .pal-row')].map(r => r.querySelector('.pal-hex').textContent),
        live2d: [...document.querySelectorAll('.sheet-title b')].some(x => x.textContent === 'Live2D 立绘'),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      assert.deepEqual(out.rows, ['#c8ccd6', '#1d1f24'], '色号不对的那条不画');
      assert.ok(out.live2d, '设定图里有 Live2D 立绘一格');
      assert.ok(out.overflow <= 0, `${scheme}：窄窗口没有横向滚动条（多 ${out.overflow}px）`);
      await pg.click('[data-composesheet]');
      await pg.waitForSelector('.compose-preview canvas');
      const cv = await pg.evaluate(() => { const c = document.querySelector('.compose-preview canvas'); return { w: c.width, h: c.height, picks: document.querySelectorAll('.compose-thumb.on').length, pal: !!document.querySelector('[data-withpal]:checked'), dl: !document.querySelector('[data-dl]').disabled }; });
      assert.equal(cv.w, 2400);
      assert.ok(cv.h > 400, JSON.stringify(cv));
      assert.equal(cv.picks, 2, '三视图、立绘默认挑上');
      assert.ok(cv.pal && cv.dl, JSON.stringify(cv));
      // 「让 AI 取色板」：点了直接发给 AI（这里没有登录的 AI，拦下来只看发了什么）
      await pg.route('**/api/ai/status', r => r.fulfill({ json: { claude: { ready: true }, codex: { ready: true } } }));
      let ask = '';
      await pg.route('**/api/chat', r => { if (r.request().method() !== 'POST') return r.continue(); ask = r.request().postDataJSON().text; r.fulfill({ body: '{"type":"done","turn":"t1","changed":[]}\n' }); });
      await pg.keyboard.press('Escape');
      await pg.click('[data-palai]');
      await waitFor(() => ask, { what: '发给 AI' });
      assert.match(ask, /给角色 Cirra 取色板/);
      assert.match(ask, /characters\/Cirra\/refs\/cirra_shared_portrait-front\.png（定稿头像/);
      assert.match(ask, /characters\/Cirra\/refs\/01-daily\/l2d\.png/, '没有正面全身就用 Live2D 立绘');
      assert.match(ask, /"look": "daily"/);
      assert.deepEqual(errors, [], scheme);
      await pg.close();
    }
  } finally { await b.close(); }
});
