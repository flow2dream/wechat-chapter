import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from '@e965/xlsx';
import { mcpTools } from './mcp-tools.js';
import { aggregateWechatDays } from './wechat-daily.js';
import { dailyTrend, listWechatArticles, toArticleCard, wechatOverview } from './wechat-data.js';
import { parseWechatCsv, parseWechatSpreadsheet } from './wechat/csv.mjs';
import { filterWechatItemsByDays, wechatMetricPeriod } from './wechat/collection.mjs';
import { inferWechatMetricName } from './wechat/page.mjs';
import { validateWechatSyncPayload } from './wechat-sync.js';
import { readingPoints, readingRange, readingRangeSummary } from '../src/wechat-range.js';
import { splitTrendSegments } from '../src/wechat-chart.js';

const at = day => `2026-12-${String(day).padStart(2, '0')}T00:00:00+08:00`;
const record = (day, value, id = 'a', name = '阅读量') => ({
  id, contentId: id, title: `示例文章 ${id}`, pageType: 'published', publishedAt: at(day), capturedAt: at(day), metrics: [{ name, value }],
});
const fixture = rows => ({
  wechatDailyAnalytics: () => aggregateWechatDays(rows),
  wechatSnapshotCount: () => rows.length,
  wechatContentRecords: ({ pageType } = {}) => [...new Map(rows.map(row => [row.id, row])).values()]
    .filter(row => !pageType || row.pageType === pageType),
  wechatSyncRuns: () => [],
});

test('100 → 120 → 130，概览、趋势和图表取相同末值，增量只相加一次', () => {
  const store = fixture([record(1, 100), record(2, 120), record(3, 130), record(4, 40, 'b', '阅读人数')]);
  const { totals, points } = dailyTrend(store);
  assert.deepEqual(totals, { cumulativeReads: 130, dailyReads: 30, cumulativeReaders: 40, dailyReaders: null });
  const overview = wechatOverview(store);
  assert.equal(overview.metrics.reads.value, 130);
  assert.equal(overview.trendSummary.cumulativeReads, 130);
  for (const mode of ['daily', 'cumulative']) {
    assert.equal(readingRangeSummary(readingPoints(points, mode), mode), totals[`${mode}Reads`]);
  }
  assert.equal(dailyTrend(store, { startDate: '2026-12-04' }).totals.cumulativeReads, null);
  assert.equal(dailyTrend(store, { endDate: '2026-12-02' }).totals.cumulativeReads, 120);
});

test('跨日缺口保留累计曲线与真实日读数，不能把多天增量塞到最后一天', () => {
  const third = record(3, 130);
  third.metrics.push({ name: '阅读次数', value: 12, period: 'day:2026-12-02' });
  const store = fixture([record(1, 100), third, record(4, 130), record(5, 120)]);
  const { points, totals } = dailyTrend(store);
  assert.deepEqual(readingPoints(points, 'daily'), [
    { day: '2026-12-02', value: 12, coverage: 1 },
    { day: '2026-12-04', value: 0, coverage: 1, estimatedCoverage: 1 },
  ]);
  assert.equal(totals.dailyReads, 12);
  assert.equal(totals.cumulativeReads, 120);
  assert.equal(splitTrendSegments(readingPoints(points, 'daily'), 'daily').length, 2);
  third.metrics.push({ name: '阅读次数', value: 18, period: 'day:2026-12-03' });
  assert.equal(dailyTrend(store).totals.dailyReads, 30);
});

test('凌晨和中午都返回 7 个上海自然日，最近发表与采集按当天，趋势按最新快照', t => {
  const rows = Array.from({ length: 12 }, (_, i) => record(i + 1, i, String(i)));
  const store = fixture(rows);
  const clock = t.mock.method(Date, 'now');
  for (const hour of [3, 12]) {
    clock.mock.mockImplementation(() => Date.parse(at(12)) + hour * 3600000);
    const trend = dailyTrend(store, { days: 7 });
    assert.deepEqual(trend.range, { start: '2026-12-06', end: '2026-12-12', days: 7 });
    assert.deepEqual(readingRange(store.wechatDailyAnalytics(), 7).days, trend.points);
    assert.equal(wechatOverview(store, { days: 7 }).recent.articles, 7);
    assert.equal(listWechatArticles(store, { days: 7 }).total, 7);
    assert.equal(filterWechatItemsByDays(rows, 7, new Date(Date.now()).toISOString()).items.length, 7);
  }
  clock.mock.mockImplementation(() => Date.parse(at(20)));
  assert.equal(dailyTrend(store, { days: 7 }).range.days, 7);
  assert.equal(listWechatArticles(store, { days: 7 }).total, 0);
});

