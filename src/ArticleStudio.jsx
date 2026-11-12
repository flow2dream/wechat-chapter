import React,{useEffect,useState,useRef} from 'react';
async function request(path,body){const response=await fetch('/api'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw new Error(data.error||'请求失败');return data;}
export function ArticlePreview({article}){
 const [html,setHtml]=useState(''),[error,setError]=useState('');
 useEffect(()=>{let active=true;setError('');request('/article-preview',article).then(data=>{if(active)setHtml(data.html);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[article.content,article.title,article.styleId,article.previewMode]);
 return error?<p role="alert">{error}</p>:<div className="studio-render" dangerouslySetInnerHTML={{__html:html}}/>;
}
// 样式卡片缩略稿：用每种排版自己的结构元素画小稿，替代早期统一的色条占位。
function StylePreview({ id }) {
  const line = (width = '') => <span className={`sp-line ${width}`} />;
  if (id === 'magazine') return <div className="style-preview sp-magazine" aria-hidden="true">
    <div className="sp-hero"><i /><i /><i /><span>封面 / 章节大图</span></div>
    <strong className="sp-heading">杂志式标题</strong>
    <div className="sp-pullquote">引言留白，图文章节推进</div>
    <div className="sp-columns">{line()}{line('short')}{line()}{line('short')}</div>
  </div>;
  if (id === 'tutorial') return <div className="style-preview sp-tutorial" aria-hidden="true">
    <strong className="sp-heading">实操教程 · 目标</strong>
    <div className="sp-steps"><span><b>01</b>{line('short')}</span><span><b>02</b>{line('short')}</span><span><b>03</b>{line('short')}</span></div>
    <div className="sp-code"><i /><i /></div>
    <div className="sp-tip">提示框 · 常见问题</div>
  </div>;
  if (id === 'analysis') return <div className="style-preview sp-analysis" aria-hidden="true">
    <strong className="sp-heading">深度分析</strong>
    <span className="sp-badge">结论摘要</span>
    <div className="sp-table"><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
    <div className="sp-quote-line">证据引用与对比表格</div>
    {line()}{line('short')}
  </div>;
  if (id === 'news') return <div className="style-preview sp-news" aria-hidden="true">
    <span className="sp-date">11 / 11 · 资讯</span>
    <strong className="sp-heading">事件关键变化与影响</strong>
    <div className="sp-timeline"><span><i />背景</span><span><i />变化</span><span><i />影响</span></div>
    {line()}{line()}{line('short')}
  </div>;
  if (id === 'story') return <div className="style-preview sp-story" aria-hidden="true">
    <div className="sp-scene"><i /><i /></div>
    <strong className="sp-heading">故事随笔</strong>
    <div className="sp-flow">{line()}{line()}{line()}{line('short')}</div>
    <span className="sp-signature">自然叙述 · 柔和正文</span>
  </div>;
  return <div className="style-preview sp-clean" aria-hidden="true">
    <span className="sp-kicker">轻量标题 · 清晰分段</span>
    <strong className="sp-heading">简洁阅读</strong>
    {line()}{line()}{line()}{line('short')}
    <span className="sp-subheading">实用结尾 / 观点分享</span>
  </div>;
}

export function MediaPicker({selected=[],onChange,onInsert}){
 const [items,setItems]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[caption,setCaption]=useState(''),[source,setSource]=useState('用户上传'),[importUrl,setImportUrl]=useState(''),[importing,setImporting]=useState(false);
 useEffect(()=>{request('/media').then(setItems).catch(e=>setError(e.message));},[]);
 async function upload(event){const file=event.target.files?.[0];if(!file)return;setBusy(true);setError('');try{const query=new URLSearchParams({name:file.name,caption,source});const response=await fetch('/api/media?'+query,{method:'POST',headers:{'Content-Type':file.type},body:file});const data=await response.json();if(!response.ok)throw new Error(data.error||'图片上传失败');setItems(current=>[data,...current]);if(onInsert)onInsert(data);else onChange([...selected,data.id]);}catch(e){setError(e.message);}finally{setBusy(false);event.target.value='';}}
 async function importFromUrl(){if(!importUrl.trim())return;setImporting(true);setError('');try{const item=await request('/media/import-url',{url:importUrl.trim(),name:'网络图片',caption});setItems(current=>[item,...current]);if(onInsert)onInsert(item);else onChange([...selected,item.id].slice(0,8));setImportUrl('');}catch(e){setError(e.message);}finally{setImporting(false);}}
 return <details className="studio-media"><summary>图片素材 {selected.length>0&&`· 已选 ${selected.length} 张`}</summary><div className="studio-media-fields"><input aria-label="图片说明" placeholder="图片说明（可选）" value={caption} onChange={e=>setCaption(e.target.value)}/><input aria-label="图片来源" placeholder="图片来源" value={source} onChange={e=>setSource(e.target.value)}/><label className="button secondary-button">{busy?'上传中…':'上传 PNG / JPEG'}<input type="file" accept="image/png,image/jpeg" hidden disabled={busy} onChange={upload}/></label></div><div className="studio-media-fields studio-media-import"><input aria-label="外部图片链接" placeholder="https://… 图片链接" value={importUrl} onChange={e=>setImportUrl(e.target.value)} disabled={importing}/><button type="button" className="button secondary-button" onClick={importFromUrl} disabled={importing||busy||!importUrl.trim()}>{importing?'导入中…':'从链接导入'}</button></div><p className="studio-hint">公众号正文只显示微信素材图片。外部图片先转存到本机素材库，创建草稿时再自动上传到微信。</p><div className="studio-media-grid">{items.map(item=><button key={item.id} type="button" aria-pressed={selected.includes(item.id)} onClick={()=>onInsert?onInsert(item):onChange(selected.includes(item.id)?selected.filter(id=>id!==item.id):[...selected,item.id].slice(0,8))}><img src={item.url} alt={item.caption||item.name}/><span>{item.caption||item.name}</span></button>)}</div>{!items.length&&<p>上传图片，或从已有素材中选择。每篇最多选择 8 张。</p>}{error&&<p role="alert">{error}</p>}</details>;
}
export default function ArticleCompose({request:task,onClose,onConfirm,busy,title}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[styleId,setStyle]=useState('clean'),[generatorId,setGenerator]=useState('article-structured'),[enhancerIds,setEnhancers]=useState([]),[mediaIds,setMedia]=useState([]);
 const ref=useRef(null);
 useEffect(()=>{request('/article-options').then(result=>{setData(result);const generators=result.plugins.filter(p=>p.enabled&&p.manifest.type==='article-generator');const preferred=generators.find(p=>p.manifest.id==='article-structured')||generators[0];if(preferred)setGenerator(preferred.manifest.id);
  const imagegen=result.plugins.find(p=>p.manifest.id==='article-imagegen'&&p.enabled&&p.manifest.configured!==false);if(imagegen)setEnhancers(current=>current.includes('article-imagegen')?current:[...current,'article-imagegen']);}).catch(e=>setError(e.message));const previous=document.activeElement;ref.current?.focus();return()=>previous?.focus();},[]);
 const selected=data?.styles.find(s=>s.id===styleId);
 const imagePlugin=data?.plugins.find(p=>p.manifest.id==='article-imagegen');
 const imageReady=Boolean(imagePlugin?.enabled&&imagePlugin.manifest.configured!==false);
 const illustrationEnabled=enhancerIds.includes('article-imagegen');
 const toggle=id=>setEnhancers(current=>current.includes(id)?current.filter(v=>v!==id):[...current,id]);
 const available=data?.plugins.filter(p=>p.enabled&&p.manifest.type==='article-generator')||[];
 return <div className="modal-scrim"><section className="studio-modal" role="dialog" aria-modal="true" aria-label={title||"创作工作室"} ref={ref} tabIndex={-1} onKeyDown={e=>{if(e.key==='Escape'&&!busy)onClose();if(e.key==='Tab'){const controls=[...ref.current.querySelectorAll('button:not(:disabled),input:not([hidden]):not(:disabled),select:not(:disabled),summary')];const first=controls[0],last=controls.at(-1);if(e.shiftKey&&(document.activeElement===first||document.activeElement===ref.current)){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}}}>
 <header className="editor-top"><div><span className="eyebrow">ARTICLE STUDIO</span><strong>{title||'让内容拥有自己的样子'}</strong></div><button className="icon-button" aria-label="关闭创作工作室" disabled={busy} onClick={onClose}>×</button></header>
 {error&&<p role="alert">{error}</p>}{!data&&!error&&<p>正在加载创作样式…</p>}
 {data&&<div className="studio-layout"><div className="studio-options"><p className="studio-topic">{task.taskPrompt||'围绕所选选题创作'}</p><h3>01 选择文章样式</h3><div className="studio-styles">{data.styles.map(style=><button key={style.id} className={styleId===style.id?'selected':''} aria-pressed={styleId===style.id} onClick={()=>setStyle(style.id)} style={{'--template-color':style.color,'--template-bg':style.background}}><StylePreview id={style.id} /><strong>{style.name}</strong><small>{style.description}</small></button>)}</div>
 <section className="studio-illustration" aria-label="配图设置"><div className="studio-illustration-head"><strong>02 配图</strong><span className={imageReady?'is-ready':'is-missing'}>{imageReady?'AI 配图服务已配置':'AI 配图服务未配置'}</span></div><label className="studio-illustration-option"><input type="checkbox" checked={illustrationEnabled} disabled={!imageReady} onChange={()=>toggle('article-imagegen')} /><span><strong>自动生成概念插图</strong><small>{imageReady?'依据文章大纲生成概念插图，保存到本机素材库，创建公众号草稿时自动上传。':'在「公众号设置 → AI 配图服务」填写地址、模型与 API Key 后可启用。'}</small></span></label><p className="studio-hint">{mediaIds.length?`已选 ${mediaIds.length} 张本机素材，将插入正文。`:illustrationEnabled?'本次会生成配图。':'也可以上传图片或「从链接导入」，系统会自动启用素材配图。'}</p></section>
 <div className="studio-auto-generator"><span className="studio-auto-label">03 生成方式</span><strong>{data.plugins.find(p=>p.manifest.id===generatorId)?.manifest.name||'结构化图文生成'}</strong><small>已自动选用最合适的生成器，无需手动选择。</small></div>
 <h3>04 按需增强</h3><div className="studio-enhancers">{data.plugins.filter(p=>p.manifest.type==='article-enhancer'&&p.manifest.id!=='article-imagegen').map(p=><label key={p.manifest.id}><input type="checkbox" checked={enhancerIds.includes(p.manifest.id)} disabled={!p.enabled||p.manifest.configured===false} onChange={()=>toggle(p.manifest.id)}/><span><strong>{p.manifest.name}{!p.enabled?' · 已停用':p.manifest.configured===false?' · 待配置':''}</strong><small>{p.manifest.description}</small></span></label>)}</div>
 <MediaPicker selected={mediaIds} onChange={ids=>{setMedia(ids);if(ids.length&&!enhancerIds.includes('article-media'))setEnhancers([...enhancerIds,'article-media']);}}/>
 </div><aside className="studio-preview"><div className="studio-preview-label">{selected?.name} · 排版示例</div><ArticlePreview article={{title:'',content:data.samples?.[styleId]||data.sample,styleId,previewMode:'sample'}}/></aside></div>}
 <footer className="editor-footer"><span>执行过程、插件版本和润色前后内容会保留在任务与文章中。</span><button className="button primary-button" disabled={busy||!data||!available.length} onClick={()=>onConfirm({styleId,generatorId,enhancerIds,mediaIds})}>{busy?'创建任务中…':'开始生成文章'}</button></footer></section></div>;
}
export function ArticleTools({article,onChange,onBusy}){
 const [data,setData]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[compare,setCompare]=useState(false);
 useEffect(()=>{request('/article-options').then(setData).catch(e=>setError(e.message));},[]);
 async function transform(id){setBusy(true);onBusy?.(true);setError('');try{const result=await request('/article-tools/transform',{article,pluginId:id,options:{styleId:article.styleId||'clean'}});onChange(result);setCompare(true);}catch(e){setError(e.message);}finally{setBusy(false);onBusy?.(false);}}
 const revision=article.revisions?.at(-1);
 function insert(item){const caption=(item.caption||item.name).replace(/[\[\]\\\r\n]/g,' ');onChange({...article,content:article.content+`\n\n![${caption}](${item.url})\n\n*${caption} · ${item.source}*`,media:[...(article.media||[]),item]});}
 return <fieldset className="studio-editor-tools" disabled={busy}><div className="studio-tool-row"><select aria-label="排版样式" value={article.styleId||'clean'} onChange={e=>onChange({...article,styleId:e.target.value})}>{data?.styles.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select>{data?.plugins.filter(p=>p.enabled&&p.manifest.type==='article-enhancer'&&p.manifest.id!=='article-media').map(p=><button key={p.manifest.id} type="button" className="button secondary-button" disabled={busy||p.manifest.configured===false} onClick={()=>transform(p.manifest.id)}>{p.manifest.name}</button>)}{revision&&<button type="button" className="button secondary-button" onClick={()=>setCompare(!compare)}>查看修改对比</button>}</div>{busy&&<p role="status">插件正在处理，原文已保留…</p>}{error&&<p role="alert">{error}</p>}<MediaPicker onInsert={insert}/>{compare&&revision&&<div className="studio-comparison"><p>{revision.plugin.name} · v{revision.plugin.version}</p><div><section><h4>修改前</h4><strong>{revision.before.title}</strong><pre>{revision.before.content}</pre></section><section><h4>修改后</h4><strong>{revision.after.title}</strong><pre>{revision.after.content}</pre></section></div><button type="button" className="button secondary-button" onClick={()=>{onChange({...article,...revision.before,revisions:article.revisions.slice(0,-1)});setCompare(false);}}>恢复这次修改前的内容</button></div>}</fieldset>;
}
