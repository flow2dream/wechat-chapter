import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, ArrowUpRightFromSquare, BookOpenText, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp,
  Copy, DatabaseBackup, Download, Eye, Gauge, Globe2, Heart, Image as ImageIcon, Inbox, Layers3, LoaderCircle, LogOut, Menu,
  PanelLeftClose, Pencil, Plug, RefreshCw, RotateCcw, Save, ScrollText, Search, ShieldCheck, Terminal, Trash2, TrendingUp, Upload, X,
} from 'lucide-react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import './styles.css';
import WechatAnalytics from './WechatAnalytics.jsx';
import { resolveApiUrl, authHeaders, setSessionToken, clearSessionToken } from './lib/api-base.js';

const sanitizeHtml = html => DOMPurify.sanitize(html, { ADD_ATTR: ['target'], ADD_TAGS: ['img'], ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|\/api\/media\/|data:image\/)/i });

/** GFM `- [ ]` 会生成 checkbox；全局 input 样式会把它撑成大白框，改为只读勾选标记。 */
function renderMarkdownHtml(markdown, { gfm = true, breaks = true } = {}) {
  let html = '';
  try { html = marked.parse(String(markdown || ''), { gfm, breaks }); }
  catch { return ''; }
  // marked + breaks 时常输出 <li><p><input type="checkbox">…</p></li>
  html = String(html).replace(/<input\b([^>]*)>/gi, (match, attrs) => {
    if (!/\btype\s*=\s*["']?checkbox["']?/i.test(attrs)) return match;
    const checked = /\bchecked\b/i.test(attrs);
    return `<span class="md-task-box${checked ? ' is-checked' : ''}" aria-hidden="true"></span>`;
  });
  return sanitizeHtml(html);
}

const MASKED_BASIC_AUTH = 'Basic ********';

function basicAuthorization(password, username = 'admin') {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return `Basic ${btoa(binary)}`;
}

function buildHttpMcpConfig(url, authorization) {
  const server = { type: 'http', url };
  if (authorization) server.headers = { Authorization: authorization };
  return JSON.stringify({ mcpServers: { 'wechat-data': server } }, null, 2);
}

const pageIds = ['overview', 'articles', 'review', 'sync', 'media', 'skills', 'evolution', 'settings', 'logs', 'admin'];
const initialPage = () => {
  const id = window.location.hash.slice(1);
  if (id === 'draft') return 'review'; // 旧链接兼容：写作时代 #draft → 待审核
  return pageIds.includes(id) ? id : 'overview';
};
const pageTitles = { overview: '数据概览', articles: '文章列表', review: '待审核', sync: '数据采集', media: '图片素材', skills: '写稿 Skills', evolution: '进化记忆', settings: '设置与 MCP', logs: '运行日志', admin: '扫码登录' };
const navItems = [
  { id: 'overview', label: '数据概览', icon: Gauge },
  { id: 'articles', label: '文章列表', icon: BookOpenText },
  { id: 'review', label: '待审核', icon: Inbox },
  { id: 'sync', label: '数据采集', icon: Activity },
  { id: 'media', label: '图片素材', icon: ImageIcon },
];
const agentNavItems = [
  { id: 'skills', label: '写稿 Skills', icon: ScrollText },
  { id: 'evolution', label: '进化记忆', icon: TrendingUp },
];
function skillFileLabel(path) {
  const value = String(path || '');
  if (value === 'SKILL.md') return 'SKILL.md';
  if (value.startsWith('references/')) return value.slice('references/'.length);
  return value;
}

async function api(path, options = {}) {
  const response = await fetch(resolveApiUrl(`/api${path}`), {
    ...options,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...(options.headers ?? {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error ?? '请求失败');
    error.status = response.status;
    error.authRequired = Boolean(data.authRequired);
    throw error;
  }
  return data;
}

function LoginPage({ onSuccess }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async event => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const data = await api('/auth/login', { method: 'POST', body: { password } });
      // App：cookie 会被 WebView 拒收，改用 Bearer token 维持会话
      setSessionToken(data.sessionToken);
      onSuccess?.(data);
    } catch (err) {
      setError(err.message || '登录失败');
    } finally {
      setBusy(false);
    }
  };
  return <div className="login-page">
    <div className="login-backdrop" aria-hidden="true" />
    <form className="login-card" onSubmit={submit}>
      <div className="login-brand">
        <span className="brand-mark login-brand-mark"><ShieldCheck size={16} /></span>
        <div>
          <strong>稿序数据台</strong>
          <span>输入访问密码进入控制台</span>
        </div>
      </div>
      <label className="form-field">
        <span>访问密码</span>
        <input
          type="password"
          value={password}
          autoFocus
          autoComplete="current-password"
          disabled={busy}
          onChange={event => setPassword(event.target.value)}
          placeholder="请输入访问密码"
        />
      </label>
      {error && <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div>}
      <button type="submit" className="button primary-button login-submit" disabled={busy || !password}>
        {busy ? <LoaderCircle size={15} className="spin" /> : <ShieldCheck size={15} />}
        进入数据台
      </button>
      <a className="button secondary-button login-download" href="/download/android"><Download size={15} />下载 Android 安装包</a>
      <p className="login-footnote">密码可在登录后于「设置与 MCP」中修改。服务只保存密码哈希；MCP 仍使用同一密码的 Basic Auth。</p>
    </form>
  </div>;
}

function AuthGate({ children }) {
  const [auth, setAuth] = useState(null);
  const [bootError, setBootError] = useState('');
  const [bootAttempt, setBootAttempt] = useState(0);
  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    setAuth(null);
    setBootError('');
    api('/auth/session', { signal: controller.signal })
      .then(data => { if (!stopped) setAuth(data); })
      .catch(err => {
        if (stopped) return;
        if (err.status === 401 || err.authRequired) setAuth({ authRequired: true, authenticated: false });
        else setBootError(err.name === 'AbortError' ? '连接服务器超时，请检查网络后重试' : (err.message || '无法检查登录状态'));
      })
      .finally(() => clearTimeout(timer));
    return () => { stopped = true; clearTimeout(timer); controller.abort(); };
  }, [bootAttempt]);
  if (bootError) {
    return <div className="login-page"><div className="login-card">
      <strong>无法连接服务</strong>
      <p className="login-footnote">{bootError}</p>
      <button type="button" className="button primary-button login-submit" onClick={() => setBootAttempt(n => n + 1)}>重试</button>
    </div></div>;
  }
  if (!auth) {
    return <div className="login-page"><div className="login-card login-loading"><LoaderCircle size={18} className="spin" /><span>正在检查登录状态…</span></div></div>;
  }
  if (auth.authRequired && !auth.authenticated) {
    return <LoginPage onSuccess={data => setAuth({ ...data, authenticated: true })} />;
  }
  return typeof children === 'function' ? children({ auth, setAuth }) : children;
}

