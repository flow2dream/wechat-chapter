import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAiTraces, aiTraceChecks } from './ai-trace.js';

const humanLike = {
  title: '记一次线下读书会',
  digest: '上周六在望京的读书会上，大家围绕《置身事内》聊了两个钟头。',
  content: [
    '这次读书会来了十四个人，比上次多了三个。开场是老陈主持，他先抛了个问题：地方财政和普通人有什么关系。',
    '',
    '我印象最深的是一位做市政设计的大姐的发言。她提到自己经手过的一个管网改造项目，预算批了两年才落地，中间改了三版图纸。',
    '',
    '散场后我和两个人交换了联系方式。下周准备约时间把这次讨论整理成一篇文章发在公众号上。',
  ].join('\n'),
};

const aiLike = {
  title: '人工智能时代的思维方式变革',
  digest: '在当今快速变化的时代，人工智能正在深刻改变我们的生活方式。',
  content: [
    '在当今快速变化的时代，人工智能正在深刻改变我们的生活方式。',
    '',
    '首先，人工智能提升了生产效率。其次，人工智能改变了工作方式。最后，人工智能重塑了人机关系。',
    '',
    '然而，值得注意的是，这种变革不是技术层面的，而是认知层面的革命。',
    '',
    '总而言之，未来，让我们拭目以待。',
  ].join('\n'),
};

test('AI-like text scores high with located hits', () => {
  const result = detectAiTraces(aiLike);
  assert.ok(result.score >= 45, `score ${result.score} should be high`);
  assert.equal(result.level, 'high');
  assert.ok(result.hits.length >= 4);
  // 每条命中都能定位到可读片段
  for (const hit of result.hits) {
    assert.equal(typeof hit.excerpt, 'string');
    assert.ok(hit.excerpt.length > 0);
  }
  // 模板句式命中应覆盖开头、总结与「不是…而是…」
  const rules = new Set(result.hits.map(hit => hit.rule));
  assert.ok(rules.has('cliche-opener'), 'should hit template opener');
  assert.ok(rules.has('cliche-summary'), 'should hit template summary');
  assert.ok(rules.has('not-x-but-y'), 'should hit not-x-but-y pattern');
  assert.ok(rules.has('parallel-triple'), 'should hit 首先/其次/最后 parallel');
});

test('human-like text scores low', () => {
  const result = detectAiTraces(humanLike);
  assert.ok(result.score < 20, `score ${result.score} should be low`);
  assert.equal(result.level, 'low');
});

test('connective density is reported but not fatal alone', () => {
  const content = ['然而，这一段的转折是必要的。', '因此，我们做了调整。', '此外，还补充了两个用例。', '同时，文档同步更新了。', '实际上，这个改动很小。'].join('\n\n').repeat(2);
  const result = detectAiTraces({ title: '一次小重构', digest: '记录这次改动的原因。', content });
  assert.ok(result.stats.connectiveTotal >= 10);
  assert.ok(result.stats.connectiveCounts.some(item => item.startsWith('然而')));
  // 适度使用连接词不该直接判 high
  assert.notEqual(result.level, 'high');
});

test('uniform sentence lengths are flagged', () => {
  const sentences = [];
  for (let index = 0; index < 10; index += 1) sentences.push(`这一段的长度保持一致，讨论一个独立的小话题${index}。`);
  const result = detectAiTraces({ title: '均匀节奏', digest: '', content: sentences.join('\n\n') });
  assert.equal(result.stats.uniform, true);
  assert.ok(result.score > 0);
});

test('aiTraceChecks emits analyzer-shaped checks with pass on clean text', () => {
  const checks = aiTraceChecks(humanLike);
  assert.ok(Array.isArray(checks) && checks.length >= 1);
  assert.ok(checks.every(item => ['passed', 'warning', 'failed'].includes(item.status)));
  assert.ok(checks.every(item => typeof item.name === 'string' && typeof item.detail === 'string'));
  const names = checks.map(item => item.name);
  assert.ok(names.includes('AI 痕迹评分'));
  assert.equal(checks.find(item => item.name === 'AI 痕迹评分').status, 'passed');
});

test('aiTraceChecks warns on AI-like text and quotes excerpts', () => {
  const checks = aiTraceChecks(aiLike);
  const score = checks.find(item => item.name === 'AI 痕迹评分');
  assert.equal(score.status, 'warning');
  assert.match(score.detail, /\d+ 分/);
  // 命中片段以 check 形式暴露，编辑可定位
  assert.ok(checks.some(item => item.name === '模板化开头' || item.name === '模板化总结句'));
});

test('empty content is handled without crash', () => {
  const result = detectAiTraces({ title: '', digest: '', content: '' });
  assert.equal(result.level, 'low');
  const checks = aiTraceChecks({ title: '无正文', digest: '', content: '' });
  assert.ok(checks.length >= 1);
});
