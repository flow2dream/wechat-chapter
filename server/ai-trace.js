/**
 * AI 痕迹检测（本地启发式，不联网、不调用模型）。
 *
 * 定位：给出「疑似 AI 行文特征」的可核对清单与一个参考分，帮助编辑在发布前
 * 定位需要人工改写的段落；它不代表任何第三方检测器的结论，也不承诺通过检测。
 *
 * 检测原则：
 * - 只统计可逐字核对的文本特征（模板句式、连接词密度、列举结构、句长方差等）。
 * - 每条命中都给出原文片段与位置，编辑可以一键定位，不输出无根据的断言。
 * - 分数只反映本工具覆盖到的特征密度，不声称等价于「AI 生成概率」。
 */

const maxHitsPerRule = 6;
const contextChars = 24;

/** 模板化句式：AI 中文写作里高频出现的套路开头与收尾。 */
const templatePatterns = [
  { id: 'cliche-opener', label: '模板化开头', pattern: /(?:在当今(?:这个)?(?:快速变化|信息爆炸|数字|人工智能|飞速发展)?的(?:时代|社会|世界)|随着[^。]{0,24}的(?:不断|快速|飞速|迅速)?(?:发展|普及|进步|推进)|众所周知|不难发现)[，,]/g },
  { id: 'cliche-summary', label: '模板化总结句', pattern: /(?:总(?:而言之|的来说|体来看)|综上(?:所述)?|由此可见|可以说，?)[，,]?/g },
  { id: 'empty-praise', label: '空洞评价句', pattern: /(?:具有重要的?(?:意义|价值|作用)|值得关注|值得深思|引人深思|令人深思|不言而喻|无疑)[，,。]/g },
  { id: 'future-outlook', label: '展望式套话', pattern: /(?:未来[，,]?(?:我们|人们)?(?:有理由相信|值得期待|拭目以待)|让我们(?:一起)?(?:拭目以待|期待)|时间(?:会|将)给出答案)[。]/g },
  { id: 'not-x-but-y', label: '「不是…而是…」对照句式', pattern: /不是[^。，;]{1,30}[，,]而是[^。]{1,40}[。]/g },
  { id: 'parallel-triple', label: '三段排比开头', pattern: /(?: 首先[，,][^。]{4,80}[。]?)?(?:其次[，,][^。]{4,80}[。])?(?:最后[，,][^。]{4,80}[。])/g },
];

/** 过度使用的逻辑连接词：适度出现正常，密度过高是机器行文的特征。 */
const connectiveWords = ['然而', '因此', '此外', '同时', '与此同时', '值得注意的是', '需要指出的是', '更重要的是', '换句话说', '事实上', '实际上', '与此同时'];

function plainText(markdown) {
  return String(markdown ?? '')
    .replace(/```[\s\S]*?```/g, ' ') // 代码块不计入散文统计
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // 图片
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // 链接保留文字
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_>|~-]{1,3}/g, ' ');
}

