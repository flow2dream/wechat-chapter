# 微信公众号 Agent 自动化发布平台架构设计

**状态：**设计基线

**日期：**2026-10-31

**适用范围：**选题发现、内容生成、公众号排版、草稿创建、发布审批、定时发布、发布状态追踪，以及可扩展插件体系。

## 1. 摘要

本系统面向需要持续运营微信公众号的个人和团队，提供从选题到发布的一体化工作台。系统通过 Agent 编排内容任务，通过确定性的工具和发布适配器执行实际操作；Agent 不直接访问微信公众号接口，也不能绕过权限和审批策略。

系统采用“模块化单体核心 + 隔离式插件运行时 + 持久化工作流”的架构。首版以单体部署降低运维复杂度，同时保持领域模块、插件协议和事件接口的稳定边界，以便后续将高负载模块拆成独立服务。

关键原则如下：

1. Agent 负责理解意图、规划步骤和调用工具，不负责直接拼接外部 API 请求。
2. 外部平台能力通过适配器和插件提供，核心业务不绑定微信公众号实现细节。
3. 所有长任务都持久化，任务可以暂停、恢复、重试和审计。
4. 正式发布默认需要人工批准；草稿创建可以单独配置为自动执行。
5. 插件通过声明式权限和版本化 SDK 接入，不能直接修改核心数据库。
6. 每个外部写操作都必须具备幂等键，并支持不确定结果的状态核对。

## 2. 目标与非目标

### 2.1 目标

- 让用户用自然语言发起“找选题、写文章、排版、创建草稿、安排发布”等复合任务。
- 支持从公开资讯、RSS、网页和历史文章中发现选题。
- 支持微信公众号草稿、发布和状态查询，并为其他渠道预留统一接口。
- 提供可审阅的 Agent 执行计划、工具调用记录和人工审批节点。
- 允许增加数据源、内容处理器、发布渠道、通知渠道和分析能力，而不修改核心业务流程。
- 为多用户、多公众号和团队协作预留租户、角色和权限边界。

### 2.2 非目标

- 首版不尝试自动操作公众号网页后台或绕过官方接口权限。
- 首版不承诺所有公众号类型、所有内容类型和所有编辑器能力都可通过 API 完成。
- 首版不允许未经审计的第三方插件直接执行任意宿主机代码。
- 首版不将 Agent 视为具有无限权限的自主操作者。

## 3. 用户与核心场景

### 3.1 角色

- **运营者：**创建文章、筛选选题、查看发布状态。
- **审核者：**审阅文章、批准或拒绝正式发布。
- **管理员：**管理公众号账号、密钥、插件、团队成员和策略。
- **插件开发者：**实现数据源、分析器、发布器或通知插件。

### 3.2 典型任务

用户输入：“找 5 个适合本周发布的 AI 行业话题，选择最适合账号定位的一个，生成文章并安排周五上午发布。”

系统应当：

1. 读取账号定位、读者画像和已启用选题源。
2. 采集候选话题，去重并保留来源。
3. 评估时效性、匹配度、同质化风险和素材缺口。
4. 展示选题建议，等待用户选择或按策略自动选择。
5. 生成大纲和文章初稿。
6. 执行标题、摘要、图片、链接和排版检查。
7. 创建微信公众号草稿。
8. 在正式发布前进入人工审批。
9. 审批通过后按计划提交发布。
10. 查询并展示最终发布状态。

## 4. 总体架构

```mermaid
flowchart TB
    UI[Web UI\n工作台 / 选题 / 编辑器 / Agent / 设置]
    BFF[API / BFF\n鉴权 / 租户 / 权限 / 实时事件]
    CORE[领域核心\nTopic / Article / Asset / Publication / Approval]
    AGENT[Agent Runtime\nPlanner / Tool Registry / Policy / Memory]
    WF[Workflow Engine\n持久化任务 / 重试 / 超时 / 恢复]
    TOOLS[Tool Gateway\n版本化工具 / 幂等 / 审计]
    PLUGINS[Plugin Runtime\n独立进程或容器]
    SOURCES[选题源插件]
    PUBLISHERS[发布器插件\n微信公众号等]
    SERVICES[分析 / 通知 / 内容处理插件]
    DB[(PostgreSQL)]
    CACHE[(Redis)]
    OBJECT[(S3 / MinIO)]
    EVENTS[事件总线]

    UI --> BFF
    BFF --> CORE
    BFF --> AGENT
    CORE --> DB
    CORE --> OBJECT
    AGENT --> WF
    AGENT --> TOOLS
    WF --> TOOLS
    TOOLS --> PLUGINS
    PLUGINS --> SOURCES
    PLUGINS --> PUBLISHERS
    PLUGINS --> SERVICES
    CORE --> EVENTS
    EVENTS --> PLUGINS
    WF --> CACHE
    BFF --> CACHE
```

