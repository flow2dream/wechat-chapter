# MCP 接口

把公众号数据 API 包装成 MCP 工具。Agent 可以读取文章、阅读指标、历史快照与趋势，也可以把生成好的 Markdown 文章提交到网页「待审核」队列，并对待审核稿进行修改或删除。用户在页面预览并通过后，文章才会写入公众号草稿箱。不能发布、群发或触发采集。

服务需要先启动：

```bash
npm start        # http://127.0.0.1:3001
```

本地默认 MCP HTTP 地址为 `http://127.0.0.1:3001/mcp`；对外部署时把 `PUBLIC_BASE_URL` 设置为实际地址。stdio 传输通过 `WECHAT_MCP_API` 找到同一个 API。

设置 `APP_PASSWORD` 后，HTTP MCP 客户端需要发送 `Authorization: Basic ...`（用户名 `admin`，密码与登录密码相同）；stdio 入口通过 `WECHAT_MCP_AUTH` 读取同一个头。服务只保存密码的 scrypt 哈希，不会回显明文；设置页展示完整配置预览（密钥掩码），点击复制时弹出密码框，仅在本地生成真实 Authorization。

## 传输

### Streamable HTTP

```json
{
  "mcpServers": {
    "wechat-data": {
      "type": "http",
      "url": "http://127.0.0.1:3001/mcp"
    }
  }
}
```

支持 `POST` JSON-RPC（单条或批量）、`DELETE` 结束会话（无状态实现直接返回 204）。请求 `Accept: text/event-stream` 且不接受 JSON 时返回单条 SSE 事件。

### stdio

```json
{
  "mcpServers": {
    "wechat-data": {
      "command": "node",
      "args": ["/Users/you/wechat-publish-system/server/mcp-stdio.js"],
      "env": {
        "WECHAT_MCP_API": "http://127.0.0.1:3001"
      }
    }
  }
}
```

`npm run mcp` 等价于直接运行 `server/mcp-stdio.js`。

## 工具

### `wechat_overview`

回答「公众号整体数据怎么样」「最近采集到什么时候」。

参数：

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `days` | integer | 30 | 最近 N 天发布的文章，用于 `recent` 统计 |

返回要点：`totalArticles`、`publishedArticles`、`draftArticles`、`metrics.{reads,readers,likes,likers,shares,sharers,shareUnknown,favorites,favoriters}`（`value` 汇总 + `coverage` 有值篇数）、`recent`、`latestCapturedAt`、`snapshots`、`accounts`、`sync.lastRun`、`trendSummary`。

`shares` 是累计分享次数，`sharers` 是单篇分享人数。概览和列表按篇相加，人数没有跨文章去重。只有“分享”或“转发”而无单位时，原值保留在单篇 `shareUnknown`，汇总只给覆盖篇数，`value` 为 `null`。不要把这三项相加或互相补值。点赞、收藏也区分次数（`likes`、`favorites`）和人数（`likers`、`favoriters`）。

### `wechat_list_articles`

参数：

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `query` | string | — | 标题、摘要或作者关键词 |
| `pageType` | enum | 全部 | `published` / `drafts` / `analytics` |
| `sort` | enum | `captured` | `reads` / `published` / `captured` / `title` |
| `minReads` | integer | 0 | 阅读次数下限，人数不替代次数 |
| `limit` | integer | 20 | 1–200 |
| `offset` | integer | 0 | 偏移量 |

返回：`total`、`items[]`、`summary`（当前筛选下的汇总）。`items[]` 字段：

```json
{
  "id": "文章 ID",
  "title": "标题",
  "author": "作者",
  "url": "https://mp.weixin.qq.com/s/...",
  "publishedAt": "2026-11-20T02:00:00.000Z",
  "reads": 1200,
  "readers": 900,
  "likes": 30,
  "likers": null,
  "shares": 12,
  "sharers": 8,
  "shareUnknown": null,
  "favorites": 8,
  "favoriters": null,
  "lastSeenAt": "2026-11-30T02:00:00.000Z",
  "metricCount": 12
}
```

指标为 `null` 表示未采集到，不代表 0。

### `wechat_get_article`

参数：`articleId`（必填，来自列表的 `items[].id`）、`historyLimit`（1–200，默认 60）。

返回：

