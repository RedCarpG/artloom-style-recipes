// tools/draw.mjs 的离线部分：列模型、参数检查；即梦和 ComfyUI 真出图只能在本机试（花积分、要显卡）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
process.env.RECIPE_LISTENERS = path.join(os.tmpdir(), 'artloom-no-listeners'); // 别通知这台电脑上真登记过的软件

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'data');
// 本机设置（选了哪些模型）用临时文件，不读这台电脑自己的 app/settings.local.json
const SETTINGS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'draw-settings-'));
const settingsFile = models => { const f = path.join(SETTINGS_DIR, `s-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(f, JSON.stringify(models ? { models } : {})); return f; };
const ALL = settingsFile(null);
const drawWith = (settings, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, RECIPE_DATA: FIXTURE, RECIPE_SETTINGS: settings } });
const draw = (...args) => drawWith(ALL, ...args);
test.after(() => fs.rmSync(SETTINGS_DIR, { recursive: true, force: true }));

test('出图命令：--list 分本地模型、在线模型列出，即梦是在线的一项，没接出图命令的在线工具不能选', () => {
  const r = draw('--list');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /【在线模型】.*\r?\n\s+jimeng/);
  assert.match(r.stdout, /没接出图命令的在线工具.*Midjourney/);
  const mj = draw('一只猫', '--model', 'midjourney', '--ratio', '1:1');
  assert.equal(mj.status, 1);
  assert.match(mj.stderr, /Midjourney 还没接出图命令/);
});

test('出图命令：没写提示词、模型不存在、参考图不存在都直接报错，不去调即梦', () => {
  assert.equal(draw().status, 1);
  const bad = draw('一只猫', '--model', 'no-such-model', '--ratio', '1:1', '--json');
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout.trim().split('\n').pop()).ok, false);
  const noRef = draw('一只猫', '--model', 'jimeng', '--ratio', '1:1', '--ref', path.join(ROOT, 'no-such.png'));
  assert.equal(noRef.status, 1);
  assert.match(noRef.stderr, /找不到参考图/);
});

test('出图命令：模型和比例没有默认值，不写就停下，不会默认去花即梦的积分', () => {
  const noModel = draw('一只猫', '--ratio', '1:1');
  assert.equal(noModel.status, 1);
  assert.match(noModel.stderr, /--model/);
  const noRatio = draw('一只猫', '--model', 'jimeng');
  assert.equal(noRatio.status, 1);
  assert.match(noRatio.stderr, /--ratio/);
  assert.equal(draw('一只猫', '--model', 'jimeng', '--ratio', '宽').status, 1);
});

test('出图命令：只用这台电脑选了的模型（tools/setup.ps1 记的 models）', () => {
  const none = settingsFile([]);
  const r = drawWith(none, '一只猫', '--model', 'jimeng', '--ratio', '1:1');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /未启用「jimeng」/);
  assert.match(drawWith(none, '--list').stdout, /未启用的.*jimeng/);
  assert.match(drawWith(settingsFile(['jimeng']), '--list').stdout, /已启用的模型：\s+【在线模型】.*\r?\n\s+jimeng/);
});

test('出图命令：即梦报价时同一张参考图不重传、余额在后台和上传同时查、报价也记用了几秒', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draw-jimeng-'));
  try {
    const state = path.join(dir, 'state.json');
    const data = path.join(dir, 'data'); // 出图记录写进数据文件夹的 drafts/：用一份拷贝，不碰 fixture
    fs.cpSync(FIXTURE, data, { recursive: true });
    const env = { ...process.env, RECIPE_DATA: data, RECIPE_SETTINGS: ALL, RECIPE_QUICK: path.join(dir, 'quick'),
      RECIPE_JIMENG: path.join(ROOT, 'tests', 'fixtures', 'fake-dreamina.mjs'), FAKE_JIMENG_STATE: state };
    const refA = path.join(FIXTURE, 'characters', 'Cirra', 'refs', 'cirra_shared_portrait-front.png');
    const refB = path.join(FIXTURE, 'characters', 'Cirra', 'refs', '01-daily', 'cirra_daily_halfbody.png');
    const quote = (...refs) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'draw.mjs'), '一只猫', '--model', 'jimeng', '--ratio', '1:1', '--quote', '--json',
      ...refs.flatMap(f => ['--ref', f])], { encoding: 'utf8', env });
    const calls = () => fs.readFileSync(state, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const uploads = () => calls().filter(c => c.cmd === 'resource upload').length;

    const first = quote(refA, refB);
    assert.equal(first.status, 0, first.stderr);
    const res = JSON.parse(first.stdout.trim().split('\n').pop());
    assert.equal(res.quote.credits, 6);
    assert.equal(res.quote.balance, 100);
    assert.equal(uploads(), 2);
    // 余额查询在上传之前就开始了（后台跑），不是建完节点再查
    const auth = calls().find(c => c.cmd === 'auth account'), upload = calls().find(c => c.cmd === 'resource upload');
    assert.ok(auth.start < upload.end, '余额应该和上传同时查');

    // 再报一次价：两张都不重传
    const again = quote(refA, refB);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(uploads(), 2);
    assert.match(again.stderr, /2 张之前传过/);

    // 即梦那边清掉了 r1：建节点失败后全部重传，再建一次
    fs.writeFileSync(state + '.dropped', 'r1');
    const gone = quote(refA, refB);
    assert.equal(gone.status, 0, gone.stderr);
    assert.equal(uploads(), 4);
    assert.match(gone.stderr, /重新上传再试一次/);

    const log = fs.readFileSync(path.join(data, 'drafts', 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(log.length, 3);
    for (const e of log) { assert.equal(e.status, 'quote'); assert.equal(typeof e.seconds, 'number'); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 项目自己写的 skill（dreamina-canvas-cli 是 setup.ps1 装的第三方，不进 git，不比）
const OWN_SKILLS = ['quick-draw', 'recipes', 'character-design', 'local-models'];
const filesUnder = (dir, rel = '') => fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
  .flatMap(d => d.isDirectory() ? filesUnder(dir, path.join(rel, d.name)) : [path.join(rel, d.name).replace(/\\/g, '/')]).sort();

test('项目 skill：Claude Code（.claude）和 Codex（.agents）两份内容一样', () => {
  for (const name of OWN_SKILLS) {
    const a = path.join(ROOT, '.claude', 'skills', name), b = path.join(ROOT, '.agents', 'skills', name);
    assert.deepEqual(filesUnder(b), filesUnder(a), `${name} 两份的文件不一样`);
    for (const f of filesUnder(a)) {
      const read = d => fs.readFileSync(path.join(d, f), 'utf8').replace(/\r\n/g, '\n');
      assert.equal(read(b), read(a), `${name}/${f} 两份内容不一样`);
    }
  }
});

test('项目 skill：「问 AI」读的 recipes 在，里面提到的 references/ 都找得到', async () => {
  const { SKILLS } = await import('../app/chat.mjs');
  for (const name of ['recipes', 'character-design']) {
    const dir = path.join(SKILLS, name);
    const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    for (const [, ref] of text.matchAll(/`references\/([\w.-]+\.md)`/g)) {
      // 两份互相指着对方的 references（character-design 用 recipes 的 schema.md，recipes 指向 character-design 的 operations.md）
      const ok = ['recipes', 'character-design'].some(n => fs.existsSync(path.join(SKILLS, n, 'references', ref)));
      assert.ok(ok, `${name} 提到的 references/${ref} 找不到`);
    }
  }
});
