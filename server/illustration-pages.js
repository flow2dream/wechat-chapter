import { candidateAllowed, imageKey, relevanceScore, rankCandidatesWithModel } from './illustration.js';
import { importMediaFromUrl } from './article-media.js';

/**
 * 热点信息页 / 证据文章取图：只抓取页面正文或元数据里的图片，
 * 交给文章 agent 按当前小节筛选后再下载。任何一步失败都不影响文章生成。
 */

const pageTimeoutMs = 10_000;
const pageMaxBytes = 1_500_000;
const maxSourcePages = 4;
const maxSourceCandidates = 12;

function hostname(value) {
  try { return new URL(value).hostname.replace(/^www\./, ''); } catch { return '来源页'; }
}

function safePageUrl(value) {
  let url;
  try { url = new URL(String(value ?? '').trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host === '::1'
    || /^(127\.|10\.|192\.168\.|169\.254\.)/.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return null;
  return url;
}

async function fetchPage(pageUrl, { fetchImpl = fetch, onTrace = null } = {}) {
  let current = safePageUrl(pageUrl);
  if (!current) { onTrace?.({ type: 'source-page-invalid', page: String(pageUrl), reason: '只抓取可公开访问的 HTTPS 页面' }); return null; }
  for (let hop = 0; hop < 3; hop += 1) {
    let response;
    try {
      response = await fetchImpl(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(pageTimeoutMs),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GaoxuIllustration/1.0)', Accept: 'text/html,application/xhtml+xml' },
      });
    } catch (error) { onTrace?.({ type: 'source-page-failed', page: current.href, pageHost: hostname(current.href), reason: error?.message || '页面抓取失败' }); return null; }
    if ([301, 302, 303, 307, 308].includes(response?.status)) {
      const location = response.headers?.get('location');
      current = location ? safePageUrl(new URL(location, current).href) : null;
      if (!current) { onTrace?.({ type: 'source-page-invalid', page: current?.href ?? String(location), reason: '页面跳转目标不可用' }); return null; }
      continue;
    }
    if (!response?.ok) { onTrace?.({ type: 'source-page-failed', page: current.href, pageHost: hostname(current.href), reason: `HTTP ${response?.status ?? '未知'}` }); return null; }
    const declared = Number(response.headers?.get('content-length') ?? 0);
    if (declared > pageMaxBytes) { onTrace?.({ type: 'source-page-failed', page: current.href, pageHost: hostname(current.href), reason: '页面超过 1.5MB' }); return null; }
    const html = Buffer.from(await response.arrayBuffer()).toString('utf8');
    if (html.length > pageMaxBytes) { onTrace?.({ type: 'source-page-failed', page: current.href, pageHost: hostname(current.href), reason: '页面超过 1.5MB' }); return null; }
    // 搜狗/360 的结果页常用 JS 或 meta refresh 跳转，必须跟随才能到真正的报道页。
    const scriptTarget = html.match(/(?:window\.)?(?:location\.replace|location\.href)\s*(?:\(|=)\s*["']([^"']+)["']/i)?.[1]
      || html.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^;]+;\s*(?:url=)?['"]?([^'"\s>]+)/i)?.[1];
    if (scriptTarget) {
      let next;
      try { next = new URL(scriptTarget, current); } catch { next = null; }
      if (next?.protocol === 'http:') next.protocol = 'https:';
      if (next && next.href !== current.href) {
        current = safePageUrl(next.href);
        if (!current) { onTrace?.({ type: 'source-page-invalid', page: scriptTarget, reason: '跳转目标不是公开 HTTPS 页面' }); return null; }
        continue;
      }
    }
    return { url: current.href, html, title: decodeTitle(current.href, html) };
  }
  onTrace?.({ type: 'source-page-failed', page: current.href, pageHost: hostname(current.href), reason: '页面跳转次数过多' });
  return null;
}

function decodeTitle(pageUrl, html) {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return (match?.[1] || hostname(pageUrl)).replace(/\s+/g, ' ').trim().slice(0, 140);
}

function attributes(tag) {
  const attrs = new Map();
  for (const match of tag.matchAll(/([:@a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    attrs.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

function describeImageUrl(url) {
  try {
    const parsed = new URL(url);
    let name = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '').toLowerCase();
    name = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/\d{4,}/g, ' ');
    name = name.replace(/[_+.-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    return name.length >= 4 ? name : '';
  } catch { return ''; }
}

const placeholderWords = ['logo', 'icon', 'avatar', 'sprite', 'placeholder', 'loading', 'blank', 'qrcode', 'qr-', 'banner', 'cover-logo', 'watermark'];
/** 提取 og:image、twitter:image 与正文 <img>；跳过图标、头像、占位图和短视频封面式小图。 */
export function extractPageImages(page) {
  const html = String(page?.html || '');
  const pageUrl = String(page?.url || '');
  const candidates = [];
  const seen = new Set();
  const add = raw => {
    let url;
    try { url = new URL(decodeHtml(String(raw || '').trim()), pageUrl); } catch { return; }
    if (url.protocol !== 'https:') return;
    if (url.username || url.password) return;
    const path = `${url.pathname}${url.search}`.toLowerCase();
    if (/\.(svg|gif|webp|awebp|mp4)(\?|$)/.test(path)) return;
    if (placeholderWords.some(word => path.includes(word))) return;
    const key = imageKey(url.href);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ url: url.href, page: pageUrl, title: page.title || hostname(pageUrl), alt: '' });
  };

  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(tag[0]);
    const property = attrs.get('property') || attrs.get('name');
    if (!/^og:image(:url)?$|^twitter:image(:src)?$/i.test(String(property || ''))) continue;
    add(attrs.get('content'));
  }
  for (const tag of html.matchAll(/<img\b[^>]*>/gi)) {
    const attrs = attributes(tag[0]);
    const raw = attrs.get('data-src') || attrs.get('data-original') || attrs.get('data-lazy-src') || attrs.get('src') || String(attrs.get('srcset') || '').split(',').pop()?.trim().split(/\s+/)[0] || '';
    const alt = String(attrs.get('alt') || attrs.get('aria-label') || attrs.get('title') || '').replace(/\s+/g, ' ').trim();
    const className = String(attrs.get('class') || '').toLowerCase();
    const width = Number.parseInt(String(attrs.get('width') ?? ''), 10);
    const height = Number.parseInt(String(attrs.get('height') ?? ''), 10);
    if (Number.isFinite(width) && width < 200) continue;
    if (Number.isFinite(height) && height < 120) continue;
    if (placeholderWords.some(word => className.includes(word))) continue;
    if (/^(logo|icon|avatar|qrcode)/i.test(alt)) continue;
    // 正文图片必须有可读说明；无 alt 的站脚二维码、关注卡片和装饰图不进入候选。
    // 来源页正文图经常没有 alt；页面标题、文件名和正文主题会在后续评分中补足证据。
    let url;
    try { url = new URL(decodeHtml(String(raw || '').trim()), pageUrl); } catch { continue; }
    if (url.protocol !== 'https:') continue;
    const path = `${url.pathname}${url.search}`.toLowerCase();
    if (/\.(svg|gif|webp|awebp|mp4)(\?|$)/.test(path)) continue;
    if (placeholderWords.some(word => path.includes(word))) continue;
    if (!raw || seen.has(imageKey(url.href))) continue;
    seen.add(imageKey(url.href));
    candidates.push({ url: url.href, page: pageUrl, title: page.title || hostname(pageUrl), alt });
  }
  for (const script of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const value = JSON.parse(script[1]);
      const queue = Array.isArray(value) ? value : [value];
      for (const item of queue) {
        const images = Array.isArray(item?.image) ? item.image : [item?.image];
        for (const image of images) add(typeof image === 'string' ? image : image?.url);
      }
    } catch { /* 非标准 JSON-LD 继续使用 meta/img */ }
  }
  return candidates;
}

const sourceRejectWords = ['标题卡', '宣传', '推广', '教程', '图文讲解', 'og-card', 'og card', 'social-card', 'social card', '二维码', 'qr', 'logo', 'icon', 'avatar', 'banner', 'watermark'];
const sourceKindWords = {
  photo: ['实拍', '照片', '现场', '实景', '人物', '场景', 'photo', 'scene', 'family', 'street'],
  screenshot: ['截图', '界面', '页面', '控制台', '后台', '配置', '聊天', '群聊', 'screenshot', 'interface', 'dashboard', 'console', 'whatsapp', 'wechat', 'chat', 'ui'],
  diagram: ['流程', '结构', '链路', '架构', '示意', '图解', 'diagram', 'flow', 'architecture'],
  chart: ['图表', '数据', '柱状', '折线', '统计', 'chart', 'graph', 'data'],
  timeline: ['时间线', '时间轴', '历程', '阶段', 'timeline'],
  concept: ['概念', '示意', 'concept'],
};
function sourceImageAllowed(candidate, kind, query = '') {
  const hint = String(candidate.hint || candidate.title || '').toLowerCase();
  if (sourceRejectWords.some(word => hint.includes(word))) return false;
  const words = sourceKindWords[kind] || sourceKindWords.concept;
  if (words.some(word => hint.includes(word))) return true;
  // 热点页 og:image 常没有 alt；只要标题/图片文件名与本次热点或产品主体重合，就允许进入模型筛选。
  const relevance = relevanceScore(query, { title: hint, page: candidate.page || '', url: candidate.url || '' });
  return relevance.matched >= 2 || relevance.matchedEnglish >= 1;
}

function decodeHtml(value) {
  return String(value || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

/** 用热点原词搜相关报道页，再进入这些页面找原图。 */
export async function discoverWebPages({ query = '', fetchImpl = fetch, onTrace = null, max = 4 } = {}) {
  const text = String(query || '').trim().slice(0, 160);
  if (!text) return [];
  let endpoint;
  try {
    endpoint = new URL(String(process.env.ILLUSTRATION_WEB_SEARCH_URL || 'https://www.sogou.com/web').trim());
    endpoint.searchParams.set('query', text);
  } catch { return []; }
  onTrace?.({ type: 'web-search', searchUrl: endpoint.href, pageHost: hostname(endpoint.href), query: text });
  let html;
  try {
    const response = await fetchImpl(endpoint, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GaoxuIllustration/1.0)', Accept: 'text/html' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response?.ok) { onTrace?.({ type: 'web-search-failed', searchUrl: endpoint.href, reason: `HTTP ${response?.status ?? '未知'}` }); return []; }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > 2_000_000) return [];
    html = buffer.toString('utf8');
  } catch (error) { onTrace?.({ type: 'web-search-failed', searchUrl: endpoint.href, reason: error?.message || '搜索失败' }); return []; }
  const pages = [];
  const seen = new Set();
  for (const match of html.matchAll(/<h3[^>]*>[\s\S]*?<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const raw = decodeHtml(match[1]);
    const title = decodeHtml(match[2].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()).slice(0, 140);
    if (!title) continue;
    let url;
    try { url = new URL(raw, endpoint); } catch { continue; }
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (!safePageUrl(url.href)) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    pages.push({ url: url.href, label: title });
    if (pages.length >= max) break;
  }
  onTrace?.({ type: 'web-search-results', searchUrl: endpoint.href, pages: pages.map(page => page.url), count: pages.length });
  return pages;
}

/** 在热点/证据页面里找符合当前小节的图片；模型筛选通过后才下载。 */
export async function findSourcePageImage({ pages = [], query = '', relevanceQuery = '', context = {}, kind = 'photo', model = null, fetchImpl = fetch, importImpl = importMediaFromUrl, usedKeys = new Set(), onTrace = null, maxImages = 1 } = {}) {
  const text = String(query || '').trim().slice(0, 160);
  const scoreText = String(relevanceQuery || text).trim().slice(0, 240);
  const trace = entry => { try { onTrace?.({ ...entry, query: text, kind }); } catch { /* 溯源不影响配图 */ } };
  if (!text || !pages.length) return null;
  const allowed = [];
  for (const pageInput of pages.slice(0, maxSourcePages)) {
    const url = typeof pageInput === 'string' ? pageInput : pageInput?.url;
    const label = typeof pageInput === 'object' ? String(pageInput?.label || pageInput?.title || '') : '';
    if (!url) continue;
    const page = await fetchPage(url, { fetchImpl, onTrace: trace });
    if (!page) continue;
    trace({ type: 'source-page', page: page.url, pageHost: hostname(page.url), title: label || page.title });
    for (const candidate of extractPageImages(page)) {
      const hint = [candidate.alt, describeImageUrl(candidate.url), label || page.title]
        .filter(Boolean).join(' · ');
      const title = hint.slice(0, 140);
      const base = { page: candidate.page, pageHost: hostname(candidate.page), imageUrl: candidate.url, title };
      if (!candidateAllowed(candidate)) { trace({ type: 'source-rejected', ...base, reason: '域名或标题过滤（logo/图标/水印站/商品图）' }); continue; }
      if (usedKeys.has(imageKey(candidate.url))) { trace({ type: 'source-rejected', ...base, reason: '这张图已用过' }); continue; }
      if (!sourceImageAllowed({ ...candidate, hint }, kind, scoreText)) {
        trace({ type: 'source-rejected', ...base, reason: `没有证据表明是${kind === 'photo' ? '真实照片' : kind === 'screenshot' ? '真实界面截图' : '所需类型图片'}（教程封面/og-card/二维码等已排除）` });
        continue;
      }
      const relevance = relevanceScore(scoreText, { ...candidate, title });
      trace({ type: 'source-candidate', ...base, score: Number(relevance.score.toFixed(2)), matched: relevance.matched, keywordAccepted: relevance.accepted });
      allowed.push({ ...candidate, title, relevance });
    }
  }

  const modelRank = await rankCandidatesWithModel({ candidates: allowed, context: { ...context, kind, sourcePage: true }, query: text, model, max: maxImages });
  let ordered;
  if (modelRank) {
    trace({ type: 'source-model-rank', selected: modelRank.selected, reasons: modelRank.reasons });
    ordered = modelRank.selected.map(index => ({ ...allowed[index], modelReason: String(modelRank.reasons[String(index)] || '') }));
    if (!ordered.length) {
      // 模型可能把所有视频封面都排除；此时只允许相关性足够高的热点页候选兜底。
      ordered = allowed.filter(candidate => candidate.relevance.accepted && candidate.relevance.score >= 0.34)
        .sort((left, right) => right.relevance.score - left.relevance.score).slice(0, 1)
        .map(candidate => ({ ...candidate, modelReason: '热点来源页与当前小节主体高度匹配' }));
      if (ordered.length) trace({ type: 'source-keyword-rank', selected: ordered.map(candidate => candidate.url), reason: '模型未选中，使用高相关热点页候选' });
    }
  } else {
    ordered = allowed
      .filter(candidate => candidate.relevance.accepted && candidate.relevance.score >= 0.34)
      .sort((left, right) => right.relevance.score - left.relevance.score)
      .slice(0, maxSourceCandidates);
    trace({ type: 'source-keyword-rank', selected: ordered.map(candidate => candidate.url) });
  }

  for (const candidate of ordered.slice(0, 3)) {
    try {
      const item = await importImpl(candidate.url, {
        name: '热点页配图',
        caption: `配图：${text}`,
        source: `热点/证据页面 · ${hostname(candidate.page)} · 发布前请核实授权`,
        fetchImpl, timeoutMs: 12_000,
      });
      trace({ type: 'source-selected', page: candidate.page, pageHost: hostname(candidate.page), imageUrl: candidate.url, title: candidate.title.slice(0, 90), score: Number(candidate.relevance.score.toFixed(2)), reason: candidate.modelReason || '关键词匹配' });
      return {
        ...item,
        illustrationKey: imageKey(candidate.url),
        illustrationOrigin: 'source-page',
        illustrationRelevance: Number(candidate.relevance.score.toFixed(2)),
        illustrationQuery: text,
        illustrationPage: candidate.page,
        illustrationPageHost: hostname(candidate.page),
        illustrationImageUrl: candidate.url,
        illustrationModelReason: candidate.modelReason || '',
        illustrationKind: kind,
      };
    } catch (error) { trace({ type: 'source-download-failed', page: candidate.page, pageHost: hostname(candidate.page), imageUrl: candidate.url, reason: error?.message || '下载失败' }); }
  }
  return null;
}
