import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight, ClipboardCheck, Search, Settings2, X } from 'lucide-react';
import { readingPoints, readingRange, readingRangeSummary } from '../wechat-range.js';
import { coreFields, metricLabels, metricColumn } from '../wechat-metrics.js';
import { splitTrendSegments, niceScale } from '../wechat-chart.js';
import { useReadRequest } from '../lib/read-request.js';
import { resolveApiUrl } from '../lib/api-base.js';
import { api, formatCount, formatWhen, Markdown, openExternal, Screen, Heading, BackBar, Retry, Brand } from './ui.jsx';

function ArticleRow({ item, onClick, byReaders = false, showUnit = false }) {
  return <button className="app-row" type="button" onClick={onClick}>
    <strong>{item.title || '无标题'}</strong>
    <small>{item.author || '未署名'} · {item.publishedAt ? formatWhen(item.publishedAt) : '发布时间待确认 · 首采 ' + formatWhen(item.firstSeenAt)}</small>
    {!showUnit && <small>{[byReaders ? 'reads' : 'readers', 'likers', 'likes', 'shares', 'recommenders', 'commenters', 'favorites', 'favoriters'].filter(id => item[id] != null)
      .map(id => metricLabels[id] + ' ' + formatCount(item[id]) + (item.historical?.includes(id) ? '（历史）' : '')).join(' · ')}</small>}
    {!showUnit && item.post30d && <small>发后 30 天内 · 截至 {item.post30d.through} · 阅读 {formatCount(item.post30d.readers)} 人 · 收藏 {formatCount(item.post30d.favoriters)} 人</small>}
    {item.missing?.length > 0 && <small>待补采 · {item.missing.map(id => coreFields[id]).join('、')}</small>}
    <em>{formatCount(byReaders ? item.readers : item.reads)}{showUnit && <small>阅读</small>}{item.historical?.includes(byReaders ? 'readers' : 'reads') && <small>历史</small>}</em>
  </button>;
}

