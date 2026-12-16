import React, { useEffect, useState } from 'react';
import { ArrowUpRight, BookOpen, CalendarDays, CheckCircle2, History, Search } from 'lucide-react';

const pct = n => n == null ? '—' : `${Number((100 * n).toFixed(1))}%`;
const time = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '未记录';
const names = { topic: '选题', framework: '框架', opening: '开篇', ending: '结尾', angle: '角度', titleStyle: '标题句式', visual: '配图', emphasis: '强调' };
const lists = { topic: 'topics', framework: 'frameworks', opening: 'openings', ending: 'endings', angle: 'angles', titleStyle: 'titleStyles', visual: 'visuals', emphasis: 'emphases' };
const origins = { title: '标题提取', draft: '投稿正文', agent: 'AI 补标', manual: '人工修正', note: '近作备注' };
const dateLabel = basis => basis === 'total' ? '累计' : basis;

// 筛选只影响分组、假设和建议。表单写入仍返回默认近作，筛选视图随后重新拉取。
export function useComparison(api, memory, active, showTopic) {
  const [days, setDays] = useState('7');
  const [basis, setBasis] = useState('');
  const [topic, setTopic] = useState('');
  const [result, setResult] = useState(null);
  const scope = showTopic ? topic : '';
  const query = new URLSearchParams({ days, basis, topic: scope }).toString();
  const filtered = days !== String(memory?.cohorts?.days ?? 7) || basis !== '' || scope !== '';
  useEffect(() => {
    if (!filtered || !memory || !active) return;
    const controller = new AbortController();
    api(`/wechat/evolution?${query}`, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ data, query, memory });
    }).catch(err => { if (!controller.signal.aborted) setResult({ error: err.message, query, memory }); });
    return () => controller.abort();
  }, [api, query, memory, active, filtered]);
  const current = filtered ? (result?.query === query && result.memory === memory ? result : null) : { data: memory };
  const controls = <div className="learn-filters">
    <CalendarDays size={16} /><strong>验证范围</strong>
    <select aria-label="验证天数" value={days} onChange={e => setDays(e.target.value)}>
      {['7','30','90'].map(n => <option value={n} key={n}>近 {n} 天</option>)}
    </select>
    <select aria-label="阅读时点" value={basis} onChange={e => setBasis(e.target.value)}>
      <option value="">自动选择时点</option><option value="24h">24 小时</option><option value="72h">72 小时</option>
    </select>
    {showTopic && <select value={topic} aria-label="筛选选题" onChange={e => setTopic(e.target.value)}><option value="">全部选题</option>
      {memory?.cohorts?.taxonomy?.topics?.map(t => <option key={t}>{t}</option>)}</select>}
    {!current ? <span>正在核对样本…</span> : current.error ? <span role="alert">{current.error}</span> : null}
  </div>;
  return { data: current?.data, controls };
}

function TotalNotice({ basis }) {
  return basis === 'total' ? <p className="learn-warning">累计阅读只供初步比较。文章发布时长不同，验证长期策略只用 24h 或 72h 的精确读数。</p> : null;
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
    <TotalNotice basis={cohorts.basis} />
    {cohorts.collectionWarning && <p className="learn-warning">{cohorts.collectionWarning}</p>}
    {cohorts.requestedDays > cohorts.days && <p className="learn-warning">当前快照仅覆盖 {cohorts.days} 天，无法验证所选的 {cohorts.requestedDays} 天。</p>}
    {cohorts.limitReached && <p>已达到本次取样上限，当前窗口统计 {cohorts.coverage.total} 篇。</p>}
    {cohorts.truncated && <p className="learn-warning">取样不完整，本轮仅展示统计。请核对异常记录、补齐数据或缩小验证范围。</p>}
    {!!cohorts.overlaps?.length && <details className="learn-more"><summary>{cohorts.overlaps.length} 组标签的样本完全或部分重合</summary>
      <p>这些特征同时出现，无法分辨各自贡献。</p>
      {cohorts.overlaps.map((group,i) => <details key={i}>
        <summary>{group.partial ? `重合 ${group.count}/${group.total} 篇（${pct(group.ratio)}）` : `完全相同的 ${group.count} 篇`} · {group.values.map(row => `${names[row.dimension]}“${row.value}”`).join('、')}</summary>
        {cohorts.samples.filter(s => group.articleIds.includes(s.id)).map(s => <div key={s.id}>{s.title} · {s.reads} 次</div>)}
      </details>)}
    </details>}
  </div>;
}

