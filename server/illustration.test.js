import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseImageSearchHtml, findOnlineImage, generateWithImageService, buildImageGenerationPrompt, imageAspect,
  drawConceptPng, createIllustration, relevanceScore, tokenize,
  buildSearchQueries, rankCandidatesWithModel, planImageSlots, ensureSpecificQuery, loadUsedKeys, saveUsedKeys, imageKey,
} from './illustration.js';
import { createBuiltInPlugins } from './plugin-registry.js';
import { validateArticleOptions } from './article-pipeline.js';
import { readMedia } from './article-media.js';
import { extractPageImages, findSourcePageImage } from './illustration-pages.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');
const html = `<a class="iusc" m="{&quot;murl&quot;:&quot;https://images.unsplash.com/a.jpg&quot;,&quot;purl&quot;:&quot;https://unsplash.com/page&quot;,&quot;t&quot;:&quot;桌面&quot;}"></a>`
  + `<a class="iusc" m="{&quot;murl&quot;:&quot;http://insecure.example.test/b.jpg&quot;}"></a>`
  + `<a class="iusc" m="{&quot;murl&quot;:&quot;https://cdn.example.test/c.svg&quot;}"></a>`;

function withTempData(work) {
  const previous = process.env.DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'illustration-'));
  process.env.DATA_DIR = dir;
  const envKeys = ['ILLUSTRATION_SEARCH_URL', 'ILLUSTRATION_SEARCH_DISABLED', 'ILLUSTRATION_QUERY_MODEL_DISABLED', 'ILLUSTRATION_REAL_PHOTO_DISABLED', 'ILLUSTRATION_PHOTO_CATALOG_ENABLED', 'ILLUSTRATION_ALLOW_DRAWN', 'IMAGE_BASE_URL', 'IMAGE_API_KEY', 'IMAGE_MODEL'];
  const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  process.env.ILLUSTRATION_REAL_PHOTO_DISABLED = '1';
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

test('相关性打分区分高相关、弱相关与无关候选', () => {
  const query = 'DeepSeek Harness 工具调用 评测';
  const high = relevanceScore(query, { title: 'DeepSeek Harness tool calling evaluation', page: 'https://example.com/deepseek-harness-eval', url: 'https://images.unsplash.com/deepseek-harness.jpg' });
  const slight = relevanceScore(query, { title: '通用工具使用说明', page: 'https://example.com/tools', url: 'https://images.unsplash.com/tools.jpg' });
  const unrelated = relevanceScore(query, { title: '咖啡与日历桌面照片', page: 'https://example.com/coffee', url: 'https://images.unsplash.com/coffee.jpg' });
  assert.equal(high.accepted, true);
  assert.equal(slight.accepted, false, '只出现一个词时不能采用');
  assert.equal(unrelated.accepted, false);
  assert.ok(high.score > slight.score);
  assert.ok(tokenize('DeepSeek Harness').has('deepseek'));
});

test('图片尺寸会映射为一致的构图方向', () => {
  assert.equal(imageAspect('1024x1024'), 'square');
  assert.equal(imageAspect('1792x1024'), 'landscape');
  assert.equal(imageAspect('1024x1792'), 'portrait');
  assert.equal(imageAspect('invalid'), 'square');
});

test('图片生成提示词包含完整语境、构图要求和负向约束', () => {
  const prompt = buildImageGenerationPrompt({
    title: '家庭采购群助手', sectionHeading: '配置步骤', sectionText: '在群聊中确认商品、数量和配送时间。',
    brief: '家庭成员在群聊中共同确认采购清单，手机界面和清单卡片形成明确关系',
    query: 'OpenClaw 家庭采购 配置', kind: 'concept', styleName: '实操教程', color: '#3267a8',
  });
  assert.match(prompt, /家庭采购群助手/);
  assert.match(prompt, /配置步骤/);
  assert.match(prompt, /手机界面和清单卡片/);
  assert.match(prompt, /wide landscape/);
  assert.match(prompt, /no words, Chinese characters/);
  assert.match(prompt, /not a generic laptop/);
});

