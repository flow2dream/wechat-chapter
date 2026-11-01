export function inferWechatPageType({ url = '', title = '', headings = [], tableHeaders = [] } = {}) {
  let pathname = '';
  try { pathname = new URL(url).pathname; } catch {}
  const labels = [title, ...headings, ...tableHeaders].filter(Boolean).join(' ');
  if (/草稿箱|草稿列表|草稿管理/.test(labels) || /draft/i.test(pathname)) return 'drafts';
  if (/图文分析|内容分析|数据分析|统计详情|阅读人数|阅读次数|分享人数|分享次数|在看人数|收藏人数/.test(labels) || /analysis|datacube|statistic/i.test(pathname)) return 'analytics';
  if (/已发表|已群发|群发记录|发表记录|已发送|已发表内容/.test(labels) || /appmsg|masssend|publish/i.test(pathname)) return 'published';
  return '';
}
