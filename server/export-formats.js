/**
 * 文章导出：公众号粘贴 HTML、Markdown 与多平台文案适配。
 *
 * 设计边界：
 * - 「粘贴 HTML」复用渲染器现有的内联样式产物，微信编辑器粘贴内联 HTML 可保留排版；
 *   导出前做完整性校验（外链图片、未导入素材、正文为空），不合格直接报错，不静默降级。
 * - 「多平台导出」只做格式适配（标题、正文长度、标签化、分段风格），
 *   不做内容洗稿或自动发布；发布仍需用户自己粘贴到目标平台。
 */
import { renderArticle } from './article-renderer.js';

export const platformTargets = [
  { id: 'xiaohongshu', name: '小红书笔记', titleLimit: 20, bodyLimit: 1000, style: 'emoji 标签、短段、话题标签收尾' },
  { id: 'toutiao', name: '头条文章', titleLimit: 30, bodyLimit: 5000, style: '信息流标题、保留小标题结构' },
  { id: 'zhihu', name: '知乎回答/文章', titleLimit: 40, bodyLimit: 8000, style: '问答式开头、保留完整论证' },
];

export function getPlatformTarget(id) {
  const target = platformTargets.find(item => item.id === id);
  if (!target) throw new Error(`不支持的平台：${String(id ?? '').slice(0, 40)}`);
  return target;
}

/**
 * 完整性校验：导出可粘贴 HTML 前确认正文里的图片都进了微信生态。
 * - 外链图片（非 qpic.cn、非本机素材代理）会让微信编辑器丢图，必须先报出来。
 * - 本机 /api/media 引用提示「需先创建公众号草稿完成上传」或先转存。
 */
