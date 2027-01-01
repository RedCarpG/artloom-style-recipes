// 草稿（app/drafts.mjs、「草稿」页的接口、tools/draw.mjs 存进草稿、旧 tmp/quick 迁移）。
// 出图用假的即梦 CLI（tests/fixtures/fake-dreamina.mjs），数据文件夹都是临时拷贝，不碰 fixture、不碰真数据。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT, FIXTURE, RECIPE, startServer, pageJs } from './helpers.mjs';
import { sourceFolder, migrateQuick, ensureDrafts, listDrafts, quickLeft, draftCharacters, findCharacter, setDiscarded, projectName, knownSource, UNGROUPED } from '../app/drafts.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }

const PNG = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drafts-test-')); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const copyData = name => { const d = path.join(tmp, name); fs.cpSync(FIXTURE, d, { recursive: true }); return d; };
const today = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
// 放一张草稿：drafts/<来源>/<日期>/<名字>.png + .json
function putDraft(data, folder, day, name, meta = {}, extra = '') {
  const dir = path.join(data, 'drafts', folder, day);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name + '.png');
  fs.writeFileSync(f, Buffer.concat([fs.readFileSync(PNG), Buffer.from(extra || name)]));
  fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify({ createdAt: `${day}T10:00:00.000Z`, prompt: '提示词 ' + name, model: 'jimeng', ratio: '1:1', from: folder, ...meta }));
  return `drafts/${folder}/${day}/${name}.png`;
}

test('来源名做成安全的文件夹名', () => {
  assert.equal(sourceFolder('my game'), 'my_game');
  assert.equal(sourceFolder('a/b\\c:d*?"<>|e'), 'a_b_c_d_e');
  assert.equal(sourceFolder('..'), UNGROUPED);
  assert.equal(sourceFolder(''), UNGROUPED);
  assert.equal(sourceFolder(undefined), UNGROUPED);
  assert.equal(sourceFolder('_deleted'), 'deleted', '不撞回收站');
  assert.equal(sourceFolder('.hidden'), 'hidden');
  assert.equal(sourceFolder('CON'), 'CON_', 'Windows 保留名');
  assert.equal(sourceFolder('游戏项目'), '游戏项目');
  assert.equal([...sourceFolder('长'.repeat(100))].length, 60);
});

test('出图命令：图存进数据文件夹的 drafts/<来源>/<日期>/，--json 的 kept 是草稿路径，--out 另外复制，出图记录在 drafts/log.jsonl', () => {
  const data = copyData('draw-data'), quick = path.join(tmp, 'draw-quick'), out = path.join(tmp, 'deliver'), state = path.join(tmp, 'jm.jsonl');
  const settings = path.join(tmp, 'draw-settings.json');
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
  const env = { ...process.env, RECIPE_DATA: data, RECIPE_QUICK: quick, RECIPE_SETTINGS: settings, RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'),
    FAKE_JIMENG_STATE: state, FAKE_JIMENG_IMAGE: PNG };
  const draw = (args, cwd = ROOT) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args, '--json'], { encoding: 'utf8', env, cwd });
  const last = r => JSON.parse(r.stdout.trim().split('\n').pop());

  const q = draw(['一只猫', '--model', 'jimeng', '--ratio', '1:1', '--from', 'My Game: v2']);
  assert.equal(q.status, 10, q.stdout + q.stderr);
  const d = draw(['--resume', last(q).resume, '--max-credits', '6', '--out', out]);
  assert.equal(d.status, 0, d.stdout + d.stderr);
  const res = last(d);
  const dir = path.join(data, 'drafts', 'My_Game_v2', today());
  assert.equal(res.kept.length, 1);
  assert.equal(path.dirname(res.kept[0]), dir, '来源 = --from，做成安全的文件夹名');
  assert.ok(fs.existsSync(res.kept[0]));
  assert.equal(JSON.parse(fs.readFileSync(res.kept[0].replace(/\.png$/, '.json'), 'utf8')).prompt, '一只猫', '旁边的 .json 记着提示词');
  assert.deepEqual(res.files, [path.join(out, path.basename(res.kept[0]))], '--out 另外复制给调用方');
  assert.ok(fs.existsSync(res.files[0]));
  assert.ok(fs.existsSync(path.join(data, 'drafts', '.gitignore')), '草稿的 .gitignore 写好了');
  assert.ok(!fs.existsSync(path.join(quick, 'log.jsonl')), '出图记录不再写 tmp/quick');
  const log = fs.readFileSync(path.join(data, 'drafts', 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(log.map(e => e.status), ['quote', 'done']);
  assert.equal(log[1].from, 'My Game: v2');
  assert.deepEqual(log[1].kept, res.kept);
  const hist = draw(['--history', '--from', 'My Game: v2']);
  assert.equal(last(hist).entries.length, 2, '--history 读草稿里的出图记录');

  // 不写 --from：用调用方当前目录名
  const caller = path.join(tmp, '别的项目');
  fs.mkdirSync(caller, { recursive: true });
  const q2 = draw(['一只狗', '--model', 'jimeng', '--ratio', '1:1'], caller);
  const d2 = draw(['--resume', last(q2).resume, '--max-credits', '6'], caller);
  assert.equal(d2.status, 0, d2.stdout + d2.stderr);
  assert.equal(path.dirname(last(d2).kept[0]), path.join(data, 'drafts', '别的项目', today()));
  assert.ok(!fs.existsSync(path.join(FIXTURE, 'drafts')), 'fixture 没被写');
});

