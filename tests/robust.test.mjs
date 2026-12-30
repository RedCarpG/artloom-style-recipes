// 坏输入不能把 ArtLoom 弄挂：坏的网址、AI 写坏的分数、解不开的链接
// 页面那几条要用无头浏览器（playwright）；这台电脑没装就跳过，不算失败
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, RECIPE } from './helpers.mjs';

let srv, chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const noBrowser = chromium ? false : '没装 playwright，跳过页面测试';

before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

test('网址里有坏的百分号编码：回 400，ArtLoom 照常运行', async () => {
  for (const url of ['/data/%E0%A4%A', '/%E0', '/api/recipes/%E0%A4%A/runs/r1']) {
    const r = await fetch(srv.base + url, { headers: { Origin: srv.base } });
    assert.equal(r.status, 400, url);
  }
  assert.equal((await srv.api('GET', '/api/library')).status, 200, '进程还活着');
});

// 打开一个页面，收集报错；fn 在页面里跑
async function inPage(hash, fn) {
  const b = await chromium.launch();
  try {
    const pg = await b.newPage();
    const errors = [];
    pg.on('pageerror', e => errors.push(e.message));
    await pg.goto(srv.base + '/' + hash);
    await pg.waitForTimeout(600);
    const out = fn ? await fn(pg) : null;
    return { errors, out };
  } finally { await b.close(); }
}

test('分数里写了 HTML 也不会被执行，页面照常显示', { skip: noBrowser }, async () => {
  const p = path.join(srv.data, 'recipes', RECIPE, 'recipe.json');
  const r = JSON.parse(fs.readFileSync(p, 'utf8'));
  r.runs[0].aiScore = '<img src=x onerror="window.__xss=1">';
  r.runs[1].aiScore = '7'; // 写成字符串的分数当数字用
  fs.writeFileSync(p, JSON.stringify(r));
  const { errors, out } = await inPage(`#/recipe/${RECIPE}`, async pg => {
    // 切到「全部版本」，三张出图都画出来
    await pg.evaluate(() => [...document.querySelectorAll('button')].find(b => /全部版本/.test(b.textContent))?.click());
    await pg.waitForTimeout(300);
    return pg.evaluate(() => ({ xss: window.__xss ?? null, badges: [...document.querySelectorAll('.aibadge')].map(b => b.textContent) }));
  });
  assert.deepEqual(errors, []);
  assert.equal(out.xss, null, '没执行');
  assert.ok(out.badges.includes('AI 7 分'), out.badges.join());
});

test('页面地址有坏的编码不报错；对话里解不开的链接当普通文字', { skip: noBrowser }, async () => {
  const { errors, out } = await inPage('#/recipe/%E0%A4%A', pg => pg.evaluate(() => ({
    text: document.querySelector('main').textContent,
    chat: fmtInline('第一张 [8 分](80%) 不错'),
  })));
  assert.deepEqual(errors, []);
  assert.match(out.text, /找不到这个页面/);
  assert.match(out.chat, /8 分/);
});

test('所有页面打开都没有 JS 报错', { skip: noBrowser }, async () => {
  for (const hash of ['#/', '#/recipes', '#/drafts', `#/recipe/${RECIPE}`, '#/characters', '#/character/Cirra', '#/styles', '#/style/painterly-splash', '#/favorites', '#/models']) {
    const { errors } = await inPage(hash);
    assert.deepEqual(errors, [], hash);
  }
});

test('发文件时文件被追加：只发 Content-Length 那么多，多的字节不留在 keep-alive 连接上（不然下一个请求报 HTTPParserError）', async () => {
  const net = await import('node:net');
  const os = await import('node:os');
  const quick = fs.mkdtempSync(path.join(os.tmpdir(), 'robust-quick-'));
  const s = await startServer({ RECIPE_QUICK: quick, RECIPE_JIMENG_MODELS: path.join(quick, 'none.json') });
  try {
    // 大一点的文件：客户端先不读，服务端就卡在半路，这时追加的字节一定会被读到（修之前会多发出去）
    const f = path.join(s.data, 'drafts', 'big.png');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, Buffer.alloc(32 * 1024 * 1024, 1));
    const sock = net.connect(s.port, '127.0.0.1');
    const chunks = [];
    await new Promise((resolve, reject) => {
      sock.on('error', reject);
      sock.once('data', c => {
        chunks.push(c);
        sock.pause();
        fs.appendFileSync(f, Buffer.from('extra bytes'));
        setTimeout(() => { sock.on('data', d => chunks.push(d)); sock.resume(); }, 300);
      });
      sock.on('end', resolve);
      sock.write(`GET /data/drafts/big.png HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nConnection: close\r\n\r\n`);
    });
    const all = Buffer.concat(chunks);
    const head = all.indexOf('\r\n\r\n');
    assert.ok(head > 0 && /^HTTP\/1\.1 200/.test(all), all.subarray(0, 300).toString());
    const len = Number(/content-length: *(\d+)/i.exec(all.subarray(0, head).toString())[1]);
    assert.equal(len, 32 * 1024 * 1024);
    assert.equal(all.length - head - 4, len, '发出去的正文和 Content-Length 一样长');
  } finally { await s.stop(); fs.rmSync(quick, { recursive: true, force: true }); }
});
