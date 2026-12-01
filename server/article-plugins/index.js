import {getArticleStyle} from '../article-styles.js';
import {createIllustration,loadUsedKeys,saveUsedKeys,planImageSlots,ensureSpecificQuery} from '../illustration.js';
import {findSourcePageImage,discoverWebPages} from '../illustration-pages.js';
import {buildImageGenerationPrompt,imageAspect} from '../image-prompt.js';
import {getMedia,mediaMarkdown,saveMedia} from '../article-media.js';
const manifest=(id,name,type,description,order=0)=>({id,name,type,description,version:'1.0.0',apiVersion:'1',actions:[type==='article-generator'?'generate':'transform'],permissions:type==='article-generator'?['model.generate']:['article.read','article.transform','model.generate'],events:['article.generated'],configSchema:{},order});

const imageMaxBytes=8*1024*1024;
const imageDownloadTimeoutMs=60_000;
const defaultImageSize='1024x1024';
const maxImageCount=4;
/** 尺寸来自 IMAGE_SIZE，非法或未配置时回落到 1024x1024。 */
export function imageSize(){const raw=String(process.env.IMAGE_SIZE??'').trim();return /^\d{2,4}x\d{2,4}$/.test(raw)?raw:defaultImageSize;}
/** 张数来自 IMAGE_COUNT，缺省 1，上限 4。 */
export function imageCount(){const value=Number.parseInt(process.env.IMAGE_COUNT??'1',10);return Number.isFinite(value)&&value>0?Math.min(maxImageCount,value):1;}

