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
  };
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
    if (!this.configured) return null;
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(45_000),
      body: JSON.stringify({
        model: this.model,
        temperature: 0.65,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: '你是微信公众号编辑。只依据给出的选题摘要和角度写作，不得编造事实、数据、引语或来源。返回 JSON 对象，字段为 title、digest、content。正文使用 Markdown，包含 3 个左右的二级标题，表达清楚、克制，适合中文读者。title 不超过 64 字，digest 不超过 120 字。' },
          { role: 'user', content: JSON.stringify({ topic: topic.title, category: topic.category, summary: topic.summary, angle: topic.angle, sources: topic.sources, accountProfile: profile }) },
        ],
      }),
    });
    if (!response.ok) throw new Error(`模型服务返回 HTTP ${response.status}`);
    const payload = await response.json();
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('模型服务响应缺少文章内容');
    return { ...parseArticleJson(content), provider: 'configured-model' };
  }
}

export { parseArticleJson };
