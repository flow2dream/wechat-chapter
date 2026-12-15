import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticleEvolutionStore } from './article-evolution.js';

const at = hours => new Date(Date.UTC(2026,1,1) + hours * 3600000).toISOString();
const hypothesis = { claim:'时间线-影响-动作高于问题-方案-清单',dimension:'framework',subject:'时间线-影响-动作',
  reference:'问题-方案-清单',basis:'24h',operator:'gt',minLift:0.1 };
const choice = (i,action) => ({decisionId:i.id,version:i.version,action,reason:'本轮重新核对'});
const adopt = i => ({decisionId:i.id,version:i.version,choice:'adopt',reason:'正文第二段已调整'});
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'decision-center-'));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const state = { clock:0, cards:[], submissions:[], snapshots:new Map() };
  const open = () => createArticleEvolutionStore(dir,{ now:() => Date.parse(at(state.clock)),listSubmissions:() => state.submissions,
    listPublished:() => ({items:state.cards}),listSnapshots:id => state.snapshots.get(id) || [],getPublished:id => state.cards.find(a=>a.id===id) });
  const s = open();
  const add = (id,reads,note,published = state.clock - 40,later = reads) => {
    state.cards.unshift({id,title:`文章${id}`,publishedAt:at(published),reads,note});
    state.snapshots.set(id,[{capturedAt:at(published+24),reads},{capturedAt:at(published+72),reads:later}]);
  };
  const pair = (prefix,flip=false) => {
    for (let i=0;i<6;i++) add(`${prefix}-${i}`, (i<3)!==flip ? 45 : 9, `选题:企业应用；框架:${i<3 ? hypothesis.subject : hypothesis.reference}`);
    s.savePublishedRecent({ fromLive:true,items:state.cards });
  };
  const item = (type,filter=()=>true) => s.getMemory().decisionCenter.items.find(i=>i.type===type && filter(i));
  const db = sql => { const handle = new DatabaseSync(join(s.root(),'history.sqlite')); try { handle.exec(sql); } finally { handle.close(); } };
  return {s,open,state,add,pair,item,db};
}

test('历史拒稿与原有偏好归并，筛选、重复采集及重启不会伪造执行或追加版本', t => {
  const {s,state,open,item} = setup(t);
  s.addStandingRule({text:'首次出现术语应写清单位和含义'});
  state.submissions.push({ id:'a',status:'rejected',reviewNote:'未说明单位，段落字数太接近',reviewedAt:at(-48), article:{title:'旧投稿',content:'不得带入决策的内容'} },
    { id:'b',status:'rejected',reviewNote:'段落一样长',reviewedAt:at(-2) });
  const center = s.syncDecisions('startup');
  assert.equal(center.generated,2);
  const a = item('rejection',i=>i.title==='术语与单位');
  assert.equal(a.evidence.related.length,1);
  assert.equal(a.origin,'retrospective');
  assert.equal(a.createdAt,at(0));
  assert.equal(a.evidence.feedback[0].at,at(-48));
  assert.equal(a.executions.length,0);
  assert.equal(JSON.stringify(center).includes('不得带入'),false);
  assert.equal(item('rejection',i=>i.title==='自然表达').evidence.feedback.length,2);
  state.clock++;
  s.getMemory({days:30,basis:'72h'});
  s.refreshPublishedFromLive();
  open().syncDecisions('startup');
  assert.equal(s.decisionHistory(a.id).length,1);
  assert.equal(s.getMemory().standingRules.length,1);
  assert.equal(s.getMemory().decisions.length,0);
});

