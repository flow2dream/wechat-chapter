import {randomUUID} from 'node:crypto';
import {createBuiltInPlugins} from './plugin-registry.js';
import {researchRange} from './topic-research-data.js';
export {researchRange,parseHotBoard,fetchHotBoard,analyzeReading} from './topic-research-data.js';

export function createTopicResearch({store,modelGateway,hotSource,registry=createBuiltInPlugins({hotSource})}) {
  let active=null;
  for(const run of store.topicResearchRuns())if(run.status==='running'){run.status='failed';run.error='应用重启，任务已中断，请重新生成';store.saveTopicResearch(run);}
  const save=run=>store.saveTopicResearch(run);
  async function execute(run,plugin) {
    const config=plugin.manifest.topicGeneration;
    const step=async(id,work)=>{
      const index=run.steps.findIndex(item=>item.id===id);
      if(index<0||run.steps[index].status!=='pending'||run.steps.slice(0,index).some(item=>item.status!=='succeeded'))throw new Error('插件步骤顺序或声明不匹配');
      const current=run.steps[index];current.status='running';current.startedAt=new Date().toISOString();save(run);
      await work();current.status='succeeded';current.finishedAt=new Date().toISOString();save(run);
    };
    try{
      const result=await registry.invoke(plugin.manifest.id,'generate',{
        prompt:run.prompt,profile:run.profile,range:run.range,existingTitles:[...store.wechatResearchTitles(),...store.topics().map(item=>item.title)],
      },{
        step,
        readSnapshots:()=>store.wechatResearchSnapshots(),
        setEvidence:({hotspots,articles,articleCount,warnings})=>{
          if(hotspots!==undefined){if(!Array.isArray(hotspots)||hotspots.length>100||hotspots.some(item=>!item||typeof item.id!=='string'||!item.id||typeof item.title!=='string'||!/^https?:\/\//.test(item.url))||new Set(hotspots.map(item=>item.id)).size!==hotspots.length)throw new Error('插件热点输出格式错误');run.hotspots=hotspots;}
          if(articles!==undefined){if(!Array.isArray(articles)||articles.length>100||articles.some(item=>!item||typeof item.id!=='string'||!item.id||typeof item.title!=='string'||!Number.isFinite(item.value)||item.value<0)||new Set(articles.map(item=>item.id)).size!==articles.length)throw new Error('插件文章证据格式错误');run.articles=articles;}
          if(articleCount!==undefined)run.articleCount=articleCount;
          if(warnings!==undefined)run.warnings=warnings;
          save(run);
        },
        generateTopics:async input=>{
          if(!modelGateway.configured)throw new Error('尚未配置模型服务，请在设置中连接模型后重试');
          run.model=modelGateway.model;save(run);return modelGateway.generateTopics(input);
        },
      });
      if(!Array.isArray(result?.recommendations)||result.recommendations.length>20)throw new Error('插件必须返回不超过 20 条 recommendations');
      await step('host-validate',async()=>{
        const existing=new Set([...store.topics().map(item=>item.title),...store.wechatResearchTitles()].map(title=>title.trim().toLowerCase()));
        const saved=[];run.rejected=[];
        for(const topic of result.recommendations){
          if(typeof topic?.title!=='string'||!topic.title.trim()||(topic.hotspotIds!==undefined&&!Array.isArray(topic.hotspotIds))||(topic.articleIds!==undefined&&!Array.isArray(topic.articleIds))){run.rejected.push({title:typeof topic?.title==='string'?topic.title:'无标题候选',reason:'输出缺少标题或引用格式无效'});continue;}
          const hotspots=run.hotspots.filter(item=>topic.hotspotIds?.includes(item.id));const articles=run.articles.filter(item=>topic.articleIds?.includes(item.id));
          const unknown=(topic.hotspotIds||[]).some(id=>!run.hotspots.some(item=>item.id===id))||(topic.articleIds||[]).some(id=>!run.articles.some(item=>item.id===id));
          if(existing.has(topic.title.trim().toLowerCase())||unknown||(config.requiresHotspots&&!hotspots.length)||((config.requiresArticles||run.articles.length>0)&&!articles.length)){
            run.rejected.push({title:topic.title,reason:existing.has(topic.title.trim().toLowerCase())?'与已有标题重复':'缺少有效证据引用，或引用了不存在的证据'});continue;
          }
          existing.add(topic.title.trim().toLowerCase());
          const sources=hotspots.length?hotspots.map(item=>({label:`${item.platform} · ${item.title}`,url:item.url,age:item.fetchedAt})):articles.map(item=>({label:`本机阅读记录 · ${item.title}`,url:'',age:item.lastObservedAt}));
          saved.push(store.saveTopic({...topic,title:topic.title.trim().slice(0,100),category:typeof topic.category==='string'?topic.category.slice(0,40):'创作灵感',summary:typeof topic.summary==='string'?topic.summary.slice(0,500):'',angle:typeof topic.angle==='string'?topic.angle.slice(0,300):'',tags:Array.isArray(topic.tags)?topic.tags.filter(tag=>typeof tag==='string').slice(0,5):[],score:Number.isFinite(topic.score)?Math.max(0,Math.min(100,topic.score)):null,status:'AI推荐',createdAt:new Date().toISOString(),id:randomUUID(),researchId:run.id,generator:run.plugin,evidence:{hotspots,articles,range:run.range},sources,verificationNotes:topic.verificationNotes||'推荐依据不等于事实核验，发布前请核实相关内容。'}));
        }
        run.results=saved.map(item=>({id:item.id,title:item.title,reasoningSummary:item.reasoningSummary,hotspotIds:item.hotspotIds,articleIds:item.articleIds}));run.topicIds=saved.map(item=>item.id);
        if(!saved.length)throw new Error('没有通过引用校验与标题去重的选题，请调整方向后重试');
      });
      run.status='succeeded';
    }catch(error){
      run.status='failed';run.error=error.message;
      // 模型漂移时把原文留下来：失败界面只有一句结论，用户无法判断该改提示词还是重试。
      if(typeof error?.modelOutput==='string'&&error.modelOutput.trim())run.modelOutput=error.modelOutput.slice(0,800);
      const current=run.steps.find(item=>item.status==='running');if(current){current.status='failed';current.finishedAt=new Date().toISOString();}
    }
    finally{run.finishedAt=new Date().toISOString();save(run);active=null;}
  }
  return {start(input={}){
    const pluginId=input.pluginId || registry.list().find(item=>item.enabled&&item.manifest.type==='topic-generator')?.manifest.id;
    if(!pluginId)throw new Error('没有启用的选题插件，请在插件中心启用');
    const plugin=registry.get(pluginId);
    if(plugin.manifest.type!=='topic-generator')throw new Error('所选插件不是选题生成插件');
    if(active){if(active.plugin.id!==pluginId)throw new Error('另一个选题插件正在运行，请完成后切换');return active;}
    const run={id:randomUUID(),plugin:{id:plugin.manifest.id,name:plugin.manifest.name,version:plugin.manifest.version},status:'running',createdAt:new Date().toISOString(),range:researchRange(input),prompt:String(input.prompt||'').slice(0,500),profile:store.getSetting('account')?.profile||'',steps:[...plugin.manifest.topicGeneration.steps,{id:'host-validate',label:'引用校验与标题去重'}].map(item=>({...item,status:'pending'})),hotspots:[],articles:[],topicIds:[]};
    save(run);active=run;void execute(run,plugin);return run;
  }};
}
