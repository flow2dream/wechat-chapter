import {analyzeReading} from '../topic-research-data.js';
import {fetchMultiPlatformHotspots,normalizeHotPlatformIds,hotPlatforms,defaultHotPlatformIds} from '../hot-sources.js';

const rssMaxFeeds = 20;
const rssMaxItems = 30;
const rssTimeoutMs = 10_000;
const rssUserAgent = 'GaoxuTopicBot/1.0 (+https://localhost; local single-user workspace)';

/** 设置页与插件共用的订阅源校验：只接受 http/https，去重，最多 20 条。 */
export function normalizeRssFeeds(input,{strict=false}={}) {
  if(input===undefined||input===null)return [];
  if(typeof input==='string')input=[input];
  if(!Array.isArray(input)){if(strict)throw new Error('RSS 订阅源必须是字符串数组');return [];}
  if(strict&&input.length>rssMaxFeeds)throw new Error(`RSS 订阅源最多 ${rssMaxFeeds} 条`);
  const seen=new Set(),feeds=[];
  for(const raw of input){
    if(typeof raw!=='string'||!raw.trim()){if(strict)throw new Error('RSS 订阅地址不能为空');continue;}
    let url;
    try{url=new URL(raw.trim());}catch{if(strict)throw new Error(`RSS 订阅地址无效：${raw.trim().slice(0,80)}`);continue;}
    if(!['http:','https:'].includes(url.protocol)){if(strict)throw new Error('RSS 订阅地址必须使用 http 或 https');continue;}
    if(seen.has(url.href))continue;
    seen.add(url.href);feeds.push(url.href);
    if(feeds.length>=rssMaxFeeds)break;
  }
  return feeds;
}

