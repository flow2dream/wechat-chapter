import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseImageSearchHtml, findOnlineImage, generateWithImageService,
  drawConceptPng, createIllustration,
} from './illustration.js';
import { createBuiltInPlugins } from './plugin-registry.js';
import { validateArticleOptions } from './article-pipeline.js';
import { readMedia } from './article-media.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');
const html = `<a class="iusc" m="{&quot;murl&quot;:&quot;https://images.unsplash.com/a.jpg&quot;,&quot;purl&quot;:&quot;https://unsplash.com/page&quot;,&quot;t&quot;:&quot;桌面&quot;}"></a>`
  + `<a class="iusc" m="{&quot;murl&quot;:&quot;http://insecure.example.test/b.jpg&quot;}"></a>`
  + `<a class="iusc" m="{&quot;murl&quot;:&quot;https://cdn.example.test/c.svg&quot;}"></a>`;

function withTempData(work) {
  const previous = process.env.DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'illustration-'));
  process.env.DATA_DIR = dir;
  const envKeys = ['ILLUSTRATION_SEARCH_URL', 'ILLUSTRATION_SEARCH_DISABLED', 'IMAGE_BASE_URL', 'IMAGE_API_KEY', 'IMAGE_MODEL'];
  const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  const restore = () => {
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key]; else process.env[key] = previousEnv[key];
    }
    if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  };
  return Promise.resolve().then(work).finally(restore);
}

test('搜索结果只保留 https 的 PNG/JPEG 候选', () => {
  assert.deepEqual(parseImageSearchHtml(html), [{ url: 'https://images.unsplash.com/a.jpg', page: 'https://unsplash.com/page', title: '桌面' }]);
  assert.deepEqual(parseImageSearchHtml('没有 m 属性'), []);
});

test('在线素材可用时直接入库并标注来源，不再调用图片服务', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_URL = 'https://search.example.test/images';
  delete process.env.ILLUSTRATION_SEARCH_DISABLED;
  let imported = null;
  const item = await findOnlineImage('桌面', {
    fetchImpl: async () => ({ ok: true, text: async () => html }),
    importImpl: async (url, options) => { imported = { url, options }; return { id: 'online-1', url: '/api/media/online-1/file', source: options.source }; },
  });
  assert.equal(item.id, 'online-1');
  assert.equal(imported.url, 'https://images.unsplash.com/a.jpg');
  assert.match(imported.options.source, /网络素材 · unsplash\.com · 发布前请核实授权/);
}));

test('搜索结果没有开放版权图时取通用在线照片', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_URL = 'https://search.example.test/images';
  delete process.env.ILLUSTRATION_SEARCH_DISABLED;
  const blocked = '<a m="{&quot;murl&quot;:&quot;https://pic.nximg.cn/a.jpg&quot;,&quot;purl&quot;:&quot;https://www.nipic.com/page&quot;}"></a>';
  const urls = [];
  const item = await findOnlineImage('桌面', {
    fetchImpl: async () => ({ ok: true, text: async () => blocked }),
    importImpl: async url => { urls.push(url); return { id: 'generic-1', url: '/api/media/generic-1/file', source: '网络素材 · Unsplash' }; },
  });
  assert.equal(item.id, 'generic-1');
  assert.equal(urls.length, 1);
  assert.match(urls[0], /images\.unsplash\.com\/photo-/);
}));

test('在线检索失败时回落到已配置的图片服务', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_DISABLED = '1';
  process.env.IMAGE_BASE_URL = 'https://img.example.test/v1';
  process.env.IMAGE_API_KEY = 'key';
  process.env.IMAGE_MODEL = 'fixture-image';
  const calls = [];
  const item = await createIllustration({
    query: '概念图', styleName: '资讯解读',
    fetchImpl: async (url, options) => {
      calls.push(String(url));
      return { ok: true, json: async () => ({ data: [{ b64_json: png.toString('base64') }] }) };
    },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /img\.example\.test\/v1\/images\/generations/);
  assert.match(item.source, /AI 生成/);
  assert.equal(readMedia(item.id).buffer.length, png.length);
}));

test('在线素材与图片服务都不可用时本地绘制一张有效 PNG', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_DISABLED = '1';
  delete process.env.IMAGE_BASE_URL; delete process.env.IMAGE_API_KEY; delete process.env.IMAGE_MODEL;
  const item = await createIllustration({ query: '桌面流程', title: '测试文章', color: '#a27624' });
  assert.equal(item.mime, 'image/png');
  assert.match(item.source, /本地绘制/);
  const buffer = readMedia(item.id).buffer;
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(buffer.length > 3000);
  assert.equal(drawConceptPng({ seed: '同一标题', color: '#a27624' }).length > 3000, true);
}));

test('配图默认启用，可显式关闭；用户已选素材时不重复加图', () => {
  const registry = createBuiltInPlugins();
  assert.deepEqual(validateArticleOptions({}, registry).enhancerIds, ['article-illustration']);
  assert.deepEqual(validateArticleOptions({ illustration: false }, registry).enhancerIds, []);
  process.env.IMAGE_BASE_URL = 'https://img.example.test/v1';
  process.env.IMAGE_API_KEY = 'key';
  process.env.IMAGE_MODEL = 'fixture';
  try {
    const configured = createBuiltInPlugins();
    assert.deepEqual(validateArticleOptions({ enhancerIds: ['article-imagegen'], illustration: false }, configured).enhancerIds, ['article-imagegen']);
  } finally {
    delete process.env.IMAGE_BASE_URL; delete process.env.IMAGE_API_KEY; delete process.env.IMAGE_MODEL;
  }
});
