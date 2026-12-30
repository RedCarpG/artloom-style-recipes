// 导入图片和视频、待在网站完成的任务（app/draft-tasks.mjs、「草稿」页、出图命令的 --task / --tasks / --import）、视频的 Range。
// 视频只用文件头拼的几十个字节，不放真视频进仓库；数据文件夹都是临时拷贝。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT, FIXTURE, RECIPE, startServer } from './helpers.mjs';
import { cleanStale, createTask, importPath, listTasks, resolveSite, sniffMedia } from '../app/draft-tasks.mjs';
import { deleteDrafts, draftFile, listDrafts } from '../app/drafts.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

const PNG = fs.readFileSync(path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png'));
const box = (brand, extra = '') => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftyp' + brand + '\0\0\0\0isommp42' + extra, 'latin1')]);
const MP4 = box('isom', 'x'.repeat(200));
let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-tasks-test-')); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const put = (name, buf) => { const f = path.join(tmp, name); fs.writeFileSync(f, buf); return f; };
const copyData = name => { const d = path.join(tmp, name); fs.cpSync(FIXTURE, d, { recursive: true }); return d; };
const meta = (data, rel) => JSON.parse(fs.readFileSync(path.join(data, rel.replace(/\.[^.]+$/, '.json')), 'utf8'));

test('看文件头认格式，不信扩展名', () => {
  const is = (buf, want) => assert.equal(sniffMedia(put('sniff', buf)), want);
  is(PNG, '.png'); is(MP4, '.mp4'); is(box('qt  '), '.mov'); is(box('avif'), null); is(box('heic'), null);
  is(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)]), '.webm');
  is(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'), '.webp');
  is(Buffer.from('<html><body>not an image</body>'), null);
});

test('任务：平台认工具、网页和自己写的名字；导入成品带上任务的信息，同一个文件不存两份', async () => {
  const data = copyData('tasks');
  const pages = [{ id: 'vid', name: 'Some Video', url: 'https://example.com' }];
  assert.deepEqual(resolveSite(data, 'MJ'), { id: 'midjourney', name: 'Midjourney' });
  assert.deepEqual(resolveSite(data, 'some video', pages), { id: 'page:vid', name: 'Some Video' });
  assert.deepEqual(resolveSite(data, '别的平台', pages), { id: '', name: '别的平台' });
  assert.equal(resolveSite(data, ''), null);
  assert.throws(() => resolveSite(data, 'page:none', pages), /没有这个网页/);
  assert.throws(() => createTask(data, { site: { name: 'x' }, prompt: ' ' }), /提示词/);
  assert.throws(() => createTask(data, { prompt: 'x' }), /平台/);
  assert.throws(() => createTask(data, { site: { name: 'x' }, prompt: 'x', kind: 'audio' }), /类型/);

  const t = createTask(data, { site: { id: 'midjourney', name: 'Midjourney' }, kind: 'video', prompt: '海边', ratio: '16:9', from: 'My Game', characters: ['Cirra'] });
  assert.equal(listTasks(data)[0].status, 'open');
  assert.equal(listDrafts(data).groups.length, 0, '任务不当成来源');
  const src = put('wave.png', MP4); // 扩展名是错的
  const a = await importPath(data, src, { task: t.id });
  assert.match(a.file, /^drafts\/My_Game\/\d{4}-\d\d-\d\d\/wave\.mp4$/);
  assert.equal(a.type, 'video');
  assert.ok(fs.existsSync(src), '原文件不动');
  const m = meta(data, a.file);
  assert.deepEqual([m.prompt, m.ratio, m.from, m.site.name, m.task, m.characters], ['海边', '16:9', 'My Game', 'Midjourney', t.id, ['Cirra']]);
  const again = await importPath(data, src, { task: t.id });
  assert.deepEqual([again.file, again.duplicate], [a.file, true]);
  const b = await importPath(data, put('wave.gif', PNG), { task: t.id });
  assert.match(b.file, /wave-2\.png$/, '同名的图和视频不共用一份 .json');
  const done = listTasks(data)[0];
  assert.deepEqual([done.status, done.outputs], ['done', [a.file, b.file]]);

  const it = listDrafts(data).groups[0].items.find(x => x.file === a.file);
  assert.deepEqual([it.type, it.site.name, it.imported, it.characters], ['video', 'Midjourney', true, ['Cirra']]);
  assert.equal(draftFile(data, a.file), null, '收进配方、存进角色只认图片');
  deleteDrafts(data, [a.file]);
  assert.deepEqual(listTasks(data)[0].outputs, [b.file], '删掉的成品不列');
  await assert.rejects(importPath(data, put('a.txt', Buffer.from('just some text, not media'))), /只支持/);
  await assert.rejects(importPath(data, src, { task: '../../x' }), /编号不对/);
  assert.deepEqual(fs.readdirSync(path.join(data, 'drafts', '_import')), [], '临时文件都清掉');
  const old = path.join(data, 'drafts', '_import', 'old.part');
  fs.writeFileSync(old, 'x'); fs.utimesSync(old, 1, 1); cleanStale(data);
  assert.ok(!fs.existsSync(old));
});

