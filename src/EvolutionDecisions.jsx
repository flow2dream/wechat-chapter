import React, { useState } from 'react';
import { formatDate } from './lib/format-date.js';
import { decisionAction } from './EvolutionEvidence.jsx';
import './evolution-decisions.css';

const kinds = { topic:'选题', writing:'写法', rejection:'拒稿', hypothesis:'假设', prediction:'预测', memory:'长期记忆' };
const statuses = { supported:'证据支持', hold:'暂停复核', archived:'已归档', trial:'可试验', propose:'可提议', pending:'待作者确认',
  observe:'继续观察', check:'投稿前检查', confirmed:'达到目标', missed:'未达目标', rejected:'反例' };
const actions = { pause:'暂停', resume:'恢复跟踪', keep:'保留', adjust:'调整后再试', discard:'放弃', observe:'继续观察', propose:'提交到全局记忆待确认',
  try:'计划试用', skip:'本轮跳过', recheck:'需要核实' };
const actors = { human:'作者处理', agent:'写稿 Agent 复核', system:'系统推导' };
const related = { topic:'cohorts', writing:'cohorts', hypothesis:'hypotheses', prediction:'predictions', memory:'rules', rejection:'rules' };
const destinations = { cohorts:'查看分组', hypotheses:'查看假设', predictions:'核对预测', rules:'查看全局记忆', analysis:'查看复盘' };
const metric = key => key === 'total' ? '累计' : key;
const stamp = value => formatDate(value) || '时间未记录';
const target = e => e.target == null ? '目标未登记' : `目标 ${e.direction < 0 ? '≤' : '≥'} ${e.target} 次`;

function Source({api,id,review,children}) {
  const [source,setSource] = useState(null);
  const read = async e => {
    if (!e.currentTarget.open) return;
    setSource(null);
    try { setSource(await api(`/wechat/evolution/${review?'reviews':'articles'}/${encodeURIComponent(id)}`)); }
    catch (error) { setSource({error:error.message}); }
  };
  return <details onToggle={read}><summary>{children}</summary>
    {!source ? <p>正在读取…</p> : source.error ? <p role="alert">{source.error}</p> : review ? <>
      <small>复盘于 {stamp(source.createdAt)} · {source.id}</small>
      {(source.invalid || source.invalidEvidence) && <p>部分内容无法核验，请对照原始记录。</p>}
      <pre>{source.markdown}</pre>
    </> : <><p>{source.article?.title} · 发表于 {stamp(source.article?.publishedAt)}</p>
      {Object.entries(source.observations || {}).map(([k,v]) => <p key={k}>{k} · {v ? `${v.value} 次 · ${stamp(v.capturedAt)}${v.precise?'':' · 近似'}` : '暂无观测'}</p>)}</>}
  </details>;
}

function Evidence({item:i,api}) {
  const e = i.evidence;
  const reviews = new Set([e.reviewId,i.feedback?.reviewId,...(e.reviews || []),...(e.counterReviews || []),...(e.rounds || []).map(r=>r.id)].filter(Boolean));
  return <div className="dc-evidence">
    {i.claim && i.claim !== i.title && <p>{i.claim}</p>}
    {e.count != null && <p>主组 {i.subject || '待确认'} · {e.count} 篇 · 阅读中位 {e.median ?? '—'} 次<br/>对照 {i.reference || '待确认'} · {e.referenceCount} 篇 · 阅读中位 {e.baseline ?? '—'} 次</p>}
    {e.support != null && <p>近 90 天独立支持 {e.support} 轮 · 反对 {e.against} 轮 · 重叠反例 {e.overlapping} 条{e.nextCheckAt && ` · 复核日 ${stamp(e.nextCheckAt)}`}</p>}
    {e.samples?.map(s => <Source api={api} id={s.id} key={s.id}>{s.main ? s.reference ? '两组' : '主组' : '对照'} · {s.title || s.id} · {s.reads} 次 · {stamp(s.capturedAt)}{s.sensitive && ' · 影响结论'}</Source>)}
    {e.articleIds?.filter(id=>!e.samples?.some(s=>s.id===id)).map(id=><Source api={api} id={id} key={id}>台账参考文章 · {id}</Source>)}
    {e.feedback?.map(f => <blockquote key={f.id}>{f.note}<footer>{f.title || f.id} · {stamp(f.at)}</footer></blockquote>)}
    {e.related?.map(r=><p key={r.id}>相关记忆{r.status==='active'?'':r.status==='disabled'?'（停用）':'（待确认）'} · {r.text}</p>)}
    {e.verification && <p>{e.verification}</p>}{e.stamp && <p>措辞日志 · {e.stamp}</p>}
    {e.articleId && <Source api={api} id={e.articleId}>关联文章 · {e.title || e.articleId}</Source>}
    {i.type==='prediction' && <>
      <p>登记基准 {e.baseline ?? '—'} 次 · {target(e)} · 冻结成绩 {e.observed ?? '—'} 次</p>
      {e.dueAt && <p>到期 {stamp(e.dueAt)} · {e.capturedAt ? `采集于 ${stamp(e.capturedAt)}` : '未取到读数'}{e.binding==='late' && ' · 到期后关联'}</p>}
      {e.original && <p>首次记录 · {e.original.id} · {e.original.reads} 次 · {e.original.status}</p>}
      {e.declared && <p>台账判定 · {e.declared} {e.note}</p>}
    </>}
    {[...reviews].map(id => {
      const round = e.rounds?.find(r=>r.id===id);
      return <Source key={id} api={api} id={id} review>复盘 · {round ? `${statuses[round.verdict]} · ${stamp(round.observedAt)}` : e.counterReviews?.includes(id) ? '重叠反例' : id.slice(0,8)}</Source>;
    })}
    {i.executions.length > 0 && <h4>关联投稿</h4>}
    {i.executions.map(s => <div className="dc-execution" key={s.id}>
      <strong>{s.title || s.id} · {s.outcome}</strong><p>{s.actor==='human'?'作者':'写稿 Agent'} · {s.choice==='adopt'?'采用':'跳过'} · {s.reason}</p>
      <small>依据第 {s.revision} 版 · 投稿 {stamp(s.at)}{s.editedAt && ` · 改稿 ${stamp(s.editedAt)}`} · {s.id}</small>
      {s.note && <blockquote>{s.note}</blockquote>}
      {s.articleId && <Source api={api} id={s.articleId}>发表版 · {s.publishedTitle || s.articleId} · {stamp(s.publishedAt)}</Source>}
      {s.windows.map(w => w.status==='archived' ? <p key={w.id}>{w.basis} · 已归档，不计入当前成绩</p>
        : <p key={w.id}>{w.basis} · {target(w)} · {w.observed == null ? '暂不计分' : `${w.observed} 次 · ${statuses[w.status]}`}{w.binding==='late' && ' · 到期后关联'}</p>)}
    </div>)}
    <small>首次记录 {i.createdAt ? stamp(i.createdAt) : '待保存'} · <span title={i.id}>编号 {i.id.slice(0,11)}</span></small>
  </div>;
}

