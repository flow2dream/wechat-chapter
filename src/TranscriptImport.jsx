import { useState } from 'react';
import { FileUp, LoaderCircle, Upload, X } from 'lucide-react';

const SAMPLE = `1
00:00:01,000 --> 00:00:04,200
今天想聊一个我们踩过的坑：客户端启动慢

2
00:00:04,800 --> 00:00:09,500
我们的冷启动一开始是三秒二，用户投诉集中在低端机

3
00:00:09,600 --> 00:00:14,000
第一件事是测基线，把启动拆成主进程、渲染和首屏三段`;

/**
 * 字幕 / 讲稿导入：粘贴 SRT、WebVTT 或纯文本口述稿，整理成文章库草稿。
 * 不做本地音视频转写——转写产物由用户提供，这里只负责结构化整理。
 */
export function TranscriptImport({ onClose, onImported, notify }) {
  const [source, setSource] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (!source.trim()) { setError('请粘贴字幕或讲稿内容'); return; }
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/import/transcript', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source, title }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? '导入失败');
      notify?.(`已导入${data.import?.kind === 'subtitle' ? '字幕' : '讲稿'}：${data.article?.title ?? ''}`);
      onImported?.(data.article);
      onClose();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  const pickFile = async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setError('文件超过 2MB，请分段导入'); event.target.value = ''; return; }
    try {
      const text = await file.text();
      setSource(text);
      if (!title.trim()) setTitle(file.name.replace(/\.(srt|vtt|txt|md)$/i, '').slice(0, 64));
      setError('');
    } catch { setError('读取文件失败'); }
    finally { event.target.value = ''; }
  };

  return <div className="modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section className="studio-modal transcript-modal" role="dialog" aria-modal="true" aria-label="导入字幕或讲稿">
      <header className="editor-top">
        <div><span className="eyebrow">TRANSCRIPT</span><strong>字幕 / 讲稿转文章</strong></div>
        <button className="icon-button" aria-label="关闭导入" disabled={busy} onClick={onClose}><X size={17} /></button>
      </header>
      <div className="transcript-body">
        <p className="export-hint">粘贴 SRT、WebVTT 字幕或纯文本讲稿。会剥掉时间轴、按停顿分段、自动生成标题与摘要，存成文章库草稿；后续仍可编辑、配图与发布。不做音视频转写，请先自行导出字幕或转写文本。</p>
        <label className="form-field"><span>标题（可选，留空自动生成）</span><input value={title} maxLength={64} disabled={busy} onChange={event => setTitle(event.target.value)} placeholder="留空则从内容里取第一句" /></label>
        <label className="form-field"><span>字幕或讲稿内容</span><textarea className="transcript-input" value={source} disabled={busy} onChange={event => setSource(event.target.value)} placeholder={'1\n00:00:01,000 --> 00:00:04,200\n第一句字幕\n\n或者直接粘贴一段口述文字'} /></label>
        <div className="transcript-actions">
          <label className="button secondary-button"><FileUp size={14} />选择文件（.srt / .vtt / .txt）<input type="file" accept=".srt,.vtt,.txt,.md,text/plain" hidden disabled={busy} onChange={pickFile} /></label>
          <button type="button" className="button secondary-button" disabled={busy} onClick={() => { setSource(SAMPLE); setTitle(''); }}>填入示例</button>
          <span className="transcript-count">{source.length.toLocaleString()} 字符</span>
        </div>
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>
      <footer className="editor-footer">
        <span>导入后是普通草稿：不会自动创建公众号草稿，也不会发布。</span>
        <div>
          <button className="button secondary-button" disabled={busy} onClick={onClose}>取消</button>
          <button className="button primary-button" disabled={busy || !source.trim()} onClick={submit}>{busy ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />}{busy ? '导入中…' : '导入为文章草稿'}</button>
        </div>
      </footer>
    </section>
  </div>;
}
