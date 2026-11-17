// 环境适配放在最前面：受限环境下 Chromium 会直接 FATAL 退出，本脚本随后
// 以 skip 语义退出 0（见 electron-check-runner.cjs）。父进程会在这里终止。
require('./electron-check-runner.cjs')(__filename);

const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'gaoxu-ui-check-'));
const out = process.env.UI_SCREENSHOT_DIR || temporary;
fs.mkdirSync(out, {recursive:true});
app.setPath('userData', path.join(temporary,'profile'));
let mode = 'filled';
const titles = ['让 AI 成为你的工作搭档：从三个真实场景开始', '把复杂的事讲清楚，是一种值得练习的能力', '周末观察：那些让生活慢下来的小事', '一个人的内容工作室，如何保持稳定输出', '从读者问题出发，找到下一篇值得写的文章'];
const metric = value => [{name:'阅读人数', value}, {name:'点赞人数', value:Math.round(value/30)}, {name:'分享次数', value:Math.round(value/50)}];
const items = Array.from({length:15},(_,i)=>({id:`article-${i}`,title:titles[i%5],author:'内容研究室',pageType:'published',publishedAt:`2026-10-${String(30-i).padStart(2,'0')}T02:00:00Z`,lastSeenAt:'2026-11-02T08:00:00Z',metrics:metric(i===0?12480:((i*7)%15)*650),summary:'从日常观察出发，记录可实践的方法与值得分享的想法。',url:`https://mp.weixin.qq.com/s/test-${i}`}));
const snapshots = Array.from({length:9},(_,i)=>({capturedAt:new Date(Date.UTC(2026,9,25+i,8)).toISOString(),metrics:metric([420,980,1680,2400,3860,6400,8900,11000,12480][i])}));
const account = {name:'内容研究室 · 演示数据',type:'订阅号',profile:'关注效率工具、内容创作与日常观察，把有价值的经验分享给每一位读者。',publisherReady:false};
const topicFixtures = [
 {id:'topic-a',title:'让 AI 接手重复工作，把时间留给判断',category:'效率工具',status:'AI推荐',score:92,summary:'从整理会议记录、收集资料到每周复盘，找到适合交给 AI 的任务，也明确需要人工判断的部分。',angle:'选择三个日常场景，用前后对比讲清楚节省时间的方法。',tags:['AI','工作方法'],sources:[{label:'AI 选题建议 · 待核实'}]},
 {id:'topic-b',title:'好文章的开头，为什么总能说到读者心里',category:'内容创作',status:'待评估',score:85,summary:'一个具体的问题，比一段宏大的开场白更容易吸引读者。',angle:'从常见的开头写法出发，给出可直接练习的改写示例。',tags:['写作','读者'],sources:[]},
 {id:'topic-c',title:'建立自己的每周复盘习惯',category:'效率工具',status:'已收藏',score:80,summary:'把零散经验变成下一周可执行的调整。',angle:'用一张清单梳理目标、行动和结果。',tags:['复盘'],sources:[]}
];
const generatorFixtures=[{enabled:true,manifest:{id:'topic-hot-reading',name:'热点＋阅读分析',version:'1.0.0',type:'topic-generator',description:'结合热点与阅读表现生成选题'}},{enabled:true,manifest:{id:'topic-reading',name:'阅读表现选题',version:'1.0.0',type:'topic-generator',description:'仅分析近期阅读表现'}}];
// ── 批量管理夹具控制：可重置状态；batchFailIds 让指定 id 稳定地走「部分失败」分支 ──
const initialTopicStatuses = topicFixtures.map(item => item.status);
const removedTopicIds = [];
const batchFailIds = [];
const batchRequests = [];
const batchGenerateRequests = [];
const resetTopicFixtures = () => {
  removedTopicIds.length = 0;
  batchFailIds.length = 0;
  batchRequests.length = 0;
  batchGenerateRequests.length = 0;
  topicFixtures.forEach((item, index) => { item.status = initialTopicStatuses[index]; delete item.statusBeforeIgnore; });
};
let submittedPlugin='';
let researchRequested=false;
const researchFixture={id:'research-demo',status:'succeeded',createdAt:'2026-11-02T08:00:00Z',range:{start:'2026-10-24',end:'2026-11-02'},profile:'关注效率工具与实用写作',steps:['获取今日热搜','分析近期阅读','AI 综合生成','引用校验与标题去重'].map(label=>({label,status:'succeeded',startedAt:'2026-11-02T08:00:00Z',finishedAt:'2026-11-02T08:00:02Z'})),
 // rank:null 同时覆盖 RSS 条目与热点结构变化：界面不得渲染成「#null」。
 hotspots:[{id:'hot-demo',title:'AI 工具如何进入日常工作（测试热点）',rank:1,heat:'100',url:'https://www.baidu.com/',fetchedAt:'2026-11-02T08:00:00Z'},{id:'hot-null',title:'没有排名的订阅条目（测试热点）',rank:null,heat:'',url:'https://www.baidu.com/',fetchedAt:'2026-11-02T08:00:00Z'}],
 articles:[{id:'a',title:'用 AI 整理会议记录（测试样本）',mode:'区间日数据合计',metric:'阅读次数',value:350,days:3}],articleCount:1,topicIds:['topic-a'],warnings:[],rejected:[],model:'演示模型'};
// 模型漂移失败记录：必须能直接看到模型原文，而不是只有一句结论。
// 用 topic-hot-reading 的形态（带热点来源），顺带覆盖热点排名缺失的渲染。
const failedResearchFixture={id:'research-failed',status:'failed',createdAt:'2026-11-01T08:00:00Z',range:{start:'2026-10-24',end:'2026-11-01'},profile:'关注效率工具与实用写作',steps:[{label:'聚合多平台热搜',status:'succeeded',startedAt:'2026-11-01T08:00:00Z',finishedAt:'2026-11-01T08:00:01Z'},{label:'分析近期阅读',status:'succeeded',startedAt:'2026-11-01T08:00:01Z',finishedAt:'2026-11-01T08:00:01Z'},{label:'AI 综合生成',status:'failed',startedAt:'2026-11-01T08:00:01Z',finishedAt:'2026-11-01T08:00:52Z'},{label:'引用校验与标题去重',status:'pending'}],
 // 微博广告位已过滤；这里保留 rank:null 的条目，验证界面不会渲染成「#null」。
 hotspots:[{id:'hot-ranked',title:'金鸡奖颁奖典礼（测试热点）',rank:1,heat:'1969693',url:'https://www.baidu.com/',platform:'微博热搜',fetchedAt:'2026-11-01T08:00:00Z'},{id:'hot-null',title:'没有排名的订阅条目（测试热点）',rank:null,heat:'',url:'https://www.baidu.com/',platform:'RSS',fetchedAt:'2026-11-01T08:00:00Z'}],
 articles:[{id:'a',title:'用 AI 整理会议记录（测试样本）',mode:'区间日数据合计',metric:'阅读次数',value:350,days:3}],articleCount:1,topicIds:[],warnings:[],rejected:[],model:'演示模型',error:'模型没有返回有效选题 JSON：没有找到完整的 JSON 对象。实际返回：1. 选题一 2. 选题二（已连续尝试 3 次）',modelAttempts:[{attempt:1,ok:false,durationMs:41000,error:'模型返回了非 JSON 文本',modelOutput:'1. 选题一'},{attempt:2,ok:false,durationMs:18000,error:'模型返回了非 JSON 文本',modelOutput:'2. 选题二'},{attempt:3,ok:false,durationMs:12000,error:'模型没有返回有效选题 JSON',modelOutput:'3. 选题三'}],modelOutput:'1. 选题一\n2. 选题二\n3. 选题三'};
