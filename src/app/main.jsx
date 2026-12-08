import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';
import frontendMeta from './version.json';
import { authHeaders, clearSessionToken, resolveApiUrl, setSessionToken } from '../lib/api-base.js';

const FRONTEND_VERSION = String(frontendMeta.version || '0.0.0');
const TABS = [
  ['home', '概览'],
  ['articles', '文章'],
  ['review', '审核'],
  ['collect', '采集'],
  ['update', '更新'],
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
  return <div className="app-gate"><form className="app-login" onSubmit={submit}>
    <h1>稿序</h1>
    <p>这是 App 自己的页面。输入访问密码后查看数据，并只更新 App 前端。</p>
    <label className="app-field">访问密码
      <input type="password" value={password} autoFocus onChange={event => setPassword(event.target.value)} />
    </label>
    {error ? <p className="app-error">{error}</p> : null}
    <button className="app-btn primary" type="submit" disabled={busy || !password}>{busy ? '正在进入…' : '进入'}</button>
  </form></div>;
}

function HomePage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/overview?days=30').then(setData).catch(err => setError(err.message));
  }, []);
  if (error) return <p className="app-error">{error}</p>;
  if (!data) return <p className="app-empty">正在读取概览…</p>;
  const reads = data.metrics?.reads?.value;
  return <div className="app-stats">
    <div className="app-stat"><span>文章</span><strong>{data.publishedArticles ?? 0}</strong></div>
    <div className="app-stat"><span>阅读量</span><strong>{reads ?? '—'}</strong></div>
    <div className="app-stat"><span>近 30 天</span><strong>{data.recent?.articles ?? 0}</strong></div>
    <div className="app-stat"><span>最近采集</span><strong style={{ fontSize: 16 }}>{formatWhen(data.latestCapturedAt)}</strong></div>
  </div>;
}

function ArticlesPage() {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState([]);
  const [picked, setPicked] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const handle = setTimeout(() => {
      api(`/wechat/articles?limit=30&sort=published&q=${encodeURIComponent(query)}`)
        .then(data => setItems(data.items || []))
        .catch(err => setError(err.message));
    }, 200);
    return () => clearTimeout(handle);
  }, [query]);
  return <>
    <input className="app-search" placeholder="搜索标题" value={query} onChange={event => setQuery(event.target.value)} />
    {error ? <p className="app-error">{error}</p> : null}
    {picked ? <article className="app-card" style={{ marginTop: 12 }}>
      <h2>{picked.title || '无标题'}</h2>
      <p>{picked.author || '未署名'} · 阅读 {picked.reads ?? '—'} · 点赞 {picked.likes ?? '—'}</p>
      <p className="app-preview">{picked.summary || '这篇没有摘要。'}</p>
      <button className="app-btn" type="button" onClick={() => setPicked(null)}>返回列表</button>
    </article> : <div className="app-list">
      {items.length ? items.map(item => <button className="app-row" type="button" key={item.id} onClick={() => setPicked(item)}>
        <strong>{item.title || '无标题'}</strong>
        <small>{formatWhen(item.publishedAt)} · 阅读 {item.reads ?? '—'}</small>
      </button>) : <p className="app-empty">没有文章</p>}
    </div>}
  </>;
}