test('检索词由大纲生成，单词查询会补足为可区分短语', async () => {
  const derived = await buildSearchQueries({ title: 'DeepSeek', outline: ['模型评测流程'], imageBriefs: ['评测流程图'] });
  assert.deepEqual(derived, ['评测流程图', '模型评测流程']);
  const single = await buildSearchQueries({ title: 'DeepSeek', outline: [], imageBriefs: [] });
  assert.equal(tokenize(single[0]).size >= 2, true);
  const model = { articleJson: async () => ({ queries: ['OpenClaw 工具调用 边界', '热搜 歧义句 评测'] }) };
  assert.deepEqual(await buildSearchQueries({ title: '标题', outline: [], model }), ['OpenClaw 工具调用 边界', '热搜 歧义句 评测']);
});

test('长中文短语不会被英文产品名蒙混过关，必须由模型确认', async () => {
  const query = 'DeepSeek Harness 工具调用 评测 热搜歧义句';
  const single = relevanceScore(query, { title: 'DeepSeek 新模型大揭秘', page: 'https://example.com/a', url: 'https://cdn.example.test/deepseek.jpg' });
  assert.equal(single.accepted, false);
  const candidates = [
    { title: '焊缝检测尺焊接检验尺', page: 'https://b2b.baidu.com/a', url: 'https://images.unsplash.com/weld.jpg', relevance: relevanceScore(query, { title: '焊缝检测尺焊接检验尺', page: 'https://b2b.baidu.com/a', url: 'https://images.unsplash.com/weld.jpg' }) },
    { title: '家庭群聊机器人汇总采购清单界面示意', page: 'https://unsplash.com/family', url: 'https://images.unsplash.com/family.png', relevance: relevanceScore(query, { title: '家庭群聊机器人汇总采购清单界面示意', page: 'https://unsplash.com/family', url: 'https://images.unsplash.com/family.png' }) },
  ];
  const model = { articleJson: async () => ({ selected: [1], reasons: { '1': '与家庭群聊采购主题直接相关' } }) };
  const rank = await rankCandidatesWithModel({ candidates, context: { title: '家庭采购群助手' }, query, model });
  assert.deepEqual(rank.selected, [1]);
  assert.match(rank.reasons['1'], /相关/);
});

test('检索词优先取文章里的两个英文产品/工具名', async () => {
  const queries = await buildSearchQueries({ title: '自建 DeepSeek Harness：用热搜歧义句评测 OpenClaw 工具调用', outline: ['工具调用边界'], imageBriefs: ['评测流程图'] });
  assert.equal(queries[0], 'DeepSeek Harness');
});

test('联网搜图用紧凑短语检索、用完整短语判定相关性', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_URL = 'https://search.example.test/images';
  delete process.env.ILLUSTRATION_SEARCH_DISABLED;
  const page = '<a m="{&quot;murl&quot;:&quot;https://images.unsplash.com/deepseek-harness.png&quot;,&quot;purl&quot;:&quot;https://unsplash.com/a&quot;,&quot;t&quot;:&quot;DeepSeek Harness 快速上手&quot;}"></a>';
  let seen = null;
  const traces = [];
  const item = await findOnlineImage('DeepSeek Harness', {
    relevanceQuery: 'DeepSeek Harness 工具调用 评测 热搜歧义句',
    fetchImpl: async url => { seen = String(url); return { ok: true, text: async () => page }; },
    importImpl: async () => ({ id: 'online-tech', url: '/api/media/online-tech/file' }),
    model: { articleJson: async () => ({ selected: [0], reasons: { '0': '与文章主题一致' } }) },
    onTrace: entry => traces.push(entry),
  });
  assert.match(seen, /q=DeepSeek\+Harness/);
  assert.equal(item.id, 'online-tech');
  assert.match(item.illustrationRelevanceQuery, /热搜歧义句/);
  assert.equal(item.illustrationPageHost, 'unsplash.com');
  assert.match(item.illustrationModelReason, /一致/);
  assert.ok(traces.some(entry => entry.type === 'search' && /search\.example\.test/.test(entry.searchUrl)), '需记录搜索页');
  assert.ok(traces.some(entry => entry.type === 'candidate' && entry.pageHost === 'unsplash.com'), '需记录候选网页');
  assert.ok(traces.some(entry => entry.type === 'selected'), '需记录采用的网页');
}));

