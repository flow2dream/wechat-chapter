import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BookOpen, ClipboardCheck, House, LibraryBig, LoaderCircle, RefreshCcw } from 'lucide-react';
import frontendMeta from './version.json';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { installApk } from '@bangnote/apk-install';
import { FeatureEditor, GroupEvidence, PredictionActions, RuleEvidence, PredictionEvidence, PredictionTarget, ReviewContext, SampleList } from '../EvolutionEvidence.jsx';
import { ArticleRecord, Brief, ComparisonEditor, Coverage, ForecastScore, VersionList, useComparison } from '../EvolutionLearning.jsx';
import { useReadRequest } from '../lib/read-request.js';
import { clearSessionToken, getSessionToken, resolveApiUrl, setSessionToken } from '../lib/api-base.js';
import { api, nextSession, formatCount, formatWhen, Markdown, Screen, Heading, BackBar, Brand, Retry } from './ui.jsx';
import { HomePage, ArticlesPage, ArticleDetail, clearHomeCache } from './Reading.jsx';
import { ReviewPage } from './Review.jsx';
import { CollectPage } from './Collect.jsx';
import './app.css';

const FRONTEND_VERSION = String(frontendMeta.version || '0.0.0');
const TABS = [
  ['home', '概览', House],
  ['articles', '文章', BookOpen],
  ['review', '审核', ClipboardCheck],
  ['collect', '采集', RefreshCcw],
  ['evolution', '进化', LibraryBig],
];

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
  return <form className="app-gate" onSubmit={submit}>
    <Brand />
    <div className="app-gate-form">
      <h1>登录稿序</h1>
      <label className="app-field">访问密码
        <input type="password" value={password} autoComplete="current-password" autoFocus onChange={event => setPassword(event.target.value)} placeholder="访问密码" />
      </label>
      {error ? <p className="app-error">{error}</p> : null}
      <button className="app-btn primary" type="submit" disabled={busy || !password}>{busy ? '正在登录…' : '登录'}</button>
    </div>
  </form>;
}

function UpdatePage({ onBack, onLogout }) {
  // 安装包来自 GitHub Release，由更新按钮下载后交给系统覆盖安装。
  const [release, setRelease] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const newer = Boolean(release?.version) && compareVersion(FRONTEND_VERSION, release.version) < 0;
  const check = async (manual = false) => {
    setChecking(true); setRelease(null); setError(''); setMessage('');
    try {
      const data = manual ? await api('/app-release/check', { method: 'POST' }) : await api('/app-release');
      // 上次检查失败后，服务端快照可能同时包含旧的版本号和错误。
      if (data.error) throw new Error(data.error);
      setRelease(data);
    } catch (err) { setError(err.message); }
    finally { setChecking(false); }
  };
  useEffect(() => { check(); }, []);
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
  return <Screen header={<BackBar title="设置" onBack={onBack} disabled={busy} />} dock={<div className="app-dock">
    <button className="app-btn" type="button" disabled={busy || checking} onClick={() => check(true)}>{checking ? '检查中…' : '检查更新'}</button>
    {newer && release.hasApk && <button className="app-btn primary" type="button" disabled={busy || checking} onClick={update}>{progress || (busy ? '正在更新…' : '更新')}</button>}
  </div>}>
    <Brand />
    <h2 className="app-section">{checking ? '正在检查版本' : !release?.version ? '未获取到最新版本' : newer ? '发现新版本' : '已是最新版本'}</h2>
    {newer && <p className="app-note">{release.hasApk ? '安装更新时，系统会请你确认。' : '该版本暂未提供 Android 安装包。'}</p>}
    <div className="app-metrics two">
      <div className="app-metric"><strong>v{FRONTEND_VERSION}</strong><span>正在使用</span></div>
      <div className="app-metric"><strong>{release?.version ? `v${release.version}` : '未检查'}</strong><span>最新版本</span></div>
    </div>
    {release?.notes ? <p className="app-release">{release.notes}</p> : null}
    {message ? <p className="app-success">{message}</p> : null}
    {error ? <p className="app-error">{error}</p> : null}
    <button className="app-btn quiet app-logout" type="button" disabled={busy} onClick={onLogout}>退出登录</button>
  </Screen>;
}