function ReviewPage() {
  const [status, setStatus] = useState('pending');
  const [data, setData] = useState({ items: [], counts: {} });
  const [selectedId, setSelectedId] = useState('');
  const [covers, setCovers] = useState([]);
  const [cover, setCover] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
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
  const run = async (path, body) => {
    setBusy(true);
    setError('');
    try {
      await api(path, { method: 'POST', body });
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
    try {
      if (selected && cover && cover !== selected.article?.cover) {
        await api(`/wechat/submissions/${selected.id}`, { method: 'PATCH', body: { cover } });
      }
      await api(`/wechat/submissions/${selected.id}/approve`, { method: 'POST', body: {} });
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return <>
    <div className="app-segment">
      {[['pending', '待审核'], ['uploaded', '已入库'], ['rejected', '已拒绝']].map(([id, label]) => (
        <button key={id} className={`app-btn ${status === id ? 'primary' : ''}`} type="button" onClick={() => setStatus(id)}>{label} {data.counts?.[id] ?? ''}</button>
      ))}
    </div>
    {error ? <p className="app-error">{error}</p> : null}
    {(data.items || []).length ? <label className="app-field">文章
      <select value={selectedId} onChange={event => setSelectedId(event.target.value)}>
        {data.items.map((item, index) => <option key={item.id} value={item.id}>{`${index + 1}. ${item.article?.title || '无标题'}`}</option>)}
      </select>
    </label> : <p className="app-empty">这个状态下没有投稿</p>}
    {selected ? <article className="app-card">
      <h2>{selected.article?.title || '无标题'}</h2>
      <p>{selected.article?.author || '未署名'} · {formatWhen(selected.createdAt)}</p>
      {selected.rationale ? <p className="app-note">选题：{plainText(selected.rationale)}</p> : null}
      <p className="app-preview">{plainText(selected.article?.content).slice(0, 900) || '没有正文'}</p>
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
          <input value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="可选" />
        </label>
        <div className="app-actions">
          <button className="app-btn primary" type="button" disabled={busy || !cover} onClick={approve}>通过</button>
          <button className="app-btn quiet" type="button" disabled={busy} onClick={() => run(`/wechat/submissions/${selected.id}/reject`, { note })}>拒绝</button>
        </div>
      </> : <div className="app-actions">
        <button className="app-btn" type="button" disabled={busy} onClick={() => run(`/wechat/submissions/${selected.id}/reopen`, {})}>退回待审核</button>
      </div>}
    </article> : null}
  </>;
}

function CollectPage() {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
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
    try {
      await api('/wechat/collect', { method: 'POST', body: { pageType: 'published' } });
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const collection = state?.collection;
  return <section className="app-card">
    <h2>数据采集</h2>
    <p>{state?.loggedIn ? '公众号后台已登录' : '公众号后台未登录。扫码仍在网页端完成。'}</p>
    <p className="app-note">状态：{collection?.status || 'idle'} {collection?.phase ? `· ${collection.phase}` : ''} · 已发现 {collection?.items ?? 0}</p>
    {error ? <p className="app-error">{error}</p> : null}
    <button className="app-btn primary" type="button" disabled={busy || collection?.status === 'running'} onClick={start}>{collection?.status === 'running' ? '采集中…' : '开始采集'}</button>
  </section>;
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
  const remoteIsNewer = Boolean(status?.updateAvailable);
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
  return <section className="app-card">
    <h2>更新前端</h2>
    <p>只替换 App 这一套页面。网页控制台和服务进程保持不动，数据目录也不会被覆盖。</p>
    <div className="app-stats" style={{ margin: '12px 0' }}>
      <div className="app-stat"><span>正在使用</span><strong style={{ fontSize: 18 }}>v{FRONTEND_VERSION}</strong></div>
      <div className="app-stat"><span>服务器上的前端</span><strong style={{ fontSize: 18 }}>{status?.version ? `v${status.version}` : '—'}</strong></div>
      <div className="app-stat"><span>仓库里的前端</span><strong style={{ fontSize: 18 }}>{status?.remote?.version ? `v${status.remote.version}` : '未检查'}</strong></div>
      <div className="app-stat"><span>来源</span><strong style={{ fontSize: 16 }}>{status?.source === 'data' ? '已热更新' : status?.source === 'image' ? '镜像自带' : '尚未构建'}</strong></div>
    </div>
    {status?.job?.phase ? <p className="app-note">{status.job.phase}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    {!status?.canApply ? <p className="app-note">{status?.reason}</p> : null}
    <div className="app-actions">
      <button className="app-btn" type="button" disabled={Boolean(busy) || applying} onClick={check}>{busy === 'check' ? '检查中…' : '检查更新'}</button>
      {servedIsNewer ? <button className="app-btn primary" type="button" onClick={reloadFrontend}>加载新前端</button> : null}
      <button className="app-btn primary" type="button" disabled={!remoteIsNewer || !status?.canApply || Boolean(busy) || applying} onClick={apply}>{applying ? '更新中…' : '更新前端'}</button>
      <button className="app-btn quiet" type="button" onClick={onLogout}>退出</button>
    </div>
  </section>;
}

function AppShell({ onLogout, onAuthError }) {
  const initial = TABS.some(([id]) => id === window.location.hash.slice(1)) ? window.location.hash.slice(1) : 'home';
  const [tab, setTab] = useState(initial);
  const choose = id => {
    setTab(id);
    window.location.hash = id;
  };
  const page = useMemo(() => {
    if (tab === 'articles') return <ArticlesPage />;
    if (tab === 'review') return <ReviewPage />;
    if (tab === 'collect') return <CollectPage />;
    if (tab === 'update') return <UpdatePage onLogout={onLogout} onAuthError={onAuthError} />;
    return <HomePage />;
  }, [tab, onLogout, onAuthError]);
  return <div className="app-root">
    <header className="app-top"><strong>稿序</strong><span>App 前端 v{FRONTEND_VERSION}</span></header>
    <main className="app-body">{page}</main>
    <nav className="app-tabs">
      {TABS.map(([id, label]) => <button key={id} type="button" className={tab === id ? 'is-on' : ''} onClick={() => choose(id)}>{label}</button>)}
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
  if (!ready) return <p className="app-empty">正在打开 App…</p>;
  if (!authed) return <LoginScreen onSuccess={() => setAuthed(true)} />;
  return <AppShell onLogout={logout} onAuthError={() => { clearSessionToken(); setAuthed(false); }} />;
}

createRoot(document.getElementById('root')).render(<App />);
