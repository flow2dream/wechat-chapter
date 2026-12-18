import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, QrCode, RotateCw } from 'lucide-react';
import { collectionCoverageNote } from '../wechat-metrics.js';
import { api, fetchBlobUrl, formatCount, formatInterval, formatWhen, Screen, Heading, Retry } from './ui.jsx';

const COLLECT_PHASE = {
  connecting: '连接浏览器',
  navigating: '打开后台',
  loading_list: '读取列表',
  reading: '读取文章',
  saving: '正在保存',
  complete: '完成',
};

const scopeLabel = days => days == null ? '全部历史' : `最近 ${days} 天`;
const options = (choices, current) => [...new Set([...choices, current])].filter(Number.isInteger).sort((a, b) => a - b);

function Schedule({ automation, busy, onSave }) {
  const [draft, setDraft] = useState(null);
  const saved = {
    intervalMinutes: Number(automation.intervalMinutes),
    days: automation.days === null || automation.days === 'all' ? null : Number(automation.days ?? 4),
  };
  const { intervalMinutes, days } = draft || saved;
  const changed = intervalMinutes !== saved.intervalMinutes || days !== saved.days;
  const edit = patch => {
    const next = { intervalMinutes, days, ...patch };
    setDraft(next.intervalMinutes === saved.intervalMinutes && next.days === saved.days ? null : next);
  };
  return <section className="app-section">
    <h2>自动采集</h2>
    {automation.tiered && <p className="app-note">已启用分层定时采集，手动采集按所选天数执行。可在网页端调整分层设置。</p>}
    <label className="app-setting">采集间隔
      <select value={intervalMinutes} disabled={busy} onChange={e => edit({ intervalMinutes: Number(e.target.value) })}>
        {options([5, 10, 20, 30, 60, 120, 180, 360, 720, 1440, 10080, saved.intervalMinutes], intervalMinutes)
          .map(value => <option value={value} key={value} disabled={value < 5}>{formatInterval(value) || '未启用'}</option>)}
      </select>
    </label>
    <label className="app-setting">采集范围
      <select value={days ?? 'all'} disabled={busy} onChange={e => edit({ days: e.target.value === 'all' ? null : Number(e.target.value) })}>
        {options([1, 3, 4, 7, 14, 30, 90, saved.days], days).map(n => <option key={n} value={n}>{scopeLabel(n)}</option>)}
        <option value="all">全部历史</option>
      </select>
    </label>
    {intervalMinutes < 5 && <p className="app-note">选择采集间隔并保存后，才能启用自动采集。</p>}
    {changed && <>
      <p className="app-note">保存前，手动和自动采集仍使用原设置。</p>
      <div className="app-actions">
        <button className="app-btn" disabled={busy} onClick={() => setDraft(null)}>取消</button>
        <button className="app-btn primary" disabled={busy || intervalMinutes < 5} onClick={async () => { if (await onSave(draft)) setDraft(null); }}>保存设置</button>
      </div>
    </>}
  </section>;
}

function LoginQr({ version }) {
  const [attempt, setAttempt] = useState(0);
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let stopped = false, image;
    setSrc(''); setError('');
    fetchBlobUrl(`/api/wechat/browser/qr?ts=${version || 0}&retry=${attempt}`)
      .then(url => {
        if (stopped) URL.revokeObjectURL(url);
        else { image = url; setSrc(url); }
      }).catch(err => { if (!stopped) setError(err.message); });
    return () => { stopped = true; if (image) URL.revokeObjectURL(image); };
  }, [version, attempt]);
  return <div className="app-qr">
    {src ? <img src={src} alt="公众号登录二维码" /> : !error && '正在准备二维码…'}
    <Retry error={error} onRetry={() => setAttempt(n => n + 1)} />
    <p className="app-note">请用微信扫码确认。也可以截图后在微信扫一扫中从相册识别。</p>
  </div>;
}

