import test from 'node:test';
import assert from 'node:assert/strict';
import { readingRange, readingRangeSummary } from '../src/wechat-range.js';
const data=['2025-12-31','2026-01-01','2026-02-01'].map(day=>({day}));
test('custom ranges include both boundaries across years and months',()=>{
 assert.deepEqual(readingRange(data,'custom','2025-12-31','2026-01-01').days,data.slice(0,2));
 assert.deepEqual(readingRange(data,0).days,data);
 assert.equal(readingRange(data,'custom','2024-01-01','2024-12-31').days.length,0);
 assert.ok(readingRange(data,'custom','2026-02-01','2026-01-01').error);
 assert.ok(readingRange(data,'custom','','2026-01-01').error);
 assert.ok(readingRange(data,'custom','2026-02-30','2026-03-01').error);
});
test('shortcuts use latest data date and cumulative summary never adds daily totals',()=>{
 assert.deepEqual(readingRange(data,30).days,[data[2]]);
 assert.deepEqual(readingRange(data,90).days,data);
 const points=[{value:10},{value:12}];
 assert.equal(readingRangeSummary(points,'daily'),22);
 assert.equal(readingRangeSummary(points,'cumulative'),12);
 assert.equal(readingRangeSummary([],'daily'),null);
});
