import { isWechatArticleTitle } from './wechat-content-filter.js';
const aliases = { reads: ['阅读次数','阅读量','浏览量','图文阅读次数','阅读'], readers: ['阅读人数','图文阅读人数'] };
const localDay = value => {
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(time) : '';
};
export function aggregateWechatDays(records) {
  const buckets = new Map();
  for (const record of records) {
    if (record.pageType === 'drafts' || !isWechatArticleTitle(record.title)) continue;
    for (const [kind,names] of Object.entries(aliases)) {
      const groups = new Map();
      for (const metric of record.metrics || []) {
        if (!names.includes(metric.name) || !Number.isFinite(metric.value) || metric.value < 0 || !['count','人','次',undefined,null,''].includes(metric.unit)) continue;
        const explicit = /^day:(\d{4}-\d{2}-\d{2})$/.exec(metric.period || '');
        if (!explicit && metric.period && !['total','累计','全部'].includes(metric.period)) continue;
        const day = explicit?.[1] || localDay(record.capturedAt);
        if (!day || !Number.isFinite(Date.parse(day))) continue;
        const mode = explicit ? 'daily' : 'cumulative';
        const key = `${day}|${mode}`;
        const prior = groups.get(key);
        if (!prior || names.indexOf(metric.name) < names.indexOf(prior.metric.name)) groups.set(key,{metric,day,mode});
      }
      for (const {metric,day,mode} of groups.values()) {
        const key = `${day}|${mode}|${kind}|${record.contentId}`;
        const time = Date.parse(record.capturedAt);
        const prior = buckets.get(key);
        if (!prior || time >= prior.time) buckets.set(key,{day,mode,kind,value:metric.value,time,contentId:record.contentId});
      }
    }
  }
  const days = new Map();
  for (const entry of buckets.values()) {
    if (!days.has(entry.day)) days.set(entry.day,{day:entry.day,daily:{},cumulative:{}});
    const group=days.get(entry.day)[entry.mode];
    if (!group[entry.kind]) group[entry.kind]={value:0,coverage:0};
    group[entry.kind].value+=entry.value; group[entry.kind].coverage++;
  }
  return [...days.values()].sort((a,b)=>a.day.localeCompare(b.day));
}
