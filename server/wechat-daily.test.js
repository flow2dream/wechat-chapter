import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateWechatDays } from './wechat-daily.js';
const record = (id, time, value, period = null, extra = {}) => ({ contentId: id, title: '真实文章', pageType: 'published', capturedAt: time, metrics: [{ name: '阅读次数', value, period }], ...extra });
test('daily totals keep latest per article/day and never add repeated snapshots', () => {
  const result = aggregateWechatDays([
    record('a', '2026-11-02T01:00:00Z', 4, 'day:2026-11-01'),
    record('a', '2026-11-02T02:00:00Z', 6, 'day:2026-11-01'),
    record('b', '2026-11-02T03:00:00Z', 0, 'day:2026-11-01'),
    record('c', '2026-11-02T03:00:00Z', 99, null, { title: '收起' }),
    record('d', '2026-11-02T03:00:00Z', 99, null, { pageType: 'drafts' }),
  ]);
  assert.deepEqual(result, [{ day: '2026-11-01', daily: { reads: { value: 6, coverage: 2 } }, cumulative: {} }]);
});
test('cumulative snapshots use Shanghai days, preserve gaps and derive daily increments from consecutive cumulatives', () => {
  const result = aggregateWechatDays([
    record('a', '2026-11-01T15:00:00Z', 10),
    record('a', '2026-11-01T16:01:00Z', 12),
    record('a', '2026-11-02T12:00:00Z', 11),
    record('b', '2026-11-02T13:00:00Z', 3),
    record('a', '2026-11-04T01:00:00Z', 20),
  ]);
  assert.deepEqual(result.map(day => [day.day, day.cumulative.reads.value, day.daily]), [
    ['2026-11-01', 10, {}],
    ['2026-11-02', 14, { reads: { value: 1, coverage: 1 } }],
    ['2026-11-04', 20, { reads: { value: 9, coverage: 1 } }],
  ]);
});
test('explicit day metrics are not overwritten by cumulative deltas', () => {
  const result = aggregateWechatDays([
    record('a', '2026-11-01T02:00:00Z', 10),
    record('a', '2026-11-02T02:00:00Z', 18, null, { metrics: [{ name: '阅读次数', value: 18 }, { name: '阅读次数', value: 5, period: 'day:2026-11-02' }] }),
  ]);
  assert.equal(result.find(day => day.day === '2026-11-02').daily.reads.value, 5);
  assert.equal(result.find(day => day.day === '2026-11-02').cumulative.reads.value, 18);
});
test('people and views stay distinct and duplicate aliases are not added', () => {
  const result = aggregateWechatDays([record('a', '2026-11-02T01:00:00Z', 0, null, { metrics: [{ name: '阅读次数', value: 0 }, { name: '阅读量', value: 9 }, { name: '阅读人数', value: 4 }] })]);
  assert.equal(result[0].cumulative.reads.value, 0);
  assert.equal(result[0].cumulative.readers.value, 4);
});
