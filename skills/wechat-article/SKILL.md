---
name: wechat-article
description: >-
  撰写并提交微信公众号文章（选题、标题、正文、封面/配图、待审核投稿）。
  先选具体新闻事件，再拟标题。资讯写清事实，篇幅由信息量决定。
  作者默认 BANG。由本地 Agent 查当日热点与一手来源。
  封面必填。每次写稿前必须：①经 MCP wechat_get_skill 拉取最新约定；②复盘拒稿；③近作落盘并分析低阅读/低点赞。
  不必本机安装 skills 包。在用户提到公众号、推文、写稿、WeChat article、MCP 投稿、待审核时使用。
---

# 微信公众号写稿 Skill（BANG）

> **经 MCP 拉取的线上约定**。下列「默认」为硬约定；仅当用户当场改口时才覆盖。  
> 不以本机 `skills/` 副本为准；每次写稿前必须先 `wechat_get_skill`。

## When to Use

- 用户要**新写**或**改写**一篇可发表的公众号文章
- 用户要求结合**本号历史数据**、**最新事实热点**、再经 **MCP 提交待审核**
- 用户明确说「用写公众号的 skill / 按公众号流程写」

不要用于：纯改代码、纯查数不写稿、或只要一句话标题脑暴且不写正文。

## 账号默认

| 项 | 默认 |
| --- | --- |
| **author** | **`BANG`** |
| 发布动作 | 只到「待审核」，不擅自写入草稿箱 / 群发 |
| 选题时效 | 优先新近事件和有新进展的报道，区分新闻披露与热榜观察时间 |
| 配图 | AI 生成 **或** 从来源取图；**必须与正文强相关**（见 §6.0）；禁止占位假图 / 万能氛围图 |
| **封面** | **必填**（无封面会提交失败） |
| **先拉线上 Skill** | **必做**（见 §-1）；未拉取或失败不得写稿 |
| **写前拒稿复盘** | **必做**（见 §0）；未复盘不得选题、写正文或提交 |
| **近作落盘 + 表现复盘** | **必做**（见 §1）；未写入线上数据盘、未总结低阅读/低点赞原因不得写稿 |
| 体量 | 标题 ≤64 字，摘要 ≤120 字，正文非空且在 10 万字符内 |
| 正文 | 资讯围绕标题核实事实，讲清即止。教程或评测按具体问题展开 |
| 优先级 | 选题与标题。文章结构仅作历史检索，不参与评分 |

---

## 总流程（按顺序）

```text
-1. MCP wechat_get_skill 拉取最新 SKILL.md（硬门禁）
        ↓
0. 复盘已拒绝稿件（硬门禁）
        ↓
1. 近作落盘到线上数据盘 + 低阅读/低点赞分析（硬门禁）
        ↓
2. 读账号与对照数据 → 3. 本地核实事件和当日关注度 → 4. 保存选题与候选标题
        ↓
5. 围绕标题写正文（author=BANG） → 6. 上传封面，按需配正文图
        ↓
7. MCP 提交待审核  →  8. 回报审核链接
```

**没有先完成 §-1、§0 与 §1，禁止进入 §2 之后的任何写稿步骤。**  
即使没有上榜，确有新事实的垂直科技新闻也可入选。没有可核实增量就暂缓。

---

## -1. 写前必做：经 MCP 拉取最新 Skill（硬门禁）

本约定托管在数据台线上（`skills/wechat-article`），**不要求**本机长期保存完整包。

| 步骤 | 动作 |
| --- | --- |
| 1 | 调用 `wechat_get_skill`（默认 `skillId=wechat-article`），读取返回的 `content` / `body` 与 `revision` |
| 2 | 需要模板或细则时再调一次，传 `path=references/evolution.md` / `examples.md` / `sources.md` / `voice.md`（**按需**，勿一次塞满上下文） |
| 3 | 后续步骤一律按**本次拉取**到的正文执行；不要用过期的本机副本覆盖线上约定 |
| 4 | 在最终 `rationale` 写明本次 `revision`（或 `updatedAt`） |

硬规则：

- **未成功调用** `wechat_get_skill`：**不得**选题、写正文、上传配图或 `wechat_submit_draft`
- 工具失败 / 401 / 超时：说明无法拉取最新约定，**停止写稿**，等 MCP 恢复后再继续
- 可选：本机只保留极短 stub 用于触发「公众号写稿」意图；完整规则以 MCP 返回为准
- 可用 `wechat_list_skills` 查看有哪些包及其 `revision`

