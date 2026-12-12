import React, { useState } from 'react';
import { formatDate } from './lib/format-date.js';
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

export function GroupEvidence({ evidence, cohorts, status, onAccept, busy }) {
  const ev = evidence;
  if (!ev) return <p className="memory-note">暂无可比的分组。</p>;
  const accepted = status !== 'pending';
  return <div className="memory-evidence">
    <div className="memory-evidence-line">
      <strong>{accepted ? '当前数据' : label[ev.suggestedStatus]}</strong>
      <span>{basisName(ev.basis)}阅读次数</span>
      {ev.lift != null && <b>{signed(ev.lift)}</b>}
      {!accepted && ev.suggestedStatus !== 'pending' && onAccept &&
        <button type="button" disabled={busy} onClick={() => onAccept(ev.suggestedStatus)}>采纳建议</button>}
    </div>
    <div className="memory-comparison">
      <span>{groupCaption(ev.value, ev.count, ev.medianReads)}</span>
      <span>对照　{groupCaption(ev.reference, ev.referenceCount, ev.baseline)}</span>
    </div>
    {ev.reason && <p>{ev.reason}</p>}
    <SampleList ids={ev.articleIds} cohorts={cohorts} summary="主组文章" />
    <SampleList ids={ev.referenceArticleIds} cohorts={cohorts} summary="对照文章" />
  </div>;
}

export function PredictionEvidence({ prediction, items, cohorts, busy, onLink, onAccept }) {
  const [chosen, setChosen] = useState(null);
  const ev = prediction.evaluation;
  if (!ev || ev.scope !== 'article') return <GroupEvidence evidence={ev} cohorts={cohorts} status={prediction.status} onAccept={onAccept} busy={busy} />;
  const available = items.filter(item => item.id && Number.isFinite(Date.parse(item.publishedAt))
    && (!prediction.createdAt || Date.parse(item.publishedAt) >= Date.parse(prediction.createdAt)));
  const selected = chosen ?? prediction.targetArticleId ?? '';
  const pending = prediction.status === 'pending';
  const frozen = !pending && !ev.targetArticleId;
  const baselineTitle = ev.baselineSource === 'claim' ? '原文基准' : '登记基准';
  return <div className="memory-evidence">
    <div className="memory-evidence-line">
      <strong>{pending ? !ev.targetArticleId ? '待关联' : label[ev.suggestedStatus] : '已记录结果'}</strong>
      <span>{basisName(ev.basis)} · {baselineTitle} {ev.baseline ?? '—'}</span>
      {ev.threshold != null && ev.threshold >= 0 && <b>目标 {ev.direction < 0 ? '≤' : '≥'} {ev.threshold} 次</b>}
    </div>
    {ev.title && <div>《{ev.title}》</div>}
    {ev.actualReads != null && <p>发布后 {ev.ageHours} 小时采到 {ev.actualReads} 次，较基准 {signed(ev.lift)}。</p>}
    {frozen ? <p>历史记录未关联文章，保留已确认的结果。</p> : ev.reason && ev.targetArticleId && <p>{ev.reason}{ev.dueAt && !ev.capturedAt ? ` 目标时间 ${formatDate(ev.dueAt)}（北京）。` : ''}</p>}
    {pending && !ev.targetArticleId && !(ev.baseline > 0) && <p>原记录没有可用的登记基准，需人工复核。</p>}
    {pending && <div className="memory-link">
      <select aria-label="选择预测对应的文章" disabled={busy} value={selected} onChange={event => setChosen(event.target.value)}>
        <option value="">{available.length ? '选择登记后发布的文章' : '近作中暂无符合时间的文章'}</option>
        {prediction.targetArticleId && !available.some(row => row.id === prediction.targetArticleId) &&
          <option value={prediction.targetArticleId}>{ev.title || '已关联的历史文章'}</option>}
        {available.map(item => <option key={item.id} value={item.id}>{formatDate(item.publishedAt)} · {item.title}</option>)}
      </select>
      <button type="button" disabled={busy || selected === (prediction.targetArticleId || '') || (selected && !available.some(row => row.id === selected))}
        onClick={async () => { await onLink(selected); setChosen(null); }}>{selected ? '关联文章' : prediction.targetArticleId ? '解除关联' : '关联文章'}</button>
      {selected === prediction.targetArticleId && ev.suggestedStatus !== 'pending' && <button type="button" disabled={busy} onClick={() => onAccept(ev.suggestedStatus)}>采纳建议</button>}
    </div>}
  </div>;
}

export function PredictionTarget({ prediction }) {
  const { direction } = prediction.evaluation ?? {};
  return <span>{direction === -1 ? '预期下降' : direction === 1 ? '预期提升' : '预期幅度'} {Number(((prediction.expectedLift ?? 0.2) * 100).toFixed(1))}%</span>;
}

export function ReviewContext({ comparison }) {
  if (!comparison?.current) return null;
  const describe = row => `${basisName(row.basis)} · ${row.count} 篇 · 阅读中位数 ${row.baseline ?? '—'}`;
  return <aside className="memory-evidence" aria-label="复盘基准对照">
    <strong>{comparison.changed ? '复盘后样本或基准已变化' : '复盘基准'}</strong>
    <div className="memory-comparison">
      <span>复盘时　{comparison.previous ? describe(comparison.previous) : '未记录'}</span>
      <span>当前　{describe(comparison.current)}</span>
    </div>
    {comparison.changed && <p>下方保留原复盘。判断新选题时，请核对本轮分组和样本。</p>}
  </aside>;
}
