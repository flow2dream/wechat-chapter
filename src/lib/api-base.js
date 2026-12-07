// 运行时 API 基址分流
// - Web 部署：空字符串，所有 fetch 走同源 `/api/*`，不受影响
// - Capacitor App：读取 VITE_API_BASE（构建时注入），fetch 走绝对 URL 直连后端
//
// Vite 在 build 时把 import.meta.env.VITE_* 替换为常量，所以两种目标需要分别构建：
//   npm run build              → Web（.env / 默认）
//   npm run build:capacitor    → App（.env.capacitor.local 或 VITE_API_BASE 已设）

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
