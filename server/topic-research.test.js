import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHotBoard,analyzeReading,researchRange,createTopicResearch} from './topic-research.js';
const hot={id:'hot-1',title:'真实热点',url:'https://www.baidu.com/s?wd=test',rank:1,heat:'100',platform:'百度热搜'};
test('hot board parser uses source data and rejects changed/empty pages',()=>{
 const html='<!--s-data:'+JSON.stringify({data:{cards:[{component:'hotList',content:[{word:'真实热点',rawUrl:hot.url,index:1,hotScore:'100'},{word:'真实热点',rawUrl:hot.url}]}]}})+'-->';
 assert.equal(parseHotBoard(html).length,1);
 assert.equal(parseHotBoard(html)[0].rank,1);
 assert.throws(()=>parseHotBoard('<html>登录</html>'),/结构/);
 assert.throws(()=>parseHotBoard('<!--s-data:{"data":{}}-->'),/为空/);
});
const rows=[{contentId:'a',title:'阅读文章',pageType:'published',capturedAt:'2026-11-02T01:00:00Z',metrics:[{name:'阅读次数',period:'day:2026-11-01',value:10},{name:'阅读人数',value:100}]}];
test('reading analysis prefers daily observations, preserves units, excludes noise and repeats',()=>{
 const report=analyzeReading([...rows,{...rows[0],capturedAt:'2026-11-02T02:00:00Z',metrics:[{name:'阅读次数',period:'day:2026-11-01',value:12}]},{...rows[0],contentId:'noise',title:'收起'}],{start:'2026-11-01',end:'2026-11-02'});
 assert.equal(report.length,1);assert.equal(report[0].value,12);assert.equal(report[0].mode,'区间日数据合计');assert.equal(report[0].metric,'阅读次数');
 assert.equal(analyzeReading(rows,{start:'2026-10-01',end:'2026-10-20'}).length,0);
 assert.deepEqual(researchRange({},new Date('2026-11-02T00:00:00Z')),{start:'2026-10-24',end:'2026-11-02'});
 assert.throws(()=>researchRange({start:'2026-02-30',end:'2026-03-01'}));
});
function setup(hotSource=async()=>[hot]){
 const runs=new Map(),topics=[];
 const store={topicResearchRuns:()=>[...runs.values()],saveTopicResearch:run=>runs.set(run.id,structuredClone(run)),getSetting:()=>({profile:'AI 实用方法'}),wechatResearchSnapshots:()=>rows,wechatResearchTitles:()=>['已写过'],topics:()=>topics,saveTopic:topic=>(topics.push(topic),topic)};
 let evidence;
 const modelGateway={configured:true,model:'test',generateTopics:async input=>{evidence=input.evidence;return [{title:'有效选题',hotspotIds:['hot-1'],articleIds:['a']},{title:'无来源',hotspotIds:['invented'],articleIds:['a']},{title:'已写过',hotspotIds:['hot-1'],articleIds:['a']}];}};
 return {service:createTopicResearch({store,modelGateway,hotSource}),runs,topics,evidence:()=>evidence};
}
async function finish(runs,id){for(let i=0;i<100;i++){const run=runs.get(id);if(run.status!=='running')return run;await new Promise(r=>setTimeout(r,5));}throw new Error('job timeout');}
test('research saves real stages, evidence and rejects invented references/duplicate titles',async()=>{
 const {service,runs,topics,evidence}=setup();const run=service.start({start:'2026-11-01',end:'2026-11-02'});
 assert.equal(service.start().id,run.id);
 const done=await finish(runs,run.id);assert.equal(done.status,'succeeded');assert.ok(done.steps.every(s=>s.status==='succeeded'&&s.startedAt&&s.finishedAt));assert.equal(topics.length,1);assert.equal(done.rejected.length,2);assert.equal(topics[0].sources[0].url,hot.url);assert.equal(evidence().articles[0].value,10);
});
test('source failure is persisted without fabricated hotspots or model results',async()=>{
 const {service,runs,topics}=setup(async()=>{throw new Error('source offline');});const run=service.start();const done=await finish(runs,run.id);
 assert.equal(done.status,'failed');assert.equal(done.steps[0].status,'failed');assert.equal(done.steps[2].status,'pending');assert.equal(topics.length,0);assert.equal(done.error,'source offline');
});
test('模型漂移失败时保留下原文与提示词，便于判断该改提示词还是重试',async()=>{
 const runs=new Map(),topics=[];
 const store={topicResearchRuns:()=>[...runs.values()],saveTopicResearch:run=>runs.set(run.id,structuredClone(run)),getSetting:()=>({profile:'AI 实用方法'}),wechatResearchSnapshots:()=>rows,wechatResearchTitles:()=>[],topics:()=>topics,saveTopic:topic=>(topics.push(topic),topic)};
 const modelGateway={configured:true,model:'test',generateTopics:async()=>{const error=new Error('模型没有返回有效选题 JSON：没有找到完整的 JSON 对象。实际返回：1. 选题一');error.modelOutput='1. 选题一\n2. 选题二';throw error;}};
 const service=createTopicResearch({store,modelGateway,hotSource:async()=>[hot]});
 const run=service.start();const done=await finish(runs,run.id);
 assert.equal(done.status,'failed');
 assert.equal(done.steps[2].status,'failed');
 assert.match(done.error,/没有返回有效选题 JSON/);
 assert.equal(done.modelOutput,'1. 选题一\n2. 选题二','模型原文必须留下来供界面展示');
 assert.equal(topics.length,0);
});
test('不泄漏原文的失败不写 modelOutput 字段',async()=>{
 const {service,runs}=setup(async()=>{throw new Error('source offline');});const run=service.start();const done=await finish(runs,run.id);
 assert.equal('modelOutput' in done,false);
});
