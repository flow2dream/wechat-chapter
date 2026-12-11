# 近作落盘与表现复盘模板（线上数据盘）

每次写稿前（Skill §1）必须经 MCP 写入服务器 `DATA_DIR/article-evolution/`。  
换 Agent / 换电脑后，只要连同一套线上服务，记忆仍在。

进化日志**只保留最近 12 轮**。更早的轮次会被丢掉，不要在新日志里复述旧的总篇数或总阅读量。

## 0. 先读历史

调用 `wechat_get_evolution_memory`。

- `standingRules`：长期全局记忆。只遵守 `status=active`（含 `autoActive=true` 的 AI 自动生效规则）。`proposed` 是证据不足、仍待确认的，不要当成已通过。这些记忆不跟 12 轮丢掉。
- `evolutionLog`：最近 12 轮措辞观察。样本摘要里的篇数和中位数是写入当时的服务端数字，只用来看当时的判断，不要抄进下一轮。
- `latestAnalysis`：上一轮完整复盘。**先读它的选题归因、框架归因和假设台账**，再决定本轮选题与框架；措辞观察放最后。
- `publishedRecent`：近作指标按本机最新采集刷新。`baseline.publishedCount` / `medianReads` / `medianLikes` 由服务端按最近 7 天重算。条目上的 `note` 是选题/框架归因的稳定标签，务必用固定格式。
- `hypotheses` / `aiSuggestions`：跨轮假设台账；每条带 `cohortEvidence`（AI 按 cohort 给出的建议状态，只读参考），`aiSuggestions` 汇总有明确建议的 pending 数。
- `predictions` / `predictionSummary`：写前预测台账；每条带 `evaluation`（cohort 判定 `confirmed` / `missed` / `pending`），`predictionSummary` 汇总命中与未中数量。`cohorts.featureCoverage` 给出各维度打标覆盖率，低于 50% 的维度不下结论。
- `decisions`：AI 自主决策日志（自动生效的规则等），人可在进化记忆页「AI 决策」页撤回。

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
- `points`：恰好 3 条措辞观察，属于第三优先级。每条带《近作标题》和「一句原文」。服务端用它们生成 `evolution-log.md` 的新一节。
- `apply`：本轮如何把这 3 句写进正文。

**选题和框架的结论不要塞进 `points`**，服务端只收措辞观察。和已生效全局记忆重复、或复述六段式 / 结尾三步 / 字数 / 「标题带上今天」的 points 会被拒绝。结构已经写在 `SKILL.md`，本轮 points 只记语言文字上的新问题。

若同一选题或框架规律连续 **≥2 轮**出现，用 `wechat_propose_standing_rule` 提议一条全局记忆（`source=repeated`，`sourceNote` 写清规律与轮次，`confidence` 默认 0.6）；证据充分的会**自动生效**，不必等人确认。

全局记忆**以 AI 为主**：Agent 提议且证据充分（拒稿 / 连续 ≥2 轮 + `confidence ≥ 0.6`）的自动生效并写入 `decisions` 日志；Agent 不直接停用或删除已生效规则（那是人工干预）。人不认可时在进化记忆页停用/删除，即覆盖该 AI 决策。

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

## 本轮措辞观察（第三优先级，必须写进本篇）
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

写稿前登记一条本轮的「预期 → 验证」，`claim` **必须包含某个维度取值**（选题 / 框架 / 标题句式等），服务端靠它匹配 cohort 分组：

```json
{
  "predictions": [
    { "dimension": "topic", "claim": "工具更新 24h 阅读高于基准", "expectedLift": 0.2, "note": "上轮 cohort lift +15%" }
  ]
}
```

发布后调用 `wechat_get_evolution_memory`，看 `predictions[].evaluation.suggestedStatus`：

- `confirmed`：lift 达到 `expectedLift`，命中；
- `missed`：lift ≤ 0，未中；
- `pending`：样本不足或落在中间区间，继续观察。

出结果后用同一工具把 `status` 改成 `confirmed` / `missed`（可只传 `id` + `status`）。`hypotheses` 记跨轮规律，`predictions` 记单篇赌注，两者都要维护。

### 4.2 措辞自检 `wechat_analyze_wording`

提交前把正文传给 `wechat_analyze_wording`，返回：

- `aiSmell`：0-100，越高越像 AI 稿（≥50 先改）；
- `issues`：`LONG_SENTENCES`（长句比例高）、`TRANSITIONS`（与此同时 / 不难发现…）、`HEDGES`（在一定程度上…）、`NO_EMPHASIS`（没有加粗等重音）。

把 `issues` 当修改清单，改完再 `wechat_submit_draft`。这一步补的是「措辞」维度过去只能靠主观 3 条观察的问题。
