import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRightFromSquare, BookOpenText, ChevronRight, CircleHelp, Download, LoaderCircle, RefreshCw, Search, X } from 'lucide-react';
import { api } from './lib/web-api.js';
import { formatDate } from './lib/format-date.js';
import { useReadRequest } from './lib/read-request.js';
import { coreFields, metricColumn, metricLabels, metricTrend } from './wechat-metrics.js';

const number = value => value?.toLocaleString('zh-CN') ?? '—';
const metricKey = item => [item.name, item.unit, item.period].join('|');

function MetricCell({ item, field, label }) {
  const other = field === 'likes' ? 'likers' : field === 'likers' ? 'likes' : null;
  const fallback = other && item[field] == null && item[other] != null;
  if (fallback) { field = other; label = metricLabels[other]; }
  const old = item.historical?.includes(field);
  const measured = formatDate(item.measuredAt?.[field]);
  return <span className="data-article-number" data-label={label} title={measured ? label + ' · ' + measured : label}>
    {number(item[field])}{fallback && (field === 'likers' ? ' 人' : ' 次')}{old && <small className="metric-old">历史</small>}
  </span>;
}

export function ArticlesPage({ externalQuery, onQueryChange, busy, refreshKey, onOpenArticle, onNavigate, onRefreshApp, notify, active = true }) {
  const PAGE_SIZE = 20;
  const [keyword, setKeyword] = useState(externalQuery ?? '');
  const [applied, setApplied] = useState((externalQuery ?? '').trim());
  const [sort, setSort] = useState('published');
  const [incomplete, setIncomplete] = useState(false);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState({ items: [], total: 0, summary: null });
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const request = useReadRequest();
  const busyRef = useRef(Boolean(busy));

  useEffect(() => { setKeyword(externalQuery ?? ''); }, [externalQuery]);
  useEffect(() => {
    // 初次挂载和仅改变首尾空格时不要排队重置页码，避免覆盖用户刚完成的翻页。
    const next = keyword.trim();
    if (next === applied) return;
    const timer = window.setTimeout(() => {
      setApplied(next);
      setPage(1);
      onQueryChange?.(next);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword, applied, onQueryChange]);

  const loadArticles = async ({ silent = false } = {}) => {
    const task = request.start(silent);
    if (!task) return;
    if (!silent) { setLoading(true); setLoadError(''); }
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE), sort, pageType: 'published' });
    if (incomplete) params.set('incomplete', '1');
    if (applied) params.set('q', applied);
    try {
      const data = await api(`/wechat/articles?${params.toString()}`, { signal: task.signal });
      if (task.signal.aborted) return;
      const lastPage = Math.max(1, Math.ceil((data.total ?? 0) / PAGE_SIZE));
      if (page > lastPage) { setPage(lastPage); return; }
      setResult({ items: data.items ?? [], total: data.total ?? 0, summary: data.summary ?? null });
      setLoadError('');
      return true;
    } catch (loadErrorValue) {
      if (task.signal.aborted) return;
      if (!silent) {
        setResult({ items: [], total: 0, summary: null });
        setLoadError(loadErrorValue.message);
      }
    } finally {
      if (task.finish() && !silent) setLoading(false);
    }
  };

  useEffect(() => {
    if (!active) return;
    loadArticles();
    return request.cancel;
  }, [active, applied, incomplete, sort, page, refreshKey, request]);
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || busy) return;
      loadArticles({ silent: true });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [applied, incomplete, sort, page, busy, active]);
  useEffect(() => {
    const wasBusy = busyRef.current;
    busyRef.current = Boolean(busy);
    if (active && wasBusy && !busy) loadArticles({ silent: true });
  }, [active, busy]);

  const totalPages = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageNumbers = totalPages <= 7 ? Array.from({ length: totalPages }, (_, index) => index + 1)
    : [...new Set([1, totalPages, ...Array.from({ length: 3 }, (_, index) => Math.max(2, Math.min(currentPage - 1, totalPages - 3)) + index)])].sort((a, b) => a - b);
  const summary = result.summary;
  const byReaders = sort === 'readers';
  const column = byReaders ? '阅读人数' : '阅读次数';
  const likes = ['likes','likers'].includes(sort) ? { field:sort, label:metricLabels[sort], ...summary?.[sort] }
    : metricColumn(summary, 'likes', 'likers');
  const historical = field => summary?.historical?.[field] ? '（含 ' + summary.historical[field] + ' 篇历史值）' : '';
  const refresh = async () => {
    if (!await loadArticles()) return;
    try { await onRefreshApp?.(); notify?.('文章列表已刷新'); }
    catch (error) { notify?.(error.message, 'error'); }
  };

  return <div className="wechat-page articles-page">
    {summary && summary.articles > 0 && <div className="article-summary-inline articles-summary-bar" aria-label="本筛选汇总">
      <span>{summary.articles} 篇</span><span>阅读次数 {number(summary.reads?.value)}{historical('reads')}</span>
      <span title="按篇相加，未跨文章去重">各篇阅读人数合计 {number(summary.readers?.value)}{historical('readers')}</span>
      <span>{likes.label} {number(likes.value)}{historical(likes.field)}</span>
      {summary.likes?.coverage > 0 && summary.likers?.coverage > 0 && <span>{likes.field === 'likes'
        ? '点赞人数 ' + number(summary.likers.value) + historical('likers')
        : '点赞次数 ' + number(summary.likes.value) + historical('likes')}</span>}
      <span title="按篇合计分享箭头旁的数字">分享 {number(summary.shares?.value)}{historical('shares')}</span>
      {summary.undated > 0 && <span className="collection-gap">{summary.undated} 篇发布时间待确认，暂按首次采集时间排序</span>}
    </div>}
    <section className="wechat-content-section">
      <div className="article-toolbar"><label className="inline-search"><Search size={15} /><input id="article-search" aria-label="搜索已采集文章" placeholder="搜索标题、摘要或作者" value={keyword} onChange={event => setKeyword(event.target.value)} /></label><select className="sort-select" aria-label="文章排序" value={sort} onChange={event => { setPage(1); setSort(event.target.value); }}><option value="published">按发布时间排序</option><option value="firstSeen">按首次采集排序</option><option value="captured">按最近采集排序</option><option value="likers">按点赞人数排序</option><option value="likes">按点赞次数排序</option><option value="shares">按分享排序</option><option value="reads">按阅读次数排序</option><option value="readers">按阅读人数排序</option></select>
        <label className="article-incomplete"><input type="checkbox" checked={incomplete} onChange={e => { setPage(1); setIncomplete(e.target.checked); }} />仅看待补采{summary?.incomplete > 0 && ' (' + summary.incomplete + ')'}</label>
        <div className="wechat-toolbar-actions collection-toolbar"><button className="button secondary-button" onClick={refresh} disabled={busy || loading}><RefreshCw size={14} />刷新</button><button className="button secondary-button" onClick={() => onNavigate?.('sync')}><Download size={14} />去采集</button></div></div>
      {loadError && <p className="article-page-note" role="alert">文章加载失败：{loadError}</p>}
      {loading ? <div className="empty-state"><div className="empty-icon"><LoaderCircle size={19} className="spin" /></div><strong>正在读取文章…</strong></div> : result.items.length ? <>
        <div className="data-article-table" role="table" aria-label="文章列表">
          <div className="data-article-head" role="row">
            <span role="columnheader">文章</span>
            <span role="columnheader">{column}</span>
            <span role="columnheader">{likes.label}</span>
            <span role="columnheader">分享</span>
            <span role="columnheader">发布时间</span>
            <span aria-hidden="true" />
          </div>
          <div className="data-article-body" role="rowgroup">
            {result.items.map(item => <button className="data-article-row" role="row" key={item.id} onClick={() => onOpenArticle(item.id)}>
              <span className="data-article-title"><strong>{item.title || '无标题'}</strong>
                <small>{item.author || '公众号'} · {item.publishedAt ? '采集于 ' + formatDate(item.lastSeenAt) : '首次采集 ' + formatDate(item.firstSeenAt)}
                  {['favorites', 'favoriters'].filter(id => item[id] != null).map(id => ' · ' + metricLabels[id] + ' ' + number(item[id]) + (item.historical?.includes(id) ? '（历史）' : ''))}
                  {item.recommenders != null && ' · 在看 ' + number(item.recommenders) + (item.historical?.includes('recommenders') ? '（历史）' : '')}
                  {item.commenters != null && ' · 留言 ' + number(item.commenters) + (item.historical?.includes('commenters') ? '（历史）' : '')}
                </small>
                {item[byReaders ? 'reads' : 'readers'] != null && <small>
                  {byReaders ? '阅读次数 ' : '阅读人数 '}{number(item[byReaders ? 'reads' : 'readers'])}
                  {item.historical?.includes(byReaders ? 'reads' : 'readers') && '（历史）'}
                </small>}
                {item.post30d && <small>发后 30 天内 · 截至 {item.post30d.through} · 阅读 {number(item.post30d.readers)} 人 · 收藏 {number(item.post30d.favoriters)} 人</small>}
                {item.missing?.length > 0 && <small className="collection-gap">待补采 · {item.missing.map(key => coreFields[key]).join('、')}</small>}
              </span>
              <MetricCell item={item} field={byReaders ? 'readers' : 'reads'} label={column}/>
              <MetricCell item={item} field={likes.field} label={likes.label}/>
              <MetricCell item={item} field="shares" label="分享"/>
              <span className="data-article-date" data-label="发布">{item.publishedAt ? formatDate(item.publishedAt) : '待确认'}</span>
              <ChevronRight size={15} aria-hidden="true" />
            </button>)}
          </div>
        </div>
        {result.total > PAGE_SIZE && <nav className="content-pagination" aria-label="文章分页"><span aria-live="polite">共 {result.total} 篇 · 第 {currentPage} / {totalPages} 页</span><div className="pagination-controls"><button className="button secondary-button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>上一页</button>{pageNumbers.map((item, index) => <React.Fragment key={item}>{index > 0 && item - pageNumbers[index - 1] > 1 && <span className="pagination-ellipsis" aria-hidden="true">…</span>}<button className={`button pagination-number ${item === currentPage ? 'is-current' : ''}`} aria-current={item === currentPage ? 'page' : undefined} onClick={() => setPage(item)}>{item}</button></React.Fragment>)}<button className="button secondary-button" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>下一页</button></div></nav>}
      </> : <div className="empty-state"><div className="empty-icon"><BookOpenText size={18} /></div><strong>{incomplete ? '没有待补采的文章' : applied ? '没有匹配的文章' : '还没有采集的文章'}</strong><span>{incomplete ? '取消筛选可查看全部文章。' : applied ? '试试其他关键词。' : '去「数据采集」拉取公众号文章，或导入后台导出的 CSV/XLSX。'}</span>{!applied && !incomplete && <button className="button primary-button" onClick={() => onNavigate?.('sync')}><Download size={14} />去数据采集</button>}</div>}
    </section>
  </div>;
}

