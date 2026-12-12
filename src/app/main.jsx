import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Check, ChevronLeft, Download, FileText, LayoutDashboard, LoaderCircle, RefreshCw, Search, TrendingUp, X } from 'lucide-react';
import './app.css';
import frontendMeta from './version.json';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { installApk } from '@bangnote/apk-install';
import { renderMarkdownHtml } from './markdown.js';
import { readingPoints } from '../wechat-range.js';
import { splitTrendSegments } from '../wechat-chart.js';
import { useReadRequest } from '../lib/read-request.js';
import { authHeaders, clearSessionToken, getSessionToken, resolveApiUrl, setSessionToken } from '../lib/api-base.js';

const FRONTEND_VERSION = String(frontendMeta.version || '0.0.0');
const TABS = [
  ['home', '概览', LayoutDashboard],
  ['articles', '文章', FileText],
  ['review', '审核', Check],
  ['collect', '采集', Download],
  ['evolution', '进化', TrendingUp],
];

async function api(path, options = {}) {
  const response = await fetch(resolveApiUrl(`/api${path}`), {
    ...options,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...(options.headers ?? {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    const error = new Error(data.error || '需要登录');
    error.authRequired = true;
    throw error;
  }
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

async function fetchBlobUrl(path) {
  const response = await fetch(resolveApiUrl(path), {
    credentials: 'include',
    headers: { ...authHeaders() },
  });
  if (!response.ok) throw new Error('二维码还没准备好');
  return URL.createObjectURL(await response.blob());
}

function formatWhen(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '暂无';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

function formatCount(value) {
  if (value == null || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return number.toLocaleString('zh-CN');
}

function Markdown({ text, empty = '', onImage }) {
  const html = useMemo(() => renderMarkdownHtml(text), [text]);
  if (!html) return empty ? <p className="app-note">{empty}</p> : null;
  return <div className="app-markdown" onClick={event => {
    const target = event.target instanceof Element ? event.target : null;
    const image = target?.closest('img');
    if (image?.currentSrc || image?.src) {
      onImage?.(image.currentSrc || image.src);
      return;
    }
    const link = target?.closest('a');
    if (!link) return;
    event.preventDefault();
    if (/^https?:/i.test(link.href)) openExternal(link.href);
  }} dangerouslySetInnerHTML={{ __html: html }} />;
}

function formatInterval(minutes) {
  const value = Number(minutes);
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value === 60) return '每小时';
  if (value === 1440) return '每天';
  if (value % 1440 === 0) return `每 ${value / 1440} 天`;
  if (value % 60 === 0) return `每 ${value / 60} 小时`;
  return `每 ${value} 分钟`;
}

async function openExternal(url) {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url });
    return;
  }
  window.open(url, '_blank', 'noopener');
}

function compareVersion(left, right) {
  const parse = value => String(value || '0').replace(/^v/i, '').split(/[.+-]/).map(part => {
    const number = Number.parseInt(part, 10);
    return Number.isFinite(number) ? number : 0;
  });
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] || 0) - (b[index] || 0);
    if (diff) return diff < 0 ? -1 : 1;
  }
  return 0;
}

function mediaUrl(item) {
  const path = item?.localUrl || (String(item?.url || '').startsWith('/') ? item.url : '');
  return path ? resolveApiUrl(path) : '';
}

function ArticleRow({ item, onClick, byReaders = false }) {
  return <button className="app-row" type="button" onClick={onClick}>
    <strong>{item.title || '无标题'}</strong>
    <small>{item.author || '未署名'} · {formatWhen(item.publishedAt || item.createdAt)}</small>
    <em>{formatCount(byReaders ? item.readers : item.reads)}<i>{byReaders ? '人数' : '阅读次数'}</i></em>
  </button>;
}

const layers = [];

function closeLayer(fallback) {
  if (window.history.state?.returnTab) window.history.go(-2);
  else if (window.history.state?.appLayer) window.history.back();
  else fallback();
}

function useLayer(open, close, returnTabRef) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const token = { close: () => closeRef.current() };
    const returnTab = returnTabRef?.current || '';
    window.history.pushState({ appLayer: true, ...(returnTab ? { returnTab } : {}) }, '');
    layers.push(token);
    const onPop = () => {
      if (layers[layers.length - 1] !== token) return;
      layers.pop();
      token.close();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      const index = layers.lastIndexOf(token);
      if (index >= 0) layers.splice(index, 1);
    };
  }, [open]);
}

function useImageViewer() {
  const [src, setSrc] = useState('');
  useLayer(Boolean(src), () => setSrc(''));
  const node = src ? <div className="app-lightbox" role="dialog" aria-label="图片" onClick={() => closeLayer(() => setSrc(''))}>
    <button type="button" aria-label="关闭图片" onClick={event => { event.stopPropagation(); closeLayer(() => setSrc('')); }}>关闭</button>
    <img src={src} alt="" />
  </div> : null;
  return { onImage: setSrc, node };
}

function Screen({ children, dock = null }) {
  return <div className="app-screen">
    <div className="app-screen-scroll">{children}</div>
    {dock}
  </div>;
}

function LoginScreen({ onSuccess }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const data = await api('/auth/login', { method: 'POST', body: { password } });
      setSessionToken(data.sessionToken);
      onSuccess();
    } catch (err) {
      setError(err.message || '登录失败');
    } finally {
      setBusy(false);
    }
  };
  return <form className="app-gate" onSubmit={submit}>
    <div className="app-gate-top">
      <div className="app-gate-logo">稿</div>
      <div className="app-gate-copy">
        <h1>稿序</h1>
        <p>输入访问密码，查看阅读、文章和待审稿件。</p>
      </div>
    </div>
    <div className="app-gate-form">
      <label className="app-field">访问密码
        <input type="password" value={password} autoComplete="current-password" autoFocus onChange={event => setPassword(event.target.value)} placeholder="访问密码" />
      </label>
      {error ? <p className="app-error">{error}</p> : null}
      <button className="app-btn primary" type="submit" disabled={busy || !password}>{busy ? '正在进入…' : '进入'}</button>
    </div>
  </form>;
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

function LineChart({ caption, ariaLabel, series, valueLabel, daily = false }) {
  const [selection, setSelection] = useState('');
  if (!series.length) return <p className="app-note">{caption}暂无数据</p>;
  const width = 320;
  const height = 128;
  const padX = 8;
  const padY = 12;
  const max = Math.max(...series.map(point => point.value));
  const start = Date.parse(series[0].day);
  const span = Date.parse(series.at(-1).day) - start;
  const x = point => span ? padX + (Date.parse(point.day) - start) / span * (width - padX * 2) : width / 2;
  const y = value => height - padY - (value / Math.max(1, max)) * (height - padY * 2);
  const segments = daily ? splitTrendSegments(series, 'daily') : [series];
  const active = series.find(point => point.day === selection);
  const pick = event => {
    const rect = event.currentTarget.getBoundingClientRect();
    const pos = (event.clientX - rect.left) / Math.max(1, rect.width) * width;
    const closest = series.reduce((a, b) => Math.abs(x(a) - pos) < Math.abs(x(b) - pos) ? a : b);
    setSelection(closest.day);
  };
  return <figure
    className="app-chart"
    onPointerDown={event => { event.currentTarget.setPointerCapture?.(event.pointerId); pick(event); }}
    onPointerMove={event => { if (event.currentTarget.hasPointerCapture?.(event.pointerId)) pick(event); }}
  >
    <figcaption className="app-kicker">{active ? `${chartLabel(active.day)} · ${valueLabel} ${formatCount(active.value)}${active.estimatedCoverage ? '（含估算）' : ''}` : caption}</figcaption>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel}>
      {segments.map(segment => {
        const first = segment[0];
        if (segment.length === 1) return <circle key={first.day} cx={x(first)} cy={y(first.value)} r="3" fill="var(--accent)" />;
        const line = segment.map((point, i) => `${i ? 'L' : 'M'}${x(point)},${y(point.value)}`).join(' ');
        return <g key={first.day}>
          <path d={`${line} L${x(segment.at(-1))},${height - padY} L${x(first)},${height - padY} Z`} fill="var(--accent-soft)" />
          <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        </g>;
      })}
      {active ? <circle cx={x(active)} cy={y(active.value)} r="4.5" fill="var(--accent)" stroke="var(--card)" strokeWidth="2" /> : null}
    </svg>
    <div className="app-chart-axis"><span>{chartLabel(series[0].day)}</span><span>最高 {formatCount(max)}</span><span>{chartLabel(series.at(-1).day)}</span></div>
  </figure>;
}

const HOME_CACHE_KEY = `gaoxu_home_v1:${resolveApiUrl('/api/overview')}`;

function readHomeCache() {
  try {
    const value = JSON.parse(localStorage.getItem(HOME_CACHE_KEY) || 'null');
    if (!value?.data || typeof value.data !== 'object') return null;
    return {
      data: value.data,
      trend: Array.isArray(value.trend) ? value.trend.slice(-30) : [],
      pending: Math.max(0, Number(value.pending) || 0),
      recent: Array.isArray(value.recent) ? value.recent.slice(0, 3) : [],
    };
  } catch { return null; }
}

function writeHomeCache(value) {
  try { localStorage.setItem(HOME_CACHE_KEY, JSON.stringify(value)); } catch { /* 存储不可用时仍可正常刷新 */ }
}

