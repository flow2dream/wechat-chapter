import test from 'node:test';
import assert from 'node:assert/strict';
import { metricValue, metricSummary, metricTrend, displayedMetric, sortWechatContent } from '../src/wechat-metrics.js';

test('cumulative counts do not combine aliases, people, daily counts or rates', () => {
  const metrics = [{ name: '阅读人数', value: 120 }, { name: '阅读次数', value: 200, period: '今日' }, { name: '阅读次数', value: 400, period: 'total' }, { name: '阅读量', value: 400 }, { name: '分享次数', value: 5, unit: '%' }];
  assert.equal(metricValue(metrics, 'reads'), 400);
  assert.equal(metricValue(metrics, 'shares'), null);
  assert.equal(metricValue([{ name: '阅读次数', value: 0 }], 'reads'), 0);
});
test('summary excludes drafts and preserves missing versus zero', () => {
  const items = [{ pageType: 'published', metrics: [{ name: '阅读量', value: 0 }] }, { pageType: 'published', metrics: [] }, { pageType: 'drafts', metrics: [{ name: '阅读量', value: 90 }] }];
  assert.deepEqual(metricSummary(items, 'reads'), { value: 0, coverage: 1 });
  assert.deepEqual(metricSummary(items, 'likes'), { value: null, coverage: 0 });
});
test('trend orders actual observations, retains decreases and never fills missing dates', () => {
  const snapshots = [ ['2026-11-02', 10], ['2026-10-30', 20], ['2026-10-01', 5] ].map(([capturedAt,value]) => ({ capturedAt, metrics: [{ name: '阅读次数', value }] }));
  snapshots.push({ capturedAt: '2026-11-01', metrics: [] });
  assert.deepEqual(metricTrend(snapshots, 'reads', 7, Date.parse('2026-11-02')).map(point => point.value), [20,10]);
  assert.equal(metricTrend([{ capturedAt: 'invalid', metrics: [{ name: '阅读次数', value: 2 }] }], 'reads').length, 0);
});


test('reading order matches the displayed reader counts, with zero before missing data', () => {
  const items = [4, 0, 4, 11, null, 2500].map((value, index) => ({ id: String(index), metrics: value === null ? [] : [{ name: '阅读人数', value }] }));
  const result = sortWechatContent(items, 'readers');
  assert.deepEqual(result.map(item => metricValue(item.metrics, 'readers')), [2500, 11, 4, 4, 0, null]);
  assert.deepEqual(items.map(item => item.id), ['0', '1', '2', '3', '4', '5']);
});

test('reading order uses the same zero and alias precedence as the card', () => {
  const items = [
    { id: 'both', metrics: [{ name: '阅读次数', value: 0 }, { name: '阅读人数', value: 100 }] },
    { id: 'views', metrics: [{ name: '浏览量', value: 10 }] },
    { id: 'readers', metrics: [{ name: '图文阅读人数', value: 20 }] },
    { id: 'rate', metrics: [{ name: '阅读次数', value: 99, unit: '%' }] },
  ];
  assert.deepEqual(sortWechatContent(items, 'reads').map(item => item.id), ['views', 'both', 'rate', 'readers']);
  assert.deepEqual(sortWechatContent(items, 'readers').map(item => item.id), ['both', 'readers', 'rate', 'views']);
  assert.equal(displayedMetric(items[0].metrics, 'reads', 'readers').value, 0);
});

test('publication sorting places unknown dates last while capture sorting remains available', () => {
  const items = [
    { id: 'unknown', title: 'B', lastSeenAt: '2026-11-02' },
    { id: 'older', title: 'C', publishedAt: '2026-10-01', lastSeenAt: '2026-10-20' },
    { id: 'newer', title: 'A', publishedAt: '2026-10-02', lastSeenAt: '2026-10-19' },
  ];
  assert.deepEqual(sortWechatContent(items, 'published').map(item => item.id), ['newer', 'older', 'unknown']);
  assert.deepEqual(sortWechatContent(items, 'captured').map(item => item.id), ['unknown', 'older', 'newer']);
  assert.deepEqual(sortWechatContent(items, 'title').map(item => item.id), ['newer', 'unknown', 'older']);
});
