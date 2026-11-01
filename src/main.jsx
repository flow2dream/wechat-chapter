import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, ArrowDownRight, ArrowUpRight, ArrowUpRightFromSquare, Bell, BookOpenText, Bot,
  Check, CheckCheck, ChevronDown, ChevronRight, CircleHelp, Clock3, Command, FileCheck2,
  FileText, Filter, Gauge, Headphones, Layers3, LoaderCircle, Menu, MoreHorizontal,
  PanelLeftClose, Plus, Puzzle, Search, Send, Settings2, ShieldCheck, Sparkles, Tags,
  ThumbsDown, ThumbsUp, TrendingUp, WandSparkles, X,
} from 'lucide-react';
import './styles.css';

const navGroups = [
  { label: '工作区', items: [{ id: 'home', label: '工作台', icon: Gauge }, { id: 'topics', label: '选题中心', icon: TrendingUp, count: '5' }, { id: 'articles', label: '文章库', icon: FileText }, { id: 'tasks', label: 'Agent 任务', icon: Bot, count: '1' }] },
  { label: '管理', items: [{ id: 'plugins', label: '插件中心', icon: Puzzle }, { id: 'settings', label: '公众号设置', icon: Settings2 }] },
];

const stateLabel = {
  created: '已创建', planning: '规划中', collecting: '找选题', drafting: '写作中', validating: '内容检查',
  awaiting_approval: '待审核', scheduled: '已排期', publishing: '发布中', reconciling: '确认状态',
  succeeded: '已发布', failed: '失败', cancelled: '已退回', expired: '已过期', unknown: '待确认',
};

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

