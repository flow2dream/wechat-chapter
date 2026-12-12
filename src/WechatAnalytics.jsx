import { readingPoints, readingRange, readingRangeSummary } from './wechat-range.js';
import { niceScale, splitTrendSegments } from './wechat-chart.js';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookOpenText, Clock3, Eye, Heart, Share2, TrendingUp, LoaderCircle } from 'lucide-react';
import { metricDefinitions, metricSummary } from './wechat-metrics.js';
import { resolveApiUrl } from './lib/api-base.js';

const number = value => value === null || value === undefined ? '—' : value.toLocaleString('zh-CN');
const date = time => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' }).format(new Date(time));

export default function WechatAnalytics({ items = [], refreshKey, hideSummary = false, variant = 'default' }) {
  const [mode, setMode] = useState('');
  const [field, setField] = useState('');
  const [days, setDays] = useState(30);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [daily, setDaily] = useState([]);
  const [selectedDay, setSelectedDay] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const published = items.filter(item => item.pageType !== 'drafts');
  const overview = variant === 'overview';
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setLoading(true);
    fetch(resolveApiUrl('/api/wechat/daily'), { signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error('趋势数据加载失败'); return response.json(); })
      .then(data => { if (!controller.signal.aborted) setDaily(data); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refreshKey, retry]);
  const range = useMemo(() => readingRange(daily, days, startDate, endDate), [daily, days, startDate, endDate]);
  const hasMetric = id => range.days.some(day => day.daily[id] || day.cumulative[id]);
  const activeField = field || (!hasMetric('reads') && hasMetric('readers') ? 'readers' : 'reads');
  const activeMode = mode || (range.days.some(day => day.daily[activeField]) ? 'daily' : 'cumulative');
  const points = useMemo(() => readingPoints(range.days, activeMode, activeField)
    .map(point => ({ ...point, time: Date.parse(`${point.day}T00:00:00+08:00`) })), [range, activeMode, activeField]);
  const rangeValue = readingRangeSummary(points, activeMode);
  const selected = points.find(point => point.day === selectedDay) || points.at(-1);
  const fieldLabel = activeField === 'reads' ? '阅读次数' : '阅读人数';
  const label = `${activeMode === 'daily' ? '当天' : '累计'}${fieldLabel}`;
  const estimatedDays = points.filter(point => point.estimatedCoverage > 0).length;
  const segments = useMemo(() => splitTrendSegments(points, activeMode), [points, activeMode]);
  const hasCoverageBreak = activeMode === 'cumulative' && segments.length > 1;
  const cards = hideSummary ? [] : ['reads', 'likes', 'shares'].map((id, index) => {
    const fallback = [null, 'likers', 'sharers'][index];
    return metricDefinitions.find(item => item.id === (metricSummary(published, id).coverage ? id : fallback && metricSummary(published, fallback).coverage ? fallback : id));
  });
  const icons = [Eye, Heart, Share2];

  const trendBody = <section className={`insight-panel trend-panel ${overview ? 'trend-panel-overview' : ''}`}>
    <header className="insight-heading trend-heading-compact">
      <div>
        <h2>每日阅读趋势</h2>
        <p>{activeMode === 'daily' ? '按统计日期看每天阅读表现' : '按采集日看累计阅读变化'}</p>
      </div>
      {selected && !error && (
        <div className="trend-focus" aria-live="polite">
          <span className="trend-focus-day">{activeMode === 'cumulative' ? `区间末次 · ${points.at(-1).day}` : '区间合计'} · {fieldLabel}</span>
          <strong>{number(rangeValue)}</strong>
          <span className="trend-focus-meta">{selected.day} · {number(selected.value)} · 覆盖 {selected.coverage} 篇{selected.estimatedCoverage ? `（${selected.estimatedCoverage} 篇估算）` : ''}</span>
        </div>
      )}
    </header>

    <div className="trend-toolbar trend-toolbar-structured" role="group" aria-label="趋势筛选">
      <div className="trend-toolbar-row">
        <div className="period-tabs" role="group" aria-label="阅读指标">
          {[['reads', '阅读次数'], ['readers', '阅读人数']].map(([value, text]) => (
            <button key={value} type="button" aria-pressed={activeField === value} className={activeField === value ? 'active' : ''}
              onClick={() => { setField(value); setMode(''); }}>{text}</button>
          ))}
        </div>
        <span className="trend-control-label">口径</span>
        <div className="period-tabs" aria-label="统计方式">
          {[['daily', '当天'], ['cumulative', '累计']].map(([value, text]) => (
            <button key={value} type="button" aria-pressed={activeMode === value} className={activeMode === value ? 'active' : ''} onClick={() => setMode(value)}>{text}</button>
          ))}
        </div>
        <span className="trend-control-label">范围</span>
        <div className="period-tabs" aria-label="趋势时间范围">
          {[[7, '7 天'], [30, '30 天'], [90, '90 天'], [0, '全部'], ['custom', '自定义']].map(([value, text]) => (
            <button
              key={value}
              type="button"
              aria-pressed={days === value}
              className={days === value ? 'active' : ''}
              onClick={() => {
                setDays(value);
                if (value === 'custom') {
                  setStartDate(startDate || daily[0]?.day || '');
                  setEndDate(endDate || daily.at(-1)?.day || '');
                }
              }}
            >{text}</button>
          ))}
        </div>
      </div>
    </div>

    {days === 'custom' && <div className="reading-date-range">
      <label>开始日期<input type="date" aria-label="阅读统计开始日期" value={startDate} max={endDate || undefined} onChange={event => setStartDate(event.target.value)} /></label>
      <span>至</span>
      <label>结束日期<input type="date" aria-label="阅读统计结束日期" value={endDate} min={startDate || undefined} onChange={event => setEndDate(event.target.value)} /></label>
    </div>}

    {range.error ? <p className="wechat-error" role="alert">{range.error}</p> : null}

    {loading && !daily.length
      ? <div className="chart-empty" role="status"><LoaderCircle className="spin" size={24} /><strong>正在读取每日数据</strong></div>
      : error
        ? <div className="chart-empty" role="alert"><strong>{error}</strong><button type="button" className="button secondary-button" onClick={() => setRetry(value => value + 1)}>重新加载</button></div>
        : <TrendChart
          points={points}
          segments={segments}
          label={label}
          mode={activeMode}
          selectedDay={selected?.day}
          onSelect={setSelectedDay}
          emphasizeDelta={activeMode === 'daily'}
          showPointLabels={points.length <= 12}
          hideDateSlider={overview}
        />}

    {hasCoverageBreak && (
      <p className="trend-coverage-note" role="status">相邻采集日覆盖文章数变化较大，曲线已断开，避免把覆盖变化读成阅读暴跌。</p>
    )}

    {!range.error && !error && <div className="chart-footnote"><Clock3 size={13} /><span>
      {range.start && range.end ? `${range.start} — ${range.end}` : '全部历史'} · {points.length} 天有数据。
      {activeMode === 'daily' ? '合计只统计有数据的日期。' : '取区间最后一个有数据的采集日，各篇累计值相加，覆盖篇数变化会影响总数。'}
      {estimatedDays > 0 && `其中 ${estimatedDays} 天含连续两天快照的差值估算。`}
      {activeField === 'readers' && '阅读人数按篇相加，跨文章和日期未去重。'}
    </span></div>}
  </section>;

  return <>
    {!hideSummary && <>
      <section className="insight-metrics" aria-label="公众号内容统计">
        <div className="insight-stat"><span><BookOpenText size={18} />已发表文章</span><strong>{items.filter(item => item.pageType === 'published').length}</strong></div>
        {cards.map((definition, index) => {
          const summary = metricSummary(published, definition.id);
          const Icon = icons[index];
          return <div className={`insight-stat stat-${definition.id}`} key={definition.id}><span><Icon size={18} />{definition.label}</span><strong>{number(summary.value)}</strong></div>;
        })}
      </section>
      <details className="metric-methodology"><summary>统计口径</summary><p>上方概览为全部已采集内容的最新累计阅读量，不限本月；下方趋势可独立选择日期范围。缺失指标不计为零。</p><p>{cards.map(definition => `${definition.label}：覆盖 ${metricSummary(published, definition.id).coverage} 篇`).join(' · ')}</p></details>
    </>}
    {overview
      ? <div className="overview-trend-shell">{trendBody}</div>
      : <div className="insight-grid">
        {trendBody}
        <section className="insight-panel daily-detail">
          <header className="insight-heading"><div><h2>{selected ? `${selected.day} 详情` : '日期详情'}</h2><p>点击图表或下方日期查看</p></div></header>
          {selected
            ? <>
              <div className="daily-detail-value"><span>{label}</span><strong>{number(selected.value)}</strong><small>覆盖 {selected.coverage} 篇已采集文章</small></div>
              <p className="daily-detail-note">{activeMode === 'daily' ? '同一文章、同一天的重复数据仅保留最新记录。' : '当天有采集的文章累计值之和；覆盖范围变化也会影响总数，不代表当日新增。'}</p>
            </>
            : <div className="empty-small">暂无对应日期的数据。若只有文章累计指标、没有按天统计，这里会暂时为空。</div>}
          <div className="daily-date-list" aria-label="选择日期">{[...points].reverse().map(point => (
            <button type="button" key={point.day} aria-pressed={selected?.day === point.day} onClick={() => setSelectedDay(point.day)}><span>{point.day}</span><strong>{number(point.value)}</strong></button>
          ))}</div>
        </section>
      </div>}
  </>;
}