test('接口：导入、改信息、任务状态；视频按 Range 发一段；视频进不了配方和角色', async () => {
  const srv = await startServer();
  try {
    const up = (q, buf, headers = { Origin: srv.base }) => fetch(`${srv.base}/api/drafts/import?${new URLSearchParams(q)}`, { method: 'POST', headers, body: buf });
    assert.equal((await up({ name: 'x.png' }, PNG, {})).status, 403, '别的网页发来的不收');
    const r = await (await up({ name: '../../逃.mp4' }, MP4)).json();
    assert.match(r.file, /^drafts\/导入\/[\d-]+\/逃\.mp4$/);
    const bad = await up({ name: 'a.txt' }, Buffer.from('just some text, not media'));
    assert.equal(bad.status, 400);
    assert.equal((await up({ name: 'a.png', task: 'nope' }, PNG)).status, 400);
    assert.equal((await srv.api('POST', '/api/drafts/info', { files: [r.file], site: 'midjourney', prompt: ' 跳舞 ' })).status, 200);
    let it = (await srv.api('GET', '/api/drafts')).json.groups[0].items[0];
    assert.deepEqual([it.prompt, it.site], ['跳舞', { id: 'midjourney', name: 'Midjourney' }]);

    const url = srv.base + '/data/' + r.file.split('/').map(encodeURIComponent).join('/');
    const get = range => fetch(url, { headers: { Range: range } });
    let x = await get('bytes=4-7');
    assert.deepEqual([x.status, x.headers.get('content-range'), x.headers.get('content-type'), await x.text()], [206, `bytes 4-7/${MP4.length}`, 'video/mp4', 'ftyp']);
    x = await get('bytes=-5'); assert.deepEqual([x.status, await x.text()], [206, 'xxxxx']);
    x = await get(`bytes=${MP4.length - 2}-99999`); assert.deepEqual([x.status, await x.text()], [206, 'xx']);
    x = await get('bytes=99999-'); assert.deepEqual([x.status, x.headers.get('content-range')], [416, `bytes */${MP4.length}`]); await x.text();
    x = await fetch(url, { headers: { Range: 'bytes=0-1', 'If-Range': '"old"' } }); assert.equal(x.status, 200); assert.equal((await x.arrayBuffer()).byteLength, MP4.length);
    x = await fetch(url); assert.equal(x.status, 200); assert.equal(x.headers.get('accept-ranges'), 'bytes'); await x.arrayBuffer();

    assert.equal((await srv.api('POST', '/api/characters/Cirra/refs/from-drafts', { file: r.file, look: '', view: '' })).status, 400);
    assert.equal((await srv.api('POST', `/api/recipes/${encodeURIComponent(RECIPE)}/runs/from-drafts`, { files: [r.file], version: 'v1' })).status, 400);
    assert.equal((await srv.api('POST', '/api/drafts/characters', { files: [r.file], characters: ['Cirra'] })).status, 200);

    const t = (await srv.api('POST', '/api/drafts/tasks', { site: '某平台', kind: 'image', prompt: 'p' })).json;
    assert.equal((await srv.api('POST', `/api/drafts/tasks/${t.id}`, { status: 'cancelled' })).json.status, 'cancelled');
    assert.equal((await srv.api('POST', `/api/drafts/tasks/${t.id}`, { status: 'what' })).status, 400);
    assert.equal((await srv.api('POST', `/api/drafts/tasks/${t.id}`, { status: 'open' })).json.status, 'open');
    // 删除能撤销，视频也一样
    const del = await srv.api('POST', '/api/drafts/delete', { files: [r.file] });
    assert.equal((await srv.api('POST', '/api/undo', { token: del.json.undo })).status, 200);
    assert.ok(fs.existsSync(path.join(srv.data, r.file)));
  } finally { await srv.stop(); }
});

