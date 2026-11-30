import {analyzeReading} from '../topic-research-data.js';
import {fetchMultiPlatformHotspots,normalizeHotPlatformIds,hotPlatforms,defaultHotPlatformIds} from '../hot-sources.js';

let configuredPlatformReader = null;

export function configureHotPlatforms(reader) {
  configuredPlatformReader = typeof reader === 'function' ? reader : null;
}

export function createTopicPlugins({hotSource=null,fetchImpl=fetch,store=null,readPlatforms=null,hotspotFetcher=fetchMultiPlatformHotspots}={}) {
  const readingStep={id:'reading',label:'分析近期阅读'};
  const modelStep={id:'generate',label:'AI 综合生成'};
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

