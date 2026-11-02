import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  Activity, ArrowDownRight, ArrowUpRight, ArrowUpRightFromSquare, Bell, BookOpenText, Bot,
  Check, CheckCheck, ChevronDown, ChevronRight, CircleHelp, Clock3, Command, FileCheck2,
  FileText, Filter, Gauge, Globe2, Headphones, Layers3, LoaderCircle, LogOut, Menu, MoreHorizontal,
  PanelLeftClose, Plus, Puzzle, Search, Send, Settings2, ShieldCheck, Sparkles, Tags,
  ThumbsDown, ThumbsUp, TrendingUp, WandSparkles, X,
} from 'lucide-react';
import './styles.css';

const pageIds = ['home', 'topics', 'articles', 'tasks', 'wechat', 'wechat-admin', 'plugins', 'settings'];
const initialPage = () => pageIds.includes(window.location.hash.slice(1)) ? window.location.hash.slice(1) : 'home';
const navGroups = [
  { label: '工作区', items: [{ id: 'home', label: '工作台', icon: Gauge }, { id: 'topics', label: '选题中心', icon: TrendingUp }, { id: 'articles', label: '文章库', icon: FileText }, { id: 'tasks', label: 'Agent 任务', icon: Bot }, { id: 'wechat', label: '公众号内容', icon: BookOpenText }, { id: 'wechat-admin', label: '公众号后台', icon: Globe2 }] },
  { label: '管理', items: [{ id: 'plugins', label: '插件中心', icon: Puzzle }, { id: 'settings', label: '公众号设置', icon: Settings2 }] },
];

const stateLabel = {
  created: '已创建', planning: '规划中', collecting: '找选题', drafting: '写作中', validating: '内容检查',
  awaiting_approval: '待审核', draft_ready: '草稿已生成', scheduled: '已排期', publishing: '发布中', reconciling: '确认状态',
  succeeded: '已发布', failed: '失败', cancelled: '已退回', expired: '已过期', unknown: '待确认',
};

marked.setOptions({ gfm: true, breaks: true });

function renderMarkdown(markdown, title) {
  const source = String(markdown ?? '');
  const heading = source.match(/^#\s+([^\r\n]+)\s*\r?\n+/);
  const content = heading && heading[1].trim() === String(title ?? '').trim() ? source.slice(heading[0].length) : source;
  return { __html: DOMPurify.sanitize(marked.parse(content), {
    ALLOWED_TAGS: ['p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'a', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr'],
    ALLOWED_ATTR: ['href', 'target', 'rel'],
  }) };
}

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? '请求失败');
  return data;
}

function userFacingDesktopError(error) {
  return String(error?.message ?? error ?? '')
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '') || '桌面操作失败，请重试。';
}

