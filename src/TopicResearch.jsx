import React, {useEffect,useState} from 'react';
import {ChevronDown, LoaderCircle, Sparkles} from 'lucide-react';
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
// rank 可能是 null（RSS 条目、结构变化的热榜），直接插值会渲染成「#null」。
const hotspotRank=item=>{
 const rank=Number(item?.rank);
 if(item?.rank===null||item?.rank===undefined||item?.rank===''||!Number.isFinite(rank))return '';
 return rank===0?'置顶':`#${rank}`;
};
// 从尚未结束的 JSON 流里取出已写完的候选标题，供实时展示；不展示原始 JSON。
const streamTitles=text=>{
 const titles=[];
 for(const match of String(text??'').matchAll(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/g)){
  try{
   const title=JSON.parse(`"${match[1]}"`).trim();
   if(title&&title.length<=100&&!titles.includes(title))titles.push(title);
  }catch{}
 }
 return titles;
};
function LiveProgress({run}) {
 const [now,setNow]=useState(Date.now());
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
 const current=run.steps.find(step=>step.status==='running');
 const elapsed=Math.max(0,Math.round((now-Date.parse(run.createdAt))/1000));
 const titles=streamTitles(run.streamText);
 return <div className="live-progress" role="status" aria-label="选题生成实时进度">
  <div className="live-progress-head"><span className="live-pulse"/><strong>{current?current.label:'准备中'}</strong><small>已进行 {elapsed} 秒 · 模型输出 {String(run.streamText??'').length} 字</small></div>
  {titles.length>0&&<ol className="live-titles">{titles.map((title,index)=><li key={title}><span>{String(index+1).padStart(2,'0')}</span>{title}</li>)}</ol>}
  {!titles.length&&<p className="live-progress-hint">模型正在组织候选选题，标题会逐条显示在这里。</p>}
 </div>;
}
export default function TopicResearch({onDiscover,onComplete,busy,onManagePlugins}) {
 const [generators,setGenerators]=useState([]),[pluginId,setPluginId]=useState('');
 const initialized=React.useRef(false);
 const [runs,setRuns]=useState([]),[selected,setSelected]=useState(''),[error,setError]=useState('');
 const [end,setEnd]=useState(today),[start,setStart]=useState(()=>new Date(Date.parse(today())-9*86400000).toISOString().slice(0,10)),[prompt,setPrompt]=useState('');
 const completed=React.useRef(new Set());
 const refreshRef=React.useRef(onComplete);refreshRef.current=onComplete;
 useEffect(()=>{
  let stopped=false,timer,controller;
  async function poll(){controller=new AbortController();try{
   const [response,pluginsResponse]=await Promise.all([fetch('/api/topics/research',{signal:controller.signal}),fetch('/api/topics/generators',{signal:controller.signal})]);
   if(!response.ok||!pluginsResponse.ok)throw new Error('选题插件或生成记录加载失败');const [data,plugins]=await Promise.all([response.json(),pluginsResponse.json()]);
   if(stopped)return;setGenerators(plugins);if(!initialized.current){setPluginId(plugins.find(item=>item.enabled)?.manifest.id||'');initialized.current=true;}
   if(stopped)return;setRuns(data);setError('');
   let changed=false;for(const run of data){if(run.status==='succeeded'&&!completed.current.has(run.id)){completed.current.add(run.id);changed=true;}}if(changed)await refreshRef.current();
  }catch(error){if(!stopped)setError(error.message);}finally{if(!stopped)timer=setTimeout(poll,2000);}}
  poll();return()=>{stopped=true;clearTimeout(timer);controller?.abort();};
 },[]);
 const run=runs.find(item=>item.id===selected)||runs[0];const running=runs.some(item=>item.status==='running');
 const generator=generators.find(item=>item.manifest.id===pluginId);
 const valid=start&&end&&start<=end;
 const ready=Boolean(generator?.enabled);
 return <section className="topic-research">
  <div className="research-heading"><div><h2><Sparkles size={18}/>选题工作流</h2><p>{generator?.manifest.description || '选择选题插件，用适合你的方式寻找创作方向。'}</p></div><button className="button primary-button" disabled={busy||running||!valid||!ready} onClick={()=>{setSelected('');onDiscover(prompt,{start,end,pluginId});}}>{busy||running?<LoaderCircle size={15} className="spin"/>:<Sparkles size={15}/>}生成选题</button></div>
  <div className="research-plugin-picker"><label>选题插件<select aria-label="选题插件" value={pluginId} disabled={busy||running} onChange={event=>setPluginId(event.target.value)}><option value="" disabled>请选择插件</option>{generators.map(item=><option key={item.manifest.id} value={item.manifest.id} disabled={!item.enabled}>{item.manifest.name}{item.enabled?'':' · 已停用'}</option>)}</select></label><button className="text-action" onClick={onManagePlugins}>管理选题插件</button></div>
  {!ready && <p className="research-warning">当前没有选中已启用的选题插件，请选择其他插件或前往插件中心启用。</p>}
  <div className="research-inputs"><label>分析开始日期<input type="date" aria-label="选题分析开始日期" value={start} max={end} onChange={e=>setStart(e.target.value)} /></label><label>分析结束日期<input type="date" aria-label="选题分析结束日期" value={end} min={start} onChange={e=>setEnd(e.target.value)} /></label><label className="research-preference">补充方向（可选）<input value={prompt} maxLength={500} onChange={e=>setPrompt(e.target.value)} placeholder="例如：适合普通读者的 AI 实操，避开重复教程" /></label></div>
  {!valid&&<p role="alert">请选择有效的起止日期。</p>}
  <small>开始生成后，所选文章标题与汇总读数会发送至你配置的模型服务。默认分析最近 10 天。</small>
  {error&&<p role="alert">{error}</p>}
  {run&&<div className="research-run"><div className="research-run-head"><strong>{run.plugin?.name || '热点＋阅读分析（旧记录）'}{run.plugin?.version ? ` v${run.plugin.version}` : ''} · {run.status==='running'?'正在生成':run.status==='succeeded'?'生成完成':'生成未完成'}</strong><select aria-label="选题生成记录" value={run.id} onChange={e=>setSelected(e.target.value)}>{runs.map(item=><option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString('zh-CN')} · {item.plugin?.name || '旧版选题'} · {item.status==='succeeded'?'完成':item.status==='running'?'进行中':'失败'}</option>)}</select></div>
   <ol className="research-steps">{run.steps.map(step=><li key={step.label} data-status={step.status}><span>{step.status==='running'?<LoaderCircle size={13} className="spin"/>:step.status==='succeeded'?'✓':step.status==='failed'?'!':'○'}</span><strong>{step.label}</strong><small>{step.finishedAt?`${Math.max(0,Math.round((Date.parse(step.finishedAt)-Date.parse(step.startedAt))/1000))} 秒`:step.status==='running'?'进行中':'等待'}</small></li>)}</ol>
   {run.status==='running'&&<LiveProgress run={run}/>}
   {run.error&&<p className="wechat-error" role="alert">{run.error}</p>}
   {run.status==='failed'&&(run.modelOutput||run.modelAttempts?.length>0)&&<details className="model-output"><summary>查看本次模型调用与原始返回{run.modelAttempts?.length?`（${run.modelAttempts.length} 次）`:''}<ChevronDown size={13}/></summary>{run.modelAttempts?.length>0&&<div className="model-attempts">{run.modelAttempts.map(item=><p key={item.attempt}><strong>第 {item.attempt} 次 · {item.ok?'已返回':'失败'} · {Math.max(0,Math.round((item.durationMs||0)/1000))} 秒</strong>{item.error&&<small>{item.error}</small>}</p>)}</div>}{run.modelOutput&&<details className="model-raw"><summary>原始返回（仅调试用）</summary><pre>{run.modelOutput}</pre></details>}</details>}
   <p className="research-summary">分析范围 {run.range.start} — {run.range.end} · 热点 {run.hotspots.length} 条 · 阅读样本 {run.articles.length} / {run.articleCount || 0} 篇 · 入库 {run.topicIds.length} 个选题{run.model?` · 模型 ${run.model}`:''}</p>
   {(run.warnings||[]).map(text=><p className="research-warning" key={text}>{text}</p>)}
   <details><summary>查看本次输入与筛选依据<ChevronDown size={13}/></summary><div className="research-evidence"><section><h3>插件引用的热点来源</h3>{!run.hotspots.length && <p>本次没有引用外部热点。</p>}{run.hotspots.map(item=><p key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.platform || '热点'}{hotspotRank(item)&&` · ${hotspotRank(item)}`} {item.title}</a><small>热搜指数 {item.heat || '未提供'} · 抓取于 {new Date(item.fetchedAt).toLocaleString('zh-CN')}</small></p>)}</section><section><h3>阅读样本</h3><p>优先展示日数据；同口径内按读数排序，最多提供 40 篇。累计值不用于判断近期新增。</p>{run.articles.map(item=><p key={item.id}>{item.title}<small>{item.mode} · {item.metric} {item.value} · {item.days} 天数据</small></p>)}<h3>账号定位</h3><p>{run.profile||'尚未填写账号定位'}</p><h3>补充方向</h3><p>{run.prompt || '未指定'}</p><h3>本次生成</h3>{(run.results || []).map(item=><p key={item.id}>{item.title}<small>{item.reasoningSummary}</small></p>)}<h3>筛除候选</h3>{(run.rejected||[]).map((item,index)=><p key={index}>{item.title}<small>{item.reason}</small></p>)}</section></div></details>
  </div>}
 </section>;
}
