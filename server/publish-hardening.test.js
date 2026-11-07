import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PluginRegistry} from './plugin-registry.js';
import {WechatPublisher} from './wechat-publisher.js';
import {createAgentService,recoverInterruptedWorkflows} from './agent.js';

const projectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=','base64');
const article={title:'发布链路文章',digest:'摘要',content:'## 实践\n\n保留 12 个案例。',author:'稿序编辑部'};

// The store module is bound to DATA_DIR at import time, so each database case runs in its own process.
function runInDatabase(script){
  const dir=mkdtempSync(resolve(tmpdir(),'publish-hardening-'));
  try{
    return execFileSync(process.execPath,['--input-type=module','--eval',script],{
      cwd:projectRoot,env:{...process.env,DATA_DIR:dir},stdio:['ignore','pipe','pipe'],encoding:'utf8',
    });
  }finally{rmSync(dir,{recursive:true,force:true});}
}

function memoryStore({workflows=[],articles=[],setting=null}={}){
  const flows=new Map(workflows.map(item=>[item.id,structuredClone(item)]));
  const arts=new Map(articles.map(item=>[item.id,structuredClone(item)]));
  const audits=[];
  const saved={};
  const clone=value=>value===undefined?value:structuredClone(value);
  return {
    audits,saved,
    workflows:()=>[...flows.values()].map(clone),
    getWorkflow:id=>clone(flows.get(id)),
    saveWorkflow:workflow=>{const next={...clone(workflow),updatedAt:new Date().toISOString()};flows.set(next.id,next);return clone(next);},
    getArticle:id=>clone(arts.get(id)),
    saveArticle:item=>{const next={...clone(item),updatedAt:new Date().toISOString()};arts.set(next.id,next);return clone(next);},
    getSetting:(key,fallback=null)=>(key==='account'?clone(setting):fallback),
    saveSetting:(key,value)=>{saved[key]=clone(value);return clone(value);},
    addAudit:event=>audits.push(clone(event)),
  };
}

const baseWorkflow=overrides=>({
  id:'flow-1',kind:'content_request',prompt:'写一篇效率文章',status:'publishing',steps:[],approvals:[],createdAt:'2026-11-07T00:00:00.000Z',
  inputSnapshot:{articleOptions:{},prompt:'写一篇效率文章',topicId:null,accountProfile:''},
  result:{articleId:'article-1'},publication:null,...overrides,
});

test('idempotent invoke replays the cached result instead of repeating the side effect',async()=>{
  const dir=mkdtempSync(resolve(tmpdir(),'idempotent-'));
  const output=runInDatabase(`
    import {store} from './server/store.js';
    import {PluginRegistry} from './server/plugin-registry.js';
    const calls=[];
    const registry=new PluginRegistry({store});
    registry.register({manifest:{id:'wechat-publisher',apiVersion:'1',actions:['createDraft','queryPublishStatus']},execute:async(action,input)=>{
      calls.push(action);
      if(action==='createDraft')return {draftId:'draft-'+calls.length};
      return {status:'publishing'};
    }});
    const key='draft-key-1';
    const first=await registry.invoke('wechat-publisher','createDraft',{}, {idempotencyKey:key,idempotent:true});
    const second=await registry.invoke('wechat-publisher','createDraft',{}, {idempotencyKey:key,idempotent:true});
    const unrelated=await registry.invoke('wechat-publisher','queryPublishStatus',{}, {idempotencyKey:key,idempotent:true});
    const uncached=await registry.invoke('wechat-publisher','createDraft',{}, {idempotencyKey:'other-key'});
    const uncachedRepeat=await registry.invoke('wechat-publisher','createDraft',{}, {idempotencyKey:'other-key'});
    const stored=store.getIdempotent(key);
    store.saveIdempotent('dup','scope-a',{value:1});
    store.saveIdempotent('dup','scope-b',{value:2});
    const kept=store.getIdempotent('dup');
    console.log(JSON.stringify({first,second,unrelated,uncached,uncachedRepeat,calls,stored,kept}));
  `);
  const result=JSON.parse(output.trim().split('\n').at(-1));
  // Cached hit returns the first draft, so no second draft is created.
  assert.deepEqual(result.first,{draftId:'draft-1'});
  assert.deepEqual(result.second,{draftId:'draft-1'});
  assert.deepEqual(result.calls,['createDraft','queryPublishStatus','createDraft','createDraft']);
  assert.equal(result.stored.scope,'wechat-publisher:createDraft');
  assert.deepEqual(result.stored.result,{draftId:'draft-1'});
  // Without idempotent:true the key is only recorded, execution still repeats.
  assert.deepEqual(result.uncached,{draftId:'draft-3'});
  assert.deepEqual(result.uncachedRepeat,{draftId:'draft-4'});
  // A key can only own one cached result.
  assert.deepEqual(result.kept.result,{value:1});
  rmSync(dir,{recursive:true,force:true});
});