function chartLabel(day) {
  const text = String(day || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [, month, date] = text.split('-');
    return `${Number(month)}/${Number(date)}`;
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' }).format(date);
}

function LineChart({ series, range }) {
  const [selection, setSelection] = useState('');
  if (!series.length) return <p className="app-empty">暂无{range ? '每日新增阅读数据' : '阅读快照'}</p>;
  const values = series.map(point => point.value);
  const minimum = Math.min(...values);
  const { yMin, yMax, ticks } = niceScale(range ? Math.min(0, minimum) : minimum, Math.max(...values), 4, { minSpan: 3 });
  const first = series[0], last = series.at(-1);
  const start = Date.parse(first.day), span = Date.parse(last.day) - start;
  const width = 350, left = 9 + formatCount(yMax).length * 7, right = width - 6;
  const x = point => span ? left + (Date.parse(point.day) - start) / span * (right - left) : (right + left) / 2;
  const y = value => 117 - (value - yMin) / (yMax - yMin) * 107;
  const segments = range ? splitTrendSegments(series, 'daily') : [series];
  const active = series.find(point => point.day === selection);
  const cursor = active || last;
  const label = range ? chartLabel : formatWhen;
  const caption = `${label(cursor.day)} · ${range ? '新增' : '阅读'} ${formatCount(cursor.value)}${cursor.estimatedCoverage ? '（含估算）' : ''}`;
  const pick = event => {
    const rect = event.currentTarget.getBoundingClientRect();
    const pos = (event.clientX - rect.left) / rect.width * width;
    setSelection(series.reduce((a, b) => Math.abs(x(a) - pos) < Math.abs(x(b) - pos) ? a : b).day);
  };
  const move = event => {
    const index = series.indexOf(cursor);
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: series.length - 1 }[event.key];
    if (next == null) return;
    event.preventDefault();
    setSelection(series[Math.min(series.length - 1, Math.max(next, 0))].day);
  };
  return <figure className="app-chart">
    <figcaption>{active || !range ? caption : <>
      有数据的 {series.length} 天合计 <b>{formatCount(readingRangeSummary(series, 'daily'))}</b> 次{series.some(point => point.estimatedCoverage) ? ' · 含估算' : ''}
    </>}{active && <button type="button" className="app-text" onClick={() => setSelection('')}>取消选中</button>}</figcaption>
    <svg viewBox={`0 0 ${width} 128`} tabIndex={0} role="slider" aria-label={range ? `近 ${range} 天新增阅读折线` : '历次采集的阅读折线'}
      aria-valuemin={1} aria-valuemax={series.length} aria-valuenow={series.indexOf(cursor) + 1} aria-valuetext={caption}
      onKeyDown={move} onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); pick(event); }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event); }}>
      {ticks.map(tick => <g key={tick}>
        <text x={0} y={y(tick) + 4}>{formatCount(tick)}</text>
        <line x1={left} x2={right} y1={y(tick)} y2={y(tick)} stroke="var(--sep)" strokeDasharray={tick === yMin ? '' : '3 4'} />
      </g>)}
      {segments.map((segment, idx) => {
        if (segment.length === 1) return <circle key={idx} cx={x(segment[0])} cy={y(segment[0].value)} r="3" fill="var(--accent)" />;
        const line = segment.map((point, i) => `${i ? 'L' : 'M'}${x(point)},${y(point.value)}`).join(' ');
        return <g key={idx}>
          <path d={`${line} V117 H${x(segment[0])} Z`} fill="var(--wash)" />
          <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2.3" strokeLinejoin="round" strokeLinecap="round" />
        </g>;
      })}
      {active && <line x1={x(cursor)} x2={x(cursor)} y1="6" y2="117" stroke="var(--ink)" strokeDasharray="3 3" />}
      <circle cx={x(cursor)} cy={y(cursor.value)} r="5" fill="var(--accent)" stroke="var(--bg)" strokeWidth="2" />
    </svg>
    <div className="app-chart-axis" style={{ paddingLeft: `${left / width * 100}%` }}>
      <span>{label(first.day)}</span>
      {range && series.length > 3 && <span>{label(series[Math.floor(series.length / 2)].day)}</span>}
      {span > 0 && <span>{label(last.day)}</span>}
    </div>
  </figure>;
}

const HOME_CACHE_KEY = `gaoxu_home_v1:${resolveApiUrl('/api/overview')}`;

function readHomeCache() {
  try {
    const value = JSON.parse(localStorage.getItem(HOME_CACHE_KEY));
    if (value?.data?.metrics?.shares?.label === '分享' && Array.isArray(value.trend) && Array.isArray(value.recent)) return value;
  } catch { /* 缓存不可用时直接读取服务端 */ }
  return { trend: [], recent: [] };
}

export function clearHomeCache() {
  try { localStorage.removeItem(HOME_CACHE_KEY); } catch { /* 存储不可用 */ }
}

function Metrics({ items }) {
  return <div className="app-metrics">{items.map(([label, number]) => <div key={label} className="app-metric">
    <strong>{formatCount(number)}</strong><span>{label}</span>
  </div>)}</div>;
}

