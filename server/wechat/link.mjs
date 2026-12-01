const SENSITIVE_QUERY_KEYS = [
  'token', 'access_token', 'pass_ticket', 'ticket', 'wxtoken', 'session', 'sessionid', 'key', 'exportkey',
  'scene', 'subscene', 'from', 'isappinstalled', 'chksm', 'clicktime', 'enterid', 'ascene', 'devicetype',
  'version', 'nettype', 'lang', 'wx_header', 'fontgear', 'sharer_shareinfo', 'sharer_shareinfo_first',
];

export function safeWechatArticleUrl(value) {
  let url;
  try { url = new URL(String(value ?? '').trim()); } catch { return ''; }
  if (url.protocol !== 'https:' || url.hostname !== 'mp.weixin.qq.com' || url.username || url.password || !(url.pathname === '/s' || url.pathname.startsWith('/s/'))) return '';
  for (const key of SENSITIVE_QUERY_KEYS) url.searchParams.delete(key);
  url.hash = '';
  return url.toString();
}