- `article`：与列表同结构的单篇卡片
- `metrics`：全部原始指标，含 `name`、`value`、`unit`、`period`、`measuredAt`
- `history`：按时间正序返回 `capturedAt` 和列表同口径的指标，快照缺项不从别的采样补齐
- `snapshots`：最近 N 次原始采集快照

`period` 为 `day:YYYY-MM-DD` 或 `unknown`（周期不明）的值不进入累计。相同测量时间、同一口径的分享值冲突时，保留 `conflict: true` 和 `candidates`，该值不参与合计。统计日期和发表时间分开读取，同一行明确标为“累计”的列仍按累计处理。

旧采集器曾把分享图标统一记为“分享人数”并使用通用单位 `count`。除能确认来自同一批 CSV / Excel 导入的记录外，这类值按待核处理。新采集到的明确累计值会解除更早的待核提示，但不会反推或覆盖历史快照。核对时请选择同一篇文章、同一统计周期，重新采集或导入含“分享次数”“分享人数”的微信导出表。

### `wechat_top_articles`

参数：`limit`（1–100，默认 10）、`days`（0 表示全部，默认 0）。按阅读量排序，`days > 0` 时只保留该时间窗内发布的文章。

### `wechat_trend`

参数：`days`（0–3650，默认 30；0 表示全部）、`startDate`、`endDate`（`YYYY-MM-DD`，与 `days` 二选一）、`metric`（`reads` 或 `readers`）。

返回：`range`、`points[]`（`day`、`daily`、`cumulative`）、`totals`。

口径：

- `daily` 是当天带统计日期的日数据，回答「当天新增」。
- `cumulative` 是当天各篇最后一次累计读数之和，回答「累计曝光」，不能当新增。
- 阅读人数按文章人数相加，未跨文章去重。

### `wechat_list_sync_runs`

参数：`limit`（1–200，默认 20）。返回采集页面、状态、发现/新增/更新/跳过条数与时间。

### `wechat_get_account`

无参数，返回本地账号标签：`name`、`type`、`profile`。

### `wechat_submit_draft`

把标题和 Markdown 正文提交到网页「待审核」队列，不直接调用微信草稿接口。用户需要在页面预览、修改标题/摘要/正文/封面并通过后，文章才会写入公众号草稿箱。

参数：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `title` | string | 是 | 1–64 字 |
| `content` | string | 是 | Markdown 正文，≤100000 字符 |
| `author` | string | 否 | 作者，最多 40 字 |
| `digest` | string | 否 | 摘要，最多 120 字 |
| `rationale` | string | 否 | 选题说明（Markdown），≤8000 字符；解释为什么选这个题、依据的热点和账号数据、来源。只显示在待审核页，不写入公众号正文 |
| `cover` | string | 否 | 封面素材 ID；不传则用配置的默认封面 |

返回：`submissionId`、`status`（`pending`）、`reviewUrl`、`warnings`、`message`。此时没有 `mediaId`，公众号草稿箱也不会新增内容。

图片规则：`qpic.cn` 图片保留；其他外链图片会在提交时移除并在 `warnings` 中列出，最多 20 条。正文只含外链图片时拒绝提交。

### `wechat_upload_draft`

旧工具名，兼容保留。行为与 `wechat_submit_draft` 相同，提交到待审核队列，不再直接写入公众号草稿箱。新调用优先使用 `wechat_submit_draft`。

### `wechat_list_submissions`

参数：`status`（`pending` / `uploaded` / `rejected`，可省略）、`limit`（1–100，默认 20）。

返回：`items[]`、`counts`。`items[]` 包含 `id`、`status`、`title`、`author`、`digest`、`contentLength`、`createdAt`、`mediaId`、`reviewNote`、`lastError`，不返回完整正文。拒稿复盘请用下面两个工具拉原文。

### `wechat_get_submission`

参数：`submissionId`（必填）。返回单篇完整投稿：`article`（含 Markdown 正文）、`rationale`、`reviewNote`、`status`，以及面向 Agent 的 `feedback`（拒稿时含 `reason` 与改写指引）。

### `wechat_update_submission`

修改仍为 `pending` 的投稿。参数：`submissionId`（必填），以及可选的 `title` / `content` / `author` / `digest` / `rationale` / `cover` / `coverImageUrl` / `coverImageBase64`（只传要改的字段）。`uploaded` / `rejected` 返回冲突错误；拒稿请改写后重新 `wechat_submit_draft`。

### `wechat_delete_submission`