export function HomePage({ active, onOpen, onOpenArticle, onPending, pending }) {
  const [cache, setCache] = useState(readHomeCache);
  const last = useRef(cache);
  const { data, trend, recent } = cache;
  const [range, setRange] = useState(30);
  const [refreshing, setRefreshing] = useState(false);
  const [errors, setErrors] = useState([]);
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(n => n + 1);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    setRefreshing(true);
    setErrors([]);
    const load = async (name, fetchData) => {
      try {
        const patch = await fetchData();
        if (signal.aborted) return;
        last.current = { ...last.current, ...patch };
        setCache(last.current);
        if ('pending' in patch) onPending(patch.pending);
        try { localStorage.setItem(HOME_CACHE_KEY, JSON.stringify(last.current)); } catch { /* 存储已满 */ }
      } catch {
        if (!signal.aborted) setErrors(current => [...current, name]);
      }
    };
    Promise.all([
      load('概览', async () => {
        const data = await api('/overview?days=30', { signal });
        const trend = data.trendPoints ?? (await api('/wechat/trend?days=30', { signal })).points;
        return { data, trend: trend || [] };
      }),
      load('待审核', async () => ({ pending: (await api('/wechat/submissions?status=pending&limit=1', { signal })).counts?.pending ?? 0 })),
      load('最近文章', async () => ({ recent: (await api('/wechat/articles?limit=3&sort=published&pageType=published', { signal })).items || [] })),
    ]).finally(() => { if (!signal.aborted) setRefreshing(false); });
    return () => controller.abort();
  }, [active, attempt, onPending]);
  const series = readingPoints(readingRange(trend, range).days, 'daily');
  const count = pending ?? cache.pending;
  const totalReads = formatCount(data?.metrics?.reads?.value);
  const likes = metricColumn(data?.metrics, 'likes', 'likers');
  const empty = data && (data.publishedArticles ?? data.totalArticles) === 0;
  return <Screen>
    <Heading title={<><Brand /><span className="app-account">{data?.account?.name || '我的公众号'}</span></>} refresh={retry} loading={refreshing}>
      <button className="app-icon" type="button" aria-label="设置" onClick={() => onOpen('update')}><Settings2 size={21} /></button>
    </Heading>
    <Retry error={errors.length ? `${errors.join('、')}刷新失败${data ? '，部分数据可能已过期' : ''}` : ''} onRetry={retry} />
    {!data && refreshing && <p className="app-empty" role="status">正在读取概览…</p>}
    {data && !empty && <>
      {data.sync?.runs?.find(run => run.pageType === 'published')?.status === 'partial' &&
        <p className="app-note" role="status">最近一轮发表记录采集不完整，请在文章列表查看待补采项。</p>}
      <section className="app-hero" aria-busy={refreshing}>
        <div className="app-between"><span>累计阅读次数</span><small>{data.latestCapturedAt ? `${formatWhen(data.latestCapturedAt)} 采集` : '暂无采集时间'}</small></div>
        <p className="app-hero-value" style={{ '--digits': totalReads.length }}>{totalReads}</p>
        <Metrics items={[[ '已发文章', data.publishedArticles ], ['30 天发文', data.recent?.articles], [likes.label, likes.value], ['分享', data.metrics?.shares?.value]]} />
        {data.metrics?.readers?.value != null && <p className="app-readers">各篇阅读人数合计 {formatCount(data.metrics.readers.value)} · 跨文章未去重</p>}
      </section>
      <section className="app-trend">
        <div className="app-between"><h2>每日新增阅读</h2>
          <div className="app-range" role="group" aria-label="趋势范围">{[7, 30].map(n => <button type="button" key={n} aria-pressed={n === range} onClick={() => setRange(n)}>{n} 天</button>)}</div>
        </div>
        <LineChart range={range} key={range} series={series} />
      </section>
    </>}
    {count > 0 && <button className="app-inbox" type="button" onClick={() => onOpen('review')}>
      <ClipboardCheck size={19} /><strong>{count} 篇待审核</strong><span>查看稿件</span><ChevronRight size={17} />
    </button>}
    {empty ? <div className="app-empty-card">
      <h2>还没有文章</h2><p>登录公众号并完成首次采集后，就可以查看阅读趋势。</p>
      <button className="app-btn primary" type="button" onClick={() => onOpen('collect')}>去采集</button>
    </div> : recent.length > 0 && <>
      <div className="app-between app-section"><h2>最近文章</h2>
        <button className="app-text" type="button" onClick={() => onOpen('articles')}>全部文章<ChevronRight size={16} /></button>
      </div>
      <div className="app-list">{recent.map(item => <ArticleRow key={item.id} item={item} showUnit onClick={() => onOpenArticle(item)} />)}</div>
    </>}
  </Screen>;
}

