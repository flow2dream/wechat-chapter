import { inferWechatMetricName, metricDefinitions } from './wechat-metric-names.js';

export { metricDefinitions };
export const metricFields = Object.fromEntries(metricDefinitions.map(({ id, names }) => [id, names]));
export const metricLabels = Object.fromEntries(metricDefinitions.map(({ id, label }) => [id, label]));
const peopleFields = new Set(['readers', 'likers', 'sharers', 'favoriters']);
const fieldByName = new Map(metricDefinitions.flatMap(({ id, names }) => names.map(name => [name, id])));
const cumulativePeriods = new Set(['total', '累计', '全部', 'lifetime', 'all']);
const metricUnits = new Set(['count', '次', '个', '人', 'views']);
const shareFields = new Set(['shares', 'sharers', 'shareUnknown']);

export const isLegacyShare = metric => metric?.name === '分享人数' && metric.unit === 'count';

export function shareMetricField(metric) {
  if (!metric?.name) return null;
  if (isLegacyShare(metric)) return 'shareUnknown';
  let field = fieldByName.get(metric.name);
  if (!field && /分享|转发|share|forward/i.test(metric.name)) field = fieldByName.get(inferWechatMetricName(metric.name));
  if (!shareFields.has(field)) return null;
  if (field === 'shareUnknown') {
    if (metric.unit === '人') return 'sharers';
    if (metric.unit === '次') return 'shares';
  }
  return field;
}

export const isCumulative = period => !period || cumulativePeriods.has(period);
export function isCount(metric) {
  if (!Number.isFinite(metric?.value) || metric.value < 0 || metric.conflict) return false;
  const field = shareMetricField(metric) || fieldByName.get(metric.name);
  if (shareFields.has(field) && !Number.isSafeInteger(metric.value)) return false;
  if (metric.unit === '人') return peopleFields.has(field);
  if (metric.unit === '次' || metric.unit === 'views') return !peopleFields.has(field);
  return !metric.unit || metricUnits.has(metric.unit);
}

// 同一时刻有多个同义列时，使用定义中的优先次序。压缩后的快照仍按原测量时间取值。
export function preferMetric(metric, previous, names) {
  if (!previous) return true;
  const time = Date.parse(metric.measuredAt) || 0;
  const prior = Date.parse(previous.measuredAt) || 0;
  return time === prior ? names.indexOf(metric.name) < names.indexOf(previous.name) : time > prior;
}

export function mergeShareSample(previous, incoming) {
  if (!previous) return incoming;
  const time = Date.parse(incoming.measuredAt) || 0;
  const prior = Date.parse(previous.measuredAt) || 0;
  if (time !== prior) return time > prior ? incoming : previous;
  if (!previous.conflict && !incoming.conflict && previous.value === incoming.value) return previous;
  const values = new Set([...(previous.candidates ?? [previous.value]), ...(incoming.candidates ?? [incoming.value])]);
  return { ...previous, value: null, conflict: true, candidates: [...values].sort((left, right) => left - right) };
}

function shareSample(metrics, id) {
  let latest;
  for (const metric of metrics) {
    if (shareMetricField(metric) !== id || !isCumulative(metric.period) || (!metric.conflict && !isCount(metric))) continue;
    latest = mergeShareSample(latest, metric);
  }
  return latest;
}

export function shareConflict(metrics, id) {
  if (!shareFields.has(id) || !Array.isArray(metrics)) return null;
  const sample = shareSample(metrics, id);
  return sample?.conflict ? sample.candidates : null;
}

// Never combine people, rates, daily values, or duplicate aliases with cumulative counts.
export function metricSample(metrics, id) {
  const names = metricFields[id];
  if (!Array.isArray(names) || !Array.isArray(metrics)) return null;
  if (shareFields.has(id)) {
    const sample = shareSample(metrics, id);
    if (!sample || sample.conflict) return null;
    if (id === 'shareUnknown' && sample.measuredAt) {
      for (const field of ['shares', 'sharers']) {
        const confirmed = shareSample(metrics, field);
        if (!confirmed?.conflict && Date.parse(confirmed?.measuredAt) > Date.parse(sample.measuredAt)) return null;
      }
    }
    return sample;
  }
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
  return { value: id !== 'shareUnknown' && values.length ? values.reduce((sum, value) => sum + value, 0) : null, coverage: values.length };
}

export function metricTrend(snapshots, id, days = 0, now = Date.now()) {
  const byTime = new Map();
  const share = shareFields.has(id);
  for (const snapshot of snapshots) {
    const sample = share ? shareSample(snapshot.metrics ?? [], id) : metricSample(snapshot.metrics, id);
    if (!sample) continue;
    const time = Date.parse(sample.measuredAt || snapshot.capturedAt);
    if (!Number.isFinite(time) || (days && time < now - days * 86400000)) continue;
    const conflict = share && (sample.conflict || byTime.has(time) && byTime.get(time)?.value !== sample.value);
    byTime.set(time, conflict ? null : { time, value: sample.value });
  }
  return [...byTime.values()].filter(Boolean).sort((left, right) => left.time - right.time);
}

export function displayedMetric(metrics, id) {
  return { id, label: metricLabels[id] || id, value: metricValue(metrics, id) };
}

export function metricColumn(summary, count, people) {
  const field = !summary?.[count]?.coverage && summary?.[people]?.coverage ? people : count;
  return { field, label: metricLabels[field], ...summary?.[field] };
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
