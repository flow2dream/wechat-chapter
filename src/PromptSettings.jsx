import React, { useEffect, useState } from 'react';

async function request(path, options = {}) {
  const response = await fetch(`/api${path}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, body: options.body ? JSON.stringify(options.body) : undefined });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

export function PromptSettings({ notify }) {
  const [items, setItems] = useState([]);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = items.find(item => item.id === selected) || items[0];
  useEffect(() => { request('/settings/prompts').then(result => { setItems(result); setSelected(result[0]?.id || ''); }).catch(error => setError(error.message)); }, []);
  useEffect(() => { setDraft(current?.text || ''); }, [current?.id, current?.text]);
  async function save() { setBusy(true); setError(''); try { const result = await request(`/settings/prompts/${current.id}`, { method: 'PUT', body: { text: draft } }); setItems(items.map(item => item.id === result.id ? result : item)); notify?.('提示词已保存'); } catch (error) { setError(error.message); } finally { setBusy(false); } }
  async function reset() { setBusy(true); setError(''); try { const result = await request(`/settings/prompts/${current.id}/reset`, { method: 'POST', body: {} }); setItems(items.map(item => item.id === result.id ? result : item)); setDraft(result.text); notify?.('已恢复默认提示词'); } catch (error) { setError(error.message); } finally { setBusy(false); } }
  if (!current) return <section className="settings-section"><h2>AI 工作流提示词</h2><p>正在加载阶段配置…</p></section>;
  return <section className="settings-section prompt-settings" aria-label="AI 工作流提示词">
    <div className="settings-heading"><div><h2>AI 工作流提示词</h2><p>每个阶段独立保存。只允许使用当前阶段声明的变量，不执行代码或模板脚本。</p></div><span className={`account-state ${current.custom ? 'is-connected' : ''}`}><i />{current.custom ? `已自定义 · v${current.version}` : '使用默认模板'}</span></div>
    <div className="prompt-layout">
      <nav className="prompt-stage-list" aria-label="提示词阶段">{items.map(item => <button type="button" key={item.id} className={item.id === current.id ? 'selected' : ''} onClick={() => setSelected(item.id)}><strong>{item.name}</strong><small>{item.custom ? `已修改 · v${item.version}` : '默认模板'}</small></button>)}</nav>
      <div className="prompt-editor"><div className="prompt-editor-head"><div><strong>{current.name}</strong><p>{current.description}</p></div><span>{draft.length.toLocaleString()} / 20,000</span></div><textarea aria-label={`${current.name}提示词`} value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} rows={12} /><div className="prompt-variables"><strong>可用变量</strong>{current.variables.map(variable => <code key={variable}>{`{{${variable}}}`}</code>)}</div>{error && <p className="wechat-error" role="alert">{error}</p>}<div className="settings-save"><span>提示词只保存在本机 SQLite 配置中。</span><div><button type="button" className="button secondary-button" onClick={reset} disabled={busy || !current.custom}>恢复默认</button><button type="button" className="button primary-button" onClick={save} disabled={busy || !draft.trim()}>{busy ? '保存中…' : '保存提示词'}</button></div></div></div>
    </div>
  </section>;
}