test('reconcile returns 400 for non-recoverable states and 409 when only a draft exists',async()=>{
  const store=memoryStore({workflows:[
    baseWorkflow({id:'flow-succeeded',status:'succeeded',publication:{draftId:'draft-1',status:'succeeded',publicationId:'pub-1'}}),
    baseWorkflow({id:'flow-draft',status:'publishing',publication:{draftId:'draft-9',status:'unknown'}}),
  ],articles:[{id:'article-1',status:'待审核',title:article.title}]});
  let queries=0;
  const registry={invoke:async(_id,action)=>{if(action==='queryPublishStatus')queries++;return {status:'succeeded'};}};
  const agent=createAgentService({registry,store,modelGateway:{}});

  const blocked=await agent.reconcileTask('flow-succeeded');
  assert.equal(blocked.httpStatus,400);
  assert.match(blocked.body.error,/succeeded/);

  const draftOnly=await agent.reconcileTask('flow-draft');
  assert.equal(draftOnly.httpStatus,409);
  assert.match(draftOnly.body.error,/草稿仍在，可人工重新提交发布/);
  assert.equal(queries,0);
  const hinted=store.getWorkflow('flow-draft');
  assert.equal(hinted.status,'publishing');
  assert.equal(hinted.reconcileHint.draftId,'draft-9');
  assert.match(hinted.reconcileHint.message,/草稿仍在/);

  const missing=await agent.reconcileTask('nope');
  assert.equal(missing.httpStatus,404);
});

test('reconcile follows the WeChat publish status and syncs the article when published',async()=>{
  const cases=[
    {id:'pub-succeeded',status:'succeeded',expected:'succeeded'},
    {id:'pub-failed',status:'failed',expected:'failed'},
    {id:'pub-unknown',status:'publishing',expected:'unknown'},
  ];
  for(const item of cases){
    const store=memoryStore({
      workflows:[baseWorkflow({id:'flow-'+item.id,status:'unknown',publication:{draftId:'draft-1',status:'unknown',publicationId:item.id}})],
      articles:[{id:'article-1',status:'待审核',title:article.title}],
    });
    const seen=[];
    const registry={invoke:async(_id,action,input)=>{seen.push([action,input.publicationId]);return {status:item.status,failReason:item.status==='failed'?'接口返回失败':null};}};
    const agent=createAgentService({registry,store,modelGateway:{}});
    const result=await agent.reconcileTask('flow-'+item.id);
    assert.equal(result.httpStatus,200);
    assert.deepEqual(seen,[['queryPublishStatus',item.id]]);
    assert.equal(result.body.workflow.status,item.expected);
    assert.equal(result.body.workflow.publication.status,item.status);
    assert.ok(store.audits.some(event=>event.action==='publication.reconciled'));
    assert.equal(store.getArticle('article-1').status,item.expected==='succeeded'?'已发布':'待审核');
  }
});

