// 花费汇总：从出图记录（drafts/log.jsonl）按月、按服务加起来。只看本机记录里做成了的单子：
// 有实际扣费的用实际的，没有的用报价（估的）；报价里也没有价钱的只数次数。以各服务的账单为准。
const monthOf = at => { const t = new Date(at); return isNaN(t) ? '' : `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`; };
const r4 = n => Math.round(n * 1e4) / 1e4;

// 一单花了多少 → { service, unit（USD、CNY、积分……）, amount, estimated } ；免费的返回 null；amount 是 null = 不知道
export function spendOf(e) {
  const q = e.quote || {};
  if (e.model === 'jimeng' || q.engine === 'jimeng' || e.jimengModel) {
    const n = e.credits ?? q.credits ?? null;
    return { service: '即梦', unit: '积分', amount: n, estimated: true };
  }
  if (q.engine !== 'api' && !e.cost) return null; // 本机模型
  const service = q.providerName || q.provider || String(e.model || '').split(':')[0];
  if (e.cost?.amount != null) return { service, unit: e.cost.currency || 'USD', amount: Number(e.cost.amount), estimated: false };
  return { service, unit: q.currency || 'USD', amount: q.known ? Number(q.total) : null, estimated: true };
}
// → [{ month: '2026-12', services: [{ service, count, unknown, sums: [{ unit, amount, estimated }] }] }]，新的月份在前
export function spendByMonth(rows, { months = 6 } = {}) {
  const by = new Map(), seen = new Set();
  for (const e of rows) {
    if (e?.status !== 'done') continue;
    const s = spendOf(e), month = monthOf(e.at);
    if (!s || !month) continue;
    if (e.resume) { if (seen.has(e.resume)) continue; seen.add(e.resume); } // 一份报价只算一次
    if (!by.has(month)) by.set(month, new Map());
    const m = by.get(month);
    if (!m.has(s.service)) m.set(s.service, { service: s.service, count: 0, unknown: 0, sums: new Map() });
    const x = m.get(s.service);
    x.count++;
    if (s.amount == null || !Number.isFinite(s.amount)) { x.unknown++; continue; }
    const sum = x.sums.get(s.unit) || { unit: s.unit, amount: 0, estimated: false };
    sum.amount = r4(sum.amount + s.amount); sum.estimated ||= s.estimated;
    x.sums.set(s.unit, sum);
  }
  return [...by].sort(([a], [b]) => b.localeCompare(a)).slice(0, months)
    .map(([month, m]) => ({ month, services: [...m.values()].map(x => ({ ...x, sums: [...x.sums.values()] })).sort((a, b) => b.count - a.count) }));
}