function App({ onAuthChange } = {}) {
  const [page, setPage] = useState(initialPage);
  const [visitedPages, setVisitedPages] = useState(() => new Set([initialPage()]));
  const [overview, setOverview] = useState(null);
  const [analyticsItems, setAnalyticsItems] = useState([]);
  const [topArticles, setTopArticles] = useState([]);
  const [syncRuns, setSyncRuns] = useState([]);
  const [mcpInfo, setMcpInfo] = useState(null);
  const [serviceVersion, setServiceVersion] = useState('');
  const [query, setQuery] = useState('');
  const [toastValue, setToastValue] = useState(null);
  const setToast = (message, tone = 'success') => setToastValue(message ? { message, tone } : null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [selectedArticleId, setSelectedArticleId] = useState('');
  const [wechatStatus, setWechatStatus] = useState({ supported: true, open: false, loggedIn: false, status: 'closed', url: '', title: '', collection: { status: 'idle' } });
  const [wechatBusy, setWechatBusy] = useState(false);
  const [wechatError, setWechatError] = useState('');
  const [wechatProgress, setWechatProgress] = useState(null);
  const collectionSnapshotRef = useRef({ running: false, scheduled: false, status: 'idle' });
  const dataRefreshRef = useRef(null);
  const sessionEnsureRef = useRef({ started: false, promise: null });

  const refreshWechatStatus = async ({ ensure = false } = {}) => {
    try {
      const state = await api(`/wechat/browser/status${ensure ? '?ensure=1' : ''}`);
      setWechatStatus(state);
      return state;
    } catch (error) {
      setWechatError(error.message);
      throw error;
    }
  };

  const ensureWechatSession = async () => {
    if (sessionEnsureRef.current.promise) return sessionEnsureRef.current.promise;
    sessionEnsureRef.current.started = true;
    sessionEnsureRef.current.promise = (async () => {
      setWechatBusy(true);
      setWechatError('');
      setWechatStatus(current => (current.open ? current : { ...current, open: true, status: 'opening', error: '' }));
      try {
        return await refreshWechatStatus({ ensure: true });
      } finally {
        setWechatBusy(false);
        sessionEnsureRef.current.promise = null;
      }
    })();
    return sessionEnsureRef.current.promise;
  };

  const refreshData = () => {
    if (dataRefreshRef.current) return dataRefreshRef.current;
    const request = Promise.all([
      api('/overview?days=30'),
      api('/wechat/articles?sort=reads&limit=6'),
      api('/wechat/content?limit=500'),
      api('/wechat/sync-runs?limit=10'),
    ]).then(([overviewData, articleData, analog, runs]) => {
      setOverview(overviewData);
      setTopArticles(articleData?.items ?? []);
      setAnalyticsItems(analog?.items ?? []);
      setSyncRuns(Array.isArray(runs) ? runs : (runs?.items ?? []));
    }).finally(() => {
      if (dataRefreshRef.current === request) dataRefreshRef.current = null;
    });
    dataRefreshRef.current = request;
    return request;
  };

  const refreshMeta = async () => {
    const [mcp, health] = await Promise.all([api('/mcp'), api('/health')]);
    setMcpInfo(mcp);
    setServiceVersion(String(health?.version ?? ''));
  };

  useEffect(() => {
    Promise.all([refreshData(), refreshMeta()])
      .then(() => ensureWechatSession().catch(() => {}))
      .catch(error => {
        if (error.status === 401 || error.authRequired) {
          onAuthChange?.({ authRequired: true, authenticated: false });
          return;
        }
        setToast(error.message, 'error');
      });
  }, []);
  // 采集状态轮询：概览 / 文章 / 采集记录页都能感知定时任务结束并刷新数据。
  useEffect(() => {
    // 手动采集自带顺序状态循环，忙碌期间不再开启第二条轮询链路。
    if (!['overview', 'articles', 'sync'].includes(page) || wechatBusy) return undefined;
    let cancelled = false;
    let timer;
    const poll = async () => {
      try {
        if (document.visibilityState !== 'visible') return;
        const state = await api('/wechat/browser/status');
        if (cancelled) return;
        const previous = collectionSnapshotRef.current;
        const scheduled = Boolean(state.automation?.running);
        const running = scheduled || state.collection?.status === 'running';
        collectionSnapshotRef.current = { running, scheduled: running ? (previous.running ? previous.scheduled || scheduled : scheduled) : false, status: state.collection?.status ?? 'idle' };
        setWechatStatus(state);
        if (previous.running && !running && previous.scheduled) {
          if (state.collection?.status === 'succeeded') {
            setToast(`自动采集完成：新增 ${state.collection.result?.insertedCount ?? 0}，更新 ${state.collection.result?.updatedCount ?? 0}`);
          } else if (state.collection?.status === 'failed') {
            setToast(`自动采集失败：${state.collection.error || '未知错误'}`, 'error');
          }
          refreshData().catch(() => {});
        }
      } catch { /* 轮询失败不打断页面，下一轮继续 */ }
      finally { if (!cancelled) timer = window.setTimeout(poll, 2500); }
    };
    timer = window.setTimeout(poll, 2500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [page, wechatBusy]);
  // 数据页轻量刷新：外部采集、导入或 MCP 改库后，无需整页刷新即可看到最新快照。
  useEffect(() => {
    if (!['overview', 'articles', 'sync'].includes(page)) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || wechatBusy) return;
      refreshData().catch(() => {});
    }, 8000);
    return () => window.clearInterval(timer);
  }, [page, wechatBusy]);
  useEffect(() => {
    if (!toastValue || toastValue.tone === 'error') return undefined;
    const timer = window.setTimeout(() => setToastValue(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toastValue]);
  useEffect(() => {
    const syncRoute = () => setPage(initialPage());
    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, []);

  const choosePage = id => {
    setPage(id);
    if (window.location.hash !== `#${id}`) window.location.hash = id;
    setMobileNav(false);
  };

  const openWechatLogin = async () => {
    setWechatBusy(true); setWechatError('');
    setWechatStatus(current => ({ ...current, open: true, status: 'opening', error: '' }));
    try {
      const state = await api('/wechat/browser/open', { method: 'POST' });
      setWechatStatus(state);
    } catch (error) { setWechatError(error.message); }
    finally { setWechatBusy(false); }
  };

  const reloadWechatLogin = async () => {
    setWechatBusy(true); setWechatError('');
    try {
      const state = await api('/wechat/browser/reload', { method: 'POST' });
      setWechatStatus(state);
    } catch (error) { setWechatError(error.message); }
    finally { setWechatBusy(false); }
  };

  const closeWechat = async () => {
    try {
      const state = await api('/wechat/browser/close', { method: 'POST' });
      setWechatStatus(state);
    } catch (error) { setWechatError(error.message); }
  };

  const signOutWechat = async () => {
    try {
      const state = await api('/wechat/browser/signout', { method: 'POST' });
      setWechatStatus(state);
    } catch (error) { setWechatError(error.message); }
  };

  const saveCollectSchedule = async payload => {
    const body = typeof payload === 'number' ? { intervalMinutes: payload } : payload;
    const automation = await api('/wechat/collect/schedule', { method: 'PUT', body });
    setWechatStatus(current => ({ ...current, automation }));
    return automation;
  };

  const syncWechatPage = async (pageType, { days = null, limit = null } = {}) => {
    setWechatBusy(true);
    setWechatProgress({ phase: 'connecting', page: 0, items: 0 });
    setWechatError('');
    try {
      let state = await api('/wechat/collect', { method: 'POST', body: { pageType: pageType || '', days, limit } });
      setWechatStatus(state);
      const deadline = Date.now() + 10 * 60 * 1000;
      while (state.collection?.status === 'running' && Date.now() < deadline) {
        await new Promise(resolveDelay => setTimeout(resolveDelay, 1000));
        state = await api('/wechat/browser/status');
        setWechatStatus(state);
        setWechatProgress(state.collection);
      }
      if (state.collection?.status === 'running') throw new Error('采集超时，请到运行日志查看进度后重试');
      if (state.collection?.status === 'failed') throw new Error(state.collection.error || '公众号采集失败');
      const result = state.collection?.result;
      if (!result) throw new Error('采集结束但没有返回结果');
      await refreshData();
      const effectiveLimit = state.collection?.limit ?? limit;
      const effectiveDays = state.collection?.days ?? days;
      const scopeLabel = effectiveLimit ? `最近 ${effectiveLimit} 篇` : effectiveDays ? `最近 ${effectiveDays} 天` : '全部历史';
      const caveat = [result.filteredOutCount ? `范围外 ${result.filteredOutCount} 篇` : '', result.undatedCount ? `${result.undatedCount} 条日期未知` : '', result.capped ? '已达到采集保护上限' : ''].filter(Boolean).join('；');
      setToast(`已保存${scopeLabel}采集：${result.itemCount ?? 0} 篇，${result.pageCount ?? 1} 屏，新增 ${result.insertedCount ?? 0}，更新 ${result.updatedCount ?? 0}${caveat ? `；${caveat}` : ''}`);
    } catch (error) { setWechatError(error.message); }
    finally { setWechatBusy(false); setWechatProgress(null); }
  };

  const importWechatCsv = async (file, pageType, { days = null, limit = null } = {}) => {
    if (!file) return;
    setWechatBusy(true);
    setWechatError('');
    try {
      const params = new URLSearchParams({
        pageType: pageType || '',
        name: file.name,
        ...(days ? { days: String(days) } : {}),
        limit: limit == null ? 'all' : String(limit),
      });
      const response = await fetch(resolveApiUrl(`/api/wechat/import?${params.toString()}`), {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', ...authHeaders() },
        body: file,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '文件导入失败');
      await refreshData();
      setToast(`导入完成：${data.itemCount ?? 0} 篇${data.filteredOutCount ? `，超出时间范围 ${data.filteredOutCount} 篇` : ''}${data.undatedCount ? `，日期未知 ${data.undatedCount} 篇` : ''}`);
    } catch (error) { setWechatError(error.message); }
    finally { setWechatBusy(false); }
  };

  useEffect(() => {
    if (page !== 'admin') return undefined;
    ensureWechatSession().catch(() => {});
    const timer = window.setInterval(() => refreshWechatStatus().catch(() => {}), 2000);
    return () => window.clearInterval(timer);
  }, [page]);
  // 已访问的页面保留实例，切换时只隐藏而不是卸载重建，避免每次切页都重新请求和闪 loading。
  useEffect(() => {
    setVisitedPages(previous => previous.has(page) ? previous : new Set(previous).add(page));
  }, [page]);
  useEffect(() => {
    document.querySelectorAll('.content-wrap, .content-wrap .page-scroll').forEach(node => { node.scrollTop = 0; });
  }, [page]);

  const renderPage = id => {
    if (id === 'overview') return <div className="page-scroll"><OverviewPage overview={overview} topArticles={topArticles} analyticsItems={analyticsItems} status={wechatStatus} onOpenArticle={setSelectedArticleId} onNavigate={choosePage} runs={syncRuns} /></div>;
    if (id === 'articles') return <ArticlesPage externalQuery={query} onQueryChange={setQuery} busy={wechatBusy} active={page === 'articles'} refreshKey={`${overview?.latestCapturedAt ?? ''}:${overview?.snapshots ?? ''}`} onOpenArticle={setSelectedArticleId} onNavigate={choosePage} onRefreshApp={() => refreshData().then(() => setToast('文章列表已刷新')).catch(error => setToast(error.message, 'error'))} />;
    if (id === 'sync') return <SyncPage runs={syncRuns} status={wechatStatus} progress={wechatProgress} busy={wechatBusy} error={wechatError} hasArticles={(overview?.totalArticles ?? 0) > 0} onRefresh={() => refreshData().then(() => setToast('采集数据已刷新')).catch(error => setToast(error.message, 'error'))} onOpenAdmin={() => choosePage('admin')} onSync={syncWechatPage} onImportCsv={importWechatCsv} onSaveSchedule={saveCollectSchedule} notify={setToast} />;
    if (id === 'media') return <MediaPage notify={setToast} />;
    if (id === 'review') return <ReviewPage notify={setToast} active={page === 'review'} onOpenSettings={() => choosePage('settings')} />;
    if (id === 'skills') return <SkillsPage notify={setToast} />;
    if (id === 'evolution') return <EvolutionMemoryPage notify={setToast} active={page === 'evolution'} />;
    if (id === 'settings') return <div className="page-scroll"><SettingsPage mcpInfo={mcpInfo} notify={setToast} onOpenLogs={() => choosePage('logs')} onOpenSkills={() => choosePage('skills')} onOpenEvolution={() => choosePage('evolution')} onAuthChange={data => { onAuthChange?.(data); refreshMeta().catch(() => {}); }} /></div>;
    if (id === 'logs') return <LogsPage active={page === 'logs'} />;
    if (id === 'admin') return <WechatAdminPage status={wechatStatus} error={wechatError} busy={wechatBusy} onOpen={openWechatLogin} onReload={reloadWechatLogin} onClose={closeWechat} onSignOut={signOutWechat} />;
    return null;
  };

  const statusLabel = wechatStatus.loggedIn ? '采集扫码已登录' : wechatStatus.status === 'login_required' ? '等待扫码' : '采集扫码未登录';

  return <div className={`app-shell app-shell-wechat ${page === 'admin' ? 'app-shell-wechat-admin' : ''} ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
    <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
      <div className="brand-row"><div className="brand-mark"><Layers3 size={19} strokeWidth={2.3} /></div><span className="brand-name">稿序数据台</span><button className="icon-button sidebar-collapse" aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'} onClick={() => setSidebarCollapsed(value => !value)}><PanelLeftClose size={17} /></button></div>
      <button className="create-task" type="button" aria-label="去数据采集" title="去数据采集" onClick={() => choosePage('sync')}><Download size={16} /><span className="create-label">去采集</span></button>
      <nav className="sidebar-nav" aria-label="主导航"><div className="nav-group"><div className="nav-heading">数据</div>{navItems.map(item => {
        const Icon = item.icon;
        return <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} title={item.label} aria-current={page === item.id ? 'page' : undefined} onClick={() => choosePage(item.id)}><Icon size={17} strokeWidth={1.9} /><span>{item.label}</span></button>;
      })}</div><div className="nav-group"><div className="nav-heading">Agent</div>{agentNavItems.map(item => {
        const Icon = item.icon;
        return <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} title={item.label} aria-current={page === item.id ? 'page' : undefined} onClick={() => choosePage(item.id)}><Icon size={17} strokeWidth={1.9} /><span>{item.label}</span></button>;
      })}</div><div className="nav-group"><div className="nav-heading">接入</div><button className={`nav-item ${page === 'admin' ? 'active' : ''}`} onClick={() => choosePage('admin')}><Globe2 size={17} strokeWidth={1.9} /><span>扫码登录</span></button><button className={`nav-item ${page === 'settings' ? 'active' : ''}`} onClick={() => choosePage('settings')}><Plug size={17} strokeWidth={1.9} /><span>设置与 MCP</span></button><button className={`nav-item ${page === 'logs' ? 'active' : ''}`} onClick={() => choosePage('logs')}><Terminal size={17} strokeWidth={1.9} /><span>运行日志</span></button></div></nav>
      <div className="sidebar-bottom"><div className="sidebar-note"><ShieldCheck size={14} /><span>本机工作区{serviceVersion ? ` · v${serviceVersion}` : ''}</span></div></div>
    </aside>
    {mobileNav && <button className="mobile-scrim" aria-label="关闭导航" onClick={() => setMobileNav(false)} />}
    <main className="main-area">
      <header className="topbar"><div className="top-left"><button className="icon-button mobile-menu" aria-label="打开导航" onClick={() => setMobileNav(true)}><Menu size={19} /></button><span className="breadcrumb-current">{pageTitles[page]}</span></div><div className="top-actions"><a className="app-download" href="/download/android"><Download size={15} /><span className="app-download-label">下载 App</span><span className="app-download-short">下载</span></a><button type="button" className={`wx-connect ${wechatStatus.loggedIn ? 'is-connected' : ''}`} onClick={() => choosePage(wechatStatus.loggedIn ? 'sync' : 'admin')} title={statusLabel}><span className={`connection-dot ${wechatStatus.loggedIn ? 'connected' : ''}`} /><span className="wx-connect-label">{statusLabel}</span><span className="wx-connect-short">{wechatStatus.loggedIn ? '已登录' : wechatStatus.status === 'login_required' ? '待扫码' : '未登录'}</span></button></div></header>
      <div className={`content-wrap content-wrap-${page}`}>
        {[...visitedPages].map(id => (
          <div key={id} className="page-cache" hidden={id !== page}>{renderPage(id)}</div>
        ))}
      </div>
    </main>
    {selectedArticleId && <ArticleDetailDrawer articleId={selectedArticleId} refreshKey={`${overview?.latestCapturedAt ?? ''}:${overview?.snapshots ?? ''}`} onClose={() => setSelectedArticleId('')} onOpenArticle={url => window.open(url, '_blank', 'noopener')} />}
    {toastValue && <div className={`toast toast-${toastValue.tone}`} role={toastValue.tone === 'error' ? 'alert' : 'status'}>{toastValue.tone === 'error' ? <CircleHelp size={16} /> : <Check size={16} />}{toastValue.message}<button aria-label="关闭提示" onClick={() => setToastValue(null)}><X size={14} /></button></div>}
  </div>;
}

function SectionTitle({ title, subtitle, action }) {
  return <div className="section-title"><div className="section-title-text"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action && <div className="section-action">{action}</div>}</div>;
}

function StatCard({ label, value, note, icon: Icon }) {
  return <div className="metric metric-static"><div className="metric-top"><span>{label}</span>{Icon ? <span className="metric-icon"><Icon size={15} strokeWidth={1.75} /></span> : null}</div><div className="metric-value">{value === null || value === undefined ? '—' : Number(value).toLocaleString('zh-CN')}</div><div className="metric-note">{note}</div></div>;
}

function OverviewPage({ overview, topArticles, analyticsItems, status, onOpenArticle, onNavigate, runs }) {
  const metrics = overview?.metrics ?? {};
  const coverage = metric => `${metric?.coverage ?? 0} 篇有数据`;
  const empty = !overview?.totalArticles;
  const needsLogin = !status?.loggedIn;
  const readValue = (metrics.reads?.coverage ?? 0) > 0 ? metrics.reads : (metrics.readers?.coverage ?? 0) > 0 ? metrics.readers : null;
  return <>
    {empty ? <div className="empty-state overview-empty"><div className="empty-icon"><BookOpenText size={22} /></div><strong>还没有公众号数据</strong><span>{needsLogin ? '先完成采集扫码，再到「数据采集」拉取或导入；也可以直接导入后台导出的 CSV/XLSX。' : '采集扫码已就绪。去「数据采集」开始采集，或导入后台导出的 CSV/XLSX。'}</span><div className="empty-actions">{needsLogin ? <button className="button primary-button" onClick={() => onNavigate('admin')}><Globe2 size={15} />去扫码登录</button> : null}<button className={`button ${needsLogin ? 'secondary-button' : 'primary-button'}`} onClick={() => onNavigate('sync')}><Download size={15} />去数据采集</button></div></div> : <>
      <div className="metric-row">
        <StatCard label="已采集文章" value={overview?.publishedArticles ?? 0} note={`共 ${overview?.totalArticles ?? 0} 条记录，含后台草稿 ${overview?.draftArticles ?? 0}`} icon={BookOpenText} />
        <StatCard label="阅读量" value={readValue?.value} note={readValue ? coverage(readValue) : '暂无阅读数据'} icon={Eye} />
        <StatCard label="分享" value={metrics.shares?.value} note={coverage(metrics.shares)} icon={TrendingUp} />
        <StatCard label="点赞" value={metrics.likes?.value} note={coverage(metrics.likes)} icon={Heart} />
      </div>
      <div className="overview-analytics"><WechatAnalytics items={analyticsItems} hideSummary variant="overview" refreshKey={`${overview?.latestCapturedAt ?? ''}:${overview?.snapshots ?? ''}`} /></div>
      <div className="dashboard-grid">
        <section className="content-section topic-section">
          <div className="section-heading"><div><h2>阅读最高的文章</h2></div><button className="text-action" onClick={() => onNavigate('articles')}>全部文章<ChevronRight size={15} /></button></div>
          <div className="wechat-content-list">{topArticles.map(item => {
            const rankValue = item.reads ?? item.readers;
            return <button key={item.id} className="overview-article-row" onClick={() => onOpenArticle(item.id)}><span className="overview-article-rank">{rankValue?.toLocaleString('zh-CN') ?? '—'}<small>阅读量</small></span><span className="overview-article-copy"><strong>{item.title}</strong><small>{item.publishedAt ? formatDate(item.publishedAt) : '发布时间未知'} · 点赞 {item.likes?.toLocaleString('zh-CN') ?? '—'} · 分享 {item.shares?.toLocaleString('zh-CN') ?? '—'}</small></span><ChevronRight size={15} /></button>;
          })}</div>
        </section>
        <section className="content-section task-section">
          <div className="section-heading"><div><h2>最近采集</h2></div><button className="text-action" onClick={() => onNavigate('sync')}>数据采集<ChevronRight size={15} /></button></div>
          <div className="sync-summary-card"><div><span className="sync-summary-label">最近一次</span><strong>{overview?.latestCapturedAt ? formatDate(overview.latestCapturedAt) : '尚未采集'}</strong></div><div><span className="sync-summary-label">累计快照</span><strong>{overview?.snapshots ?? 0} 条</strong></div><div><span className="sync-summary-label">近 30 天发布</span><strong>{overview?.recent?.articles ?? 0} 篇</strong></div></div>
          <div className="task-list">{runs.slice(0, 4).map(run => <div className="wechat-sync-run" key={run.id}><span className={`sync-run-dot ${run.status}`} /><strong>{run.status === 'succeeded' ? '采集完成' : run.status === 'partial' ? '部分完成' : '采集失败'}</strong><span>{run.sourcePageTitle || run.pageType || '微信后台'}</span><small>{formatDate(run.capturedAt ?? run.createdAt)} · 新增 {run.insertedCount ?? 0} · 更新 {run.updatedCount ?? 0}</small></div>)}{!runs.length && <div className="empty-small">暂无采集记录</div>}</div>
          <p className="settings-data-note">微信后台统计有更新延迟；这里只展示本机快照，不补零、不推断缺失日期。</p>
        </section>
      </div>
    </>}
  </>;
}

function ArticlesPage({ externalQuery, onQueryChange, busy, refreshKey, onOpenArticle, onNavigate, onRefreshApp, active = true }) {
  const PAGE_SIZE = 20;
  const [keyword, setKeyword] = useState(externalQuery ?? '');
  const [applied, setApplied] = useState((externalQuery ?? '').trim());
  const [sort, setSort] = useState('published');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState({ items: [], total: 0, summary: null });
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const requestRef = useRef(0);
  const busyRef = useRef(Boolean(busy));

  useEffect(() => { setKeyword(externalQuery ?? ''); }, [externalQuery]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = keyword.trim();
      setApplied(next);
      setPage(1);
      onQueryChange?.(next);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword, onQueryChange]);
  useEffect(() => { setPage(1); }, [sort]);

  const loadArticles = async ({ silent = false } = {}) => {
    const requestId = ++requestRef.current;
    if (!silent) { setLoading(true); setLoadError(''); }
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE), sort, pageType: 'published' });
    if (applied) params.set('q', applied);
    try {
      const data = await api(`/wechat/articles?${params.toString()}`);
      if (requestId !== requestRef.current) return;
      setResult({ items: data.items ?? [], total: data.total ?? 0, summary: data.summary ?? null });
      setLoadError('');
    } catch (loadErrorValue) {
      if (requestId !== requestRef.current) return;
      if (!silent) {
        setResult({ items: [], total: 0, summary: null });
        setLoadError(loadErrorValue.message);
      }
    } finally {
      if (requestId === requestRef.current && !silent) setLoading(false);
    }
  };

  useEffect(() => {
    loadArticles({ silent: false });
  }, [applied, sort, page, refreshKey]);
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || busy) return;
      loadArticles({ silent: true });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [applied, sort, page, busy, active]);
  useEffect(() => {
    const wasBusy = busyRef.current;
    busyRef.current = Boolean(busy);
    if (wasBusy && !busy) loadArticles({ silent: true });
  }, [busy]);

  const totalPages = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageNumbers = totalPages <= 7 ? Array.from({ length: totalPages }, (_, index) => index + 1)
    : [...new Set([1, totalPages, ...Array.from({ length: 3 }, (_, index) => Math.max(2, Math.min(currentPage - 1, totalPages - 3)) + index)])].sort((a, b) => a - b);
  const summary = result.summary;

  return <div className="wechat-page articles-page">
    {summary && summary.articles > 0 && <div className="article-summary-inline articles-summary-bar" aria-label="本筛选汇总"><span>{summary.articles} 篇</span><span>阅读量 {summary.reads?.value?.toLocaleString('zh-CN') ?? summary.readers?.value?.toLocaleString('zh-CN') ?? '—'}</span><span>赞 {summary.likes?.value?.toLocaleString('zh-CN') ?? '—'}</span><span>分享 {summary.shares?.value?.toLocaleString('zh-CN') ?? '—'}</span></div>}
    <section className="wechat-content-section">
      <div className="article-toolbar"><label className="inline-search"><Search size={15} /><input id="article-search" aria-label="搜索已采集文章" placeholder="搜索标题、摘要或作者" value={keyword} onChange={event => setKeyword(event.target.value)} /></label><select className="sort-select" aria-label="文章排序" value={sort} onChange={event => setSort(event.target.value)}><option value="published">按时间排序</option><option value="reads">按阅读量排序</option></select><div className="wechat-toolbar-actions collection-toolbar"><button className="button secondary-button" onClick={() => { loadArticles({ silent: false }); onRefreshApp?.(); }} disabled={busy}><RefreshCw size={14} />刷新</button><button className="button secondary-button" onClick={() => onNavigate?.('sync')}><Download size={14} />去采集</button></div></div>
      {loadError && <p className="article-page-note" role="alert">文章加载失败：{loadError}</p>}
      {loading ? <div className="empty-state"><div className="empty-icon"><LoaderCircle size={19} className="spin" /></div><strong>正在读取文章…</strong></div> : result.items.length ? <>
        <div className="data-article-table" role="table" aria-label="文章列表">
          <div className="data-article-head" role="row">
            <span role="columnheader">文章</span>
            <span role="columnheader">阅读</span>
            <span role="columnheader">点赞</span>
            <span role="columnheader">分享</span>
            <span role="columnheader">发布时间</span>
            <span aria-hidden="true" />
          </div>
          <div className="data-article-body" role="rowgroup">
            {result.items.map(item => <button className="data-article-row" role="row" key={item.id} onClick={() => onOpenArticle(item.id)}>
              <span className="data-article-title"><strong>{item.title || '无标题'}</strong><small>{item.author || '公众号'} · 采集于 {formatDate(item.lastSeenAt)}</small></span>
              <span className="data-article-number" data-label="阅读量">{item.reads?.toLocaleString('zh-CN') ?? item.readers?.toLocaleString('zh-CN') ?? '—'}</span>
              <span className="data-article-number" data-label="点赞">{item.likes?.toLocaleString('zh-CN') ?? '—'}</span>
              <span className="data-article-number" data-label="分享">{item.shares?.toLocaleString('zh-CN') ?? '—'}</span>
              <span className="data-article-date" data-label="发布">{item.publishedAt ? formatDate(item.publishedAt) : '未知'}</span>
              <ChevronRight size={15} aria-hidden="true" />
            </button>)}
          </div>
        </div>
        {result.total > PAGE_SIZE && <nav className="content-pagination" aria-label="文章分页"><span aria-live="polite">共 {result.total} 篇 · 第 {currentPage} / {totalPages} 页</span><div className="pagination-controls"><button className="button secondary-button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>上一页</button>{pageNumbers.map((item, index) => <React.Fragment key={item}>{index > 0 && item - pageNumbers[index - 1] > 1 && <span className="pagination-ellipsis" aria-hidden="true">…</span>}<button className={`button pagination-number ${item === currentPage ? 'is-current' : ''}`} aria-current={item === currentPage ? 'page' : undefined} onClick={() => setPage(item)}>{item}</button></React.Fragment>)}<button className="button secondary-button" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>下一页</button></div></nav>}
      </> : <div className="empty-state"><div className="empty-icon"><BookOpenText size={18} /></div><strong>{applied ? '没有匹配的文章' : '还没有采集的文章'}</strong><span>{applied ? '试试其他关键词。' : '去「数据采集」拉取公众号文章，或导入后台导出的 CSV/XLSX。'}</span>{!applied && <button className="button primary-button" onClick={() => onNavigate?.('sync')}><Download size={14} />去数据采集</button>}</div>}
    </section>
  </div>;
}

function ReviewPage({ notify, onOpenSettings, active = true }) {
  const [filter, setFilter] = useState('pending');
  const [data, setData] = useState({ items: [], counts: { pending: 0, uploaded: 0, rejected: 0 }, configured: false, ready: false });
  const [publisher, setPublisher] = useState({ configured: false, ready: false, covers: [] });
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [confirmReject, setConfirmReject] = useState(false);
  const [confirmReopen, setConfirmReopen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [form, setForm] = useState({ title: '', author: '', digest: '', content: '', rationale: '', cover: '' });

  const refresh = async (nextFilter = filter, { silent = false } = {}) => {
    if (!silent) { setLoading(true); setError(''); }
    try {
      const result = await api(`/wechat/submissions?status=${encodeURIComponent(nextFilter)}&limit=100`);
      setData(result);
      setSelectedId(current => {
        if (result.items?.some(item => item.id === current)) return current;
        // 静默刷新时保留当前选中，避免 MCP 新稿到达时打断正在查看的内容。
        if (silent && current) return current;
        return result.items?.[0]?.id ?? '';
      });
    } catch (err) { if (!silent) setError(err.message); }
    finally { if (!silent) setLoading(false); }
  };

  const loadPublisher = async () => {
    try { setPublisher(await api('/wechat/publisher')); } catch { /* 封面信息只影响选择，不阻断正文审核 */ }
  };

  useEffect(() => { refresh(filter); }, [filter]);
  useEffect(() => { loadPublisher(); }, []);
  // MCP 新投稿静默出现：停留在待审核页时无需手动点刷新。
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || busy || editing) return;
      refresh(filter, { silent: true });
      loadPublisher();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [filter, busy, editing, active]);

  const selected = data.items.find(item => item.id === selectedId) ?? null;
  const article = selected?.article ?? {};
  const covers = publisher.covers ?? [];
  const coverKey = value => covers.find(item => item.mediaId === value || item.localId === value || item.id === value);
  const coverRefOf = item => item?.mediaId || item?.localId || item?.id || '';
  const selectedCover = coverKey(form.cover);
  const assignedCover = coverKey(article.cover);
  const hasAssignedCover = Boolean(String(article.cover || '').trim());
  const contentInputRef = useRef(null);
  const previewHtml = useMemo(() => {
    if (!article.content) return '';
    try { return sanitizeHtml(marked.parse(article.content, { gfm: true, breaks: true })); }
    catch { return ''; }
  }, [article.content]);
  const rationaleHtml = useMemo(() => {
    if (!selected?.rationale) return '';
    try { return sanitizeHtml(marked.parse(selected.rationale, { gfm: true, breaks: true })); }
    catch { return ''; }
  }, [selected?.rationale]);

  useEffect(() => {
    document.querySelectorAll('.review-preview-scroll, .review-editor').forEach(node => { node.scrollTop = 0; });
  }, [selectedId]);

  const choose = item => {
    setSelectedId(item.id); setNote(''); setEditing(false); setError('');
    setForm({
      title: item.article?.title ?? '',
      author: item.article?.author ?? '',
      digest: item.article?.digest ?? '',
      content: item.article?.content ?? '',
      rationale: item.rationale ?? '',
      cover: item.article?.cover || '',
    });
  };

  const beginEdit = () => {
    if (!selected) return;
    setForm({
      title: article.title ?? '',
      author: article.author ?? '',
      digest: article.digest ?? '',
      content: article.content ?? '',
      rationale: selected.rationale ?? '',
      cover: article.cover || '',
    });
    setError(''); setEditing(true);
  };

  const updateField = (key, value) => setForm(current => ({ ...current, [key]: value }));

  const patchSubmissionCover = async cover => {
    if (!selected) return;
    await api(`/wechat/submissions/${encodeURIComponent(selected.id)}`, {
      method: 'PATCH',
      body: {
        title: article.title ?? '',
        author: article.author ?? '',
        digest: article.digest ?? '',
        content: article.content ?? '',
        rationale: selected.rationale ?? '',
        cover,
      },
    });
  };

  const saveEdit = async () => {
    if (!selected) return;
    if (!String(form.cover || '').trim()) {
      setError('保存前必须选择封面：可选用已有封面，或上传一张新封面');
      return;
    }
    setBusy('save'); setError('');
    try {
      await api(`/wechat/submissions/${encodeURIComponent(selected.id)}`, { method: 'PATCH', body: form });
      notify?.('投稿已保存，正文和封面已更新');
      setEditing(false);
      await refresh(filter);
    } catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };

  const assignCover = async coverValue => {
    if (!selected || selected.status !== 'pending' || !coverValue) return;
    setBusy('cover'); setError('');
    try {
      if (editing) {
        updateField('cover', coverValue);
        notify?.('已选中封面，保存后生效');
        return;
      }
      await patchSubmissionCover(coverValue);
      notify?.('封面已选定，可通过审核写入微信草稿箱');
      await refresh(filter);
    } catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };

  const uploadCover = async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    setCoverBusy(true); setError('');
    try {
      const response = await fetch(resolveApiUrl(`/api/wechat/cover?name=${encodeURIComponent(file.name)}`), {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream', ...authHeaders() },
        body: file,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '封面上传失败');
      const coverValue = result.mediaId || result.localId || result.id;
      await loadPublisher();
      if (editing) {
        updateField('cover', coverValue);
        notify?.(result.warning || '封面已上传并选中；保存后写入本篇投稿');
      } else if (selected?.status === 'pending') {
        await patchSubmissionCover(coverValue);
        notify?.(result.warning || '封面已上传并绑定到本篇投稿');
        await refresh(filter);
      } else {
        notify?.(result.warning || '封面已保存到本软件');
      }
    } catch (err) { setError(err.message); }
    finally { setCoverBusy(false); event.target.value = ''; }
  };

  const insertImage = async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    setCoverBusy(true); setError('');
    try {
      const response = await fetch(resolveApiUrl(`/api/media?name=${encodeURIComponent(file.name)}`), {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream', ...authHeaders() },
        body: file,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '图片上传失败');
      const snippet = result.markdown || `![${result.name || '图片'}](${result.url})`;
      const area = contentInputRef.current;
      if (area) {
        const start = area.selectionStart ?? form.content.length;
        const end = area.selectionEnd ?? start;
        const next = `${form.content.slice(0, start)}\n${snippet}\n${form.content.slice(end)}`;
        updateField('content', next);
        window.requestAnimationFrame(() => {
          area.focus();
          const cursor = start + snippet.length + 2;
          area.setSelectionRange(cursor, cursor);
        });
      } else {
        updateField('content', `${form.content.trim()}\n\n${snippet}\n`);
      }
      notify?.('图片已上传到图片素材并插入正文；通过审核写入微信草稿箱时会同步到微信');
    } catch (err) { setError(err.message); }
    finally { setCoverBusy(false); event.target.value = ''; }
  };

  const approve = async () => {
    if (!selected) return;
    if (!hasAssignedCover) {
      setError('写入微信草稿箱前必须选择封面：可选用已有封面，或上传一张新封面（会进入图片素材）');
      return;
    }
    setBusy('approve'); setError('');
    try {
      const result = await api(`/wechat/submissions/${encodeURIComponent(selected.id)}/approve`, { method: 'POST' });
      notify?.(`已通过并写入微信草稿箱：${result.submission?.mediaId ?? ''}`);
      setSelectedId(''); setNote(''); setEditing(false);
      await refresh(filter);
    } catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };

  const reject = async () => {
    if (!selected) return;
    setBusy('reject'); setError('');
    try {
      await api(`/wechat/submissions/${encodeURIComponent(selected.id)}/reject`, { method: 'POST', body: { note } });
      notify?.('已拒绝这篇文章，不会写入微信草稿箱');
      setConfirmReject(false); setSelectedId(''); setNote(''); setEditing(false);
      await refresh(filter);
    } catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };

  const reopen = async () => {
    if (!selected) return;
    setBusy('reopen'); setError('');
    try {
      const id = selected.id;
      const result = await api(`/wechat/submissions/${encodeURIComponent(id)}/reopen`, { method: 'POST' });
      if (result.draftDeleteError && !result.draftDeleted) {
        notify?.(`已退回待审核；微信草稿未删掉：${result.draftDeleteError}`, 'error');
      } else {
        notify?.(result.draftDeleted ? '已退回待审核，并删除了微信草稿' : '已退回待审核');
      }
      setConfirmReopen(false); setNote(''); setEditing(false);
      setSelectedId(id);
      if (filter === 'pending') await refresh('pending');
      else setFilter('pending');
    } catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };

  const removeSubmission = async () => {
    if (!selected) return;
    setBusy('delete'); setError('');
    try {
      const result = await api(`/wechat/submissions/${encodeURIComponent(selected.id)}`, { method: 'DELETE' });
      if (result.draftDeleteError && !result.draftDeleted) {
        notify?.(`本地记录已删除；微信草稿未删掉：${result.draftDeleteError}`, 'error');
      } else {
        notify?.(result.draftDeleted ? '已删除投稿，并删除了微信草稿' : '已删除投稿');
      }
      setConfirmDelete(false); setSelectedId(''); setNote(''); setEditing(false);
      await refresh(filter);
    } catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };

  const counts = data.counts ?? {};
  const filters = [['pending', '待审核', counts.pending ?? 0], ['uploaded', '已入微信草稿箱', counts.uploaded ?? 0], ['rejected', '已拒绝', counts.rejected ?? 0]];
  const statusLabel = { pending: '待审核', uploaded: '已入微信草稿箱', rejected: '已拒绝' }[selected?.status] ?? '';
  const canSave = Boolean(form.title.trim() && form.content.trim() && String(form.cover || '').trim()) && !busy;
  const canApprove = Boolean(data.configured && hasAssignedCover && !busy);

  const needsCoverPicker = selected?.status === 'pending' && !hasAssignedCover;
  const showCompactCover = Boolean(assignedCover) && !needsCoverPicker;

  return <div className="wechat-page review-page">
    <div className="review-count-row">
      <div className="review-count-tabs" role="tablist" aria-label="投稿状态">{filters.map(([value, label, count]) => <button key={value} type="button" role="tab" aria-selected={filter === value} className={`review-count ${filter === value ? 'is-active' : ''}`} onClick={() => { setEditing(false); setFilter(value); }}><span>{label}</span><strong>{count}</strong></button>)}</div>
      <div className="wechat-toolbar-actions"><button className="button secondary-button" onClick={() => refresh(filter)}><RefreshCw size={14} />刷新</button></div>
    </div>
    {/* 首屏 configured 默认为 false；等首次加载完成再提示，避免进页顶部闪一下偏红「未配置」条 */}
    {!loading && !data.configured && <div className="wechat-notice review-setup-notice"><CircleHelp size={15} /><span>公众号接口未配置时仍可预览和拒绝，但无法写入微信草稿箱。</span>{onOpenSettings && <button type="button" className="text-action" onClick={onOpenSettings}>去配置<ChevronRight size={14} /></button>}</div>}
    {!loading && data.configured && needsCoverPicker && <div className="wechat-notice"><CircleHelp size={15} /><span>通过前须选定封面：可选用已有封面，或上传新封面。</span></div>}
    {error && <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div>}
    <div className="review-layout">
      <section className="settings-section review-list-panel">
        <div className="settings-heading review-list-heading"><div><h2>投稿</h2></div><span className="count-label">{data.items.length} 篇</span></div>
        {loading ? <div className="empty-small"><LoaderCircle size={17} className="spin" />正在读取投稿…</div> : data.items.length ? <div className="review-items">{data.items.map(item => <button type="button" key={item.id} className={`review-item ${selectedId === item.id ? 'is-selected' : ''}`} onClick={() => choose(item)}><div className="review-item-main"><strong title={item.article?.title || '无标题'}>{item.article?.title || '无标题'}</strong><span>{item.article?.author || '未署名'} · {(item.article?.content?.length ?? 0).toLocaleString('zh-CN')} 字 · {formatDate(item.createdAt)}</span>{item.lastError && <small className="review-item-error">{item.lastError}</small>}</div></button>)}</div> : <div className="empty-state review-empty"><div className="empty-icon"><Inbox size={19} /></div><strong>{filter === 'pending' ? '没有待审核文章' : '这个状态下没有记录'}</strong><span>{filter === 'pending' ? 'Agent 通过 MCP 提交后会先出现在这里。' : '切换上方状态查看其他投稿。'}</span></div>}
      </section>
      <section className="settings-section review-preview-panel">
        {data.items.length > 0 && <label className="review-article-picker">
          <span>文章</span>
          <select aria-label="选择文章" value={selectedId} onChange={event => { const item = data.items.find(entry => entry.id === event.target.value); if (item) choose(item); }}>
            {data.items.map((item, index) => <option key={item.id} value={item.id}>{`${index + 1}. ${item.article?.title || '无标题'}`}</option>)}
          </select>
        </label>}
        {selected ? <>
          <div className="review-preview-head">
            <div className="review-preview-headrow">
              <div className="review-preview-meta">
                <span className={`review-status ${selected.status}`}>{statusLabel}</span>
                <span>{formatDate(selected.createdAt)}</span>
                {selected.source === 'mcp' ? <span>MCP</span> : null}
                {selected.mediaId ? <code className="review-media-id" title={selected.mediaId}>{selected.mediaId}</code> : null}
              </div>
              <div className="review-preview-head-actions">
                {showCompactCover && !editing ? (
                  <div className="review-cover-chip" title={assignedCover.name || '封面'}>
                    {(assignedCover.localUrl || assignedCover.url)
                      ? <img src={assignedCover.localUrl || assignedCover.url} alt="" />
                      : <ImageIcon size={14} />}
                    <span>{assignedCover.name || '封面'}</span>
                  </div>
                ) : null}
                {selected.status === 'pending' && !editing && <button className="button secondary-button" onClick={beginEdit}><Pencil size={14} />编辑</button>}
              </div>
            </div>
            <h2>{editing ? form.title || '无标题' : article.title}</h2>
            <p className="review-preview-byline">{editing ? (form.author || '未署名') : (article.author || '未署名')}</p>
          </div>
          {selected.warnings?.length ? <div className="wechat-notice"><CircleHelp size={15} /><span>提交时跳过 {selected.warnings.length} 张外链图片；草稿正文会保留其余内容。</span></div> : null}
          {selected.lastError ? <div className="wechat-error"><CircleHelp size={15} /><span>上次写入失败：{selected.lastError}</span></div> : null}
          {editing ? <div className="review-editor">
            <div className="form-grid">
              <label className="form-field full-field"><span>标题 · {form.title.length}/64</span><input value={form.title} maxLength={64} disabled={Boolean(busy)} onChange={event => updateField('title', event.target.value)} placeholder="文章标题" /></label>
              <label className="form-field"><span>作者</span><input value={form.author} disabled={Boolean(busy)} onChange={event => updateField('author', event.target.value)} placeholder="可留空" /></label>
              <label className="form-field"><span>摘要 · {form.digest.length}/120</span><input value={form.digest} maxLength={120} disabled={Boolean(busy)} onChange={event => updateField('digest', event.target.value)} placeholder="可留空，公众号会自动截取" /></label>
              <label className="form-field full-field"><span>选题说明 · Markdown</span><textarea className="draft-content-input review-rationale-input" rows={7} value={form.rationale} disabled={Boolean(busy)} onChange={event => updateField('rationale', event.target.value)} placeholder="为什么选这个题：热点、账号数据、判断结论、来源链接。只显示在审核页，不写入公众号正文。" /></label>
              <label className="form-field full-field"><span>正文 · Markdown</span><textarea ref={contentInputRef} className="draft-content-input review-content-input" rows={18} value={form.content} disabled={Boolean(busy)} onChange={event => updateField('content', event.target.value)} placeholder="Markdown 正文" /></label>
            </div>
            <div className="review-media-toolbar">
              <label className={`draft-cover-upload ${coverBusy ? 'is-busy' : ''}`}>{coverBusy ? <LoaderCircle size={15} className="spin" /> : <ImageIcon size={15} />}{coverBusy ? '处理中…' : '插入正文图片'}<input type="file" accept="image/png,image/jpeg" hidden disabled={coverBusy || Boolean(busy)} onChange={insertImage} /></label>
              <span className="settings-data-note">图片先存本软件；通过后写入微信草稿箱时同步。</span>
            </div>
            <div className="review-cover-editor">
              <div className="review-cover-head"><div><strong>封面（必选）</strong><span>未选封面不能保存或通过。</span></div><ImageIcon size={17} /></div>
              {selectedCover && <div className="draft-cover-selected"><img src={selectedCover.localUrl || selectedCover.url} alt={selectedCover.name || selectedCover.mediaId || selectedCover.localId} /><span>{selectedCover.synced || selectedCover.mediaId ? '已同步微信' : '仅本机，写入草稿时同步'}</span></div>}
              {covers.length ? <div className="draft-cover-grid">{covers.map(item => {
                const value = coverRefOf(item);
                return <button type="button" key={item.id || value} className={form.cover === value ? 'selected' : ''} onClick={() => updateField('cover', value)} title={item.name || value}>{(item.localUrl || item.url) ? <img src={item.localUrl || item.url} alt={item.name || value} /> : <ImageIcon size={15} />}</button>;
              })}</div> : <p className="settings-data-note">还没有已有封面，请先上传一张。</p>}
              <label className={`draft-cover-upload ${coverBusy ? 'is-busy' : ''}`}>{coverBusy ? <LoaderCircle size={15} className="spin" /> : <Upload size={15} />}{coverBusy ? '上传中…' : '上传封面到素材库'}<input type="file" accept="image/png,image/jpeg" hidden disabled={coverBusy} onChange={uploadCover} /></label>
            </div>
            <div className="review-actions"><div><button className="button secondary-button" onClick={() => { setEditing(false); setError(''); }} disabled={Boolean(busy)}>取消</button><button className="button primary-button" onClick={saveEdit} disabled={!canSave}>{busy === 'save' ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />}保存修改</button></div></div>
          </div> : <>
            <div className="review-preview-scroll">
              {selected.rationale ? <details className="review-rationale" aria-label="写稿理由">
                <summary className="review-rationale-head">
                  <span className="review-rationale-kicker">选题说明</span>
                  <strong>为什么选这个题</strong>
                  <span className="review-rationale-note">展开</span>
                </summary>
                <div className="review-rationale-body" dangerouslySetInnerHTML={{ __html: rationaleHtml }} />
              </details> : null}
              {needsCoverPicker ? (
                <section className="review-cover-preview is-required">
                  <div className="review-cover-preview-head"><div><strong>封面（必选）</strong><span>选用已有封面或上传新封面后才能通过。</span></div><ImageIcon size={16} /></div>
                  <div className="empty-small">尚未选定封面</div>
                  <div className="review-cover-picker">
                    {covers.length ? <div className="draft-cover-grid">{covers.map(item => {
                      const value = coverRefOf(item);
                      return <button type="button" key={item.id || value} className={article.cover === value ? 'selected' : ''} disabled={Boolean(busy) || coverBusy} onClick={() => assignCover(value)} title={item.name || value}>{(item.localUrl || item.url) ? <img src={item.localUrl || item.url} alt={item.name || value} /> : <ImageIcon size={15} />}</button>;
                    })}</div> : null}
                    <label className={`draft-cover-upload ${coverBusy ? 'is-busy' : ''}`}>{coverBusy ? <LoaderCircle size={15} className="spin" /> : <Upload size={15} />}{coverBusy ? '上传中…' : '上传封面到素材库'}<input type="file" accept="image/png,image/jpeg" hidden disabled={coverBusy || Boolean(busy)} onChange={uploadCover} /></label>
                  </div>
                </section>
              ) : null}
              {selected.status === 'pending' && showCompactCover ? (
                <details className="review-cover-change review-cover-change-bar">
                  <summary>更换封面</summary>
                  <div className="review-cover-picker">
                    {covers.length ? <div className="draft-cover-grid">{covers.map(item => {
                      const value = coverRefOf(item);
                      return <button type="button" key={item.id || value} className={article.cover === value ? 'selected' : ''} disabled={Boolean(busy) || coverBusy} onClick={() => assignCover(value)} title={item.name || value}>{(item.localUrl || item.url) ? <img src={item.localUrl || item.url} alt={item.name || value} /> : <ImageIcon size={15} />}</button>;
                    })}</div> : null}
                    <label className={`draft-cover-upload ${coverBusy ? 'is-busy' : ''}`}>{coverBusy ? <LoaderCircle size={15} className="spin" /> : <Upload size={15} />}{coverBusy ? '上传中…' : '上传封面'}<input type="file" accept="image/png,image/jpeg" hidden disabled={coverBusy || Boolean(busy)} onChange={uploadCover} /></label>
                  </div>
                </details>
              ) : null}
              <article className="review-body" dangerouslySetInnerHTML={{ __html: previewHtml }} />
            </div>
            {selected.status === 'pending' ? <div className="review-actions"><label className="review-note-field"><span>退回原因（可选）</span><input value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="例如：标题需要调整、配图不符合要求" disabled={Boolean(busy)} /></label><div><button className="button secondary-button danger-quiet" onClick={() => setConfirmReject(true)} disabled={Boolean(busy)}><X size={14} />拒绝</button><button className="button secondary-button danger-quiet" onClick={() => setConfirmDelete(true)} disabled={Boolean(busy)}><Trash2 size={14} />删除</button><button className="button primary-button" onClick={approve} disabled={!canApprove} title={!hasAssignedCover ? '请先选定封面' : undefined}>{busy === 'approve' ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}通过并写入微信草稿箱</button></div></div> : <div className="review-result-block"><div className="review-result-toolbar"><p className="review-result-line"><ShieldCheck size={15} /><span>{selected.status === 'uploaded' ? '已入微信草稿箱，可退回或删除。' : `已拒绝${selected.reviewNote ? `：${selected.reviewNote}` : '。'}可退回或删除。`}</span></p><div className="review-actions review-actions-secondary"><div><button className="button secondary-button" onClick={() => setConfirmReopen(true)} disabled={Boolean(busy)}>{busy === 'reopen' ? <LoaderCircle size={14} className="spin" /> : <RotateCcw size={14} />}退回待审核</button><button className="button secondary-button danger-quiet" onClick={() => setConfirmDelete(true)} disabled={Boolean(busy)}>{busy === 'delete' ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}删除</button></div></div></div></div>}
          </>}
        </> : loading ? <div className="empty-small"><LoaderCircle size={17} className="spin" />正在读取投稿…</div> : <div className="empty-state review-empty"><div className="empty-icon"><Eye size={19} /></div><strong>{data.items.length ? '选择一篇投稿' : (filter === 'pending' ? '没有待审核文章' : '这个状态下没有记录')}</strong><span className="review-empty-hint-side">左侧列表点选后，这里显示完整正文。</span><span className="review-empty-hint-picker">{data.items.length ? '从上方选择一篇，这里显示完整正文。' : (filter === 'pending' ? 'Agent 通过 MCP 提交后会先出现在这里。' : '切换上方状态查看其他投稿。')}</span></div>}
      </section>
    </div>
    {confirmReject && <ConfirmDialog title="拒绝这篇投稿？" description={`「${article.title || '无标题'}」会标记为已拒绝，不会写入微信草稿箱。`} confirmLabel="拒绝投稿" busy={busy === 'reject'} onCancel={() => setConfirmReject(false)} onConfirm={reject} />}
    {confirmReopen && <ConfirmDialog title="退回待审核？" description={selected?.status === 'uploaded' ? `「${article.title || '无标题'}」会从「已入微信草稿箱」退回待审核，并尽量删除微信侧对应草稿。` : `「${article.title || '无标题'}」会从「已拒绝」退回待审核，可再次编辑或通过。`} confirmLabel="退回待审核" busy={busy === 'reopen'} onCancel={() => setConfirmReopen(false)} onConfirm={reopen} />}
    {confirmDelete && <ConfirmDialog title="删除这篇投稿？" description={selected?.status === 'uploaded' ? `「${article.title || '无标题'}」会从本系统删除，并尽量同步删除微信草稿箱中的对应草稿。此操作不可撤销。` : `「${article.title || '无标题'}」会从本系统删除，此操作不可撤销。`} confirmLabel="删除投稿" busy={busy === 'delete'} onCancel={() => setConfirmDelete(false)} onConfirm={removeSubmission} />}
  </div>;
}

const collectionPhaseLabels = {
  connecting: '连接采集扫码页',
  navigating: '打开已发表文章',
  loading_list: '加载文章列表',
  reading: '读取文章与指标',
  saving: '写入本地数据',
  complete: '采集完成',
  failed: '采集失败',
};

function CollectionLive({ collection, automation, scopeLabel = '' }) {
  const running = collection?.status === 'running' || automation?.running;
  if (!running) return null;
  const active = collection?.status === 'running' ? collection : null;
  const phase = active?.phase || 'connecting';
  const page = Number(active?.page) || 0;
  const items = Number(active?.items) || 0;
  const saved = Number(active?.saved) || 0;
  const detail = {
    connecting: '正在连接已登录的公众号会话',
    navigating: '正在后台定位文章列表',
    loading_list: '正在等待文章列表加载',
    reading: page ? `正在读取第 ${page} 屏` : '正在读取文章列表',
    saving: `正在保存 ${saved} / ${items} 篇`,
    complete: '采集完成，正在刷新数据',
  }[phase] || (collectionPhaseLabels[phase] ?? '正在采集');
  return <section className="wechat-progress collection-live" role="status" aria-live="polite">
    <div className="wechat-progress-copy">
      <LoaderCircle size={15} className="spin" />
      <strong>{detail}</strong>
      <span>已发现 {items} 篇</span>
      {scopeLabel ? <span className="wechat-progress-scope">范围：{scopeLabel}</span> : null}
    </div>
    <div className="wechat-progress-track"><i /></div>
  </section>;
}

function formatMetricChange(metric) {
  const from = metric?.from == null ? '—' : metric.from;
  const to = metric?.to == null ? '—' : metric.to;
  return `${metric?.label || metric?.field || '指标'}从 ${from} 变为 ${to}`;
}

function SyncPage({ runs, status, progress, busy, error, hasArticles, onRefresh, onOpenAdmin, onSync, onImportCsv, onSaveSchedule, notify }) {
  const automation = status?.automation;
  const collectionRunning = status?.collection?.status === 'running' || automation?.running;
  const last = automation?.lastRun;
  const recentRuns = useMemo(() => (Array.isArray(runs) ? runs : []).slice(0, 10), [runs]);
  const [pageTypeOption, setPageTypeOption] = useState('published');
  const importInputRef = useRef(null);
  const [scheduleValue, setScheduleValue] = useState('60');
  const [scheduleUnit, setScheduleUnit] = useState('minutes');
  const [scheduleDays, setScheduleDays] = useState(3);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [expandedRunId, setExpandedRunId] = useState(null);
  useEffect(() => {
    const minutes = Number(automation?.intervalMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) return;
    if (minutes % 1440 === 0) { setScheduleValue(String(minutes / 1440)); setScheduleUnit('days'); }
    else if (minutes % 60 === 0) { setScheduleValue(String(minutes / 60)); setScheduleUnit('hours'); }
    else { setScheduleValue(String(minutes)); setScheduleUnit('minutes'); }
  }, [automation?.intervalMinutes]);
  useEffect(() => {
    const days = Number(automation?.days);
    if (Number.isInteger(days) && days > 0) setScheduleDays(days);
  }, [automation?.days]);
  const unitFactor = { minutes: 1, hours: 60, days: 1440 }[scheduleUnit] ?? 1;
  const totalMinutes = Math.round(Number(scheduleValue) * unitFactor);
  const validInterval = Number.isFinite(totalMinutes) && totalMinutes >= 5 && totalMinutes <= 10080;
  const validScheduleDays = Number.isInteger(Number(scheduleDays)) && Number(scheduleDays) >= 1 && Number(scheduleDays) <= 3650;
  const loggedIn = Boolean(status?.loggedIn);
  const isFirstCollection = !hasArticles;
  const selectedDays = isFirstCollection ? null : Number(scheduleDays);
  const rangeOptions = { days: selectedDays, limit: null };
  const scopeLabel = isFirstCollection
    ? '首次全量'
    : (validScheduleDays ? `最近 ${selectedDays} 天` : '范围无效');
  const invalidManualRange = !isFirstCollection && !validScheduleDays;
  const progressLabel = {
    connecting: '正在连接已登录的公众号会话', navigating: '正在后台定位文章列表', loading_list: '正在等待文章列表加载',
    reading: `正在读取第 ${progress?.page ?? 0} 屏`, saving: `正在保存 ${progress?.saved ?? 0} / ${progress?.items ?? 0} 篇`, complete: '采集完成，正在刷新数据',
  }[progress?.phase] || '正在导入文件';
  const saveSchedule = async () => {
    if (!validInterval) { setScheduleError('间隔需在 5 分钟到 7 天之间'); return; }
    if (!validScheduleDays) { setScheduleError('采集天数需在 1 到 3650 之间'); return; }
    setSavingSchedule(true); setScheduleError('');
    try {
      const saved = await onSaveSchedule({ intervalMinutes: totalMinutes, days: Number(scheduleDays) });
      notify?.(`采集范围已改为最近 ${saved.days ?? scheduleDays} 天 · 每 ${formatInterval(saved.intervalMinutes)}`);
    } catch (saveError) { setScheduleError(saveError.message); }
    finally { setSavingSchedule(false); }
  };
  const collectErrorText = error ? formatCollectError(error) : '';
  const browserMissing = collectErrorText.includes('采集浏览器未安装');
  return <div className="sync-page">
    <section className="settings-section sync-card sync-collect-schedule" aria-label="采集范围与定时">
      <div className="settings-heading">
        <div>
          <h2>采集范围与定时</h2>
        </div>
        <div className="sync-card-status"><span className={`account-state ${automation?.enabled ? 'is-connected' : ''} ${collectionRunning ? 'is-running' : ''}`}><i />{automation?.enabled ? (collectionRunning ? '采集中' : '定时已开') : '定时未开'}</span><span className="sync-schedule-meta">下次 {automation?.nextRunAt ? formatDate(automation.nextRunAt) : '—'}</span></div>
      </div>
      <div className="sync-schedule-bar">
        <label className="collection-bar-field sync-page-type-field">
          <span>类型</span>
          <select className="wechat-page-type" aria-label="采集内容类型" value={pageTypeOption} onChange={event => setPageTypeOption(event.target.value)} disabled={!status.supported || busy}>
            <option value="published">已发表文章</option>
            <option value="">自动识别</option>
          </select>
        </label>
        <div className="schedule-editor-controls sync-schedule-controls">
          <span>最近</span>
          <input aria-label="采集天数" type="number" min="1" max="3650" step="1" value={scheduleDays} disabled={savingSchedule || busy || isFirstCollection} onChange={event => setScheduleDays(Math.max(1, Math.min(3650, Number(event.target.value) || 1)))} />
          <span>天 · 每</span>
          <input aria-label="采集间隔" type="number" min="1" step="1" value={scheduleValue} disabled={savingSchedule} onChange={event => setScheduleValue(event.target.value)} />
          <select aria-label="间隔单位" value={scheduleUnit} disabled={savingSchedule} onChange={event => setScheduleUnit(event.target.value)}><option value="minutes">分钟</option><option value="hours">小时</option><option value="days">天</option></select>
          <button className="button secondary-button" onClick={saveSchedule} disabled={savingSchedule || !validInterval || !validScheduleDays}>{savingSchedule ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}保存</button>
        </div>
        <div className="wechat-toolbar-actions sync-actions">
          <button className="button secondary-button" onClick={onRefresh} disabled={busy}><RefreshCw size={14} />刷新</button>
          <button className="button secondary-button" onClick={() => importInputRef.current?.click()} disabled={busy}><Upload size={14} />导入</button>
          <input ref={importInputRef} type="file" accept=".csv,.xlsx,.xls" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onImportCsv(file, pageTypeOption, rangeOptions); }} />
          <button className="button primary-button" onClick={() => onSync(pageTypeOption, rangeOptions)} disabled={!status.supported || busy || !loggedIn || invalidManualRange}>{busy ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}{hasArticles ? '更新数据' : '开始采集'}</button>
        </div>
      </div>
      {!loggedIn && <div className="sync-login-hint"><CircleHelp size={14} /><span>需先扫码登录后再采集</span><button type="button" className="text-action" onClick={onOpenAdmin}>去扫码登录<ChevronRight size={14} /></button></div>}
    </section>
    {(collectionRunning || (busy && progress)) ? <CollectionLive collection={status?.collection?.status === 'running' ? status.collection : { status: 'running', ...(progress || {}) }} automation={automation} scopeLabel={scopeLabel} /> : busy ? <section className="wechat-progress"><div className="wechat-progress-copy"><LoaderCircle size={15} className="spin" /><strong>{progressLabel}</strong><span className="wechat-progress-scope">范围：{scopeLabel}</span></div><div className="wechat-progress-track"><i /></div></section> : null}
    {error && !browserMissing && <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{formatCollectError(error)}</span></div>}
    {scheduleError && <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{scheduleError}</span></div>}
    {last?.error && !error && !browserMissing && <p className="settings-data-note">最近失败：{formatCollectError(last.error)}</p>}
    <div className="sync-page-body">
      {browserMissing ? <div className="empty-state"><div className="empty-icon"><CircleHelp size={19} /></div><strong>采集浏览器未安装</strong><span>请在本机运行 npx playwright install chromium 后重试，安装后即可查看采集记录。</span></div> : recentRuns.length ? <div className="sync-run-table">
        <div className="sync-run-head"><span>时间</span><span>页面</span><span>状态</span><span className="sync-run-metric">发现</span><span className="sync-run-metric">新增</span><span className="sync-run-metric" title="指标有变化的文章数">更新</span><span className="sync-run-expand-col" aria-hidden="true" /></div>
        {recentRuns.map(run => {
          const changes = Array.isArray(run.changes) ? run.changes : [];
          const open = expandedRunId === run.id;
          return <div className={`sync-run-block ${open ? 'is-open' : ''}`} key={run.id}>
            <button type="button" className="sync-run-row" onClick={() => setExpandedRunId(open ? null : run.id)} aria-expanded={open}>
              <span>{formatDate(run.capturedAt ?? run.createdAt)}</span>
              <span>{run.sourcePageTitle || pageTypeLabel(run.pageType)}</span>
              <span className={`sync-status ${run.status}`}>{run.status === 'succeeded' ? '完成' : run.status === 'partial' ? '部分完成' : '失败'}</span>
              <span className="sync-run-metric">{run.itemCount ?? 0}</span>
              <span className="sync-run-metric">{run.insertedCount ?? 0}</span>
              <span className="sync-run-metric">{run.updatedCount ?? 0}</span>
              <span className="sync-run-expand-col">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
            </button>
            {open ? <div className="sync-run-details">
              {changes.length ? <ul className="sync-change-list">{changes.map((change, index) => <li key={`${run.id}-${change.contentId || index}`}>
                <div className="sync-change-title"><strong>{change.title || '未命名文章'}</strong><span>{change.action === 'inserted' ? '新增' : '更新'}</span></div>
                <div className="sync-change-metrics">{(change.metrics || []).map(metric => <span key={`${change.contentId}-${metric.field}`}>{formatMetricChange(metric)}</span>)}</div>
              </li>)}</ul> : <p className="settings-data-note">{(run.updatedCount || run.insertedCount) && !Object.prototype.hasOwnProperty.call(run, 'changes') ? '升级前的记录未保存明细，重新采集后可见。' : '本次没有文章指标变化（发现的文章已刷新采集时间）。'}</p>}
            </div> : null}
          </div>;
        })}
      </div> : <div className="empty-state"><div className="empty-icon"><Activity size={19} /></div><strong>还没有采集记录</strong><span>完成扫码登录后在此开始采集，或导入 CSV/XLSX。</span></div>}
      <details className="settings-section sync-notes-disclosure"><summary><span>采集口径说明</span><ChevronDown size={15} /></summary><ul className="data-notes"><li>同一账号、同一文章按规范化链接识别；已有文章原位更新，历史快照保留。</li><li>「更新」只统计阅读量等指标真正变化的文章，与展开明细一致；仅刷新采集时间不计入。</li><li>本次没读取到的字段与指标保留原值，较旧的导入不会覆盖较新的数据。</li><li>不保存 Cookie、原始 HTML 或后台 token；只保存标题、链接、时间与统计指标。</li><li>微信后台统计有更新延迟，采集结果不等于实时数据。</li><li>点击采集记录可展开查看每篇文章的指标变化明细。</li></ul></details>
    </div>
  </div>;
}

function WechatCredentialSection({ notify }) {
  const [status, setStatus] = useState(null);
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/settings/wechat-credentials')
      .then(data => { setStatus(data); setAppId(data.appId ?? ''); })
      .catch(err => setError(err.message));
  }, []);
  const save = async () => {
    setSaving(true); setError('');
    try {
      const saved = await api('/settings/wechat-credentials', { method: 'POST', body: { appId, appSecret } });
      setStatus(saved);
      setAppSecret('');
      notify?.('公众号接口配置已保存');
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  };
  return <section className="settings-section">
    <div className="settings-heading"><div><h2>公众号接口</h2><p>写入草稿、同步封面与正文图片时需要。</p></div><span className={`account-state ${status?.configured ? 'is-connected' : 'is-idle'}`}><i />{status?.configured ? '已配置' : '未配置'}</span></div>
    {error ? <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div> : <>
      <div className="form-grid">
        <label className="form-field"><span>AppID</span><input value={appId} autoComplete="off" disabled={saving} onChange={event => setAppId(event.target.value)} placeholder="公众号 AppID" /></label>
        <label className="form-field"><span>AppSecret</span><input type="password" value={appSecret} autoComplete="new-password" disabled={saving} onChange={event => setAppSecret(event.target.value)} placeholder={status?.hasSecret ? '已保存，留空保持不变' : '公众号 AppSecret'} /></label>
      </div>
      <div className="settings-save"><span>AppSecret 只保存在本机，不进迁移包。</span><button className="button primary-button" onClick={save} disabled={saving || !appId.trim()}>{saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}保存接口配置</button></div>
    </>}
  </section>;
}

function isCoverMediaSource(source) {
  return String(source || '').includes('封面');
}

function formatBytes(size) {
  const bytes = Number(size) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function MediaPage({ notify }) {
  const [tab, setTab] = useState('covers');
  const [tabTouched, setTabTouched] = useState(false);
  const [covers, setCovers] = useState([]);
  const [defaultMediaId, setDefaultMediaId] = useState('');
  const [bodyItems, setBodyItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState('');
  const [draft, setDraft] = useState({ name: '', caption: '' });
  const [previewIndex, setPreviewIndex] = useState(-1);
  const editing = bodyItems.find(item => item.id === editingId) || null;
  const showingCovers = tab === 'covers';

  const refreshCovers = async () => {
    const data = await api('/wechat/covers');
    setCovers(data.items ?? []);
    setDefaultMediaId(data.defaultMediaId ?? '');
    return data;
  };

  const refreshBody = async () => {
    const data = await api('/media');
    const visible = (data.items ?? []).filter(item => !isCoverMediaSource(item.source));
    setBodyItems(visible);
    setEditingId(current => (current && visible.some(item => item.id === current) ? current : ''));
    return visible;
  };

  const refreshAll = async () => {
    const [coverData, body] = await Promise.all([refreshCovers(), refreshBody()]);
    return { covers: coverData.items ?? [], body };
  };

  useEffect(() => {
    let stopped = false;
    setLoading(true);
    refreshAll()
      .then(({ covers: coverItems, body }) => {
        if (stopped || tabTouched) return;
        if (!(coverItems.length) && body.length) setTab('body');
      })
      .catch(err => { if (!stopped) setError(err.message); })
      .finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; };
  }, []);

  useEffect(() => {
    if (!editing) {
      setDraft({ name: '', caption: '' });
      return;
    }
    setDraft({ name: editing.name || '', caption: editing.caption || '' });
  }, [editingId, editing?.name, editing?.caption, editing?.updatedAt]);

  const uploadCover = async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy('upload'); setError('');
    try {
      const response = await fetch(resolveApiUrl(`/api/wechat/cover?name=${encodeURIComponent(file.name)}`), {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream', ...authHeaders() },
        body: file,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '封面上传失败');
      await refreshAll();
      notify?.(result.warning || '封面已保存');
    } catch (err) {
      setError(err.message);
      notify?.(err.message, 'error');
    } finally {
      setBusy('');
      event.target.value = '';
    }
  };

  const uploadBody = async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy('upload'); setError('');
    try {
      const response = await fetch(resolveApiUrl(`/api/media?name=${encodeURIComponent(file.name)}`), {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream', ...authHeaders() },
        body: file,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '图片上传失败');
      await refreshBody();
      setEditingId(result.id);
      notify?.('图片已上传');
    } catch (err) {
      setError(err.message);
      notify?.(err.message, 'error');
    } finally {
      setBusy('');
      event.target.value = '';
    }
  };

  const setDefaultCover = async item => {
    const key = item.id || item.localId || item.mediaId;
    setBusy(key); setError('');
    try {
      const data = await api('/wechat/covers/default', { method: 'PUT', body: { id: key } });
      setDefaultMediaId(data.defaultMediaId ?? '');
      notify?.('默认封面已更新');
    } catch (err) {
      setError(err.message);
      notify?.(err.message, 'error');
    } finally { setBusy(''); }
  };

  const removeCover = async item => {
    const key = item.id || item.localId || item.mediaId;
    setBusy(`del-${key}`); setError('');
    try {
      const data = await api(`/wechat/covers/${encodeURIComponent(key)}`, { method: 'DELETE' });
      setCovers(data.items ?? []);
      setDefaultMediaId(data.defaultMediaId ?? '');
      await refreshBody();
      notify?.('封面已删除');
    } catch (err) {
      setError(err.message);
      notify?.(err.message, 'error');
    } finally { setBusy(''); }
  };

  const saveMeta = async item => {
    if (!item) return;
    setBusy(`save-${item.id}`); setError('');
    try {
      const updated = await api(`/media/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: { name: draft.name, caption: draft.caption },
      });
      setBodyItems(current => current.map(row => (row.id === updated.id ? { ...row, ...updated } : row)));
      setEditingId('');
      notify?.('素材信息已保存');
    } catch (err) {
      setError(err.message);
      notify?.(err.message, 'error');
    } finally { setBusy(''); }
  };

  const removeBody = async item => {
    if (!item) return;
    setBusy(`delete-${item.id}`); setError('');
    try {
      await api(`/media/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      setBodyItems(current => current.filter(row => row.id !== item.id));
      if (editingId === item.id) setEditingId('');
      notify?.('素材已删除');
    } catch (err) {
      setError(err.message);
      notify?.(err.message, 'error');
    } finally { setBusy(''); }
  };

  const copyMarkdown = async item => {
    if (!item) return;
    const text = `![${item.caption || item.name || '图片'}](${item.url})`;
    try {
      await navigator.clipboard.writeText(text);
      notify?.('Markdown 已复制');
    } catch {
      notify?.('复制失败，请手动复制地址', 'error');
    }
  };

  const isDefaultCover = item => {
    const key = defaultMediaId;
    return Boolean(key) && (item.mediaId === key || item.localId === key || item.id === key);
  };

  const uploadBusy = busy === 'upload';
  const list = showingCovers ? covers : bodyItems;
  const previewItems = useMemo(() => list.map(item => ({
    key: item.id || item.localId || item.mediaId,
    url: item.localUrl || item.url || '',
    name: item.name || (showingCovers ? '未命名封面' : '未命名图片'),
    meta: showingCovers
      ? `${item.mediaId ? '已同步微信' : '仅本机'}${isDefaultCover(item) ? ' · 默认' : ''}`
      : formatBytes(item.size),
  })), [list, showingCovers, defaultMediaId]);
  const preview = previewIndex >= 0 ? previewItems[previewIndex] : null;
  const [lightboxHover, setLightboxHover] = useState(false);

  useEffect(() => {
    if (!preview) {
      setLightboxHover(false);
      return undefined;
    }
    const onKey = event => {
      if (event.key === 'Escape') setPreviewIndex(-1);
      if (event.key === 'ArrowLeft') setPreviewIndex(current => (current > 0 ? current - 1 : previewItems.length - 1));
      if (event.key === 'ArrowRight') setPreviewIndex(current => (current >= 0 && current < previewItems.length - 1 ? current + 1 : 0));
    };
    window.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [preview, previewItems.length]);

  useEffect(() => {
    setPreviewIndex(-1);
    setLightboxHover(false);
  }, [tab]);

  const openPreview = index => {
    if (index < 0 || index >= previewItems.length || !previewItems[index]?.url) return;
    setLightboxHover(false);
    setPreviewIndex(index);
  };

  return <div className="wechat-page media-page">
    <div className="media-toolbar articles-control-bar" aria-label="素材类型">
      <div className="collection-bar-field">
        <span>类型</span>
        <div className="wechat-range-control" role="tablist" aria-label="素材类型">
          <button type="button" role="tab" className={showingCovers ? 'selected' : ''} aria-selected={showingCovers} onClick={() => { setTabTouched(true); setTab('covers'); }}>封面<span className="media-tab-count">{covers.length}</span></button>
          <button type="button" role="tab" className={!showingCovers ? 'selected' : ''} aria-selected={!showingCovers} onClick={() => { setTabTouched(true); setTab('body'); }}>正文<span className="media-tab-count">{bodyItems.length}</span></button>
        </div>
      </div>
      <span className="media-toolbar-hint">{showingCovers ? '点击图片可放大预览；可设默认封面' : '点击图片放大；复制 Markdown 插入正文'}</span>
      <div className="wechat-toolbar-actions">
        <button type="button" className="button secondary-button" disabled={loading || Boolean(busy)} onClick={() => { setLoading(true); refreshAll().catch(err => setError(err.message)).finally(() => setLoading(false)); }}><RefreshCw size={14} />刷新</button>
        <label className={`button primary-button cover-upload-button ${uploadBusy ? 'is-busy' : ''}`}>
          {uploadBusy ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />}
          {uploadBusy ? '上传中…' : (showingCovers ? '上传封面' : '上传图片')}
          <input type="file" accept="image/png,image/jpeg" hidden disabled={Boolean(busy)} onChange={showingCovers ? uploadCover : uploadBody} />
        </label>
      </div>
    </div>
    {error && <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div>}
    <div className="media-page-stack">
      {loading ? <div className="empty-small"><LoaderCircle size={16} className="spin" />正在读取素材…</div>
        : list.length ? <div className={`media-gallery ${showingCovers ? 'is-covers' : 'is-body'}`} aria-label={showingCovers ? '封面列表' : '正文图片列表'}>
          {showingCovers ? covers.map((item, index) => {
            const key = item.id || item.localId || item.mediaId;
            const synced = Boolean(item.mediaId);
            const isDefault = isDefaultCover(item);
            const previewSrc = item.localUrl || item.url;
            return <article key={key} className={`media-gallery-tile ${isDefault ? 'is-default' : ''}`}>
              <div className="media-gallery-frame">
                <button type="button" className="media-gallery-thumb" disabled={!previewSrc} onClick={() => openPreview(index)} aria-label={`预览 ${item.name || '封面'}`}>
                  {previewSrc ? <img src={previewSrc} alt={item.name || '封面'} /> : <ImageIcon size={22} />}
                  {isDefault ? <em className="media-gallery-badge">默认</em> : null}
                  {previewSrc ? <span className="media-gallery-zoom" aria-hidden="true"><Eye size={14} /></span> : null}
                </button>
                <div className="media-gallery-actions">
                  <button type="button" className="media-gallery-action" disabled={Boolean(busy) || isDefault} onClick={() => setDefaultCover(item)} title="设为默认">{busy === key ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}</button>
                  <button type="button" className="media-gallery-action is-danger" disabled={Boolean(busy)} onClick={() => removeCover(item)} title="删除">{busy === `del-${key}` ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}</button>
                </div>
              </div>
              <div className="media-gallery-meta">
                <strong>{item.name || '未命名封面'}</strong>
                <small>{synced ? '已同步微信' : '仅本机'}{isDefault ? ' · 默认' : ''}</small>
              </div>
            </article>;
          }) : bodyItems.map((item, index) => {
            const isEditing = editingId === item.id;
            const tileBusy = busy === `save-${item.id}` || busy === `delete-${item.id}`;
            return <article key={item.id} className={`media-gallery-tile ${isEditing ? 'is-editing' : ''}`}>
              <div className="media-gallery-frame">
                <button type="button" className="media-gallery-thumb" onClick={() => openPreview(index)} aria-label={`预览 ${item.name || '图片'}`}>
                  <img src={item.url} alt={item.name || '图片'} />
                  <span className="media-gallery-zoom" aria-hidden="true"><Eye size={14} /></span>
                </button>
                {!isEditing && <div className="media-gallery-actions">
                  <button type="button" className="media-gallery-action" disabled={Boolean(busy)} onClick={() => copyMarkdown(item)} title="复制 Markdown"><Copy size={14} /></button>
                  <button type="button" className="media-gallery-action" disabled={Boolean(busy)} onClick={() => { setEditingId(item.id); setDraft({ name: item.name || '', caption: item.caption || '' }); }} title="改名称与图注"><Pencil size={14} /></button>
                  <button type="button" className="media-gallery-action is-danger" disabled={Boolean(busy)} onClick={() => removeBody(item)} title="删除">{busy === `delete-${item.id}` ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}</button>
                </div>}
              </div>
              {isEditing ? <div className="media-gallery-editor">
                <input value={draft.name} maxLength={100} aria-label="素材名称" placeholder="素材名称" onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} />
                <input value={draft.caption} maxLength={300} aria-label="图注" placeholder="图注（可选）" onChange={event => setDraft(current => ({ ...current, caption: event.target.value }))} />
                <div className="media-gallery-editor-actions">
                  <button type="button" className="button primary-button" disabled={tileBusy} onClick={() => saveMeta(item)}>{busy === `save-${item.id}` ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />}保存</button>
                  <button type="button" className="button secondary-button" disabled={tileBusy} onClick={() => setEditingId('')}>取消</button>
                </div>
              </div> : <div className="media-gallery-meta">
                <strong>{item.name || '未命名图片'}</strong>
                <small>{formatBytes(item.size)}</small>
              </div>}
            </article>;
          })}
        </div>
          : <div className="empty-state media-body-empty">
            <div className="empty-icon"><ImageIcon size={22} /></div>
            <strong>{showingCovers ? '还没有封面' : '还没有正文图片'}</strong>
            <span>{showingCovers ? '上传后可在待审核页直接选用。' : '上传 PNG/JPEG 后可插入待审核正文。'}</span>
            <label className={`button primary-button cover-upload-button media-empty-upload ${uploadBusy ? 'is-busy' : ''}`}>
              {uploadBusy ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />}
              {uploadBusy ? '上传中…' : (showingCovers ? '上传封面' : '上传图片')}
              <input type="file" accept="image/png,image/jpeg" hidden disabled={Boolean(busy)} onChange={showingCovers ? uploadCover : uploadBody} />
            </label>
          </div>}
    </div>
    {preview && <div className="media-lightbox" role="dialog" aria-modal="true" aria-label="图片预览" onMouseDown={event => { if (event.target === event.currentTarget) setPreviewIndex(-1); }}>
      <div className="media-lightbox-panel">
        <div className="media-lightbox-toolbar">
          <div className="media-lightbox-copy">
            <strong>{preview.name}</strong>
            <span>{preview.meta}{previewItems.length > 1 ? ` · ${previewIndex + 1}/${previewItems.length}` : ''}</span>
          </div>
          <div className="media-lightbox-tools">
            <button type="button" className="icon-button" aria-label="关闭预览" onClick={() => setPreviewIndex(-1)}><X size={18} /></button>
          </div>
        </div>
        <div
          className={`media-lightbox-stage${lightboxHover ? ' is-hover' : ''}`}
          onMouseEnter={() => setLightboxHover(true)}
          onMouseLeave={() => setLightboxHover(false)}
        >
          {previewItems.length > 1 && <>
            <button
              type="button"
              className="media-lightbox-nav media-lightbox-nav-prev"
              aria-label="上一张"
              onClick={() => setPreviewIndex(current => (current > 0 ? current - 1 : previewItems.length - 1))}
            ><ChevronLeft size={22} /></button>
            <button
              type="button"
              className="media-lightbox-nav media-lightbox-nav-next"
              aria-label="下一张"
              onClick={() => setPreviewIndex(current => (current < previewItems.length - 1 ? current + 1 : 0))}
            ><ChevronRight size={22} /></button>
          </>}
          <div className="media-lightbox-frame">
            <img src={preview.url} alt={preview.name} />
          </div>
        </div>
      </div>
    </div>}
  </div>;
}

function MigrationSection({ notify }) {
  const [file, setFile] = useState(null);
  const [importing, setImporting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const runImport = async () => {
    if (!file) return;
    setConfirming(false);
    setImporting(true);
    setError('');
    setResult(null);
    try {
      const response = await fetch(resolveApiUrl('/api/migration/import'), {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/zip', ...authHeaders() },
        body: file,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '迁移包导入失败');
      setResult(data);
      notify?.('迁移包已导入，刷新页面后使用新数据');
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  };
  return <section className="settings-section migration-section">
    <div className="settings-heading"><div><h2>数据迁移</h2><p>换机时带走文章、指标、待审核、图片与写稿进化记忆；导入会覆盖当前库。</p></div><DatabaseBackup size={17} /></div>
    <div className="migration-actions">
      <a className="button secondary-button" href="/api/migration/export" download><Download size={14} />导出迁移包</a>
      <label className={`button secondary-button migration-file-button ${importing ? 'is-busy' : ''}`}>{importing ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />}{file ? '重新选择' : '选择迁移包'}<input type="file" accept=".zip,application/zip" hidden disabled={importing} onChange={event => { setFile(event.target.files?.[0] ?? null); setResult(null); setError(''); event.target.value = ''; }} /></label>
    </div>
    <div className="migration-file-row">
      <span className="migration-file-name">{file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB` : '尚未选择文件'}</span>
      <button
        className={`button ${file ? 'danger-button' : 'secondary-button'}`}
        onClick={() => setConfirming(true)}
        disabled={!file || importing}
      >{importing ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />}导入并覆盖</button>
    </div>
    <details className="settings-advanced migration-scope-disclosure">
      <summary><span>迁移范围说明</span><ChevronDown size={15} /></summary>
      <div className="migration-scope">
        <div><strong>会迁移</strong><ul><li>文章、阅读指标与历史快照</li><li>采集记录、待审核与草稿</li><li>封面、正文图片、账号设置与日志</li><li>写稿进化记忆（<code>article-evolution</code>）</li></ul></div>
        <div><strong>不会迁移</strong><ul><li><code>.env</code>、访问密码与公众号密钥</li><li>采集扫码登录态</li><li>仓库内 <code>skills/</code> 约定（随版本更新，经 MCP 读取）</li></ul></div>
      </div>
      <p className="settings-data-note">导入前自动备份到 <code>data/.migration-backups</code>；完成后刷新页面并重新扫码。</p>
    </details>
    {error && <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div>}
    {result && <div className="draft-success"><Check size={16} /><div><strong>迁移完成</strong><span>已导入 {result.manifest?.counts?.wechatContents ?? 0} 篇内容、{result.manifest?.counts?.mediaFiles ?? 0} 个素材{result.manifest?.counts?.evolutionFiles != null ? `、${result.manifest.counts.evolutionFiles} 个进化记忆文件` : ''}；备份在 {result.backupPath}</span></div><button className="button secondary-button" onClick={() => window.location.reload()}>刷新页面</button></div>}
    {confirming && <ConfirmDialog title="用迁移包覆盖当前数据？" description="当前 SQLite、文章素材与写稿进化记忆会被迁移包替换。导入前会自动备份，但新数据会立即生效。" confirmLabel="导入并覆盖" busy={importing} onCancel={() => setConfirming(false)} onConfirm={runImport} />}
  </section>;
}

function AccessPasswordSection({ notify, onAuthChange }) {
  const [status, setStatus] = useState(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const refresh = () => api('/auth/password')
    .then(data => setStatus(data))
    .catch(err => setError(err.message));
  useEffect(() => { refresh(); }, []);
  const save = async () => {
    if (password && password !== confirm) {
      setError('两次输入的新密码不一致');
      return;
    }
    setBusy('save'); setError('');
    try {
      const data = await api('/auth/password', {
        method: 'PUT',
        body: { currentPassword, password },
      });
      setStatus(data);
      setCurrentPassword('');
      setPassword('');
      setConfirm('');
      notify?.(data.hasPassword ? '访问密码已保存' : '已关闭访问密码');
      if (data.mcpNote) notify?.(data.mcpNote);
      onAuthChange?.(data);
    } catch (err) {
      setError(err.message);
      notify?.(err.message, 'error');
    } finally {
      setBusy('');
    }
  };
  const logout = async () => {
    setBusy('logout'); setError('');
    try {
      const data = await api('/auth/logout', { method: 'POST', body: {} });
      clearSessionToken();
      notify?.('已退出访问');
      onAuthChange?.({ ...data, authenticated: false, authRequired: Boolean(data.hasPassword) });
    } catch (err) {
      setError(err.message);
      notify?.(err.message, 'error');
    } finally {
      setBusy('');
    }
  };
  return <section className="settings-section">
    <div className="settings-heading">
      <div><h2>访问密码</h2><p>登录页校验；至少 8 位，本机哈希保存，不进迁移包。</p></div>
      <span className={`account-state ${status?.hasPassword ? 'is-connected' : 'is-idle'}`}><i />{status?.hasPassword ? '已启用' : '未启用'}</span>
    </div>
    {error && <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div>}
    <div className="form-grid">
      {status?.hasPassword && <label className="form-field"><span>当前密码</span><input type="password" value={currentPassword} autoComplete="current-password" disabled={Boolean(busy)} onChange={event => setCurrentPassword(event.target.value)} placeholder="验证身份后才能修改" /></label>}
      <label className="form-field"><span>{status?.hasPassword ? '新密码' : '设置密码'}</span><input type="password" value={password} autoComplete="new-password" disabled={Boolean(busy)} onChange={event => setPassword(event.target.value)} placeholder={status?.hasPassword ? '至少 8 位；留空则关闭密码' : '至少 8 位'} /></label>
      <label className="form-field"><span>确认新密码</span><input type="password" value={confirm} autoComplete="new-password" disabled={Boolean(busy)} onChange={event => setConfirm(event.target.value)} placeholder="再输入一次" /></label>
    </div>
    <div className="settings-save">
      <span>{status?.source === 'env' ? '当前来自 APP_PASSWORD；保存后改由本机哈希接管。' : '不会回显明文。'}</span>
      <div className="settings-save-actions">
        {status?.hasPassword && <button type="button" className="button secondary-button" onClick={logout} disabled={Boolean(busy)}>{busy === 'logout' ? <LoaderCircle size={15} className="spin" /> : <LogOut size={15} />}退出访问</button>}
        <button
          type="button"
          className="button primary-button"
          onClick={save}
          disabled={
            Boolean(busy)
            || (status?.hasPassword && !currentPassword)
            || (!status?.hasPassword && !password)
            || (Boolean(password) && password.length < 8)
            || (Boolean(password) && password !== confirm)
          }
        >
          {busy === 'save' ? <LoaderCircle size={15} className="spin" /> : <Save size={15} />}
          {password ? '保存访问密码' : (status?.hasPassword ? '关闭访问密码' : '保存访问密码')}
        </button>
      </div>
    </div>
  </section>;
}

function formatMetric(value) {
  if (value == null || value === '') return '—';
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : String(value);
}

function formatEvolutionTime(value, fallback = '—', { compact = false } = {}) {
  if (!value) return fallback;
  const text = String(value).trim();
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return text;
  return new Date(parsed).toLocaleString('zh-CN', compact
    ? { hour12: false, timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { hour12: false, timeZone: 'Asia/Shanghai' });
}

function evolutionRoundStamp(markdown) {
  const heading = String(markdown).split('\n', 1)[0].replace(/^##\s+/, '');
  const match = heading.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (!match) return null;
  const parsed = Date.parse(`${match[1]}T${match[2]}:00+08:00`);
  return Number.isFinite(parsed) ? parsed : null;
}

function evolutionRounds(markdown) {
  const text = String(markdown || '').trim();
  if (!text) return [];
  return text.split(/\n(?=## )/)
    .map(part => part.trim())
    .filter(Boolean)
    .map((part, index) => ({ part, index, stamp: evolutionRoundStamp(part) }))
    .sort((left, right) => (right.stamp ?? right.index) - (left.stamp ?? left.index))
    .map(item => item.part);
}

const RULE_SOURCE = { human: '人工', rejection: '拒稿', repeated: '连续出现' };
const RULE_STATUS = { active: '生效', disabled: '停用', proposed: '待确认' };
const HYPOTHESIS_DIMENSION = { topic: '选题', framework: '框架', angle: '角度', opening: '开篇', ending: '结尾', titleStyle: '标题句式', visual: '配图', emphasis: '强调', wording: '措辞' };
const HYPOTHESIS_STATUS = { pending: '待验证', supported: '已验证', rejected: '已否定' };
const FEATURE_DIMENSION_LABELS = [['topic', '选题'], ['angle', '角度'], ['framework', '框架'], ['opening', '开篇'], ['ending', '结尾'], ['titleStyle', '标题句式'], ['visual', '配图'], ['emphasis', '强调']];
const PREDICTION_STATUS = { pending: '待验证', confirmed: '命中', missed: '未中' };
const DECISION_ACTION_LABEL = { auto_active: '自动生效', proposed: '提议待确认', confirmed: '人工确认', override: '人工撤回' };
const DECISION_TYPE_LABEL = { rule: '全局记忆', hypothesis: '假设', feature: '特征' };

function EvolutionMemoryPage({ notify, active = true }) {
  const [memory, setMemory] = useState(null);
  const [tab, setTab] = useState('published');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [ruleText, setRuleText] = useState('');
  const [ruleBusy, setRuleBusy] = useState(false);
  const [rejected, setRejected] = useState([]);
  const bodyRef = useRef(null);
  const wasActiveRef = useRef(active);

  const load = async ({ silent = false } = {}) => {
    if (!silent) { setLoading(true); setError(''); }
    try {
      const data = await api('/wechat/evolution');
      setMemory(data);
      return data;
    } catch (err) {
      if (!silent) setError(err.message);
      throw err;
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => { load().catch(() => {}); }, []);
  useEffect(() => { bodyRef.current?.scrollTo?.(0, 0); }, [tab]);
  useEffect(() => {
    if (tab !== 'rules') return undefined;
    let stopped = false;
    api('/wechat/submissions?status=rejected&limit=5')
      .then(data => { if (!stopped) setRejected(data.items || []); })
      .catch(() => { if (!stopped) setRejected([]); });
    return () => { stopped = true; };
  }, [tab]);

  const published = memory?.publishedRecent ?? null;
  const items = published?.items ?? [];
  const rules = memory?.standingRules ?? [];
  const cohorts = memory?.cohorts ?? null;
  const hypotheses = memory?.hypotheses ?? [];
  const predictions = memory?.predictions ?? [];
  const predictionSummary = memory?.predictionSummary ?? { pendingCount: 0, suggestedCount: 0, confirmedCount: 0, missedCount: 0 };
  const decisions = memory?.decisions ?? [];
  const aiSuggestions = memory?.aiSuggestions ?? { pendingCount: 0, suggestedCount: 0, suggestedSupported: 0, suggestedRejected: 0 };
  const features = memory?.features ?? [];
  const analysisMarkdown = memory?.latestAnalysis || '';
  const logMarkdown = memory?.evolutionLog || '';
  const analysisHtml = useMemo(() => renderMarkdownHtml(analysisMarkdown), [analysisMarkdown]);
  const logRounds = useMemo(() => evolutionRounds(logMarkdown).map(markdown => ({
    markdown,
    html: renderMarkdownHtml(markdown),
  })), [logMarkdown]);
  const logLimit = memory?.evolutionLogLimit || 12;
  const baseline = published?.baseline ?? {};
  const copy = async (text, label) => {
    try { await navigator.clipboard.writeText(text); notify?.(`${label}已复制`); }
    catch { notify?.('复制失败，请手动选择文本', 'error'); }
  };
  const emptyAll = !loading && !error && !published && !rules.length && !analysisMarkdown && !logMarkdown;
  const activeAiDecisions = decisions.filter(d => d.actor === 'ai' && !d.overridden).length;
  const tabs = [
    { id: 'published', label: '近作快照', count: items.length || null },
    { id: 'cohorts', label: '选题/框架' },
    { id: 'hypotheses', label: '假设台账', count: hypotheses.length || null },
    { id: 'predictions', label: '写前预测', count: predictions.length || null },
    { id: 'rules', label: '全局记忆', count: rules.filter(rule => rule.status === 'active').length || null },
    { id: 'decisions', label: 'AI 决策', count: activeAiDecisions || null },
    { id: 'analysis', label: '本轮复盘' },
    { id: 'log', label: '措辞观察' },
  ];
  const copyLabel = tab === 'analysis' || tab === 'log' ? '复制 Markdown' : '复制 JSON';
  const copyPayload = tab === 'published'
    ? (published ? JSON.stringify(published, null, 2) : '')
    : tab === 'cohorts'
      ? (cohorts ? JSON.stringify(cohorts, null, 2) : '')
      : tab === 'hypotheses'
        ? (hypotheses.length ? JSON.stringify(hypotheses, null, 2) : '')
        : tab === 'predictions'
          ? (predictions.length ? JSON.stringify(predictions, null, 2) : '')
        : tab === 'rules'
          ? (rules.length ? JSON.stringify(rules, null, 2) : '')
          : tab === 'decisions'
            ? (decisions.length ? JSON.stringify(decisions, null, 2) : '')
            : (tab === 'analysis' ? analysisMarkdown : logMarkdown);
  const applyRules = data => setMemory(current => ({ ...(current || {}), standingRules: data.standingRules || [] }));
  const addRule = async (text, extra = {}) => {
    const body = String(text || '').trim();
    if (!body) return;
    setRuleBusy(true);
    try {
      const data = await api('/wechat/evolution/standing-rules', { method: 'POST', body: { text: body, ...extra } });
      applyRules(data);
      if (!extra.source || extra.source === 'human') setRuleText('');
      notify?.('全局记忆已保存');
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setRuleBusy(false);
    }
  };
  const patchRule = async (id, patch, message) => {
    setRuleBusy(true);
    try {
      const data = await api(`/wechat/evolution/standing-rules/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
      applyRules(data);
      notify?.(message);
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setRuleBusy(false);
    }
  };
  const removeRule = async id => {
    setRuleBusy(true);
    try {
      const data = await api(`/wechat/evolution/standing-rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
      applyRules(data);
      notify?.('已删除这条记忆');
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setRuleBusy(false);
    }
  };
  const overrideDecision = async id => {
    setRuleBusy(true);
    try {
      const data = await api(`/wechat/evolution/decisions/${encodeURIComponent(id)}/override`, { method: 'POST', body: { actor: 'human' } });
      if (data?.memory) setMemory(data.memory); else await load();
      notify?.('已撤回这条 AI 决策');
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setRuleBusy(false);
    }
  };
  const [featureEditingId, setFeatureEditingId] = useState('');
  const [featureDraft, setFeatureDraft] = useState({ topic: '', framework: '' });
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
      if (document.visibilityState !== 'visible' || ruleBusy || featureEditingId) return;
      if (refreshing) { queued = true; return; }
      refreshing = true;
      do {
        queued = false;
        try { await load({ silent: true }); } catch { /* 保留现有内容，SSE 重连或兜底轮询会再试。 */ }
      } while (queued && !stopped);
      refreshing = false;
    };
    const connect = () => {
      if (eventSource || stopped || document.visibilityState !== 'visible' || ruleBusy || featureEditingId) return;
      eventSource = new EventSource('/api/wechat/evolution/events');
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
  }, [active, ruleBusy, featureEditingId]);
  const saveArticleFeature = async item => {
    const topic = String(featureDraft.topic || '').trim();
    const framework = String(featureDraft.framework || '').trim();
    if (!topic && !framework) { setFeatureEditingId(''); return; }
    setRuleBusy(true);
    try {
      const data = await api('/wechat/evolution/features', {
        method: 'PUT',
        body: { features: [{ id: item.id, title: item.title || item.id, topic, framework, confidence: 1, source: 'manual' }] },
      });
      if (data?.features) setMemory(current => ({ ...(current || {}), features: data.features }));
      else await load();
      notify?.('已覆盖 AI 打标');
      setFeatureEditingId('');
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setRuleBusy(false);
    }
  };
  const startFeatureEdit = item => {
    const feat = features.find(f => f.id === item.id) || {};
    setFeatureDraft({ topic: feat.topic || '', framework: feat.framework || '' });
    setFeatureEditingId(item.id);
  };
  const patchHypothesis = async (hypothesis, status) => {
    setRuleBusy(true);
    try {
      const data = await api('/wechat/evolution/hypotheses', {
        method: 'PUT',
        body: { hypotheses: [{ ...hypothesis, status }] },
      });
      setMemory(current => ({ ...(current || {}), hypotheses: data.hypotheses || [] }));
      notify?.(`假设已标记为${HYPOTHESIS_STATUS[status] || status}`);
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setRuleBusy(false);
    }
  };
  const resolvePrediction = async (prediction, status) => {
    setRuleBusy(true);
    try {
      const data = await api(`/wechat/evolution/predictions/${encodeURIComponent(prediction.id)}/resolve`, {
        method: 'POST',
        body: { status },
      });
      if (data?.memory) setMemory(data.memory); else await load();
      notify?.(`预测已标记为${PREDICTION_STATUS[status] || status}`);
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setRuleBusy(false);
    }
  };
  const removePrediction = async id => {
    setRuleBusy(true);
    try {
      const data = await api(`/wechat/evolution/predictions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (data?.memory) setMemory(data.memory); else await load();
      notify?.('已删除这条预测');
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setRuleBusy(false);
    }
  };
  const canCopy = Boolean(copyPayload);
  return <div className="wechat-page evolution-page">
    {error ? <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div> : null}
    {loading ? <div className="empty-small"><LoaderCircle size={17} className="spin" />正在读取进化记忆…</div> : null}
    {!loading ? (
      <div className="evolution-workspace">
        <div className="agent-panel-toolbar" aria-label="进化记忆分区">
          <div className="wechat-range-control agent-panel-tabs" role="tablist">
            {tabs.map(item => (
              <button
                type="button"
                role="tab"
                key={item.id}
                aria-selected={tab === item.id}
                className={tab === item.id ? 'selected' : ''}
                onClick={() => setTab(item.id)}
              >
                {item.label}
                {item.count != null ? <span className="agent-tab-count">{item.count}</span> : null}
              </button>
            ))}
          </div>
          <div className="wechat-toolbar-actions agent-panel-actions">
            <button
              type="button"
              className="button secondary-button"
              onClick={() => load().then(() => notify?.('进化记忆已刷新')).catch(err => notify?.(err.message, 'error'))}
              disabled={loading}
            >
              {loading ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}刷新
            </button>
            {!emptyAll && canCopy ? (
              <button type="button" className="button secondary-button" onClick={() => copy(copyPayload, copyLabel.replace(/^复制\s*/, ''))}>
                <Copy size={14} />{copyLabel}
              </button>
            ) : null}
          </div>
          {tab === 'published' && !emptyAll ? (
            <div className="agent-panel-meta">
              <span>最近 {published?.windowDays || baseline.windowDays || 7} 天</span>
              <span>{formatMetric(baseline.publishedCount ?? items.length)} 篇</span>
              <span>阅读中位 {formatMetric(baseline.medianReads)}</span>
              <span>点赞中位 {formatMetric(baseline.medianLikes)}</span>
              <span>同步 {formatEvolutionTime(published?.syncedAt, '尚未写入')}</span>
            </div>
          ) : null}
          {tab === 'cohorts' ? (
            <div className="agent-panel-meta">
              <span>已打标 {cohorts?.coverage?.featured ?? 0} / {cohorts?.coverage?.total ?? items.length} 篇</span>
              <span>24h 覆盖 {cohorts?.coverage?.at24h ?? 0}</span>
              <span>72h 覆盖 {cohorts?.coverage?.at72h ?? 0}</span>
              <span>样本 &lt; {cohorts?.dimensions?.topic?.minCohort ?? 3} 只作参考</span>
            </div>
          ) : null}
          {tab === 'hypotheses' ? (
            <div className="agent-panel-meta">
              <span>待验证 {hypotheses.filter(hypothesis => hypothesis.status === 'pending').length}</span>
              <span>已验证 {hypotheses.filter(hypothesis => hypothesis.status === 'supported').length}</span>
              <span>已否定 {hypotheses.filter(hypothesis => hypothesis.status === 'rejected').length}</span>
              <span>AI 建议 {aiSuggestions.suggestedCount} 条（验证 {aiSuggestions.suggestedSupported} / 否定 {aiSuggestions.suggestedRejected}）</span>
            </div>
          ) : null}
          {tab === 'rules' ? (
            <div className="agent-panel-meta">
              <span>生效 {rules.filter(rule => rule.status === 'active').length} 条</span>
              <span>其中 AI 自动生效 {rules.filter(rule => rule.autoActive && rule.status === 'active').length} 条</span>
              <span>待确认 {rules.filter(rule => rule.status === 'proposed').length} 条</span>
              <span>AI 为主，不认可可在此撤回</span>
            </div>
          ) : null}
          {tab === 'decisions' ? (
            <div className="agent-panel-meta">
              <span>未撤回 AI 决策 {activeAiDecisions} 条</span>
              <span>人工已撤回 {decisions.filter(d => d.overridden || d.actor === 'human').length} 条</span>
              <span>AI 自主决策，人可逐条撤回</span>
            </div>
          ) : null}
          {tab === 'log' && logRounds.length ? (
            <div className="agent-panel-meta">
              <span>只保留最近 {logLimit} 轮</span>
              <span>新的在前</span>
              <span>只记句子，不记结构</span>
            </div>
          ) : null}
        </div>
        <div className="evolution-body" ref={bodyRef}>
          {emptyAll && tab !== 'rules' ? (
            <div className="empty-state evolution-empty">
              <div className="empty-icon"><TrendingUp size={22} /></div>
              <strong>还没有进化记忆</strong>
              <span>写稿 Agent 完成近作落盘与表现复盘后，内容会出现在这里。</span>
              <code className="evolution-empty-path">/data/article-evolution</code>
            </div>
          ) : null}
          {!emptyAll && tab === 'published' ? (
            <section className="evolution-section" aria-label="近作快照">
              {items.length ? (
                <div className="evolution-baseline">
                  <strong>对照基准</strong>
                  <div className="evolution-baseline-stats">
                    <div><span>时间窗</span><strong>近 {published?.windowDays || baseline.windowDays || 7} 天</strong></div>
                    <div><span>篇数</span><strong>{formatMetric(baseline.publishedCount ?? items.length)}</strong></div>
                    <div><span>阅读中位</span><strong>{formatMetric(baseline.medianReads)}</strong></div>
                    <div><span>点赞中位</span><strong>{formatMetric(baseline.medianLikes)}</strong></div>
                  </div>
                </div>
              ) : null}
              {items.length ? (
                <div className="article-table-wrap evolution-table-wrap">
                  <table className="article-table evolution-table">
                    <thead>
                      <tr>
                        <th>标题</th>
                        <th>发布时间</th>
                        <th>阅读量</th>
                        <th>点赞</th>
                        <th>分享</th>
                        <th>收藏</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map(item => (
                        <tr key={item.id || item.title}>
                          <td>
                            <div className="evolution-title-cell">
                              <strong>{item.title || item.id || '（无标题）'}</strong>
                              {item.note ? <span>{item.note}</span> : null}
                              {item.url ? <a href={item.url} target="_blank" rel="noreferrer">原文</a> : null}
                              {(() => {
                                const feat = features.find(f => f.id === item.id) || {};
                                const editing = featureEditingId === item.id;
                                return (
                                  <div className="evolution-feature-cell">
                                    {!editing ? (
                                      <>
                                        <span className="evolution-feature-tags">
                                          {feat.topic ? <span className="evolution-pill is-topic">{feat.topic}</span> : null}
                                          {feat.framework ? <span className="evolution-pill is-framework">{feat.framework}</span> : null}
                                          {(!feat.topic && !feat.framework) ? <span className="evolution-feature-none">AI 未打标</span> : null}
                                        </span>
                                        <button type="button" className="button secondary-button tiny-button" disabled={ruleBusy} onClick={() => startFeatureEdit(item)}>覆盖打标</button>
                                      </>
                                    ) : (
                                      <div className="evolution-feature-editor">
                                        <select value={featureDraft.topic} onChange={e => setFeatureDraft(d => ({ ...d, topic: e.target.value }))}>
                                          <option value="">选题…</option>
                                          {(cohorts?.taxonomy?.topics || []).map(v => <option key={v} value={v}>{v}</option>)}
                                        </select>
                                        <select value={featureDraft.framework} onChange={e => setFeatureDraft(d => ({ ...d, framework: e.target.value }))}>
                                          <option value="">框架…</option>
                                          {(cohorts?.taxonomy?.frameworks || []).map(v => <option key={v} value={v}>{v}</option>)}
                                        </select>
                                        <button type="button" className="button" disabled={ruleBusy} onClick={() => saveArticleFeature(item)}>保存</button>
                                        <button type="button" className="button secondary-button" onClick={() => setFeatureEditingId('')}>取消</button>
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}
                            </div>
                          </td>
                          <td>{formatEvolutionTime(item.publishedAt, '—', { compact: true })}</td>
                          <td>{formatMetric(item.reads ?? item.readers)}</td>
                          <td>{formatMetric(item.likes)}</td>
                          <td>{formatMetric(item.shares)}</td>
                          <td>{formatMetric(item.favorites)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <div className="empty-small">近作快照尚未写入。</div>}
            </section>
          ) : null}
          {!emptyAll && tab === 'cohorts' ? (
            <section className="evolution-section" aria-label="选题与框架">
              {cohorts && FEATURE_DIMENSION_LABELS.some(([dimension]) => cohorts.dimensions[dimension]?.groups?.length) ? (
                <>
                  <div className="evolution-baseline">
                    <strong>对照说明</strong>
                    <div className="evolution-baseline-stats">
                      <div><span>指标口径</span><strong>{cohorts.basis ? `${cohorts.basis}（统一）` : '24h → 72h → 累计'}</strong></div>
                      <div><span>基准阅读</span><strong>{formatMetric(cohorts.dimensions.topic.baseline)}</strong></div>
                      <div><span>纳入篇数</span><strong>{cohorts.basisCount ?? 0}/{cohorts.coverage.total}</strong></div>
                      <div><span>已打标</span><strong>{cohorts.coverage.featured}/{cohorts.coverage.total}</strong></div>
                      <div><span>可靠样本</span><strong>≥ {cohorts.dimensions.topic.minCohort} 篇</strong></div>
                    </div>
                    {cohorts.featureCoverage?.missingNote > 0 ? (
                      <p className="evolution-coverage-note">有 {cohorts.featureCoverage.missingNote} 篇近作没填 note，这些维度样本会偏少，覆盖率低于 50% 时不给结论。</p>
                    ) : null}
                  </div>
                  {FEATURE_DIMENSION_LABELS.map(([dimension, label]) => {
                    const dim = cohorts.dimensions[dimension];
                    return (
                      <div key={dimension} className="evolution-cohort-block">
                        <h3 className="evolution-cohort-title">{label}</h3>
                        {dim?.groups?.length ? (
                          <div className="article-table-wrap evolution-table-wrap">
                            <table className="article-table evolution-table evolution-cohort-table">
                              <thead>
                                <tr>
                                  <th>{label}</th>
                                  <th>样本</th>
                                  <th>阅读中位</th>
                                  <th>相对基准</th>
                                  <th>可靠性</th>
                                </tr>
                              </thead>
                              <tbody>
                                {dim.groups.map(group => {
                                  const pct = group.lift == null ? 0 : Math.round(group.lift * 100);
                                  return (
                                    <tr key={group.value}>
                                      <td><strong>{group.value}</strong></td>
                                      <td>{group.count}</td>
                                      <td>{formatMetric(group.medianReads)}</td>
                                      <td>
                                        <div className="evolution-lift-cell">
                                          <span className={group.lift > 0 ? 'is-up' : group.lift < 0 ? 'is-down' : ''}>
                                            {group.lift == null ? '—' : `${group.lift > 0 ? '+' : ''}${pct}%`}
                                          </span>
                                          <span className="evolution-lift-bar" title={`相对基准 ${pct}%`}>
                                            <span className={group.lift > 0 ? 'is-up' : group.lift < 0 ? 'is-down' : ''} style={{ width: `${Math.min(100, Math.abs(pct))}%` }} />
                                          </span>
                                        </div>
                                      </td>
                                      <td>{group.reliable ? '可用' : '样本少'}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        ) : <div className="empty-small">还没有{label}标签。可在近作 note 里写「{label}:…」，或在「近作快照」覆盖 AI 打标。</div>}
                      </div>
                    );
                  })}
                </>
              ) : <div className="empty-small">还没有可统计的标签。先让近作的 note 带上「选题:…；框架:…」等结构化标签，或在「近作快照」覆盖 AI 打标。</div>}
            </section>
          ) : null}
          {!emptyAll && tab === 'hypotheses' ? (
            <section className="evolution-section" aria-label="假设台账">
              {hypotheses.length ? (
                <div className="evolution-hypothesis-list">
                  {hypotheses.map(hypothesis => (
                    <article className="evolution-hypothesis" key={hypothesis.id}>
                      <div className="evolution-hypothesis-head">
                        <span className={`evolution-pill is-${hypothesis.status}`}>{HYPOTHESIS_STATUS[hypothesis.status] || hypothesis.status}</span>
                        <span className="evolution-hypothesis-dim">{HYPOTHESIS_DIMENSION[hypothesis.dimension] || hypothesis.dimension}</span>
                        <span className="evolution-hypothesis-meta">
                          证据 {hypothesis.evidenceArticleIds?.length || 0} 篇 · 置信 {Math.round((hypothesis.confidence ?? 0) * 100)}%
                        </span>
                      </div>
                      <strong>{hypothesis.claim}</strong>
                      {hypothesis.cohortEvidence ? (() => {
                        const ev = hypothesis.cohortEvidence;
                        const label = ev.suggestedStatus === 'supported' ? '支持' : ev.suggestedStatus === 'rejected' ? '否定' : '样本不足，先观察';
                        const detail = ev.suggestedStatus !== 'pending'
                          ? `${HYPOTHESIS_DIMENSION[ev.dimension] || ev.dimension}·${ev.value}，lift ${ev.lift > 0 ? '+' : ''}${Math.round(ev.lift * 100)}%，样本 ${ev.count}，置信 ${Math.round((ev.confidence ?? 0) * 100)}%`
                          : `${ev.value} 样本 ${ev.count}${ev.reliable ? '' : '（偏少）'}`;
                        return (
                          <div className={`evolution-ai-suggestion is-${ev.suggestedStatus}`}>
                            <span className="evolution-ai-suggest-label">AI 建议</span>
                            <span className="evolution-ai-suggest-value">{label} · {detail}</span>
                            {ev.suggestedStatus === 'supported' || ev.suggestedStatus === 'rejected'
                              ? <button type="button" className="button" disabled={ruleBusy || hypothesis.status === ev.suggestedStatus} onClick={() => patchHypothesis(hypothesis, ev.suggestedStatus)}>采纳</button>
                              : null}
                          </div>
                        );
                      })() : null}
                      <div className="evolution-rule-actions">
                        {hypothesis.status !== 'supported' ? <button type="button" className="button" disabled={ruleBusy} onClick={() => patchHypothesis(hypothesis, 'supported')}>标记已验证</button> : null}
                        {hypothesis.status !== 'rejected' ? <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => patchHypothesis(hypothesis, 'rejected')}>标记已否定</button> : null}
                        {hypothesis.status !== 'pending' ? <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => patchHypothesis(hypothesis, 'pending')}>退回待验证</button> : null}
                      </div>
                    </article>
                  ))}
                </div>
              ) : <div className="empty-small">还没有假设。写稿 Agent 会按选题/框架归因写入台账。</div>}
            </section>
          ) : null}
          {!emptyAll && tab === 'predictions' ? (
            <section className="evolution-section" aria-label="写前预测">
              {predictions.length ? (
                <div className="evolution-hypothesis-list">
                  {predictions.map(prediction => {
                    const ev = prediction.evaluation;
                    const status = prediction.status;
                    return (
                      <article className="evolution-hypothesis" key={prediction.id}>
                        <div className="evolution-hypothesis-head">
                          <span className={`evolution-pill is-${status === 'confirmed' ? 'supported' : status === 'missed' ? 'rejected' : 'pending'}`}>{PREDICTION_STATUS[status] || status}</span>
                          <span className="evolution-hypothesis-dim">{HYPOTHESIS_DIMENSION[prediction.dimension] || prediction.dimension}</span>
                          <span className="evolution-hypothesis-meta">
                            预期 ≥ +{Math.round((prediction.expectedLift ?? 0.2) * 100)}%
                            {ev?.lift != null ? ` · 实际 ${ev.lift > 0 ? '+' : ''}${Math.round(ev.lift * 100)}%` : ''}
                          </span>
                        </div>
                        <strong>{prediction.claim}</strong>
                        {ev ? (
                          <div className={`evolution-ai-suggestion is-${ev.suggestedStatus}`}>
                            <span className="evolution-ai-suggest-label">cohort 研判</span>
                            <span className="evolution-ai-suggest-value">
                              {ev.suggestedStatus === 'confirmed' ? '命中' : ev.suggestedStatus === 'missed' ? '未中' : '样本不足，先观察'}
                              {' · '}
                              {ev.value} 样本 {ev.count}，lift {ev.lift == null ? '—' : `${ev.lift > 0 ? '+' : ''}${Math.round(ev.lift * 100)}%`}
                              {ev.reliable ? '' : '（样本少）'}
                            </span>
                            {ev.suggestedStatus !== 'pending' && status === 'pending'
                              ? <button type="button" className="button" disabled={ruleBusy} onClick={() => resolvePrediction(prediction, ev.suggestedStatus)}>采纳</button>
                              : null}
                          </div>
                        ) : null}
                        <div className="evolution-rule-actions">
                          {status !== 'confirmed' ? <button type="button" className="button" disabled={ruleBusy} onClick={() => resolvePrediction(prediction, 'confirmed')}>标记命中</button> : null}
                          {status !== 'missed' ? <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => resolvePrediction(prediction, 'missed')}>标记未中</button> : null}
                          {status !== 'pending' ? <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => resolvePrediction(prediction, 'pending')}>退回待验证</button> : null}
                          <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => removePrediction(prediction.id)}>删除</button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : <div className="empty-small">还没有写前预测。写稿前登记「预计某类选题/框架的 24h 阅读高于基准多少」，发布后服务端会按 cohort 自动判定命中还是未中。</div>}
            </section>
          ) : null}
          {tab === 'rules' ? (
            <section className="evolution-section" aria-label="全局记忆">
              <form className="evolution-rule-form" onSubmit={event => { event.preventDefault(); addRule(ruleText, { source: 'human' }); }}>
                <label className="form-field">记忆
                  <textarea value={ruleText} onChange={event => setRuleText(event.target.value)} placeholder="写成可以对照正文检查的句子，例如：少用「这意味着」「不难发现」" maxLength={200} />
                </label>
                <button className="button" type="submit" disabled={ruleBusy || !ruleText.trim()}>添加并生效</button>
              </form>
              {rules.length ? (
                <div className="evolution-rule-list">
                  {rules.map(rule => (
                    <article className={`evolution-rule ${rule.autoActive ? 'is-ai' : ''}`} key={rule.id}>
                      <div>
                        <strong>{rule.text}</strong>
                        <span>
                          {RULE_STATUS[rule.status] || rule.status} · {RULE_SOURCE[rule.source] || '人工'}{rule.sourceNote ? ` · ${rule.sourceNote}` : ''}
                          {rule.autoActive ? <span className="evolution-badge is-ai">AI 自动生效</span> : null}
                          {rule.promotedBy === 'agent' && rule.status === 'proposed' ? <span className="evolution-badge is-ai">AI 提议 · 置信 {Math.round((rule.confidence ?? 0) * 100)}%</span> : null}
                        </span>
                      </div>
                      <div className="evolution-rule-actions">
                        {rule.status === 'proposed' ? <button type="button" className="button" disabled={ruleBusy} onClick={() => patchRule(rule.id, { status: 'active' }, '这条记忆已生效')}>确认生效</button> : null}
                        {rule.autoActive && rule.status === 'active' && rule.decisionId ? <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => overrideDecision(rule.decisionId)}>撤回 AI 决策</button> : null}
                        {rule.status === 'active' ? <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => patchRule(rule.id, { status: 'disabled' }, '已停用')}>停用</button> : null}
                        {rule.status === 'disabled' ? <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => patchRule(rule.id, { status: 'active' }, '已重新生效')}>重新启用</button> : null}
                        <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => removeRule(rule.id)}>删除</button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : <div className="empty-small">还没有全局记忆。写在这里的句子会一直留给每一篇。</div>}
              {rejected.some(item => item.reviewNote) ? (
                <div className="evolution-reject-list">
                  <strong>最近拒稿</strong>
                  {rejected.filter(item => item.reviewNote).map(item => (
                    <div key={item.id}>
                      <span>{item.article?.title || '未命名'} · {item.reviewNote}</span>
                      <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => addRule(item.reviewNote, { source: 'rejection', sourceNote: item.article?.title || '' })}>升格为记忆</button>
                    </div>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}
          {!emptyAll && tab === 'decisions' ? (
            <section className="evolution-section" aria-label="AI 决策">
              {decisions.length ? (
                <div className="evolution-decision-list">
                  {decisions.map(decision => (
                    <article className={`evolution-decision ${decision.overridden ? 'is-overridden' : ''}`} key={decision.id}>
                      <div className="evolution-decision-head">
                        <span className={`evolution-pill is-${decision.actor}`}>{decision.actor === 'ai' ? 'AI' : '人工'}</span>
                        <span className="evolution-decision-type">{DECISION_TYPE_LABEL[decision.type] || decision.type || '决策'}</span>
                        <span className="evolution-decision-action">{DECISION_ACTION_LABEL[decision.action] || decision.action}</span>
                        {decision.overridden ? <span className="evolution-badge is-muted">已撤回</span> : null}
                      </div>
                      <div className="evolution-decision-summary">{decision.summary}</div>
                      {decision.evidence && Object.keys(decision.evidence).length ? (
                        <div className="evolution-decision-evidence">
                          {Object.entries(decision.evidence).map(([key, value]) => (
                            <span key={key}>{key}: {String(value)}</span>
                          ))}
                        </div>
                      ) : null}
                      <div className="evolution-rule-actions">
                        {decision.actor === 'ai' && !decision.overridden ? <button type="button" className="button secondary-button" disabled={ruleBusy} onClick={() => overrideDecision(decision.id)}>撤回</button> : null}
                        <span className="evolution-decision-time">{formatEvolutionTime(decision.createdAt, '')}</span>
                      </div>
                    </article>
                  ))}
                </div>
              ) : <div className="empty-small">还没有 AI 决策记录。Agent 提议且证据充分的规则自动生效后，会出现在这里，可逐条撤回。</div>}
            </section>
          ) : null}
          {!emptyAll && tab === 'analysis' ? (
            <section className="evolution-section" aria-label="本轮复盘">
              {analysisMarkdown
                ? <article className="skills-markdown" dangerouslySetInnerHTML={{ __html: analysisHtml }} />
                : <div className="empty-small">本轮复盘尚未写入。</div>}
            </section>
          ) : null}
          {!emptyAll && tab === 'log' ? (
            <section className="evolution-section" aria-label="措辞观察">
              {logRounds.length ? logRounds.map((round, index) => (
                <article key={`${index}:${round.markdown.slice(0, 48)}`} className="skills-markdown evolution-round" dangerouslySetInnerHTML={{ __html: round.html }} />
              )) : <div className="empty-small">还没有措辞观察。这里只留近作原句里的新问题，最近 12 轮。</div>}
            </section>
          ) : null}
        </div>
      </div>
    ) : null}
  </div>;
}

function SkillsPage({ notify }) {
  const [skills, setSkills] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState(null);
  const [activePath, setActivePath] = useState('SKILL.md');
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState('');
  const readerBodyRef = useRef(null);

  const loadList = async ({ keepSelection = true } = {}) => {
    setLoadingList(true); setError('');
    try {
      const data = await api('/skills');
      const items = data.items ?? [];
      setSkills(items);
      setSelectedId(current => {
        if (keepSelection && current && items.some(item => item.id === current)) return current;
        const preferred = items.find(item => item.id === 'wechat-article') ?? items[0];
        return preferred?.id ?? '';
      });
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    loadList({ keepSelection: false });
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setActivePath('SKILL.md');
      return undefined;
    }
    let stopped = false;
    setLoadingDetail(true); setError('');
    api(`/skills/${encodeURIComponent(selectedId)}`)
      .then(data => {
        if (stopped) return;
        setDetail(data);
        const paths = (data.files ?? []).map(file => file.path);
        setActivePath(current => (paths.includes(current) ? current : (paths[0] || 'SKILL.md')));
      })
      .catch(err => { if (!stopped) setError(err.message); })
      .finally(() => { if (!stopped) setLoadingDetail(false); });
    return () => { stopped = true; };
  }, [selectedId]);

  const files = detail?.files ?? [];
  const activeFile = files.find(file => file.path === activePath) || files[0] || null;
  const markdown = activeFile?.content || detail?.skillMarkdown || '';
  const displayMarkdown = activeFile?.path === 'SKILL.md' && detail?.body != null
    ? detail.body
    : String(markdown || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const html = useMemo(() => renderMarkdownHtml(displayMarkdown), [displayMarkdown]);
  useEffect(() => {
    readerBodyRef.current?.scrollTo?.(0, 0);
  }, [activePath, selectedId]);
  const guidePrompt = detail?.guide?.prompt || '';
  const selectedSummary = skills.find(item => item.id === selectedId) || null;
  const copy = async (text, label) => {
    if (!text) {
      notify?.(`${label}为空`, 'error');
      return;
    }
    try { await navigator.clipboard.writeText(text); notify?.(`${label}已复制`); }
    catch { notify?.('复制失败，请手动选择文本', 'error'); }
  };

  const skillDescription = detail?.description || selectedSummary?.description || '';
  return <div className="wechat-page skills-page">
    {error ? <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div> : null}
    {loadingList && !skills.length ? <div className="empty-small"><LoaderCircle size={17} className="spin" />正在读取 Skills…</div> : null}
    {!loadingList && !skills.length ? (
      <div className="empty-state">
        <div className="empty-icon"><ScrollText size={22} /></div>
        <strong>还没有 Skill</strong>
        <span>把 Skill 放到仓库 <code>skills/</code> 目录后会出现在这里。</span>
      </div>
    ) : null}
    {skills.length ? <div className="skills-workspace">
      <aside className="skills-rail" aria-label="Skill 列表">
        <div className="skills-rail-head">
          <strong>已安装</strong>
          <div className="skills-rail-head-right">
            <span>{skills.length}</span>
            <button type="button" className="button secondary-button icon-button" title="刷新 Skills" aria-label="刷新 Skills" disabled={loadingList} onClick={() => loadList().then(() => notify?.('Skills 已刷新')).catch(err => notify?.(err.message, 'error'))}>
              {loadingList ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />}
            </button>
          </div>
        </div>
        <div className="skills-rail-list">
          {skills.map(item => {
            const fileCount = item.files?.length ?? 0;
            return <button
              type="button"
              key={item.id}
              className={`skills-rail-item ${selectedId === item.id ? 'is-selected' : ''}`}
              onClick={() => setSelectedId(item.id)}
            >
              <span className="skills-rail-item-top">
                <strong>{item.name || item.id}</strong>
              </span>
              <span className="skills-rail-item-id">{item.id}</span>
              <span className="skills-rail-item-desc">{item.description || item.path || '无描述'}</span>
              <span className="skills-rail-item-meta">{fileCount ? `${fileCount} 个文件` : 'SKILL.md'}</span>
            </button>;
          })}
        </div>
      </aside>
      <section className="skills-reader" aria-label="Skill 内容">
        {loadingDetail ? <div className="empty-small skills-reader-empty"><LoaderCircle size={17} className="spin" />正在读取内容…</div> : null}
        {!loadingDetail && detail ? <>
          <header className="skills-reader-head">
            <div className="skills-reader-heading">
              <h2>{detail.name || detail.id}</h2>
              <div className="skills-reader-meta">
                <span><code>{detail.path || `skills/${detail.id}`}</code></span>
                <span>{files.length} 个文件</span>
                {activeFile?.bytes != null ? <span>当前 {formatBytes(activeFile.bytes)}</span> : null}
              </div>
            </div>
            {skillDescription ? <details className="skills-reader-desc">
              <summary>用途说明</summary>
              <p>{skillDescription}</p>
            </details> : null}
          </header>
          <div className="agent-panel-toolbar skills-file-toolbar" aria-label="Skill 文件与操作">
            <div className="wechat-range-control agent-panel-tabs" role="tablist">
              {files.map(file => (
                <button
                  type="button"
                  role="tab"
                  key={file.path}
                  aria-selected={activePath === file.path}
                  title={file.path}
                  className={activePath === file.path ? 'selected' : ''}
                  onClick={() => setActivePath(file.path)}
                >
                  {skillFileLabel(file.path)}
                </button>
              ))}
            </div>
            <div className="skills-reader-actions" role="toolbar" aria-label="Skill 操作">
              {guidePrompt ? <button type="button" className="button secondary-button icon-button" title="复制安装提示词" aria-label="复制安装提示词" onClick={() => copy(guidePrompt, '安装提示词')}><Copy size={14} /></button> : null}
              <button type="button" className="button secondary-button icon-button" title="复制当前文件" aria-label="复制当前文件" onClick={() => copy(markdown, activeFile?.path || '当前文件')} disabled={!markdown}><Copy size={14} /></button>
              {detail.downloads?.skillMdUrl ? <a className="button secondary-button icon-button" title="下载 SKILL.md" aria-label="下载 SKILL.md" href={detail.downloads.skillMdUrl} target="_blank" rel="noreferrer"><Download size={14} /></a> : null}
              {detail.downloads?.bundleUrl ? <a className="button secondary-button icon-button" title="下载压缩包" aria-label="下载压缩包" href={detail.downloads.bundleUrl} target="_blank" rel="noreferrer"><Download size={14} /></a> : null}
            </div>
          </div>
          <div className="skills-reader-body" ref={readerBodyRef}>
            <article className="skills-markdown" dangerouslySetInnerHTML={{ __html: html }} />
          </div>
        </> : null}
        {!loadingDetail && !detail && selectedId ? <div className="empty-small skills-reader-empty">未能读取该 Skill。</div> : null}
      </section>
    </div> : null}
  </div>;
}

function isLocalStdioConfig(stdio = {}) {
  const paths = [stdio.command, ...(Array.isArray(stdio.args) ? stdio.args : [])].map(value => String(value || ''));
  if (!paths.some(Boolean)) return false;
  // 容器 / 云端路径不能给用户本机客户端用。
  if (paths.some(path => /^\/(app|exec-daemon|agent|var\/lib|home\/ubuntu)\b/.test(path))) return false;
  return true;
}

function SettingsPage({ mcpInfo, notify, onOpenLogs, onOpenSkills, onOpenEvolution, onAuthChange }) {
  const [tab, setTab] = useState('core');
  const [copyPasswordOpen, setCopyPasswordOpen] = useState(false);
  const httpUrl = useMemo(() => {
    const raw = String(mcpInfo?.transports?.http?.url ?? '').trim();
    if (!raw) return 'http://127.0.0.1:3001/mcp';
    if (/^https?:\/\//i.test(raw)) return raw;
    try { return new URL(raw, window.location.origin).toString(); }
    catch { return `http://127.0.0.1:3001${raw.startsWith('/') ? raw : `/${raw}`}`; }
  }, [mcpInfo?.transports?.http?.url]);
  const authRequired = Boolean(mcpInfo?.authRequired);
  // 页面始终展示完整 JSON 结构（鉴权用掩码）；复制时弹窗输入密码再写入真实 Basic。
  const fullHttpConfigDisplay = useMemo(
    () => buildHttpMcpConfig(httpUrl, authRequired ? MASKED_BASIC_AUTH : undefined),
    [httpUrl, authRequired],
  );
  const hasLocalStdio = useMemo(() => {
    if (mcpInfo?.clientConfigs?.stdio) {
      const servers = mcpInfo.clientConfigs.stdio?.mcpServers || {};
      const server = servers['wechat-data'] || Object.values(servers)[0];
      return Boolean(server && isLocalStdioConfig(server));
    }
    const stdio = mcpInfo?.transports?.stdio;
    return Boolean(stdio?.command && Array.isArray(stdio?.args) && stdio.args.length && isLocalStdioConfig(stdio));
  }, [mcpInfo?.clientConfigs?.stdio, mcpInfo?.transports?.stdio]);
  const copy = async (text, label) => {
    if (!text) {
      notify?.(`${label}为空，无法复制`, 'error');
      return;
    }
    try { await navigator.clipboard.writeText(text); notify?.(`${label}已复制`); }
    catch { notify?.('复制失败，请手动选择文本', 'error'); }
  };
  const copyFullConfig = () => {
    if (authRequired) {
      setCopyPasswordOpen(true);
      return;
    }
    copy(buildHttpMcpConfig(httpUrl), 'MCP 配置');
  };
  const confirmCopyWithPassword = password => {
    const secret = String(password || '').trim();
    if (!secret) {
      notify?.('请输入访问密码', 'error');
      return;
    }
    copy(buildHttpMcpConfig(httpUrl, basicAuthorization(secret)), 'MCP 配置');
    setCopyPasswordOpen(false);
  };
  const tools = mcpInfo?.tools ?? [];
  const tabs = [
    ['core', '常用'],
    ['mcp', 'MCP'],
    ['agent', 'Agent'],
    ['ops', '维护'],
  ];
  const selectTab = id => {
    setTab(id);
    const scroller = document.querySelector('.content-wrap-settings > .page-scroll');
    if (scroller) scroller.scrollTop = 0;
  };
  return <div className="settings-page">
    <div className="settings-tabs" role="tablist" aria-label="设置分区">
      {tabs.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`settings-tab-${id}`}
          aria-selected={tab === id}
          aria-controls={`settings-panel-${id}`}
          className={tab === id ? 'is-active' : ''}
          onClick={() => selectTab(id)}
        >{label}</button>
      ))}
    </div>
    <div className="settings-panel" role="tabpanel" id={`settings-panel-${tab}`} aria-labelledby={`settings-tab-${tab}`}>
      {tab === 'core' && <>
        <AccessPasswordSection notify={notify} onAuthChange={onAuthChange} />
        <WechatCredentialSection notify={notify} />
      </>}
      {tab === 'mcp' && <>
        <section className="settings-section mcp-section">
          <div className="settings-heading">
            <div>
              <h2>MCP 接入</h2>
              <p>查询已采集数据，投稿到「待审核」；确认后才写微信草稿。服务需先启动；不能发布或群发。</p>
            </div>
            <Plug size={17} />
          </div>
          <div className="mcp-config-block mcp-structure-preview">
            <div className="mcp-config-head">
              <span>Cursor / 客户端完整配置</span>
              <button type="button" className="button primary-button" onClick={copyFullConfig}>
                <Copy size={14} />复制完整配置
              </button>
            </div>
            <pre aria-label="MCP 完整配置结构预览">{fullHttpConfigDisplay}</pre>
          </div>
          <p className="settings-data-note">
            {authRequired
              ? '上方为完整 JSON 结构预览（密钥已掩码）。点击复制时会弹出密码框，用于本地生成真实 Authorization，不上传。'
              : '上方为完整 JSON 结构，可直接复制到 Cursor MCP 设置。'}
          </p>
          <p className="settings-data-note">
            {hasLocalStdio
              ? '本机源码直跑时可另用 stdio；当前环境请优先用上方 HTTP 完整配置。'
              : '当前环境请用上方 HTTP 完整配置；stdio 仅适合本机源码直跑。'}
          </p>
          <details className="mcp-tool-disclosure">
            <summary><span>可用工具 · {tools.length}</span><ChevronDown size={15} /></summary>
            <div className="mcp-tool-list">{tools.map(tool => <div className="mcp-tool-row" key={tool.name}><code>{tool.name}</code><span>{tool.description}</span></div>)}</div>
          </details>
        </section>
        {copyPasswordOpen ? (
          <PasswordPromptDialog
            title="输入访问密码以复制配置"
            description="与「常用」里的访问密码相同。只在本地生成 Authorization，不会上传到服务器。"
            confirmLabel="复制配置"
            onCancel={() => setCopyPasswordOpen(false)}
            onConfirm={confirmCopyWithPassword}
          />
        ) : null}
      </>}
      {tab === 'agent' && (
        <SkillGuideSection notify={notify} onOpenSkills={onOpenSkills} onOpenEvolution={onOpenEvolution} />
      )}
      {tab === 'ops' && <>
        <MigrationSection notify={notify} />
        <section className="settings-section settings-section-compact">
          <details className="settings-advanced">
            <summary><span>高级备份 · JSON / SQLite</span><ChevronDown size={15} /></summary>
            <p className="settings-data-note">换机请优先用上方迁移包；这里只导出数据，不含密钥与登录态。</p>
            <div className="settings-data-actions">
              <a className="button secondary-button" href="/api/export" download><Download size={14} />导出 JSON</a>
              <a className="button secondary-button" href="/api/backup" download><DatabaseBackup size={14} />备份 SQLite</a>
            </div>
          </details>
        </section>
      </>}
    </div>
  </div>;
}

function SkillGuideSection({ notify, onOpenSkills, onOpenEvolution }) {
  const [skills, setSkills] = useState([]);
  const [selectedId, setSelectedId] = useState('wechat-article');
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let stopped = false;
    setLoading(true); setError('');
    api('/skills')
      .then(data => {
        if (stopped) return;
        const items = data.items ?? [];
        setSkills(items);
        const preferred = items.find(item => item.id === 'wechat-article') ?? items[0];
        setSelectedId(preferred?.id ?? '');
      })
      .catch(err => { if (!stopped) setError(err.message); })
      .finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; };
  }, []);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return undefined; }
    let stopped = false;
    api(`/skills/${encodeURIComponent(selectedId)}`)
      .then(data => { if (!stopped) setDetail(data); })
      .catch(err => { if (!stopped) setError(err.message); });
    return () => { stopped = true; };
  }, [selectedId]);

  const copy = async (text, label) => {
    try { await navigator.clipboard.writeText(text); notify?.(`${label}已复制`); }
    catch { notify?.('复制失败，请手动选择文本', 'error'); }
  };

  const prompt = detail?.guide?.prompt || '';

  return <section className="settings-section skill-guide-section settings-section-compact">
    <div className="settings-heading">
      <div>
        <h2>写稿 Skills</h2>
        <p>约定以线上为准：Agent 经 MCP <code>wechat_get_skill</code> 拉取后再写稿；这里可预览或复制提示词。</p>
      </div>
      <BookOpenText size={17} />
    </div>
    {loading ? <div className="empty-small"><LoaderCircle size={17} className="spin" />正在读取 Skill…</div> : null}
    {error ? <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div> : null}
    {!loading && !skills.length ? <p className="settings-data-note">未找到 skills/ 目录。</p> : null}
    {skills.length > 1 ? (
      <label className="skill-guide-select">
        <span>选用 Skill</span>
        <select value={selectedId} onChange={event => setSelectedId(event.target.value)}>
          {skills.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
        </select>
      </label>
    ) : null}
    <div className="skill-guide-actions">
      {onOpenSkills ? <button type="button" className="button secondary-button" onClick={onOpenSkills}><ScrollText size={14} />打开 Skills</button> : null}
      {onOpenEvolution ? <button type="button" className="button secondary-button" onClick={onOpenEvolution}><TrendingUp size={14} />进化记忆</button> : null}
      {prompt ? <button type="button" className="button secondary-button" onClick={() => copy(prompt, '提示词')}><Copy size={14} />复制提示词</button> : null}
    </div>
    {prompt ? (
      <details className="settings-advanced skill-guide-prompt-disclosure">
        <summary><span>查看提示词</span><ChevronDown size={15} /></summary>
        <pre className="skill-guide-full">{prompt}</pre>
      </details>
    ) : null}
  </section>;
}

function ArticleDetailDrawer({ articleId, refreshKey, onClose, onOpenArticle }) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [metric, setMetric] = useState('reads');
  const requestRef = useRef(0);
  const loadDetail = async ({ silent = false } = {}) => {
    const requestId = ++requestRef.current;
    if (!silent) { setLoading(true); setError(''); setDetail(null); }
    try {
      const data = await api(`/wechat/articles/${encodeURIComponent(articleId)}?historyLimit=120`);
      if (requestId !== requestRef.current) return;
      setDetail(data);
      setError('');
    } catch (err) {
      if (requestId !== requestRef.current) return;
      if (!silent) setError(err.message);
    } finally {
      // 静默刷新也会抬高 requestId；若只在非 silent 时关 loading，首屏会永远转圈。
      if (requestId === requestRef.current) setLoading(false);
    }
  };
  useEffect(() => { loadDetail({ silent: false }); }, [articleId]);
  useEffect(() => {
    if (!refreshKey || !detail) return undefined;
    loadDetail({ silent: true });
  }, [refreshKey]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      loadDetail({ silent: true });
    }, 8000);
    return () => window.clearInterval(timer);
  }, [articleId]);
  useEffect(() => {
    const onKeyDown = event => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);
  const article = detail?.article;
  const metrics = [...new Map((detail?.metrics ?? []).map(item => [`${item.name}|${item.period ?? ''}`, item])).values()];
  const history = detail?.history ?? [];
  const articleUrl = article?.url && (() => { try { const url = new URL(article.url); return url.pathname === '/' ? '' : article.url; } catch { return ''; } })();
  return <div className="drawer-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><aside className="workflow-drawer article-detail-drawer">
    <div className="drawer-heading"><div><h2>{article?.title || '文章详情'}</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={17} /></button></div>
    {loading ? <div className="empty-state"><div className="empty-icon"><LoaderCircle size={19} className="spin" /></div><strong>正在读取文章…</strong></div> : error ? <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div> : detail && <>
      <div className="article-detail-meta"><span>{article.author || '公众号'}</span><i />{article.publishedAt ? <span>发布于 {formatDate(article.publishedAt)}</span> : <span>发布时间未知</span>}<i /><span>采集于 {formatDate(article.lastSeenAt)}</span></div>
      {article.summary && <p className="article-detail-summary">{article.summary}</p>}
      <div className="article-detail-actions">{articleUrl && <button className="button secondary-button" onClick={() => onOpenArticle ? onOpenArticle(articleUrl) : window.open(articleUrl, '_blank', 'noopener')}><ArrowUpRightFromSquare size={14} />查看原文</button>}</div>
      <div className="article-detail-stats">{[['reads', '阅读量'], ['likes', '点赞'], ['shares', '分享'], ['favorites', '收藏']].map(([field, label]) => <div key={field}><span>{label}</span><strong>{(field === 'reads' ? (article.reads ?? article.readers) : article[field])?.toLocaleString('zh-CN') ?? '—'}</strong></div>)}</div>
      {history.length > 1 && <section className="article-history-chart"><div className="article-history-head"><strong>指标历史</strong><div className="segmented small">{[['reads', '阅读量'], ['likes', '点赞'], ['shares', '分享']].map(([value, label]) => <button key={value} className={metric === value ? 'selected' : ''} onClick={() => setMetric(value)}>{label}</button>)}</div></div><MiniTrend points={history} metric={metric} /></section>}
      <section className="article-detail-section"><div className="section-heading"><div><h2>全部采集指标</h2></div><span className="count-label">{metrics.length} 项</span></div>{metrics.length ? <div className="wechat-metrics-grid">{metrics.map((item, index) => <div className="wechat-metric-cell" key={`${item.name}-${item.period ?? 'total'}-${index}`}><span>{item.name}{item.period ? ` · ${item.period}` : ''}</span><strong>{Number(item.value).toLocaleString('zh-CN')}{item.unit && item.unit !== 'count' ? ` ${item.unit}` : ''}</strong></div>)}</div> : <p className="content-sort-note">这次采集没有读取到统计指标。</p>}</section>
      <section className="article-detail-section"><div className="section-heading"><div><h2>采集快照</h2></div><span className="count-label">{detail.snapshots?.length ?? 0} 次</span></div>{detail.snapshots?.length ? <div className="snapshot-table">{detail.snapshots.map(snapshot => { const values = detail.history.find(item => item.capturedAt === snapshot.capturedAt) ?? {}; return <div className="snapshot-table-row" key={`${snapshot.capturedAt}-${snapshot.createdAt}`}><time>{formatDate(snapshot.capturedAt)}</time><span>阅读量 {values.reads?.toLocaleString('zh-CN') ?? values.readers?.toLocaleString('zh-CN') ?? '—'}</span><span>点赞 {values.likes?.toLocaleString('zh-CN') ?? '—'}</span><span>分享 {values.shares?.toLocaleString('zh-CN') ?? '—'}</span></div>; })}</div> : <p className="content-sort-note">暂无快照。</p>}</section>
    </>}
  </aside></div>;
}