export function ArticlesPage({ active, onOpenArticle }) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('published');
  const [incomplete, setIncomplete] = useState(false);
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const request = useReadRequest();
  const itemsRef = useRef([]);
  const loadedKey = useRef('');
  itemsRef.current = items;
  const search = `sort=${sort}&incomplete=${incomplete ? 1 : 0}&q=${encodeURIComponent(query)}`;
  useEffect(() => {
    if (!active) return undefined;
    const changed = loadedKey.current !== search;
    const task = request.start();
    setRefreshing(true);
    setMoreBusy(false);
    if (changed) {
      loadedKey.current = search;
      setItems([]); setReady(false); setTotal(0); setError('');
    }
    const handle = setTimeout(async () => {
      // 返回已翻过多页的列表时保留原来的长度，单次请求最多 200 篇。
      const target = changed ? 20 : Math.max(20, itemsRef.current.length);
      const rows = new Map();
      let total = 0, offset = 0;
      try {
        do {
          const limit = Math.min(200, target - offset);
          const data = await api(`/wechat/articles?pageType=published&limit=${limit}&offset=${offset}&${search}`, { signal: task.signal });
          if (task.signal.aborted) return;
          total = data.total || 0;
          if (!data.items?.length) break;
          for (const item of data.items) rows.set(item.id, item);
          offset += data.items.length;
        } while (offset < total && offset < target);
        setItems([...rows.values()]); setTotal(total); setError('');
      } catch (err) {
        if (!task.signal.aborted) setError(err.message);
      } finally {
        if (task.finish()) { setReady(true); setRefreshing(false); }
      }
    }, changed && query ? 200 : 0);
    return () => { request.cancel(); clearTimeout(handle); };
  }, [active, query, search, request, reload]);
  const more = async () => {
    const task = request.start(true);
    if (!task) return;
    setMoreBusy(true);
    setError('');
    try {
      const data = await api(`/wechat/articles?pageType=published&limit=20&offset=${items.length}&${search}`, { signal: task.signal });
      if (task.signal.aborted) return;
      setItems(current => [...new Map([...current, ...(data.items || [])].map(item => [item.id, item])).values()]);
      setTotal(data.total || 0);
    } catch (err) {
      if (!task.signal.aborted) setError(err.message);
    } finally {
      if (task.finish()) setMoreBusy(false);
    }
  };
  return <Screen>
    <Heading title="文章" refresh={() => setReload(n => n + 1)} loading={refreshing} disabled={moreBusy} />
    <label className="app-search">
      <Search size={19} />
      <input type="search" aria-label="搜索文章" placeholder="搜索标题、摘要或作者" value={query} onChange={event => setQuery(event.target.value)} />
      {query ? <button className="app-search-clear" type="button" aria-label="清空搜索" onClick={() => setQuery('')}><X size={16} /></button> : null}
    </label>
    <div className="app-segment" role="group" aria-label="文章排序">
      {[['published', '最新发布'], ['reads', '阅读次数'], ['readers', '阅读人数'], ['likers', '点赞'], ['shares', '分享']].map(([id, label]) => (
        <button key={id} aria-pressed={sort === id} className={sort === id ? 'is-on' : ''} type="button" onClick={() => setSort(id)}>{label}</button>
      ))}
    </div>
    <label className="app-note"><input type="checkbox" checked={incomplete} onChange={e => setIncomplete(e.target.checked)} /> 仅看待补采</label>
    <Retry error={error} onRetry={() => setReload(n => n + 1)} />
    {ready && items.length ? <p className="app-between app-list-head"><span>{query ? `找到 ${total} 篇` : `共 ${total} 篇`}</span><span>{sort === 'readers' ? '阅读人数' : '阅读次数'}</span></p> : null}
    <div className="app-list">
      {items.length ? items.map(item => <ArticleRow key={item.id} item={item} byReaders={sort === 'readers'} onClick={() => onOpenArticle(item)} />) : <div className="app-empty-card">
        {ready && !error && <strong>{incomplete ? '没有待补采的文章' : query ? '没有匹配的文章' : '还没有文章'}</strong>}
        {!error && <p>{ready ? (incomplete ? '取消筛选可查看全部文章。' : query ? '换一个词，或清空搜索看全部文章。' : '采集完成后，文章会列在这里。') : '正在读取文章…'}</p>}
      </div>}
    </div>
    {items.length && items.length < total ? <button className="app-btn app-more" type="button" disabled={moreBusy || refreshing} onClick={more}>{moreBusy ? '正在读取…' : `再看 ${Math.min(20, total - items.length)} 篇 · 共 ${total}`}</button> : null}
  </Screen>;
}

