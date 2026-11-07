import test from 'node:test';
import assert from 'node:assert/strict';
import {createBuiltInPlugins,PluginRegistry} from './plugin-registry.js';
import {createTopicResearch} from './topic-research.js';
const range={start:'2026-11-01',end:'2026-11-02'};
function setup(){
 const runs=new Map(),topics=[];let hotCalls=0,modelInput;
 const registry=createBuiltInPlugins({hotSource:async()=>{hotCalls++;return [{id:'hot-1',title:'热点',url:'https://example.com/hot',platform:'测试'}];}});
 const store={topicResearchRuns:()=>[...runs.values()],saveTopicResearch:run=>runs.set(run.id,structuredClone(run)),getSetting:()=>({profile:'AI 实践'}),wechatResearchTitles:()=>[],topics:()=>topics,saveTopic:topic=>(topics.push(topic),topic),wechatResearchSnapshots:()=>[{contentId:'a',title:'近期文章',pageType:'published',capturedAt:'2026-11-02T01:00:00Z',metrics:[{name:'阅读次数',value:12,period:'day:2026-11-01'}]}]};
 const modelGateway={configured:true,model:'test',generateTopics:async input=>{modelInput=input;return [{title:'新的选题',summary:'摘要',angle:'角度',tags:[],hotspotIds:input.evidence.hotspots.map(item=>item.id),articleIds:input.evidence.articles.map(item=>item.id)}];}};
 return {registry,store,runs,topics,hotCalls:()=>hotCalls,modelInput:()=>modelInput,service:createTopicResearch({store,modelGateway,registry})};
}
async function wait(runs,id){for(let i=0;i<100;i++){if(runs.get(id).status!=='running')return runs.get(id);await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('timeout');}
test('reading-only plugin runs without hot source and persists plugin attribution',async()=>{
 const ctx=setup();const run=ctx.service.start({...range,pluginId:'topic-reading'});const result=await wait(ctx.runs,run.id);
 assert.equal(result.status,'succeeded');assert.equal(ctx.hotCalls(),0);assert.equal(ctx.modelInput().evidence.requiresHotspots,false);
 assert.equal(result.steps.length,3);assert.equal(result.plugin.id,'topic-reading');assert.equal(ctx.topics[0].generator.version,'1.0.0');assert.ok(ctx.topics[0].sources[0].label.includes('本机阅读记录'));
});
test('disabled, unknown and non-generator plugins cannot start research',()=>{
 const ctx=setup();ctx.registry.setEnabled('topic-reading',false);
 assert.throws(()=>ctx.service.start({...range,pluginId:'topic-reading'}),/unavailable/);
 assert.throws(()=>ctx.service.start({...range,pluginId:'unknown'}),/unavailable/);
 assert.throws(()=>ctx.service.start({...range,pluginId:'content-quality'}),/不是/);
 ctx.registry.setEnabled('topic-reading',false);
 // 新增的 RSS 生成器默认启用，这里要停用全部生成器才能验证“没有启用”的分支。
 for(const item of ctx.registry.list().filter(entry=>entry.manifest.type==='topic-generator'))ctx.registry.setEnabled(item.manifest.id,false);
 assert.throws(()=>ctx.service.start(range),/没有启用/);assert.equal(ctx.runs.size,0);
});
test('reading-only plugin fails transparently when it has no reading samples',async()=>{
 const ctx=setup();ctx.store.wechatResearchSnapshots=()=>[];const run=ctx.service.start({...range,pluginId:'topic-reading'});const result=await wait(ctx.runs,run.id);
 assert.equal(result.status,'failed');assert.match(result.error,/没有阅读数据/);assert.equal(ctx.modelInput(),undefined);
});
test('a new generator can register its own steps without changes to research runner',async()=>{
 const ctx=setup();ctx.registry.register({manifest:{id:'test-generator',name:'测试生成器',version:'2.0.0',apiVersion:'1',type:'topic-generator',actions:['generate'],topicGeneration:{steps:[{id:'prepare',label:'测试准备'}],requiresHotspots:false,requiresArticles:true}},execute:async(action,input,context)=>{
  assert.equal(action,'generate');assert.deepEqual(input.range,range);
  await context.step('prepare',async()=>context.setEvidence({articles:[{id:'a',title:'证据文章',value:12}],articleCount:1}));
  return {recommendations:[{title:'插件扩展选题',articleIds:['a'],hotspotIds:[]}]};
 }});
 const run=ctx.service.start({...range,pluginId:'test-generator'});const result=await wait(ctx.runs,run.id);
 assert.equal(result.status,'succeeded');assert.equal(result.steps[0].label,'测试准备');assert.equal(ctx.topics[0].generator.id,'test-generator');
});
test('generator contract rejects host reserved steps and unsupported API versions',()=>{
 const registry=new PluginRegistry();const manifest={id:'bad',name:'bad',version:'1',apiVersion:'1',type:'topic-generator',actions:['generate'],topicGeneration:{steps:[{id:'host-validate',label:'bad'}],requiresArticles:false,requiresHotspots:false}};
 assert.throws(()=>registry.register({manifest,execute:async()=>{}}),/contract/);
 assert.throws(()=>registry.register({manifest:{...manifest,apiVersion:'2'},execute:async()=>{}}),/contract/);
});