export function ArticleDetailDrawer({ articleId, refreshKey, onClose, onOpenArticle }) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [metric, setMetric] = useState('reads');
  const request = useReadRequest();
  const loadDetail = async ({ silent = false } = {}) => {
    const task = request.start(silent);
    if (!task) return;
    if (!silent) { setLoading(true); setError(''); setDetail(null); }
    try {
      const data = await api(`/wechat/articles/${encodeURIComponent(articleId)}?historyLimit=120`, { signal: task.signal });
      if (task.signal.aborted) return;
      setDetail(data);
      setError('');
    } catch (err) {
      if (task.signal.aborted) return;
      if (!silent) setError(err.message);
    } finally {
      if (task.finish() && !silent) setLoading(false);
    }
  };
  useEffect(() => { setMetric('reads'); loadDetail(); return request.cancel; }, [articleId, request]);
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
  const metrics = detail?.metrics ?? [];
  const history = detail?.history ?? [];
  const fields = ['reads', 'readers', 'shares', 'likes', 'likers', 'recommenders', 'commenters', 'favorites', 'favoriters']
    .filter(field => ['reads', 'readers', 'shares'].includes(field) || article?.[field] != null || history.some(point => point[field] != null));
  const label = field => field === 'reads' ? '阅读次数' : metricLabels[field];
  const articleUrl = article?.url && (() => { try { const url = new URL(article.url); return url.pathname === '/' ? '' : article.url; } catch { return ''; } })();
  return <div className="drawer-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><aside className="workflow-drawer article-detail-drawer">
    <div className="drawer-heading"><div><h2>{article?.title || '文章详情'}</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={17} /></button></div>
    {loading ? <div className="empty-state"><div className="empty-icon"><LoaderCircle size={19} className="spin" /></div><strong>正在读取文章…</strong></div> : error ? <div className="wechat-error" role="alert"><CircleHelp size={15} /><span>{error}</span></div> : detail && <>
      <div className="article-detail-meta"><span>{article.author || '公众号'}</span><i />{article.publishedAt ? <span>发布于 {formatDate(article.publishedAt)}</span> : <span>发布时间待确认 · 首次采集 {formatDate(article.firstSeenAt)}</span>}<i /><span>采集于 {formatDate(article.lastSeenAt)}</span></div>
      {article.summary && <p className="article-detail-summary">{article.summary}</p>}
      <div className="article-detail-actions">{articleUrl && <button className="button secondary-button" onClick={() => onOpenArticle ? onOpenArticle(articleUrl) : window.open(articleUrl, '_blank', 'noopener')}><ArrowUpRightFromSquare size={14} />查看原文</button>}</div>
      <div className="article-detail-stats">{fields.map(field => <div key={field}><span>{label(field)}</span><strong>{number(article[field])}</strong>
        {article.historical?.includes(field) && <small className="collection-gap">历史值 · {formatDate(article.measuredAt[field])}</small>}
      </div>)}</div>
      {article.post30d && <p className="settings-data-note">单篇分析 · 发表后 30 天内，截至 {article.post30d.through} · 阅读 {number(article.post30d.readers)} 人，收藏 {number(article.post30d.favoriters)} 人</p>}
      {history.length > 1 && <section className="article-history-chart">
        <div className="article-history-head"><strong>指标历史</strong><div className="segmented small">
          {fields.map(field => <button key={field} className={metric === field ? 'selected' : ''} onClick={() => setMetric(field)}>{label(field)}</button>)}
        </div></div>
        <MiniTrend snapshots={detail.snapshots} metric={metric} />
      </section>}
      <section className="article-detail-section">
        <div className="section-heading"><div><h2>全部采集指标</h2></div><span className="count-label">{metrics.length} 项</span></div>
        {metrics.length ? <div className="wechat-metrics-grid">{metrics.map(item => <div className="wechat-metric-cell" key={metricKey(item)}>
          <span title={item.name}>{item.name}{item.period?.startsWith('post30d:') ? ' · 发后 30 天内，截至 ' + item.period.slice(8) : item.period === 'unknown' ? ' · 周期未明' : item.period ? ` · ${item.period}` : ''}</span>
          <strong>{item.conflict ? `冲突：${item.candidates.join(' / ')}` : number(item.value)}{item.unit && item.unit !== 'count' ? ` ${item.unit}` : ''}</strong>
          {item.measuredAt && <span>{formatDate(item.measuredAt)}</span>}
        </div>)}</div> : <p className="content-sort-note">这次采集没有读取到统计指标。</p>}
      </section>
      <section className="article-detail-section">
        <div className="section-heading"><div><h2>采集快照</h2></div><span className="count-label">{history.length} 次</span></div>
        {history.length ? <div className="snapshot-table">{[...history].reverse().map((values, index) => <div className="snapshot-table-row" key={`${values.capturedAt}-${index}`}>
          <time>{formatDate(values.capturedAt)}</time>
          {fields.map(field => <span key={field}>{label(field)} {number(values[field])}</span>)}
        </div>)}</div> : <p className="content-sort-note">暂无快照。</p>}
      </section>
    </>}
  </aside></div>;
}

