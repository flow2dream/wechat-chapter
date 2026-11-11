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
 const {service,runs,topics}=setup(async()=>{throw new Error('source offline');});const run=service.start({start:'2026-11-01',end:'2026-11-05'});const done=await finish(runs,run.id);
 assert.equal(done.status,'failed');assert.equal(done.steps[0].status,'failed');assert.equal(done.steps[2].status,'pending');assert.equal(topics.length,0);assert.equal(done.error,'source offline');
});
test('模型漂移失败时保留下原文与提示词，便于判断该改提示词还是重试',async()=>{
 const runs=new Map(),topics=[];
 const store={topicResearchRuns:()=>[...runs.values()],saveTopicResearch:run=>runs.set(run.id,structuredClone(run)),getSetting:()=>({profile:'AI 实用方法'}),wechatResearchSnapshots:()=>rows,wechatResearchTitles:()=>[],topics:()=>topics,saveTopic:topic=>(topics.push(topic),topic)};
 const modelGateway={configured:true,model:'test',generateTopics:async()=>{const error=new Error('模型没有返回有效选题 JSON：没有找到完整的 JSON 对象。实际返回：1. 选题一');error.modelOutput='1. 选题一\n2. 选题二';throw error;}};
 const service=createTopicResearch({store,modelGateway,hotSource:async()=>[hot]});
 const run=service.start({start:'2026-11-01',end:'2026-11-05'});const done=await finish(runs,run.id);
 assert.equal(done.status,'failed');
 assert.equal(done.steps[2].status,'failed');
 assert.match(done.error,/没有返回有效选题 JSON/);
 assert.equal(done.modelOutput,'1. 选题一\n2. 选题二','模型原文必须留下来供界面展示');
 assert.equal(topics.length,0);
});
test('不泄漏原文的失败不写 modelOutput 字段',async()=>{
 const {service,runs}=setup(async()=>{throw new Error('source offline');});const run=service.start({start:'2026-11-01',end:'2026-11-05'});const done=await finish(runs,run.id);
 assert.equal('modelOutput' in done,false);
});

// ── 引用写法容错：模型不总是逐字复制证据 ID ──────────────────────────────
import {validateCandidates} from './topic-research.js';
// 两个平台名次不同，便于单独验证「名次」这一种写法；歧义场景另用 hotAmbiguous。
const hotList=[{id:'weibo-1',title:'司美格鲁肽副作用',rank:1,platform:'微博热搜'},{id:'douyin-11',title:'金鸡奖颁奖典礼',rank:2,platform:'抖音热榜'}];
const hotAmbiguous=[{id:'weibo-1',title:'话题甲',rank:1,platform:'微博热搜'},{id:'douyin-11',title:'话题乙',rank:1,platform:'抖音热榜'}];
const artList=[{id:'a-1',title:'用 AI 整理会议记录',value:10}];
const cfg={requiresHotspots:true,requiresArticles:false};
const check=(topic,extra={})=>validateCandidates({recommendations:[topic],hotspots:hotList,articles:artList,existingTitles:[],config:cfg,...extra});

test('引用容错：名次、平台+名次、标题都能确定性映射回证据 ID',()=>{
 const forms=[['#1'],['1'],['weibo#1'],['微博热搜#1'],['微博热搜-1'],['司美格鲁肽副作用'],['weibo-1']];
 for(const [form] of forms){
  const {accepted,rejected}=check({title:`用${form}的选题`,hotspotIds:form,articleIds:['a-1']});
  assert.equal(accepted.length,1,`写法 ${form} 应能匹配`);
  assert.equal(accepted[0].hotspots[0].id,'weibo-1');
  assert.equal(rejected.length,0);
 }
});

