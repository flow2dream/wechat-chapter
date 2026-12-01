import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCoverImage, decodeBase64Image, readImageDimensions, resolveImageBuffer } from './image-source.js';
import { drawConceptPng } from './illustration.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');
const coverPng = drawConceptPng({ width: 400, height: 220, label: 'COVER' });

test('decodeBase64Image accepts raw and data URL PNG', () => {
  const raw = decodeBase64Image(png.toString('base64'));
  assert.equal(Buffer.compare(raw, png), 0);
  const dataUrl = decodeBase64Image(`data:image/png;base64,${png.toString('base64')}`);
  assert.equal(Buffer.compare(dataUrl, png), 0);
});

test('resolveImageBuffer rejects missing and dual sources', async () => {
  await assert.rejects(() => resolveImageBuffer({}), /imageBase64 或 imageUrl/);
  await assert.rejects(
    () => resolveImageBuffer({ imageBase64: png.toString('base64'), imageUrl: 'https://example.com/a.png' }),
    /只提供/,
  );
});

test('resolveImageBuffer downloads https images through fetchImpl', async () => {
  const buffer = await resolveImageBuffer({
    imageUrl: 'https://cdn.example.com/cover.png',
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => String(png.length) },
      arrayBuffer: async () => png,
    }),
  });
  assert.equal(Buffer.compare(buffer, png), 0);
});

test('readImageDimensions and assertCoverImage reject tiny placeholder covers', () => {
  assert.deepEqual(readImageDimensions(png), { width: 1, height: 1, format: 'png' });
  assert.throws(() => assertCoverImage(png), /封面过小/);
  const ok = assertCoverImage(coverPng);
  assert.equal(ok.width, 400);
  assert.equal(ok.height, 220);
});
