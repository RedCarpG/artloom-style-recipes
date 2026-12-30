// 「问 AI」接着聊的会话在 AI 那边找不到了（数据文件夹搬过家，Claude Code 按路径存会话记录）：
// 自动清掉会话 id、开新会话把这句重发一次，前面聊的做成摘要带上，回复里说一声；别的 error_during_execution 给中文说明和原因
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { FIXTURE } from './helpers.mjs';

const SKIP = process.platform === 'win32' && '假的 claude / codex 是 shebang 脚本，Windows 上跑不了';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-resume-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const CTX = 'character:Cirra';

// 假的 claude：带 --resume gone-… 就照真的那样报 No conversation found（result 的 errors + stderr，退出码 1）；
// 话里有「坏掉」就报别的 error_during_execution；否则开新会话 new-1，回一句
const fakeDir = fs.mkdtempSync(path.join(tmp, 'fake-'));
const calls = path.join(fakeDir, 'calls.jsonl');
const claude = path.join(fakeDir, 'claude');
fs.writeFileSync(claude, `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('auth')) { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
let input = ''; process.stdin.on('data', c => input += c); process.stdin.on('end', () => {
  const text = JSON.parse(input).message.content[0].text;
  const r = args.indexOf('--resume'), resume = r >= 0 ? args[r + 1] : null;
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ who: 'claude', resume, text }) + '\\n');
  const out = o => console.log(JSON.stringify(o));
  if (resume && resume.startsWith('gone-')) {
    const msg = 'No conversation found with session ID: ' + resume;
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: resume, total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0 }, errors: [msg] });
    console.error(msg); process.exit(1);
  }
  if (text.includes('坏掉')) {
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, session_id: 'new-1', errors: ['磁盘写满了'] });
    process.exit(1);
  }
  out({ type: 'system', subtype: 'init', session_id: 'new-1', tools: ['Read'] });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: text.includes('先问我') ? '打算换图2，可以吗？\\n\\n【等同意】' : '接上了' } } });
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, session_id: 'new-1', usage: { input_tokens: 10, output_tokens: 3 }, total_cost_usd: 0 });
});
`);
// 假的 codex：exec resume gone-… 照真的那样在 stderr 报 no rollout found、退出码 1；否则开新会话 codex-new
const codex = path.join(fakeDir, 'codex');
fs.writeFileSync(codex, `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
let input = ''; process.stdin.on('data', c => input += c); process.stdin.on('end', () => {
  const resume = args[1] === 'resume' ? args[2] : null;
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ who: 'codex', resume, text: input }) + '\\n');
  if (resume && resume.startsWith('gone-')) {
    console.error('Error: thread/resume: thread/resume failed: no rollout found for thread id ' + resume + ' (code -32600)');
    process.exit(1);
  }
  const out = o => console.log(JSON.stringify(o));
  out({ type: 'thread.started', thread_id: 'codex-new' });
  out({ type: 'item.completed', item: { type: 'agent_message', text: '接上了' } });
  out({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 3 } });
});
`);
fs.chmodSync(claude, 0o755); fs.chmodSync(codex, 0o755);

// chat.mjs 在导入时读 RECIPE_CODEX_HOME：先设好环境再导入
let createChat;
async function load() {
  Object.assign(process.env, { CLAUDE_BIN: claude, CODEX_BIN: codex, RECIPE_CODEX_HOME: path.join(tmp, 'codex-home') });
  createChat ||= (await import('../app/chat.mjs')).createChat;
  return createChat;
}

// 数据文件夹的临时拷贝，.chat/history.json 里这一页存着一个找不到的会话 id 和前面聊过的两句
function dataWith(thread) {
  const data = fs.mkdtempSync(path.join(tmp, 'data-'));
  fs.cpSync(FIXTURE, data, { recursive: true });
  fs.mkdirSync(path.join(data, '.chat'), { recursive: true });
  fs.writeFileSync(path.join(data, '.chat', 'history.json'), JSON.stringify({ threads: { [CTX]: {
    ctxTokens: 1000, lastAt: Date.now(),
    messages: [{ role: 'user', text: '她的头发什么颜色', turn: 'a' }, { role: 'assistant', text: '银蓝色，发梢偏白', tools: [], changed: [], turn: 'a' }],
    ...thread } } }));
  fs.rmSync(calls, { force: true });
  return data;
}