### 4.1 运行单元

首版建议部署以下运行单元：

- `web`：React/Next.js 用户界面。
- `api`：业务 API、鉴权、权限和配置管理。
- `worker`：执行 Agent 工作流和异步任务。
- `plugin-runner`：隔离运行插件，通过 JSON-RPC 或受控 HTTP 通信。
- `postgres`：业务实体、工作流状态、审计记录和插件元数据。
- `redis`：缓存、短任务队列、分布式锁和实时事件缓冲。
- `object storage`：图片、封面、预览 HTML 和中间文件。

工作流引擎可优先采用 Temporal；如果首版部署条件有限，可先使用 PostgreSQL 状态机和 Redis 队列实现相同接口，后续替换执行器而不改变领域模型。

## 5. 分层与模块边界

### 5.1 API / BFF 层

职责：

- 用户登录、会话和租户上下文。
- 角色权限校验和资源级访问控制。
- 向 UI 提供面向页面的查询和操作接口。
- 将工作流进度转换为 SSE 或 WebSocket 事件。

不负责：

- 直接调用微信公众号 API。
- 直接运行 Agent 或插件代码。
- 在请求线程中执行长时间发布任务。

### 5.2 领域核心

领域核心包含以下模块：

- `Topic`：选题、来源、评分、去重和采用记录。
- `Article`：文章正文、版本、元数据和审核状态。
- `Asset`：图片、封面、附件和外部素材引用。
- `Account`：公众号或其他发布账号及其能力声明。
- `Publication`：草稿、发布任务、外部 ID 和最终状态。
- `Approval`：审批请求、审批人、决策和理由。
- `Workflow`：长任务、步骤、重试和恢复信息。
- `Plugin`：插件清单、版本、状态、权限和配置。
- `Audit`：不可变的关键操作记录。

领域模块只依赖抽象接口，不依赖具体插件实现。

### 5.3 Agent Runtime

Agent Runtime 由以下组件组成：

- `Planner`：将用户意图拆成结构化计划。
- `Tool Registry`：注册系统工具和插件工具。
- `Policy Engine`：根据用户、账号、任务和风险级别决定是否允许调用。
- `Execution Context`：保存租户、用户、文章、账号和工作流上下文。
- `Memory`：保存账号定位、写作风格、历史选题和用户偏好。
- `Model Gateway`：隔离具体模型供应商，统一超时、重试和成本记录。
- `Evaluator`：执行内容质量、来源完整性、重复度和风险检查。

Agent 输出必须是结构化计划和工具调用，不允许将自然语言作为唯一的执行依据。

## 6. 插件体系

### 6.1 插件分类

系统预留以下插件类型：

- `source`：RSS、新闻、网页、数据库和其他资讯来源。
- `analyzer`：热度、趋势、重复度、关键词、事实和合规分析。
- `content-transformer`：Markdown 转公众号 HTML、摘要和标题处理。
- `publisher`：微信公众号、博客、知乎、微博、邮件等发布渠道。
- `notification`：企业微信、邮件、钉钉、Slack 等通知渠道。
- `analytics`：阅读量、互动率、发布时间和转化数据分析。
- `agent-tool`：可被 Agent 调用的领域工具。
- `ui-extension`：在受控扩展点增加配置项和详情面板。

### 6.2 插件清单

插件通过 `manifest.json` 声明自身能力：