function App() {
  const [page, setPage] = useState(initialPage);
  const [overview, setOverview] = useState(null);
  const [topics, setTopics] = useState([]);
  const [articles, setArticles] = useState([]);
  const [workflows, setWorkflows] = useState([]);
  const [plugins, setPlugins] = useState([]);
  const [account, setAccount] = useState(null);
  const [selectedWorkflow, setSelectedWorkflow] = useState(null);
  const [selectedArticle, setSelectedArticle] = useState(null);
  const [query, setQuery] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [mobileNav, setMobileNav] = useState(false);
  const [topicFilter, setTopicFilter] = useState('全部');
  const [articleTab, setArticleTab] = useState('全部');
  const [wechatStatus, setWechatStatus] = useState({ supported: Boolean(window.wechatDesktop), open: false, loggedIn: false, url: '', title: '' });
  const [wechatContents, setWechatContents] = useState([]);
  const [wechatSyncRuns, setWechatSyncRuns] = useState([]);
  const [wechatBusy, setWechatBusy] = useState(false);
  const [wechatError, setWechatError] = useState('');
  const [wechatProgress, setWechatProgress] = useState(null);
  const [desktopConfig, setDesktopConfig] = useState(null);
  const [desktopConfigBusy, setDesktopConfigBusy] = useState(false);
  const wechatViewportRef = useRef(null);

  const refresh = async () => {
    const [home, topicData, articleData, taskData, pluginData, accountData] = await Promise.all([
      api('/overview'), api('/topics'), api('/articles'), api('/tasks'), api('/plugins'), api('/settings/account'),
    ]);
    setOverview(home); setTopics(topicData); setArticles(articleData); setWorkflows(taskData); setPlugins(pluginData); setAccount(accountData);
  };

  const refreshWorkflowData = async () => {
    const [home, articleData, taskData] = await Promise.all([api('/overview'), api('/articles'), api('/tasks')]);
    setOverview(home); setArticles(articleData); setWorkflows(taskData);
  };

  const refreshWechatData = async () => {
    const fetchAllContent = async () => {
      const all = [];
      for (let offset = 0; offset < 10000; offset += 500) {
        const page = await api(`/wechat/content?limit=500&offset=${offset}`);
        const items = page.items ?? page;
        all.push(...items);
        if (items.length < 500) break;
      }
      return all;
    };
    const [contentData, runData] = await Promise.all([fetchAllContent(), api('/wechat/sync-runs?limit=200')]);
    setWechatContents(contentData);
    setWechatSyncRuns(runData.items ?? runData);
  };

  const refreshDesktopConfig = async () => {
    if (!window.wechatDesktop) { setDesktopConfig(null); return; }
    setDesktopConfig(await window.wechatDesktop.getConfig());
  };

  const saveDesktopConfig = async config => {
    if (!window.wechatDesktop) throw new Error('请在 Electron 桌面应用中配置接口凭据');
    setDesktopConfigBusy(true);
    try {
      const saved = await window.wechatDesktop.saveConfig(config);
      setDesktopConfig(saved);
      await refresh();
      await refreshWechatStatus();
      setToast('接口配置已加密保存，本地服务已重启');
    } finally { setDesktopConfigBusy(false); }
  };

  const importDesktopConfig = async () => {
    if (!window.wechatDesktop) return;
    setDesktopConfigBusy(true);
    try {
      const saved = await window.wechatDesktop.importEnvConfig();
      if (saved?.canceled) return;
      setDesktopConfig(saved);
      await refresh();
      await refreshWechatStatus();
      setToast('配置已从文件导入并加密保存，本地服务已重启');
    } catch (error) { setToast(error.message); }
    finally { setDesktopConfigBusy(false); }
  };

  const updateWechatViewBounds = () => {
    const desktop = window.wechatDesktop;
    const element = wechatViewportRef.current;
    if (!desktop) return;
    if (page !== 'wechat-admin' || !wechatStatus.open || !element) {
      desktop.setBounds(null);
      return;
    }
    const rect = element.getBoundingClientRect();
    const pinnedHeader = document.querySelector('.wechat-page > .section-title')?.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top, pinnedHeader?.bottom ?? 0);
    const right = Math.min(window.innerWidth, rect.right);
    const bottom = Math.min(window.innerHeight, rect.bottom);
    if (right <= left || bottom <= top) {
      desktop.setBounds(null);
      return;
    }
    desktop.setBounds({ x: left, y: top, width: right - left, height: bottom - top });
  };

  const refreshWechatStatus = async () => {
    if (!window.wechatDesktop) {
      setWechatStatus({ supported: false, open: false, loggedIn: false, url: '', title: '' });
      return;
    }
    try {
      const state = await window.wechatDesktop.getStatus();
      setWechatStatus({ ...state, supported: true, open: Boolean(state.open ?? state.visible), loggedIn: Boolean(state.loggedIn ?? state.status === 'page_loaded') });
    }
    catch (error) { setWechatError(userFacingDesktopError(error)); }
  };

  const openArticle = async articleId => {
    try {
      const article = await api(`/articles/${articleId}`);
      setSelectedArticle(article);
      choosePage('articles');
    } catch (error) { setToast(error.message); }
  };

  const openWechatArticle = async url => {
    try { await window.wechatDesktop?.openArticle(url); }
    catch (error) { setWechatError(userFacingDesktopError(error)); }
  };

  const openWechatLogin = async () => {
    if (!window.wechatDesktop) return;
    setWechatError('');
    setWechatStatus(current => ({ ...current, supported: true, open: true, loggedIn: false, status: 'opening', title: '', url: '', error: '' }));
    try {
      await window.wechatDesktop.open();
      const state = await window.wechatDesktop.getStatus();
      setWechatStatus({ ...state, supported: true, open: Boolean(state.open ?? state.visible), loggedIn: Boolean(state.loggedIn ?? state.status === 'page_loaded') });
      requestAnimationFrame(updateWechatViewBounds);
    } catch (error) { setWechatError(userFacingDesktopError(error)); }
  };

  const syncWechatPage = async (pageType, days) => {
    if (!window.wechatDesktop) return;
    let currentStatus;
    try {
      currentStatus = await window.wechatDesktop.getStatus();
      setWechatStatus({ ...currentStatus, supported: true, open: Boolean(currentStatus.open ?? currentStatus.visible), loggedIn: Boolean(currentStatus.loggedIn) });
    } catch (error) {
      setWechatError(userFacingDesktopError(error));
      return;
    }
    if (!currentStatus.open || !currentStatus.loggedIn) {
      choosePage('wechat-admin');
      setToast(currentStatus.status === 'login_required' ? '公众号登录已失效，请重新扫码后再采集' : '已打开公众号后台，请确认登录状态后开始采集');
      return;
    }
    setWechatBusy(true);
    setWechatProgress({ phase: 'starting', page: 0, items: 0 });
    setWechatError('');
    try {
      const result = await window.wechatDesktop.syncCurrentPage({ pageType: pageType || '', days });
      await Promise.all([refreshWechatData(), refreshWechatStatus()]);
      const scopeLabel = days ? `最近 ${days} 天` : '全部历史';
      const caveat = [result.filteredOutCount ? `范围外 ${result.filteredOutCount} 篇` : '', result.undatedCount ? `${result.undatedCount} 条日期未知` : '', result.capped ? '已达到采集保护上限' : ''].filter(Boolean).join('；');
      setToast(`完成${scopeLabel}采集：${result.itemCount ?? 0} 篇，${result.pageCount ?? 1} 屏，新增 ${result.insertedCount ?? 0}，更新 ${result.updatedCount ?? 0}${caveat ? `；${caveat}` : ''}`);
    } catch (error) { setWechatError(userFacingDesktopError(error)); }
    finally { setWechatBusy(false); setWechatProgress(null); }
  };

  const importWechatCsv = async (pageType, days) => {
    if (!window.wechatDesktop) return;
    setWechatBusy(true);
    setWechatError('');
    try {
      const result = await window.wechatDesktop.importCsv({ pageType: pageType || '', days });
      if (result?.canceled) return;
      await Promise.all([refreshWechatData(), refreshWechatStatus()]);
      setToast(`导入完成：${result.itemCount ?? 0} 篇${result.filteredOutCount ? `，超出时间范围 ${result.filteredOutCount} 篇` : ''}${result.undatedCount ? `，日期未知 ${result.undatedCount} 篇` : ''}`);
    } catch (error) { setWechatError(userFacingDesktopError(error)); }
    finally { setWechatBusy(false); }
  };

  const signOutWechat = async () => {
    if (!window.wechatDesktop) return;
    setWechatError('');
    try {
      await window.wechatDesktop.signOut();
      await refreshWechatStatus();
    } catch (error) { setWechatError(userFacingDesktopError(error)); }
  };

  useEffect(() => { refresh().catch(error => setToast(error.message)); }, []);
  useEffect(() => {
    if (page === 'settings') refreshDesktopConfig().catch(error => setToast(error.message));
  }, [page]);
  useEffect(() => {
    const syncRoute = () => setPage(initialPage());
    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, []);
  useEffect(() => {
    if (page !== 'tasks') return undefined;
    const timer = window.setInterval(() => {
      refreshWorkflowData().catch(() => {});
    }, 1200);
    return () => window.clearInterval(timer);
  }, [page]);
  useEffect(() => {
    if (page === 'articles') refreshWorkflowData().catch(error => setToast(error.message));
  }, [page]);
  useEffect(() => {
    if (!['wechat', 'wechat-admin'].includes(page)) {
      window.wechatDesktop?.setBounds(null);
      window.wechatDesktop?.close().catch(() => {});
      return undefined;
    }
    refreshWechatStatus();
    if (page === 'wechat') refreshWechatData().catch(error => setWechatError(error.message));
    const desktop = window.wechatDesktop;
    if (!desktop) return undefined;
    if (page === 'wechat-admin') {
      setWechatStatus(current => ({ ...current, supported: true, open: true, status: 'opening', loggedIn: false }));
      desktop.open().then(refreshWechatStatus).catch(error => setWechatError(userFacingDesktopError(error)));
      requestAnimationFrame(updateWechatViewBounds);
    } else {
      desktop.setBounds(null);
    }
    const unsubscribe = desktop.onStatus?.(state => setWechatStatus({ ...state, supported: true, open: Boolean(state.open ?? state.visible), loggedIn: Boolean(state.loggedIn ?? state.status === 'page_loaded') }));
    const unsubscribeProgress = desktop.onSyncProgress?.(progress => setWechatProgress(progress));
    const updateBounds = () => updateWechatViewBounds();
    window.addEventListener('resize', updateBounds);
    window.addEventListener('scroll', updateBounds, true);
    return () => {
      window.removeEventListener('resize', updateBounds);
      window.removeEventListener('scroll', updateBounds, true);
      desktop.setBounds(null);
      unsubscribe?.();
      unsubscribeProgress?.();
    };
  }, [page]);
  useEffect(() => {
    if (page === 'wechat-admin' && wechatStatus.open) {
      requestAnimationFrame(updateWechatViewBounds);
      return undefined;
    }
    if (page !== 'wechat-admin') window.wechatDesktop?.setBounds(null);
    return undefined;
  }, [page, wechatStatus.open]);
  useEffect(() => {
    if (!toast) return undefined;
    const timeout = window.setTimeout(() => setToast(''), 3200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const pageTitle = useMemo(() => ({ home: '工作台', topics: '选题中心', articles: '文章库', tasks: 'Agent 任务', wechat: '公众号内容', 'wechat-admin': '公众号后台', plugins: '插件中心', settings: '公众号设置' }[page]), [page]);
  const discoverTopics = async (topicPrompt = '') => {
    setBusy(true);
    try {
      const result = await api('/topics/discover', { method: 'POST', body: { prompt: topicPrompt } });
      await refresh();
      setTopicFilter('AI推荐');
      setPage('topics');
      window.location.hash = 'topics';
      setToast(`已生成 ${result.topics.length} 条 AI 选题建议，外部事实发布前仍需核实`);
    } catch (error) { setToast(error.message); }
    finally { setBusy(false); }
  };

  const runTask = async (taskPrompt, topicId) => {
    const topicOnlyRequest = !topicId && /(?:找|寻找|发现|推荐|生成).{0,24}(?:选题|话题)/u.test(taskPrompt) && !/(?:文章|正文|大纲|发布|草稿)/u.test(taskPrompt);
    if (topicOnlyRequest) return discoverTopics(taskPrompt);
    setBusy(true);
    try {
      const result = await api('/tasks', { method: 'POST', body: { prompt: taskPrompt, topicId } });
      await refresh();
      setSelectedWorkflow(result.workflow);
      setPage('tasks');
      window.location.hash = 'tasks';
      setPrompt('');
      setToast('任务已创建，Agent 正在执行');
    } catch (error) { setToast(error.message); }
    finally { setBusy(false); }
  };

  const decide = async (workflowId, decision) => {
    setBusy(true);
    try {
      const workflow = await api(`/tasks/${workflowId}/approval`, { method: 'POST', body: { decision } });
      setSelectedWorkflow(workflow);
      await refresh();
      setToast(decision === 'approve' ? '发布审批已完成' : '已退回文章，未提交发布');
    } catch (error) { setToast(error.message); }
    finally { setBusy(false); }
  };

  const replay = async workflowId => {
    setBusy(true);
    try {
      const result = await api(`/tasks/${workflowId}/replay`, { method: 'POST', body: {} });
      await refresh();
      setSelectedWorkflow(result.workflow);
      setPage('tasks');
      window.location.hash = 'tasks';
      setToast('已复制任务参数，开始新的运行记录');
    } catch (error) { setToast(error.message); }
    finally { setBusy(false); }
  };

  const choosePage = id => { setPage(id); if (window.location.hash !== `#${id}`) window.location.hash = id; setMobileNav(false); setSelectedWorkflow(null); };

  return <div className={`app-shell ${page === 'wechat' ? 'app-shell-wechat' : ''} ${page === 'wechat-admin' ? 'app-shell-wechat-admin' : ''}`}>
    <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
      <div className="brand-row"><div className="brand-mark"><Layers3 size={19} strokeWidth={2.3} /></div><span className="brand-name">稿序</span><button className="icon-button sidebar-collapse" aria-label="收起侧栏"><PanelLeftClose size={17} /></button></div>
      <button className="workspace-switch"><span className="workspace-avatar">稿</span><span className="workspace-copy"><strong>稿序实验室</strong><small>个人工作区</small></span><ChevronDown size={15} /></button>
      <button className="create-task" onClick={() => { choosePage('tasks'); window.setTimeout(() => document.getElementById('agent-prompt')?.focus(), 0); }}><Plus size={16} />新建 Agent 任务<span>⌘ K</span></button>
      {navGroups.map(group => <div className="nav-group" key={group.label}><div className="nav-heading">{group.label}</div>{group.items.map(item => {
        const Icon = item.icon;
        const count = item.id === 'topics' ? topics.filter(topic => topic.status !== '忽略').length : item.id === 'tasks' ? workflows.filter(task => task.status === 'awaiting_approval').length : 0;
        return <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} onClick={() => choosePage(item.id)}><Icon size={17} strokeWidth={1.9} /><span>{item.label}</span>{count > 0 && <small>{count}</small>}</button>;
      })}</div>)}
      <div className="sidebar-bottom"><button className="nav-item help-item"><CircleHelp size={17} /><span>帮助与反馈</span><ArrowUpRightFromSquare size={13} /></button><div className="user-profile"><div className="user-avatar">开</div><div className="user-copy"><strong>开发者</strong><small>管理员</small></div><MoreHorizontal size={19} /></div></div>
    </aside>
    {mobileNav && <button className="mobile-scrim" aria-label="关闭导航" onClick={() => setMobileNav(false)} />}
    <main className="main-area">
      <header className="topbar"><div className="top-left"><button className="icon-button mobile-menu" aria-label="打开导航" onClick={() => setMobileNav(true)}><Menu size={19} /></button><span className="breadcrumb-muted">稿序实验室</span><ChevronRight size={14} className="crumb-chevron" /><span className="breadcrumb-current">{pageTitle}</span></div><div className="top-actions"><label className="search-control"><Search size={15} /><input id="global-search" value={query} onFocus={() => choosePage('articles')} onChange={event => setQuery(event.target.value)} placeholder="搜索文章" /><kbd>⌘ K</kbd></label><button className="icon-button notification-button" aria-label="通知"><Bell size={17} /><i /></button><div className="wx-connect"><span className={`connection-dot ${account?.mode === 'live' ? 'connected' : ''}`} />{account?.mode === 'live' ? '公众号已连接' : '开发者模式'}</div></div></header>
      <div className="content-wrap">
        {page === 'home' && <Dashboard overview={overview} workflows={workflows} onNavigate={choosePage} onRun={runTask} onDiscover={discoverTopics} busy={busy} prompt={prompt} setPrompt={setPrompt} onSelectWorkflow={setSelectedWorkflow} />}
        {page === 'topics' && <TopicsPage topics={topics} filter={topicFilter} setFilter={setTopicFilter} onRun={runTask} onDiscover={discoverTopics} busy={busy} onRefresh={refresh} notify={setToast} onNavigate={choosePage} />}
        {page === 'articles' && <ArticlesPage articles={articles} tab={articleTab} setTab={setArticleTab} onEdit={setSelectedArticle} onNew={async () => { try { const article = await api('/articles', { method: 'POST', body: { title: '', author: '', digest: '', content: '', status: '草稿' } }); await refresh(); setSelectedArticle(article); } catch (error) { setToast(error.message); } }} query={query} setQuery={setQuery} />}
        {page === 'tasks' && <TasksPage workflows={workflows} selected={selectedWorkflow} setSelected={setSelectedWorkflow} onDecide={decide} onReplay={replay} onOpenArticle={openArticle} busy={busy} prompt={prompt} setPrompt={setPrompt} onRun={runTask} />}
        {page === 'wechat' && <WechatContentPage
          account={account} status={wechatStatus} contents={wechatContents} syncRuns={wechatSyncRuns} progress={wechatProgress}
          error={wechatError} busy={wechatBusy} onOpenAdmin={() => choosePage('wechat-admin')}
          onSync={syncWechatPage} onImportCsv={importWechatCsv} onOpenArticle={openWechatArticle}
        />}
        {page === 'wechat-admin' && <WechatAdminPage
          status={wechatStatus} error={wechatError} viewportRef={wechatViewportRef}
          onOpen={openWechatLogin} onClose={() => window.wechatDesktop?.close().then(refreshWechatStatus)} onSignOut={signOutWechat}
        />}
        {page === 'plugins' && <PluginsPage plugins={plugins} onChange={async (id, enabled) => { try { await api(`/plugins/${id}`, { method: 'PATCH', body: { enabled } }); await refresh(); setToast(enabled ? '插件已启用' : '插件已停用'); } catch (error) { setToast(error.message); } }} />}
        {page === 'settings' && <SettingsPage account={account} onSave={async values => { try { await api('/settings/account', { method: 'PUT', body: values }); await refresh(); setToast('账号设置已保存'); } catch (error) { setToast(error.message); } }} desktopSupported={Boolean(window.wechatDesktop)} desktopConfig={desktopConfig} onSaveDesktopConfig={saveDesktopConfig} onImportDesktopConfig={importDesktopConfig} desktopConfigBusy={desktopConfigBusy} />}
      </div>
    </main>
    {selectedArticle && <ArticleEditor article={selectedArticle} onClose={() => setSelectedArticle(null)} onSave={async values => { try { await api(`/articles/${selectedArticle.id}`, { method: 'PUT', body: values }); await refresh(); setSelectedArticle(null); setToast('文章已保存'); } catch (error) { setToast(error.message); } }} />}
    {selectedWorkflow && page !== 'tasks' && <WorkflowDrawer workflow={selectedWorkflow} onClose={() => setSelectedWorkflow(null)} onDecide={decide} onReplay={replay} onOpenArticle={openArticle} busy={busy} />}
    {toast && <div className="toast"><Check size={16} />{toast}<button aria-label="关闭提示" onClick={() => setToast('')}><X size={14} /></button></div>}
  </div>;
}

function SectionTitle({ eyebrow, title, subtitle, action }) {
  return <div className="section-title"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action && <div className="section-action">{action}</div>}</div>;
}

function Dashboard({ overview, workflows, onNavigate, onRun, onDiscover, busy, prompt, setPrompt, onSelectWorkflow }) {
  const [taskText, setTaskText] = [prompt, setPrompt];
  const stats = overview?.stats ?? { topics: 0, articles: 0, pendingApproval: 0, published: 0 };
  const topTopics = overview?.topics ?? [];
  const activeTasks = workflows.slice(0, 4);
  return <>
    <div className="welcome-row"><div><div className="eyebrow">{new Intl.DateTimeFormat('zh-CN', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date())}</div><h1>内容工作台</h1><p>管理选题、文章与发布任务。</p></div><button className="button secondary-button" onClick={() => onNavigate('articles')}><BookOpenText size={16} />查看文章库</button></div>
    <section className="agent-compose"><div className="compose-head"><div className="compose-agent"><div className="agent-glyph"><Sparkles size={17} /></div><div><strong>稿序 Agent</strong><span>为你串联选题、写作与发布</span></div></div><span className="model-label"><i />{overview?.model?.configured ? '模型已接入' : '开发者模式'}</span></div><textarea id="agent-prompt" value={taskText} onChange={event => setTaskText(event.target.value)} placeholder="描述你想完成的内容任务" rows={2} /><div className="compose-footer"><button className="button secondary-button" onClick={() => onDiscover()} disabled={busy}><TrendingUp size={14} />发现选题</button><button className="button primary-button" disabled={busy || !taskText.trim()} onClick={() => onRun(taskText)}>{busy ? <LoaderCircle className="spin" size={16} /> : <Send size={15} />}开始执行</button></div></section>
    <section className="metric-row"><Metric label="待处理选题" value={stats.topics} delta="已排除收藏与忽略项" tone="green" icon={TrendingUp} onClick={() => onNavigate('topics')} /><Metric label="待处理文章" value={stats.articles} delta="草稿与审核中的文章" tone="blue" icon={FileText} onClick={() => onNavigate('articles')} /><Metric label="等待审核" value={stats.pendingApproval} delta={stats.pendingApproval ? '有内容需要你确认' : '当前无需处理'} tone="orange" icon={ShieldCheck} onClick={() => onNavigate('tasks')} /><Metric label="已完成发布" value={stats.published} delta="以文章库状态为准" tone="purple" icon={ArrowUpRight} onClick={() => onNavigate('articles')} /></section>
    <div className="dashboard-grid"><section className="content-section topic-section"><div className="section-heading"><div><div className="eyebrow">灵感雷达</div><h2>今日推荐选题</h2></div><button className="text-action" onClick={() => onNavigate('topics')}>全部选题<ChevronRight size={15} /></button></div><div className="topic-rows">{topTopics.slice(0, 4).map((topic, index) => <TopicRow key={topic.id} topic={topic} index={index} compact onRun={onRun} onNotify={() => {}} />)}{topTopics.length === 0 && <div className="empty-inline"><div className="empty-icon"><TrendingUp size={17} /></div><div><strong>选题库暂无可处理建议</strong><span>发现一批选题后，会显示在这里。</span></div></div>}</div></section>
      <section className="content-section task-section"><div className="section-heading"><div><div className="eyebrow">自动化</div><h2>最近任务</h2></div><button className="text-action" onClick={() => onNavigate('tasks')}>任务记录<ChevronRight size={15} /></button></div><div className="task-list">{activeTasks.length === 0 ? <div className="empty-inline"><div className="empty-icon"><Bot size={18} /></div><div><strong>暂无任务</strong><span>创建任务后，运行状态会显示在这里。</span></div></div> : activeTasks.map(task => <button className="task-row" key={task.id} onClick={() => onSelectWorkflow(task)}><div className={`task-state-icon state-${task.status}`}><StateIcon status={task.status} /></div><div className="task-row-copy"><strong>{task.prompt}</strong><span>{formatRelative(task.updatedAt)} · {task.steps.length} 个步骤</span></div><StatePill status={task.status} /><ChevronRight size={14} className="task-chevron" /></button>)}</div><div className="task-footer"><span className="live-pulse" />任务状态已同步<button className="icon-button" onClick={() => onNavigate('plugins')} aria-label="插件状态"><Activity size={15} /></button></div></section></div>
  </>;
}

function Metric({ label, value, delta, tone, icon: Icon, onClick }) {
  return <button className="metric" onClick={onClick}><div className="metric-top"><span>{label}</span><span className={`metric-icon ${tone}`}><Icon size={15} /></span></div><div className="metric-value">{value}</div><div className="metric-note">{delta}</div></button>;
}

function TopicsPage({ topics, filter, setFilter, onRun, onDiscover, busy, onRefresh, notify, onNavigate }) {
  const filters = ['全部', 'AI推荐', '推荐', '待评估', '已收藏'];
  const visible = topics.filter(topic => filter === '全部' || topic.status === filter);
  const [localQuery, setLocalQuery] = useState('');
  const searched = visible.filter(topic => `${topic.title} ${topic.category} ${topic.tags.join(' ')}`.toLowerCase().includes(localQuery.toLowerCase()));
  const updateTopic = async (id, action) => { try { await api(`/topics/${id}/${action}`, { method: 'POST' }); await onRefresh(); notify(action === 'collect' ? '选题已收藏' : '选题已忽略'); } catch (error) { notify(error.message); } };
  return <><SectionTitle eyebrow="灵感雷达 / TOPIC RADAR" title="选题中心" subtitle="发现趋势，评估角度，把值得写的主题沉淀下来。" action={<button className="button primary-button" onClick={() => onDiscover()} disabled={busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}发现新选题</button>} />
    <div className="topic-toolbar"><div className="segmented">{filters.map(item => <button key={item} className={filter === item ? 'selected' : ''} onClick={() => setFilter(item)}>{item}{item === '全部' && <span>{topics.length}</span>}</button>)}</div><label className="inline-search"><Search size={15} /><input value={localQuery} onChange={event => setLocalQuery(event.target.value)} placeholder="搜索选题" /></label><button className="icon-button filter-button" aria-label="筛选"><Filter size={16} /></button></div>
    <div className="topic-feed">{searched.map((topic, index) => <TopicRow key={topic.id} topic={topic} index={index} onRun={onRun} onCollect={() => updateTopic(topic.id, 'collect')} onIgnore={() => updateTopic(topic.id, 'ignore')} />)}{searched.length === 0 && <div className="empty-state"><div className="empty-icon"><Search size={19} /></div><strong>没有匹配的选题</strong><span>换个关键词，或切换筛选条件。</span></div>}</div>
    <div className="source-note"><div className="source-logo">AI</div><span>选题建议状态</span><strong>AI 生成建议不是实时资讯；外部事实与时效性请在采用前核实。</strong><button className="text-action" onClick={() => onNavigate('plugins')}>管理插件<ChevronRight size={14} /></button></div>
  </>;
}

function TopicRow({ topic, index, compact = false, onRun, onCollect, onIgnore }) {
  const [expanded, setExpanded] = useState(false);
  return <article className={`topic-row ${compact ? 'topic-row-compact' : ''}`}><button className="topic-rank" onClick={() => setExpanded(!expanded)}>{String(index + 1).padStart(2, '0')}</button><div className="topic-main"><div className="topic-title-line"><button className="topic-title" onClick={() => setExpanded(!expanded)}>{topic.title}</button><span className={`status-tag ${topic.status === '推荐' || topic.status === 'AI推荐' ? 'tag-recommended' : topic.status === '已收藏' ? 'tag-saved' : 'tag-muted'}`}>{topic.status}</span></div><div className="topic-meta"><span>{topic.category}</span><i />{topic.tags.map(tag => <span key={tag} className="topic-tag">{tag}</span>)}<i /><span>{topic.sources[0]?.age ?? '刚刚'}</span></div>{expanded && <div className="topic-detail"><p>{topic.summary}</p><div className="angle-box"><span>建议角度</span>{topic.angle}</div>{topic.sources?.[0]?.url ? <a href={topic.sources[0].url} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}><ArrowUpRightFromSquare size={13} />{topic.sources[0]?.label ?? '查看来源'}</a> : <span className="topic-source-label"><Sparkles size={12} />{topic.sources?.[0]?.label ?? 'AI 选题建议 · 待核实'}</span>}</div>}</div><div className="topic-score"><span>匹配度</span><strong>{Number.isFinite(topic.score) ? topic.score : '—'}</strong></div><div className="topic-actions">{onCollect && <button className="icon-button row-action" onClick={onCollect} aria-label="收藏选题" title="收藏"><CheckCheck size={16} /></button>}{onIgnore && <button className="icon-button row-action" onClick={onIgnore} aria-label="忽略选题" title="忽略"><X size={16} /></button>}<button className="button subtle-button" onClick={() => onRun(`围绕「${topic.title}」生成公众号文章`, topic.id)}><WandSparkles size={14} />生成文章</button></div></article>;
}

