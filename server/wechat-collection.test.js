import test from 'node:test';
import assert from 'node:assert/strict';
import { filterWechatItemsByDays, hasExistingWechatContent, normalizeCollectionDays, normalizeCollectionLimit, resolveCollectionDays, resolveCollectionLimit, takeLatestWechatItems, uniqueWechatMetrics } from './wechat/collection.mjs';

test('collection days support all history and bounded recent ranges', () => {
  assert.equal(normalizeCollectionDays(null), null);
  assert.equal(normalizeCollectionDays('30'), 30);
  assert.throws(() => normalizeCollectionDays(0), /1 到 3650/);
  assert.throws(() => normalizeCollectionDays(3651), /1 到 3650/);
});

test('collection limit supports latest N articles', () => {
  assert.equal(normalizeCollectionLimit(null), null);
  assert.equal(normalizeCollectionLimit('10'), 10);
  assert.throws(() => normalizeCollectionLimit(0), /1 到 1000/);
  assert.throws(() => normalizeCollectionLimit(1001), /1 到 1000/);
});

test('first collection always resolves to full history even if days were requested', () => {
  assert.equal(resolveCollectionDays(180, { hasExistingContent: false }), null);
  assert.equal(resolveCollectionDays('90', { hasExistingContent: false }), null);
  assert.equal(resolveCollectionDays(30, { hasExistingContent: true }), 30);
  assert.equal(resolveCollectionDays('all', { hasExistingContent: true }), null);
});

test('first collection ignores article limit and later updates keep requested limit', () => {
  assert.equal(resolveCollectionLimit(10, { hasExistingContent: false }), null);
  assert.equal(resolveCollectionLimit(10, { hasExistingContent: true }), 10);
  assert.equal(resolveCollectionLimit('all', { hasExistingContent: true }), null);
});

test('takeLatestWechatItems keeps newest dated articles first', () => {
  const items = [
    { title: 'old', publishedAt: '2026-01-01T00:00:00.000Z' },
    { title: 'new', publishedAt: '2026-03-01T00:00:00.000Z' },
    { title: 'mid', publishedAt: '2026-02-01T00:00:00.000Z' },
    { title: 'undated', publishedAt: null },
  ];
  const result = takeLatestWechatItems(items, 2);
  assert.deepEqual(result.items.map(item => item.title), ['new', 'mid']);
  assert.equal(result.truncatedCount, 2);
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

test('范围控制可用旧日期，原始观测仍缺失，首采全量也报告缺失', () => {
  const input = [{ title:'old' }, {title:'new'}, {title:'unknown'}];
  const now = '2026-12-18T03:00:00Z';
  const knownDate = item => ({old:'2025-05-06T00:00:00Z',new:'2026-12-18T02:00:00Z'})[item.title];
  assert.equal(filterWechatItemsByDays(input,null,now).undatedCount, 3);
  const recent=filterWechatItemsByDays(input,3,now,{knownDate});
  assert.deepEqual(recent.items,[{title:'new'},{title:'unknown'}]);
  assert.equal(recent.undatedCount,2);
});

test('分层采集以实际小时计算，不把自然日零点当 24 小时边界', async () => {
  const {scheduledHours}=await import('./wechat/collection.mjs');
  const t=Date.parse('2026-12-18T03:00:00Z');
  assert.equal(scheduledHours({},t),720);
  const prev={720:t,168:t,72:t};
  for(const [elapsed, span] of [[0,24],[1,72],[6,168],[24,720]]) assert.equal(scheduledHours(prev,t+elapsed*3600000),span);
  const data=[{publishedAt:'2026-12-17T03:00:00Z'},{publishedAt:'2026-12-17T02:59:59Z'}];
  assert.deepEqual(filterWechatItemsByDays(data,2,new Date(t).toISOString(),{hours:24}).items,[data[0]]);
});