test('restart recovery fails running steps and keeps finished work untouched',()=>{
  const store=memoryStore({workflows:[
    baseWorkflow({id:'flow-planning',status:'planning',steps:[{id:'s1',name:'规划执行步骤',status:'completed',detail:'已完成'},{id:'s2',name:'匹配选题',status:'running',detail:'正在匹配'}]}),
    baseWorkflow({id:'flow-publishing',status:'publishing',steps:[{id:'s3',name:'提交正式发布',status:'running',detail:'正在调用'}]}),
    baseWorkflow({id:'flow-done',status:'succeeded',steps:[{id:'s4',name:'核对发布状态',status:'completed',detail:'已完成'}]}),
  ]});
  const recovered=recoverInterruptedWorkflows({store,at:'2026-11-07T02:00:00.000Z'});
  assert.deepEqual(recovered.sort(),['flow-planning','flow-publishing']);
  for(const id of recovered){
    const workflow=store.getWorkflow(id);
    assert.equal(workflow.status,'failed');
    assert.equal(workflow.steps.at(-1).detail,'应用重启，任务已中断，请复制参数重新运行');
    assert.ok(workflow.steps.slice(0,-1).every(step=>step.status!=='running'));
  }
  assert.match(store.getWorkflow('flow-planning').steps.find(step=>step.id==='s2').detail,/失败：应用重启/);
  assert.equal(store.audits.filter(event=>event.action==='workflow.interrupted').length,2);
  assert.equal(store.getWorkflow('flow-done').status,'succeeded');
  assert.equal(store.getWorkflow('flow-done').steps.length,1);
});

test('publisher uses the article cover, passes comment settings and falls back to the global thumb',async()=>{
  const bodies=[];
  let formPosts=0;
  const publisher=new WechatPublisher({appId:'id',appSecret:'secret',thumbMediaId:'global-thumb',store:{getSetting:()=>({needOpenComment:'1',onlyFansCanComment:1})},fetchImpl:async(url,options)=>{
    const parsed=new URL(url);
    if(parsed.pathname.endsWith('/token'))return {ok:true,json:async()=>({access_token:'token'})};
    if(parsed.pathname.endsWith('/draft/add')){bodies.push(JSON.parse(options.body).articles[0]);return {ok:true,json:async()=>({media_id:'draft-1'})};}
    if(parsed.pathname.endsWith('/add_material')){formPosts++;assert.ok(options.body instanceof FormData);return {ok:true,json:async()=>({media_id:'cover-media',url:'http://mmbiz.qpic.cn/demo/cover'})};}
    throw new Error(`unexpected ${parsed.pathname}`);
  }});
  await publisher.execute('createDraft',{article:{...article,cover:'article-cover'}});
  await publisher.execute('createDraft',{article:{...article,cover:''}});
  assert.equal(bodies[0].thumb_media_id,'article-cover');
  assert.equal(bodies[1].thumb_media_id,'global-thumb');
  assert.equal(bodies[0].need_open_comment,1);
  assert.equal(bodies[0].only_fans_can_comment,1);

  const defaults=new WechatPublisher({appId:'id',appSecret:'secret',thumbMediaId:'global-thumb',store:{getSetting:()=>({})},fetchImpl:async(url,options)=>{
    if(new URL(url).pathname.endsWith('/token'))return {ok:true,json:async()=>({access_token:'token'})};
    bodies.push(JSON.parse(options.body).articles[0]);return {ok:true,json:async()=>({media_id:'draft-2'})};
  }});
  await defaults.execute('createDraft',{article});
  assert.equal(bodies[2].need_open_comment,0);
  assert.equal(bodies[2].only_fans_can_comment,0);

  const bare=new WechatPublisher({appId:'id',appSecret:'secret',fetchImpl:async()=>({ok:true,json:async()=>({access_token:'token'})})});
  await assert.rejects(bare.execute('createDraft',{article}),/缺少草稿封面素材 ID/);

  const cover=await publisher.execute('uploadCover',{buffer:png});
  assert.deepEqual(cover,{mediaId:'cover-media',url:'https://mmbiz.qpic.cn/demo/cover',mode:'live'});
  assert.equal(formPosts,1);
});