function App() {
  const [page, setPage] = useState('home');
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

  const refresh = async () => {
    const [home, topicData, articleData, taskData, pluginData, accountData] = await Promise.all([
      api('/overview'), api('/topics'), api('/articles'), api('/tasks'), api('/plugins'), api('/settings/account'),
    ]);
    setOverview(home); setTopics(topicData); setArticles(articleData); setWorkflows(taskData); setPlugins(pluginData); setAccount(accountData);
  };

  useEffect(() => { refresh().catch(error => setToast(error.message)); }, []);
  useEffect(() => {
    if (!toast) return undefined;
    const timeout = window.setTimeout(() => setToast(''), 3200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const pageTitle = useMemo(() => ({ home: '工作台', topics: '选题中心', articles: '文章库', tasks: 'Agent 任务', plugins: '插件中心', settings: '公众号设置' }[page]), [page]);
  const runTask = async (taskPrompt, topicId) => {
    setBusy(true);
    try {
      const result = await api('/tasks', { method: 'POST', body: { prompt: taskPrompt, topicId } });
      await refresh();
      setSelectedWorkflow(result.workflow);
      setPage('tasks');
      setPrompt('');
      setToast('Agent 已完成初稿并创建演示草稿，等待审批');
    } catch (error) { setToast(error.message); }
    finally { setBusy(false); }
  };

  const decide = async (workflowId, decision) => {
    setBusy(true);
    try {
      const workflow = await api(`/tasks/${workflowId}/approval`, { method: 'POST', body: { decision } });
      setSelectedWorkflow(workflow);
      await refresh();
      setToast(decision === 'approve' ? '审批已记录，演示发布已完成' : '已退回文章，未提交发布');
    } catch (error) { setToast(error.message); }
    finally { setBusy(false); }
  };

  const choosePage = id => { setPage(id); setMobileNav(false); setSelectedWorkflow(null); };

  return <div className="app-shell">
    <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
      <div className="brand-row"><div className="brand-mark"><Layers3 size={19} strokeWidth={2.3} /></div><span className="brand-name">稿序</span><span className="brand-beta">BETA</span><button className="icon-button sidebar-collapse" aria-label="收起侧栏"><PanelLeftClose size={17} /></button></div>
      <button className="workspace-switch"><span className="workspace-avatar">稿</span><span className="workspace-copy"><strong>稿序实验室</strong><small>个人工作区</small></span><ChevronDown size={15} /></button>
      <button className="create-task" onClick={() => { setPage('tasks'); document.getElementById('agent-prompt')?.focus(); }}><Plus size={16} />新建 Agent 任务<span>⌘ K</span></button>
      {navGroups.map(group => <div className="nav-group" key={group.label}><div className="nav-heading">{group.label}</div>{group.items.map(item => {
        const Icon = item.icon;
        return <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} onClick={() => choosePage(item.id)}><Icon size={17} strokeWidth={1.9} /><span>{item.label}</span>{item.count && <small>{item.count}</small>}</button>;
      })}</div>)}
      <div className="sidebar-bottom"><div className="usage-label"><span>本月 Agent 用量</span><span>68%</span></div><div className="usage-track"><i /></div><div className="usage-foot">342 / 500 次运行</div><button className="nav-item help-item"><CircleHelp size={17} /><span>帮助与反馈</span><ArrowUpRightFromSquare size={13} /></button><div className="user-profile"><div className="user-avatar">林</div><div className="user-copy"><strong>林编辑</strong><small>管理员</small></div><MoreHorizontal size={19} /></div></div>
    </aside>
    {mobileNav && <button className="mobile-scrim" aria-label="关闭导航" onClick={() => setMobileNav(false)} />}
    <main className="main-area">
      <header className="topbar"><div className="top-left"><button className="icon-button mobile-menu" aria-label="打开导航" onClick={() => setMobileNav(true)}><Menu size={19} /></button><span className="breadcrumb-muted">稿序实验室</span><ChevronRight size={14} className="crumb-chevron" /><span className="breadcrumb-current">{pageTitle}</span></div><div className="top-actions"><label className="search-control"><Search size={15} /><input id="global-search" value={query} onFocus={() => setPage('articles')} onChange={event => setQuery(event.target.value)} placeholder="搜索文章..." /><kbd>⌘ K</kbd></label><button className="icon-button notification-button" aria-label="通知"><Bell size={17} /><i /></button><div className="wx-connect"><span className={`connection-dot ${account?.mode === 'live' ? 'connected' : ''}`} />{account?.mode === 'live' ? '公众号已连接' : '演示模式'}</div></div></header>
      <div className="content-wrap">
        {page === 'home' && <Dashboard overview={overview} workflows={workflows} onNavigate={choosePage} onRun={runTask} busy={busy} prompt={prompt} setPrompt={setPrompt} onSelectWorkflow={setSelectedWorkflow} />}
        {page === 'topics' && <TopicsPage topics={topics} filter={topicFilter} setFilter={setTopicFilter} onRun={runTask} busy={busy} onRefresh={refresh} notify={setToast} onNavigate={choosePage} />}
        {page === 'articles' && <ArticlesPage articles={articles} tab={articleTab} setTab={setArticleTab} onEdit={setSelectedArticle} onNew={async () => { try { const article = await api('/articles', { method: 'POST', body: { title: '未命名文章', author: '稿序编辑部', digest: '', content: '# 未命名文章\n\n从这里开始写作。', status: '草稿' } }); await refresh(); setSelectedArticle(article); } catch (error) { setToast(error.message); } }} query={query} setQuery={setQuery} />}
        {page === 'tasks' && <TasksPage workflows={workflows} selected={selectedWorkflow} setSelected={setSelectedWorkflow} onDecide={decide} busy={busy} prompt={prompt} setPrompt={setPrompt} onRun={runTask} />}
        {page === 'plugins' && <PluginsPage plugins={plugins} onChange={async (id, enabled) => { try { await api(`/plugins/${id}`, { method: 'PATCH', body: { enabled } }); await refresh(); setToast(enabled ? '插件已启用' : '插件已停用'); } catch (error) { setToast(error.message); } }} />}
        {page === 'settings' && <SettingsPage account={account} onSave={async values => { try { await api('/settings/account', { method: 'PUT', body: values }); await refresh(); setToast('账号设置已保存'); } catch (error) { setToast(error.message); } }} />}
      </div>
    </main>
    {selectedArticle && <ArticleEditor article={selectedArticle} onClose={() => setSelectedArticle(null)} onSave={async values => { try { await api(`/articles/${selectedArticle.id}`, { method: 'PUT', body: values }); await refresh(); setSelectedArticle(null); setToast('文章已保存'); } catch (error) { setToast(error.message); } }} />}
    {selectedWorkflow && page !== 'tasks' && <WorkflowDrawer workflow={selectedWorkflow} onClose={() => setSelectedWorkflow(null)} onDecide={decide} busy={busy} />}
    {toast && <div className="toast"><Check size={16} />{toast}<button aria-label="关闭提示" onClick={() => setToast('')}><X size={14} /></button></div>}
  </div>;
}

function SectionTitle({ eyebrow, title, subtitle, action }) {
  return <div className="section-title"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action && <div className="section-action">{action}</div>}</div>;
}

function Dashboard({ overview, workflows, onNavigate, onRun, busy, prompt, setPrompt, onSelectWorkflow }) {
  const [taskText, setTaskText] = [prompt, setPrompt];
  const stats = overview?.stats ?? { topics: 0, articles: 0, pendingApproval: 0, published: 0 };
  const topTopics = overview?.topics ?? [];
  const activeTasks = workflows.slice(0, 4);
  return <>
    <div className="welcome-row"><div><div className="eyebrow">{new Intl.DateTimeFormat('zh-CN', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date())}</div><h1>早上好，林编辑 <span className="wave-mark">/</span></h1><p>今天的内容工作，从一个好选题开始。</p></div><button className="button secondary-button" onClick={() => onNavigate('articles')}><BookOpenText size={16} />查看文章库</button></div>
    <section className="agent-compose"><div className="compose-head"><div className="compose-agent"><div className="agent-glyph"><Sparkles size={17} /></div><div><strong>稿序 Agent</strong><span>为你串联选题、写作与发布</span></div></div><span className="model-label"><i />{overview?.model?.configured ? '模型已接入' : '模板演示模式'}</span></div><textarea id="agent-prompt" value={taskText} onChange={event => setTaskText(event.target.value)} placeholder="描述你想完成的内容任务，例如：找 5 个 AI 行业选题，选一个生成公众号文章..." rows={2} /><div className="compose-footer"><div className="prompt-hints"><button onClick={() => setTaskText('找 5 个适合本周的行业话题，并为每个话题给出内容切入角度。')}><TrendingUp size={14} />发现选题</button><button onClick={() => setTaskText('围绕最近的 AI 行业趋势，生成一篇适合公众号发布的文章初稿。')}><WandSparkles size={14} />生成文章</button><button onClick={() => setTaskText('检查待审核文章的标题、摘要和排版，并列出需要人工确认的地方。')}><FileCheck2 size={14} />检查内容</button></div><button className="button primary-button" disabled={busy || !taskText.trim()} onClick={() => onRun(taskText)}>{busy ? <LoaderCircle className="spin" size={16} /> : <Send size={15} />}开始执行</button></div></section>
    <section className="metric-row"><Metric label="待处理选题" value={stats.topics} delta="本周新发现 12 个" tone="green" icon={TrendingUp} onClick={() => onNavigate('topics')} /><Metric label="文章草稿" value={stats.articles} delta="最近 7 天 +3 篇" tone="blue" icon={FileText} onClick={() => onNavigate('articles')} /><Metric label="等待审核" value={stats.pendingApproval} delta={stats.pendingApproval ? '有内容需要你确认' : '当前无需处理'} tone="orange" icon={ShieldCheck} onClick={() => onNavigate('tasks')} /><Metric label="本月已发布" value={stats.published} delta="目标 8 篇 · 进度 50%" tone="purple" icon={ArrowUpRight} onClick={() => onNavigate('tasks')} /></section>
    <div className="dashboard-grid"><section className="content-section topic-section"><div className="section-heading"><div><div className="eyebrow">灵感雷达</div><h2>今日推荐选题</h2></div><button className="text-action" onClick={() => onNavigate('topics')}>全部选题<ChevronRight size={15} /></button></div><div className="topic-rows">{topTopics.slice(0, 4).map((topic, index) => <TopicRow key={topic.id} topic={topic} index={index} compact onRun={onRun} onNotify={() => {}} />)}</div></section>
      <section className="content-section task-section"><div className="section-heading"><div><div className="eyebrow">自动化</div><h2>最近任务</h2></div><button className="text-action" onClick={() => onNavigate('tasks')}>任务记录<ChevronRight size={15} /></button></div><div className="task-list">{activeTasks.length === 0 ? <div className="empty-inline"><div className="empty-icon"><Bot size={18} /></div><div><strong>还没有运行中的任务</strong><span>向 Agent 描述目标，开始第一项自动化任务。</span></div></div> : activeTasks.map(task => <button className="task-row" key={task.id} onClick={() => onSelectWorkflow(task)}><div className={`task-state-icon state-${task.status}`}><StateIcon status={task.status} /></div><div className="task-row-copy"><strong>{task.prompt}</strong><span>{formatRelative(task.updatedAt)} · {task.steps.length} 个步骤</span></div><StatePill status={task.status} /><ChevronRight size={14} className="task-chevron" /></button>)}</div><div className="task-footer"><span className="live-pulse" />所有自动化运行正常<button className="icon-button" onClick={() => onNavigate('plugins')} aria-label="插件状态"><Activity size={15} /></button></div></section></div>
    <div className="bottom-strip"><div className="strip-icon"><Clock3 size={17} /></div><div className="strip-copy"><strong>本周发布计划</strong><span>2 篇待审核文章 · 建议在周二和周四发布</span></div><div className="week-bars" aria-label="本周发布计划"><i /><i /><i className="bar-active" /><i /><i className="bar-active" /><i /><i /></div><button className="text-action" onClick={() => onNavigate('articles')}>查看计划<ChevronRight size={15} /></button></div>
  </>;
}

function Metric({ label, value, delta, tone, icon: Icon, onClick }) {
  return <button className="metric" onClick={onClick}><div className="metric-top"><span>{label}</span><span className={`metric-icon ${tone}`}><Icon size={15} /></span></div><div className="metric-value">{value}</div><div className="metric-note">{delta}</div></button>;
}

function TopicsPage({ topics, filter, setFilter, onRun, busy, onRefresh, notify, onNavigate }) {
  const filters = ['全部', '推荐', '待评估', '已收藏'];
  const visible = topics.filter(topic => filter === '全部' || topic.status === filter);
  const [localQuery, setLocalQuery] = useState('');
  const searched = visible.filter(topic => `${topic.title} ${topic.category} ${topic.tags.join(' ')}`.toLowerCase().includes(localQuery.toLowerCase()));
  const updateTopic = async (id, action) => { try { await api(`/topics/${id}/${action}`, { method: 'POST' }); await onRefresh(); notify(action === 'collect' ? '选题已收藏' : '选题已忽略'); } catch (error) { notify(error.message); } };
  return <><SectionTitle eyebrow="灵感雷达 / TOPIC RADAR" title="选题中心" subtitle="发现趋势，评估角度，把值得写的主题沉淀下来。" action={<button className="button primary-button" onClick={() => onRun('发现本周值得关注的行业话题，并整理成带来源的选题建议。')} disabled={busy}><Sparkles size={15} />发现新选题</button>} />
    <div className="topic-toolbar"><div className="segmented">{filters.map(item => <button key={item} className={filter === item ? 'selected' : ''} onClick={() => setFilter(item)}>{item}{item === '全部' && <span>{topics.length}</span>}</button>)}</div><label className="inline-search"><Search size={15} /><input value={localQuery} onChange={event => setLocalQuery(event.target.value)} placeholder="搜索选题" /></label><button className="icon-button filter-button" aria-label="筛选"><Filter size={16} /></button></div>
    <div className="topic-feed">{searched.map((topic, index) => <TopicRow key={topic.id} topic={topic} index={index} onRun={onRun} onCollect={() => updateTopic(topic.id, 'collect')} onIgnore={() => updateTopic(topic.id, 'ignore')} />)}{searched.length === 0 && <div className="empty-state"><div className="empty-icon"><Search size={19} /></div><strong>没有匹配的选题</strong><span>换个关键词，或切换筛选条件。</span></div>}</div>
    <div className="source-note"><div className="source-logo">R</div><span>选题来源插件</span><strong>公开源示例 · 演示数据</strong><button className="text-action" onClick={() => onNavigate('plugins')}>管理数据源<ChevronRight size={14} /></button></div>
  </>;
}

function TopicRow({ topic, index, compact = false, onRun, onCollect, onIgnore }) {
  const [expanded, setExpanded] = useState(false);
  return <article className={`topic-row ${compact ? 'topic-row-compact' : ''}`}><button className="topic-rank" onClick={() => setExpanded(!expanded)}>{String(index + 1).padStart(2, '0')}</button><div className="topic-main"><div className="topic-title-line"><button className="topic-title" onClick={() => setExpanded(!expanded)}>{topic.title}</button><span className={`status-tag ${topic.status === '推荐' ? 'tag-recommended' : topic.status === '已收藏' ? 'tag-saved' : 'tag-muted'}`}>{topic.status}</span></div><div className="topic-meta"><span>{topic.category}</span><i />{topic.tags.map(tag => <span key={tag} className="topic-tag">{tag}</span>)}<i /><span>{topic.sources[0]?.age ?? '刚刚'}</span></div>{expanded && <div className="topic-detail"><p>{topic.summary}</p><div className="angle-box"><span>建议角度</span>{topic.angle}</div><a href={topic.sources[0]?.url} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}><ArrowUpRightFromSquare size={13} />{topic.sources[0]?.label ?? '查看来源'}</a></div>}</div><div className="topic-score"><span>匹配度</span><strong>{topic.score}</strong></div><div className="topic-actions">{onCollect && <button className="icon-button row-action" onClick={onCollect} aria-label="收藏选题" title="收藏"><CheckCheck size={16} /></button>}{onIgnore && <button className="icon-button row-action" onClick={onIgnore} aria-label="忽略选题" title="忽略"><X size={16} /></button>}<button className="button subtle-button" onClick={() => onRun(`围绕「${topic.title}」生成公众号文章`, topic.id)}><WandSparkles size={14} />生成文章</button></div></article>;
}