function ArticlesPage({ articles, tab, setTab, onEdit, onNew, query, setQuery }) {
  const tabs = ['全部', '待审核', '草稿', '已发布', '退回修改'];
  const shown = articles.filter(article => (tab === '全部' || article.status === tab) && `${article.title} ${article.author}`.toLowerCase().includes(query.toLowerCase()));
  return <><SectionTitle eyebrow="内容管理 / CONTENT LIBRARY" title="文章库" subtitle="管理文章版本、排版状态和发布进度。" action={<button className="button primary-button" onClick={onNew}><Plus size={15} />新建文章</button>} /><div className="article-toolbar"><div className="segmented">{tabs.map(item => <button className={tab === item ? 'selected' : ''} key={item} onClick={() => setTab(item)}>{item}</button>)}</div><label className="inline-search"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索文章" /></label><button className="icon-button filter-button" aria-label="排序"><ChevronDown size={16} /></button></div><div className="article-table-wrap"><table className="article-table"><thead><tr><th>文章</th><th>状态</th><th>字数</th><th>最近更新</th><th /></tr></thead><tbody>{shown.map(article => <tr key={article.id}><td><button className="article-cell" onClick={() => onEdit(article)}><span className="article-thumb"><FileText size={17} /></span><span><strong>{article.title}</strong><small>{article.author} · {article.digest}</small></span></button></td><td><span className={`article-status ${article.status === '待审核' ? 'review' : article.status === '已发布' ? 'published' : ''}`}><i />{article.status}</span></td><td>{article.content.length.toLocaleString()} 字</td><td>{formatRelative(article.updatedAt)}</td><td><button className="icon-button" aria-label="编辑文章" onClick={() => onEdit(article)}><ChevronRight size={16} /></button></td></tr>)}</tbody></table>{shown.length === 0 && <div className="empty-state table-empty"><div className="empty-icon"><FileText size={19} /></div><strong>{articles.length ? '这个分类还没有文章' : '文章库还是空的'}</strong><span>{articles.length ? '切换分类或让 Agent 为你生成初稿。' : '从选题开始生成一篇公众号初稿。'}</span></div>}</div></>;
}