test('draft listing and deletion call the expected WeChat endpoints',async()=>{
  const requests=[];
  const publisher=new WechatPublisher({appId:'id',appSecret:'secret',fetchImpl:async(url,options={})=>{
    const parsed=new URL(url);
    requests.push({pathname:parsed.pathname,search:parsed.search,method:options.method??'GET',body:options.body});
    if(parsed.pathname.endsWith('/token'))return {ok:true,json:async()=>({access_token:'token'})};
    if(parsed.pathname.endsWith('/draft/batchget'))return {ok:true,json:async()=>({total_count:1,item_count:1,item:[{media_id:'draft-1',update_time:1794000000,content:{news:[{title:'草稿标题'}]}}]})};
    if(parsed.pathname.endsWith('/draft/delete'))return {ok:true,json:async()=>({errcode:0})};
    throw new Error(`unexpected ${parsed.pathname}`);
  }});
  const listed=await publisher.execute('listDrafts',{offset:20,count:5});
  assert.deepEqual(listed.items,[{mediaId:'draft-1',updateTime:1794000000,title:'草稿标题'}]);
  assert.equal(listed.totalCount,1);
  const batch=requests.find(item=>item.pathname.endsWith('/draft/batchget'));
  assert.equal(batch.method,'GET');
  assert.match(batch.search,/offset=20/);
  assert.match(batch.search,/count=5/);

  const deleted=await publisher.execute('deleteDraft',{mediaId:'draft-1'});
  assert.deepEqual(deleted,{ok:true,mediaId:'draft-1',mode:'live'});
  const remove=requests.find(item=>item.pathname.endsWith('/draft/delete'));
  assert.equal(remove.method,'POST');
  assert.deepEqual(JSON.parse(remove.body),{media_id:'draft-1'});
  await assert.rejects(publisher.execute('deleteDraft',{}),/media_id/);
});

test('agent passes idempotent:true to draft and publish calls',async()=>{
  const store=memoryStore({
    workflows:[baseWorkflow({id:'flow-approve',status:'awaiting_approval',publication:{draftId:'draft-1',status:'awaiting_approval',draftIdempotencyKey:'draft-key',publishIdempotencyKey:'publish-key'}})],
    articles:[{id:'article-1',status:'待审核',title:article.title}],
  });
  const contexts=[];
  const registry={invoke:async(_id,action,input,context)=>{
    contexts.push({action,input,context});
    if(action==='submitPublish')return {publicationId:'pub-1',status:'accepted'};
    return {status:'succeeded'};
  }};
  const agent=createAgentService({registry,store,modelGateway:{}});
  await agent.approveTask('flow-approve','approve');
  const publish=contexts.find(item=>item.action==='submitPublish');
  assert.equal(publish.context.idempotent,true);
  assert.equal(publish.context.idempotencyKey,'publish-key');
  assert.deepEqual(publish.input,{draftId:'draft-1'});
});