test('复盘意向、作者暂停与投稿相互分离，过期版本不能再采用，复发有原稿和说明', t => {
  const {s,state,item} = setup(t);
  state.submissions.push({id:'r0',status:'rejected',reviewNote:'术语含义不清'});
  const a = s.syncDecisions('startup').items[0];
  const {memory} = s.saveAnalysisBundle({latestAnalysis:'检查术语',points:[],decisionFeedback:[choice(a,'try')]});
  const b = item('rejection');
  assert.equal(b.feedback.reviewId,memory.reviews[0].id);
  assert.equal(b.actor,'agent');
  assert.equal(b.executions.length,0);
  assert.throws(()=>s.actOnDecision(a.id,choice(a,'pause')),/刷新/);
  s.actOnDecision(b.id,choice(b,'pause'));
  const c = item('rejection');
  assert.equal(c.actionable,false);
  assert.equal(s.getMemory().advice.decisions.actions.length,0);
  assert.throws(()=>s.submissionContext({decisionLinks:[adopt(c)]}),/不可执行/);
  assert.throws(()=>s.saveAnalysisBundle({latestAnalysis:'不可改写',points:[],decisionFeedback:[choice(c,'resume')]}),/处理方式/);
  assert.equal(s.getMemory().latestAnalysis.trim(),'检查术语');
  s.actOnDecision(c.id,choice(c,'resume'));
  const d = item('rejection');
  assert.throws(()=>s.submissionContext({decisionLinks:[adopt(d),adopt(d)]}),/重复/);
  const evolution = s.submissionContext({decisionLinks:[adopt(d)]});
  state.submissions.push({id:'r1',status:'pending',createdAt:at(1),evolution});
  s.syncDecisions('submission');
  assert.equal(item('rejection').executions[0].outcome,'等待审核');
  Object.assign(state.submissions[1],{status:'rejected',reviewNote:'术语仍未解释',reviewedAt:at(2)});
  s.syncDecisions('reject');
  assert.equal(item('rejection').executions[0].repeated,true);
  assert.equal(item('rejection').evidence.feedback.length,2);
  assert.equal(s.decisionHistory(a.id).length,6);
});

test('两轮独立复盘后才出现长期候选，作者提交后仍待确认。反例暂停试验，不改写作者规则', t => {
  const {s,state,pair,item} = setup(t);
  s.saveHypotheses([hypothesis]);
  pair('a');
  s.saveLatestAnalysis('第一批');
  s.saveLatestAnalysis('重写第一批');
  assert.equal(item('hypothesis').evidence.support,1);
  assert.equal(item('writing').actionable,true);
  assert.equal(item('memory'),undefined);
  state.clock+=180;
  pair('b');
  s.saveLatestAnalysis('第二批');
  const proposal = item('memory');
  assert.equal(proposal.canPropose,true);
  assert.equal(proposal.evidence.rounds.length,2);
  assert.deepEqual(s.getMemory().standingRules,[]);
  const {rule} = s.actOnDecision(proposal.id,choice(proposal,'propose'));
  assert.equal(rule.status,'proposed');
  assert.equal(item('memory',i=>i.id===proposal.id).status,'archived');
  s.withMemory.updateStandingRule(rule.id,{status:'active'});
  assert.equal(s.getMemory({topic:'企业应用'}).standingRules[0].applicable,true);
  const trial = item('writing');
  s.actOnDecision(trial.id,choice(trial,'adjust'));
  const paused = s.getMemory({topic:'企业应用'});
  assert.equal(paused.standingRules[0].applicable,false);
  assert.equal(paused.standingRules[0].decisionStatus,'active');
  assert.equal(paused.advice.suggestions.length,0);
  assert.equal(paused.advice.decisions.actions.length,0);
  assert.ok(paused.advice.decisions.holds.every(i=>!i.next.includes('试用')));
  s.actOnDecision(trial.id,choice(item('writing'),'resume'));
  assert.equal(s.getMemory({topic:'企业应用'}).standingRules[0].applicable,true);
  state.clock+=180;
  pair('c',true);
  s.saveLatestAnalysis('本轮出现相反证据');
  assert.equal(item('writing').status,'hold');
  assert.equal(item('memory',i=>i.evidence.ruleId===rule.id).status,'hold');
  assert.equal(s.getMemory({topic:'企业应用'}).standingRules[0].decisionStatus,'active');
  assert.equal(s.getMemory().advice.decisions.actions.length,0);
});