function TrendChart({ points, segments, label, mode = 'cumulative', selectedDay, onSelect, emphasizeDelta = false, hideDateSlider = false, showPointLabels = false }) {
  const gradientId = useId().replace(/:/g, '');
  const selected = points.findIndex(point => point.day === selectedDay);
  const hostRef = useRef(null);
  const [chartWidth, setChartWidth] = useState(720);
  useEffect(() => {
    const node = hostRef.current;
    if (!node || typeof ResizeObserver !== 'function') {
      const smallScreen = window.matchMedia('(max-width: 560px)');
      const resize = () => setChartWidth(smallScreen.matches ? 360 : 720);
      resize();
      smallScreen.addEventListener('change', resize);
      return () => smallScreen.removeEventListener('change', resize);
    }
    const observer = new ResizeObserver(entries => {
      const width = Math.round(entries[0]?.contentRect?.width || 0);
      if (width > 0) setChartWidth(Math.max(320, width));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [Boolean(points.length)]);
  if (!points.length) {
    return <div className="chart-empty"><TrendingUp size={30} /><strong>还没有可绘制的{label}数据</strong><span>可切换阅读指标、统计方式或日期范围。</span></div>;
  }
  const width = chartWidth;
  const height = emphasizeDelta ? 280 : 248;
  const left = 52;
  const right = 18;
  const top = showPointLabels ? 28 : 20;
  const bottom = 36;
  const values = points.map(point => Number(point.value) || 0);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const span = Math.max(0, rawMax - rawMin);
  const sparse = points.length < 3;
  // 点少或几乎无波动时从 0 起算，避免 Y 轴挤在 58–62 这类假「平线」。
  const tight = span <= Math.max(rawMax * 0.05, 2);
  const pad = emphasizeDelta && !sparse && !tight
    ? Math.max(span * 0.18, rawMax * 0.02, 1)
    : Math.max(rawMax * 0.12, 8);
  const domainMin = emphasizeDelta && !sparse && !tight ? Math.max(0, rawMin - pad) : 0;
  const domainMax = Math.max(domainMin + 1, rawMax + pad);
  const scale = niceScale(domainMin, domainMax, 4, { minSpan: Math.max(rawMax * 0.15, 10) });
  const yMin = scale.yMin;
  const yMax = scale.yMax;
  const start = points[0].time;
  const end = points.at(-1).time;
  const x = point => points.length === 1 ? (width + left - right) / 2 : left + (point.time - start) / (end - start) * (width - left - right);
  const y = point => height - bottom - ((Number(point.value) || 0) - yMin) / (yMax - yMin) * (height - top - bottom);
  const current = points[selected < 0 ? points.length - 1 : selected] || points.at(-1);
  const pathFor = segment => segment.map((point, index) => `${index ? 'L' : 'M'}${x(point)},${y(point)}`).join(' ');
  const axisDates = points.length <= 6
    ? points
    : [points[0], points[Math.floor((points.length - 1) / 2)], points.at(-1)].filter((point, index, list) => list.findIndex(item => item.day === point.day) === index);

  return <div className={`trend-chart ${emphasizeDelta ? 'is-emphasis' : ''}`} ref={hostRef}>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label}趋势，共 ${points.length} 天`}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1f2de6" stopOpacity=".18" />
          <stop offset="100%" stopColor="#1f2de6" stopOpacity="0" />
        </linearGradient>
      </defs>
      {scale.ticks.map((value, index) => {
        const yy = height - bottom - (value - yMin) / (yMax - yMin) * (height - top - bottom);
        return <g key={index}>
          <line x1={left} x2={width - right} y1={yy} y2={yy} className="chart-gridline" />
          <text x={left - 8} y={yy + 3.5} textAnchor="end" className="chart-axis-label">{Math.round(value).toLocaleString('zh-CN')}</text>
        </g>;
      })}
      {segments.map((segment, index) => {
        if (segment.length < 2) {
          // 孤立观测点：至少画一小段横线，避免整段“消失”只剩一个小圆点。
          const point = segment[0];
          return <line key={`seg-${index}`} x1={x(point) - 7} x2={x(point) + 7} y1={y(point)} y2={y(point)} className="chart-isolate" />;
        }
        const path = pathFor(segment);
        return <g key={`seg-${index}`}>
          <path d={`${path} L${x(segment.at(-1))},${height - bottom} L${x(segment[0])},${height - bottom} Z`} fill={`url(#${gradientId})`} />
          <path d={path} className="chart-line" />
        </g>;
      })}
      {mode === 'cumulative' && segments.length > 1 && segments.slice(0, -1).map((segment, index) => {
        const from = segment.at(-1);
        const to = segments[index + 1][0];
        const midX = (x(from) + x(to)) / 2;
        return <g key={`break-${from.day}`} className="chart-break-mark">
          <line x1={midX} x2={midX} y1={top + 4} y2={height - bottom} className="chart-break" />
          <text x={midX} y={top + 2} textAnchor="middle" className="chart-break-label">覆盖变化</text>
        </g>;
      })}
      <line x1={x(current)} x2={x(current)} y1={top} y2={height - bottom} className="chart-cursor" />
      {points.map(point => (
        <g key={point.time}>
          <circle cx={x(point)} cy={y(point)} r={point === current ? 5.5 : 3.75} className={`chart-point ${point === current ? 'is-selected' : ''}`}>
            <title>{point.day}：{number(point.value)} · 覆盖 {point.coverage} 篇</title>
          </circle>
          {showPointLabels && (
            <text x={x(point)} y={y(point) - 10} textAnchor="middle" className={`chart-point-label ${point === current ? 'is-selected' : ''}`}>
              {number(point.value)}
            </text>
          )}
        </g>
      ))}
      {axisDates.map((point, index) => (
        <text
          key={`axis-${point.day}`}
          x={x(point)}
          y={height - 10}
          textAnchor={points.length === 1 ? 'middle' : index === 0 ? 'start' : index === axisDates.length - 1 ? 'end' : 'middle'}
          className="chart-axis-label"
        >{date(point.time)}</text>
      ))}
      <rect x={left} y={top} width={width - left - right} height={height - top - bottom} fill="transparent" tabIndex={0} role="button" aria-label="选择日期，使用左右方向键切换" onClick={event => {
        const rect = event.currentTarget.ownerSVGElement.getBoundingClientRect();
        const position = (event.clientX - rect.left) / rect.width * width;
        let closest = 0;
        points.forEach((point, index) => {
          if (Math.abs(x(point) - position) < Math.abs(x(points[closest]) - position)) closest = index;
        });
        onSelect(points[closest].day);
      }} onKeyDown={event => {
        if (points.length < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
        event.preventDefault();
        const base = selected < 0 ? points.length - 1 : selected;
        const next = Math.max(0, Math.min(points.length - 1, base + (event.key === 'ArrowRight' ? 1 : -1)));
        onSelect(points[next].day);
      }} />
    </svg>
    {!hideDateSlider && <div className="chart-access"><label>选择日期<input type="range" aria-label="选择日期" min="0" max={points.length - 1} value={selected < 0 ? points.length - 1 : selected} onChange={event => onSelect(points[Number(event.target.value)].day)} /></label><span>{points.length === 1 ? '仅 1 天数据' : `${points.length} 天数据`}</span></div>}
    {hideDateSlider && <p className="chart-hint">{points.length === 1 ? '仅 1 天数据 · 点击节点查看单日' : `${points.length} 天数据 · 点击节点查看单日`}</p>}
  </div>;
}