---

## 0. 写前必做：复盘已拒绝稿件（硬门禁）

每次新写 / 改写 / 定时自动写稿，**第一步**都必须拉取审核失败记录，避免重复踩坑。

| 步骤 | 动作 |
| --- | --- |
| 1 | 调用 `wechat_list_rejected_feedback`（建议 `limit=5`～`10`） |
| 2 | 阅读每条的 `reviewNote`（拒绝理由）、`article` 原文、`rationale` |
| 3 | 必要时对重点篇再调 `wechat_get_submission` |
| 4 | 写出本轮需避免的具体问题。无拒稿则写「暂无拒稿」 |
| 5 | 后续选题、标题、结构、论据必须主动避开清单中的问题 |

硬规则：

- **未调用** `wechat_list_rejected_feedback`：**不得**选题、写正文、上传配图或 `wechat_submit_draft`
- 有拒稿时：必须吸收 `reviewNote`；**禁止**原样重提同一篇，**禁止**复用旧 `submissionId`
- 在最终 `rationale` 里用一小段写明：看过哪些拒稿、本轮如何规避（无拒稿则写「已查，暂无拒稿」）
- 定时 / Automation / 用户只说「写一篇」时，同样先做本步骤，不可跳过

若工具暂不可用：先说明无法复盘拒稿，**停止写稿**，等 MCP 恢复后再继续。

---

## 1. 写前必做：近作落盘 + 表现复盘（硬门禁）

目标：把**最近发表记录**固化到**线上服务数据盘**（`DATA_DIR/article-evolution`），并在开写前强制分析「为什么浏览量不高 / 点赞不多」，形成可跨 Agent / 换机复用的进化记忆。  
细则模板见 `references/evolution.md`。

### 1.1 线上存储（固定，经 MCP）

| 文件（服务器） | 用途 | MCP |
| --- | --- | --- |
| `article-evolution/published-recent.json` | 近作指标快照（覆盖）。对照基准由服务端按这份名单重算 | `wechat_save_published_memory` |
| `article-evolution/standing-rules.json` | 全局记忆。新提议待人工确认 | `wechat_propose_standing_rule` 附上对应的拒稿 ID 或假设 ID |
| `article-evolution/latest-analysis.md` | 当前复盘。历史正文、样本、取样时刻和判定保存在同目录 `history.sqlite` | `wechat_save_evolution_analysis` |
| `article-evolution/evolution-log.md` | 最近 **12** 轮措辞观察（超出丢弃最旧的） | 同上的 `points` + `apply` |
| `article-evolution/article-features.json` | 结构化特征纠正。`note` 解析不准时手写覆盖 | `wechat_save_article_features` |
| `article-evolution/hypotheses.json` | 选题、标题等假设台账，跨轮保留 | `wechat_save_hypotheses` |
| `article-evolution/predictions.json` | 写前预测台账（预期 lift → 发布后 verdict） | `wechat_save_predictions` |
| `article-evolution/decisions.json` | 记录 AI 提议和人工确认、撤回 | 服务端写入 |
| `article-evolution/history.sqlite` | 决策版本、证据和作者处理结果 | 查 `decisionCenter.items`，传 `decisionId` 回看历史 |
| （读取） | 一次拿回全局记忆、本轮复盘、最近 12 轮措辞观察、`features`、`cohorts`（含 `featureCoverage`）、`hypotheses`（含 `cohortEvidence`）、`predictions`（含 `evaluation`）、`aiSuggestions`、`predictionSummary`、`decisions` | `wechat_get_evolution_memory` |

不要写到本机 workspace 冒充已完成；**必须以 MCP 写入线上**为准。

### 1.2 拉取并落盘（每次写稿必做）

| 步骤 | 动作 |
| --- | --- |
| 1 | 调用 `wechat_get_evolution_memory`。执行适用的作者偏好。数据策略只在同题材参考，旧框架不强制。核查 `skippedRecords`、`cohorts.truncated`、`cohorts.windows` 和 `cohorts.overlaps`。先看 `advice.revisit` 中的反例与证据缺口，再看 `advice.suggestions`。选定题材后带 `topic` 重新读取适用策略。`view=brief` 用于速览，复盘前读取完整台账。用 `reviewId` 或 `articleId` 回查证据 |
| 2 | 调用 `wechat_list_articles`：`pageType=published`，`sort=published`，`days=7`（近作取最近 7 天发布，不再固定最近 10 篇；**勿复用上一轮旧结果**） |
| 3 | 调用 `wechat_top_articles`：`limit=5`（高阅读对照） |
| 4 | 必要时对低表现篇调用 `wechat_get_article` |
| 5 | 调用 `wechat_save_published_memory`，`fromLive=true`，`days=7`。`items` 只带 `id`/`title`/`note`。服务端覆盖阅读量，并重算中位数，同时按 `note` 生成 `features` 与 `cohorts`。不要传 `baseline` |

