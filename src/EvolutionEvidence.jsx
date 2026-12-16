import React, { useEffect, useState } from 'react';
import { uploadMinuteOverlap } from './wechat-range.js';
import { formatDate } from './lib/format-date.js';
import { HistorySearch } from './EvolutionLearning.jsx';
import './evolution-evidence.css';

const dimensions = [
  ['topic', '选题', 'topics'], ['framework', '框架', 'frameworks'],
  ['angle', '角度', 'angles'], ['opening', '开篇', 'openings'],
  ['ending', '结尾', 'endings'], ['titleStyle', '标题句式', 'titleStyles'],
  ['visual', '配图', 'visuals'], ['emphasis', '强调', 'emphases'],
];
const label = { supported: '支持', rejected: '否定', confirmed: '达到目标', missed: '未达目标', pending: '待复核' };
const basisName = basis => ({ '24h': '24 小时', '72h': '72 小时', total: '累计' })[basis] || '—';
const signed = value => `${value > 0 ? '+' : ''}${Number((value * 100).toFixed(1))}%`;
const groupCaption = (name, count, median) => `${name || '未识别'} · ${count ?? 0} 篇 · 中位 ${median ?? '—'}`;

export function decisionAction(decision) {
  if (decision.overridden) return '已撤回';
  if (decision.canOverride) return decision.action === 'proposed' ? '提议待确认' : '自动生效';
  return { proposed:'历史提议', auto_active:'历史决定', confirmed:'人工确认', override:'撤回记录' }[decision.action] || decision.action;
}

export function confirmOverride(decisions, id) {
  const decision = decisions.find(d => d.id === id && d.canOverride);
  if (!decision) return false;
  const action = decision.action === 'proposed' ? '删除这条待确认的提议' : '停用这条自动生效的规则';
  return window.confirm(`确认${action}？\n${decision.target.label}`);
}

export function RecordWarning({ skipped = {} }) {
  const sections = { hypotheses:'假设', predictions:'预测', archive:'归档', results:'冻结结果', reviews:'复盘', rules:'写作规则',
    decisions:'决策', features:'特征', published:'近作', context:'复盘基准' };
  const affected = Object.entries(skipped).filter(([, count]) => count > 0);
  if (!affected.length) return null;
  return <p className="learn-warning" role="status">部分记录无法核验，已保留原始数据并跳过异常内容。{affected.map(([k,n]) => `${sections[k] || k} ${n} 条`).join('、')}。</p>;
}

export function FeatureEditor({ feature, taxonomy, busy, onSave, onCancel }) {
  // 只提交修改过的字段，选择自动识别可撤回单个字段的覆盖。
  const [patch, setPatch] = useState({});
  return <div className="memory-fields">
    {dimensions.map(([key, title, list]) => {
      const fixed = feature.overriddenFields?.includes(key) ? feature[key] : '';
      const value = Object.hasOwn(patch, key) ? patch[key] || '' : fixed;
      return <label key={key}>{title}
        <select disabled={busy} aria-label={title} value={value} onChange={event => {
          const next = { ...patch, [key]: event.target.value || null };
          if (event.target.value === fixed) delete next[key];
          setPatch(next);
        }}>
          <option value="">自动 · {feature.inferred?.[key] || '未标注'}</option>
          {[...new Set([...(taxonomy?.[list] ?? []), '待定', fixed].filter(Boolean))].map(option => <option key={option}>{option}</option>)}
        </select>
      </label>;
    })}
    <div>
      <button type="button" disabled={busy || !Object.keys(patch).length} onClick={() => onSave(patch)}>保存标签</button>
      <button type="button" disabled={busy} onClick={onCancel}>取消</button>
    </div>
  </div>;
}

export function SampleList({ ids = [], cohorts, summary }) {
  const selected = new Set(ids);
  const samples = (cohorts?.samples ?? []).filter(row => selected.has(row.id));
  if (!samples.length) return null;
  return <details className="memory-samples">
    <summary>{summary} · {samples.length} 篇</summary>
    <ul>{samples.map(row => <li key={row.id}>
      <span>{row.title}</span><b>{row.reads} 次</b>
      <small>{row.ageHours != null ? `发布后 ${row.ageHours} 小时 · ${formatDate(row.capturedAt)}` : '累计'}</small>
    </li>)}</ul>
  </details>;
}