function MiniTrend({ points, metric }) {
  const values = points.map(point => ({
    time: Date.parse(point.capturedAt),
    value: metric === 'reads' ? (point.reads ?? point.readers) : point[metric],
  })).filter(point => Number.isFinite(point.time) && point.value !== null && point.value !== undefined);
  if (values.length < 2) return <p className="content-sort-note">至少需要两次采集才能画出趋势。</p>;
  const width = 560; const height = 160; const left = 46; const right = 12; const top = 16; const bottom = 26;
  const max = Math.max(1, ...values.map(point => point.value)) * 1.1;
  const minTime = values[0].time; const maxTime = values.at(-1).time || minTime + 1;
  const x = point => left + (point.time - minTime) / Math.max(1, maxTime - minTime) * (width - left - right);
  const y = point => height - bottom - point.value / max * (height - top - bottom);
  const path = values.map((point, index) => `${index ? 'L' : 'M'}${x(point).toFixed(1)},${y(point).toFixed(1)}`).join(' ');
  return <div className="mini-trend"><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="指标趋势"><defs><linearGradient id="mini-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#1f2de6" stopOpacity=".18" /><stop offset="100%" stopColor="#1f2de6" stopOpacity="0" /></linearGradient></defs>{[0, 1, 2].map(index => { const value = max * index / 2; const yy = height - bottom - value / max * (height - top - bottom); return <g key={index}><line x1={left} x2={width - right} y1={yy} y2={yy} className="chart-gridline" /><text x={left - 8} y={yy + 4} textAnchor="end">{Math.round(value).toLocaleString('zh-CN')}</text></g>; })}<path d={`${path} L${x(values.at(-1))},${height - bottom} L${x(values[0])},${height - bottom} Z`} fill="url(#mini-fill)" /><path d={path} className="chart-line" />{values.map(point => <circle key={point.time} cx={x(point)} cy={y(point)} r="3" className="chart-point"><title>{formatDate(point.time)}：{point.value.toLocaleString('zh-CN')}</title></circle>)}</svg></div>;
}