test('草稿不进 git：drafts/.gitignore 挡住图和出图记录，只放过 sources.json', { skip: spawnSync('git', ['--version']).status !== 0 && '没装 git' }, () => {
  const data = path.join(tmp, 'git-data');
  fs.mkdirSync(data, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: data }).status, 0);
  ensureDrafts(data);
  putDraft(data, 'game', '2026-12-01', 'a');
  fs.writeFileSync(path.join(data, 'drafts', 'log.jsonl'), '{}\n');
  fs.writeFileSync(path.join(data, 'drafts', 'sources.json'), '{"sources":{}}\n');
  const ignored = rel => spawnSync('git', ['check-ignore', '-q', rel], { cwd: data }).status === 0;
  assert.ok(ignored('drafts/game/2026-12-01/a.png'));
  assert.ok(ignored('drafts/game/2026-12-01/a.json'));
  assert.ok(ignored('drafts/log.jsonl'));
  assert.ok(!ignored('drafts/sources.json'), '来源设置进 git');
  assert.ok(!ignored('drafts/.gitignore'));
  // 用户改过的 .gitignore 不覆盖
  fs.writeFileSync(path.join(data, 'drafts', '.gitignore'), '# 我自己的\n*\n');
  ensureDrafts(data);
  assert.equal(fs.readFileSync(path.join(data, 'drafts', '.gitignore'), 'utf8'), '# 我自己的\n*\n');
});

