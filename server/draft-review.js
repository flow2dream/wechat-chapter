// MCP 投稿审核：先把文章放进本地待审核队列，用户通过后才写入公众号草稿箱。
// 审核动作本身不发布、不群发；正式发布仍在公众号后台完成。
import { randomUUID } from 'node:crypto';
import { prepareDraftArticle, uploadWechatDraft } from './draft-service.js';

// 同一进程内避免双击或重试导致同一篇投稿写入两个草稿。
const approvalsInFlight = new Set();

function reviewError(message, code, action = '') {
  return Object.assign(new Error(message), { code, action });
}

function checkRevision(submission, expectedUpdatedAt) {
  if (expectedUpdatedAt != null && submission.updatedAt !== expectedUpdatedAt) {
    throw reviewError('投稿已有新版本。请先复制保留你的修改，再刷新并核对最新内容。', 'SUBMISSION_CHANGED');
  }
}

function clientSubmission(submission) {
  return {
    id: submission.id,
    evolution: submission.evolution ?? null,
    status: submission.status,
    article: submission.article,
    rationale: submission.rationale ?? '',
    warnings: submission.warnings ?? [],
    strippedImageCount: submission.strippedImageCount ?? 0,
    source: submission.source,
    createdAt: submission.createdAt,
    updatedAt: submission.updatedAt,
    reviewedAt: submission.reviewedAt ?? null,
    uploadedAt: submission.uploadedAt ?? null,
    mediaId: submission.mediaId ?? '',
    reviewNote: submission.reviewNote ?? '',
    lastError: submission.lastError ?? '',
  };
}

export function createWechatSubmission({ store, input, source = 'mcp', actor = 'agent', evolution = null } = {}) {
  const prepared = prepareDraftArticle(input);
  const now = new Date().toISOString();
  const submission = {
    id: randomUUID(),
    ...(evolution && { evolution }),
    status: 'pending',
    article: prepared.article,
    rationale: String(input.rationale ?? '').trim().slice(0, 8000),
    warnings: prepared.warnings,
    strippedImageCount: prepared.strippedImageCount,
    source,
    actor,
    createdAt: now,
    updatedAt: now,
    reviewedAt: null,
    uploadedAt: null,
    mediaId: '',
    reviewNote: '',
    lastError: '',
  };
  const saved = store.saveWechatSubmission(submission);
  store.addAudit({
    id: randomUUID(),
    action: 'wechat.submission_created',
    actor,
    targetId: submission.id,
    detail: `${prepared.article.title} · ${prepared.article.content.length} 字符 · 待审核`,
    createdAt: now,
  });
  return clientSubmission(saved);
}

export function updateWechatSubmission({ store, id, input = {}, actor = 'workspace-owner' } = {}) {
  const submission = store.getWechatSubmission(id);
  if (!submission) throw reviewError('待审核文章不存在', 'SUBMISSION_NOT_FOUND');
  checkRevision(submission, input.expectedUpdatedAt);
  if (submission.status === 'uploaded') {
    throw reviewError('这篇文章已经写入公众号草稿箱，不能再修改', 'SUBMISSION_ALREADY_UPLOADED');
  }
  if (submission.status === 'rejected') {
    throw reviewError('这篇文章已被拒绝，不能再修改；请重新提交', 'SUBMISSION_REJECTED');
  }
  if (approvalsInFlight.has(submission.id)) {
    throw reviewError('这篇文章正在写入草稿箱，暂时不能修改', 'SUBMISSION_BUSY');
  }
  const prepared = prepareDraftArticle({
    title: input.title ?? submission.article.title,
    content: input.content ?? submission.article.content,
    author: input.author ?? submission.article.author,
    digest: input.digest ?? submission.article.digest,
    cover: input.cover ?? submission.article.cover,
  });
  const rationale = input.rationale === undefined
    ? (submission.rationale ?? '')
    : String(input.rationale).trim().slice(0, 8000);
  const now = new Date().toISOString();
  const updated = store.saveWechatSubmission({
    ...submission,
    article: prepared.article,
    ...(submission.evolution && (prepared.article.title !== submission.article.title || prepared.article.content !== submission.article.content)
      ? { evolution: { ...submission.evolution, editedAt: now,
        ...(prepared.article.title !== submission.article.title && { titleEdits:[...(submission.evolution.titleEdits || []),
          { at:now, title:prepared.article.title, actor }].slice(-30) }) } } : {}),
    rationale,
    warnings: prepared.warnings,
    strippedImageCount: prepared.strippedImageCount,
    lastError: '',
  });
  store.addAudit({
    id: randomUUID(),
    action: 'wechat.submission_updated',
    actor,
    targetId: submission.id,
    detail: `${prepared.article.title} · ${prepared.article.content.length} 字符 · 待审核已修改`,
    createdAt: now,
  });
  return clientSubmission(updated);
}

