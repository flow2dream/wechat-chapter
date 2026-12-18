import { inferWechatMetricName, metricDefinitions } from './wechat-metric-names.js';

export { metricDefinitions };
export const metricFields = Object.fromEntries(metricDefinitions.map(({ id, names }) => [id, names]));
export const metricLabels = Object.fromEntries(metricDefinitions.map(({ id, label }) => [id, label]));
const peopleFields = new Set(['readers', 'likers', 'favoriters', 'recommenders', 'commenters']);
const fieldByName = new Map(metricDefinitions.flatMap(({ id, names }) => names.map(name => [name, id])));
const cumulativePeriods = new Set(['total', '累计', '全部', 'lifetime', 'all']);
const metricUnits = new Set(['count', '次', '个', '人', 'views']);
const sharePriority = new Map([['分享', 3], ['分享次数', 2], ['分享人数', 1]]);

function shareSource(metric) {
  if (!/分享|转发|share|forward/i.test(metric?.name ?? '')) return '';
  const name = inferWechatMetricName(metric.name);
  if (name === '分享' && metric.unit === '人') return '分享人数';
  if (name === '分享' && metric.unit === '次') return '分享次数';
  return sharePriority.has(name) ? name : '';
}

export const isShareMetric = metric => Boolean(shareSource(metric));

export const isCumulative = period => !period || cumulativePeriods.has(period);
export function isCount(metric) {
  if (!Number.isFinite(metric?.value) || metric.value < 0 || metric.conflict) return false;
  const source = shareSource(metric);
  if (source) {
    if (!Number.isSafeInteger(metric.value)) return false;
    if (metric.unit === '人') return source === '分享人数';
    if (metric.unit === '次' || metric.unit === 'views') return source === '分享次数';
    return !metric.unit || metricUnits.has(metric.unit);
  }
  const field = fieldByName.get(metric.name);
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
  const priority = sharePriority.get(shareSource(incoming)) - sharePriority.get(shareSource(previous));
  if (priority) return priority > 0 ? incoming : previous;
  if (!previous.conflict && !incoming.conflict && previous.value === incoming.value) return previous;
  const values = new Set([...(previous.candidates ?? [previous.value]), ...(incoming.candidates ?? [incoming.value])]);
  return { ...previous, value: null, conflict: true, candidates: [...values].sort((left, right) => left - right) };
}

function shareSample(metrics) {
  let latest;
  for (const metric of metrics) {
    if (!isShareMetric(metric) || !isCumulative(metric.period) || (!metric.conflict && !isCount(metric))) continue;
    latest = mergeShareSample(latest, metric);
  }
  return latest;
}

export function shareConflict(metrics, id) {
  if (id !== 'shares' || !Array.isArray(metrics)) return null;
  const sample = shareSample(metrics);
  return sample?.conflict ? sample.candidates : null;
}

// Never combine people, rates, daily values, or duplicate aliases with cumulative counts.
export function metricSample(metrics, id) {
  const names = metricFields[id];
  if (!Array.isArray(names) || !Array.isArray(metrics)) return null;
  if (id === 'shares') {
    const sample = shareSample(metrics);
    return sample && !sample.conflict ? sample : null;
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
  return { value: values.length ? values.reduce((sum, value) => sum + value, 0) : null, coverage: values.length };
}

// 核心字段的判断只使用当次快照。阅读人数、收藏等有赖于后台提供相应列。
export const coreFields = { publishedAt: '发布时间', reads: '阅读次数', likes: '点赞', shares: '分享' };
export function collectionCoverageNote(run) {
  if (run?.analysisTotal) return '单篇分析已匹配 ' + run.itemCount + '/' + run.analysisTotal + ' 篇。仅统计发表后 30 天内的数据，详见文章详情。';
  if (!run?.coverage) return shareCoverageNote(run || {});
  const details = Object.entries({ ...coreFields, readers: '阅读人数', favorites: '收藏', recommenders: '在看', commenters: '留言' })
    .map(([key, label]) => label + ' ' + run.coverage[key] + '/' + run.itemCount);
  return '本轮实测（篇） ' + details.join(' · ') + (run.capped ? ' · 已达到安全上限' : '')
    + (run.stalled ? ' · 翻页未完成，请重试' : '')
    + (run.recoveredDates ? ' · 补齐 ' + run.recoveredDates + ' 篇发布时间' : '');
}

export function shareCoverageNote(run) {
  if (!Number.isInteger(run.shareCoverage) || !run.itemCount) return '';
  const missing = run.itemCount - run.shareCoverage;
  return `本轮读到分享 ${run.shareCoverage}/${run.itemCount} 篇` + (missing ? `，另有 ${missing} 篇未读到有效值` : '');
}

export function metricTrend(snapshots, id, days = 0, now = Date.now()) {
  const byTime = new Map();
  const share = id === 'shares';
  for (const snapshot of snapshots) {
    const sample = share ? shareSample(snapshot.metrics ?? []) : metricSample(snapshot.metrics, id);
    if (!sample) continue;
    const time = Date.parse(sample.measuredAt || snapshot.capturedAt);
    if (!Number.isFinite(time) || (days && time < now - days * 86400000)) continue;
    byTime.set(time, share ? mergeShareSample(byTime.get(time), { ...sample, measuredAt: sample.measuredAt || snapshot.capturedAt }) : sample);
  }
  return [...byTime].filter(([, sample]) => !sample.conflict).map(([time, sample]) => ({ time, value: sample.value }))
    .sort((left, right) => left.time - right.time);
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
      difference = order === 'captured' ? newest(a, b, 'lastSeenAt')
        : timestamp(b.publishedAt || b.firstSeenAt) - timestamp(a.publishedAt || a.firstSeenAt);
    }
    return difference || newest(a, b, 'lastSeenAt') || String(a.id || '').localeCompare(String(b.id || ''));
  });
}
