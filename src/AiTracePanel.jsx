import { useEffect, useState } from 'react';
import { Check, LoaderCircle, ScanText, TriangleAlert, X } from 'lucide-react';

const LEVEL_LABEL = { low: '低风险', medium: '中等', high: '偏高风险' };

/**
 * AI 痕迹检测面板：对当前编辑器内容做本地启发式检测。
 * 明确标注这是本地特征统计，不代表任何第三方检测器结论。
 */
export function AiTracePanel({ article, onClose, onRefine }) {
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async () => {
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/articles/${article.id}/ai-trace`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: article.title, digest: article.digest, content: article.content }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? '检测失败');
      setResult(data);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  // 打开面板即检测：用户点「AI 痕迹」就是要看结果，不该再点一次「开始检测」。
  useEffect(() => { void run(); }, []);

  return <div className="modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="studio-modal ai-trace-modal" role="dialog" aria-modal="true" aria-label="AI 痕迹检测">
      <header className="editor-top">
        <div><span className="eyebrow">AI TRACE</span><strong>AI 痕迹检测</strong></div>
        <button className="icon-button" aria-label="关闭 AI 痕迹检测" onClick={onClose}><X size={17} /></button>
      </header>
      <div className="ai-trace-body">
        <p className="export-hint">本地统计模板化句式、连接词密度与句长节奏，列出可疑片段供人工改写。不联网、不调用模型，也不代表朱雀等第三方检测器的结果。</p>
        {error && <p className="inline-error" role="alert">{error}</p>}
        {!result && busy && <p className="export-loading"><LoaderCircle size={14} className="spin" />正在检测…</p>}
        {!result && !busy && <button className="button primary-button" onClick={run}><ScanText size={14} />重新检测</button>}
        {result && <>
          <div className={`ai-trace-score is-${result.level}`}>
            <strong>{result.score}</strong>
            <div><span>{LEVEL_LABEL[result.level] ?? result.level}</span><small>{result.summary}</small></div>
          </div>
          <div className="ai-trace-stats">
            <span>正文 {result.stats.chars} 字</span>
            <span>句子 {result.stats.sentences} 句</span>
            {result.stats.avgLength !== null && <span>平均 {Math.round(result.stats.avgLength)} 字/句</span>}
            <span>连接词 {result.stats.connectiveTotal} 处</span>
          </div>
          {result.stats.connectiveCounts?.length > 0 && <p className="ai-trace-note">高频连接词：{result.stats.connectiveCounts.join('、')}</p>}
          {result.hits.length > 0 ? <ul className="ai-trace-hits">{result.hits.map((hit, index) => <li key={index}>
            <span className="ai-trace-rule">{hit.label}</span>
            <code>{hit.excerpt}</code>
          </li>)}</ul> : <p className="ai-trace-clean"><Check size={15} />未检出模板化句式。</p>}
          {result.level !== 'low' && onRefine && <div className="ai-trace-actions">
            <button className="button primary-button" onClick={() => { onClose(); onRefine(); }}><ScanText size={14} />用「去 AI 味」润色一遍</button>
          </div>}
          <div className="ai-trace-actions"><button className="button secondary-button" disabled={busy} onClick={run}>{busy ? <LoaderCircle size={14} className="spin" /> : <TriangleAlert size={14} />}重新检测</button></div>
        </>}
      </div>
    </section>
  </div>;
}