function ArticlesPage({ articles, tab, setTab, onEdit, onNew, query, setQuery }) {
  const tabs = ['全部', '待审核', '草稿', '已发布'];
  const shown = articles.filter(article => (tab === '全部' || article.status === tab) && `${article.title} ${article.author}`.toLowerCase().includes(query.toLowerCase()));
  return <><SectionTitle eyebrow="内容管理 / CONTENT LIBRARY" title="文章库" subtitle="管理文章版本、排版状态和发布进度。" action={<button className="button primary-button" onClick={onNew}><Plus size={15} />新建文章</button>} /><div className="article-toolbar"><div className="segmented">{tabs.map(item => <button className={tab === item ? 'selected' : ''} key={item} onClick={() => setTab(item)}>{item}</button>)}</div><label className="inline-search"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索文章" /></label><button className="icon-button filter-button" aria-label="排序"><ChevronDown size={16} /></button></div><div className="article-table-wrap"><table className="article-table"><thead><tr><th>文章</th><th>状态</th><th>字数</th><th>最近更新</th><th /></tr></thead><tbody>{shown.map(article => <tr key={article.id}><td><button className="article-cell" onClick={() => onEdit(article)}><span className="article-thumb"><FileText size={17} /></span><span><strong>{article.title}</strong><small>{article.author} · {article.digest}</small></span></button></td><td><span className={`article-status ${article.status === '待审核' ? 'review' : article.status === '已发布' ? 'published' : ''}`}><i />{article.status}</span></td><td>{article.content.length.toLocaleString()} 字</td><td>{formatRelative(article.updatedAt)}</td><td><button className="icon-button" aria-label="编辑文章" onClick={() => onEdit(article)}><ChevronRight size={16} /></button></td></tr>)}</tbody></table>{shown.length === 0 && <div className="empty-state table-empty"><div className="empty-icon"><FileText size={19} /></div><strong>{articles.length ? '这个分类还没有文章' : '文章库还是空的'}</strong><span>{articles.length ? '切换分类或让 Agent 为你生成初稿。' : '从选题开始生成一篇公众号初稿。'}</span></div>}</div></>;
}