export function ForecastScore({ summary, archives = [] }) {
  const m = summary?.metrics;
  if (!m) return null;
  const trend = (title, score) => <details className="learn-more"><summary>{title} · {score.hits}/{score.verified} · {pct(score.accuracy)}</summary>
    {score.trend?.map(row => <div key={row.month + row.basis} className="learn-trend"><span>{row.month} · {row.basis}</span>
      <progress max={row.count} value={row.hits} aria-label="命中篇次"/><b>{row.hits}/{row.count} · {pct(row.accuracy)}</b>
      <small>到期后补绑 {row.late ?? 0} · 绑定时间不明 {row.unknown ?? 0}</small></div>)}
  </details>;
  return <section className="learn-panel" aria-label="预测表现">
    <div className="learn-grid">
      <div><span>首次冻结命中率</span><strong>{pct(m.accuracy)}</strong><small>命中 {m.hits} · 未中 {m.misses} · 其中补绑 {m.late ?? 0}</small></div>
      {m.corrected && <div><span>更正后命中率</span><strong>{pct(m.corrected.accuracy)}</strong><small>命中 {m.corrected.hits} · 未中 {m.corrected.misses} · 暂定 {m.provisional}</small></div>}
      <div><span>当前到期可复核率</span><strong>{pct(m.verificationRate)}</strong><small>有效 {m.corrected?.verified ?? m.verified} / 已关联到期 {m.due}</small></div>
    </div>
    <p>登记 {m.registered} 条 · 当前关联 {m.linked} · 待审核 {m.awaitingReview} · 拒稿 {m.rejected} · 已归档 {m.archived ?? 0}</p>
    {m.invalidBindings > 0 && <p className="learn-warning">有 {m.invalidBindings} 条关联异常，已从当前成绩中排除。请逐条核对投稿和发表时间。</p>}
    {m.conditionIssues > 0 && <p className="learn-warning">有 {m.conditionIssues} 条预测条件无法核验，已暂停计分。原始月报保留首次结果。</p>}
    {m.observationConflicts > 0 && <p className="learn-warning">有 {m.observationConflicts} 条观测冲突，已暂停计分。原始月报保留首次结果。</p>}
    <p>{!m.verified && '暂无可验证结果。'}按到期月份和时点分别统计，满 1 小时容差后冻结。更正和归档仅影响当前成绩。缺少冻结依据的人工结论 {m.unsupportedDecisions} 条。</p>
    {m.orphaned > 0 && <p>另有 {m.orphaned} 条旧记录仅存冻结结果，无法还原原始登记。</p>}
    {trend('原始月报', m)}{m.corrected && trend('更正后月报', m.corrected)}
    {archives.length > 0 && <details className="learn-more"><summary>归档记录 · {archives.length} 条</summary>{archives.map(p => <div key={p.id}>
      <b>{p.claim}</b><p>{time(p.archivedAt)} · {p.archiveReason || '无原因记录'}</p>
      <p>{p.originalResult?.invalidResult ? '首次冻结记录异常，未计分' : p.originalResult ? `首次冻结《${p.originalResult.title || p.originalResult.targetArticleId}》${p.originalResult.actualReads} 次，${p.originalResult.suggestedStatus === 'confirmed' ? '命中' : '未中'}` : '未冻结'}</p>
    </div>)}</details>}
  </section>;
}