export function GroupEvidence({ evidence, cohorts, status, onAccept, busy, track, samplesByBasis }) {
  const ev = evidence;
  if (!ev) return <p className="memory-note">暂无可比的分组。</p>;
  const accepted = status !== 'pending';
  const samples = { samples: samplesByBasis?.[ev.basis] ?? cohorts?.samples };
  return <div className="memory-evidence">
    <div className="memory-evidence-line">
      <strong>{accepted ? '当前数据' : label[ev.suggestedStatus]}</strong>
      <span>{basisName(ev.basis)}阅读次数</span>
      {ev.lift != null && ev.reliable && <b>整体 {signed(ev.lift)}</b>}
      {ev.matchedTopics?.length > 0 && <span>按同题材分别判定</span>}
      {!accepted && ev.suggestedStatus !== 'pending' && onAccept &&
        <button type="button" disabled={busy} onClick={() => onAccept(ev.suggestedStatus)}>采纳建议</button>}
    </div>
    <div className="memory-comparison">
      <span>{groupCaption(ev.value, ev.count, ev.medianReads)}</span>
      <span>对照　{groupCaption(ev.reference, ev.referenceCount, ev.baseline)}</span>
    </div>
    {ev.reason && <p>{ev.reason}</p>}
    {(ev.matchedTopics?.length ? ev.matchedTopics : ev.distribution ? [ev] : []).map(row => <details className="learn-more" key={row.topic || 'all'}>
      <summary>{row.topic || ev.value} · {row === ev && ev.blocker === 'match' ? '仅列整体分布，无法归因' : row.usable === false ? '缺少可比样本' : label[row.roundVerdict] || '待复核'} · {row.medianReads} 对 {row.baseline} 次
        {row.difference != null && `（差 ${row.difference > 0 ? '+' : ''}${row.difference} 次${row.lift == null ? '' : `，${signed(row.lift)}`}）`}</summary>
      <div>主组 {row.count} 篇 · {row.distribution?.subject?.join('、') ?? '—'} 次</div>
      <div>{ev.reference}{ev.referenceMode === 'baseline' && '（含主组）'} {row.referenceCount} 篇 · {row.distribution?.reference?.join('、') ?? '—'} 次</div>
      {row.sensitiveIds?.length ? <SampleList ids={row.sensitiveIds} cohorts={samples} summary="移除其中任一篇会改变结论" /> : row.sensitiveIds && row.usable !== false && ev.blocker !== 'match' && <small>逐篇移除后，比较结果不变。</small>}
      {row.topic && <><SampleList ids={row.articleIds} cohorts={samples} summary="本题材主组" /><SampleList ids={row.referenceArticleIds} cohorts={samples} summary="实际对照" /></>}
    </details>)}
    {(track?.topics?.length ? track.topics : track ? [track] : []).map(t => <div key={t.topic} className={t.conflict || t.stale || t.level === '出现反例' ? 'learn-warning' : 'memory-note'}>
      {t.topic && `${t.topic} · `}{t.level} · <RoundCount track={t} />{t.due ? ' · 已到复核日' : ''}
      {accepted && (t.conflict || t.verdict === 'pending' || t.stale || t.sensitive || t.level === '出现反例') ? ' · 历史判断保留，当前需复核' : ''}
      {t.stale && <div>剔除超过 90 天的读数后，剩余样本不足以形成独立结论。</div>}
      <RoundList title="近 90 天有效证据" rounds={t.activeRounds} counters={t.activeCounters} />
      <RoundList title={`完整历史 · 支持 ${t.support} 轮，反对 ${t.against} 轮`} rounds={t.rounds} counters={t.counters} />
    </div>)}
    <SampleList ids={ev.articleIds} cohorts={samples} summary="主组文章" />
    <SampleList ids={ev.referenceArticleIds} cohorts={samples} summary="对照文章" />
  </div>;
}