function TasksPage({ workflows, selected, setSelected, onDecide, busy, prompt, setPrompt, onRun }) {
  const active = selected ?? workflows[0] ?? null;
  return <><SectionTitle eyebrow="自动化 / ORCHESTRATION" title="Agent 任务" subtitle="查看执行计划、工具调用和需要你确认的动作。" /><section className="task-prompt-bar"><div className="agent-glyph"><Sparkles size={16} /></div><input id="agent-prompt" value={prompt} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && prompt.trim()) { event.preventDefault(); onRun(prompt); } }} placeholder="继续给 Agent 一个任务..." /><button className="button primary-button" disabled={busy || !prompt.trim()} onClick={() => onRun(prompt)}>{busy ? <LoaderCircle className="spin" size={15} /> : <Send size={14} />}运行</button></section><div className="task-workspace"><div className="task-inbox"><div className="list-heading"><strong>最近运行</strong><span>{workflows.length} 项</span></div>{workflows.map(item => <button key={item.id} className={`task-inbox-item ${active?.id === item.id ? 'selected' : ''}`} onClick={() => setSelected(item)}><div className={`task-state-icon state-${item.status}`}><StateIcon status={item.status} /></div><div className="task-row-copy"><strong>{item.prompt}</strong><span>{formatRelative(item.updatedAt)}</span></div><StatePill status={item.status} /></button>)}{workflows.length === 0 && <div className="empty-small">暂无任务</div>}</div>{active ? <WorkflowDetail workflow={active} onDecide={onDecide} busy={busy} /> : <div className="task-detail-empty"><Bot size={24} /><strong>选择一个任务查看执行详情</strong><span>Agent 每一步操作都会留有记录。</span></div>}</div></>;
}