const runningResearchFixture={id:'research-running',status:'running',createdAt:'2026-11-11T08:00:00Z',range:{start:'2026-11-02',end:'2026-11-11'},profile:'',prompt:'',plugin:{id:'topic-hot-reading',name:'热点＋阅读分析',version:'1.1.0'},steps:[{id:'hotspots',label:'聚合多平台热搜',status:'succeeded',startedAt:'2026-11-11T08:00:00Z',finishedAt:'2026-11-11T08:00:01Z'},{id:'reading',label:'分析近期阅读',status:'succeeded',startedAt:'2026-11-11T08:00:01Z',finishedAt:'2026-11-11T08:00:01Z'},{id:'generate',label:'AI 综合生成',status:'running',startedAt:'2026-11-11T08:00:01Z'},{id:'host-validate',label:'引用校验与标题去重',status:'pending'}],hotspots:[],articles:[],articleCount:0,topicIds:[],warnings:[],model:'演示模型',streamText:'{"topics":[{"title":"候选标题甲：用 OpenClaw 做热榜日报"},{"title":"候选标题乙：用 Python 做数据整理"}'};
let researchMode='done';
const logFixtures=[
 {id:'log-1',level:'info',source:'http',message:'GET /api/articles → 200',detail:'耗时 12ms',createdAt:'2026-11-11T12:00:00Z'},
 {id:'log-2',level:'error',source:'model',message:'模型调用失败：HTTP 500',detail:'模型服务返回 HTTP 500',createdAt:'2026-11-11T11:59:00Z'},
];

// ── 新增功能夹具（排期 / 恢复 / 封面 / 草稿 / 分页 / 导出 / RSS / 删除）──────
// 26 篇文章用于触发 20/页的分页；其中两篇带封面，便于校验封面区。
const articleFixtures = Array.from({length:26},(_,i)=>({
  id:`article-${i}`, title: i===0?'带封面与草稿的文章':`文章 ${i}`, author:'内容研究室',
  digest:`摘要 ${i}`, content:'## 正文\n\n段落。'.repeat(3), status: i%3===0?'待审核':i%3===1?'草稿':'已发布',
  cover: i===0?'cover-media-1':'', draftId: i===0?'draft-article-0':'',
  illustrationPlan: i===0?[{section:0,heading:'引言',kind:'screenshot',status:'used',origin:'source-page',reason:'热点开场需要真实界面'},{section:1,heading:'配置',kind:'diagram',status:'used',origin:'drawn',reason:'步骤适合流程图'}]:[],
  illustrationReport: i===0?[{section:0,heading:'引言',kind:'screenshot',query:'OpenClaw 群聊机器人',origin:'source-page',relevance:0.82,page:'https://example.com/openclaw',pageHost:'example.com',reason:'与文章主题一致'},{section:1,heading:'配置',kind:'diagram',query:'采购清单 群聊',origin:'drawn',relevance:0,page:'',pageHost:'',label:'OPENCLAW'}]:[],
  webPages: i===0?[{page:'https://example.com/openclaw',host:'example.com',title:'OpenClaw 群聊接入说明',status:'selected',reason:'采用'},{page:'https://b2b.baidu.com/weld',host:'b2b.baidu.com',title:'焊缝检测尺',status:'rejected',reason:'与文章无关'}]:[],
  searchPages: i===0?['https://www.bing.com/images/search?q=OpenClaw']:[],
  createdAt:`2026-10-${String(28-i%20).padStart(2,'0')}T02:00:00Z`, updatedAt:`2026-10-${String(28-i%20).padStart(2,'0')}T02:00:00Z`,
}));
const taskFixtures = [
  {id:'task-unknown',kind:'content_request',prompt:'发布结果未知的任务',status:'unknown',steps:[{id:'s1',name:'提交正式发布',status:'waiting',at:'2026-11-07T02:00:00Z',detail:'提交结果不确定'}],approvals:[],createdAt:'2026-11-07T02:00:00Z',updatedAt:'2026-11-07T02:00:00Z',result:{articleId:'article-0'},publication:{draftId:'draft-unknown',status:'unknown'},inputSnapshot:{},scheduledAt:null},
  {id:'task-scheduled',kind:'content_request',prompt:'已排期的任务',status:'scheduled',steps:[{id:'s2',name:'已排期',status:'waiting',at:'2026-11-07T02:00:00Z',detail:'已排期'}],approvals:[],createdAt:'2026-11-07T02:00:00Z',updatedAt:'2026-11-07T02:00:00Z',result:{articleId:'article-0'},publication:{draftId:'draft-scheduled',status:'scheduled',scheduledAt:'2099-01-01T02:30:00.000Z'},scheduledAt:'2099-01-01T02:30:00.000Z',inputSnapshot:{}},
  {id:'task-approval',kind:'content_request',prompt:'等待审批的任务',status:'awaiting_approval',steps:[{id:'s3',name:'创建公众号草稿',status:'completed',at:'2026-11-07T02:00:00Z',detail:'已创建'}],approvals:[],createdAt:'2026-11-07T02:00:00Z',updatedAt:'2026-11-07T02:00:00Z',result:{articleId:'article-0'},publication:{draftId:'draft-approval',status:'awaiting_approval'},inputSnapshot:{}},
  {id:'task-draft-only',kind:'content_request',prompt:'仅草稿模式的任务',status:'draft_ready',steps:[{id:'s4',name:'仅草稿模式',status:'completed',at:'2026-11-07T02:00:00Z',detail:'仅草稿模式'}],approvals:[],createdAt:'2026-11-07T02:00:00Z',updatedAt:'2026-11-07T02:00:00Z',result:{articleId:'article-0'},publication:{draftId:'draft-only',status:'draft_only'},inputSnapshot:{}},
];
const coverFixtures = [
  {mediaId:'cover-media-1',name:'封面一.png',url:'',createdAt:'2026-11-07T02:00:00Z'},
  {mediaId:'cover-media-2',name:'封面二.png',url:'',createdAt:'2026-11-07T02:00:00Z'},
];
// 列表接口只返回摘要（不含正文），详情接口返回完整记录。
const articleSummaries = () => articleFixtures.filter(a=>!deletedArticles.includes(a.id)).map(a=>({
  id:a.id,title:a.title,author:a.author,digest:a.digest,status:a.status,cover:a.cover,
  contentLength:(a.content??'').length,createdAt:a.createdAt,updatedAt:a.updatedAt,
}));
const taskSummaries = () => taskFixtures.map(t=>({
  id:t.id,kind:t.kind,prompt:t.prompt,status:t.status,stepCount:(t.steps??[]).length,
  articleId:t.result?.articleId??null,replayOf:t.replayOf??null,scheduledAt:t.scheduledAt??t.publication?.scheduledAt??null,
  publicationStatus:t.publication?.status??null,createdAt:t.createdAt,updatedAt:t.updatedAt,
}));
let rssFixture = ['https://example.com/feed.xml'];
let deletedArticles = [];
let schedulerFixture = {running:true,lastTickAt:'2026-11-07T02:00:00Z',nextDueAt:'2099-01-01T02:30:00.000Z'};

