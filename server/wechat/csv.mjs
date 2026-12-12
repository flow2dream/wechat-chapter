import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import * as XLSX from '@e965/xlsx';
import { filterWechatItemsByDays, takeLatestWechatItems } from './collection.mjs';
import { parseWechatArticleDate } from './page.mjs';
import { shanghaiDay } from '../../src/wechat-range.js';

const metricHeader = /阅读|分享|收藏|点赞|在看|送达|打开/;

function normalizeHeader(value) {
  return String(value ?? '').replace(/[\s\uFEFF]/g, '').toLowerCase();
}

function numericValue(value) {
  const normalized = String(value ?? '').replace(/,/g, '').trim();
  const match = normalized.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const result = Number(match[0]) * (/万/.test(normalized) ? 10000 : 1);
  return Number.isFinite(result) && result >= 0 ? result : null;
}

function parseDate(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const normalized = text.replace(/[年月]/g, '-').replace(/日/g, '').replace(/[/.]/g, '-');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function statisticDay(value, capturedAt) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const instant = /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)
    ? text : parseWechatArticleDate(text.replace('T', ' '), new Date(capturedAt));
  const day = shanghaiDay(instant);
  if (!day) throw new Error(`无法识别统计日期“${text}”，请使用 YYYY-MM-DD 格式`);
  return day;
}

function findColumn(headers, pattern) {
  return headers.findIndex(header => pattern.test(header));
}

function safeArticleUrl(value) {
  try {
    const url = new URL(String(value ?? '').trim());
    if (url.protocol !== 'https:' || url.hostname !== 'mp.weixin.qq.com') return '';
    for (const key of ['token', 'access_token', 'pass_ticket', 'ticket', 'key', 'session', 'sessionid', 'wxtoken', 'exportkey']) {
      url.searchParams.delete(key);
    }
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

export function parseWechatCsv(csvText, { fileName = '公众号导出.csv', capturedAt = new Date().toISOString(), pageType: forcedPageType = '', days = null, limit = null } = {}) {
  const records = parse(String(csvText ?? ''), { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true });
  if (records.length < 2) throw new Error('CSV 文件没有可导入的数据行');
  const rawHeaders = records[0].map(value => String(value ?? '').trim());
  const headers = rawHeaders.map(normalizeHeader);
  const titleIndex = findColumn(headers, /^(文章标题|标题|内容名称|图文标题)$/);
  if (titleIndex < 0) throw new Error('CSV 中没有识别到“文章标题”列');
  const urlIndex = findColumn(headers, /^(文章链接|链接|url|原文链接)$/);
  const dateIndex = findColumn(headers, /^(发布时间|发表时间|发送时间)$/);
  const metricDateIndex = findColumn(headers, /^(统计日期|统计时间|数据日期|日期)$/);
  const authorIndex = findColumn(headers, /^作者$/);
  const summaryIndex = findColumn(headers, /^(摘要|文章摘要)$/);
  const metricIndexes = headers.map((header, index) => metricHeader.test(rawHeaders[index]) ? index : -1).filter(index => index >= 0);
  const inferredPageType = /草稿/.test(`${fileName} ${rawHeaders.join(' ')}`) ? 'drafts' : metricIndexes.length ? 'analytics' : 'published';
  const pageType = forcedPageType || inferredPageType;
  if (!['published', 'drafts', 'analytics'].includes(pageType)) throw new Error('导入类型必须是已发表文章、草稿箱或数据分析');
  const items = [];

  for (const row of records.slice(1)) {
    const title = String(row[titleIndex] ?? '').trim();
    if (!title) continue;
    const publishedAt = parseDate(dateIndex >= 0 ? row[dateIndex] : '');
    const metricDate = statisticDay(metricDateIndex >= 0 ? row[metricDateIndex] : '', capturedAt);
    const candidateUrl = safeArticleUrl(urlIndex >= 0 ? row[urlIndex] : '');
    const url = candidateUrl;
    const metrics = metricIndexes.flatMap(index => {
      const value = numericValue(row[index]);
      if (value === null) return [];
      return [{
        name: rawHeaders[index].slice(0, 80),
        value,
        unit: 'count',
        period: metricDate ? `day:${metricDate}` : null,
        measuredAt: capturedAt,
      }];
    });
    const identitySource = `${title}\n${candidateUrl}\n${publishedAt ?? ''}`;
    items.push({
      externalId: candidateUrl && candidateUrl.length <= 256
        ? candidateUrl : createHash('sha256').update(candidateUrl || identitySource).digest('hex'),
      title: title.slice(0, 200),
      author: String(authorIndex >= 0 ? row[authorIndex] ?? '' : '').slice(0, 256),
      summary: String(summaryIndex >= 0 ? row[summaryIndex] ?? '' : '').slice(0, 2000),
      url,
      publishedAt,
      metrics,
    });
  }
  if (!items.length) throw new Error('CSV 中没有可导入的文章记录');
  const filtered = filterWechatItemsByDays(items, days, capturedAt);
  const limited = takeLatestWechatItems(filtered.items, limit);
  return {
    sourceUrl: 'https://mp.weixin.qq.com/',
    sourcePageTitle: String(fileName).split(/[\\/]/).at(-1).slice(0, 200),
    pageType,
    accountId: 'wechat-account',
    capturedAt: new Date(capturedAt).toISOString(),
    items: limited.items,
    filteredOutCount: filtered.filteredOutCount + limited.truncatedCount,
    undatedCount: filtered.undatedCount,
    capped: limited.truncatedCount > 0,
    limit,
  };
}

export function parseWechatSpreadsheet(buffer, { fileName = '公众号导出.csv', capturedAt = new Date().toISOString(), pageType = '', days = null, limit = null } = {}) {
  const extension = String(fileName).split('.').at(-1).toLowerCase();
  if (extension === 'csv') return parseWechatCsv(Buffer.from(buffer).toString('utf8'), { fileName, capturedAt, pageType, days, limit });
  if (!['xls', 'xlsx'].includes(extension)) throw new Error('仅支持 CSV、XLS、XLSX 文件');
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: false, dateNF: 'yyyy-mm-dd', dense: false, bookVBA: false });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) throw new Error('Excel 文件没有可导入的工作表');
  const csvText = XLSX.utils.sheet_to_csv(workbook.Sheets[firstSheetName], { FS: ',' });
  return parseWechatCsv(csvText, { fileName, capturedAt, pageType, days, limit });
}
