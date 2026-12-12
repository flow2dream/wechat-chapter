import { authHeaders, resolveApiUrl } from './api-base.js';

export async function api(path, options = {}) {
  const response = await fetch(resolveApiUrl(`/api${path}`), {
    ...options,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...(options.headers ?? {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error ?? '请求失败');
    error.status = response.status;
    error.authRequired = Boolean(data.authRequired);
    throw error;
  }
  return data;
}