function HomePage({ active, onOpen, onPending }) {
  const [initialCache] = useState(readHomeCache);
  const cacheRef = useRef(initialCache);
  const [data, setData] = useState(initialCache?.data ?? null);
  const [trend, setTrend] = useState(initialCache?.trend ?? []);
  const [pending, setPending] = useState(initialCache?.pending ?? 0);
  const [recent, setRecent] = useState(initialCache?.recent ?? []);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { onPending?.(pending); }, [pending, onPending]);
  useEffect(() => {
    if (!active) return undefined;
    let stopped = false;
    let remaining = 3;
    setRefreshing(true);
    setError('');
    const finish = () => {
      remaining -= 1;
      if (!remaining && !stopped) setRefreshing(false);
    };
    const save = patch => {
      const next = { ...(cacheRef.current || {}), ...patch };
      cacheRef.current = next;
      writeHomeCache(next);
    };
    api('/overview?days=30').then(next => {
      if (stopped) return;
      setData(next);
      if (Array.isArray(next.trendPoints)) {
        setTrend(next.trendPoints);
        save({ data: next, trend: next.trendPoints });
        return;
      }
      // 兼容尚未部署 trendPoints 的旧后端，正常版本不会多发这个请求。
      save({ data: next });
      remaining += 1;
      api('/wechat/trend?days=30').then(trendNext => {
        if (stopped) return;
        const points = trendNext.points || [];
        setTrend(points);
        save({ trend: points });
      }).catch(() => {}).finally(finish);
    }).catch(err => {
      // 有上次数据时保持原页面，后台更新失败不打断阅读。
      if (!stopped && !cacheRef.current?.data) setError(err.message);
    }).finally(finish);
    api('/wechat/submissions?status=pending&limit=1').then(next => {
      if (stopped) return;
      const count = next.counts?.pending || 0;
      setPending(count);
      save({ pending: count });
    }).catch(() => {}).finally(finish);
    api('/wechat/articles?limit=3&sort=published&pageType=published').then(next => {
      if (stopped) return;
      const items = next.items || [];
      setRecent(items);
      save({ recent: items });
    }).catch(() => {}).finally(finish);
    return () => { stopped = true; };
  }, [active]);
  if (!data && error) return <Screen><p className="app-error">{error}</p></Screen>;
  const hasOverview = Boolean(data);
  const reads = data?.metrics?.reads?.value;
  const empty = hasOverview && !(data.publishedArticles || data.totalArticles);
  const series = readingPoints(trend, 'daily');
  const estimated = series.some(point => point.estimatedCoverage);
  return <Screen dock={empty ? <div className="app-dock">
    <button className="app-btn primary" type="button" onClick={() => onOpen('collect')}>去采集</button>
  </div> : null}>
    <div className="app-hero" aria-busy={!hasOverview}>
      <p className="app-kicker">累计阅读次数</p>
      {hasOverview ? <p className="app-hero-value">{formatCount(reads)}</p> : <span className="app-skeleton app-skeleton-hero" />}
      {data?.metrics?.readers?.value != null && <p className="app-note">各篇阅读人数合计 {formatCount(data.metrics.readers.value)}，跨文章未去重</p>}
    </div>
    <div className="app-metrics two">
      <div className="app-metric">{hasOverview ? <strong>{formatCount(data.publishedArticles ?? 0)}</strong> : <span className="app-skeleton app-skeleton-number" />}<span>文章</span></div>
      <div className="app-metric">{hasOverview ? <strong>{formatCount(data.recent?.articles ?? 0)}</strong> : <span className="app-skeleton app-skeleton-number" />}<span>近 30 天</span></div>
    </div>
    {hasOverview
      ? <LineChart daily caption={`近 30 天新增阅读${estimated ? '（含估算）' : ''}`} ariaLabel="近 30 天新增阅读折线" series={series} valueLabel="新增" />
      : <span className="app-skeleton app-skeleton-chart" />}
    <p className="app-note">{hasOverview
      ? `最近采集 ${formatWhen(data.latestCapturedAt)}。${refreshing ? '正在更新…' : series.length ? '按住图表查看单日数据。' : ''}`
      : '正在读取概览…'}</p>
    {pending ? <button className="app-banner" type="button" onClick={() => onOpen('review')}>
      <strong>{pending} 篇待审核</strong>
      <span>去处理</span>
    </button> : null}
    {empty ? <div className="app-empty-card">
      <strong>还没有文章</strong>
      <p>到采集页用微信扫码登录，再开始采集。文章和阅读数会出现在概览里。</p>
    </div> : recent.length ? <>
      <p className="app-kicker app-section">最近文章</p>
      <div className="app-list">
        {recent.map(item => <ArticleRow key={item.id} item={item} onClick={() => onOpen('articles', item)} />)}
      </div>
    </> : null}
    <button className="app-banner" type="button" onClick={() => onOpen('update')}>
      <strong>版本 {FRONTEND_VERSION}</strong>
      <span>检查更新</span>
    </button>
  </Screen>;
}

function ArticlesPage({ active, focus }) {
  const viewer = useImageViewer();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('published');
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [picked, setPicked] = useState(null);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const returnTabRef = useRef('');
  useLayer(Boolean(picked), () => setPicked(null), returnTabRef);
  const [ready, setReady] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [detailError, setDetailError] = useState('');
  const request = useReadRequest();
  const itemsRef = useRef([]);
  const loadedKey = useRef('');
  itemsRef.current = items;
  useEffect(() => {
    if (!focus?.article) return;
    returnTabRef.current = focus.returnTo || '';
    setPicked(focus.article);
  }, [focus?.token]);
  useEffect(() => {
    if (!picked?.id) { setDetail(null); return undefined; }
    let stopped = false;
    setDetail(null);
    setDetailError('');
    api(`/wechat/articles/${encodeURIComponent(picked.id)}?historyLimit=60`)
      .then(next => { if (!stopped) setDetail(next); })
      .catch(err => { if (!stopped) setDetailError(err.message); });
    return () => { stopped = true; };
  }, [picked?.id]);
  useEffect(() => {
    if (!active) return undefined;
    const key = `${sort}\n${query}`;
    const changed = loadedKey.current !== key;
    const task = request.start();
    setMoreBusy(false);
    if (changed) {
      setItems([]); setReady(false); setTotal(0); setError('');
    }
    const handle = setTimeout(() => {
      const limit = changed ? 20 : Math.min(200, Math.max(20, itemsRef.current.length));
      api(`/wechat/articles?pageType=published&limit=${limit}&offset=0&sort=${sort}&q=${encodeURIComponent(query)}`, { signal: task.signal })
        .then(data => {
          if (task.signal.aborted) return;
          loadedKey.current = key;
          setItems(data.items || []);
          setTotal(data.total || 0);
          setError('');
        })
        .catch(err => { if (!task.signal.aborted) setError(err.message); })
        .finally(() => { if (task.finish()) setReady(true); });
    }, changed && query ? 200 : 0);
    return () => { request.cancel(); clearTimeout(handle); };
  }, [active, query, sort, request, reload]);
  const more = async () => {
    const task = request.start(true);
    if (!task) return;
    setMoreBusy(true);
    setError('');
    try {
      const data = await api(`/wechat/articles?pageType=published&limit=20&offset=${items.length}&sort=${sort}&q=${encodeURIComponent(query)}`, { signal: task.signal });
      if (task.signal.aborted) return;
      setItems(current => [...new Map([...current, ...(data.items || [])].map(item => [item.id, item])).values()]);
      setTotal(data.total || 0);
    } catch (err) {
      if (!task.signal.aborted) setError(err.message);
    } finally {
      if (task.finish()) setMoreBusy(false);
    }
  };
  const article = detail?.article ? { ...picked, ...detail.article } : picked;
  const history = (detail?.history || []).map(point => ({
    day: point.capturedAt,
    value: point.reads,
  })).filter(point => Number.isFinite(Date.parse(point.day)) && Number.isFinite(point.value));
  return <div className="app-screen">
    <div className="app-screen-scroll" hidden={Boolean(picked)}>
    <label className="app-search">
      <Search size={16} />
      <input aria-label="搜索文章" placeholder="搜索标题、摘要或作者" value={query} onChange={event => setQuery(event.target.value)} />
      {query ? <button className="app-search-clear" type="button" aria-label="清空搜索" onClick={() => setQuery('')}><X size={16} /></button> : null}
    </label>
    <div className="app-segment" role="group" aria-label="文章排序">
      {[['published', '最新发布'], ['reads', '阅读次数'], ['readers', '阅读人数']].map(([id, label]) => (
        <button key={id} className={sort === id ? 'is-on' : ''} type="button" onClick={() => setSort(id)}>{label}</button>
      ))}
    </div>
    {error ? <p className="app-error">{error} <button className="app-text" type="button" onClick={() => setReload(n => n + 1)}>重试</button></p> : null}
    {ready && items.length ? <p className="app-kicker">{query ? `找到 ${total} 篇` : `共 ${total} 篇`}</p> : null}
    <div className="app-list">
      {items.length ? items.map(item => <ArticleRow key={item.id} item={item} byReaders={sort === 'readers'} onClick={() => { returnTabRef.current = ''; setPicked(item); }} />) : <div className="app-empty-card">
        {ready && !error && <strong>{query ? '没有匹配的文章' : '还没有文章'}</strong>}
        {!error && <p>{ready ? (query ? '换一个词，或清空搜索看全部文章。' : '采集完成后，文章会列在这里。') : '正在读取文章…'}</p>}
      </div>}
    </div>
    {items.length && items.length < total ? <button className="app-btn app-more" type="button" disabled={moreBusy} onClick={more}>{moreBusy ? '正在读取…' : `再看 20 篇 · 共 ${total}`}</button> : null}
    </div>
    {article ? <div className="app-screen-scroll">
      <div className="app-detail-bar">
        <button className="app-back" type="button" onClick={() => closeLayer(() => setPicked(null))}><ChevronLeft size={18} />返回</button>
        <span className="app-detail-bar-title">{article.title || '无标题'}</span>
      </div>
      <h2>{article.title || '无标题'}</h2>
      <p className="app-note">{article.author || '未署名'} · {formatWhen(article.publishedAt)}</p>
      <div className="app-metrics two">
        <div className="app-metric"><strong>{formatCount(article.reads)}</strong><span>阅读次数</span></div>
        <div className="app-metric"><strong>{formatCount(article.readers)}</strong><span>阅读人数</span></div>
        <div className="app-metric"><strong>{formatCount(article.likes)}</strong><span>点赞</span></div>
        <div className="app-metric"><strong>{formatCount(article.shares)}</strong><span>分享</span></div>
        <div className="app-metric"><strong>{formatCount(article.favorites)}</strong><span>收藏</span></div>
      </div>
      {detailError ? <p className="app-error">{detailError}</p> : detail ? <LineChart caption="历次采集的阅读次数" ariaLabel="历次采集的阅读折线" series={history} valueLabel="阅读次数" /> : <p className="app-note">正在读取快照…</p>}
      <Markdown text={article.summary} onImage={viewer.onImage} empty="这篇没有摘要。采集到的是阅读数据，正文在公众号原文里。" />
    </div> : null}
    {article?.url ? <div className="app-dock">
      <button className="app-btn primary" type="button" onClick={() => openExternal(article.url)}>打开原文</button>
    </div> : null}
    {viewer.node}
  </div>;
}