```json
{
  "id": "wechat-publisher",
  "name": "微信公众号发布器",
  "version": "1.0.0",
  "apiVersion": "1",
  "type": "publisher",
  "permissions": [
    "content.read",
    "asset.read",
    "wechat.draft.write",
    "wechat.publish",
    "secret.read:wechat"
  ],
  "configSchema": {},
  "actions": [
    "validate",
    "createDraft",
    "submitPublish",
    "queryPublishStatus"
  ],
  "events": [
    "article.approved",
    "publication.status_changed"
  ]
}
```

清单必须包含插件 ID、版本、API 版本、类型、权限、配置 Schema、动作和事件声明。安装时校验清单，运行时再次校验权限。

### 6.3 插件协议

插件通过版本化 SDK 与平台通信，不直接访问核心数据库。发布器接口示例：

```ts
interface PublisherPlugin {
  validate(input: PublishInput): Promise<ValidationResult>;
  createDraft(input: PublishInput): Promise<DraftResult>;
  submitPublish(input: PublishInput): Promise<PublishResult>;
  queryStatus(input: StatusQuery): Promise<PublishStatus>;
}
```

所有动作都需要携带：

- `tenantId`
- `actorId`
- `accountId`
- `workflowId`
- `idempotencyKey`
- `traceId`

### 6.4 插件隔离

开发环境允许独立进程运行，便于调试；生产环境使用容器或沙箱运行。插件默认不能访问任意网络、宿主机文件或未声明的密钥。网络域名、文件存储和密钥读取都采用白名单。

第三方插件必须经过以下检查后才可启用：

1. 清单和 API 版本兼容性检查。
2. 权限与网络范围检查。
3. 签名或可信来源检查。
4. 健康检查和最小调用测试。
5. 版本锁定与可回滚记录。

## 7. Agent 工具与权限

推荐的标准工具包括：

```text
discover_topics
analyze_topic
deduplicate_topics
generate_outline
generate_article
validate_article
upload_asset
create_draft
submit_publish
query_publish_status
schedule_publication
notify_user
```

工具分为三类：

- **只读工具：**发现、检索、分析和状态查询。
- **可逆写工具：**创建草稿、生成文章版本、保存排版结果。
- **高风险写工具：**正式发布、删除素材、修改账号配置。

默认策略：只读工具自动执行，可逆写工具按账号策略执行，高风险写工具必须经过人工批准。策略引擎可以按租户、账号、用户角色、发布时间和内容风险等级细化规则。

## 8. 工作流与状态机

### 8.1 标准流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant A as Agent
    participant P as Policy
    participant W as Workflow
    participant X as Plugin
    participant WX as 微信平台

    U->>A: 自然语言任务
    A->>W: 创建持久化工作流
    A->>P: 请求工具权限
    P-->>A: 允许或要求审批
    A->>X: 发现选题 / 生成内容
    X-->>W: 返回结构化结果
    A->>X: 创建微信公众号草稿
    X->>WX: 调用官方接口
    WX-->>X: 草稿 ID
    X-->>W: 保存外部 ID
    W-->>U: 等待正式发布审批
    U->>W: 批准
    W->>X: 提交发布
    X->>WX: 提交发布请求
    WX-->>X: 受理结果或超时
    X->>WX: 查询发布状态
    WX-->>X: 最终状态
    X-->>U: 成功 / 失败 / 需处理
