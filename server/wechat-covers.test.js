import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalCover, ensureWechatCoverMediaId, listWechatCovers, removeWechatCover } from './wechat-covers.js';
import { deleteMedia, listMedia, saveMedia } from './article-media.js';
import { drawConceptPng } from './illustration.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');
const coverPng = drawConceptPng({ width: 400, height: 220, label: 'COVER' });

function memoryStore(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getSetting: (key, fallback = null) => (data.has(key) ? data.get(key) : fallback),
    saveSetting: (key, value) => { data.set(key, value); return value; },
  };
}

async function withTempData(fn) {
  const previous = process.env.DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'covers-'));
  process.env.DATA_DIR = dir;
  try { return await fn(dir); }
  finally {
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
  }
}

test('createLocalCover 在未配置公众号时仍写入本机封面库', async () => {
  await withTempData(async () => {
    const store = memoryStore();
    const result = await createLocalCover({
      store,
      publisher: { configured: false },
      buffer: coverPng,
      name: '本机封面',
    });
    assert.equal(result.cover.name, '本机封面');
    assert.ok(result.cover.localId);
    assert.equal(result.cover.mediaId, '');
    assert.match(result.cover.localUrl, /^\/api\/media\//);
    assert.equal(listWechatCovers(store).length, 1);
    assert.equal(listMedia().length, 1);
  });
});

test('ensureWechatCoverMediaId 会把本机封面同步成微信 media_id', async () => {
  await withTempData(async () => {
    const store = memoryStore();
    const local = saveMedia(png, { name: '待同步封面' });
    store.saveSetting('wechat.covers', [{ id: 'c1', localId: local.id, mediaId: '', url: local.url, localUrl: local.url, name: '待同步封面', createdAt: new Date().toISOString() }]);
    const publisher = {
      configured: true,
      thumbMediaId: '',
      execute: async (action, input) => {
        assert.equal(action, 'uploadCover');
        assert.ok(Buffer.isBuffer(input.buffer));
        return { mediaId: 'wx-cover-1', url: 'http://mmbiz.qpic.cn/demo/cover' };
      },
    };
    const mediaId = await ensureWechatCoverMediaId({ store, publisher, coverRef: local.id });
    assert.equal(mediaId, 'wx-cover-1');
    const covers = listWechatCovers(store);
    assert.equal(covers[0].mediaId, 'wx-cover-1');
    assert.equal(covers[0].url, 'https://mmbiz.qpic.cn/demo/cover');
    assert.equal(publisher.thumbMediaId, 'wx-cover-1');
  });
});

test('removeWechatCover 支持按 localId 删除', async () => {
  await withTempData(async () => {
    const store = memoryStore({
      'wechat.covers': [
        { id: 'a', localId: '11111111-1111-1111-1111-111111111111', mediaId: '', url: '/api/media/11111111-1111-1111-1111-111111111111/file' },
        { id: 'b', localId: '', mediaId: 'wx-2', url: 'https://mmbiz.qpic.cn/x' },
      ],
    });
    const next = removeWechatCover(store, '11111111-1111-1111-1111-111111111111');
    assert.equal(next.length, 1);
    assert.equal(next[0].mediaId, 'wx-2');
  });
});

test('deleteMedia 删除文件后 listMedia 为空', async () => {
  await withTempData(async () => {
    const item = saveMedia(png, { name: '临时图' });
    assert.equal(listMedia().length, 1);
    deleteMedia(item.id);
    assert.equal(listMedia().length, 0);
  });
});