const EVOLUTION_SECTIONS = [
  { id: 'published', label: '近作' },
  { id: 'brief', label: '写稿建议' },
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

function EvolutionPage({ active, onOpenArticle, onImage }) {
  const [memory, setMemory] = useState(null);
  const [section, setSection] = useState('published');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ruleText, setRuleText] = useState('');
  const [editingId, setEditingId] = useState('');
  const scroll = useRef(null);
  const tabs = useRef(null);
  const request = useReadRequest();
  const [readError, setReadError] = useState('');
  const load = async ({ silent = false } = {}) => {
    const task = request.start(silent);
    if (!task) return;
    if (!silent) setLoading(true);
    try {
      const data = await api('/wechat/evolution', { signal: task.signal });
      if (!task.signal.aborted) { setMemory(data); setReadError(''); }
    } catch (err) { if (!task.signal.aborted) setReadError(err.message); }
    finally { if (task.finish()) setLoading(false); }
  };
  useEffect(() => { if (active) load(); return request.cancel; }, [active, request]);
  useEffect(() => {
    scroll.current.scrollTop = 0;
    tabs.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [section]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 2400);
    return () => clearTimeout(timer);
  }, [notice]);

  // 写稿记忆变动被动刷新：Agent 或其他端写入后推一条 changed，这里静默重拉；
  // 30 秒兜底轮询防止 SSE 被中间层掐断。手机 App 走绝对地址 + 会话令牌查询参数，
  // 因为 EventSource 不能带 Authorization 头、WebView 也不收跨站 Cookie。
  useEffect(() => {
    if (!active) return;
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
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      window.clearTimeout(fallbackTimer);
      disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, busy, editingId]);

  const run = async (action, message) => {
    request.cancel();
    setLoading(false);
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
  const comparing = ['cohorts','hypotheses','brief'].includes(section);
  const comparison = useComparison(api, memory, active && comparing);
  const selected = comparing ? comparison.data : memory;
  const cohorts = selected?.cohorts ?? null;
  const hypotheses = selected?.hypotheses ?? [];
  const predictions = memory?.predictions ?? [];
  const decisions = memory?.decisions ?? [];
  const features = memory?.features ?? [];
  const analysis = memory?.latestAnalysis || '';
  const logRounds = useMemo(() => evolutionRounds(memory?.evolutionLog || ''), [memory?.evolutionLog]);
  const baseline = published?.baseline ?? {};
  const windowDays = published?.windowDays || baseline.windowDays || 7;
  const activeAiDecisions = decisions.filter(decision => decision.actor === 'ai' && !decision.overridden).length;
  const emptyAll = memory && !published && !rules.length && !analysis && !logRounds.length && !hypotheses.length && !predictions.length && !decisions.length;
  const featureOf = item => features.find(feature =>
    item.id ? feature.id === item.id : feature.title === item.title) || {};
  const sectionCount = {
    predictions: memory?.predictionSummary?.pendingCount ?? 0,
    hypotheses: hypotheses.filter(hypothesis => hypothesis.status === 'pending').length,
    rules: rules.filter(rule => rule.status === 'active').length,
    decisions: activeAiDecisions,
  };

  const patchHypothesis = (hypothesis, status, conditions = {}) => run(async () => {
    const data = await api('/wechat/evolution/hypotheses', {
      method: 'PUT',
      body: { hypotheses: [{ id: hypothesis.id, status, ...conditions }] },
    });
    setMemory(current => data.memory || ({ ...(current || {}), hypotheses: data.hypotheses || [], aiSuggestions: data.aiSuggestions ?? current?.aiSuggestions }));
  }, `假设已标记为${HYPOTHESIS_STATUS[status] || status}`);

  const resolvePrediction = (prediction, status, reason) => run(async () => {
    const data = await api(`/wechat/evolution/predictions/${encodeURIComponent(prediction.id)}/resolve`, {
      method: 'POST',
      body: { status, reason },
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

  const removeRule = id => window.confirm('确定删除这条全局记忆？删除后无法撤销。') && run(async () => {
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

  const overrideDecision = id => window.confirm('撤回这条 AI 决策？相应的记忆或标签也会被调整。') && run(async () => {
    const data = await api(`/wechat/evolution/decisions/${encodeURIComponent(id)}/override`, {
      method: 'POST',
      body: { actor: 'human' },
    });
    if (data?.memory) setMemory(data.memory); else await load({ silent: true });
  }, '已撤回这条 AI 决策');

  const linkPrediction = async (prediction, targetArticleId) => {
    const result = await api('/wechat/evolution/predictions', {
      method: 'PUT', body: { predictions: [{ id: prediction.id, targetArticleId }] },
    });
    if (result.memory) setMemory(result.memory);
    else await load({ silent: true });
  };

  const saveFeature = (item, patch) => run(async () => {
    const data = await api('/wechat/evolution/features', {
      method: 'PUT',
      body: { features: [{ id: item.id, title: item.title || item.id, ...patch }] },
    });
    if (data?.memory) setMemory(data.memory); else await load({ silent: true });
    setEditingId('');
  }, '标签已保存，分组已更新');

  const featureTags = item => {
    const feature = featureOf(item);
    const tags = FEATURE_LABELS.filter(([key]) => feature[key] && feature[key] !== '待定');
    if (!tags.length) return <div className="app-evo-tags"><span className="app-evo-tag is-empty">尚未标注</span></div>;
    return <div className="app-evo-tags">
      {tags.map(([key, label]) => (
        <span key={key} className={`app-evo-tag ${key === 'topic' ? 'is-topic' : key === 'framework' ? 'is-framework' : ''}`}>
          {key === 'topic' || key === 'framework' ? feature[key] : `${label} ${feature[key]}`}
        </span>
      ))}
    </div>;
  };

  const evolutionPill = (value, text) => <span className={`app-evo-pill ${value}`}>{text}</span>;

  return <Screen scrollRef={scroll} header={<div className="app-evo-head">
    <Heading title="进化记忆" refresh={() => load()} loading={loading} disabled={busy || Boolean(editingId)} />
    <div ref={tabs} className="app-evo-tabs" role="tablist" aria-label="进化分区">
      {EVOLUTION_SECTIONS.map(tab => (
        <button key={tab.id} role="tab" aria-selected={section === tab.id} className={section === tab.id ? 'is-on' : ''} type="button" onClick={() => { setSection(tab.id); setEditingId(''); }}>
          {tab.label}
          {sectionCount[tab.id] ? <i>{sectionCount[tab.id] > 99 ? '99+' : sectionCount[tab.id]}</i> : null}
        </button>
      ))}
    </div>
    {notice && <p className="app-success" role="status">{notice}</p>}
    <Retry error={error} />
    <Retry error={readError} onRetry={() => load()} disabled={busy || loading || Boolean(editingId)} />
  </div>}>
    {loading && !memory && <p className="app-empty"><LoaderCircle size={18} className="spin" /> 正在读取进化记忆…</p>}
    {emptyAll && <p className="app-empty">还没有进化记忆。完成一次写稿复盘后，可在这里查看近作和验证结果。</p>}
    {comparing && comparison.controls}
    {selected && !emptyAll && section === 'brief' && <Brief memory={selected} navigate={setSection} />}
    {section === 'cohorts' && <Coverage cohorts={cohorts} />}
    {section === 'predictions' && <ForecastScore summary={memory?.predictionSummary} />}
    {selected && !emptyAll && section === 'published' ? <>
      <div className="app-evo-baseline">
        <div className="app-evo-baseline-title">近 {windowDays} 天对照基准</div>
        <div className="app-evo-baseline-grid">
          <div><span>篇数</span><strong>{formatCount(baseline.publishedCount ?? items.length)}</strong></div>
          <div><span>已打标</span><strong>{cohorts?.coverage?.featured ?? 0}/{cohorts?.coverage?.total ?? items.length}</strong></div>
          <div><span>阅读中位</span><strong>{formatCount(baseline.medianReads)}</strong></div>
          <div><span>点赞中位</span><strong>{formatCount(baseline.medianLikes)}</strong></div>
        </div>
        <p className="app-evo-sub">近作按累计值统计{cohorts?.basis && cohorts.basis !== 'total' ? `，归因按 ${BASIS_LABEL[cohorts.basis] || cohorts.basis}阅读量比较` : ''}。</p>
      </div>
      {cohorts?.featureCoverage?.missingNote > 0 ? <p className="app-evo-coverage-note">
        有 {cohorts.featureCoverage.missingNote} 篇未填备注，相关维度覆盖率会偏低，低于 50% 时不下结论。
      </p> : null}
      {items.length ? items.map(item => (
        <article className="app-evo-card" key={item.id || item.title}>
          <div className="app-evo-card-head">
            <strong className="app-evo-item-title">{item.title || item.id || '无标题'}</strong>
            <span className="app-evo-card-meta">{formatWhen(item.publishedAt)} · 阅读次数 {formatCount(item.reads)} · 人数 {formatCount(item.readers)}</span>
          </div>
          {featureTags(item)}
          <div className="app-evo-details">
            <ArticleRecord feature={featureOf(item)} api={api} />
            {item.note && <details className="app-evo-note"><summary>原始备注</summary><p className="app-evo-sub">{item.note}</p></details>}
          </div>
          <div className="app-evo-actions">
            <button className="app-chip-btn is-ghost" type="button" disabled={busy} onClick={() => setEditingId(item.id || item.title)}>编辑标签</button>
            {item.id ? <button className="app-chip-btn is-ghost" type="button" onClick={() => onOpenArticle?.({ id: item.id, title: item.title })}>详情</button> : null}
          </div>
          {editingId === (item.id || item.title) && <FeatureEditor feature={featureOf(item)} taxonomy={cohorts?.taxonomy} busy={busy}
            onSave={patch => saveFeature(item, patch)} onCancel={() => setEditingId('')} />}
        </article>
      )) : <p className="app-note">近作快照尚未写入。</p>}
    </> : null}

    {selected && !emptyAll && section === 'cohorts' ? (cohorts ? <>
      <div className="app-evo-baseline">
        <div className="app-evo-baseline-title">对照说明</div>
        <div className="app-evo-baseline-grid">
          <div><span>指标口径</span><strong>{BASIS_LABEL[cohorts.basis] || cohorts.basis || '24 小时'}</strong></div>
          <div><span>纳入篇数</span><strong>{cohorts.basisCount ?? 0}/{cohorts.coverage?.total ?? items.length}</strong></div>
          <div><span>基准阅读</span><strong>{formatCount(cohorts.dimensions?.topic?.baseline)}</strong></div>
          <div><span>可靠样本</span><strong>≥ {cohorts.dimensions?.topic?.minCohort ?? 3} 篇</strong></div>
        </div>
        {cohorts.featureCoverage?.missingNote > 0 ? <p className="app-evo-coverage-note">
          {cohorts.featureCoverage.missingNote} 篇缺少备注，覆盖率低于 50% 的维度只作线索。
        </p> : null}
      </div>
      {FEATURE_LABELS.map(([dimension, label]) => {
        const dim = cohorts.dimensions?.[dimension];
        if (!dim?.groups?.length) return null;
        return <details className="app-evo-dim" key={dimension}>
          <summary>
            {label}
            <span className="app-evo-dim-count">打标 {Math.round((dim.coverage ?? 0) * 100)}% · 有效分类 {dim.classified ?? 0}/{cohorts.basisCount}</span>
          </summary>
          <div className="app-evo-dim-body">
            {dim.groups.map(group => {
              const pct = group.lift == null ? null : Math.round(group.lift * 100);
              const dir = pct == null ? '' : pct > 0 ? 'is-up' : pct < 0 ? 'is-down' : '';
              return <div className="app-evo-row" key={group.value}>
                <div>
                  <div className="app-evo-row-name">{group.value}</div>
                  <div className="app-evo-row-meta">{group.count} 篇 · 中位 {formatCount(group.medianReads)}{group.reason ? ` · ${group.reason}` : ''}</div>
                  <SampleList ids={group.articleIds} cohorts={cohorts} summary="查看样本" />
                </div>
                <div className="app-evo-lift">
                  <b className={group.reliable ? dir : ''}>{!group.reliable ? '仅作线索' : pct == null ? '—' : `${pct > 0 ? '+' : ''}${pct}%`}</b>
                  {group.reliable && <span className="app-evo-lift-bar"><i className={dir} style={{ width: `${Math.min(100, Math.abs(pct || 0))}%` }} /></span>}
                </div>
              </div>;
            })}
          </div>
        </details>;
      })}
      {!FEATURE_LABELS.some(([dimension]) => cohorts.dimensions?.[dimension]?.groups?.length) ? <p className="app-note">还没有可统计的标签。可在「近作」中编辑选题或框架。</p> : null}
    </> : <p className="app-note">还没有分组统计。为近作添加标签后就能看到分组。</p>) : null}

    {selected && !emptyAll && section === 'predictions' ? (predictions.length ? predictions.map(prediction => {
      const status = prediction.status === 'pending' && prediction.evaluation?.frozenAt && prediction.evaluation.reliable ? prediction.evaluation.suggestedStatus : prediction.status || 'pending';
      const pill = status === 'confirmed' ? 'confirmed' : status === 'missed' ? 'missed' : 'pending';
      return <article className="app-evo-card" key={prediction.id}>
        <div className="app-evo-card-head">
          {evolutionPill(pill, PREDICTION_STATUS[status] || status)}
          <span className="app-evo-pill">{HYPOTHESIS_DIMENSION[prediction.dimension] || prediction.dimension}</span>
          <span className="app-evo-card-meta">
            <PredictionTarget prediction={prediction} />
          </span>
        </div>
        <strong className="app-evo-claim">{prediction.claim}</strong>
        <PredictionEvidence prediction={prediction} items={items} cohorts={cohorts} busy={busy} api={api}
          onLink={id => run(() => linkPrediction(prediction, id), id ? '已关联预测文章' : '已解除关联')}
          onAccept={value => resolvePrediction(prediction, value, '按到期快照采纳建议')} />
        <PredictionActions prediction={prediction} busy={busy} resolve={resolvePrediction} remove={removePrediction} />
      </article>;
    }) : <p className="app-note">还没有写前预测。动笔前登记基准和预期，发布后关联对应文章进行复核。</p>) : null}

    {selected && !emptyAll && section === 'hypotheses' ? (hypotheses.length ? hypotheses.map(hypothesis => {
      const ev = hypothesis.cohortEvidence;
      return <article className="app-evo-card" key={hypothesis.id}>
        <div className="app-evo-card-head">
          {evolutionPill(hypothesis.status, HYPOTHESIS_STATUS[hypothesis.status] || hypothesis.status)}
          <span className="app-evo-pill">{HYPOTHESIS_DIMENSION[hypothesis.dimension] || hypothesis.dimension}</span>
          <span className="app-evo-card-meta">证据 {hypothesis.evidenceArticleIds?.length || 0} 篇 · 置信 {Math.round((hypothesis.confidence ?? 0) * 100)}%</span>
        </div>
        <strong className="app-evo-claim">{hypothesis.claim}</strong>
        <GroupEvidence evidence={ev} cohorts={cohorts} status={hypothesis.status} busy={busy} track={hypothesis.track} samplesByBasis={selected?.samplesByBasis}
          onAccept={status => patchHypothesis(hypothesis, status)} />
        <ComparisonEditor hypothesis={hypothesis} cohorts={cohorts} busy={busy} save={patch => patchHypothesis(hypothesis, 'pending', patch)} />
        <div className="app-evo-actions">
          {hypothesis.status !== 'supported' ? <button className="app-chip-btn" type="button" disabled={busy} onClick={() => patchHypothesis(hypothesis, 'supported')}>标记已验证</button> : null}
          {hypothesis.status !== 'rejected' ? <button className="app-chip-btn" type="button" disabled={busy} onClick={() => patchHypothesis(hypothesis, 'rejected')}>标记已否定</button> : null}
          {hypothesis.status !== 'pending' ? <button className="app-chip-btn is-ghost" type="button" disabled={busy} onClick={() => patchHypothesis(hypothesis, 'pending')}>退回</button> : null}
        </div>
      </article>;
    }) : <p className="app-note">还没有假设。下一次复盘时，可按选题和框架提出可验证的假设。</p>) : null}

    {selected && !emptyAll && section === 'rules' ? <>
      <form className="app-evo-inline-form" onSubmit={event => { event.preventDefault(); addRule(ruleText); }}>
        <input value={ruleText} onChange={event => setRuleText(event.target.value)} placeholder="写一条可对照正文的全局记忆…" maxLength={200} />
        <button className="app-chip-btn is-primary" type="submit" disabled={busy || !ruleText.trim()}>添加</button>
      </form>
      {rules.length ? rules.map(rule => (
        <article className={`app-evo-card ${rule.status === 'disabled' ? 'is-muted' : ''}`} key={rule.id}>
          <div className="app-evo-card-head">
            {evolutionPill(rule.status, RULE_STATUS[rule.status] || rule.status)}
            {rule.autoActive ? <span className="app-evo-pill ai">AI 自动生效</span> : null}
            <RuleEvidence rule={rule} />{rule.promotedBy === 'agent' && rule.status === 'proposed' ? <span className="app-evo-pill ai">AI 提议 {Math.round((rule.confidence ?? 0) * 100)}%</span> : null}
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

    {selected && !emptyAll && section === 'decisions' ? (decisions.length ? decisions.map(decision => (
      <article className={`app-evo-card ${decision.overridden ? 'is-muted' : ''}`} key={decision.id}>
        <div className="app-evo-card-head">
          {evolutionPill(decision.actor === 'ai' ? 'ai' : 'human', decision.actor === 'ai' ? 'AI' : '人工')}
          <span className="app-evo-pill">{DECISION_TYPE_LABEL[decision.type] || decision.type || '决策'}</span>
          <span className="app-evo-card-meta">{DECISION_ACTION_LABEL[decision.action] || decision.action}</span>
        </div>
        <p className="app-evo-sub">{decision.summary}</p>
        {decision.evidence && Object.keys(decision.evidence).length ? <p className="app-evo-sub">
          {Object.entries(decision.evidence).map(([key, value]) => `${key}: ${Array.isArray(value) ? `${value.length} 轮` : String(value)}`).join(' · ')}
        </p> : null}
        <div className="app-evo-actions">
          {decision.actor === 'ai' && !decision.overridden ? <button className="app-chip-btn is-danger" type="button" disabled={busy} onClick={() => overrideDecision(decision.id)}>撤回</button> : null}
          <span className="app-evo-card-meta">{decision.createdAt ? formatWhen(decision.createdAt) : ''}</span>
        </div>
      </article>
    )) : <p className="app-note">这里记录 AI 提议、人工确认和撤回。新提议需要你确认后才会生效。</p>) : null}

    {section === 'analysis' && <ReviewContext comparison={memory?.reviewComparison} />}
    {section === 'analysis' && <VersionList reviews={memory?.reviews} api={api} />}
    {selected && !emptyAll && section === 'analysis' ? (analysis
      ? <div className="app-evo-round"><Markdown text={analysis} onImage={onImage} /></div>
      : <p className="app-note">本轮复盘尚未写入。</p>) : null}

    {selected && !emptyAll && section === 'log' ? (logRounds.length ? <>
      {logRounds.map((round, index) => <div className="app-evo-round" key={`${index}:${round.slice(0, 40)}`}><Markdown text={round} onImage={onImage} /></div>)}
      <p className="app-evo-meta">只保留最近 {memory?.evolutionLogLimit || 12} 轮，新的在前</p>
    </> : <p className="app-note">还没有措辞观察。这里只留近作原句里的新问题。</p>) : null}
  </Screen>;
}

const tabFromHash = () => TABS.find(([id]) => location.hash === `#${id}`)?.[0] || 'home';

function AppShell({ onLogout }) {
  const [tab, setTab] = useState(tabFromHash);
  const [seen, setSeen] = useState(() => new Set([tab]));
  const [pending, setPending] = useState(null);
  const [reviewStatus, setReviewStatus] = useState('pending');
  const [layer, setLayer] = useState(null);
  const [image, setImage] = useState('');
  const imageUrl = useRef('');
  const picked = useRef(null);
  const back = () => history.back();
  const choose = id => {
    history.replaceState({ tab: id }, '', `#${id}`);
    setTab(id); setLayer(null); setImage('');
  };
  const open = (kind, id) => {
    const next = { kind, id };
    history.pushState({ appLayer: true, tab, layer: next }, '', kind === 'update' ? '#update' : `#${tab}`);
    setLayer(next);
  };
  const onOpenArticle = article => { picked.current = article; open('article', article.id); };
  const onImage = url => {
    imageUrl.current = url;
    history.pushState({ appLayer: true, tab, layer, image: true }, '');
    setImage(url);
  };
  const onOpen = id => {
    if (id === 'update') return open('update');
    if (id === 'review') setReviewStatus('pending');
    choose(id);
  };
  useEffect(() => {
    setSeen(current => current.has(tab) ? current : new Set([...current, tab]));
  }, [tab]);
  useEffect(() => {
    const settings = location.hash === '#update';
    choose(tabFromHash());
    if (settings) open('update');
    const sync = () => {
      const state = history.state;
      setTab(state?.tab || tabFromHash());
      setLayer(state?.layer || null);
      setImage(state?.image ? imageUrl.current : '');
    };
    const key = event => { if (event.key === 'Escape' && history.state?.appLayer) back(); };
    window.addEventListener('popstate', sync);
    window.addEventListener('keydown', key);
    const listener = CapApp.addListener('backButton', () => {
      if (history.state?.appLayer) back();
      else if (tabFromHash() !== 'home') choose('home');
      else CapApp.exitApp();
    });
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('keydown', key);
      listener.then(handle => handle.remove());
    };
  }, []);

  const overlay = layer && layer.kind !== 'submission';
  const pages = {
    home: <HomePage active={tab === 'home'} onOpen={onOpen} onOpenArticle={onOpenArticle} pending={pending} onPending={setPending} />,
    articles: <ArticlesPage active={tab === 'articles'} onOpenArticle={onOpenArticle} />,
    review: <ReviewPage active={tab === 'review'} status={reviewStatus} setStatus={setReviewStatus} onPending={setPending}
      openedId={layer?.kind === 'submission' ? layer.id : ''} onOpen={id => open('submission', id)} onBack={back} onImage={onImage} />,
    collect: <CollectPage active={tab === 'collect' && !overlay} onOpenArticle={onOpenArticle} />,
    evolution: <EvolutionPage active={tab === 'evolution' && !overlay} onOpenArticle={onOpenArticle} onImage={onImage} />,
  };
  return <div className="app-root">
    <main className="app-body" inert={Boolean(image)}>
      {TABS.map(([id]) => (seen.has(id) || id === tab) && <div className={tab === id && !overlay ? 'app-page' : 'app-page is-off'} key={id}>
        {pages[id]}
      </div>)}
      {layer?.kind === 'article' && <div className="app-page"><ArticleDetail key={layer.id}
        picked={picked.current?.id === layer.id ? picked.current : { id: layer.id }} onBack={back} onImage={onImage} /></div>}
      {layer?.kind === 'update' && <div className="app-page"><UpdatePage onBack={back} onLogout={onLogout} /></div>}
    </main>
    {!layer && <nav className="app-tabs" aria-label="App 导航" inert={Boolean(image)}>
      {TABS.map(([id, label, Icon]) => <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => choose(id)}>
        <Icon size={22} strokeWidth={tab === id ? 2.1 : 1.7} />{label}
        {id === 'review' && pending > 0 && <i aria-hidden="true" className="app-tab-badge">{pending > 99 ? '99+' : pending}</i>}
      </button>)}
    </nav>}
    {image && <div className="app-lightbox" role="dialog" aria-label="图片" aria-modal="true" onClick={back}>
      <button type="button" autoFocus aria-label="关闭图片">关闭</button><img src={image} alt="" />
    </div>}
  </div>;
}

function App() {
  const [ready, setReady] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [bootError, setBootError] = useState('');
  const [bootAttempt, setBootAttempt] = useState(0);
  const boot = useRef(null);
  const expire = () => {
    boot.current?.abort();
    boot.current = null;
    nextSession(); clearSessionToken(); clearHomeCache();
    history.replaceState(null, '', '#home');
    setBootError(''); setReady(true); setAuthed(false);
  };
  useEffect(() => {
    window.addEventListener('app:expired', expire);
    return () => window.removeEventListener('app:expired', expire);
  }, []);
  useEffect(() => {
    // 已登录过（本地有令牌）就直接进入，首页立刻开始加载，不再先等一次会话校验；
    // 会话校验放到后台并行跑，失效再退回登录页。
    const hasToken = Boolean(getSessionToken());
    const controller = new AbortController();
    boot.current = controller;
    const timer = setTimeout(() => controller.abort(), 15000);
    setBootError('');
    if (hasToken) { setAuthed(true); setReady(true); }
    else { setAuthed(false); setReady(false); }
    api('/auth/session', { signal: controller.signal })
      .then(data => {
        if (boot.current !== controller) return;
        const ok = !data.authRequired || data.authenticated;
        if (!ok) return expire();
        setAuthed(ok);
        setReady(true);
      })
      .catch(err => {
        if (boot.current !== controller) return;
        // 已有令牌时，网络抖动不打断已进入的界面；否则给出重试提示。
        if (hasToken) { setAuthed(true); return; }
        setAuthed(false);
        setReady(true);
        if (!err.authRequired) {
          setBootError(err.name === 'AbortError' ? '连接服务器超时，请检查网络后重试' : '无法连接服务，请检查网络后重试');
        }
      })
      .finally(() => clearTimeout(timer));
    return () => { boot.current = null; clearTimeout(timer); controller.abort(); };
  }, [bootAttempt]);
  const logout = async () => {
    try { await api('/auth/logout', { method: 'POST', body: {} }); } catch { /* 仍清除本地令牌 */ }
    expire();
  };
  if (!ready) return <p className="app-empty app-boot">正在打开…</p>;
  if (bootError) return <div className="app-boot">
    <p className="app-empty">{bootError}</p>
    <button className="app-btn primary" type="button" style={{ marginTop: 16 }} onClick={() => setBootAttempt(n => n + 1)}>重试</button>
  </div>;
  if (!authed) return <LoginScreen onSuccess={() => { nextSession(); clearHomeCache(); setAuthed(true); }} />;
  return <AppShell onLogout={logout} />;
}

createRoot(document.getElementById('root')).render(<App />);
