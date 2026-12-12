import React, { useMemo } from 'react';
import { ChevronLeft, RefreshCw } from 'lucide-react';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { renderMarkdownHtml } from './markdown.js';
import { authHeaders, resolveApiUrl } from '../lib/api-base.js';

// 过期的请求不能让随后登录的用户退出。
let session = 0;
export function nextSession() { session += 1; }
export async function appFetch(path, options = {}) {
  const current = session;
  const response = await fetch(resolveApiUrl(path), {
    ...options, credentials: 'include', headers: { ...authHeaders(), ...options.headers },
  });
  if (current !== session) throw new DOMException('会话已切换', 'AbortError');
  if (response.status === 401 && path !== '/api/auth/login') {
    window.dispatchEvent(new Event('app:expired'));
  }
  return response;
}

export async function api(path, options = {}) {
  const response = await appFetch(`/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    const error = new Error(data.error || '需要登录');
    error.authRequired = true;
    throw error;
  }
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

export async function fetchBlobUrl(path) {
  const response = await appFetch(path);
  if (!response.ok) throw new Error('二维码还没准备好');
  return URL.createObjectURL(await response.blob());
}

export function formatWhen(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '暂无';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

export function formatCount(value) {
  if (value == null || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return number.toLocaleString('zh-CN');
}

export function Markdown({ text, empty = '', onImage }) {
  const html = useMemo(() => renderMarkdownHtml(text), [text]);
  if (!html) return empty ? <p className="app-note">{empty}</p> : null;
  return <div className="app-markdown" onClick={event => {
    const target = event.target instanceof Element ? event.target : null;
    const image = target?.closest('img');
    if (image?.currentSrc || image?.src) {
      event.preventDefault();
      onImage?.(image.currentSrc || image.src);
      return;
    }
    const link = target?.closest('a');
    if (!link) return;
    event.preventDefault();
    if (/^https?:/i.test(link.href)) openExternal(link.href);
  }} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function formatInterval(minutes) {
  const value = Number(minutes);
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value === 60) return '每小时';
  if (value === 1440) return '每天';
  if (value % 1440 === 0) return `每 ${value / 1440} 天`;
  if (value % 60 === 0) return `每 ${value / 60} 小时`;
  return `每 ${value} 分钟`;
}

export async function openExternal(url) {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url });
    return;
  }
  window.open(url, '_blank', 'noopener');
}

export function Screen({ children, dock = null, scrollRef, header }) {
  return <div className="app-screen">
    {header}
    <div className="app-screen-scroll" ref={scrollRef}>{children}</div>
    {dock}
  </div>;
}

export function Brand() {
  return <span className="app-brand">
    <svg viewBox="0 0 32 32" width="29" height="29" fill="none" aria-hidden="true">
      <rect width="32" height="32" rx="5" fill="currentColor" />
      <path d="M7 8h18M11 13h10M7 18h17l-6 5m-2-8v11h-4" stroke="#fffaf2" strokeWidth="2.3" strokeLinejoin="round" />
    </svg>
    稿序
  </span>;
}

export function Heading({ title, refresh, loading, disabled, children }) {
  return <header className="app-heading">
    <h1>{title}</h1>
    {refresh && <button type="button" className="app-icon" aria-label="刷新" disabled={loading || disabled} onClick={refresh}>
      <RefreshCw size={19} className={loading ? 'spin' : ''} />
    </button>}
    {children}
  </header>;
}

export function BackBar({ title, onBack, disabled }) {
  return <header className="app-detail-bar">
    <button type="button" className="app-back" onClick={onBack} disabled={disabled}><ChevronLeft size={20} />返回</button>
    <strong>{title}</strong>
  </header>;
}

export function Retry({ error, onRetry, disabled }) {
  return error ? <div role="alert" className="app-error"><span>{error}</span>
    {onRetry && <button className="app-text" type="button" onClick={onRetry} disabled={disabled}>重试</button>}
  </div> : null;
}
