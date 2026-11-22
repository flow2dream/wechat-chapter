import { useEffect, useMemo, useState } from 'react';
import { BookOpenText, Check, Clipboard, Download, ExternalLink, LoaderCircle, Sparkles, TriangleAlert, X } from 'lucide-react';

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    ...options,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(data?.error ?? `请求失败（${response.status}）`);
  return data;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 剪贴板权限被拒时退回选中复制的旧路径，失败返回 false 由界面提示手动复制。
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch { return false; }
  }
}

const TABS = [
  { id: 'wechat', label: '粘贴公众号', icon: Clipboard },
  { id: 'markdown', label: 'Markdown', icon: Download },
  { id: 'platform', label: '多平台', icon: ExternalLink },
];

/**
 * 导出面板：粘贴公众号 HTML、下载 Markdown、生成小红书/头条/知乎文案。
 * 只做格式转换与复制，发布仍由用户自己完成。
 */
export function ExportPanel({ article, onClose, notify }) {
  const [tab, setTab] = useState('wechat');
  const [wechat, setWechat] = useState(null);
  const [wechatError, setWechatError] = useState('');
  const [platforms, setPlatforms] = useState([]);
  const [platform, setPlatform] = useState('xiaohongshu');
  const [adapted, setAdapted] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');

  useEffect(() => {
    let cancelled = false;
    api('/export/platforms').then(result => {
      if (cancelled) return;
      const list = Array.isArray(result?.platforms) ? result.platforms : [];
      setPlatforms(list);
      if (list.length && !list.some(item => item.id === platform)) setPlatform(list[0].id);
    }).catch(() => {});
    return () => { cancelled = true; };
    // 只在挂载时取一次平台清单
  }, []);

  const loadWechat = async () => {
    setBusy(true); setError(''); setWechatError('');
    try {
      const result = await api(`/articles/${article.id}/export/wechat-html`);
      setWechat(result);
      if (!result.ok) setWechatError(result.error ?? '导出校验未通过');
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  const loadPlatform = async id => {
    setBusy(true); setError('');
    try { setAdapted(await api(`/articles/${article.id}/export/platform?platform=${encodeURIComponent(id)}`)); }
    catch (err) { setError(err.message); setAdapted(null); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    if (tab === 'wechat' && !wechat) loadWechat();
    if (tab === 'platform' && platform) loadPlatform(platform);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, platform]);

  const copy = async (label, text) => {
    const ok = await copyText(text);
    setCopied(ok ? label : '');
    if (ok) { notify?.(`${label}已复制到剪贴板`); setTimeout(() => setCopied(''), 2400); }
    else notify?.('复制失败，请手动选中文本复制', 'error');
  };

  const problems = useMemo(() => wechat?.integrity?.problems ?? [], [wechat]);

  return <div className="modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="studio-modal export-modal" role="dialog" aria-modal="true" aria-label="导出文章">
      <header className="editor-top">
        <div><span className="eyebrow">EXPORT</span><strong>导出与分发</strong></div>
        <button className="icon-button" aria-label="关闭导出面板" onClick={onClose}><X size={17} /></button>
      </header>
      <div className="export-tabs" role="tablist" aria-label="导出方式">
        {TABS.map(item => {
          const Icon = item.icon;
          return <button key={item.id} role="tab" aria-selected={tab === item.id} className={`export-tab ${tab === item.id ? 'is-active' : ''}`} onClick={() => setTab(item.id)}>
            <Icon size={15} />{item.label}
          </button>;
        })}
      </div>
      <div className="export-body">
        {error && <p className="inline-error" role="alert">{error}</p>}
        {busy && <p className="export-loading"><LoaderCircle size={15} className="spin" />正在准备导出内容…</p>}

        {tab === 'wechat' && !busy && <>
          <p className="export-hint">把这段 HTML 直接粘贴进公众号编辑器，排版会保留。微信只显示微信图床（qpic.cn）的图片，外链图片会被过滤。</p>
          {wechatError && <p className="inline-error" role="alert">{wechatError}</p>}
          {problems.length > 0 && <ul className="export-problems">{problems.map((item, index) => <li key={index} className={item.level === 'error' ? 'is-error' : 'is-warning'}>
            <TriangleAlert size={14} /><span>{item.message}</span>
          </li>)}</ul>}
          {wechat?.ok && <>
            <div className="export-actions">
              <button className="button primary-button" onClick={() => copy('公众号 HTML', wechat.html)}>{copied === '公众号 HTML' ? <Check size={14} /> : <Clipboard size={14} />}{copied === '公众号 HTML' ? '已复制' : '复制 HTML'}</button>
              <button className="button secondary-button" onClick={() => copy('纯文本', String(article.content ?? ''))}><BookOpenText size={14} />复制正文 Markdown</button>
              <button className="button secondary-button" onClick={loadWechat}><Sparkles size={14} />重新校验</button>
            </div>
            {wechat.warning && <p className="export-warning"><TriangleAlert size={14} />{wechat.warning}</p>}
            <pre className="export-code" aria-label="公众号 HTML 预览">{wechat.html}</pre>
          </>}
        </>}

        {tab === 'markdown' && !busy && <>
          <p className="export-hint">导出为 .md 文件，带标题、摘要、作者与导出时间；可用于备份、投稿或导入其他工具。</p>
          <div className="export-actions">
            <a className="button primary-button" href={`/api/articles/${article.id}/export/markdown`} download><Download size={14} />下载 Markdown 文件</a>
            <button className="button secondary-button" onClick={() => copy('正文 Markdown', String(article.content ?? ''))}>{copied === '正文 Markdown' ? <Check size={14} /> : <Clipboard size={14} />}{copied === '正文 Markdown' ? '已复制' : '复制正文'}</button>
          </div>
        </>}

        {tab === 'platform' && <>
          <p className="export-hint">按平台规则调整标题长度、分段与话题标签，内容不改写。复制后自行粘贴发布。</p>
          <div className="export-platform-picker">{platforms.map(item => <button key={item.id} className={`export-platform ${platform === item.id ? 'is-active' : ''}`} onClick={() => setPlatform(item.id)}>{item.name}</button>)}</div>
          {!busy && adapted && <>
            <div className="export-adapted">
              <label className="form-field"><span>标题 · {adapted.title.length} 字</span><input readOnly value={adapted.title} /></label>
              <p className="export-note">{adapted.note}</p>
              <label className="form-field"><span>正文 · {adapted.length} 字</span><textarea readOnly className="export-adapted-body" value={adapted.body} /></label>
            </div>
            <div className="export-actions">
              <button className="button primary-button" onClick={() => copy(`${adapted.platformName}文案`, `${adapted.title}\n\n${adapted.body}`)}>{copied === `${adapted.platformName}文案` ? <Check size={14} /> : <Clipboard size={14} />}{copied === `${adapted.platformName}文案` ? '已复制' : '复制标题与正文'}</button>
            </div>
          </>}
        </>}
      </div>
    </section>
  </div>;
}