复盘前读 `advice.decisions`。先核对 `holds` 和 `gaps`，再看同题材的 `actions`。用 `decisionFeedback` 在复盘里记录计划试用、跳过或复核的具体理由。历史回溯只说明现在能从旧资料看出什么。没有可执行项时写清缺什么、下次何时核对，不补造历史预测。拒稿已有对应作者偏好时先检查执行，避免重复提议。详见 `references/evolution.md`。

`wechat_save_published_memory` 的 `items[]` 最小字段：

| 字段 | 说明 |
| --- | --- |
| `syncedAt` | 同步时刻（Asia/Shanghai） |
| `items[].id` | 文章 ID |
| `items[].title` | 标题 |
| `items[].publishedAt` | 发布时间 |
| `items[].url` | 原文链接（若有） |
| `items[].reads` / `readers` | 阅读次数 / 阅读人数（写入时会被服务端按本机最新采集刷新） |
| `items[].likes` / `shares` / `favorites` | 点赞 / 分享 / 收藏（同上） |
| `items[].note` | **必填结构化标签**，见下 |

按实际发表版填写 `note`。例如 `选题:模型发布；标题句式:直述式`。选题取 `cohorts.taxonomy` 中最贴近的类别，标题句式可用数字式、问句式、对比式、悬念式或直述式。其他特征有原文依据才填，未知留待定。勿为了填标签强加小标题、结尾清单或插图。

`wechat_get_evolution_memory` 返回的 `publishedRecent` 会按本机最新采集刷新指标，`baseline` 是服务端按最近 7 天重算的篇数、累计阅读中位、点赞中位。`cohorts.dimensions.*.baseline` 是归一化口径（`cohorts.basis`）下的中位，两者不要交叉比较。不要把 `wechat_overview` 的账号总篇数或总阅读量写进快照或日志。

### 1.3 低阅读 / 低点赞分析（未完成不得写稿）

用同口径数据比较近作的选题与标题，调用 `wechat_save_evolution_analysis` 保存结果。有具体假设再登记，不要求每轮生成新策略。

1. **基准**：近作阅读/点赞中位数或均值；点出明显偏低的 2～5 篇  
2. **选题归因（第一优先级）**：直接读 `wechat_get_evolution_memory` 返回的 `cohorts.dimensions.topic.groups`，对比各组样本数、阅读中位和 lift，回答「哪类选题有效、哪类偏弱、为什么」；`cohorts.basis` 是本轮统一口径（24h/72h/累计），不要跨口径比较；`样本 < 3` 只当线索，不下结论。给出本篇要选的方向和要避开的选题  
3. **标题**　读实际发表标题，复述核心事件和标题突出的细节。用 `wechat_get_editorial(view="history")` 核对投稿原题、作者修改、当时热点依据和已冻结结果。没有曝光量不能从阅读次数推算点击率。
4. **高低对照**　对比同类题材的高低表现，检查时段、推送位置、当时热度等差异。没有可比数据时明确保留未知。历史框架假设只作查阅，不必复用。
5. **跨轮假设台账**。按 `cohortEvidence` 核对各组文章，在 `wechat_save_evolution_analysis` 的 `hypotheses` 数组里逐条回传所有待验证假设的 `id` 和 `status`，每条一次。数据不足时继续 `pending`。有明确证据时才标 `supported` 或 `rejected`。新增假设用 `dimension` 和 `claim`，默认 `pending`。复盘正文简述依据和不确定性。
6. **本轮措辞观察**。写 0 到 3 条有原文依据的新观察，每条含 `《近作标题》「一句原文」`、具体问题和改法。无新发现或无法核对原文时传 `points: []`，不可虚构。
7. **检查反例**。看 `track.topics` 和 `matchedTopics`。同一题材在 90 天内至少有两轮独立样本支持，当前比较也支持且没有有效反例、单篇敏感性或样本截断时，才考虑提议策略。跨窗口重复的文章只用一次。缺少同题材对照时只列下一步验证计划。

硬规则：