export function listWechatSubmissions({ store, status = '', limit = 100 } = {}) {
  const items = store.wechatSubmissions({ limit, status }).map(clientSubmission);
  return { items, counts: store.wechatSubmissionCounts() };
}

export function getWechatSubmission({ store, id } = {}) {
  const submission = store.getWechatSubmission(id);
  if (!submission) throw reviewError('待审核文章不存在', 'SUBMISSION_NOT_FOUND');
  return clientSubmission(submission);
}

export async function approveWechatSubmission({ store, publisher, id, expectedUpdatedAt, actor = 'workspace-owner' } = {}) {
  const submission = store.getWechatSubmission(id);
  if (!submission) throw reviewError('待审核文章不存在', 'SUBMISSION_NOT_FOUND');
  if (submission.status === 'uploaded') {
    return { submission: clientSubmission(submission), draft: store.getWechatDraft(submission.mediaId), alreadyUploaded: true };
  }
  checkRevision(submission, expectedUpdatedAt);
  if (submission.status === 'rejected') {
    throw reviewError('这篇文章已被拒绝，不能直接通过；请重新提交', 'SUBMISSION_REJECTED');
  }
  if (approvalsInFlight.has(submission.id)) {
    throw reviewError('这篇文章正在写入草稿箱，请稍后刷新查看结果', 'SUBMISSION_BUSY');
  }
  if (!publisher.configured) {
    throw reviewError('公众号接口未配置；请在设置页保存 AppID 和 AppSecret', 'WECHAT_NOT_CONFIGURED', '在「设置与 MCP」保存公众号 AppID 和 AppSecret');
  }
  if (!String(submission.article?.cover ?? '').trim()) {
    throw reviewError('写入草稿箱前必须选择封面', 'COVER_REQUIRED', '在待审核页选用已有封面，或上传一张新封面后再通过审核');
  }
  approvalsInFlight.add(submission.id);
  let result;
  try {
    result = await uploadWechatDraft({ publisher, store, input: submission.article, actor });
  } catch (error) {
    store.saveWechatSubmission({ ...submission, lastError: String(error.message ?? error).slice(0, 500) });
    throw error;
  } finally {
    approvalsInFlight.delete(submission.id);
  }
  const now = new Date().toISOString();
  const resolvedCover = String(result.thumbMediaId || result.draft?.cover || submission.article?.cover || '').trim();
  const updated = store.saveWechatSubmission({
    ...submission,
    article: {
      ...submission.article,
      cover: resolvedCover || submission.article?.cover || '',
    },
    status: 'uploaded',
    mediaId: result.mediaId,
    warnings: result.warnings ?? submission.warnings,
    reviewedAt: now,
    uploadedAt: now,
    lastError: '',
  });
  store.addAudit({
    id: randomUUID(),
    action: 'wechat.submission_approved',
    actor,
    targetId: submission.id,
    detail: `${submission.article.title} · 已写入草稿箱 ${result.mediaId}`,
    createdAt: now,
  });
  return { submission: clientSubmission(updated), draft: result.draft, warnings: result.warnings ?? [] };
}

async function removeRemoteDraft({ store, publisher, mediaId }) {
  const id = String(mediaId ?? '').trim();
  if (!id) return { attempted: false, deleted: false };
  if (!publisher?.configured) {
    return { attempted: false, deleted: false, error: '公众号接口未配置，未删除微信侧草稿' };
  }
  try {
    await publisher.execute('deleteDraft', { mediaId: id });
    store.markWechatDraftDeleted?.(id);
    return { attempted: true, deleted: true };
  } catch (error) {
    return { attempted: true, deleted: false, error: String(error.message ?? error).slice(0, 300) };
  }
}

