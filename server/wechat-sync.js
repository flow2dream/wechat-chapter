import { createHash } from 'node:crypto';

const MAX_ITEMS = 500;
const MAX_METRICS = 64;
const MAX_TEXT = 2000;
const MAX_URL = 4096;
const PAGE_TYPES = new Set(['published', 'drafts', 'analytics']);
const blockedKey = /cookie|token|secret|password|authorization|html|markup|raw|dom|session/i;
const sensitiveQueryKey = /^(?:token|access_token|pass_ticket|ticket|wxtoken|session|sessionid|key|exportkey)$/i;
const trackingQueryKey = /^(?:scene|subscene|from|isappinstalled|chksm|clicktime|enterid|ascene|devicetype|version|nettype|lang|wx_header|fontgear|exportkey|sharer_shareinfo|sharer_shareinfo_first)$/i;

function boundedString(value, name, maxLength, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new Error(`${name} is required`);
    return '';
  }
  if (typeof value !== 'string') throw new Error(`${name} must be a string`);
  const normalized = value.trim();
  if (required && !normalized) throw new Error(`${name} is required`);
  if (normalized.length > maxLength) throw new Error(`${name} exceeds ${maxLength} characters`);
  if (/<\/?[a-z][^>]*>/i.test(normalized)) throw new Error(`${name} must contain visible text, not HTML`);
  return normalized;
}

function validDate(value, name, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new Error(`${name} is required`);
    return null;
  }
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new Error(`${name} must be an ISO date string`);
  return new Date(value).toISOString();
}

function safeHttpUrl(value, name, { required = false } = {}) {
  const normalized = boundedString(value, name, MAX_URL, { required });
  if (!normalized) return '';
  let url;
  try { url = new URL(normalized); } catch { throw new Error(`${name} must be a valid URL`); }
  if (url.protocol !== 'https:' || url.hostname !== 'mp.weixin.qq.com' || url.username || url.password) throw new Error(`${name} must be an HTTPS WeChat article URL`);
  for (const key of [...url.searchParams.keys()]) if (sensitiveQueryKey.test(key)) url.searchParams.delete(key);
  url.hash = '';
  return url.toString();
}

// Public article identity is independent of the DOM row ID and share tracking fields.
export function wechatArticleIdentity(value) {
  let url;
  try { url = new URL(String(value ?? '')); } catch { return ''; }
  if (url.protocol !== 'https:' || url.hostname !== 'mp.weixin.qq.com' || url.username || url.password) return '';
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (sensitiveQueryKey.test(key) || trackingQueryKey.test(key)) url.searchParams.delete(key);
  }
  if (url.pathname.startsWith('/s/')) return `${url.origin}${url.pathname.replace(/\/$/, '')}`;
  if (url.pathname === '/s' && url.searchParams.get('__biz') && url.searchParams.get('mid')) {
    const identity = new URLSearchParams({ __biz: url.searchParams.get('__biz'), mid: url.searchParams.get('mid'), idx: url.searchParams.get('idx') || '1' });
    return `${url.origin}/s?${identity}`;
  }
  url.searchParams.sort();
  return url.toString();
}

export function wechatContentIdentityKeys(accountId, item, pageType = '') {
  const hash = identity => createHash('sha256').update(`${accountId}\n${identity}`).digest('hex');
  const urlIdentity = wechatArticleIdentity(item.url);
  const externalId = String(item.externalId || '').trim();
  const keys = [];
  if (urlIdentity) keys.push(hash(`url:${urlIdentity}`));
  if (externalId) keys.push(hash(`external:${externalId}`));
  if (!keys.length) keys.push(hash(`text:${pageType}\n${String(item.title || '').trim()}\n${item.publishedAt || ''}`));
  // Match records written before canonical URL identities were introduced.
  if (externalId || item.url) keys.push(hash(externalId || item.url));
  return [...new Set(keys)];
}

function assertNoSensitiveRawData(value, path = 'payload') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSensitiveRawData(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, nested] of Object.entries(value)) {
    if (blockedKey.test(key)) throw new Error(`${path}.${key} is not accepted`);
    assertNoSensitiveRawData(nested, `${path}.${key}`);
  }
}

function normalizeMetric(metric, index, itemIndex, capturedAt) {
  if (!metric || typeof metric !== 'object' || Array.isArray(metric)) throw new Error(`items[${itemIndex}].metrics[${index}] must be an object`);
  const name = boundedString(metric.name, `items[${itemIndex}].metrics[${index}].name`, 80, { required: true });
  if (typeof metric.value !== 'number' || !Number.isFinite(metric.value) || metric.value < 0) {
    throw new Error(`items[${itemIndex}].metrics[${index}].value must be a non-negative number`);
  }
  const period = metric.period === undefined || metric.period === null
    ? null
    : boundedString(metric.period, `items[${itemIndex}].metrics[${index}].period`, 40);
  return {
    name,
    value: metric.value,
    unit: boundedString(metric.unit, `items[${itemIndex}].metrics[${index}].unit`, 24) || 'count',
    period,
    measuredAt: validDate(metric.measuredAt, `items[${itemIndex}].metrics[${index}].measuredAt`) ?? capturedAt,
  };
}

export function validateWechatSyncPayload(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Request body must be an object');
  assertNoSensitiveRawData(input);

  const sourceUrl = safeHttpUrl(input.sourceUrl, 'sourceUrl', { required: true });
  const pageType = boundedString(input.pageType, 'pageType', 80, { required: true });
  if (!PAGE_TYPES.has(pageType)) throw new Error('pageType must be published, drafts, or analytics');
  const sourcePageTitle = boundedString(input.sourcePageTitle, 'sourcePageTitle', 200);
  const accountId = boundedString(input.accountId, 'accountId', 128, { required: true });
  const capturedAt = validDate(input.capturedAt, 'capturedAt', { required: true });
  if (!Array.isArray(input.items) || input.items.length > MAX_ITEMS) throw new Error(`items must be an array with at most ${MAX_ITEMS} entries`);

  const items = input.items.map((item, itemIndex) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`items[${itemIndex}] must be an object`);
    const metricsInput = item.metrics ?? [];
    if (!Array.isArray(metricsInput) || metricsInput.length > MAX_METRICS) throw new Error(`items[${itemIndex}].metrics must be an array with at most ${MAX_METRICS} entries`);
    const publishedAt = validDate(item.publishedAt, `items[${itemIndex}].publishedAt`);
    const normalizedMetrics = metricsInput.map((metric, metricIndex) => normalizeMetric(metric, metricIndex, itemIndex, capturedAt));
    const metrics = [...new Map(normalizedMetrics.map(metric => [`${metric.name}\n${metric.period ?? ''}`, metric])).values()];
    const normalized = {
      externalId: boundedString(item.externalId, `items[${itemIndex}].externalId`, 256),
      title: boundedString(item.title, `items[${itemIndex}].title`, MAX_TEXT, { required: true }),
      author: boundedString(item.author, `items[${itemIndex}].author`, 256),
      summary: boundedString(item.summary, `items[${itemIndex}].summary`, MAX_TEXT),
      url: safeHttpUrl(item.url, `items[${itemIndex}].url`),
      publishedAt,
      metrics,
    };
    normalized.identityKey = wechatContentIdentityKeys(accountId, normalized, pageType)[0];
    return normalized;
  });

  return { sourceUrl, pageType, sourcePageTitle, accountId, capturedAt, items };
}

export { MAX_ITEMS, MAX_METRICS, PAGE_TYPES };
