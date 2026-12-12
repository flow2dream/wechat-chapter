import React, { useEffect, useState } from 'react';
import { ArrowUpRight, BookOpen, CalendarDays, CheckCircle2, History, Search } from 'lucide-react';

const pct = n => n == null ? '—' : `${Number((100 * n).toFixed(1))}%`;
const time = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '未记录';
const names = { topic: '选题', framework: '框架', opening: '开篇', ending: '结尾', angle: '角度', titleStyle: '标题句式', visual: '配图', emphasis: '强调' };
const lists = { topic: 'topics', framework: 'frameworks', opening: 'openings', ending: 'endings', angle: 'angles', titleStyle: 'titleStyles', visual: 'visuals', emphasis: 'emphases' };
const origins = { title: '标题提取', draft: '投稿正文', agent: 'AI 补标', manual: '人工修正', note: '近作备注' };
const dateLabel = basis => basis === 'total' ? '累计' : basis;

// 筛选只影响分组、假设和建议。表单写入仍返回默认近作，筛选视图随后重新拉取。
export function useComparison(api, memory, active) {
  const [days, setDays] = useState('7');
  const [basis, setBasis] = useState('');
  const [result, setResult] = useState(null);
  const query = `days=${days}&basis=${basis}`;
  const filtered = days !== '7' || basis !== '';
  useEffect(() => {
    if (!filtered || !memory || !active) return;
    const controller = new AbortController();
    api(`/wechat/evolution?${query}`, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ data, query });
    }).catch(err => { if (!controller.signal.aborted) setResult({ error: err.message, query }); });
    return () => controller.abort();
  }, [api, query, memory, active, filtered]);
  const current = filtered ? (result?.query === query ? result : null) : { data: memory };
  const controls = <div className="learn-filters">
    <CalendarDays size={16} /><strong>验证范围</strong>
    <select aria-label="验证天数" value={days} onChange={e => setDays(e.target.value)}>
      {['7','30','90'].map(n => <option value={n} key={n}>近 {n} 天</option>)}
    </select>
    <select aria-label="阅读时点" value={basis} onChange={e => setBasis(e.target.value)}>
      <option value="">自动选择时点</option><option value="24h">24 小时</option><option value="72h">72 小时</option>
    </select>
    {!current ? <span>正在核对样本…</span> : current.error ? <span role="alert">{current.error}</span> : null}
  </div>;
  return { data: current?.data, controls };
}

export function Coverage({ cohorts }) {
  if (!cohorts?.windows) return null;
  return <div className="learn-panel">
    <div className="learn-grid">{Object.entries(cohorts.windows).map(([basis, w]) => <div key={basis}>
      <span>{basis} 精确观测 / 已到期</span><strong>{w.precise} / {w.due}</strong>
      <progress max={w.due || 1} value={w.precise} aria-label={`${basis} 精确覆盖`} />
      <small>近似 {w.approximate} 篇 · 缺测 {w.missing} 篇</small>
    </div>)}</div>
    <p>精确观测允许相差 1 小时。同篇可计入两个时点。近似值不用于定时比较。</p>
    {cohorts.collectionWarning && <p className="learn-warning">{cohorts.collectionWarning}</p>}
    {cohorts.truncated && <p>已达到本次取样上限，仅统计最近 {cohorts.coverage.total} 篇。</p>}
    {!!cohorts.overlaps?.length && <details className="learn-more"><summary>有 {cohorts.overlaps.length} 组标签使用完全相同的样本</summary>
      <p>这些特征同时出现，无法分辨各自贡献。</p>
      {cohorts.overlaps.map((group,i) => <div key={i}>{group.count} 篇 · {group.values.map(row => `${names[row.dimension]}“${row.value}”`).join('、')}</div>)}
    </details>}
  </div>;
}

export function ForecastScore({ summary }) {
  const m = summary?.metrics;
  if (!m) return null;
  return <section className="learn-panel" aria-label="预测表现">
    <div className="learn-grid">
      <div><span>可核验命中率</span><strong>{pct(m.accuracy)}</strong><small>命中 {m.hits} · 未中 {m.misses}</small></div>
      <div><span>到期可复核率</span><strong>{pct(m.verificationRate)}</strong><small>有效 {m.verified} / 已关联到期 {m.due}</small></div>
      <div><span>已关联 / 登记</span><strong>{m.linked} / {m.registered}</strong><small>待审核 {m.awaitingReview} · 已拒稿 {m.rejected}</small></div>
    </div>
    <p>{!m.verified && '暂无可验证结果。'}按到期的单篇快照统计，同稿两个时点分别计算。无证据的历史或人工结果 {m.unsupportedDecisions} 条，单独保留。</p>
    {m.trend.length > 0 && <details className="learn-more"><summary>按月查看预测表现</summary>{m.trend.map(row =>
      <div key={row.month + row.basis} className="learn-trend"><span>{row.month} · {row.basis}</span><progress max={row.count} value={row.hits} aria-label="命中篇次"/><b>{row.hits}/{row.count} · {pct(row.accuracy)}</b></div>)}</details>}
  </section>;
}

