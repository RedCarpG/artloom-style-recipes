// 「问 AI」的撤销：只把 AI 那一句改过的地方改回去，别的保留。
// 以前是把整个文件写回 AI 说话前的样子，用户在那之后（或 AI 说话期间）打的分、写的评价会一起没掉。
//
// 按 JSON 的位置比：before（AI 说话前）→ after（AI 说完）里变了的位置算 AI 的改动；
// 其中 AI 说话期间用户在页面上改过的位置（userEdits）不算 AI 的。
// 对 AI 改过的每个位置：现在的值还是 AI 写的那样 → 改回 before；已经被改成别的了 → 不动，记成冲突。

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 每项都有各不相同的 id 的数组（出图记录、版本）按 id 对，位置写成 '@r12'：中间加了、删了别的项也认得出是哪一项
const idsOf = a => { const ids = a.map(x => isObj(x) && typeof x.id === 'string' && x.id ? '@' + x.id : null); return ids.includes(null) || new Set(ids).size < ids.length ? null : ids; };

// a 和 b 不一样的位置：[['runs', '@r3', 'aiScore'], …]。没有 id 的数组长度变了、有 id 的换了顺序，就把整个数组当一处
export function changedPaths(a, b, at = []) {
  if (same(a, b)) return [];
  if (isObj(a) && isObj(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => changedPaths(a[k], b[k], [...at, k]));
  if (Array.isArray(a) && Array.isArray(b)) {
    const ia = idsOf(a), ib = idsOf(b);
    if (ia && ib && same(ia.filter(k => ib.includes(k)), ib.filter(k => ia.includes(k))))
      return [...new Set([...ia, ...ib])].flatMap(k => changedPaths(a[ia.indexOf(k)], b[ib.indexOf(k)], [...at, k]));
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.flatMap((x, i) => changedPaths(x, b[i], [...at, i]));
  return [at];
}

const MISSING = Symbol('missing');
// 按 id 的位置换成现在的下标，没有这一项是 -1
const keyIn = (v, k) => Array.isArray(v) && typeof k === 'string' ? v.findIndex(x => isObj(x) && '@' + x.id === k) : k;
function get(v, p) {
  for (const s of p) { const k = keyIn(v, s); if (v === null || typeof v !== 'object' || !(k in v)) return MISSING; v = v[k]; }
  return v;
}
// 改 p 处的值；上一层不在了就改不了，返回 false。before：AI 说话前的内容，被 AI 删掉的那一项按它放回原来的位置
function put(root, p, val, before) {
  if (!p.length) return false;
  const parent = get(root, p.slice(0, -1));
  if (parent === MISSING || parent === null || typeof parent !== 'object') return false;
  let k = p.at(-1);
  if (Array.isArray(parent) && typeof k === 'string') {
    const i = keyIn(parent, k);
    if (val === MISSING) { if (i < 0) return false; parent.splice(i, 1); return true; }
    if (i < 0) {
      const old = get(before, p.slice(0, -1)), prev = old.slice(0, keyIn(old, k)).reverse().map(x => keyIn(parent, '@' + x.id)).find(n => n >= 0);
      parent.splice(prev === undefined ? 0 : prev + 1, 0, structuredClone(val));
      return true;
    }
    k = i;
  }
  if (val === MISSING) { if (Array.isArray(parent)) return false; delete parent[k]; }
  else parent[k] = val;
  return true;
}
const overlaps = (a, b) => a.slice(0, b.length).every((k, i) => k === b[i]) || b.slice(0, a.length).every((k, i) => k === a[i]);
const show = p => p.map(k => String(k).replace(/^@/, '')).join('.') || '（整个文件）';

// AI 那一句改过的位置（期间用户在页面上改的不算）。空的 = 这个文件只有用户改过
export function aiChanges(before, after, userEdits = []) {
  const userPaths = userEdits.flatMap(e => changedPaths(e.prev, e.next));
  return changedPaths(before, after).filter(p => !userPaths.some(u => overlaps(p, u)));
}

// 返回 { value: 撤销后的内容, reverted: 改回去了几处, conflicts: ['runs.r3.aiScore', …] }
export function revertJson(before, after, current, userEdits = []) {
  const value = structuredClone(current);
  const aiPaths = aiChanges(before, after, userEdits);
  let reverted = 0;
  const conflicts = [];
  for (const p of aiPaths) {
    const want = get(before, p), wrote = get(after, p), now = get(value, p);
    if (!(now === wrote || same(now, wrote))) { conflicts.push(show(p)); continue; }
    if (!p.length) return { value: structuredClone(before), reverted: 1, conflicts };
    if (put(value, p, want, before)) reverted++; else conflicts.push(show(p));
  }
  return { value, reverted, conflicts };
}
