import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { saveMedia, importMediaFromUrl } from './article-media.js';
import { findRealPhoto } from './illustration-photos.js';
import { buildImageGenerationPrompt, imageAspect } from './image-prompt.js';
export { buildImageGenerationPrompt, imageAspect } from './image-prompt.js';

/**
 * 文章配图：让文章生成链路自己给出检索词，联网查找高相关图片；
 * 未达到相关性阈值时改用图片服务或本地绘制。任何一步失败都不影响文章生成。
 */

const searchTimeoutMs = 8_000;
const downloadTimeoutMs = 12_000;
const generationTimeoutMs = 20_000;
const queryModelTimeoutMs = 60_000;
const maxCandidates = 12;
const maxDownloads = 6;

const searchUrl = () => String(process.env.ILLUSTRATION_SEARCH_URL || 'https://www.bing.com/images/search').trim();
const searchDisabled = () => String(process.env.ILLUSTRATION_SEARCH_DISABLED || '') === '1';
const queryModelDisabled = () => String(process.env.ILLUSTRATION_QUERY_MODEL_DISABLED || '') === '1';

const sha256 = value => createHash('sha256').update(value).digest('hex');

function decodeEntities(value) {
  return String(value)
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** 解析图片搜索结果页里 `m="{...}"` 的元数据，提取原图、来源页与标题。 */
export function parseImageSearchHtml(html) {
  const results = [];
  for (const match of String(html ?? '').matchAll(/\bm=["']([^"']+)["']/g)) {
    let item;
    try { item = JSON.parse(decodeEntities(match[1])); } catch { continue; }
    if (typeof item?.murl !== 'string' || !/^https:\/\//i.test(item.murl)) continue;
    if (/\.(svg|webp|gif)(\?|$)/i.test(item.murl)) continue;
    results.push({ url: item.murl, page: typeof item.purl === 'string' ? item.purl : '', title: typeof item.t === 'string' ? item.t : '' });
  }
  return results.slice(0, maxCandidates);
}

function hostname(value) {
  try { return new URL(value).hostname.replace(/^www\./, ''); } catch { return '来源页'; }
}

export function imageKey(url) {
  try { const parsed = new URL(url); return `url:${parsed.origin}${parsed.pathname}`; }
  catch { return `url:${String(url).slice(0, 160)}`; }
}

export function loadUsedKeys(store) {
  const list = store?.getSetting?.('wechat.usedIllustrations', []) ?? [];
  return new Set(Array.isArray(list) ? list.map(item => typeof item === 'string' ? item : item?.key).filter(Boolean) : []);
}
export function saveUsedKeys(store, keys) {
  store?.saveSetting?.('wechat.usedIllustrations', [...keys].slice(-240));
}

// 开放版权图库在排序时加权；带水印素材站与电商商品图直接排除。
const preferredDomains = ['upload.wikimedia.org', 'images.unsplash.com', 'images.pexels.com', 'cdn.pixabay.com', 'c.pxhere.com', 'live.staticflickr.com'];
const blockedDomains = ['nipic.com', 'nximg.cn', '58pic.com', '699pic.com', 'zcool.com.cn', 'duitang.com', 'amazon.com', 'amazon.ca', 'walmartimages.com', 'alicdn.com', 'aliexpress.com', 'neweggimages.com', 'taobao.com', 'jd.com', 'csdnimg.cn', 'blockweeks.com', 'solinkup.com', 'sunyur.com', 'zhihu.com', 'sinaimg.cn', 'sina.com.cn', 'baidu.com'];
const negativeTitleWords = ['logo', '标志', '商标', '品牌', '图标', 'icon', '水印', '免抠', '素材下载', '模板下载', '海报模板', '二维码', 'qrcode', 'banner', 'avatar', '壁纸', '标题卡', '宣传图', '推广图', '广告图'];
export function candidateAllowed(candidate) {
  const imageHost = hostname(candidate.url);
  const pageHost = hostname(candidate.page || candidate.url);
  const hosts = [imageHost, pageHost].filter(Boolean);
  if (hosts.some(host => blockedDomains.some(domain => host === domain || host.endsWith(`.${domain}`)))) return false;
  // 需要严格开放版权素材时，再限制为开放图库官方 CDN；默认保留来源可追溯的相关网页图片。
  if (process.env.ILLUSTRATION_OPEN_LIBRARY_ONLY === '1'
    && !preferredDomains.some(domain => imageHost === domain || imageHost.endsWith(`.${domain}`))) return false;
  let path = String(candidate.url || '').toLowerCase();
  try { path = decodeURIComponent(path); } catch { /* URL 含非法转义时按原文匹配 */ }
  const haystack = `${String(candidate.title || '').toLowerCase()} ${path}`;
  if (negativeTitleWords.some(word => haystack.includes(word))) return false;
  return true;
}
function preferred(candidate) {
  const hosts = [hostname(candidate.url), hostname(candidate.page)];
  return hosts.some(host => preferredDomains.some(domain => host === domain || host.endsWith(`.${domain}`)));
}

const stopwords = new Set([
  '图片', '配图', '插图', '概念', '背景', '说明', '示例', '文章', '内容', '如何', '怎么', '一个', '一种', '关于',
  'image', 'photo', 'picture', 'images', 'photos', 'the', 'and', 'for', 'with', 'from', 'that', 'this', 'stock', 'free', 'download',
]);

/** 中文二元组 + 英文单词，供相关性打分使用。 */
export function tokenize(text) {
  const source = String(text ?? '').toLowerCase();
  const tokens = new Set();
  for (const match of source.matchAll(/[\u4e00-\u9fa5]{2,}/g)) {
    const run = match[0];
    for (let index = 0; index < run.length - 1; index += 1) {
      const gram = run.slice(index, index + 2);
      if (!stopwords.has(gram)) tokens.add(gram);
    }
  }
  for (const match of source.matchAll(/[a-z0-9][a-z0-9+#.]{2,}/g)) {
    const word = match[0];
    if (!stopwords.has(word) && word.length >= 3) tokens.add(word);
  }
  return tokens;
}

/** 候选图标题、来源页与原图地址里必须出现足量检索词，避免「有一点关系就用」。 */
export function relevanceScore(query, candidate) {
  const queryTokens = tokenize(query);
  const candidateTokens = tokenize(`${candidate.title || ''} ${candidate.page || ''} ${candidate.url || ''}`);
  // 英文单词/产品名比中文二元组更具区分度，权重更高。
  const weight = token => /^[a-z0-9]/.test(token) ? 1.5 : 1;
  let matched = 0, matchedWeight = 0, totalWeight = 0;
  for (const token of queryTokens) {
    const value = weight(token);
    totalWeight += value;
    if (candidateTokens.has(token)) { matched += 1; matchedWeight += value; }
  }
  const score = totalWeight ? Math.min(1, matchedWeight / totalWeight) : 0;
  const englishTokens = [...queryTokens].filter(token => /^[a-z0-9]/.test(token));
  const matchedEnglish = englishTokens.filter(token => candidateTokens.has(token)).length;
  const minMatched = queryTokens.size <= 3 ? 1 : 2;
  const minScore = queryTokens.size <= 3 ? 0.6 : 0.34;
  return { score, matched, matchedEnglish, tokenCount: queryTokens.size, accepted: matched >= minMatched && score >= minScore };
}

function cleanQuery(value) {
  return String(value ?? '')
    .replace(/^[#*>\-\d.\s]+/, '')
    .replace(/^(配图|插图|图片)[:：]?\s*/, '')
    .replace(/[「」《》【】"'`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}
const unique = values => [...new Set(values.filter(Boolean))];

function asciiWords(text) {
  return [...String(text ?? '').matchAll(/[A-Za-z][A-Za-z0-9+#.]{2,}/g)]
    .map(match => match[0])
    .filter(word => !stopwords.has(word.toLowerCase()));
}
/** 搜图用紧凑短语：优先英文产品/工具名，中文短语最多取两段，避免长句让搜索引擎跑偏。 */
function compactQuery(text) {
  const parts = cleanQuery(text).split(/[\s,，、·：:；;/]+/).filter(Boolean);
  const english = unique(asciiWords(parts.join(' ')));
  if (english.length >= 2) return english.slice(0, 2).join(' ');
  return parts.slice(0, 2).join(' ').slice(0, 80);
}
function deriveQueries({ title, outline, imageBriefs }) {
  const headings = (outline || []).filter(value => typeof value === 'string').slice(0, 4);
  const sources = [...(imageBriefs || []), ...headings, title];
  const english = unique(asciiWords(sources.join(' ')));
  const candidates = [];
  if (english.length >= 2) candidates.push(english.slice(0, 2).join(' '));
  for (const source of sources) candidates.push(compactQuery(source));
  const specific = unique(candidates).filter(query => tokenize(query).size >= 2);
  if (specific.length) return specific.slice(0, 3);
  return [cleanQuery(`${title} ${headings[0] || '工作流程'}`)].filter(Boolean).slice(0, 1);
}

/** 由文章自身的大纲与模型生成 2~3 个具体检索词；模型不可用时回落到大纲与章节标题。 */
export async function buildSearchQueries({ title = '', outline = [], imageBriefs = [], styleName = '', model = null, max = 3 } = {}) {
  const derived = deriveQueries({ title, outline, imageBriefs });
  if (queryModelDisabled() || !model || typeof model.articleJson !== 'function') return derived;
  try {
    const call = Promise.resolve().then(() => model.articleJson(
      '你是图片编辑。依据文章标题、大纲和配图说明，生成用于联网搜图的紧凑关键词。返回 JSON：queries 字符串数组（最多 3 项），每项 1~3 个词，优先使用文章里的英文产品名、工具名和具体对象，中文短语保持简短。避免长句与「背景」「概念」「插图」「示例」这类泛词，不要输出解释。',
      { title, outline: (outline || []).slice(0, 6), imageBriefs: (imageBriefs || []).slice(0, 3), style: styleName },
    ));
    call.catch(() => {});
    const result = await Promise.race([
      call,
      new Promise((_resolve, reject) => setTimeout(() => reject(new Error('配图检索词生成超时')), queryModelTimeoutMs)),
    ]);
    const list = Array.isArray(result?.queries) ? result.queries
      : Array.isArray(result?.keywords) ? result.keywords
        : Array.isArray(result?.imageQueries) ? result.imageQueries : [];
    const clean = unique(list.filter(item => typeof item === 'string').map(cleanQuery))
      .filter(query => tokenize(query).size >= 2);
    if (clean.length) return clean.slice(0, max);
  } catch { /* 回落到文章自身大纲 */ }
  return derived;
}

/** 检索词必须带文章主体；模型返回 agent evaluation 这类泛词时，用热点/产品名重写。 */
export function ensureSpecificQuery({ query = '', brief = '', title = '', sources = [], section = 0, kind = 'concept' } = {}) {
  const labels = (sources || []).map(source => cleanQuery(String(source?.label || source?.title || source || '').replace(/^[^·]*·\s*/, ''))).filter(Boolean);
  const productWords = unique(asciiWords(`${title} ${brief}`));
  const anchors = [...labels, ...productWords];
  const queryTokens = tokenize(query);
  const matched = anchors.some(anchor => {
    const anchorTokens = tokenize(anchor);
    if (!anchorTokens.size) return false;
    let overlap = 0;
    for (const token of anchorTokens) if (queryTokens.has(token)) overlap += 1;
    return overlap >= Math.min(2, anchorTokens.size);
  });
  if (matched && tokenize(query).size >= 2) return cleanQuery(query);
  const suffix = kind === 'photo' ? '现场 实拍' : kind === 'screenshot' ? '界面 截图' : '图解';
  const anchor = labels.length ? labels[Math.abs(section) % labels.length] : productWords.slice(0, 2).join(' ');
  return cleanQuery(`${anchor || cleanQuery(brief) || cleanQuery(title)} ${suffix}`).slice(0, 100);
}

export const imageSlotKinds = ['photo', 'screenshot', 'diagram', 'chart', 'timeline', 'concept', 'none'];
const imageSlotSources = ['hotspot', 'official', 'web'];

export function articleSections(content = '') {
  const text = String(content || '');
  const headings = [...text.matchAll(/^##\s+(.+)$/gm)].map(match => match[1].trim());
  return [{ heading: '引言', text: text.split(/^##\s+/m)[0].slice(0, 600) },
    ...headings.map((heading, index) => ({ heading, text: text.split(/^##\s+/m)[index + 1]?.slice(0, 600) || '' }))];
}

function kindFromText(text) {
  const value = String(text || '');
  if (/截图|界面|页面|官网|控制台|后台/.test(value)) return 'screenshot';
  if (/实拍|照片|现场|实景|真机/.test(value)) return 'photo';
  if (/时间线|时间轴|历程|阶段|演变/.test(value)) return 'timeline';
  if (/数据图|图表|柱状图|折线图|对比图|占比|统计图/.test(value)) return 'chart';
  if (/流程|结构|链路|架构|闭环|示意|图解|检查表|清单/.test(value)) return 'diagram';
  return 'concept';
}

function fallbackImageSlots({ title = '', outline = [], imageBriefs = [], content = '', max = 3, preferReal = false }) {
  const sections = articleSections(content);
  const briefs = imageBriefs.filter(item => typeof item === 'string' && item.trim());
  const slots = [];
  const count = Math.min(max, Math.max(briefs.length, Math.min(sections.length, 3)));
  for (let index = 0; index < count; index += 1) {
    const brief = cleanQuery(briefs[index] || outline[index] || sections[Math.min(index, sections.length - 1)]?.heading || title);
    let kind = kindFromText(brief);
    if (preferReal && !/柱状图|折线图|数据图|对比图|时间线|时间轴|历程/.test(brief)) {
      kind = /DeepSeek|OpenClaw|Harness|MCP|Agent|API|工具|模型|界面|配置|评测|数据/.test(`${brief} ${title}`) ? 'screenshot' : 'photo';
    }
    slots.push({
      section: Math.min(index, sections.length - 1),
      heading: sections[Math.min(index, sections.length - 1)]?.heading || '',
      sectionText: sections[Math.min(index, sections.length - 1)]?.text?.slice(0, 500) || '',
      kind,
      query: compactQuery(brief) || compactQuery(title),
      brief,
      source: kind === 'photo' || kind === 'screenshot' ? 'hotspot' : 'web',
      reason: '依据文章大纲和配图说明确定',
    });
  }
  return slots;
}

/** 每个插图位独立决策：类型、来源、章节和是否需要配图都由文章 agent 判断。 */
export async function planImageSlots({ title = '', digest = '', outline = [], imageBriefs = [], content = '', sources = [], model = null, max = 3, preferReal = false } = {}) {
  const sections = articleSections(content);
  if (queryModelDisabled() || !model || typeof model.articleJson !== 'function') {
    return fallbackImageSlots({ title, outline, imageBriefs, content, max, preferReal });
  }
  try {
    const call = Promise.resolve().then(() => model.articleJson(
      `你是公众号配图编辑。请为文章决定少量、真正能帮助理解的配图位置，以及每处应该用什么类型的图片。返回 JSON：slots 数组（最多 3 项），每项 {section:number, heading:string, kind:string, query:string, brief:string, source:string, reason:string}。section 0 表示标题后的引言，1..N 表示对应 ## 章节。kind 只能是 photo（真实场景照片）、screenshot（真实产品或网页界面截图）、diagram（流程/结构图）、chart（数据图表）、timeline（时间线）、concept（抽象概念插图）、none（不需要配图）。source 只能是 hotspot（热点/证据页面）、official（官方页面）、web（网络搜图）。brief 必须是可直接交给图片模型的自包含视觉 brief，写清楚具体主体、动作/关系、场景和构图，不要只写“科技感”“概念图”“配一张图”；query 必须包含文章主体或明确产品/事件名，不能使用 agent evaluation、AI、工具调用等泛词。${preferReal ? '用户要求真实配图优先：每个需要配图的位置优先标 photo 或 screenshot；只有文章明确要展示统计或时间顺序时才标 chart/timeline。找不到真实图片时程序会跳过该位置。' : ''}不要给纯文字章节凑图，不要输出其他字段。`,
      {
        title, digest: String(digest || '').slice(0, 240),
        outline: (outline || []).slice(0, 8), imageBriefs: (imageBriefs || []).slice(0, 4),
        sections: sections.map((section, index) => ({ section: index, heading: section.heading, text: section.text.slice(0, 220) })),
        sources: (sources || []).slice(0, 6).map(source => ({ label: String(source.label || source.title || '').slice(0, 100), url: source.url || '' })),
      },
    ));
    call.catch(() => {});
    const result = await Promise.race([
      call,
      new Promise((_resolve, reject) => setTimeout(() => reject(new Error('配图位置规划超时')), queryModelTimeoutMs)),
    ]);
    if (!Array.isArray(result?.slots)) throw new Error('模型未返回 slots');
    const seen = new Set();
    const slots = [];
    for (const raw of result.slots) {
      const section = Number(raw?.section);
      let kind = String(raw?.kind || '');
      if (!Number.isInteger(section) || section < 0 || section >= sections.length || seen.has(section)) continue;
      if (!imageSlotKinds.includes(kind)) continue;
      seen.add(section);
      const heading = cleanQuery(raw.heading) || sections[section].heading;
      const brief = cleanQuery(raw.brief) || heading || cleanQuery(title);
      if (preferReal && ['diagram', 'chart', 'timeline', 'concept'].includes(kind)
        && !/柱状图|折线图|数据图|对比图|时间线|时间轴|历程/.test(brief)) {
        kind = /DeepSeek|OpenClaw|Harness|MCP|Agent|API|工具|模型|界面|配置|评测|数据/.test(`${brief} ${title}`) ? 'screenshot' : 'photo';
      }
      slots.push({
        section, heading, sectionText: sections[section].text.slice(0, 500), kind,
        query: compactQuery(raw.query) || compactQuery(brief) || compactQuery(title),
        brief,
        source: imageSlotSources.includes(raw.source) ? raw.source : (kind === 'photo' || kind === 'screenshot' ? 'hotspot' : 'web'),
        reason: cleanQuery(raw.reason) || '模型按小节内容判断',
      });
      if (slots.length >= max) break;
    }
    return slots;
  } catch {
    return fallbackImageSlots({ title, outline, imageBriefs, content, max, preferReal });
  }
}

/** 让文章 agent 读候选图片标题与文章要点，自己挑出真正相关的图片。 */
export async function rankCandidatesWithModel({ candidates, context = {}, query = '', model = null, max = 3 } = {}) {
  if (queryModelDisabled() || !model || typeof model.articleJson !== 'function' || !candidates.length) return null;
  const list = candidates.slice(0, 12).map((candidate, index) => ({
    index, title: String(candidate.title || '').slice(0, 140), page: hostname(candidate.page || candidate.url),
    image: String(candidate.url || '').split('/').pop()?.slice(0, 100) || '',
  }));
  try {
    const call = Promise.resolve().then(() => model.articleJson(
      `你是公众号图片编辑。下面是文章信息、当前配图说明和联网搜到的候选图片标题与来源站。只选出能直接解释当前配图说明的真实场景、产品界面、流程图、结构图或数据图表，返回 JSON：selected 数字数组（候选 index，最多 3 项；没有合适的返回空数组），reasons 对象（键为 index 字符串，值为一句中文理由）。禁止选择 logo、图标、二维码、商品图、文章封面、标题卡、纯文字图、宣传图，以及只与文章某个产品名有关但不能解释当前配图说明的图片。标题明确说明是真实场景、产品界面、流程图、结构图或数据图表时可以选择；只有标题无法判断图片内容时才不选。${context.sourcePage ? '候选来自热点、证据或官方页面；标题、alt 或图片 URL 中出现产品名、场景名、聊天、界面、流程等关键词时，可视为能判断图片内容并选择。' : ''}不要输出其他字段。`,  
      {
        title: String(context.title || '').slice(0, 120),
        outline: (context.outline || []).slice(0, 4),
        imageBriefs: (context.imageBriefs || []).slice(0, 3),
        currentBrief: String(context.currentBrief || context.imageBriefs?.[0] || '').slice(0, 240),
        query, candidates: list,
      },
    ));
    call.catch(() => {});
    const result = await Promise.race([
      call,
      new Promise((_resolve, reject) => setTimeout(() => reject(new Error('候选图筛选超时')), queryModelTimeoutMs)),
    ]);
    if (!Array.isArray(result?.selected)) return null;
    const selected = result.selected.filter(index => Number.isInteger(index) && index >= 0 && index < list.length).slice(0, max);
    return { selected, reasons: result.reasons && typeof result.reasons === 'object' ? result.reasons : {}, mode: 'model' };
  } catch { return null; }
}

/** 检索高相关网络图片；候选必须同时通过域名过滤、去重与相关性阈值。 */
export async function findOnlineImage(query, { fetchImpl = fetch, importImpl = importMediaFromUrl, usedKeys = new Set(), relevanceQuery = '', context = {}, model = null, onTrace = null, maxImages = 1 } = {}) {
  const text = String(query ?? '').trim().slice(0, 160);
  const scoreText = String(relevanceQuery || text).trim().slice(0, 240);
  const trace = entry => { try { onTrace?.({ ...entry, query: text }); } catch { /* 溯源不影响配图 */ } };
  if (!text || searchDisabled()) { trace({ type: 'skipped', reason: searchDisabled() ? '在线检索已禁用' : '检索词为空' }); return null; }
  let endpoint;
  try {
    endpoint = new URL(searchUrl());
    endpoint.searchParams.set('q', text);
    endpoint.searchParams.set('qft', '+filterui:license-L1');
  } catch { trace({ type: 'skipped', reason: '搜索地址无效' }); return null; }
  trace({ type: 'search', searchUrl: endpoint.href, searchHost: hostname(endpoint.href) });
  let html;
  try {
    const response = await fetchImpl(endpoint, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GaoxuIllustration/1.0)', Accept: 'text/html' },
      signal: AbortSignal.timeout(searchTimeoutMs),
    });
    if (!response?.ok) { trace({ type: 'search-failed', reason: `HTTP ${response?.status ?? '未知'}` }); return null; }
    html = await response.text();
  } catch (error) { trace({ type: 'search-failed', reason: error?.message || '网络错误' }); return null; }

  const allowed = [];
  for (const candidate of parseImageSearchHtml(html)) {
    const page = candidate.page || candidate.url;
    const base = { page, pageHost: hostname(page), imageHost: hostname(candidate.url), imageUrl: candidate.url, title: String(candidate.title || '').slice(0, 90) };
    if (!candidateAllowed(candidate)) { trace({ type: 'rejected', ...base, reason: '域名或标题过滤（水印站/商品图/logo/壁纸）' }); continue; }
    if (usedKeys.has(imageKey(candidate.url))) { trace({ type: 'rejected', ...base, reason: '这张图已用过' }); continue; }
    const relevance = relevanceScore(scoreText, candidate);
    trace({ type: 'candidate', ...base, score: Number(relevance.score.toFixed(2)), matched: relevance.matched, keywordAccepted: relevance.accepted });
    allowed.push({ ...candidate, relevance });
  }

  const modelRank = await rankCandidatesWithModel({ candidates: allowed, context, query: text, model, max: maxImages });
  let ordered;
  if (modelRank) {
    trace({ type: 'model-rank', selected: modelRank.selected, reasons: modelRank.reasons });
    ordered = modelRank.selected.map(index => ({ ...allowed[index], modelReason: String(modelRank.reasons[String(index)] || '') }));
  } else {
    ordered = allowed
      .filter(candidate => candidate.relevance.accepted)
      .sort((left, right) => (Number(preferred(right)) - Number(preferred(left))) * 0.2 + right.relevance.score - left.relevance.score)
      .slice(0, maxDownloads);
    trace({ type: 'keyword-rank', selected: ordered.map(candidate => candidate.url) });
  }

  for (const candidate of ordered) {
    try {
      const item = await importImpl(candidate.url, {
        name: '网络配图',
        caption: `配图：${text}`,
        source: `网络素材 · ${hostname(candidate.page)} · 发布前请核实授权`,
        fetchImpl, timeoutMs: downloadTimeoutMs,
      });
      trace({ type: 'selected', page: candidate.page || candidate.url, pageHost: hostname(candidate.page || candidate.url), imageUrl: candidate.url, title: String(candidate.title || '').slice(0, 90), score: Number(candidate.relevance.score.toFixed(2)), reason: candidate.modelReason || '关键词匹配' });
      return {
        ...item,
        illustrationKey: imageKey(candidate.url),
        illustrationOrigin: 'online',
        illustrationRelevance: Number(candidate.relevance.score.toFixed(2)),
        illustrationQuery: text,
        illustrationRelevanceQuery: scoreText,
        illustrationPage: candidate.page || '',
        illustrationPageHost: hostname(candidate.page || candidate.url),
        illustrationImageUrl: candidate.url,
        illustrationModelReason: candidate.modelReason || '',
      };
    } catch (error) { trace({ type: 'download-failed', imageUrl: candidate.url, reason: error?.message || '下载失败' }); }
  }
  return null;
}

function imageServiceConfig() {
  const baseUrl = String(process.env.IMAGE_BASE_URL || '').trim().replace(/\/$/, '');
  const apiKey = String(process.env.IMAGE_API_KEY || '').trim();
  const model = String(process.env.IMAGE_MODEL || '').trim();
  return baseUrl && apiKey && model ? { baseUrl, apiKey, model } : null;
}

/** 已配置图片服务时生成插图；服务报错直接回落到本地绘制。 */
export async function generateWithImageService({
  query,
  title = '',
  sectionHeading = '',
  sectionText = '',
  brief = '',
  kind = 'concept',
  styleName = '',
  color = '',
  context = {},
  fetchImpl = fetch,
  importImpl = importMediaFromUrl,
} = {}) {
  const config = imageServiceConfig();
  if (!config) return null;
  const size = /^\d{2,4}x\d{2,4}$/.test(String(process.env.IMAGE_SIZE || '')) ? process.env.IMAGE_SIZE : '1024x1024';
  const prompt = buildImageGenerationPrompt({
    title,
    sectionHeading: sectionHeading || context.sectionHeading,
    sectionText: sectionText || context.sectionText,
    brief: brief || context.currentBrief,
    query,
    kind,
    styleName,
    color,
    aspect: imageAspect(size),
  });
  let payload;
  try {
    const response = await fetchImpl(`${config.baseUrl}/images/generations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(generationTimeoutMs),
      body: JSON.stringify({ model: config.model, prompt, n: 1, size, response_format: 'b64_json' }),
    });
    if (!response?.ok) return null;
    payload = await response.json();
  } catch { return null; }
  const first = payload?.data?.[0];
  if (typeof first?.b64_json === 'string' && first.b64_json) {
    const buffer = Buffer.from(first.b64_json, 'base64');
    try {
      const item = saveMedia(buffer, { name: 'AI 配图', caption: `${kind === 'concept' ? '概念插图' : `${kind} 示意图`}`, source: `AI 生成 · ${config.model}` });
      return { ...item, illustrationKey: `ai:${sha256(buffer)}`, illustrationOrigin: 'ai', illustrationRelevance: 0, illustrationQuery: String(query || ''), illustrationPrompt: prompt };
    } catch { return null; }
  }
  if (typeof first?.url === 'string' && /^https:\/\//i.test(first.url)) {
    try {
      const item = await importImpl(first.url, {
        name: 'AI 配图', caption: `${kind === 'concept' ? '概念插图' : `${kind} 示意图`}`, source: `AI 生成 · ${config.model} · 服务返回图片地址`,
        fetchImpl, timeoutMs: downloadTimeoutMs,
      });
      return { ...item, illustrationKey: `ai:${imageKey(first.url)}`, illustrationOrigin: 'ai', illustrationRelevance: 0, illustrationQuery: String(query || ''), illustrationPrompt: prompt };
    } catch { return null; }
  }
  return null;
}

// ── 本地绘制：纯 Node 生成 4 种版式的 PNG，不依赖画布或本机字体 ──────────
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();
function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}
function hexToRgb(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!match) return [40, 118, 94];
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}
const blend = (a, b, t) => Math.round(a + (b - a) * t);
const inCircle = (x, y, cx, cy, radius) => (x - cx) ** 2 + (y - cy) ** 2 < radius ** 2;
const inRect = (x, y, left, top, width, height) => x >= left && x <= left + width && y >= top && y <= top + height;

const inRoundRect = (x,y,left,top,width,height,radius) => {
  if (!inRect(x,y,left,top,width,height)) return false;
  const cx=x<left+radius?left+radius:x>left+width-radius?left+width-radius:x;
  const cy=y<top+radius?top+radius:y>top+height-radius?top+height-radius:y;
  return (x-cx)**2+(y-cy)**2<=radius**2;
};
const inLine = (x,y,x1,y1,x2,y2,thickness=5) => {
  const dx=x2-x1,dy=y2-y1,length2=dx*dx+dy*dy||1;
  const t=Math.max(0,Math.min(1,((x-x1)*dx+(y-y1)*dy)/length2));
  const px=x1+t*dx,py=y1+t*dy;
  return (x-px)**2+(y-py)**2 <= thickness*thickness;
};
const inTriangle = (x,y,a,b,c) => {
  const sign=(px,py,p1,p2)=>(px-p2[0])*(p1[1]-p2[1])-(p1[0]-p2[0])*(py-p2[1]);
  const d1=sign(x,y,a,b),d2=sign(x,y,b,c),d3=sign(x,y,c,a);
  return !((d1<0||d2<0||d3<0)&&(d1>0||d2>0||d3>0));
};


// 5x7 点阵字模：本地示意图直接写出文章里的英文工具/产品名，让图片带上主题信息。
const glyphs = {
  'A': ['01110','10001','10001','11111','10001','10001','10001'],
  'B': ['11110','10001','10001','11110','10001','10001','11110'],
  'C': ['01111','10000','10000','10000','10000','10000','01111'],
  'D': ['11110','10001','10001','10001','10001','10001','11110'],
  'E': ['11111','10000','10000','11110','10000','10000','11111'],
  'F': ['11111','10000','10000','11110','10000','10000','10000'],
  'G': ['01111','10000','10000','10111','10001','10001','01111'],
  'H': ['10001','10001','10001','11111','10001','10001','10001'],
  'I': ['01110','00100','00100','00100','00100','00100','01110'],
  'J': ['00111','00010','00010','00010','00010','10010','01100'],
  'K': ['10001','10010','10100','11000','10100','10010','10001'],
  'L': ['10000','10000','10000','10000','10000','10000','11111'],
  'M': ['10001','11011','10101','10101','10001','10001','10001'],
  'N': ['10001','11001','10101','10011','10001','10001','10001'],
  'O': ['01110','10001','10001','10001','10001','10001','01110'],
  'P': ['11110','10001','10001','11110','10000','10000','10000'],
  'Q': ['01110','10001','10001','10001','10101','10010','01101'],
  'R': ['11110','10001','10001','11110','10100','10010','10001'],
  'S': ['01111','10000','10000','01110','00001','00001','11110'],
  'T': ['11111','00100','00100','00100','00100','00100','00100'],
  'U': ['10001','10001','10001','10001','10001','10001','01110'],
  'V': ['10001','10001','10001','10001','10001','01010','00100'],
  'W': ['10001','10001','10001','10101','10101','11011','10001'],
  'X': ['10001','10001','01010','00100','01010','10001','10001'],
  'Y': ['10001','10001','01010','00100','00100','00100','00100'],
  'Z': ['11111','00001','00010','00100','01000','10000','11111'],
  '0': ['01110','10001','10011','10101','11001','10001','01110'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  '2': ['01110','10001','00001','00010','00100','01000','11111'],
  '3': ['11111','00010','00100','00010','00001','10001','01110'],
  '4': ['00010','00110','01010','10010','11111','00010','00010'],
  '5': ['11111','10000','11110','00001','00001','10001','01110'],
  '6': ['00110','01000','10000','11110','10001','10001','01110'],
  '7': ['11111','00001','00010','00100','01000','01000','01000'],
  '8': ['01110','10001','10001','01110','10001','10001','01110'],
  '9': ['01110','10001','10001','01111','00001','00010','01100'],
  '-': ['00000','00000','00000','11111','00000','00000','00000'],
  '.': ['00000','00000','00000','00000','00000','01100','01100'],
  '/': ['00001','00001','00010','00100','01000','10000','10000'],
  ' ': ['00000','00000','00000','00000','00000','00000','00000'],
};
function textOverlay({ width, height, text, scale = 4, left = 70, top = 34 }) {
  const overlay = new Uint8Array(width * height);
  const chars = String(text || '').toUpperCase().slice(0, 24).split('');
  let cursor = left;
  for (const char of chars) {
    const rows = glyphs[char] || glyphs[' '];
    for (let row = 0; row < 7; row += 1) {
      for (let column = 0; column < 5; column += 1) {
        if (rows[row][column] !== '1') continue;
        for (let dy = 0; dy < scale; dy += 1) {
          for (let dx = 0; dx < scale; dx += 1) {
            const x = cursor + column * scale + dx;
            const y = top + row * scale + dy;
            if (x >= 0 && x < width && y >= 0 && y < height) overlay[y * width + x] = 1;
          }
        }
      }
    }
    cursor += 6 * scale;
  }
  return overlay;
}

/** 4 种版式按 seed 选择，同一批文章的示意图不会长得一样。 */
export function drawConceptPng({ width = 960, height = 540, seed = '', color = '#28765e', variant = null, label = '', topic = '', kind = 'concept' } = {}) {
  const hash = createHash('sha256').update(String(seed)).digest();
  const layout = Number.isInteger(variant) ? Math.abs(variant) % 4 : hash[3] % 4;
  const [ar, ag, ab] = hexToRgb(color);
  const [sr, sg, sb] = [blend(ar, hash[4], 0.45), blend(ag, hash[5], 0.45), blend(ab, hash[6], 0.45)];
  const circleX = Math.round(width * (0.68 + (hash[1] / 255) * 0.12));
  const circleY = Math.round(height * (0.28 + (hash[2] / 255) * 0.18));
  const lineCount = 4 + hash[7] % 3;
  const topicText=`${topic} ${seed}`;
  const shopping=/采购|购物|订单|商品|购买|购物车|比价/.test(topicText);
  const chat=/群聊|机器人|聊天|助手|对话|客户/.test(topicText);
  const technical=/DeepSeek|OpenClaw|Harness|MCP|Agent|API|工具|调用|评测/.test(topicText);
  const visibleLabel=label|| (kind==='chart'?'DATA CHART':kind==='timeline'?'TIMELINE':shopping?'SHOPPING LIST':technical?'TOOL FLOW':'ARTICLE FLOW');
  const overlay = textOverlay({ width, height, text: visibleLabel, scale: 4, left: 70, top: 30 });
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const stride = width * 3 + 1;
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const vertical = layout % 2 ? x / width : y / height;
      let r = blend(250, ar, 0.07 + vertical * 0.16);
      let g = blend(252, ag, 0.07 + vertical * 0.16);
      let b = blend(248, ab, 0.07 + vertical * 0.16);
      if ((kind === 'concept' || kind === 'diagram') && (layout === 0 || layout === 1)) {
        const cardLeft = layout === 0 ? 86 : width - 552 - 34;
        const cardTop = 94 + (hash[8] % 3) * 14;
        if (inCircle(x, y, circleX, circleY, 145)) { r = blend(r, ar, 0.42); g = blend(g, ag, 0.42); b = blend(b, ab, 0.42); }
        if (inCircle(x, y, circleX - 210, circleY + 155, 64)) { r = blend(r, sr, 0.3); g = blend(g, sg, 0.3); b = blend(b, sb, 0.3); }
        if (inRect(x, y, cardLeft, cardTop, 466, 330)) {
          const border = x < cardLeft + 4 || x > cardLeft + 462 || y < cardTop + 4 || y > cardTop + 326;
          r = border ? ar : 255; g = border ? ag : 255; b = border ? ab : 255;
          if (!border) {
            const line = y > cardTop + 46 && y < cardTop + 286 && ((y - cardTop - 46) % 44) < 8
              && x > cardLeft + 34 && x < cardLeft + 424 - ((y - cardTop - 46) / 44) * 22;
            if (line) { r = blend(255, ar, 0.18); g = blend(255, ag, 0.18); b = blend(255, ab, 0.18); }
            if (inRect(x, y, cardLeft + 34, cardTop + 14, 140, 14)) { r = ar; g = ag; b = ab; }
          }
        }
      } else if ((kind === 'concept' || kind === 'diagram') && layout === 2) {
        if (inCircle(x, y, width * 0.82, height * 0.22, 170)) { r = blend(r, ar, 0.35); g = blend(g, ag, 0.35); b = blend(b, ab, 0.35); }
        for (let index = 0; index < lineCount; index += 1) {
          const top = 110 + index * 76;
          if (inRect(x, y, 70, top, 620 - index * 28, 42)) {
            r = index % 2 ? blend(255, ar, 0.16) : 255;
            g = index % 2 ? blend(255, ag, 0.16) : 255;
            b = index % 2 ? blend(255, ab, 0.16) : 255;
          }
        }
        if (inRect(x, y, 70, 84, 150, 12)) { r = ar; g = ag; b = ab; }
      } else if (kind === 'concept' || kind === 'diagram') {
        for (let rowIndex = 0; rowIndex < 2; rowIndex += 1) {
          for (let columnIndex = 0; columnIndex < 3; columnIndex += 1) {
            const left = 120 + columnIndex * 240;
            const top = 110 + rowIndex * 180;
            if (inRect(x, y, left, top, 190, 140)) {
              const border = x < left + 4 || x > left + 186 || y < top + 4 || y > top + 136;
              const fill = (rowIndex + columnIndex) % 2 ? [sr, sg, sb] : [255, 255, 255];
              r = border ? ar : fill[0]; g = border ? ag : fill[1]; b = border ? ab : fill[2];
            }
          }
        }
        if (inRect(x, y, 48, 70, 14, 400)) { r = ar; g = ag; b = ab; }
      }
      // 图片类型由文章 agent 决策：图表画数据柱，时间线画节点，流程图按主题画语义结构。
      if (kind === 'chart') {
        const axis = inLine(x,y,120,420,850,420,5) || inLine(x,y,120,120,120,420,5);
        if (axis) { r=ar; g=ag; b=ab; }
        for (let index=0; index<6; index+=1) {
          const barHeight = 70 + (hash[index+2] % 220);
          const left = 180 + index*108;
          const top = 420 - barHeight;
          if (inRoundRect(x,y,left,top,62,barHeight,8)) {
            const fill = index % 2 ? [sr,sg,sb] : [ar,ag,ab];
            r=fill[0]; g=fill[1]; b=fill[2];
          }
          if (inRect(x,y,left+6,438,50,6)) { r=blend(255,ar,0.3); g=blend(255,ag,0.3); b=blend(255,ab,0.3); }
        }
      } else if (kind === 'timeline') {
        if (inLine(x,y,90,300,870,300,5)) { r=ar; g=ag; b=ab; }
        for (let index=0; index<4; index+=1) {
          const cx=140+index*215;
          if (inCircle(x,y,cx,300,18)) { r=ar; g=ag; b=ab; }
          const top=index%2?350:150;
          if (inRoundRect(x,y,cx-70,top,140,96,12)) { r=255; g=255; b=255; }
          if (inRect(x,y,cx-48,top+24,96,7)||inRect(x,y,cx-48,top+46,70,7)) { r=blend(255,ar,0.25); g=blend(255,ag,0.25); b=blend(255,ab,0.25); }
          if (inLine(x,y,cx,index%2?318:282,cx,index%2?350:246,3)) { r=ar; g=ag; b=ab; }
        }
      } else if (shopping || chat) {
        const bubble1=inRoundRect(x,y,62,136,260,94,18)||inTriangle(x,y,[92,218],[125,218],[104,244]);
        const bubble2=inRoundRect(x,y,120,252,238,82,18)||inTriangle(x,y,[286,318],[317,318],[302,346]);
        const listCard=inRoundRect(x,y,438,120,270,258,16);
        const cartBody=shopping&&(inLine(x,y,764,265,898,265,7)||inLine(x,y,778,272,795,340,7)||inLine(x,y,795,340,882,340,7)
          ||inLine(x,y,787,292,890,292,6)||inLine(x,y,790,316,886,316,6)||inCircle(x,y,813,367,12)||inCircle(x,y,870,367,12));
        if(bubble1||bubble2||listCard){r=255;g=255;b=255;}
        if(inRoundRect(x,y,460,144,122,16,5)){r=ar;g=ag;b=ab;}
        for(let rowIndex=0;rowIndex<4;rowIndex+=1){
          const yy=188+rowIndex*42;
          const box=inRoundRect(x,y,462,yy,18,18,4);
          const tick=inLine(x,y,466,yy+9,470,yy+13,2)||inLine(x,y,470,yy+13,477,yy+5,2);
          const listLine=inRoundRect(x,y,492,yy+6,150-(rowIndex%2)*34,6,3);
          if(box){r=blend(255,ar,0.12);g=blend(255,ag,0.12);b=blend(255,ab,0.12);}
          if(tick||listLine){r=ar;g=ag;b=ab;}
        }
        if(inRect(x,y,174,157,94,7)||inRect(x,y,174,178,120,7)||inRect(x,y,174,272,110,7)||inRect(x,y,174,293,76,7)){r=blend(255,ar,0.4);g=blend(255,ag,0.4);b=blend(255,ab,0.4);}
        if(cartBody){r=ar;g=ag;b=ab;}
        if(inLine(x,y,357,204,421,204,4)||inTriangle(x,y,[421,194],[437,204],[421,214])){r=ar;g=ag;b=ab;}
      } else if (technical) {
        const center=inRoundRect(x,y,355,210,250,116,22);
        const leftNode=inRoundRect(x,y,60,134,210,92,16);
        const topNode=inRoundRect(x,y,690,112,210,88,16);
        const lowerNode=inRoundRect(x,y,690,328,210,88,16);
        if(center||leftNode||topNode||lowerNode){r=255;g=255;b=255;}
        if(inLine(x,y,270,180,342,230,6)||inLine(x,y,606,234,681,164,6)||inLine(x,y,606,302,681,370,6)
          ||inTriangle(x,y,[340,219],[357,232],[337,239])||inTriangle(x,y,[677,153],[697,152],[686,172])||inTriangle(x,y,[677,361],[695,377],[676,382])){r=ar;g=ag;b=ab;}
        if(inRoundRect(x,y,405,235,150,12,5)||inRoundRect(x,y,83,164,152,8,4)||inRoundRect(x,y,710,138,130,7,3)||inRoundRect(x,y,710,354,130,7,3)){r=ar;g=ag;b=ab;}
      }
      if (overlay && overlay[y * width + x]) { r = ar; g = ag; b = ab; }
      const offset = row + 1 + x * 3;
      raw[offset] = r; raw[offset + 1] = g; raw[offset + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 单张配图：真实图片走来源检索；概念/结构图走图片服务，再回落本地绘制。 */
export async function createIllustration({ query = '', title = '', styleName = '', color = '#28765e', fetchImpl = fetch, importImpl = importMediaFromUrl, usedKeys = new Set(), variantIndex = 0, relevanceQuery = '', context = {}, model = null, onTrace = null, kind = 'concept', allowDrawn = false, brief = '' } = {}) {
  const trace = entry => { try { onTrace?.({ ...entry, query, kind }); } catch { /* 溯源不影响配图 */ } };
  const requiresRealSource = kind === 'photo' || kind === 'screenshot';
  if (requiresRealSource) {
    const online = await findOnlineImage(query, { fetchImpl, importImpl, usedKeys, relevanceQuery, context: { ...context, kind }, model, onTrace });
    if (online && !usedKeys.has(online.illustrationKey)) return { ...online, illustrationKind: kind };
    const catalog = kind === 'photo' && process.env.ILLUSTRATION_PHOTO_CATALOG_ENABLED === '1'
      ? await findRealPhoto({ query, brief, title, usedKeys, fetchImpl, importImpl, onTrace })
      : null;
    if (catalog && !usedKeys.has(catalog.illustrationKey)) return catalog;
  }
  if (!allowDrawn) {
    trace({ type: 'skipped', reason: '真实配图优先：没有找到可用真实图片，本节留空' });
    return null;
  }
  // 真实照片和界面截图必须来自真实页面；找不到就跳过，不用生成图伪造现场。
  if (requiresRealSource) {
    trace({ type: 'skipped', reason: `没有找到合适的真实${kind === 'photo' ? '照片' : '界面截图'}，本位置不配图` });
    return null;
  }
  // 概念图、流程图、图表和时间线不再先搜泛化图片，避免「标题相关但画面不对应」。
  const generated = await generateWithImageService({ query, title, styleName, color, brief, kind, context, fetchImpl, importImpl });
  if (generated && !usedKeys.has(generated.illustrationKey)) {
    trace({ type: 'ai-generated', reason: '依据完整文章语境生成示意图' });
    return { ...generated, illustrationKind: kind };
  }
  const label = unique(asciiWords(`${query} ${title}`)).slice(0, 2).join(' ').toUpperCase();
  const buffer = drawConceptPng({
    seed: `${title}|${query}|${variantIndex}|${usedKeys.size}`,
    color, variant: variantIndex, label, topic: `${query} ${title}`, kind,
  });
  const kindLabel = { diagram: '流程/结构图', chart: '数据图表', timeline: '时间线图', concept: '概念插图' }[kind] || '结构示意图';
  const item = saveMedia(buffer, {
    name: `${title || '文章'} ${kindLabel} ${variantIndex + 1}`,
    caption: query ? `依据「${query}」生成的${kindLabel}` : `依据文章要点生成的${kindLabel}`,
    source: '本地绘制 · 图片服务不可用',
  });
  trace({ type: 'drawn', label, kind, reason: '图片服务不可用，使用确定性结构图兜底' });
  return { ...item, illustrationKey: `drawn:${sha256(buffer)}`, illustrationOrigin: 'drawn', illustrationRelevance: 0, illustrationQuery: String(query || ''), illustrationLabel: label, illustrationKind: kind };
}
