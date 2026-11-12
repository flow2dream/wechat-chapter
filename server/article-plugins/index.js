import {getArticleStyle} from '../article-styles.js';
import {buildSearchQueries,createIllustration,loadUsedKeys,saveUsedKeys} from '../illustration.js';
import {getMedia,mediaMarkdown,saveMedia} from '../article-media.js';
const manifest=(id,name,type,description,order=0)=>({id,name,type,description,version:'1.0.0',apiVersion:'1',actions:[type==='article-generator'?'generate':'transform'],permissions:type==='article-generator'?['model.generate']:['article.read','article.transform'],events:['article.generated'],configSchema:{},order});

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

export function createArticlePlugins({fetchImpl=fetch,store=null}={}){return [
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
 {manifest:{...manifest('article-illustration','智能配图','article-enhancer','默认启用：按章节生成检索词，联网筛出高相关图片并去重；没有达标素材时调用图片服务或本地绘制。',22),configured:true},execute:async(_action,input,ctx)=>{
  // 用户已显式选好本机素材时，由「素材配图」插件负责插图，这里不重复加图。
  if(input.options.mediaIds?.length)return input.article;
  const style=getArticleStyle(input.options.styleId);
  const plan=input.article.plan||{};
  const briefs=(Array.isArray(plan.imageBriefs)?plan.imageBriefs:[]).filter(brief=>typeof brief==='string'&&brief.trim());
  const outline=Array.isArray(plan.outline)?plan.outline:[];
  const headings=(String(input.article.content||'').match(/^##\s+(.+)$/gm)||[]).map(line=>line.replace(/^##\s+/,''));
  const queries=await buildSearchQueries({title:input.article.title,outline:[...outline,...headings],imageBriefs:briefs,styleName:style.name,model:ctx?.model});
  const usedKeys=loadUsedKeys(store);
  const items=[],report=[];
  const step=ctx?.step||((_name,fn)=>fn());
  await step('检索高相关配图',async()=>{
   for(let index=0;index<queries.length;index+=1){
    const relevanceQuery=[queries[index],input.article.title,briefs[index]||outline[index]||''].join(' ').slice(0,240);
    const item=await createIllustration({query:queries[index],relevanceQuery,title:input.article.title,styleName:style.name,color:style.color,fetchImpl,usedKeys,variantIndex:index});
    if(!item||usedKeys.has(item.illustrationKey))continue;
    usedKeys.add(item.illustrationKey);items.push(item);
    report.push({query:queries[index],origin:item.illustrationOrigin,relevance:item.illustrationRelevance,key:item.illustrationKey});
   }
   saveUsedKeys(store,usedKeys);
   return report;
  });
  if(!items.length)return {...input.article,illustrationReport:report};
  // 首图放在标题后，其余图片分布到不同章节，正文里不重复出现同一张图。
  let content=`${mediaMarkdown(items[0])}\n\n${input.article.content}`;
  const extra=items.slice(1);
  if(extra.length){
   const sections=content.split(/(?=^## )/m);
   for(let index=0;index<extra.length;index+=1){
    const sectionIndex=Math.min(index+1,sections.length-1);
    sections[sectionIndex]+=`\n\n${mediaMarkdown(extra[index])}\n`;
   }
   content=sections.join('');
  }
  return {...input.article,content,media:[...(input.article.media||[]),...items],illustrationReport:report};
 }},
 {manifest:{...manifest('article-imagegen','AI 配图','article-enhancer','通过单独配置的图片服务生成插图；未配置时不可使用。',25),configured:Boolean(process.env.IMAGE_BASE_URL&&process.env.IMAGE_API_KEY&&process.env.IMAGE_MODEL)},execute:async(_action,input)=>{
  if(!process.env.IMAGE_BASE_URL||!process.env.IMAGE_API_KEY||!process.env.IMAGE_MODEL)throw new Error('未配置图片服务，请在设置中配置图片接口');
  const model=process.env.IMAGE_MODEL,size=imageSize(),count=imageCount();
  const briefs=(Array.isArray(input.article.plan?.imageBriefs)?input.article.plan.imageBriefs:[]).filter(brief=>typeof brief==='string'&&brief.trim());
  const style=getArticleStyle(input.options.styleId).name;
  const images=[];
  for(let index=0;index<count;index++){
   const brief=briefs[index]||briefs[0]||`为主题“${input.article.title}”制作概念插图，不伪装成新闻照片。`;
   const response=await fetchImpl(`${process.env.IMAGE_BASE_URL.replace(/\/$/,'')}/images/generations`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${process.env.IMAGE_API_KEY}`},signal:AbortSignal.timeout(120000),body:JSON.stringify({model,prompt:`${brief}。风格：${style}。不要添加文字或虚构数据。`,n:1,size,response_format:'b64_json'})});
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