test('在线素材可用时直接入库并标注来源，不再调用图片服务', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_URL = 'https://search.example.test/images';
  delete process.env.ILLUSTRATION_SEARCH_DISABLED;
  let imported = null;
  const item = await findOnlineImage('桌面', {
    fetchImpl: async () => ({ ok: true, text: async () => html }),
    importImpl: async (url, options) => { imported = { url, options }; return { id: 'online-1', url: '/api/media/online-1/file', source: options.source }; },
  });
  assert.equal(item.id, 'online-1');
  assert.equal(item.illustrationOrigin, 'online');
  assert.equal(imported.url, 'https://images.unsplash.com/a.jpg');
  assert.match(imported.options.source, /网络素材 · unsplash\.com · 发布前请核实授权/);
}));

test('候选不达相关性阈值时不取通用无关照片', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_URL = 'https://search.example.test/images';
  delete process.env.ILLUSTRATION_SEARCH_DISABLED;
  const lowRelevance = '<a m="{&quot;murl&quot;:&quot;https://pic.nximg.cn/a.jpg&quot;,&quot;purl&quot;:&quot;https://www.nipic.com/page&quot;,&quot;t&quot;:&quot;风景壁纸&quot;}"></a>';
  const urls = [];
  const item = await findOnlineImage('OpenClaw 工具调用 边界', {
    fetchImpl: async () => ({ ok: true, text: async () => lowRelevance }),
    importImpl: async url => { urls.push(url); return { id: 'nope', url: '/api/media/nope/file' }; },
  });
  assert.equal(item, null, '无关或低相关候选应全部跳过');
  assert.deepEqual(urls, [], '不应下载任何低相关图片');
}));

test('已用过的图片键会被跳过，去重表可持久化', () => withTempData(async () => {
  const store = {
    settings: new Map(),
    getSetting(key, fallback) { return this.settings.has(key) ? this.settings.get(key) : fallback; },
    saveSetting(key, value) { this.settings.set(key, value); },
  };
  const keys = loadUsedKeys(store);
  keys.add(imageKey('https://images.unsplash.com/a.jpg?w=960'));
  saveUsedKeys(store, keys);
  assert.equal(loadUsedKeys(store).has(imageKey('https://images.unsplash.com/a.jpg?w=200')), true);
  process.env.ILLUSTRATION_SEARCH_URL = 'https://search.example.test/images';
  delete process.env.ILLUSTRATION_SEARCH_DISABLED;
  const item = await findOnlineImage('桌面', {
    fetchImpl: async () => ({ ok: true, text: async () => html }),
    importImpl: async () => ({ id: 'should-not-be-used', url: '/api/media/x/file' }),
    usedKeys: loadUsedKeys(store),
  });
  assert.equal(item, null, '同一张图不能再次使用');
}));

test('在线检索失败时回落到已配置的图片服务', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_DISABLED = '1';
  process.env.IMAGE_BASE_URL = 'https://img.example.test/v1';
  process.env.IMAGE_API_KEY = 'key';
  process.env.IMAGE_MODEL = 'fixture-image';
  const calls = [];
  const item = await createIllustration({
    query: '概念图', styleName: '资讯解读', allowDrawn: true,
    fetchImpl: async (url) => {
      calls.push(String(url));
      return { ok: true, json: async () => ({ data: [{ b64_json: png.toString('base64') }] }) };
    },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /img\.example\.test\/v1\/images\/generations/);
  assert.equal(item.illustrationOrigin, 'ai');
  assert.match(item.source, /AI 生成/);
  assert.equal(readMedia(item.id).buffer.length, png.length);
}));