function WorkflowDetail({ workflow, onDecide, busy }) {
  const requiresApproval = workflow.status === 'awaiting_approval';
  return <div className="workflow-detail"><div className="workflow-heading"><div><div className="eyebrow">执行记录 / {workflow.id.slice(0, 8)}</div><h2>{workflow.prompt}</h2></div><StatePill status={workflow.status} /></div><div className="workflow-context"><span>工作流类型</span><strong>{workflow.kind === 'topic_to_draft' ? '选题转文章' : '内容任务'}</strong><i /><span>已用步骤</span><strong>{workflow.steps.length} 步</strong><i /><span>触发时间</span><strong>{formatDate(workflow.createdAt)}</strong></div><div className="timeline"><div className="timeline-line" />{workflow.steps.map((step, index) => <div className={`timeline-step ${step.status}`} key={step.id}><div className="timeline-marker">{step.status === 'completed' ? <Check size={12} /> : <span>{index + 1}</span>}</div><div className="timeline-copy"><div><strong>{step.name}</strong><time>{formatClock(step.at)}</time></div><p>{step.detail}</p>{step.output?.checks && <div className="check-grid">{step.output.checks.map(check => <span className={check.status} key={check.name}><i />{check.name}<small>{check.detail}</small></span>)}</div>}</div></div>)}</div>{workflow.publication && <div className="publication-summary"><div className="wechat-badge">W</div><div><strong>微信公众号草稿</strong><span>{workflow.publication.draftId} · {workflow.publication.mode === 'demo' ? '演示适配器' : '微信公众号'}</span></div><StatePill status={workflow.status} /></div>}{requiresApproval && <div className="approval-bar"><div><ShieldCheck size={17} /><span><strong>需要你的确认</strong><small>正式发布会面向公众号读者</small></span></div><div className="approval-actions"><button className="button secondary-button" onClick={() => onDecide(workflow.id, 'reject')} disabled={busy}><ThumbsDown size={14} />退回修改</button><button className="button primary-button" onClick={() => onDecide(workflow.id, 'approve')} disabled={busy}>{busy ? <LoaderCircle className="spin" size={14} /> : <ThumbsUp size={14} />}批准发布</button></div></div>}{workflow.status === 'succeeded' && <div className="success-banner"><CheckCheck size={17} /><span>演示发布完成<small>此运行使用模拟适配器，没有向真实公众号发布内容。</small></span></div>}</div>;
}

