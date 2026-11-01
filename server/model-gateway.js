function parseArticleJson(content) {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('模型没有返回有效 JSON');
  const article = JSON.parse(trimmed.slice(start, end + 1));
  for (const field of ['title', 'digest', 'content']) {
    if (typeof article[field] !== 'string' || !article[field].trim()) throw new Error(`模型返回缺少 ${field}`);
  }
  return {
    title: article.title.trim().slice(0, 64),
    digest: article.digest.trim().slice(0, 120),
    content: article.content.trim(),
    reasoningSummary: typeof article.reasoningSummary === 'string' ? article.reasoningSummary.trim().slice(0, 360) : '',
  };
}

function parseJsonObject(content, label) {
  const trimmed = String(content ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(`模型没有返回有效${label} JSON`);
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch (error) {
    throw new Error(`模型返回的${label} JSON 无法解析：${error.message}`);
  }
}

export class ModelGateway {
  constructor({ baseUrl = process.env.MODEL_BASE_URL, apiKey = process.env.MODEL_API_KEY, model = process.env.MODEL_NAME } = {}) {
    this.baseUrl = baseUrl?.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.model = model;
  }

  get configured() {
    return Boolean(this.baseUrl && this.apiKey && this.model);
  }

  async generateArticle(topic, profile = '') {
    if (!this.configured) throw new Error('尚未配置模型服务，开发者模式无法生成文章');
    let response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({
          model: this.model,
          temperature: 0.65,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: '你是微信公众号编辑。只依据给出的选题摘要和角度写作，不得编造事实、数据、引语或来源。返回 JSON 对象，字段为 title、digest、content、reasoningSummary。reasoningSummary 是给用户看的 1-3 句决策依据摘要，说明采用的切入角度和文章结构，不要输出详细内部思维过程。正文使用 Markdown，包含 3 个左右的二级标题，表达清楚、克制，适合中文读者。title 不超过 64 字，digest 不超过 120 字。' },
            { role: 'user', content: JSON.stringify({ topic: topic.title, category: topic.category, summary: topic.summary, angle: topic.angle, sources: topic.sources, accountProfile: profile }) },
          ],
        }),
      });
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new Error('模型服务请求超时（120 秒），请稍后重试');
      throw new Error(`模型服务请求失败：${error.message}`);
    }
    if (!response.ok) throw new Error(`模型服务返回 HTTP ${response.status}`);
    const payload = await response.json();
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('模型服务响应缺少文章内容');
    return { ...parseArticleJson(content), provider: 'relaycore', model: this.model };
  }

  async generateTopics({ prompt = '', profile = '', existingTitles = [] } = {}) {
    if (!this.configured) throw new Error('尚未配置模型服务，无法生成选题建议');
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        model: this.model,
        temperature: 0.7,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: '你是微信公众号选题编辑。根据账号定位和用户偏好提出 5 个具体、彼此不重复的候选选题。不要假称联网检索，不得编造新闻、来源、数据或事件；这些是待编辑评估的 AI 选题建议。返回 JSON 对象，字段 topics 为数组，每项包含 title、category、summary、angle、tags、score、reasoningSummary。score 是你对该选题与账号定位匹配程度的 0-100 主观评分，不代表热度或事实验证。每项用 1-2 句说明价值、给出可执行切入角度和匹配原因。' },
          { role: 'user', content: JSON.stringify({ preference: prompt, accountProfile: profile, avoidRepeatingTitles: existingTitles.slice(0, 80) }) },
        ],
      }),
    });
    if (!response.ok) throw new Error(`模型服务返回 HTTP ${response.status}`);
    const payload = await response.json();
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('模型服务响应缺少选题内容');
    const parsed = parseJsonObject(content, '选题');
    if (!Array.isArray(parsed.topics)) throw new Error('模型响应缺少 topics 数组');
    return parsed.topics.slice(0, 8).map((topic, index) => {
      for (const field of ['title', 'category', 'summary', 'angle']) {
        if (typeof topic[field] !== 'string' || !topic[field].trim()) throw new Error(`选题建议缺少 ${field}`);
      }
      return {
        title: topic.title.trim().slice(0, 100),
        category: topic.category.trim().slice(0, 40),
        summary: topic.summary.trim().slice(0, 500),
        angle: topic.angle.trim().slice(0, 300),
        reasoningSummary: typeof topic.reasoningSummary === 'string' ? topic.reasoningSummary.trim().slice(0, 300) : '',
        tags: Array.isArray(topic.tags) ? topic.tags.filter(tag => typeof tag === 'string').slice(0, 5).map(tag => tag.slice(0, 24)) : [],
        score: Number.isFinite(Number(topic.score)) ? Math.max(0, Math.min(100, Number(topic.score))) : null,
        status: 'AI推荐',
        sources: [{ label: 'AI 选题建议 · 待核实', url: '', age: '刚刚' }],
        reading: '待评估',
        createdAt: new Date().toISOString(),
        provider: 'relaycore',
        model: this.model,
      };
    });
  }
}

export { parseArticleJson };
