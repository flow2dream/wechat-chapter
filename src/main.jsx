import ArticleCompose,{ArticlePreview,ArticleTools} from './ArticleStudio.jsx';
import TopicResearch from './TopicResearch.jsx';
import { isWechatArticleTitle } from '../server/wechat-content-filter.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  Activity, ArrowDownRight, ArrowUpRight, ArrowUpRightFromSquare, Bell, BookOpenText, Bot,
  Check, CheckCheck, ChevronDown, ChevronRight, CircleHelp, Clock3, Command, FileCheck2,
  CalendarClock, Code2, DatabaseBackup, Download, FileText, FileUp, Filter, Gauge, Globe2, Headphones, Images, Layers3, Play, Save,
  LoaderCircle, LogOut, Menu, MoreHorizontal, PanelLeftClose, PauseCircle, Plus, Puzzle, RefreshCw, Rss, Search,
  ScrollText, ScanText, Send, Settings2, Share2, ShieldCheck, Sparkles, Tags,
  ThumbsDown, ThumbsUp, Trash2, TrendingUp, Upload, WandSparkles, X,
} from 'lucide-react';
import './styles.css';
import WechatAnalytics from './WechatAnalytics.jsx';
import { highlightJavaScript, tokenClassName } from './plugin-syntax.js';
import { CodeLines } from './plugin-code-lines.jsx';
import PluginGuidePage from './plugin-guide.jsx';
import { ExportPanel } from './ExportPanel.jsx';
import { AiTracePanel } from './AiTracePanel.jsx';
import { HotTrends } from './HotTrends.jsx';
import { TranscriptImport } from './TranscriptImport.jsx';
import { displayedMetric, sortWechatContent } from './wechat-metrics.js';