function PluginsPage({ plugins, onChange }) {
  const types = { source: ['选题来源', 'source'], publisher: ['发布渠道', 'channels'], analyzer: ['内容分析', 'analyzers'] };
  return <><SectionTitle eyebrow="扩展能力 / EXTENSIONS" title="插件中心" subtitle="通过稳定接口扩展选题、分析、内容转换和发布能力。" action={<button className="button secondary-button" onClick={() => alert('首版仅展示内置插件。插件安装将在隔离运行时完成后开放。')}><Plus size={15} />安装插件</button>} /><div className="plugin-notice"><div className="notice-icon"><ShieldCheck size={17} /></div><div><strong>插件以最小权限运行</strong><span>每个插件都声明可访问的内容、账号能力与工具动作。外部代码隔离运行即将开放。</span></div><button className="text-action">插件开发文档<ArrowUpRightFromSquare size={13} /></button></div>{Object.entries(types).map(([type, [title, anchor]]) => <section className="plugin-section" id={anchor} key={type}><div className="section-heading"><div><div className="eyebrow">{type.toUpperCase()} PLUGINS</div><h2>{title}</h2></div><span className="count-label">{plugins.filter(plugin => plugin.manifest.type === type).length} 个插件</span></div><div className="plugin-list">{plugins.filter(plugin => plugin.manifest.type === type).map(plugin => <PluginRow key={plugin.manifest.id} plugin={plugin} onChange={onChange} />)}</div></section>)}</>;
}