// 假的 res：收一行一个 JSON 的事件，end 了就结束
function say(chat, text, opts) {
  return new Promise(resolve => {
    let out = '';
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false, destroyed: false, writeHead() {}, write(s) { out += s; },
      end() { this.writableEnded = true; resolve(out.trim().split('\n').filter(Boolean).map(l => JSON.parse(l))); },
    });
    chat.send(CTX, text, res, null, opts);
  });
}
const readCalls = () => fs.readFileSync(calls, 'utf8').trim().split('\n').map(l => JSON.parse(l));
const historyOf = data => JSON.parse(fs.readFileSync(path.join(data, '.chat', 'history.json'), 'utf8')).threads[CTX];
const cardsOf = data => () => ({ characters: [{ id: 'Cirra', name: 'Cirra' }], styles: [], recipes: [], dataDir: data });

test('Claude：会话找不到 → 自动开新会话重发一次，带上前面聊的摘要，回复里说一声，会话 id 换成新的', { skip: SKIP }, async () => {
  const data = dataWith({ sessionId: 'gone-old', provider: 'claude' });
  const chat = (await load())({ DATA: data, readCards: cardsOf(data) });
  const ev = await say(chat, '再说一次');
  const done = ev.find(e => e.type === 'done');
  assert.ok(done, JSON.stringify(ev));
  assert.ok(!done.error, done.error);
  assert.ok(ev.some(e => e.type === 'tool' && e.text === '上次的对话接不上了，已经重新开始（前面聊的只带了摘要）'), JSON.stringify(ev));
  assert.equal(ev.filter(e => e.type === 'text').map(e => e.text).join(''), '接上了');
  const c = readCalls();
  assert.equal(c.length, 2, '只重发一次');
  assert.equal(c[0].resume, 'gone-old');
  assert.equal(c[1].resume, null, '第二次不带 --resume');
  assert.match(c[1].text, /银蓝色，发梢偏白/, '前面聊的带过去了');
  assert.match(c[1].text, /用户现在说：再说一次/);
  assert.doesNotMatch(c[1].text, /用户：再说一次/, '这一句不重复放进摘要');
  const h = historyOf(data);
  assert.equal(h.sessionId, 'new-1');
  const reply = h.messages.at(-1);
  assert.equal(reply.role, 'assistant');
  assert.ok(reply.tools.includes('上次的对话接不上了，已经重新开始（前面聊的只带了摘要）'));
  assert.ok(!reply.error, reply.error);
  // 下一句接着新会话聊
  const ev2 = await say(chat, '好的');
  assert.ok(!ev2.find(e => e.type === 'done').error);
  assert.equal(readCalls().at(-1).resume, 'new-1');
});

test('Claude：别的 error_during_execution 给中文说明和具体原因，不只显示英文代号', { skip: SKIP }, async () => {
  const data = dataWith({ sessionId: null });
  const chat = (await load())({ DATA: data, readCards: cardsOf(data) });
  const done = (await say(chat, '坏掉吧')).find(e => e.type === 'done');
  assert.match(done.error, /出现错误/);
  assert.match(done.error, /磁盘写满了/);
  assert.doesNotMatch(done.error, /error_during_execution/);
  assert.equal(readCalls().length, 1, '不是会话找不到：不重发');
});

test('Codex：resume 的会话找不到（no rollout found）→ 一样自动重开，带上摘要和规矩', { skip: SKIP }, async () => {
  const data = dataWith({ sessionId: 'gone-codex', provider: 'codex' });
  const chat = (await load())({ DATA: data, readCards: cardsOf(data) });
  const ev = await say(chat, '再说一次', { provider: 'codex' });
  const done = ev.find(e => e.type === 'done');
  assert.ok(done && !done.error, JSON.stringify(ev));
  assert.ok(ev.some(e => e.type === 'tool' && /接不上了/.test(e.text)));
  const c = readCalls();
  assert.deepEqual(c.map(x => x.resume), ['gone-codex', null]);
  assert.match(c[1].text, /以上是 ArtLoom 的规矩/, '新会话要带系统提示词');
  assert.match(c[1].text, /银蓝色，发梢偏白/);
  assert.equal(historyOf(data).sessionId, 'codex-new');
});

test('AI 等用户点头：末尾的「【等同意】」换成 ask 标记（页面给「同意」按钮），不留在文字和对话记录里；没写就没有', { skip: SKIP }, async () => {
  const data = dataWith({ sessionId: null });
  const chat = (await load())({ DATA: data, readCards: cardsOf(data) });
  const done = (await say(chat, '先问我')).find(e => e.type === 'done');
  assert.equal(done.ask, true);
  const m = historyOf(data).messages.at(-1);
  assert.equal(m.ask, true);
  assert.equal(m.text, '打算换图2，可以吗？');
  const plain = (await say(chat, '再说一次')).find(e => e.type === 'done');
  assert.equal(plain.ask, undefined);
});
