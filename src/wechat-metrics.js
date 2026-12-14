export const metricDefinitions = [
  { id: 'reads', label: '阅读量', names: ['阅读次数', '阅读量', '浏览量', '图文阅读次数', '图文页阅读次数', '阅读', 'read_count', 'reads'] },
  { id: 'likes', label: '点赞', names: ['点赞次数', '点赞数', '点赞', 'like_count', 'likes'] },
  { id: 'shares', label: '分享次数', names: ['分享次数', '分享数', '分享', '分享转发次数', 'share_count', 'shares'] },
  { id: 'readers', label: '阅读人数', names: ['阅读人数', '图文阅读人数', '图文页阅读人数', 'readers', 'read_user'] },
  { id: 'sharers', label: '分享人数', names: ['分享人数', '转发人数'] },
  { id: 'likers', label: '点赞人数', names: ['点赞人数'] },
  { id: 'favoriters', label: '收藏人数', names: ['收藏人数'] },
  { id: 'favorites', label: '收藏', names: ['收藏次数', '收藏数', '收藏', 'favorite_count', 'favorites'] },
];

export const metricFields = Object.fromEntries(metricDefinitions.map(({ id, names }) => [id, names]));
const cumulativePeriods = new Set(['total', '累计', '全部', 'lifetime', 'all']);
const metricUnits = new Set(['count', '次', '个', '人', 'views']);

export const isCumulative = period => !period || cumulativePeriods.has(period);
export const isCount = metric => Number.isFinite(metric?.value) && metric.value >= 0
  && (!metric.unit || metricUnits.has(metric.unit));

// 同一时刻有多个同义列时，使用定义中的优先次序。压缩后的快照仍按原测量时间取值。
export function preferMetric(metric, previous, names) {
  if (!previous) return true;
  const time = Date.parse(metric.measuredAt) || 0;
  const prior = Date.parse(previous.measuredAt) || 0;
  return time === prior ? names.indexOf(metric.name) < names.indexOf(previous.name) : time > prior;
}

// Never combine people, rates, daily values, or duplicate aliases with cumulative counts.
export function metricSample(metrics, id) {
  const names = metricFields[id];
  if (!Array.isArray(names) || !Array.isArray(metrics)) return null;
  let latest;
  for (const metric of metrics) {
    if (names.includes(metric?.name) && isCumulative(metric.period) && isCount(metric)
      && preferMetric(metric, latest, names)) latest = metric;
  }
  return latest ?? null;
}

export function metricValue(metrics, id) {
  return metricSample(metrics, id)?.value ?? null;
}

export function metricSummary(items, id) {
  const values = items.filter(item => item.pageType !== 'drafts').map(item => metricValue(item.metrics, id)).filter(value => value !== null);
  return { value: values.length ? values.reduce((a, b) => a + b, 0) : null, coverage: values.length };
}

export function metricTrend(snapshots, id, days = 0, now = Date.now()) {
  const byTime = new Map();
  for (const snapshot of snapshots) {
    const time = Date.parse(snapshot.capturedAt);
    const value = metricValue(snapshot.metrics, id);
    if (!Number.isFinite(time) || value === null || (days && time < now - days * 86400000)) continue;
    byTime.set(time, { time, value });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

// The card and its ordering must use the same preferred/fallback metric.
export function displayedMetric(metrics, preferred, fallback) {
  const primary = metricValue(metrics, preferred);
  const id = primary === null && fallback && metricValue(metrics, fallback) !== null ? fallback : preferred;
  return { id, label: metricDefinitions.find(item => item.id === id)?.label || id, value: metricValue(metrics, id) };
}

export function sortWechatContent(items, order) {
  const timestamp = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : -Infinity;
  const newest = (a, b, key) => {
    const left = timestamp(a[key]), right = timestamp(b[key]);
    return left === right ? 0 : left > right ? -1 : 1;
  };
  return [...items].sort((a, b) => {
    let difference;
    if (order === 'reads' || order === 'readers') {
      difference = (metricValue(b.metrics, order) ?? -1) - (metricValue(a.metrics, order) ?? -1);
    } else if (order === 'title') {
      difference = String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN');
    } else {
      difference = newest(a, b, order === 'captured' ? 'lastSeenAt' : 'publishedAt');
    }
    return difference || newest(a, b, 'lastSeenAt') || String(a.id || '').localeCompare(String(b.id || ''));
  });
}