test('draft, cover, reconcile and settings routes follow the local-first contract',async()=>{
  const dir=mkdtempSync(resolve(tmpdir(),'publish-routes-'));
  const seed=`
    import {store} from './server/store.js';
    store.saveArticle({id:'article-1',title:'本地文章',status:'待审核',digest:'摘要',content:'正文'});
    store.saveWorkflow({id:'flow-1',kind:'content_request',prompt:'任务',status:'unknown',steps:[],approvals:[],createdAt:'2026-11-07T00:00:00.000Z',result:{articleId:'article-1'},publication:{draftId:'draft-local',status:'awaiting_approval',draftIdempotencyKey:'k1',publishIdempotencyKey:null},inputSnapshot:{}});
    store.saveWorkflow({id:'flow-2',kind:'content_request',prompt:'已中断',status:'drafting',steps:[{id:'s1',name:'生成初稿',status:'running',detail:'正在生成'}],approvals:[],createdAt:'2026-11-07T00:00:00.000Z',result:null,publication:null,inputSnapshot:{}});
  `;
  execFileSync(process.execPath,['--input-type=module','--eval',seed],{cwd:projectRoot,env:{...process.env,DATA_DIR:dir},stdio:'pipe'});
  const port=await new Promise(done=>{const probe=execFileSync(process.execPath,['--input-type=module','--eval',"import {createServer} from 'node:net';const s=createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});"],{encoding:'utf8'});done(Number(probe.trim()));});
  const child=spawn(process.execPath,['server/index.js'],{cwd:projectRoot,env:{...process.env,DATA_DIR:dir,PORT:String(port),HOST:'127.0.0.1',WECHAT_APP_ID:'',WECHAT_APP_SECRET:'',WECHAT_THUMB_MEDIA_ID:''},stdio:['ignore','pipe','pipe']});
  let logs='';
  child.stdout.on('data',chunk=>{logs+=chunk;});
  child.stderr.on('data',chunk=>{logs+=chunk;});
  const base=`http://127.0.0.1:${port}`;
  const call=async(path,options={})=>{const response=await fetch(base+path,options);return {status:response.status,body:await response.json()};};
  try{
    let ready=false;
    for(let i=0;i<80&&!ready;i++){
      try{ready=(await fetch(`${base}/api/health`)).ok;}catch{}
      if(!ready) await new Promise(delay=>setTimeout(delay,100));
    }
    assert.ok(ready,`server did not start: ${logs}`);

    const drafts=await call('/api/wechat/drafts');
    assert.equal(drafts.status,200);
    assert.equal(drafts.body.configured,false);
    assert.deepEqual(drafts.body.items,[{mediaId:'draft-local',title:'本地文章',articleId:'article-1',workflowId:'flow-1',createdAt:'2026-11-07T00:00:00.000Z',status:'awaiting_approval'}]);
    assert.deepEqual((await call('/api/wechat/covers')).body,{items:[]});

    const cover=await call('/api/wechat/cover?name=封面',{method:'POST',headers:{'Content-Type':'image/png'},body:png});
    assert.equal(cover.status,400);
    assert.match(cover.body.error,/公众号接口未配置/);
    const remove=await call('/api/wechat/drafts/draft-local',{method:'DELETE'});
    assert.equal(remove.status,400);
    assert.match(remove.body.error,/公众号接口未配置/);

    // A draft without a publicationId must never be resubmitted automatically.
    const reconcile=await call('/api/tasks/flow-1/reconcile',{method:'POST'});
    assert.equal(reconcile.status,409);
    assert.match(reconcile.body.error,/草稿仍在，可人工重新提交发布/);
    assert.equal(reconcile.body.workflow.status,'unknown');
    assert.equal(reconcile.body.workflow.reconcileHint.draftId,'draft-local');

    const saved=await call('/api/settings/account',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'账号',needOpenComment:1,onlyFansCanComment:'0'})});
    assert.equal(saved.body.needOpenComment,1);
    assert.equal(saved.body.onlyFansCanComment,0);
    const rejected=await call('/api/settings/account',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({needOpenComment:2,onlyFansCanComment:'yes'})});
    assert.equal(rejected.body.needOpenComment,1);
    assert.equal(rejected.body.onlyFansCanComment,0);

    // Startup recovery ran before the listener accepted connections.
    const interrupted=await call('/api/tasks/flow-2');
    assert.equal(interrupted.body.status,'failed');
    assert.equal(interrupted.body.steps.at(-1).detail,'应用重启，任务已中断，请复制参数重新运行');
  }finally{
    child.kill();
    await new Promise(resolveExit=>{child.once('exit',resolveExit);setTimeout(resolveExit,2000);});
    rmSync(dir,{recursive:true,force:true});
  }
});
test('scheduled release publishes without recording a human approval',async()=>{
  const store=memoryStore({
    workflows:[baseWorkflow({id:'flow-scheduled',status:'awaiting_approval',approvals:[],publication:{draftId:'draft-1',status:'awaiting_approval',draftIdempotencyKey:'draft-key',publishIdempotencyKey:null,scheduledAt:'2026-11-07T01:00:00.000Z'}})],
    articles:[{id:'article-1',status:'待审核',title:article.title}],
  });
  const calls=[];
  const registry={invoke:async(_id,action)=>{
    calls.push(action);
    if(action==='submitPublish')return {publicationId:'pub-1',status:'accepted'};
    return {status:'succeeded'};
  }};
  const agent=createAgentService({registry,store,modelGateway:{}});
  assert.equal(typeof agent.publishApproved,'function');
  const workflow=await agent.publishApproved('flow-scheduled');
  // The scheduler must not fabricate a workspace-owner approval entry.
  assert.deepEqual(workflow.approvals,[]);
  assert.equal(workflow.status,'succeeded');
  assert.equal(workflow.publication.status,'succeeded');
  const audit=store.audits.find(event=>event.action==='publication.approve');
  assert.equal(audit.actor,'scheduler');
  assert.match(audit.detail,/排期自动发布/);
  assert.equal(store.audits.some(event=>event.actor==='workspace-owner'),false);
  assert.deepEqual(calls,['submitPublish','queryPublishStatus']);
  assert.equal(store.getArticle('article-1').status,'已发布');
});