test('引用容错：名次在不同平台间歧义时视为未知，不发散猜测',()=>{
 // 两个平台都有 #1：`#1` 与 `1` 无法确定指向哪条，必须拒绝而不是随便挑一个
 const {accepted,rejected}=validateCandidates({recommendations:[{title:'歧义引用',hotspotIds:['#1'],articleIds:['a-1']}],hotspots:hotAmbiguous,articles:artList,existingTitles:[],config:cfg});
 assert.equal(accepted.length,0);
 assert.match(rejected[0].reason,/热点引用无法匹配：#1/);
});

test('引用容错：无法匹配时记录模型实际写的引用，便于排查',()=>{
 const {rejected}=check({title:'瞎编引用',hotspotIds:['不存在的热点'],articleIds:['a-1']});
 assert.equal(rejected.length,1);
 assert.deepEqual(rejected[0].cited,{hotspotIds:['不存在的热点'],articleIds:['a-1']});
 assert.match(rejected[0].reason,/热点引用无法匹配：不存在的热点/);
});

test('引用校验区分「没引用」与「引用了不存在的 ID」两类原因',()=>{
 const none=check({title:'没有引用',hotspotIds:[],articleIds:['a-1']});
 assert.match(none.rejected[0].reason,/没有引用任何热点/);
 const missing=check({title:'缺少阅读样本',hotspotIds:['weibo-1'],articleIds:[]});
 assert.match(missing.rejected[0].reason,/没有引用任何阅读样本/);
});

test('引用校验：合法候选与不合法候选可同批共存',()=>{
 const {accepted,rejected}=validateCandidates({recommendations:[
  {title:'合法选题',hotspotIds:['weibo-1'],articleIds:['a-1']},
  {title:'坏引用',hotspotIds:['x-999'],articleIds:['a-1']},
  {title:'合法选题',hotspotIds:['douyin-11'],articleIds:['a-1']},
 ],hotspots:hotList,articles:artList,existingTitles:[],config:cfg});
 assert.equal(accepted.length,1,'同名重复的第三个候选应被去重拒绝');
 assert.deepEqual(accepted[0].topic.title,'合法选题');
 assert.equal(rejected.length,2);
 assert.ok(rejected.some(r=>r.reason==='与已有标题重复'));
});

// ── 引用失败自动重试：不再把模型引用问题错报成用户方向问题 ────────────────
test('引用校验全失败时自动重试，第二次成功即入库',async()=>{
 const runs=new Map(),topics=[];
 const store={topicResearchRuns:()=>[...runs.values()],saveTopicResearch:run=>runs.set(run.id,structuredClone(run)),getSetting:()=>({profile:'AI 实用方法'}),wechatResearchSnapshots:()=>rows,wechatResearchTitles:()=>[],topics:()=>topics,saveTopic:topic=>(topics.push(topic),topic)};
 let calls=0;
 const modelGateway={configured:true,model:'test',generateTopics:async()=>{
  calls+=1;
  if(calls===1)return [{title:'引用乱写的选题',hotspotIds:['不存在的ID'],articleIds:['也不存在']}];
  return [{title:'第二次成功的选题',hotspotIds:['hot-1'],articleIds:['a']}];
 }};
 const service=createTopicResearch({store,modelGateway,hotSource:async()=>[hot]});
 const run=service.start({start:'2026-11-01',end:'2026-11-05'});const done=await finish(runs,run.id);
 assert.equal(calls,2,'第一次引用无效后必须再生成一次');
 assert.equal(done.status,'succeeded');
 assert.equal(topics.length,1);
 assert.equal(topics[0].title,'第二次成功的选题');
 assert.equal(done.generationRetry,undefined,'完成后不应残留重试提示');
});

test('多次重试仍全部无效时给出准确原因与重试次数，并保留模型引用',async()=>{
 const runs=new Map(),topics=[];
 const store={topicResearchRuns:()=>[...runs.values()],saveTopicResearch:run=>runs.set(run.id,structuredClone(run)),getSetting:()=>({profile:'AI'}),wechatResearchSnapshots:()=>rows,wechatResearchTitles:()=>[],topics:()=>topics,saveTopic:topic=>(topics.push(topic),topic)};
 let calls=0;
 const modelGateway={configured:true,model:'test',generateTopics:async()=>{calls+=1;return [{title:`坏引用 ${calls}`,hotspotIds:['nope'],articleIds:['nope']}];}};
 const service=createTopicResearch({store,modelGateway,hotSource:async()=>[hot]});
 const run=service.start({start:'2026-11-01',end:'2026-11-05'});const done=await finish(runs,run.id);
 assert.equal(calls,3,'必须用满三次尝试');
 assert.equal(done.status,'failed');
 assert.equal(topics.length,0);
 assert.match(done.error,/都没通过引用校验/);
 assert.match(done.error,/已自动重试 3 次/);
 assert.ok(!/请调整方向后重试$/.test(done.error),'不再把引用问题说成方向问题');
 assert.equal(done.rejected.length,1);
 assert.deepEqual(done.rejected[0].cited,{hotspotIds:['nope'],articleIds:['nope']});
});

test('每次模型调用都落库，失败界面能逐次看到结果',async()=>{
 const runs=new Map(),topics=[];
 const store={topicResearchRuns:()=>[...runs.values()],saveTopicResearch:run=>runs.set(run.id,structuredClone(run)),getSetting:()=>({profile:'AI'}),wechatResearchSnapshots:()=>rows,wechatResearchTitles:()=>[],topics:()=>topics,saveTopic:topic=>(topics.push(topic),topic)};
 const modelGateway={configured:true,model:'test',generateTopics:async input=>{
  input.onAttempt?.({attempt:1,ok:false,durationMs:1500,error:'模型返回了非 JSON 文本',modelOutput:'第一次的散文'});
  input.onAttempt?.({attempt:2,ok:true,durationMs:2000,modelOutput:'{"topics":[]}'});
  return [{title:'成功选题',hotspotIds:['hot-1'],articleIds:['a']}];
 }};
 const service=createTopicResearch({store,modelGateway,hotSource:async()=>[hot]});
 const run=service.start({start:'2026-11-01',end:'2026-11-05'});const done=await finish(runs,run.id);
 assert.equal(done.status,'succeeded');
 assert.equal(done.modelAttempts.length,2);
 assert.equal(done.modelAttempts[0].attempt,1);
 assert.equal(done.modelAttempts[0].ok,false);
 assert.match(done.modelAttempts[0].error,/非 JSON/);
 assert.equal(done.modelAttempts[1].attempt,2);
 assert.equal(done.modelAttempts[1].ok,true);
});

test('流式内容实时写入 run.streamText，供界面逐条展示候选标题',async()=>{
 const runs=new Map(),topics=[];
 const store={topicResearchRuns:()=>[...runs.values()],saveTopicResearch:run=>runs.set(run.id,structuredClone(run)),getSetting:()=>({profile:'AI'}),wechatResearchSnapshots:()=>rows,wechatResearchTitles:()=>[],topics:()=>topics,saveTopic:topic=>(topics.push(topic),topic)};
 const modelGateway={configured:true,model:'test',generateTopics:async input=>{
  input.onStream?.('{"topics":[{"title":"第一条"}');
  input.onStream?.('{"topics":[{"title":"第一条"},{"title":"第二条"}');
  return [{title:'最终选题',hotspotIds:['hot-1'],articleIds:['a']}];
 }};
 const service=createTopicResearch({store,modelGateway,hotSource:async()=>[hot]});
 const run=service.start({start:'2026-11-01',end:'2026-11-05'});const done=await finish(runs,run.id);
 assert.equal(done.status,'succeeded');
 assert.ok(done.streamText.includes('第二条'),'实时正文必须保存');
});
