# 近作落盘与表现复盘模板（线上数据盘）

每次写稿前（Skill §1）必须经 MCP 写入服务器 `DATA_DIR/article-evolution/`。  
换 Agent / 换电脑后，只要连同一套线上服务，记忆仍在。

近期措辞日志展示 12 轮。完整复盘按版本保存，历史证据可用 `reviewId` 单独读取。

## 0. 先读历史

调用 `wechat_get_evolution_memory`。

- `standingRules` 中仅 `status=active` 的规则生效。新提议需作者确认。
- `evolutionLog`：最近 12 轮措辞观察。样本摘要里的篇数和中位数是写入当时的服务端数字，只用来看当时的判断，不要抄进下一轮。
- `latestAnalysis`：上一轮完整复盘。**先读它的选题归因、框架归因和假设台账**，再决定本轮选题与框架；措辞观察放最后。
- `publishedRecent`：近作指标按本机最新采集刷新。`baseline.publishedCount` / `medianReads` / `medianLikes` 由服务端按最近 7 天重算。条目上的 `note` 是选题/框架归因的稳定标签，务必用固定格式。
- `hypotheses` / `aiSuggestions`：跨轮假设台账；每条带 `cohortEvidence`（AI 按 cohort 给出的建议状态，只读参考），`aiSuggestions` 汇总有明确建议的 pending 数。
- `predictions` 和 `predictionSummary` 记录写前预测及待关联数量。先看 `evaluation.scope`，单篇只对照已确认目标文章的读数。`reviewComparison.changed` 为真时，说明当前分组口径、篇数或阅读中位数与复盘时不同，原文只代表保存时的判断。
- 分组证据使用 `cohorts.samples` 和 `articleIds` 回查。先核对 `cohortEvidence.value` 与 `reference` 的方向，再看双方各自的中位数和篇数。每组至少三篇，全部近作打标率和同口径有效分类率都达到一半才可给出建议。对照不足时沿用 `reason`，勿将“其他”解释成一个题材。
- `decisions` 记录提议、确认和撤回。`track` 按互不重叠的样本计算独立轮次，90 天前的依据需要更新。

## 1. `wechat_save_published_memory`（覆盖写入 published-recent.json）

```json
{
  "fromLive": true,
  "days": 7,
  "items": [
    { "id": "article-id", "title": "标题", "note": "选题:模型发布；角度:普通用户当天能用什么；框架:问题-方案-清单；开篇:具体冲突；结尾:3 步动作；标题句式:问句式；配图:1-2图；强调:少量" }
  ]
}
```

说明：

- 近作按 **`days`（默认 7）** 取最近 N 天发布的文章。
- 服务端用本机已采集的 `reads` / `likes` 等覆盖名单，并重算 `baseline`。
- `items` 只是为了留下 `note`。`note` 必须用上面的固定标签，供下一轮按选题/框架分组对照；没把握的字段写 `待定`，不要留空。服务端会把角度 / 开篇 / 结尾收进受控词表（见 `cohorts.taxonomy`），不会因为措辞不同拆成多组。不要传 `baseline`，不要写账号总篇数或总阅读量。

## 2. `wechat_save_evolution_analysis`

一次写入两份东西，优先级固定为 **选题 > 框架 > 措辞**：

- `latestAnalysis`：覆盖 `latest-analysis.md`。**选题归因、框架归因、跨轮假设台账**、偏低篇目、高阅读对照都写在这里。
- `points` 写 0 到 3 条措辞观察，每条带《近作标题》和「一句原文」。无新发现传空数组，无法核实的原句不写。
- `apply` 记录实际改法。没有新观察可传空字符串。

**选题和框架的结论不要塞进 `points`**，服务端只收措辞观察。和已生效全局记忆重复、或复述六段式 / 结尾三步 / 字数 / 「标题带上今天」的 points 会被拒绝。结构已经写在 `SKILL.md`，本轮 points 只记语言文字上的新问题。

相同选题下比较框架，缺乏共同选题时不能归因。遇到 `cohorts.overlaps` 先核对样本是否相同。`cohorts.windows` 分开统计 24h 和 72h 精确、近似、缺测篇数。

用 `wechat_propose_standing_rule` 提议规则，按来源传入 `rejectionId` 或 `hypothesisId`。作者确认后才生效。

同一分钟内重复保存会替换最后一节，不会再追加一条。超过 12 轮时丢掉最旧的。

不要传 `logEntry`。不要在要点里写「55 篇 / 2595 阅读」这类账号总数。

服务端读取时会把旧日志收成上面这一式：字面量 `\n`、竖线单行、临时小标题都会变成同样的三节。写的时候按 `points` 和 `apply` 提交即可。

### `latestAnalysis` 模板

