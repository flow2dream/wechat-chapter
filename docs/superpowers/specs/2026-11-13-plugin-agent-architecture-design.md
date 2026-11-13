# 插件能力化与 Agent 槽位发现设计

日期：2026-11-13
状态：已批准并实施（1.0.0 首发）

## 背景与问题

- 插件中心源码查看器包含「共享模块」视图，用户要求只展示插件自身的代码。
- 插件扩展性差、耦合强（调研结论）：
  1. 插件能力面由调用点手工传 context 决定：文章链传 `{model,step}`（server/article-pipeline.js:25,30）、选题链传 7 个函数（server/topic-research.js:129-180）、编辑器传 noop step（server/index.js:113）——同一 `registry.invoke`，三种能力面，无统一契约。
  2. agent 主流程对 `topic-radar`、`content-quality`、`wechat-publisher` 三个插件 ID 与顺序硬编码（server/agent.js:96,136,146,207,211,283），analyzer/publisher/source 类型没有工作流扩展点。
  3. 插件 type 列表三处各维护一份（registry 校验、UI types 表、plugin-sources 映射）。
  4. permissions 纯声明无 enforcement；自定义插件沙箱只有 step/log，无模型能力，2s 超时排除任何模型调用。

## 目标

1. 源码查看器只展示插件自身代码（插件实现 + 入口函数），移除共享模块视图。
2. 统一插件调用上下文契约，按 manifest 能力声明注入受控能力，并做 action × permission 校验。
3. Agent 工作流按能力槽位发现插件，去除对具体插件 ID 的硬编码；自定义插件可进入质检段。
4. 插件中心能创建带能力声明的自定义插件，并在保存/试运行时验证代码入口。
5. 默认行为保持兼容，全量回归通过。

## 非目标

- 不做模型 function calling / tool_calls 循环（网关保持 JSON 通道）。
- 不开放任意宿主能力（文件、网络、SQLite 直写、进程、定时器）；本轮只完成 action × permission 默认表校验与受控 model facade。
- 不改选题生成链（topic-research.js）的 context 形状；topic-generator 继续使用该链提供的 `readSnapshots`、`setEvidence`、`generateTopics`。
- 不做预算制沙箱 v2 或插件互相调用 `agent.runTool`。

## 设计

### 1. 能力声明（manifest）

- manifest 新增可选 `capabilities: string[]`，取值白名单：`article.generate`、`article.transform`、`topic.generate`、`source.discover`、`content.validate`、`publish.wechat`、`model.use`。
- 未声明时按类型推断：
  - `article-generator → ['article.generate','model.use']`
  - `article-enhancer → ['article.transform','model.use']`
  - `topic-generator → ['topic.generate']`
  - `source → ['source.discover']`
  - `publisher → ['publish.wechat']`
  - `analyzer → ['content.validate']`
- `PluginRegistry.register()` 统一补齐 `capabilities`。`manifest.permissions` 缺失或为空时，也按 actions 与 capabilities 推断；显式声明权限数组时按默认表校验，内置 publisher manifest 补齐 `wechat.draft.read`、`wechat.draft.delete`、`wechat.asset.write`、`wechat.publish` 等权限。
- `PluginRegistry.findByCapability(capability)` 返回已启用且 capabilities 含该值的插件列表，按 `manifest.order` 与注册顺序稳定排序。
- 自定义插件记录新增 `capabilities`，默认 `['article.transform']`。插件编辑器增加能力勾选：`article.transform`（默认）、`content.validate`、`model.use`。`normalizeCustomPlugin()` 校验白名单、去重，并按能力生成：
  - `manifest.actions`：`transform` 对应 `article.transform`，`validate` 对应 `content.validate`；
  - `manifest.permissions`：`article.read`、`article.transform`、`content.read`、`model.generate`；
  - `manifest.type`：包含 `article.transform` 时仍为 `article-enhancer`，以便进入文章增强链；只声明 `content.validate` 时为 `analyzer`。
- 自定义代码可定义 `async function transform(input, context)` 和/或 `async function validate(input, context)`。声明 `article.transform` 时必须有 `transform`，声明 `content.validate` 时必须有 `validate`。`transform` 返回完整文章对象；`validate` 返回 `{ checks: [{ name, status, detail }] }`。两种能力共用同一代码记录、同一源码查看与编辑流程。
- 保存与试运行按所选能力分别用示例文章调用对应入口；未声明的能力入口即使存在也不会被调用。

### 2. 统一插件上下文（新增 `server/plugin-context.js`）

`PluginRegistry` 构造函数扩展为 `{ store = null, logger = null }`。`PluginRegistry.invoke()` 在调用插件前统一调用 `createPluginContext({ plugin, base = context, logger, store })`。所有调用点只提供 workflow 所需的 base 能力；由 registry 统一筛选 context、校验权限和写审计。

`createPluginContext` 负责：

