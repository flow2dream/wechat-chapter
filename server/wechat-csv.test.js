import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from '@e965/xlsx';
import { parseWechatCsv, parseWechatSpreadsheet } from './wechat/csv.mjs';
import { validateWechatSyncPayload } from './wechat-sync.js';
import { toArticleCard } from './wechat-data.js';

test('WeChat export CSV converts visible article metrics to validated sync records', () => {
  const payload = parseWechatCsv([
    '\uFEFF文章标题,作者,发布时间,文章链接,图文页阅读人数,分享转发次数',
    '标题一,作者甲,2026-10-31,https://mp.weixin.qq.com/s/abc?token=private&pass_ticket=secret,1,2',
    '标题二,作者乙,2026年10月30日,,1,3',
  ].join('\r\n'), { fileName: '/tmp/official-export.csv', capturedAt: '2026-11-01T08:00:00Z' });

  assert.equal(payload.pageType, 'analytics');
  assert.equal(payload.sourcePageTitle, 'official-export.csv');
  assert.equal(payload.items.length, 2);
  assert.equal(payload.items[0].url, 'https://mp.weixin.qq.com/s/abc');
  assert.equal(payload.items[0].externalId, 'https://mp.weixin.qq.com/s/abc');
  assert.deepEqual(payload.items[0].metrics.map(metric => [metric.name, metric.value]), [
    ['图文页阅读人数', 1], ['分享转发次数', 2],
  ]);
  assert.match(payload.items[1].externalId, /^[0-9a-f]{64}$/);
  assert.equal(payload.items[1].url, '');
  assert.equal(validateWechatSyncPayload(payload).items.length, 2);
});

test('WeChat CSV can limit imports to recent publication dates and keeps undated records', () => {
  const csv = [
    '文章标题,发布时间,阅读人数',
    '近期开文,2026-10-20,4',
    '旧文章,2026-09-01,12',
    '日期未导出,,2',
  ].join('\n');
  const payload = parseWechatCsv(csv, {
    fileName: 'published.csv',
    capturedAt: '2026-11-01T00:00:00.000Z',
    days: 30,
  });
  assert.deepEqual(payload.items.map(item => item.title), ['近期开文', '日期未导出']);
  assert.equal(payload.filteredOutCount, 1);
  assert.equal(payload.undatedCount, 1);
});

test('文件导入兼容多种分享表头，按篇只计一次，不计入分项或比例', () => {
  const payload = parseWechatCsv([
    '文章标题,分享（次）,分享转发人数,分享率,朋友圈分享次数,分享后阅读人数,转发,share_count,share_user,在看人数',
    '一篇文章,9,4,12%,6,55,,9,4,2',
    '另一篇文章,,0,0.2,7,66,12次,,,',
    '未注明单位,,,,,,0,,,',
    '无效数字,20%,3次,,,,,"9,4",-1,',
  ].join('\n'));
  const rows = validateWechatSyncPayload(payload).items;
  assert.deepEqual(rows.map(row => row.metrics.map(({ value, unit }) => [value, unit])), [
    [[9, '次'], [2, '人']], [[12, '次']], [[0, 'count']], [],
  ]);
  assert.deepEqual(rows[0].metrics.map(metric => metric.name), ['分享次数', '在看人数']);
  assert.deepEqual(rows.map(row => toArticleCard(row).shares), [9, 12, 0, null]);
});

test('统计日列只约束日数据，不覆盖同一行明确标注的累计分享', () => {
  const csv = [
    '文章标题,统计日期,分享次数,累计分享次数,分享人数,累计分享人数',
    '日分析,2026-12-15,2,9,1,4',
    '周期不明,,8,10,6,7',
  ].join('\n');
  const { items } = validateWechatSyncPayload(parseWechatCsv(csv));
  assert.deepEqual(items.map(item => item.metrics.map(metric => metric.period)), [
    ['day:2026-12-15', null], ['unknown', null],
  ]);
  assert.deepEqual(items.map(toArticleCard).map(card => card.shares), [9, 10]);
});

test('WeChat export CSV rejects files without an article title column or rows', () => {
  assert.throws(() => parseWechatCsv('作者,阅读人数\n甲,10'), /文章标题/);
  assert.throws(() => parseWechatCsv('文章标题\n'), /没有可导入的数据行/);
});

test('WeChat export CSV recognizes drafts and supports an explicit content type', () => {
  const csv = '文章标题,创建时间\n草稿甲,2026-10-31';
  assert.equal(parseWechatCsv(csv, { fileName: '草稿箱导出.csv' }).pageType, 'drafts');
  assert.equal(parseWechatCsv(csv, { fileName: 'export.csv', pageType: 'drafts' }).pageType, 'drafts');
});

test('WeChat export XLSX reads the first worksheet and shares CSV validation', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['文章标题', '发布时间', '阅读人数', '分享', '分享人数'],
    ['文章甲', '2026-10-31', 18, 0, 9],
  ]), '图文数据');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  const payload = parseWechatSpreadsheet(buffer, { fileName: 'official.xlsx', capturedAt: '2026-11-01T08:00:00Z' });
  assert.equal(payload.pageType, 'analytics');
  assert.equal(payload.items[0].title, '文章甲');
  assert.equal(payload.items[0].metrics[0].value, 18);
  assert.equal(toArticleCard(payload.items[0]).shares, 0);
  assert.equal(validateWechatSyncPayload(payload).items.length, 1);
});

test('daily imports require a statistics date rather than the publication date',()=>{
 const total=parseWechatCsv('文章标题,发布时间,阅读次数\n文章甲,2026-10-01,100');
 assert.equal(total.items[0].metrics[0].period,null);
 const daily=parseWechatCsv('文章标题,统计日期,阅读次数\n文章甲,2026-11-01,12');
 assert.equal(daily.items[0].metrics[0].period,'day:2026-11-01');
});

test('导入用上海时间解析发表日，保留带时区的时间，单独的统计日期不充当发布日期', () => {
  const csv = '文章标题,日期,阅读次数\n两篇之一,2026-12-18 00:05,12\n两篇之二,2026-12-18T03:07:00.000Z,0';
  const { items } = parseWechatCsv(csv, { pageType: 'published' });
  assert.deepEqual(items.map(i => i.publishedAt), ['2026-12-17T16:05:00.000Z', '2026-12-18T03:07:00.000Z']);
  assert.equal(toArticleCard(items[1]).reads, 0);
  const report = parseWechatCsv(csv, { pageType: 'analytics' }).items[0];
  assert.equal(report.publishedAt, null);
  assert.equal(report.metrics[0].period, 'day:2026-12-18');
});