参数：`submissionId`（必填）。删除 `pending` 或 `rejected` 投稿；`uploaded`（已入微信草稿箱）不能删。删除后不可恢复。

### `wechat_list_rejected_feedback`

参数：`limit`（1–20，默认 5）。只返回 `rejected` 投稿，且每条带上原文 `article.content`、选题说明 `rationale` 与拒绝理由 `reviewNote`，供写下一篇前复盘。

### `wechat_get_evolution_memory`

写前先读完整记忆，或传 `view=brief` 获取生效规则、写稿建议、反例、待办与命中表现。传 `topic` 筛选选题，`days` 选 7、30、90 天，`basis` 指定 `24h` 或 `72h`。按 `articleId` 查询文章档案，按 `reviewId` 回看对应复盘正文、证据与历史样本。

### `wechat_save_published_memory`

参数：`fromLive`（建议 `true`）、`days`（默认 7）、`items`（只带 `id`/`title`/`note`）。覆盖写入近作快照。`baseline` 由服务端重算，传入值会被忽略；`note` 里的结构化标签会被解析成 `features` 并生成 `cohorts`。

### `wechat_save_evolution_analysis`

传 `latestAnalysis`、`points`、`apply` 和对应的 `days`、`basis`。有待验证假设时传 `hypotheses`。可保存 0 到 3 条带《标题》和「原句」的措辞观察，无新发现传空数组。完整复盘存入 `article-evolution/history.sqlite`，迁移包包含该文件。近期日志展示 12 轮。

### `wechat_save_article_features`

参数：`items`（数组）。按 `id` 或 `title` 写入或覆盖单篇结构化特征：`topic` / `angle` / `framework` / `opening` / `ending`，以及可量化结构特征 `titleStyle`（问句式/数字式/对比式/悬念式/直述式）、`visual`（无图/1-2图/3图+）、`emphasis`（无强调/少量强调/密集强调），可选 `confidence`。用于纠正 `note` 解析不准的情况；不传的字段保留 `note` 解析结果。

### `wechat_save_predictions`

`predictions` 是数组。新预测需提供 `dimension` 和 `claim`。单篇预测在 `basis` 或原文写明 `24h` 或 `72h`，用 `expectedLift` 指定幅度，方向由原文确定。登记时可传正数 `baselineReads`，也可用原文的明确基准。两者均缺省时从至少三篇同口径快照的中位数取值。原始基准不会随近作滚动。相同判断用于另一篇稿件时设置 `newRound: true`。

`wechat_submit_draft` 支持 `predictionIds` 和 `hypothesisIds`。确认稿件后按预测 `id` 绑定 `targetArticleId`，同一投稿的所有预测同步关联。仅标题相同会列为候选。精确读数与目标时点最多相差一小时，采集越过窗口后冻结结果。`predictionSummary.metrics` 按已关联且有效的单篇读数计分，人工结果单独保留。`GET /api/wechat/evolution/predictions/:id/changes` 可回查变更。

`wechat_get_evolution_memory` 的 `reviewComparison` 给出复盘时和当前分组口径、纳入篇数及基准。`cohorts.samples` 可按 `groups[].articleIds` 追溯样本。`coverage` 以所有近作为分母，`usableCoverage` 以本轮同口径样本为分母，剔除未标注、待定和其他。`hypotheses[].cohortEvidence` 给出主组及对照组各自中位数、篇数和文章 ID。差异仅描述相关性。

### `wechat_analyze_wording`

参数：`text`（正文）。纯统计，不做修改：返回句数、平均句长、40 字长句比例、AI 过渡词与 hedging 频次、强调标记数、`aiSmell`（0-100）和 `issues` 修改清单（`LONG_SENTENCES` / `TRANSITIONS` / `HEDGES` / `NO_EMPHASIS`）。提交前自检用，`aiSmell ≥ 50` 先改。

### `wechat_save_hypotheses`

`hypotheses` 列表支持 `dimension`、`claim`、`status`、`evidenceArticleIds`、`nextCheckAt` 及结构化的 `subject`、`reference`、`operator`、`basis`、`metric`、`minLift`。`gt/lt` 默认差异至少 10%，`gte/lte` 默认允许相等，`minLift` 表示容差。新条目使用维度和判断原文，更新按 ID。`matchedTopics` 提供同一选题下的对照，`track` 提供独立轮次、反例和过期状态。

