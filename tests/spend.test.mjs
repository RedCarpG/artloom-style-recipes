// 花费记录（app/spend.mjs、模型页「花费记录」）：按月、按服务加；实际扣费优先，没有用报价；本机的、报价的、失败的不算
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spendByMonth } from '../app/spend.mjs';
import { startServer } from './helpers.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* 没装 playwright */ }
const api = (o = {}) => ({ engine: 'api', provider: 'hub', providerName: '示例', known: true, total: 0.05, currency: 'USD', ...o });
const now = new Date(), at = new Date(now.getFullYear(), now.getMonth(), 1, 12).toISOString(), old = new Date(now.getFullYear(), now.getMonth() - 1, 15, 12).toISOString();
const ROWS = [
  { at, status: 'quote', model: 'hub:a', quote: api(), resume: 'r1' },
  { at, status: 'done', model: 'hub:a', quote: api(), resume: 'r1', cost: { amount: 0.03, currency: 'USD' } },
  { at, status: 'done', model: 'hub:a', quote: api(), resume: 'r1', cost: { amount: 0.03, currency: 'USD' } }, // 同一份报价
  { at, status: 'done', model: 'hub:a', quote: api(), resume: 'r2' },
  { at, status: 'done', model: 'hub:b', quote: api({ known: false, total: undefined }), resume: 'r3' },
  { at, status: 'failed', model: 'hub:a', quote: api(), resume: 'r4' },
  { at, status: 'done', model: 'qwen', quote: undefined },
  { at, status: 'done', model: 'jimeng', jimengModel: 'seedream_5.5', credits: 8, resume: 's1' },
  { at: old, status: 'done', model: 'ark:x', quote: api({ providerName: '火山方舟', currency: 'CNY', total: 0.2 }), resume: 'r5' },
  null, { status: 'done' },
];

test('按月、按服务加起来', () => {
  const [a, b] = spendByMonth(ROWS);
  assert.deepEqual(a.services, [
    { service: '示例', count: 3, unknown: 1, sums: [{ unit: 'USD', amount: 0.08, estimated: true }] },
    { service: '即梦', count: 1, unknown: 0, sums: [{ unit: '积分', amount: 8, estimated: true }] },
  ]);
  assert.deepEqual(b.services, [{ service: '火山方舟', count: 1, unknown: 0, sums: [{ unit: 'CNY', amount: 0.2, estimated: true }] }]);
  assert.deepEqual(spendByMonth([]), []);
});

test('页面：模型页「花费记录」标题旁写本月合计，展开看每家', { skip: chromium ? false : '没装 playwright，跳过页面测试' }, async () => {
  const srv = await startServer({}), b = await chromium.launch();
  try {
    fs.mkdirSync(path.join(srv.data, 'drafts'), { recursive: true });
    const p = await b.newPage(), errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(srv.base + '/#/models');
    await p.waitForFunction(() => /暂无花费/.test(document.getElementById('spend')?.textContent));
    fs.writeFileSync(path.join(srv.data, 'drafts', 'log.jsonl'), ROWS.map(r => JSON.stringify(r)).join('\n') + '\n坏的一行\n');
    await p.reload();
    await p.waitForFunction(() => /本月 约 \$0\.08 \+ 约 8 积分/.test(document.querySelector('[data-mlsum=spend]')?.textContent));
    await p.click('[data-mlsec=spend] .panel-toggle');
    const text = await p.locator('#spend').innerText();
    assert.match(text, /示例/); assert.match(text, /3 次，其中 1 次金额未知/); assert.match(text, /约 ¥0\.2/);
    assert.deepEqual(errors, []);
  } finally { await b.close(); await srv.stop(); }
});