/** 把已入库 / 已拒绝的投稿退回待审核；已入库时尽量同步删除微信草稿。 */
export async function reopenWechatSubmission({ store, publisher = null, id, actor = 'workspace-owner' } = {}) {
  const submission = store.getWechatSubmission(id);
  if (!submission) throw reviewError('待审核文章不存在', 'SUBMISSION_NOT_FOUND');
  if (approvalsInFlight.has(submission.id)) {
    throw reviewError('这篇文章正在写入草稿箱，暂时不能退回', 'SUBMISSION_BUSY');
  }
  if (submission.status === 'pending') return { submission: clientSubmission(submission), draftDeleted: false };

  const previousStatus = submission.status;
  const previousMediaId = submission.mediaId || '';
  let draftResult = { attempted: false, deleted: false };
  if (previousStatus === 'uploaded' && previousMediaId) {
    draftResult = await removeRemoteDraft({ store, publisher, mediaId: previousMediaId });
  }

  const now = new Date().toISOString();
  const updated = store.saveWechatSubmission({
    ...submission,
    status: 'pending',
    mediaId: '',
    uploadedAt: null,
    reviewedAt: null,
    reviewNote: '',
    lastError: draftResult.error && !draftResult.deleted
      ? `已退回待审核，但删除微信草稿未成功：${draftResult.error}`
      : '',
  });
  store.addAudit({
    id: randomUUID(),
    action: 'wechat.submission_reopened',
    actor,
    targetId: submission.id,
    detail: `${submission.article?.title || '无标题'} · ${previousStatus} → pending${previousMediaId ? ` · 草稿 ${previousMediaId}` : ''}${draftResult.deleted ? ' · 已删微信草稿' : ''}`,
    createdAt: now,
  });
  return {
    submission: clientSubmission(updated),
    draftDeleted: Boolean(draftResult.deleted),
    draftDeleteError: draftResult.error || '',
  };
}

export async function deleteWechatSubmission({ store, publisher = null, id, actor = 'workspace-owner' } = {}) {
  const submission = store.getWechatSubmission(id);
  if (!submission) throw reviewError('待审核文章不存在', 'SUBMISSION_NOT_FOUND');
  if (approvalsInFlight.has(submission.id)) {
    throw reviewError('这篇文章正在写入草稿箱，暂时不能删除', 'SUBMISSION_BUSY');
  }

  const previousStatus = submission.status;
  const previousMediaId = submission.mediaId || '';
  let draftResult = { attempted: false, deleted: false };
  if (previousStatus === 'uploaded' && previousMediaId) {
    draftResult = await removeRemoteDraft({ store, publisher, mediaId: previousMediaId });
  }

  store.deleteWechatSubmission(submission.id);
  const now = new Date().toISOString();
  store.addAudit({
    id: randomUUID(),
    action: 'wechat.submission_deleted',
    actor,
    targetId: submission.id,
    detail: `${submission.article?.title || '无标题'} · ${previousStatus} · 已从审核队列删除${draftResult.deleted ? ' · 已删微信草稿' : ''}`,
    createdAt: now,
  });
  return {
    deleted: true,
    id: submission.id,
    status: previousStatus,
    title: submission.article?.title || '',
    draftDeleted: Boolean(draftResult.deleted),
    draftDeleteError: draftResult.error || '',
  };
}

export function rejectWechatSubmission({ store, id, note = '', actor = 'workspace-owner' } = {}) {
  const submission = store.getWechatSubmission(id);
  if (!submission) throw reviewError('待审核文章不存在', 'SUBMISSION_NOT_FOUND');
  if (submission.status === 'uploaded') {
    throw reviewError('这篇文章已经写入公众号草稿箱；请先退回待审核，再拒绝或删除', 'SUBMISSION_ALREADY_UPLOADED');
  }
  if (submission.status === 'rejected') return clientSubmission(submission);
  if (approvalsInFlight.has(submission.id)) {
    throw reviewError('这篇文章正在写入草稿箱，暂时不能拒绝', 'SUBMISSION_BUSY');
  }
  const now = new Date().toISOString();
  const updated = store.saveWechatSubmission({
    ...submission,
    status: 'rejected',
    reviewNote: String(note ?? '').trim().slice(0, 500),
    reviewedAt: now,
    lastError: '',
  });
  store.addAudit({
    id: randomUUID(),
    action: 'wechat.submission_rejected',
    actor,
    targetId: submission.id,
    detail: `${submission.article.title}${updated.reviewNote ? ` · ${updated.reviewNote}` : ''}`,
    createdAt: now,
  });
  return clientSubmission(updated);
}
