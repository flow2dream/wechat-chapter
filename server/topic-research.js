import {randomUUID} from 'node:crypto';
import {createBuiltInPlugins} from './plugin-registry.js';
import {researchRange} from './topic-research-data.js';
import { nullLogger } from './app-logger.js';
import {saveHotspotSnapshot} from './hot-trends.js';
export {researchRange,parseHotBoard,fetchHotBoard,analyzeReading} from './topic-research-data.js';

/** 归一化用于比对的标题/ID：去空白、去首尾 #、转小写。 */
const normalizeKey = value => String(value ?? '').trim().replace(/^#+|#+$/g, '').replace(/\s+/g, ' ').toLowerCase();

/**
 * 为一批证据建「引用写法 → 证据 ID」的映射。
 *
 * 实测模型并不总是逐字复制 ID：常见写法有名次（`#1`、`1`）、平台+名次（`weibo#1`、
 * `微博热搜#1`）和标题。这些写法能确定性地映射回证据，映射不唯一时按未知处理，
 * 不做任何猜测——宁可拒绝，也不凭近似给候选配上不存在的来源。
 */
function citationAliases(list, { withRank = false } = {}) {
  const map = new Map();
  const add = (key, id) => {
    if (!key) return;
    const current = map.get(key);
    // 同一个写法命中多条证据时标记为歧义，后续一律视为未知。
    if (current === undefined) map.set(key, id);
    else if (current !== id) map.set(key, null);
  };
  for (const item of list) {
    add(normalizeKey(item.id), item.id);
    add(normalizeKey(item.title), item.id);
    if (withRank && Number.isFinite(Number(item.rank))) {
      const rank = Number(item.rank);
      // 证据 ID 自带平台前缀（weibo-1）：模型也常写成「weibo#1」。
      const idPrefix = /^(.+)-\d+$/.exec(String(item.id))?.[1] ?? '';
      for (const platform of [idPrefix, item.platform, item.platform ? String(item.platform).replace(/热搜|热榜/g, '') : '']) {
        if (!platform) continue;
        add(`${normalizeKey(platform)}#${rank}`, item.id);
        add(`${normalizeKey(platform)}-${rank}`, item.id);
      }
      add(`#${rank}`, item.id);
      add(String(rank), item.id);
    }
  }
  return map;
}

/** 引用字段容错：模型可能直接给一个字符串而不是数组。 */
function toTokenList(value) {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' || typeof value === 'number') return [value];
  return null; // 其它类型视为格式无效
}

/** 把模型给的引用数组解析成证据 ID：返回命中的 ID 与无法解析的原始写法。 */
function resolveCitations(tokens, aliases) {
  const ids = [];
  const unknown = [];
  for (const token of toTokenList(tokens) ?? []) {
    if (typeof token !== 'string' && typeof token !== 'number') { unknown.push(token); continue; }
    const id = aliases.get(normalizeKey(token));
    if (id) { if (!ids.includes(id)) ids.push(id); }
    else unknown.push(token);
  }
  return { ids, unknown };
}

/**
 * 校验候选选题：解析引用、去掉重复标题、按插件配置要求证据。
 *
 * 纯函数，不写库；生成阶段用它判断「这批候选有没有救」，入库阶段再跑一次同样的
 * 判定，两处结论必然一致。
 */
export function validateCandidates({ recommendations, hotspots, articles, existingTitles, config }) {
  const existing = new Set((existingTitles ?? []).map(normalizeKey));
  const hotAliases = citationAliases(hotspots, { withRank: true });
  const artAliases = citationAliases(articles);
  const accepted = [];
  const rejected = [];
  for (const topic of recommendations ?? []) {
    const cited = { hotspotIds: topic?.hotspotIds ?? [], articleIds: topic?.articleIds ?? [] };
    const hotTokens = toTokenList(topic?.hotspotIds);
    const artTokens = toTokenList(topic?.articleIds);
    if (typeof topic?.title !== 'string' || !topic.title.trim() || hotTokens === null || artTokens === null) {
      rejected.push({ title: typeof topic?.title === 'string' ? topic.title : '无标题候选', reason: '输出缺少标题或引用格式无效', cited });
      continue;
    }
    const title = normalizeKey(topic.title);
    if (existing.has(title)) {
      rejected.push({ title: topic.title, reason: '与已有标题重复', cited });
      continue;
    }
    const hot = resolveCitations(hotTokens, hotAliases);
    const art = resolveCitations(artTokens, artAliases);
    const matchedHotspots = hotspots.filter(item => hot.ids.includes(item.id));
    const matchedArticles = articles.filter(item => art.ids.includes(item.id));
    const problems = [];
    if (hot.unknown.length) problems.push(`热点引用无法匹配：${hot.unknown.slice(0, 3).join('、')}`);
    if (art.unknown.length) problems.push(`文章引用无法匹配：${art.unknown.slice(0, 3).join('、')}`);
    if (config.requiresHotspots && !matchedHotspots.length) problems.push('没有引用任何热点');
    if ((config.requiresArticles || articles.length > 0) && !matchedArticles.length) problems.push('没有引用任何阅读样本');
    if (problems.length) {
      rejected.push({ title: topic.title, reason: problems.join('；'), cited });
      continue;
    }
    existing.add(title);
    accepted.push({ topic, hotspots: matchedHotspots, articles: matchedArticles });
  }
  return { accepted, rejected };
}

export function createTopicResearch({store,modelGateway,hotSource,registry=createBuiltInPlugins({hotSource}),logger=nullLogger}) {
  let active=null;
  for(const run of store.topicResearchRuns())if(run.status==='running'){run.status='failed';run.error='应用重启，任务已中断，请重新生成';store.saveTopicResearch(run);}
  const save=run=>store.saveTopicResearch(run);
  async function execute(run,plugin) {
    const config=plugin.manifest.topicGeneration;
    const step=async(id,work)=>{
      const index=run.steps.findIndex(item=>item.id===id);
      if(index<0||run.steps[index].status!=='pending'||run.steps.slice(0,index).some(item=>item.status!=='succeeded'))throw new Error('选题步骤顺序或声明不匹配');
      const current=run.steps[index];current.status='running';current.startedAt=new Date().toISOString();save(run);
      await work();current.status='succeeded';current.finishedAt=new Date().toISOString();save(run);
    };
    const existingTitles=[...store.wechatResearchTitles(),...store.topics().map(item=>item.title)];
    // 生成 + 引用校验的重试：模型漂移（引用了不存在的证据 ID）与结构漂移一样是随机的，
    // 同一提示词重试通常就能恢复。以前这种失败直接判死并提示「请调整方向」，
    // 把模型引用格式的问题错报成用户的选题方向问题。
    let validation={accepted:[],rejected:[]};
    let attempts=0;
    try{
      const result=await registry.invoke(plugin.manifest.id,'generate',{
        prompt:run.prompt,profile:run.profile,range:run.range,existingTitles,
      },{
        step,
        readSnapshots:()=>store.wechatResearchSnapshots(),
        setEvidence:({hotspots,articles,articleCount,warnings})=>{
          if(hotspots!==undefined){if(!Array.isArray(hotspots)||hotspots.length>100||hotspots.some(item=>!item||typeof item.id!=='string'||!item.id||typeof item.title!=='string'||!/^https?:\/\//.test(item.url))||new Set(hotspots.map(item=>item.id)).size!==hotspots.length)throw new Error('选题热点输出格式错误');run.hotspots=hotspots;
            // 热点快照：本次抓取的榜单留档，供热点趋势页与下一次抓取对比。
            try{saveHotspotSnapshot({store,hotspots,researchId:run.id,pluginId:plugin.manifest.id});}catch{/* 快照失败不阻断选题 */}
          }
          if(articles!==undefined){if(!Array.isArray(articles)||articles.length>100||articles.some(item=>!item||typeof item.id!=='string'||!item.id||typeof item.title!=='string'||!Number.isFinite(item.value)||item.value<0)||new Set(articles.map(item=>item.id)).size!==articles.length)throw new Error('选题文章证据格式错误');run.articles=articles;}
          if(articleCount!==undefined)run.articleCount=articleCount;
          if(warnings!==undefined)run.warnings=warnings;
          save(run);
        },
        generateTopics:async input=>{
          if(!modelGateway.configured)throw new Error('尚未配置模型服务，请在设置中连接模型后重试');
          run.model=modelGateway.model;
          const startedAt=Date.now();
          let lastStreamSave=0,lastStreamLength=0;
          let lastTopics=[];
          // 最多 3 次模型调用；每次都是完整的一次生成，超时就停，避免任务无限拖长。
          for(let attempt=0;attempt<3;attempt+=1){
            attempts+=1;
            lastTopics=await modelGateway.generateTopics({...input,onStream:text=>{
              // 实时回写模型已输出的内容，界面据此逐条展示候选标题；
              // 节流写库：最多每 250ms 一次，或累计新增 400 字时立即写。
              const now=Date.now();
              run.streamText=String(text??'').slice(0,12000);
              if(now-lastStreamSave>=250||run.streamText.length-lastStreamLength>=400){lastStreamSave=now;lastStreamLength=run.streamText.length;save(run);}
            },onAttempt:report=>{
              // 每次模型调用都留档，包含提前中止时已经收到的正文。
              const savedReport={...report,attempt:(run.modelAttempts?.length??0)+1};
              run.modelAttempts=[...(run.modelAttempts??[]),savedReport];
              const log=report.ok?logger.info:logger.warn;
              log('model', `选题生成第 ${savedReport.attempt} 次${report.ok?'成功':'失败'}（${report.requestFormat||'json'}）`, String(report.error||'').slice(0,300));
              if(report.modelOutput)run.modelOutput=report.modelOutput.slice(0,12000);
              save(run);
            }});
            validation=validateCandidates({recommendations:lastTopics,hotspots:run.hotspots,articles:run.articles,existingTitles,config});
            // 网关层已剔除引用不合格的候选，这里把它的剔除原因一并展示，避免用户只看到变少的条数。
            const gatewayRejected=Array.isArray(modelGateway.lastRejected)?modelGateway.lastRejected:[];
            if(validation.accepted.length){delete run.generationRetry;run.rejected=[...gatewayRejected,...validation.rejected];save(run);return lastTopics;}
            if(attempt>=2||Date.now()-startedAt>150_000)break;
            run.generationRetry=`引用校验未通过，正在第 ${attempt+2} 次生成`;
            save(run);
          }
          delete run.generationRetry;
          run.rejected=[...(Array.isArray(modelGateway.lastRejected)?modelGateway.lastRejected:[]),...validation.rejected];
          save(run);
          // 返回最后一次候选而不是空数组：宿主校验阶段会重算出同样的拒绝原因，
          // 错误信息里的候选数量才是真实值。
          return lastTopics;
        },
      });
      if(!Array.isArray(result?.recommendations)||result.recommendations.length>20)throw new Error('选题方式必须返回不超过 20 条 recommendations');
      await step('host-validate',async()=>{
        // 以插件最终返回的 candidates 为准重新校验：插件可以不经过 context.generateTopics
        // 直接给出 recommendations，只依赖生成阶段算出的结果会漏掉这类插件。
        validation=validateCandidates({recommendations:result.recommendations,hotspots:run.hotspots,articles:run.articles,existingTitles,config});
        const saved=[];
        for(const {topic,hotspots,articles} of validation.accepted){
          const sources=hotspots.length?hotspots.map(item=>({label:`${item.platform} · ${item.title}`,url:item.url,age:item.fetchedAt})):articles.map(item=>({label:`本机阅读记录 · ${item.title}`,url:'',age:item.lastObservedAt}));
          saved.push(store.saveTopic({...topic,title:topic.title.trim().slice(0,100),category:typeof topic.category==='string'?topic.category.slice(0,40):'创作灵感',summary:typeof topic.summary==='string'?topic.summary.slice(0,500):'',angle:typeof topic.angle==='string'?topic.angle.slice(0,300):'',tags:Array.isArray(topic.tags)?topic.tags.filter(tag=>typeof tag==='string').slice(0,5):[],score:Number.isFinite(topic.score)?Math.max(0,Math.min(100,topic.score)):null,status:'AI推荐',createdAt:new Date().toISOString(),id:randomUUID(),researchId:run.id,generator:run.plugin,evidence:{hotspots,articles,range:run.range},sources,verificationNotes:topic.verificationNotes||'推荐依据不等于事实核验，发布前请核实相关内容。'}));
        }
        run.rejected=validation.rejected;
        run.results=saved.map(item=>({id:item.id,title:item.title,reasoningSummary:item.reasoningSummary,hotspotIds:item.hotspotIds,articleIds:item.articleIds}));run.topicIds=saved.map(item=>item.id);
        logger.info('topic', `选题生成完成：入库 ${saved.length} 个`, `模式 ${run.plugin?.name} · 模型 ${run.model||'未知'}`);
        if(!saved.length)throw new Error(`本次 ${validation.rejected.length} 个候选都没通过引用校验（模型引用的证据 ID 与本次输入不匹配），已自动重试 ${Math.max(attempts,run.modelAttempts?.length??0)} 次。请重试或调整补充方向。`);
      });
      run.status='succeeded';
    }catch(error){
      run.status='failed';run.error=error.message;
      logger.error('topic', '选题生成失败', String(error.message||'').slice(0,500));
      // 模型漂移时把原文留下来：失败界面只有一句结论，用户无法判断该改提示词还是重试。
      if(typeof error?.modelOutput==='string'&&error.modelOutput.trim())run.modelOutput=error.modelOutput.slice(0,12000);
      const current=run.steps.find(item=>item.status==='running');if(current){current.status='failed';current.finishedAt=new Date().toISOString();}
    }
    finally{delete run.generationRetry;run.finishedAt=new Date().toISOString();save(run);active=null;}
  }
  return {start(input={}){
    const pluginId=input.modeId || input.pluginId || registry.list().find(item=>item.enabled&&item.manifest.type==='topic-generator')?.manifest.id;
    if(!pluginId)throw new Error('没有启用的选题方式，请先检查选题设置');
    const plugin=registry.get(pluginId);
    if(plugin.manifest.type!=='topic-generator')throw new Error('所选方式不是选题生成方式');
    if(active){if(active.plugin.id!==pluginId)throw new Error('另一个选题任务正在运行，请先完成当前任务');return active;}
    const run={id:randomUUID(),plugin:{id:plugin.manifest.id,name:plugin.manifest.name,version:plugin.manifest.version},status:'running',createdAt:new Date().toISOString(),range:researchRange(input),prompt:String(input.prompt||'').slice(0,500),profile:store.getSetting('account')?.profile||'',steps:[...plugin.manifest.topicGeneration.steps,{id:'host-validate',label:'引用校验与标题去重'}].map(item=>({...item,status:'pending'})),hotspots:[],articles:[],topicIds:[]};
    save(run);active=run;
    logger.info('topic', `开始生成选题：${plugin.manifest.name}`, `范围 ${run.range.start} ~ ${run.range.end}`);
    void execute(run,plugin);return run;
  }};
}