test('概念图和结构图不再先走泛化搜图，而是直接使用图片服务', () => withTempData(async () => {
  process.env.IMAGE_BASE_URL = 'https://img.example.test/v1';
  process.env.IMAGE_API_KEY = 'key';
  process.env.IMAGE_MODEL = 'fixture';
  const calls = [];
  const item = await createIllustration({
    query: 'OpenClaw 家庭采购 配置', title: '家庭采购群助手', kind: 'concept', brief: '群聊里的采购清单与配置关系', allowDrawn: true,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
      return { ok: true, json: async () => ({ data: [{ b64_json: png.toString('base64') }] }) };
    },
  });
  assert.equal(item.illustrationOrigin, 'ai');
  assert.deepEqual(calls.map(call => call.url), ['https://img.example.test/v1/images/generations']);
  assert.match(calls[0].body.prompt, /家庭采购群助手/);
  assert.match(calls[0].body.prompt, /群聊里的采购清单/);
}));

test('在线素材与图片服务都不可用时本地绘制一张有效 PNG', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_DISABLED = '1';
  delete process.env.IMAGE_BASE_URL; delete process.env.IMAGE_API_KEY; delete process.env.IMAGE_MODEL;
  const item = await createIllustration({ query: '桌面流程', title: '测试文章', color: '#a27624', allowDrawn: true });
  assert.equal(item.mime, 'image/png');
  assert.equal(item.illustrationOrigin, 'drawn');
  assert.match(item.source, /本地绘制/);
  const buffer = readMedia(item.id).buffer;
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(buffer.length > 3000);
}));

test('本地绘制 4 种版式互不相同', () => {
  const buffers = [0, 1, 2, 3].map(variant => drawConceptPng({ seed: '同一篇文章', color: '#a27624', variant }));
  assert.equal(new Set(buffers.map(buffer => buffer.toString('base64'))).size, 4);
  assert.ok(buffers.every(buffer => buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'));
});

test('本地绘制把文章里的英文工具名写进图片，并记录检索网页', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_DISABLED = '1';
  delete process.env.IMAGE_BASE_URL; delete process.env.IMAGE_API_KEY; delete process.env.IMAGE_MODEL;
  const traces = [];
  const item = await createIllustration({
    query: 'OpenClaw 群聊机器人', title: '用 OpenClaw 搭家庭采购群助手', color: '#28765e', allowDrawn: true,
    onTrace: entry => traces.push(entry),
  });
  assert.equal(item.illustrationOrigin, 'drawn');
  assert.match(item.illustrationLabel, /OPENCLAW/);
  assert.match(item.caption, /OpenClaw 群聊机器人/);
  assert.ok(traces.some(entry => entry.type === 'drawn' && entry.label.includes('OPENCLAW')));
  const withLabel = readMedia(item.id).buffer;
  const withoutLabel = drawConceptPng({ seed: 'same', color: '#28765e', variant: 0 });
  assert.notEqual(withLabel.toString('base64'), withoutLabel.toString('base64'));
}));

test('文章 agent 按小节决定图片类型、来源和无需配图的位置', async () => {
  const content = '引言。\n\n## 配置步骤\n\n配置。\n\n## 风险边界\n\n风险。';
  const model = { articleJson: async () => ({ slots: [
    { section: 0, heading: '引言', kind: 'photo', query: '家庭采购 现场', brief: '家庭采购真实场景', source: 'hotspot', reason: '热点开场需要真实场景' },
    { section: 1, heading: '配置步骤', kind: 'diagram', query: 'OpenClaw 配置 流程', brief: '四步配置流程', source: 'web', reason: '步骤适合流程图' },
    { section: 2, heading: '风险边界', kind: 'none', query: '', brief: '', source: 'web', reason: '纯文字风险说明不配图' },
  ] }) };
  const slots = await planImageSlots({ title: '家庭采购群助手', content, model });
  assert.deepEqual(slots.map(slot => slot.kind), ['photo', 'diagram', 'none']);
  assert.equal(slots[0].source, 'hotspot');
  assert.equal(slots[1].section, 1);
});

