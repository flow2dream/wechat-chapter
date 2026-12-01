import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getMedia, saveMedia, updateMedia } from './article-media.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');

async function withTempData(fn) {
  const previous = process.env.DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'media-update-'));
  process.env.DATA_DIR = dir;
  try { return await fn(dir); }
  finally {
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
  }
}

test('updateMedia 可改名称与图注，并保留 url/mime', async () => {
  await withTempData(async () => {
    const created = saveMedia(png, { name: '旧名', caption: '旧图注', source: '测试' });
    const updated = updateMedia(created.id, { name: '新名称', caption: '新图注' });
    assert.equal(updated.name, '新名称');
    assert.equal(updated.caption, '新图注');
    assert.equal(updated.url, created.url);
    assert.equal(updated.mime, created.mime);
    assert.ok(updated.updatedAt);
    assert.equal(getMedia(created.id).name, '新名称');
  });
});

test('updateMedia 对无效或不存在 ID 报错', async () => {
  await withTempData(async () => {
    assert.throws(() => updateMedia('not-a-uuid', { name: 'x' }), /无效/);
    assert.throws(() => updateMedia('11111111-1111-1111-1111-111111111111', { name: 'x' }), /不存在/);
  });
});
