# 近作落盘与表现复盘模板

每次写稿前（Skill §1）必须完成。路径相对当前 workspace 根目录。

## 1. `published-recent.json`（覆盖写入）

```json
{
  "syncedAt": "2026-12-03 16:40 Asia/Shanghai",
  "source": "wechat_list_articles sort=published limit=10",
  "baseline": {
    "medianReads": 120,
    "medianLikes": 2,
    "topReadsTitle": "示例高阅读标题"
  },
  "items": [
    {
      "id": "article-id",
      "title": "标题",
      "publishedAt": "2026-12-03T02:43:00.000Z",
      "url": "https://mp.weixin.qq.com/s/...",
      "reads": null,
      "readers": 2,
      "likes": 0,
      "shares": 0,
      "favorites": null,
      "note": "题材标签，可选"
    }
  ]
}
```

说明：`reads` / `likes` 等为 `null` 时照实记录，并在分析里标明数据不足。

## 2. `latest-analysis.md`（覆盖写入）

```markdown
# 近作表现复盘
- 分析时刻：YYYY-MM-DD HH:mm（Asia/Shanghai）
- 样本：近 N 篇（已写入 published-recent.json）

## 基准
- 阅读中位/均值：…
- 点赞中位/均值：…
- 明显偏低：《…》《…》

## 低阅读 / 低点赞原因假设
1. 《标题A》：原因…（可验证：标题无时效 / 开篇空话 / …）
2. 《标题B》：原因…

## 高阅读对照
- 《高阅读标题》：可复用点…

## 本轮进化要点（必须写进本篇）
1. …
2. …
3. …
```

## 3. `evolution-log.md`（只追加）

每次在文件**末尾**追加一节，保留历史以便下一轮读取：

```markdown
## YYYY-MM-DD HH:mm
### 样本摘要
- 近作 N 篇；偏低：…
### 原因
- …
### 进化要点
1. …
2. …
3. …
### 本轮将如何落实
- 选题 / 标题 / 结构各一句
```

## 4. `rationale` 中的「近作表现复盘」小节

```markdown
### 近作表现复盘
- 已同步 `.wechat-article-memory/published-recent.json`
- 偏低原因摘要：…
- 本轮进化要点：1) … 2) … 3) …
```
