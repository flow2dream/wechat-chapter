import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, LoaderCircle, Minus, RefreshCw, Sparkles, TrendingUp } from 'lucide-react';

async function api(path) {
  const response = await fetch(`/api${path}`);
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? `请求失败（${response.status}）`);
  return data;
}

function formatTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const GROUPS = [
  { id: 'new', label: '新上榜', icon: Sparkles, tone: 'new' },
  { id: 'rising', label: '排名上升', icon: ArrowUp, tone: 'up' },
  { id: 'falling', label: '排名下降', icon: ArrowDown, tone: 'down' },
  { id: 'steady', label: '持平', icon: Minus, tone: 'flat' },
];

/**
 * 热点趋势：对比最近两次选题研究抓取到的热榜快照。
 * 只在同一平台内比较名次；名次缺失的条目只参与在榜判断。
 */
export function HotTrends({ notify }) {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);

  const load = async () => {
    setBusy(true); setError('');
    try { setReport(await api('/hots/trends')); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  useEffect(() => { load(); }, []);

  const summary = report?.summary;

  return <section className="hot-trends">
    <button className="hot-trends-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="hot-trends-title"><TrendingUp size={15} />热点趋势</span>
      {summary
        ? <span className="hot-trends-summary">新上榜 <strong>{summary.newCount}</strong> · 上升 <strong>{summary.risingCount}</strong> · 下降 <strong>{summary.fallingCount}</strong> · 持平 <strong>{summary.steadyCount}</strong></span>
        : <span className="hot-trends-summary">{busy ? '读取中…' : report?.note ? '暂无可对比数据' : ''}</span>}
      <ChevronDown size={15} className={`hot-trends-chevron ${open ? 'is-open' : ''}`} />
    </button>
    {open && <div className="hot-trends-body">
      {error && <p className="inline-error" role="alert">{error}</p>}
      {busy && <p className="export-loading"><LoaderCircle size={14} className="spin" />正在读取热点快照…</p>}
      {!busy && report && <>
        <div className="hot-trends-meta">
          <span>最新抓取 {formatTime(report.latest?.capturedAt)}</span>
          {report.previous && <span>对比基准 {formatTime(report.previous.capturedAt)}</span>}
          <button className="text-action" disabled={busy} onClick={load}><RefreshCw size={13} />刷新</button>
        </div>
        {!report.groups ? <p className="hot-trends-note">{report.note}</p> : <>
          <p className="hot-trends-note">{report.note}名次只在同一平台内比较；热度值各平台量纲不同，不作横向对比。</p>
          <div className="hot-trends-groups">
            {GROUPS.map(group => {
              const items = report.groups[group.id] ?? [];
              if (!items.length) return null;
              const Icon = group.icon;
              return <div className={`hot-trends-group tone-${group.tone}`} key={group.id}>
                <div className="hot-trends-group-head"><Icon size={13} /><span>{group.label}</span><small>{items.length}</small></div>
                <ul>{items.slice(0, 8).map((item, index) => <li key={`${group.id}-${item.id ?? index}`}>
                  <span className="hot-trends-platform">{item.platform}</span>
                  <span className="hot-trends-item-title">{item.title}</span>
                  {item.previousRank !== null && item.previousRank !== undefined && <span className="hot-trends-rank">#{item.previousRank} → #{item.rank}</span>}
                </li>)}</ul>
                {items.length > 8 && <small className="hot-trends-more">另有 {items.length - 8} 条</small>}
              </div>;
            })}
          </div>
          {!report.groups.new.length && !report.groups.rising.length && !report.groups.falling.length && !report.groups.steady.length && <p className="hot-trends-note">两次抓取没有可对比的条目（可能是平台不同或抓取失败）。</p>}
        </>}
      </>}
    </div>}
  </section>;
}
