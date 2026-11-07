import {getArticleStyle} from '../article-styles.js';
import {getMedia,mediaMarkdown,saveMedia} from '../article-media.js';
const manifest=(id,name,type,description,order=0)=>({id,name,type,description,version:'1.0.0',apiVersion:'1',actions:[type==='article-generator'?'generate':'transform'],permissions:type==='article-generator'?['model.generate']:['article.read','article.transform'],events:['article.generated'],configSchema:{},order});
export function createArticlePlugins(){return [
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
 {manifest:{...manifest('article-imagegen','AI 配图','article-enhancer','通过单独配置的图片服务生成插图；未配置时不可使用。',25),configured:Boolean(process.env.IMAGE_BASE_URL&&process.env.IMAGE_API_KEY&&process.env.IMAGE_MODEL)},execute:async(_action,input)=>{
  if(!process.env.IMAGE_BASE_URL||!process.env.IMAGE_API_KEY||!process.env.IMAGE_MODEL)throw new Error('未配置图片服务，请在设置中配置图片接口');
  const brief=input.article.plan?.imageBriefs?.[0] || `为主题“${input.article.title}”制作概念插图，不伪装成新闻照片。`;
  const response=await fetch(`${process.env.IMAGE_BASE_URL.replace(/\/$/,'')}/images/generations`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${process.env.IMAGE_API_KEY}`},signal:AbortSignal.timeout(120000),body:JSON.stringify({model:process.env.IMAGE_MODEL,prompt:`${brief}。风格：${getArticleStyle(input.options.styleId).name}。不要添加文字或虚构数据。`,n:1,size:'1024x1024',response_format:'b64_json'})});
  if(!response.ok)throw new Error(`图片服务返回 HTTP ${response.status}`);const data=await response.json();
  if(typeof data.data?.[0]?.b64_json!=='string')throw new Error('图片服务未返回 b64_json 图片，请使用支持该格式的接口');
  const image=saveMedia(Buffer.from(data.data[0].b64_json,'base64'),{name:input.article.title,caption:'主题概念插图',source:`AI 生成 · ${process.env.IMAGE_MODEL}`});
  return {...input.article,content:mediaMarkdown(image)+'\n\n'+input.article.content,media:[...(input.article.media||[]),image]};
 }},
 {manifest:manifest('article-humanize','中文润色 · 去 AI 味','article-enhancer','减少空话、重复和模板化句式，保留事实、限定条件、引用与作者声音。',30),execute:async(_action,input,ctx)=>{
  const revised=await ctx.model.refineArticle(input.article,'humanize');return {...input.article,...revised};
 }},
 {manifest:manifest('article-title','标题优化','article-enhancer','基于正文优化标题，不夸大结论、不添加未经支持的数据。',40),execute:async(_action,input,ctx)=>{
  const revised=await ctx.model.refineArticle(input.article,'title');return {...input.article,title:revised.title};
 }},
];}
