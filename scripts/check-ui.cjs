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
let submittedPlugin='';
let researchRequested=false;
const researchFixture={id:'research-demo',status:'succeeded',createdAt:'2026-11-02T08:00:00Z',range:{start:'2026-10-24',end:'2026-11-02'},profile:'关注效率工具与实用写作',steps:['获取今日热搜','分析近期阅读','AI 综合生成','引用校验与标题去重'].map(label=>({label,status:'succeeded',startedAt:'2026-11-02T08:00:00Z',finishedAt:'2026-11-02T08:00:02Z'})),hotspots:[{id:'hot-demo',title:'AI 工具如何进入日常工作（测试热点）',rank:1,heat:'100',url:'https://www.baidu.com/',fetchedAt:'2026-11-02T08:00:00Z'}],articles:[{id:'a',title:'用 AI 整理会议记录（测试样本）',mode:'区间日数据合计',metric:'阅读次数',value:350,days:3}],articleCount:1,topicIds:['topic-a'],warnings:[],rejected:[],model:'演示模型'};
const server = http.createServer((req,res)=>{
 res.setHeader('Cache-Control','no-store'); const url = new URL(req.url,'http://localhost'); let data;
 if(url.pathname.startsWith('/api/')) {
  if(url.pathname==='/api/overview') data={stats:{topics:0,articles:0,pendingApproval:0,published:0},model:{configured:false}};
  else if(url.pathname==='/api/settings/account') data=account;
  else if(url.pathname==='/api/topics') data=topicFixtures;
  else if(url.pathname==='/api/topics/generators') data=generatorFixtures;
  else if(url.pathname==='/api/topics/research') data=researchRequested?[researchFixture]:[];
  else if(url.pathname==='/api/topics/discover') {let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{submittedPlugin=JSON.parse(body).pluginId;researchFixture.plugin=generatorFixtures.find(item=>item.manifest.id===submittedPlugin).manifest;if(submittedPlugin==='topic-reading'){researchFixture.hotspots=[];researchFixture.steps=researchFixture.steps.filter(step=>step.label!=='获取今日热搜');}researchRequested=true;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({run:researchFixture}));});return;}
  else if(url.pathname.startsWith('/api/topics/') && req.method==='POST') {
    const parts=url.pathname.split('/');const topic=topicFixtures.find(item=>item.id===parts[3]);
    topic.status=parts[4]==='collect'?'已收藏':'忽略';data=topic;
  }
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
  assert.deepEqual(errors,[]);console.log(`Screenshots: ${out}`);console.log('UI PASS: chart 9/1/0 points, metric switching, reading sort across pages and page reset, pagination, fixed settings, 390/1024/1440 layouts, error retry, no console errors');
 } catch(error){console.error(error);process.exitCode=1;}finally{win.destroy();server.close();app.exit(process.exitCode||0);}
})();