function sliceAround(text, index) {
  const start = Math.max(0, index - contextChars);
  const end = Math.min(text.length, index + contextChars);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

function sentenceStats(text) {
  const sentences = text.split(/[。！？!?]+/).filter(item => item.trim().length > 1);
  if (sentences.length < 4) return { avgLength: null, variance: null, uniform: false, sentences: sentences.length };
  const lengths = sentences.map(item => item.trim().length);
  const avg = lengths.reduce((sum, value) => sum + value, 0) / lengths.length;
  const variance = lengths.reduce((sum, value) => sum + (value - avg) ** 2, 0) / lengths.length;
  return { avgLength: avg, variance, uniform: variance < 12 && sentences.length >= 6, sentences: sentences.length };
}

/**
 * 检测一篇文章的 AI 行文特征。
 * @returns {{ score: number, level: 'low'|'medium'|'high', hits: Array<{rule, label, excerpt, index}>, stats: object, summary: string }}
 */
export function detectAiTraces({ title = '', digest = '', content = '' } = {}) {
  const text = plainText(`${title}\n\n${digest}\n\n${content}`);
  const chars = text.replace(/\s/g, '').length;
  const hits = [];
  for (const rule of templatePatterns) {
    const found = [...text.matchAll(rule.pattern)];
    if (!found.length) continue;
    for (const match of found.slice(0, maxHitsPerRule)) {
      hits.push({ rule: rule.id, label: rule.label, excerpt: sliceAround(text, match.index), index: match.index });
    }
    if (found.length > maxHitsPerRule) {
      hits.push({ rule: rule.id, label: rule.label, excerpt: `（同类命中 ${found.length} 处，仅展示前 ${maxHitsPerRule} 处）`, index: -1 });
    }
  }
  const connectiveCounts = [];
  let connectiveTotal = 0;
  for (const word of connectiveWords) {
    const count = (text.match(new RegExp(word, 'g')) ?? []).length;
    if (!count) continue;
    connectiveTotal += count;
    if (count >= 2) connectiveCounts.push(`${word}×${count}`);
  }
  const stats = sentenceStats(text);
  const density = chars > 400 ? connectiveTotal / (chars / 400) : connectiveTotal;

  // 计分：模板句式是主要证据（每处 10 分，封顶 50）；连接词密度、句长均匀度是辅助证据。
  // 分数只代表本工具覆盖特征的密度，阈值 45/20 来自对典型样本的手工校准：
  // 正常叙事 0 分、句长均匀 8 分、连接词堆砌 30 分、5 处模板句 50 分（高风险）。
  const penalties = [Math.min(50, hits.length * 10)];
  if (density >= 4) penalties.push(14);
  else if (density >= 2.5) penalties.push(7);
  if (connectiveCounts.length >= 3) penalties.push(8);
  if (stats.uniform) penalties.push(8);
  if (chars < 300 && hits.length >= 2) penalties.push(4); // 短文里模板句占比更高
  const score = Math.min(100, penalties.reduce((sum, value) => sum + value, 0));

  const level = score >= 45 ? 'high' : score >= 20 ? 'medium' : 'low';
  const summary = level === 'high'
    ? `检出 ${hits.length} 处模板化句式${connectiveCounts.length ? `，高频连接词：${connectiveCounts.slice(0, 4).join('、')}` : ''}；建议逐处改写后再发布。`
    : level === 'medium'
      ? `检出 ${hits.length} 处可优化特征${stats.uniform ? '，句长偏均匀' : ''}；建议人工通读一遍。`
      : `未检出明显的模板化行文特征${hits.length ? `（${hits.length} 处轻微命中）` : ''}。`;
  return { score, level, hits, stats: { ...stats, chars, connectiveTotal, density, connectiveCounts }, summary };
}

/** 组装成 analyzer 插件的标准 checks 输出（与 content-quality 同形状）。 */
export function aiTraceChecks(article) {
  const result = detectAiTraces(article);
  const checks = [
    {
      name: 'AI 痕迹评分',
      status: result.level === 'high' ? 'warning' : 'passed',
      detail: `${result.score} 分（${result.level === 'high' ? '偏高风险' : result.level === 'medium' ? '中等' : '低'}）。${result.summary}`,
    },
  ];
  if (result.stats.uniform) {
    checks.push({ name: '句长节奏', status: 'warning', detail: `全文 ${result.stats.sentences} 句平均 ${Math.round(result.stats.avgLength)} 字、方差 ${result.stats.variance.toFixed(0)}，句长过于均匀，建议合并或拆分几句。` });
  }
  if (result.stats.connectiveCounts.length >= 3) {
    checks.push({ name: '连接词密度', status: 'warning', detail: `逻辑连接词偏多：${result.stats.connectiveCounts.slice(0, 5).join('、')}。` });
  }
  for (const hit of result.hits.slice(0, 4)) {
    checks.push({ name: hit.label, status: 'warning', detail: `「${hit.excerpt}」` });
  }
  if (!result.hits.length && !result.stats.uniform) {
    checks.push({ name: '模板句式', status: 'passed', detail: '未检出模板化开头、总结句或排比结构。' });
  }
  return checks;
}
