import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticlePlugins, downloadGeneratedImage, imageCount, imageSize } from './article-plugins/index.js';
import { createBuiltInPlugins, PluginRegistry } from './plugin-registry.js';
import { validateArticleOptions } from './article-pipeline.js';
import { listMedia } from './article-media.js';

// 真实的 1x1 PNG：saveMedia 会校验文件头，所以必须是有效图片字节。
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');
const article = { title: '配图文章', digest: '摘要', content: '## 实践\n\n正文。', plan: { imageBriefs: ['第一张概念图', '第二张概念图'] } };

function withImageEnv(values, work) {
  const keys = ['IMAGE_BASE_URL', 'IMAGE_API_KEY', 'IMAGE_MODEL', 'IMAGE_SIZE', 'IMAGE_COUNT', 'DATA_DIR'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const dir = mkdtempSync(join(tmpdir(), 'imagegen-'));
  process.env.DATA_DIR = dir;
  Object.assign(process.env, values);
  for (const [key, value] of Object.entries(values)) if (value === undefined) delete process.env[key];
  const restore = () => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
    rmSync(dir, { recursive: true, force: true });
  };
  return Promise.resolve()
    .then(() => work({ dir }))
    .finally(restore);
}

function registryWith(fetchImpl) {
  const registry = new PluginRegistry();
  // 只注册 AI 配图，保证渲染结果只受被测插件影响。
  for (const plugin of createArticlePlugins({ fetchImpl })) if (plugin.manifest.id === 'article-imagegen') registry.register(plugin);
  return registry;
}

const jsonResponse = payload => ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => payload });

test('image service responses using data[0].url are downloaded, validated and saved', () =>
  withImageEnv({ IMAGE_BASE_URL: 'https://img.example.com/v1', IMAGE_API_KEY: 'k', IMAGE_MODEL: 'img-model' }, async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith('/images/generations')) return jsonResponse({ data: [{ url: 'https://cdn.example.com/generated.png' }] });
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'image/png' }), arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) };
    };
    const result = await registryWith(fetchImpl).invoke('article-imagegen', 'transform', { article, options: { styleId: 'clean' } }, { step: async (_name, fn) => fn() });
    assert.equal(result.media.length, 1);
    assert.equal(result.media[0].mime, 'image/png');
    assert.match(result.media[0].source, /图片地址已下载/);
    assert.match(result.content, /^!\[/);
    assert.equal(calls.length, 2);
    assert.match(calls[1].url, /^https:\/\/cdn\.example\.com\/generated\.png$/);
    assert.equal(calls[1].options.signal instanceof AbortSignal, true);
    // 生成的插图确实落盘
    assert.equal(listMedia().length, 1);
  }));

