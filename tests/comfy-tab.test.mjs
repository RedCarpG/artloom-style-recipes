// ComfyUI 页右上角的「释放显存」「关闭 ComfyUI」：开着才有，有图在出不能点，关了就拿掉网页、换成「启动」
// ComfyUI 是假的；关闭用 RECIPE_COMFY_STOP_DRYRUN 当作关了，不去杀进程。要用无头浏览器（playwright），没装就跳过
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer, waitFor } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

test('ComfyUI 页：能释放显存、关闭；有图在出时不能点', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const st = { up: true, running: [], frees: 0 };
  const comfy = http.createServer((req, res) => {
    const send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    if (!st.up) return req.socket.destroy();
    if (req.url === '/queue') return send({ queue_running: st.running, queue_pending: [] });
    if (req.url === '/free') { st.frees++; return send({}); }
    if (req.url === '/system_stats') return send({ system: { comfyui_version: 'fake' }, devices: [] });
    if (req.url === '/') { res.setHeader('content-type', 'text/html'); return res.end('<h1>fake comfy</h1>'); }
    send({});
  });
  await new Promise(r => comfy.listen(0, '127.0.0.1', r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-comfy-tab-'));
  const settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ models: ['qwen-image-2.1-turbo'], comfyHome: tmp, comfyPort: comfy.address().port }));
  const srv = await startServer({ RECIPE_SETTINGS: settings, RECIPE_JIMENG_MODELS: path.join(tmp, 'none.json'), RECIPE_COMFY_STOP_DRYRUN: '1' });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(30000);
    await page.goto(srv.base + '/#/comfy');
    await page.frameLocator('#web-comfy iframe').locator('h1').waitFor();
    const free = page.locator('#web-tabs [data-comfyact="free"]'), stop = page.locator('#web-tabs [data-comfyact="stop"]');

    st.running = [['x']];
    await page.evaluate(() => pollComfyDot());
    await page.locator('#web-tabs [data-comfyact="stop"]:disabled').waitFor();
    assert.match(await stop.getAttribute('title'), /完成后才能操作/);
    const r = await srv.api('POST', '/api/comfy/stop');
    assert.match(JSON.stringify(r.json), /正在出图/, '后台也不让关');

    st.running = [];
    await page.evaluate(() => pollComfyDot());
    await page.locator('#web-tabs [data-comfyact="free"]:enabled').waitFor();
    await free.click();
    await waitFor(() => st.frees === 1, { what: '释放显存' });
    await page.locator('#web-tabs [data-comfyact="stop"]:enabled').waitFor();

    // 假 ComfyUI 在后台答「关了」之后、页面收到之前真的停下
    await page.route('**/api/comfy/stop', async r => { const x = await r.fetch(); st.up = false; await r.fulfill({ response: x }); });
    await stop.click();
    await page.locator('[data-comfytab="start"]').waitFor();
    assert.equal(await page.locator('#web-comfy iframe').count(), 0, '关了就拿掉网页');
    assert.equal(await stop.count(), 0, '没开就没有「关闭」');
  } finally {
    await browser.close(); await srv.stop(); comfy.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
