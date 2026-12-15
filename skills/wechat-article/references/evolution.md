# 近作落盘与表现复盘模板（线上数据盘）

每次写稿前（Skill §1）必须经 MCP 写入服务器 `DATA_DIR/article-evolution/`。  
换 Agent / 换电脑后，只要连同一套线上服务，记忆仍在。

近期措辞日志展示 12 轮。完整复盘按版本保存，历史证据可用 `reviewId` 单独读取。

## 0. 先读历史

调用 `wechat_get_evolution_memory`。

### 决策与实际执行

1. 读 `advice.decisions.holds`、`gaps` 和 `actions`。`decisionCenter.items` 包含各项证据、适用范围、反例、关联投稿和复核结果。传 `decisionId` 查历次版本。`origin=retrospective` 的生成时间只表示系统回溯旧资料的时间。不要据此推断历史上曾采用该建议。
2. 对本轮确实评估过的决策，在 `wechat_save_evolution_analysis` 的 `decisionFeedback` 数组中传 `decisionId`、`version`、`action` 和 `reason`。`try` 表示计划试用，`skip` 表示本轮跳过，`recheck` 表示需要核对。写清正文位置、适用条件或反例。没有可行动项时可传空数组，写清缺少的证据和下次复核条件。拒稿分类只用于检索，逐条核对原文、相关规则和后续是否复发。
3. 确定题材后，最多挑一个主要变化复试。选题或写法试验须先登记同维度、同标签、同一观测时点的单篇阅读目标。累计阅读、标签相关性、单篇命中均无法证明因果。至少两轮独立样本支持且没有反例时才考虑长期策略，等待作者确认。
4. 投稿前重新读取当前题材的 `advice.decisions.actions`。在 `wechat_submit_draft` 的 `decisionLinks` 中逐项使用最新 `id` 作为 `decisionId`，传 `version`、`choice` 和 `reason`。`adopt` 写明实际落实的位置，`skip` 说明跳过原因。采纳试验还要传 `topic` 及 `predictionIds`，这些预测同时列在投稿的顶层 `predictionIds` 或 `predictionLinks`。有 `hypothesisId` 时用顶层 `predictionLinks` 明确配对。检查项或跳过项不要绑定阅读成绩。若版本变了，重新审阅依据再提交。
5. 发表后确认文章归属、题材与实际写法，核对冻结的 24h、72h 成绩和改稿记录。拒稿、未核实的发表归属、已撤销的写法和冲突读数不能计入当前效果。区分系统判断、Agent 意向、投稿声明和作者结论。不得代替作者确认、删除或恢复规则。

### 核对原始台账

- 确定题材后带 `topic` 再读一次 `standingRules`，只执行 `applicable=true` 的规则。作者偏好按确认结果执行。数据策略核对 `currentEvidence` 和 `reviewReason`，探索经验仅作参考。`decisionStatus` 记录作者原决定，新提议需确认。
- `evolutionLog`：最近 12 轮措辞观察。样本摘要里的篇数和中位数是写入当时的服务端数字，只用来看当时的判断，不要抄进下一轮。
- `latestAnalysis`：上一轮完整复盘。**先读它的选题归因、框架归因和假设台账**，再决定本轮选题与框架；措辞观察放最后。
- `publishedRecent` 最多展示 50 篇。`baseline` 是该列表的摘要。复盘使用 `cohorts` 指定天数和时点，最多取 200 篇。`truncated` 为真时说明覆盖不全。遇到 `skippedRecords` 先核对受影响的记录。
- `hypotheses` 保存跨轮假设。`cohortEvidence` 是服务端根据分组样本计算的建议，需人工复核。`aiSuggestions` 汇总有明确建议的待验证假设。
- `predictions` 和 `predictionSummary` 记录写前预测及待关联数量。先看 `evaluation.scope`，单篇只对照已确认目标文章的读数。`reviewComparison.changed` 为真时，说明当前分组口径、篇数或阅读中位数与复盘时不同，原文只代表保存时的判断。
- 分组证据使用 `cohorts.samples` 和 `articleIds` 回查。先核对 `cohortEvidence.value` 与 `reference` 的方向，再看双方各自的中位数和篇数。每组至少三篇，全部近作打标率和同口径有效分类率都达到一半才可给出建议。对照不足时沿用 `reason`，勿将“其他”解释成一个题材。
- 分组按阅读次数中位数比较，只使用相对幅度。指定次数的旧分组判断保留原文，不能给策略增加支持轮次。可用 `hypothesisIds` 独立记录采用的写法，只有能核验的条件才可用 `predictionLinks` 配对。
- `reference` 填 `baseline` 时对照包含主组，填 `others` 时只取同题材的其他文章。比较框架时看 `matchedTopics`，按题材分开核对。`track.topics` 按不重叠的文章计算独立轮次。90 天内至少两轮支持、当前比较仍支持，且没有有效反例、单篇敏感性和窗口截断时才考虑推荐。
- 核对 `cohortEvidence.operator`、`threshold` 和 `thresholdSource`。高于或低于先取手填的 `minLift`，再取原文单一百分比，默认相差至少 10%。不低于或不高于时 `minLift` 表示允许偏差，默认 0。切换比较方式时重新填写。涉及多个目标或时点时拆开记录，有歧义先核对条件。
- 允许相等时写“不超过”或“不低于”。“没有超过”“不一定更高”等含糊否定保留待核对，不推断反向结论，也不增加支持或反对轮次。
- `decisions` 记录提议、确认和撤回。只有 `canOverride` 为真的记录仍可撤回。已由作者确认的规则在全局记忆里管理。`advice.outcomes` 区分投稿声明、发表保留、撤回和未知，分别核对 24h 和 72h。采用与阅读表现的关联不能证明因果。
- 近作备注和结构化标签都按文章 `id` 更新。同一批每篇只出现一次，遇到同名文章先核对编号和发表时间。未更新的 `note` 保持原样，只有明确要清除备注时才传空字符串。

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
- `apply` 记录实际改法。没有新观察可省略。
- `days` 取 7、30 或 90，`basis` 取 `24h` 或 `72h`，与本次读取的口径相同。复盘前读取完整台账，在 `hypotheses` 中逐条回传所有待验证假设的 `id` 和 `status`，每条一次。证据不足时继续 `pending`。新增假设填写 `dimension` 和 `claim`，默认待验证。同维度的判断需写清差异。旧台账已有同名记录时按 `id` 区分，重复提交同一条会取消整批写入。

