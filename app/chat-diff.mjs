// 「问 AI」改完文件后给页面看的「改了什么」：把改动前后的 JSON 变成几行 { what: 哪一处, a: 原来的字, b: 现在的字 }。
// 新写的一版和它依据的那一版（basedOn，没写就是前一版）比；别的地方直接比改动前后。都是纯函数；逐字标红标绿在页面上算（recipe-diff.js 的 textDiff）。
import { aiChanges } from './undo-merge.mjs';

const MAX_ROWS = 12, MAX_TEXT = 4000, MAX_TOTAL = 40000; // 存进对话记录，别让记录文件变得太大
const NAMES = {
  prompt: '提示词', negative: '负向提示词', summary: '说明', purpose: '用途', intent: '画面要求', settings: '设置', uploads: '参考图', extras: '可选段落', renders: '其他模型的提示词',
  name: '名字', alias: '别名', traits: '特征', pitfalls: '易错点', promptBlock: '角色描述', outfit: '服装', looks: '造型', ownStyle: '原图画风', refs: '参考图', note: '备注', notes: '评价',
  aspects: '风格要点', avoid: '不要出现', lessons: '经验', runs: '出图', versions: '版本', score: '评分', aiScore: 'AI 评分', aiNotes: 'AI 评语', status: '状态', target: '默认出图工具',
  palette: '色板', steps: '做法', changes: '改动说明', problem: '问题', fix: '改法', scope: '适用范围', verifiedOn: '验证过的模型', evidence: '依据', use: '用途', file: '文件', draw: '默认出法',
};
const QUIET = new Set(['date', 'analyzedRefs', 'refFolderNotes', 'cover']); // 记账用的，不列
const QUIET_IN_NEW = new Set([...QUIET, 'id', 'basedOn', 'summary', 'changes']); // 新的一版里：说明在标题上，改动说明就是这些差别

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
// 任何值 → 给人看的字
function textOf(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(textOf).filter(Boolean).join('\n');
  if (isObj(v)) return Object.entries(v).filter(([k]) => k !== 'id').map(([, x]) => textOf(x)).filter(Boolean).join(' · ');
  return String(v);
}
const cut = s => s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + '…' : s;
const itemName = x => isObj(x) ? [x.name, x.part, x.slot, x.label, x.model, x.id].find(s => typeof s === 'string' && s) : '';
// 沿着位置往下走：给出这一处的值，和读得懂的名字（['traits', 0, 'text'] →「特征 · 头发」）
function walk(root, p) {
  let v = root; const names = [];
  for (const k of p) {
    if (v === null || typeof v !== 'object') { v = undefined; break; }
    if (typeof k === 'string' && k[0] === '@' && Array.isArray(v)) { v = v.find(x => x?.id === k.slice(1)); names.push(itemName(v) || k.slice(1)); }
    else if (Array.isArray(v)) { v = v[k]; names.push(itemName(v) || ''); }
    else { v = v[k]; names.push(NAMES[k] || (k === 'text' ? '' : k)); }
  }
  return { v, names };
}
function rowsOf(a, b, paths) {
  return paths.map(p => {
    const x = walk(a, p), y = walk(b, p), names = (y.v === undefined ? x : y).names.filter(Boolean);
    // 版本、出图是一串里的一项：「版本 · v3 · 提示词」写成「v3 · 提示词」
    if (names.length > 1 && (p[0] === 'versions' || p[0] === 'runs')) names.shift();
    return { what: names.join(' · ') || '整个文件', a: cut(textOf(x.v)), b: cut(textOf(y.v)) };
  }).filter(r => r.a !== r.b);
}

// 一个文件：before 是 null 表示新建的。返回 { file, name, isNew?, version?: { id, base, summary }, rows, more? }；读不成 JSON 只给文件名
export function fileDiff(file, beforeText, afterText, edits = []) {
  let a = null, b, es;
  try { b = JSON.parse(afterText); if (beforeText != null) a = JSON.parse(beforeText); es = edits.map(e => ({ prev: JSON.parse(e.prev), next: JSON.parse(e.next) })); }
  catch { return { file, name: '', rows: [] }; }
  const out = { file, name: isObj(b) && typeof b.name === 'string' ? b.name : '', rows: [] };
  if (a == null) return { ...out, isNew: true };
  const rest = [];
  for (const p of aiChanges(a, b, es)) {
    if (QUIET.has(p.at(-1))) continue;
    const ver = p.length === 2 && p[0] === 'versions' && walk(a, p).v === undefined && walk(b, p).v;
    if (!ver) { rest.push(p); continue; }
    const vs = b.versions, i = vs.indexOf(ver), base = vs.find(x => x !== ver && x.id === ver.basedOn) || vs[i - 1];
    out.version = { id: ver.id, base: base?.id || '', summary: cut(textOf(ver.summary)) };
    if (base) out.rows.push(...rowsOf(base, ver, aiChanges(base, ver).filter(q => !QUIET_IN_NEW.has(q[0]))).sort((x, y) => (y.what === '提示词') - (x.what === '提示词')));
  }
  out.rows.push(...rowsOf(a, b, rest));
  return out;
}

// 这一句改的所有文件；行数、字数超了就截，more 记还有几处
export function chatDiffs(files, before, after, edits = {}) {
  let rows = 0, chars = 0;
  return files.filter(f => f in after).map(f => {
    const d = fileDiff(f, before[f] ?? null, after[f], edits[f]);
    const keep = d.rows.filter(r => rows < MAX_ROWS && (chars += r.a.length + r.b.length) <= MAX_TOTAL && ++rows);
    return { ...d, rows: keep, ...(keep.length < d.rows.length ? { more: d.rows.length - keep.length } : {}) };
  });
}