function WechatAdminPage({ status, error, busy, onOpen, onReload, onClose, onSignOut }) {
  const loggedIn = Boolean(status.loggedIn);
  const open = Boolean(status.open);
  const loading = status.status === 'opening' || status.status === 'loading';
  const loginRequired = status.status === 'login_required';
  const collection = status.collection ?? { status: 'idle' };
  const collecting = collection.status === 'running';
  const [qrStamp, setQrStamp] = useState(Date.now());
  const [qrFailed, setQrFailed] = useState(false);
  useEffect(() => {
    setQrStamp(Date.now());
    setQrFailed(false);
  }, [status.qrVersion, status.status]);
  const qrSrc = `/api/wechat/browser/qr?ts=${qrStamp}`;
  const statusLabel = loggedIn ? '已登录' : loginRequired ? '等待扫码' : loading ? '正在加载' : status.status === 'load_failed' ? '加载失败' : open ? '后台已打开' : '未打开';
  return <div className="wechat-admin-page">
    {error && <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{formatCollectError(error)}</span></div>}
    {!error && <section className="wechat-admin-status"><span className={`wechat-admin-status-dot ${loggedIn ? 'online' : loading ? 'loading' : status.status === 'load_failed' ? 'failed' : ''}`} /><div><strong>{statusLabel}</strong><span>{loggedIn ? '采集扫码有效，可以去「数据采集」开始采集。' : loading ? '正在自动打开微信登录页并探测登录态。' : loginRequired ? '用微信扫描下方二维码；登录成功后页面会自动更新。' : status.error || '正在准备登录页；若长时间无反应，可手动重试。'}</span></div>{status.title && <small>{status.title}</small>}</section>}
    {collecting && <section className="wechat-progress"><div className="wechat-progress-copy"><LoaderCircle size={15} className="spin" /><strong>{collection.phase === 'reading' ? `正在读取第 ${collection.page ?? 0} 屏` : collection.phase === 'saving' ? '正在保存文章' : '正在准备公众号页面'}</strong><span>已发现 {collection.items ?? 0} 篇</span></div><div className="wechat-progress-track"><i /></div></section>}
    <section className="wechat-login-card">
      {loggedIn ? <div className="wechat-login-success"><span className="wechat-login-success-icon"><Check size={24} /></span><strong>采集扫码已登录</strong><span>服务端会话已保存。关闭页面不会退出采集会话，下次启动会自动复用。</span><div className="wechat-toolbar-actions wechat-login-success-actions"><button className="button primary-button" onClick={() => window.location.hash = 'sync'}><Download size={14} />去数据采集</button><button className="button secondary-button" onClick={onSignOut} disabled={busy || collecting}><LogOut size={14} />退出采集会话</button></div></div>
        : loginRequired ? <div className="wechat-qr-panel">{qrFailed ? <div className="wechat-qr-fallback"><CircleHelp size={22} /><strong>二维码加载失败</strong><span>点击「刷新二维码」重新生成。</span></div> : <img className="wechat-qr-image" src={qrSrc} alt="公众号登录二维码" onError={() => setQrFailed(true)} />}<div className="wechat-qr-copy"><strong>微信扫码登录</strong><span>打开微信「扫一扫」，扫描二维码并在手机上确认。</span><small>二维码由服务端 Chromium 生成，不会上传账号密码。</small>{open && !loggedIn && <div className="wechat-toolbar-actions wechat-qr-actions"><button className="button primary-button" onClick={onReload} disabled={busy}>{busy ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}刷新二维码</button><button className="button secondary-button" onClick={onClose} disabled={busy || collecting}><X size={14} />关闭后台</button></div>}</div></div>
          : <div className="wechat-login-empty"><Globe2 size={26} /><strong>{loading || busy ? '正在打开扫码登录页' : '登录态探测未完成'}</strong><span>{loading || busy ? '会复用本机已保存的扫码会话，首次可能需要几秒。' : '可手动再试一次；成功后会自动显示二维码或登录结果。'}</span>{!loading && <button className="button primary-button" onClick={onOpen} disabled={busy}><ArrowUpRightFromSquare size={14} />重新探测登录</button>}{open && !loading && <button className="button secondary-button" onClick={onReload} disabled={busy}><RefreshCw size={14} />刷新二维码</button>}</div>}
    </section>
    <footer className="wechat-admin-footer"><span>登录会话保存在本机数据目录</span><span>二维码只在登录页可见</span></footer>
  </div>;
}

