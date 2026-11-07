const dateTime = day => Date.parse(`${day}T00:00:00+08:00`);
const validDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(dateTime(day)) && new Date(dateTime(day)+8*3600000).toISOString().slice(0,10)===day;
export function readingRange(daily, range, start, end) {
  if (range === 'custom') {
    if (!validDay(start) || !validDay(end)) return {error:'请选择完整的开始和结束日期。',days:[]};
    if (start > end) return {error:'开始日期不能晚于结束日期。',days:[]};
    return {start,end,days:daily.filter(item=>item.day>=start&&item.day<=end)};
  }
  const last = daily.at(-1)?.day;
  const first = range && last ? new Date(dateTime(last) - (range-1)*86400000 + 8*3600000).toISOString().slice(0,10) : daily[0]?.day;
  return {start:first,end:last,days:daily.filter(item=>!first||item.day>=first)};
}
export function readingRangeSummary(points, mode) {
  if (!points.length) return null;
  return mode==='daily' ? points.reduce((sum,point)=>sum+point.value,0) : points.at(-1).value;
}