/** 图片服务可能只返回 url：自己下载，并严格校验类型与大小，失败时不写盘。 */
export async function downloadGeneratedImage(url,fetchImpl=fetch){
 if(typeof url!=='string'||!/^https?:\/\//i.test(url))throw new Error('图片服务返回的图片地址无效');
 const response=await fetchImpl(url,{method:'GET',redirect:'follow',signal:AbortSignal.timeout(imageDownloadTimeoutMs),headers:{'User-Agent':'GaoxuImageFetcher/1.0','Accept':'image/png, image/jpeg'}});
 if(!response?.ok)throw new Error(`下载生成的图片失败（HTTP ${response?.status??'未知'}）`);
 const type=String(response.headers?.get?.('content-type')??'').split(';')[0].trim().toLowerCase();
 if(!['image/png','image/jpeg'].includes(type))throw new Error(`生成的图片类型不受支持：${type||'响应未提供 Content-Type'}，仅接受 image/png 或 image/jpeg`);
 const declared=Number(response.headers?.get?.('content-length')??'');
 if(Number.isFinite(declared)&&declared>imageMaxBytes)throw new Error('生成的图片超过 8MB 上限');
 const buffer=Buffer.from(await response.arrayBuffer());
 if(!buffer.length)throw new Error('下载到的图片内容为空');
 if(buffer.length>imageMaxBytes)throw new Error('生成的图片超过 8MB 上限');
 return buffer;
}

export function createArticlePlugins({fetchImpl=fetch,store=null,logger=null}={}){return [
 {manifest:manifest('article-structured','结构化图文生成','article-generator','先规划大纲与配图，再依据样式撰写正文。'),execute:async(_action,input,ctx)=>{
  const plan=await ctx.step('规划大纲与配图',()=>ctx.model.planArticle(input.topic,input.profile,input.options));
  const article=await ctx.step('生成图文初稿',()=>ctx.model.generateArticle(input.topic,input.profile,{...input.options,plan}));return {...article,plan};
 }},
 {manifest:manifest('article-editorial','编辑式正文生成','article-generator','直接围绕选题与写作要求成文，可替换默认规划流程。'),execute:async(_action,input,ctx)=>ctx.step('编辑式写作',()=>ctx.model.generateArticle(input.topic,input.profile,{...input.options,editorial:true}))},
 {manifest:manifest('article-media','素材配图','article-enhancer','插入已选图片，保存图片说明和来源。',20),execute:async(_action,input)=>{
  const assets=input.options.mediaIds.map(getMedia);let content=input.article.content;
  for(let i=0;i<assets.length;i++){const block=mediaMarkdown(assets[i]);if(i===0)content=block+'\n\n'+content;else {const sections=content.split(/(?=^## )/m);const index=Math.min(i,sections.length-1);sections[index]+='\n\n'+block+'\n';content=sections.join('');}}
  return {...input.article,content,media:assets};
 }},
 {manifest:{...manifest('article-illustration','智能配图','article-enhancer','默认启用：文章 agent 按小节决定图片类型与来源，优先从热点/证据页面取图，再联网搜图；流程图、图表和时间线按主题绘制。',22),configured:true},execute:async(_action,input,ctx)=>{
  // 用户已显式选好本机素材时，由「素材配图」插件负责插图，这里不重复加图。
  if(input.options.mediaIds?.length)return input.article;
  const style=getArticleStyle(input.options.styleId);
  const plan=input.article.plan||{};
  const briefs=(Array.isArray(plan.imageBriefs)?plan.imageBriefs:[]).filter(brief=>typeof brief==='string'&&brief.trim());
  const outline=Array.isArray(plan.outline)?plan.outline:[];
  const rawSources=[
   ...(Array.isArray(input.topic?.sources)?input.topic.sources:[]),
   ...(Array.isArray(input.topic?.evidence?.hotspots)?input.topic.evidence.hotspots:[]),
   ...(Array.isArray(input.article.sourceReferences)?input.article.sourceReferences:[]),
  ];
  const sourceSeen=new Set();
  const topicSources=rawSources.filter(source=>{
   const url=typeof source==='string'?source:source?.url;
   if(!url||sourceSeen.has(url))return false;sourceSeen.add(url);return true;
  }).map(source=>({url:typeof source==='string'?source:source.url,label:typeof source==='string'?source:(source.label||source.title||'')}));
  const headings=(String(input.article.content||'').match(/^##\s+(.+)$/gm)||[]).map(line=>line.replace(/^##\s+/,''));
  const context={title:input.article.title,outline:[...outline,...headings],imageBriefs:briefs,styleName:style.name};
  const allowDrawn=input.options.allowDrawn===true||process.env.ILLUSTRATION_ALLOW_DRAWN==='1';
  const plannedSlots=await planImageSlots({title:input.article.title,digest:input.article.digest,outline,imageBriefs:briefs,content:input.article.content,sources:topicSources,model:ctx?.model,preferReal:!allowDrawn});
  const slots=plannedSlots.map(slot=>({...slot,query:ensureSpecificQuery({query:slot.query,brief:slot.brief,title:input.article.title,sources:topicSources,section:slot.section,kind:slot.kind})}));
  const usedKeys=loadUsedKeys(store);
  const items=[],report=[],trace=[];
  const onTrace=entry=>{if(trace.length<120)trace.push(entry);};
  const step=ctx?.step||((_name,fn)=>fn());
  const stepResult=await step('检索高相关配图',async()=>{
   for(let index=0;index<slots.length;index+=1){
    const slot=slots[index];
    if(slot.kind==='none'){trace.push({type:'slot-skipped',kind:slot.kind,section:slot.section,reason:slot.reason||'模型判断本节无需配图'});continue;}
    const relevanceQuery=[slot.query,input.article.title,slot.brief].join(' ').slice(0,240);
    const slotContext={...context,currentBrief:slot.brief,sectionHeading:slot.heading,sectionText:slot.sectionText||'',kind:slot.kind};
    let item=null;
    const preferSource=slot.source==='hotspot'||slot.source==='official'||slot.kind==='photo'||slot.kind==='screenshot';
    if(preferSource&&topicSources.length){
     item=await findSourcePageImage({pages:topicSources,query:slot.query,relevanceQuery,context:slotContext,kind:slot.kind,model:ctx?.model,fetchImpl,usedKeys,onTrace});
    }
    if(!item&&(preferSource||!allowDrawn)){
     const discovered=await discoverWebPages({query:slot.query,fetchImpl,onTrace});
     if(discovered.length)item=await findSourcePageImage({pages:discovered,query:slot.query,relevanceQuery,context:slotContext,kind:slot.kind,model:ctx?.model,fetchImpl,usedKeys,onTrace});
    }
    if(!item){
     item=await createIllustration({query:slot.query,kind:slot.kind,relevanceQuery,title:input.article.title,styleName:style.name,color:style.color,fetchImpl,usedKeys,variantIndex:index,context:slotContext,model:ctx?.model,onTrace,allowDrawn,brief:slot.brief});
    }
    if(!item||usedKeys.has(item.illustrationKey)){trace.push({type:'slot-skipped',kind:slot.kind,section:slot.section,reason:'没有符合要求的图片，本节保留文字'});continue;}
    usedKeys.add(item.illustrationKey);items.push({item,slot});
    report.push({
     section:slot.section,heading:slot.heading,kind:item.illustrationKind||slot.kind,query:slot.query,origin:item.illustrationOrigin,relevance:item.illustrationRelevance,key:item.illustrationKey,
     page:item.illustrationPage||'',pageHost:item.illustrationPageHost||'',imageUrl:item.illustrationImageUrl||'',
     reason:item.illustrationModelReason||slot.reason||'本地生成',label:item.illustrationLabel||'',
    });
   }
   saveUsedKeys(store,usedKeys);
   const seen=new Set();
   const webPages=trace.filter(entry=>entry.page).map(entry=>({page:entry.page,host:entry.pageHost,title:entry.title,status:entry.type,reason:entry.reason||'',score:entry.score??null})).filter(entry=>{
    const key=`${entry.page}|${entry.status}`;if(seen.has(key))return false;seen.add(key);return true;
   }).slice(0,60);
   const searchPages=trace.filter(entry=>entry.type==='search').map(entry=>entry.searchUrl);
   const illustrationPlan=slots.map(slot=>{
    const used=report.find(item=>item.section===slot.section);
    return {...slot,status:used?'used':'skipped',origin:used?.origin||'',skipReason:used?'':(trace.find(entry=>entry.type==='slot-skipped'&&entry.section===slot.section)?.reason||'没有符合要求的图片')};
   });
   const summary=`规划 ${slots.length} 个配图位，采用 ${report.length} 张（热点页 ${report.filter(item=>item.origin==='source-page').length}、网络 ${report.filter(item=>item.origin==='online').length}、真实照片库 ${report.filter(item=>item.origin==='photo-catalog').length}、本地 ${report.filter(item=>item.origin==='drawn').length}），跳过 ${illustrationPlan.filter(item=>item.status==='skipped').length} 个位置`;
   logger?.info?.('media','配图检索',JSON.stringify({title:input.article.title,plan:illustrationPlan,searchPages,webPages,selected:report}).slice(0,3600));
   return {title:input.article.title,illustrationReport:report,illustrationPlan,webPages,searchPages,trace:trace.slice(0,80),illustrationSummary:summary};
  });
  const webPages=Array.isArray(stepResult?.webPages)?stepResult.webPages:[];
  const searchPages=Array.isArray(stepResult?.searchPages)?stepResult.searchPages:[];
  const illustrationPlan=Array.isArray(stepResult?.illustrationPlan)?stepResult.illustrationPlan:slots;
  let content=input.article.content;
  for(const {item,slot} of items){
   const block=mediaMarkdown(item);
   if(slot.section===0){content=`${block}\n\n${content}`;continue;}
   const sections=content.split(/(?=^## )/m);
   const sectionIndex=Math.min(slot.section,sections.length-1);
   sections[sectionIndex]+=`\n\n${block}\n`;
   content=sections.join('');
  }
  return {...input.article,content,media:[...(input.article.media||[]),...items.map(entry=>entry.item)],illustrationReport:report,illustrationPlan,webPages,searchPages};
 }},
 {manifest:{...manifest('article-imagegen','AI 配图','article-enhancer','通过单独配置的图片服务生成插图；未配置时不可使用。',25),configured:Boolean(process.env.IMAGE_BASE_URL&&process.env.IMAGE_API_KEY&&process.env.IMAGE_MODEL)},execute:async(_action,input)=>{
  if(!process.env.IMAGE_BASE_URL||!process.env.IMAGE_API_KEY||!process.env.IMAGE_MODEL)throw new Error('未配置图片服务，请在设置中配置图片接口');
  const model=process.env.IMAGE_MODEL,size=imageSize(),count=imageCount();
  const briefs=(Array.isArray(input.article.plan?.imageBriefs)?input.article.plan.imageBriefs:[]).filter(brief=>typeof brief==='string'&&brief.trim());
  const style=getArticleStyle(input.options.styleId);
  const images=[];
  for(let index=0;index<count;index++){
   const brief=briefs[index]||briefs[0]||`为主题“${input.article.title}”制作概念插图，不伪装成新闻照片。`;
   const prompt=buildImageGenerationPrompt({title:input.article.title,brief,query:brief,kind:'concept',styleName:style.name,color:style.color,aspect:imageAspect(size),sectionHeading:'文章配图',sectionText:String(input.article.content||'').slice(0,600)});
   const response=await fetchImpl(`${process.env.IMAGE_BASE_URL.replace(/\/$/,'')}/images/generations`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${process.env.IMAGE_API_KEY}`},signal:AbortSignal.timeout(120000),body:JSON.stringify({model,prompt,n:1,size,response_format:'b64_json'})});
   if(!response.ok)throw new Error(`图片服务返回 HTTP ${response.status}`);
   const data=await response.json();const item=data?.data?.[0];
   let buffer,source;
   if(typeof item?.b64_json==='string'&&item.b64_json){buffer=Buffer.from(item.b64_json,'base64');source=`AI 生成 · ${model}`;}
   else if(typeof item?.url==='string'&&item.url){buffer=await downloadGeneratedImage(item.url,fetchImpl);source=`AI 生成 · ${model} · 服务返回图片地址已下载`;}
   else throw new Error('图片服务未返回 b64_json 或 url 图片，请检查图片接口配置');
   images.push(saveMedia(buffer,{name:`${input.article.title} 配图 ${index+1}`,caption:count>1?`主题概念插图 ${index+1}`:'主题概念插图',source}));
  }
  const block=images.map(mediaMarkdown).join('\n\n');
  return {...input.article,content:block+'\n\n'+input.article.content,media:[...(input.article.media||[]),...images]};
 }},
 {manifest:manifest('article-humanize','中文润色 · 去 AI 味','article-enhancer','减少空话、重复和模板化句式，保留事实、限定条件、引用与作者声音。',30),execute:async(_action,input,ctx)=>{
  const revised=await ctx.model.refineArticle(input.article,'humanize');return {...input.article,...revised};
 }},
 {manifest:manifest('article-title','标题优化','article-enhancer','基于正文优化标题，不夸大结论、不添加未经支持的数据。',40),execute:async(_action,input,ctx)=>{
  const revised=await ctx.model.refineArticle(input.article,'title');return {...input.article,title:revised.title};
 }},
 ];}