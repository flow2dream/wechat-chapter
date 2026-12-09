import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Check, ChevronLeft, Download, FileText, LayoutDashboard, RefreshCw, Search } from 'lucide-react';
import './app.css';
import frontendMeta from './version.json';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { installApk } from '@bangnote/apk-install';
import { renderMarkdownHtml } from './markdown.js';
import { authHeaders, clearSessionToken, resolveApiUrl, setSessionToken } from '../lib/api-base.js';

const FRONTEND_VERSION = String(frontendMeta.version || '0.0.0');
const TABS = [
  ['home', '概览', LayoutDashboard],
  ['articles', '文章', FileText],
  ['review', '审核', Check],
  ['collect', '采集', Download],
  ['update', '更新', RefreshCw],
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

function formatWhen(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '暂无';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

function formatCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return number.toLocaleString('zh-CN');
}

function Markdown({ text, empty = '' }) {
  const html = useMemo(() => renderMarkdownHtml(text), [text]);
  if (!html) return empty ? <p className="app-note">{empty}</p> : null;
  return <div className="app-markdown" dangerouslySetInnerHTML={{ __html: html }} />;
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

function ArticleRow({ item, onClick }) {
  return <button className="app-row" type="button" onClick={onClick}>
    <strong>{item.title || '无标题'}</strong>
    <small>{item.author || '未署名'} · {formatWhen(item.publishedAt || item.createdAt)}</small>
    <em>{formatCount(item.reads)}</em>
  </button>;
}

function closeLayer(fallback) {
  if (window.history.state?.appLayer) window.history.back();
  else fallback();
}

function useLayer(open, close) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return undefined;
    window.history.pushState({ appLayer: true }, '');
    const onPop = () => closeRef.current();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open]);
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
    <div className="app-gate-copy">
      <p className="app-kicker">稿序</p>
      <h1>先看数据，再处理稿件</h1>
      <p>输入访问密码。页面只属于这个 App。</p>
    </div>
    <div className="app-gate-form">
      <label className="app-field">访问密码
        <input type="password" value={password} autoFocus onChange={event => setPassword(event.target.value)} placeholder="至少 8 位" />
      </label>
      {error ? <p className="app-error">{error}</p> : null}
      <button className="app-btn primary" type="submit" disabled={busy || !password}>{busy ? '正在进入…' : '进入'}</button>
    </div>
  </form>;
}