export function Brief({ memory, navigate }) {
  if (!memory?.advice) return null;
  const { advice, cohorts, predictionSummary } = memory;
  const { outcomes = [] } = advice;
  const relevant = item => !item.dimension || ['topic','titleStyle'].includes(item.dimension);
  const suggestions = (advice.suggestions || []).filter(relevant);
  const revisit = (advice.revisit || []).filter(relevant);
  const card = row => <article key={`${row.id}/${row.topic}`} className="learn-item">
    <div><span>{row.level}</span>{row.due && <b>已到复核日</b>}</div><strong>{row.claim}</strong><p>{row.action}</p>
    <small>{row.topic || '尚无匹配题材'} · {dateLabel(row.basis)} · {row.overlappingCounters != null && '近 90 天'}支持 {row.support} 轮 · 反对 {row.against} 轮{row.overlappingCounters > 0 && ` · 重叠反例 ${row.overlappingCounters} 条`}</small>
  </article>;
  return <section className="learn-brief" aria-label="写稿建议">
    <header><div><h3>下一篇怎么写{advice.topic && ` · ${advice.topic}`}</h3><p>近 {cohorts.days} 天 · {dateLabel(cohorts.basis)} 全体阅读中位 {cohorts.dimensions.topic.baseline ?? '—'} 次 · {cohorts.basisCount} 篇</p></div></header>
    <TotalNotice basis={cohorts.basis} />
    {cohorts.collectionWarning && <p className="learn-warning">{cohorts.collectionWarning}</p>}
    {cohorts.incompleteList && <p className="learn-warning">所选 {cohorts.requestedDays} 天的文章列表不完整，暂不推荐数据策略。请核对近作或缩小范围。</p>}
    <div className="learn-tasks">{[['predictions',`待关联 ${predictionSummary.unlinkedCount} 条`], ['hypotheses',`待复核假设 ${memory.aiSuggestions.pendingCount} 条`], ['rules',`适用规则 ${memory.standingRules.filter(r=>r.applicable).length} 条`]].map(([id, text]) =>
      <button key={id} type="button" onClick={() => navigate(id)}>{text}<ArrowUpRight size={15}/></button>)}</div>
    {advice.decisions && <>
      <div className="learn-tasks"><button type="button" onClick={()=>navigate('decisions')}>查看决策 · 可执行 {advice.decisions.actions.length} 项<ArrowUpRight size={15}/></button></div>
      {advice.decisions.actions.slice(0,3).map(i=><div key={i.id} className="learn-item"><strong>{i.title}</strong> {i.topic} {i.basis}
        <p>{i.next}</p></div>)}
      {advice.decisions.gaps.map(g=><p key={g}>{g}</p>)}
    </>}
    <h4><CheckCircle2 size={16}/> 有独立样本支持</h4>
    {suggestions.length ? <div className="learn-list">{suggestions.map(card)}</div> : <p>暂无可重复验证的策略。优先在相同选题下试验一个变化，写前登记目标，发表后核对。</p>}
    {revisit.length > 0 && <><h4><History size={16}/> 反例与待验证判断</h4><div className="learn-list">{revisit.map(card)}</div></>}
    {outcomes.length > 0 && <details className="learn-more"><summary>投稿写法与发表结果</summary>
      <p>按投稿核对发表稿，只有明确关联且保留的写法才列出预测结果。两者同时出现不能证明因果。</p>
      {outcomes.map(r => <div key={`${r.id}/${r.topic}`}><strong>{r.topic || '未定题材'} · {r.claim}</strong>
        <p>声明 {r.declared} · 保留 {r.retained} · 已撤销 {r.withdrawn} · 无法确认 {r.unknown}</p>
        <p>{Object.entries(r.windows ?? {}).map(([k,w]) => `${k} ${w.count ? `命中 ${w.hits}/${w.count}` : '暂无关联成绩'}`).join(' · ')}</p>
      </div>)}
    </details>}
    {advice.preferences?.length > 0 && <details className="learn-more"><summary>作者偏好 · {advice.preferences.length} 条</summary><ul>{advice.preferences.map(t=><li key={t}>{t}</li>)}</ul></details>}
  </section>;
}