export function CollectPage({ active, onOpenArticle }) {
  const [state, setState] = useState(null);
  const [runs, setRuns] = useState(null);
  const [hasArticles, setHasArticles] = useState(null);
  const [statusError, setStatusError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
  const statusRequest = useRef(null);
  const detailRequest = useRef(null);
  const live = active && visible;
  const collection = state?.collection;
  const running = collection?.status === 'running';
  const waiting = state?.open && !state.loggedIn;
  const loadStatus = () => {
    if (statusRequest.current) return statusRequest.current;
    const request = api('/wechat/browser/status')
      .then(next => { setState(next); setStatusError(''); return next; })
      .catch(err => { setStatusError(err.message); return null; })
      .finally(() => { if (statusRequest.current === request) statusRequest.current = null; });
    statusRequest.current = request;
    return request;
  };
  const loadDetails = async () => {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    const { signal } = controller;
    const [history, articles] = await Promise.allSettled([
      api('/wechat/sync-runs?limit=4', { signal }),
      api('/wechat/articles?limit=1&pageType=published', { signal }),
    ]);
    if (signal.aborted) return;
    if (history.status === 'fulfilled') setRuns(Array.isArray(history.value) ? history.value : history.value.items || []);
    if (articles.status === 'fulfilled') setHasArticles(articles.value.total > 0);
    setDetailError(history.reason?.message || articles.reason?.message || '');
  };
  const load = async () => {
    setRefreshing(true);
    await Promise.all([loadStatus(), loadDetails()]);
    setRefreshing(false);
  };
  useEffect(() => {
    const sync = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', sync);
    return () => { document.removeEventListener('visibilitychange', sync); detailRequest.current?.abort(); };
  }, []);
  useEffect(() => { if (live) load(); }, [live]);
  useEffect(() => {
    if (!live || busy || !state) return;
    let stopped = false, timer;
    const poll = async () => {
      const next = await loadStatus();
      if (stopped) return;
      // 短的定时任务可能在两次空闲轮询之间就完成了。
      const finished = next?.collection?.finishedAt;
      if (next && next.collection?.status !== 'running' && (running || (finished && finished !== collection?.finishedAt))) {
        await loadDetails();
      }
      if (!stopped) schedule();
    };
    const schedule = () => {
      if (running || waiting) timer = setTimeout(poll, 2000);
      else timer = setTimeout(poll, 30_000);
    };
    schedule();
    return () => { stopped = true; clearTimeout(timer); };
  }, [live, busy, running, waiting, Boolean(state), collection?.finishedAt]);

  const run = async (action, draft) => {
    if (busy || running) return false;
    if (action === 'signout' && !window.confirm('退出公众号采集登录？重新扫码前，自动采集将无法获取新数据。')) return false;
    setBusy(true); setError(''); setMessage('');
    try {
      // 先等正在进行的状态读取结束，避免旧的定时配置覆盖刚刚保存的值。
      if (statusRequest.current) await statusRequest.current;
      if (action === 'schedule') {
        const saved = await api('/wechat/collect/schedule', { method: 'PUT', body: draft });
        setState(current => ({ ...current, automation: saved }));
        setMessage(`已保存，${formatInterval(saved.intervalMinutes)}采集${scopeLabel(saved.days)}`);
      } else if (action === 'collect') {
        // 不传 days，由服务器按已保存的范围执行，首次采集由服务器切换为全部历史。
        const result = await api('/wechat/collect', { method: 'POST', body: { pageType: 'published' } });
        setState(current => ({ ...current, ...result }));
        const next = await loadStatus();
        if (next && next.collection?.status !== 'running') await loadDetails();
      } else {
        const next = await api(`/wechat/browser/${action}`, { method: 'POST' });
        setState(current => ({ ...current, ...next }));
      }
      return true;
    } catch (err) { setError(err.message); return false; }
    finally { setBusy(false); }
  };
  const days = state?.automation?.days;
  const scope = hasArticles === false || days === null || days === 'all' ? '全部历史' : `${days ?? 4} 天`;
  const status = running ? COLLECT_PHASE[collection.phase] || '采集中' : !state?.loggedIn ? '尚未登录公众号'
    : collection?.status === 'partial' ? '部分完成' : collection?.status === 'failed' ? '采集失败' : collection?.status === 'succeeded' ? '采集完成' : '已登录公众号';
  return <Screen>
    <Heading title="采集" refresh={load} loading={refreshing || busy} />
    <Retry error={statusError} onRetry={load} disabled={refreshing || busy} />
    {!state && !statusError && <p className="app-empty">正在读取采集状态…</p>}
    {state && <section className="app-collect-status">
      <h2><i className={running ? 'working' : state.loggedIn && !collection?.error ? 'ready' : ''} />{status}</h2>
      {state.loggedIn ? <>
        <p className="app-note">{running ? `已发现 ${formatCount(collection.items ?? 0)} 篇` : hasArticles === false ? '首次采集会读取全部历史，之后按保存的范围采集。'
          : state.automation?.nextRunAt ? `下次自动采集　${formatWhen(state.automation.nextRunAt)}` : '可随时手动采集已发表文章。'}</p>
        <div className="app-metrics">
          <div className="app-metric"><strong>{formatCount(collection?.saved)}</strong><span>本次已保存</span></div>
          <div className="app-metric"><strong>{running && collection.days !== undefined ? scopeLabel(collection.days) : scope}</strong><span>当前采集范围</span></div>
        </div>
        <button className="app-btn primary" disabled={busy || running} onClick={() => run('collect')}>
          <RotateCw size={17} className={running ? 'spin' : ''} />{running ? '采集中…' : '开始采集'}
        </button>
      </> : <>
        {live && state.qrAvailable && <LoginQr version={state.qrVersion} />}
        <button className="app-btn primary" disabled={busy || running} onClick={() => run(state.open ? 'reload' : 'open')}>
          <QrCode size={18} />{busy ? '请稍候…' : state.open ? '刷新二维码' : '扫码登录'}
        </button>
      </>}
      {collection?.status === 'partial' && <p className="app-note" role="status">{collectionCoverageNote(collection.result || {})}</p>}
      {collection?.error && <Retry error={collection.error} />}
    </section>}
    {state?.loggedIn && state.automation && <Schedule automation={state.automation} busy={busy || running} onSave={draft => run('schedule', draft)} />}
    {message && <p className="app-success" role="status">{message}</p>}
    <Retry error={error} />
    <h2 className="app-section">最近记录</h2>
    <Retry error={detailError} onRetry={loadDetails} />
    {runs ? <RunList runs={runs} onOpenArticle={onOpenArticle} /> : !detailError && <p className="app-note">正在读取记录…</p>}
    {state?.loggedIn && <button className="app-text app-logout" disabled={busy || running} onClick={() => run('signout')}>退出采集登录</button>}
  </Screen>;
}

function RunList({ runs, onOpenArticle }) {
  const [openRun, setOpenRun] = useState('');
  return <div className="app-list">
      {runs.length ? runs.map(run => {
        const changes = Array.isArray(run.changes) ? run.changes : [];
        const open = openRun === run.id;
        const shareNote = collectionCoverageNote(run);
        return <div className="app-run" key={run.id}>
          <button className="app-run-toggle" type="button" aria-expanded={open} onClick={() => setOpenRun(open ? '' : run.id)}>
            <strong>{run.status === 'succeeded' ? '采集完成' : run.status === 'partial' ? '部分完成' : run.status === 'failed' ? '采集失败' : '采集'}</strong>
            <small>{formatWhen(run.capturedAt || run.createdAt)} · 新增 {formatCount(run.insertedCount ?? 0)} · 更新 {formatCount(run.updatedCount ?? 0)}</small>
            <ChevronDown size={17} />
          </button>
          {open ? <div className="app-run-changes">
            {shareNote && <small>{shareNote}</small>}
            {run.analysisTotal ? null : changes.length ? changes.map((change, index) => {
              const line = [change.action === 'inserted' ? '新增' : '更新', ...(change.metrics || []).map(metric => {
                if (metric.conflict) return metric.label + '冲突：' + metric.candidates.join(' / ') + '，未计入合计';
                const from = metric.from == null ? '' : formatCount(metric.from) + ' → ';
                return metric.label + ' ' + from + formatCount(metric.to);
              })].join(' · ');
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
    </div>;
}
