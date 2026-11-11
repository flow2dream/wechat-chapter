/**
 * 应用日志：写入 SQLite 的 app_logs 表，供「日志」页面查看。
 *
 * 只记录运行事实（请求、模型调用、任务状态、错误），不记录密钥、请求头或正文全文；
 * detail 一律截断到 4000 字，避免日志表被大响应撑爆。
 */
export function createLogger({ store, now = () => new Date().toISOString() } = {}) {
  const write = (level, source, message, detail = '') => {
    const entry = { level, source, message: String(message ?? ''), detail: String(detail ?? ''), createdAt: now() };
    try { store.appendLog(entry); } catch { /* 日志失败不能影响主流程 */ }
    return entry;
  };
  return {
    info: (source, message, detail) => write('info', source, message, detail),
    warn: (source, message, detail) => write('warn', source, message, detail),
    error: (source, message, detail) => write('error', source, message, detail),
    /** 一次 HTTP 请求：方法、路径、状态码、耗时。 */
    request: ({ method, path, status, durationMs, note = '' }) => write(
      status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
      'http',
      `${method} ${path} → ${status}`,
      `耗时 ${durationMs}ms${note ? ` · ${note}` : ''}`,
    ),
  };
}

export const nullLogger = { info() {}, warn() {}, error() {}, request() {} };
