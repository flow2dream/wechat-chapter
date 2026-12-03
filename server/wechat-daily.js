import { isWechatArticleTitle } from './wechat-content-filter.js';
const aliases = { reads: ['阅读次数','阅读量','浏览量','图文阅读次数','阅读'], readers: ['阅读人数','图文阅读人数'] };
const localDay = value => {
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(time) : '';
};

function addToDay(days, entry) {
  if (!days.has(entry.day)) days.set(entry.day, { day: entry.day, daily: {}, cumulative: {} });
  const group = days.get(entry.day)[entry.mode];
  if (!group[entry.kind]) group[entry.kind] = { value: 0, coverage: 0 };
  group[entry.kind].value += entry.value;
  group[entry.kind].coverage++;
}

/** 仅对没有显式 day: 指标的文章，用相邻采集日的累计差值估算当天增量。 */
function deriveDailyFromCumulative(buckets) {
  const series = new Map();
  for (const entry of buckets.values()) {
    if (entry.mode !== 'cumulative') continue;
    const key = `${entry.kind}|${entry.contentId}`;
    if (!series.has(key)) series.set(key, []);
    series.get(key).push(entry);
  }
  const derived = new Map();
  for (const rows of series.values()) {
    rows.sort((a, b) => a.day.localeCompare(b.day) || a.time - b.time);
    for (let index = 1; index < rows.length; index++) {
      const previous = rows[index - 1];
      const current = rows[index];
      if (current.day === previous.day) continue;
      const explicitKey = `${current.day}|daily|${current.kind}|${current.contentId}`;
      if (buckets.has(explicitKey)) continue;
      const value = Math.max(0, current.value - previous.value);
      const key = explicitKey;
      const prior = derived.get(key);
      if (!prior || current.time >= prior.time) {
        derived.set(key, { day: current.day, mode: 'daily', kind: current.kind, value, time: current.time, contentId: current.contentId, derived: true });
      }
    }
  }
  return derived;
}

export function aggregateWechatDays(records) {
  const buckets = new Map();
  for (const record of records) {
    if (record.pageType === 'drafts' || !isWechatArticleTitle(record.title)) continue;
    for (const [kind, names] of Object.entries(aliases)) {
      const groups = new Map();
      for (const metric of record.metrics || []) {
        if (!names.includes(metric.name) || !Number.isFinite(metric.value) || metric.value < 0 || !['count', '人', '次', undefined, null, ''].includes(metric.unit)) continue;
        const explicit = /^day:(\d{4}-\d{2}-\d{2})$/.exec(metric.period || '');
        if (!explicit && metric.period && !['total', '累计', '全部'].includes(metric.period)) continue;
        const day = explicit?.[1] || localDay(record.capturedAt);
        if (!day || !Number.isFinite(Date.parse(day))) continue;
        const mode = explicit ? 'daily' : 'cumulative';
        const key = `${day}|${mode}`;
        const prior = groups.get(key);
        if (!prior || names.indexOf(metric.name) < names.indexOf(prior.metric.name)) groups.set(key, { metric, day, mode });
      }
      for (const { metric, day, mode } of groups.values()) {
        const key = `${day}|${mode}|${kind}|${record.contentId}`;
        const time = Date.parse(record.capturedAt);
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