function Opinions({item}) {
  const a = item.assessment;
  return <>{a && (item.executions.length>0 || a.manual) && <p>{a.manual?'作者结论':'本轮复核'} · {a.result} · 采用 {a.adopted} 稿
    {item.subject && ` · 发表版保留 ${a.retained} 稿 · 目标命中 ${a.verified ? `${a.verified-a.missed}/${a.verified}` : '待核验'}`}
    {item.type==='rejection' && ` · 同类反馈复发 ${a.repeats} 稿`}</p>}
    {item.feedback && <p>写稿 Agent · {actions[item.feedback.action]} · {item.feedback.reason}</p>}
    {item.control && <p>作者 · {actions[item.control.action]} · {item.control.reason}</p>}</>;
}

function Versions({item,api}) {
  const [versions,setVersions] = useState(null);
  const [error,setError] = useState('');
  const read = async e => {
    if (!e.currentTarget.open) return;
    setVersions(null); setError('');
    try { setVersions((await api(`/wechat/evolution/decisions/${item.id}/history`)).versions); }
    catch (err) { setError(err.message); }
  };
  return <details onToggle={read}><summary>变更历史</summary>
    {error ? <p role="alert">{error}</p> : !versions ? <p>正在读取…</p> : !versions.length ? <p>下次保存或采集后会记录首个版本。</p> :
      versions.map(v => <details key={v.version}><summary>第 {v.revision} 版 · {stamp(v.updatedAt)} · {actors[v.actor]} · {statuses[v.status]}</summary>
        <p>{v.title} · {v.reason}</p><p>{v.next}</p><Opinions item={v}/><Evidence item={v} api={api}/></details>)}
  </details>;
}