**选题和框架的结论不要塞进 `points`**，服务端只收措辞观察。和已生效全局记忆重复、或复述六段式 / 结尾三步 / 字数 / 「标题带上今天」的 points 会被拒绝。结构已经写在 `SKILL.md`，本轮 points 只记语言文字上的新问题。

相同选题下比较框架，缺乏共同选题时不能归因。遇到 `cohorts.overlaps` 先核对样本是否相同。`cohorts.windows` 分开统计 24h 和 72h 精确、近似、缺测篇数。

用 `wechat_propose_standing_rule` 提议规则。拒稿经验传 `source: "rejection"` 和 `rejectionId`。数据策略传 `source: "repeated"`、`hypothesisId`、`topic`、`days`、`basis`。作者确认后再按当前证据判断适用性。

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
- 在 `cohorts.coverage` 中核对 24h 和 72h 精确读数的篇数。累计阅读只用于初步比较，在分析中注明，不计入长期策略的独立证据。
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

动笔前登记 24h 或 72h 的阅读次数、方向和幅度。每条只写一个时点和一个目标。指定次数用“本篇 24h 阅读不低于基准 100 次”，相对变化用“本篇 24h 阅读高于基准 20%”。暂不支持“基准的 80%”或“比基准高 10 次”。省略 `baselineReads` 时，服务端先识别原文基准，再取至少三篇同口径精确读数的中位数。核对返回的 `operator`、`expectedLift`、`baselineReads` 和 `targetReads`，登记后不能事后调整目标。投稿传 `predictionLinks: [{predictionId, hypothesisId}]`，每条预测只能核验一条维度、写法和时点相符的假设，同稿同假设每时点最多一条。未配对的预测或采用声明分别用 `predictionIds` 或 `hypothesisIds` 补充。

```json
{
  "predictions": [
    { "dimension": "topic", "claim": "工具更新 24h 阅读高于基准", "basis": "24h", "expectedLift": 0.2 }
  ]
}
```

发布后核对标题、发布时间及本轮选题说明，用 `wechat_save_predictions` 提交 `id` 和 `targetArticleId`。同类旧文章只能作为 `evidenceArticleIds`，不要据此猜测目标。每批每条预测只提交一次。同一判断有多轮时按 `id` 更新，另一篇沿用时加 `newRound: true`。若 `evaluation.submissionConflict` 为真，需先核对投稿归属，暂不能重新关联或标记命中、未中。

再读取 `predictions[].evaluation`。登记时缺少基准的预测无法自动计分，不能事后补写。若还未动笔，可先核实基准后另行登记。先看 `threshold` 和 `dueAt`，到期后核对实际取样时刻 `ageHours` 与 `actualReads`。容差窗口结束、结果冻结后，达到目标时建议 `confirmed`，未达到时建议 `missed`。未关联、未到期、缺基准或缺快照时保留 `pending`，并给出 `reason`。未注明观测时点且未关联文章的旧预测按分组比较。

只接受距目标一小时以内的读数，窗口关闭前的 `provisional` 不计分。`predictionSummary.metrics` 统计首次冻结成绩，`corrected` 单列更正后当前可核对的成绩。人工判定、退回待验证、改绑、解除关联和归档要在 `reason` 写明本次依据。首次登记时直接填写 `confirmed` 或 `missed` 也需要依据。待审核或已拒稿的投稿不能标记命中或未中。人工判定单列，错绑、冲突或时间顺序错误不能作为当前成绩。按月趋势分别统计 24h、72h。没有有效分母时命中率为 `null`。

简报的 `bindingIssues` 列出投稿或发表关联异常，`observationIssues` 列出观测冲突。冻结后如有同刻读数矛盾，或同一快照编号对应的实测时间改变，`evaluation.observationConflict` 为 `true`。只暂停对应时点的当前计分，复核无冲突后恢复，原始月报不变。临时读取失败或缺测不能推翻已冻结的读数。

`conditionIssues` 列出条件无法核验的旧预测。它们不再列入待关联任务，也不计入当前成绩。只能人工核对、单独解除旧关联或归档，不会跟随同稿其他时点自动关联。更正同稿的发表记录前，先解除异常时点的旧关联。原始月报保留，下一篇另行登记。

### 4.2 措辞自检 `wechat_analyze_wording`

提交前把正文传给 `wechat_analyze_wording`，返回：

- `aiSmell`：0-100，越高越像 AI 稿（≥50 先改）；
- `issues`：`LONG_SENTENCES`（长句比例高）、`TRANSITIONS`（与此同时 / 不难发现…）、`HEDGES`（在一定程度上…）、`NO_EMPHASIS`（没有加粗等重音）。

按 `issues` 检查正文，再提交待审核。