const entityMap={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
function decodeEntities(value) {
  return String(value).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g,(whole,name)=>{
    if(name[0]==='#'){const code=name[1]==='x'||name[1]==='X'?Number.parseInt(name.slice(2),16):Number.parseInt(name.slice(1),10);return Number.isFinite(code)&&code>0&&code<=0x10ffff?String.fromCodePoint(code):whole;}
    return entityMap[name.toLowerCase()]??whole;
  });
}
function stripMarkup(value) {
  return decodeEntities(String(value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1')).replace(/<[^>]*>/g,' ').replace(/&[a-zA-Z]+;/g,match=>entityMap[match.slice(1,-1)]??match).replace(/\s+/g,' ').trim();
}
function tagText(xml,names) {
  for(const name of names){
    const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const match=new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`,'i').exec(xml);
    if(!match)continue;
    const value=stripMarkup(match[1]);
    if(value)return value;
  }
  return '';
}
function tagLink(xml) {
  const plain=tagText(xml,['link','guid','id']);
  if(plain)return plain;
  for(const match of xml.matchAll(/<(?:atom:)?link\b([^>]*)\/?>/gi)){
    const href=/href\s*=\s*["']([^"']+)["']/i.exec(match[1]);
    if(!href)continue;
    const rel=/rel\s*=\s*["']([^"']+)["']/i.exec(match[1]);
    if(rel&&!['alternate','self'].includes(rel[1].toLowerCase()))continue;
    return decodeEntities(href[1].trim());
  }
  return '';
}
function httpUrl(value) {
  if(!value)return '';
  try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)?url.href:'';}catch{return '';}
}

/** 轻量 RSS 2.0 / Atom 解析：不引入第三方依赖。 */
export function parseFeed(xml) {
  const source=String(xml??'');
  const items=[];
  for(const block of source.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)){
    const raw=block[0];
    const title=tagText(raw,['title']);
    const link=httpUrl(tagLink(raw));
    if(!title||!link)continue;
    const publishedAt=tagText(raw,['pubDate','published','updated','dc:date','lastBuildDate']);
    const description=tagText(raw,['description','summary','content','content:encoded']);
    items.push({title:title.slice(0,180),url:link,publishedAt:Number.isFinite(Date.parse(publishedAt))?new Date(publishedAt).toISOString():null,description:description.slice(0,300)});
  }
  return items;
}

async function fetchFeedItems(feed,{fetchImpl,timeoutMs=rssTimeoutMs}={}) {
  const request=typeof fetchImpl==='function'?fetchImpl:fetch;
  const response=await request(feed,{
    method:'GET',
    redirect:'follow',
    signal:AbortSignal.timeout(timeoutMs),
    headers:{'User-Agent':rssUserAgent,Accept:'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5'},
  });
  if(!response?.ok)throw new Error(`HTTP ${response?.status ?? '未知'}`);
  const items=parseFeed(await response.text());
  if(!items.length)throw new Error('未解析到可用条目');
  return items;
}

let configuredFeedReader = null;
// 热搜平台选择同样只有一个真源：设置页写入 store，插件通过注册的读取器取用。
let configuredPlatformReader = null;
/** 宿主在注册插件前注入订阅源读取器（设置不存在时不返回订阅源）。 */
export function configureRssFeeds(reader) {
  configuredFeedReader = typeof reader === 'function' ? reader : null;
}

export function configureHotPlatforms(reader) {
  configuredPlatformReader = typeof reader === 'function' ? reader : null;
}

export function createTopicPlugins({hotSource=null,fetchImpl=fetch,store=null,readFeeds=null,readPlatforms=null,hotspotFetcher=fetchMultiPlatformHotspots}={}) {
  const readingStep={id:'reading',label:'分析近期阅读'};
  const modelStep={id:'generate',label:'AI 综合生成'};
  const rssFeeds=()=>{
    // 优先级：显式注入 > 宿主注册的设置读取器 > 注册表回传的 store，保证设置只有一个真源。
    if(typeof readFeeds==='function')return normalizeRssFeeds(readFeeds());
    if(configuredFeedReader)return normalizeRssFeeds(configuredFeedReader());
    if(store&&typeof store.getSetting==='function')return normalizeRssFeeds(store.getSetting('rss.feeds',[]));
    return [];
  };
  const hotPlatformIds=()=>{
    if(typeof readPlatforms==='function')return normalizeHotPlatformIds(readPlatforms());
    if(configuredPlatformReader)return normalizeHotPlatformIds(configuredPlatformReader());
    if(store&&typeof store.getSetting==='function')return normalizeHotPlatformIds(store.getSetting('hot.platforms',defaultHotPlatformIds));
    return [...defaultHotPlatformIds];
  };
  return [
    {
      manifest:{id:'topic-hot-reading',name:'热点＋阅读分析',version:'1.1.0',apiVersion:'1',type:'topic-generator',description:'聚合微博、抖音等平台热搜，结合近期阅读表现与账号定位生成选题。',permissions:['network:weibo.com','network:douyin.com','network:top.baidu.com','wechat.metrics.read','model.generate'],actions:['generate'],events:['topic.discovered'],configSchema:{},topicGeneration:{steps:[{id:'hotspots',label:'聚合多平台热搜'},readingStep,modelStep],requiresHotspots:true,requiresArticles:false}},
      execute:async(_action,input,context)=>{
        let hotspots=[];
        await context.step('hotspots',async()=>{
          const platforms=hotPlatformIds();
          const names=platforms.map(id=>hotPlatforms.find(item=>item.id===id)?.name??id).join('、');
          context.setEvidence({platforms,platformNames:names});
          // 显式注入的 hotSource 优先（测试与自定义场景）；否则走多平台聚合。
          if(typeof hotSource==='function'){
            hotspots=await hotSource();
            context.setEvidence({hotspots});
            return;
          }
          const result=await hotspotFetcher(platforms,{fetchImpl});
          hotspots=result.hotspots;
          const warnings=result.warnings.map(item=>item.message);
          context.setEvidence({hotspots,platformNames:names,warnings});
        });
        return generateFromReading(input,context,hotspots,false);
      },
    },
    {
      manifest:{id:'topic-reading',name:'阅读表现选题',version:'1.0.0',apiVersion:'1',type:'topic-generator',description:'从近期文章阅读表现中寻找延伸角度，不抓取外部热搜。',permissions:['wechat.metrics.read','model.generate'],actions:['generate'],events:['topic.discovered'],configSchema:{},topicGeneration:{steps:[readingStep,modelStep],requiresHotspots:false,requiresArticles:true}},
      execute:async(_action,input,context)=>generateFromReading(input,context,[],true),
    },
    {
      manifest:{
        id:'topic-rss',name:'RSS 订阅源选题',version:'1.0.0',apiVersion:'1',type:'topic-generator',
        description:'读取你配置的 RSS / Atom 订阅源，结合近期阅读表现与账号定位生成选题。',
        permissions:['network:rss-feeds','wechat.metrics.read','model.generate'],actions:['generate'],events:['topic.discovered'],configSchema:{},
        topicGeneration:{steps:[{id:'feeds',label:'抓取 RSS 订阅源'},readingStep,modelStep],requiresHotspots:false,requiresArticles:true},
      },
      execute:async(_action,input,context)=>{
        const feeds=rssFeeds();
        if(!feeds.length)throw new Error('未配置 RSS 订阅源，请在设置中填写');
        const fetchedAt=new Date().toISOString();
        let hotspots=[];
        const warnings=[];
        await context.step('feeds',async()=>{
          const collected=[];
          for(const feed of feeds){
            try{collected.push(...await fetchFeedItems(feed,{fetchImpl}));}
            catch(error){warnings.push(`订阅源 ${feed} 抓取失败：${error?.message??'未知错误'}`);}
          }
          const seen=new Set();
          for(const item of collected){
            const key=item.url||item.title;
            if(seen.has(key))continue;
            seen.add(key);
            hotspots.push({id:`rss-${hotspots.length+1}`,title:item.title,url:item.url,platform:'RSS',rank:null,heat:'',fetchedAt,publishedAt:item.publishedAt,summary:item.description});
            if(hotspots.length>=rssMaxItems)break;
          }
          context.setEvidence({hotspots});
          if(!hotspots.length)throw new Error(warnings.at(-1) ?? 'RSS 订阅源没有可用条目，请检查订阅地址');
          if(warnings.length)context.setEvidence({warnings});
        });
        return generateFromFeeds(input,context,hotspots,warnings);
      },
    },
  ];
}

async function generateFromReading(input,context,hotspots,requireReading) {
  let articles=[],warnings=[],articleCount=0;
  await context.step('reading',async()=>{
    const all=analyzeReading(context.readSnapshots(),input.range);articleCount=all.length;articles=all.slice(0,20);
    if(!all.length)warnings.push(requireReading?'所选范围没有阅读数据，请先采集或调整日期。':'所选范围没有阅读数据，本次仅结合热点与账号定位。');
    if(all.some(item=>item.mode==='区间最新累计值'))warnings.push('累计值仅作背景参考，不能作为区间新增或跨文章效果排名。');
    context.setEvidence({hotspots,articles,articleCount,warnings});
    if(requireReading&&!articles.length)throw new Error(warnings[0]);
  });
  let recommendations;
  await context.step('generate',async()=>{
    recommendations=await context.generateTopics({...input,evidence:{range:input.range,hotspots,articles,warnings,requiresHotspots:!requireReading}});
  });
  return {recommendations};
}

async function generateFromFeeds(input,context,hotspots,feedWarnings) {
  let articles=[],warnings=[...feedWarnings],articleCount=0;
  await context.step('reading',async()=>{
    const all=analyzeReading(context.readSnapshots(),input.range);articleCount=all.length;articles=all.slice(0,20);
    if(!all.length)warnings.push('所选范围没有阅读数据，本次选题依据 RSS 订阅条目与账号定位。');
    if(all.some(item=>item.mode==='区间最新累计值'))warnings.push('累计值仅作背景参考，不能作为区间新增或跨文章效果排名。');
    // RSS 条目同时作为可引用的文章证据：新装工作区还没有公众号阅读数据时，
    // 引用校验（requiresArticles）仍能通过，选题依据始终落在真实抓取到的条目上。
    const feedEvidence=hotspots.slice(0,40).map(item=>({id:item.id,title:item.title,mode:'RSS 订阅条目',metric:'订阅来源',value:0,days:0,lastObservedAt:item.fetchedAt}));
    context.setEvidence({articles:[...articles,...feedEvidence],articleCount,warnings});
  });
  let recommendations;
  await context.step('generate',async()=>{
    const evidence={range:input.range,hotspots,articles:[...articles,...hotspots.slice(0,40).map(item=>({id:item.id,title:item.title,mode:'RSS 订阅条目',metric:'订阅来源',value:0,days:0}))],warnings,requiresHotspots:false};
    recommendations=await context.generateTopics({...input,evidence});
  });
  return {recommendations};
}