test('a non-image content type never reaches disk', () =>
  withImageEnv({ IMAGE_BASE_URL: 'https://img.example.com/v1', IMAGE_API_KEY: 'k', IMAGE_MODEL: 'img-model' }, async () => {
    const fetchImpl = async url => (String(url).endsWith('/images/generations')
      ? jsonResponse({ data: [{ url: 'https://cdn.example.com/generated' }] })
      : { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/html' }), arrayBuffer: async () => new TextEncoder().encode('<html>not an image</html>').buffer });
    await assert.rejects(() => registryWith(fetchImpl).invoke('article-imagegen', 'transform', { article, options: { styleId: 'clean' } }, { step: async (_name, fn) => fn() }), /image\/png/);
    assert.deepEqual(listMedia(), []);
  }));

test('an oversized download is rejected before it is written', () =>
  withImageEnv({ IMAGE_BASE_URL: 'https://img.example.com/v1', IMAGE_API_KEY: 'k', IMAGE_MODEL: 'img-model' }, async () => {
    const fetchImpl = async url => (String(url).endsWith('/images/generations')
      ? jsonResponse({ data: [{ url: 'https://cdn.example.com/huge.png' }] })
      : { ok: true, status: 200, headers: new Headers({ 'content-type': 'image/png', 'content-length': String(9 * 1024 * 1024) }), arrayBuffer: async () => new ArrayBuffer(9 * 1024 * 1024) });
    await assert.rejects(() => registryWith(fetchImpl).invoke('article-imagegen', 'transform', { article, options: { styleId: 'clean' } }, { step: async (_name, fn) => fn() }), /8MB/);
    assert.deepEqual(listMedia(), []);
  }));

test('downloadGeneratedImage rejects non-http addresses and failing responses', async () => {
  await assert.rejects(() => downloadGeneratedImage('file:///etc/passwd', async () => { throw new Error('must not be called'); }), /地址无效/);
  await assert.rejects(() => downloadGeneratedImage('https://cdn.example.com/x.png', async () => ({ ok: false, status: 502, headers: new Headers() })), /HTTP 502/);
});

test('b64_json responses still save every requested image with its size and count', () =>
  withImageEnv({ IMAGE_BASE_URL: 'https://img.example.com/v1', IMAGE_API_KEY: 'k', IMAGE_MODEL: 'img-model', IMAGE_SIZE: '1792x1024', IMAGE_COUNT: '2' }, async () => {
    const bodies = [];
    const fetchImpl = async (_url, options) => {
      bodies.push(JSON.parse(options.body));
      return jsonResponse({ data: [{ b64_json: png.toString('base64') }] });
    };
    const result = await registryWith(fetchImpl).invoke('article-imagegen', 'transform', { article, options: { styleId: 'clean' } }, { step: async (_name, fn) => fn() });
    assert.equal(bodies.length, 2);
    assert.ok(bodies.every(body => body.size === '1792x1024'));
    assert.match(bodies[0].prompt, /配图文章/);
    assert.match(bodies[0].prompt, /第一张概念图/);
    assert.match(bodies[0].prompt, /no words, Chinese characters/);
    assert.match(bodies[0].prompt, /wide landscape composition/);
    assert.equal(result.media.length, 2);
    assert.equal(listMedia().length, 2);
    assert.match(result.media[0].caption, /1/);
    assert.match(result.media[1].caption, /2/);
    assert.equal(imageCount(), 2);
    assert.equal(imageSize(), '1792x1024');
  }));

test('image count defaults to one, caps at four and rejects malformed sizes', () =>
  withImageEnv({ IMAGE_COUNT: undefined, IMAGE_SIZE: undefined }, async () => {
    const defaults = { count: imageCount(), size: imageSize() };
    return defaults;
  }).then(async defaults => {
    assert.deepEqual(defaults, { count: 1, size: '1024x1024' });
    return withImageEnv({ IMAGE_COUNT: '9', IMAGE_SIZE: 'huge' }, async () => ({ count: imageCount(), size: imageSize() }));
  }).then(capped => {
    assert.equal(capped.count, 4);
    assert.equal(capped.size, '1024x1024');
  }));

test('an unconfigured image service stays unavailable and cannot be selected', async () => {
  const previous = { base: process.env.IMAGE_BASE_URL, key: process.env.IMAGE_API_KEY, model: process.env.IMAGE_MODEL };
  delete process.env.IMAGE_BASE_URL; delete process.env.IMAGE_API_KEY; delete process.env.IMAGE_MODEL;
  try {
    const built = createBuiltInPlugins();
    const plugin = built.list().find(item => item.manifest.id === 'article-imagegen');
    assert.equal(plugin.manifest.configured, false);
    assert.throws(() => validateArticleOptions({ enhancerIds: ['article-imagegen'] }, built), /尚未配置/);
    await assert.rejects(() => built.invoke('article-imagegen', 'transform', { article, options: { styleId: 'clean' } }, { step: async (_name, fn) => fn() }), /未配置图片服务/);
  } finally {
    if (previous.base !== undefined) process.env.IMAGE_BASE_URL = previous.base;
    if (previous.key !== undefined) process.env.IMAGE_API_KEY = previous.key;
    if (previous.model !== undefined) process.env.IMAGE_MODEL = previous.model;
  }
});

test('a response with neither b64_json nor url fails with an actionable message', () =>
  withImageEnv({ IMAGE_BASE_URL: 'https://img.example.com/v1', IMAGE_API_KEY: 'k', IMAGE_MODEL: 'img-model' }, async () => {
    const fetchImpl = async () => jsonResponse({ data: [{ revised_prompt: 'only text' }] });
    await assert.rejects(() => registryWith(fetchImpl).invoke('article-imagegen', 'transform', { article, options: { styleId: 'clean' } }, { step: async (_name, fn) => fn() }), /b64_json 或 url/);
    assert.deepEqual(listMedia(), []);
  }));