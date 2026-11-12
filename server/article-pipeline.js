import {articleStyles} from './article-styles.js';
import {getMedia} from './article-media.js';
export function validateArticleOptions(input={},registry,requireGenerator=true){
 const options={styleId:input.styleId||'clean',generatorId:input.generatorId||'article-structured',enhancerIds:input.enhancerIds??[],mediaIds:input.mediaIds??[],allowDrawn:input.allowDrawn===true||process.env.ILLUSTRATION_ALLOW_DRAWN==='1'};
 if(!articleStyles.some(style=>style.id===options.styleId))throw new Error('文章样式不存在');
 if(requireGenerator&&registry.get(options.generatorId).manifest.type!=='article-generator')throw new Error('请选择文章生成器');
 for(const key of ['enhancerIds','mediaIds'])if(!Array.isArray(options[key])||options[key].length>8||options[key].some(id=>typeof id!=='string')||new Set(options[key]).size!==options[key].length)throw new Error('文章插件或素材选项无效');
 for(const id of options.enhancerIds){const plugin=registry.get(id);if(plugin.manifest.type!=='article-enhancer')throw new Error('请选择文章增强插件');if(plugin.manifest.configured===false)throw new Error(`${plugin.manifest.name}尚未配置`);}
 // 配图默认开启。显式传 illustration:false 或已指定旧版 AI 配图插件时不再叠加。
 if(input.illustration!==false&&!options.mediaIds.length&&!options.enhancerIds.includes('article-imagegen')&&!options.enhancerIds.includes('article-illustration')){
  const plugin=registry.get('article-illustration');
  if(plugin?.enabled&&plugin.manifest.configured!==false)options.enhancerIds.push('article-illustration');
 }
 options.enhancerIds.sort((a,b)=>(registry.get(a).manifest.order||0)-(registry.get(b).manifest.order||0));
 for(const id of options.mediaIds)getMedia(id);
 if(options.mediaIds.length&&!options.enhancerIds.includes('article-media'))throw new Error('选择了图片，请启用素材配图插件');
 return options;
}
function validateArticle(article){for(const key of ['title','digest','content'])if(typeof article?.[key]!=='string'||!article[key].trim())throw new Error(`文章插件输出缺少 ${key}`);if(article.content.length>100000)throw new Error('文章正文过长');return {...article,title:article.title.slice(0,64),digest:article.digest.slice(0,120)};}
const attribution=plugin=>({id:plugin.manifest.id,name:plugin.manifest.name,version:plugin.manifest.version});
export async function transformArticle({article,pluginId,options,registry,model,step,topic=null}){
 const plugin=registry.get(pluginId);if(plugin.manifest.type!=='article-enhancer')throw new Error('不是文章增强插件');
 if(plugin.manifest.configured===false)throw new Error('此插件尚未配置');
 const before={title:article.title,digest:article.digest,content:article.content};
 const result=validateArticle(await registry.invoke(pluginId,'transform',{article,options,topic},{model,step}));
 return {...result,revisions:[...(article.revisions||[]),{plugin:attribution(plugin),at:new Date().toISOString(),before,after:{title:result.title,digest:result.digest,content:result.content}}].slice(-5)};
}
export async function generateWithPlugins({topic,profile,options,registry,model,step,onDraft=()=>{}}){
 const generator=registry.get(options.generatorId);
 let article=validateArticle(await registry.invoke(options.generatorId,'generate',{topic,profile,options},{model,step}));
 article={...article,styleId:options.styleId,generator:attribution(generator),revisions:[],media:article.media||[],enhancers:[]};await onDraft(article);
 for(const id of options.enhancerIds){article=await step(registry.get(id).manifest.name,()=>transformArticle({article,pluginId:id,options,registry,model,step,topic}));article.enhancers.push(attribution(registry.get(id)));await onDraft(article);}
 return article;
}
