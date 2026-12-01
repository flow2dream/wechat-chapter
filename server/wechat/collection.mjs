const MAX_COLLECTION_DAYS = 3650;

export function normalizeCollectionDays(value) {
  if (value === undefined || value === null || value === '' || value === 'all') return null;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_COLLECTION_DAYS) {
    throw new Error(`采集天数必须是 1 到 ${MAX_COLLECTION_DAYS} 之间的整数`);
  }
  return days;
}

/** 首次采集（该类型尚无本地文章）时忽略「最近 N 天」，直接拉网站全部历史。 */
export function resolveCollectionDays(requestedDays, { hasExistingContent = false } = {}) {
  if (!hasExistingContent) return null;
  return normalizeCollectionDays(requestedDays);
}

export function hasExistingWechatContent(store, pageType = '') {
  if (!store || typeof store.wechatContents !== 'function') return false;
  const type = ['published', 'drafts', 'analytics'].includes(pageType) ? pageType : '';
  return store.wechatContents({ pageType: type, limit: 1 }).length > 0;
}

export function filterWechatItemsByDays(items, days, capturedAt = new Date().toISOString()) {
  const range = normalizeCollectionDays(days);
  if (range === null) return { items, filteredOutCount: 0, undatedCount: 0 };
  const capturedTime = Date.parse(capturedAt);
  if (!Number.isFinite(capturedTime)) throw new Error('采集时间无效');
  const cutoff = capturedTime - range * 24 * 60 * 60 * 1000;
  const filtered = [];
  let filteredOutCount = 0;
  let undatedCount = 0;
  for (const item of items) {
    const publishedTime = Date.parse(item.publishedAt ?? '');
    if (!Number.isFinite(publishedTime)) {
      undatedCount += 1;
      filtered.push(item);
    } else if (publishedTime >= cutoff) {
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
    const key = `${metric.name}\n${metric.period ?? ''}`;
    byNameAndPeriod.set(key, metric);
  }
  return [...byNameAndPeriod.values()];
}

// A publication date does not turn cumulative list counters into daily metrics.
export function wechatMetricPeriod(pageType, publishedAt) {
  return pageType === 'analytics' && publishedAt ? 'day:' + publishedAt.slice(0, 10) : null;
}
