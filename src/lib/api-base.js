// 运行时 API 基址分流
// - Web 部署：空字符串，所有 fetch 走同源 `/api/*`，不受影响
// - Capacitor App：读取 VITE_API_BASE（构建时注入），fetch 走绝对 URL 直连后端
//
// Vite 在 build 时把 import.meta.env.VITE_* 替换为常量，所以两种目标需要分别构建：
//   npm run build              → Web（.env / 默认）
//   npm run build:capacitor    → App（.env.capacitor 注入 VITE_API_BASE，页面打进安装包）

const IS_CAPACITOR = typeof window !== 'undefined' && window.Capacitor != null;
const RAW_BASE = import.meta.env.VITE_API_BASE ?? '';

/** API 基址，结尾不带 `/`；Web 下为空字符串。 */
export const API_BASE = RAW_BASE
  ? String(RAW_BASE).replace(/\/+$/, '')
  : '';

/** 是否跑在 Capacitor WebView 容器内（可用来隐藏 App 专属页面）。 */
export const isCapacitor = IS_CAPACITOR;

/** 把相对路径拼到 API_BASE 上；已是绝对 URL 就原样返回。 */
export function resolveApiUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//.test(path)) return path;
  const withSlash = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${withSlash}`;
}

// ---- App 会话令牌（Bearer）----
// Android WebView 默认拒绝第三方 cookie（页面 https://localhost → API https://bangnote.cn），
// 所以 App 不用 cookie 认会话：登录响应里的 sessionToken 存 localStorage，
// 之后每个请求带 `Authorization: Bearer <token>`。Web 版继续走 cookie，以下函数返回空。

const TOKEN_KEY = 'wdc_session_token';

export function getSessionToken() {
  if (!IS_CAPACITOR) return '';
  try { return localStorage.getItem(TOKEN_KEY) ?? ''; }
  catch { return ''; }
}

export function setSessionToken(token) {
  if (!IS_CAPACITOR || !token) return;
  try { localStorage.setItem(TOKEN_KEY, token); } catch { /* 忽略存储失败 */ }
}

export function clearSessionToken() {
  if (!IS_CAPACITOR) return;
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* 忽略存储失败 */ }
}

/** 展开到 fetch 的 headers 里：App 带 Bearer，Web 返回空对象。 */
export function authHeaders() {
  const token = getSessionToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}
