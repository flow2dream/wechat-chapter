import React, { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import { formatDate } from './lib/format-date.js';
import './editorial-board.css';

const labels = { heat:'当日关注', news:'新闻价值', interest:'读者兴趣', timing:'时机', headline:'标题' };
const statuses = { pending:'待审核', rejected:'已拒稿', uploaded:'已入草稿箱' };
const tabs = ['今日选题','标题与复盘','读者兴趣'];

function Evidence({ candidate:c }) {
  return <>
    <p>{c.reason}</p>
    <a href={c.sourceUrl} rel="noreferrer" target="_blank">{c.sourceTitle} <ArrowUpRight size={13}/></a>
    <small>{c.disclosedAt ? '披露于 ' + formatDate(c.disclosedAt) : '披露时间未核实'} · 登记于 {formatDate(c.createdAt)}</small>
    <h4>本地 Agent 观察</h4>
    {c.signals.length ? c.signals.map((s,i) => <div key={i}>
      <a href={s.url} rel="noreferrer" target="_blank">{s.platform} · {s.title}</a>
      <small>{formatDate(s.observedAt)} {s.rank && ' · 第 ' + s.rank + ' 名'}
        {s.previousRank && ' · ' + formatDate(s.previousAt) + ' 第 ' + s.previousRank + ' 名'}</small>
    </div>) : <small>未附热度依据，不按零分处理。</small>}
    {c.similar.length > 0 && <><h4>相似近作 · 24 小时阅读</h4>
      {c.similar.map(row => <div key={row.id}>{row.title} · {row.reads} 次</div>)}</>}
  </>;
}

function Candidates({ board, setTab }) {
  const { weights, candidates } = board;
  const ranked = candidates.filter(c => c.total != null).sort((a,b) => b.total-a.total);
  const others = candidates.filter(c => c.total == null);
  return <>
    <p>近 24 小时 · 选题 75 分，标题 25 分。评分由本地 Agent 提供，缺少热度、近作或时机依据时单独列出。</p>
    {!candidates.length && <div className="ed-card"><strong>还没有候选选题</strong>
      <p>写稿时让本地 Agent 查阅当日热点和一手来源，用 wechat_save_candidates 保存选题与备选标题。这里会显示选择理由和相似近作。</p>
      <button className="ed-jump" onClick={() => setTab(2)}>查看近 7 天的 {board.interests[0].count} 篇 24 小时样本 <ChevronRight size={14}/></button>
    </div>}
    {[ranked, others].map((group,i) => group.length > 0 && <section key={i}>
      <h3>{i ? '待补充依据' : '按编辑评分排序'} · {group.length}</h3>
      {group.map(c => <article className="ed-card" key={c.id}>
        <div className="ed-line"><strong>{c.titles[0]}</strong><b>{c.total == null ? '未评分' : c.total + ' 分'}</b></div>
        <p>{c.event}</p>
        <div className="ed-stats">{Object.entries(weights).map(([name,max]) => <span key={name}>{labels[name]} <b>{c.scores[name] ?? '—'}</b>/{max}</span>)}</div>
        <details><summary>标题取舍与新闻来源</summary>
          {c.titles.slice(1).map(t => <div key={t}>备选 · {t}</div>)}<Evidence candidate={c}/>
        </details>
      </article>)}
    </section>)}
  </>;
}

function TitleReview({ board, navigate }) {
  const { summary:s, articles } = board;
  const judgment = v => v ? '达标' : '未达标';
  return <>
    <h3>同一目标的两种判断 · 24 小时阅读</h3>
    <div className="ed-stats">
      <span>可比 <b>{s.scored}</b> / {s.registered}</span><span>判断不同 <b>{s.different}</b></span>
      <span>仅历史正确 <b>{s.historyWins}</b></span><span>仅结合热度正确 <b>{s.heatWins}</b></span>
    </div>
    <p>只比较标题一致、归属明确且有冻结读数的稿件。未发表的备选标题没有成绩。下方列出最近 100 份投稿记录。</p>
    <button className="ed-jump" onClick={() => navigate('predictions')}>核对预测与发表稿 <ChevronRight size={14}/></button>
    {!articles.length && <p>暂无带选题或预测的投稿。</p>}
    {articles.map(row => <article className="ed-card" key={row.id}>
      <strong>{row.publishedTitle || row.editedTitle || row.originalTitle}</strong>
      <small>{row.publishedTitle ? '发表 · ' + formatDate(row.publishedAt) : statuses[row.status] || row.status}
        {row.results.map(r => ' · ' + r.basis + ' 阅读 ' + r.reads + ' 次')}</small>
      {row.pair && row.threshold != null && <p>{row.direction < 0 ? '≤' : '≥'} {row.threshold ?? '—'} 次 · 仅历史预计{judgment(row.pair.history)}，加入热度预计{judgment(row.pair.withHeat)} · {row.verdict}</p>}
      {row.pair && row.threshold == null && <p>{row.verdict}</p>}
      <details><summary>标题变化与依据</summary>
        {row.candidate?.titles.map(t => <div key={t}>候选 · {t}</div>)}
        <div>投稿 · {row.originalTitle}</div>
        {row.edits.map((e,i) => <div key={i}>{e.actor === 'agent' ? 'Agent' : '作者'}修改 · {e.title}</div>)}
        {row.editedTitle && !row.edits.length && row.originalTitle !== row.editedTitle && <div>审核版 · {row.editedTitle}</div>}
        <div>发表 · {row.publishedTitle || '待确认'}</div>
        {row.candidate && <Evidence candidate={row.candidate}/>}
      </details>
    </article>)}
  </>;
}

function Interests({ board }) {
  const [days,setDays] = useState(7);
  const segment = board.interests.find(i => i.days === days);
  return <>
    <label>观测范围 <select value={days} onChange={e => setDays(Number(e.target.value))}>
      {board.interests.map(i => <option key={i.days} value={i.days}>近 {i.days} 天</option>)}
    </select></label>
    <p>{segment.count} 篇有 24 小时读数。按样本量排列，展开查看最高和最低的近作。{board.incomplete && '样本未覆盖完整时段。'}</p>
    {segment.groups.map(g => <details className="ed-card" key={g.topic}>
      <summary>{g.topic} · {g.count} 篇 · 中位数 {g.median} 次 {g.count < 3 && '· 仅作线索'}</summary>
      {g.examples.map(e => <p key={e.id}>{e.title} · {e.reads} 次</p>)}
    </details>)}
  </>;
}

export function EditorialBoard({ api, active, memory, navigate }) {
  const [tab,setTab] = useState(0);
  const [board,setBoard] = useState(null);
  const [error,setError] = useState('');
  useEffect(() => {
    if (!active || !memory) return;
    const controller = new AbortController();
    api('/wechat/evolution/editorial',{ signal:controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      if (!result?.interests?.length) throw new Error('当前服务端尚未提供选题数据。');
      setBoard(result);
      setError('');
    }).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  },[api,active,memory]);
  return <section className="ed-board" aria-label="选题与标题">
    <div className="ed-switch">{tabs.map((name,i) => <button key={name} aria-pressed={tab === i} onClick={() => setTab(i)}>{name}</button>)}</div>
    {error && <p role="alert">{error}</p>}
    {memory?.cohorts?.collectionWarning && <p>{memory.cohorts.collectionWarning}</p>}
    {board ? tab === 0 ? <Candidates board={board} setTab={setTab}/> : tab === 1 ? <TitleReview board={board} navigate={navigate}/> : <Interests board={board}/>
      : !error && <p>读取选题记录…</p>}
  </section>;
}