function PluginRow({ plugin, onChange }) {
  const { manifest } = plugin;
  const Icon = manifest.type === 'publisher' ? ArrowUpRight : manifest.type === 'source' ? TrendingUp : FileCheck2;
  return <div className="plugin-row"><div className={`plugin-icon plugin-${manifest.type}`}><Icon size={19} /></div><div className="plugin-main"><div className="plugin-name"><strong>{manifest.name}</strong><span>v{manifest.version}</span><span className="verified-mark"><Check size={10} /></span></div><p>{manifest.description}</p><div className="plugin-permissions">{manifest.permissions.map(permission => <code key={permission}>{permission}</code>)}</div></div><div className="plugin-health"><span className={plugin.enabled ? 'health-dot' : 'health-dot disabled'} />{plugin.enabled ? '运行正常' : '已停用'}</div><Toggle checked={plugin.enabled} onChange={enabled => onChange(manifest.id, enabled)} label={`${plugin.enabled ? '停用' : '启用'}${manifest.name}`} /></div>;
}

function SettingsPage({ account, onSave }) {
  const [name, setName] = useState(account?.name ?? '稿序实验室');
  const [type, setType] = useState(account?.type ?? '服务号');
  const [profile, setProfile] = useState(account?.profile ?? '');
  useEffect(() => { setName(account?.name ?? '稿序实验室'); setType(account?.type ?? '服务号'); setProfile(account?.profile ?? ''); }, [account]);
  return <><SectionTitle eyebrow="账号与偏好 / SETTINGS" title="公众号设置" subtitle="管理账号定位、接口接入状态和发布确认策略。" /><div className="settings-layout"><div className="settings-main"><section className="settings-section"><div className="settings-heading"><div><h2>公众号账号</h2><p>账号信息用于生成更符合定位的选题和文章。</p></div><span className={`account-state ${account?.credentialConfigured ? 'is-connected' : ''}`}><i />{account?.credentialConfigured ? '接口凭据已配置' : '演示账号'}</span></div><div className="form-grid"><label className="form-field"><span>账号名称</span><input value={name} onChange={event => setName(event.target.value)} /></label><label className="form-field"><span>账号类型</span><select value={type} onChange={event => setType(event.target.value)}><option>服务号</option><option>订阅号</option></select></label><label className="form-field full-field"><span>账号定位</span><textarea value={profile} onChange={event => setProfile(event.target.value)} rows={3} placeholder="例如：关注 AI 与数字化转型的商业观察，面向中小企业管理者。" /></label></div><div className="settings-save"><span>设置保存在本地 SQLite 数据库。</span><button className="button primary-button" onClick={() => onSave({ name, type, profile })}><Check size={15} />保存设置</button></div></section><section className="settings-section"><div className="settings-heading"><div><h2>接口凭据</h2><p>凭据由服务端环境变量读取，不会保存到浏览器或业务数据库。</p></div><div className={`credential-indicator ${account?.credentialConfigured ? 'good' : ''}`}><span />{account?.credentialConfigured ? '已配置' : '未配置'}</div></div><div className="credential-box"><div className="credential-key"><span>WECHAT_APP_ID</span><strong>{account?.credentialConfigured ? '••••••••••••••••' : '尚未设置'}</strong></div><div className="credential-key"><span>WECHAT_APP_SECRET</span><strong>{account?.credentialConfigured ? '••••••••••••••••' : '尚未设置'}</strong></div><div className="credential-help">配置真实发布需要公众号后台授权、接口 IP 白名单和服务端密钥。当前发布器处于演示模式。</div></div></section></div><aside className="settings-side"><div className="policy-header"><div className="policy-icon"><ShieldCheck size={18} /></div><div><strong>发布安全策略</strong><span>账号级策略</span></div></div><div className="policy-item"><div><strong>正式发布前审批</strong><span>发布动作需要人工确认</span></div><Toggle checked disabled label="正式发布审批" /></div><div className="policy-item"><div><strong>草稿自动创建</strong><span>Agent 可创建待审核草稿</span></div><Toggle checked disabled label="草稿自动创建" /></div><div className="policy-item"><div><strong>记录操作审计</strong><span>保存 Agent 与插件调用记录</span></div><Toggle checked disabled label="记录操作审计" /></div><div className="policy-foot"><ShieldCheck size={14} />发布审批策略暂不可关闭</div></aside></div></>;
}

