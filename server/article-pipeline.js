import {articleStyles} from './article-styles.js';
import {getMedia} from './article-media.js';

export function validateArticleOptions(input={},registry,requireGenerator=true){
 const options={styleId:input.styleId||'clean',generatorId:input.generatorId||'article-structured',enhancerIds:[...(input.enhancerIds??[])],mediaIds:[...(input.mediaIds??[])],allowDrawn:input.allowDrawn===true||process.env.ILLUSTRATION_ALLOW_DRAWN==='1'};
 if(!articleStyles.some(style=>style.id===options.styleId))throw new Error('文章样式不存在');
 if(requireGenerator&&registry.get(options.generatorId).manifest.type!=='article-generator')throw new Error('请选择文章生成器');
 for(const key of ['enhancerIds','mediaIds'])if(!Array.isArray(options[key])||options[key].length>8||options[key].some(id=>typeof id!=='string')||new Set(options[key]).size!==options[key].length)throw new Error('文章功能或素材选项无效');
 for(const id of options.enhancerIds){const feature=registry.get(id);if(feature.manifest.type!=='article-enhancer')throw new Error('请选择文章增强功能');if(feature.manifest.configured===false)throw new Error(`${feature.manifest.name}尚未配置`);}
 if(input.illustration!==false&&!options.mediaIds.length&&!options.enhancerIds.includes('article-imagegen')&&!options.enhancerIds.includes('article-illustration')){
  const feature=registry.get('article-illustration');
  if(feature?.enabled&&feature.manifest.configured!==false)options.enhancerIds.push('article-illustration');
 }
 options.enhancerIds.sort((a,b)=>(registry.get(a).manifest.order||0)-(registry.get(b).manifest.order||0));
 for(const id of options.mediaIds)getMedia(id);
 if(options.mediaIds.length&&!options.enhancerIds.includes('article-media'))throw new Error('选择了图片，请启用素材配图功能');
 return options;
}
function validateArticle(article){for(const key of ['title','digest','content'])if(typeof article?.[key]!=='string'||!article[key].trim())throw new Error(`文章功能输出缺少 ${key}`);if(article.content.length>100000)throw new Error('文章正文过长');return {...article,title:article.title.slice(0,64),digest:article.digest.slice(0,120)};}
const attribution=feature=>({id:feature.manifest.id,name:feature.manifest.name,version:feature.manifest.version});
export async function transformFeature({article,featureId,options,registry,model,step,topic=null}){
 const feature=registry.get(featureId);if(feature.manifest.type!=='article-enhancer')throw new Error('不是文章增强功能');
 if(feature.manifest.configured===false)throw new Error('此功能尚未配置');
 const before={title:article.title,digest:article.digest,content:article.content};
 const result=validateArticle(await registry.invoke(featureId,'transform',{article,options,topic},{model,step}));
 return {...result,revisions:[...(article.revisions||[]),{feature:attribution(feature),plugin:attribution(feature),at:new Date().toISOString(),before,after:{title:result.title,digest:result.digest,content:result.content}}].slice(-5)};
}
export async function generateWithFeatures({topic,profile,options,registry,model,step,onDraft=()=>{}}){
 const generator=registry.get(options.generatorId);
 let article=validateArticle(await registry.invoke(options.generatorId,'generate',{topic,profile,options},{model,step}));
 article={...article,styleId:options.styleId,generator:attribution(generator),revisions:[],media:article.media||[],enhancers:[]};await onDraft(article);
 for(const id of options.enhancerIds){article=await step(registry.get(id).manifest.name,()=>transformFeature({article,featureId:id,options,registry,model,step,topic}));article.enhancers.push(attribution(registry.get(id)));await onDraft(article);}
 return article;
}
// 旧调用方兼容别名，内部新代码统一使用 feature 命名。
export const transformArticle=async input=>transformFeature({...input,featureId:input.featureId??input.pluginId});
export const generateWithPlugins=generateWithFeatures;