test('迁移旧的 tmp/quick：按 .json 或出图记录的来源分好，对不上的放未分组；先复制再删原图；再跑不会搬两份', () => {
  const data = path.join(tmp, 'mig-data'), quick = path.join(tmp, 'mig-quick');
  fs.mkdirSync(data, { recursive: true });
  const day = path.join(quick, '2026-11-20');
  fs.mkdirSync(day, { recursive: true });
  fs.mkdirSync(path.join(quick, 'pending'), { recursive: true });
  fs.writeFileSync(path.join(quick, 'pending', 'sub-1.json'), '{}');
  const img = (n, extra = n) => fs.writeFileSync(path.join(day, n), Buffer.concat([fs.readFileSync(PNG), Buffer.from(extra)]));
  img('a.png'); fs.writeFileSync(path.join(day, 'a.json'), JSON.stringify({ from: 'game', prompt: 'A' })); // .json 里有来源
  img('b.png'); // 只有出图记录里有来源（记录里是 Windows 路径）
  img('c.png'); // 哪都对不上
  fs.writeFileSync(path.join(quick, 'log.jsonl'), [
    { at: '2026-11-20T01:00:00.000Z', status: 'done', from: 'site', kept: ['X:\\code\\tmp\\quick\\2026-11-20\\b.png'] },
    { at: '2026-11-20T00:30:00.000Z', status: 'quote', from: 'site' },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');
  // 新版出图命令已经在草稿里记过一条更晚的
  fs.mkdirSync(path.join(data, 'drafts'), { recursive: true });
  fs.writeFileSync(path.join(data, 'drafts', 'log.jsonl'), JSON.stringify({ at: '2026-12-01T00:00:00.000Z', status: 'done', from: 'new' }) + '\n');
  // 上次迁移断在半路：a.png 已经复制过去了（一样大），原图还在
  fs.mkdirSync(path.join(data, 'drafts', 'game', '2026-11-20'), { recursive: true });
  fs.copyFileSync(path.join(day, 'a.png'), path.join(data, 'drafts', 'game', '2026-11-20', 'a.png'));

  assert.equal(quickLeft(quick), 3);
  const r = migrateQuick(quick, data);
  assert.equal(r.moved, 3);
  assert.deepEqual(r.groups, { game: 1, site: 1, [UNGROUPED]: 1 });
  assert.equal(r.log, 2);
  const at = (...p) => path.join(data, 'drafts', ...p);
  assert.ok(fs.existsSync(at('game', '2026-11-20', 'a.png')) && fs.existsSync(at('game', '2026-11-20', 'a.json')));
  assert.ok(!fs.existsSync(at('game', '2026-11-20', 'a-2.png')), '断在半路的不复制第二份');
  assert.ok(fs.existsSync(at('site', '2026-11-20', 'b.png')));
  assert.ok(fs.existsSync(at(UNGROUPED, '2026-11-20', 'c.png')));
  assert.ok(!fs.existsSync(day), '原图删掉了（空的日期文件夹也删）');
  assert.ok(fs.existsSync(path.join(quick, 'pending', 'sub-1.json')), '出图命令干活用的不动');
  assert.ok(fs.existsSync(path.join(quick, 'log.migrated.jsonl')) && !fs.existsSync(path.join(quick, 'log.jsonl')));
  const log = fs.readFileSync(at('log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(log.map(e => e.status + ':' + e.from), ['quote:site', 'done:site', 'done:new'], '并进去、按时间排');
  assert.deepEqual(log[1].kept, [at('site', '2026-11-20', 'b.png')], '记录里的路径改成草稿里的');
  assert.equal(ensureDrafts(data) && fs.existsSync(at('.gitignore')), true);

  // 再跑一遍：什么都不搬、记录不重复
  const again = migrateQuick(quick, data);
  assert.deepEqual(again, { moved: 0, groups: {}, log: 0 });
  assert.equal(fs.readFileSync(at('log.jsonl'), 'utf8').trim().split('\n').length, 3);
  // 同名但内容不一样的旧图：换个名字搬，不盖掉
  fs.mkdirSync(day, { recursive: true });
  img('c.png', 'different content');
  assert.equal(migrateQuick(quick, data).moved, 1);
  assert.ok(fs.existsSync(at(UNGROUPED, '2026-11-20', 'c-2.png')));
  assert.equal(listDrafts(data).groups.reduce((n, g) => n + g.count, 0), 4);
});

test('迁移命令：node tools/draw.mjs --migrate-quick', () => {
  const data = copyData('cmd-data'), quick = path.join(tmp, 'cmd-quick');
  fs.mkdirSync(path.join(quick, '2026-11-21'), { recursive: true });
  fs.copyFileSync(PNG, path.join(quick, '2026-11-21', 'x.png'));
  const run = () => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '--migrate-quick'], { encoding: 'utf8', env: { ...process.env, RECIPE_DATA: data, RECIPE_QUICK: quick } });
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /搬进了草稿 1 张/);
  assert.ok(fs.existsSync(path.join(data, 'drafts', UNGROUPED, '2026-11-21', 'x.png')));
  assert.match(run().stdout, /没有要搬的图了/);
});

test('接口：草稿按来源分组、时间倒序；改名、合并、拆开；删除能撤销；收进配方；旧图迁移', async () => {
  const quick = path.join(tmp, 'srv-quick');
  fs.mkdirSync(path.join(quick, '2026-11-01'), { recursive: true });
  fs.copyFileSync(PNG, path.join(quick, '2026-11-01', 'old.png'));
  const srv = await startServer({ RECIPE_QUICK: quick, RECIPE_JIMENG_MODELS: path.join(tmp, 'none.json') });
  try {
    const a1 = putDraft(srv.data, 'game', '2026-12-01', 'a1'), a2 = putDraft(srv.data, 'game', '2026-12-03', 'a2');
    const b1 = putDraft(srv.data, 'site', '2026-12-02', 'b1');
    const get = async () => (await srv.api('GET', '/api/drafts')).json;
    let d = await get();
    assert.deepEqual(d.groups.map(g => [g.id, g.name, g.count]), [['game', 'game', 2], ['site', 'site', 1]], '组按最近一张的时间倒序');
    assert.deepEqual(d.groups[0].items.map(x => x.file), [a2, a1], '组里按时间倒序');
    assert.equal(d.groups[0].items[0].prompt, '提示词 a2');
    assert.equal(d.oldQuick, 1, 'tmp/quick 里还有一张旧图');
    assert.equal((await fetch(srv.base + '/data/' + a1)).status, 200, '草稿图能在页面上看');
    assert.equal((await fetch(srv.base + '/thumb/' + a1)).status, 200, '有小图');

    // 改名：只改显示名，写进 drafts/sources.json
    assert.equal((await srv.api('POST', '/api/drafts/source', { folder: 'game', name: '小游戏' })).status, 200);
    d = await get();
    assert.equal(d.groups[0].name, '小游戏');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(srv.data, 'drafts', 'sources.json'), 'utf8')), { sources: { game: { name: '小游戏' } } });
    // 合并：site 并进 game
    assert.equal((await srv.api('POST', '/api/drafts/source', { folder: 'site', into: 'game' })).status, 200);
    d = await get();
    assert.deepEqual(d.groups.map(g => [g.id, g.name, g.count, g.folders]), [['game', '小游戏', 3, ['game', 'site']]]);
    assert.deepEqual(d.groups[0].items.map(x => x.file), [a2, b1, a1]);
    assert.equal((await srv.api('POST', '/api/drafts/source', { folder: 'game', into: 'site' })).status, 400, '不能绕成圈');
    assert.equal((await srv.api('POST', '/api/drafts/source', { folder: '../x', name: 'x' })).status, 400);
    // 拆开
    assert.equal((await srv.api('POST', '/api/drafts/split', { group: 'game' })).status, 200);
    assert.equal((await get()).groups.length, 2);

    // 删除：挪进 _deleted，不再列出；撤销挪回来
    const del = await srv.api('POST', '/api/drafts/delete', { files: [a1] });
    assert.equal(del.status, 200, del.text);
    assert.ok(!fs.existsSync(path.join(srv.data, a1)));
    assert.ok(fs.existsSync(path.join(srv.data, 'drafts', 'game', '_deleted', 'a1.png')) && fs.existsSync(path.join(srv.data, 'drafts', 'game', '_deleted', 'a1.json')));
    assert.deepEqual((await get()).groups.find(g => g.id === 'game').items.map(x => x.file), [a2]);
    assert.equal((await srv.api('POST', '/api/undo', { token: del.json.undo })).status, 200);
    assert.ok(fs.existsSync(path.join(srv.data, a1)) && fs.existsSync(path.join(srv.data, a1.replace(/png$/, 'json'))));
    // 有一张已经不在了：一张都不挪
    assert.equal((await srv.api('POST', '/api/drafts/delete', { files: [a1, 'drafts/game/gone.png'] })).status, 400);
    assert.ok(fs.existsSync(path.join(srv.data, a1)));
    assert.equal((await srv.api('POST', '/api/drafts/delete', { files: ['drafts/../favorites.json'] })).status, 400);
    assert.equal((await srv.api('POST', '/api/drafts/delete', { files: ['recipes/x.png'] })).status, 400);

    // 收进配方：复制进这一版的出图记录，草稿留着、标上收到哪了
    const recipe = () => JSON.parse(fs.readFileSync(path.join(srv.data, 'recipes', RECIPE, 'recipe.json'), 'utf8'));
    const r0 = recipe(), v = r0.versions.at(-1).id;
    const keep = await srv.api('POST', `/api/recipes/${RECIPE}/runs/from-drafts`, { files: [a2], version: v });
    assert.equal(keep.status, 200, keep.text);
    const run = recipe().runs.find(x => x.id === keep.json[0].id);
    assert.equal(run.version, v);
    assert.ok(fs.existsSync(path.join(srv.data, 'recipes', RECIPE, run.file)));
    assert.ok(fs.existsSync(path.join(srv.data, a2)), '草稿留着');
    assert.deepEqual((await get()).groups.flatMap(g => g.items).find(x => x.file === a2).savedTo, [`recipes/${RECIPE}/${run.id}`]);

    // 旧图迁移
    const mig = await srv.api('POST', '/api/drafts/migrate');
    assert.equal(mig.status, 200, mig.text);
    assert.equal(mig.json.moved, 1);
    d = await get();
    assert.equal(d.oldQuick, 0);
    assert.ok(d.groups.some(g => g.id === UNGROUPED && g.count === 1));
    assert.ok(fs.existsSync(path.join(srv.data, 'drafts', '.gitignore')));
  } finally { await srv.stop(); }
});