function WechatContentPage({ account, status, contents, syncRuns, progress, error, busy, onOpenAdmin, onSync, onImportCsv, onOpenArticle }) {
  const [pageType, setPageType] = useState('');
  const [rangeMode, setRangeMode] = useState('all');
  const [days, setDays] = useState(90);
  const loggedIn = Boolean(status.loggedIn ?? status.authenticated);
  const latestRun = syncRuns[0];
  const lastCapturedAt = contents.reduce((latest, item) => !latest || item.lastSeenAt > latest ? item.lastSeenAt : latest, null);
  const knownNonArticles = new Set(['内容管理', '数据分析', '账号设置', '公众号内容', '全部文章', '草稿箱']);
  const dedupedContents = new Map();
  for (const item of contents) {
    const title = String(item.title ?? '').trim();
    if (!['published', 'drafts', 'analytics'].includes(item.pageType) || knownNonArticles.has(title) || /(关于腾讯|服务协议|规则中心|腾讯客服|侵权投诉|反馈官号|上传日志)/.test(title)) continue;
    const key = item.url || `${item.pageType}|${String(item.title ?? '').trim()}|${item.publishedAt ?? ''}`;
    const current = dedupedContents.get(key);
    if (!current || (item.lastSeenAt ?? '') > (current.lastSeenAt ?? '')) dedupedContents.set(key, item);
  }
  const items = [...dedupedContents.values()];
  const selectedDays = rangeMode === 'recent' ? Number(days) : null;
  return <div className="wechat-page">
    <SectionTitle eyebrow="公众号数据 / WECHAT CONTENT" title="公众号内容" subtitle="查看从公众号后台读取的内容和统计快照。" action={
      <div className="wechat-toolbar-actions">
        <button className="button secondary-button" onClick={onOpenAdmin} disabled={!status.supported}><Globe2 size={14} />公众号后台{status.loggedIn ? ' · 已登录' : ''}</button>
        <label className="wechat-control-field"><span>页面</span><select className="wechat-page-type" aria-label="读取或导入类型" value={pageType} onChange={event => setPageType(event.target.value)} disabled={!status.supported || busy}><option value="">自动识别</option><option value="published">已发表文章</option><option value="drafts">草稿箱</option><option value="analytics">数据分析</option></select></label>
        <div className="wechat-range-control" role="group" aria-label="采集时间范围">
          <button type="button" className={rangeMode === 'all' ? 'selected' : ''} onClick={() => setRangeMode('all')} disabled={busy}>全部历史</button>
          <button type="button" className={rangeMode === 'recent' ? 'selected' : ''} onClick={() => setRangeMode('recent')} disabled={busy}>最近</button>
          {rangeMode === 'recent' && <><input aria-label="最近天数" type="number" min="1" max="3650" step="1" value={days} onChange={event => setDays(Math.max(1, Math.min(3650, Number(event.target.value) || 1)))} disabled={busy} /><span>天</span></>}
        </div>
        <button className="button secondary-button" onClick={() => onImportCsv(pageType, selectedDays)} disabled={!status.supported || busy}><FileText size={14} />导入文件</button>
        <button className="button primary-button" onClick={() => onSync(pageType, selectedDays)} disabled={!status.supported || busy || (rangeMode === 'recent' && (!Number.isInteger(selectedDays) || selectedDays < 1))}>{busy ? <LoaderCircle size={14} className="spin" /> : <Activity size={14} />}{status.loggedIn ? '开始采集' : '登录后采集'}</button>
      </div>
    } />
    {busy && <section className="wechat-progress"><div className="wechat-progress-copy"><LoaderCircle size={15} className="spin" /><strong>{progress?.phase === 'reading' ? `正在读取第 ${progress.page} 屏` : progress?.phase === 'saving' ? `正在保存 ${progress.saved ?? 0} / ${progress.items ?? 0} 篇` : progress?.phase === 'complete' ? '采集完成，正在刷新内容库' : '正在启动采集'}</strong><span>已发现 {progress?.items ?? 0} 篇</span><span className="wechat-progress-scope">范围：{selectedDays ? `最近 ${selectedDays} 天` : '全部历史'}</span></div><div className="wechat-progress-track"><i /></div></section>}
    {!status.supported && <div className="wechat-desktop-notice"><Bot size={18} /><div><strong>此功能需要桌面应用</strong><span>网页登录与文件导入只在 Electron 桌面端开放；浏览器版本不会请求或保存登录凭据。</span></div></div>}
    {rangeMode === 'recent' && <div className="wechat-range-note">按文章发布时间筛选；后台只显示月日或未显示日期的条目会标记为未知日期并保留。</div>}
    {error && <div className="wechat-error"><CircleHelp size={15} /><span>{error}</span></div>}
    <section className="wechat-sync-summary"><div><span>已采集内容</span><strong>{items.length}</strong></div><div><span>最近采集</span><strong>{lastCapturedAt ? formatDate(lastCapturedAt) : '暂无'}</strong></div><div><span>最近同步</span><strong>{latestRun?.status === 'succeeded' ? `${latestRun.itemCount ?? 0} 篇` : latestRun?.status === 'failed' ? '失败' : latestRun ? '部分完成' : '暂无'}</strong></div><div><span>账号</span><strong>{account?.name ?? '公众号'}</strong></div></section>
    <section className="wechat-content-section"><div className="section-heading"><div><div className="eyebrow">SYNCED RECORDS</div><h2>文章与数据</h2></div><span className="count-label">{items.length} 条记录</span></div>
      {items.length ? <div className="wechat-content-list">{items.map(item => <WechatContentRow item={item} key={item.id} onOpenArticle={onOpenArticle} />)}</div> : <div className="empty-state"><div className="empty-icon"><BookOpenText size={18} /></div><strong>还没有同步的公众号内容</strong><span>登录公众号后台，打开支持的文章或数据页面后同步。</span></div>}
    </section>
    <section className="wechat-sync-history"><div className="section-heading"><div><div className="eyebrow">SYNC HISTORY</div><h2>同步记录</h2></div><span className="count-label">{syncRuns.length} 次</span></div>{syncRuns.length ? syncRuns.slice(0, 8).map(run => <div className="wechat-sync-run" key={run.id}><span className={`sync-run-dot ${run.status}`} /><strong>{run.status === 'succeeded' ? '同步完成' : run.status === 'partial' ? '部分完成' : '同步失败'}</strong><span>{run.sourcePageTitle || run.pageType || '公众号后台'}</span><small>{formatDate(run.capturedAt ?? run.createdAt)} · 新增 {run.insertedCount ?? 0} · 更新 {run.updatedCount ?? 0} · 跳过 {run.skippedCount ?? 0}</small></div>) : <div className="empty-small">暂无同步记录</div>}</section>
  </div>;
}