function ArticleEditor({ article, onClose, onSave }) {
  const [form, setForm] = useState(article);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const update = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const save = async () => { setSaving(true); await onSave(form); setSaving(false); };
  return <div className="modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><div className="editor-modal"><header className="editor-top"><div><span className="eyebrow">文章编辑</span><strong>{preview ? '公众号预览' : '编辑文章'}</strong></div><div className="editor-top-actions"><button className={`seg-icon ${preview ? '' : 'on'}`} onClick={() => setPreview(false)}><FileText size={14} />编辑</button><button className={`seg-icon ${preview ? 'on' : ''}`} onClick={() => setPreview(true)}><BookOpenText size={14} />预览</button><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={17} /></button></div></header><div className="editor-body">{preview ? <div className="phone-frame"><div className="phone-status">微信 · 公众号文章</div><article className="wechat-preview"><h1>{form.title}</h1><div className="preview-byline">{form.author} · 稿序实验室</div><p className="preview-digest">{form.digest}</p>{form.content.replace(/^# .+\n?/, '').split('\n\n').map((paragraph, index) => paragraph.startsWith('## ') ? <h2 key={index}>{paragraph.replace('## ', '')}</h2> : <p key={index}>{paragraph}</p>)}</article></div> : <div className="editor-fields"><label className="form-field"><span>文章标题</span><input value={form.title} onChange={event => update('title', event.target.value)} maxLength={64} /></label><div className="editor-meta-grid"><label className="form-field"><span>作者</span><input value={form.author} onChange={event => update('author', event.target.value)} /></label><label className="form-field"><span>摘要</span><input value={form.digest} onChange={event => update('digest', event.target.value)} maxLength={120} /></label></div><label className="form-field"><span>正文 · Markdown</span><textarea className="article-editor-text" value={form.content} onChange={event => update('content', event.target.value)} /></label><div className="editor-count">约 {form.content.length.toLocaleString()} 字 <span>·</span> Markdown 格式</div></div>}</div><footer className="editor-footer"><span><i />已自动保存到本地草稿</span><div><button className="button secondary-button" onClick={onClose}>关闭</button><button className="button primary-button" onClick={save} disabled={saving}>{saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}保存修改</button></div></footer></div></div>;
}

function WorkflowDrawer({ workflow, onClose, onDecide, busy }) {
  return <div className="drawer-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><aside className="workflow-drawer"><div className="drawer-heading"><div><div className="eyebrow">Agent 执行详情</div><h2>任务记录</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={17} /></button></div><WorkflowDetail workflow={workflow} onDecide={onDecide} busy={busy} /></aside></div>;
}

function StatePill({ status }) { return <span className={`state-pill pill-${status}`}><i />{stateLabel[status] ?? status}</span>; }
function StateIcon({ status }) { return status === 'succeeded' ? <Check size={14} /> : status === 'awaiting_approval' ? <ShieldCheck size={14} /> : status === 'failed' ? <X size={14} /> : status === 'unknown' ? <CircleHelp size={14} /> : <Clock3 size={14} />; }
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