test('画的是哪个角色：--character 记进草稿，报价、续跑都带着；写错名字在报价前就停', () => {
  const data = copyData('char-draw'), settings = path.join(tmp, 'char-settings.json'), state = path.join(tmp, 'char-jm.jsonl');
  fs.writeFileSync(settings, JSON.stringify({ models: ['jimeng'] }));
  const env = { ...process.env, RECIPE_DATA: data, RECIPE_QUICK: path.join(tmp, 'char-quick'), RECIPE_SETTINGS: settings, RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'),
    FAKE_JIMENG_STATE: state, FAKE_JIMENG_IMAGE: PNG };
  const draw = (...args) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args, '--json'], { encoding: 'utf8', env }); return { status: r.status, out: JSON.parse(r.stdout.trim().split('\n').pop()) }; };
  const base = ['站在雨里', '--model', 'jimeng', '--ratio', '1:1', '--from', 'game'];

  const bad = draw(...base, '--character', '没这个人');
  assert.equal(bad.status, 1);
  assert.match(bad.out.error, /没有角色「没这个人」，有：Cirra/);
  assert.ok(!fs.existsSync(state), '没去找即梦');

  const q = draw(...base, '--character', 'cirra', '--character', '雲');
  assert.equal(q.status, 10);
  const d = draw('--resume', q.out.resume, '--max-credits', '6');
  assert.equal(d.status, 0, JSON.stringify(d.out));
  assert.deepEqual(JSON.parse(fs.readFileSync(d.out.kept[0].replace(/\.png$/, '.json'), 'utf8')).characters, ['Cirra'], '名字不分大小写、别名也认，同一个只记一次');
  assert.deepEqual(listDrafts(data).groups[0].items[0].characters, ['Cirra']);
  assert.equal(findCharacter(draftCharacters(data), ''), null);
});

