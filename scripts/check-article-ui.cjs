// 环境适配放在最前面：受限环境下 Chromium 会直接 FATAL 退出，本脚本随后
// 以 skip 语义退出 0（见 electron-check-runner.cjs）。父进程会在这里终止。
require('./electron-check-runner.cjs')(__filename);

const {app,BrowserWindow}=require('electron');
const {spawn}=require('node:child_process');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'gaoxu-article-ui-'));
app.setPath('userData',path.join(dir,'profile'));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const sample={title:'把复杂的工作，拆成可以完成的小事',digest:'用具体步骤整理工作，让方法回到日常。',content:'## 从手边的问题开始\n\n先记录正在重复处理的工作。保留 12 个具体案例，不急着给所有事情归类。\n\n> 方法需要结合自己的实际情况调整。\n\n## 实践步骤\n\n1. 明确问题。\n2. 整理资料。\n3. 回看结果。\n\n| 阶段 | 关注点 |\n| --- | --- |\n| 开始 | 目标 |\n| 结束 | 复盘 |'};
const mock=http.createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{const data=JSON.parse(body);const system=data.messages[0].content;let output=sample;if(system.includes('outline 字符串数组'))output={outline:['问题','方法'],imageBriefs:['桌面的概念插图'],reasoningSummary:'先交代场景，再说明步骤。'};else if(system.includes('润色已有中文')){const input=JSON.parse(data.messages.at(-1).content);output={...input,content:input.content+'\n\n从最熟悉的一件小事开始。',reasoningSummary:'减少模板化表达。'};}assert.equal(data.stream,true);res.setHeader('Content-Type','text/event-stream');const text=JSON.stringify(output);for(let i=0;i<text.length;i+=17)res.write('data: '+JSON.stringify({choices:[{index:0,delta:{content:text.slice(i,i+17)},finish_reason:null}]})+'\n\n');res.end('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');});});
(async()=>{
 await app.whenReady();await new Promise(r=>mock.listen(0,'127.0.0.1',r));
 const socket=http.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
 const child=spawn(process.execPath,['--input-type=module','-e',`import {store} from ${JSON.stringify(path.join(root,'server/store.js'))};store.saveTopic({id:'studio-topic',title:'把复杂工作拆成小事',category:'效率工具',summary:'用可执行的小步骤整理工作',angle:'日常实践',status:'待评估',sources:[],tags:[]});await import(${JSON.stringify(path.join(root,'server/index.js'))});`],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1',DATA_DIR:path.join(dir,'data'),PORT:String(port),HOST:'127.0.0.1',MODEL_BASE_URL:`http://127.0.0.1:${mock.address().port}`,MODEL_API_KEY:'test',MODEL_NAME:'fixture',WECHAT_APP_ID:'',WECHAT_APP_SECRET:'',IMAGE_BASE_URL:'',IMAGE_API_KEY:'',IMAGE_MODEL:'',ILLUSTRATION_SEARCH_DISABLED:'1',ILLUSTRATION_QUERY_MODEL_DISABLED:'1',ILLUSTRATION_ALLOW_DRAWN:'1',ILLUSTRATION_REAL_PHOTO_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);
 const win=new BrowserWindow({width:1440,height:1100,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false}});
 const errors=[];win.webContents.on('console-message',e=>{if(e.level==='error')errors.push(e.message)});
 const run=s=>win.webContents.executeJavaScript(s,true);
 const click=async(text,selector='button')=>{console.log('Click:',text);await run(`(()=>{const button=[...document.querySelectorAll(${JSON.stringify(selector)})].find(b=>b.textContent.includes(${JSON.stringify(text)}));if(!button)throw new Error('Missing button '+${JSON.stringify(text)});button.click();})()`);await pause(200);};
 const shot=async name=>{await pause(150);fs.writeFileSync(path.join(dir,name),(await win.webContents.capturePage()).toPNG());};
 try{
  for(let i=0;i<60;i++){try{if((await fetch(`http://127.0.0.1:${port}/api/health`)).ok)break;}catch{}await pause(100);}
  await win.loadURL(`http://127.0.0.1:${port}/#topics`);await pause(500);
  console.log('ARTICLE_OPTIONS', await run("fetch('/api/article-options').then(r=>r.json()).then(x=>({keys:Object.keys(x),features:x.features?.length,plugins:x.plugins?.length}))"));
  await click('生成文章','.topic-card-actions button');
  assert.equal(await run("document.querySelectorAll('.studio-styles>button').length"),6);
  assert.equal(await run("document.querySelectorAll('select[aria-label=\"文章生成器\"]').length"),0,'生成方式选择器已移除');
  assert.ok(await run("document.querySelector('.studio-auto-generator')?.textContent.includes('结构化图文生成')"),'自动选用结构化图文生成');
  assert.ok(await run("Boolean(document.querySelector('.studio-illustration'))"),'创作工作室需有可见的配图步骤');
  assert.ok(await run("document.querySelector('.studio-illustration-head').textContent.includes('默认开启')"),'配图默认开启需明确标注');
  assert.ok(await run("document.querySelector('.studio-illustration').textContent.includes('真实照片')"),'需说明优先在线找素材');
  assert.equal(await run("document.querySelector('.studio-illustration-option input').disabled"),false,'默认配图可手动关闭');
  assert.equal(await run("document.querySelector('[aria-label=\"允许绘制示意图\"]').checked"),false,'默认只接受真实配图，找不到就留空');
  await run("document.querySelector('.studio-illustration').scrollIntoView({block:'center'})");await pause(200);await shot('article-studio-illustration.png');
  assert.equal(await run("document.querySelectorAll('.style-preview').length"),6,'每个样式都要有独立缩略稿');
  assert.equal(await run("new Set([...document.querySelectorAll('.style-preview')].map(node=>node.className)).size"),6,'6 个缩略稿结构应各不相同');
  for(const label of ['杂志式标题','实操教程 · 目标','深度分析','事件关键变化','故事随笔','简洁阅读']){
   assert.ok(await run(`document.querySelector('.studio-styles').textContent.includes(${JSON.stringify(label)})`),`缩略稿需可辨识：${label}`);
  }
  await click('杂志图文','.studio-styles button');
  assert.ok(await run("document.querySelector('.studio-preview').textContent.includes('排版示例')"));
  await pause(400);
  assert.equal(await run("document.querySelector('.studio-render [data-style]')?.dataset.style"),'magazine','右侧示例需切换到杂志图文版头');
  assert.ok(await run("document.querySelector('.studio-render').textContent.includes('杂志图文 · 排版示例')"),'右侧示例正文应随样式变化');
  await click('实操教程','.studio-styles button');await pause(400);
  assert.equal(await run("document.querySelector('.studio-render [data-style]')?.dataset.style"),'tutorial','切换样式后右侧版头应同步');
  assert.ok(await run("document.querySelector('.studio-render').textContent.includes('实操教程：三步跑通示例')"),'右侧示例应展示该样式的示例稿');
  await click('杂志图文','.studio-styles button');await pause(300);
  await shot('article-studio-desktop.png');
  win.setContentSize(390,844);await pause(200);assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true);await shot('article-studio-mobile.png');win.setContentSize(1440,1100);
  const image=await run(`(async()=>{const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAUAAAACgCAIAAADywSLLAAACdklEQVR4nO3OQQkAMQADsAqciAk58eehnzIIREByvgs8KvMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1zAdALfMBUMt8ANQyHwC1H9NETYrD3OdOAAAAAElFTkSuQmCC'),c=>c.charCodeAt(0));return await (await fetch('/api/media?name=测试图片&caption=概念图&source=测试素材',{method:'POST',headers:{'Content-Type':'image/png'},body:bytes})).json();})()`);
  assert.ok(image.id);
  // Close/reopen to load persisted material library.
  await run("document.querySelector('[aria-label=\"关闭创作工作室\"]').click()");await pause(100);await click('生成文章','.topic-card-actions button');await click('杂志图文','.studio-styles button');
  await run("document.querySelector('.studio-media summary').click()");await pause(100);
  assert.ok(await run("Boolean(document.querySelector('[aria-label=\"外部图片链接\"]'))"),'素材库需提供从链接导入入口');
  assert.ok(await run("document.querySelector('.studio-media').textContent.includes('公众号正文只显示微信素材图片')"),'需说明公众号图片规则');
  await run("document.querySelector('.studio-media-grid button').click()");
  await click('开始生成文章');await pause(1500);
  const workflows=await run("fetch('/api/tasks').then(r=>r.json())");assert.equal(workflows[0].status,'draft_ready');assert.equal(workflows[0].inputSnapshot.articleOptions.styleId,'magazine');assert.ok(workflows[0].steps.some(s=>s.name==='规划大纲与配图'));
  const articles=await run("fetch('/api/articles').then(r=>r.json())");assert.match(articles[0].content,/\/api\/media/);assert.equal(articles[0].generator.id,'article-structured');
  await win.reload();await pause(600);await click('查看文章');
  await click('中文润色','.studio-tool-row button');await pause(500);assert.ok(await run("document.querySelector('.studio-comparison').textContent.includes('从最熟悉')"));
  await shot('article-revision-desktop.png');
  await click('恢复这次修改前的内容');assert.equal(await run("document.querySelector('.article-editor-text').value.includes('从最熟悉')"),false);
  // 三档宽度：编辑器新增区块（封面区、草稿区）都必须可见且不横向溢出。
  for(const [width,height] of [[390,844],[1024,680],[1440,1100]]){
   win.setContentSize(width,height);await pause(220);
   assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true,`文章编辑器 @${width} 出现横向溢出`);
   assert.ok(await run("Boolean(document.querySelector('.editor-cover'))"),`文章编辑器 @${width} 缺封面区`);
   assert.ok(await run("Boolean(document.querySelector('.editor-cover-actions [aria-label=\"刷新已有封面列表\"]'))"),`文章编辑器 @${width} 缺封面列表入口`);
   assert.ok(await run(`(()=>{const box=document.querySelector('.editor-cover').getBoundingClientRect();return box.left>=-1&&box.right<=innerWidth+1})()`),`封面区 @${width} 超出视口`);
   await shot(`article-editor-${width}.png`);
  }
  win.setContentSize(1440,1100);
  // ── 1.2.0 新增：AI 痕迹检测面板 ─────────────────────────────────────────
  await click('AI 痕迹','.editor-top-actions button');await pause(700);
  assert.ok(await run("Boolean(document.querySelector('.ai-trace-modal'))"),'需打开 AI 痕迹面板');
  assert.ok(await run("Boolean(document.querySelector('.ai-trace-score'))"),'面板打开后应自动检测出评分');
  assert.ok(await run("document.querySelector('.ai-trace-body').textContent.includes('不代表朱雀等第三方检测器')"),'需声明检测边界');
  assert.ok(await run("document.querySelectorAll('.ai-trace-stats span').length>=2"),'需展示字数/句数等统计');
  await shot('article-ai-trace.png');
  await run("document.querySelector('[aria-label=\"关闭 AI 痕迹检测\"]').click()");await pause(200);
  assert.equal(await run("document.querySelectorAll('.ai-trace-modal').length"),0,'关闭后不留浮层');

  // ── 1.2.0 新增：导出面板三个标签 ────────────────────────────────────────
  await click('导出','.editor-top-actions button');await pause(800);
  assert.ok(await run("Boolean(document.querySelector('.export-modal'))"),'需打开导出面板');
  assert.equal(await run("document.querySelectorAll('.export-tab').length"),3,'导出需三个标签');
  assert.ok(await run("document.querySelector('.export-body').textContent.includes('微信只显示微信图床')"),'需说明公众号图片规则');
  assert.ok(await run("Boolean(document.querySelector('.export-code'))"),'粘贴公众号标签应展示 HTML');
  assert.ok(await run("document.querySelector('.export-code').textContent.includes('<section')"),'HTML 需为内联样式片段');
  await shot('article-export-wechat.png');
  await run("[...document.querySelectorAll('.export-tab')].find(b=>b.textContent.includes('Markdown')).click()");await pause(400);
  assert.ok(await run("Boolean(document.querySelector('a[href*=\"export/markdown\"]'))"),'Markdown 标签需提供下载入口');
  await run("[...document.querySelectorAll('.export-tab')].find(b=>b.textContent.includes('多平台')).click()");await pause(900);
  assert.equal(await run("document.querySelectorAll('.export-platform').length"),3,'多平台需三个平台按钮');
  assert.ok(await run("document.querySelector('.export-adapted-body').value.length>0"),'需生成平台文案');
  assert.ok(await run("document.querySelector('.export-note').textContent.includes('小红书')"),'需说明平台规则');
  await shot('article-export-platform.png');
  await run("document.querySelector('[aria-label=\"关闭导出面板\"]').click()");await pause(200);
  assert.equal(await run("document.querySelectorAll('.export-modal').length"),0,'关闭后不留浮层');

  await click('预览','.editor-top-actions button');await pause(350);
  assert.equal(await run("document.querySelectorAll('.studio-render img').length"),1);
  assert.equal(await run("document.querySelector('.phone-time').textContent"),'9:41','需有手机状态栏');
  assert.ok(await run("Boolean(document.querySelector('.phone-nav .phone-back'))"),'需有返回箭头');
  assert.ok(await run("document.querySelector('.phone-toolbar').textContent.includes('在看')"),'需有底部操作栏');
  assert.equal(await run("document.querySelectorAll('.preview-digest').length"),0,'手机预览不显示摘要卡片');
  assert.equal(await run("document.querySelectorAll('.studio-render [data-style]').length"),0,'手机预览不显示样式示例版头');
  assert.ok(await run("document.querySelector('.preview-byline .preview-author').textContent.trim().length>0"),'作者行需显示');
  await shot('article-preview-desktop.png');
  const tallHeight=await run("document.querySelector('.phone-frame').getBoundingClientRect().height");
  win.setContentSize(1440,700);await pause(300);
  const shortHeight=await run("document.querySelector('.phone-frame').getBoundingClientRect().height");
  assert.ok(tallHeight-shortHeight>80,`预览高度应随窗口自适应：${tallHeight} → ${shortHeight}`);
  assert.ok(shortHeight>=330,'较矮窗口下手机预览仍需可阅读');
  await shot('article-preview-short.png');
  win.setContentSize(1440,1100);await pause(250);
  win.setContentSize(390,844);await pause(250);
  assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true,'手机预览在 390 宽度下不应横向溢出');
  await shot('article-preview-mobile.png');win.setContentSize(1440,1100);
  // ── 1.2.0 新增：字幕/讲稿导入（文章库入口）────────────────────────────
  win.setContentSize(1440,1100);await pause(200);
  await run("window.location.hash='articles'");await pause(700);
  await click('导入字幕/讲稿','.article-library-actions button');await pause(400);
  assert.ok(await run("Boolean(document.querySelector('.transcript-modal'))"),'需打开字幕导入面板');
  assert.ok(await run("document.querySelector('.transcript-body').textContent.includes('不做音视频转写')"),'需说明不做转写');
  await click('填入示例','.transcript-actions button');await pause(300);
  assert.ok(await run("document.querySelector('.transcript-input').value.includes('-->')"),'示例需含字幕时间轴');
  await click('导入为文章草稿','.editor-footer button');await pause(1200);
  assert.equal(await run("document.querySelectorAll('.transcript-modal').length"),0,'导入成功后关闭面板');
  const imported=await run("fetch('/api/articles/page?limit=5').then(r=>r.json())");
  assert.ok(imported.items.some(a=>a.title.includes('口述整理')),'导入的文章需进入文章库');
  await shot('article-transcript-import.png');

  // ── 1.2.0 新增：选题中心热点趋势面板 ──────────────────────────────────
  await run("window.location.hash='topics'");await pause(700);
  assert.ok(await run("Boolean(document.querySelector('.hot-trends'))"),'选题中心需有热点趋势面板');
  await run("document.querySelector('.hot-trends-head').click()");await pause(600);
  assert.ok(await run("Boolean(document.querySelector('.hot-trends-body'))"),'展开后显示趋势主体');
  // 有可对比快照时才渲染四组与口径说明；没有快照时给出「再抓取一次」的说明。
  const trendsText = await run("document.querySelector('.hot-trends-body').textContent");
  assert.ok(
    trendsText.includes('名次只在同一平台内比较') || trendsText.includes('再生成一次') || trendsText.includes('还没有热点快照'),
    `趋势面板需给出可执行说明，实际：${trendsText.slice(0, 120)}`,
  );
  await shot('topics-hot-trends.png');

  assert.deepEqual(errors,[]);
  console.log('ARTICLE UI PASS: six styles, mobile layout, upload, selected plugin generation, persisted draft, image preview, polish comparison and restore. Screenshots: '+dir);
 }catch(e){console.error(e);console.error(errors);console.error(await run('document.body.innerText'));console.error(output);process.exitCode=1;}finally{win.destroy();child.kill();mock.close();app.exit(process.exitCode||0);}
})();