- **未调用** `wechat_save_published_memory` 与 `wechat_save_evolution_analysis`：**不得**进入选题、写正文、上传配图或 `wechat_submit_draft`
- 以 `applicable` 判断当前是否采用。作者偏好按确认结果执行。数据策略仅在题材和证据仍适用时采用，核对 `currentEvidence` 和 `reviewReason`。探索经验仅作参考。`decisionStatus` 保留原决定，`proposed` 表示尚未确认。
- 用 `wechat_propose_standing_rule` 提议新规则。拒稿经验附 `rejectionId`，数据策略附 `hypothesisId`、`topic`、`days`、`basis`。所有提议需作者确认。
- 事件、标题、热度依据和反例写进 `latestAnalysis`。`points` 只收具体措辞观察。
- 单独维护台账可用 `wechat_save_hypotheses` 的 `hypotheses` 数组。每批每条假设只提交一次，同名假设按 `id` 区分。`claim` 用 4–240 字写清可验证判断，`evidenceArticleIds` 记录依据。改动比较条件后重新验证。复盘已写回的条目不必再次保存。
- `cohorts` 是唯一统计口径。不要用账号总阅读量、总篇数或自己手算的中位数去替代它
- `wechat_save_article_features` 只在两种情况调用：① `note` 解析不准时纠正个别字段；② 刚发布的新文 `note` 为空（进化页「AI 未打标」）时补齐标签。正常情况不要整批重写已打标的文章
- 核实实际发表版本后，按文章 `id` 补齐缺失的语义标签。每批每篇只提交一次，同名稿须按编号区分。旧标签只在标题唯一时按字段合并。保留人工修正，区分投稿正文统计和真实发表内容。无依据时留空或标待定。
- `days` 可选 7、30、90，`basis` 可选 `24h` 或 `72h`。按具体判断选择 `subject`、`reference`、`operator`、`metric` 和 `minLift`。核对 `cohortEvidence.threshold` 和 `thresholdSource`。严格比较采用最小差异，非严格比较采用允许偏差，切换时重新填写。保存复盘时传回相同的天数与时点。
- `wechat_save_evolution_analysis` 传 `latestAnalysis`、`points` 和验证范围。有观察时写明 `apply`，无观察传 `points: []`。有待验证假设时逐条传 `hypotheses`。
- 不把固定模板、篇幅要求或全局记忆的复述当作新观察。
- 日志里的验证天数、时点、篇数和中位数由服务端填写。禁止自己写账号总篇数、总阅读量，或抄上一轮日志里的旧数字
- 每一轮日志都会被整理成同样三节：`样本摘要`、`措辞观察`、`本轮将如何落实`。不要改成单行，也不要把换行写成字面量 `\n`
- 开写前必须先 **`wechat_get_evolution_memory`**。全局记忆一直保留；日志只有最近 12 轮，用来避开重复的句子，不用来记住账号宪法
- `rationale` 写明选题依据、标题取舍、适用的作者偏好和近作反例。
- 定时 / Automation / 「写一篇」同样不可跳过  

若 MCP 暂不可用：说明无法落盘与复盘，**停止写稿**。  
近作没有足够数据时，写明缺口。实测零次和缺失要区分。

### 1.4 写前预测与措辞自检（补上「事前」这一半）

写前保存判断，发表后按同一目标核验。

| 步骤 | 动作 |
| --- | --- |
| 1 | 动笔前用 `wechat_save_predictions` 登记本篇预测，例如 `{ dimension:"topic", claim:"工具更新 24h 阅读高于基准", basis:"24h", expectedLift:0.2 }`。记下返回的预测 id 和基准。每批每条预测只提交一次。同一判断有多轮时按 id 更新，另一篇沿用时加 `newRound:true`。发布后核对标题、发布时间，用预测 id 和本篇 `targetArticleId` 关联。未确认稿件时先保留待验证。 |
| 2 | 提交前用 `wechat_analyze_wording` 自检正文。逐项核对 `issues`，`aiSmell ≥ 50` 先改再提交。 |
| 3 | 用 `wechat_submit_draft` 提交时，在 `predictionLinks` 中逐对填写 `predictionId` 和实际采用的 `hypothesisId`，维度、写法、时点必须相符。同稿同假设每个时点最多一条。保留 `evolution.taskId`。核实发表记录后再关联，同一投稿的两种时点共享绑定。 |
| 4 | 核对 `evaluation` 的读数、偏差和目标。到期一小时内的结果仍可能变化，以 `frozenAt` 确认冻结。首次人工判定、改判、退回待验证、改绑、解绑或归档都要在 `reason` 填写本次依据。待审核或已拒稿不能标记命中或未中。`predictionSummary.metrics` 保留首次成绩，`corrected` 单列当前结果。 |