```markdown
# 近作表现复盘
- 分析时刻：YYYY-MM-DD HH:mm（Asia/Shanghai）
- 样本：最近 7 天。中位数用返回的 baseline，不要另算账号总数

## 基准
- 阅读中位 / 点赞中位：抄 `publishedRecent.baseline`（累计口径）
- cohort 基准：用 `cohorts.dimensions.*.baseline`（`cohorts.basis` 统一口径），不要和累计 baseline 混比
- 指标口径：优先 24h / 72h。`cohorts.coverage` 里看有多少篇有归一化数据；不足时用累计，并在分析里注明
- 明显偏低：《…》《…》

## 选题归因（第一优先级）
- 直接引用 `cohorts.dimensions.topic.groups`：取值 / 样本数 / 阅读中位 / lift
- 有效选题：…（样本 N，lift +…，证据：…）
- 偏弱选题：…（样本 N，lift −…，证据：…）
- 样本 < 3 的只当线索，不下结论
- 本篇要选：…；本篇要避：…

## 框架归因（第二优先级）
- 直接引用 `cohorts.dimensions.framework.groups`，必要时看 `opening` / `ending`
- 标题句式 / 开篇方式 / 分节结构 / 结尾动作 与表现的关系
- 本篇采用框架：问题-方案-清单 / 时间线-影响-动作 / 对比-取舍-建议 / 案例-拆解-复用
- 选它的理由：…

## 假设台账（跨轮保留）
- [已否定] …（上轮假设，证据：…）
- [已验证] …（本号近 7 天数据支持）
- [待验证] …（本轮新增，下轮继续看）

## 高阅读对照
- 《高阅读标题》：优先拆选题与框架，可复用点…

## 本轮措辞观察（有新发现时填写）
1. 《近作标题》「一句原文」这句的问题，以及本篇怎么换说法
2. …
3. …
```

写台账时先读 `hypotheses` 里 `pending` 的条目，**优先参考每条的 `cohortEvidence`（AI 已按 cohort 给出的建议状态）**，逐条更新状态，只新增本轮假设；不要把上一轮还没验证的假设删掉。同一轮用 `wechat_save_hypotheses` 写回，或在保存复盘时一并传 `hypotheses`（有 `pending` 时必须传）：`dimension` 用 `topic` / `framework`，`claim` 一句可验证判断，`evidenceArticleIds` 放证据文章 id，状态用 `pending` / `supported` / `rejected`。`latestAnalysis` 里保留这份人可读版本。

### `points` 与 `apply`

```json
{
  "latestAnalysis": "# 近作表现复盘\n…",
  "points": [
    "《稍早一篇》「这意味着一个新阶段」先下判断，本篇改成今天谁发布了什么",
    "《稍早一篇》「不难发现差距很大」没有主体，本篇写成两个具体数字",
    "《最新一篇》「值得注意的是」转折是空的，本篇接读者能做的一个动作"
  ],
  "apply": "开篇换成发布事实，删掉这意味着和值得注意的是"
}
```

服务端落盘的日志节类似：

```markdown
## YYYY-MM-DD HH:mm
### 样本摘要
- 近 7 天 2 篇；阅读中位 80；点赞中位 2
### 措辞观察
1. 《稍早一篇》「这意味着一个新阶段」先下判断，本篇改成今天谁发布了什么
2. 《稍早一篇》「不难发现差距很大」没有主体，本篇写成两个具体数字
3. 《最新一篇》「值得注意的是」转折是空的，本篇接读者能做的一个动作
### 本轮将如何落实
- 开篇换成发布事实，删掉这意味着和值得注意的是
```

## 3. `rationale` 中的「近作表现复盘」小节

```markdown
### 近作表现复盘
- 已写入线上 `wechat_save_published_memory` / `wechat_save_evolution_analysis`
- 选题归因：…（哪类选题有效 / 偏弱，证据）
- 框架归因：…
- 遵守的全局记忆：…
- 本轮措辞观察：1) 《标题》「原文」… 2) … 3) …

### 选题与框架
- 候选打分：A …；B …；C …（选中 A，总分 ≥14）
- 一句话角度：…
- 选定框架：…（正文小标题如何对应）
```

## 4. 写前预测与措辞自检

### 4.1 预测台账 `wechat_save_predictions`

动笔前登记时点、阅读方向和幅度。省略 `baselineReads` 时，服务端先识别原文基准，再取至少三篇同口径精确读数的中位数。投稿传 `predictionIds` 和实际采用的 `hypothesisIds`。

```json
{
  "predictions": [
    { "dimension": "topic", "claim": "工具更新 24h 阅读高于基准", "basis": "24h", "expectedLift": 0.2 }
  ]
}
```

发布后核对标题、发布时间及本轮选题说明，用 `wechat_save_predictions` 提交 `id` 和 `targetArticleId`。同类旧文章只能作为 `evidenceArticleIds`，不要据此猜测目标。另一篇沿用同一判断时加 `newRound: true`。

再读取 `predictions[].evaluation`。先看 `threshold` 和 `dueAt`，到期后核对实际取样时刻 `ageHours` 与 `actualReads`。达到目标时建议 `confirmed`，未达到时建议 `missed`。未关联、未到期、缺基准或缺快照时保留 `pending`，并给出 `reason`。未注明观测时点且未关联文章的旧预测按分组比较。

在 `predictionSummary.metrics` 查看基于快照的结果，人工确认单独记录。按月趋势分别统计 24h、72h。没有有效分母时命中率为 `null`。

### 4.2 措辞自检 `wechat_analyze_wording`

提交前把正文传给 `wechat_analyze_wording`，返回：

- `aiSmell`：0-100，越高越像 AI 稿（≥50 先改）；
- `issues`：`LONG_SENTENCES`（长句比例高）、`TRANSITIONS`（与此同时 / 不难发现…）、`HEDGES`（在一定程度上…）、`NO_EMPHASIS`（没有加粗等重音）。

按 `issues` 检查正文，再提交待审核。