export function Brief({ memory, navigate }) {
  const [topic, setTopic] = useState('');
  if (!memory?.advice) return null;
  const { advice, cohorts, predictionSummary } = memory;
  const related = row => !topic || (row.relatedTopics?.length ? row.relatedTopics.includes(topic) : !row.topic || row.topic === topic || row.reference === topic);
  const suggestions = advice.suggestions.filter(related);
  const revisit = advice.revisit.filter(related);
  const card = row => <article key={row.id} className="learn-item">
    <div><span>{row.level}</span>{row.due && <b>已到复核日</b>}</div><strong>{row.claim}</strong><p>{row.action}</p>
    {row.verified > 0 && <small>投稿声明采用并发表 {row.adopted} 篇 · 可复核预测命中 {row.hits}/{row.verified} 次</small>}
  </article>;
  return <section className="learn-brief" aria-label="写稿建议">
    <header><div><h3>下一篇怎么写</h3><p>近 {cohorts.days} 天 · {dateLabel(cohorts.basis)} 阅读中位 {cohorts.dimensions.topic.baseline ?? '—'} 次 · {cohorts.basisCount} 篇</p></div>
      <select value={topic} aria-label="筛选选题" onChange={e => setTopic(e.target.value)}><option value="">全部选题</option>{cohorts.taxonomy.topics.map(t => <option key={t}>{t}</option>)}</select></header>
    <div className="learn-tasks">{[['predictions',`待关联 ${predictionSummary.unlinkedCount} 条`], ['hypotheses',`待复核假设 ${memory.aiSuggestions.pendingCount} 条`], ['rules',`生效规则 ${memory.standingRules.filter(r=>r.status==='active').length} 条`]].map(([id, text]) =>
      <button key={id} type="button" onClick={() => navigate(id)}>{text}<ArrowUpRight size={15}/></button>)}</div>
    <h4><CheckCircle2 size={16}/> 有独立样本支持</h4>
    {suggestions.length ? <div className="learn-list">{suggestions.map(card)}</div> : <p>暂无可重复验证的策略。优先在相同选题下试验一个变化，写前登记目标，发表后核对。</p>}
    {revisit.length > 0 && <><h4><History size={16}/> 反例与待验证判断</h4><div className="learn-list">{revisit.map(card)}</div></>}
    {advice.preferences.length > 0 && <details className="learn-more"><summary>作者偏好 · {advice.preferences.length} 条</summary><ul>{advice.preferences.map(t=><li key={t}>{t}</li>)}</ul></details>}
  </section>;
}

export function ComparisonEditor({ hypothesis: h, cohorts, busy, save }) {
  const ev = h.cohortEvidence;
  const choices = cohorts.taxonomy[lists[h.dimension]]?.filter(label => label !== '其他');
  if (!choices || !ev) return null;
  const submit = e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    data.minLift = data.minLift === '' ? null : Number(data.minLift) / 100;
    save(data);
  };
  return <details className="learn-more"><summary>核对比较条件</summary>
    <form className="memory-fields" onSubmit={submit} key={h.updatedAt}>
      <label>主组<select required name="subject" defaultValue={h.subject || ev.value || ''}><option value="">选择主组</option>{choices.map(c => <option key={c}>{c}</option>)}</select></label>
      <label>比较符<select required name="operator" defaultValue={ev.operator || ''}><option value="">选择条件</option><option value="gt">高于</option><option value="lt">低于</option><option value="gte">不低于</option><option value="lte">不高于</option></select></label>
      <label>对照组<select required name="reference" defaultValue={h.reference || (ev.reference === '全组基准' ? 'baseline' : ev.reference || '')}><option value="">选择对照</option><option value="baseline">全组基准</option>{choices.map(c => <option key={c}>{c}</option>)}</select></label>
      <label>观测时点<select name="basis" defaultValue={h.basis || ''}><option value="">按原文或当前口径</option><option value="24h">24 小时</option><option value="72h">72 小时</option></select></label>
      <label>指标<select name="metric" defaultValue={h.metric || 'reads'}><option value="reads">阅读次数</option><option value="openRate">打开率</option><option value="likes">点赞</option><option value="shares">分享</option><option value="favorites">收藏</option><option value="readers">阅读人数</option></select></label>
      <label>差异或容差 %<input type="number" name="minLift" step="0.1" min="0" max="500" placeholder="使用默认" defaultValue={h.minLift == null ? '' : Number((h.minLift * 100).toFixed(2))} /></label>
      <div>高于或低于默认至少相差 10%。不低于或不高于默认允许相等，容差为 0%。目前仅能核验阅读次数。</div>
      <div>保存后将该条目改为待验证。<button type="submit" disabled={busy}>保存条件并重新验证</button></div>
    </form>
  </details>;
}