test('出图命令：--task 建任务，--import --for 登记成品，--tasks 查；用不上的选项报错', () => {
  const data = copyData('cli'), settings = put('cli-settings.json', '{}');
  const run = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args, '--json'], { encoding: 'utf8', env: { ...process.env, RECIPE_DATA: data, RECIPE_SETTINGS: settings, RECIPE_QUICK: path.join(tmp, 'cli-quick') } });
    return { status: r.status, out: JSON.parse(r.stdout.trim().split('\n').pop()) };
  };
  const t = run('--task', '城市夜景', '--site', 'midjourney', '--kind', 'video', '--character', 'cirra', '--from', 'game').out.task;
  assert.deepEqual([t.site.name, t.kind, t.characters, t.from], ['Midjourney', 'video', ['Cirra'], 'game']);
  assert.equal(run('--tasks', '--for', t.id).out.tasks[0].status, 'open');
  const f = put('night.mp4', MP4), i = run('--import', f, '--for', t.id);
  assert.equal(i.status, 0, JSON.stringify(i.out));
  assert.ok(i.out.files[0].startsWith(path.join(data, 'drafts', 'game')) && fs.existsSync(i.out.files[0]));
  const got = run('--tasks', '--for', t.id).out.tasks[0];
  assert.deepEqual([got.status, got.outputs], ['done', i.out.files]);
  for (const [args, re] of [[['--task', 'x'], /--site/], [['--task', 'x', '--site', 'a', '--model', 'jimeng'], /--model/], [['--tasks', '--for', 'none'], /找不到这个任务/], [['x', '--site', 'a'], /一起用/], [['--import', f, '--for', t.id, '--site', 'a'], /照任务/], [['--import', path.join(tmp, 'gone.png')], /找不到文件/]]) {
    const r = run(...args); assert.equal(r.status, 1, args.join(' ')); assert.match(r.out.error, re);
  }
});

test('页面：建任务、导入成品、筛选、取消和撤销、普通导入', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const srv = await startServer();
  const b = await chromium.launch();
  try {
    const p = await b.newPage(), errors = [];
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/drafts');
    const newTask = async prompt => {
      await p.click('[data-tasknew]');
      await p.selectOption('dialog[open] [name=place]', 'midjourney');
      assert.equal(await p.isVisible('dialog[open] [name=other]'), false, '选了现成的平台，不用填名称');
      await p.selectOption('dialog[open] [name=kind]', 'video');
      await p.fill('dialog[open] [name=prompt]', prompt);
      await p.click('dialog[open] button[value=ok]');
      await p.waitForSelector(`.task-prompt:text-is("${prompt}")`);
    };
    await newTask('<b>海边</b>');
    const choose = async (sel, files) => { const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click(sel)]); await fc.setFiles(files); };
    await choose('[data-taskimport]', [{ name: 'sea.mp4', mimeType: 'video/mp4', buffer: MP4 }]);
    await p.waitForSelector('.draft-video');
    assert.match(await p.textContent('.draft-done summary'), /最近结束的任务（1）/);
    assert.equal(await p.locator('[data-draftkeep]').count(), 0, '视频没有「收入配方」');
    // 普通导入：先问平台和提示词
    await choose('[data-draftimport]', [{ name: 'a.png', mimeType: 'image/png', buffer: PNG }]);
    await p.selectOption('dialog[open] [name=place]', '*');
    await p.fill('dialog[open] [name=other]', '别处');
    await p.click('dialog[open] button[value=ok]');
    await p.waitForSelector('[data-draftkeep]');
    assert.equal(await p.locator('figure[data-draft]').count(), 2);
    await p.click('[data-drafttype=video]');
    assert.equal(await p.locator('figure[data-draft]').count(), 1);
    await p.click('[data-drafttype=""]');
    await p.selectOption('[data-draftplace]', '别处');
    assert.equal(await p.locator('figure[data-draft] img').count(), 1);
    // 看视频，关掉就停
    await p.selectOption('[data-draftplace]', '');
    await p.click('.draft-video');
    await p.waitForSelector('dialog[open] video[controls]');
    await p.click('dialog[open] [data-close]');
    await p.waitForFunction(() => !document.querySelector('#modal video'));
    // 视频格子的「⋯」也打得开
    await p.click('figure:has(.draft-video) .card-menu');
    assert.match(await p.textContent('.imgmenu-pop:popover-open'), /修改导入信息…[^]*在文件夹中显示[^]*删除/);
    await p.keyboard.press('Escape');
    // 取消任务能撤销
    await newTask('第二个');
    await p.click('.task-row .card-menu');
    await p.click('.imgmenu-pop [role=menuitem]:text-is("取消任务")');
    await p.waitForFunction(() => !document.querySelector('.draft-tasks > .task-row'));
    await p.click('#toast .toast-act');
    await p.waitForSelector('.draft-tasks > .task-row');
    assert.deepEqual(errors, []);
  } finally { await b.close(); await srv.stop(); }
});