test('接口：没写角色的草稿按参考图认；「画的是谁」能改；从草稿存进角色后标已收进', async () => {
  const srv = await startServer({ RECIPE_JIMENG_MODELS: path.join(tmp, 'none.json') });
  try {
    const ref = path.join(srv.data, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
    const byRef = putDraft(srv.data, 'game', '2026-12-01', 'by-ref', { refs: [ref] });
    const none = putDraft(srv.data, 'game', '2026-12-02', 'none', { refs: [path.join(srv.data, 'styles', 'x.png')] });
    // 数据文件夹搬过家：旧路径里 characters/<角色>/… 这一段对得上、文件还在就认，不在就不认
    const moved = putDraft(srv.data, 'game', '2026-12-04', 'moved', { refs: ['Q:\\old\\place\\characters\\Cirra\\refs\\cirra_shared_portrait-front.png'] });
    const lost = putDraft(srv.data, 'game', '2026-12-05', 'lost', { refs: ['/old/characters/Cirra/refs/nope.png', '/old/characters/../characters/Cirra/../../favorites.json'] });
    const gone = putDraft(srv.data, 'game', '2026-12-03', 'gone', { characters: ['删掉的角色'] });
    const who = async () => Object.fromEntries((await srv.api('GET', '/api/drafts')).json.groups.flatMap(g => g.items).map(x => [x.file, x.characters]));
    assert.deepEqual(await who(), { [lost]: [], [moved]: ['Cirra'], [byRef]: ['Cirra'], [none]: [], [gone]: [] });

    // 手动改：认不出的归上，认错的拿掉（空数组盖过参考图）；提示词等别的不动
    const set = (file, characters) => srv.api('POST', '/api/drafts/characters', { files: [file].flat(), characters });
    assert.equal((await set(none, ['Cirra'])).status, 200);
    assert.equal((await set(byRef, [])).status, 200);
    assert.deepEqual(await who(), { [lost]: [], [moved]: ['Cirra'], [byRef]: [], [none]: ['Cirra'], [gone]: [] });
    assert.equal(JSON.parse(fs.readFileSync(path.join(srv.data, none.replace(/png$/, 'json')), 'utf8')).prompt, '提示词 none');
    assert.equal((await set([lost, moved], ['Cirra'])).json.count, 2, '一次改一批');
    assert.deepEqual((await who())[lost], ['Cirra']);
    assert.equal((await set([lost, 'drafts/game/none.png'], [])).status, 400);
    assert.deepEqual((await who())[lost], ['Cirra'], '有一张不对就都不改');
    assert.equal((await set([], [])).status, 400);
    assert.equal((await set(none, ['nobody'])).status, 400);
    assert.equal((await set('characters/Cirra/refs/cirra_shared_portrait-front.png', [])).status, 400, '只能改草稿');

    // 存进角色：复制进造型，草稿留着、标上收到哪；再存一次不存第二份
    const card = () => JSON.parse(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'));
    const n = card().refs.length, save = () => srv.api('POST', '/api/characters/Cirra/refs/from-drafts', { file: none, look: 'daily', view: '', note: '雨里' });
    const r = await save();
    assert.equal(r.status, 200, r.text);
    assert.equal(card().refs.length, n + 1);
    assert.equal(card().refs.at(-1).look, 'daily');
    assert.ok(fs.existsSync(path.join(srv.data, none)));
    assert.equal((await save()).json.duplicate, true);
    assert.equal(card().refs.length, n + 1);
    const it = (await srv.api('GET', '/api/drafts')).json.groups.flatMap(g => g.items).find(x => x.file === none);
    assert.deepEqual(it.savedTo, [`characters/Cirra/${r.json.file}`]);
  } finally { await srv.stop(); }
});

// 别的项目调出图命令时，参考图在那边的文件夹里：照记下的路径显示，不收页面给的路径
test('参考图在数据文件夹外面：详情里也显示小图，文件不在了只写名字', async () => {
  const srv = await startServer();
  let b = null;
  try {
    const out = path.join(tmp, '别的项目', '正面 1.png'), txt = path.join(tmp, '别的项目', 'secret.json');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(PNG, out); fs.writeFileSync(txt, '{}');
    const rel = putDraft(srv.data, 'game', '2026-12-02', '模型', { refs: [out, path.join(tmp, '别的项目', '没了.png'), txt, 'a/b.png'] });
    const model = rel.replace(/png$/, 'glb');
    fs.renameSync(path.join(srv.data, rel), path.join(srv.data, model));
    const { refs } = (await srv.api('GET', '/api/drafts')).json.groups[0].items[0];
    assert.deepEqual(refs.map(r => !!r.src), [true, true, false, false], '只有图片、写了完整路径的才给地址');
    const get = async u => (await fetch(srv.base + u)).status;
    assert.equal(await get(refs[0].src), 200);
    assert.equal(await get(refs[0].src.replace('draft-ref', 'draft-thumb')), 200);
    assert.equal(await get(refs[1].src), 404);
    for (const i of [2, 3, 9]) assert.equal(await get(refs[0].src.replace('/0/', `/${i}/`)), 404, '不是图片、相对路径、没有这一张都不给');
    assert.equal(await get('/draft-ref/0/' + encodeURIComponent('drafts/../characters/Cirra/character.json')), 404);
    if (!chromium) return;
    b = await chromium.launch();
    const p = await b.newPage(), errors = [];
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/drafts');
    await p.waitForSelector('figure[data-draft]');
    await p.evaluate(f => draftInfo(f), model);
    await p.waitForFunction(() => document.querySelector('.draft-info [data-refnames]')?.textContent.includes('没了.png（文件已不在）'));
    assert.deepEqual(await p.$$eval('.draft-info .refs figcaption', x => x.map(e => e.textContent)), ['图1 · 正面 1.png']);
    assert.ok(await p.$eval('.draft-info .refs img', x => x.complete && x.naturalWidth > 0));
    await p.click('.draft-info .refs img');
    await p.waitForFunction(() => document.querySelector('#viewer-layer[open] img.big')?.naturalWidth > 0);
    assert.deepEqual(errors, []);
  } finally { await b?.close(); await srv.stop(); }
});

test('页面：角色页列出画这个角色的草稿，点「存进…」存进造型，挪到「已收进」', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const srv = await startServer({ RECIPE_JIMENG_MODELS: path.join(tmp, 'none.json') });
  const b = await chromium.launch();
  try {
    const mine = putDraft(srv.data, 'game', '2026-12-02', 'mine', { characters: ['Cirra'] });
    putDraft(srv.data, 'game', '2026-12-01', 'other');
    const p = await b.newPage(), errors = [];
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/character/Cirra');
    await p.waitForSelector('#sec-drafts figure');
    assert.deepEqual(await p.$$eval('#sec-drafts figure', fs => fs.map(f => f.dataset.draft)), [mine], '只列画这个角色的');
    await p.click('#sec-drafts [data-draftchar]');
    await p.selectOption('dialog[open] [name=look]', 'daily');
    await p.click('dialog[open] button[value=ok]');
    await p.waitForSelector('#sec-drafts .draft-done');
    assert.match(await p.textContent('#sec-drafts'), /暂无待挑选的 Cirra 作品[^]*已收入的 1 张/);
    const card = JSON.parse(fs.readFileSync(path.join(srv.data, 'characters', 'Cirra', 'character.json'), 'utf8'));
    assert.equal(card.refs.at(-1).look, 'daily');
    // 草稿页多选：只看没指定角色的，全选，一次指定
    await p.goto(srv.base + '/#/drafts');
    await p.click('[data-draftsel=on]');
    await p.click('[data-facet=who][data-v="-"]');
    assert.equal(await p.locator('figure[data-draft]').count(), 1);
    assert.ok(await p.isDisabled('[data-draftwhoall]'));
    await p.click('figure[data-draft] img');
    assert.equal(await p.textContent('[data-draftcount]'), '已选 1 张', '点图是勾选，不放大');
    await p.click('[data-draftwhoall]');
    await p.check('dialog[open] [name=who]');
    await p.click('dialog[open] button[value=ok]');
    await p.waitForSelector('text=没有符合筛选条件的作品');
    await p.click('[data-draftsel=off]');
    await p.click('.works-bar [data-worksclear]');
    assert.equal(await p.locator('figure[data-draft]').count(), 2);
    assert.deepEqual(errors, []);
  } finally { await b.close(); await srv.stop(); }
});

test('页面：顶栏有「作品」，drafts.js 加进了 index.html，演示版给 /api/drafts 一个空的回答', () => {
  const html = fs.readFileSync(path.join(ROOT, 'app', 'public', 'index.html'), 'utf8');
  assert.match(html, /href="#\/drafts"/);
  assert.match(html, /<script src="drafts.js"><\/script>/);
  const js = pageJs();
  assert.match(js, /'\/api\/drafts': \{ groups: \[\]/, 'DEMO_STUBS 里有草稿');
  assert.match(js, /kind === 'drafts'\) pageDrafts\(\)/);
  assert.ok(!/\/quick\//.test(js.replace(/\?quick=1/g, '')), '页面不再从 /quick/ 读图');
});

test('弃用：记原因、谁标的，文件不动；有一张找不到就都不改；恢复后没有这一项', () => {
  const data = copyData('discard-data'), a = putDraft(data, 'game', '2026-12-01', 'a'), c = putDraft(data, 'game', '2026-12-01', 'c');
  const item = rel => listDrafts(data).groups.flatMap(g => g.items).find(i => i.file === rel);
  assert.equal(item(a).discarded, null);
  assert.throws(() => setDiscarded(data, [a, 'drafts/game/2026-12-01/none.png'], { reason: 'x' }), /找不到/);
  assert.equal(item(a).discarded, null, '都没改');
  assert.throws(() => setDiscarded(data, ['drafts/../characters/x.png']), /找不到/);
  setDiscarded(data, [a, c], { reason: ' 多一根手指 ', by: 'game' });
  assert.deepEqual([item(a).discarded.reason, item(a).discarded.by, item(a).prompt], ['多一根手指', 'game', '提示词 a']);
  assert.ok(fs.existsSync(path.join(data, a)));
  setDiscarded(data, [a], { on: false });
  assert.equal(item(a).discarded, null);
  assert.ok(item(c).discarded);
});

test('「其他」：不足 5 件又没起名、没合并的来源，和没写来源的；全是这样就不收', () => {
  const data = copyData('minor-data'), minor = () => Object.fromEntries(listDrafts(data).groups.map(g => [g.id, !!g.minor]));
  putDraft(data, 'small', '2026-12-01', 's');
  assert.deepEqual(minor(), { small: false }, '只有零散的：照常列');
  for (let i = 0; i < 5; i++) putDraft(data, 'big', '2026-12-01', 'b' + i);
  for (let i = 0; i < 6; i++) putDraft(data, UNGROUPED, '2026-12-01', 'u' + i);
  putDraft(data, 'named', '2026-12-01', 'n');
  fs.writeFileSync(path.join(data, 'drafts', 'sources.json'), JSON.stringify({ sources: { named: { name: '有名字的' } } }));
  assert.deepEqual(minor(), { small: true, big: false, [UNGROUPED]: true, named: false });
  assert.equal(knownSource(data, '有名字的'), 'named', '显示名认得出');
  assert.equal(knownSource(data, 'big'), 'big');
  assert.equal(knownSource(data, '新的'), '新的');
});

test('没写 --from：git 仓库里（子文件夹、worktree）用仓库名，不在仓库里用当前目录名', { skip: spawnSync('git', ['--version']).status !== 0 && '没装 git' }, () => {
  const repo = path.join(tmp, 'my-repo'), sub = path.join(repo, 'a', 'b'), wt = path.join(tmp, 'wt-task'), plain = path.join(tmp, 'plain');
  for (const d of [sub, plain]) fs.mkdirSync(d, { recursive: true });
  const git = (...a) => assert.equal(spawnSync('git', a, { cwd: repo }).status, 0, a.join(' '));
  git('init', '-q'); git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'x'); git('worktree', 'add', '-q', wt);
  assert.deepEqual([repo, sub, wt, plain].map(projectName), ['my-repo', 'my-repo', 'my-repo', 'plain']);
});

test('出图命令：--projects 列项目，--discard 要写原因、记谁标的，--restore 恢复', () => {
  const data = copyData('cmd-discard'), a = putDraft(data, 'game', '2026-12-01', 'a');
  const run = (...args) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args, '--json'], { encoding: 'utf8', cwd: ROOT, env: { ...process.env, RECIPE_DATA: data, RECIPE_QUICK: path.join(tmp, 'cd-quick') } }); return { status: r.status, out: JSON.parse(r.stdout.trim().split('\n').pop()) }; };
  assert.deepEqual(run('--projects').out.projects.map(p => [p.from, p.count]), [['game', 1]]);
  const none = run('--discard', path.join(data, a));
  assert.equal(none.status, 1); assert.match(none.out.error, /--reason/);
  assert.equal(run('--discard', path.join(data, a), '--reason', '缺一只手', '--from', 'game').status, 0);
  const d = () => listDrafts(data).groups[0].items[0].discarded;
  assert.deepEqual([d().reason, d().by], ['缺一只手', 'game']);
  assert.equal(run('--restore', a).status, 0, 'drafts/… 的写法也行');
  assert.equal(d(), null);
  assert.equal(run('--discard', PNG, '--reason', 'x').status, 1, '不是作品里的不动');
});

