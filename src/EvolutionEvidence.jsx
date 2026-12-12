import React, { useState } from 'react';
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
      <small>{row.ageHours != null ? `发布后 ${row.ageHours} 小时` : '累计'}</small>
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
      {ev.matchedLift != null && <b>同类选题 {signed(ev.matchedLift)}</b>}
      {!accepted && ev.suggestedStatus !== 'pending' && onAccept &&
        <button type="button" disabled={busy} onClick={() => onAccept(ev.suggestedStatus)}>采纳建议</button>}
    </div>
    <div className="memory-comparison">
      <span>{groupCaption(ev.value, ev.count, ev.medianReads)}</span>
      <span>对照　{groupCaption(ev.reference, ev.referenceCount, ev.baseline)}</span>
    </div>
    {ev.reason && <p>{ev.reason}</p>}
    {ev.matchedTopics?.map(row => <small key={row.topic}>{row.topic} · 主组 {row.count} 篇 / 中位 {row.medianReads} 次 · 对照 {row.referenceCount} 篇 / 中位 {row.baseline} 次 · {row.usable ? '可比' : '仅供参考'}</small>)}
    {track && <div className={track.conflict || track.stale ? 'learn-warning' : 'memory-note'}>{track.level} · 独立复盘支持 {track.support} 轮，反对 {track.against} 轮{track.due ? ' · 已到复核日' : ''}
      {accepted && (track.conflict || !ev.reliable || track.stale) ? ' · 历史判断保留，当前需复核' : ''}</div>}
    <SampleList ids={ev.articleIds} cohorts={samples} summary="主组文章" />
    <SampleList ids={ev.referenceArticleIds} cohorts={samples} summary="对照文章" />
  </div>;
}

export function PredictionEvidence({ prediction, items, cohorts, busy, onLink, onAccept, api }) {
  const [chosen, setChosen] = useState(null);
  const [extra, setExtra] = useState([]);
  const [changes, setChanges] = useState(null);
  const ev = prediction.evaluation;
  if (!ev || ev.scope !== 'article') return <GroupEvidence evidence={ev} cohorts={cohorts} status={prediction.status} onAccept={onAccept} busy={busy} />;
  const submission = prediction.submission;
  const eligible = item => item.id && Number.isFinite(Date.parse(item.publishedAt))
    && (!prediction.createdAt || Date.parse(item.publishedAt) >= Date.parse(prediction.createdAt))
    && (!submission?.uploadedAt || Date.parse(item.publishedAt) >= Date.parse(submission.uploadedAt));
  const available = [...new Map([...items, ...extra].filter(eligible).map(item => [item.id, item])).values()];
  const selected = chosen ?? prediction.targetArticleId ?? '';
  const pending = prediction.status === 'pending' && (!submission || submission.status === 'uploaded');
  const frozen = !pending && !ev.targetArticleId;
  const baselineTitle = ev.baselineSource === 'claim' ? '原文基准' : ev.baselineSource === 'manual' ? '指定基准' : '登记基准';
  return <div className="memory-evidence">
    <div className="memory-evidence-line">
      <strong>{submission?.status === 'rejected' ? '已拒稿' : submission?.status === 'pending' ? '待审核' : pending ? !ev.targetArticleId ? '待关联' : label[ev.suggestedStatus] : '已记录结果'}</strong>
      <span>{basisName(ev.basis)} · {baselineTitle} {ev.baseline ?? '—'}</span>
      {ev.threshold != null && ev.threshold >= 0 && <b>目标 {ev.direction < 0 ? '≤' : '≥'} {ev.threshold} 次</b>}
    </div>
    {submission && <div>投稿《{submission.title}》 · {submission.edited ? '已改稿' : '原稿'}{submission.titleChanged ? ' · 已改标题' : ''} · 采用 {submission.hypothesisIds.length} 条假设</div>}
    {submission?.candidateIds?.length > 0 && <p>有 {submission.candidateIds.length} 篇同名候选。请核对发布时间，确认后关联同一投稿的所有预测。</p>}
    {ev.title && <div>《{ev.title}》</div>}
    {ev.frozenAt && <small>已保存到期观测 · {formatDate(ev.capturedAt)} · {label[ev.suggestedStatus]}</small>}
    {prediction.status !== 'pending' && ev.reliable && ev.suggestedStatus !== prediction.status && <p className="learn-warning">人工判定与快照结果不同，命中率按快照计算。</p>}
    {ev.actualReads != null && <p>发布后 {ev.ageHours} 小时采到 {ev.actualReads} 次，较基准 {signed(ev.lift)}。</p>}
    {frozen && prediction.status !== 'pending' ? <p>历史记录未关联文章，保留已确认的结果。</p> : ev.reason && (ev.targetArticleId || !pending) && <p>{ev.reason}{ev.dueAt && !ev.capturedAt ? ` 目标时间 ${formatDate(ev.dueAt)}（北京）。` : ''}</p>}
    {pending && !ev.targetArticleId && !(ev.baseline > 0) && <p>原记录没有可用的登记基准，需人工复核。</p>}
    {pending && <div className="memory-link">
      <select aria-label="选择预测对应的文章" disabled={busy} value={selected} onChange={event => setChosen(event.target.value)}>
        <option value="">{available.length ? '选择登记后发布的文章' : '近作中暂无符合时间的文章'}</option>
        {prediction.targetArticleId && !available.some(row => row.id === prediction.targetArticleId) &&
          <option value={prediction.targetArticleId}>{ev.title || '已关联的历史文章'}</option>}
        {available.map(item => <option key={item.id} value={item.id}>{submission?.candidateIds.includes(item.id) ? '同名候选 · ' : ''}{formatDate(item.publishedAt)} · {item.title}</option>)}
      </select>
      <button type="button" disabled={busy || selected === (prediction.targetArticleId || '') || (selected && !available.some(row => row.id === selected))}
        onClick={async () => { await onLink(selected); setChosen(null); }}>{selected ? '关联文章' : prediction.targetArticleId ? '解除关联' : '关联文章'}</button>
      {selected === prediction.targetArticleId && ev.suggestedStatus !== 'pending' && <button type="button" disabled={busy} onClick={() => onAccept(ev.suggestedStatus)}>采纳建议</button>}
    </div>}
    {pending && api && <HistorySearch api={api} onResults={rows => { setExtra(rows); setChosen(null); return rows.filter(eligible).length; }} />}
    {api && <details className="learn-more" onToggle={async e => {
      if (e.currentTarget.open) {
        try { setChanges((await api(`/wechat/evolution/predictions/${encodeURIComponent(prediction.id)}/changes`)).changes); }
        catch { setChanges([]); }
      }
    }}><summary>登记基准与变更记录</summary>
      <div>写作任务 {submission?.taskId || prediction.taskId} · 登记于 {formatDate(prediction.createdAt)}</div>
      {prediction.baselineSamples?.map(s => <div key={s.id}>{s.id} · {s.reads} 次 · {formatDate(s.capturedAt)}</div>)}
      {!prediction.baselineSamples?.length && <p>没有保存基准样本。</p>}
      {changes?.map((row,i) => <div key={i}>{formatDate(row.at)} · {row.actor === 'agent' ? 'AI' : '人工'} · {row.targetArticleId || '未关联'} · {({ pending:'待验证', confirmed:'命中', missed:'未中' })[row.status]} {row.reason}</div>)}
    </details>}
  </div>;
}