function ReviewPage({ active, onPending }) {
  const viewer = useImageViewer();
  const [status, setStatus] = useState('pending');
  const [data, setData] = useState({ items: [], counts: {} });
  const [openedId, setOpenedId] = useState('');
  const coverTarget = useRef('');
  useLayer(Boolean(openedId), () => setOpenedId(''));
  const [covers, setCovers] = useState([]);
  const [cover, setCover] = useState('');
  const [coverBusy, setCoverBusy] = useState(false);
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const requestRef = useRef(0);
  const load = () => {
    const requestId = ++requestRef.current;
    return api(`/wechat/submissions?status=${status}`)
      .then(next => {
        if (requestId !== requestRef.current) return;
        setData(next);
        onPending?.(next.counts?.pending || 0);
        setOpenedId(current => (next.items || []).some(item => item.id === current) ? current : '');
      })
      .catch(err => { if (requestId === requestRef.current) setError(err.message); });
  };
  useEffect(() => { if (active) load(); }, [active, status]);
  useEffect(() => {
    if (!active) return undefined;
    let stopped = false;
    api('/wechat/covers').then(next => {
      if (stopped) return;
      const remote = next.items || [];
      setCovers(current => {
        const known = new Set(remote.flatMap(item => [item.id, item.mediaId, item.localId].filter(Boolean)));
        const localOnly = current.filter(item => ![item.id, item.mediaId, item.localId].filter(Boolean).some(key => known.has(key)));
        return [...localOnly, ...remote];
      });
    }).catch(() => {});
    return () => { stopped = true; };
  }, [active]);
  const uploadCover = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const type = file.type || '';
    if (type && type !== 'image/png' && type !== 'image/jpeg') {
      setError('请选择 JPG 或 PNG');
      return;
    }
    coverTarget.current = openedId;
    setCoverBusy(true);
    setError('');
    try {
      const response = await fetch(resolveApiUrl(`/api/wechat/cover?name=${encodeURIComponent(file.name || '封面')}`), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': type || 'application/octet-stream', ...authHeaders() },
        body: file,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '封面上传失败');
      const id = result.mediaId || result.localId;
      setCovers(current => [result, ...current.filter(item => item.id !== result.id && (item.mediaId || item.localId) !== id)]);
      if (coverTarget.current !== openedId) return;
      if (id) setCover(id);
      setMessage(result.warning || '封面已放进素材库，并选中这一张');
    } catch (err) {
      setError(err.message);
    } finally {
      setCoverBusy(false);
    }
  };
  const selected = (data.items || []).find(item => item.id === openedId) || null;
  useEffect(() => {
    coverTarget.current = '';
    setCover(selected?.article?.cover || ''); setNote(''); setRejecting(false);
  }, [openedId]);
  const run = async (path, body, success) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api(path, { method: 'POST', body });
      if (success) setMessage(success);
      closeLayer(() => setOpenedId(''));
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const approve = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      let expectedUpdatedAt = selected.updatedAt;
      if (cover && cover !== selected.article?.cover) {
        const saved = await api(`/wechat/submissions/${selected.id}`, { method: 'PATCH', body: { cover, expectedUpdatedAt } });
        expectedUpdatedAt = saved.submission.updatedAt;
        setData(current => ({ ...current, items: current.items.map(item => item.id === selected.id ? saved.submission : item) }));
      }
      await api(`/wechat/submissions/${selected.id}/approve`, { method: 'POST', body: { expectedUpdatedAt } });
      setMessage('已通过，写进草稿箱');
      closeLayer(() => setOpenedId(''));
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const dock = !selected ? null : selected.status !== 'pending' ? <div className="app-dock is-end">
    <button className="app-btn" type="button" disabled={busy} onClick={() => run(`/wechat/submissions/${selected.id}/reopen`, {}, '已退回待审核')}>退回待审核</button>
  </div> : rejecting ? <div className="app-dock">
    <button className="app-btn" type="button" disabled={busy} onClick={() => setRejecting(false)}>取消</button>
    <button className="app-btn quiet" type="button" disabled={busy} onClick={() => run(`/wechat/submissions/${selected.id}/reject`, { note }, '已拒绝')}>确认拒绝</button>
  </div> : <div className="app-dock">
    <button className="app-btn quiet" type="button" disabled={busy || coverBusy} onClick={() => setRejecting(true)}>拒绝</button>
    <button className="app-btn primary" type="button" disabled={busy || coverBusy || !cover} onClick={approve}>通过</button>
  </div>;
  return <div className="app-screen">
    <div className="app-screen-scroll" hidden={Boolean(selected)}>
    <div className="app-segment" role="tablist" aria-label="审核状态">
      {[['pending', '待审核'], ['uploaded', '已入库'], ['rejected', '已拒绝']].map(([id, label]) => (
        <button key={id} className={status === id ? 'is-on' : ''} type="button" disabled={busy || coverBusy} onClick={() => { if (status !== id) { setData(current => ({ ...current, items: [] })); setError(''); setStatus(id); } }}>
          <span>{label}</span>
          <small>{data.counts?.[id] ?? 0}</small>
        </button>
      ))}
    </div>
    {message ? <p className="app-success">{message}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    <div className="app-list">
      {(data.items || []).length ? data.items.map(item => (
        <button className="app-row" type="button" key={item.id} disabled={busy} onClick={() => { setMessage(''); setError(''); setOpenedId(item.id); }}>
          <strong>{item.article?.title || '无标题'}</strong>
          <small>{item.article?.author || '未署名'} · {formatWhen(item.createdAt)}</small>
        </button>
      )) : <div className="app-empty-card">
        <strong>这里是空的</strong>
        <p>换一个状态，或等新的投稿进来。</p>
      </div>}
    </div>
    </div>
    {selected ? <div className="app-screen-scroll">
      <div className="app-detail-bar">
        <button className="app-back" type="button" onClick={() => closeLayer(() => setOpenedId(''))}><ChevronLeft size={18} />返回</button>
        <span className="app-detail-bar-title">{selected.article?.title || '无标题'}</span>
      </div>
      <h2>{selected.article?.title || '无标题'}</h2>
      <p className="app-note">{selected.article?.author || '未署名'} · {formatWhen(selected.createdAt)}</p>
      {message ? <p className="app-success">{message}</p> : null}
      {error ? <p className="app-error">{error} <button className="app-text" type="button" disabled={busy || coverBusy} onClick={() => { setError(''); load(); }}>刷新投稿</button></p> : null}
      {selected.rationale ? <details className="app-fold">
        <summary>写稿理由</summary>
        <Markdown text={selected.rationale} onImage={viewer.onImage} />
      </details> : null}
      <Markdown text={selected.article?.content} onImage={viewer.onImage} empty="没有正文" />
      {selected.status === 'pending' ? <>
        <p className="app-kicker app-section">封面</p>
        <div className="app-covers">
          <label className="app-cover app-cover-add">
            <span className="app-cover-fallback">{coverBusy ? '上传中…' : '相册'}</span>
            <span>{coverBusy ? '请稍候' : '上传封面'}</span>
            <input aria-label="上传封面" type="file" accept="image/png,image/jpeg" disabled={busy || coverBusy} onChange={uploadCover} />
          </label>
          {covers.map(item => {
            const id = item.mediaId || item.localId;
            const image = mediaUrl(item);
            return <button key={item.id || id} type="button" disabled={busy || coverBusy} className={cover === id ? 'app-cover is-on' : 'app-cover'} onClick={() => setCover(id)}>
              {image ? <img src={image} alt="" /> : <span className="app-cover-fallback">无预览</span>}
              <span>{item.name || '封面'}</span>
            </button>;
          })}
        </div>
        {!covers.length ? <p className="app-note">点「上传封面」，从相册选一张 JPG 或 PNG。</p> : null}
        {!cover && !rejecting ? <p className="app-note">选好封面后才能通过。</p> : null}
        {rejecting ? <label className="app-field">拒绝说明
          <input value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="可选。写给下次写稿时看" />
        </label> : null}
      </> : selected.reviewNote ? <p className="app-note">拒绝说明：{selected.reviewNote}</p> : null}
    </div> : null}
    {dock}
    {viewer.node}
  </div>;
}

