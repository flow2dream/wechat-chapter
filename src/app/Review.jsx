import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, ImagePlus, Check } from 'lucide-react';
import { useReadRequest } from '../lib/read-request.js';
import { resolveApiUrl } from '../lib/api-base.js';
import { api, appFetch, formatWhen, Markdown, Heading, BackBar, Retry, Screen } from './ui.jsx';

const statuses = [['pending', '待审核'], ['uploaded', '已入库'], ['rejected', '已拒绝']];
const coverId = item => item.mediaId || item.localId;

function CoverPreview({ item }) {
  const [failed, setFailed] = useState('');
  const path = [item.localUrl, item.url].find(url => /^\/api\/media\/[^/?#]+\/file$/.test(url));
  if (!path || failed === path) return <span className="app-cover-fallback">无预览</span>;
  return <img loading="lazy" src={resolveApiUrl(path)} alt="" onError={() => setFailed(path)} />;
}

function mergeCovers(first, rest) {
  const seen = new Set();
  return [...first, ...rest].filter(item => {
    const keys = [item.id, item.mediaId, item.localId].filter(Boolean);
    if (!coverId(item) || keys.some(key => seen.has(key))) return false;
    keys.forEach(key => seen.add(key));
    return true;
  });
}

function ReviewDetail({ item, onBack, onImage, onDone, onRefresh }) {
  const [selected, setSelected] = useState(item);
  const [covers, setCovers] = useState([]);
  const [cover, setCover] = useState(item.article?.cover || '');
  const [coverError, setCoverError] = useState('');
  const [coverAttempt, setCoverAttempt] = useState(0);
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [action, setAction] = useState('');
  const busy = Boolean(action);
  const pending = selected.status === 'pending';
  const path = `/wechat/submissions/${encodeURIComponent(selected.id)}`;
  const picker = useRef(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const reload = async () => {
    setAction('refresh');
    try {
      const next = await api(path);
      setSelected(next); setCover(next.article?.cover || ''); setError('');
      setRejecting(false); setMessage('已重新读取稿件');
    } catch (err) { setError(err.message); }
    finally { setAction(''); }
  };
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    setCoverError('');
    api('/wechat/covers', { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setCovers(current => mergeCovers(current, data.items || []));
    }).catch(err => { if (!controller.signal.aborted) setCoverError(err.message); });
    return () => controller.abort();
  }, [pending, coverAttempt]);

  const upload = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busy) return;
    setMessage('');
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 8 * 1024 * 1024) {
      setError('请选择不超过 8 MB 的 JPG 或 PNG 图片');
      return;
    }
    setAction('upload'); setError('');
    try {
      const response = await appFetch(`/api/wechat/cover?name=${encodeURIComponent(file.name || '封面')}`, {
        method: 'POST', headers: { 'Content-Type': file.type }, body: file,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !coverId(result)) throw new Error(result.error || '封面上传失败');
      setCovers(current => mergeCovers([result], current));
      setCover(coverId(result));
      setMessage(result.warning || '已上传并选中封面');
    } catch (err) { setError(err.message); }
    finally { setAction(''); }
  };

  const submit = async name => {
    if (busy) return;
    if (name === 'reopen') {
      const effect = selected.status === 'uploaded' && selected.mediaId
        ? '这会尝试删除公众号草稿箱里的对应微信草稿。'
        : selected.status === 'rejected' ? '原拒绝说明将被清空。' : '';
      if (!window.confirm(`将《${selected.article?.title || '无标题'}》退回待审核？${effect}`)) return;
    }
    setAction(name); setMessage(''); setError('');
    try {
      let expectedUpdatedAt = selected.updatedAt;
      if (name === 'approve' && cover !== selected.article?.cover) {
        const saved = await api(path, { method: 'PATCH', body: { cover, expectedUpdatedAt } });
        if (!mounted.current) return;
        setSelected(saved.submission);
        expectedUpdatedAt = saved.submission.updatedAt;
      }
      const body = name === 'approve' ? { expectedUpdatedAt } : name === 'reject' ? { note } : {};
      const result = await api(`${path}/${name}`, { method: 'POST', body });
      const text = name === 'approve' ? '已通过，已写入公众号草稿箱' : name === 'reject' ? '已拒绝稿件'
        : result.draftDeleted ? '已退回待审核，微信草稿已删除' : '已退回待审核';
      if (mounted.current) onDone(text, result.draftDeleteError);
      else onRefresh();
    } catch (err) { setError(err.message); }
    finally { setAction(''); }
  };
  return <Screen header={<BackBar title={statuses.find(([id]) => id === selected.status)?.[1]} onBack={onBack} disabled={busy} />}
    dock={<div className="app-review-tools">
      {message && <p className="app-success" role="status">{message}</p>}
      {error && <div className="app-error" role="alert"><span>{error}</span><button className="app-text" disabled={busy} onClick={reload}>刷新投稿</button></div>}
      {rejecting && <label className="app-field">拒绝说明（选填）
        <textarea autoFocus value={note} rows={2} maxLength={500} onChange={e => setNote(e.target.value)} placeholder="给下一次修改留个建议" />
      </label>}
      <div className="app-dock">
        {!pending ? <button className="app-btn" disabled={busy} onClick={() => submit('reopen')}>退回待审核</button> : rejecting ? <>
          <button className="app-btn" disabled={busy} onClick={() => setRejecting(false)}>取消</button>
          <button className="app-btn danger" disabled={busy} onClick={() => submit('reject')}>确认拒绝</button>
        </> : <>
          <button className="app-btn" disabled={busy} onClick={() => setRejecting(true)}>拒绝</button>
          <button className="app-btn primary" disabled={busy} onClick={() => cover ? submit('approve') : picker.current?.scrollIntoView({ block: 'start' })}>
            {action === 'approve' ? '写入中…' : cover ? '通过并写入草稿箱' : '选择封面'}
          </button>
        </>}
      </div>
    </div>}>
    <h1 className="app-story-title">{selected.article?.title || '无标题'}</h1>
    <p className="app-note">{selected.article?.author || '未署名'} · {formatWhen(selected.createdAt)}</p>
    {selected.reviewNote && <p className="app-aside">拒绝说明　{selected.reviewNote}</p>}
    {selected.lastError && <Retry error={selected.lastError} />}
    {selected.rationale && <details className="app-fold">
      <summary>写稿理由</summary><Markdown text={selected.rationale} onImage={onImage} />
    </details>}
    <Markdown text={selected.article?.content} onImage={onImage} empty="没有正文" />
    {pending && <section ref={picker} className="app-section">
      <h2>封面</h2>
      <p className="app-note">{cover ? '已选封面，点选其他图片可更换。' : '通过前请选择一张封面。'}支持 JPG、PNG，最大 8 MB。</p>
      <Retry error={coverError} onRetry={() => setCoverAttempt(n => n + 1)} />
      <div className="app-covers">
        <label className="app-cover app-cover-add"><ImagePlus size={21} />{action === 'upload' ? '上传中…' : '上传封面'}
          <input aria-label="上传封面" type="file" accept="image/png,image/jpeg" disabled={busy} onChange={upload} />
        </label>
        {covers.map(item => {
          const checked = [item.mediaId, item.localId].includes(cover) && Boolean(cover);
          return <button key={coverId(item)} disabled={busy} className="app-cover" aria-pressed={checked} onClick={() => setCover(coverId(item))}>
            <CoverPreview item={item} />{checked && <Check size={18} />}<span>{item.name || '封面'}</span>
          </button>;
        })}
      </div>
    </section>}
  </Screen>;
}