### `wechat_propose_standing_rule`

`text` 必填。可选 `source`、`sourceNote`、`confidence` 和对应的 `rejectionId` 或 `hypothesisId`。新提议保留待确认状态。已有生效规则不受影响。

### `wechat_list_drafts`

参数：`limit`（1–100，默认 20）。返回已经通过审核并写入公众号草稿箱的记录：`mediaId`、标题、作者、摘要、封面、正文长度、`warnings`、状态与时间。

### `wechat_publisher_status`

无参数。返回公众号接口是否已配置、AppID 后四位、是否配置默认封面素材 ID、可用封面数量。上传前先用它确认 `ready`。

## 典型调用顺序

```text
1. wechat_get_skill                        → 拉取线上最新写稿约定（失败则停写；不必本机装 skills）
2. wechat_overview                         → 账号整体是否已有数据、最近采集时间
3. wechat_list_rejected_feedback           → 复盘最近拒稿原文与理由（写稿前）
4. wechat_get_evolution_memory             → 读取近作记忆、features、cohorts、hypotheses 与日志
5. wechat_list_articles sort=published     → 拉近作指标
6. wechat_save_published_memory            → 近作快照写入数据盘（自动解析 note → features/cohorts）
7. wechat_save_evolution_analysis          → 低阅读/低点赞复盘写入数据盘
8. wechat_save_hypotheses                  → 选题/框架假设写回台账（同 claim 合并）
9. wechat_save_predictions                 → 写前预测登记（预期 lift → 发布后 verdict）
10. wechat_save_article_features           → 仅在 note 解析不准时纠正个别篇
11. wechat_analyze_wording                 → 提交前自检 AI 味，按 issues 改稿
12. wechat_publisher_status                → 提交前确认接口与封面
13. wechat_submit_draft                    → 提交到网页待审核，不写公众号
14. wechat_update_submission / delete      → 用户要求改稿或撤稿时就地处理
15. 用户在网页「待审核」预览并点通过        → 才写入公众号草稿箱
```

### `wechat_list_skills` / `wechat_get_skill`

写稿前经 MCP 读取线上 Skill，**不必本机安装** `skills/` 包。

| 工具 | 说明 |
| --- | --- |
| `wechat_list_skills` | 列出可用 Skill（含 `revision`、文件列表） |
| `wechat_get_skill` | 默认返回 `wechat-article` 的 `SKILL.md`；可传 `path=references/xxx.md` 按需拉细则 |

`wechat_get_skill` 参数：

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `skillId` | string | `wechat-article` | Skill id |
| `path` | string | `SKILL.md` | 省略则主文档；`references/evolution.md` 等按需 |

硬约定：拉取失败则停止写稿；`rationale` 应记录本次 `revision`。

## 错误

工具失败时返回：

```json
{
  "content": [{ "type": "text", "text": "{\"error\":\"文章不存在或尚未采集\",\"errcode\":404,\"action\":\"先用 wechat_list_articles 查找文章 ID\"}" }],
  "isError": true
}
```

Agent 应读取 `action` 决定下一步，不要重复提交同一个无效 ID。

## 边界

- 写稿约定以线上 `skills/` 为源，经 `wechat_get_skill` 按需读取；不要求本机落盘完整 Skill。references 按需拉取，避免一次塞满上下文。
- 查询以只读为主；写操作包括：`wechat_submit_draft` / `wechat_update_submission` / `wechat_delete_submission`（待审核队列）、近作记忆 `wechat_save_published_memory` / `wechat_save_evolution_analysis`，以及 `wechat_propose_standing_rule`（只提议，不生效）。用户通过审核、确认全局记忆后才进入草稿箱或长期记忆；没有发布或群发接口。
- 采集由服务端 Chromium「公众号后台」完成，MCP 不触发采集。
- 草稿上传依赖公众号 `AppID`、`AppSecret`，在「设置与 MCP」→「公众号接口」保存；环境变量 `WECHAT_APP_ID`、`WECHAT_APP_SECRET` 只作兜底。封面可用 `WECHAT_THUMB_MEDIA_ID` 或先通过 `POST /api/wechat/cover` 上传；上传的第一张封面会自动保存为默认封面。
- 数据是本机已保存的快照，不等于微信实时数据。
- 服务默认只监听 `127.0.0.1`。公网部署必须放在 HTTPS 与反向代理认证之后。