test('没有模型时按配图说明推断截图、流程图和图表', async () => {
  const slots = await planImageSlots({
    title: '测试', content: '引言\n## 一\n正文\n## 二\n正文\n## 三\n正文',
    imageBriefs: ['产品界面截图', '四步流程图', '数据对比图'],
  });
  assert.deepEqual(slots.map(slot => slot.kind), ['screenshot', 'diagram', 'chart']);
  assert.equal(slots[0].source, 'hotspot');
});

test('真实照片和截图没有合适来源时留空，不伪造现场', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_DISABLED = '1';
  process.env.IMAGE_BASE_URL = 'https://img.example.test/v1';
  process.env.IMAGE_API_KEY = 'key'; process.env.IMAGE_MODEL = 'fixture';
  const calls = [];
  for (const kind of ['photo', 'screenshot']) {
    const item = await createIllustration({ query: '家庭采购 现场', kind, allowDrawn: true, fetchImpl: async url => { calls.push(String(url)); throw new Error('不应调用图片服务'); } });
    assert.equal(item, null);
  }
  assert.deepEqual(calls, []);
}));

test('图表和时间线按类型绘制有效 PNG', () => {
  const chart = drawConceptPng({ seed: '同一主题', kind: 'chart', label: 'DATA CHART' });
  const timeline = drawConceptPng({ seed: '同一主题', kind: 'timeline', label: 'TIMELINE' });
  assert.notEqual(chart.toString('base64'), timeline.toString('base64'));
  assert.equal(chart.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(timeline.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('智能配图优先从热点页取真实界面截图，不再调用 Bing', () => withTempData(async () => {
  const store = {
    settings: new Map(),
    getSetting(key, fallback) { return this.settings.has(key) ? this.settings.get(key) : fallback; },
    saveSetting(key, value) { this.settings.set(key, value); },
  };
  const pageHtml = `<html><title>OpenClaw 接入热点</title><img src="https://cdn.example.com/openclaw-ui.png" width="800" height="480" alt="OpenClaw 配置界面"></html>`;
  let bingCalled = false;
  const registry = createBuiltInPlugins({
    store,
    fetchImpl: async url => {
      const value = String(url);
      if (value.startsWith('https://hot.example.com/')) return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from(pageHtml) };
      if (value.startsWith('https://cdn.example.com/')) return { ok: true, status: 200, headers: { get: name => name === 'content-type' ? 'image/png' : String(png.length) }, arrayBuffer: async () => png };
      if (value.includes('bing.com')) { bingCalled = true; throw new Error('不应调用 Bing'); }
      throw new Error(`不应访问 ${value}`);
    },
  });
  const model = { articleJson: async system => {
    if (system.includes('slots 数组')) return { slots: [
      { section: 1, heading: '配置步骤', kind: 'screenshot', query: 'OpenClaw 配置 界面', brief: 'OpenClaw 配置界面截图', source: 'hotspot', reason: '需要真实界面' },
    ] };
    if (system.includes('selected 数字数组')) return { selected: [0], reasons: { '0': '真实配置界面，与当前小节对应' } };
    throw new Error('意外提示');
  } };
  const article = { title: '家庭采购群助手', digest: '摘要', content: '引言。\n\n## 配置步骤\n\n配置。', plan: { outline: ['配置步骤'], imageBriefs: ['OpenClaw 配置界面截图'] } };
  const result = await registry.invoke('article-illustration', 'transform', {
    article, options: { styleId: 'clean', allowDrawn: true },
    topic: { sources: [{ url: 'https://hot.example.com/openclaw', label: 'OpenClaw 接入热点' }] },
  }, { model, step: async (_name, fn) => fn() });
  assert.equal(result.media.length, 1);
  assert.equal(result.media[0].illustrationOrigin, 'source-page');
  assert.equal(result.media[0].illustrationKind, 'screenshot');
  assert.equal(result.media[0].illustrationPage, 'https://hot.example.com/openclaw');
  assert.equal(result.illustrationPlan[0].status, 'used');
  assert.match(result.media[0].source, /热点\/证据页面 · hot\.example\.com/);
  assert.ok(result.webPages.some(page => page.page === 'https://hot.example.com/openclaw'));
  assert.equal(bingCalled, false);
  assert.equal(readMedia(result.media[0].id).buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
}));

test('泛化检索词会被正文热点或产品名重写', () => {
  const sources = [{ label: '微博热搜 · 正午阳光这是什么意思' }];
  assert.equal(ensureSpecificQuery({ query: 'agent evaluation', brief: '三层评测框架', title: '自建 DeepSeek Harness 评测', sources, section: 0, kind: 'photo' }), '正午阳光这是什么意思 现场 实拍');
  assert.equal(ensureSpecificQuery({ query: 'DeepSeek 工具调用 界面', brief: '', title: 'DeepSeek Harness', sources: [], kind: 'screenshot' }), 'DeepSeek 工具调用 界面');
});

test('真实配图优先时把泛化示意图改为真实照片或界面截图', async () => {
  const model = { articleJson: async () => ({ slots: [
    { section: 1, heading: '评测框架', kind: 'diagram', query: 'agent evaluation', brief: '三张评测维度卡片', source: 'web', reason: '结构清楚' },
  ] }) };
  const slots = await planImageSlots({ title: 'DeepSeek Harness 评测', content: '引言\n## 评测框架\n正文', model, preferReal: true });
  assert.equal(slots[0].kind, 'screenshot');
});

test('真实配图优先时从实拍照片库取图，不再绘制概念图', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_DISABLED = '1';
  delete process.env.ILLUSTRATION_REAL_PHOTO_DISABLED;
  process.env.ILLUSTRATION_PHOTO_CATALOG_ENABLED = '1';
  delete process.env.IMAGE_BASE_URL; delete process.env.IMAGE_API_KEY; delete process.env.IMAGE_MODEL;
  const item = await createIllustration({
    query: '家庭采购 群聊', title: '家庭采购群助手', brief: '家人在群里汇总采购清单',
    kind: 'photo', importImpl: async () => ({ id: 'real-1', url: '/api/media/real-1/file', source: 'Unsplash' }),
  });
  assert.equal(item.illustrationOrigin, 'photo-catalog');
  assert.equal(item.illustrationKind, 'photo');
  assert.match(item.source, /Unsplash/);
}));

test('真实图片全部不可用时，默认留空且记录原因', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_DISABLED = '1';
  process.env.ILLUSTRATION_REAL_PHOTO_DISABLED = '1';
  delete process.env.IMAGE_BASE_URL; delete process.env.IMAGE_API_KEY; delete process.env.IMAGE_MODEL;
  let trace = null;
  const item = await createIllustration({ query: '家庭采购 群聊', title: '家庭采购群助手', onTrace: entry => { trace = entry; } });
  assert.equal(item, null);
  assert.match(trace?.reason || '', /真实配图优先/);
}));

