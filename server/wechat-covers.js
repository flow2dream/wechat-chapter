import { randomUUID } from 'node:crypto';
import { extractLocalMediaId, readMedia, saveMedia } from './article-media.js';
import { assertCoverImage } from './image-source.js';

export function listWechatCovers(store) {
  const covers = store?.getSetting?.('wechat.covers', []) ?? [];
  return Array.isArray(covers) ? covers : [];
}

export function normalizeCoverRecord(input = {}) {
  const localId = String(input.localId ?? extractLocalMediaId(input.url ?? input.localUrl ?? '') ?? '').trim();
  const mediaId = String(input.mediaId ?? '').trim();
  const localUrl = localId ? `/api/media/${localId}/file` : String(input.localUrl ?? '').trim();
  const url = String(input.url ?? localUrl ?? '').trim();
  return {
    id: String(input.id ?? randomUUID()),
    localId,
    mediaId,
    url: url || localUrl,
    localUrl,
    name: String(input.name ?? '').slice(0, 100),
    createdAt: String(input.createdAt ?? new Date().toISOString()),
    synced: Boolean(mediaId),
  };
}

export function saveWechatCovers(store, covers) {
  const next = (Array.isArray(covers) ? covers : []).map(normalizeCoverRecord).slice(-50);
  store.saveSetting('wechat.covers', next);
  return next;
}

export function upsertWechatCover(store, cover) {
  const record = normalizeCoverRecord(cover);
  const covers = listWechatCovers(store).filter(item => {
    if (record.id && item.id === record.id) return false;
    if (record.mediaId && item.mediaId === record.mediaId) return false;
    if (record.localId && item.localId === record.localId) return false;
    return true;
  });
  covers.push(record);
  return { cover: record, covers: saveWechatCovers(store, covers) };
}

export function removeWechatCover(store, key) {
  const target = String(key ?? '').trim();
  if (!target) throw new Error('缺少封面 ID');
  const covers = listWechatCovers(store);
  const next = covers.filter(item => item.id !== target && item.mediaId !== target && item.localId !== target);
  if (next.length === covers.length) throw new Error('封面不存在');
  return saveWechatCovers(store, next);
}

export function findWechatCover(store, key) {
  const target = String(key ?? '').trim();
  if (!target) return null;
  return listWechatCovers(store).find(item => item.id === target || item.mediaId === target || item.localId === target) ?? null;
}

/** 先写入本机素材库；若 publisher 可用则同步到微信永久素材。 */
export async function createLocalCover({ store, publisher, buffer, name = '' } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('请上传 PNG 或 JPEG 封面图片');
  assertCoverImage(buffer);
  const local = saveMedia(buffer, { name: name || '封面', caption: '封面', source: '封面上传' });
  let mediaId = '';
  let wechatUrl = '';
  let syncError = '';
  if (publisher?.configured) {
    try {
      const uploaded = await publisher.execute('uploadCover', { buffer });
      mediaId = String(uploaded.mediaId ?? '');
      wechatUrl = String(uploaded.url ?? '').replace(/^http:/, 'https:');
    } catch (error) {
      syncError = error?.message || String(error);
    }
  }
  const { cover, covers } = upsertWechatCover(store, {
    localId: local.id,
    mediaId,
    url: wechatUrl || local.url,
    localUrl: local.url,
    name: name || local.name,
  });
  if (mediaId && publisher && !publisher.thumbMediaId) {
    publisher.thumbMediaId = mediaId;
    store.saveSetting('wechat.thumbMediaId', mediaId);
  }
  return { cover, covers, local, syncError };
}

export async function ensureWechatCoverMediaId({ store, publisher, coverRef = '' } = {}) {
  if (!publisher?.configured) throw new Error('公众号接口未配置；请在设置页保存 AppID 和 AppSecret');
  const ref = String(coverRef ?? '').trim();
  const covers = listWechatCovers(store);
  const matched = findWechatCover(store, ref)
    || covers.find(item => item.mediaId && item.mediaId === ref)
    || null;

  if (matched?.mediaId) return matched.mediaId;
  if (ref && !extractLocalMediaId(ref) && !matched) {
    // 兼容旧数据：直接把封面字段当微信 media_id 使用。
    if (!/^\/api\/media\//.test(ref) && ref.length >= 8) return ref;
  }

  let localId = matched?.localId || extractLocalMediaId(ref) || extractLocalMediaId(matched?.localUrl || matched?.url || '');
  if (!localId && !ref) {
    const fallbackCover = covers.find(item => item.mediaId) || covers.find(item => item.localId);
    if (fallbackCover?.mediaId) return fallbackCover.mediaId;
    localId = fallbackCover?.localId || '';
  }
  if (!localId) {
    if (publisher.thumbMediaId) {
      const thumbLocal = extractLocalMediaId(publisher.thumbMediaId);
      if (!thumbLocal) return publisher.thumbMediaId;
      localId = thumbLocal;
    } else {
      throw new Error('缺少草稿封面；请先在设置页或待审核页上传封面');
    }
  }

  const image = readMedia(localId);
  const uploaded = await publisher.execute('uploadCover', { buffer: image.buffer });
  const mediaId = String(uploaded.mediaId ?? '');
  const wechatUrl = String(uploaded.url ?? '').replace(/^http:/, 'https:');
  if (!mediaId) throw new Error('封面素材上传失败');
  upsertWechatCover(store, {
    ...(matched || {}),
    localId,
    mediaId,
    url: wechatUrl || matched?.url || image.url,
    localUrl: image.url,
    name: matched?.name || image.name,
    createdAt: matched?.createdAt,
  });
  if (!publisher.thumbMediaId) {
    publisher.thumbMediaId = mediaId;
    store.saveSetting('wechat.thumbMediaId', mediaId);
  }
  return mediaId;
}
