import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeBase64Image, resolveImageBuffer } from './image-source.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');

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
