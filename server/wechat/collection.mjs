import { publicationCutoff, shanghaiDay } from '../../src/wechat-range.js';
import { isCount, isCumulative, isShareMetric, mergeShareSample } from '../../src/wechat-metrics.js';

const MAX_COLLECTION_DAYS = 3650;
const MAX_COLLECTION_LIMIT = 1000;

export function normalizeCollectionDays(value) {
  if (value === undefined || value === null || value === '' || value === 'all') return null;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_COLLECTION_DAYS) {
    throw new Error(`采集天数必须是 1 到 ${MAX_COLLECTION_DAYS} 之间的整数`);
  }
  return days;
}

export function normalizeCollectionLimit(value) {
  if (value === undefined || value === null || value === '' || value === 'all') return null;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_COLLECTION_LIMIT) {
    throw new Error(`采集篇数必须是 1 到 ${MAX_COLLECTION_LIMIT} 之间的整数`);
  }
  return limit;
}

/** 首次采集（该类型尚无本地文章）时忽略「最近 N 天」，直接拉网站全部历史。 */
export function resolveCollectionDays(requestedDays, { hasExistingContent = false } = {}) {
  if (!hasExistingContent) return null;
  return normalizeCollectionDays(requestedDays);
}

/** 首次采集忽略「最近 N 篇」，直接拉全部历史；之后默认可按最新篇数截断。 */
export function resolveCollectionLimit(requestedLimit, { hasExistingContent = false } = {}) {
  if (!hasExistingContent) return null;
  return normalizeCollectionLimit(requestedLimit);
}

export function takeLatestWechatItems(items, limit) {
  const range = normalizeCollectionLimit(limit);
  const list = Array.isArray(items) ? [...items] : [];
  if (range === null) return { items: list, truncatedCount: 0 };
  list.sort((left, right) => {
    const leftTime = Date.parse(left?.publishedAt ?? '');
    const rightTime = Date.parse(right?.publishedAt ?? '');
    const leftDated = Number.isFinite(leftTime);
    const rightDated = Number.isFinite(rightTime);
    if (leftDated && rightDated && leftTime !== rightTime) return rightTime - leftTime;
    if (leftDated !== rightDated) return leftDated ? -1 : 1;
    return 0;
  });
  if (list.length <= range) return { items: list, truncatedCount: 0 };
  return { items: list.slice(0, range), truncatedCount: list.length - range };
}

export function hasExistingWechatContent(store, pageType = '') {
  if (!store || typeof store.wechatContents !== 'function') return false;
  const type = ['published', 'drafts', 'analytics'].includes(pageType) ? pageType : '';
  return store.wechatContents({ pageType: type, limit: 1 }).length > 0;
}

// 越旧的文章更新越慢。精确到小时的截止点独立于用户手动选择的自然日。
export function scheduledHours(previous = {}, now = Date.now()) {
  for (const [hours, interval] of [[720, 24], [168, 6], [72, 1]]) {
    if (!previous[hours] || now - previous[hours] >= interval * 3600000) return hours;
  }
  return 24;
}

export function filterWechatItemsByDays(items, days, capturedAt = new Date().toISOString(), { knownDate, hours } = {}) {
  const range = normalizeCollectionDays(days);
  if (range === null) return { items, filteredOutCount: 0, undatedCount: items.filter(item => !Number.isFinite(Date.parse(item.publishedAt))).length };
  const capturedTime = Date.parse(capturedAt);
  if (!Number.isFinite(capturedTime)) throw new Error('采集时间无效');
  const cutoff = hours ? capturedTime - hours * 3600000 : publicationCutoff(range, capturedTime);
  const filtered = [];
  let filteredOutCount = 0;
  let undatedCount = 0;
  for (const item of items) {
    const publishedTime = Date.parse(item.publishedAt || knownDate?.(item) || '');
    if (!Number.isFinite(publishedTime) || publishedTime >= cutoff) {
      if (!Number.isFinite(Date.parse(item.publishedAt))) undatedCount += 1;
      filtered.push(item);
    } else {
      filteredOutCount += 1;
    }
  }
  return { items: filtered, filteredOutCount, undatedCount };
}

export function uniqueWechatMetrics(metrics = []) {
  const byNameAndPeriod = new Map();
  for (const metric of metrics) {
    const share = isShareMetric(metric);
    const period = share && isCumulative(metric.period) ? '' : metric.period ?? '';
    const key = `${share ? 'shares' : metric.name}\n${period}`;
    const previous = byNameAndPeriod.get(key);
    if (share) {
      if (metric.conflict || isCount(metric)) byNameAndPeriod.set(key, mergeShareSample(previous, metric));
    } else if (!previous || (Date.parse(metric.measuredAt) || 0) >= (Date.parse(previous.measuredAt) || 0)) {
      byNameAndPeriod.set(key, metric);
    }
  }
  return [...byNameAndPeriod.values()];
}

// A publication date does not turn cumulative list counters into daily metrics.
export function wechatMetricPeriod(pageType, statisticAt) {
  if (pageType !== 'analytics') return null;
  const day = statisticAt && shanghaiDay(statisticAt);
  return day ? `day:${day}` : 'unknown';
}