function ReadTrend({ points }) {
  const series = (Array.isArray(points) ? points : [])
    .map(point => ({ day: String(point.day || ''), value: Number(point.daily?.reads?.value) || 0 }))
    .filter(point => point.day);
  if (series.length < 2) return null;
  const width = 320;
  const height = 128;
  const padX = 4;
  const padY = 12;
  const max = Math.max(...series.map(point => point.value), 1);
  const x = index => padX + (series.length === 1 ? 0 : index / (series.length - 1)) * (width - padX * 2);
  const y = value => height - padY - (value / max) * (height - padY * 2);
  const line = series.map((point, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(series.length - 1).toFixed(1)},${height - padY} L${x(0).toFixed(1)},${height - padY} Z`;
  const label = day => day.slice(5).replace('-', '/');
  return <figure className="app-chart">
    <figcaption className="app-kicker">近 30 天新增阅读</figcaption>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="近 30 天新增阅读折线">
      <path d={area} fill="rgba(59, 110, 245, 0.12)" />
      <path d={line} fill="none" stroke="#3b6ef5" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
    <div className="app-chart-axis"><span>{label(series[0].day)}</span><span>最高 {formatCount(max)}</span><span>{label(series.at(-1).day)}</span></div>
  </figure>;
}

function HomePage({ onOpen }) {
  const [data, setData] = useState(null);
  const [trend, setTrend] = useState([]);
  const [pending, setPending] = useState(0);
  const [recent, setRecent] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/overview?days=30').then(setData).catch(err => setError(err.message));
    api('/wechat/trend?days=30').then(next => setTrend(next.points || [])).catch(() => {});
    api('/wechat/submissions?status=pending&limit=1').then(next => setPending(next.counts?.pending || 0)).catch(() => {});
    api('/wechat/articles?limit=3&sort=published').then(next => setRecent(next.items || [])).catch(() => {});
  }, []);
  if (error) return <Screen><p className="app-error">{error}</p></Screen>;
  if (!data) return <Screen><p className="app-empty">正在读取概览…</p></Screen>;
  const reads = data.metrics?.reads?.value;
  const empty = !(data.publishedArticles || data.totalArticles);
  return <Screen dock={<div className="app-dock">
    <button className="app-btn primary" type="button" onClick={() => onOpen(empty ? 'collect' : 'articles')}>{empty ? '去采集' : '看文章'}</button>
  </div>}>
    <p className="app-kicker">累计阅读</p>
    <p className="app-hero-value">{formatCount(reads)}</p>
    <div className="app-metrics two">
      <div className="app-metric"><strong>{formatCount(data.publishedArticles ?? 0)}</strong><span>文章</span></div>
      <div className="app-metric"><strong>{formatCount(data.recent?.articles ?? 0)}</strong><span>近 30 天</span></div>
    </div>
    <ReadTrend points={trend} />
    <p className="app-note">最近采集 {formatWhen(data.latestCapturedAt)}。折线是每天新增的阅读，微信后台的统计会有延迟。</p>
    {pending ? <button className="app-banner" type="button" onClick={() => onOpen('review')}>
      <strong>{pending} 篇待审核</strong>
      <span>去处理</span>
    </button> : null}
    {empty ? <div className="app-empty-card">
      <strong>还没有文章</strong>
      <p>先在网页完成公众号扫码，再回到这里开始采集。文章和阅读数会出现在概览里。</p>
    </div> : recent.length ? <>
      <p className="app-kicker app-section">最近文章</p>
      <div className="app-list">
        {recent.map(item => <ArticleRow key={item.id} item={item} onClick={() => onOpen('articles')} />)}
      </div>
    </> : null}
  </Screen>;
}

function ArticlesPage() {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [picked, setPicked] = useState(null);
  const [error, setError] = useState('');
  useLayer(Boolean(picked), () => setPicked(null));
  const [ready, setReady] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);
  useEffect(() => {
    let stopped = false;
    const handle = setTimeout(() => {
      setReady(false);
      api(`/wechat/articles?limit=20&offset=0&sort=published&q=${encodeURIComponent(query)}`)
        .then(data => {
          if (stopped) return;
          setItems(data.items || []);
          setTotal(data.total || 0);
        })
        .catch(err => { if (!stopped) setError(err.message); })
        .finally(() => { if (!stopped) setReady(true); });
    }, 200);
    return () => { stopped = true; clearTimeout(handle); };
  }, [query]);
  const more = async () => {
    setMoreBusy(true);
    setError('');
    try {
      const data = await api(`/wechat/articles?limit=20&offset=${items.length}&sort=published&q=${encodeURIComponent(query)}`);
      setItems(current => [...current, ...(data.items || [])]);
      setTotal(data.total || 0);
    } catch (err) {
      setError(err.message);
    } finally {
      setMoreBusy(false);
    }
  };
  return <div className="app-screen">
    <div className="app-screen-scroll" hidden={Boolean(picked)}>
    <label className="app-search">
      <Search size={16} />
      <input aria-label="搜索文章" placeholder="搜索标题" value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    {error ? <p className="app-error">{error}</p> : null}
    {!query && items.length ? <p className="app-kicker">最近文章</p> : null}
    <div className="app-list">
      {items.length ? items.map(item => <ArticleRow key={item.id} item={item} onClick={() => setPicked(item)} />) : <div className="app-empty-card">
        <strong>{query ? '没有匹配的标题' : '还没有文章'}</strong>
        <p>{ready ? (query ? '换一个词，或清空搜索看最近文章。' : '采集完成后，最近的文章会列在这里。') : '正在读取文章…'}</p>
      </div>}
    </div>
    {items.length && items.length < total ? <button className="app-btn app-more" type="button" disabled={moreBusy} onClick={more}>{moreBusy ? '正在读取…' : `再看 20 篇 · 共 ${total}`}</button> : null}
    </div>
    {picked ? <div className="app-screen-scroll">
      <button className="app-back" type="button" onClick={() => closeLayer(() => setPicked(null))}><ChevronLeft size={18} />返回</button>
      <h2>{picked.title || '无标题'}</h2>
      <p className="app-note">{picked.author || '未署名'} · {formatWhen(picked.publishedAt)}</p>
      <div className="app-metrics">
        <div className="app-metric"><strong>{formatCount(picked.reads)}</strong><span>阅读</span></div>
        <div className="app-metric"><strong>{formatCount(picked.likes)}</strong><span>点赞</span></div>
        <div className="app-metric"><strong>{formatCount(picked.favorites)}</strong><span>收藏</span></div>
      </div>
      <Markdown text={picked.summary} empty="这篇没有摘要。采集到的是阅读数据，正文在公众号原文里。" />
      {picked.url ? <a className="app-btn app-link" href={picked.url} target="_blank" rel="noreferrer">打开原文</a> : null}
    </div> : null}
  </div>;
}

function ReviewPage() {
  const [status, setStatus] = useState('pending');
  const [data, setData] = useState({ items: [], counts: {} });
  const [openedId, setOpenedId] = useState('');
  useLayer(Boolean(openedId), () => setOpenedId(''));
  const [covers, setCovers] = useState([]);
  const [cover, setCover] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api(`/wechat/submissions?status=${status}`)
    .then(next => {
      setData(next);
      setOpenedId(current => (next.items || []).some(item => item.id === current) ? current : '');
    })
    .catch(err => setError(err.message));
  useEffect(() => { setOpenedId(''); load(); }, [status]);
  useEffect(() => {
    api('/wechat/covers').then(next => setCovers(next.items || [])).catch(() => {});
  }, []);
  const selected = (data.items || []).find(item => item.id === openedId) || null;
  useEffect(() => { setCover(selected?.article?.cover || ''); setNote(''); }, [openedId]);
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
      if (selected && cover && cover !== selected.article?.cover) {
        await api(`/wechat/submissions/${selected.id}`, { method: 'PATCH', body: { cover } });
      }
      await api(`/wechat/submissions/${selected.id}/approve`, { method: 'POST', body: {} });
      setMessage('已通过，写进草稿箱');
      closeLayer(() => setOpenedId(''));
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const dock = !selected ? null : selected.status === 'pending' ? <div className="app-dock">
    <button className="app-btn quiet" type="button" disabled={busy} onClick={() => run(`/wechat/submissions/${selected.id}/reject`, { note }, '已拒绝')}>拒绝</button>
    <button className="app-btn primary" type="button" disabled={busy || !cover} onClick={approve}>通过</button>
  </div> : <div className="app-dock">
    <button className="app-btn" type="button" disabled={busy} onClick={() => run(`/wechat/submissions/${selected.id}/reopen`, {}, '已退回待审核')}>退回待审核</button>
  </div>;
  return <div className="app-screen">
    <div className="app-screen-scroll" hidden={Boolean(selected)}>
    <div className="app-segment" role="tablist" aria-label="审核状态">
      {[['pending', '待审核'], ['uploaded', '已入库'], ['rejected', '已拒绝']].map(([id, label]) => (
        <button key={id} className={status === id ? 'is-on' : ''} type="button" onClick={() => setStatus(id)}>
          <span>{label}</span>
          <small>{data.counts?.[id] ?? 0}</small>
        </button>
      ))}
    </div>
    {message ? <p className="app-success">{message}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    <div className="app-list">
      {(data.items || []).length ? data.items.map(item => (
        <button className="app-row" type="button" key={item.id} onClick={() => setOpenedId(item.id)}>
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
      <button className="app-back" type="button" onClick={() => closeLayer(() => setOpenedId(''))}><ChevronLeft size={18} />返回</button>
      <h2>{selected.article?.title || '无标题'}</h2>
      <p className="app-note">{selected.article?.author || '未署名'} · {formatWhen(selected.createdAt)}</p>
      {message ? <p className="app-success">{message}</p> : null}
      {error ? <p className="app-error">{error}</p> : null}
      {selected.rationale ? <details className="app-fold">
        <summary>写稿理由</summary>
        <Markdown text={selected.rationale} />
      </details> : null}
      <Markdown text={selected.article?.content} empty="没有正文" />
      {selected.status === 'pending' ? <>
        <p className="app-kicker app-section">封面</p>
        <div className="app-covers">
          {covers.map(item => {
            const id = item.mediaId || item.localId;
            const image = mediaUrl(item);
            return <button key={item.id || id} type="button" className={cover === id ? 'app-cover is-on' : 'app-cover'} onClick={() => setCover(id)}>
              {image ? <img src={image} alt="" /> : <span className="app-cover-fallback">无预览</span>}
              <span>{item.name || '封面'}</span>
            </button>;
          })}
        </div>
        {!covers.length ? <p className="app-note">还没有封面。先在网页的图片素材里上传，再回到这里选用。</p> : null}
        {!cover ? <p className="app-note">选好封面后才能通过。</p> : null}
        <label className="app-field">拒绝时的说明
          <input value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="可选，会写进拒稿记录" />
        </label>
      </> : selected.reviewNote ? <p className="app-note">拒绝说明：{selected.reviewNote}</p> : null}
    </div> : null}
    {dock}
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

function CollectPage() {
  const [state, setState] = useState(null);
  const [runs, setRuns] = useState([]);
  const [days, setDays] = useState(3);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const load = () => Promise.all([
    api('/wechat/browser/status').then(setState).catch(err => setError(err.message)),
    api('/wechat/sync-runs?limit=4').then(data => setRuns(Array.isArray(data) ? data : (data.items || []))).catch(() => {}),
  ]);
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (state?.collection?.status !== 'running') return undefined;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [state?.collection?.status]);
  const start = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await api('/wechat/collect', { method: 'POST', body: { pageType: 'published', days } });
      setMessage(`已开始采集最近 ${result.days || days} 天`);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const collection = state?.collection;
  const running = collection?.status === 'running';
  const statusLabel = { idle: '空闲', running: '正在采集', succeeded: '已完成', failed: '失败' }[collection?.status] || '空闲';
  const phase = COLLECT_PHASE[collection?.phase] || (running ? '进行中' : '等待');
  return <Screen dock={<div className="app-dock">
    <button className="app-btn primary" type="button" disabled={busy || running || !state?.loggedIn} onClick={start}>{running ? '采集中…' : '开始采集'}</button>
  </div>}>
    <p className="app-kicker">数据采集</p>
    <h2>{statusLabel}</h2>
    <p className="app-note">{state?.loggedIn ? '公众号后台已登录。选最近几天，再开始采集。' : '公众号后台未登录。扫码仍在网页端完成，完成后再回到这里。'}</p>
    <div className="app-segment" role="group" aria-label="采集天数">
      {[3, 7, 30].map(value => (
        <button key={value} className={days === value ? 'is-on' : ''} type="button" disabled={running} onClick={() => setDays(value)}>
          <span>最近 {value} 天</span>
        </button>
      ))}
    </div>
    <div className="app-metrics two">
      <div className="app-metric"><strong>{formatCount(collection?.saved ?? collection?.items ?? 0)}</strong><span>已保存</span></div>
      <div className="app-metric"><strong>{phase}</strong><span>阶段</span></div>
    </div>
    {collection?.error ? <p className="app-error">{collection.error}</p> : null}
    {message ? <p className="app-success">{message}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    <p className="app-kicker app-section">最近记录</p>
    <div className="app-list">
      {runs.length ? runs.map(run => (
        <div className="app-run" key={run.id}>
          <strong>{run.status === 'succeeded' ? '采集完成' : run.status === 'partial' ? '部分完成' : run.status === 'failed' ? '采集失败' : '采集'}</strong>
          <small>{formatWhen(run.capturedAt || run.createdAt)} · 新增 {formatCount(run.insertedCount ?? 0)} · 更新 {formatCount(run.updatedCount ?? 0)}</small>
        </div>
      )) : <div className="app-empty-card"><strong>还没有采集记录</strong><p>完成后，新增和更新的篇数会列在这里。</p></div>}
    </div>
  </Screen>;
}

function UpdatePage({ onLogout, onAuthError }) {
  const [release, setRelease] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api('/app-release').then(setRelease).catch(err => {
    if (err.authRequired) onAuthError();
    else setError(err.message);
  });
  useEffect(() => { load(); }, []);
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
  return <Screen dock={<div className="app-dock">
    <button className="app-btn" type="button" disabled={busy} onClick={check}>{busy && !progress ? '检查中…' : '检查更新'}</button>
    {newer && release?.hasApk ? <button className="app-btn primary" type="button" disabled={busy} onClick={update}>{progress || (busy ? '正在更新…' : '更新')}</button> : null}
  </div>}>
    <p className="app-kicker">GitHub Release</p>
    <h2>{release?.tag ? `最新 ${release.tag}` : '界面在这个 App 里'}</h2>
    <p className="app-note">有新版本时点更新。系统弹出确认后覆盖安装，登录和数据都还在。</p>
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

function AppShell({ onLogout, onAuthError }) {
  const initial = TABS.some(([id]) => id === window.location.hash.slice(1)) ? window.location.hash.slice(1) : 'home';
  const [tab, setTab] = useState(initial);
  const [seen, setSeen] = useState(() => new Set([initial]));
  const choose = id => {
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
      setTab(TABS.some(([tabId]) => tabId === id) ? id : 'home');
    };
    window.addEventListener('hashchange', syncHash);
    let removed = false;
    let listener;
    CapApp.addListener('backButton', () => {
      if (window.history.state?.appLayer) {
        window.history.back();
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
      {seen.has('home') ? <div className={tab === 'home' ? 'app-page' : 'app-page is-off'}><HomePage onOpen={choose} /></div> : null}
      {seen.has('articles') ? <div className={tab === 'articles' ? 'app-page' : 'app-page is-off'}><ArticlesPage /></div> : null}
      {seen.has('review') ? <div className={tab === 'review' ? 'app-page' : 'app-page is-off'}><ReviewPage /></div> : null}
      {seen.has('collect') ? <div className={tab === 'collect' ? 'app-page' : 'app-page is-off'}><CollectPage /></div> : null}
      {seen.has('update') ? <div className={tab === 'update' ? 'app-page' : 'app-page is-off'}><UpdatePage onLogout={onLogout} onAuthError={onAuthError} /></div> : null}
    </main>
    <nav className="app-tabs" aria-label="App 导航">
      {TABS.map(([id, label, Icon]) => <button key={id} type="button" className={tab === id ? 'is-on' : ''} onClick={() => choose(id)}><Icon size={20} strokeWidth={1.8} />{label}</button>)}
    </nav>
  </div>;
}

function App() {
  const [ready, setReady] = useState(false);
  const [authed, setAuthed] = useState(false);
  useEffect(() => {
    api('/auth/session')
      .then(data => setAuthed(!data.authRequired || data.authenticated))
      .catch(() => setAuthed(false))
      .finally(() => setReady(true));
  }, []);
  const logout = async () => {
    try { await api('/auth/logout', { method: 'POST', body: {} }); } catch { /* 仍清除本地令牌 */ }
    clearSessionToken();
    setAuthed(false);
  };
  if (!ready) return <p className="app-empty app-boot">正在打开…</p>;
  if (!authed) return <LoginScreen onSuccess={() => setAuthed(true)} />;
  return <AppShell onLogout={logout} onAuthError={() => { clearSessionToken(); setAuthed(false); }} />;
}

createRoot(document.getElementById('root')).render(<App />);