export function checkWechatHtmlIntegrity(article) {
  const content = String(article?.content ?? '');
  const problems = [];
  if (!content.trim()) problems.push({ level: 'error', message: '正文为空，没有可导出的内容' });
  const images = [...content.matchAll(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)].map(match => match[1]);
  const external = images.filter(url => !/^https:\/\/(?:[a-z0-9-]+\.)*qpic\.cn\//i.test(url) && !/^\/api\/media\//.test(url));
  if (external.length) {
    problems.push({ level: 'error', message: `正文含 ${external.length} 张微信域名以外的外链图片，粘贴到公众号会被过滤：${external.slice(0, 3).join('、')}` });
  }
  const local = images.filter(url => /^\/api\/media\//.test(url));
  if (local.length) {
    problems.push({ level: 'warning', message: `正文含 ${local.length} 张本机素材库图片（/api/media/…）：已创建公众号草稿的文章会把它们替换为微信图床链接；直接粘贴则无法显示，请先走「创建草稿」或改用已上传素材地址。` });
  }
  if (!String(article?.title ?? '').trim()) problems.push({ level: 'error', message: '缺少标题' });
  const errors = problems.filter(item => item.level === 'error');
  return { ok: errors.length === 0, problems, imageCount: images.length };
}

/**
 * 生成可直接粘贴进公众号编辑器的 HTML 片段。
 * 复用 renderArticle 的内联样式（微信编辑器会剥离 <style> 标签，必须内联）。
 */
export function buildWechatPasteHtml(article) {
  const integrity = checkWechatHtmlIntegrity(article);
  if (!integrity.ok) throw new Error(integrity.problems.filter(item => item.level === 'error').map(item => item.message).join('；'));
  const html = renderArticle({ ...article, styleId: article.styleId ?? 'clean' }, { resolveImage: url => url, preview: false });
  const local = /src="\/api\/media\//.test(html);
  return { ok: true, html, integrity, warning: local ? '包含本机素材图片：粘贴后图片不可见，需先创建公众号草稿上传。' : '' };
}

/** 导出 Markdown：加 YAML 风格元数据头 + 原文正文。 */
export function buildMarkdownExport(article) {
  const lines = [
    `# ${article.title ?? ''}`,
    '',
    `> ${String(article.digest ?? '').replace(/\n/g, ' ')}`,
    '',
    `- 作者：${article.author ?? ''}`,
    `- 状态：${article.status ?? ''}`,
    `- 导出时间：${new Date().toISOString()}`,
    '',
    '---',
    '',
    String(article.content ?? ''),
  ];
  return lines.join('\n');
}

function splitSections(content) {
  const text = String(content ?? '');
  const blocks = text.split(/\n(?=#{1,3}\s)/).map(block => block.trim()).filter(Boolean);
  if (blocks.length <= 1) {
    return text.split(/\n{2,}/).map(block => block.trim()).filter(Boolean);
  }
  return blocks;
}

function sectionHeading(block) {
  const match = block.match(/^#{1,3}\s+(.+)$/m);
  return match ? match[1].trim() : '';
}

/** 去掉一个块开头的 Markdown 标题行（含紧随的标题文字），保留其余正文。 */
function stripLeadingHeading(block) {
  return String(block ?? '').replace(/^#{1,6}\s+[^\n]*\n*/, '').trim();
}

// 图片说明行：素材插入时写的是 `*说明 · 来源*`，导出到纯文本平台属于噪音。
// 只匹配整行的「短说明 · 来源」斜体，避免误删正文里的强调文字。
const captionLine = /^\*[^*\n]{1,80}·[^*\n]{0,40}\*$/;

function stripMarkdown(block) {
  const lines = stripLeadingHeading(block).split('\n').filter(line => !captionLine.test(line.trim()));
  return lines.join('\n')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_>|]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 话题标签的噪音词：单独成标签没有检索意义。
const tagStopWords = new Set(['这个', '那个', '我们', '你们', '他们', '可以', '需要', '就是', '不是', '没有', '什么', '怎么', '如何', '因为', '所以', '但是', '如果', '已经', '还是', '这样', '那样']);

function keywordsFrom(article, limit = 4) {
  const words = new Set();
  const push = word => {
    const value = String(word ?? '').trim();
    if (value.length < 2 || tagStopWords.has(value)) return false;
    words.add(value);
    return words.size >= limit;
  };
  // 优先用文章自带标签：它们是作者/生成器给出的语义单元，不是机械切词。
  for (const tag of article.tags ?? []) if (push(tag)) return [...words];
  // 其次用英文产品名/术语（这类标签检索价值最高）。
  for (const word of String(article.title ?? '').match(/[A-Za-z][A-Za-z0-9+.-]{2,}/g) ?? []) if (push(word)) return [...words];
  // 中文没有分词器时按固定长度切词会切出「#的工作」这类跨词碎片，
  // 改为取标题里的短语（按标点/空格切分后长度合适的整段），语义完整且可检索。
  const phrases = String(article.title ?? '').split(/[\s，,。:：;；|/、·—()（）\[\]【】]+/).map(item => item.trim()).filter(Boolean);
  for (const phrase of phrases) {
    if (phrase.length < 2 || phrase.length > 12) continue;
    if (/[的了和与在把被让给对从就都还也很更最]$/.test(phrase)) continue;
    if (push(phrase)) return [...words];
  }
  return [...words];
}

/**
 * 多平台文案适配：不改写句子内容，只调整标题长度、结构、分段与话题标签。
 * 返回 { title, body, note }：note 说明该平台的编辑建议，用户自行粘贴发布。
 */
export function adaptArticleForPlatform(article, platformId) {
  const target = getPlatformTarget(platformId);
  const sections = splitSections(article.content).map(block => ({ heading: sectionHeading(block), text: stripMarkdown(block) })).filter(item => item.text);
  if (!sections.length) throw new Error('正文为空，无法适配平台文案');

  let title = String(article.title ?? '').trim();
  if (title.length > target.titleLimit) title = `${title.slice(0, target.titleLimit - 1)}…`;

  let body = '';
  if (target.id === 'xiaohongshu') {
    const parts = [];
    parts.push(`📌 ${title}`);
    if (String(article.digest ?? '').trim()) parts.push(String(article.digest).replace(/\n/g, ' '));
    for (const section of sections.slice(0, 5)) {
      // 首节标题常与文章标题相同：跳过重复标题，只留正文，避免正文一开头又念一遍标题。
      const heading = section.heading && section.heading !== title ? section.heading : '';
      if (heading) {
        parts.push(`✅ ${heading}`);
        parts.push(section.text.slice(0, 120).replace(/\n/g, ' '));
      } else {
        parts.push(section.text.slice(0, 160).replace(/\n/g, ' '));
      }
    }
    const tags = keywordsFrom(article).map(word => `#${word}`).join(' ');
    if (tags) parts.push(tags);
    body = parts.filter(Boolean).join('\n\n').slice(0, target.bodyLimit);
  } else if (target.id === 'toutiao') {
    const parts = [String(article.digest ?? '') || sections[0].text.slice(0, 100)];
    for (const section of sections) {
      const heading = section.heading && section.heading !== title ? section.heading : '';
      parts.push(heading ? `**${heading}**\n${section.text}` : section.text);
    }
    body = parts.filter(Boolean).join('\n\n').slice(0, target.bodyLimit);
  } else {
    const parts = [`${String(article.digest ?? '') || sections[0].text.slice(0, 120)}`, ''];
    for (const section of sections) {
      const heading = section.heading && section.heading !== title ? section.heading : '';
      parts.push(heading ? `## ${heading}\n${section.text}` : section.text);
    }
    body = parts.filter(Boolean).join('\n\n').slice(0, target.bodyLimit);
  }

  const note = target.id === 'xiaohongshu'
    ? `小红书正文上限约 1000 字：已压缩到 ${body.length} 字并附话题标签，发布前请配 1-3 张竖版图片。`
    : target.id === 'toutiao'
      ? `头条文章：保留 ${sections.length} 个小节，正文 ${body.length} 字；标题已控制在 ${title.length} 字内。`
      : `知乎格式：保留完整论证结构，正文 ${body.length} 字；可按提问语境补一句开头。`;
  return { platform: target.id, platformName: target.name, title, body, note, length: body.length };
}