```

### 8.2 状态

正常状态：

```text
created
→ planning
→ collecting
→ drafting
→ validating
→ awaiting_approval
→ scheduled
→ publishing
→ reconciling
→ succeeded
```

异常状态：

```text
failed
cancelled
expired
unknown
```

`unknown` 表示外部系统可能已经接受请求，但本系统尚未获得可信结果。进入该状态后，系统只允许执行状态查询、人工确认或经过策略批准的恢复动作，不能直接盲目重试。

### 8.3 幂等与重试

- 每次外部写操作生成稳定的幂等键。
- 网络超时和 5xx 错误先进入 `unknown` 或 `retryable`，由工作流策略处理。
- 业务错误、权限错误和参数错误不自动重试。
- 重试次数、退避时间和最大运行时长由工作流模板声明。
- 任务恢复时从最后一个已确认步骤继续，不重新执行全部流程。

## 9. 微信公众号适配器

微信公众号能力封装在 `wechat-publisher` 插件中，核心只依赖统一的 `PublisherPlugin` 接口。

适配器至少负责：

- access token 获取、缓存和过期刷新。
- 图片和封面素材上传。
- 文章内容转换和 API 所需 HTML 提取。
- 草稿创建、更新和读取。
- 正式发布提交。
- 发布状态查询。
- 平台错误码映射和可重试性判断。

适配器不负责：

- 生成文章内容。
- 决定是否需要人工审批。
- 保存 AppSecret 到业务数据库。
- 直接操作公众号后台网页。

公众号接口、权限和字段限制可能随平台版本变化。实现阶段必须以目标公众号后台权限和当前官方文档核对为准，并通过适配器测试套件锁定已验证能力。

## 10. 数据模型

核心实体如下：

```text
Workspace
  └─ Members / Accounts / Topics / Articles / Workflows

Account
  ├─ provider
  ├─ capabilities
  ├─ secretReference
  └─ policy

Topic
  ├─ sourceReferences
  ├─ score
  ├─ analysis
  └─ lifecycle

Article
  ├─ versions
  ├─ metadata
  ├─ assets
  └─ reviewState

Publication
  ├─ accountId
  ├─ externalDraftId
  ├─ externalPublicationId
  ├─ scheduledAt
  └─ status

Workflow
  ├─ plan
  ├─ steps
  ├─ approvals
  ├─ attempts
  └─ state

Plugin
  ├─ manifest
  ├─ permissions
  ├─ config
  └─ health