test('累计量不参与选题。同口径探索、投稿、双时点冻结、改稿及冲突按原声明追溯', t => {
  const {s,state,add,item} = setup(t);
  for (let i=0;i<6;i++) add(`t-${i}`,i<3?50:10,`选题:${i<3?'工具更新':'企业应用'}`);
  const samples=state.snapshots;
  state.snapshots=new Map();
  s.savePublishedRecent({fromLive:true,items:state.cards});
  assert.equal(s.syncDecisions('startup').actionable,0);
  assert.equal(item('topic'),undefined);
  state.snapshots=samples;
  s.refreshPublishedFromLive();
  const decision = item('topic');
  assert.equal(decision.status,'trial');
  assert.equal(decision.evidence.samples.length,6);
  assert.equal(s.getMemory({topic:'企业应用'}).advice.decisions.actions.length,0);
  const ps = s.withMemory.savePredictions(['24h','72h'].map(basis => ({dimension:'topic',claim:`工具更新 ${basis} 阅读高于基准 9`}))).result;
  const predictionIds = ps.map(p=>p.id);
  const link = {...adopt(decision),topic:'工具更新',predictionIds};
  const submit = l => s.submissionContext({predictionIds,decisionLinks:[l]});
  assert.throws(()=>submit({...link,topic:'企业应用'}),/题材/);
  assert.throws(()=>submit({...link,predictionIds:[]}),/写前/);
  const evolution=submit(link);
  state.submissions.push({id:'draft',status:'uploaded',article:{title:'初稿'},createdAt:at(0),uploadedAt:at(1),evolution});
  state.clock=80;
  add('published',8,'选题:工具更新',2,20);
  s.savePublishedRecent({fromLive:true,items:state.cards});
  s.withMemory.savePredictions([{id:ps[0].id,targetArticleId:'published'}]);
  const result=()=>item('topic',i=>i.id===decision.id).executions[0];
  assert.equal(result().retained,true);
  assert.deepEqual(Object.fromEntries(result().windows.map(w=>[w.basis,w.status])),{'24h':'missed','72h':'confirmed'});
  assert.equal(item('prediction',i=>i.basis==='72h').evidence.observed,20);
  const prior = s.decisionHistory(decision.id).find(i=>i.revision===result().revision);
  assert.equal(prior.version,link.version);
  assert.equal(prior.executions.length,0);
  s.withMemory.deletePrediction(ps.find(p=>p.basis==='24h').id,'归档较早的目标');
  assert.equal(result().windows.find(w=>w.basis==='24h').status,'archived');
  const {assessment} = item('topic',i=>i.id===decision.id);
  assert.equal(assessment.verified,1);
  assert.equal(assessment.missed,0);
  assert.equal(s.decisionHistory(decision.id).some(i=>i.assessment.verified===2),true);
  s.withMemory.saveArticleFeatures([{id:'published',topic:'企业应用'}]);
  assert.equal(result().retained,false);
  assert.equal(result().windows.length,0);
  state.submissions[0].status='rejected';
  s.syncDecisions('reject');
  assert.equal(item('prediction',i=>i.basis==='72h').status,'hold');
  assert.equal(result().windows.length,0);
});

test('决策追加失败时台账和历史原子回滚，损坏的最新版本不被静默覆盖', t => {
  const {s,state,item,db} = setup(t);
  state.submissions.push({id:'z',status:'rejected',reviewNote:'未说明单位'});
  s.syncDecisions('startup');
  const a=item('rejection');
  db(`CREATE TRIGGER refuse BEFORE INSERT ON decision_events BEGIN SELECT RAISE(ABORT,'拒绝追加'); END`);
  assert.throws(()=>s.withMemory.addStandingRule({text:'数字标明单位'}),/拒绝追加/);
  assert.equal(s.getMemory().standingRules.length,0);
  assert.equal(s.decisionHistory(a.id).length,1);
  db(`DROP TRIGGER refuse; UPDATE decision_events SET data='{'`);
  assert.equal(s.syncDecisions('collection').skipped,1);
  assert.equal(s.getMemory().skippedRecords.decisions,1);
  assert.equal(item('rejection'),undefined);
});

test('样本不足只提供一次补样建议，浏览范围改变不会生成或归档决策',t=>{
  const {s,state,add,item} = setup(t);
  for (let i=0;i<4;i++) add(`small${i}`,i ? 8 : 999,`选题:${i?'工具更新':'企业应用'}`);
  s.savePublishedRecent({fromLive:true,items:state.cards},true);
  const trial=item('topic');
  assert.equal(trial.subject,'企业应用');
  assert.equal(trial.status,'trial');
  assert.match(trial.reason,/尚不能判断/);
  assert.match(trial.next,/主组还差 2 篇/);
  assert.equal(item('memory'),undefined);
  assert.equal(s.getMemory({days:90,basis:'72h'}).decisionCenter.items[0].version,trial.version);
  assert.equal(s.decisionHistory(trial.id).length,1);
  const [p]=s.savePredictions([{dimension:'topic',claim:'企业应用 24h 阅读低于基准 100 次'}]);
  assert.throws(()=>s.submissionContext({predictionIds:[p.id],decisionLinks:[{...adopt(trial),topic:trial.topic,predictionIds:[p.id]}]}),/预测/);
  const skipped = s.submissionContext({decisionLinks:[{...adopt(trial),choice:'skip'}]});
  state.submissions.push({id:'skipped',status:'uploaded',evolution:skipped});
  assert.equal(item('topic').executions[0].outcome,'已跳过');
  assert.equal(item('topic').assessment.adopted,0);
  state.clock+=200;
  s.refreshPublishedFromLive();
  assert.equal(item('topic').status,'archived');
  assert.equal(item('topic').executions.length,1);
});