test('真实零次保留，人数不参与阅读次数的门槛、排序与合计', () => {
  const store = fixture([record(2, 999, 'a', '阅读人数'), record(1, 0, 'b'), record(1, 50, 'c')]);
  const result = listWechatArticles(store, { sort: 'reads' });
  assert.deepEqual(result.items.map(item => item.reads), [50, 0, null]);
  assert.equal(result.summary.reads.value, 50);
  assert.equal(result.summary.readers.value, 999);
  assert.equal(listWechatArticles(store, { minReads: 1 }).total, 1);
  assert.equal(listWechatArticles(store, { requireReads: true }).total, 2);
  assert.equal(listWechatArticles(store, { sort: 'readers' }).items[0].id, 'a');
  assert.equal(inferWechatMetricName('阅读人数'), '阅读人数');
  assert.equal(inferWechatMetricName('weui-icon-read-count'), '阅读量');
});

test('MCP 热门文章在分页前按时间和已发表状态筛选，返回正确总数', async t => {
  t.mock.method(Date, 'now', () => Date.parse(at(12)));
  const store = fixture([record(1, 999), record(8, 20, 'b'), record(9, 30, 'c'),
    { ...record(10, 888, 'd'), pageType: 'drafts' }, record(12, 500, 'e', '阅读人数')]);
  const tool = mcpTools.find(tool => tool.name === 'wechat_top_articles');
  const output = await tool.handler({ days: 7, limit: 1 }, {
    request: async (_, path) => {
      const params = new URL(path, 'http://local').searchParams;
      return listWechatArticles(store, { ...Object.fromEntries(params), requireReads: params.get('requireReads') === '1' });
    },
  });
  const data = JSON.parse(output.content[0].text);
  assert.equal(data.total, 2);
  assert.deepEqual(data.items.map(item => item.id), ['c']);
  assert.equal(data.summary.reads.value, 50);
});

test('文件导入和分析页按上海统计日期归档，识别导出表头与 Excel 日期单元格', () => {
  assert.equal(wechatMetricPeriod('analytics', '2026-11-30T16:00:00Z'), 'day:2026-12-01');
  const input = parseWechatCsv('文章标题,统计日期,图文页阅读人数,图文页阅读次数\n第一篇,2026-12-01 00:05,70,105');
  const days = aggregateWechatDays([{ ...input.items[0], capturedAt: at(3), contentId: 'a' }]);
  assert.equal(days[0].day, '2026-12-01');
  assert.equal(days[0].daily.reads.value, 105);
  assert.equal(days[0].daily.readers.value, 70);
  const link = `https://mp.weixin.qq.com/s/${'w'.repeat(300)}`;
  const longLink = parseWechatCsv(`文章标题,文章链接\n长链接样例,${link}`);
  assert.equal(validateWechatSyncPayload(longLink).items[0].url, link);
  assert.throws(() => parseWechatCsv('文章标题,统计日期,阅读量\n第一篇,2026-02-30,56'), /统计日期/);
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['文章标题', '统计日期', '阅读次数'], ['第一篇', new Date(2026, 11, 1), 120]]);
  XLSX.utils.book_append_sheet(book, sheet, '文章');
  const file = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  const row = parseWechatSpreadsheet(file, { fileName: 'sample.xlsx' }).items[0];
  assert.equal(row.metrics[0].period, 'day:2026-12-01');
});

test('乱序上报同名列和别名按测量时间选取，文章与快照一致', () => {
  const normalized = validateWechatSyncPayload({ sourceUrl: 'https://mp.weixin.qq.com/', pageType: 'published',
    accountId: 'demo', capturedAt: at(3), items: [{ title: '示例稿件', metrics: [
      { name: '阅读次数', value: 80, measuredAt: at(2) }, { name: '阅读次数', value: 5, measuredAt: at(1) },
      { name: 'read_count', unit: 'views', period: 'lifetime', value: 90, measuredAt: at(3) },
    ] }],
  });
  const row = normalized.items[0];
  assert.equal(row.metrics[0].value, 80);
  assert.equal(toArticleCard(row).reads, 90);
  assert.equal(aggregateWechatDays([{ ...row, contentId: 'a', capturedAt: at(3) }])[0].cumulative.reads.value, 90);
});

test('概览的轻量轮询不会读取历史快照，草稿不进入账号指标', () => {
  const store = fixture([record(1, 100), { ...record(2, 300, 'd'), pageType: 'drafts' }]);
  store.wechatDailyAnalytics = () => assert.fail('意外扫描快照');
  const output = wechatOverview(store, { includeTrend: false });
  assert.equal(output.accounts[0].reads, 100);
  assert.equal(output.accounts[0].readers, null);
  assert.equal(output.draftArticles, 1);
  assert.equal(output.trendPoints, undefined);
});
