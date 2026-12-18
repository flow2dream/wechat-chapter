import { isWechatArticleTitle } from '../wechat-content-filter.js';
export { inferWechatMetricName } from '../../src/wechat-metric-names.js';

// 公众号后台按中国时区展示「今天 / 昨天 / 09月23日」；容器可能是 UTC，解析相对日期时固定用上海时区。
const WECHAT_TIME_ZONE = 'Asia/Shanghai';
const calendarDatePattern = /^(?:(?:20\d{2})[-/.年])?\d{1,2}[-/.月]\d{1,2}日?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/;
const relativeDatePattern = /^(今天|昨天|前天|(?:星期|周)[一二三四五六日天])(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const dateValuePattern = /(?:(20\d{2})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/;
const statusPattern = /^(?:已发表|已群发|已发送|已发布|发布成功|群发成功|草稿|发布失败|审核中|待发布)$/;
const genericLinePattern = /^(?:全部|文章|图文|置顶|搜索|编辑|预览|数据统计|内容管理|文章管理|账号设置|公众号内容|公众号后台|关于腾讯|规则中心|腾讯客服|收起|展开|关闭|删除|复制|更多|查看|发表了\s*\d+\s*次文章)$/;
const countLinePattern = /^(?:[0-9][0-9,.]*\s*万?|阅读(?:人数|次数)|(?:分享|转发)(?:人数|次数)?|点赞(?:人数|次数)|收藏(?:人数|次数)|在看人数|评论人数|留言人数|送达人数)$/;
const timeLinePattern = /^(?:[0-2]?[0-9]):[0-5][0-9](?::[0-5][0-9])?$/;

function shanghaiParts(date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: WECHAT_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, part.value]),
  );
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** 把「上海墙钟」转成 ISO；用于今天/昨天带时分的发表时间。 */
export function shanghaiWallTimeToIso(year, month, day, hour = 0, minute = 0, second = 0) {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  const seen = shanghaiParts(new Date(utcGuess));
  const asIfUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second);
  return new Date(utcGuess - (asIfUtc - utcGuess)).toISOString();
}

export function isWechatDateLabel(value) {
  const text = String(value ?? '').trim();
  return calendarDatePattern.test(text) || relativeDatePattern.test(text);
}

export function extractWechatDateLabel(lines = []) {
  return lines.map(line => String(line ?? '').trim()).find(isWechatDateLabel) ?? '';
}

export function parseWechatArticleDate(value, referenceDate = new Date()) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const reference = referenceDate instanceof Date && Number.isFinite(referenceDate.getTime()) ? referenceDate : new Date();

  const relative = text.match(relativeDatePattern);
  if (relative) {
    const [, which, hourText, minuteText, secondText] = relative;
    const now = shanghaiParts(reference);
    const today = Date.UTC(now.year, now.month - 1, now.day);
    const weekday = '日一二三四五六'.indexOf(which.at(-1) === '天' ? '日' : which.at(-1));
    const relativeDays = { 今天: 0, 昨天: 1, 前天: 2 };
    const daysAgo = relativeDays[which] ?? (new Date(today).getUTCDay() - weekday + 7) % 7;
    const baseMs = today - daysAgo * 86400000;
    const base = new Date(baseMs);
    // 用 UTC 年月日承载“上海日历日”的加减结果，再填时分。
    const year = base.getUTCFullYear();
    const month = base.getUTCMonth() + 1;
    const day = base.getUTCDate();
    const hour = hourText === undefined ? 0 : Number(hourText);
    const minute = minuteText === undefined ? 0 : Number(minuteText);
    const second = secondText === undefined ? 0 : Number(secondText);
    if (hour > 23 || minute > 59 || second > 59) return null;
    const instant = shanghaiWallTimeToIso(year, month, day, hour, minute, second);
    // 同名星期且时刻还在未来时无法判断是哪周，不推测发表时间。
    if (!(which in relativeDays) && Date.parse(instant) > reference.getTime()) return null;
    return instant;
  }

  const match = text.match(dateValuePattern);
  if (!match || match[0] !== text) {
    // dateValuePattern 是搜索型；完整标签才接受，避免从标题里误抽出日期。
    if (!calendarDatePattern.test(text)) return null;
  }
  const full = text.match(/^(?:(?:(20\d{2})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?)(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!full) return null;
  const [, explicitYear, monthText, dayText, hourText, minuteText, secondText] = full;
  const refParts = shanghaiParts(reference);
  let year = explicitYear ? Number(explicitYear) : refParts.year;
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = hourText === undefined ? 0 : Number(hourText);
  const minute = minuteText === undefined ? 0 : Number(minuteText);
  const second = secondText === undefined ? 0 : Number(secondText);
  if (!month || !day || month > 12 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;

  // 校验日历日是否存在：用上海墙钟 round-trip。
  let iso = shanghaiWallTimeToIso(year, month, day, hour, minute, second);
  const check = shanghaiParts(new Date(iso));
  if (check.year !== year || check.month !== month || check.day !== day) return null;

  // 无年份的「09月23日」：取不晚于采集时刻的最近一年。
  if (!explicitYear) {
    const refTime = reference.getTime();
    if (Date.parse(iso) > refTime) {
      year -= 1;
      iso = shanghaiWallTimeToIso(year, month, day, hour, minute, second);
      const again = shanghaiParts(new Date(iso));
      if (again.year !== year || again.month !== month || again.day !== day) return null;
    }
  }
  return iso;
}

export function extractWechatArticleTitle(lines = []) {
  for (const value of lines) {
    const line = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (isWechatDateLabel(line)) continue;
    const title = line
      .replace(/^(?:今天|昨天)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\s*/, '')
      .replace(/^(?:(?:20\d{2}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\s*/, '')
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
  if (/已发表|已群发|群发记录|发表记录|已发送|已发表内容/.test(labels) || /\/appmsgpublish\/?$/i.test(pathname)) return 'published';
  if (/阅读人数|阅读次数|分享人数|分享次数|在看人数|收藏人数/.test(tableHeaders.join(' ')) || tableHeaders.includes('分享')) return 'analytics';
  if (/appmsg|masssend|publish/i.test(pathname)) return 'published';
  return '';
}