function DecisionRow({item:i,api,onChange,navigate,disabled}) {
  const [form,setForm] = useState(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const dest = i.dimension==='wording' ? 'analysis' : related[i.type];
  const options = [i.paused?'resume':'pause', ...(i.canPropose ? ['propose'] : []), ...(i.status==='hold' || i.blocked ? [] : ['keep']), 'observe','adjust','discard'];
  const stale = form && form.version !== i.version;
  const save = async e => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const data = await api(`/wechat/evolution/decisions/${i.id}/review`,{method:'POST',body:form});
      onChange(data.memory); setForm(null);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return <article className="dc-row">
    <div className="dc-meta"><b>{kinds[i.type]}</b><span className={i.actionable || i.canPropose ? 'dc-active' : ''}>{i.status==='archived' ? '已归档' : i.paused ? actions[i.control.action] : i.blocked ? '暂停复核' : statuses[i.status]}</span>
      {i.origin==='retrospective' && <span>历史回溯</span>}{i.topic && <span>{i.topic}</span>}{i.basis && <span>{i.days && `${i.days} 天 · `}{metric(i.basis)}</span>}
      <small>{i.trigger==='preview' ? '待保存' : `${actors[i.actor]} · ${stamp(i.updatedAt)}`}</small></div>
    <h3>{i.title}</h3><p>{i.reason}</p>
    {!i.paused && <p className="dc-next">{i.blocked || i.next}</p>}
    {i.proposal && <blockquote>{i.proposal}</blockquote>}
    <Opinions item={i}/>
    <details><summary>依据与执行记录{i.executions.length > 0 && ` · ${i.executions.length} 稿`}</summary><Evidence item={i} api={api}/></details>
    <Versions item={i} key={i.version} api={api}/>
    <div className="dc-tools">
      <button type="button" onClick={()=>navigate(dest)}>{destinations[dest]}</button>
      {i.status!=='archived' && !form && <button type="button" disabled={disabled} onClick={()=>{setError('');setForm({version:i.version,action:i.canPropose?'propose':options[0],reason:''});}}>处理这条决策</button>}
    </div>
    {form && <form onSubmit={save}>
      <select aria-label="处理方式" value={form.action} disabled={busy || stale} onChange={e=>setForm({...form,action:e.target.value})}>{options.map(k=><option value={k} key={k}>{actions[k]}</option>)}</select>
      <textarea aria-label="处理理由" required rows={2} maxLength={300} value={form.reason} disabled={busy} placeholder="写下理由或需要调整的地方" onChange={e=>setForm({...form,reason:e.target.value})}/>
      <small>{form.action==='propose'?'提交后仍需在全局记忆中确认。':'只处理这条建议，保留原始证据、预测成绩和作者规则。调整、观察或放弃会暂停推荐。'}</small>
      {stale && <p role="alert">依据已变化，请取消后重新核对。</p>}{error && <p role="alert">{error}</p>}
      <div className="dc-tools"><button type="submit" disabled={disabled || busy || stale || !form.reason.trim()}>保存处理</button><button type="button" disabled={busy} onClick={()=>setForm(null)}>取消</button></div>
    </form>}
  </article>;
}

export function DecisionCenter({memory,api,onChange,navigate,disabled,override}) {
  const [type,setType] = useState('');
  const [mode,setMode] = useState('');
  const [limit,setLimit] = useState(20);
  const center = memory.decisionCenter;
  const items = center?.items || [];
  const modes = { actions:['可执行',i=>i.actionable], propose:['可提议',i=>i.canPropose], held:['已暂停',i=>i.status!=='archived' && (i.status==='hold'||i.paused||i.blocked)],
    observe:['观察中',i=>i.status==='observe' && !i.paused && !i.blocked], drafts:['有关联投稿',i=>i.executions.length], archived:['已归档',i=>i.status==='archived'] };
  const visible = items.filter(i=>(!type || i.type===type) && (!mode || modes[mode][1](i)));
  const ledger = (!type || type==='memory') && !mode ? memory.decisions || [] : [];
  return <section className="decision-center" aria-label="决策中心">
    {center && <>
      <header><h3>可执行 {center.actionable} · 可提议 {center.proposals} · 暂停 {center.holds}</h3>
        <p>系统依据已有记录推导，写稿 Agent 的意见单独标明。阅读差异和预测命中都不能证明因果。</p>
        {center.gaps.map(g=><p key={g}>{g}</p>)}</header>
      {items.length>0 && <div className="dc-tools dc-filters">
        <select aria-label="决策类型" value={type} onChange={e=>{setType(e.target.value);setLimit(20);}}><option value="">全部类型</option>{Object.entries(kinds).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="决策状态" value={mode} onChange={e=>{setMode(e.target.value);setLimit(20);}}><option value="">全部状态</option>{Object.entries(modes).map(([k,[v]])=><option key={k} value={k}>{v}</option>)}</select>
        <small>{visible.length} 项</small></div>}
      {visible.slice(0,limit).map(i=><DecisionRow item={i} key={i.id} api={api} onChange={onChange} navigate={navigate} disabled={disabled}/>)}
      {limit<visible.length && <button type="button" onClick={()=>setLimit(n=>n+20)}>继续查看 · 余 {visible.length-limit} 项</button>}
      {!visible.length && (type || mode) && !ledger.length && <p>这个范围内还没有记录。可切换到全部类型和状态。</p>}
    </>}
    {!center && <p>当前服务只提供全局记忆的提议与撤回记录。</p>}
    {!!ledger.length && <h3>全局记忆操作记录</h3>}
    {ledger.map(d=><article className="dc-row" key={d.id}>
      <div className="dc-meta"><b>{d.evidence?.originator==='system'?'系统建议':d.actor==='ai'?'AI':'人工'}</b><span>{decisionAction(d)}</span><small>{stamp(d.createdAt)}</small></div>
      <p>{d.summary}</p>{[d.evidence?.sourceNote,d.evidence?.reason].map((v,j)=>typeof v==='string' && v && <p key={j}>{v}</p>)}
      {d.canOverride && <button type="button" disabled={disabled} onClick={()=>override(d.id)}>撤回</button>}
    </article>)}
  </section>;
}
