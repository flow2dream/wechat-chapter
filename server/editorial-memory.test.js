import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticleEvolutionStore } from './article-evolution.js';
import { shortlist, readerInterests, attachEditorial } from './editorial-memory.js';
import { uploadMinuteOverlap } from '../src/wechat-range.js';
import { mcpTools } from './mcp-tools.js';

const now = Date.parse('2026-12-16T09:00:00Z');
const at = hours => new Date(now + hours * 3600000).toISOString();
const signals = [{ platform:'示例榜', title:'开发工具更新', url:'https://example.org/list', observedAt:at(-1), rank:4,
  previousRank:18, previousAt:at(-2) }];
const event = { event:'开发工具新增本地模式', sourceTitle:'更新公告', sourceUrl:'https://example.org/news',
  titles:['开发工具可离线运行','本地模式上线'], disclosedAt:at(-4), reason:'首次支持离线工作',
  scores:{ heat:28, news:23, interest:11, timing:4, headline:24 }, signals, articleIds:['ref'] };
const samples = [{id:'ref', title:'旧版', reads:0, tags:{ topic:'工具更新' }, publishedAt:at(-48)}];
const save = overrides => shortlist({items:[{ ...event,...overrides }]},samples,now)[0];

test('本地热点与近作证据共同打分，未观察到的热度或读者兴趣不补零', () => {
  const choice = save();
  assert.equal(choice.total,90);
  assert.equal(save({disclosedAt:undefined}).scores.timing,null);
  assert.throws(() => save({disclosedAt:at(2)}),/披露时间/);
  assert.equal(choice.signals[0].change,14);
  assert.equal(choice.similar[0].reads,0);
  for (const field of ['signals','articleIds']) {
    const c = save({[field]:[]});
    assert.equal(c.total,null);
    assert.equal(c.scores[field==='signals' ? 'heat' : 'interest'],null);
  }
  assert.equal(attachEditorial(null,{candidateId:choice.id,title:event.titles[0]},[choice],now).candidate.event,event.event);
  assert.throws(() => attachEditorial(null,{candidateId:choice.id,title:'未入围'},[choice],now),/标题/);
  assert.throws(() => attachEditorial(null,{candidateId:choice.id,title:event.titles[0]},[choice],now+90000000),/超过/);
});

test('提交前逐条核对来源、观测时间、分值和引用，拒绝重复事件', () => {
  assert.throws(() => save({articleIds:['missing']}),/引用/);
  assert.throws(() => save({scores:{...event.scores, headline:26}}),/headline/);
  assert.throws(() => save({signals:[{...signals[0],previousAt:at(0)}]}),/趋势/);
  assert.throws(() => save({signals:[{...signals[0],observedAt:at(-30)}]}),/观察时间/);
  assert.throws(() => save({sourceUrl:'file:///news'}),/来源/);
  assert.throws(() => shortlist({items:[event,event]},samples,now),/合并/);
  assert.throws(() => save({titles:['一个标题','一个 标题']}),/重复/);
});