- `hypotheses` 是跨轮「哪类更好」的规律台账；`predictions` 是「这一篇预期多少、发布后验证」的记录。两者分开维护。
- 用 `reviewComparison` 核对历史复盘与当前基准。用 `cohortEvidence` 查看两组文章、各自篇数与阅读次数中位数。分组只比较相对幅度，`baseline` 含主组，`others` 排除主组并限于同题材。缺少有效对照时保留待验证。
- 单篇预测只核验 24h 或 72h 阅读次数。每条只写一个时点和目标，指定次数写成“不低于基准 100 次”，相对变化写成“高于基准 20%”，核对 `targetReads`。`evaluation` 只提供建议，最终 `status` 需另行确认。`evidenceArticleIds` 是参考文章，不能自动当作本次预测的文章。
- 判断允许相等时写“不超过”或“不低于”。“不一定更高”等含糊否定不能自动验证。简报的 `conditionIssues` 列出无法核验的旧预测。保留首次记录，逐条人工复核、解除原有关联或归档，下一篇另行登记。不要将这些记录关联到新投稿或计入策略支持轮次。
- 通过 `wechat_save_article_features` 补标。系统分别标明 AI、作者、原始备注和自动提取的来源。

---

## 2. 读账号与对照数据

| 目的 | 工具 |
| --- | --- |
| 账号定位 | `wechat_get_account` |
| 整体数据 | `wechat_overview` |
| 高阅读 / 近期文 | 已在 §1；此处只补缺口 |
| 发布器 | `wechat_publisher_status` |
| 已有封面 | `wechat_list_covers` |

记下：高阅读题材、近 7 天标题（防重复）、可复用封面 id。  
§0 / §1 已完成；此处不要跳过硬门禁直接写。

### 2.1 BANG 选题范围

AI、开发工具、软硬件、自动化、平台规则、价格和重大技术进展。过滤与本号无关的娱乐、带货、无增量旧闻、未经证实的指控。作者指定题目时可以只查该事件，不凑候选。

## 3. 在本地核实新闻和热度

1. 本地 Agent 使用可用的搜索、浏览或订阅工具查看当日微博、抖音、百度等榜单和科技社区，追溯官方公告、项目更新或原始报道。详见 `references/sources.md`。稿序只接收选题依据，不提供热搜抓取。采集不到就写缺测，不编排名。
2. 区分首次披露、观察到上榜和当前核实时间。记录来源 URL、带时区的时间、适用范围。优先关注半小时内的新事实，6 小时内正常比较，6 至 24 小时结合进展判断。超过一天要找到新的可核实进展，不能把旧消息重新上榜当成刚发布。
3. 从标题提取事件。先去掉悬念和修辞，核对谁在什么条件下改变了什么，合并重复报道。热榜原词不作为事实证据。同一品牌的不同事件不得互相借用热度。

## 4. 选题与标题

调用 `wechat_get_editorial` 读取近 7、14、30 天的 24 小时阅读分布、样本和反例。每个入围事件拟 1 至 5 个准确标题，最合适的一条排第一。读者只看标题就能知道什么变了。产品名、数字、问号都不自动加分。

写前用 `wechat_save_candidates` 保存这一轮 `items`。每项填 `event`、`sourceTitle`、`sourceUrl`、`disclosedAt`（ISO 时间）、`titles`、`reason`、`scores`，有真实依据才附 `articleIds`、`signals`。见 `references/examples.md`。缺少可靠披露时间时省略 disclosedAt 和 timing，注明可核对的日期与来源限制，不能宣称刚刚发生。

| 试行项 | 上限 | 依据 |
|---|---:|---|
| `heat` | 30 | 本地看到的同一事件关注度，附平台、原词、链接和观察时间。只比较同平台的名次 |
| `news` | 25 | 相比此前报道，新增的具体事实及涉及范围 |
| `interest` | 15 | 同题材相似事件的历史表现，附 `samples` 中的文章 ID 和反例 |
| `timing` | 5 | 此刻报道的时机 |
| `headline` | 25 | 首选标题能否准确、具体、简洁地呈现最重要的变化 |