```

插件私有数据使用插件命名空间保存，不修改核心表结构。需要扩展核心实体时，使用 JSON Schema 元数据、插件存储和事件订阅。

## 11. UI 信息架构

### 11.1 工作台

- 待处理选题数。
- 待审核文章和发布任务。
- Agent 运行中的任务。
- 最近失败和需要处理的任务。
- 各发布渠道的状态摘要。

### 11.2 选题中心

选题卡片应展示主题、标题建议、来源、时效性、账号匹配度、同质化风险、建议切入角度和素材缺口。操作包括收藏、忽略、生成大纲、生成文章和加入发布计划。

### 11.3 Agent 任务页

展示用户原始指令、结构化计划、工具调用、每一步结果摘要、风险提示、审批节点、耗时和成本。支持暂停、取消、继续和重试。

### 11.4 文章编辑器

支持 Markdown 或富文本输入、公众号预览、标题/摘要/作者/封面、图片管理、排版检查、版本对比、提交审核和发布计划。

### 11.5 插件中心

支持插件安装、启用、禁用、升级、配置、权限查看、健康状态、版本回滚和错误日志。首版使用 JSON Schema 表单和固定扩展点，不允许插件任意注入前端代码。

## 12. 安全与合规

- AppID、AppSecret 和其他凭据放入 Secret Manager，仅保存引用。
- Agent 使用工具白名单，不能直接执行任意代码或任意 HTTP 请求。
- 插件使用最小权限，密钥按账号和插件隔离。
- 正式发布、删除素材和修改账号配置记录不可变审计事件。
- 插件网络访问和文件访问采用白名单。
- 文章来源和外部引用保留原始链接，便于追溯。
- 高风险动作支持 dry-run 和审批超时。
- 多租户查询必须带租户上下文，数据库层增加资源归属检查。
- 前端展示 Agent 输出时区分“模型建议”和“已执行事实”。

## 13. 可观测性与运维

每次 Agent 运行、工具调用、插件调用和外部 API 请求都必须带 `traceId` 和 `workflowId`。

应采集：

- 工作流成功率、失败率、恢复率和平均耗时。
- Agent 工具调用次数、模型耗时和成本。
- 插件健康状态、调用延迟和错误率。
- 微信接口错误码、限流次数和状态查询延迟。
- 选题源采集量、去重率和采用率。
- 发布任务的 `unknown` 状态数量。

日志中不得记录 AppSecret、完整 access token 或文章中的敏感信息。生产环境应设置失败告警、插件失联告警和持续 `unknown` 状态告警。

## 14. 测试策略

### 14.1 核心测试

- 领域状态机单元测试。
- 权限策略和审批规则测试。
- 幂等键和重复执行测试。
- 工作流恢复、超时和取消测试。
- 多租户数据隔离测试。

### 14.2 插件测试

- Manifest Schema 校验。
- SDK 兼容性测试。
- 插件权限边界测试。
- 插件崩溃和超时恢复测试。
- 网络白名单和密钥读取测试。

### 14.3 微信适配器测试

- Token 缓存和刷新测试。
- 图片、封面和正文上传测试。
- 草稿创建和更新测试。
- 发布状态查询测试。
- 超时后 `unknown` 状态处理测试。
- 官方接口错误码映射测试。

测试环境必须使用独立公众号或模拟适配器，避免自动化测试触发真实生产发布。

## 15. 分阶段实施

### 阶段一：可用闭环

- 用户、工作区和一个微信公众号账号。
- 选题源插件接口和 RSS/网页选题源。
- 文章编辑器和公众号预览。
- Agent 选题、提纲和文章生成。
- 微信草稿创建和状态查询。
- 人工审批。
- 基础工作流、审计和失败重试。

### 阶段二：自动化运营

- 定时正式发布。
- 多公众号账号。
- 企业微信通知插件。
- 阅读数据和选题反馈闭环。
- 多发布渠道适配器。
- Python 插件 SDK。
- 插件版本管理和回滚。

### 阶段三：插件生态

- 容器沙箱和插件签名。
- 插件市场或私有插件仓库。
- UI Extension SDK。
- 多 Agent 协作。
- 自动选题实验和内容效果优化。
- 跨平台内容分发策略。

## 16. 架构决策记录

### ADR-001：采用模块化单体作为首版核心

**决定：**首版保持单体部署，但按领域模块和接口隔离。

**原因：**系统早期领域模型和插件协议仍会演进，过早拆分服务会增加部署、调试和数据一致性成本。模块边界稳定后，再按负载和团队边界拆分。

### ADR-002：插件使用独立进程或容器运行

**决定：**不采用默认进程内第三方插件。

**原因：**发布器和数据源插件需要访问外部网络或敏感配置，必须限制故障半径、权限范围和资源使用。

### ADR-003：Agent 不直接调用外部 API

**决定：**所有外部动作必须经过 Tool Gateway 和插件。

**原因：**工具层负责参数校验、权限、幂等、审计、重试和错误分类，模型本身不适合承担这些确定性职责。

### ADR-004：正式发布默认人工批准

**决定：**默认流程在 `awaiting_approval` 停止，审批通过后才提交正式发布。

**原因：**内容质量、版权、合规和误发风险无法仅由模型判断。自动正式发布作为显式账号策略开放，并保留完整审计。

## 17. 验收标准

架构实现达到以下条件后，视为完成首版闭环：

1. 用户可以从一个自然语言任务创建可恢复的 Agent 工作流。
2. Agent 可以从至少一个选题源生成带来源的候选话题。
3. 用户可以编辑文章并看到公众号样式预览。
4. 系统可以通过微信公众号适配器创建草稿并保存外部 ID。
5. 正式发布前存在清晰的审批节点，未经批准不能调用发布动作。
6. 外部调用超时后，系统进入 `unknown` 或可恢复状态，不会盲目重复发布。
7. 插件可以在不修改核心业务代码的情况下新增一个选题源或通知渠道。
8. UI 可以查看任务计划、工具调用、状态变更和错误原因。
9. 所有关键写操作均有幂等键和审计事件。
10. 插件权限、密钥访问和租户隔离有自动化测试覆盖。

## 18. 实施前需要确认的产品选项

以下选项不影响总体架构，但会影响首版工作流和 UI：

- 正式发布是否默认人工批准，还是允许指定账号自动发布。
- 选题源是否只使用公开网页/RSS，还是同时接入公众号历史数据。
- 首版是否需要多公众号和团队协作。
- 插件是否只由内部开发，还是需要第三方插件安装入口。
- 首版优先支持 Markdown 输入，还是直接采用富文本编辑器。

在这些选项确定后，可以据此编写数据库迁移、API 合约、插件 SDK 和首版实现计划。
