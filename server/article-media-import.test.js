import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importMediaFromUrl, readMedia } from './article-media.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');
const response = (body, init = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'image/png' }, ...init });

async function withTempData(fn) {
  const previous = process.env.DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'media-import-'));
  process.env.DATA_DIR = dir;
  try { return await fn(dir); }
  finally {
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
  }
}

test('外部 https 图片导入后成为本地 PNG/JPEG 素材', async () => {
  await withTempData(async () => {
    const item = await importMediaFromUrl('https://cdn.example.com/a.png', {
      name: '网络配图', caption: '示意图',
      fetchImpl: async url => { assert.equal(String(url), 'https://cdn.example.com/a.png'); return response(png); },
    });
    assert.match(item.url, /^\/api\/media\/[a-f0-9-]{36}\/file$/);
    assert.equal(item.mime, 'image/png');
    assert.match(item.source, /cdn\.example\.com/);
    assert.equal(readMedia(item.id).buffer.length, png.length);
  });
});

test('拒绝 http、内网地址与带账号信息的链接', async () => {
  await withTempData(async () => {
    const fetchImpl = async () => response(png);
    await assert.rejects(() => importMediaFromUrl('http://cdn.example.com/a.png', { fetchImpl }), /必须使用 https/);
    await assert.rejects(() => importMediaFromUrl('https://127.0.0.1/a.png', { fetchImpl }), /本机或内网/);
    await assert.rejects(() => importMediaFromUrl('https://192.168.1.8/a.png', { fetchImpl }), /本机或内网/);
    await assert.rejects(() => importMediaFromUrl('https://user:pw@cdn.example.com/a.png', { fetchImpl }), /账号信息/);
    await assert.rejects(() => importMediaFromUrl('not a url', { fetchImpl }), /图片地址无效/);
  });
});

test('跳转目标逐跳校验，内网跳转与过多跳转都拒绝', async () => {
  await withTempData(async () => {
    const redirect = location => response('', { status: 302, headers: { Location: location, 'Content-Type': 'text/plain' } });
    await assert.rejects(() => importMediaFromUrl('https://cdn.example.com/a.png', {
      fetchImpl: async () => redirect('http://127.0.0.1/a.png'),
    }), /必须使用 https|本机或内网/);
    await assert.rejects(() => importMediaFromUrl('https://cdn.example.com/a.png', {
      fetchImpl: async url => redirect(new URL(`/next-${Math.random()}`, url).href),
    }), /跳转次数过多/);
  });
});

test('超过 8MB、非图片内容与下载失败均拒绝入库', async () => {
  await withTempData(async () => {
    await assert.rejects(() => importMediaFromUrl('https://cdn.example.com/big.png', {
      fetchImpl: async () => response(png, { headers: { 'Content-Type': 'image/png', 'Content-Length': String(9 * 1024 * 1024) } }),
    }), /8MB/);
    await assert.rejects(() => importMediaFromUrl('https://cdn.example.com/a.png', {
      fetchImpl: async () => response(Buffer.from('<html>not an image</html>')),
    }), /PNG\/JPEG/);
    await assert.rejects(() => importMediaFromUrl('https://cdn.example.com/a.png', {
      fetchImpl: async () => response('', { status: 404 }),
    }), /下载失败/);
  });
});