function WechatAdminPage({ status, error, viewportRef, onOpen, onClose, onSignOut }) {
  const loggedIn = Boolean(status.loggedIn ?? status.authenticated);
  const loading = status.status === 'loading' || status.status === 'opening';
  const failed = status.status === 'load_failed';
  const statusLabel = loggedIn ? '已登录' : loading ? '正在加载' : failed ? '加载失败' : status.open ? '等待扫码' : '未打开';
  const details = status.error || (loading
    ? '登录页面正在加载；二维码出现后扫码即可。'
    : status.title || status.url || '首次使用请扫码登录，之后会自动复用此设备的会话。');
  return <div className="wechat-admin-page">
    <SectionTitle eyebrow="微信工作区 / OFFICIAL ACCOUNT" title="公众号后台" subtitle="在独立工作区登录并操作官方公众号后台。" action={
      <div className="wechat-admin-actions">
        {failed && <button className="button secondary-button" onClick={onOpen}><Activity size={14} />重新加载</button>}
        {!loggedIn && !failed && !loading && <button className="button primary-button" onClick={onOpen}><ArrowUpRight size={14} />打开登录页</button>}
        {status.open && <button className="button secondary-button" onClick={onClose}><X size={14} />隐藏后台</button>}
        {loggedIn && <button className="button secondary-button" onClick={onSignOut}><LogOut size={14} />退出登录</button>}
      </div>
    } />
    {error && <div className="wechat-error"><CircleHelp size={15} /><span>{error}</span></div>}
    <section className="wechat-admin-status">
      <span className={`wechat-admin-status-dot ${loggedIn ? 'online' : loading ? 'loading' : failed ? 'failed' : ''}`} />
      <div><strong>{statusLabel}</strong><span>{details}</span></div>
      {status.title && <small>{status.title}</small>}
    </section>
    {loading && <div className="wechat-load-progress" role="status" aria-label="正在加载公众号后台"><i /></div>}
    <div className="wechat-admin-viewport" ref={viewportRef}>
      {!status.open && <div className="wechat-admin-empty"><Globe2 size={26} /><strong>公众号后台</strong><span>进入后自动恢复已保存的登录会话。</span></div>}
    </div>
    <footer className="wechat-admin-footer"><span>登录会话保存在本机独立空间中</span><span>首次登录需要扫码</span></footer>
  </div>;
}