export function VersionList({ reviews = [], api }) {
  const [current, setCurrent] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const read = async id => {
    setBusy(true); setError(''); setCurrent(null);
    try { if (id) setCurrent(await api(`/wechat/evolution/reviews/${encodeURIComponent(id)}`)); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return <details className="learn-more"><summary>历史版本 · {reviews.length} 份</summary>
    {!reviews.length ? <p>下一次保存复盘时会归档旧版。</p> : <select aria-label="选择复盘版本" disabled={busy} onChange={e => read(e.target.value)}>
      <option value="">选择复盘版本</option>{reviews.map((r,i) => <option value={r.id} key={r.id}>第 {reviews.length - i} 版 · {time(r.createdAt)} · {r.snapshot?.count ?? '未知'} 篇</option>)}
    </select>}
    {error && <p role="alert">{error}</p>}
    {current && <><pre>{current.markdown}</pre>
      {Object.entries(current.samples).map(([key, rows]) => <details key={key}><summary>{dateLabel(key)} · 当时样本 {rows.length} 篇</summary>
        {rows.map(s => <div key={s.id || s.title}>{s.title} · {s.reads} 次 · {s.tags?.topic || '未分类'} · {s.tags?.framework || '未标框架'} · {time(s.capturedAt)}</div>)}
      </details>)}
      {current.evidence.map(row => <p key={row.id}>{row.claim} · {({ supported:'本轮支持', rejected:'本轮反对', pending:'待验证' })[row.verdict]} · {row.reason || `${row.medianReads} / ${row.baseline} 次`}</p>)}
      {current.wording?.items?.map((w,i) => <p key={i}>{w.point} · {w.verification}</p>)}
      {current.wording?.apply && <p>{current.wording.apply}</p>}</>}
  </details>;
}

export function ArticleRecord({ feature, api }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const stats = feature.stats;
  if (!feature.id || !stats) return null;
  const open = async e => {
    if (!e.currentTarget.open) return;
    setError(''); setDetail(null);
    try { setDetail(await api(`/wechat/evolution/articles/${encodeURIComponent(feature.id)}`)); }
    catch (err) { setError(err.message); }
  };
  return <details className="learn-more learn-article" onToggle={open}><summary><BookOpen size={13}/> 文章档案</summary>
    <div>标题 {stats.titleLength} 字{stats.images != null ? ` · 投稿正文约 ${stats.characters} 字 · ${stats.paragraphs} 段 · ${stats.images} 图 · ${stats.emphasisCount} 处强调` : ' · 无已核对的投稿正文'}</div>
    <p>{Object.entries(feature.sources).map(([k,v]) => `${names[k]}（${origins[v] || v}）`).join('、')}</p>
    {error && <p role="alert">{error}</p>}
    {detail && <>{Object.entries(detail.observations).map(([key,s]) => <div key={key}>{key} · {s ? `${s.value} 次 · ${time(s.capturedAt)} · ${s.precise ? '精确' : '近似'}` : '暂无观测'}</div>)}
      <div>关联预测 {detail.predictions.length} 条 · 相关复盘 {detail.reviews.length} 份</div>
      {detail.predictions.map(p => <div key={p.id}>{p.claim} · {p.evaluation.actualReads ?? '—'} 次</div>)}</>}
  </details>;
}

export function HistorySearch({ api, onResults }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const search = async () => {
    setBusy(true);
    try {
      const result = await api(`/wechat/articles?pageType=published&sort=published&limit=200&q=${encodeURIComponent(query.trim())}`);
      const count = onResults(result.items ?? []);
      setStatus(`可选 ${count} 篇${result.total > 200 ? '，仅显示最新 200 篇，请细化关键词' : ''}`);
    } catch (err) { setStatus(err.message); } finally { setBusy(false); }
  };
  return <details className="learn-more"><summary>查找更早发表的文章</summary>
    <div className="memory-link"><input type="search" placeholder="输入标题关键词" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') search(); }} />
      <button type="button" disabled={busy} onClick={search}><Search size={14}/> 搜索历史</button><span role="status">{status}</span></div>
  </details>;
}
