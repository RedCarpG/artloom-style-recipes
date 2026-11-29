// 内置风格：app/defaults/styles 里随代码发的几种画风。出现在库里、标 _builtin；只读，改要先复制到数据文件夹；数据文件夹里同 id 的盖过它
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, ROOT, pageJs } from './helpers.mjs';

const BUILTIN = path.join(ROOT, 'app', 'defaults', 'styles');
const ids = fs.readdirSync(BUILTIN).filter(n => fs.existsSync(path.join(BUILTIN, n, 'style.json')));
const builtinBefore = Object.fromEntries(ids.map(id => [id, fs.readFileSync(path.join(BUILTIN, id, 'style.json'), 'utf8')]));
let srv;
before(async () => {
  // 数据文件夹里放一份和内置同 id 的 anime-cel：它要盖过内置的
  srv = await startServer();
  const own = path.join(srv.data, 'styles', 'anime-cel');
  fs.mkdirSync(path.join(own, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(own, 'style.json'), JSON.stringify({ id: 'anime-cel', name: '我自己的赛璐璐', refs: [], aspects: [], avoid: [] }));
});
after(async () => { await srv?.stop(); });
const lib = async () => (await srv.api('GET', '/api/library')).json;

test('内置风格的文件写得齐：名字、说明、要点、不要出现、中英文风格描述，没有参考图', () => {
  assert.ok(ids.length >= 4, '至少要有几张内置风格');
  for (const id of ids) {
    const s = JSON.parse(builtinBefore[id]);
    assert.equal(s.id, id, `${id}：id 要和文件夹名一样`);
    assert.ok(s.name && s.summary, `${id}：要有名字和一句话说明`);
    assert.ok(s.aspects?.length >= 5 && s.aspects.every(a => a.name && a.text), `${id}：风格要点要写够`);
    assert.ok(s.avoid?.length >= 3, `${id}：不要出现的要写`);
    assert.ok(s.prompt?.zh && s.prompt?.en && s.prompt?.negative, `${id}：要有中文、英文、负向风格描述`);
    assert.ok(s.prompt.zh.replace(/\s/g, '').length <= 150, `${id}：中文风格描述太长，放进 300 字的配方提示词里会挤掉别的`);
    assert.deepEqual(s.refs, [], `${id}：内置风格不带参考图`);
  }
  assert.ok(ids.some(id => JSON.parse(builtinBefore[id]).pixel), '要有一张像素画风格（写 pixel）');
});

test('内置风格出现在库里、标内置；数据文件夹里同 id 的盖过内置的', async () => {
  const styles = (await lib()).styles;
  for (const id of ids.filter(x => x !== 'anime-cel')) {
    const s = styles.find(x => x.id === id);
    assert.ok(s, `库里没有内置风格 ${id}`);
    assert.equal(s._builtin, true, id);
    assert.equal(s._dir, `styles/${id}`);
  }
  const cel = styles.filter(x => x.id === 'anime-cel');
  assert.equal(cel.length, 1, '同 id 只该出现一次');
  assert.equal(cel[0].name, '我自己的赛璐璐');
  assert.equal(cel[0]._builtin, undefined);
  assert.equal(cel[0]._builtinCopy, true, '数据文件夹里那份是内置风格的同 id 版本');
  // 用户自己的风格照旧在、不标内置
  const own = styles.find(x => x.id === 'painterly-splash');
  assert.ok(own && !own._builtin && !own._builtinCopy);
  // 像素画内置风格带现成的像素画要求
  const px = styles.find(x => x._builtin && x.pixel);
  assert.ok(px?._pixelPrompt?.zh, '像素画内置风格要带 _pixelPrompt');
});

test('改内置风格被拒绝，提示先复制；代码里的文件不动', async () => {
  const id = ids.find(x => x !== 'anime-cel');
  for (const [m, url, body] of [
    ['PATCH', `/api/styles/${id}`, { name: '改个名' }],
    ['PATCH', `/api/styles/${id}`, { pixel: null }],
    ['POST', `/api/styles/${id}/refs`, { filename: 'a.png', dataBase64: 'iVBORw0KGgo=' }],
    ['POST', `/api/styles/${id}/analyzed`, { files: ['x'] }],
  ]) {
    const r = await srv.api(m, url, body);
    assert.equal(r.status, 400, `${m} ${url} 应该被拒：${r.text}`);
    assert.match(r.json.error, /内置风格.*复制/);
  }
  assert.ok(!fs.existsSync(path.join(srv.data, 'styles', id)), '被拒的请求不该在数据文件夹里建东西');
  for (const x of ids) assert.equal(fs.readFileSync(path.join(BUILTIN, x, 'style.json'), 'utf8'), builtinBefore[x], `app/defaults/styles/${x} 被改了`);
});

test('复制一份到数据文件夹：id 不变、能改；配方照常认得', async () => {
  const id = ids.find(x => JSON.parse(builtinBefore[x]).pixel) || ids[0];
  const c = await srv.api('POST', `/api/styles/${id}/copy`);
  assert.equal(c.status, 200, c.text);
  const file = path.join(srv.data, 'styles', id, 'style.json');
  assert.ok(fs.existsSync(file), '复制到数据文件夹的 styles/<id>/style.json');
  assert.ok(fs.statSync(path.join(srv.data, 'styles', id, 'refs')).isDirectory(), '带一个空的 refs/');
  const copied = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(copied.id, id);
  assert.deepEqual(copied.aspects, JSON.parse(builtinBefore[id]).aspects);
  // 再复制一次：已经有了
  assert.equal((await srv.api('POST', `/api/styles/${id}/copy`)).status, 400);
  // 现在能改了，改的是数据文件夹那份
  const p = await srv.api('PATCH', `/api/styles/${id}`, { name: '我的像素画' });
  assert.equal(p.status, 200, p.text);
  const s = (await lib()).styles.find(x => x.id === id);
  assert.equal(s.name, '我的像素画');
  assert.equal(s._builtinCopy, true);
  assert.equal(fs.readFileSync(path.join(BUILTIN, id, 'style.json'), 'utf8'), builtinBefore[id], '代码里的内置风格不动');
  // 没有这个内置风格
  assert.equal((await srv.api('POST', '/api/styles/no-such-style/copy')).status, 404);
});

test('新建风格不会和内置风格同 id（同 id 会盖掉内置的）', async () => {
  const id = ids.find(x => x !== 'anime-cel' && !fs.existsSync(path.join(srv.data, 'styles', x)));
  const r = await srv.api('POST', '/api/cards/styles', { name: '另一个风格', slug: id });
  assert.equal(r.status, 200, r.text);
  assert.notEqual(r.json.id, id);
  assert.equal((await lib()).styles.find(x => x.id === id)?._builtin, true, '内置的还在');
});

test('用内置风格的配方：库里配方和风格对得上', async () => {
  const id = ids.find(x => x !== 'anime-cel' && !fs.existsSync(path.join(srv.data, 'styles', x)));
  const rid = `Cirra__${id}__jimeng`;
  const dir = path.join(srv.data, 'recipes', rid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'recipe.json'), JSON.stringify({ id: rid, name: 'Cirra × x', character: 'Cirra', style: id, target: '即梦', versions: [{ id: 'v1', prompt: 'x' }], runs: [] }));
  const l = await lib();
  const r = l.recipes.find(x => x.id === rid);
  assert.ok(r, '库里要有这个配方');
  const s = l.styles.find(x => x.id === r.style);
  assert.equal(s?._builtin, true, '配方的风格是内置风格，页面靠 LIB.styles 找到它');
});

test('页面和「问 AI」认得内置风格', () => {
  const js = pageJs();
  assert.match(js, /_builtin/, '页面要认 _builtin');
  assert.match(js, />内置</, '列表和风格页要有「内置」小标');
  assert.match(js, /复制一份来改/);
  assert.match(js, /\/copy`/);
  const chat = fs.readFileSync(path.join(ROOT, 'app', 'chat.mjs'), 'utf8');
  assert.match(chat, /DEFAULTS, 'styles'\)\)/, '「问 AI」要能读内置风格');
  assert.match(chat, /STYLES_LINE/, '系统提示词要说内置风格先复制再改');
});