function WechatContentRow({ item, onOpenArticle }) {
  const [expanded, setExpanded] = useState(false);
  const [snapshots, setSnapshots] = useState([]);
  const [loading, setLoading] = useState(false);
  const loadSnapshots = async () => {
    if (expanded) { setExpanded(false); return; }
    setExpanded(true);
    if (snapshots.length) return;
    setLoading(true);
    try { setSnapshots(await api(`/wechat/content/${encodeURIComponent(item.id)}/snapshots`)); }
    finally { setLoading(false); }
  };
  const metrics = [...new Map((Array.isArray(item.metrics) ? item.metrics : []).map(metric => [`${metric.name}|${metric.period ?? ''}`, metric])).values()];
  const label = { analytics: '数据统计', drafts: '草稿', published: '已发表' }[item.pageType] ?? '公众号内容';
  const metricLabel = metric => metric.name.replace(/人数|次数/g, '');
  const metricValue = metric => `${Number(metric.value).toLocaleString('zh-CN')}${metric.unit && metric.unit !== 'count' ? ` ${metric.unit}` : ''}`;
  const articleUrl = (() => {
    try { const url = new URL(item.url); return url.pathname === '/' ? '' : item.url; }
    catch { return ''; }
  })();
  return <article className="wechat-content-row">
    <div className="wechat-content-main">
      <div className="wechat-content-title"><strong>{item.title || '无标题'}</strong><span className="status-tag tag-muted">{label}</span></div>
      <div className="wechat-content-meta"><span>{item.author || '公众号'}</span><i /><span>{item.publishedAt ? formatDate(item.publishedAt) : '发布时间未知'}</span><i /><span>采集于 {formatDate(item.lastSeenAt)}</span></div>
      {item.summary && <p>{item.summary}</p>}
      {metrics.length > 0 && <div className="wechat-metrics-grid">{metrics.map((metric, index) => <div className="wechat-metric-cell" key={`${metric.name}-${metric.period ?? 'total'}-${index}`}><span>{metricLabel(metric)}</span><strong>{metricValue(metric)}</strong></div>)}</div>}
      <div className="wechat-row-actions">{articleUrl && <a href={articleUrl} target={onOpenArticle ? undefined : '_blank'} rel={onOpenArticle ? undefined : 'noreferrer'} onClick={event => { if (!onOpenArticle) return; event.preventDefault(); onOpenArticle(articleUrl); }}>查看文章<ArrowUpRightFromSquare size={12} /></a>}<button className="text-action" onClick={loadSnapshots} aria-expanded={expanded}>{expanded ? '收起历史快照' : '查看历史快照'}<ChevronDown size={13} /></button></div>
      {expanded && <div className="wechat-snapshots">{loading ? <span>正在读取快照…</span> : snapshots.length ? snapshots.map(snapshot => {
        const snapshotMetrics = [...new Map((snapshot.metrics ?? []).map(metric => [`${metric.name}|${metric.period ?? ''}`, metric])).values()];
        return <div className="wechat-snapshot-row" key={`${snapshot.capturedAt}-${snapshot.createdAt}`}><time>{formatDate(snapshot.capturedAt)}</time><div>{snapshotMetrics.length ? snapshotMetrics.map((metric, index) => <span className="snapshot-metric" key={`${metric.name}-${metric.period ?? 'total'}-${index}`}>{metricLabel(metric)} <strong>{metricValue(metric)}</strong></span>) : <span>本次没有读取到指标</span>}</div></div>;
      }) : <span>暂无采集快照</span>}</div>}
    </div>
  </article>;
}

function TasksPage({ workflows, selected, setSelected, onDecide, onReplay, onOpenArticle, busy, prompt, setPrompt, onRun }) {
  const active = workflows.find(item => item.id === selected?.id) ?? selected ?? workflows[0] ?? null;
  return <><SectionTitle eyebrow="自动化 / ORCHESTRATION" title="Agent 任务" subtitle="查看计划、运行过程、可审阅的决策依据和历史版本。" /><section className="task-prompt-bar"><div className="agent-glyph"><Sparkles size={16} /></div><input id="agent-prompt" value={prompt} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && prompt.trim()) { event.preventDefault(); onRun(prompt); } }} placeholder="继续给 Agent 一个任务..." /><button className="button primary-button" disabled={busy || !prompt.trim()} onClick={() => onRun(prompt)}>{busy ? <LoaderCircle className="spin" size={15} /> : <Send size={14} />}运行</button></section><div className="task-workspace"><div className="task-inbox"><div className="list-heading"><strong>运行历史</strong><span>{workflows.length} 项</span></div>{workflows.map(item => <button key={item.id} className={`task-inbox-item ${active?.id === item.id ? 'selected' : ''}`} onClick={() => setSelected(item)}><div className={`task-state-icon state-${item.status}`}><StateIcon status={item.status} /></div><div className="task-row-copy"><strong>{item.prompt}</strong><span>{formatRelative(item.updatedAt)}{item.replayOf ? ' · 重跑' : ''}</span></div><StatePill status={item.status} /></button>)}{workflows.length === 0 && <div className="empty-small">暂无任务</div>}</div>{active ? <WorkflowDetail workflow={active} onDecide={onDecide} onReplay={onReplay} onOpenArticle={onOpenArticle} busy={busy} /> : <div className="task-detail-empty"><Bot size={24} /><strong>选择一个运行查看完整过程</strong><span>输入、决策摘要、工具结果和审批记录都会留档。</span></div>}</div></>;
}

function WorkflowDetail({ workflow, onDecide, onReplay, onOpenArticle, busy }) {
  const requiresApproval = workflow.status === 'awaiting_approval';
  const activeStep = workflow.steps.find(step => step.status === 'running');
  const articleLink = workflow.result?.articleId && onOpenArticle ? <button className="button secondary-button" onClick={() => onOpenArticle(workflow.result.articleId)}><FileText size={14} />查看文章</button> : null;
  return <div className="workflow-detail"><div className="workflow-heading"><div><div className="eyebrow">执行记录 / {workflow.id.slice(0, 8)}{workflow.replayOf && <span className="replay-link-label"> · 来源 {workflow.replayOf.slice(0, 8)}</span>}</div><h2>{workflow.prompt}</h2></div><StatePill status={workflow.status} /></div><div className="workflow-context"><span>工作流类型</span><strong>{workflow.kind === 'topic_to_draft' ? '选题转文章' : '内容任务'}</strong><i /><span>已用步骤</span><strong>{workflow.steps.length} 步</strong><i /><span>触发时间</span><strong>{formatDate(workflow.createdAt)}</strong></div>{activeStep && <div className="live-run-banner"><LoaderCircle size={15} className="spin" /><span><strong>Agent 正在执行：{activeStep.name}</strong><small>{activeStep.detail}</small></span><i className="live-pulse" /></div>}<div className="timeline"><div className="timeline-line" />{workflow.steps.map((step, index) => <div className={`timeline-step ${step.status}`} key={step.id}><div className="timeline-marker">{step.status === 'completed' ? <Check size={12} /> : step.status === 'running' ? <LoaderCircle size={11} className="spin" /> : <span>{index + 1}</span>}</div><div className="timeline-copy"><div><strong>{step.name}</strong><time>{formatClock(step.at)}</time></div><p>{step.detail}</p>{step.plan && <div className="plan-chips">{step.plan.map((item, planIndex) => <span key={item}><i>{String(planIndex + 1).padStart(2, '0')}</i>{item}</span>)}</div>}{step.reasoningSummary && <div className="reasoning-summary"><Sparkles size={13} /><div><strong>决策依据摘要</strong><p>{step.reasoningSummary}</p></div></div>}{step.output?.checks && <div className="check-grid">{step.output.checks.map(check => <span className={check.status} key={check.name}><i />{check.name}<small>{check.detail}</small></span>)}</div>}{(step.input || step.output) && <details className="step-io"><summary>查看本步输入与输出</summary>{step.input && <pre>{JSON.stringify(step.input, null, 2)}</pre>}{step.output && <pre>{JSON.stringify(step.output, null, 2)}</pre>}</details>}</div></div>)}</div>{workflow.publication && <div className="publication-summary"><div className="wechat-badge">W</div><div><strong>微信公众号草稿</strong><span>{workflow.publication.draftId}</span></div><StatePill status={workflow.status} /></div>}{requiresApproval && <div className="approval-bar"><div><ShieldCheck size={17} /><span><strong>需要你的确认</strong><small>正式发布会面向公众号读者</small></span></div><div className="approval-actions"><button className="button secondary-button" onClick={() => onDecide(workflow.id, 'reject')} disabled={busy}><ThumbsDown size={14} />退回修改</button><button className="button primary-button" onClick={() => onDecide(workflow.id, 'approve')} disabled={busy}>{busy ? <LoaderCircle className="spin" size={14} /> : <ThumbsUp size={14} />}批准发布</button></div></div>}{workflow.status === 'draft_ready' && <div className="success-banner"><CheckCheck size={17} /><span>文章草稿已生成<small>文章已保存到文章库；公众号接口尚未完成配置。</small></span>{articleLink}</div>}{workflow.status === 'succeeded' && <div className="success-banner"><CheckCheck size={17} /><span>发布已完成<small>微信公众号状态查询已确认发布完成。</small></span></div>}{workflow.status !== 'draft_ready' && workflow.status !== 'succeeded' && articleLink && <div className="history-actions">{articleLink}</div>}<div className="history-actions"><button className="button secondary-button" onClick={() => onReplay(workflow.id)} disabled={busy}><Activity size={14} />复制参数并重新运行</button><span>新运行会保留与本次记录的关联，仍需单独审批发布。</span></div></div>;
}

function PluginsPage({ plugins, onChange }) {
  const types = { source: ['选题来源', 'source'], publisher: ['发布渠道', 'channels'], analyzer: ['内容分析', 'analyzers'] };
  return <><SectionTitle eyebrow="扩展能力 / EXTENSIONS" title="插件中心" subtitle="通过稳定接口扩展选题、分析、内容转换和发布能力。" action={<button className="button secondary-button" onClick={() => alert('首版仅展示内置插件。插件安装将在隔离运行时完成后开放。')}><Plus size={15} />安装插件</button>} /><div className="plugin-notice"><div className="notice-icon"><ShieldCheck size={17} /></div><div><strong>插件以最小权限运行</strong><span>每个插件都声明可访问的内容、账号能力与工具动作。外部代码隔离运行即将开放。</span></div><button className="text-action">插件开发文档<ArrowUpRightFromSquare size={13} /></button></div>{Object.entries(types).map(([type, [title, anchor]]) => <section className="plugin-section" id={anchor} key={type}><div className="section-heading"><div><div className="eyebrow">{type.toUpperCase()} PLUGINS</div><h2>{title}</h2></div><span className="count-label">{plugins.filter(plugin => plugin.manifest.type === type).length} 个插件</span></div><div className="plugin-list">{plugins.filter(plugin => plugin.manifest.type === type).map(plugin => <PluginRow key={plugin.manifest.id} plugin={plugin} onChange={onChange} />)}</div></section>)}</>;
}