选题共 75 分，标题 25 分。分值是编辑试行判断。没有信号或历史时省略对应评分，总分为空也可入选。专业新闻可从官方来源独立发现，不因未上大众榜而淘汰。候选太少就少列。不要把评分解释为预测阅读量。

对有热度依据的稿件，用 §1.4 登记的同一 24h 目标，分别记录只考虑事件、标题与历史的判断，以及额外考虑热度的判断。允许两次判断一致。没有目标或缺测则省略对照，不补造。写入 `rationale` 的内容包含 Skill revision、拒稿和近作复盘、选定事件和标题的理由、时间与来源、配图说明和作者。不要在正文展示打分和选题过程。

## 5. 写正文

第一段直接报道核心变化，随后补足核实过的时间、条件、范围、数字和必要背景。事实讲完就结束。小标题、插图和篇幅随信息量决定。无需给读者分析个人影响或列行动建议。公告明确的截止日期、价格条件等直接放在相应事实旁。标题承诺教程或评测时，交代步骤、方法、限制和依据。详见 `references/voice.md`。

### 5.1 硬性禁止

- 跳过 §0 / §1 就开写  
- 无时间戳自检就开写  
- 无增量旧闻冒充最新  
- 占位假图；正文残留 `INLINE` / `TODO` / `lorem`  
- **配图与正文脱节**（通用科技氛围图、看不出文中产品/品牌/事件）（见 §6.0）  
- 擅自 approve / 群发  
- **正文 / 图注 / alt 出现「AI 生成」「AI生成」「AI 生产」「示意图 · AI」「非新闻现场」等制作说明**（见 §6.6）

---

## 6. 封面与配图（生成 或 取源）

策略：AI 生成 **或** 从来源取图，可混用。  
**全部先上传到本软件**；正文只用本机 `/api/media/...`。外链直贴进 Markdown 会在写入草稿时被跳过。  
**制作方式只写在 `rationale`，绝不写进将发布的正文与图注。**

### 6.0 图文强相关（硬门禁）

配图不是装饰：读者应能从画面立刻认出「这是在讲这篇里的谁 / 什么」。

| 规则 | 要求 |
| --- | --- |
| **实体优先** | 文中出现的产品、模型、公司、开源项目、法规名等，配图须直接指向该实体（官网图、产品 UI、品牌图标/标识、发布海报、报道配图中的主体） |
| **一一对应** | 每张正文插图应对应当前小节在讲的对象；禁止「通用科技感 / 键盘夜景 / 抽象光效」顶替 |
| **命名自检** | 上传前自问：把图单独拿给外人看，能否猜到是 MiniMax / n8n / 某条新政？猜不到 → 换图 |
| **禁止复用跑题封面** | `wechat_list_covers` 只复用**同主题**封面；题材不同一律新传 |
| **rationale 必写关联** | 每张图用一句话说明「画面实体 ↔ 正文哪一段」，例如：`正文图1：MiniMax 官网标识，对应开篇产品名` |

正例：讲 MiniMax → MiniMax 官方图标 / 产品页截图 / 发布稿主视觉。  
反例：讲 MiniMax → 无关的霓虹机房、通用 AI 脸、别家模型海报。

**未通过命名自检：不得上传、不得提交。**

### 6.1 怎么选

| 场景 | 优先 |
| --- | --- |
| 有明确产品/品牌/项目名 | **先取源**：官网 logo/图标、产品 UI、官方海报、报道主图中的该实体 |
| 产品 UI、官网海报、发布会/报道真图 | 取源 |
| 无干净真图，但需保留实体可识别特征 | AI 生成（提示词必须写明品牌/产品名与可识别视觉特征） |
| 纯氛围、看不出是谁的抽象图 | **禁止**作为封面或正文主图 |
| 取源 403 / 大水印 / 过小 | 按 §6.5 回退（仍须保持实体相关） |
| 本机已有**同主题**合格封面 | `wechat_list_covers` 复用 |

### 6.2 从来源取图

1. 关键词必须含**文中实体名**（如 `MiniMax logo`、`MiniMax 官网`、产品页 OG）  
2. 优先：官方站点 / 官方 CDN / 已核实报道页主图中的该实体  
3. 确认 HTTPS 直链、非纯色；封面目标 **900×500**（至少约 200×170）  
4. `wechat_upload_cover` / `wechat_upload_image`（`imageUrl` 或 `imageBase64`）  
5. rationale：`配图取自：<url>；关联：<正文实体/小节>`  

### 6.3 AI 生成图