export function PredictionEvidence({ prediction, items, cohorts, busy, onLink, onAccept, api }) {
  const [chosen, setChosen] = useState(null);
  const [extra, setExtra] = useState([]);
  const [changes, setChanges] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (!expanded || !api) return;
    const controller = new AbortController();
    setFailed(false);
    setChanges(null);
    api(`/wechat/evolution/predictions/${encodeURIComponent(prediction.id)}/changes`, { signal: controller.signal }).then(data => {
      if (!Array.isArray(data?.changes)) throw new Error('记录格式异常');
      if (!controller.signal.aborted) setChanges(data.changes);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [api, expanded, prediction.id, prediction.updatedAt, prediction.targetArticleId, prediction.status, retry]);
  const ev = prediction.evaluation;
  if (!ev || ev.scope !== 'article') return <GroupEvidence evidence={ev} cohorts={cohorts} status={prediction.status} onAccept={onAccept} busy={busy} />;
  const submission = prediction.submission;
  const eligible = item => item.id && Number.isFinite(Date.parse(item.publishedAt))
    && (!prediction.createdAt || Date.parse(item.publishedAt) >= Date.parse(prediction.createdAt))
    && (!submission?.uploadedAt || Date.parse(item.publishedAt) >= Date.parse(submission.uploadedAt) || uploadMinuteOverlap(item.publishedAt,submission.uploadedAt));
  const available = [...new Map([...items, ...extra].filter(eligible).map(item => [item.id, item])).values()];
  const selected = chosen ?? prediction.targetArticleId ?? '';
  const correcting = Boolean((prediction.hadBinding || prediction.targetArticleId) && selected !== prediction.targetArticleId);
  const overlap = selected !== prediction.targetArticleId && uploadMinuteOverlap(available.find(i => i.id === selected)?.publishedAt, submission?.uploadedAt);
  const original = prediction.originalResult;
  const conditionIssue = ev.blocker === 'condition';
  const pending = !conditionIssue && !ev.submissionConflict && prediction.status === 'pending' && (!submission || submission.status === 'uploaded');
  const unlinkOnly = !pending && prediction.status === 'pending' && prediction.targetArticleId;
  const frozen = !pending && !ev.targetArticleId;
  const baselineTitle = ev.baselineSource === 'claim' ? '原文基准' : ev.baselineSource === 'manual' ? '指定基准' : '登记基准';
  return <div className="memory-evidence">
    <div className="memory-evidence-line">
      <strong>{ev.invalidBinding ? '关联待核对' : conditionIssue ? '条件待核对' : ev.observationConflict ? '观测待核对' : submission?.status === 'rejected' ? '已拒稿' : submission?.status === 'pending' ? '待审核' : ev.provisional ? '暂定，尚未计分' : pending ? !ev.targetArticleId ? '待关联' : label[ev.suggestedStatus] : '已记录结果'}</strong>
      <span>{basisName(ev.basis)} · {baselineTitle} {ev.baseline ?? '—'}</span>
      {ev.threshold != null && ev.threshold >= 0 && <b>目标 {ev.direction < 0 ? '≤' : '≥'} {ev.threshold} 次</b>}
    </div>
    {submission && <div>投稿《{submission.title}》 · {submission.edited ? '已改稿' : '原稿'}{submission.titleChanged ? ' · 已改标题' : ''} · 声明采用 {submission.hypothesisIds?.length ?? 0} 条假设 · {submission.hypothesisId ? '本预测已指定假设' : '本预测未指定假设'}</div>}
    {submission?.originalTitle && submission.titleChanged && <div>原投稿标题《{submission.originalTitle}》</div>}
    {pending && submission?.candidateIds?.length > 0 && <p>有 {submission.candidateIds.length} 篇同名候选。请核对发布时间，确认后同步同一投稿中可关联的预测。</p>}
    {ev.title && <div>《{ev.title}》</div>}
    {ev.binding && <small>{({ late: '到期后补绑', before: '到期前关联', unknown: '关联时间不明' })[ev.binding]}{ev.boundAt && ` · ${formatDate(ev.boundAt)}`}</small>}
    {ev.frozenAt && <small>已保存到期观测 · {formatDate(ev.capturedAt)} · {ev.reliable ? label[ev.suggestedStatus] : '暂不计分'}</small>}
    {original?.invalidResult ? <p className="learn-warning">首次冻结记录异常，原始月报暂不计分。</p> : original && <p>首次冻结《{original.title || original.targetArticleId}》{original.actualReads} 次 · {label[original.suggestedStatus]} · {formatDate(original.frozenAt)}。原始月报保留这次结果。</p>}
    {prediction.status !== 'pending' && <p>人工判定为{label[prediction.status]}。{ev.reliable && ev.suggestedStatus !== prediction.status ? '与快照结果不同，命中率按快照计算。' : !ev.reliable ? '人工判定不计入命中率。' : ''}</p>}
    {ev.actualReads != null && ev.reliable && <p>发布后 {ev.ageHours} 小时采到 {ev.actualReads} 次，较基准 {signed(ev.lift)}。</p>}
    {ev.invalidBinding || conditionIssue || ev.observationConflict ? <p className="learn-warning">{ev.reason}{conditionIssue && '请人工复核或归档，下一篇另行登记。'}</p> : frozen && prediction.status !== 'pending' ? <p>历史记录未关联文章，保留已确认的结果。</p> : ev.reason && (ev.targetArticleId || !pending) && <p>{ev.reason}{ev.dueAt && !ev.capturedAt ? ` 目标时间 ${formatDate(ev.dueAt)}（北京）。` : ''}</p>}
    {pending && !ev.targetArticleId && !(ev.baseline > 0) && !ev.invalidBinding && <p className="learn-warning">登记时没有有效基准，关联文章后也无法自动计分。基准不能事后补写，请人工复核。</p>}
    {(pending || unlinkOnly) && <div className="memory-link">
      <select aria-label="选择预测对应的文章" disabled={busy} value={selected} onChange={event => setChosen(event.target.value)}>
        <option value="">{unlinkOnly ? '解除原有关联' : available.length ? '选择登记后发布的文章' : '近作中暂无符合时间的文章'}</option>
        {prediction.targetArticleId && (unlinkOnly || !available.some(row => row.id === prediction.targetArticleId)) &&
          <option value={prediction.targetArticleId}>{ev.title || '已关联的历史文章'}</option>}
        {pending && available.map(item => <option key={item.id} value={item.id}>{submission?.candidateIds?.includes(item.id) ? '同名候选 · ' : ''}{formatDate(item.publishedAt)} · {item.title}</option>)}
      </select>
      {overlap && <p className="learn-warning">发表与上传在同一分钟。请确认上传先于发表，核对链接并填写依据。</p>}
      {(correcting || overlap) && <input aria-label="关联更正原因" disabled={busy} placeholder={conditionIssue || ev.submissionConflict ? '填写原因，仅解除本条关联' : '填写更正原因，同稿可关联的预测一并更新'} maxLength={240} value={reason} onChange={e => setReason(e.target.value)} />}
      <button type="button" disabled={busy || ((correcting || overlap) && !reason.trim()) || selected === (prediction.targetArticleId || '') || (selected && (!pending || !available.some(row => row.id === selected)))}
        onClick={async () => { if (await onLink(selected, reason.trim())) { setChosen(null); setReason(''); } }}>{selected ? '关联文章' : prediction.targetArticleId ? '解除关联' : '关联文章'}</button>
      {pending && selected === prediction.targetArticleId && ev.frozenAt && ev.reliable && ev.suggestedStatus !== 'pending' && <button type="button" disabled={busy} onClick={() => onAccept(ev.suggestedStatus)}>采纳建议</button>}
    </div>}
    {pending && api && <HistorySearch api={api} onResults={rows => { setExtra(rows); setChosen(null); return rows.filter(eligible).length; }} />}
    {api && <details className="learn-more" onToggle={e => setExpanded(e.currentTarget.open)}><summary>登记基准与变更记录</summary>
      <div>写作任务 {submission?.taskId || prediction.taskId} · 登记于 {formatDate(prediction.createdAt)}</div>
      {prediction.baselineSamples?.map(s => <div key={s.id}>{s.id} · {s.reads} 次 · {formatDate(s.capturedAt)}</div>)}
      {!prediction.baselineSamples?.length && <p>没有保存基准样本。</p>}
      {failed ? <p role="alert">变更记录加载失败。<button type="button" onClick={() => setRetry(n => n + 1)}>重试加载记录</button></p> : !changes ? <p>正在读取变更记录…</p> : !changes.length && <p>暂无变更记录。</p>}
      {changes?.map((row,i) => row.invalid ? <div key={i}>{formatDate(row.at)} · 记录异常，无法核验</div> : <div key={i}>{formatDate(row.at)} · {row.actor === 'agent' ? 'AI' : '人工'} · {row.previous || '未关联'} → {row.targetArticleId || '未关联'} · {({ pending:'待验证', confirmed:'命中', missed:'未中' })[row.status]} {row.reason}</div>)}
    </details>}
  </div>;
}

export function predictionStatus({ status, evaluation: ev, submission }) {
  if (ev?.observationConflict || ev?.invalidBinding || (ev?.scope === 'article' && ev.blocker === 'condition')) return '暂停计分';
  if (submission?.status === 'rejected') return '已拒稿';
  if (submission?.status === 'pending') return '待审核';
  if (ev?.scope === 'article') return ev.frozenAt && ev.reliable ? ev.suggestedStatus : 'pending';
  return status || 'pending';
}

export function PredictionTarget({ prediction }) {
  const { direction } = prediction.evaluation ?? {};
  if (prediction.ruleVersion === 2) return <span>{({ gt:'高于', gte:'不低于', lt:'低于', lte:'不高于' })[prediction.operator] || '方向待核对'}基准{prediction.expectedLift > 0 && ` · 幅度 ${Number((prediction.expectedLift * 100).toFixed(2))}%`}</span>;
  return <span>{direction === -1 ? '预期下降' : direction === 1 ? '预期提升' : '预期幅度'} {Number(((prediction.expectedLift ?? 0.2) * 100).toFixed(1))}%</span>;
}

export function PredictionActions({ prediction, busy, resolve, remove }) {
  const [reason, setReason] = useState('');
  // 跟随已保存的结果清空。失败重试保留本次输入，采纳建议或更正关联也不能沿用旧依据。
  useEffect(() => { setReason(''); }, [prediction.id, prediction.status, prediction.targetArticleId]);
  const waiting = prediction.evaluation?.submissionConflict || (prediction.submission && prediction.submission.status !== 'uploaded');
  const manually = status => resolve(prediction, status, reason.trim());
  return <details className="learn-more"><summary>人工复核与更正</summary>
    <div className="memory-evidence">
      <p>人工结论单独记录，不改变按快照计算的命中率。修改已确认的关联前，先退回待验证。</p>
      <div className="memory-link">
        <input aria-label="复核依据" disabled={busy} placeholder="填写核对依据或更正原因" value={reason} onChange={e => setReason(e.target.value)} maxLength={240} />
        {!waiting && prediction.status !== 'confirmed' && <button type="button" disabled={busy || !reason.trim()} onClick={() => manually('confirmed')}>标记命中</button>}
        {!waiting && prediction.status !== 'missed' && <button type="button" disabled={busy || !reason.trim()} onClick={() => manually('missed')}>标记未中</button>}
        {prediction.status !== 'pending' && <button type="button" disabled={busy || !reason.trim()} onClick={() => manually('pending')}>退回待验证</button>}
        <button type="button" disabled={busy || (prediction.basis && !reason.trim())} onClick={() => { if (window.confirm('归档这条预测？首次冻结结果仍保留在原始月报中。')) remove(prediction.id, reason.trim()); }}>归档预测</button>
      </div>
    </div>
  </details>;
}

function RoundCount({ track }) {
  if (track.activeSupport == null) return <>历史支持 {track.support} 轮，反对 {track.against} 轮</>;
  return <>近 90 天支持 {track.activeSupport} 轮，反对 {track.activeAgainst} 轮{track.activeCounters?.length > 0 && `，另有重叠反例 ${track.activeCounters.length} 条`}</>;
}

function RoundList({ title, rounds, counters }) {
  if (!rounds?.length && !counters?.length) return null;
  return <details><summary>{title}</summary>
    {rounds?.map(r => <div key={r.batchId || r.id}>{formatDate(r.observedAt)} · {r.verdict === 'supported' ? '支持' : '反对'} · 主组 {r.articleIds?.length ?? '—'} 篇 / 对照 {r.referenceArticleIds?.length ?? '—'} 篇{r.sensitive && ' · 受单篇影响'}</div>)}
    {counters?.map(r => <div key={r.id}>{formatDate(r.observedAt)} · 重叠反例，未另计一轮</div>)}
  </details>;
}

export function RuleEvidence({ rule }) {
  if (rule.kind === 'preference') return <small>作者偏好</small>;
  const ev = rule.evidence;
  const current = rule.currentEvidence;
  return <small>{ev?.hypothesisId ? `提议时 · ${ev.topic || '未限定题材'} · ${ev.level} · 独立样本 ${ev.rounds?.length ?? 0} 轮` : ev?.rejectionId ? `已核对拒稿 · ${ev.reason}` : '没有可回查的原始证据'}
    {rule.days && rule.basis && `　验证范围 · 近 ${rule.days} 天 · ${basisName(rule.basis)}`}
    {ev?.confirmed && `　确认时 · ${formatDate(ev.confirmed.at)} · ${ev.confirmed.topic} · ${ev.confirmed.rounds?.length ?? 0} 轮`}
    {current && <>　当前 · {current.topic} · {current.level} · <RoundCount track={current} /></>}
    {rule.reviewReason && `　${rule.reviewReason}`}</small>;
}

export function RuleOptions({ rule, hypotheses, cohorts, patch, busy, className }) {
  const [topic, setTopic] = useState('');
  const h = hypotheses.find(h => h.id === rule.evidence?.hypothesisId);
  const options = h?.status !== 'rejected' && h?.track?.topics?.filter(t => t.repeated) || [];
  const status = rule.decisionStatus ?? rule.status;
  const save = (values, msg) => patch(rule.id, { ...values, status: 'active' }, msg);
  return <>
    {rule.kind !== 'preference' && <button type="button" className={className} disabled={busy} onClick={() => {
      if (window.confirm('作为作者偏好后，这条要求会适用于所有题材，且不会因阅读数据变化而暂停。确认转换？')) save({ preference: true }, '已设为作者偏好');
    }}>设为作者偏好</button>}
    {options.length > 0 && <><select aria-label="适用题材" value={topic} onChange={e => setTopic(e.target.value)}>
      <option value="">选择适用题材</option>{options.map(t => <option key={t.topic}>{t.topic}</option>)}</select>
      <button type="button" className={className} disabled={busy || !options.some(t => t.topic === topic)} onClick={() => save({ topic, days: cohorts.days, basis: h.cohortEvidence.basis }, '已按当前假设限定题材')}>确认题材</button></>}
    {status === 'proposed' && rule.kind === 'preference' && <button type="button" className={className} disabled={busy} onClick={() => save({}, '已确认作者偏好')}>确认偏好</button>}
    {['active','review'].includes(status) && <button type="button" className={className} disabled={busy} onClick={() => patch(rule.id, { status: 'disabled' }, '已停用')}>停用</button>}
    {status === 'disabled' && <button type="button" className={className} disabled={busy} onClick={() => save({}, '已重新核对适用条件')}>重新启用</button>}
  </>;
}

export function ReviewContext({ comparison }) {
  if (!comparison?.current) return null;
  const describe = row => `${row.days ? `近 ${row.days} 天 · ` : ''}${basisName(row.basis)} · ${row.count} 篇 · 阅读中位数 ${row.baseline ?? '—'}${row.truncated ? ' · 取样不完整' : ''}`;
  return <aside className="memory-evidence" aria-label="复盘基准对照">
    <strong>{comparison.scopeChanged ? '查看范围与复盘时不同' : comparison.changed ? '复盘后样本或基准已变化' : '复盘基准'}</strong>
    <div className="memory-comparison">
      <span>复盘时　{comparison.previous ? describe(comparison.previous) : '未记录'}</span>
      <span>当前　{describe(comparison.current)}</span>
    </div>
    {comparison.changedBases?.length > 0 && <p>{comparison.changedBases.map(basisName).join('、')} 的样本或标签发生变化。</p>}
    {comparison.changed && <p>下方保留原复盘。判断新选题时，请核对本轮分组和样本。</p>}
  </aside>;
}