const COLLECT_PHASE = {
  connecting: '连接浏览器',
  navigating: '打开后台',
  loading_list: '读取列表',
  reading: '读取文章',
  saving: '正在保存',
  complete: '完成',
};

function CollectPage({ active, onOpenArticle }) {
  const [state, setState] = useState(null);
  const [runs, setRuns] = useState([]);
  const [openRun, setOpenRun] = useState('');
  const [hasArticles, setHasArticles] = useState(null);
  const [days, setDays] = useState(3);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [qrUrl, setQrUrl] = useState('');
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const openedRef = useRef(false);
  const daysTouched = useRef(false);
  const scheduleRequest = useRef(0);
  const statusRequest = useRef(null);
  const loadStatus = () => {
    if (statusRequest.current) return statusRequest.current;
    const request = api('/wechat/browser/status')
      .then(next => { setState(next); return next; })
      .catch(err => { setError(err.message); return null; })
      .finally(() => {
        if (statusRequest.current === request) statusRequest.current = null;
      });
    statusRequest.current = request;
    return request;
  };
  const loadDetails = () => Promise.all([
    api('/wechat/sync-runs?limit=4').then(data => setRuns(Array.isArray(data) ? data : (data.items || []))).catch(() => {}),
    api('/wechat/articles?limit=1&pageType=published').then(data => setHasArticles((data.total || 0) > 0)).catch(() => {}),
  ]);
  const load = () => Promise.all([loadStatus(), loadDetails()]);
  const openLogin = async () => {
    setBusy(true);
    setError('');
    try { setState(await api('/wechat/browser/open', { method: 'POST' })); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  const reloadQr = async () => {
    setBusy(true);
    setError('');
    try { setState(await api('/wechat/browser/reload', { method: 'POST' })); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  const signOut = async () => {
    setBusy(true);
    setError('');
    try { setState(await api('/wechat/browser/signout', { method: 'POST' })); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (active) load(); }, [active]);
  useEffect(() => {
    if (!active || !state || state.loggedIn || state.open || openedRef.current) return undefined;
    openedRef.current = true;
    openLogin();
    return undefined;
  }, [active, state?.loggedIn, state?.open]);
  useEffect(() => {
    if (!active) return undefined;
    const previousStatus = state?.collection?.status;
    const shouldPoll = previousStatus === 'running' || (state && !state.loggedIn);
    if (!shouldPoll) return undefined;
    let stopped = false;
    let timer;
    const poll = async () => {
      const next = await loadStatus();
      if (stopped) return;
      // 轮询只查状态；采集刚结束时再刷新记录和文章数。
      if (next && previousStatus === 'running' && next.collection?.status !== 'running') await loadDetails();
      if (!stopped) timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 2000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [active, state?.loggedIn, state?.collection?.status]);
  useEffect(() => {
    if (!active || !state?.qrAvailable) {
      setQrUrl(previous => {
        if (previous) URL.revokeObjectURL(previous);
        return previous ? '' : previous;
      });
      return undefined;
    }
    let stopped = false;
    fetchBlobUrl(`/api/wechat/browser/qr?ts=${state.qrVersion || 0}`)
      .then(url => {
        if (stopped) { URL.revokeObjectURL(url); return; }
        setQrUrl(previous => {
          if (previous) URL.revokeObjectURL(previous);
          return url;
        });
      })
      .catch(() => {});
    return () => { stopped = true; };
  }, [active, state?.qrAvailable, state?.qrVersion]);
  useEffect(() => {
    const stored = state?.automation?.days;
    if (scheduleBusy || daysTouched.current || stored === undefined) return;
    if (stored === null || stored === 'all') setDays(null);
    else if (Number.isInteger(Number(stored)) && Number(stored) > 0) setDays(Number(stored));
  }, [state?.automation?.days, scheduleBusy]);
  const saveSchedule = async (nextDays, nextMinutes) => {
    const requestId = ++scheduleRequest.current;
    setScheduleBusy(true);
    setError('');
    try {
      const saved = await api('/wechat/collect/schedule', { method: 'PUT', body: { intervalMinutes: nextMinutes, days: nextDays } });
      if (requestId !== scheduleRequest.current) return;
      setState(current => (current ? { ...current, automation: saved } : current));
      setMessage(`已改为${saved.days == null ? '全部历史' : `最近 ${saved.days} 天`}，${formatInterval(saved.intervalMinutes)}自动采集`);
    } catch (err) {
      if (requestId !== scheduleRequest.current) return;
      setError(err.message);
      throw err;
    } finally {
      if (requestId === scheduleRequest.current) { daysTouched.current = false; setScheduleBusy(false); }
    }
  };
  const chooseDays = async value => {
    daysTouched.current = true;
    const previous = days;
    setDays(value);
    try { await saveSchedule(value, Number(state?.automation?.intervalMinutes) || 60); }
    catch { setDays(previous); }
  };
  const chooseInterval = async value => {
    try { await saveSchedule(days, value); }
    catch { /* 错误已写在页面上 */ }
  };
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(''), 3600);
    return () => clearTimeout(timer);
  }, [message]);
  const start = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    setState(current => current ? { ...current, collection: { ...(current.collection || {}), status: 'running', phase: current.collection?.phase || 'connecting' } } : current);
    try {
      const result = await api('/wechat/collect', { method: 'POST', body: { pageType: 'published', days } });
      setMessage(result.firstCollection || result.days == null ? '已开始采集全部历史' : `已开始采集最近 ${result.days} 天`);
      await loadStatus();
    } catch (err) {
      setError(err.message);
      setState(current => current?.collection?.status === 'running' ? { ...current, collection: { ...current.collection, status: 'idle', phase: '' } } : current);
    } finally {
      setBusy(false);
    }
  };
  const dayOptions = [...new Set([3, 7, 30, days])].filter(Number.isInteger).sort((a, b) => a - b);
  const collection = state?.collection;
  const running = collection?.status === 'running';
  const phase = COLLECT_PHASE[collection?.phase] || (running ? '进行中' : '等待');
  const heading = running ? phase : !state ? '正在读取' : state.loggedIn ? (collection?.status === 'failed' ? '采集失败' : collection?.status === 'succeeded' ? '采集完成' : '可以采集') : (state.qrAvailable ? '用微信扫码' : '正在准备二维码');
  const dockLabel = running ? '采集中…' : state?.loggedIn ? '开始采集' : state?.qrAvailable ? '刷新二维码' : '打开登录页';
  const dockClick = state?.loggedIn ? start : state?.qrAvailable ? reloadQr : openLogin;
  return <Screen dock={<div className="app-dock">
    <button className={state?.loggedIn ? 'app-btn primary' : 'app-btn'} type="button" disabled={busy || running || scheduleBusy || !state} onClick={dockClick}>{busy && !running ? '请稍候…' : dockLabel}</button>
  </div>}>
    <p className="app-kicker">数据采集</p>
    <h2>{heading}</h2>
    <p className="app-note">{running ? `已发现 ${formatCount(collection?.items ?? 0)} 篇` : state?.loggedIn ? '登录会保留，下次不用再扫。' : '打开微信扫一扫。如果就是这部手机，先截图，再从相册识别。'}</p>
    {message ? <p className="app-success">{message}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    {collection?.error ? <p className="app-error">{collection.error}</p> : null}
    {state && !state.loggedIn ? <div className="app-qr">
      {qrUrl ? <img src={qrUrl} alt="公众号登录二维码" /> : <span>正在准备二维码…</span>}
      <span>确认登录后，这里会自动变成可以采集。</span>
    </div> : null}
    {state?.loggedIn ? <>
      <p className="app-kicker app-section">自动采集</p>
      <div className="app-segment" role="group" aria-label="自动采集间隔">
        {[[60, '每小时'], [360, '每 6 小时'], [1440, '每天']].map(([value, label]) => (
          <button key={value} className={Number(state.automation?.intervalMinutes) === value ? 'is-on' : ''} type="button" disabled={running || scheduleBusy} onClick={() => chooseInterval(value)}>{label}</button>
        ))}
      </div>
      <p className="app-note">{hasArticles === false ? '第一次采集会读取全部历史。下面的天数从下一次开始生效。' : (state.automation?.nextRunAt ? `下次 ${formatWhen(state.automation.nextRunAt)}。点开始采集会立刻再抓一次。` : '点开始采集会立刻抓一次。自动采集按上面的间隔运行。')}</p>
      <div className="app-segment" role="group" aria-label="采集天数">
        {[...dayOptions, null].map(value => (
          <button key={value ?? 'all'} className={days === value ? 'is-on' : ''} type="button" disabled={running || scheduleBusy} onClick={() => chooseDays(value)}>
            <span>{value == null ? '全部历史' : `${value} 天`}</span>
          </button>
        ))}
      </div>
      <div className="app-metrics two">
        <div className="app-metric"><strong>{formatCount(collection?.saved ?? collection?.items ?? 0)}</strong><span>已保存</span></div>
        <div className="app-metric"><strong>{days == null ? '全部历史' : `${days} 天`}</strong><span>采集范围</span></div>
      </div>
      {!running ? <button className="app-text" type="button" disabled={busy} onClick={signOut}>退出采集登录</button> : null}
    </> : null}
    <p className="app-kicker app-section">最近记录</p>
    <div className="app-list">
      {runs.length ? runs.map(run => {
        const changes = Array.isArray(run.changes) ? run.changes : [];
        const open = openRun === run.id;
        return <div className="app-run" key={run.id}>
          <button className="app-run-toggle" type="button" aria-expanded={open} onClick={() => setOpenRun(open ? '' : run.id)}>
            <strong>{run.status === 'succeeded' ? '采集完成' : run.status === 'partial' ? '部分完成' : run.status === 'failed' ? '采集失败' : '采集'}</strong>
            <small>{formatWhen(run.capturedAt || run.createdAt)} · 新增 {formatCount(run.insertedCount ?? 0)} · 更新 {formatCount(run.updatedCount ?? 0)}</small>
          </button>
          {open ? <div className="app-run-changes">
            {changes.length ? changes.map((change, index) => {
              const line = `${change.action === 'inserted' ? '新增' : '更新'}${(change.metrics || []).map(metric => ` · ${metric.label} ${metric.from == null ? '' : `${formatCount(metric.from)} → `}${formatCount(metric.to)}`).join('')}`;
              const title = change.title || '未命名文章';
              return change.contentId ? <button key={`${run.id}-${change.contentId}`} className="app-run-change" type="button" onClick={() => onOpenArticle?.({ id: change.contentId, title })}>
                <strong>{title}</strong>
                <small>{line}</small>
              </button> : <div key={`${run.id}-${index}`}>
                <strong>{title}</strong>
                <small>{line}</small>
              </div>;
            }) : <small>这次没有文章指标变化。</small>}
          </div> : null}
        </div>;
      }) : <div className="app-empty-card"><strong>还没有采集记录</strong><p>完成后，点开记录，再点文章就能看到详情。</p></div>}
    </div>
  </Screen>;
}

function UpdatePage({ active, onBack, onLogout, onAuthError }) {
  // 安装包来自 GitHub Release，由更新按钮下载后交给系统覆盖安装。
  const [release, setRelease] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api('/app-release').then(setRelease).catch(err => {
    if (err.authRequired) onAuthError();
    else setError(err.message);
  });
  useEffect(() => { if (active) load(); }, [active]);
  const newer = Boolean(release?.version) && compareVersion(FRONTEND_VERSION, release.version) < 0;
  const check = async () => {
    setBusy(true);
    setError('');
    try { setRelease(await api('/app-release/check', { method: 'POST', body: {} })); }
    catch (err) {
      if (err.authRequired) onAuthError();
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const update = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    setProgress('');
    try {
      if (!Capacitor.isNativePlatform()) {
        setError('请在手机 App 里点更新');
        return;
      }
      const result = await installApk(resolveApiUrl('/download/android'), ({ received, total }) => {
        if (total > 0) setProgress(`正在下载 ${Math.min(100, Math.round(received / total * 100))}%`);
        else setProgress('正在下载…');
      });
      setMessage(result?.needsPermission
        ? '请允许本应用安装更新，然后再次点更新。'
        : '请在系统窗口里确认更新。覆盖安装会保留登录和数据。');
    } catch (err) {
      setError(err?.message || '更新失败');
    } finally {
      setBusy(false);
      setProgress('');
    }
  };
  return <Screen dock={<div className="app-dock is-bottom">
    <button className="app-btn" type="button" disabled={busy} onClick={check}>{busy && !progress ? '检查中…' : '检查更新'}</button>
    {newer && release?.hasApk ? <button className="app-btn primary" type="button" disabled={busy} onClick={update}>{progress || (busy ? '正在更新…' : '更新')}</button> : null}
  </div>}>
    <button className="app-back" type="button" onClick={onBack}><ChevronLeft size={18} />返回</button>
    <p className="app-kicker">版本</p>
    <h2>{newer ? `可以更新到 ${release.version}` : release?.version ? '已是最新' : '正在检查版本'}</h2>
    <p className="app-note">{newer ? '点更新后，系统会请你确认安装。登录和数据都会保留。' : '点检查更新，确认手机上是不是最新版本。'}</p>
    <div className="app-metrics two">
      <div className="app-metric"><strong>v{FRONTEND_VERSION}</strong><span>正在使用</span></div>
      <div className="app-metric"><strong>{release?.version ? `v${release.version}` : '未检查'}</strong><span>最新 Release</span></div>
    </div>
    {release?.notes ? <p className="app-release">{release.notes}</p> : null}
    {message ? <p className="app-success">{message}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    <button className="app-btn quiet app-logout" type="button" onClick={onLogout}>退出登录</button>
  </Screen>;
}

const EVOLUTION_SECTIONS = [
  { id: 'published', label: '近作' },
  { id: 'cohorts', label: '归因' },
  { id: 'predictions', label: '预测' },
  { id: 'hypotheses', label: '假设' },
  { id: 'rules', label: '规则' },
  { id: 'decisions', label: '决策' },
  { id: 'analysis', label: '复盘' },
  { id: 'log', label: '措辞' },
];
const RULE_SOURCE = { human: '人工', rejection: '拒稿', repeated: '连续出现' };
const RULE_STATUS = { active: '生效', disabled: '停用', proposed: '待确认' };
const HYPOTHESIS_DIMENSION = { topic: '选题', framework: '框架', angle: '角度', opening: '开篇', ending: '结尾', titleStyle: '标题句式', visual: '配图', emphasis: '强调', wording: '措辞' };
const HYPOTHESIS_STATUS = { pending: '待验证', supported: '已验证', rejected: '已否定' };
const PREDICTION_STATUS = { pending: '待验证', confirmed: '命中', missed: '未中' };
const FEATURE_LABELS = [['topic', '选题'], ['framework', '框架'], ['angle', '角度'], ['opening', '开篇'], ['ending', '结尾'], ['titleStyle', '标题句式'], ['visual', '配图'], ['emphasis', '强调']];
const DECISION_TYPE_LABEL = { rule: '全局记忆', hypothesis: '假设', feature: '特征' };
const DECISION_ACTION_LABEL = { auto_active: '自动生效', proposed: '提议待确认', confirmed: '人工确认', override: '人工撤回' };
const BASIS_LABEL = { '24h': '24 小时', '72h': '72 小时', total: '累计' };

function evolutionRounds(markdown) {
  const text = String(markdown || '').trim();
  if (!text) return [];
  const stamp = value => {
    const heading = String(value).split('\n', 1)[0].replace(/^##\s+/, '');
    const match = heading.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
    return match ? Date.parse(`${match[1]}T${match[2]}:00+08:00`) : 0;
  };
  return text.split(/\n(?=## )/)
    .map(part => part.trim())
    .filter(Boolean)
    .sort((left, right) => stamp(right) - stamp(left));
}

function EvolutionPage({ active, onOpenArticle }) {
  const viewer = useImageViewer();
  const [memory, setMemory] = useState(null);
  const [section, setSection] = useState('published');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ruleText, setRuleText] = useState('');
  const [editingId, setEditingId] = useState('');
  const [draft, setDraft] = useState({ topic: '', framework: '' });
  const wasActiveRef = useRef(false);

  const load = ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setError('');
    return api('/wechat/evolution')
      .then(data => setMemory(data))
      .catch(err => setError(err.message))
      .finally(() => { if (!silent) setLoading(false); });
  };

  useEffect(() => { if (active) load(); }, [active]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 2400);
    return () => clearTimeout(timer);
  }, [notice]);

  // 写稿记忆变动被动刷新：Agent 或其他端写入后推一条 changed，这里静默重拉；
  // 30 秒兜底轮询防止 SSE 被中间层掐断。手机 App 走绝对地址 + 会话令牌查询参数，
  // 因为 EventSource 不能带 Authorization 头、WebView 也不收跨站 Cookie。
  useEffect(() => {
    if (!active) { wasActiveRef.current = false; return undefined; }
    let stopped = false;
    let fallbackTimer;
    let eventSource = null;
    let refreshing = false;
    let queued = false;

    const scheduleFallback = () => {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = window.setTimeout(requestRefresh, 30_000);
    };
    const requestRefresh = async () => {
      if (stopped) return;
      scheduleFallback();
      if (document.visibilityState !== 'visible' || busy || editingId) return;
      if (refreshing) { queued = true; return; }
      refreshing = true;
      do {
        queued = false;
        try { await load({ silent: true }); } catch { /* 保留现有内容，SSE 重连或兜底轮询会再试。 */ }
      } while (queued && !stopped);
      refreshing = false;
    };
    const connect = () => {
      if (eventSource || stopped || document.visibilityState !== 'visible' || busy || editingId) return;
      const token = getSessionToken();
      const eventsUrl = resolveApiUrl('/api/wechat/evolution/events') + (token ? `?token=${encodeURIComponent(token)}` : '');
      eventSource = new EventSource(eventsUrl);
      eventSource.onmessage = () => { requestRefresh(); };
    };
    const disconnect = () => {
      eventSource?.close();
      eventSource = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { connect(); requestRefresh(); }
      else disconnect();
    };

    connect();
    scheduleFallback();
    // 首次挂载已有 loading 请求；只有从其他菜单回来时才立即补一次。
    if (wasActiveRef.current === false) requestRefresh();
    wasActiveRef.current = true;
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      window.clearTimeout(fallbackTimer);
      disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, busy, editingId]);

  const run = async (action, message) => {
    setBusy(true);
    setError('');
    try {
      await action();
      if (message) setNotice(message);
    } catch (err) {
      setError(err.message || '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const published = memory?.publishedRecent ?? null;
  const items = published?.items ?? [];
  const rules = memory?.standingRules ?? [];
  const cohorts = memory?.cohorts ?? null;
  const hypotheses = memory?.hypotheses ?? [];
  const predictions = memory?.predictions ?? [];
  const decisions = memory?.decisions ?? [];
  const features = memory?.features ?? [];
  const analysis = memory?.latestAnalysis || '';
  const logRounds = useMemo(() => evolutionRounds(memory?.evolutionLog || ''), [memory?.evolutionLog]);
  const baseline = published?.baseline ?? {};
  const windowDays = published?.windowDays || baseline.windowDays || 7;
  const activeAiDecisions = decisions.filter(decision => decision.actor === 'ai' && !decision.overridden).length;
  const emptyAll = !loading && !error && !published && !rules.length && !analysis && !logRounds.length && !hypotheses.length && !predictions.length && !decisions.length;
  const featureOf = item => features.find(feature =>
    (feature.id && feature.id === item.id) || (feature.title && feature.title === item.title)) || {};
  const sectionCount = {
    predictions: predictions.filter(prediction => prediction.status === 'pending').length,
    hypotheses: hypotheses.filter(hypothesis => hypothesis.status === 'pending').length,
    rules: rules.filter(rule => rule.status === 'active').length,
    decisions: activeAiDecisions,
  };

  const patchHypothesis = (hypothesis, status) => run(async () => {
    const data = await api('/wechat/evolution/hypotheses', {
      method: 'PUT',
      body: { hypotheses: [{ ...hypothesis, status }] },
    });
    setMemory(current => ({ ...(current || {}), hypotheses: data.hypotheses || [] }));
  }, `假设已标记为${HYPOTHESIS_STATUS[status] || status}`);

  const resolvePrediction = (prediction, status) => run(async () => {
    const data = await api(`/wechat/evolution/predictions/${encodeURIComponent(prediction.id)}/resolve`, {
      method: 'POST',
      body: { status },
    });
    if (data?.memory) setMemory(data.memory); else await load({ silent: true });
  }, `预测已标记为${PREDICTION_STATUS[status] || status}`);

  const removePrediction = id => run(async () => {
    const data = await api(`/wechat/evolution/predictions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (data?.memory) setMemory(data.memory); else await load({ silent: true });
  }, '已删除这条预测');

  const patchRule = (id, patch, message) => run(async () => {
    const data = await api(`/wechat/evolution/standing-rules/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
    setMemory(current => ({ ...(current || {}), standingRules: data.standingRules || [] }));
  }, message);

  const removeRule = id => run(async () => {
    const data = await api(`/wechat/evolution/standing-rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
    setMemory(current => ({ ...(current || {}), standingRules: data.standingRules || [] }));
  }, '已删除这条记忆');

  const addRule = text => run(async () => {
    const body = String(text || '').trim();
    if (!body) return;
    const data = await api('/wechat/evolution/standing-rules', {
      method: 'POST',
      body: { text: body, source: 'human' },
    });
    setMemory(current => ({ ...(current || {}), standingRules: data.standingRules || [] }));
    setRuleText('');
  }, '全局记忆已保存');

  const overrideDecision = id => run(async () => {
    const data = await api(`/wechat/evolution/decisions/${encodeURIComponent(id)}/override`, {
      method: 'POST',
      body: { actor: 'human' },
    });
    if (data?.memory) setMemory(data.memory); else await load({ silent: true });
  }, '已撤回这条 AI 决策');

  const startEdit = item => {
    const feature = featureOf(item);
    setDraft({ topic: feature.topic || '', framework: feature.framework || '' });
    setEditingId(item.id || item.title || '');
  };

  const saveFeature = item => run(async () => {
    const topic = String(draft.topic || '').trim();
    const framework = String(draft.framework || '').trim();
    if (!topic && !framework) { setEditingId(''); return; }
    const data = await api('/wechat/evolution/features', {
      method: 'PUT',
      body: { features: [{ id: item.id, title: item.title || item.id, topic, framework, confidence: 1, source: 'manual' }] },
    });
    if (data?.memory) setMemory(data.memory); else await load({ silent: true });
    setEditingId('');
  }, '已覆盖 AI 打标');

  const featureTags = item => {
    const feature = featureOf(item);
    const tags = FEATURE_LABELS.filter(([key]) => feature[key]);
    if (!tags.length) return <div className="app-evo-tags"><span className="app-evo-tag is-empty">AI 未打标</span></div>;
    return <div className="app-evo-tags">
      {tags.map(([key, label]) => (
        <span key={key} className={`app-evo-tag ${key === 'topic' ? 'is-topic' : key === 'framework' ? 'is-framework' : ''}`}>
          {key === 'topic' || key === 'framework' ? feature[key] : `${label} ${feature[key]}`}
        </span>
      ))}
    </div>;
  };

  const evolutionPill = (value, text) => <span className={`app-evo-pill ${value}`}>{text}</span>;

  return <Screen>
    <div className="app-evo-head">
      <div>
        <p className="app-kicker">写稿记忆</p>
        <h2>进化</h2>
      </div>
      <button className="app-evo-refresh" type="button" onClick={() => load()} disabled={loading}>
        <RefreshCw size={13} className={loading ? 'spin' : ''} />刷新
      </button>
    </div>
    <div className="app-evo-tabs" role="tablist" aria-label="进化分区">
      {EVOLUTION_SECTIONS.map(tab => (
        <button key={tab.id} role="tab" aria-selected={section === tab.id} className={section === tab.id ? 'is-on' : ''} type="button" onClick={() => setSection(tab.id)}>
          {tab.label}
          {sectionCount[tab.id] ? <i>{sectionCount[tab.id] > 99 ? '99+' : sectionCount[tab.id]}</i> : null}
        </button>
      ))}
    </div>
    {notice ? <p className="app-success">{notice}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    {loading && !memory ? <p className="app-empty"><LoaderCircle size={18} className="spin" /> 正在读取进化记忆…</p> : null}
    {!loading && !error ? (emptyAll ? <div className="app-evo-empty">
      <div className="app-evo-empty-icon"><TrendingUp size={22} /></div>
      <strong>还没有进化记忆</strong>
      <p>写稿 Agent 完成近作落盘与表现复盘后，数据会出现在这里。</p>
    </div> : null) : null}

    {!emptyAll && !error && section === 'published' ? <>
      <div className="app-evo-baseline">
        <div className="app-evo-baseline-title">近 {windowDays} 天对照基准</div>
        <div className="app-evo-baseline-grid">
          <div><span>篇数</span><strong>{formatCount(baseline.publishedCount ?? items.length)}</strong></div>
          <div><span>已打标</span><strong>{cohorts?.coverage?.featured ?? 0}/{cohorts?.coverage?.total ?? items.length}</strong></div>
          <div><span>阅读中位</span><strong>{formatCount(baseline.medianReads)}</strong></div>
          <div><span>点赞中位</span><strong>{formatCount(baseline.medianLikes)}</strong></div>
        </div>
        {cohorts?.basis ? <p className="app-evo-sub">本轮统计口径 {BASIS_LABEL[cohorts.basis] || cohorts.basis}，不要跨口径比较。</p> : null}
      </div>
      {cohorts?.featureCoverage?.missingNote > 0 ? <p className="app-evo-coverage-note">
        有 {cohorts.featureCoverage.missingNote} 篇没填 note，相关维度覆盖率会偏低，低于 50% 时不下结论。
      </p> : null}
      {items.length ? items.map(item => (
        <article className="app-evo-card" key={item.id || item.title}>
          <div className="app-evo-card-head">
            <strong className="app-evo-item-title">{item.title || item.id || '无标题'}</strong>
            <span className="app-evo-card-meta">{formatWhen(item.publishedAt)} · 阅读次数 {formatCount(item.reads)} · 人数 {formatCount(item.readers)}</span>
          </div>
          {featureTags(item)}
          {item.note ? <p className="app-evo-sub">{item.note}</p> : null}
          <div className="app-evo-actions">
            <button className="app-chip-btn is-ghost" type="button" disabled={busy} onClick={() => startEdit(item)}>覆盖打标</button>
            {item.id ? <button className="app-chip-btn is-ghost" type="button" onClick={() => onOpenArticle?.({ id: item.id, title: item.title })}>详情</button> : null}
          </div>
          {editingId === (item.id || item.title) ? <div className="app-evo-editor">
            <select value={draft.topic} onChange={event => setDraft(current => ({ ...current, topic: event.target.value }))}>
              <option value="">选题…</option>
              {(cohorts?.taxonomy?.topics || []).map(value => <option key={value} value={value}>{value}</option>)}
            </select>
            <select value={draft.framework} onChange={event => setDraft(current => ({ ...current, framework: event.target.value }))}>
              <option value="">框架…</option>
              {(cohorts?.taxonomy?.frameworks || []).map(value => <option key={value} value={value}>{value}</option>)}
            </select>
            <button className="app-chip-btn is-primary" type="button" disabled={busy} onClick={() => saveFeature(item)}>保存</button>
            <button className="app-chip-btn is-ghost" type="button" onClick={() => setEditingId('')}>取消</button>
          </div> : null}
        </article>
      )) : <p className="app-note">近作快照尚未写入。</p>}
    </> : null}

    {!emptyAll && !error && section === 'cohorts' ? (cohorts ? <>
      <div className="app-evo-baseline">
        <div className="app-evo-baseline-title">对照说明</div>
        <div className="app-evo-baseline-grid">
          <div><span>指标口径</span><strong>{BASIS_LABEL[cohorts.basis] || cohorts.basis || '24 小时'}</strong></div>
          <div><span>纳入篇数</span><strong>{cohorts.basisCount ?? 0}/{cohorts.coverage?.total ?? items.length}</strong></div>
          <div><span>基准阅读</span><strong>{formatCount(cohorts.dimensions?.topic?.baseline)}</strong></div>
          <div><span>可靠样本</span><strong>≥ {cohorts.dimensions?.topic?.minCohort ?? 3} 篇</strong></div>
        </div>
        {cohorts.featureCoverage?.missingNote > 0 ? <p className="app-evo-coverage-note">
          {cohorts.featureCoverage.missingNote} 篇缺 note，覆盖率低于 50% 的维度只作线索。
        </p> : null}
      </div>
      {FEATURE_LABELS.map(([dimension, label]) => {
        const dim = cohorts.dimensions?.[dimension];
        if (!dim?.groups?.length) return null;
        return <details className="app-evo-dim" key={dimension}>
          <summary>
            {label}
            <span className="app-evo-dim-count">覆盖 {Math.round((dim.coverage ?? 0) * 100)}% · {dim.groups.length} 组</span>
          </summary>
          <div className="app-evo-dim-body">
            {dim.groups.map(group => {
              const pct = group.lift == null ? null : Math.round(group.lift * 100);
              const dir = pct == null ? '' : pct > 0 ? 'is-up' : pct < 0 ? 'is-down' : '';
              return <div className="app-evo-row" key={group.value}>
                <div>
                  <div className="app-evo-row-name">{group.value}</div>
                  <div className="app-evo-row-meta">{group.count} 篇 · 中位 {formatCount(group.medianReads)}{group.reliable ? '' : ' · 样本少'}</div>
                </div>
                <div className="app-evo-lift">
                  <b className={dir}>{pct == null ? '—' : `${pct > 0 ? '+' : ''}${pct}%`}</b>
                  <span className="app-evo-lift-bar"><i className={dir} style={{ width: `${Math.min(100, Math.abs(pct || 0))}%` }} /></span>
                </div>
              </div>;
            })}
          </div>
        </details>;
      })}
      {!FEATURE_LABELS.some(([dimension]) => cohorts.dimensions?.[dimension]?.groups?.length) ? <p className="app-note">还没有可统计的标签。先让近作 note 带上「选题:…；框架:…」，或在近作里覆盖打标。</p> : null}
    </> : <p className="app-note">还没有分组统计。写稿 Agent 落盘近作并打标后会生成。</p>) : null}

    {!emptyAll && !error && section === 'predictions' ? (predictions.length ? predictions.map(prediction => {
      const ev = prediction.evaluation;
      const status = prediction.status || 'pending';
      const suggested = ev?.suggestedStatus;
      const pill = status === 'confirmed' ? 'confirmed' : status === 'missed' ? 'missed' : 'pending';
      return <article className="app-evo-card" key={prediction.id}>
        <div className="app-evo-card-head">
          {evolutionPill(pill, PREDICTION_STATUS[status] || status)}
          <span className="app-evo-pill">{HYPOTHESIS_DIMENSION[prediction.dimension] || prediction.dimension}</span>
          <span className="app-evo-card-meta">
            预期 ≥ +{Math.round((prediction.expectedLift ?? 0.2) * 100)}%
            {ev?.lift != null ? ` · 实际 ${ev.lift > 0 ? '+' : ''}${Math.round(ev.lift * 100)}%` : ''}
          </span>
        </div>
        <strong className="app-evo-claim">{prediction.claim}</strong>
        {ev ? <p className="app-evo-sub">
          <strong>cohort 研判：</strong>
          {suggested === 'confirmed' ? '命中' : suggested === 'missed' ? '未中' : '样本不足，先观察'}
          {` · ${ev.value} 样本 ${ev.count}，lift ${ev.lift == null ? '—' : `${ev.lift > 0 ? '+' : ''}${Math.round(ev.lift * 100)}%`}`}
          {ev.reliable ? '' : '（样本少）'}
        </p> : null}
        <div className="app-evo-actions">
          {suggested && suggested !== 'pending' && status === 'pending'
            ? <button className="app-chip-btn is-primary" type="button" disabled={busy} onClick={() => resolvePrediction(prediction, suggested)}>采纳 AI 研判</button>
            : null}
          {status !== 'confirmed' ? <button className="app-chip-btn" type="button" disabled={busy} onClick={() => resolvePrediction(prediction, 'confirmed')}>标记命中</button> : null}
          {status !== 'missed' ? <button className="app-chip-btn" type="button" disabled={busy} onClick={() => resolvePrediction(prediction, 'missed')}>标记未中</button> : null}
          {status !== 'pending' ? <button className="app-chip-btn is-ghost" type="button" disabled={busy} onClick={() => resolvePrediction(prediction, 'pending')}>退回</button> : null}
          <button className="app-chip-btn is-ghost" type="button" disabled={busy} onClick={() => removePrediction(prediction.id)}>删除</button>
        </div>
      </article>;
    }) : <p className="app-note">还没有写前预测。Agent 动笔前登记「预计某类选题/框架的 24h 阅读高于基准多少」，发布后这里会自动判定命中或未中。</p>) : null}

    {!emptyAll && !error && section === 'hypotheses' ? (hypotheses.length ? hypotheses.map(hypothesis => {
      const ev = hypothesis.cohortEvidence;
      return <article className="app-evo-card" key={hypothesis.id}>
        <div className="app-evo-card-head">
          {evolutionPill(hypothesis.status, HYPOTHESIS_STATUS[hypothesis.status] || hypothesis.status)}
          <span className="app-evo-pill">{HYPOTHESIS_DIMENSION[hypothesis.dimension] || hypothesis.dimension}</span>
          <span className="app-evo-card-meta">证据 {hypothesis.evidenceArticleIds?.length || 0} 篇 · 置信 {Math.round((hypothesis.confidence ?? 0) * 100)}%</span>
        </div>
        <strong className="app-evo-claim">{hypothesis.claim}</strong>
        {ev ? <p className="app-evo-sub">
          <strong>AI 建议：</strong>
          {ev.suggestedStatus === 'supported' ? '支持' : ev.suggestedStatus === 'rejected' ? '否定' : '样本不足，先观察'}
          {ev.suggestedStatus !== 'pending'
            ? ` · ${HYPOTHESIS_DIMENSION[ev.dimension] || ev.dimension}·${ev.value}，lift ${ev.lift > 0 ? '+' : ''}${Math.round(ev.lift * 100)}%，样本 ${ev.count}，置信 ${Math.round((ev.confidence ?? 0) * 100)}%`
            : ` · ${ev.value} 样本 ${ev.count}${ev.reliable ? '' : '（偏少）'}`}
        </p> : null}
        <div className="app-evo-actions">
          {ev && (ev.suggestedStatus === 'supported' || ev.suggestedStatus === 'rejected') && hypothesis.status !== ev.suggestedStatus
            ? <button className="app-chip-btn is-primary" type="button" disabled={busy} onClick={() => patchHypothesis(hypothesis, ev.suggestedStatus)}>采纳 AI 建议</button>
            : null}
          {hypothesis.status !== 'supported' ? <button className="app-chip-btn" type="button" disabled={busy} onClick={() => patchHypothesis(hypothesis, 'supported')}>标记已验证</button> : null}
          {hypothesis.status !== 'rejected' ? <button className="app-chip-btn" type="button" disabled={busy} onClick={() => patchHypothesis(hypothesis, 'rejected')}>标记已否定</button> : null}
          {hypothesis.status !== 'pending' ? <button className="app-chip-btn is-ghost" type="button" disabled={busy} onClick={() => patchHypothesis(hypothesis, 'pending')}>退回</button> : null}
        </div>
      </article>;
    }) : <p className="app-note">还没有假设。Agent 会按选题/框架归因把可验证判断写入台账。</p>) : null}

    {!emptyAll && !error && section === 'rules' ? <>
      <form className="app-evo-inline-form" onSubmit={event => { event.preventDefault(); addRule(ruleText); }}>
        <input value={ruleText} onChange={event => setRuleText(event.target.value)} placeholder="写一条可对照正文的全局记忆…" maxLength={200} />
        <button className="app-chip-btn is-primary" type="submit" disabled={busy || !ruleText.trim()}>添加</button>
      </form>
      {rules.length ? rules.map(rule => (
        <article className={`app-evo-card ${rule.status === 'disabled' ? 'is-muted' : ''}`} key={rule.id}>
          <div className="app-evo-card-head">
            {evolutionPill(rule.status, RULE_STATUS[rule.status] || rule.status)}
            {rule.autoActive ? <span className="app-evo-pill ai">AI 自动生效</span> : null}
            {rule.promotedBy === 'agent' && rule.status === 'proposed' ? <span className="app-evo-pill ai">AI 提议 {Math.round((rule.confidence ?? 0) * 100)}%</span> : null}
            <span className="app-evo-card-meta">{RULE_SOURCE[rule.source] || '人工'}</span>
          </div>
          <strong className="app-evo-claim">{rule.text}</strong>
          {rule.sourceNote ? <p className="app-evo-sub">{rule.sourceNote}</p> : null}
          <div className="app-evo-actions">
            {rule.status === 'proposed' ? <button className="app-chip-btn is-primary" type="button" disabled={busy} onClick={() => patchRule(rule.id, { status: 'active' }, '这条记忆已生效')}>确认生效</button> : null}
            {rule.status === 'active' ? <button className="app-chip-btn" type="button" disabled={busy} onClick={() => patchRule(rule.id, { status: 'disabled' }, '已停用')}>停用</button> : null}
            {rule.status === 'disabled' ? <button className="app-chip-btn" type="button" disabled={busy} onClick={() => patchRule(rule.id, { status: 'active' }, '已重新生效')}>启用</button> : null}
            {rule.autoActive && rule.status === 'active' && rule.decisionId ? <button className="app-chip-btn is-ghost" type="button" disabled={busy} onClick={() => overrideDecision(rule.decisionId)}>撤回 AI 决策</button> : null}
            <button className="app-chip-btn is-ghost" type="button" disabled={busy} onClick={() => removeRule(rule.id)}>删除</button>
          </div>
        </article>
      )) : <p className="app-note">还没有全局记忆。写在这里的句子会一直留给每一篇。</p>}
    </> : null}

    {!emptyAll && !error && section === 'decisions' ? (decisions.length ? decisions.map(decision => (
      <article className={`app-evo-card ${decision.overridden ? 'is-muted' : ''}`} key={decision.id}>
        <div className="app-evo-card-head">
          {evolutionPill(decision.actor === 'ai' ? 'ai' : 'human', decision.actor === 'ai' ? 'AI' : '人工')}
          <span className="app-evo-pill">{DECISION_TYPE_LABEL[decision.type] || decision.type || '决策'}</span>
          <span className="app-evo-card-meta">{DECISION_ACTION_LABEL[decision.action] || decision.action}</span>
        </div>
        <p className="app-evo-sub">{decision.summary}</p>
        {decision.evidence && Object.keys(decision.evidence).length ? <p className="app-evo-sub">
          {Object.entries(decision.evidence).map(([key, value]) => `${key}: ${String(value)}`).join(' · ')}
        </p> : null}
        <div className="app-evo-actions">
          {decision.actor === 'ai' && !decision.overridden ? <button className="app-chip-btn is-danger" type="button" disabled={busy} onClick={() => overrideDecision(decision.id)}>撤回</button> : null}
          <span className="app-evo-card-meta">{decision.createdAt ? formatWhen(decision.createdAt) : ''}</span>
        </div>
      </article>
    )) : <p className="app-note">还没有 AI 决策记录。Agent 提议且证据充分的规则自动生效后，会出现在这里，可逐条撤回。</p>) : null}

    {!emptyAll && !error && section === 'analysis' ? (analysis
      ? <div className="app-evo-round"><Markdown text={analysis} onImage={viewer.onImage} /></div>
      : <p className="app-note">本轮复盘尚未写入。</p>) : null}

    {!emptyAll && !error && section === 'log' ? (logRounds.length ? <>
      {logRounds.map((round, index) => <div className="app-evo-round" key={`${index}:${round.slice(0, 40)}`}><Markdown text={round} onImage={viewer.onImage} /></div>)}
      <p className="app-evo-meta">只保留最近 {memory?.evolutionLogLimit || 12} 轮，新的在前</p>
    </> : <p className="app-note">还没有措辞观察。这里只留近作原句里的新问题。</p>) : null}
    {viewer.node}
  </Screen>;
}

function AppShell({ onLogout, onAuthError }) {
  const known = id => TABS.some(([tabId]) => tabId === id) || id === 'update';
  const initial = known(window.location.hash.slice(1)) ? window.location.hash.slice(1) : 'home';
  const [tab, setTab] = useState(initial);
  const [seen, setSeen] = useState(() => new Set([initial]));
  const [pending, setPending] = useState(0);
  const [focus, setFocus] = useState(null);
  const choose = (id, article, returnTo) => {
    if (article) setFocus({ token: Date.now(), article, returnTo: returnTo || '' });
    setTab(id);
    if (window.location.hash !== `#${id}`) window.location.hash = id;
  };
  useEffect(() => {
    setSeen(current => {
      if (current.has(tab)) return current;
      const next = new Set(current);
      next.add(tab);
      return next;
    });
  }, [tab]);
  useEffect(() => {
    const syncHash = () => {
      const id = window.location.hash.slice(1);
      setTab(known(id) ? id : 'home');
    };
    window.addEventListener('hashchange', syncHash);
    let removed = false;
    let listener;
    CapApp.addListener('backButton', () => {
      if (window.history.state?.appLayer) {
        if (window.history.state.returnTab) window.history.go(-2);
        else window.history.back();
        return;
      }
      const id = window.location.hash.slice(1);
      if (id && id !== 'home') {
        window.location.hash = 'home';
        return;
      }
      CapApp.exitApp();
    }).then(handle => {
      listener = handle;
      if (removed) handle.remove();
    });
    return () => {
      removed = true;
      window.removeEventListener('hashchange', syncHash);
      listener?.remove();
    };
  }, []);
  return <div className="app-root">
    <main className="app-body">
      {seen.has('home') ? <div className={tab === 'home' ? 'app-page' : 'app-page is-off'}><HomePage active={tab === 'home'} onOpen={choose} onPending={setPending} /></div> : null}
      {seen.has('articles') ? <div className={tab === 'articles' ? 'app-page' : 'app-page is-off'}><ArticlesPage active={tab === 'articles'} focus={focus} /></div> : null}
      {seen.has('review') ? <div className={tab === 'review' ? 'app-page' : 'app-page is-off'}><ReviewPage active={tab === 'review'} onPending={setPending} /></div> : null}
      {seen.has('collect') ? <div className={tab === 'collect' ? 'app-page' : 'app-page is-off'}><CollectPage active={tab === 'collect'} onOpenArticle={article => choose('articles', article, 'collect')} /></div> : null}
      {seen.has('evolution') ? <div className={tab === 'evolution' ? 'app-page' : 'app-page is-off'}><EvolutionPage active={tab === 'evolution'} onOpenArticle={article => choose('articles', article, 'evolution')} /></div> : null}
      {seen.has('update') ? <div className={tab === 'update' ? 'app-page' : 'app-page is-off'}><UpdatePage active={tab === 'update'} onBack={() => choose('home')} onLogout={onLogout} onAuthError={onAuthError} /></div> : null}
    </main>
    <nav className="app-tabs" aria-label="App 导航" hidden={tab === 'update'}>
      {TABS.map(([id, label, Icon]) => <button key={id} type="button" className={tab === id ? 'is-on' : ''} onClick={() => choose(id)}>
        <Icon size={20} strokeWidth={1.8} />
        {label}
        {id === 'review' && pending > 0 ? <i className="app-tab-badge">{pending > 99 ? '99+' : pending}</i> : null}
      </button>)}
    </nav>
  </div>;
}

function App() {
  const [ready, setReady] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [bootError, setBootError] = useState('');
  const [bootAttempt, setBootAttempt] = useState(0);
  useEffect(() => {
    let stopped = false;
    // 已登录过（本地有令牌）就直接进入，首页立刻开始加载，不再先等一次会话校验；
    // 会话校验放到后台并行跑，失效再退回登录页。
    const hasToken = Boolean(getSessionToken());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    setBootError('');
    if (hasToken) { setAuthed(true); setReady(true); }
    else { setAuthed(false); setReady(false); }
    api('/auth/session', { signal: controller.signal })
      .then(data => {
        if (stopped) return;
        const ok = !data.authRequired || data.authenticated;
        setAuthed(ok);
        if (!ok) clearSessionToken();
        setReady(true);
      })
      .catch(err => {
        if (stopped) return;
        // 已有令牌时，网络抖动不打断已进入的界面；否则给出重试提示。
        if (hasToken) { setAuthed(true); return; }
        setAuthed(false);
        setReady(true);
        if (!err.authRequired) {
          setBootError(err.name === 'AbortError' ? '连接服务器超时，请检查网络后重试' : '无法连接服务，请检查网络后重试');
        }
      })
      .finally(() => clearTimeout(timer));
    return () => { stopped = true; clearTimeout(timer); controller.abort(); };
  }, [bootAttempt]);
  const logout = async () => {
    try { await api('/auth/logout', { method: 'POST', body: {} }); } catch { /* 仍清除本地令牌 */ }
    clearSessionToken();
    setAuthed(false);
  };
  if (!ready) return <p className="app-empty app-boot">正在打开…</p>;
  if (bootError) return <div className="app-boot">
    <p className="app-empty">{bootError}</p>
    <button className="app-btn primary" type="button" style={{ marginTop: 16 }} onClick={() => setBootAttempt(n => n + 1)}>重试</button>
  </div>;
  if (!authed) return <LoginScreen onSuccess={() => setAuthed(true)} />;
  return <AppShell onLogout={logout} onAuthError={() => { clearSessionToken(); setAuthed(false); }} />;
}

createRoot(document.getElementById('root')).render(<App />);