仅在取源失败或没有干净真图时使用；**提示词必须点名实体**，禁止「generic AI / futuristic glow」空壳。

**封面提示词骨架（横版 900×500 意向）：**

```text
Widescreen 16:9 editorial cover about {实体全名，如 MiniMax},
clearly recognizable {logo OR product UI OR official visual motif of that entity},
scene: {与正文论点相关的具体场景},
style: clean product photography OR flat brand-faithful editorial illustration,
no watermark, no unrelated brand logos, no purple neon glow cliché,
high detail, natural or soft studio light
```

**正文插图：** 同一实体的近景 / UI 局部 / 图标特写；图注写清「这是什么实体在说明哪一点」。

生成后必须再 MCP 上传；**仅在 rationale** 写：`配图：AI 生成（封面/正文×N）；实体：{名}`——**不要**把这句话放进 `content`。

### 6.4 MCP 配图工具（与现网对齐）

| 步骤 | 工具 | 要点 |
| --- | --- | --- |
| 列出已有封面 | `wechat_list_covers` | **仅复用同主题**；题材不符则新传 |
| 上传封面 | `wechat_upload_cover` | `imageUrl` 或 `imageBase64`；过小易 40113 |
| 上传正文图 | `wechat_upload_image` | 返回本机素材 URL，写入 Markdown |
| 提交时补封面 | `wechat_submit_draft` 的 `cover` **或** `coverImageUrl` / `coverImageBase64` | **三选一必填，否则失败** |

正文图按需选用，可不配。每张图都要能通过 §6.0 命名自检，图注只描述画面实体。

### 6.5 失败回退顺序（固定）

```text
1) 换同源另一张「仍含该实体」的可直链图（官网图标 / 另一张产品图）
2) 换第二家报道/官网图（主体仍须是文中实体）
3) 正规图库用「实体名 + logo/UI/product」关键词另搜
4) AI 生成：提示词写明实体名与可识别视觉特征后上传
5) 正文图仍不合适就省略。封面不可用时说明原因并暂缓投稿。
```

### 6.6 正文图注禁语（硬默认，面向发布）

读者会看到的 `content`（含 Markdown 图片 `alt`、图下一行 `*…*` 图注）**禁止**出现制作元信息，例如：

| 禁止出现（含近义改写） | 应用 |
| --- | --- |
| AI 生成 / AI生成 / AI 生产 / AIGC | 正文、图注、alt |
| 示意图 · AI / AI 示意 / 生产示意图 | 同上 |
| 非新闻现场 / 非实拍 / 电脑绘制 / Midjourney 等工具名 | 同上 |
| 「仅供示意」「配图说明：生成」类脚注 | 同上 |

**正确做法：**

- 图注只写画面信息，例如：`工具链接上真实数据后，Agent 才不只是聊天框`
- 取源图若需出处：优先写在 **rationale**；正文图注仍用内容描述，不写「AI…」
- 生成 vs 取源的区分：**只写在 rationale / 回报用户的口头说明**，不进待发布正文

反例（禁止提交）：

```markdown
![限速](/api/media/.../file)

*示意氛围图 · AI 生成，非新闻现场*
```

正例：

```markdown
![研发工位上的终端与清单](/api/media/.../file)

*把限速信号落到自己的工具链与验收清单*
```

---

## 7. 提交待审核

`wechat_submit_draft`（兼容名 `wechat_upload_draft`）：

| 字段 | 要求 |
| --- | --- |
| `title` | 必填 |
| `content` | Markdown；插图为本机 `/api/media/...` |
| `digest` | 建议填 |
| **`author`** | **`BANG`** |
| **封面** | **优先** `wechat_upload_cover` 后填 `cover`（ID）；也可用 `coverImageUrl` / `coverImageBase64`（三选一必填）。**勿把大图 base64 与长正文塞进同一次 `wechat_submit_draft`** |
| `predictionLinks` | `[{predictionId, hypothesisId}]`。每条预测只关联一条实际采用的假设。发表后核对是否保留该写法，命中与采用之间的关联不能证明因果。 |
| `predictionIds` | 其余未关联假设的单篇预测 ID，已在 `predictionLinks` 里填写的无需重复 |
| `decisionLinks` | 投稿前重新读取当前 `advice.decisions.actions`。对本稿考虑过的条目填写 `decisionId`、`version`、`choice`（`adopt` 或 `skip`）和 `reason`。采用试验还需 `topic` 和本稿的 `predictionIds`。只有实际检查或落实的条目可以声明采用。 |
| `hypothesisIds` | 其余已采用但无单篇预测的假设 ID，无采用可留空 |
| `candidateId` | 本轮采用的候选 ID。投稿标题须在该项 `titles` 中，改题后应先重选并核对打分 |
| `forecastPair` | 可选 `{predictionId,history,withHeat}`。两个布尔值分别表示按历史、加入热度是否预计达到同一个 24h 目标。该 ID 也须列入投稿预测 |
| `rationale` | 含拒稿复盘、近作表现复盘、选题与标题理由、时间戳、来源和配图 |