function LogsPage({ active = true }) {
  const levels = ['全部', 'info', 'warn', 'error'];
  const levelLabels = { info: '信息', warn: '警告', error: '错误' };
  const [items, setItems] = useState([]);
  const [level, setLevel] = useState('全部');
  const [keyword, setKeyword] = useState('');
  const [applied, setApplied] = useState('');
  const [hideNoise, setHideNoise] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const load = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '200' });
      if (level !== '全部') params.set('level', level);
      if (applied) params.set('q', applied);
      const result = await api(`/logs?${params.toString()}`);
      setItems(Array.isArray(result?.items) ? result.items : []);
      setError('');
    } catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [level, applied]);
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(load, 5000);
    return () => window.clearInterval(timer);
  }, [level, applied, active]);
  useEffect(() => { const timer = window.setTimeout(() => setApplied(keyword.trim()), 300); return () => window.clearTimeout(timer); }, [keyword]);
  const visible = hideNoise
    ? items.filter(item => !(item.source === 'http' && item.level === 'info' && /→\s*(2\d\d|304)\b/.test(String(item.message ?? ''))))
    : items;
  const collapsed = useMemo(() => {
    const groups = [];
    for (const item of visible) {
      const prev = groups.at(-1);
      if (prev && prev.message === item.message && prev.level === item.level && prev.source === item.source) {
        prev.count += 1;
        continue;
      }
      groups.push({ ...item, count: 1 });
    }
    return groups;
  }, [visible]);
  const clearAll = async () => {
    setClearing(true);
    try { await api('/logs', { method: 'DELETE' }); setConfirmClear(false); await load(); }
    catch (clearError) { setError(clearError.message); }
    finally { setClearing(false); }
  };
  return <div className="logs-page">
    <div className="log-toolbar">
      <div className="segmented">{levels.map(item => <button key={item} className={level === item ? 'selected' : ''} onClick={() => setLevel(item)}>{item === '全部' ? '全部' : levelLabels[item]}</button>)}</div>
      <label className="inline-search"><Search size={15} /><input aria-label="搜索日志" value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="搜索日志内容" /></label>
      <label className="log-noise-toggle"><input type="checkbox" checked={hideNoise} onChange={event => setHideNoise(event.target.checked)} />隐藏成功请求</label>
      <button className="button secondary-button" onClick={load} disabled={loading}>{loading ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}刷新</button>
      <button className="button secondary-button danger-quiet log-clear-button" onClick={() => setConfirmClear(true)} disabled={!items.length}><X size={14} />清空日志</button>
    </div>
    {error && <p className="article-page-note" role="alert">日志加载失败：{error}</p>}
    <div className="log-list">{collapsed.map(item => <article className={`log-row log-${item.level}`} key={item.id}><time>{formatDate(item.createdAt)}</time><span className={`log-level log-level-${item.level}`}>{levelLabels[item.level] ?? item.level}</span><code className="log-source">{item.source}</code><div className="log-copy"><strong>{item.message}{item.count > 1 ? <span className="log-repeat-count"> ×{item.count}</span> : null}</strong>{item.detail && <details><summary>详情</summary><pre>{item.detail}</pre></details>}</div></article>)}{!collapsed.length && !loading && <div className="empty-state"><div className="empty-icon"><Terminal size={19} /></div><strong>{items.length ? '没有符合筛选的日志' : '还没有日志'}</strong><span>{items.length ? '关闭「隐藏成功请求」，或换一个级别再看。' : '开始采集或调用 API 后，这里会记录运行情况。'}</span></div>}{loading && !items.length && <div className="empty-state"><div className="empty-icon"><LoaderCircle size={19} className="spin" /></div><strong>正在加载日志…</strong></div>}</div>
    {confirmClear && <ConfirmDialog title="清空全部日志？" description="所有运行日志将被删除，操作不可撤销。" confirmLabel="清空日志" busy={clearing} onCancel={() => setConfirmClear(false)} onConfirm={clearAll} />}
  </div>;
}