- 展开 base，保留 `workflowId`、`now`、`idempotencyKey`、`idempotent`、`readSnapshots`、`setEvidence`、`generateTopics` 等既有宿主字段。
- 始终提供 `step(name, fn)`：优先使用 `base.step`，没有时直接执行 `fn()`；`log(message)`：优先使用 `base.log`，否则写入 `logger.info('plugin', ...)`。两者都不记录正文或密钥。
- 注入 `model` 的条件：插件 capabilities 含 `model.use` 且 base.model 存在。注入对象是受限 facade，包含 `generateArticle(topic, profile, options)`、`planArticle(topic, profile, options)`、`refineArticle(article, mode)`，以及内置配图链需要的 `articleJson(...)`；不暴露 `generateTopics` 等更宽能力。其余场景不暴露 `model`，内置文章/选题/配图插件通过类型推断得到 `model.use`，行为保持兼容。
- action × permission 默认表：
  - `generate → model.generate`
  - `transform → article.transform`
  - `validate → content.read`
  - `discover → topic.read`
  - `createDraft → wechat.draft.write`
  - `submitPublish` / `queryPublishStatus` → `wechat.publish`
  - `listDrafts → wechat.draft.read`
  - `deleteDraft → wechat.draft.delete`
  - `uploadCover → wechat.asset.write`
- `model.use` 额外要求 `model.generate`。显式权限数组缺少所需权限时抛「插件 X 未声明执行 action Y 所需权限 Z」。
- 调用成功后写审计 `plugin.invoked`，失败写 `plugin.invoke_failed`；仅记录插件 id、name、action 与错误摘要。`store.addAudit` 或 logger 不存在时安全跳过，保持现有测试用内存 registry 可用。
- 自定义插件同步执行预算仍为 500ms；无 `model.use` 时异步总预算 2s，有 `model.use` 时 120s。试运行 API 使用无网络模型 stub；实际工作流传入已配置 model gateway。

调用点调整：

- `registry.invoke` 是唯一 context 构造、权限校验、审计入口。
- `article-pipeline.js`、`topic-research.js`、`agent.js` 与 `index.js` 的调用点继续提供各自的 base 能力，不再手动拼装插件可见面。
- Agent 工作流槽位由宿主发现并调用插件，插件代码不调用 `agent.runTool`。

### 3. 工作流槽位化（server/agent.js）

- `collecting`：`findByCapability('source.discover')` 逐个执行，取第一个返回 `sourceCount` 的结果。无可用插件时，宿主直接根据当前选题计算 `query`、`topicId`、`sourceReferences`、`sourceCount`，保持 workflow 输出形状与状态机不变。
- `validating`：`findByCapability('content.validate')` 全部执行；每个插件一条任务步骤，结果 checks 合并进 `workflow.result.quality`。汇总 detail 沿用「N 项通过，M 项建议」格式。自定义 validate 返回的 checks 做严格校验：`name ≤ 60` 字符、`status` 仅允许 `passed/warning/failed`、`detail ≤ 200` 字符，非法项丢弃并写 warning 日志。
- `publishing`：`findByCapability('publish.wechat')` 取第一个启用的、actions 含 `createDraft` 的插件。`manifest.configured === false` 时仍调用一次，让既有 catch 路径写入 draft_ready 降级结果。`workflow.publication.pluginId` 记录实际插件 id；`publishFlow` 与 `reconcileTask` 优先用该 id 调用 `submitPublish` / `queryPublishStatus`，缺失时再按 capability 兜底，避免草稿与发布使用不同渠道。
- 任务规划 plan 数组按槽位动态生成：匹配选题来源 → 生成文章初稿 → 内容质检（按 analyzer 名单）→ 创建公众号草稿 → 等待人工审批。
- 现有步骤名称、基础顺序、状态值和 UI 可见字段保持；新增 analyzer 时会追加质检步骤。

### 4. 自定义插件编辑器与试运行

- 编辑器在名称/说明之外增加能力勾选；默认代码模板根据勾选展示 `transform` 与 `validate` 两个入口，并说明 `context.model` 仅在勾选 `model.use` 时可用。
- 自定义插件 source API 返回完整用户代码作为 `snippetCode` / `entryCode`，`readOnly=false`，不再返回共享模块字段。
- `POST /api/plugins/custom/validate` 接收 `capabilities`，按能力调用示例输入：`transform` 用示例文章，`validate` 用同一示例文章并返回 checks。界面展示输出正文或 checks 摘要与日志。
- `POST /api/plugins/custom`、`PUT /api/plugins/custom/:id` 持久化 capabilities；更新时重新注册插件，manifest 与 Agent 槽位立即可见。
- 已有自定义插件记录缺少 capabilities 时按 `['article.transform']` 迁移读取，保持旧数据可用。

### 5. 移除共享模块视图