成功后回报：`submissionId`、`reviewUrl`、标题、作者、封面方式、`warnings`。  
不要重复提交同一篇。

### 7.1 修改 / 删除待审核稿

| 操作 | 工具 | 说明 |
| --- | --- | --- |
| 修改 pending | `wechat_update_submission` | 传 `submissionId` + 要改的字段；未传字段保持原值 |
| 删除 pending / rejected | `wechat_delete_submission` | 传 `submissionId`；**uploaded 不能删** |
| 先查看 | `wechat_list_submissions` / `wechat_get_submission` | 确认 ID 与状态后再改删 |

用户说「改一下待审稿 / 撤掉这篇」时：用上述工具就地处理，**不要**再 `wechat_submit_draft` 叠一篇重复稿（除非明确要求重写新稿）。

---

## 8. 交付

提供审核链接、投稿编号、最终标题、核心新闻事实、核实来源、选题理由和需要作者核对的事项。区分待审核、已入草稿箱、已发表。没有完成投稿时说明当前状态。
## 自检清单（提交前）

- [ ] **已先调用** `wechat_get_skill`，并记录 `revision`（§-1）；失败则未写稿  
- [ ] **已先调用** `wechat_list_rejected_feedback`，并写下本轮避坑清单（§0）  
- [ ] **已调用** `wechat_get_evolution_memory`，读过最近 12 轮要点、`cohorts` 与 `hypotheses`，留意了 `aiSuggestions` / `decisions`，并接着上一轮台账  
- [ ] **已调用** `wechat_save_published_memory`（`fromLive=true`，未自填 baseline，`note` 已按结构化标签填写）  
- [ ] 已保存完整复盘和 0 到 3 条有原文依据的新观察。
- [ ] 保存复盘时已在 `hypotheses` 中逐条回传全部待验证假设的编号和状态。
- [ ] 动笔前已用 `wechat_save_predictions` 登记本轮写前预测，claim 含维度取值（§1.4）
- [ ] 提交前已用 `wechat_analyze_wording` 自检正文，`aiSmell` 高或 issues 未处理完不提交（§1.4）
- [ ] 已用本地工具查证来源，查不到热度时按缺测处理。
- [ ] 已保存真实候选、取舍理由和标题，提交前核对候选与本稿一致。
- [ ] 已核对独立轮次与反例。若需提议规则，已附可回查的依据并等待作者确认。
- [ ] 选题说明包含 Skill revision、拒稿与近作复盘及标题取舍。

- [ ] `author` = BANG  
- [ ] 区分事件时间与热度观察时间，未将旧闻写成首次发布。
- [ ] 题在 BANG 边界内，与近文不重复，遵守当前适用的规则，投稿时已用 `predictionLinks` 关联对应的预测和假设。
- [ ] 已复核决策的适用范围、反例和原文，采用说明写清落实位置。计划试用与实际采用分别登记，暂停和过期的建议不再沿用。
- [ ] 标题和摘要合规，正文兑现标题，未为篇幅添加无依据的建议。
- [ ] `rationale` 含时间戳、来源、配图、账号依据  
- [ ] 封面已具备（cover / coverImageUrl / coverImageBase64）  
- [ ] 封面与正文图均通过 §6.0 命名自检（实体可识别，非万能氛围图）  
- [ ] `rationale` 写明每张图与正文实体/段落的对应关系  
- [ ] 正文图已上传为本机路径；无占位图  
- [ ] 正文与图注无「AI 生成 / AI 生产 / 示意·AI / 非新闻现场」等制作说明（§6.6）  
- [ ] 已提交待审核并给出链接；未擅自 approve；未复用旧 `submissionId`  

---

## 附录

- `references/voice.md` — 语气与标题  
- `references/sources.md` — 热点源、时间戳、取图回退  
- `references/examples.md` — 合格/不合格 rationale 与候选话术  
- `references/evolution.md` — 近作落盘与表现复盘模板  