test('页面：同一批合成一格、弃用和恢复、按项目先看封面、搜索', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const srv = await startServer();
  const b = await chromium.launch();
  try {
    for (let i = 0; i < 5; i++) putDraft(srv.data, 'game', '2026-12-02', 'g' + i, { prompt: i < 3 ? '同一段' : '单独 ' + i, createdAt: `2026-12-02T10:0${i}:00.000Z` });
    putDraft(srv.data, 'tiny', '2026-12-01', 't1');
    const p = await b.newPage(), errors = [], cells = () => p.locator('figure[data-draft]').count();
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/drafts');
    await p.waitForSelector('figure[data-draft]');
    assert.equal(await cells(), 4, '三张同一段提示词的合成一格');
    assert.equal(await p.textContent('.works-n'), '3 张');
    // 详情里翻一批、弃用一张
    await p.click('.works-cell.stack .works-img');
    await p.waitForSelector('dialog[open] .info-strip');
    assert.equal(await p.locator('.info-strip [data-same]').count(), 3);
    await p.click('dialog[open] [data-toggle]');
    await p.waitForFunction(() => document.querySelectorAll('dialog[open] .info-strip [data-same]').length === 2);
    assert.match(await p.textContent('dialog[open]'), /另有 1 张已弃用/);
    await p.click('dialog[open] [data-close]');
    assert.equal(await p.textContent('.works-n'), '2 张');
    await p.click('[data-worksbad]');
    assert.equal(await cells(), 1);
    await p.hover('figure[data-draft]');
    await p.click('[data-discard=off]');
    await p.waitForFunction(() => document.querySelector('.works-n')?.textContent === '3 张');
    assert.equal(await p.locator('[data-worksbad]').count(), 0, '没有弃用的就不显示这一项');
    // 按项目
    await p.click('[data-worksview=proj]');
    assert.deepEqual(await p.$$eval('.proj-card b', l => l.map(e => e.textContent)), ['game', '其他']);
    await p.click('[data-projopen="*other"]');
    assert.equal(await cells(), 1);
    await p.click('[data-projback]');
    await p.click('[data-projopen=game]');
    assert.equal(await cells(), 3);
    // 搜索不丢焦点，刷新后记得看的是哪种
    await p.fill('[data-worksq]', '单独');
    assert.equal(await cells(), 2);
    assert.ok(await p.evaluate(() => document.activeElement.matches('[data-worksq]')));
    await p.reload();
    await p.waitForSelector('.proj-card');
    assert.deepEqual(errors, []);
  } finally { await b.close(); await srv.stop(); }
});