test('有假设时必须逐一配对，停用或撤回后不重复提议，Agent 不能抢先提议数据策略',t=>{
  const {s,state,pair,item} = setup(t);
  const [h] = s.saveHypotheses([hypothesis]);
  pair('first');
  s.saveLatestAnalysis('第一轮');
  const input = {text:'企业应用优先按时间顺序交代变化',source:'repeated',actor:'agent',hypothesisId:h.id,topic:'企业应用'};
  assert.throws(()=>s.addStandingRule(input),/独立支持/);
  const first = item('writing');
  const [p]=s.savePredictions([{dimension:'framework',subject:h.subject,claim:'时间线-影响-动作 24h 阅读高于基准 20 次'}]);
  const links = [{...adopt(first),topic:first.topic,predictionIds:[p.id]}];
  assert.throws(()=>s.submissionContext({decisionLinks:links,predictionIds:[p.id]}),/关联/);
  const task = s.submissionContext({decisionLinks:links,predictionLinks:[{predictionId:p.id,hypothesisId:h.id}]});
  assert.equal(task.decisionLinks[0].hypothesisId,h.id);
  state.clock+=180;
  pair('second');
  s.saveLatestAnalysis('第二轮');
  const proposal = item('memory');
  assert.equal(proposal.canPropose,true);
  const rule = s.withMemory.addStandingRule(input).result;
  assert.equal(rule.status,'proposed');
  const {memory} = s.overrideDecision(rule.decisionId);
  assert.equal(memory.decisionCenter.proposals,0);
  assert.equal(memory.standingRules.length,0);
  assert.throws(()=>s.actOnDecision(proposal.id,choice(proposal,'propose')),/刷新/);
  assert.throws(()=>s.addStandingRule(input),/撤回记录/);
});

test('长时间无同类反馈仅保留历史，新拒稿重启检查，不改动作者偏好',t=>{
  const {s,state,item} = setup(t);
  s.addStandingRule({text:'写清每个数值的单位'});
  state.submissions.push({id:'before',status:'rejected',reviewNote:'缺少单位',reviewedAt:at(-91*24)});
  const previous = s.syncDecisions('import').items[0];
  assert.equal(previous.status,'archived');
  assert.equal(previous.actionable,false);
  state.submissions.push({id:'after',status:'rejected',reviewNote:'核对单位',reviewedAt:at(0)});
  const next = s.syncDecisions('reject').items[0];
  assert.equal(previous.id,next.id);
  assert.equal(next.actionable,true);
  assert.equal(item('rejection').assessment.repeats,0);
  assert.equal(s.getMemory().standingRules[0].applicable,true);
  assert.equal(s.decisionHistory(next.id).length,2);
});

test('反向比较只解释阅读偏低的现象，不能据此优先推荐低阅读写法',t=>{
  const {s,state,pair,item} = setup(t);
  s.saveHypotheses([{...hypothesis,operator:'lt',claim:'时间线-影响-动作低于问题-方案-清单'}]);
  for (let i=0;i<2;i++) {
    state.clock+=180;
    pair(`low${i}`,true);
    s.saveLatestAnalysis(`样本 ${i}`);
  }
  assert.equal(item('hypothesis').evidence.support,2);
  assert.equal(item('writing').actionable,false);
  assert.equal(item('memory'),undefined);
  const {advice} = s.getMemory();
  assert.deepEqual(advice.suggestions,[]);
  assert.deepEqual(advice.decisions.actions,[]);
});

test('在两轮采集之间采用最新预览，保留执行前的证据，不把事后投稿反写到原始版本',t=>{
  const {s,state,item} = setup(t);
  state.submissions.push({id:'old',status:'rejected',reviewNote:'核对图注'});
  const preview=item('rejection');
  assert.equal(preview.trigger,'preview');
  assert.equal(s.decisionHistory(preview.id).length,0);
  const evolution=s.submissionContext({decisionLinks:[adopt(preview)]});
  state.submissions.push({id:'new',status:'pending',evolution});
  s.syncDecisions('submission');
  const [after,before]=s.decisionHistory(preview.id);
  assert.equal(before.version,preview.version);
  assert.equal(before.executions.length,0);
  assert.equal(after.executions[0].revision,before.revision);
  assert.equal(after.executions[0].version,before.version);
});
