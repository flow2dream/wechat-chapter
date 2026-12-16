const DAY = 86_400_000;
const localDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function shanghaiDay(value) {
  const time = typeof value === 'number' ? value : new Date(value ?? '').getTime();
  return Number.isFinite(time) ? localDate.format(time) : '';
}

export function validDay(day) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
    && new Date(day).toISOString().slice(0, 10) === day;
}

// 对日期标签做日历运算。最近 1 天从截止日的上海零点开始。
export function firstDay(last, days) {
  return new Date(Date.parse(last) - (days - 1) * DAY).toISOString().slice(0, 10);
}

export function publicationCutoff(days, now = Date.now()) {
  return Date.parse(`${firstDay(shanghaiDay(now), days)}T00:00:00+08:00`);
}

export function readingRange(daily, range, start, end) {
  if (range === 'custom') {
    if (!validDay(start) || !validDay(end)) return { error: '请选择完整的开始和结束日期。', days: [] };
    if (start > end) return { error: '开始日期不能晚于结束日期。', days: [] };
    return { start, end, days: daily.filter(item => item.day >= start && item.day <= end) };
  }
  const last = daily.at(-1)?.day;
  const first = range && last ? firstDay(last, range) : daily[0]?.day;
  return { start: first, end: last, days: daily.filter(item => !first || item.day >= first) };
}

export function readingPoints(days, mode, field = 'reads') {
  const points = [];
  for (const row of days) {
    const metric = row[mode]?.[field];
    if (Number.isFinite(metric?.value)) points.push({ day: row.day, ...metric });
  }
  return points;
}

export function readingRangeSummary(points, mode) {
  if (!points.length) return null;
  return mode === 'daily' ? points.reduce((sum, point) => sum + point.value, 0) : points.at(-1).value;
}

// 微信发表列表可能只到分钟。秒级明确倒序以及预测本身晚于发表仍不允许。
export function uploadMinuteOverlap(publishedAt, uploadedAt) {
  const published = Date.parse(publishedAt);
  const uploaded = Date.parse(uploadedAt);
  return published % 60000 === 0 && uploaded > published && uploaded < published + 60000;
}