function PluginRow({ plugin, onChange }) {
  const { manifest } = plugin;
  const Icon = manifest.type === 'publisher' ? ArrowUpRight : manifest.type === 'source' ? TrendingUp : FileCheck2;
  const configured = manifest.configured !== false;
  return <div className="plugin-row"><div className={`plugin-icon plugin-${manifest.type}`}><Icon size={19} /></div><div className="plugin-main"><div className="plugin-name"><strong>{manifest.name}</strong><span>v{manifest.version}</span><span className="verified-mark"><Check size={10} /></span></div><p>{manifest.description}</p><div className="plugin-permissions">{manifest.permissions.map(permission => <code key={permission}>{permission}</code>)}</div></div><div className="plugin-health"><span className={plugin.enabled && configured ? 'health-dot' : 'health-dot disabled'} />{!plugin.enabled ? '已停用' : configured ? '运行正常' : '未配置'}</div><Toggle checked={plugin.enabled} onChange={enabled => onChange(manifest.id, enabled)} label={`${plugin.enabled ? '停用' : '启用'}${manifest.name}`} /></div>;
}

function SettingsPageLegacy({ account, onSave }) {
  const [name, setName] = useState(account?.name ?? '稿序实验室');
  const [type, setType] = useState(account?.type ?? '服务号');
  const [profile, setProfile] = useState(account?.profile ?? '');
  useEffect(() => { setName(account?.name ?? '稿序实验室'); setType(account?.type ?? '服务号'); setProfile(account?.profile ?? ''); }, [account]);
  return <><SectionTitle eyebrow="账号与偏好 / SETTINGS" title="公众号设置" subtitle="管理账号定位、接口接入状态和发布确认策略。" /><div className="settings-layout"><div className="settings-main"><section className="settings-section"><div className="settings-heading"><div><h2>公众号账号</h2><p>账号信息用于生成更符合定位的选题和文章。</p></div><span className={`account-state ${account?.publisherReady ? 'is-connected' : ''}`}><i />{account?.publisherReady ? '公众号已连接' : '开发者模式'}</span></div><div className="form-grid"><label className="form-field"><span>账号名称</span><input value={name} onChange={event => setName(event.target.value)} /></label><label className="form-field"><span>账号类型</span><select value={type} onChange={event => setType(event.target.value)}><option>服务号</option><option>订阅号</option></select></label><label className="form-field full-field"><span>账号定位</span><textarea value={profile} onChange={event => setProfile(event.target.value)} rows={3} placeholder="填写账号定位" /></label></div><div className="settings-save"><span>设置保存在本地 SQLite 数据库。</span><button className="button primary-button" onClick={() => onSave({ name, type, profile })}><Check size={15} />保存设置</button></div></section><section className="settings-section"><div className="settings-heading"><div><h2>模型服务</h2><p>模型通过服务端环境变量连接，密钥不会发送到浏览器。</p></div><div className={`credential-indicator ${account?.modelConfigured ? 'good' : ''}`}><span />{account?.modelConfigured ? '已连接' : '未配置'}</div></div><div className="credential-box"><div className="credential-key"><span>服务商</span><strong>{account?.modelConfigured ? 'RelayCore · deepseek-v4.1-flash-1017' : '尚未配置'}</strong></div><div className="credential-help">任务运行会保存模型名称、耗时、输入摘要、生成结果和可审阅的决策依据。</div></div></section><section className="settings-section"><div className="settings-heading"><div><h2>微信公众号接口</h2><p>公众号接口凭据只从服务端环境变量读取。</p></div><div className={`credential-indicator ${account?.credentialConfigured ? 'good' : ''}`}><span />{account?.credentialConfigured ? '已配置' : '未配置'}</div></div><div className="credential-box"><div className="credential-key"><span>WECHAT_APP_ID</span><strong>{account?.credentialConfigured ? '••••••••••••••••' : '尚未设置'}</strong></div><div className="credential-key"><span>WECHAT_APP_SECRET</span><strong>{account?.credentialConfigured ? '••••••••••••••••' : '尚未设置'}</strong></div><div className="credential-key"><span>WECHAT_THUMB_MEDIA_ID</span><strong>{account?.coverConfigured ? '••••••••••••••••' : '尚未设置'}</strong></div><div className="credential-help">正式创建草稿需要配置公众号凭据、上传封面素材，并将服务器 IP 加入公众号后台白名单。</div></div></section></div><aside className="settings-side"><div className="policy-header"><div className="policy-icon"><ShieldCheck size={18} /></div><div><strong>发布安全策略</strong><span>账号级策略</span></div></div><div className="policy-item"><div><strong>正式发布前审批</strong><span>发布动作需要人工确认</span></div><Toggle checked disabled label="正式发布审批" /></div><div className="policy-item"><div><strong>公众号草稿创建</strong><span>{account?.publisherReady ? 'Agent 按审批策略创建草稿' : '配置公众号凭据和封面素材后启用'}</span></div><Toggle checked={Boolean(account?.publisherReady)} disabled label="公众号草稿创建" /></div><div className="policy-item"><div><strong>记录操作审计</strong><span>保存 Agent 与插件调用记录</span></div><Toggle checked disabled label="记录操作审计" /></div><div className="policy-foot"><ShieldCheck size={14} />发布审批策略暂不可关闭</div></aside></div></>;
}

function SettingsPage({ account, onSave, desktopSupported, desktopConfig, onSaveDesktopConfig, onImportDesktopConfig, desktopConfigBusy }) {
  const [name, setName] = useState(account?.name ?? '稿序实验室');
  const [type, setType] = useState(account?.type ?? '服务号');
  const [profile, setProfile] = useState(account?.profile ?? '');
  useEffect(() => { setName(account?.name ?? '稿序实验室'); setType(account?.type ?? '服务号'); setProfile(account?.profile ?? ''); }, [account]);
  return <><SectionTitle eyebrow="账号与偏好 / SETTINGS" title="公众号设置" subtitle="配置模型、公众号接口与发布确认策略。" /><div className="settings-layout"><div className="settings-main">
    <section className="settings-section"><div className="settings-heading"><div><h2>公众号账号</h2><p>账号信息用于生成更符合定位的选题和文章。</p></div><span className={`account-state ${account?.publisherReady ? 'is-connected' : ''}`}><i />{account?.publisherReady ? '发布接口就绪' : '开发者模式'}</span></div><div className="form-grid"><label className="form-field"><span>账号名称</span><input value={name} onChange={event => setName(event.target.value)} /></label><label className="form-field"><span>账号类型</span><select value={type} onChange={event => setType(event.target.value)}><option>服务号</option><option>订阅号</option></select></label><label className="form-field full-field"><span>账号定位</span><textarea value={profile} onChange={event => setProfile(event.target.value)} rows={3} placeholder="填写账号定位" /></label></div><div className="settings-save"><span>账号定位保存在本地数据库。</span><button className="button primary-button" onClick={() => onSave({ name, type, profile })}><Check size={15} />保存账号设置</button></div></section>
    <DesktopConfigForm supported={desktopSupported} config={desktopConfig} busy={desktopConfigBusy} onSave={onSaveDesktopConfig} onImport={onImportDesktopConfig} />
  </div><aside className="settings-side"><div className="policy-header"><div className="policy-icon"><ShieldCheck size={18} /></div><div><strong>发布策略</strong><span>公众号账号级</span></div></div><div className="policy-item"><div><strong>正式发布前审批</strong><span>发布接口就绪后也需人工确认</span></div><Toggle checked disabled label="正式发布审批" /></div><div className="policy-item"><div><strong>草稿创建</strong><span>{account?.publisherReady ? '接口与封面素材已配置' : '配置凭据和封面素材后可用'}</span></div><Toggle checked={Boolean(account?.publisherReady)} disabled label="公众号草稿创建" /></div><div className="policy-item"><div><strong>操作审计</strong><span>保存 Agent 与同步记录</span></div><Toggle checked disabled label="操作审计" /></div><div className="policy-foot"><ShieldCheck size={14} />发布前审批策略不能关闭</div></aside></div></>;
}

