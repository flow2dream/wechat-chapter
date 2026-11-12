import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {articleStyles,styleSample,styleSamples} from './article-styles.js';
import {renderArticle} from './article-renderer.js';
import {saveMedia,readMedia} from './article-media.js';
import {validateArticleOptions,generateWithPlugins,transformArticle} from './article-pipeline.js';
import {createBuiltInPlugins} from './plugin-registry.js';
import {WechatPublisher} from './wechat-publisher.js';
import {createAgentService} from './agent.js';
import {ModelGateway} from './model-gateway.js';
const article={title:'测试文章',digest:'内容摘要',content:'## 实践\n\n保留 12 个案例与限定条件。'};
const model={planArticle:async()=>({outline:['背景','方法'],imageBriefs:['概念图']}),generateArticle:async()=>({...article,model:'mock'}),refineArticle:async a=>({...a,content:a.content+'\n\n删去空话后的结尾。'})};
const step=async(_name,fn)=>fn();
test('six templates render distinct sanitized HTML and reject remote tracking images',()=>{
 const html=articleStyles.map(s=>renderArticle({...article,content:styleSample,styleId:s.id}));assert.equal(new Set(html).size,6);
 const unsafe=renderArticle({...article,content:'# 测试文章\n\n<script>alert(1)</script><img src="https://evilqpic.cn/a" onerror="alert(1)"><a href="javascript:alert(1)" style="background:url(https://bad)">link</a>'});assert.doesNotMatch(unsafe,/<script|onerror|javascript:|evilqpic|background:url/);assert.doesNotMatch(unsafe,/<h1/);
});
test('preview renders a distinct sample and chrome for every style; published draft stays clean',()=>{
 const previews=articleStyles.map(style=>renderArticle({...article,content:styleSamples[style.id],styleId:style.id},{preview:true}));
 assert.equal(new Set(previews).size,6);
 for(const style of articleStyles){
  const html=previews.find(item=>item.includes(`data-style="${style.id}"`));
  assert.ok(html,`预览应带 ${style.id} 的版头`);
  assert.ok(html.includes(`paper-${style.id}`),'预览容器需带样式类');
 }
 const published=renderArticle({...article,content:styleSample,styleId:'magazine'});
 assert.equal(/data-style=/.test(published),false,'正式发布草稿不得带预览装饰');
 assert.equal(/article-paper/.test(published),false);
});
test('generator can be replaced; ordered enhancers preserve reversible revisions',async()=>{
 const registry=createBuiltInPlugins();const options=validateArticleOptions({generatorId:'article-editorial',enhancerIds:['article-title','article-humanize'],illustration:false},registry);
 assert.deepEqual(options.enhancerIds,['article-humanize','article-title']);
 const drafts=[];const result=await generateWithPlugins({topic:{},profile:'',options,registry,model,step,onDraft:a=>drafts.push(a)});
 assert.equal(result.generator.id,'article-editorial');assert.equal(drafts.length,3);assert.equal(result.revisions[0].before.content,article.content);assert.equal(result.revisions.length,2);
 registry.setEnabled('article-humanize',false);assert.throws(()=>validateArticleOptions({enhancerIds:['article-humanize']},registry),/unavailable/);
 assert.throws(()=>validateArticleOptions({generatorId:'topic-radar'},registry),/生成器/);
});
test('failed enhancer preserves the already saved draft and fails workflow visibly',async()=>{
 const workflows=new Map(),articles=new Map();const clone=x=>structuredClone(x);
 const store={saveWorkflow:w=>{workflows.set(w.id,clone(w));return clone(w);},getWorkflow:id=>clone(workflows.get(id)),saveArticle:a=>{articles.set(a.id,clone(a));return clone(a);},getTopic:()=>({id:'t',title:'主题',category:'工具',angle:'实践'}),getSetting:()=>'',addAudit:()=>{}};
 const registry=createBuiltInPlugins();const agent=createAgentService({registry,store,modelGateway:{...model,refineArticle:async()=>{throw new Error('润色服务断开');}}});
 const {workflow}=await agent.createTask({topicId:'t',articleOptions:{enhancerIds:['article-humanize'],illustration:false}});
 for(let i=0;i<50&&store.getWorkflow(workflow.id).status!=='failed';i++)await new Promise(r=>setTimeout(r,5));
 const result=store.getWorkflow(workflow.id);assert.equal(result.status,'failed');assert.equal(articles.get(result.result.articleId).content,article.content);assert.match(result.steps.at(-1).detail,/润色服务断开/);
});
test('local images upload to WeChat and rendered draft references uploaded URL',async()=>{
 const previous=process.env.DATA_DIR;process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'article-media-'));
 try{
 const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=','base64');
 const image=saveMedia(bytes,{name:'插图',caption:'概念图',source:'本人拍摄'});assert.equal(readMedia(image.id).buffer.length,bytes.length);assert.throws(()=>readMedia('../secret'),/ID/);assert.throws(()=>saveMedia(Buffer.from('<svg>evil</svg>')),/PNG/);
 let draft,uploaded=false;const publisher=new WechatPublisher({appId:'id',appSecret:'secret',thumbMediaId:'cover',fetchImpl:async(url,options)=>{
  const route=new URL(url).pathname;
  if(route.endsWith('/token'))return {ok:true,json:async()=>({access_token:'token'})};
  if(route.endsWith('/uploadimg')){uploaded=true;assert.ok(options.body instanceof FormData);return {ok:true,json:async()=>({url:'http://mmbiz.qpic.cn/demo/pic'})};}
  draft=JSON.parse(options.body);return {ok:true,json:async()=>({media_id:'draft'})};
 }});
 await publisher.execute('createDraft',{article:{...article,styleId:'magazine',content:`![说明](${image.url})\n\n${article.content}`}});
 assert.ok(uploaded);assert.match(draft.articles[0].content,/https:\/\/mmbiz.qpic.cn\/demo\/pic/);assert.doesNotMatch(draft.articles[0].content,/\/api\/media/);assert.match(draft.articles[0].content,/style=/);
 }finally{rmSync(process.env.DATA_DIR,{recursive:true,force:true});if(previous===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=previous;}
});
test('polishing rejects numeric and source-link changes instead of replacing original',async()=>{
 const gateway=new ModelGateway();gateway.articleJson=async()=>({...article,content:'修改为 15 个案例'});
 await assert.rejects(gateway.refineArticle(article,'humanize'),/数字/);
 gateway.articleJson=async()=>article;
 await assert.rejects(gateway.refineArticle({...article,content:article.content+' [来源](https://example.com)'},'humanize'),/链接/);
});
test('AI illustration plugin stores compatible image responses and rejects unavailable configuration',async()=>{
 const old={data:process.env.DATA_DIR,base:process.env.IMAGE_BASE_URL,key:process.env.IMAGE_API_KEY,model:process.env.IMAGE_MODEL,fetch:globalThis.fetch};
 process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'article-imagegen-'));process.env.IMAGE_BASE_URL='https://images.example/v1';process.env.IMAGE_API_KEY='fixture';process.env.IMAGE_MODEL='illustration';
 try{
  globalThis.fetch=async(url,init)=>{assert.equal(url,'https://images.example/v1/images/generations');assert.equal(JSON.parse(init.body).response_format,'b64_json');return {ok:true,json:async()=>({data:[{b64_json:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII='}]})};};
  const registry=createBuiltInPlugins();const options=validateArticleOptions({enhancerIds:['article-imagegen']},registry);
  const result=await transformArticle({article,pluginId:'article-imagegen',options,registry,model,step});assert.equal(result.media.length,1);assert.match(result.content,/AI 生成/);assert.equal(result.revisions[0].before.content,article.content);
  delete process.env.IMAGE_API_KEY;
  assert.throws(()=>validateArticleOptions({enhancerIds:['article-imagegen']},createBuiltInPlugins()),/尚未配置/);
 }finally{globalThis.fetch=old.fetch;rmSync(process.env.DATA_DIR,{recursive:true,force:true});for(const [key,value] of Object.entries({DATA_DIR:old.data,IMAGE_BASE_URL:old.base,IMAGE_API_KEY:old.key,IMAGE_MODEL:old.model})){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