const server = http.createServer((req,res)=>{
 res.setHeader('Cache-Control','no-store'); const url = new URL(req.url,'http://localhost'); let data;
 const readBody = () => new Promise(done => { let body=''; req.on('data',chunk=>body+=chunk); req.on('end',()=>done(body)); });
 if(url.pathname.startsWith('/api/')) {
  // 新增：分页 / 导出 / 备份 / RSS / 调度器 / 封面 / 草稿 / 删除
  // 文章编辑器依赖的接口：样式/插件选项、预览渲染、素材库
  if(url.pathname==='/api/article-options') data={styles:[{id:'clean',name:'简洁排版'},{id:'magazine',name:'杂志图文'}],sample:'## 排版示例\n\n示例正文。',plugins:[{enabled:true,manifest:{id:'article-structured',name:'结构化图文生成',version:'1.0.0',type:'article-generator',description:'先规划再成文',permissions:[],actions:['generate']}},{enabled:true,manifest:{id:'article-imagegen',name:'AI 配图',version:'1.0.0',type:'article-enhancer',description:'生成概念插图',permissions:[],actions:['transform'],configured:true}}]};
  else if(url.pathname==='/api/article-preview'){data={html:'<h2>排版示例</h2><p>示例正文。</p>'};}
  else if(url.pathname==='/api/media') data=[];
  else if(url.pathname==='/api/export'){res.setHeader('Content-Type','application/json');res.setHeader('Content-Disposition','attachment; filename="gaoxu-export-2026-11-07.json"');res.end(JSON.stringify({version:'1',articles:[],topics:[]}));return;}
  else if(url.pathname==='/api/backup'){res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment; filename="gaoxu-backup-2026-11-07.sqlite"');res.end(Buffer.from('SQLite format 3\0'));return;}
  else if(url.pathname==='/api/articles/page'){const limit=Number(url.searchParams.get('limit')??20);const offset=Number(url.searchParams.get('offset')??0);const q=(url.searchParams.get('q')??'').toLowerCase();const status=url.searchParams.get('status')??'';let list=articleSummaries();if(status&&status!=='全部')list=list.filter(a=>a.status===status);if(q)list=list.filter(a=>`${a.title} ${a.author}`.toLowerCase().includes(q));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({items:list.slice(offset,offset+limit),total:list.length,limit,offset}));return;}
  else if(url.pathname==='/api/scheduler') data=schedulerFixture;
  else if(url.pathname==='/api/settings/rss' && req.method==='GET') data={feeds:rssFixture};
  else if(url.pathname==='/api/settings/rss' && req.method==='PUT'){readBody().then(body=>{rssFixture=(JSON.parse(body).feeds??[]).filter(Boolean);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({feeds:rssFixture}));});return;}
  else if(url.pathname==='/api/wechat/covers') data={items:coverFixtures};
  else if(url.pathname==='/api/wechat/drafts') data={items:[{mediaId:'draft-unknown',title:'草稿',articleId:'article-0',workflowId:'task-unknown',createdAt:'2026-11-07T02:00:00Z',status:'unknown'}],configured:false};
  else if(url.pathname.startsWith('/api/articles/') && req.method==='DELETE'){const id=url.pathname.split('/')[3];deletedArticles.push(id);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true}));return;}
  else if(url.pathname==='/api/tasks/summary') data={items:taskSummaries(),awaitingApproval:taskSummaries().filter(item=>item.status==='awaiting_approval').length};
  else if(url.pathname.startsWith('/api/tasks/') && (url.pathname.endsWith('/reconcile')||url.pathname.endsWith('/schedule/cancel'))){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({workflow:taskFixtures[0]}));return;}
  else if(url.pathname.startsWith('/api/tasks/')) data=taskFixtures.find(item=>item.id===url.pathname.split('/')[3])??taskFixtures[0];
  else if(url.pathname==='/api/tasks') data=taskFixtures;
  else if(url.pathname==='/api/articles') data=articleFixtures.filter(a=>!deletedArticles.includes(a.id));
  else if(url.pathname==='/api/articles/summary') data={items:articleSummaries(),statuses:articleSummaries().reduce((acc,item)=>{acc[item.status]=(acc[item.status]??0)+1;return acc;},{})};
  else if(url.pathname.startsWith('/api/articles/') && req.method==='GET') data=articleFixtures.find(item=>item.id===url.pathname.split('/')[3])??articleFixtures[0];
  else if(url.pathname==='/api/logs' && req.method==='GET'){const level=url.searchParams.get('level')??'';const q=(url.searchParams.get('q')??'').toLowerCase();data={items:logFixtures.filter(item=>(!level||level==='全部'||item.level===level)&&(!q||`${item.message} ${item.source} ${item.detail}`.toLowerCase().includes(q)))};}
  else if(url.pathname==='/api/logs' && req.method==='DELETE'){const removed=logFixtures.length;logFixtures.length=0;data={ok:true,removed};}
  else if(url.pathname==='/api/model/models') data={models:['demo-model-1','demo-model-2']};
  else if(url.pathname==='/api/overview') data={stats:{topics:0,articles:0,pendingApproval:0,published:0},topics:[],articles:articleSummaries().slice(0,5),workflows:taskSummaries().slice(0,6),model:{configured:false}};
  else if(url.pathname==='/api/settings/account') data=account;
  else if(url.pathname==='/api/topics') data=topicFixtures.filter(item=>!removedTopicIds.includes(item.id));
  else if(url.pathname==='/api/topics/generators') data=generatorFixtures;
  else if(url.pathname==='/api/topics/research') data=researchMode==='running'?[runningResearchFixture]:(researchRequested?[researchFixture,failedResearchFixture]:[]);
  else if(url.pathname==='/api/topics/discover') {readBody().then(body=>{submittedPlugin=JSON.parse(body).pluginId;researchFixture.plugin=generatorFixtures.find(item=>item.manifest.id===submittedPlugin).manifest;if(submittedPlugin==='topic-reading'){researchFixture.hotspots=[];researchFixture.steps=researchFixture.steps.filter(step=>step.label!=='获取今日热搜');}researchRequested=true;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({run:researchFixture}));});return;}
  // 批量管理：按契约返回 {action,updated,failed} / {created,failed}，并记录请求体供断言。
  else if(url.pathname==='/api/topics/batch/generate'){readBody().then(body=>{const payload=JSON.parse(body||'{}');batchGenerateRequests.push(payload);const created=(payload.ids||[]).map(id=>topicFixtures.find(item=>item.id===id)).filter(Boolean).map(topic=>({topicId:topic.id,workflowId:`batch-task-${topic.id}`,title:topic.title}));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({created,failed:[]}));});return;}
  else if(url.pathname==='/api/topics/batch'){readBody().then(body=>{const payload=JSON.parse(body||'{}');batchRequests.push(payload);const updated=[];const failed=[];for(const id of payload.ids||[]){const startIndex=topicFixtures.findIndex(item=>item.id===id);if(startIndex<0||batchFailIds.includes(id)){failed.push({id,reason:'选题不存在'});continue;}const topic=topicFixtures[startIndex];if(payload.action==='delete'){removedTopicIds.push(id);updated.push(id);continue;}if(payload.action==='ignore'){if(topic.status!=='忽略')topic.statusBeforeIgnore=topic.status||'待评估';topic.status='忽略';}else if(payload.action==='restore'){topic.status=topic.statusBeforeIgnore||'待评估';delete topic.statusBeforeIgnore;}else if(payload.action==='collect')topic.status='已收藏';updated.push(id);}res.setHeader('Content-Type','application/json');res.end(JSON.stringify({action:payload.action,updated,failed}));});return;}
  else if(url.pathname.startsWith('/api/topics/') && req.method==='POST') {
    const parts=url.pathname.split('/');const topic=topicFixtures.find(item=>item.id===parts[3]);
    topic.status=parts[4]==='collect'?'已收藏':'忽略';data=topic;
  }
  else if(url.pathname==='/api/plugins') data=generatorFixtures.map(item=>({...item,manifest:{...item.manifest,type:'topic-generator',permissions:[],actions:['generate']}}));
  else if(url.pathname==='/api/wechat/content') data={items:mode==='empty'?[]:items};
  else if(url.pathname==='/api/wechat/daily') {
    if(mode==='error'){res.writeHead(500);res.end('{}');return;}
    const list=mode==='empty'?[]:mode==='single'?snapshots.slice(-1):snapshots;
    data=list.map(item=>({day:item.capturedAt.slice(0,10),daily:{},cumulative:{readers:{value:item.metrics[0].value,coverage:15}}}));
  }
  else if(url.pathname.endsWith('/snapshots')) {if(mode==='error'){res.writeHead(500);res.end('{}');return;} data=mode==='single'?snapshots.slice(-1):snapshots;}
  else data=[];
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));return;
 }
 const file=path.join(root,'dist',url.pathname==='/'?'index.html':url.pathname);
 if(!fs.existsSync(file)){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(file));
});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 await app.whenReady();await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const win=new BrowserWindow({width:1440,height:1100,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false}});
 const errors=[];win.webContents.on('console-message',event=>{if(event.level==='error')errors.push(event.message)});
 const run=script=>win.webContents.executeJavaScript(script,true);
 const load=async()=>{await win.loadURL(`http://127.0.0.1:${server.address().port}/?scenario=${mode}#wechat`);await pause(500);};
 const shot=async name=>{await pause(180);fs.writeFileSync(path.join(out,name),(await win.webContents.capturePage()).toPNG());};
 try {
  // Exercise the real embedded extractor against nested WeChat-style cards.
  const ast=require('@babel/parser').parse(fs.readFileSync(path.join(root,'electron/main.mjs'),'utf8'),{sourceType:'module'});
  let extractor;
  const visit=node=>{if(!node||typeof node!=='object')return;if(node.type==='VariableDeclarator'&&node.id?.name==='extractorScript')extractor=node.init.quasis.map(part=>part.value.cooked).join('');for(const value of Object.values(node)){if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object')visit(value);}};
  visit(ast);assert.ok(extractor);
  await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(`<div>
    <nav><div id="menu-interaction">互动管理</div><a href="https://mp.weixin.qq.com/s/not-an-article">素材库</a></nav>
    <div id="collapse">收起</div><div id="deleted">已删除</div>
    <footer><div>Copyright © 2012-2026 Tencent. All Rights Reserved.</div></footer>
    <div data-id="first"><div><a href="https://mp.weixin.qq.com/s/first">「2026年04月25日 今日科技热点汇总」</a></div><div><span class="read-count">111</span><span class="like-count">0</span></div></div>
    <div data-id="second"><div><a href="https://mp.weixin.qq.com/s/second">另一篇文章</a></div><div><span class="read-count">9</span></div></div>
  </div>`));
  const extracted=await run(extractor);
  const rows=extracted.tables.flatMap(table=>table.rows);
  assert.ok(!rows.some(row=>['收起','已删除','互动管理','素材库'].includes(row.title)));
  assert.ok(!rows.some(row=>row.links.some(link=>link.href.includes('not-an-article'))));
  const first=rows.find(row=>row.title==='「2026年04月25日 今日科技热点汇总」'&&row.metricHints?.length);
  assert.ok(first,'nested title must not hide adjacent metrics');
  assert.equal(first.dateLabel,'','title date is not publication metadata');
  assert.deepEqual(first.metricHints,[{name:'阅读人数',value:111},{name:'点赞人数',value:0}]);
  const second=rows.find(row=>row.title==='另一篇文章'&&row.metricHints?.length);
  assert.deepEqual(second.metricHints,[{name:'阅读人数',value:9}]);
  await load();assert.equal(await run("document.querySelectorAll('.chart-point').length"),9);
  assert.ok(await run("document.querySelector('.stat-readers').textContent.includes('阅读人数')"));
  assert.ok(await run("!document.querySelector('.wechat-page').textContent.includes('NaN')"));
  assert.equal(await run("document.querySelector('.analytics-disclosure').open"),false);
  await shot('wechat-overview-desktop.png');
  await run("document.querySelector('.analytics-disclosure > summary').click()");
  assert.equal(await run("document.querySelector('.analytics-disclosure').open"),true);
  await run("[...document.querySelectorAll('[aria-label=\"趋势时间范围\"] button')].find(button=>button.textContent==='自定义').click()");
  const setRangeDate=async(label,value)=>{await run(`(()=>{const input=document.querySelector('[aria-label="${label}"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'${value}');input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()`);await pause(50);};
  await setRangeDate('阅读统计开始日期','2026-10-30');
  await setRangeDate('阅读统计结束日期','2026-11-01');
  assert.equal(await run("document.querySelectorAll('.chart-point').length"),3);
  assert.equal(await run("document.querySelectorAll('.daily-date-list button').length"),3);
  assert.ok(await run("document.querySelector('.reading-range-summary').textContent.includes('11,000')"));
  await setRangeDate('阅读统计开始日期','2026-11-02');
  assert.ok(await run("document.querySelector('[role=alert]').textContent.includes('开始日期不能晚于结束日期')"));
  await run("[...document.querySelectorAll('[aria-label=\"趋势时间范围\"] button')].find(button=>button.textContent==='全部历史').click()");
  assert.equal(await run("document.querySelectorAll('.chart-point').length"),9);
  await run("document.querySelector('.content-wrap').scrollTop=330");await shot('wechat-trend-desktop.png');
  await run("document.querySelector('.content-wrap').scrollTop=0");
  const y=await run("document.querySelector('.settings-anchor').getBoundingClientRect().top");
  await run("document.querySelector('.content-wrap').scrollTop=1200;document.querySelector('.sidebar-nav').scrollTop=1000;");
  assert.equal(await run("document.querySelector('.settings-anchor').getBoundingClientRect().top"),y);
  await shot('wechat-content-desktop.png');
  await run("document.querySelector('.content-pagination [aria-label=\"第 2 页\"]').click()");await pause(100);
  assert.equal(await run("document.querySelector('.content-pagination [aria-current=page]').textContent"),'2');
  await run("document.querySelector('.content-pagination [aria-label=\"第 1 页\"]').click()");await pause(100);
  assert.equal(await run("document.querySelector('.content-pagination [aria-current=page]').textContent"),'1');
  await run("[...document.querySelectorAll('.content-pagination button')].find(x=>x.textContent==='下一页').click()");await pause(100);
  assert.equal(await run("document.querySelectorAll('.wechat-content-row').length"),3);
  await run("const select=document.querySelector('[aria-label=\"公众号文章排序\"]');select.value='reads';select.dispatchEvent(new Event('change',{bubbles:true}))");await pause(150);
  assert.equal(await run("document.querySelectorAll('.wechat-content-row').length"),12);
  const readValues=()=>run("[...document.querySelectorAll('.wechat-content-row')].map(row=>Number(row.querySelector('.row-core-metrics strong').textContent.replaceAll(',','')))");
  const firstPage=await readValues();
  await run("document.querySelector('.content-sort-note').scrollIntoView({block:'start'})");await shot('wechat-sorting-fixed.png');
  await run("[...document.querySelectorAll('.content-pagination button')].find(x=>x.textContent==='下一页').click()");await pause(100);
  assert.deepEqual([...firstPage,...await readValues()],items.map(item=>item.metrics[0].value).sort((a,b)=>b-a));
  await run("document.querySelector('.content-wrap').scrollTop=0;[...document.querySelectorAll('.chart-metric-tabs button')].find(x=>x.textContent==='阅读次数').click()");await pause(100);
  assert.ok(await run("document.querySelector('.trend-panel').textContent.includes('还没有可绘制的累计阅读量数据')"));
  await run("[...document.querySelectorAll('.chart-metric-tabs button')].find(x=>x.textContent==='阅读人数').click()");await pause(100);
  await run("document.querySelector('.chart-access input').focus()");
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Home'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Home'});await pause(150);
  assert.ok(await run("document.querySelector('.chart-readout').textContent.includes('420')"));
  assert.ok(await run("document.querySelector('.daily-detail').textContent.includes('2026-10-25')"));
  assert.equal(await run("document.querySelector('[aria-label=\"趋势文章\"]')"),null);
  await run("document.querySelector('.daily-date-list button').click()");
  assert.ok(await run("document.querySelector('.chart-readout').textContent.includes('12,480')"));

  win.setContentSize(390,844);await pause(250);
  await run("document.querySelector('.collection-disclosure > summary').click()");
  assert.ok(await run("(()=>{const bounds=document.querySelector('.collection-options').getBoundingClientRect();return bounds.left>=0&&bounds.right<=innerWidth})()"));
  await run("document.querySelector('.collection-disclosure > summary').click()");
  assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"),true);
  await shot('wechat-overview-mobile.png');
  await run("document.querySelector('.trend-panel').scrollIntoView({block:'start'})");await shot('wechat-trend-mobile.png');
  await run("document.querySelector('.mobile-menu').click()");await pause(250);
  assert.ok(await run("const r=document.querySelector('.settings-anchor').getBoundingClientRect();r.top>=0&&r.bottom<=innerHeight"));
  await shot('wechat-navigation-mobile.png');
  win.setContentSize(1024,680);await load();
  assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"),true);
  await shot('wechat-overview-compact.png');
  mode='single';await load();assert.equal(await run("document.querySelectorAll('.chart-point').length"),1);assert.equal(await run("document.querySelectorAll('.chart-line').length"),0);
  mode='empty';await load();assert.equal(await run("document.querySelectorAll('.chart-point').length"),0);await shot('wechat-overview-empty.png');
  mode='error';await load();assert.ok(await run("document.querySelector('.trend-panel').textContent.includes('趋势数据加载失败')"));
  mode='filled';await run("document.querySelector('.trend-panel .secondary-button').click()");await pause(400);assert.equal(await run("document.querySelectorAll('.chart-point').length"),9);
  win.setContentSize(1440,1100);
  await win.loadURL(`http://127.0.0.1:${server.address().port}/#topics`);await pause(400);
  assert.equal(await run("document.querySelectorAll('.topic-card').length"),3);
  await run("const selector=document.querySelector('[aria-label=\"选题插件\"]');selector.value='topic-reading';selector.dispatchEvent(new Event('change',{bubbles:true}))");
  assert.ok(await run("document.querySelector('.research-heading p').textContent.includes('仅分析')"));
  await run("document.querySelector('.research-heading button').click()");await pause(2500);
  assert.equal(submittedPlugin,'topic-reading');
  assert.ok(await run("document.querySelector('.research-run-head').textContent.includes('阅读表现选题')"));
  assert.equal(researchRequested,true);
  assert.equal(await run("document.querySelectorAll('.research-steps li[data-status=succeeded]').length"),3);
  await run("document.querySelector('.research-run details summary').click()");
  assert.ok(await run("document.querySelector('.research-evidence').textContent.includes('350')"));
  await shot('topics-research-desktop.png');
  await run("document.querySelector('.research-run details summary').click()");
  // 生成失败的记录：除了结论，还能展开看到模型原文；热点排名缺失时不得渲染「#null」
  await run("(()=>{const records=document.querySelector('[aria-label=\"选题生成记录\"]');records.value='research-failed';records.dispatchEvent(new Event('change',{bubbles:true}))})()");await pause(300);
  assert.ok(await run("document.querySelector('.wechat-error').textContent.includes('没有返回有效选题 JSON')"),'失败记录需给出原因');
  assert.ok(await run("Boolean(document.querySelector('.model-output pre'))"),'失败记录需可查看模型原文');
  assert.ok(await run("document.querySelector('.model-output pre').textContent.includes('选题三')"),'模型原文应按原样展示');
  assert.equal(await run("document.querySelectorAll('.model-attempts p').length"),3,'失败记录需逐次列出模型调用');
  assert.ok(await run("document.querySelector('.model-attempts').textContent.includes('第 1 次 · 失败 · 41 秒')"),'每次调用需显示序号、结果与耗时');
  assert.ok(await run("document.querySelector('.model-output summary').textContent.includes('3 次')"),'折叠标题需显示调用次数');
  await run("[...document.querySelectorAll('.research-run details summary')].find(node=>node.textContent.includes('查看本次输入与筛选依据')).click()");await pause(150);
  assert.equal(await run("document.querySelector('.research-evidence').textContent.includes('#null')"),false,'热点排名缺失时不得显示 #null');
  assert.ok(await run("document.querySelector('.research-evidence').textContent.includes('#1')"),'有排名的热点仍要显示名次');
  assert.ok(await run("document.querySelector('.research-evidence').textContent.includes('RSS') && document.querySelector('.research-evidence').textContent.includes('没有排名的订阅条目')"),'无排名热点仍要显示平台与标题');
  await shot('topics-research-failed.png');
  assert.ok(await run("Boolean(document.querySelector('.model-raw summary'))"),'失败记录需提供原始返回折叠入口');
  await run("(()=>{const records=document.querySelector('[aria-label=\"选题生成记录\"]');records.value='research-demo';records.dispatchEvent(new Event('change',{bubbles:true}))})()");await pause(300);
  assert.equal(await run("document.querySelectorAll('.model-output').length"),0,'成功记录不显示模型原文区块');
  // 失败记录的原文只在「原始返回（仅调试用）」折叠区，不直接摊在主界面。
  // 运行中：实时展示当前步骤与逐条出现的候选标题，不展示原始 JSON。
  researchMode='running';
  await win.loadURL(`http://127.0.0.1:${server.address().port}/#topics`);await pause(2400);
  assert.ok(await run("Boolean(document.querySelector('.live-progress'))"),'运行中需显示实时进度面板');
  assert.equal(await run("document.querySelectorAll('.live-titles li').length"),2,'实时面板需显示已生成的两个候选标题');
  assert.ok(await run("document.querySelector('.live-titles').textContent.includes('候选标题乙')"),'候选标题应可读展示');
  assert.equal(await run("document.querySelector('.live-progress').textContent.includes('topics')"),false,'实时面板不得展示原始 JSON');
  await shot('topics-research-live.png');
  researchMode='done';
  await win.loadURL(`http://127.0.0.1:${server.address().port}/#topics`);await pause(500);
  await run("[...document.querySelectorAll('.topic-toolbar .segmented button')].find(button=>button.textContent.startsWith('全部')).click()");
  await shot('topics-desktop.png');
  await run("[...document.querySelectorAll('.topic-category-filters button')].find(button=>button.textContent==='内容创作').click()");
  assert.equal(await run("document.querySelectorAll('.topic-card').length"),1);
  await run("[...document.querySelectorAll('.topic-category-filters button')].find(button=>button.textContent==='全部分类').click()");
  await run("[...document.querySelectorAll('.topic-card-actions button')].find(button=>button.textContent==='收藏').click()");await pause(300);
  assert.equal(topicFixtures[0].status,'已收藏');
  await run("[...document.querySelectorAll('.topic-card-actions button')].find(button=>button.textContent==='忽略').click()");await pause(300);
  assert.equal(topicFixtures[0].status,'忽略');
  assert.equal(await run("document.querySelectorAll('.topic-card').length"),2);
  await run("(()=>{const field=document.querySelector('[aria-label=\"搜索选题\"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'不存在的选题');field.dispatchEvent(new Event('input',{bubbles:true}));})()");await pause(100);
  assert.equal(await run("document.querySelectorAll('.topic-card').length"),0);
  await run("document.querySelector('.topic-empty button').click()");
  assert.equal(await run("document.querySelectorAll('.topic-card').length"),2);
  win.setContentSize(390,844);await pause(200);
  assert.equal(await run("document.documentElement.scrollWidth<=innerWidth"),true);
  await shot('topics-mobile.png');

  // ── 选题中心批量管理：多选 / 浮动操作栏 / 全选 / 清除 / 批量生成 / 三档宽度 ──
  // 同一路径只改 hash 属于同文档导航，不会重新挂载 React；用变化的 query 强制真实加载。
  let topicsReloadCount = 0;
  const relaunchTopics = async (width = 1440, height = 1100, wait = 550) => {
    win.setContentSize(width, height); await pause(150);
    resetTopicFixtures();
    topicsReloadCount += 1;
    await win.loadURL(`http://127.0.0.1:${server.address().port}/?batch=${topicsReloadCount}#topics`);
    await pause(wait);
  };
  await relaunchTopics();
  assert.equal(await run("document.querySelectorAll('.topic-card-select input[type=checkbox]').length"),3,'每个选题卡片都要有多选复选框');
  assert.equal(await run("document.querySelectorAll('.topic-batch-bar').length"),0,'未选择时不应显示浮动操作栏');
  await run("document.querySelectorAll('.topic-card-select input[type=checkbox]')[0].click()");await pause(150);
  assert.equal(await run("document.querySelectorAll('.topic-card.is-selected').length"),1,'卡片选中后需高亮');
  assert.ok(await run("Boolean(document.querySelector('.topic-batch-bar[role=toolbar][aria-label=\"批量操作\"]'))"),'选中后需出现浮动操作栏');
  assert.equal(await run("document.querySelector('.topic-selection-count').textContent.trim()"),'已选 1 / 共 3');
  await run("document.querySelector('[aria-label=\"全选当前结果\"]').click()");await pause(150);
  assert.equal(await run("document.querySelectorAll('.topic-card.is-selected').length"),3,'全选当前结果应选中全部可见卡片');
  assert.equal(await run("document.querySelector('.topic-selection-count').textContent.trim()"),'已选 3 / 共 3');
  assert.ok(await run("document.querySelector('.topic-batch-bar').textContent.includes('已选 3 个')"),'操作栏需显示已选数量');
  await run("document.querySelector('[aria-label=\"清除选择\"]').click()");await pause(150);
  assert.equal(await run("document.querySelector('.topic-selection-count').textContent.trim()"),'已选 0 / 共 3');
  assert.equal(await run("document.querySelectorAll('.topic-batch-bar').length"),0,'清除选择后操作栏消失');
  assert.equal(await run("document.querySelectorAll('.topic-card.is-selected').length"),0);

  // 「全选当前结果」必须只作用于当前筛选结果：先选 1 个，再切到只剩 1 条的筛选，
  // 全选后总数应为 2 而不是 3（筛选外的 topic-c 不能被选中）。
  await relaunchTopics();
  await run("document.querySelectorAll('.topic-card-select input[type=checkbox]')[0].click()");await pause(150);
  await run("[...document.querySelectorAll('.topic-category-filters button')].find(button=>button.textContent==='内容创作').click()");await pause(200);
  assert.equal(await run("document.querySelectorAll('.topic-card').length"),1,'分类筛选后只应剩 1 张卡片');
  assert.equal(await run("document.querySelector('.topic-selection-count').textContent.trim()"),'已选 1 / 共 1','筛选外的已选项不计入「共」');
  await run("document.querySelector('[aria-label=\"全选当前结果\"]').click()");await pause(200);
  assert.equal(await run("document.querySelector('.topic-selection-count').textContent.trim()"),'已选 2 / 共 1','全选不得越过筛选边界选中第 3 个选题');
  await run("[...document.querySelectorAll('.topic-category-filters button')].find(button=>button.textContent==='全部分类').click()");await pause(200);
  assert.equal(await run("document.querySelector('.topic-selection-count').textContent.trim()"),'已选 2 / 共 3');
  await run("[...document.querySelectorAll('.topic-category-filters button')].find(button=>button.textContent==='内容创作').click()");await pause(200);
  assert.ok(await run("document.querySelector('.topic-batch-bar').textContent.includes('其中 1 个在当前筛选外')"),'操作栏需提示筛选外的已选项数量');
  await relaunchTopics();

  // 批量收藏：请求体 + 结果文案 + 操作完成后清空选择
  await run("[...document.querySelectorAll('.topic-card-select input')].slice(0,2).forEach(input=>input.click())");await pause(150);
  assert.equal(await run("document.querySelector('.topic-selection-count').textContent.trim()"),'已选 2 / 共 3');
  await run("document.querySelector('[aria-label=\"批量收藏选中的选题\"]').click()");await pause(550);
  assert.equal(batchRequests.at(-1)?.action,'collect');
  assert.equal(batchRequests.at(-1)?.ids.length,2);
  assert.equal(await run("document.querySelector('.topic-batch-result-summary').textContent.trim()"),'已收藏 2 个选题');
  assert.equal(await run("document.querySelectorAll('.topic-batch-bar').length"),0,'批量操作成功后清空选择');

  // 部分失败：注入一个必失败的 id，结果区与 toast 都要给出成功/失败数量与原因
  batchFailIds.push('topic-c');
  await run("document.querySelector('[aria-label=\"全选当前结果\"]').click()");await pause(150);
  await run("document.querySelector('[aria-label=\"批量忽略选中的选题\"]').click()");await pause(600);
  assert.equal(await run("document.querySelector('.topic-batch-result-summary').textContent.trim()"),'成功 2 个，失败 1 个','部分失败需在结果区说明');
  assert.ok(await run("document.querySelector('.topic-batch-failures').textContent.includes('topic-c')"),'失败明细需列出选题 id');
  assert.ok(await run("document.querySelector('.topic-batch-failures').textContent.includes('选题不存在')"),'失败明细需列出失败原因');
  assert.ok(await run("document.querySelector('.toast').textContent.includes('成功 2 个，失败 1 个')"),'toast 需同步部分失败结果');
  batchFailIds.length = 0;

  // 批量删除：二次确认 → 确认后列表移除
  await relaunchTopics();
  await run("[...document.querySelectorAll('.topic-card-select input')].slice(0,2).forEach(input=>input.click())");await pause(150);
  await run("document.querySelector('[aria-label=\"批量删除选中的选题\"]').click()");await pause(200);
  assert.ok(await run("Boolean(document.querySelector('.confirm-dialog'))"),'批量删除需二次确认');
  assert.ok(await run("document.querySelector('.confirm-dialog').textContent.includes('将删除 2 个选题，该操作不可撤销')"),'确认文案需说明不可撤销');
  await run("document.querySelector('.confirm-actions [aria-label=\"取消\"]').click()");await pause(150);
  assert.equal(await run("document.querySelectorAll('.confirm-dialog').length"),0,'取消后确认框应关闭');
  assert.equal(await run("document.querySelectorAll('.topic-card').length"),3,'取消删除不得移除选题');
  await run("document.querySelector('[aria-label=\"批量删除选中的选题\"]').click()");await pause(200);
  await run("document.querySelector('.confirm-actions [aria-label=\"删除选题\"]').click()");await pause(600);
  assert.equal(batchRequests.at(-1)?.action,'delete');
  assert.equal(await run("document.querySelector('.topic-batch-result-summary').textContent.trim()"),'已删除 2 个','删除结果需显示删除数量');
  assert.equal(await run("document.querySelectorAll('.topic-card').length"),1,'删除后只应剩下 1 个选题');

  // 批量生成：复用创作工作室，标题体现批量数量，提交 ids + articleOptions
  await relaunchTopics();
  await run("[...document.querySelectorAll('.topic-card-select input')].slice(0,2).forEach(input=>input.click())");await pause(150);
  await run("document.querySelector('[aria-label^=\"批量为选中的\"]').click()");await pause(600);
  assert.ok(await run("Boolean(document.querySelector('.studio-modal[aria-label=\"批量为 2 个选题生成文章\"]'))"),'批量生成需复用创作工作室并显示批量标题');
  assert.ok(await run("document.querySelector('.studio-modal').textContent.includes('批量为 2 个选题生成文章')"),'创作工作室头部需显示批量标题');
  assert.ok(await run("document.querySelector('.studio-illustration-head .is-ready')?.textContent.includes('默认开启')"),'配图步骤需标明默认开启');
  assert.equal(await run("document.querySelector('.studio-illustration-option input').checked"),true,'配图默认勾选');
  assert.equal(await run("document.querySelector('.studio-illustration-option input').disabled"),false,'配图默认可关闭');
  assert.equal(await run("document.querySelector('[aria-label=\"允许绘制示意图\"]').checked"),false,'默认只接受真实配图，找不到就留空');
  assert.ok(await run("document.querySelector('.studio-illustration').textContent.includes('真实照片')"),'需说明在线素材优先');
  await run("[...document.querySelectorAll('.studio-modal .editor-footer button')].find(button=>button.textContent.includes('开始生成文章')).click()");await pause(700);
  assert.equal(batchGenerateRequests.at(-1)?.ids?.length,2,'批量生成需提交所选 ids');
  assert.equal(batchGenerateRequests.at(-1)?.articleOptions?.styleId,'clean','批量生成需提交 articleOptions');
  assert.equal(await run("document.querySelector('.topic-batch-result-summary').textContent.trim()"),'已创建 2 个写作任务');
  assert.ok(await run("Boolean(document.querySelector('[aria-label=\"前往任务页查看写作任务\"]'))"),'批量生成成功后可跳转任务页');

  // 三档宽度：操作栏与卡片都必须落在视口内，且文档无横向溢出
  for (const [width,height] of [[390,844],[1024,680],[1440,1100]]) {
    await relaunchTopics(width, height);
    await run("document.querySelector('[aria-label=\"全选当前结果\"]').click()");await pause(220);
    const layout = await run(`(() => {
      const box = node => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, scrollWidth: node.scrollWidth }; };
      const bar = document.querySelector('.topic-batch-bar');
      return { inner: innerWidth, documentScrollWidth: document.documentElement.scrollWidth, bar: bar ? box(bar) : null, cards: [...document.querySelectorAll('.topic-card')].map(box) };
    })()`);
    assert.ok(layout.bar, `${width}: 全选后必须显示操作栏`);
    assert.ok(layout.documentScrollWidth <= layout.inner, `${width}: 文档横向溢出 ${layout.documentScrollWidth} > ${layout.inner}`);
    assert.ok(layout.bar.scrollWidth <= layout.inner && layout.bar.left >= -1 && layout.bar.right <= layout.inner + 1, `${width}: 操作栏越界 ${JSON.stringify(layout.bar)}`);
    assert.equal(layout.cards.length,3,`${width}: 三个选题都应渲染`);
    layout.cards.forEach((card, index) => {
      assert.ok(card.scrollWidth <= layout.inner && card.left >= -1 && card.right <= layout.inner + 1, `${width}: 第 ${index + 1} 张选题卡片越界 ${JSON.stringify(card)}`);
    });
    await shot(`topics-batch-${width}.png`);
  }
  win.setContentSize(1440,1100);

  // ── 新增界面：文章库分页 + 删除确认 + 封面/草稿 + Agent 恢复/排期 + 设置页新区块 ──
  win.setContentSize(1440,1100);
  const noOverflow = async label => {
    assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true,`${label} 出现横向溢出`);
  };
  const fullWidthInside = async (selector,label) => {
    assert.ok(await run(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node)return false;const box=node.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth+1})()`),`${label} 超出视口`);
  };

  // ① 文章库：分页条 + 20/页 + 每行删除入口
  await win.loadURL(`http://127.0.0.1:${server.address().port}/#articles`);await pause(600);
  assert.equal(await run("document.querySelectorAll('.article-table tbody tr').length"),20,'文章库第一页应为 20 行');
  assert.ok(await run("document.querySelector('[aria-label=\"文章分页\"]').textContent.includes('共 26 篇 · 第 1 / 2 页')"),'分页信息应显示 26 篇 / 2 页');
  assert.equal(await run("document.querySelectorAll('.article-row-actions [aria-label^=\"删除文章\"]').length"),20,'每行都要有删除入口');
  // 字数来自摘要里的 contentLength，不再依赖整段正文。
  assert.equal(await run("document.querySelector('.article-table tbody tr td:nth-child(3)').textContent.trim()"),'30 字','字数应来自摘要的 contentLength');
  await run("document.querySelector('.article-row-actions [aria-label^=\"删除文章\"]').click()");await pause(200);
  assert.ok(await run("Boolean(document.querySelector('.confirm-dialog[aria-label=\"删除这篇文章？\"]'))"),'删除需二次确认');
  await run("document.querySelector('.confirm-actions [aria-label=\"取消\"]').click()");await pause(150);
  assert.equal(await run("document.querySelectorAll('.confirm-dialog').length"),0,'取消后确认框应关闭');

  // ② 文章编辑器：封面区 + 公众号草稿区（正文按 ID 单独读取后才有内容）
  await run("document.querySelector('.article-cell').click()");await pause(400);
  assert.ok(await run("Boolean(document.querySelector('.editor-cover'))"),'文章编辑器需有封面区');
  assert.ok(await run("document.querySelector('.editor-cover').textContent.includes('上传新封面')"),'封面区应有上传入口');
  assert.equal(await run("document.querySelectorAll('.editor-cover-grid [aria-label^=\"选择封面\"]').length"),2,'已有封面列表应渲染 2 项');
  assert.ok(await run("Boolean(document.querySelector('.editor-draft [aria-label=\"删除公众号草稿\"]'))"),'草稿区需有删除草稿入口');
  assert.ok(await run("document.querySelector('.article-editor-text').value.includes('段落。')"),'编辑器正文应来自详情接口');
  assert.ok(await run("Boolean(document.querySelector('.illustration-sources'))"),'需展示配图来源面板');
  assert.ok(await run("document.querySelector('.illustration-sources').textContent.includes('配图来源与检索网页')"),'面板标题需说明用途');
  assert.ok(await run("document.querySelector('.illustration-sources').textContent.includes('example.com')"),'需列出采用的网页');
  assert.ok(await run("document.querySelector('.illustration-sources').textContent.includes('b2b.baidu.com')"),'需列出被拒绝的网页');
  assert.equal(await run("document.querySelectorAll('.illustration-sources li a').length"),3,'搜索页与候选网页需可点击');
  assert.ok(await run("document.querySelector('.illustration-sources').textContent.includes('界面截图')"),'需显示小节图片类型');
  assert.ok(await run("document.querySelector('.illustration-sources').textContent.includes('热点页图片')"),'需显示热点页图片来源');
  await run("document.querySelector('[aria-label=\"关闭\"]').click()");await pause(200);

  // ③ Agent 任务：unknown 恢复 + 排期横幅 + 审批排期控件
  await win.loadURL(`http://127.0.0.1:${server.address().port}/#tasks`);await pause(600);
  assert.ok(await run("Boolean(document.querySelector('.workflow-unknown-banner'))"),'unknown 任务需显示结果未知横幅');
  assert.ok(await run("Boolean(document.querySelector('.reconcile-actions [aria-label=\"重新查询发布状态\"]'))"),'unknown 任务需有重新查询按钮');
  assert.ok(await run("Boolean(document.querySelector('.publication-summary [aria-label^=\"删除公众号草稿\"]'))"),'任务详情需有删除草稿入口');
  await run("[...document.querySelectorAll('.task-inbox-item')].find(b=>b.textContent.includes('已排期')).click()");await pause(300);
  assert.ok(await run("Boolean(document.querySelector('.schedule-banner'))"),'scheduled 任务需显示排期横幅');
  assert.ok(await run("Boolean(document.querySelector('.schedule-banner [aria-label=\"取消排期\"]'))"),'排期横幅需有取消排期按钮');
  await run("[...document.querySelectorAll('.task-inbox-item')].find(b=>b.textContent.includes('等待审批')).click()");await pause(300);
  assert.ok(await run("Boolean(document.querySelector('input[type=datetime-local][aria-label=\"定时发布时间\"]'))"),'审批栏需有定时时间输入');
  assert.ok(await run("Boolean(document.querySelector('.approval-actions [aria-label=\"立即发布\"]'))"),'审批栏需有立即发布按钮');
  assert.equal(await run("document.querySelector('.approval-actions [aria-label=\"定时发布\"]').disabled"),true,'未选时间时定时发布应禁用');
  await run("[...document.querySelectorAll('.task-inbox-item')].find(b=>b.textContent.includes('仅草稿模式')).click()");await pause(300);
  assert.ok(await run("document.querySelector('.success-banner')?.textContent.includes('草稿箱手动发布')"),'仅草稿模式需提示到后台手动发布');
  assert.ok(await run("Boolean(document.querySelector('.scheduler-strip'))"),'任务页需显示调度器状态条');

  // ④ 设置页：数据 / RSS / 发布参数
  await win.loadURL(`http://127.0.0.1:${server.address().port}/#settings`);await pause(600);
  assert.ok(await run("Boolean(document.querySelector('a[aria-label=\"导出工作区 JSON\"][href=\"/api/export\"]'))"),'设置页需有导出入口');
  assert.ok(await run("Boolean(document.querySelector('a[aria-label=\"备份 SQLite 数据库\"][href=\"/api/backup\"]'))"),'设置页需有备份入口');
  assert.ok(await run("document.querySelector('[aria-label=\"RSS 订阅源地址\"]').value.includes('example.com/feed.xml')"),'RSS 输入框应回填已保存订阅源');
  assert.equal(await run("document.querySelectorAll('[role=\"switch\"], button[role=\"switch\"], .toggle').length>=2"),true,'发布参数需有 2 个开关');
  assert.ok(await run("Boolean(document.querySelector('select[aria-label=\"发布模式\"]'))"),'设置页需有发布模式选择');
  assert.equal(await run("document.querySelector('select[aria-label=\"发布模式\"]').value"),'draft_only','订阅号应固定为仅生成草稿');
  assert.equal(await run("document.querySelector('select[aria-label=\"发布模式\"]').disabled"),true,'订阅号时发布模式不可改');

  // ⑤ 三档宽度：新增区块都必须可见且不溢出
  for (const [width,height] of [[390,844],[1024,680],[1440,1100]]) {
    win.setContentSize(width,height);await pause(250);
    for (const route of ['articles','tasks','settings']) {
      await win.loadURL(`http://127.0.0.1:${server.address().port}/#${route}`);await pause(450);
      await noOverflow(`${route} @${width}`);
      if (route==='articles') await fullWidthInside('.content-pagination','文章分页条');
      if (route==='settings') await fullWidthInside('.settings-section','设置区块');
      await shot(`${route}-${width}.png`);
    }
  }
  win.setContentSize(1440,1100);

  // ⑥ 运行日志页：列表、级别筛选、详情展开、清空确认
  await win.loadURL(`http://127.0.0.1:${server.address().port}/#logs`);await pause(700);
  assert.equal(await run("document.querySelectorAll('.log-row').length"),2,'日志页应渲染 2 条日志');
  assert.ok(await run("document.querySelector('.log-row.log-error .log-level').textContent.includes('错误')"),'错误级别需有可读标签');
  await run("document.querySelector('.log-copy details summary').click()");await pause(150);
  assert.ok(await run("document.querySelector('.log-copy pre').textContent.includes('耗时')"),'日志详情可展开');
  await run("[...document.querySelectorAll('.log-toolbar .segmented button')].find(b=>b.textContent==='错误').click()");await pause(500);
  assert.equal(await run("document.querySelectorAll('.log-row').length"),1,'按错误级别筛选后只剩 1 条');
  await run("document.querySelector('.log-toolbar .danger-button').click()");await pause(200);
  assert.ok(await run("Boolean(document.querySelector('.confirm-dialog'))"),'清空日志需二次确认');
  await run("document.querySelector('.confirm-actions .secondary-button').click()");await pause(150);
  const logsWin = new BrowserWindow({width:1440,height:1100,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false}});
  try {
    await logsWin.loadURL(`http://127.0.0.1:${server.address().port}/#logs`);await pause(900);
    fs.writeFileSync(path.join(out,'logs-desktop.png'),(await logsWin.webContents.capturePage()).toPNG());
  } finally { logsWin.destroy(); }

  // ⑦ 设置页：获取可用模型（需要 preload 模拟桌面环境）
  const preloadPath = path.join(out,'logs-preload.cjs');
  fs.writeFileSync(preloadPath, `const {contextBridge}=require('electron');contextBridge.exposeInMainWorld('wechatDesktop',{getConfig:async()=>({modelBaseUrl:'http://127.0.0.1:9/v1',modelName:'old-model',modelApiKeyConfigured:true,encryptionAvailable:true}),saveConfig:async c=>c,importEnvConfig:async()=>({canceled:true}),setBounds(){},close:async()=>{},open:async()=>{},getStatus:async()=>({open:false,loggedIn:false}),onStatus:()=>()=>{},onSyncProgress:()=>()=>{},syncCurrentPage:async()=>({}),importCsv:async()=>({canceled:true}),signOut:async()=>{},openArticle:async()=>{}});`);
  const desktopWin = new BrowserWindow({width:1440,height:1100,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,preload:preloadPath}});
  const desktopErrors=[];desktopWin.webContents.on('console-message',event=>{if(event.level==='error')desktopErrors.push(event.message)});
  try {
    await desktopWin.loadURL(`http://127.0.0.1:${server.address().port}/#settings`);await pause(900);
    const desktopRun = script => desktopWin.webContents.executeJavaScript(script,true);
    assert.ok(await desktopRun("Boolean(document.querySelector('.model-fetch-button'))"),'设置页需有获取可用模型按钮');
    await desktopRun("document.querySelector('.model-fetch-button').click()");await pause(700);
    assert.equal(await desktopRun("document.querySelectorAll('.model-option').length"),2,'应列出 2 个可用模型');
    assert.ok(await desktopRun("document.querySelector('.model-option-list').textContent.includes('demo-model-2')"));
    await desktopRun("[...document.querySelectorAll('.model-option')].find(b=>b.textContent==='demo-model-2').click()");await pause(200);
    assert.equal(await desktopRun("document.querySelector('.model-picker-row input').value"),'demo-model-2','点击模型应回填到输入框');
    fs.writeFileSync(path.join(out,'settings-model-picker.png'),(await desktopWin.webContents.capturePage()).toPNG());
  } finally { desktopWin.destroy(); }

  assert.deepEqual(errors,[]);console.log(`Screenshots: ${out}`);console.log('UI PASS: chart 9/1/0 points, metric switching, reading sort across pages and page reset, pagination, fixed settings, 390/1024/1440 layouts, error retry, no console errors');
  console.log('新功能 UI PASS: 文章库分页(20/页, 共 26 篇 2 页) + 每行删除确认、编辑器封面区(2 项素材)与草稿删除、unknown 恢复横幅/按钮、排期横幅+取消排期、审批定时控件(未选时间禁用)、调度器状态条、设置页导出/备份/RSS 回填/2 个发布参数开关，均在 390/1024/1440 三档无溢出');
  console.log(`选题批量管理 UI PASS: 3 个 fixture 的复选框可点选 → 浮动操作栏(role=toolbar)、全选当前结果/清除选择与「已选 N / 共 M」计数、批量收藏请求体(ids=2)、部分失败结果区+toast(成功 2/失败 1 含 id 与原因)、批量删除二次确认(取消保留 3 个→确认剩 1 个)、批量生成创作工作室标题「批量为 2 个选题生成文章」与请求体(ids+articleOptions)、390/1024/1440 三档操作栏与卡片 scrollWidth<=innerWidth 且文档无横向溢出，全程无 console error`);
 } catch(error){console.error(error);process.exitCode=1;}finally{win.destroy();server.close();app.exit(process.exitCode||0);}
})();