export function ComparisonEditor({ hypothesis: h, cohorts, busy, save }) {
  const ev = h.cohortEvidence;
  const [operator, setOperator] = useState(ev?.operator || '');
  useEffect(() => setOperator(ev?.operator || ''), [h.id, h.updatedAt, ev?.operator]);
  const choices = cohorts?.taxonomy?.[lists[h.dimension]]?.filter(label => label !== '其他');
  if (!choices || !ev) return null;
  const inclusive = ['gte','lte'].includes(operator);
  const switched = inclusive !== ['gte','lte'].includes(ev.operator);
  const inferred = ev.thresholdSource === 'claim' && !inclusive;
  const confirm = switched && (h.minLift != null || (inclusive && ev.thresholdSource === 'claim'));
  const submit = e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    data.minLift = data.minLift === '' ? null : Number(data.minLift) / 100;
    save(data);
  };
  return <details className="learn-more"><summary>核对比较条件</summary>
    <form className="memory-fields" onSubmit={submit} key={h.updatedAt}>
      <label>主组<select required name="subject" defaultValue={h.subject || ev.value || ''}><option value="">选择主组</option>{choices.map(c => <option key={c}>{c}</option>)}</select></label>
      <label>比较符<select required name="operator" value={operator} onChange={e => setOperator(e.target.value)}><option value="">选择条件</option><option value="gt">高于</option><option value="lt">低于</option><option value="gte">不低于</option><option value="lte">不高于</option></select></label>
      <label>对照组<select required name="reference" defaultValue={h.reference || (ev.referenceMode === 'others' ? 'others' : ev.reference === '全组基准' ? 'baseline' : ev.reference || '')}><option value="">选择对照</option><option value="baseline">全组基准（含主组）</option>{h.dimension !== 'topic' && <option value="others">同题材其他文章（排除主组）</option>}{choices.map(c => <option key={c}>{c}</option>)}</select></label>
      <label>观测时点<select name="basis" defaultValue={h.basis || ''}><option value="">按原文或当前口径</option><option value="24h">24 小时</option><option value="72h">72 小时</option></select></label>
      <label>指标<select name="metric" defaultValue={h.metric || 'reads'}><option value="reads">阅读次数</option><option value="openRate">打开率</option><option value="likes">点赞</option><option value="shares">分享</option><option value="favorites">收藏</option><option value="readers">阅读人数</option></select></label>
      <label>{inclusive ? '允许偏差' : '最小差异'} %<input key={String(inclusive)} type="number" name="minLift" step="any" min="0" max={inclusive ? 100 : 500}
        required={confirm} placeholder={confirm ? '请重新确认' : inferred ? `原文 ${Number((ev.threshold * 100).toFixed(8))}%` : `默认 ${inclusive ? 0 : 10}%`}
        defaultValue={switched || h.minLift == null ? '' : Number((h.minLift * 100).toFixed(8))} /></label>
      <div>{confirm ? '比较方式已变化，请重新填写百分比。' : inclusive ? '允许相等。填 0 表示不允许偏差。' : '留空时优先采用原文的单一百分比，未指定时至少相差 10%。'}目前仅能核验阅读次数。</div>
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
      <option value="">选择复盘版本</option>{reviews.map((r,i) => <option value={r.id} key={r.id}>第 {reviews.length - i} 版 · {time(r.createdAt)} · {r.invalid ? '记录异常' : `${r.snapshot?.count ?? '未知'} 篇`}{r.invalidEvidence && ' · 部分证据异常'}{r.snapshot?.truncated && ' · 取样不完整'}</option>)}
    </select>}
    {error && <p role="alert">{error}</p>}
    {current && <><pre>{current.markdown}</pre>
      {current.invalid || reviews.find(r => r.id === current.id)?.invalid ? <p className="learn-warning">这份复盘有内容无法核验，仅展示原文。</p> : <>
      {current.snapshot?.incompleteBases?.length > 0 && <p className="learn-warning">{current.snapshot.incompleteBases.map(dateLabel).join('、')} 取样不完整，已排除对应时点的判断。</p>}
      {(current.snapshot?.incompleteList ?? current.snapshot?.truncated) && <p className="learn-warning">复盘时文章列表不完整，此轮不参与策略验证。</p>}
      {(current.invalidEvidence || reviews.find(r => r.id === current.id)?.invalidEvidence) && <p className="learn-warning">此轮部分证据无法核验，已从策略判断中排除。</p>}
      {Object.entries(current.samples ?? {}).map(([key, rows]) => <details key={key}><summary>{dateLabel(key)} · 当时样本 {rows.length} 篇</summary>
        {rows.map(s => <div key={s.id || s.title}>{s.title} · {s.reads} 次 · {s.tags?.topic || '未分类'} · {s.tags?.framework || '未标框架'} · {time(s.capturedAt)}</div>)}
      </details>)}
      {current.evidence?.map(row => <details key={`${row.id}/${row.topic}`}><summary>{row.claim} · {row.topic || '未分题材'} · {dateLabel(row.basis)} · {({ supported:'本轮支持', rejected:'本轮反对', pending:'待验证' })[row.verdict]}</summary>
        <p>{row.reason || `${row.value} ${row.medianReads} 次 / ${row.reference} ${row.baseline} 次`}</p>
        {row.readings?.map(s => <div key={s.id}>{[row.articleIds?.includes(s.id) && '主组', row.referenceArticleIds?.includes(s.id) && '对照'].filter(Boolean).join('及') || '组别待核对'} · {current.samples?.[row.basis]?.find(a=>a.id === s.id)?.title || s.id} · {s.reads} 次 · {time(s.capturedAt)}</div>)}
      </details>)}
      {current.wording?.items?.map((w,i) => <p key={i}>{w.point} · {w.verification}</p>)}
      {current.wording?.apply && <p>{current.wording.apply}</p>}</>}</>}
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
    <p>{Object.entries(feature.sources ?? {}).map(([k,v]) => `${names[k]}（${origins[v] || v}）`).join('、')}</p>
    {error && <p role="alert">{error}</p>}
    {detail && <>{Object.entries(detail.observations).map(([key,s]) => <div key={key}>{key} · {s ? `${s.value} 次 · ${time(s.capturedAt)} · ${s.precise ? '精确' : '近似'}` : detail.issues?.[key] || '暂无观测'}</div>)}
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