test('本地结构图按采购/工具主题选择不同语义图形', () => {
  const shopping = drawConceptPng({ seed: '相同种子', color: '#28765e', variant: 0, topic: 'OpenClaw 家庭采购清单 群聊', label: 'OPENCLAW' });
  const technical = drawConceptPng({ seed: '相同种子', color: '#28765e', variant: 0, topic: 'DeepSeek API 工具调用', label: 'DEEPSEEK' });
  assert.notEqual(shopping.toString('base64'), technical.toString('base64'));
  assert.equal(shopping.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(technical.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('智能配图为同一篇文章插入多张互不重复的图片', () => withTempData(async () => {
  process.env.ILLUSTRATION_SEARCH_DISABLED = '1';
  delete process.env.IMAGE_BASE_URL; delete process.env.IMAGE_API_KEY; delete process.env.IMAGE_MODEL;
  const store = {
    settings: new Map(),
    getSetting(key, fallback) { return this.settings.has(key) ? this.settings.get(key) : fallback; },
    saveSetting(key, value) { this.settings.set(key, value); },
  };
  const registry = createBuiltInPlugins({ store });
  const article = {
    title: '测试文章', digest: '摘要',
    content: '## 第一节\n\n第一段。\n\n## 第二节\n\n第二段。',
    plan: { outline: ['工具调用流程', '评测边界'], imageBriefs: ['评测流程图', '工具调用示意'] },
  };
  const result = await registry.invoke('article-illustration', 'transform', { article, options: { styleId: 'clean', allowDrawn: true } }, {
    model: {}, step: async (_name, fn) => fn(),
  });
  assert.equal(result.media.length >= 2, true);
  assert.equal(new Set(result.media.map(item => item.id)).size, result.media.length, '同一篇文章不得重复用图');
  assert.equal(new Set(result.media.map(item => item.illustrationKey)).size, result.media.length);
  assert.equal((result.content.match(/!\[[^\]]*\]\(\/api\/media\//g) || []).length, result.media.length);
  assert.equal(result.illustrationReport.length, result.media.length);
  assert.ok(result.content.indexOf('## 第二节') > result.content.indexOf('## 第一节'), '章节顺序保持');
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

test('来源页面提取 og:image、JSON-LD、懒加载和 srcset，并过滤装饰图', () => {
  const page = { url: 'https://news.example.com/a', title: 'DeepSeek 工具评测', html: `
    <meta property="og:image" content="/images/deepseek-main.jpg">
    <meta name="twitter:image" content="https://cdn.example.com/share.jpg">
    <img data-src="/images/deepseek-detail.jpg" alt="工具调用界面" width="900" height="600">
    <img srcset="/images/deepseek-small.jpg 400w, /images/deepseek-large.jpg 1200w" width="900" height="600">
    <img src="/images/logo.png" alt="logo" width="800" height="500">
    <script type="application/ld+json">{"image":"https://cdn.example.com/jsonld.jpg"}</script>` };
  const images = extractPageImages(page);
  assert.ok(images.some(item => item.url.endsWith('/images/deepseek-main.jpg')));
  assert.ok(images.some(item => item.url.endsWith('/images/deepseek-detail.jpg')));
  assert.ok(images.some(item => item.url.endsWith('/images/deepseek-large.jpg')));
  assert.ok(images.some(item => item.url.endsWith('/jsonld.jpg')));
  assert.equal(images.some(item => item.url.endsWith('/logo.png')), false);
});

test('来源页模型返回空选择时使用最高相关图片兜底，并保留来源信息', async () => {
  await withTempData(async () => {
    const image = await findSourcePageImage({
      pages: [{ url: 'https://news.example.com/deepseek', title: 'DeepSeek 工具调用评测' }],
      query: 'DeepSeek 工具调用界面', relevanceQuery: 'DeepSeek 工具调用界面', kind: 'screenshot',
      model: { articleJson: async () => ({ selected: [], reasons: {} }) },
      fetchImpl: async () => new Response('<html><head><title>DeepSeek 工具调用评测</title><meta property="og:image" content="https://cdn.example.com/deepseek-interface.jpg"></head></html>', { status: 200 }),
      importImpl: async (url, options) => ({ mediaId: 'media-source-1', url, caption: options.caption }),
    });
    assert.equal(image.mediaId, 'media-source-1');
    assert.equal(image.illustrationOrigin, 'source-page');
    assert.match(image.illustrationPage, /news.example.com/);
    assert.match(image.illustrationModelReason, /热点来源页/);
  });
});