test('读者兴趣按 7/14/30 天分开，保留低阅读反例', () => {
  const items = samples.concat([10,24,31].map(n => ({ ...samples[0], id:String(n), publishedAt:at(-24*n), reads:n })));
  const periods = readerInterests(items,now);
  assert.deepEqual(periods.map(s => s.count),[1,2,3]);
  assert.deepEqual(periods.map(s => s.groups[0].median),[0,5,10]);
  assert.deepEqual(periods[2].groups[0].examples.map(r => r.reads),[24,0]);
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'editorial-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const state = { time:now, candidates:[save()], tasks:[], articles:[] };
  const open = () => createArticleEvolutionStore(dir, { now:() => state.time,
    listSubmissions:() => state.tasks, listCandidates:() => state.candidates,
    getPublished:id => state.articles.find(a => a.id === id), listPublished:() => ({items:state.articles}),
    listSnapshots:() => [{reads:51,capturedAt:at(25)}] });
  const memory = open();
  const [p] = memory.savePredictions([{claim:'工具更新 24h 阅读高于基准',baselineReads:30,basis:'24h'}]);
  const input = { candidateId:state.candidates[0].id, title:event.titles[0], predictionIds:[p.id],
    forecastPair:{predictionId:p.id,history:false,withHeat:true} };
  return { open, state, memory, input, p };
}

test('同分钟上传需要作者确认。选题、两份判断、实际标题与读数跨重启保留，改题后取消对照', t => {
  const {open,state,memory,input,p} = fixture(t);
  const evolution = memory.submissionContext(input);
  state.tasks.push({ id:'s', status:'uploaded', uploadedAt:at(1.005), evolution, article:{title:input.title} });
  state.articles.push({ id:'a', title:input.title, publishedAt:at(1) });
  state.time = Date.parse(at(2));
  state.candidates = [];
  const before = memory.getMemory().predictions[0];
  assert.deepEqual(before.submission.candidateIds,['a']);
  assert.ok(!before.targetArticleId);
  const binding = {id:p.id,targetArticleId:'a'};
  assert.throws(() => memory.savePredictions([binding]),/作者/);
  binding.reason = '已核实发表链接和顺序';
  assert.throws(() => memory.savePredictions([binding],'agent'),/作者/);
  memory.savePredictions([binding]);
  const review = () => open().getMemory({days:30,basis:'24h',editorial:true}).editorial;
  assert.equal(review().summary.scored,0);
  state.time = Date.parse(at(27));
  const result = review();
  assert.equal(result.summary.heatWins,1);
  assert.equal(result.articles[0].candidate.signals[0].rank,4);
  assert.equal(result.articles[0].results[0].reads,51);
  state.articles[0].title = '最终发表版';
  assert.equal(review().summary.scored,0);
  assert.equal(review().articles[0].publishedTitle,'最终发表版');
  assert.equal(review().articles[0].results[0].reads,51);
  assert.equal(uploadMinuteOverlap(at(1.001),at(1.005)), false);
  assert.equal(uploadMinuteOverlap(at(1),at(1.02)), false);
});

test('双份判断须绑定同一条确定目标的 24h 预测，原题与改题只列候选', t => {
  const {state,memory,input,p} = fixture(t);
  const q = memory.savePredictions([{claim:'工具更新 72h 阅读高于基准',baselineReads:30,basis:'72h'}]).find(r => r.basis === '72h');
  assert.throws(() => memory.submissionContext({...input,predictionIds:[q.id],forecastPair:{...input.forecastPair,predictionId:q.id}}),/24h/);
  assert.throws(() => memory.submissionContext({...input,predictionIds:[]}),/同稿/);
  const evolution = memory.submissionContext(input);
  state.tasks.push({ id:'s', status:'uploaded', uploadedAt:at(0.5), evolution, article:{title:'审核改题'} });
  state.articles.push({ id:'a', title:input.title, publishedAt:at(1),note:'标题句式:问句' },
    { id:'b',title:'审核改题',publishedAt:at(2),note:'标题句式:数字' });
  state.time = Date.parse(at(3));
  memory.savePublishedRecent({fromLive:true,items:state.articles});
  const current = memory.getMemory();
  const prediction = current.predictions.find(r => r.id === p.id);
  assert.deepEqual(prediction.submission.candidateIds.sort(),['a','b']);
  assert.ok(!prediction.targetArticleId);
  assert.deepEqual(current.features.map(f => f.titleStyle).sort(),['数字式','问句式']);
});

test('选题 MCP 只读写稿序，投稿携带选题编号和两个判断',async () => {
  const calls = [];
  const request = async (method,path,body) => { calls.push({method,path,body}); return { candidates:[save()] }; };
  const call = (name,args) => mcpTools.find(t => t.name === name).handler(args,{request});
  await call('wechat_get_editorial',{});
  await call('wechat_save_candidates',{items:[event]});
  const args = {candidateId:'one', forecastPair:{predictionId:'p',history:true,withHeat:false}, predictionIds:['p'],
    title:event.titles[0],content:'短讯。',cover:'local-cover'};
  await call('wechat_submit_draft',args);
  assert.deepEqual(calls.map(r=>r.path),['/api/wechat/evolution/editorial','/api/wechat/evolution/editorial/candidates','/api/wechat/submissions']);
  assert.deepEqual(calls[2].body.forecastPair,args.forecastPair);
  assert.equal(calls[2].body.candidateId,'one');
});
