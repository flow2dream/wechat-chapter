import { isWechatArticleTitle } from './wechat-content-filter.js';
import { isCount, isCumulative, metricFields, preferMetric } from '../src/wechat-metrics.js';
import { shanghaiDay, validDay } from '../src/wechat-range.js';

function addToDay(days, entry) {
  if (!days.has(entry.day)) days.set(entry.day, { day: entry.day, daily: {}, cumulative: {} });
  const group = days.get(entry.day)[entry.mode];
  if (!group[entry.kind]) group[entry.kind] = { value: 0, coverage: 0 };
  group[entry.kind].value += entry.value;
  group[entry.kind].coverage++;
  if (entry.derived) group[entry.kind].estimatedCoverage = (group[entry.kind].estimatedCoverage ?? 0) + 1;
}

/** 仅在连续两个自然日都有快照时估算阅读次数。跨天去重的人数不可相减。 */
function deriveDailyFromCumulative(buckets) {
  const series = new Map();
  for (const entry of buckets.values()) {
    if (entry.mode !== 'cumulative' || entry.kind !== 'reads') continue;
    const key = entry.contentId;
    if (!series.has(key)) series.set(key, []);
    series.get(key).push(entry);
  }
  const derived = new Map();
  for (const rows of series.values()) {
    rows.sort((a, b) => a.day.localeCompare(b.day) || a.time - b.time);
    for (let index = 1; index < rows.length; index++) {
      const previous = rows[index - 1];
      const current = rows[index];
      if (Date.parse(current.day) - Date.parse(previous.day) !== 86_400_000) continue;
      const explicitKey = `${current.day}|daily|${current.kind}|${current.contentId}`;
      if (buckets.has(explicitKey)) continue;
      const value = current.value - previous.value;
      if (value >= 0) derived.set(explicitKey, { ...current, mode: 'daily', value, derived: true });
    }
  }
  return derived;
}

export function aggregateWechatDays(records) {
  const buckets = new Map();
  for (const record of records) {
    if (record.pageType === 'drafts' || !isWechatArticleTitle(record.title)) continue;
    const time = Date.parse(record.capturedAt);
    if (!Number.isFinite(time)) continue;
    const capturedDay = shanghaiDay(time);
    for (const kind of ['reads', 'readers']) {
      const names = metricFields[kind];
      const groups = new Map();
      for (const metric of record.metrics || []) {
        if (!names.includes(metric.name) || !isCount(metric)) continue;
        const explicit = /^day:(\d{4}-\d{2}-\d{2})$/.exec(metric.period || '');
        if (explicit ? !validDay(explicit[1]) : !isCumulative(metric.period)) continue;
        const day = explicit?.[1] || capturedDay;
        const mode = explicit ? 'daily' : 'cumulative';
        const key = `${day}|${mode}`;
        const prior = groups.get(key);
        if (preferMetric(metric, prior?.metric, names)) groups.set(key, { metric, day, mode });
      }
      for (const { metric, day, mode } of groups.values()) {
        const key = `${day}|${mode}|${kind}|${record.contentId}`;
        const prior = buckets.get(key);
        if (!prior || time >= prior.time) buckets.set(key, { day, mode, kind, value: metric.value, time, contentId: record.contentId });
      }
    }
  }
  for (const [key, entry] of deriveDailyFromCumulative(buckets)) buckets.set(key, entry);
  const days = new Map();
  for (const entry of buckets.values()) addToDay(days, entry);
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}