function DesktopConfigForm({ supported, config, busy, onSave, onImport }) {
  const [modelBaseUrl, setModelBaseUrl] = useState(config?.modelBaseUrl ?? '');
  const [modelName, setModelName] = useState(config?.modelName ?? '');
  const [modelApiKey, setModelApiKey] = useState('');
  const [wechatAppId, setWechatAppId] = useState(config?.wechatAppId ?? '');
  const [wechatAppSecret, setWechatAppSecret] = useState('');
  const [wechatThumbMediaId, setWechatThumbMediaId] = useState('');
  const [clearModelApiKey, setClearModelApiKey] = useState(false);
  const [clearWechatAppSecret, setClearWechatAppSecret] = useState(false);
  const [clearWechatThumbMediaId, setClearWechatThumbMediaId] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setModelBaseUrl(config?.modelBaseUrl ?? '');
    setModelName(config?.modelName ?? '');
    setWechatAppId(config?.wechatAppId ?? '');
    setModelApiKey(''); setWechatAppSecret(''); setWechatThumbMediaId('');
    setClearModelApiKey(false); setClearWechatAppSecret(false); setClearWechatThumbMediaId(false); setError('');
  }, [config]);
  const save = async () => {
    setError('');
    try {
      await onSave({ modelBaseUrl, modelName, modelApiKey, wechatAppId, wechatAppSecret, wechatThumbMediaId, clearModelApiKey, clearWechatAppSecret, clearWechatThumbMediaId });
      setModelApiKey(''); setWechatAppSecret(''); setWechatThumbMediaId('');
      setClearModelApiKey(false); setClearWechatAppSecret(false); setClearWechatThumbMediaId(false);
    } catch (saveError) { setError(saveError.message); }
  };
  return <section className="settings-section"><div className="settings-heading"><div><h2>模型与公众号凭据</h2><p>密钥只在 Electron 主进程加密保存；不会回显到页面或 SQLite。</p></div><div className={`credential-indicator ${config?.modelApiKeyConfigured ? 'good' : ''}`}><span />{config?.modelApiKeyConfigured ? '模型已配置' : '模型未配置'}</div></div>
    {!supported ? <div className="credential-box"><strong>请使用 Electron 桌面应用配置凭据</strong><div className="credential-help">浏览器模式不会收集或保存 API Key、AppSecret。模型与公众号配置仅在桌面应用中通过系统安全存储管理。</div></div> : <>
      <div className="desktop-import-row"><span>可从本机已有环境配置导入，只读取支持的模型与公众号字段。</span><button className="button secondary-button" onClick={onImport} disabled={busy}><FileText size={14} />导入 .env</button></div>
      <div className="desktop-config-grid"><label className="form-field"><span>模型服务地址</span><input value={modelBaseUrl} onChange={event => setModelBaseUrl(event.target.value)} placeholder="https://provider.example/v1" /></label><label className="form-field"><span>模型名称</span><input value={modelName} onChange={event => setModelName(event.target.value)} placeholder="deepseek-v4.1-flash-1017" /></label><label className="form-field full-field"><span>模型 API Key {config?.modelApiKeyConfigured && <small>已加密保存；留空保持原值</small>}</span><input type="password" autoComplete="new-password" value={modelApiKey} onChange={event => { setModelApiKey(event.target.value); setClearModelApiKey(false); }} placeholder={config?.modelApiKeyConfigured ? '已保存，留空保持不变' : '输入模型 API Key'} /></label>{config?.modelApiKeyConfigured && <label className="desktop-clear-secret"><input type="checkbox" checked={clearModelApiKey} onChange={event => { const checked = event.target.checked; setClearModelApiKey(checked); if (checked) { setModelBaseUrl(''); setModelName(''); setModelApiKey(''); } }} />清除模型 API Key 和模型服务配置</label>}
        <label className="form-field"><span>微信公众号 AppID</span><input value={wechatAppId} onChange={event => setWechatAppId(event.target.value)} placeholder="wx..." /></label><label className="form-field"><span>微信公众号 AppSecret {config?.wechatAppSecretConfigured && <small>已加密保存；留空保持原值</small>}</span><input type="password" autoComplete="new-password" value={wechatAppSecret} onChange={event => { setWechatAppSecret(event.target.value); setClearWechatAppSecret(false); }} placeholder={config?.wechatAppSecretConfigured ? '已保存，留空保持不变' : '输入微信公众号 AppSecret'} /></label>{config?.wechatAppSecretConfigured && <label className="desktop-clear-secret"><input type="checkbox" checked={clearWechatAppSecret} onChange={event => { const checked = event.target.checked; setClearWechatAppSecret(checked); if (checked) { setWechatAppId(''); setWechatAppSecret(''); } }} />清除公众号 AppID 和 AppSecret</label>}
        <label className="form-field full-field"><span>草稿封面素材 ID {config?.wechatThumbMediaIdConfigured && <small>已配置；留空保持原值</small>}</span><input value={wechatThumbMediaId} onChange={event => { setWechatThumbMediaId(event.target.value); setClearWechatThumbMediaId(false); }} placeholder={config?.wechatThumbMediaIdConfigured ? '已配置，留空保持不变' : '输入已上传到公众号的永久图片素材 ID'} /></label>{config?.wechatThumbMediaIdConfigured && <label className="desktop-clear-secret"><input type="checkbox" checked={clearWechatThumbMediaId} onChange={event => setClearWechatThumbMediaId(event.target.checked)} />清除已保存的封面素材 ID</label>}
      </div>
      {error && <div className="wechat-error"><CircleHelp size={14} /><span>{error}</span></div>}
      <div className="settings-save desktop-config-save"><span>保存后本地 API 会重启以加载新配置。</span><button className="button primary-button" onClick={save} disabled={busy}>{busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}保存加密配置</button></div>
    </>}
  </section>;
}

function ArticleEditor({ article, onClose, onSave }) {
  const [form, setForm] = useState(article);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const update = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const save = async () => { setSaving(true); await onSave(form); setSaving(false); };
  return <div className="modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><div className="editor-modal"><header className="editor-top"><div><span className="eyebrow">文章编辑</span><strong>{preview ? '公众号预览' : '编辑文章'}</strong></div><div className="editor-top-actions"><button className={`seg-icon ${preview ? '' : 'on'}`} onClick={() => setPreview(false)}><FileText size={14} />编辑</button><button className={`seg-icon ${preview ? 'on' : ''}`} onClick={() => setPreview(true)}><BookOpenText size={14} />预览</button><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={17} /></button></div></header><div className="editor-body">{preview ? <div className="phone-frame"><div className="phone-status">微信 · 公众号文章</div><article className="wechat-preview"><h1>{form.title}</h1><div className="preview-byline">{form.author}</div><p className="preview-digest">{form.digest}</p><div className="wechat-markdown" dangerouslySetInnerHTML={renderMarkdown(form.content, form.title)} /></article></div> : <div className="editor-fields"><label className="form-field"><span>文章标题</span><input value={form.title} onChange={event => update('title', event.target.value)} maxLength={64} /></label><div className="editor-meta-grid"><label className="form-field"><span>作者</span><input value={form.author} onChange={event => update('author', event.target.value)} /></label><label className="form-field"><span>摘要</span><input value={form.digest} onChange={event => update('digest', event.target.value)} maxLength={120} /></label></div><label className="form-field"><span>正文 · Markdown</span><textarea className="article-editor-text" value={form.content} onChange={event => update('content', event.target.value)} /></label><div className="editor-count">约 {form.content.length.toLocaleString()} 字 <span>·</span> Markdown 格式</div></div>}</div><footer className="editor-footer"><span><i />已自动保存到本地草稿</span><div><button className="button secondary-button" onClick={onClose}>关闭</button><button className="button primary-button" onClick={save} disabled={saving}>{saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}保存修改</button></div></footer></div></div>;
}

function WorkflowDrawer({ workflow, onClose, onDecide, onReplay, onOpenArticle, busy }) {
  return <div className="drawer-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><aside className="workflow-drawer"><div className="drawer-heading"><div><div className="eyebrow">Agent 执行详情</div><h2>任务记录</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={17} /></button></div><WorkflowDetail workflow={workflow} onDecide={onDecide} onReplay={onReplay} onOpenArticle={onOpenArticle} busy={busy} /></aside></div>;
}

function StatePill({ status }) { return <span className={`state-pill pill-${status}`}><i />{stateLabel[status] ?? status}</span>; }
function StateIcon({ status }) { return status === 'succeeded' || status === 'draft_ready' ? <Check size={14} /> : status === 'awaiting_approval' ? <ShieldCheck size={14} /> : status === 'failed' ? <X size={14} /> : status === 'unknown' ? <CircleHelp size={14} /> : <Clock3 size={14} />; }
function Toggle({ checked, onChange, disabled = false, label }) { return <button className={`toggle ${checked ? 'checked' : ''}`} role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange?.(!checked)}><i /></button>; }
function formatRelative(date) {
  if (!date) return '刚刚';
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / 1440)} 天前`;
}
function formatClock(date) { return date ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date(date)) : ''; }
function formatDate(date) { return date ? new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(date)) : ''; }

window.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    document.getElementById('global-search')?.focus();
    document.querySelector('.search-control')?.click();
  }
});
createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