function ConfirmDialog({ title, description, confirmLabel = '确认删除', busy = false, onCancel, onConfirm }) {
  return <div className="confirm-scrim" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel?.(); }}><div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-label={title}><div className="confirm-icon"><CircleHelp size={18} /></div><div className="confirm-copy"><strong>{title}</strong><p>{description}</p></div><div className="confirm-actions"><button className="button secondary-button" disabled={busy} onClick={onCancel}>取消</button><button className="button danger-button" disabled={busy} onClick={onConfirm}>{busy ? <LoaderCircle size={14} className="spin" /> : <X size={14} />}{confirmLabel}</button></div></div></div>;
}

function PasswordPromptDialog({ title, description, confirmLabel = '确认', onCancel, onConfirm }) {
  const [password, setPassword] = useState('');
  const inputRef = useRef(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  const submit = event => {
    event.preventDefault();
    if (!String(password || '').trim()) return;
    onConfirm?.(password);
  };
  return <div
    className="confirm-scrim mcp-password-scrim"
    onMouseDown={event => { if (event.target === event.currentTarget) onCancel?.(); }}
  >
    <form className="confirm-dialog mcp-password-dialog" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit}>
      <div className="confirm-icon"><Plug size={18} /></div>
      <div className="confirm-copy">
        <strong>{title}</strong>
        {description ? <p>{description}</p> : null}
        <label className="form-field mcp-password-dialog-field">
          <span>访问密码</span>
          <input
            ref={inputRef}
            type="password"
            value={password}
            autoComplete="current-password"
            spellCheck={false}
            placeholder="与「常用」访问密码相同"
            onChange={event => setPassword(event.target.value)}
          />
        </label>
      </div>
      <div className="confirm-actions">
        <button type="button" className="button secondary-button" onClick={onCancel}>取消</button>
        <button type="submit" className="button primary-button" disabled={!String(password || '').trim()}>
          <Copy size={14} />{confirmLabel}
        </button>
      </div>
    </form>
  </div>;
}

function formatInterval(minutes) {
  const value = Number(minutes);
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value % 1440 === 0) return `${value / 1440} 天`;
  if (value % 60 === 0) return `${value / 60} 小时`;
  return `${value} 分钟`;
}

function formatDate(date) {
  if (!date) return '';
  const value = new Date(date);
  if (!Number.isFinite(value.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(value);
}

function pageTypeLabel(type) {
  return { published: '已发表文章', drafts: '后台草稿', analytics: '数据分析' }[type] ?? type ?? '微信后台';
}

function formatCollectError(message) {
  const text = String(message || '');
  if (/playwright|Executable doesn't exist|chromium/i.test(text)) {
    return '采集浏览器未安装。请在本机运行 npx playwright install chromium 后重试。';
  }
  return text;
}

window.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    (document.getElementById('article-search') || document.getElementById('global-search'))?.focus();
  }
});
createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AuthGate>
      {({ setAuth }) => <App onAuthChange={setAuth} />}
    </AuthGate>
  </React.StrictMode>,
);
