// 草稿上传：把 Markdown 文章转成公众号草稿，并保留本地记录。
// 不发布、不群发；只写入公众号草稿箱，正式发布仍在公众号后台人工完成。
import { randomUUID } from 'node:crypto';

const qpicUrl = /^https:\/\/(?:[a-z0-9-]+\.)*qpic\.cn\//i;

function stripRemoteImages(content) {
  const warnings = [];
  const note = url => {
    if (!qpicUrl.test(url) && !warnings.includes(url)) warnings.push(url);
  };
  let next = String(content ?? '').replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/g, (match, alt, url) => {
    if (qpicUrl.test(url)) return match;
    note(url);
    return '';
  });
  next = next.replace(/<img\b[^>]*src=["'](https?:\/\/[^"']+)["'][^>]*>/gi, (match, url) => {
    if (qpicUrl.test(url)) return match;
    note(url);
    return '';
  });
  return { content: next.replace(/\n{3,}/g, '\n\n').trim(), warnings };
}

export function prepareDraftArticle(input = {}) {
  const title = String(input.title ?? '').replace(/\s+/g, ' ').trim();
  const author = String(input.author ?? '').trim().slice(0, 40);
  const digest = String(input.digest ?? '').trim().slice(0, 120);
  const cover = String(input.cover ?? '').trim().slice(0, 512);
  if (!title) throw Object.assign(new Error('缺少文章标题'), { code: 'INVALID_DRAFT', action: '传入 title，长度不超过 64 字' });
  if (title.length > 64) throw Object.assign(new Error('文章标题不能超过 64 字'), { code: 'INVALID_DRAFT', action: '缩短标题后重试' });
  if (!String(input.content ?? '').trim()) throw Object.assign(new Error('缺少文章正文'), { code: 'INVALID_DRAFT', action: '传入 content（Markdown 正文）' });
  if (String(input.content).length > 100_000) throw Object.assign(new Error('文章正文过长，超过 100000 字符'), { code: 'INVALID_DRAFT', action: '拆分文章或删减正文' });
  const { content, warnings } = stripRemoteImages(input.content);
  if (!content.trim()) throw Object.assign(new Error('正文为空或只包含无法上传的外部图片'), { code: 'INVALID_DRAFT', action: '正文至少保留一段文字；外链图片需先转存到公众号素材' });
  return {
    article: { title, author, digest, content, cover },
    warnings: warnings.slice(0, 20).map(url => `外链图片未上传：${url}`),
    strippedImageCount: warnings.length,
  };
}

export async function uploadWechatDraft({ publisher, store, input, actor = 'workspace-owner' }) {
  const prepared = prepareDraftArticle(input);
  if (!publisher.configured) {
    throw Object.assign(new Error('公众号接口未配置；请在设置页保存 AppID 和 AppSecret'), {
      code: 'WECHAT_NOT_CONFIGURED',
      action: '在「设置与 MCP」配置公众号 AppID、AppSecret，或设置 .env 后重启服务',
    });
  }
  const result = await publisher.execute('createDraft', { article: prepared.article });
  const mediaId = String(result.draftId ?? '').trim();
  if (!mediaId) throw new Error('公众号接口没有返回草稿 media_id');
  const resolvedCover = String(result.thumbMediaId ?? prepared.article.cover ?? '').trim();
  const draft = {
    mediaId,
    title: prepared.article.title,
    author: prepared.article.author,
    digest: prepared.article.digest,
    cover: resolvedCover,
    content: prepared.article.content,
    contentLength: prepared.article.content.length,
    warnings: prepared.warnings,
    status: 'draft',
    mode: result.mode ?? 'live',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  store.saveWechatDraft(draft);
  store.addAudit({
    id: randomUUID(),
    action: 'wechat.draft_uploaded',
    actor,
    targetId: mediaId,
    detail: `${prepared.article.title} · ${prepared.article.content.length} 字符${prepared.strippedImageCount ? ` · 跳过 ${prepared.strippedImageCount} 张外链图片` : ''}`,
    createdAt: draft.createdAt,
  });
  return { mediaId, draft, warnings: prepared.warnings, mode: result.mode ?? 'live', thumbMediaId: resolvedCover };
}