- `server/plugin-sources.js`：删除 moduleByType/moduleById/relatedSourceFiles、`fileCode`、`moduleFile`、`sharedModule`、`relatedFiles` 字段；保留 definition 映射、`snippetCode`、真实行号、`entryCode`、`readOnly`。
- `server/index.js` 自定义分支响应同步删字段。
- `src/main.jsx` 的 PluginCodeDialog：只保留「插件实现」（默认）与「入口函数」标签；footer 与 notice 文案更新；删除 relatedFiles 展示。
- 文档与截图：`docs/plugin-center.md` 收敛为两视图说明，删除 `docs/images/plugin-shared-module.png` 与相关段落；README 同步。
- 测试收敛：`plugin-sources.test.js` 删共享模块断言；`custom-plugins.test.js` 删 fileCode/moduleFile 断言；`e2e-api.mjs` 删 fileCode/relatedFiles/sharedModule 断言（保留 snippet 差异断言）；`check-plugin-ui.cjs` 删「共享模块」tab 点击与相关断言，增加断言不存在该按钮、能力勾选与 validate 试运行结果。

### 6. 兼容性

- 未声明 capabilities 的现有插件按类型推断，内置插件行为不变。
- `manifest.permissions` 缺失或为空时按 actions/capabilities 补齐，避免现有测试用轻量 registry 被 strict 校验打断；显式权限数组执行默认表校验。
- workflow 状态值、文章状态词、发布失败降级、审批与调度行为不变。
- API 移除的 source 字段（fileCode/moduleFile/sharedModule/relatedFiles）在本版本内无第三方消费方（本地单用户应用）。

## 测试计划

新增：

- `server/plugin-context.test.js`：context 形状（step/log/model 注入与缺省）、action × permission 校验（含越权失败）、审计写入（成功/失败）、store/logger 缺失兼容。
- `server/agent-slots.test.js`：findByCapability 槽位发现、validating 多 analyzer 合并 checks、collecting 无插件兜底、publishing 用 publication.pluginId 复用渠道、自定义 validate 插件进入质检段。
- `server/plugin-registry.test.js` 或既有 `registry-branches.test.js`：findByCapability 排序、启用过滤、类型推断 capabilities。
- `server/custom-plugins.test.js`：capabilities 校验、validate 入口、checks 清洗、model.use 注入与 120s 预算、旧记录迁移。

更新：plugin-sources.test.js、e2e-api.mjs、check-plugin-ui.cjs、README、docs/plugin-center.md。GUI 检查覆盖两标签、无共享模块按钮、能力勾选、validate 试运行结果、390px 布局。

### 应用内开发指南页

侧栏「管理 → 插件开发」与插件中心「开发指南」按钮打开同一静态页面，展示 manifest 契约、能力/权限对照、统一 context、内置与自定义插件示例、Agent 槽位、API、测试与安全边界。专题 Markdown 文档保留为深度说明，并同步修正 permissions「仅声明」等旧表述。页面内容静态写在前端，不调用后端 API、不注入 HTML。

### 目录页内滚动

目录项使用按钮式导航，点击后调用 `scrollIntoView()` 滚动到目标章节，保持应用路由 `#plugin-guide`，避免页内锚点改写全局 hash 后跳回首页。单测检查源码不使用会改写全局 hash 的锚点，GUI 断言验证点击目录项后仍停留在插件开发指南页、URL 保持 `#plugin-guide` 且目标章节进入视口。

### 1.0.0 首发验收结果

1.0.0 首发已按以下流程验收与发布：

- `npm run build` 通过；`npm test` 383 / 383 通过；`node scripts/e2e-api.mjs` 34 / 34 通过。
- 三项 Electron GUI 检查通过：统计/导航、图文创作工作室、插件中心；插件中心 GUI 检查覆盖开发指南页、代码高亮、章节表格、目录点击保持路由与 390px 布局。
- 已打包 `release/v1.0.0/mac-arm64/稿序.app`；`@electron/asar` 解包 app.asar 后 `package.json` 版本为 1.0.0，解包服务 `GET /api/health` 返回 `version: "1.0.0"`。
- ad-hoc 签名通过 `codesign --verify --deep --strict`；`release/v1.0.0-dist/稿序-1.0.0-arm64-mac.zip` 已产出并通过 `unzip -t`；打包应用短时驻留检查通过。
- 提交 Git：commit 信息写明 1.0.0 与产物路径，确认不含 `release/`、`dist/`、`.cache/`、`.env`。

## 风险与对策

- agent.js 重构可能改变任务步骤观测面 → 保持步骤名称、基础顺序与状态值，先跑 agent 相关测试再全量。
- 自定义 validate 插件输出不可控 → checks 白名单与长度校验，非法项丢弃并写 warning 日志。
- `model.use` 超时放宽到 120s 增加等待面 → 仅声明该能力的插件生效；试运行使用无网络 stub，不调用真实付费模型。
- 新增审计可能写入大量事件 → 只记录插件 id、name、action、错误摘要；不记录正文、密钥或模型输出。