export function ReviewPage({ active, onPending, status, setStatus, openedId, onOpen, onBack, onImage }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const request = useReadRequest();
  const scroll = useRef(null);
  const refresh = () => setAttempt(n => n + 1);
  useEffect(() => { scroll.current.scrollTop = 0; setResult(null); }, [status]);
  useEffect(() => {
    if (!active || openedId) return;
    const task = request.start();
    setLoading(true); setError('');
    api(`/wechat/submissions?status=${status}&limit=200`, { signal: task.signal }).then(next => {
      if (task.signal.aborted) return;
      setData({ ...next, status });
      onPending(next.counts?.pending ?? 0);
    }).catch(err => { if (!task.signal.aborted) setError(err.message); })
      .finally(() => { if (task.finish()) setLoading(false); });
    return request.cancel;
  }, [active, openedId, status, attempt, onPending, request]);
  const items = data?.status === status ? data.items || [] : [];
  const selected = items.find(item => item.id === openedId) || (result?.item.id === openedId ? result.item : null);
  const done = (text, warning) => {
    setResult({ text, warning, item: selected });
    setData(current => ({ ...current, items: current.items.filter(item => item.id !== openedId) }));
    scroll.current.scrollTop = 0;
    onBack();
  };
  return <>
    <div className="app-screen-scroll" ref={scroll} hidden={Boolean(openedId)}>
      <Heading title="审核" loading={loading} refresh={refresh} />
      <div className="app-segment" role="group" aria-label="审核状态">
        {statuses.map(([id, label]) => <button key={id} aria-label={label} aria-pressed={id === status} onClick={() => setStatus(id)}>
          {label}<small>{data?.counts?.[id] ?? '—'}</small>
        </button>)}
      </div>
      {result && (result.warning ? <Retry error={`${result.text}，但微信草稿删除失败。${result.warning}`} /> : <p className="app-success" role="status">{result.text}</p>)}
      <Retry error={error} onRetry={refresh} />
      <div className="app-list">
        {items.map(item => <button className="app-row" key={item.id} onClick={() => { setResult(null); onOpen(item.id); }}>
          <strong>{item.article?.title || '无标题'}</strong>
          <small>{item.article?.author || '未署名'} · {formatWhen(item.createdAt)}</small><ChevronRight size={18} />
        </button>)}
        {!items.length && !error && <p className="app-empty">{loading ? '正在读取稿件…' : '暂无' + statuses.find(([id]) => id === status)[1] + '稿件'}</p>}
        {items.length < data?.counts?.[status] && items.length > 0 && <p className="app-note">仅显示最近 {items.length} 篇</p>}
      </div>
    </div>
    {openedId && (selected ? <ReviewDetail key={selected.id} item={selected} onBack={onBack} onImage={onImage} onDone={done}
      onRefresh={refresh} /> : <Screen header={<BackBar title="审核" onBack={onBack} />}><p className="app-note">这篇稿件已不在当前列表中。</p></Screen>)}
  </>;
}