export function PredictionTarget({ prediction }) {
  const { direction } = prediction.evaluation ?? {};
  return <span>{direction === -1 ? '预期下降' : direction === 1 ? '预期提升' : '预期幅度'} {Number(((prediction.expectedLift ?? 0.2) * 100).toFixed(1))}%</span>;
}

export function PredictionActions({ prediction, busy, resolve, remove }) {
  const [reason, setReason] = useState('');
  const waiting = prediction.submission && prediction.submission.status !== 'uploaded';
  const manually = status => resolve(prediction, status, reason.trim());
  return <details className="learn-more"><summary>人工复核与更正</summary>
    <div className="memory-evidence">
      <p>人工结论单独记录，不改变按快照计算的命中率。修改已确认的关联前，先退回待验证。</p>
      <div className="memory-link">
        <input aria-label="复核依据" placeholder="填写核对依据或更正原因" value={reason} onChange={e => setReason(e.target.value)} maxLength={240} />
        {!waiting && prediction.status !== 'confirmed' && <button type="button" disabled={busy || !reason.trim()} onClick={() => manually('confirmed')}>标记命中</button>}
        {!waiting && prediction.status !== 'missed' && <button type="button" disabled={busy || !reason.trim()} onClick={() => manually('missed')}>标记未中</button>}
        {prediction.status !== 'pending' && <button type="button" disabled={busy || !reason.trim()} onClick={() => manually('pending')}>退回待验证</button>}
        <button type="button" disabled={busy} onClick={() => { if (window.confirm('确定删除该条预测？该条记录将从统计中移除。')) remove(prediction.id); }}>删除预测</button>
      </div>
    </div>
  </details>;
}

export function RuleEvidence({ rule }) {
  if (rule.promotedBy !== 'agent') return null;
  const ev = rule.evidence;
  if (ev?.rejectionId) return <small>已核对拒稿 · {ev.reason}</small>;
  if (ev?.hypothesisId) return <small>提议时 · {ev.level} · 独立样本 {ev.rounds.length} 轮</small>;
  return <small>没有可回查的拒稿或独立复盘依据</small>;
}

export function ReviewContext({ comparison }) {
  if (!comparison?.current) return null;
  const describe = row => `${row.days ? `近 ${row.days} 天 · ` : ''}${basisName(row.basis)} · ${row.count} 篇 · 阅读中位数 ${row.baseline ?? '—'}`;
  return <aside className="memory-evidence" aria-label="复盘基准对照">
    <strong>{comparison.changed ? '复盘后样本或基准已变化' : '复盘基准'}</strong>
    <div className="memory-comparison">
      <span>复盘时　{comparison.previous ? describe(comparison.previous) : '未记录'}</span>
      <span>当前　{describe(comparison.current)}</span>
    </div>
    {comparison.changed && <p>下方保留原复盘。判断新选题时，请核对本轮分组和样本。</p>}
  </aside>;
}
