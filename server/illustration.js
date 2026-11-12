import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { saveMedia, importMediaFromUrl } from './article-media.js';

/**
 * 文章配图：让文章生成链路自己给出检索词，联网查找高相关图片；
 * 未达到相关性阈值时改用图片服务或本地绘制。任何一步失败都不影响文章生成。
 */

const searchTimeoutMs = 8_000;
const downloadTimeoutMs = 12_000;
const generationTimeoutMs = 20_000;
const queryModelTimeoutMs = 12_000;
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
const preferredDomains = ['upload.wikimedia.org', 'images.unsplash.com', 'images.pexels.com', 'pixabay.com', 'pxhere.com', 'live.staticflickr.com', 'picsum.photos'];
const blockedDomains = ['nipic.com', 'nximg.cn', '58pic.com', '699pic.com', 'zcool.com.cn', 'duitang.com', 'amazon.com', 'amazon.ca', 'walmartimages.com', 'alicdn.com', 'aliexpress.com', 'neweggimages.com', 'taobao.com', 'jd.com', 'csdnimg.cn', 'blockweeks.com', 'solinkup.com'];
const negativeTitleWords = ['logo', '标志', '商标', '品牌', '图标', 'icon', '水印', '免抠', '素材下载', '模板下载', '海报模板', '二维码', 'qrcode', 'banner', 'avatar', '壁纸'];
function candidateAllowed(candidate) {
  const hosts = [hostname(candidate.url), hostname(candidate.page)].filter(Boolean);
  if (hosts.some(host => blockedDomains.some(domain => host === domain || host.endsWith(`.${domain}`)))) return false;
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
  const weightedScore = totalWeight ? Math.min(1, matchedWeight / totalWeight) : 0;
  const englishTokens = [...queryTokens].filter(token => /^[a-z0-9]/.test(token));
  const matchedEnglish = englishTokens.filter(token => candidateTokens.has(token)).length;
  // 文章里的英文产品/工具名同时命中两项时，直接视为高相关；长中文短语不再稀释这个信号。
  const strongMatch = englishTokens.length >= 2 && matchedEnglish >= 2 && matched >= 2;
  const minMatched = queryTokens.size <= 3 ? 1 : 2;
  const minScore = queryTokens.size <= 3 ? 0.6 : 0.34;
  const accepted = strongMatch || (matched >= minMatched && weightedScore >= minScore);
  return { score: strongMatch ? Math.max(weightedScore, 0.75) : weightedScore, matched, matchedEnglish, tokenCount: queryTokens.size, accepted };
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

/** 检索高相关网络图片；候选必须同时通过域名过滤、去重与相关性阈值。 */
export async function findOnlineImage(query, { fetchImpl = fetch, importImpl = importMediaFromUrl, usedKeys = new Set(), relevanceQuery = '' } = {}) {
  const text = String(query ?? '').trim().slice(0, 160);
  const scoreText = String(relevanceQuery || text).trim().slice(0, 240);
  if (!text || searchDisabled()) return null;
  let endpoint;
  try {
    endpoint = new URL(searchUrl());
    endpoint.searchParams.set('q', text);
    endpoint.searchParams.set('qft', '+filterui:license-L1');
  } catch { return null; }
  let html;
  try {
    const response = await fetchImpl(endpoint, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GaoxuIllustration/1.0)', Accept: 'text/html' },
      signal: AbortSignal.timeout(searchTimeoutMs),
    });
    if (!response?.ok) return null;
    html = await response.text();
  } catch { return null; }

  const scored = parseImageSearchHtml(html)
    .filter(candidateAllowed)
    .filter(candidate => !usedKeys.has(imageKey(candidate.url)))
    .map(candidate => ({ ...candidate, relevance: relevanceScore(scoreText, candidate) }))
    .filter(candidate => candidate.relevance.accepted)
    .sort((left, right) => (Number(preferred(right)) - Number(preferred(left))) * 0.2 + right.relevance.score - left.relevance.score);

  for (const candidate of scored.slice(0, maxDownloads)) {
    try {
      const item = await importImpl(candidate.url, {
        name: '网络配图',
        caption: `配图：${text}`,
        source: `网络素材 · ${hostname(candidate.page)} · 发布前请核实授权`,
        fetchImpl, timeoutMs: downloadTimeoutMs,
      });
      return {
        ...item,
        illustrationKey: imageKey(candidate.url),
        illustrationOrigin: 'online',
        illustrationRelevance: Number(candidate.relevance.score.toFixed(2)),
        illustrationQuery: text,
        illustrationRelevanceQuery: scoreText,
      };
    } catch { /* 换下一张候选图 */ }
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
export async function generateWithImageService({ query, styleName = '', fetchImpl = fetch, importImpl = importMediaFromUrl } = {}) {
  const config = imageServiceConfig();
  if (!config) return null;
  const prompt = `${String(query || '').slice(0, 160)}。风格：${styleName}。不要添加文字或虚构数据。`;
  const size = /^\d{2,4}x\d{2,4}$/.test(String(process.env.IMAGE_SIZE || '')) ? process.env.IMAGE_SIZE : '1024x1024';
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
      const item = saveMedia(buffer, { name: 'AI 配图', caption: '概念插图', source: `AI 生成 · ${config.model}` });
      return { ...item, illustrationKey: `ai:${sha256(buffer)}`, illustrationOrigin: 'ai', illustrationRelevance: 0, illustrationQuery: String(query || '') };
    } catch { return null; }
  }
  if (typeof first?.url === 'string' && /^https:\/\//i.test(first.url)) {
    try {
      const item = await importImpl(first.url, {
        name: 'AI 配图', caption: '概念插图', source: `AI 生成 · ${config.model} · 服务返回图片地址`,
        fetchImpl, timeoutMs: downloadTimeoutMs,
      });
      return { ...item, illustrationKey: `ai:${imageKey(first.url)}`, illustrationOrigin: 'ai', illustrationRelevance: 0, illustrationQuery: String(query || '') };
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

/** 4 种版式按 seed 选择，同一批文章的示意图不会长得一样。 */
export function drawConceptPng({ width = 960, height = 540, seed = '', color = '#28765e', variant = null } = {}) {
  const hash = createHash('sha256').update(String(seed)).digest();
  const layout = Number.isInteger(variant) ? Math.abs(variant) % 4 : hash[3] % 4;
  const [ar, ag, ab] = hexToRgb(color);
  const [sr, sg, sb] = [blend(ar, hash[4], 0.45), blend(ag, hash[5], 0.45), blend(ab, hash[6], 0.45)];
  const circleX = Math.round(width * (0.68 + (hash[1] / 255) * 0.12));
  const circleY = Math.round(height * (0.28 + (hash[2] / 255) * 0.18));
  const lineCount = 4 + hash[7] % 3;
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
      if (layout === 0 || layout === 1) {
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
      } else if (layout === 2) {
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
      } else {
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

/** 单张配图：在线高相关素材 → 图片服务 → 本地绘制；已用过的图片会跳过。 */
export async function createIllustration({ query = '', title = '', styleName = '', color = '#28765e', fetchImpl = fetch, importImpl = importMediaFromUrl, usedKeys = new Set(), variantIndex = 0, relevanceQuery = '' } = {}) {
  const online = await findOnlineImage(query, { fetchImpl, importImpl, usedKeys, relevanceQuery });
  if (online && !usedKeys.has(online.illustrationKey)) return online;
  const generated = await generateWithImageService({ query, styleName, fetchImpl, importImpl });
  if (generated && !usedKeys.has(generated.illustrationKey)) return generated;
  const buffer = drawConceptPng({
    seed: `${title}|${query}|${variantIndex}|${usedKeys.size}`,
    color, variant: variantIndex,
  });
  const item = saveMedia(buffer, {
    name: `${title || '文章'} 概念示意图 ${variantIndex + 1}`,
    caption: '本地绘制的概念示意图',
    source: '本地绘制 · 没有找到高相关网络素材',
  });
  return { ...item, illustrationKey: `drawn:${sha256(buffer)}`, illustrationOrigin: 'drawn', illustrationRelevance: 0, illustrationQuery: String(query || '') };
}