const pageIds = ['home', 'topics', 'articles', 'tasks', 'wechat', 'wechat-admin', 'plugins', 'plugin-guide', 'logs', 'settings'];
const initialPage = () => pageIds.includes(window.location.hash.slice(1)) ? window.location.hash.slice(1) : 'home';
const navGroups = [
  { label: '工作区', items: [{ id: 'home', label: '工作台', icon: Gauge }, { id: 'topics', label: '选题中心', icon: TrendingUp }, { id: 'articles', label: '文章库', icon: FileText }, { id: 'tasks', label: 'Agent 任务', icon: Bot }, { id: 'logs', label: '运行日志', icon: ScrollText }, { id: 'wechat', label: '公众号内容', icon: BookOpenText }, { id: 'wechat-admin', label: '公众号后台', icon: Globe2 }] },
  { label: '管理', items: [{ id: 'plugins', label: '插件中心', icon: Puzzle }, { id: 'plugin-guide', label: '插件开发', icon: Code2 }] },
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
  if (!response.ok) {
    const error = new Error(data.error ?? '请求失败');
    error.errcode = data.errcode ?? null;
    error.action = data.action ?? '';
    throw error;
  }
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
  const [selectedWorkflowId, setSelectedWorkflowId] = useState('');
  const [selectedArticle, setSelectedArticle] = useState(null);
  const [query, setQuery] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToastValue] = useState(null);
  const setToast = (message, tone = 'success') => setToastValue(message ? { message, tone } : null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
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
  const [scheduler, setScheduler] = useState(null);
  const [serviceVersion, setServiceVersion] = useState('');
  const wechatViewportRef = useRef(null);

  const refresh = async () => {
    const [home, topicData, articleData, taskData, pluginData, accountData] = await Promise.all([
      api('/overview'), api('/topics'), api('/articles/summary'), api('/tasks/summary'), api('/plugins'), api('/settings/account'),
    ]);
    setOverview(home); setTopics(topicData); setArticles(articleData?.items ?? []); setWorkflows(taskData?.items ?? []); setPlugins(pluginData); setAccount(accountData);
  };

  // 轮询只取列表摘要：正文和执行步骤按需单独读取。
  const refreshWorkflowData = async () => {
    const [home, articleData, taskData] = await Promise.all([api('/overview'), api('/articles/summary'), api('/tasks/summary')]);
    setOverview(home); setArticles(articleData?.items ?? []); setWorkflows(taskData?.items ?? []);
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
    } catch (error) { setToast(error.message, 'error'); }
    finally { setDesktopConfigBusy(false); }
  };

  const updateWechatViewBounds = () => {
    const desktop = window.wechatDesktop;
    const element = wechatViewportRef.current;
    if (!desktop) return;
    if (page !== 'wechat-admin' || mobileNav || !wechatStatus.open || !element) {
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
    } catch (error) { setToast(error.message, 'error'); }
  };

  // 列表只有摘要；打开编辑器时按 ID 读取完整文章。
  const editArticle = async article => {
    const articleId = typeof article === 'string' ? article : article?.id;
    if (!articleId) return;
    try {
      const full = await api(`/articles/${articleId}`);
      setSelectedArticle(full);
    } catch (error) { setToast(error.message, 'error'); }
  };

  // 任务详情包含完整的 steps 与 publication 记录，需要按 ID 单独读取。
  const openWorkflow = async target => {
    const workflowId = typeof target === 'string' ? target : target?.id;
    if (!workflowId) return;
    setSelectedWorkflowId(workflowId);
    try {
      const workflow = await api(`/tasks/${workflowId}`);
      setSelectedWorkflow(workflow);
    } catch (error) { setToast(error.message, 'error'); }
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
    setWechatBusy(true);
    setWechatProgress({ phase: 'starting', page: 0, items: 0 });
    setWechatError('');
    try {
      const result = await window.wechatDesktop.syncCurrentPage({ pageType: pageType || '', days });
      await Promise.all([refreshWechatData(), refreshWechatStatus()]);
      const scopeLabel = days ? `最近 ${days} 天` : '全部历史';
      const caveat = [result.filteredOutCount ? `范围外 ${result.filteredOutCount} 篇` : '', result.undatedCount ? `${result.undatedCount} 条日期未知` : '', result.capped ? '已达到采集保护上限' : ''].filter(Boolean).join('；');
      setToast(`已保存${scopeLabel}采集：${result.itemCount ?? 0} 篇，${result.pageCount ?? 1} 屏，新增 ${result.insertedCount ?? 0}，更新 ${result.updatedCount ?? 0}${caveat ? `；${caveat}` : ''}`);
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

  useEffect(() => { refresh().catch(error => setToast(error.message, 'error')); }, []);
  useEffect(() => {
    // 显示本地服务版本：换了安装包但仍在跑旧进程时，一眼能看出来。
    api('/health').then(data => setServiceVersion(String(data?.version ?? ''))).catch(() => {});
  }, []);
  useEffect(() => {
    if (page === 'settings') refreshDesktopConfig().catch(error => setToast(error.message, 'error'));
  }, [page]);
  useEffect(() => {
    const syncRoute = () => setPage(initialPage());
    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, []);
  useEffect(() => {
    if (!['home', 'tasks'].includes(page)) return undefined;
    const timer = window.setInterval(() => {
      refreshWorkflowData().catch(() => {});
    }, 1200);
    return () => window.clearInterval(timer);
  }, [page]);
  useEffect(() => {
    if (page === 'articles') refreshWorkflowData().catch(error => setToast(error.message, 'error'));
  }, [page]);
  useEffect(() => {
    if (!['home', 'tasks'].includes(page)) return undefined;
    let stopped = false;
    const load = () => api('/scheduler').then(data => { if (!stopped) setScheduler(data); }).catch(() => {});
    load();
    const timer = window.setInterval(load, 15000);
    return () => { stopped = true; window.clearInterval(timer); };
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
  }, [page, wechatStatus.open, sidebarCollapsed, mobileNav]);
  useEffect(() => {
    if (!toast || toast.tone === 'error') return undefined;
    const timeout = window.setTimeout(() => setToast(''), 3200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const pageTitle = useMemo(() => ({ home: '工作台', topics: '选题中心', articles: '文章库', tasks: 'Agent 任务', wechat: '公众号内容', 'wechat-admin': '公众号后台', plugins: '插件中心', 'plugin-guide': '插件开发指南', logs: '运行日志', settings: '公众号设置' }[page]), [page]);
  const discoverTopics = async (topicPrompt = '', options = {}) => {
    setBusy(true);
    try {
      const result = await api('/topics/discover', { method: 'POST', body: { prompt: topicPrompt, ...options } });
      await refresh();
      setTopicFilter('AI推荐');
      setPage('topics');
      window.location.hash = 'topics';
      setToast('选题任务已启动，可查看真实进度与引用依据');
    } catch (error) { setToast(error.message, 'error'); }
    finally { setBusy(false); }
  };

  const [generationRequest,setGenerationRequest]=useState(null);
  const runTask = async (taskPrompt, topicId, articleOptions) => {
    const topicOnlyRequest = !topicId && /(?:找|寻找|发现|推荐|生成).{0,24}(?:选题|话题)/u.test(taskPrompt) && !/(?:文章|正文|大纲|发布|草稿)/u.test(taskPrompt);
    if (topicOnlyRequest) return discoverTopics(taskPrompt);
    if (!articleOptions) { setGenerationRequest({taskPrompt,topicId}); return; }
    setBusy(true);
    try {
      const result = await api('/tasks', { method: 'POST', body: { prompt: taskPrompt, topicId, articleOptions } });
      await refresh();
      setSelectedWorkflow(result.workflow);
      setPage('tasks');
      window.location.hash = 'tasks';
      setPrompt('');
      setGenerationRequest(null);
      setToast('任务已创建，可在任务页查看执行结果');
    } catch (error) { setToast(error.message, 'error'); }
    finally { setBusy(false); }
  };

  const decide = async (workflowId, decision, scheduledAt) => {
    setBusy(true);
    try {
      const workflow = await api(`/tasks/${workflowId}/approval`, { method: 'POST', body: scheduledAt ? { decision, scheduledAt } : { decision } });
      setSelectedWorkflow(workflow);
      await refresh();
      return { ok: true, workflow };
    } catch (error) {
      // 409 表示草稿仍在公众号侧或账号权限不足：保留当前任务，把后端 message 与处置建议一起展示。
      const message = [error.message, error.action].filter(Boolean).join('；');
      setToast(message, 'error');
      return { ok: false, error: message };
    } finally { setBusy(false); }
  };

  const reconcileWorkflow = async workflowId => {
    setBusy(true);
    try {
      const result = await api(`/tasks/${workflowId}/reconcile`, { method: 'POST', body: {} });
      if (result?.workflow) setSelectedWorkflow(result.workflow);
      await refresh();
      return { ok: true };
    } catch (error) {
      setToast(error.message, 'error');
      return { ok: false, error: error.message };
    } finally { setBusy(false); }
  };

  const cancelSchedule = async workflowId => {
    setBusy(true);
    try {
      const result = await api(`/tasks/${workflowId}/schedule/cancel`, { method: 'POST', body: {} });
      if (result?.workflow) setSelectedWorkflow(result.workflow);
      await refresh();
      return { ok: true };
    } catch (error) {
      setToast(error.message, 'error');
      return { ok: false, error: error.message };
    } finally { setBusy(false); }
  };

  const deleteDraft = async mediaId => {
    try {
      await api(`/wechat/drafts/${encodeURIComponent(mediaId)}`, { method: 'DELETE' });
      await refresh();
      setToast('公众号草稿已删除');
      return true;
    } catch (error) { setToast(error.message, 'error'); return false; }
  };

  const deleteArticle = async articleId => {
    try { await api(`/articles/${articleId}`, { method: 'DELETE' }); await refresh(); return true; }
    catch (error) { setToast(error.message, 'error'); return false; }
  };

  const deleteTopic = async topicId => {
    try { await api(`/topics/${encodeURIComponent(topicId)}`, { method: 'DELETE' }); await refresh(); return true; }
    catch (error) { setToast(error.message, 'error'); return false; }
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
    } catch (error) { setToast(error.message, 'error'); }
    finally { setBusy(false); }
  };

  const choosePage = id => { setPage(id); if (window.location.hash !== `#${id}`) window.location.hash = id; setMobileNav(false); setSelectedWorkflow(null); };

  return <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${page === 'wechat' ? 'app-shell-wechat' : ''} ${page === 'wechat-admin' ? 'app-shell-wechat-admin' : ''}`}>
    <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
      <div className="brand-row"><div className="brand-mark"><Layers3 size={19} strokeWidth={2.3} /></div><span className="brand-name">稿序</span><button className="icon-button sidebar-collapse" aria-label={sidebarCollapsed ? "展开侧栏" : "收起侧栏"} onClick={() => setSidebarCollapsed(value => !value)}><PanelLeftClose size={17} /></button></div>
      <button className="workspace-switch" onClick={() => choosePage('settings')}><span className="workspace-avatar">稿</span><span className="workspace-copy"><strong>{account?.name || '我的公众号'}</strong><small>个人内容工作区</small></span><ChevronDown size={15} /></button>
      <button className="create-task" aria-label="开始创作" title="开始创作" onClick={() => { choosePage('tasks'); window.setTimeout(() => document.getElementById('agent-prompt')?.focus(), 0); }}><Plus size={16} /><span className="create-label">开始创作</span></button>
      <nav className="sidebar-nav" aria-label="主导航">{navGroups.map(group => <div className="nav-group" key={group.label}><div className="nav-heading">{group.label}</div>{group.items.map(item => {
        const Icon = item.icon;
        const count = item.id === 'topics' ? topics.filter(topic => topic.status !== '忽略').length : item.id === 'tasks' ? workflows.filter(task => task.status === 'awaiting_approval').length : 0;
        return <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} title={item.label} aria-current={page === item.id ? 'page' : undefined} onClick={() => choosePage(item.id)}><Icon size={17} strokeWidth={1.9} /><span>{item.label}</span>{count > 0 && <small>{count}</small>}</button>;
      })}</div>)}</nav>
      <div className="sidebar-bottom"><div className="sidebar-note"><ShieldCheck size={16} /><span>本机工作区 · 发布前由你确认{serviceVersion ? ` · v${serviceVersion}` : ''}</span></div><button className={`nav-item settings-anchor ${page === 'settings' ? 'active' : ''}`} title="公众号设置" aria-label="公众号设置" aria-current={page === 'settings' ? 'page' : undefined} onClick={() => choosePage('settings')}><Settings2 size={18} /><span>公众号设置</span><ChevronRight size={14} /></button></div>
    </aside>
    {mobileNav && <button className="mobile-scrim" aria-label="关闭导航" onClick={() => setMobileNav(false)} />}
    <main className="main-area">
      <header className="topbar"><div className="top-left"><button className="icon-button mobile-menu" aria-label="打开导航" onClick={() => setMobileNav(true)}><Menu size={19} /></button><span className="breadcrumb-muted">我的工作区</span><ChevronRight size={14} className="crumb-chevron" /><span className="breadcrumb-current">{pageTitle}</span></div><div className="top-actions"><label className="search-control"><Search size={15} /><input id="global-search" value={query} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) choosePage('articles'); }} onChange={event => setQuery(event.target.value)} placeholder="搜索文章，回车查看" /><kbd>⌘ K</kbd></label><button className="icon-button notification-button" aria-label="查看待审核任务" title="待审核任务" onClick={() => { choosePage('tasks'); openWorkflow(workflows.find(task => task.status === 'awaiting_approval')?.id); }}><Bell size={17} />{workflows.some(task => task.status === 'awaiting_approval') && <i />}</button><div className="wx-connect"><span className={`connection-dot ${account?.mode === 'live' ? 'connected' : ''}`} />{account?.mode === 'live' ? '发布接口就绪' : '发布接口未配置'}</div></div></header>
      <div className="content-wrap" key={page}>
        {page === 'home' && <Dashboard overview={overview} workflows={workflows} onNavigate={(id, filter) => { choosePage(id); if (id === 'articles') setArticleTab(filter || '全部'); if (id === 'tasks') openWorkflow(workflows.find(task => task.status === 'awaiting_approval')?.id); }} articles={articles} onEdit={editArticle} onRun={runTask} onDiscover={discoverTopics} busy={busy} prompt={prompt} setPrompt={setPrompt} onSelectWorkflow={openWorkflow} />}
        {page === 'topics' && <TopicsPage topics={topics} filter={topicFilter} setFilter={setTopicFilter} onRun={runTask} onDiscover={discoverTopics} busy={busy} onRefresh={refresh} notify={setToast} onNavigate={choosePage} onDelete={deleteTopic} />}
        {page === 'articles' && <ArticlesPage articles={articles} tab={articleTab} setTab={setArticleTab} onEdit={editArticle} onDelete={deleteArticle} onNew={async () => { try { const article = await api('/articles', { method: 'POST', body: { title: '', author: '', digest: '', content: '', status: '草稿' } }); await refresh(); setSelectedArticle(article); } catch (error) { setToast(error.message, 'error'); } }} query={query} setQuery={setQuery} notify={setToast} />}
        {page === 'tasks' && <TasksPage workflows={workflows} account={account} selected={selectedWorkflow} selectedId={selectedWorkflowId} setSelected={setSelectedWorkflow} onSelectWorkflow={openWorkflow} onDecide={decide} onReplay={replay} onOpenArticle={openArticle} busy={busy} prompt={prompt} setPrompt={setPrompt} onRun={runTask} onReconcile={reconcileWorkflow} onCancelSchedule={cancelSchedule} onDeleteDraft={deleteDraft} notify={setToast} scheduler={scheduler} />}
        {page === 'wechat' && <WechatContentPage
          account={account} status={wechatStatus} contents={wechatContents} syncRuns={wechatSyncRuns} progress={wechatProgress}
          error={wechatError} busy={wechatBusy} onOpenAdmin={() => choosePage('wechat-admin')}
          onSync={syncWechatPage} onImportCsv={importWechatCsv} onOpenArticle={openWechatArticle}
        />}
        {page === 'wechat-admin' && <WechatAdminPage
          status={wechatStatus} error={wechatError} viewportRef={wechatViewportRef}
          onOpen={openWechatLogin} onClose={() => window.wechatDesktop?.close().then(refreshWechatStatus)} onSignOut={signOutWechat}
        />}
        {page === 'logs' && <LogsPage />}
        {page === 'plugins' && <PluginsPage plugins={plugins} onChange={async (id, enabled) => { try { await api(`/plugins/${id}`, { method: 'PATCH', body: { enabled } }); await refresh(); setToast(enabled ? '插件已启用' : '插件已停用'); } catch (error) { setToast(error.message, 'error'); } }} onRefresh={refresh} notify={setToast} onNavigate={choosePage} />}
        {page === 'plugin-guide' && <PluginGuidePage />}
        {page === 'settings' && <SettingsPage account={account} onSave={async values => { try { const saved = await api('/settings/account', { method: 'PUT', body: values }); await refresh(); setToast('账号设置已保存'); return saved; } catch (error) { setToast(error.message, 'error'); throw error; } }} desktopSupported={Boolean(window.wechatDesktop)} desktopConfig={desktopConfig} onSaveDesktopConfig={saveDesktopConfig} onImportDesktopConfig={importDesktopConfig} desktopConfigBusy={desktopConfigBusy} notify={setToast} />}
      </div>
    </main>
    {generationRequest && <ArticleCompose request={generationRequest} busy={busy} onClose={()=>setGenerationRequest(null)} onConfirm={options=>runTask(generationRequest.taskPrompt,generationRequest.topicId,options)}/> }
    {selectedArticle && <ArticleEditor article={selectedArticle} onClose={() => setSelectedArticle(null)} onDeleteDraft={deleteDraft} toast={setToast} onSave={async values => { try { await api(`/articles/${selectedArticle.id}`, { method: 'PUT', body: values }); await refresh(); setSelectedArticle(null); setToast('文章已保存'); } catch (error) { setToast(error.message, 'error'); throw error; } }} />}
    {selectedWorkflow && page !== 'tasks' && <WorkflowDrawer workflow={selectedWorkflow} onClose={() => setSelectedWorkflow(null)} onDecide={decide} onReplay={replay} onOpenArticle={openArticle} busy={busy} onReconcile={reconcileWorkflow} onCancelSchedule={cancelSchedule} onDeleteDraft={deleteDraft} notify={setToast} />}
    {toast && <div className={`toast toast-${toast.tone}`} role={toast.tone === 'error' ? 'alert' : 'status'}>{toast.tone === 'error' ? <CircleHelp size={16} /> : <Check size={16} />}{toast.message}<button aria-label="关闭提示" onClick={() => setToast('')}><X size={14} /></button></div>}
  </div>;
}

function SectionTitle({ eyebrow, title, subtitle, action }) {
  return <div className="section-title"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action && <div className="section-action">{action}</div>}</div>;
}

function Dashboard({ overview, workflows, articles, onEdit, onNavigate, onRun, onDiscover, busy, prompt, setPrompt, onSelectWorkflow }) {
  const [taskText, setTaskText] = [prompt, setPrompt];
  const stats = overview?.stats ?? { topics: 0, articles: 0, pendingApproval: 0, published: 0 };
  const topTopics = (overview?.topics ?? []).filter(topic => !['忽略', '已收藏'].includes(topic.status));
  const activeTasks = [...workflows].sort((a, b) => Number(b.status === 'awaiting_approval') - Number(a.status === 'awaiting_approval')).slice(0, 4);
  const recentDraft = articles.find(article => ['草稿', '退回修改'].includes(article.status));  return <>
    <div className="welcome-row"><div><div className="eyebrow">{new Intl.DateTimeFormat('zh-CN', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date())}</div><h1>让好内容，有序发生。</h1><p>从一个想法开始，把精力留给创作。</p></div><button className="button secondary-button" onClick={() => onNavigate('articles')}><BookOpenText size={16} />查看文章库</button></div>
    <div className="quick-actions"><button onClick={() => document.getElementById('agent-prompt')?.focus()}><span className="quick-icon"><WandSparkles size={20} /></span><span><strong>开始写作</strong><small>把想法变成第一版草稿</small></span><ChevronRight size={16} /></button><button onClick={() => recentDraft ? onEdit(recentDraft) : onNavigate('articles', '草稿')}><span className="quick-icon blue"><FileText size={20} /></span><span><strong>继续编辑</strong><small>{recentDraft?.title || '查看你的文章草稿'}</small></span><ChevronRight size={16} /></button><button onClick={() => onNavigate('tasks')}><span className="quick-icon orange"><ShieldCheck size={20} /></span><span><strong>审核与发布</strong><small>{stats.pendingApproval ? `${stats.pendingApproval} 篇内容等待确认` : '查看任务进度与结果'}</small></span><ChevronRight size={16} /></button></div>
    {!overview?.model?.configured && <div className="setup-notice"><CircleHelp size={18} /><span>连接模型后，即可发现选题和生成初稿。</span><button className="text-action" onClick={() => onNavigate('settings')}>前往配置<ChevronRight size={15} /></button></div>}
    <section className="agent-compose"><div className="compose-head"><div className="compose-agent"><div className="agent-glyph"><Sparkles size={17} /></div><div><strong>今天，想写点什么？</strong><span>告诉 AI 你的主题、读者和希望的表达方式</span></div></div><span className={`model-label ${overview?.model?.configured ? 'ready' : 'not-ready'}`}><i />{overview?.model?.configured ? '模型已接入' : '请先配置模型'}</span></div><textarea id="agent-prompt" value={taskText} onChange={event => setTaskText(event.target.value)} placeholder="例如：面向职场新人，写一篇关于 AI 提升工作效率的文章，给出 3 个实际例子，语气轻松。" rows={3} /><div className="prompt-presets">{['分享实用方法', '解读行业变化', '讲一个品牌故事'].map(text => <button key={text} onClick={() => { setTaskText(`请为公众号${text}，面向的读者是：`); document.getElementById('agent-prompt')?.focus(); }}>{text}<Plus size={12} /></button>)}</div><div className="compose-footer"><button className="button secondary-button" onClick={() => onDiscover()} disabled={busy}><TrendingUp size={14} />发现选题</button><button className="button primary-button" disabled={busy || !taskText.trim()} onClick={() => onRun(taskText)}>{busy ? <LoaderCircle className="spin" size={16} /> : <Send size={15} />}开始执行</button></div></section>
    <section className="metric-row"><Metric label="待处理选题" value={stats.topics} delta="已排除收藏与忽略项" tone="green" icon={TrendingUp} onClick={() => onNavigate('topics')} /><Metric label="待处理文章" value={stats.articles} delta="草稿与审核中的文章" tone="blue" icon={FileText} onClick={() => onNavigate('articles')} /><Metric label="等待审核" value={stats.pendingApproval} delta={stats.pendingApproval ? '有内容需要你确认' : '当前无需处理'} tone="orange" icon={ShieldCheck} onClick={() => onNavigate('tasks')} /><Metric label="已完成发布" value={stats.published} delta="以文章库状态为准" tone="purple" icon={ArrowUpRight} onClick={() => onNavigate('articles', '已发布')} /></section>
    <div className="dashboard-grid"><section className="content-section topic-section"><div className="section-heading"><div><div className="eyebrow">灵感雷达</div><h2>值得写的选题</h2></div><button className="text-action" onClick={() => onNavigate('topics')}>全部选题<ChevronRight size={15} /></button></div><div className="topic-rows">{topTopics.slice(0, 4).map((topic, index) => <TopicRow key={topic.id} topic={topic} index={index} compact onRun={onRun} onNotify={() => {}} />)}{topTopics.length === 0 && <div className="empty-inline"><div className="empty-icon"><TrendingUp size={17} /></div><div><strong>选题库暂无可处理建议</strong><span>发现一批选题后，会显示在这里。</span></div></div>}</div></section>
      <section className="content-section task-section"><div className="section-heading"><div><div className="eyebrow">自动化</div><h2>待办与最近任务</h2></div><button className="text-action" onClick={() => onNavigate('tasks')}>任务记录<ChevronRight size={15} /></button></div><div className="task-list">{activeTasks.length === 0 ? <div className="empty-inline"><div className="empty-icon"><Bot size={18} /></div><div><strong>暂无任务</strong><span>创建任务后，运行状态会显示在这里。</span></div></div> : activeTasks.map(task => <button className="task-row" key={task.id} onClick={() => onSelectWorkflow(task)}><div className={`task-state-icon state-${task.status}`}><StateIcon status={task.status} /></div><div className="task-row-copy"><strong>{task.prompt}</strong><span>{formatRelative(task.updatedAt)} · {task.stepCount ?? task.steps?.length ?? 0} 个步骤</span></div><StatePill status={task.status} /><ChevronRight size={14} className="task-chevron" /></button>)}</div><div className="task-footer"><span className="live-pulse" />任务状态已同步<button className="icon-button" onClick={() => onNavigate('plugins')} aria-label="插件状态"><Activity size={15} /></button></div></section></div>
  </>;
}

function Metric({ label, value, delta, tone, icon: Icon, onClick }) {
  return <button className="metric" onClick={onClick}><div className="metric-top"><span>{label}</span><span className={`metric-icon ${tone}`}><Icon size={15} /></span></div><div className="metric-value">{value}</div><div className="metric-note">{delta}</div></button>;
}

function TopicsPage({ topics, filter, setFilter, onRun, onDiscover, busy, onRefresh, notify, onNavigate, onDelete }) {
  const [sort, setSort] = useState('score');
  const [category, setCategory] = useState('全部分类');
  const [localQuery, setLocalQuery] = useState('');
  const [pending, setPending] = useState('');
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [selectionAnchor, setSelectionAnchor] = useState(-1);
  const [batchAction, setBatchAction] = useState('');
  const [batchReport, setBatchReport] = useState(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchCompose, setBatchCompose] = useState(null);
  const filters = ['全部', 'AI推荐', '推荐', '待评估', '已收藏', '忽略'];
  const categories = [...new Set(topics.map(topic => topic.category).filter(Boolean))];
  const activeCategory = categories.includes(category) ? category : '全部分类';
  const visible = topics.filter(topic => filter === '全部' ? topic.status !== '忽略' : topic.status === filter);
  const searched = visible.filter(topic => (activeCategory === '全部分类' || topic.category === activeCategory) && `${topic.title} ${topic.summary || ''} ${topic.angle || ''} ${topic.category || ''} ${(topic.tags || []).join(' ')}`.toLowerCase().includes(localQuery.toLowerCase())).sort((a, b) => sort === 'score' ? (b.score ?? -1) - (a.score ?? -1) : a.title.localeCompare(b.title, 'zh-CN'));
  const selectedTopics = topics.filter(topic => selectedIds.has(topic.id));
  const selectedCount = selectedIds.size;
  const visibleSelectedCount = searched.reduce((total, topic) => total + (selectedIds.has(topic.id) ? 1 : 0), 0);
  const hiddenSelectedCount = selectedCount - visibleSelectedCount;
  // 「恢复」只在已忽略的选题可见（当前筛选为已忽略，或所选里含已忽略项）时可用。
  const restoreEnabled = filter === '忽略' || selectedTopics.some(topic => topic.status === '忽略');
  const batchBusy = Boolean(batchAction) || Boolean(busy);
  const batchDoneLabel = { collect: '已收藏', ignore: '已忽略', restore: '已恢复', delete: '已删除' };
  const clearSelection = () => { setSelectedIds(new Set()); setSelectionAnchor(-1); };
  const toggleSelection = (topicId, index, event) => {
    const next = new Set(selectedIds);
    const ranged = Boolean(event?.shiftKey) && selectionAnchor >= 0 && selectionAnchor < searched.length && index >= 0 && index < searched.length;
    if (ranged) {
      const shouldSelect = !selectedIds.has(topicId);
      const [start, end] = selectionAnchor <= index ? [selectionAnchor, index] : [index, selectionAnchor];
      for (let cursor = start; cursor <= end; cursor += 1) {
        const topic = searched[cursor];
        if (!topic) continue;
        if (shouldSelect) next.add(topic.id); else next.delete(topic.id);
      }
    } else if (next.has(topicId)) next.delete(topicId);
    else next.add(topicId);
    setSelectedIds(next);
    setSelectionAnchor(index);
  };
  const selectAllVisible = () => {
    const next = new Set(selectedIds);
    searched.forEach(topic => next.add(topic.id));
    setSelectedIds(next);
    setSelectionAnchor(searched.length - 1);
  };
  const escapeShouldSkip = target => target instanceof Element
    && Boolean(target.closest('.topics-page, textarea, select, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"])'));
  const handlePageKeyDown = event => {
    if (event.key !== 'Escape') return;
    // 输入框、弹窗与创作工作室里的 Esc 保持各自原有的语义。
    if (event.target instanceof Element && event.target.closest('textarea, select, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"])')) return;
    if (batchCompose || batchDeleteOpen || pendingDelete) return;
    if (!selectedIds.size && !batchReport) return;
    event.stopPropagation();
    clearSelection();
  };
  // 焦点落在页面空白处时（事件不经过页面容器）仍可用 Esc 清除选择。
  useEffect(() => {
    if (!selectedCount) return undefined;
    const onKeyDown = event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (escapeShouldSkip(event.target)) return;
      if (document.querySelector('.modal-scrim, .confirm-scrim, .drawer-scrim')) return;
      setSelectedIds(new Set());
      setSelectionAnchor(-1);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedCount]);
  const normalizedFailures = failed => (Array.isArray(failed) ? failed : []).map(item => ({ id: String(item?.id ?? item?.topicId ?? '—'), reason: String(item?.reason ?? '未知原因') }));
  const runBatch = async action => {
    if (batchBusy || !selectedIds.size) return;
    const ids = [...selectedIds];
    setBatchAction(action);
    setBatchReport(null);
    try {
      const result = await api('/topics/batch', { method: 'POST', body: { action, ids } });
      const updated = Array.isArray(result?.updated) ? result.updated : [];
      const failed = normalizedFailures(result?.failed);
      setBatchReport({ kind: 'batch', action, succeeded: updated.length, failed, total: ids.length });
      notify(failed.length ? `成功 ${updated.length} 个，失败 ${failed.length} 个` : `${batchDoneLabel[action]} ${updated.length} 个${action === 'collect' ? '选题' : ''}`, failed.length ? 'error' : 'success');
      clearSelection();
      await onRefresh();
    } catch (error) { notify(error.message, 'error'); }
    finally { setBatchAction(''); }
  };
  const confirmBatchDelete = async () => {
    await runBatch('delete');
    setBatchDeleteOpen(false);
  };
  const confirmBatchGenerate = async articleOptions => {
    if (!batchCompose || batchAction) return;
    const ids = [...batchCompose.ids];
    setBatchAction('generate');
    setBatchReport(null);
    try {
      const result = await api('/topics/batch/generate', { method: 'POST', body: { ids, articleOptions } });
      const created = Array.isArray(result?.created) ? result.created : [];
      const failed = normalizedFailures(result?.failed);
      setBatchReport({ kind: 'generate', action: 'generate', succeeded: created.length, failed, total: ids.length });
      notify(failed.length ? `成功 ${created.length} 个，失败 ${failed.length} 个` : `已创建 ${created.length} 个写作任务`, failed.length ? 'error' : 'success');
      setBatchCompose(null);
      clearSelection();
      await onRefresh();
    } catch (error) { notify(error.message, 'error'); }
    finally { setBatchAction(''); }
  };
  const updateTopic = async (id, action) => {
    if (pending) return;
    setPending(id);
    try { await api(`/topics/${id}/${action}`, { method: 'POST' }); await onRefresh(); notify(action === 'collect' ? '选题已收藏' : '选题已忽略'); }
    catch (error) { notify(error.message, 'error'); }
    finally { setPending(''); }
  };
  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    const ok = await onDelete(pendingDelete.id);
    setDeleting(false);
    setPendingDelete(null);
    if (ok) notify('选题已删除');
  };
  return <div className="topics-page" onKeyDown={handlePageKeyDown}>
    <SectionTitle title="选题中心" subtitle="从真实热点与读者反馈出发，找到下一篇值得写的内容。" />
    <TopicResearch onDiscover={onDiscover} onComplete={onRefresh} busy={busy} onManagePlugins={()=>onNavigate('plugins')} />
    <HotTrends notify={notify} />
    <div className="topic-collection-intro"><span><span className="topic-intro-dot" />你的灵感库</span><span>{topics.filter(topic=>topic.status!=='忽略').length} 个选题<span className="intro-divider">/</span>{topics.filter(topic=>topic.status==='已收藏').length} 个已收藏</span></div>
    <section className="topic-browser" aria-label="选题筛选">
      <div className="topic-toolbar"><div className="segmented">{filters.filter(item=>['全部','已收藏','忽略'].includes(item)||topics.some(topic=>topic.status===item)).map(item => <button key={item} aria-pressed={filter===item} className={filter === item ? 'selected' : ''} onClick={() => setFilter(item)}>{item === '忽略' ? '已忽略' : item}<span>{topics.filter(topic => item === '全部' ? topic.status !== '忽略' : topic.status === item).length}</span></button>)}</div><label className="inline-search"><Search size={15} /><input aria-label="搜索选题" value={localQuery} onChange={event => setLocalQuery(event.target.value)} placeholder="搜索标题、关键词或写作角度" /></label><select className="sort-select" aria-label="选题排序" value={sort} onChange={event => setSort(event.target.value)}><option value="score">匹配度优先</option><option value="title">按标题排序</option></select></div>
      {categories.length > 0 && <div className="topic-category-filters" aria-label="选题分类">{['全部分类',...categories].map(item=><button key={item} aria-pressed={activeCategory===item} onClick={()=>setCategory(item)}>{item}</button>)}</div>}
      <div className="topic-selection-toolbar">
        <button className="button secondary-button" aria-label="全选当前结果" disabled={!searched.length || batchBusy} onClick={selectAllVisible}>全选当前结果</button>
        <button className="button secondary-button" aria-label="清除选择" disabled={!selectedCount || batchBusy} onClick={clearSelection}>清除选择</button>
        <span className="topic-selection-count" aria-live="polite">已选 {selectedCount} / 共 {searched.length}</span>
      </div>
    </section>
    <div className="topic-results-caption"><span>{filter==='已收藏' ? '留给下一次创作的灵感' : filter==='忽略' ? '暂时放下的选题' : '从一个好角度开始'}</span><small>{searched.length} 个结果</small></div>
    <div className="topic-card-grid">{searched.map((topic, index) => <TopicCard key={topic.id} topic={topic} busy={busy || Boolean(pending) || Boolean(batchAction)} pending={pending===topic.id} selected={selectedIds.has(topic.id)} onToggleSelect={event=>toggleSelection(topic.id,index,event)} onRun={onRun} onCollect={()=>updateTopic(topic.id,'collect')} onIgnore={()=>updateTopic(topic.id,'ignore')} onDelete={()=>setPendingDelete(topic)} />)}</div>
    {(selectedCount > 0 || batchReport) && <div className="topic-batch-dock">
    {selectedCount > 0 && <div className="topic-batch-bar" role="toolbar" aria-label="批量操作" aria-busy={Boolean(batchAction)}>
      <div className="topic-batch-bar-summary"><strong>已选 {selectedCount} 个</strong><small>{hiddenSelectedCount > 0 ? `其中 ${hiddenSelectedCount} 个在当前筛选外` : selectedCount > 10 ? '批量生成最多 10 个' : '可批量收藏、忽略、恢复、生成文章或删除'}</small></div>
      <div className="topic-batch-actions">
        <button className="button secondary-button" aria-label="批量收藏选中的选题" aria-busy={batchAction==='collect'} disabled={batchBusy} onClick={()=>runBatch('collect')}>{batchAction==='collect' ? <LoaderCircle size={14} className="spin" /> : <CheckCheck size={14} />}收藏</button>
        <button className="button secondary-button" aria-label="批量忽略选中的选题" aria-busy={batchAction==='ignore'} disabled={batchBusy} onClick={()=>runBatch('ignore')}>{batchAction==='ignore' ? <LoaderCircle size={14} className="spin" /> : <X size={14} />}忽略</button>
        <button className="button secondary-button" aria-label="批量恢复选中的选题" aria-busy={batchAction==='restore'} disabled={batchBusy || !restoreEnabled} title={restoreEnabled ? undefined : '当前没有可恢复的已忽略选题'} onClick={()=>runBatch('restore')}>{batchAction==='restore' ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}恢复</button>
        <button className="button primary-button" aria-label={`批量为选中的 ${selectedCount} 个选题生成文章`} aria-busy={batchAction==='generate'} disabled={batchBusy || selectedCount > 10} title={selectedCount > 10 ? '批量生成最多 10 个选题' : undefined} onClick={()=>{ if (!batchBusy) setBatchCompose({ ids: [...selectedIds], count: selectedCount }); }}>{batchAction==='generate' ? <LoaderCircle size={14} className="spin" /> : <WandSparkles size={14} />}生成文章</button>
        <button className="button danger-button" aria-label="批量删除选中的选题" disabled={batchBusy} onClick={()=>setBatchDeleteOpen(true)}><Trash2 size={14} />删除</button>
      </div>
    </div>}
    {batchReport && <div className="topic-batch-result" aria-live="polite">
      <div className="topic-batch-result-head"><span className="topic-batch-result-summary">{batchReport.failed.length ? `成功 ${batchReport.succeeded} 个，失败 ${batchReport.failed.length} 个` : batchReport.kind === 'generate' ? `已创建 ${batchReport.succeeded} 个写作任务` : `${batchDoneLabel[batchReport.action]} ${batchReport.succeeded} 个${batchReport.action === 'collect' ? '选题' : ''}`}</span>{batchReport.kind === 'generate' && batchReport.succeeded > 0 && <button className="button secondary-button" aria-label="前往任务页查看写作任务" onClick={()=>onNavigate('tasks')}>查看任务<ChevronRight size={14} /></button>}<button className="icon-button" aria-label="关闭批量操作结果" onClick={()=>setBatchReport(null)}><X size={14} /></button></div>
      {batchReport.failed.length > 0 && <details className="topic-batch-failures" open><summary>失败明细（{batchReport.failed.length}）<ChevronDown size={13} /></summary><ul>{batchReport.failed.map((item, index) => <li key={`${item.id}-${index}`}><code>{item.id}</code><span>{item.reason}</span></li>)}</ul></details>}
    </div>}
    </div>}
    {!searched.length && <div className="empty-state topic-empty"><div className="empty-icon"><Sparkles size={23} /></div><strong>{topics.length ? '暂时没有匹配的选题' : '下一篇好内容，从这里开始'}</strong><span>{topics.length ? '试试其他关键词或分类，也可以发现一批新选题。' : '点击发现新选题，结合账号定位寻找创作方向。'}</span><button className="button secondary-button" disabled={busy} onClick={()=>{if(topics.length){setLocalQuery('');setCategory('全部分类');setFilter('全部');}else onDiscover();}}>{topics.length?'重置筛选':'发现新选题'}</button></div>}
    <div className="topic-source-footer"><span><Sparkles size={13} />AI 建议供创作参考，采用前请核实来源与时效。</span><button className="text-action" onClick={() => onNavigate('plugins')}>管理选题来源<ChevronRight size={14} /></button></div>
    {pendingDelete && <ConfirmDialog title="删除这个选题？" description={`「${pendingDelete.title}」将从选题库中移除，该操作不可撤销。`} confirmLabel="删除选题" busy={deleting} onCancel={() => setPendingDelete(null)} onConfirm={confirmDelete} />}
    {batchDeleteOpen && <ConfirmDialog title={`删除选中的 ${selectedCount} 个选题？`} description={<span>将删除 {selectedCount} 个选题，该操作不可撤销。{selectedTopics.length > 0 && <span className="batch-confirm-titles">涉及：{selectedTopics.slice(0, 5).map(topic => `「${topic.title}」`).join('、')}{selectedTopics.length > 5 ? ` 等 ${selectedTopics.length} 个` : ''}</span>}</span>} confirmLabel="删除选题" busy={batchAction === 'delete'} onCancel={() => setBatchDeleteOpen(false)} onConfirm={confirmBatchDelete} />}
    {batchCompose && <ArticleCompose request={{ taskPrompt: `批量为 ${batchCompose.count} 个选题生成文章` }} title={`批量为 ${batchCompose.count} 个选题生成文章`} busy={batchAction === 'generate'} onClose={()=>{ if (batchAction !== 'generate') setBatchCompose(null); }} onConfirm={confirmBatchGenerate} />}
  </div>;
}

function TopicCard({topic, busy, pending, selected, onToggleSelect, onRun, onCollect, onIgnore, onDelete}) {
  const sources = topic.sources || [];
  return <article className={`topic-card ${selected ? 'is-selected' : ''}`}>
    <div className="topic-card-top"><div className="topic-card-leading">
      {onToggleSelect && <label className="topic-card-select"><input type="checkbox" checked={Boolean(selected)} aria-label={`选择「${topic.title}」`} onClick={onToggleSelect} onChange={()=>{}} /></label>}
      <span className="topic-category-label">{topic.category || '创作灵感'}</span>
    </div><span className={`status-tag ${topic.status==='已收藏'?'tag-saved':'tag-muted'}`}>{topic.status}</span></div>
    <h2>{topic.title}</h2><p className="topic-card-summary">{topic.summary || '展开资料，进一步评估这个选题的创作价值。'}</p>
    <div className="topic-card-angle"><span><WandSparkles size={13} />写作切入点</span><p>{topic.angle || '从目标读者最关心的问题出发，结合具体案例展开。'}</p></div>
    <div className="topic-card-tags">{(topic.tags || []).slice(0,3).map(tag=><span key={tag}>#{tag}</span>)}<span className="topic-card-match" title="选题推荐评分，仅供参考">匹配度 <strong>{Number.isFinite(topic.score)?topic.score:'—'}</strong></span></div>
    {topic.reasoningSummary && <div className="topic-recommendation-reason"><strong>推荐依据{topic.generator ? ` · ${topic.generator.name}` : ''}</strong><p>{topic.reasoningSummary}</p></div>}
    <details className="topic-card-sources"><summary>查看选题资料<ChevronDown size={13} /></summary>{topic.summary && <p>{topic.summary}</p>}{topic.evidence?.articles?.map(item=><p key={item.id}>参考文章：{item.title}<br/>{item.mode} · {item.metric} {item.value}</p>)}{topic.verificationNotes && <p>待核实：{topic.verificationNotes}</p>}{sources.length?sources.map((source,index)=>{let href='';try {const url=new URL(source.url);if(['https:','http:'].includes(url.protocol))href=url.href;}catch{}return <div key={index}>{href?<a href={href} target="_blank" rel="noreferrer">{source.label || '查看来源'}<ArrowUpRightFromSquare size={12} /></a>:<span>{source.label || 'AI 建议 · 待核实'}</span>}{source.age && <small>{source.age}</small>}</div>;}):<span>暂无外部来源，采用前请核实相关信息。</span>}</details>
    <div className="topic-card-actions"><button className="button subtle-button" disabled={busy} onClick={()=>onRun(`围绕「${topic.title}」生成公众号文章${topic.angle ? `，建议写作角度：${topic.angle}` : ''}`,topic.id)}><WandSparkles size={14} />生成文章</button><div><button className="text-action" disabled={busy || topic.status==='已收藏'} onClick={onCollect}>{pending?<LoaderCircle size={13} className="spin" />:<CheckCheck size={14} />}{topic.status==='已收藏'?'已收藏':'收藏'}</button>{topic.status!=='忽略' && <button className="text-action topic-ignore" disabled={busy} onClick={onIgnore}>忽略</button>}{onDelete && <button className="text-action topic-delete" aria-label={`删除选题 ${topic.title}`} title="删除选题" disabled={busy} onClick={onDelete}><Trash2 size={13} />删除</button>}</div></div>
  </article>;
}

function TopicRow({ topic, index, compact = false, onRun, onCollect, onIgnore }) {
  const [expanded, setExpanded] = useState(false);
  return <article className={`topic-row ${compact ? 'topic-row-compact' : ''}`}><button className="topic-rank" onClick={() => setExpanded(!expanded)}>{String(index + 1).padStart(2, '0')}</button><div className="topic-main"><div className="topic-title-line"><button className="topic-title" onClick={() => setExpanded(!expanded)}>{topic.title}</button><span className={`status-tag ${topic.status === '推荐' || topic.status === 'AI推荐' ? 'tag-recommended' : topic.status === '已收藏' ? 'tag-saved' : 'tag-muted'}`}>{topic.status}</span></div><div className="topic-meta"><span>{topic.category}</span><i />{topic.tags.map(tag => <span key={tag} className="topic-tag">{tag}</span>)}<i /><span>{topic.sources[0]?.age ?? '刚刚'}</span></div>{expanded && <div className="topic-detail"><p>{topic.summary}</p><div className="angle-box"><span>建议角度</span>{topic.angle}</div>{topic.sources?.[0]?.url ? <a href={topic.sources[0].url} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}><ArrowUpRightFromSquare size={13} />{topic.sources[0]?.label ?? '查看来源'}</a> : <span className="topic-source-label"><Sparkles size={12} />{topic.sources?.[0]?.label ?? 'AI 选题建议 · 待核实'}</span>}</div>}</div><div className="topic-score"><span>匹配度</span><strong>{Number.isFinite(topic.score) ? topic.score : '—'}</strong></div><div className="topic-actions">{onCollect && <button className="icon-button row-action" onClick={onCollect} aria-label="收藏选题" title="收藏"><CheckCheck size={16} /></button>}{onIgnore && <button className="icon-button row-action" onClick={onIgnore} aria-label="忽略选题" title="忽略"><X size={16} /></button>}<button className="button subtle-button" onClick={() => onRun(`围绕「${topic.title}」生成公众号文章`, topic.id)}><WandSparkles size={14} />生成文章</button></div></article>;
}

function ArticlesPage({ articles, tab, setTab, onEdit, onDelete, onNew, query, setQuery, notify }) {
  const PAGE_SIZE = 20;
  const tabs = ['全部', '待审核', '草稿', '已发布', '退回修改'];
  const [sort, setSort] = useState('updated');
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState(query ?? '');
  const [applied, setApplied] = useState((query ?? '').trim());
  const [serverPage, setServerPage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);

  useEffect(() => { setKeyword(query ?? ''); }, [query]);
  useEffect(() => {
    const timer = window.setTimeout(() => { setApplied(keyword.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);
  useEffect(() => { setPage(1); }, [tab]);

  useEffect(() => {
    let stopped = false;
    setLoading(true); setPageError('');
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) });
    if (applied) params.set('q', applied);
    if (tab !== '全部') params.set('status', tab);
    api(`/articles/page?${params.toString()}`)
      .then(result => {
        if (stopped) return;
        const items = Array.isArray(result) ? result : Array.isArray(result?.items) ? result.items : [];
        setServerPage({ items, total: Number(result?.total ?? items.length) || 0 });
      })
      .catch(error => { if (!stopped) { setServerPage(null); setPageError(error.message); } })
      .finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; };
  }, [tab, applied, page, reloadToken]);

  const filtered = useMemo(() => articles
    .filter(article => (tab === '全部' || article.status === tab) && `${article.title} ${article.author}`.toLowerCase().includes(applied.toLowerCase()))
    .sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title, 'zh-CN') : sort === 'length' ? (b.contentLength ?? 0) - (a.contentLength ?? 0) : new Date(b.updatedAt) - new Date(a.updatedAt)), [articles, tab, applied, sort]);
  const usingServer = Boolean(serverPage) && !pageError;
  const pageItems = usingServer ? serverPage.items : filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const shown = [...pageItems].sort((a, b) => sort === 'title' ? (a.title ?? '').localeCompare(b.title ?? '', 'zh-CN') : sort === 'length' ? (b.contentLength ?? 0) - (a.contentLength ?? 0) : new Date(b.updatedAt) - new Date(a.updatedAt));
  const total = usingServer ? serverPage.total : filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageNumbers = totalPages <= 7 ? Array.from({ length: totalPages }, (_, index) => index + 1)
    : [...new Set([1, totalPages, ...Array.from({ length: 3 }, (_, index) => Math.max(2, Math.min(currentPage - 1, totalPages - 3)) + index)])].sort((a, b) => a - b);
  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    const ok = await onDelete(pendingDelete.id);
    setDeleting(false);
    setPendingDelete(null);
    if (ok) { setReloadToken(value => value + 1); notify?.('文章已删除'); }
  };
  return <><SectionTitle eyebrow="内容管理 / CONTENT LIBRARY" title="文章库" subtitle="管理文章版本、排版状态和发布进度。" action={<div className="article-library-actions"><button className="button secondary-button" onClick={() => setTranscriptOpen(true)} aria-label="从字幕或讲稿导入文章"><FileUp size={15} />导入字幕/讲稿</button><button className="button primary-button" onClick={onNew}><Plus size={15} />新建文章</button></div>} />
    <div className="article-toolbar"><div className="segmented">{tabs.map(item => <button className={tab === item ? 'selected' : ''} key={item} onClick={() => setTab(item)}>{item}<span>{articles.filter(article => item === '全部' || article.status === item).length}</span></button>)}</div><label className="inline-search"><Search size={15} /><input aria-label="搜索文章" value={keyword} onChange={event => { setKeyword(event.target.value); setQuery(event.target.value); }} placeholder="搜索文章" /></label><select className="sort-select" aria-label="文章排序" value={sort} onChange={event => setSort(event.target.value)}><option value="updated">最近更新</option><option value="title">标题排序</option><option value="length">字数最多</option></select></div>
    {pageError && <p className="article-page-note" role="status">分页接口暂不可用，已改用本地分页：{pageError}</p>}
    <div className="article-table-wrap"><table className="article-table"><thead><tr><th>文章</th><th>状态</th><th>字数</th><th>最近更新</th><th /></tr></thead><tbody>{shown.map(article => <tr key={article.id}><td><button className="article-cell" onClick={() => onEdit(article)}><span className="article-thumb"><FileText size={17} /></span><span><strong>{article.title || '未命名文章'}</strong><small>{article.author} · {article.digest}</small></span></button></td><td><span className={`article-status ${article.status === '待审核' ? 'review' : article.status === '已发布' ? 'published' : ''}`}><i />{article.status}</span></td><td>{(article.contentLength ?? 0).toLocaleString()} 字</td><td>{formatRelative(article.updatedAt)}</td><td><div className="article-row-actions"><button className="icon-button" aria-label={`编辑文章 ${article.title || '未命名文章'}`} title="编辑" onClick={() => onEdit(article)}><ChevronRight size={16} /></button><button className="icon-button row-delete" aria-label={`删除文章 ${article.title || '未命名文章'}`} title="删除" onClick={() => setPendingDelete(article)}><Trash2 size={15} /></button></div></td></tr>)}</tbody></table>{!shown.length && !loading && <div className="empty-state table-empty"><div className="empty-icon"><FileText size={19} /></div><strong>{articles.length ? '这个分类还没有文章' : '文章库还是空的'}</strong><span>{articles.length ? '调整关键词或切换分类，也可以新建文章。' : '创建一篇文章，开始记录你的想法。'}</span><button className="button secondary-button" onClick={onNew}><Plus size={15} />新建文章</button></div>}{loading && <div className="empty-state table-empty"><div className="empty-icon"><LoaderCircle size={19} className="spin" /></div><strong>正在加载文章…</strong></div>}</div>
    {total > PAGE_SIZE && <nav className="content-pagination" aria-label="文章分页"><span aria-live="polite">共 {total} 篇 · 第 {currentPage} / {totalPages} 页</span><div className="pagination-controls"><button className="button secondary-button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>上一页</button>{pageNumbers.map((item, index) => <React.Fragment key={item}>{index > 0 && item - pageNumbers[index - 1] > 1 && <span className="pagination-ellipsis" aria-hidden="true">…</span>}<button className={`button pagination-number ${item === currentPage ? 'is-current' : ''}`} aria-label={`第 ${item} 页`} aria-current={item === currentPage ? 'page' : undefined} onClick={() => setPage(item)}>{item}</button></React.Fragment>)}<button className="button secondary-button" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>下一页</button></div></nav>}
    {pendingDelete && <ConfirmDialog title="删除这篇文章？" description={`「${pendingDelete.title || '未命名文章'}」将从文章库中移除，该操作不可撤销。`} confirmLabel="删除文章" busy={deleting} onCancel={() => setPendingDelete(null)} onConfirm={confirmDelete} />}
    {transcriptOpen && <TranscriptImport onClose={() => setTranscriptOpen(false)} onImported={article => { setTranscriptOpen(false); onEdit?.(article); }} notify={notify} />}
  </>;
}

function WechatContentPage({ account, status, contents, syncRuns, progress, error, busy, onOpenAdmin, onSync, onImportCsv, onOpenArticle }) {
  const [contentQuery, setContentQuery] = useState('');
  const [contentSort, setContentSort] = useState('published');
  const [contentPage, setContentPage] = useState(1);

  const [contentType, setContentType] = useState('all');
  useEffect(() => setContentPage(1), [contentQuery, contentType, contentSort]);
  const [pageType, setPageType] = useState('');
  const [rangeMode, setRangeMode] = useState('recent');
  const [days, setDays] = useState(10);
  const loggedIn = Boolean(status.loggedIn ?? status.authenticated);
  const latestRun = syncRuns[0];
  const lastCapturedAt = contents.reduce((latest, item) => !latest || item.lastSeenAt > latest ? item.lastSeenAt : latest, null);
  const knownNonArticles = new Set(['内容管理', '数据分析', '账号设置', '公众号内容', '全部文章', '草稿箱']);
  const dedupedContents = new Map();
  for (const item of contents) {
    const title = String(item.title ?? '').trim();
    if (!isWechatArticleTitle(title) || !['published', 'drafts', 'analytics'].includes(item.pageType) || knownNonArticles.has(title) || /(关于腾讯|服务协议|规则中心|腾讯客服|侵权投诉|反馈官号|上传日志)/.test(title)) continue;
    const key = item.url || `${item.pageType}|${String(item.title ?? '').trim()}|${item.publishedAt ?? ''}`;
    const current = dedupedContents.get(key);
    if (!current || (item.lastSeenAt ?? '') > (current.lastSeenAt ?? '')) dedupedContents.set(key, item);
  }
  const items = [...dedupedContents.values()];
  const filteredItems = items.filter(item => (contentType === 'all' || item.pageType === contentType) && `${item.title} ${item.author || ''}`.toLowerCase().includes(contentQuery.toLowerCase()));
  const visibleItems = sortWechatContent(filteredItems, contentSort);
  const readingKinds = new Set(filteredItems.map(item => displayedMetric(item.metrics, 'reads', 'readers')).filter(metric => metric.value !== null).map(metric => metric.id));
  const totalPages = Math.max(1, Math.ceil(visibleItems.length / 12));
  const currentPage = Math.min(contentPage, totalPages);
  const pageNumbers = totalPages <= 7 ? Array.from({ length: totalPages }, (_, index) => index + 1)
    : [...new Set([1, totalPages, ...Array.from({ length: 3 }, (_, index) => Math.max(2, Math.min(currentPage - 1, totalPages - 3)) + index)])].sort((a, b) => a - b);
  const pageItems = visibleItems.slice((currentPage - 1) * 12, currentPage * 12);
  const selectedDays = rangeMode === 'recent' ? Number(days) : null;
  const progressLabel = {
    connecting: '正在连接已登录的公众号会话',
    navigating: '正在后台定位文章列表',
    loading_list: '正在等待文章列表加载',
    reading: `正在读取第 ${progress?.page ?? 0} 屏`,
    saving: `正在保存 ${progress?.saved ?? 0} / ${progress?.items ?? 0} 篇`,
    complete: '采集完成，正在刷新内容库',
  }[progress?.phase] || '正在启动采集';
  return <div className="wechat-page">
    <SectionTitle title="公众号内容" subtitle={account?.name || '管理文章与内容表现'} action={
      <div className="wechat-toolbar-actions collection-toolbar">
        <button className="button toolbar-quiet" onClick={onOpenAdmin} disabled={!status.supported}><Globe2 size={14} />公众号后台</button>
        <details className="collection-disclosure"><summary>采集选项<ChevronDown size={14} /></summary><div className="collection-options"><label className="wechat-control-field" title="采集或导入的内容类型"><Layers3 size={14} /><select className="wechat-page-type" aria-label="读取或导入类型" value={pageType} onChange={event => setPageType(event.target.value)} disabled={!status.supported || busy}><option value="">自动识别</option><option value="published">已发表文章</option><option value="drafts">草稿箱</option><option value="analytics">数据分析</option></select></label>
        <div className="wechat-range-control" role="group" aria-label="采集时间范围">
          <button type="button" className={rangeMode === 'all' ? 'selected' : ''} onClick={() => setRangeMode('all')} aria-pressed={rangeMode === 'all'} disabled={busy}>全部</button>
          <button type="button" className={rangeMode === 'recent' ? 'selected' : ''} onClick={() => setRangeMode('recent')} aria-pressed={rangeMode === 'recent'} disabled={busy}>最近</button>
          {rangeMode === 'recent' && <><input aria-label="最近天数" type="number" min="1" max="3650" step="1" value={days} onChange={event => setDays(Math.max(1, Math.min(3650, Number(event.target.value) || 1)))} disabled={busy} /><span>天</span></>}
        </div>
        </div></details>
        <button className="button toolbar-quiet" onClick={() => onImportCsv(pageType, selectedDays)} disabled={!status.supported || busy}><FileText size={14} />导入文件</button>
        <button className="button primary-button" onClick={() => onSync(pageType, selectedDays)} disabled={!status.supported || busy || (rangeMode === 'recent' && (!Number.isInteger(selectedDays) || selectedDays < 1))}>{busy ? <LoaderCircle size={14} className="spin" /> : <Activity size={14} />}{items.length ? '更新数据' : '开始采集'}</button>
      </div>
    } />
    {busy && <section className="wechat-progress"><div className="wechat-progress-copy"><LoaderCircle size={15} className="spin" /><strong>{progressLabel}</strong><span>已发现 {progress?.items ?? 0} 篇</span><span className="wechat-progress-scope">范围：{selectedDays ? `最近 ${selectedDays} 天` : '全部历史'}</span></div><div className="wechat-progress-track"><i /></div></section>}
    {error && <div className="wechat-error"><CircleHelp size={15} /><span>{error}</span></div>}
    <div className="account-status-line"><span className={loggedIn ? 'online-label' : 'offline-label'}><i />{!status.supported ? '浏览器预览' : loggedIn ? '后台已登录' : '后台未登录'}</span><span>{lastCapturedAt ? `更新于 ${formatDate(lastCapturedAt)}` : '尚未采集数据'}</span></div>
    <WechatAnalytics items={items} refreshKey={`${lastCapturedAt || ''}:${latestRun?.id || ''}`} />
    <section className="wechat-content-section"><div className="section-heading"><div><h2>文章</h2></div><span className="count-label">{items.length} 条记录</span></div>
      <div className="article-toolbar"><div className="segmented">{[['all', '全部'], ['published', '已发表'], ['drafts', '草稿'], ['analytics', '数据分析']].map(([value, label]) => <button key={value} className={contentType === value ? 'selected' : ''} onClick={() => setContentType(value)}>{label}</button>)}</div><label className="inline-search"><Search size={15} /><input aria-label="搜索已采集内容" placeholder="搜索已采集文章" value={contentQuery} onChange={event => setContentQuery(event.target.value)} /></label><select className="sort-select" aria-label="公众号文章排序" value={contentSort} onChange={event => setContentSort(event.target.value)}><option value="published">最近发表</option><option value="captured">最近采集</option><option value="reads">阅读最多</option><option value="title">标题排序</option></select></div>
      {contentSort === 'reads' && <p className="content-sort-note">{readingKinds.size > 1 ? '按卡片显示的阅读数值从高到低排列；当前数据包含阅读人数与次数，请留意指标标签。' : readingKinds.has('readers') ? '按阅读人数从高到低排列，未采集阅读数据的文章排在最后。' : '按阅读次数从高到低排列，未采集阅读数据的文章排在最后。'}</p>}
      {contentSort === 'published' && filteredItems.some(item => !item.publishedAt) && <p className="content-sort-note">发布时间未知的文章排在最后；可切换“最近采集”查看刚更新的内容。</p>}
      {visibleItems.length ? <div className="wechat-content-list">{pageItems.map(item => <WechatContentRow item={item} key={item.id} onOpenArticle={onOpenArticle} />)}</div> : <div className="empty-state"><div className="empty-icon"><BookOpenText size={18} /></div><strong>{items.length ? '没有匹配的内容' : '还没有同步的公众号内容'}</strong><span>{items.length ? '试试其他关键词，或切换内容分类。' : '先登录公众号后台，再点击“开始采集”保存文章。'}</span></div>}
    </section>
    {visibleItems.length > 12 && <nav className="content-pagination" aria-label="文章分页"><span aria-live="polite">共 {visibleItems.length} 篇 · 第 {currentPage} / {totalPages} 页</span><div className="pagination-controls"><button className="button secondary-button" disabled={currentPage <= 1} onClick={() => setContentPage(currentPage - 1)}>上一页</button>{pageNumbers.map((page, index) => <React.Fragment key={page}>{index > 0 && page - pageNumbers[index - 1] > 1 && <span className="pagination-ellipsis" aria-hidden="true">…</span>}<button className={`button pagination-number ${page === currentPage ? 'is-current' : ''}`} aria-label={`第 ${page} 页`} aria-current={page === currentPage ? 'page' : undefined} onClick={() => setContentPage(page)}>{page}</button></React.Fragment>)}<button className="button secondary-button" disabled={currentPage >= totalPages} onClick={() => setContentPage(currentPage + 1)}>下一页</button></div></nav>}
    {!status.supported && <div className="wechat-desktop-notice"><Bot size={18} /><div><strong>此功能需要桌面应用</strong><span>网页登录与文件导入只在 Electron 桌面端开放；浏览器版本不会请求或保存登录凭据。</span></div></div>}
    {rangeMode === 'recent' && <div className="wechat-range-note">按文章发布时间筛选；后台只显示月日或未显示日期的条目会标记为未知日期并保留。</div>}
    <details className="sync-history-disclosure"><summary>同步记录<span>{syncRuns.length} 次 · 查看采集详情</span></summary>
    <section className="wechat-sync-history"><div className="section-heading"><div><div className="eyebrow">SYNC HISTORY</div><h2>同步记录</h2></div><span className="count-label">{syncRuns.length} 次</span></div>{syncRuns.length ? syncRuns.slice(0, 8).map(run => <div className="wechat-sync-run" key={run.id}><span className={`sync-run-dot ${run.status}`} /><strong>{run.status === 'succeeded' ? '同步完成' : run.status === 'partial' ? '部分完成' : '同步失败'}</strong><span>{run.sourcePageTitle || run.pageType || '公众号后台'}</span><small>{formatDate(run.capturedAt ?? run.createdAt)} · 新增 {run.insertedCount ?? 0} · 更新 {run.updatedCount ?? 0} · 跳过 {run.skippedCount ?? 0}</small></div>) : <div className="empty-small">暂无同步记录</div>}</section></details>
  </div>;
}

function WechatAdminPage({ status, error, viewportRef, onOpen, onClose, onSignOut }) {
  const loggedIn = Boolean(status.loggedIn ?? status.authenticated);
  const loading = status.status === 'loading' || status.status === 'opening';
  const failed = status.status === 'load_failed';
  const navigating = status.navigationStatus === 'navigating';
  const navigationFailed = status.navigationStatus === 'failed';
  const statusLabel = navigating ? '正在打开发表记录' : loggedIn ? '已登录' : loading ? '正在加载' : failed ? '加载失败' : status.open ? '等待扫码' : '未打开';
  const details = status.navigationError || status.error || (navigating
    ? '已确认登录，正在自动进入发表记录。'
    : loading
    ? '登录页面正在加载；二维码出现后扫码即可。'
    : status.title || status.url || '首次使用请扫码登录，之后会自动复用此设备的会话。');
  return <div className="wechat-admin-page">
    <SectionTitle eyebrow="微信工作区 / OFFICIAL ACCOUNT" title="公众号后台" subtitle="在独立工作区登录并操作官方公众号后台。" action={
      <div className="wechat-admin-actions">
        {(failed || navigationFailed) && <button className="button secondary-button" onClick={onOpen}><Activity size={14} />{navigationFailed ? '重试打开发表记录' : '重新加载'}</button>}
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
    {(loading || navigating) && <div className="wechat-load-progress" role="status" aria-label={navigating ? '正在打开发表记录' : '正在加载公众号后台'}><i /></div>}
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
  const [snapshotError, setSnapshotError] = useState('');
  const loadSnapshots = async () => {
    if (expanded) { setExpanded(false); return; }
    setExpanded(true);
    if (snapshots.length) return;
    setLoading(true); setSnapshotError('');
    try { setSnapshots(await api(`/wechat/content/${encodeURIComponent(item.id)}/snapshots`)); }
    catch { setSnapshotError('历史快照加载失败，请收起后重试。'); }
    finally { setLoading(false); }
  };
  const metrics = [...new Map((Array.isArray(item.metrics) ? item.metrics : []).map(metric => [`${metric.name}|${metric.period ?? ''}`, metric])).values()];
  const label = { analytics: '数据统计', drafts: '草稿', published: '已发表' }[item.pageType] ?? '公众号内容';
  const metricLabel = metric => `${metric.name}${metric.period ? ` · ${metric.period}` : ''}`;
  const formattedMetricValue = metric => `${Number(metric.value).toLocaleString('zh-CN')}${metric.unit && metric.unit !== 'count' ? ` ${metric.unit}` : ''}`;
  const articleUrl = (() => {
    try { const url = new URL(item.url); return url.pathname === '/' ? '' : item.url; }
    catch { return ''; }
  })();
  return <article className="wechat-content-row">
    <div className="wechat-content-main">
      <div className="wechat-content-title"><strong>{item.title || '无标题'}</strong><span className="status-tag tag-muted">{label}</span></div>
      <div className="wechat-content-meta"><span>{item.author || '公众号'}</span><i /><span>{item.publishedAt ? formatDate(item.publishedAt) : '发布时间未知'}</span><i /><span>采集于 {formatDate(item.lastSeenAt)}</span></div>
      {item.summary && <p>{item.summary}</p>}
      <div className="row-core-metrics">{[['reads', 'readers'], ['likes', 'likers'], ['shares', 'sharers']].map(([preferred, fallback]) => { const metric = displayedMetric(metrics, preferred, fallback); return <div key={preferred}><span>{metric.label}</span><strong>{metric.value?.toLocaleString('zh-CN') ?? '未采集'}</strong></div>; })}</div>{metrics.length > 0 && <details className="all-metrics"><summary>全部采集指标 · {metrics.length} 项</summary><div className="wechat-metrics-grid">{metrics.map((metric, index) => <div className="wechat-metric-cell" key={`${metric.name}-${metric.period ?? 'total'}-${index}`}><span>{metricLabel(metric)}</span><strong>{formattedMetricValue(metric)}</strong></div>)}</div></details>}
      {item.pageType !== 'drafts' && metrics.length === 0 && <p className="content-sort-note">已更新文章信息，但尚未读取到统计指标。请在公众号后台确认该文章的数据是否可见；也可导出统计文件后导入。</p>}
      <div className="wechat-row-actions">{articleUrl && <a href={articleUrl} target={onOpenArticle ? undefined : '_blank'} rel={onOpenArticle ? undefined : 'noreferrer'} onClick={event => { if (!onOpenArticle) return; event.preventDefault(); onOpenArticle(articleUrl); }}>查看文章<ArrowUpRightFromSquare size={12} /></a>}<button className="text-action" onClick={loadSnapshots} aria-expanded={expanded}>{expanded ? '收起历史快照' : '查看历史快照'}<ChevronDown size={13} /></button></div>
      {expanded && <div className="wechat-snapshots">{loading ? <span>正在读取快照…</span> : snapshotError ? <span role="alert">{snapshotError}</span> : snapshots.length ? snapshots.map(snapshot => {
        const snapshotMetrics = [...new Map((snapshot.metrics ?? []).map(metric => [`${metric.name}|${metric.period ?? ''}`, metric])).values()];
        return <div className="wechat-snapshot-row" key={`${snapshot.capturedAt}-${snapshot.createdAt}`}><time>{formatDate(snapshot.capturedAt)}</time><div>{snapshotMetrics.length ? snapshotMetrics.map((metric, index) => <span className="snapshot-metric" key={`${metric.name}-${metric.period ?? 'total'}-${index}`}>{metricLabel(metric)} <strong>{formattedMetricValue(metric)}</strong></span>) : <span>本次没有读取到指标</span>}</div></div>;
      }) : <span>暂无采集快照</span>}</div>}
    </div>
  </article>;
}

function TasksPage({ workflows, account, selected, selectedId, setSelected, onSelectWorkflow, onDecide, onReplay, onOpenArticle, busy, prompt, setPrompt, onRun, onReconcile, onCancelSchedule, onDeleteDraft, notify, scheduler }) {
  const active = selected ?? null;
  // 列表是摘要，详情需要完整记录：首次进入时加载第一条任务的完整内容。
  const loadedRef = useRef('');
  useEffect(() => {
    if (active || workflows.length === 0) return;
    const target = workflows[0].id;
    if (loadedRef.current === target) return;
    loadedRef.current = target;
    onSelectWorkflow?.(target);
  }, [active, workflows, onSelectWorkflow]);
  const selectTask = item => { loadedRef.current = item.id; onSelectWorkflow?.(item.id); };
  return <><SectionTitle eyebrow="自动化 / ORCHESTRATION" title="Agent 任务" subtitle="查看计划、运行过程、可审阅的决策依据和历史版本。" />{scheduler && <div className={`scheduler-strip ${scheduler.running ? 'is-running' : ''}`} role="status" aria-label="定时发布服务状态"><CalendarClock size={15} /><span><strong>定时发布服务{scheduler.running ? '运行中' : '未运行'}</strong><small>{scheduler.nextDueAt ? `下一次计划发布：${formatDate(scheduler.nextDueAt)}` : '当前没有待发布的排期'}{scheduler.lastTickAt ? ` · 最近检查 ${formatClock(scheduler.lastTickAt)}` : ''}</small></span></div>}<section className="task-prompt-bar"><div className="agent-glyph"><Sparkles size={16} /></div><input id="agent-prompt" value={prompt} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !busy && prompt.trim()) { event.preventDefault(); onRun(prompt); } }} placeholder="继续给 Agent 一个任务..." /><button className="button primary-button" disabled={busy || !prompt.trim()} onClick={() => onRun(prompt)}>{busy ? <LoaderCircle className="spin" size={15} /> : <Send size={14} />}运行</button></section><div className="task-workspace"><div className="task-inbox"><div className="list-heading"><strong>运行历史</strong><span>{workflows.length} 项</span></div>{workflows.map(item => <button key={item.id} className={`task-inbox-item ${(selectedId || active?.id) === item.id ? 'selected' : ''}`} onClick={() => selectTask(item)}><div className={`task-state-icon state-${item.status}`}><StateIcon status={item.status} /></div><div className="task-row-copy"><strong>{item.prompt}</strong><span>{formatRelative(item.updatedAt)}{item.replayOf ? ' · 重跑' : ''}</span></div><StatePill status={item.status} /></button>)}{workflows.length === 0 && <div className="empty-small">暂无任务</div>}</div>{active ? <WorkflowDetail workflow={active} publishMode={account?.publishMode ?? 'auto'} onDecide={onDecide} onReplay={onReplay} onOpenArticle={onOpenArticle} busy={busy} onReconcile={onReconcile} onCancelSchedule={onCancelSchedule} onDeleteDraft={onDeleteDraft} notify={notify} /> : <div className="task-detail-empty"><Bot size={24} /><strong>选择一个运行查看完整过程</strong><span>输入、决策摘要、工具结果和审批记录都会留档。</span></div>}</div></>;
}

function WorkflowDetail({ workflow, publishMode = 'auto', onDecide, onReplay, onOpenArticle, busy, onReconcile, onCancelSchedule, onDeleteDraft, notify }) {
  const requiresApproval = workflow.status === 'awaiting_approval';
  const draftOnly = publishMode === 'draft_only';
  const activeStep = workflow.steps.find(step => step.status === 'running');
  const articleLink = workflow.result?.articleId && onOpenArticle ? <button className="button secondary-button" onClick={() => onOpenArticle(workflow.result.articleId)}><FileText size={14} />查看文章</button> : null;
  const [scheduledAt, setScheduledAt] = useState('');
  const [actionError, setActionError] = useState('');
  const [confirmDraft, setConfirmDraft] = useState(false);
  const [deletingDraft, setDeletingDraft] = useState(false);
  const draftId = workflow.publication?.draftId ?? '';
  const scheduledFor = workflow.scheduledAt ?? workflow.publication?.scheduledAt ?? null;
  const needsReconcile = ['publishing', 'reconciling', 'unknown'].includes(workflow.status);
  const scheduleValid = Boolean(scheduledAt) && Date.parse(scheduledAt) > Date.now();
  const decide = async (decision, when) => {
    setActionError('');
    const result = await onDecide?.(workflow.id, decision, when);
    if (result && result.ok === false) { setActionError(result.error || '发布操作失败，请重试'); return; }
    notify?.(when ? '已加入定时发布队列' : decision === 'approve' ? (draftOnly ? '已确认草稿，请在公众号后台手动发布' : '发布审批已完成') : '已退回文章，未提交发布');
  };
  const reconcile = async () => {
    setActionError('');
    const result = await onReconcile?.(workflow.id);
    if (result && result.ok === false) { setActionError(result.error || '无法查询发布状态，请稍后重试'); return; }
    notify?.('已重新查询公众号发布状态');
  };
  const cancelSchedule = async () => {
    setActionError('');
    const result = await onCancelSchedule?.(workflow.id);
    if (result && result.ok === false) { setActionError(result.error || '取消排期失败，请重试'); return; }
    notify?.('已取消定时发布');
  };
  const removeDraft = async () => {
    setDeletingDraft(true);
    setActionError('');
    const ok = await onDeleteDraft?.(draftId);
    setDeletingDraft(false);
    setConfirmDraft(false);
    if (ok === false) setActionError('公众号草稿删除失败，请稍后重试');
  };
  return <div className="workflow-detail">
    <div className="workflow-heading"><div><div className="eyebrow">执行记录 / {workflow.id.slice(0, 8)}{workflow.replayOf && <span className="replay-link-label"> · 来源 {workflow.replayOf.slice(0, 8)}</span>}</div><h2>{workflow.prompt}</h2></div><StatePill status={workflow.status} /></div>
    <div className="workflow-context"><span>工作流类型</span><strong>{workflow.kind === 'topic_to_draft' ? '选题转文章' : '内容任务'}</strong><i /><span>已用步骤</span><strong>{workflow.steps.length} 步</strong><i /><span>触发时间</span><strong>{formatDate(workflow.createdAt)}</strong></div>
    {activeStep && <div className="live-run-banner"><LoaderCircle size={15} className="spin" /><span><strong>Agent 正在执行：{activeStep.name}</strong><small>{activeStep.detail}</small></span><i className="live-pulse" /></div>}
    {workflow.status === 'unknown' && <div className="workflow-unknown-banner" role="alert"><CircleHelp size={17} /><span><strong>发布结果未知</strong><small>公众号接口未返回明确结果。结果未知，不会自动重发；请先在公众号后台核对，再点击「重新查询发布状态」。</small></span></div>}
    {workflow.status === 'failed' && <div className="wechat-error" role="alert"><CircleHelp size={18} /><span>{workflow.steps.findLast(step => step.status === 'failed')?.detail || '任务执行失败，请检查配置后重试。'}</span></div>}
    {actionError && <div className="workflow-action-error" role="alert"><CircleHelp size={15} /><span>{actionError}</span></div>}
    <details className="workflow-steps"><summary>执行过程 · {workflow.steps.length} 个步骤<span>展开查看详细记录</span></summary><div className="timeline"><div className="timeline-line" />{workflow.steps.map((step, index) => <div className={`timeline-step ${step.status}`} key={step.id}><div className="timeline-marker">{step.status === 'completed' ? <Check size={12} /> : step.status === 'running' ? <LoaderCircle size={11} className="spin" /> : <span>{index + 1}</span>}</div><div className="timeline-copy"><div><strong>{step.name}</strong><time>{formatClock(step.at)}</time></div><p>{step.detail}</p>{step.plan && <div className="plan-chips">{step.plan.map((item, planIndex) => <span key={item}><i>{String(planIndex + 1).padStart(2, '0')}</i>{item}</span>)}</div>}{step.reasoningSummary && <div className="reasoning-summary"><Sparkles size={13} /><div><strong>决策依据摘要</strong><p>{step.reasoningSummary}</p></div></div>}{step.output?.checks && <div className="check-grid">{step.output.checks.map(check => <span className={check.status} key={check.name}><i />{check.name}<small>{check.detail}</small></span>)}</div>}{(step.input || step.output) && <details className="step-io"><summary>查看本步输入与输出</summary>{step.input && <pre>{JSON.stringify(step.input, null, 2)}</pre>}{step.output && <pre>{JSON.stringify(step.output, null, 2)}</pre>}</details>}</div></div>)}</div></details>
    {workflow.publication && <div className="publication-summary"><div className="wechat-badge">W</div><div><strong>微信公众号草稿</strong><span>{workflow.publication.draftId}</span></div>{draftId && <button className="button danger-button draft-delete-button" aria-label={`删除公众号草稿 ${draftId}`} disabled={busy || deletingDraft} onClick={() => setConfirmDraft(true)}><Trash2 size={13} />删除公众号草稿</button>}</div>}
    {requiresApproval && <div className="approval-bar"><div><ShieldCheck size={17} /><span><strong>需要你的确认</strong><small>{draftOnly ? '仅草稿模式：确认内容后到公众号后台手动发布' : '正式发布会面向公众号读者'}</small></span></div><div className="approval-actions">{!draftOnly && <label className="schedule-field"><span>定时发布时间</span><input type="datetime-local" aria-label="定时发布时间" value={scheduledAt} min={new Date(Date.now() + 60000).toISOString().slice(0, 16)} disabled={busy} onChange={event => setScheduledAt(event.target.value)} /></label>}<button className="button secondary-button" onClick={() => decide('reject')} disabled={busy}><ThumbsDown size={14} />退回修改</button>{!draftOnly && <button className="button secondary-button" disabled={busy || !scheduleValid} aria-label="定时发布" onClick={() => decide('approve', new Date(scheduledAt).toISOString())}><CalendarClock size={14} />定时发布</button>}<button className="button primary-button" aria-label={draftOnly ? '确认草稿' : '立即发布'} onClick={() => decide('approve')} disabled={busy}>{busy ? <LoaderCircle className="spin" size={14} /> : <ThumbsUp size={14} />}{draftOnly ? '确认草稿' : '立即发布'}</button></div></div>}
    {workflow.status === 'scheduled' && <div className="schedule-banner"><CalendarClock size={17} /><span><strong>已排期，等待定时发布</strong><small>{scheduledFor ? `计划发布时间：${formatDate(scheduledFor)}` : '计划发布时间待确认'}</small></span><button className="button secondary-button" aria-label="取消排期" disabled={busy} onClick={cancelSchedule}><PauseCircle size={14} />取消排期</button></div>}
    {needsReconcile && <div className="history-actions reconcile-actions"><button className="button secondary-button" aria-label="重新查询发布状态" disabled={busy} onClick={reconcile}>{busy ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}重新查询发布状态</button><span>{workflow.status === 'unknown' ? '结果未知，不会自动重发；请先核对公众号后台。' : '正在等待公众号返回结果，可手动重新查询。'}</span></div>}
    {workflow.status === 'draft_ready' && <div className="success-banner"><CheckCheck size={17} /><span>文章草稿已生成<small>{workflow.publication?.status === 'draft_only' ? `公众号草稿已创建（${workflow.publication.draftId}）。仅草稿模式不会自动发布，请登录公众号后台 → 草稿箱手动发布。` : '文章已保存到文章库；公众号接口尚未完成配置。'}</small></span>{articleLink}</div>}
    {workflow.status === 'succeeded' && <div className="success-banner"><CheckCheck size={17} /><span>发布已完成<small>微信公众号状态查询已确认发布完成。</small></span></div>}
    {workflow.status !== 'draft_ready' && workflow.status !== 'succeeded' && articleLink && <div className="history-actions">{articleLink}</div>}
    <div className="history-actions"><button className="button secondary-button" onClick={() => onReplay(workflow.id)} disabled={busy}><Activity size={14} />复制参数并重新运行</button><span>新运行会保留与本次记录的关联，仍需单独审批发布。</span></div>
    {confirmDraft && <ConfirmDialog title="删除公众号草稿？" description={`草稿 ${draftId} 将从公众号后台移除，该操作不可撤销；本地文章与任务记录会保留。`} confirmLabel="删除草稿" busy={deletingDraft} onCancel={() => setConfirmDraft(false)} onConfirm={removeDraft} />}
  </div>;
}

const defaultPluginCode = String.raw`async function transform(input, context) {
  const { article, options } = input;
  context.log('样式：' + (options.styleId || 'clean'));
  return {
    ...article,
    content: article.content + '\n\n> 这段内容由自定义插件添加。'
  };
}

async function validate(input, context) {
  const { article } = input;
  return {
    checks: [
      { name: '示例检查', status: 'passed', detail: '正文结构正常。' + (article.title || '') }
    ]
  };
}`;

function HighlightedCode({ code, overlayRef }) {
  const lines = useMemo(() => highlightJavaScript(code, { maxLines: 2000 }), [code]);
  return <pre className="plugin-code-highlight" ref={overlayRef} aria-hidden="true"><code>{lines.map((tokens, lineIndex) => <span className="plugin-code-highlight-line" key={`highlight-${lineIndex}`}>{tokens.map((token, tokenIndex) => <span className={tokenClassName(token.type)} key={`highlight-token-${lineIndex}-${tokenIndex}`}>{token.text || ''}</span>)}{'\n'}</span>)}</code></pre>;
}

function PluginCodeDialog({ plugin, onClose }) {
  const [source, setSource] = useState(null), [mode, setMode] = useState('snippet'), [error, setError] = useState(''), [copied, setCopied] = useState(false);
  useEffect(() => {
    let active = true;
    api(`/plugins/${encodeURIComponent(plugin.manifest.id)}/source`).then(result => { if (active) setSource(result); }).catch(value => { if (active) setError(value.message); });
    return () => { active = false; };
  }, [plugin.manifest.id]);
  const views = {
    snippet: {
      code: source?.snippetCode, startLine: source?.snippetStartLine || 1,
      file: source?.snippetFile || source?.sourceFile,
      note: `按插件 ID 定位 · 第 ${source?.snippetStartLine || 1}–${source?.snippetEndLine || 1} 行`,
    },
    entry: {
      code: source?.entryCode, startLine: 1,
      file: source?.readOnly ? '运行时入口函数 · execute.toString()' : '自定义插件 · transform 函数',
      note: '入口函数视图',
    },
  };
  const current = views[mode] || views.snippet;
  const code = String(current.code || '');
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1400); }
    catch (value) { setError(value.message); }
  };
  return <div className="modal-scrim"><section className="studio-modal plugin-code-modal" role="dialog" aria-modal="true" aria-label={`${plugin.manifest.name} 代码实现`}><header className="editor-top"><div><span className="eyebrow">PLUGIN SOURCE</span><strong>{plugin.manifest.name} · 代码实现</strong></div><button className="icon-button" aria-label="关闭代码查看" onClick={onClose}><X size={17} /></button></header><div className="plugin-code-body"><div className="plugin-code-meta"><div><strong>{source ? `${current.file} · ${current.note}` : '正在加载源码…'}</strong><span>{source?.readOnly ? '内置实现 · 只读' : '本机自定义插件'} · JavaScript 语法高亮</span></div><div className="plugin-code-tabs"><button className={mode === 'snippet' ? 'on' : ''} onClick={() => setMode('snippet')}>插件实现</button><button className={mode === 'entry' ? 'on' : ''} onClick={() => setMode('entry')}>入口函数</button><button type="button" onClick={copy} disabled={!source}>{copied ? <Check size={14} /> : <Code2 size={14} />}{copied ? '已复制' : '复制代码'}</button></div></div>{error && <p className="inline-error" role="alert">{error}</p>}{source ? <CodeLines code={code} startLine={current.startLine} /> : <p>正在读取插件代码…</p>}</div><footer className="editor-footer"><span>默认显示按插件 ID 截取的专属实现与真实行号；入口函数显示运行时入口源码。</span><button className="button secondary-button" onClick={onClose}>关闭</button></footer></section></div>;
}

const PLUGIN_CAPABILITY_OPTIONS = [
  { id: 'article.transform', label: '文章增强 transform' },
  { id: 'content.validate', label: 'Agent 质检 validate' },
  { id: 'model.use', label: '受控模型能力 ctx.model' },
];

const PLUGIN_CAPABILITY_HINTS = {
  'article.transform': '定义 transform(input, context) 并返回完整文章。',
  'content.validate': '定义 validate(input, context) 并返回 { checks: [{ name, status, detail }] }，可进入 Agent 质检槽位。',
  'model.use': '声明后 context.model 提供受控的 generateArticle / planArticle / refineArticle。',
};

function PluginEditorDialog({ plugin, onClose, onSaved, notify }) {
  const resultRef = useRef(null), highlightRef = useRef(null);
  const editing = Boolean(plugin?.manifest?.custom);
  const [name, setName] = useState(plugin?.manifest?.name || '我的文章增强插件'), [description, setDescription] = useState(plugin?.manifest?.description || '在正文中加入自定义内容'), [code, setCode] = useState(defaultPluginCode);
  const [capabilities, setCapabilities] = useState(['article.transform']);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [result, setResult] = useState(null), [confirmDelete, setConfirmDelete] = useState(false);
  const toggleCapability = id => setCapabilities(list => (list.includes(id) ? list.filter(item => item !== id) : [...list, id]));
  useEffect(() => {
    if (!editing) return;
    let active = true;
    api(`/plugins/${encodeURIComponent(plugin.manifest.id)}/source`).then(source => {
      if (!active) return;
      setName(plugin.manifest.name); setDescription(plugin.manifest.description || ''); setCode(source.entryCode || defaultPluginCode);
      const declared = Array.isArray(source?.manifest?.capabilities) ? source.manifest.capabilities.filter(id => PLUGIN_CAPABILITY_OPTIONS.some(option => option.id === id)) : [];
      setCapabilities(declared.length > 0 ? declared : ['article.transform']);
    }).catch(value => active && setError(value.message));
    return () => { active = false; };
  }, [editing, plugin?.manifest?.id]);
  useEffect(() => { if (result) resultRef.current?.scrollIntoView({ block: 'nearest' }); }, [result]);
  const checksSummary = Array.isArray(result?.checks)
    ? `${result.checks.length} 项检查：${result.checks.filter(check => check?.status === 'passed').length} 通过 / ${result.checks.filter(check => check?.status !== 'passed').length} 建议`
    : '';
  const validate = async () => {
    setBusy(true); setError(''); setResult(null);
    try { setResult(await api('/plugins/custom/validate', { method: 'POST', body: { code, capabilities } })); }
    catch (value) { setError(value.message); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError('');
    try {
      const body = { name, description, code, capabilities };
      await api(editing ? `/plugins/custom/${encodeURIComponent(plugin.manifest.id)}` : '/plugins/custom', { method: editing ? 'PUT' : 'POST', body });
      await onSaved?.(); notify?.(editing ? '自定义插件已更新' : '自定义插件已保存'); onClose();
    } catch (value) { setError(value.message); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setError('');
    try { await api(`/plugins/custom/${encodeURIComponent(plugin.manifest.id)}`, { method: 'DELETE' }); await onSaved?.(); notify?.('自定义插件已删除'); onClose(); }
    catch (value) { setError(value.message); setBusy(false); }
  };
  return <div className="modal-scrim"><section className="studio-modal plugin-editor-modal" role="dialog" aria-modal="true" aria-label={editing ? '编辑自定义插件' : '新建自定义插件'}><header className="editor-top"><div><span className="eyebrow">CUSTOM PLUGIN</span><strong>{editing ? '编辑自定义插件' : '新建自定义插件'}</strong></div><button className="icon-button" aria-label="关闭插件编辑器" disabled={busy} onClick={onClose}><X size={17} /></button></header><div className="plugin-editor-body"><div className="plugin-editor-fields"><label className="form-field"><span>插件名称</span><input aria-label="插件名称" value={name} maxLength={40} disabled={busy} onChange={event => setName(event.target.value)} /></label><label className="form-field"><span>插件说明</span><input aria-label="插件说明" value={description} maxLength={160} disabled={busy} onChange={event => setDescription(event.target.value)} /></label></div><div className="plugin-capabilities"><div className="plugin-capabilities-title">插件能力（决定可进入的 Agent 槽位）</div>{PLUGIN_CAPABILITY_OPTIONS.map(option => <label className="plugin-capability" key={option.id}><input type="checkbox" aria-label={`插件能力 ${option.id}`} checked={capabilities.includes(option.id)} disabled={busy} onChange={() => toggleCapability(option.id)} /><span>{option.label}<code>{option.id}</code></span><small>{PLUGIN_CAPABILITY_HINTS[option.id]}</small></label>)}</div><p className="plugin-security-note"><ShieldCheck size={15} />自定义代码只在本机受限上下文运行：拿不到文件、网络与 Node.js 全局对象；声明 model.use 时才会注入受控 context.model。保存前必须通过示例文章试运行。</p><label className="plugin-code-editor"><span>插件代码 · 声明 article.transform 时必须定义 `transform(input, context)` 并返回完整文章对象 · 声明 content.validate 时需定义 `validate(input, context)` 并返回 checks · 实时语法高亮</span><div className="plugin-code-editor-shell"><HighlightedCode code={code} overlayRef={highlightRef} /><textarea aria-label="插件代码" spellCheck="false" wrap="off" autoCapitalize="off" autoCorrect="off" value={code} disabled={busy} onChange={event => setCode(event.target.value)} onScroll={event => { const overlay = highlightRef.current; if (overlay) { overlay.scrollTop = event.currentTarget.scrollTop; overlay.scrollLeft = event.currentTarget.scrollLeft; } }} /></div></label>{error && <p className="inline-error" role="alert">{error}</p>}{result && <section ref={resultRef} className="plugin-test-result"><strong><Check size={14} /> 试运行通过</strong>{result.article && <span>示例正文输出：{String(result.article?.content || '').slice(-140)}</span>}{Array.isArray(result.checks) && <span>质检结果：{checksSummary}</span>}{Array.isArray(result.checks) && <small>{result.checks.map(check => `${check.name}：${check.status}`).join(' · ')}</small>}{Array.isArray(result.logs) && result.logs.length > 0 && <small>{result.logs.join(' · ')}</small>}</section>}</div><footer className="editor-footer"><div className="plugin-editor-actions">{editing && <button className="button danger-button" disabled={busy} onClick={() => setConfirmDelete(true)}><Trash2 size={14} />删除插件</button>}<button className="button secondary-button" disabled={busy} onClick={validate}><Play size={14} />试运行</button><button className="button primary-button" disabled={busy || !name.trim() || !code.trim()} onClick={save}>{busy ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />}{editing ? '保存修改' : '保存插件'}</button></div></footer></section>{confirmDelete && <ConfirmDialog title="删除这个自定义插件？" description="插件代码和启用状态会从本机删除，已生成文章中的修改记录会保留。" confirmLabel="删除插件" busy={busy} onCancel={() => setConfirmDelete(false)} onConfirm={remove} />}</div>;
}

function PluginsPage({ plugins, onChange, onRefresh, notify, onNavigate }) {
  const types = { 'article-generator':['文章生成','article-generators'], 'article-enhancer':['文章增强','article-enhancers'], 'topic-generator': ['选题生成', 'topic-generators'], source: ['选题来源', 'source'], publisher: ['发布渠道', 'channels'], analyzer: ['内容分析', 'analyzers'] };
  const [codePlugin, setCodePlugin] = useState(null), [editorPlugin, setEditorPlugin] = useState(null);
  return <><SectionTitle eyebrow="扩展能力 / EXTENSIONS" title="插件中心" subtitle="查看内置插件的具体实现，也可以编写本机文章增强插件。" /><div className="plugin-toolbar"><button className="button secondary-button" aria-label="打开插件开发指南" onClick={() => onNavigate?.('plugin-guide')}><Code2 size={14} />开发指南</button><button className="button primary-button" onClick={() => setEditorPlugin({})}><Plus size={14} />新建自定义插件</button></div><div className="plugin-notice"><div className="notice-icon"><ShieldCheck size={17} /></div><div><strong>代码可读、可写、可验证</strong><span>每个内置插件默认查看按 ID 定位的专属实现片段，也可切换入口函数。自定义插件使用受限上下文，保存前会用示例文章试运行。</span></div></div>{Object.entries(types).map(([type, [title, anchor]]) => <section className="plugin-section" id={anchor} key={type}><div className="section-heading"><div><div className="eyebrow">{type.toUpperCase()} PLUGINS</div><h2>{title}</h2></div><span className="count-label">{plugins.filter(plugin => plugin.manifest.type === type).length} 个插件</span></div><div className="plugin-list">{plugins.filter(plugin => plugin.manifest.type === type).map(plugin => <PluginRow key={plugin.manifest.id} plugin={plugin} onChange={onChange} onViewCode={() => setCodePlugin(plugin)} onEdit={() => setEditorPlugin(plugin)} />)}</div></section>)}{codePlugin && <PluginCodeDialog plugin={codePlugin} onClose={() => setCodePlugin(null)} />}{editorPlugin && <PluginEditorDialog plugin={editorPlugin} onClose={() => setEditorPlugin(null)} onSaved={onRefresh} notify={notify} />}</>;
}

function PluginRow({ plugin, onChange, onViewCode, onEdit }) {
  const { manifest } = plugin;
  const Icon = manifest.type === 'publisher' ? ArrowUpRight : ['source','topic-generator'].includes(manifest.type) ? TrendingUp : FileCheck2;
  const configured = manifest.configured !== false;
  return <div className="plugin-row"><div className={`plugin-icon plugin-${manifest.type}`}><Icon size={19} /></div><div className="plugin-main"><div className="plugin-name"><strong>{manifest.name}</strong><span>v{manifest.version}</span>{manifest.custom ? <span className="custom-plugin-mark">自定义</span> : <span className="verified-mark"><Check size={10} /></span>}</div><p>{manifest.description}</p><div className="plugin-permissions">{manifest.permissions.map(permission => <code key={permission}>{permission}</code>)}</div></div><div className="plugin-health"><span className={plugin.enabled && configured ? 'health-dot' : 'health-dot disabled'} />{!plugin.enabled ? '已停用' : configured ? '运行正常' : '未配置'}</div><div className="plugin-actions"><button type="button" className="text-action" aria-label={`查看${manifest.name}代码`} onClick={onViewCode}>查看代码</button>{manifest.custom && <button type="button" className="text-action" aria-label={`编辑${manifest.name}代码`} onClick={onEdit}>编辑代码</button>}</div><Toggle checked={plugin.enabled} onChange={enabled => onChange(manifest.id, enabled)} label={`${plugin.enabled ? '停用' : '启用'}${manifest.name}`} /></div>;
}

function SettingsPage({ account, onSave, desktopSupported, desktopConfig, onSaveDesktopConfig, onImportDesktopConfig, desktopConfigBusy, notify }) {
  const [name, setName] = useState(account?.name ?? '稿序实验室');
  const [type, setType] = useState(account?.type ?? '服务号');
  const [publishMode, setPublishMode] = useState(account?.publishMode ?? 'auto');
  const [profile, setProfile] = useState(account?.profile ?? '');
  const [needOpenComment, setNeedOpenComment] = useState(Boolean(account?.needOpenComment));
  const [onlyFansCanComment, setOnlyFansCanComment] = useState(Boolean(account?.onlyFansCanComment));
  const [rssFeeds, setRssFeeds] = useState('');
  const [rssBusy, setRssBusy] = useState(false);
  const [rssError, setRssError] = useState('');
  const [rssLoaded, setRssLoaded] = useState(false);
  const [hotPlatforms, setHotPlatforms] = useState([]);
  const [hotSelected, setHotSelected] = useState([]);
  const [hotBusy, setHotBusy] = useState(false);
  const [hotError, setHotError] = useState('');
  useEffect(() => {
    setName(account?.name ?? '稿序实验室'); setType(account?.type ?? '服务号'); setProfile(account?.profile ?? '');
    setPublishMode(account?.publishMode ?? 'auto');
    setNeedOpenComment(Boolean(account?.needOpenComment)); setOnlyFansCanComment(Boolean(account?.onlyFansCanComment));
  }, [account]);
  useEffect(() => {
    let stopped = false;
    api('/settings/rss')
      .then(result => { if (!stopped) { setRssFeeds((result?.feeds ?? []).join('\n')); setRssError(''); } })
      .catch(error => { if (!stopped) setRssError(error.message); })
      .finally(() => { if (!stopped) setRssLoaded(true); });
    return () => { stopped = true; };
  }, []);
  useEffect(() => {
    let stopped = false;
    api('/settings/hot-platforms')
      .then(result => { if (!stopped) { setHotPlatforms(result?.platforms ?? []); setHotSelected(result?.selected ?? []); setHotError(''); } })
      .catch(error => { if (!stopped) setHotError(error.message); });
    return () => { stopped = true; };
  }, []);
  const toggleHotPlatform = id => setHotSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  const saveHotPlatforms = async () => {
    if (!hotSelected.length) { setHotError('至少选择一个热搜平台'); return; }
    setHotBusy(true); setHotError('');
    try {
      const result = await api('/settings/hot-platforms', { method: 'PUT', body: { platforms: hotSelected } });
      setHotSelected(result?.selected ?? hotSelected);
      notify?.('热搜平台已保存');
    } catch (error) { setHotError(error.message); notify?.(error.message, 'error'); }
    finally { setHotBusy(false); }
  };
  const saveRss = async () => {
    setRssBusy(true); setRssError('');
    try {
      const feeds = rssFeeds.split('\n').map(line => line.trim()).filter(Boolean);
      const result = await api('/settings/rss', { method: 'PUT', body: { feeds } });
      setRssFeeds((result?.feeds ?? feeds).join('\n'));
      notify?.('RSS 订阅源已保存');
    } catch (error) { setRssError(error.message); notify?.(error.message, 'error'); }
    finally { setRssBusy(false); }
  };
  const savePublishParams = async () => {
    try {
      await onSave({ name, type, profile, publishMode: effectiveMode, needOpenComment: needOpenComment ? 1 : 0, onlyFansCanComment: onlyFansCanComment ? 1 : 0 });
      notify?.('发布参数已保存');
    } catch (error) { notify?.(error.message, 'error'); }
  };
  const effectiveMode = type === '订阅号' ? 'draft_only' : publishMode;
  return <><SectionTitle eyebrow="账号与偏好 / SETTINGS" title="公众号设置" subtitle="配置模型、公众号接口与发布确认策略。" /><div className="settings-layout"><div className="settings-main">
    <section className="settings-section"><div className="settings-heading"><div><h2>公众号账号</h2><p>账号信息用于生成更符合定位的选题和文章。</p></div><span className={`account-state ${account?.publisherReady ? 'is-connected' : ''}`}><i />{account?.publisherReady ? '发布接口就绪' : '发布接口未配置'}</span></div><div className="form-grid"><label className="form-field"><span>账号名称</span><input value={name} onChange={event => setName(event.target.value)} /></label><label className="form-field"><span>账号类型</span><select value={type} onChange={event => setType(event.target.value)}><option>服务号</option><option>订阅号</option></select></label><label className="form-field"><span>发布模式</span><select value={effectiveMode} disabled={type === '订阅号'} onChange={event => setPublishMode(event.target.value)} aria-label="发布模式"><option value="auto">自动发布（需审批）</option><option value="draft_only">仅生成草稿</option></select></label><label className="form-field full-field"><span>账号定位</span><textarea value={profile} onChange={event => setProfile(event.target.value)} rows={3} placeholder="填写账号定位" /></label></div><div className="settings-save"><span>{type === '订阅号' ? '订阅号不支持 API 发布，固定为仅生成草稿。' : effectiveMode === 'draft_only' ? '仅生成草稿：任务停在草稿箱，由你到公众号后台发布。' : '账号定位与发布模式保存在本地数据库。'}</span><button className="button primary-button" onClick={() => onSave({ name, type, profile, publishMode: effectiveMode, needOpenComment: needOpenComment ? 1 : 0, onlyFansCanComment: onlyFansCanComment ? 1 : 0 })}><Check size={15} />保存账号设置</button></div></section>
    <section className="settings-section"><div className="settings-heading"><div><h2>发布参数</h2><p>创建公众号草稿时使用的评论开关，保存后对新草稿生效。</p></div></div><div className="form-grid"><div className="form-field"><span>留言评论</span><div className="settings-toggle-row"><Toggle checked={needOpenComment} onChange={setNeedOpenComment} label="创建草稿时开放留言评论" /><span className="settings-toggle-note">{needOpenComment ? '新草稿开放留言' : '新草稿关闭留言'}</span></div></div><div className="form-field"><span>仅粉丝可评论</span><div className="settings-toggle-row"><Toggle checked={onlyFansCanComment} onChange={setOnlyFansCanComment} disabled={!needOpenComment} label="仅粉丝可评论" /><span className="settings-toggle-note">{needOpenComment ? (onlyFansCanComment ? '仅关注者可留言' : '所有读者可留言') : '需先开放留言'}</span></div></div></div><div className="settings-save"><span>评论参数随草稿一起提交到公众号接口。</span><button className="button primary-button" onClick={savePublishParams}><Check size={15} />保存发布参数</button></div></section>
    <section className="settings-section"><div className="settings-heading"><div><h2>热搜平台</h2><p>「热点＋阅读分析」会聚合所选平台的热搜；至少保留一个。</p></div><TrendingUp size={17} /></div><div className="settings-toggle-row" style={{flexWrap:'wrap',gap:'10px'}}>{hotPlatforms.map(platform => <label key={platform.id} className="desktop-clear-secret" title={platform.description}><input type="checkbox" aria-label={`启用 ${platform.name}`} checked={hotSelected.includes(platform.id)} disabled={hotBusy} onChange={() => toggleHotPlatform(platform.id)} />{platform.name}</label>)}</div>{!hotPlatforms.length && !hotError && <p className="settings-data-note">正在读取平台列表…</p>}{hotError && <div className="wechat-error" role="alert"><CircleHelp size={14} /><span>{hotError}</span></div>}<div className="settings-save"><span>{hotSelected.length ? `已选 ${hotSelected.length} 个平台` : '尚未选择平台'}</span><button className="button primary-button" onClick={saveHotPlatforms} disabled={hotBusy}>{hotBusy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}保存平台</button></div></section>
    <section className="settings-section"><div className="settings-heading"><div><h2>RSS 订阅源</h2><p>选题分析会读取这些订阅源；每行一个地址，留空表示不使用 RSS。</p></div><Rss size={17} /></div><label className="form-field"><span>订阅源地址 · 每行一个</span><textarea aria-label="RSS 订阅源地址" rows={5} value={rssFeeds} disabled={rssBusy} onChange={event => setRssFeeds(event.target.value)} placeholder={'https://example.com/feed.xml\nhttps://example.org/rss'} /></label>{rssError && <div className="wechat-error" role="alert"><CircleHelp size={14} /><span>{rssError}</span></div>}<div className="settings-save"><span>{rssLoaded ? `当前 ${rssFeeds.split('\n').map(line => line.trim()).filter(Boolean).length} 个订阅源` : '正在读取订阅源…'}</span><button className="button primary-button" onClick={saveRss} disabled={rssBusy}>{rssBusy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}保存订阅源</button></div></section>
    <section className="settings-section"><div className="settings-heading"><div><h2>数据</h2><p>导出工作区 JSON 或备份 SQLite 数据库；文件会下载到本机。</p></div><DatabaseBackup size={17} /></div><div className="settings-data-actions"><a className="button secondary-button" href="/api/export" download aria-label="导出工作区 JSON"><Download size={14} />导出 JSON</a><a className="button secondary-button" href="/api/backup" download aria-label="备份 SQLite 数据库"><DatabaseBackup size={14} />备份 SQLite</a></div><p className="settings-data-note">备份包含全部文章、选题与任务记录，请妥善保存。</p></section>
    <DesktopConfigForm supported={desktopSupported} config={desktopConfig} busy={desktopConfigBusy} onSave={onSaveDesktopConfig} onImport={onImportDesktopConfig} />
  </div><aside className="settings-side"><div className="policy-header"><div className="policy-icon"><ShieldCheck size={18} /></div><div><strong>发布策略</strong><span>公众号账号级</span></div></div><div className="policy-item"><div><strong>发布模式</strong><span>{account?.publishMode === 'draft_only' ? '仅生成草稿，由你到后台发布' : '审批后提交公众号发布'}</span></div><Toggle checked={account?.publishMode !== 'draft_only'} disabled label="发布模式" /></div><div className="policy-item"><div><strong>正式发布前审批</strong><span>发布接口就绪后也需人工确认</span></div><Toggle checked disabled label="正式发布审批" /></div><div className="policy-item"><div><strong>草稿创建</strong><span>{account?.publisherReady ? '接口与封面素材已配置' : '配置凭据和封面素材后可用'}</span></div><Toggle checked={Boolean(account?.publisherReady)} disabled label="公众号草稿创建" /></div><div className="policy-item"><div><strong>操作审计</strong><span>保存 Agent 与同步记录</span></div><Toggle checked disabled label="操作审计" /></div><div className="policy-foot"><ShieldCheck size={14} />发布前审批策略不能关闭</div></aside></div></>;
}

function DesktopConfigForm({ supported, config, busy, onSave, onImport }) {
  const [imageBaseUrl,setImageBaseUrl]=useState(config?.imageBaseUrl??'');
  const [imageModel,setImageModel]=useState(config?.imageModel??'');
  const [imageApiKey,setImageApiKey]=useState('');
  const [clearImageApiKey,setClearImageApiKey]=useState(false);
  const [modelBaseUrl, setModelBaseUrl] = useState(config?.modelBaseUrl ?? '');
  const [modelName, setModelName] = useState(config?.modelName ?? '');
  const [modelOptions, setModelOptions] = useState([]);
  const [modelListBusy, setModelListBusy] = useState(false);
  const [modelListError, setModelListError] = useState('');
  const [modelApiKey, setModelApiKey] = useState('');
  const [wechatAppId, setWechatAppId] = useState(config?.wechatAppId ?? '');
  const [wechatAppSecret, setWechatAppSecret] = useState('');
  const [wechatThumbMediaId, setWechatThumbMediaId] = useState('');
  const [clearModelApiKey, setClearModelApiKey] = useState(false);
  const [clearWechatAppSecret, setClearWechatAppSecret] = useState(false);
  const [clearWechatThumbMediaId, setClearWechatThumbMediaId] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setImageBaseUrl(config?.imageBaseUrl??'');setImageModel(config?.imageModel??'');setImageApiKey('');setClearImageApiKey(false);
    setModelBaseUrl(config?.modelBaseUrl ?? '');
    setModelName(config?.modelName ?? '');
    setWechatAppId(config?.wechatAppId ?? '');
    setModelApiKey(''); setWechatAppSecret(''); setWechatThumbMediaId('');
    setClearModelApiKey(false); setClearWechatAppSecret(false); setClearWechatThumbMediaId(false); setError('');
  }, [config]);
  const save = async () => {
    setError('');
    try {
      await onSave({ imageBaseUrl,imageModel,imageApiKey,clearImageApiKey,modelBaseUrl, modelName, modelApiKey, wechatAppId, wechatAppSecret, wechatThumbMediaId, clearModelApiKey, clearWechatAppSecret, clearWechatThumbMediaId });
      setModelApiKey(''); setWechatAppSecret(''); setWechatThumbMediaId('');
      setClearModelApiKey(false); setClearWechatAppSecret(false); setClearWechatThumbMediaId(false);
    } catch (saveError) { setError(saveError.message); }
  };
  return <section className="settings-section"><div className="settings-heading"><div><h2>模型与公众号凭据</h2><p>密钥只在 Electron 主进程加密保存；不会回显到页面或 SQLite。</p></div><div className={`credential-indicator ${config?.modelApiKeyConfigured ? 'good' : ''}`}><span />{config?.modelApiKeyConfigured ? '模型已配置' : '模型未配置'}</div></div>
    {!supported ? <div className="credential-box"><strong>请使用 Electron 桌面应用配置凭据</strong><div className="credential-help">浏览器模式不会收集或保存 API Key、AppSecret。模型与公众号配置仅在桌面应用中通过系统安全存储管理。</div></div> : <>
      {config?.warning && <div className="wechat-error" role="alert" data-testid="desktop-config-warning"><CircleHelp size={14} /><span>{config.warning}</span></div>}
      {config && config.encryptionAvailable === false && <div className="credential-box"><strong>系统安全存储不可用</strong><div className="credential-help">当前无法加密保存新的凭据，修改后可能无法持久化。请先解锁钥匙串或检查系统权限，再保存配置。</div></div>}
      <div className="desktop-import-row"><span>可从本机已有环境配置导入，只读取支持的模型与公众号字段。</span><button className="button secondary-button" onClick={onImport} disabled={busy}><FileText size={14} />导入 .env</button></div>
      <details className="studio-media"><summary>AI 配图服务（可选）{config?.imageApiKeyConfigured?' · 已配置':''}</summary><div className="desktop-config-grid"><label className="form-field"><span>图片服务地址</span><input value={imageBaseUrl} onChange={e=>setImageBaseUrl(e.target.value)} placeholder="https://provider.example/v1"/></label><label className="form-field"><span>图片模型</span><input value={imageModel} onChange={e=>setImageModel(e.target.value)}/></label><label className="form-field"><span>图片 API Key · 留空保留已存密钥</span><input type="password" autoComplete="new-password" value={imageApiKey} onChange={e=>{setImageApiKey(e.target.value);setClearImageApiKey(false);}}/></label><label><input type="checkbox" checked={clearImageApiKey} onChange={e=>{setClearImageApiKey(e.target.checked);if(e.target.checked){setImageBaseUrl('');setImageModel('');setImageApiKey('');}}}/>清除图片服务配置</label></div><p>可选。自动配图默认开启，会按章节生成检索词并只采用高相关网络图片；没有达标素材时调用这里配置的 images/generations（需返回 b64_json 或图片地址），生成的插图标注 AI 来源；仍不可用则本地绘制概念图。</p></details>
      <div className="desktop-config-grid"><label className="form-field"><span>模型服务地址</span><input value={modelBaseUrl} onChange={event => setModelBaseUrl(event.target.value)} placeholder="https://provider.example/v1" /></label><label className="form-field"><span>模型名称</span><div className="model-picker-row"><input value={modelName} onChange={event => setModelName(event.target.value)} placeholder="deepseek-v4.1-flash-1017" /><button type="button" className="button secondary-button model-fetch-button" disabled={modelListBusy} onClick={async () => { setModelListBusy(true); setModelListError(''); try { const result = await api('/model/models', { method: 'POST', body: { baseUrl: modelBaseUrl, apiKey: modelApiKey || undefined } }); const list = Array.isArray(result?.models) ? result.models : []; setModelOptions(list); if (!modelName && list.length) setModelName(list[0]); if (!list.length) setModelListError('模型服务没有返回可用模型'); } catch (error) { setModelListError(error.message); } finally { setModelListBusy(false); } }} aria-label="获取可用模型">{modelListBusy ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}获取可用模型</button></div>{modelListError && <small className="model-picker-error" role="alert">{modelListError}</small>}{modelOptions.length > 0 && <div className="model-option-list">{modelOptions.map(id => <button type="button" key={id} className={`model-option ${modelName === id ? 'selected' : ''}`} onClick={() => setModelName(id)} aria-label={`选择模型 ${id}`}>{id}</button>)}</div>}</label><label className="form-field full-field"><span>模型 API Key {config?.modelApiKeyConfigured && <small>已加密保存；留空保持原值</small>}</span><input type="password" autoComplete="new-password" value={modelApiKey} onChange={event => { setModelApiKey(event.target.value); setClearModelApiKey(false); }} placeholder={config?.modelApiKeyConfigured ? '已保存，留空保持不变' : '输入模型 API Key'} /></label>{config?.modelApiKeyConfigured && <label className="desktop-clear-secret"><input type="checkbox" checked={clearModelApiKey} onChange={event => { const checked = event.target.checked; setClearModelApiKey(checked); if (checked) { setModelBaseUrl(''); setModelName(''); setModelApiKey(''); } }} />清除模型 API Key 和模型服务配置</label>}
        <label className="form-field"><span>微信公众号 AppID</span><input value={wechatAppId} onChange={event => setWechatAppId(event.target.value)} placeholder="wx..." /></label><label className="form-field"><span>微信公众号 AppSecret {config?.wechatAppSecretConfigured && <small>已加密保存；留空保持原值</small>}</span><input type="password" autoComplete="new-password" value={wechatAppSecret} onChange={event => { setWechatAppSecret(event.target.value); setClearWechatAppSecret(false); }} placeholder={config?.wechatAppSecretConfigured ? '已保存，留空保持不变' : '输入微信公众号 AppSecret'} /></label>{config?.wechatAppSecretConfigured && <label className="desktop-clear-secret"><input type="checkbox" checked={clearWechatAppSecret} onChange={event => { const checked = event.target.checked; setClearWechatAppSecret(checked); if (checked) { setWechatAppId(''); setWechatAppSecret(''); } }} />清除公众号 AppID 和 AppSecret</label>}
        <label className="form-field full-field"><span>草稿封面素材 ID {config?.wechatThumbMediaIdConfigured && <small>已配置；留空保持原值</small>}</span><input value={wechatThumbMediaId} onChange={event => { setWechatThumbMediaId(event.target.value); setClearWechatThumbMediaId(false); }} placeholder={config?.wechatThumbMediaIdConfigured ? '已配置，留空保持不变' : '输入已上传到公众号的永久图片素材 ID'} /></label>{config?.wechatThumbMediaIdConfigured && <label className="desktop-clear-secret"><input type="checkbox" checked={clearWechatThumbMediaId} onChange={event => setClearWechatThumbMediaId(event.target.checked)} />清除已保存的封面素材 ID</label>}
      </div>
      <p className="settings-data-note">封面可在文章编辑器「公众号封面」区上传；上传后的封面会在未填写素材 ID 时自动用于草稿。正文图片会自动上传到微信，外部链接请先通过创作工作室「从链接导入」转存。</p>
      {error && <div className="wechat-error"><CircleHelp size={14} /><span>{error}</span></div>}
      <div className="settings-save desktop-config-save"><span>保存后本地 API 会重启以加载新配置。</span><button className="button primary-button" onClick={save} disabled={busy}>{busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}保存加密配置</button></div>
    </>}
  </section>;
}


function LogsPage() {
  const levels = ['全部', 'info', 'warn', 'error'];
  const levelLabels = { info: '信息', warn: '警告', error: '错误' };
  const [items, setItems] = useState([]);
  const [level, setLevel] = useState('全部');
  const [keyword, setKeyword] = useState('');
  const [applied, setApplied] = useState('');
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
  useEffect(() => { const timer = window.setInterval(() => { load(); }, 5000); return () => window.clearInterval(timer); }, [level, applied]);
  useEffect(() => { const timer = window.setTimeout(() => setApplied(keyword.trim()), 300); return () => window.clearTimeout(timer); }, [keyword]);
  const clearAll = async () => {
    setClearing(true);
    try { await api('/logs', { method: 'DELETE' }); setConfirmClear(false); await load(); }
    catch (clearError) { setError(clearError.message); }
    finally { setClearing(false); }
  };
  return <>
    <SectionTitle eyebrow="运行记录 / LOGS" title="运行日志" subtitle="记录接口请求、模型调用与任务状态，便于排查问题；不包含密钥和请求正文。" action={<button className="button secondary-button" onClick={load} disabled={loading}>{loading ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}刷新</button>} />
    <div className="log-toolbar">
      <div className="segmented">{levels.map(item => <button key={item} className={level === item ? 'selected' : ''} onClick={() => setLevel(item)}>{item === '全部' ? '全部' : levelLabels[item]}</button>)}</div>
      <label className="inline-search"><Search size={15} /><input aria-label="搜索日志" value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="搜索日志内容" /></label>
      <button className="button danger-button" onClick={() => setConfirmClear(true)} disabled={!items.length}><Trash2 size={14} />清空日志</button>
    </div>
    {error && <p className="article-page-note" role="alert">日志加载失败：{error}</p>}
    <div className="log-list">
      {items.map(item => <article className={`log-row log-${item.level}`} key={item.id}>
        <time>{formatDate(item.createdAt)}</time>
        <span className={`log-level log-level-${item.level}`}>{levelLabels[item.level] ?? item.level}</span>
        <code className="log-source">{item.source}</code>
        <div className="log-copy"><strong>{item.message}</strong>{item.detail && <details><summary>详情</summary><pre>{item.detail}</pre></details>}</div>
      </article>)}
      {!items.length && !loading && <div className="empty-state"><div className="empty-icon"><ScrollText size={19} /></div><strong>还没有日志</strong><span>生成选题、发布文章或配置模型后，这里会记录运行情况。</span></div>}
      {loading && !items.length && <div className="empty-state"><div className="empty-icon"><LoaderCircle size={19} className="spin" /></div><strong>正在加载日志…</strong></div>}
    </div>
    {confirmClear && <ConfirmDialog title="清空全部日志？" description="所有运行日志将被删除，操作不可撤销；正在运行的任务不受影响。" confirmLabel="清空日志" busy={clearing} onCancel={() => setConfirmClear(false)} onConfirm={clearAll} />}
  </>;
}

function ArticleEditor({ article, onClose, onSave, onDeleteDraft, toast }) {
  const editorRef = useRef(null);
  const [form, setForm] = useState(article);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const previousFocus = document.activeElement;
    editorRef.current?.querySelector('input')?.focus();
    return () => previousFocus?.focus();
  }, []);
  const update = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const dirty = ['title', 'author', 'digest', 'content', 'styleId', 'revisions', 'media', 'cover'].some(key => form[key] !== article[key]);
  const [confirmClose, setConfirmClose] = useState(false);
  const close = () => { if (saving) return; if (dirty) setConfirmClose(true); else onClose(); };
  useEffect(() => {
    const beforeUnload = event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);
  const save = async () => { setSaving(true); try { await onSave(form); } catch { /* 错误提示由上层 toast 展示，保持编辑弹窗打开 */ } finally { setSaving(false); } };
  const draftId = article.draftId ?? article.publication?.draftId ?? '';
  const [covers, setCovers] = useState([]);
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverError, setCoverError] = useState('');
  const [confirmDraftDelete, setConfirmDraftDelete] = useState(false);
  const [draftDeleting, setDraftDeleting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const loadCovers = async () => {
    setCoverError('');
    try { const result = await api('/wechat/covers'); setCovers(Array.isArray(result?.items) ? result.items : []); }
    catch (error) { setCoverError(error.message); }
  };
  useEffect(() => { loadCovers(); }, []);
  const uploadCover = async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    setCoverBusy(true); setCoverError('');
    try {
      const query = new URLSearchParams({ name: file.name });
      const response = await fetch(`/api/wechat/cover?${query.toString()}`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? '封面上传失败');
      update('cover', data.mediaId);
      setCovers(current => [data, ...current.filter(item => item.mediaId !== data.mediaId)]);
      toast?.('封面已上传，保存文章后生效');
    } catch (error) { setCoverError(error.message); toast?.(error.message, 'error'); }
    finally { setCoverBusy(false); event.target.value = ''; }
  };
  const currentCoverPreview = (() => {
    const match = covers.find(item => item.mediaId === form.cover);
    const url = match?.url || match?.thumbUrl || '';
    return /^https?:\/\//i.test(url) ? url : '';
  })();
  const deleteDraft = async () => {
    setDraftDeleting(true);
    const ok = await onDeleteDraft?.(draftId);
    setDraftDeleting(false);
    setConfirmDraftDelete(false);
    if (ok === false) setCoverError('公众号草稿删除失败，请稍后重试');
  };
  return <div className="modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}><div className="editor-modal" ref={editorRef} onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
    if (event.key === 'Tab') {
      const controls = [...editorRef.current.querySelectorAll('button:not(:disabled), input, textarea, select, a[href]')];
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }} role="dialog" aria-modal="true" aria-label="编辑文章"><header className="editor-top"><div><span className="eyebrow">文章编辑</span><strong>{preview ? '公众号预览' : '编辑文章'}</strong></div><div className="editor-top-actions"><button className="seg-icon" onClick={() => setExportOpen(true)} aria-label="导出与分发"><Share2 size={14} />导出</button><button className="seg-icon" onClick={() => setTraceOpen(true)} aria-label="AI 痕迹检测"><ScanText size={14} />AI 痕迹</button><button className={`seg-icon ${preview ? '' : 'on'}`} onClick={() => setPreview(false)}><FileText size={14} />编辑</button><button className={`seg-icon ${preview ? 'on' : ''}`} onClick={() => setPreview(true)}><BookOpenText size={14} />预览</button><button className="icon-button" aria-label="关闭" onClick={close} disabled={saving}><X size={17} /></button></div></header><div className="editor-body">{preview ? <div className="phone-preview-wrap"><div className="phone-frame"><div className="phone-status"><span className="phone-time">9:41</span><span className="phone-status-icons"><span className="phone-signal"><i /><i /><i /><i /></span><span className="phone-wifi" /><span className="phone-battery" /></span></div><div className="phone-nav"><span className="phone-back" aria-hidden="true">‹</span><span className="phone-nav-title">公众号</span><span className="phone-more" aria-hidden="true">···</span></div><article className="wechat-preview"><h1>{form.title}</h1><div className="preview-byline"><span className="preview-author">{form.author || '稿序'}</span><time>{formatDate(form.createdAt || new Date().toISOString())}</time></div><ArticlePreview article={{...form, previewMode:'phone'}} /></article><div className="phone-toolbar" aria-hidden="true"><span>分享</span><span>收藏</span><span>赞</span><span>在看</span></div></div><p className="phone-preview-hint">手机排版预览 · 实际界面由微信客户端渲染</p></div> : <div className="editor-fields"><ArticleTools article={form} onChange={setForm} onBusy={setSaving}/><label className="form-field"><span>文章标题</span><input disabled={saving} value={form.title} onChange={event => update('title', event.target.value)} maxLength={64} /></label><div className="editor-meta-grid"><label className="form-field"><span>作者</span><input disabled={saving} value={form.author} onChange={event => update('author', event.target.value)} /></label><label className="form-field"><span>摘要</span><input disabled={saving} value={form.digest} onChange={event => update('digest', event.target.value)} maxLength={120} /></label></div><section className="editor-cover"><div className="editor-cover-head"><strong>封面</strong><span className="editor-cover-current">{form.cover ? `当前素材 ${form.cover}` : '尚未设置封面素材'}</span></div>{form.cover && currentCoverPreview && <img className="editor-cover-preview" src={currentCoverPreview} alt="当前封面预览" />}<div className="editor-cover-actions"><label className="button secondary-button">{coverBusy ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />}{coverBusy ? '上传中…' : '上传新封面'}<input type="file" accept="image/png,image/jpeg" hidden aria-label="上传新封面" disabled={coverBusy || saving} onChange={uploadCover} /></label><button type="button" className="button secondary-button" aria-label="刷新已有封面列表" disabled={coverBusy} onClick={loadCovers}><Images size={14} />刷新封面列表</button>{form.cover && <button type="button" className="button secondary-button" aria-label="清除封面" disabled={saving} onClick={() => update('cover', '')}><X size={14} />清除</button>}</div>{covers.length > 0 && <div className="editor-cover-grid" role="group" aria-label="已有封面列表">{covers.map(item => <button key={item.mediaId} type="button" className={form.cover === item.mediaId ? 'selected' : ''} aria-pressed={form.cover === item.mediaId} aria-label={`选择封面 ${item.name || item.mediaId}`} onClick={() => update('cover', item.mediaId)}><span className="editor-cover-thumb">{(item.url || item.thumbUrl) ? <img src={item.url || item.thumbUrl} alt={item.name || item.mediaId} /> : <Images size={16} />}</span><small>{item.name || item.mediaId}</small></button>)}</div>}{coverError && <p className="editor-cover-error" role="alert">{coverError}</p>}<p className="editor-cover-hint">封面素材 ID 会写入文章并在创建公众号草稿时使用。</p></section>
    {draftId && <section className="editor-draft"><div className="editor-cover-head"><strong>公众号草稿</strong><span className="editor-cover-current">{draftId}</span></div><div className="editor-cover-actions"><button type="button" className="button danger-button" aria-label="删除公众号草稿" disabled={draftDeleting} onClick={() => setConfirmDraftDelete(true)}><Trash2 size={14} />删除公众号草稿</button></div></section>}
    <label className="form-field"><span>正文 · Markdown</span><textarea disabled={saving} className="article-editor-text" value={form.content} onChange={event => update('content', event.target.value)} /></label><div className="editor-count">约 {form.content.length.toLocaleString()} 字 <span>·</span> Markdown 格式</div>{(form.illustrationReport?.length>0||form.illustrationPlan?.length>0) && <details className="illustration-sources"><summary>配图来源与检索网页 · {form.illustrationReport?.length||0} 张配图 / {form.webPages?.length||0} 个候选网页</summary><div className="illustration-source-body"><p className="illustration-source-note">每个小节的图片类型由文章 agent 单独判断；热点和证据页面会记录完整来源，网络素材发布前请核实授权。</p>{form.illustrationPlan?.length>0 && <div className="illustration-plan"><h4>每处配图决策</h4>{form.illustrationPlan.map((item,index)=><div className="illustration-source-row" key={`plan-${index}`}><strong>{{photo:'真实照片',screenshot:'界面截图',diagram:'流程/结构图',chart:'数据图表',timeline:'时间线',concept:'概念插图',none:'无需配图'}[item.kind]||item.kind}</strong><span>第 {item.section+1} 节 · {item.heading||'引言'}</span><span>{item.status==='used'?'已配图':'已跳过'}</span><small>{item.reason||item.skipReason||''}</small></div>)}</div>}{form.illustrationReport?.map((item,index)=><div className="illustration-source-row" key={`r-${index}`}><strong>{item.origin==='source-page'?'热点页图片':item.origin==='photo-catalog'?'真实照片库':item.origin==='online'?'网络图片':item.origin==='ai'?'AI 生成':'本地绘制'}</strong><span>第 {(item.section??0)+1} 节 · {{photo:'真实照片',screenshot:'界面截图',diagram:'流程/结构图',chart:'数据图表',timeline:'时间线',concept:'概念插图'}[item.kind]||'配图'}</span><span>检索词：{item.query||'—'}</span><small>{item.page?<><a href={item.page} target="_blank" rel="noreferrer">{item.pageHost||item.page}</a> · {item.reason||''}</>:item.reason||item.label||''}</small></div>)}{form.searchPages?.length>0 && <><h4>图片搜索页</h4><ul>{form.searchPages.map((page,index)=><li key={`s-${index}`}><a href={page} target="_blank" rel="noreferrer">Bing 图片搜索 {index+1}</a></li>)}</ul></>}{form.webPages?.length>0 && <><h4>检索到的候选网页</h4><ul>{form.webPages.map((page,index)=><li key={`p-${index}`}><a href={page.page} target="_blank" rel="noreferrer">{page.host||page.page}</a><span>{page.title||''}</span><small>{['selected','source-selected'].includes(page.status)?'采用':page.reason||page.status}</small></li>)}</ul></>}</div></details>}</div>}</div>{confirmDraftDelete && <ConfirmDialog title="删除公众号草稿？" description={`草稿 ${draftId} 将从公众号后台移除，该操作不可撤销；本地文章会保留。`} confirmLabel="删除草稿" busy={draftDeleting} onCancel={() => setConfirmDraftDelete(false)} onConfirm={deleteDraft} />}{exportOpen && <ExportPanel article={form} onClose={() => setExportOpen(false)} notify={toast} />}{traceOpen && <AiTracePanel article={form} onClose={() => setTraceOpen(false)} onRefine={() => { setTraceOpen(false); editorRef.current?.querySelector('[data-plugin-id="article-humanize"]')?.click(); }} />}<footer className="editor-footer">{confirmClose ? <div className="unsaved-confirm" role="alert"><span>修改尚未保存，确定放弃吗？</span><button className="button secondary-button" onClick={() => setConfirmClose(false)}>继续编辑</button><button className="button danger-button" onClick={onClose}>放弃修改</button></div> : <><span><i />{saving ? '正在保存…' : dirty ? '有未保存的修改' : '当前内容已保存'}</span><div><button className="button secondary-button" onClick={close} disabled={saving}>关闭</button><button className="button primary-button" onClick={save} disabled={saving || !dirty}>{saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}保存修改</button></div></>}</footer></div></div>;
}

function WorkflowDrawer({ workflow, onClose, onDecide, onReplay, onOpenArticle, busy, onReconcile, onCancelSchedule, onDeleteDraft, notify }) {
  return <div className="drawer-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><aside className="workflow-drawer"><div className="drawer-heading"><div><div className="eyebrow">Agent 执行详情</div><h2>任务记录</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={17} /></button></div><WorkflowDetail workflow={workflow} onDecide={onDecide} onReplay={onReplay} onOpenArticle={onOpenArticle} busy={busy} onReconcile={onReconcile} onCancelSchedule={onCancelSchedule} onDeleteDraft={onDeleteDraft} notify={notify} /></aside></div>;
}

function ConfirmDialog({ title, description, confirmLabel = '确认删除', busy = false, onCancel, onConfirm }) {
  const ref = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.querySelector('button:not(:disabled)')?.focus();
    return () => previous?.focus?.();
  }, []);
  return <div className="confirm-scrim" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel?.(); }}><div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-label={title} aria-describedby="confirm-dialog-desc" ref={ref} onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); onCancel?.(); } }}>
    <div className="confirm-icon"><CircleHelp size={18} /></div>
    <div className="confirm-copy"><strong>{title}</strong><p id="confirm-dialog-desc">{description}</p></div>
    <div className="confirm-actions"><button className="button secondary-button" aria-label="取消" disabled={busy} onClick={onCancel}>取消</button><button className="button danger-button" aria-label={confirmLabel} disabled={busy} onClick={onConfirm}>{busy ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}{confirmLabel}</button></div>
  </div></div>;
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
