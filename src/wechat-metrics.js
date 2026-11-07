export const metricDefinitions = [
  { id: 'reads', label: '阅读次数', names: ['阅读次数', '阅读量', '浏览量', '图文阅读次数', '阅读'] },
  { id: 'likes', label: '点赞', names: ['点赞次数', '点赞数', '点赞'] },
  { id: 'shares', label: '分享次数', names: ['分享次数', '分享数', '分享'] },
  { id: 'readers', label: '阅读人数', names: ['阅读人数', '图文阅读人数'] },
  { id: 'sharers', label: '分享人数', names: ['分享人数', '转发人数'] },
  { id: 'likers', label: '点赞人数', names: ['点赞人数'] },
  { id: 'favoriters', label: '收藏人数', names: ['收藏人数'] },
  { id: 'favorites', label: '收藏', names: ['收藏次数', '收藏数', '收藏'] },
];

// Never combine people, rates, daily values, or duplicate aliases with cumulative counts.
export function metricValue(metrics, id) {
  const definition = metricDefinitions.find(item => item.id === id);
  if (!definition) return null;
  for (const name of definition.names) {
    const matches = (metrics || []).filter(metric => metric.name === name &&
      (!metric.period || ['total', '累计', '全部'].includes(metric.period)) &&
      (!metric.unit || ['count', '次', '个', '人'].includes(metric.unit)) &&
      typeof metric.value === 'number' && Number.isFinite(metric.value) && metric.value >= 0);
    if (matches.length) return [...matches].sort((a, b) => (b.measuredAt || '').localeCompare(a.measuredAt || ''))[0].value;
  }
  return null;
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
    if (order === 'reads') {
      difference = (displayedMetric(b.metrics, 'reads', 'readers').value ?? -1) - (displayedMetric(a.metrics, 'reads', 'readers').value ?? -1);
    } else if (order === 'title') {
      difference = String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN');
    } else {
      difference = newest(a, b, order === 'captured' ? 'lastSeenAt' : 'publishedAt');
    }
    return difference || newest(a, b, 'lastSeenAt') || String(a.id || '').localeCompare(String(b.id || ''));
  });
}
