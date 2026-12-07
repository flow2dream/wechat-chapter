# 近作落盘与表现复盘模板（线上数据盘）

每次写稿前（Skill §1）必须经 MCP 写入服务器 `DATA_DIR/article-evolution/`。  
换 Agent / 换电脑后，只要连同一套线上服务，记忆仍在。

## 0. 先读历史

调用 `wechat_get_evolution_memory`，阅读返回的 `evolutionLog` / `latestAnalysis`。  
`publishedRecent` 的指标会按**本机最新采集**刷新，不要只信自己上一轮缓存的 list 结果。

## 1. `wechat_save_published_memory`（覆盖写入 published-recent.json）

```json
{
  "syncedAt": "2026-12-03 16:40 Asia/Shanghai",
  "source": "wechat_list_articles pageType=published sort=published days=7",
  "days": 7,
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

说明：近作快照按 **`days`（默认 7）** 取最近 N 天发布的文章，不再固定最近 10 篇；服务端写入时会用本机已采集的最新 `reads`/`likes` 等覆盖你传入的数值，**`note` / `baseline` 仍保留**。也可 `fromLive=true` 直接按本机最近 7 天已发表文章生成快照。

## 2. `wechat_save_evolution_analysis`

一次写入：

- `latestAnalysis`：覆盖 `latest-analysis.md`
- `logEntry`：追加到 `evolution-log.md`

### `latestAnalysis` 模板

```markdown
# 近作表现复盘
- 分析时刻：YYYY-MM-DD HH:mm（Asia/Shanghai）
- 样本：最近 7 天发布（已 wechat_save_published_memory，默认 days=7）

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

### `logEntry` 模板

```markdown
## YYYY-MM-DD HH:mm
### 样本摘要
- 近 7 天 N 篇；偏低：…
### 原因
- …
### 进化要点
1. …
2. …
3. …
### 本轮将如何落实
- 选题 / 标题 / 结构各一句
```

## 3. `rationale` 中的「近作表现复盘」小节

```markdown
### 近作表现复盘
- 已写入线上 `wechat_save_published_memory` / `wechat_save_evolution_analysis`
- 偏低原因摘要：…
- 本轮进化要点：1) … 2) … 3) …
```
