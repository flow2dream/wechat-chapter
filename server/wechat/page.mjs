import { isWechatArticleTitle } from '../wechat-content-filter.js';
const dateLabelPattern = /^(?:(?:20\d{2})[-/.年])?\d{1,2}[-/.月]\d{1,2}日?$/;
const dateValuePattern = /(?:(20\d{2})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?/;
const statusPattern = /^(?:已发表|已群发|已发送|已发布|发布成功|群发成功|草稿|发布失败|审核中|待发布)$/;
const genericLinePattern = /^(?:全部|文章|图文|置顶|搜索|编辑|预览|数据统计|内容管理|文章管理|账号设置|公众号内容|公众号后台|关于腾讯|规则中心|腾讯客服|收起|展开|关闭|删除|复制|更多|查看|发表了\s*\d+\s*次文章)$/;
const countLinePattern = /^(?:[0-9][0-9,.]*\s*万?|阅读(?:人数|次数)|分享(?:人数|次数)|转发(?:人数|次数)|点赞(?:人数|次数)|收藏(?:人数|次数)|在看人数|评论人数|留言人数|送达人数)$/;
const timeLinePattern = /^(?:[0-2]?[0-9]):[0-5][0-9](?::[0-5][0-9])?$/;

export function isWechatDateLabel(value) {
  return dateLabelPattern.test(String(value ?? '').trim());
}

export function extractWechatDateLabel(lines = []) {
  return lines.map(line => String(line ?? '').trim()).find(isWechatDateLabel) ?? '';
}

export function parseWechatArticleDate(value, referenceDate = new Date()) {
  const match = String(value ?? '').trim().match(dateValuePattern);
  if (!match) return null;
  const [, explicitYear, month, day] = match;
  const reference = referenceDate instanceof Date && Number.isFinite(referenceDate.getTime()) ? referenceDate : new Date();
  let year = explicitYear ? Number(explicitYear) : reference.getFullYear();
  let date = new Date(year, Number(month) - 1, Number(day));
  if (date.getFullYear() !== year || date.getMonth() !== Number(month) - 1 || date.getDate() !== Number(day)) return null;
  // 公众号发表记录只显示“09月23日”；取不晚于采集时刻的最近一年，跨年时回退到上一年。
  if (!explicitYear && date.getTime() > reference.getTime()) {
    year -= 1;
    date = new Date(year, Number(month) - 1, Number(day));
  }
  return date.toISOString();
}

export function extractWechatArticleTitle(lines = []) {
  for (const value of lines) {
    const line = String(value ?? '').replace(/\s+/g, ' ').trim();
    const title = line
      .replace(/^(?:(?:20\d{2}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?)\s*/, '')
      .replace(/^(?:已发表|已群发|已发送|已发布|草稿)\s*/, '')
      .trim();
    if (!isWechatArticleTitle(title) || title.length < 2 || title.length > 200) continue;
    if (isWechatDateLabel(title) || statusPattern.test(title) || genericLinePattern.test(title) || countLinePattern.test(title) || timeLinePattern.test(title)
      || /(copyright|all rights reserved|版权所有|服务协议|侵权投诉|反馈官号|上传日志)/i.test(title)) continue;
    if (/^发表了\s*\d+\s*次文章$/.test(title)) continue;
    return title;
  }
  return '';
}

export function inferWechatMetricName(value) {
  const label = String(value ?? '').toLowerCase();
  if (/阅读原文/.test(label)) return '阅读原文人数';
  if (/阅读|浏览|read|view|eye/.test(label)) return '阅读人数';
  if (/点赞|like|thumb/.test(label)) return '点赞人数';
  if (/分享|转发|share|forward/.test(label)) return '分享人数';
  if (/收藏|favorite|collect/.test(label)) return '收藏人数';
  if (/在看|wow|inread/.test(label)) return '在看人数';
  if (/评论|留言|comment/.test(label)) return '留言人数';
  if (/送达|send/.test(label)) return '送达人数';
  return '';
}

export function isWechatAuthenticatedEvidence({ logoutVisible = false, tokenPresent = false, accountMarker = false, dashboardMarker = false } = {}) {
  return Boolean(logoutVisible || (tokenPresent && (accountMarker || dashboardMarker)));
}

export function resolveWechatPageStatus({ viewAvailable = false, visible = false, url = '', allowedUrl = false, loading = false, loadError = '', loginRequired = false, authenticated = false } = {}) {
  let status = 'closed';
  if (visible || viewAvailable) {
    status = !url || url === 'about:blank'
      ? 'opening'
      : loading
        ? 'loading'
        : loadError
          ? 'load_failed'
          : loginRequired
            ? 'login_required'
            : 'page_loaded';
  }
  return {
    status,
    loggedIn: Boolean(viewAvailable && allowedUrl && status === 'page_loaded' && authenticated),
  };
}

export function inferWechatPageType({ url = '', title = '', headings = [], tableHeaders = [] } = {}) {
  let pathname = '';
  try { pathname = new URL(url).pathname; } catch {}
  const labels = [title, ...headings].filter(Boolean).join(' ');
  if (/草稿箱|草稿列表|草稿管理/.test(labels) || /draft/i.test(pathname)) return 'drafts';
  if (/图文分析|内容分析|数据分析|统计详情/.test(labels) || /analysis|datacube|statistic/i.test(pathname)) return 'analytics';
  if (/已发表|已群发|群发记录|发表记录|已发送|已发表内容/.test(labels)) return 'published';
  if (/阅读人数|阅读次数|分享人数|分享次数|在看人数|收藏人数/.test(tableHeaders.join(' '))) return 'analytics';
  if (/appmsg|masssend|publish/i.test(pathname)) return 'published';
  return '';
}
