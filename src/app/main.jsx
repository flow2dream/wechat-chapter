import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Check, ChevronLeft, Download, FileText, LayoutDashboard, RefreshCw, Search } from 'lucide-react';
import './app.css';
import frontendMeta from './version.json';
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

function plainText(value) {
  return String(value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#>*_`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

function HomePage({ onOpen }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/overview?days=30').then(setData).catch(err => setError(err.message));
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
    <div className="app-metrics">
      <div className="app-metric"><strong>{formatCount(data.publishedArticles ?? 0)}</strong><span>文章</span></div>
      <div className="app-metric"><strong>{formatCount(data.recent?.articles ?? 0)}</strong><span>近 30 天</span></div>
      <div className="app-metric"><strong>{formatWhen(data.latestCapturedAt)}</strong><span>最近采集</span></div>
    </div>
    {empty ? <div className="app-empty-card">
      <strong>还没有文章</strong>
      <p>先在网页完成公众号扫码，再回到这里开始采集。文章和阅读数会出现在概览里。</p>
    </div> : <p className="app-note">数字来自最近一次采集。微信后台的统计会有延迟。</p>}
  </Screen>;
}

function ArticlesPage() {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState([]);
  const [picked, setPicked] = useState(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const handle = setTimeout(() => {
      api(`/wechat/articles?limit=50&sort=published&q=${encodeURIComponent(query)}`)
        .then(data => setItems(data.items || []))
        .catch(err => setError(err.message))
        .finally(() => setReady(true));
    }, 200);
    return () => clearTimeout(handle);
  }, [query]);
  if (picked) {
    return <Screen>
      <button className="app-back" type="button" onClick={() => setPicked(null)}><ChevronLeft size={18} />返回</button>
      <h2>{picked.title || '无标题'}</h2>
      <p className="app-note">{picked.author || '未署名'} · {formatWhen(picked.publishedAt)}</p>
      <div className="app-metrics">
        <div className="app-metric"><strong>{formatCount(picked.reads)}</strong><span>阅读</span></div>
        <div className="app-metric"><strong>{formatCount(picked.likes)}</strong><span>点赞</span></div>
        <div className="app-metric"><strong>{formatCount(picked.shares)}</strong><span>分享</span></div>
      </div>
      <p className="app-preview">{picked.summary || '这篇没有摘要。'}</p>
    </Screen>;
  }
  return <Screen>
    <label className="app-search">
      <Search size={16} />
      <input aria-label="搜索文章" placeholder="搜索标题" value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    {error ? <p className="app-error">{error}</p> : null}
    {!query && items.length ? <p className="app-kicker">最近文章</p> : null}
    <div className="app-list">
      {items.length ? items.map(item => <button className="app-row" type="button" key={item.id} onClick={() => setPicked(item)}>
        <strong>{item.title || '无标题'}</strong>
        <small>{item.author || '未署名'} · {formatWhen(item.publishedAt)}</small>
        <em>{formatCount(item.reads)}</em>
      </button>) : <div className="app-empty-card">
        <strong>{query ? '没有匹配的标题' : '还没有文章'}</strong>
        <p>{ready ? (query ? '换一个词，或清空搜索看最近文章。' : '采集完成后，最近的文章会列在这里。') : '正在读取文章…'}</p>
      </div>}
    </div>
  </Screen>;
}

function ReviewPage() {
  const [status, setStatus] = useState('pending');
  const [data, setData] = useState({ items: [], counts: {} });
  const [selectedId, setSelectedId] = useState('');
  const [covers, setCovers] = useState([]);
  const [cover, setCover] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api(`/wechat/submissions?status=${status}`)
    .then(next => {
      setData(next);
      setSelectedId(current => (next.items || []).some(item => item.id === current) ? current : (next.items?.[0]?.id || ''));
    })
    .catch(err => setError(err.message));
  useEffect(() => { load(); }, [status]);
  useEffect(() => {
    api('/wechat/covers').then(next => setCovers(next.items || [])).catch(() => {});
  }, []);
  const selected = (data.items || []).find(item => item.id === selectedId) || null;
  useEffect(() => { setCover(selected?.article?.cover || ''); setNote(''); }, [selectedId]);
  const run = async (path, body, success) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api(path, { method: 'POST', body });
      if (success) setMessage(success);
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
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const dock = selected?.status === 'pending' ? <div className="app-dock">
    <button className="app-btn primary" type="button" disabled={busy || !cover} onClick={approve}>通过</button>
    <button className="app-btn quiet" type="button" disabled={busy} onClick={() => run(`/wechat/submissions/${selected.id}/reject`, { note }, '已拒绝')}>拒绝</button>
  </div> : selected ? <div className="app-dock">
    <button className="app-btn" type="button" disabled={busy} onClick={() => run(`/wechat/submissions/${selected.id}/reopen`, {}, '已退回待审核')}>退回待审核</button>
  </div> : null;
  return <Screen dock={dock}>
    <div className="app-segment" role="tablist" aria-label="审核状态">
      {[['pending', '待审核'], ['uploaded', '已入库'], ['rejected', '已拒绝']].map(([id, label]) => (
        <button key={id} className={status === id ? 'is-on' : ''} type="button" onClick={() => setStatus(id)}>{label} {data.counts?.[id] ?? 0}</button>
      ))}
    </div>
    {message ? <p className="app-success">{message}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    {(data.items || []).length ? <label className="app-field">文章
      <select aria-label="选择文章" value={selectedId} onChange={event => setSelectedId(event.target.value)}>
        {data.items.map((item, index) => <option key={item.id} value={item.id}>{`${index + 1}. ${item.article?.title || '无标题'}`}</option>)}
      </select>
    </label> : <div className="app-empty-card">
      <strong>这里是空的</strong>
      <p>换一个状态，或等新的投稿进来。</p>
    </div>}
    {selected ? <article className="app-card">
      <h2>{selected.article?.title || '无标题'}</h2>
      <p className="app-note">{selected.article?.author || '未署名'} · {formatWhen(selected.createdAt)}</p>
      {selected.rationale ? <p className="app-note">选题：{plainText(selected.rationale)}</p> : null}
      <p className="app-preview">{plainText(selected.article?.content).slice(0, 700) || '没有正文'}</p>
      {selected.status === 'pending' ? <>
        <label className="app-field">封面
          <select value={cover} onChange={event => setCover(event.target.value)}>
            <option value="">选择已有封面</option>
            {covers.map(item => {
              const id = item.mediaId || item.localId;
              return <option key={item.id || id} value={id}>{item.name || id}</option>;
            })}
          </select>
        </label>
        <label className="app-field">退回原因
          <input value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="可选，拒绝时会带上" />
        </label>
        {!cover ? <p className="app-note">选好封面后才能通过。</p> : null}
      </> : null}
    </article> : null}
  </Screen>;
}

function CollectPage() {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const load = () => api('/wechat/browser/status').then(setState).catch(err => setError(err.message));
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
      await api('/wechat/collect', { method: 'POST', body: { pageType: 'published' } });
      setMessage('采集已开始');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const collection = state?.collection;
  const running = collection?.status === 'running';
  const statusLabel = { idle: '空闲', running: '正在采集', succeeded: '已完成', failed: '失败' }[collection?.status] || (collection?.status || '空闲');
  return <Screen dock={<div className="app-dock">
    <button className="app-btn primary" type="button" disabled={busy || running || !state?.loggedIn} onClick={start}>{running ? '采集中…' : '开始采集'}</button>
  </div>}>
    <p className="app-kicker">数据采集</p>
    <h2>{statusLabel}</h2>
    <p className="app-note">{state?.loggedIn ? '公众号后台已登录，可以开始采集。' : '公众号后台未登录。扫码仍在网页端完成。'}</p>
    <div className="app-metrics two">
      <div className="app-metric"><strong>{formatCount(collection?.items ?? 0)}</strong><span>已发现</span></div>
      <div className="app-metric"><strong>{collection?.phase || '等待'}</strong><span>阶段</span></div>
    </div>
    {message ? <p className="app-success">{message}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
  </Screen>;
}

function UpdatePage({ onLogout, onAuthError }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = () => api('/app-frontend').then(setStatus).catch(err => {
    if (err.authRequired) onAuthError();
    else setError(err.message);
  });
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!['checking', 'applying'].includes(status?.job?.status)) return undefined;
    const timer = setInterval(load, 1200);
    return () => clearInterval(timer);
  }, [status?.job?.status]);
  const servedIsNewer = status ? compareVersion(FRONTEND_VERSION, status.version) < 0 : false;
  const remote = status?.remote;
  const reloadFrontend = () => {
    const version = status?.version || FRONTEND_VERSION;
    window.location.replace(`/app/?v=${encodeURIComponent(version)}`);
  };
  const check = async () => {
    setBusy('check');
    setError('');
    try { setStatus(await api('/app-frontend/check', { method: 'POST', body: {} })); }
    catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };
  const apply = async () => {
    setBusy('apply');
    setError('');
    try {
      const next = await api('/app-frontend/apply', { method: 'POST', body: {} });
      setStatus(next);
      window.setTimeout(() => window.location.replace(`/app/?v=${encodeURIComponent(next.version)}`), 400);
    } catch (err) {
      setError(err.message);
      load();
    } finally {
      setBusy('');
    }
  };
  const applying = busy === 'apply' || status?.job?.status === 'applying';
  return <Screen dock={<div className="app-dock">
    <button className="app-btn" type="button" disabled={Boolean(busy) || applying} onClick={check}>{busy === 'check' ? '检查中…' : '检查 Release'}</button>
    {servedIsNewer ? <button className="app-btn primary" type="button" onClick={reloadFrontend}>加载新前端</button> : null}
    <button className="app-btn primary" type="button" disabled={!status?.canApply || Boolean(busy) || applying} onClick={apply}>{applying ? '更新中…' : '安装前端包'}</button>
  </div>}>
    <p className="app-kicker">GitHub Release</p>
    <h2>{remote?.tag ? `最新 ${remote.tag}` : '还没检查更新'}</h2>
    <p className="app-note">有 app-frontend.zip 时只替换这个 App 的页面，不重启服务。</p>
    <div className="app-metrics">
      <div className="app-metric"><strong>v{FRONTEND_VERSION}</strong><span>正在使用</span></div>
      <div className="app-metric"><strong>{status?.version ? `v${status.version}` : '—'}</strong><span>服务器</span></div>
      <div className="app-metric"><strong>{remote?.tag || '未检查'}</strong><span>Release</span></div>
    </div>
    {status?.job?.phase ? <p className="app-note">{status.job.phase}</p> : null}
    {remote?.notes ? <p className="app-release">{remote.notes}</p> : null}
    {remote?.htmlUrl ? <p className="app-release"><a href={remote.htmlUrl} target="_blank" rel="noreferrer">查看这个 Release</a></p> : null}
    {remote?.apkUrl && !remote.frontendZipUrl ? <p className="app-release"><a href={remote.apkUrl}>下载安装包</a></p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    {status?.reason ? <p className="app-note">{status.reason}</p> : null}
    <button className="app-text" type="button" onClick={onLogout}>退出登录</button>
  </Screen>;
}

function AppShell({ onLogout, onAuthError }) {
  const initial = TABS.some(([id]) => id === window.location.hash.slice(1)) ? window.location.hash.slice(1) : 'home';
  const [tab, setTab] = useState(initial);
  const choose = id => {
    setTab(id);
    window.location.hash = id;
    const scroller = document.querySelector('.app-screen-scroll');
    if (scroller) scroller.scrollTop = 0;
  };
  const title = TABS.find(([id]) => id === tab)?.[1] || '稿序';
  const page = useMemo(() => {
    if (tab === 'articles') return <ArticlesPage />;
    if (tab === 'review') return <ReviewPage />;
    if (tab === 'collect') return <CollectPage />;
    if (tab === 'update') return <UpdatePage onLogout={onLogout} onAuthError={onAuthError} />;
    return <HomePage onOpen={choose} />;
  }, [tab, onLogout, onAuthError]);
  return <div className="app-root">
    <header className="app-top">
      <strong>稿序</strong>
      <span>{title}</span>
    </header>
    <main className="app-body">{page}</main>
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
