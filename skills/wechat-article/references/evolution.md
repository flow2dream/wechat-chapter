# 近作落盘与表现复盘模板（线上数据盘）

每次写稿前（Skill §1）必须经 MCP 写入服务器 `DATA_DIR/article-evolution/`。  
换 Agent / 换电脑后，只要连同一套线上服务，记忆仍在。

进化日志**只保留最近 12 轮**。更早的轮次会被丢掉，不要在新日志里复述旧的总篇数或总阅读量。

## 0. 先读历史

调用 `wechat_get_evolution_memory`。

- `evolutionLog`：最近 12 轮要点。样本摘要里的篇数和中位数是写入当时的服务端数字，只用来看当时的判断，不要抄进下一轮。
- `latestAnalysis`：上一轮完整复盘。
- `publishedRecent`：近作指标按本机最新采集刷新。`baseline.publishedCount` / `medianReads` / `medianLikes` 由服务端按最近 7 天重算。

## 1. `wechat_save_published_memory`（覆盖写入 published-recent.json）

```json
{
  "fromLive": true,
  "days": 7,
  "items": [
    { "id": "article-id", "title": "标题", "note": "题材标签，可选" }
  ]
}
```

说明：

- 近作按 **`days`（默认 7）** 取最近 N 天发布的文章。
- 服务端用本机已采集的 `reads` / `likes` 等覆盖名单，并重算 `baseline`。
- `items` 只为了留下 `note`。不要传 `baseline`，不要写账号总篇数或总阅读量。

## 2. `wechat_save_evolution_analysis`

一次写入两份东西，职责分开：

- `latestAnalysis`：覆盖 `latest-analysis.md`。原因、偏低篇目、高阅读对照写在这里。
- `points`：恰好 3 条短要点。服务端用它们生成 `evolution-log.md` 的新一节。
- `apply`：本轮如何把这 3 条写进正文。

同一分钟内重复保存会替换最后一节，不会再追加一条。超过 12 轮时丢掉最旧的。

不要传 `logEntry`。不要在要点里写「55 篇 / 2595 阅读」这类账号总数。

服务端读取时会把旧日志收成上面这一式：字面量 `\n`、竖线单行、临时小标题都会变成同样的三节。写的时候按 `points` 和 `apply` 提交即可。

### `latestAnalysis` 模板

```markdown
# 近作表现复盘
- 分析时刻：YYYY-MM-DD HH:mm（Asia/Shanghai）
- 样本：最近 7 天。中位数用返回的 baseline，不要另算账号总数

## 基准
- 阅读中位 / 点赞中位：抄 baseline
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

### `points` 与 `apply`

```json
{
  "latestAnalysis": "# 近作表现复盘\n…",
  "points": [
    "标题带上今天的具体事件",
    "开篇第一句给可读的数字",
    "结尾给出读者能做的三步"
  ],
  "apply": "选题用今天的发布，标题写出事件，开篇先给差距数字"
}
```

服务端落盘的日志节类似：

```markdown
## YYYY-MM-DD HH:mm
### 样本摘要
- 近 7 天 2 篇；阅读中位 80；点赞中位 2
### 进化要点
1. 标题带上今天的具体事件
2. 开篇第一句给可读的数字
3. 结尾给出读者能做的三步
### 本轮将如何落实
- 选题用今天的发布，标题写出事件，开篇先给差距数字
```

## 3. `rationale` 中的「近作表现复盘」小节

```markdown
### 近作表现复盘
- 已写入线上 `wechat_save_published_memory` / `wechat_save_evolution_analysis`
- 偏低原因摘要：…
- 本轮进化要点：1) … 2) … 3) …
```