export function ArticleDetail({ picked, onBack, onImage }) {
  const [detail, setDetail] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    api(`/wechat/articles/${encodeURIComponent(picked.id)}?historyLimit=60`, { signal })
      .then(next => { if (!signal.aborted) setDetail(next); })
      .catch(err => { if (!signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [picked.id, attempt]);
  const article = { ...picked, ...detail?.article };
  const history = (detail?.history || []).map(point => ({ day: point.capturedAt, value: point.reads }))
    .filter(point => Number.isFinite(Date.parse(point.day)) && Number.isFinite(point.value));
  return <Screen header={<BackBar title="文章详情" onBack={onBack} />} dock={article.url && <div className="app-dock">
    <button className="app-btn primary" type="button" onClick={() => openExternal(article.url)}>打开原文<ArrowUpRight size={18} /></button>
  </div>}>
    <h1 className="app-story-title">{article.title || '无标题'}</h1>
    <p className="app-note">{[article.author, article.publishedAt ? formatWhen(article.publishedAt) : '发布时间待确认 · 首采 ' + formatWhen(article.firstSeenAt)].filter(Boolean).join(' · ')}</p>
    <div className="app-detail-numbers">
      <Metrics items={[[ '阅读次数', article.reads ], ['阅读人数', article.readers]]} />
      <Metrics items={[[ '分享', article.shares ], ['点赞次数', article.likes ], ['收藏次数', article.favorites]]} />
      {(article.likers != null || article.favoriters != null) && <Metrics items={[[ '点赞人数', article.likers ], ['收藏人数', article.favoriters]]} />}
      {(article.recommenders != null || article.commenters != null) && <Metrics items={[[ '在看人数', article.recommenders ], ['留言人数', article.commenters ]]} />}
      {article.post30d && <p className="app-note">发后 30 天内 · 截至 {article.post30d.through} · 阅读 {formatCount(article.post30d.readers)} 人 · 收藏 {formatCount(article.post30d.favoriters)} 人</p>}
      {article.historical?.map(id => <p className="app-note" key={id}>{metricLabels[id]}为历史值 · {formatWhen(article.measuredAt[id])}</p>)}
      {detail?.metrics?.filter(item => item.conflict).map(item => <p className="app-note" key={`${item.name}:${item.period}`}>{item.name}有冲突（{item.candidates.join(' / ')}），未计入合计。</p>)}
    </div>
    <Retry error={error} onRetry={() => setAttempt(n => n + 1)} />
    {detail ? <>
      <h2>阅读快照</h2>
      <LineChart series={history} />
      {article.summary && <h2 className="app-section">摘要</h2>}
      <Markdown text={article.summary} onImage={onImage} empty={article.url ? '没有摘要，可打开原文阅读。' : '没有摘要。'} />
    </> : !error && <p className="app-empty">正在读取快照…</p>}
  </Screen>;
}