test('scheduler retries never accumulate approval records',async()=>{
  const store=memoryStore({
    workflows:[baseWorkflow({id:'flow-retry',status:'awaiting_approval',approvals:[],publication:{draftId:'draft-1',status:'awaiting_approval',publishIdempotencyKey:'publish-key'}})],
    articles:[{id:'article-1',status:'待审核',title:article.title}],
  });
  const registry={invoke:async(_id,action)=>action==='submitPublish'?{publicationId:'pub-1',status:'accepted'}:{status:'succeeded'}};
  const agent=createAgentService({registry,store,modelGateway:{}});
  await agent.publishApproved('flow-retry');
  // The scheduler puts a failed release back to scheduled, then flips it to awaiting_approval.
  store.saveWorkflow({...store.getWorkflow('flow-retry'),status:'awaiting_approval'});
  await agent.publishApproved('flow-retry');
  assert.deepEqual(store.getWorkflow('flow-retry').approvals,[]);
  assert.equal(store.audits.filter(event=>event.action==='publication.approve'&&event.actor==='scheduler').length,2);
});

test('publishApproved rejects workflows that are not publishable',async()=>{
  const store=memoryStore({
    workflows:[
      baseWorkflow({id:'flow-plain',status:'draft_ready',approvals:[],publication:{draftId:'draft-1',status:'draft_ready'}}),
      baseWorkflow({id:'flow-awaiting-no-draft',status:'awaiting_approval',approvals:[],publication:{status:'awaiting_approval'}}),
    ],
  });
  const registry={invoke:async()=>({status:'succeeded'})};
  const agent=createAgentService({registry,store,modelGateway:{}});
  await assert.rejects(agent.publishApproved('flow-plain'),/draft_ready/);
  await assert.rejects(agent.publishApproved('flow-awaiting-no-draft'),/没有可发布的公众号草稿/);
  await assert.rejects(agent.publishApproved('missing'),/任务不存在/);
  assert.deepEqual(store.audits,[]);
  // reconciling stays re-enterable so a scheduler tick can re-check an in-flight release.
  store.saveWorkflow({...store.getWorkflow('flow-plain'),status:'reconciling'});
  assert.equal((await agent.publishApproved('flow-plain')).status,'succeeded');
});

test('manual approval still records exactly one approval entry',async()=>{
  const store=memoryStore({
    workflows:[baseWorkflow({id:'flow-manual',status:'awaiting_approval',approvals:[],publication:{draftId:'draft-1',status:'awaiting_approval',publishIdempotencyKey:null}})],
    articles:[{id:'article-1',status:'待审核',title:article.title}],
  });
  const registry={invoke:async(_id,action)=>action==='submitPublish'?{publicationId:'pub-1',status:'accepted'}:{status:'succeeded'}};
  const agent=createAgentService({registry,store,modelGateway:{}});
  const workflow=await agent.approveTask('flow-manual','approve');
  assert.equal(workflow.approvals.length,1);
  assert.equal(workflow.approvals[0].decision,'approve');
  assert.equal(workflow.approvals[0].actor,'workspace-owner');
  assert.equal(workflow.status,'succeeded');
  const audit=store.audits.find(event=>event.action==='publication.approve');
  assert.equal(audit.actor,'workspace-owner');
  assert.doesNotMatch(audit.detail,/排期自动发布/);

  // Rejection keeps its own audit action and still approves/rejects only once.
  const rejection=memoryStore({workflows:[baseWorkflow({id:'flow-reject',status:'awaiting_approval',approvals:[],publication:{draftId:'draft-1',status:'awaiting_approval'}})],articles:[{id:'article-1',status:'待审核',title:article.title}]});
  const rejectAgent=createAgentService({registry,store:rejection,modelGateway:{}});
  const rejected=await rejectAgent.approveTask('flow-reject','reject');
  assert.equal(rejected.status,'cancelled');
  assert.equal(rejected.approvals.length,1);
  assert.equal(rejection.audits.at(-1).action,'publication.reject');
  assert.equal(rejection.getArticle('article-1').status,'退回修改');
});
