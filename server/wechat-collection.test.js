import test from 'node:test';
import assert from 'node:assert/strict';
import { filterWechatItemsByDays, hasExistingWechatContent, normalizeCollectionDays, resolveCollectionDays, uniqueWechatMetrics } from './wechat/collection.mjs';

test('collection days support all history and bounded recent ranges', () => {
  assert.equal(normalizeCollectionDays(null), null);
  assert.equal(normalizeCollectionDays('30'), 30);
  assert.throws(() => normalizeCollectionDays(0), /1 到 3650/);
  assert.throws(() => normalizeCollectionDays(3651), /1 到 3650/);
});

test('first collection always resolves to full history even if days were requested', () => {
  assert.equal(resolveCollectionDays(180, { hasExistingContent: false }), null);
  assert.equal(resolveCollectionDays('90', { hasExistingContent: false }), null);
  assert.equal(resolveCollectionDays(30, { hasExistingContent: true }), 30);
  assert.equal(resolveCollectionDays('all', { hasExistingContent: true }), null);
});

test('hasExistingWechatContent checks local store by page type', () => {
  const store = {
    wechatContents({ pageType = '', limit = 1 } = {}) {
      const rows = [
        { title: '已发表', pageType: 'published' },
        { title: '草稿', pageType: 'drafts' },
      ];
      return rows.filter(row => !pageType || row.pageType === pageType).slice(0, limit);
    },
  };
  assert.equal(hasExistingWechatContent(store, 'published'), true);
  assert.equal(hasExistingWechatContent(store, 'analytics'), false);
  assert.equal(hasExistingWechatContent(store, ''), true);
  assert.equal(hasExistingWechatContent(null, 'published'), false);
});

test('recent collection filters old dated articles and retains undated items explicitly', () => {
  const items = [
    { title: 'recent', publishedAt: '2026-10-20T00:00:00.000Z' },
    { title: 'old', publishedAt: '2026-09-01T00:00:00.000Z' },
    { title: 'yearless', publishedAt: null },
  ];
  const result = filterWechatItemsByDays(items, 30, '2026-11-01T00:00:00.000Z');
  assert.deepEqual(result.items.map(item => item.title), ['recent', 'yearless']);
  assert.equal(result.filteredOutCount, 1);
  assert.equal(result.undatedCount, 1);
});

test('visible metric snapshots keep one value per metric name and period', () => {
  const result = uniqueWechatMetrics([
    { name: '阅读人数', value: 4, period: null },
    { name: '点赞人数', value: 2, period: null },
    { name: '阅读人数', value: 4, period: null },
    { name: '阅读人数', value: 6, period: 'day:2026-10-31' },
  ]);
  assert.deepEqual(result.map(item => [item.name, item.value, item.period]), [
    ['阅读人数', 4, null],
    ['点赞人数', 2, null],
    ['阅读人数', 6, 'day:2026-10-31'],
  ]);
});

 test('publication dates do not hide cumulative list counters as daily metrics', async () => {
  const { wechatMetricPeriod } = await import('./wechat/collection.mjs');
  assert.equal(wechatMetricPeriod('published', '2026-04-25T00:00:00Z'), null);
  assert.equal(wechatMetricPeriod('analytics', '2026-04-25T00:00:00Z'), 'day:2026-04-25');
 });