function MiniTrend({ snapshots, metric }) {
  const values = metricTrend(snapshots ?? [], metric);
  if (values.length < 2) return <p className="content-sort-note">至少需要两次采集才能画出趋势。</p>;
  const width = 560; const height = 160; const left = 46; const right = 12; const top = 16; const bottom = 26;
  const max = Math.max(1, ...values.map(point => point.value)) * 1.1;
  const minTime = values[0].time; const maxTime = values.at(-1).time || minTime + 1;
  const x = point => left + (point.time - minTime) / Math.max(1, maxTime - minTime) * (width - left - right);
  const y = point => height - bottom - point.value / max * (height - top - bottom);
  const path = values.map((point, index) => `${index ? 'L' : 'M'}${x(point).toFixed(1)},${y(point).toFixed(1)}`).join(' ');
  return <div className="mini-trend"><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="指标趋势"><defs><linearGradient id="mini-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#1f2de6" stopOpacity=".18" /><stop offset="100%" stopColor="#1f2de6" stopOpacity="0" /></linearGradient></defs>{[0, 1, 2].map(index => { const value = max * index / 2; const yy = height - bottom - value / max * (height - top - bottom); return <g key={index}><line x1={left} x2={width - right} y1={yy} y2={yy} className="chart-gridline" /><text x={left - 8} y={yy + 4} textAnchor="end">{Math.round(value).toLocaleString('zh-CN')}</text></g>; })}<path d={`${path} L${x(values.at(-1))},${height - bottom} L${x(values[0])},${height - bottom} Z`} fill="url(#mini-fill)" /><path d={path} className="chart-line" />{values.map((point, index) => <circle key={`${point.time}-${index}`} cx={x(point)} cy={y(point)} r="3" className="chart-point"><title>{formatDate(point.time)}：{point.value.toLocaleString('zh-CN')}</title></circle>)}</svg></div>;
}
