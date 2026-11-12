import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { saveMedia, importMediaFromUrl } from './article-media.js';

/**
 * 文章配图：默认先找公开网络图片并标注出处；找不到时依次尝试图片服务、
 * 本地绘制。任何一步失败都不会让整篇文章生成失败。
 */

const searchTimeoutMs = 8_000;
const downloadTimeoutMs = 12_000;
const generationTimeoutMs = 20_000;
const maxCandidates = 5;

const searchUrl = () => String(process.env.ILLUSTRATION_SEARCH_URL || 'https://www.bing.com/images/search').trim();
const searchDisabled = () => String(process.env.ILLUSTRATION_SEARCH_DISABLED || '') === '1';

function decodeEntities(value) {
  return String(value)
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** 解析图片搜索结果页里 `m="{...}"` 的元数据，提取原图与来源页。 */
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

// 优先开放版权图库；避开带水印的素材站与电商商品图。
const preferredDomains = ['upload.wikimedia.org', 'images.unsplash.com', 'images.pexels.com', 'pixabay.com', 'pxhere.com', 'live.staticflickr.com', 'picsum.photos'];
const blockedDomains = ['nipic.com', 'nximg.cn', '58pic.com', '699pic.com', 'zcool.com.cn', 'duitang.com', 'amazon.com', 'amazon.ca', 'walmartimages.com', 'alicdn.com', 'aliexpress.com', 'neweggimages.com', 'taobao.com', 'jd.com'];
function domainAllowed(candidate) {
  const hosts = [hostname(candidate.url), hostname(candidate.page)].filter(Boolean);
  if (hosts.some(host => blockedDomains.some(domain => host === domain || host.endsWith(`.${domain}`)))) return false;
  return hosts.some(host => preferredDomains.some(domain => host === domain || host.endsWith(`.${domain}`)));
}
// 主题化通用照片：公开可访问的 Unsplash CDN 图片，按标题哈希稳定选择。
const genericPhotos = [
  'photo-1498050108023-c5249f4df085', 'photo-1454165804606-c3d57bc86b40',
  'photo-1517245386807-bb43f82c33c4', 'photo-1506784983877-45594efa4cbe',
  'photo-1499750310107-5fef28a66643', 'photo-1551288049-bebda4e38f71',
];
function genericPhotoUrl(query) {
  if (String(process.env.ILLUSTRATION_GENERIC_PHOTO_URL || '').trim()) return String(process.env.ILLUSTRATION_GENERIC_PHOTO_URL).trim();
  const hash = createHash('sha256').update(String(query)).digest();
  const id = genericPhotos[hash[0] % genericPhotos.length];
  return `https://images.unsplash.com/${id}?w=960&h=540&fit=crop`;
}

export async function findOnlineImage(query, { fetchImpl = fetch, importImpl = importMediaFromUrl } = {}) {
  const text = String(query ?? '').trim().slice(0, 160);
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
  // 只下载开放版权图库的结果，其他搜索结果即使可用也跳过，避免水印素材与商品图。
  const candidates = parseImageSearchHtml(html).filter(domainAllowed);
  for (const candidate of candidates.slice(0, maxCandidates)) {
    try {
      return await importImpl(candidate.url, {
        name: '网络配图',
        caption: `配图：${text}`,
        source: `网络素材 · ${hostname(candidate.page)} · 发布前请核实授权`,
        fetchImpl, timeoutMs: downloadTimeoutMs,
      });
    } catch { /* 换下一张候选图 */ }
  }
  // 搜索结果里没有可用的开放版权图时，取一张通用在线照片。
  if (String(process.env.ILLUSTRATION_GENERIC_PHOTO_DISABLED || '') !== '1') {
    try {
      return await importImpl(genericPhotoUrl(text), {
        name: '通用在线配图',
        caption: `通用配图：${text}`,
        source: '网络素材 · Unsplash · 发布前请核实授权',
        fetchImpl, timeoutMs: downloadTimeoutMs,
      });
    } catch { /* 回落到图片服务或本地绘制 */ }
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
    try {
      return saveMedia(Buffer.from(first.b64_json, 'base64'), {
        name: 'AI 配图', caption: '概念插图', source: `AI 生成 · ${config.model}`,
      });
    } catch { return null; }
  }
  if (typeof first?.url === 'string' && /^https:\/\//i.test(first.url)) {
    try {
      return await importImpl(first.url, {
        name: 'AI 配图', caption: '概念插图', source: `AI 生成 · ${config.model} · 服务返回图片地址`,
        fetchImpl, timeoutMs: downloadTimeoutMs,
      });
    } catch { return null; }
  }
  return null;
}

// ── 本地绘制：纯 Node 生成 PNG，不依赖画布或本机字体 ──────────────────────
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

/** 画一张 16:9 的抽象概念示意图：渐变底、圆形、文档卡片和文本线。 */
export function drawConceptPng({ width = 960, height = 540, seed = '', color = '#28765e' } = {}) {
  const hash = createHash('sha256').update(String(seed)).digest();
  const [accentR, accentG, accentB] = hexToRgb(color);
  const shift = hash[0] % 40;
  const circleX = Math.round(width * (0.7 + (hash[1] / 255) * 0.1));
  const circleY = Math.round(height * (0.3 + (hash[2] / 255) * 0.15));
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const stride = width * 3 + 1;
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0; // 每行 filter=none
    for (let x = 0; x < width; x += 1) {
      const vertical = y / height;
      let r = blend(250, accentR, 0.09 + vertical * 0.14);
      let g = blend(252, accentG, 0.09 + vertical * 0.14);
      let b = blend(248, accentB, 0.09 + vertical * 0.14);
      const bigCircle = (x - circleX) ** 2 + (y - circleY) ** 2 < 145 ** 2;
      const smallCircle = (x - (circleX - 210)) ** 2 + (y - (circleY + 155)) ** 2 < 64 ** 2;
      if (bigCircle) { r = blend(r, accentR, 0.42); g = blend(g, accentG, 0.42); b = blend(b, accentB, 0.42); }
      if (smallCircle) { r = blend(r, accentR, 0.22 + shift / 200); g = blend(g, accentG, 0.22); b = blend(b, accentB, 0.22); }
      const inCard = x >= 86 && x <= 552 && y >= 104 && y <= 430;
      if (inCard) {
        const border = x < 90 || x > 548 || y < 108 || y > 426;
        r = border ? accentR : 255; g = border ? accentG : 255; b = border ? accentB : 255;
        if (!border) {
          const line = y > 150 && y < 390 && ((y - 150) % 44) < 8 && x > 120 && x < 510 - ((y - 150) / 44) * 22;
          if (line) { r = blend(255, accentR, 0.18); g = blend(255, accentG, 0.18); b = blend(255, accentB, 0.18); }
          if (x > 120 && x < 260 && y > 118 && y < 132) { r = accentR; g = accentG; b = accentB; }
        }
      }
      const offset = row + 1 + x * 3;
      raw[offset] = r; raw[offset + 1] = g; raw[offset + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function createIllustration({ query = '', title = '', styleName = '', color = '#28765e', fetchImpl = fetch, importImpl = importMediaFromUrl } = {}) {
  const online = await findOnlineImage(query, { fetchImpl, importImpl });
  if (online) return online;
  const generated = await generateWithImageService({ query, styleName, fetchImpl, importImpl });
  if (generated) return generated;
  const buffer = drawConceptPng({ seed: `${title}|${query}`, color });
  return saveMedia(buffer, {
    name: `${title || '文章'} 概念示意图`,
    caption: '本地绘制的概念示意图',
    source: '本地绘制 · 未找到可用在线素材',
  });
}
