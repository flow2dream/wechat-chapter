import { isWechatArticleTitle } from './wechat-content-filter.js';
import { firstDay, shanghaiDay, validDay } from '../src/wechat-range.js';
import { isCount, isCumulative, metricFields, preferMetric } from '../src/wechat-metrics.js';
export function researchRange(input={}, now=new Date()) {
  const end = input.end || shanghaiDay(now);
  if (!validDay(end)) throw new Error('分析日期无效');
  const start = input.start || firstDay(end, 10);
  if (!validDay(start)) throw new Error('分析日期无效');
  if(start>end) throw new Error('开始日期不能晚于结束日期');
  return {start,end};
}
export function parseHotBoard(html, fetchedAt=new Date().toISOString()) {
  const match=html.match(/<!--s-data:([\s\S]*?)-->/);
  if(!match) throw new Error('热榜页面结构已变化，未读取到真实热点');
  const cards=JSON.parse(match[1]).data?.cards || [];
  const rows=cards.flatMap(card=>card.component==='hotList'?card.content || []:[]);
  const seen=new Set();
  const results=[];
  for(const row of rows){
    const title=String(row.word || row.query || '').trim();
    let url;try{url=new URL(row.rawUrl || row.url);if(url.protocol!=='https:')continue;}catch{continue;}
    if(!title||seen.has(title))continue;seen.add(title);
    results.push({id:`hot-${results.length+1}`,title:title.slice(0,180),rank:Number.isFinite(Number(row.index))?Number(row.index):null,heat:String(row.hotScore || ''),url:url.href,platform:'百度热搜',fetchedAt});
  }
  if(!results.length)throw new Error('热榜返回为空，未使用模拟热点');
  return results.slice(0,30);
}
export async function fetchHotBoard() {
  const response=await fetch('https://top.baidu.com/board?tab=realtime',{signal:AbortSignal.timeout(20000),headers:{'User-Agent':'Mozilla/5.0'}});
  if(!response.ok)throw new Error(`热搜获取失败 HTTP ${response.status}`);
  return parseHotBoard(await response.text());
}
export function analyzeReading(records,range) {
  const articles=new Map();
  for(const row of records){
    if(row.pageType==='drafts'||!isWechatArticleTitle(row.title)||!Number.isFinite(Date.parse(row.capturedAt)))continue;
    for(const metric of row.metrics || []){
      const kind = metricFields.reads.includes(metric.name) ? '次数' : metricFields.readers.includes(metric.name) ? '人数' : null;
      if (!kind || !isCount(metric)) continue;
      const explicit=/^day:(\d{4}-\d{2}-\d{2})$/.exec(metric.period || '');
      if (explicit ? !validDay(explicit[1]) : !isCumulative(metric.period)) continue;
      const day = explicit?.[1] || shanghaiDay(row.capturedAt);
      if(day<range.start||day>range.end)continue;
      if(!articles.has(row.contentId))articles.set(row.contentId,{id:row.contentId,title:row.title,publishedAt:row.publishedAt || null,daily:new Map(),cumulative:new Map()});
      const article=articles.get(row.contentId);const map=explicit?article.daily:article.cumulative;const key=explicit?`${kind}:${day}`:kind;
      const prev=map.get(key);
      const names = kind === '次数' ? metricFields.reads : metricFields.readers;
      if (!prev || row.capturedAt > prev.at || (row.capturedAt === prev.at && preferMetric(metric, prev.metric, names))) {
        map.set(key, { kind, value: metric.value, at: row.capturedAt, day, metric });
      }
    }
  }
  return [...articles.values()].map(article=>{
    const daily=article.daily.size>0;const rows=[...(daily?article.daily:article.cumulative).values()];
    const kind=rows.some(row=>row.kind==='次数')?'次数':'人数';const selected=rows.filter(row=>row.kind===kind);
    return {id:article.id,title:article.title,publishedAt:article.publishedAt,mode:daily?'区间日数据合计':'区间最新累计值',metric:`阅读${kind}`,value:selected.reduce((sum,row)=>sum+row.value,0),days:selected.length,lastObservedAt:selected.map(row=>row.at).sort().at(-1)};
  }).sort((a,b)=>Number(b.mode==='区间日数据合计')-Number(a.mode==='区间日数据合计')||a.metric.localeCompare(b.metric)||b.value-a.value);
}
