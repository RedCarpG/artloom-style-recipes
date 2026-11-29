// 「问 AI」的撤销：只把 AI 那一句改过的地方改回去，别的保留。
// 以前是把整个文件写回 AI 说话前的样子，用户在那之后（或 AI 说话期间）打的分、写的评价会一起没掉。
//
// 按 JSON 的位置比：before（AI 说话前）→ after（AI 说完）里变了的位置算 AI 的改动；
// 其中 AI 说话期间用户在页面上改过的位置（userEdits）不算 AI 的。
// 对 AI 改过的每个位置：现在的值还是 AI 写的那样 → 改回 before；已经被改成别的了 → 不动，记成冲突。

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// a 和 b 不一样的位置：[['runs', 3, 'aiScore'], …]。数组长度变了就把整个数组当一处
export function changedPaths(a, b, at = []) {
  if (same(a, b)) return [];
  if (isObj(a) && isObj(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => changedPaths(a[k], b[k], [...at, k]));
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.flatMap((x, i) => changedPaths(x, b[i], [...at, i]));
  return [at];
}

const MISSING = Symbol('missing');
function get(v, p) {
  for (const k of p) { if (v === null || typeof v !== 'object' || !(k in v)) return MISSING; v = v[k]; }
  return v;
}
// 改 p 处的值；上一层不在了就改不了，返回 false
function put(root, p, val) {
  if (!p.length) return false;
  const parent = get(root, p.slice(0, -1));
  if (parent === MISSING || parent === null || typeof parent !== 'object') return false;
  const k = p.at(-1);
  if (val === MISSING) { if (Array.isArray(parent)) return false; delete parent[k]; }
  else parent[k] = val;
  return true;
}
const overlaps = (a, b) => a.slice(0, b.length).every((k, i) => k === b[i]) || b.slice(0, a.length).every((k, i) => k === a[i]);
const show = p => p.join('.') || '（整个文件）';

// 返回 { value: 撤销后的内容, reverted: 改回去了几处, conflicts: ['runs.3.aiScore', …] }
export function revertJson(before, after, current, userEdits = []) {
  const value = structuredClone(current);
  const userPaths = userEdits.flatMap(e => changedPaths(e.prev, e.next));
  const aiPaths = changedPaths(before, after).filter(p => !userPaths.some(u => overlaps(p, u)));
  let reverted = 0;
  const conflicts = [];
  for (const p of aiPaths) {
    const want = get(before, p), wrote = get(after, p), now = get(value, p);
    if (!(now === wrote || same(now, wrote))) { conflicts.push(show(p)); continue; }
    if (!p.length) return { value: structuredClone(before), reverted: 1, conflicts };
    if (put(value, p, want)) reverted++; else conflicts.push(show(p));
  }
  return { value, reverted, conflicts };
}
