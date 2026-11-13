# 插件能力化与 Agent 槽位发现设计（0.3.0）

日期：2026-11-13
状态：设计已获用户批准（方向：插件作为 Agent 工具；调度：能力槽位发现；范围：context 契约 + 工作流阶段化一次做完）

## 背景与问题

- 插件中心源码查看器包含「共享模块」视图，用户要求只展示插件自身的代码。
- 插件扩展性差、耦合强（调研结论）：
  1. 插件能力面由调用点手工传 context 决定：文章链传 `{model,step}`（server/article-pipeline.js:25,30）、选题链传 7 个函数（server/topic-research.js:129-180）、编辑器传 noop step（server/index.js:113）——同一 `registry.invoke`，三种能力面，无统一契约。
  2. agent 主流程对 `topic-radar`、`content-quality`、`wechat-publisher` 三个插件 ID 与顺序硬编码（server/agent.js:96,136,146），analyzer/publisher/source 类型没有工作流扩展点。
  3. 插件 type 列表三处各维护一份（registry 校验、UI types 表、plugin-sources 映射）。
  4. permissions 纯声明无 enforcement；自定义插件沙箱只有 step/log，无模型能力，2s 超时排除任何模型调用。

## 目标

1. 源码查看器只展示插件自身代码（插件实现 + 入口函数），移除共享模块视图。
2. 统一插件调用上下文契约，按 manifest 声明注入能力并做权限校验。
3. Agent 工作流按能力槽位发现插件，去除对具体插件 ID 的硬编码；自定义插件可进入质检段。
4. 保持默认行为完全不变（无新声明时按类型推断），全量回归通过。

## 非目标

- 不做模型 function calling / tool_calls 循环（网关保持 JSON 通道）。
- 不重写沙箱为预算制能力面 v2（runTool 注入、permissions 全 enforcement 留待下轮）。
- 不改选题生成链（topic-research.js）的 context 形状。

## 设计

### 1. 能力声明（manifest）

- manifest 新增可选 `capabilities: string[]`。
- 未声明时按类型推断：`article-generator → ['article.generate']`，`article-enhancer → ['article.transform']`，`topic-generator → ['topic.generate']`，`source → ['source.discover']`，`publisher → ['publish.wechat']`，`analyzer → ['content.validate']`。
- `PluginRegistry.findByCapability(capability)`：返回已启用且 capabilities 含该值的插件列表，按 manifest.order 排序。
- 自定义插件保存时可声明 `article.transform`（默认）或追加 `content.validate`、`model.use`；`normalizeCustomPlugin` 校验白名单。

### 2. 统一插件上下文（新文件 `server/plugin-context.js`）

`createPluginContext({ plugin, base = {}, model = null, registry = null, logger = null, store = null })`：

- 始终提供 `step(name, fn)`（优先 base.step，其次透传 fn()）与 `log(message)`（base.log 优先，否则 logger.info('plugin', `${name} · ${message}`)）。
- `model`：插件声明 `model.use`（或内置类型为 article-generator/article-enhancer/topic-generator，保持现状兼容）时注入；其余为 null。
- 返回对象展开 base（保留 workflowId、idempotencyKey 等宿主字段）。
- `invoke` 前按 action × permission 校验：action 映射默认权限表（generate→model.generate、transform→article.transform、validate→content.read、discover→topic.read、createDraft→wechat.draft.write、submitPublish→wechat.publish）；manifest.permissions 未包含所需权限则抛「插件 X 未声明执行 action Y 所需权限 Z」。
- 每次经 plugin-context 的调用写审计 `plugin.invoked`（action、targetId=插件 id、detail=action 名），失败时 `plugin.invoke_failed`。

替换三处调用点：

- article-pipeline.js:25,30 的 `{model,step}` → createPluginContext。
- index.js:113 编辑器 transform → createPluginContext（model=modelGateway）。
- agent.js 96,136,146,207,211,283 的直接 invoke → 经 context 工厂调用。

### 3. 工作流槽位化（server/agent.js）

- collecting：`findByCapability('source.discover')` 逐个执行，取第一个有 `sourceCount` 的结果；全部为空时沿用现有 topic-radar 输出形状兜底（无插件时报「没有可用的选题来源插件」）。
- validating：`findByCapability('content.validate')` 全部执行；每个 analyzer 一条任务步骤；结果 checks 合并进 workflow.result.quality。多个 analyzer 时 detail 汇总「N 项通过，M 项建议」。
  - 自定义插件声明 content.validate 时进入该段：有 `validate` action 走 validate（输入为文章对象）；仅有 `transform` 时按 `{article, options, topic}` 调用，返回值中的 `checks` 数组并入质检结果，文章字段回写。
- publishing：`findByCapability('publish.wechat')` 取第一个 configured 的执行；无配置插件时沿用现有 draft_ready 降级路径。
- 任务规划 plan 数组按槽位动态生成（匹配选题来源 → 生成文章初稿 → 内容质检（analyzer 名单）→ 创建公众号草稿 → 等待人工审批）。

### 4. 移除共享模块视图

- server/plugin-sources.js：删除 moduleByType/moduleById/relatedSourceFiles、fileCode、moduleFile、sharedModule 字段；保留 definition 映射、snippetCode/snippetStartLine/snippetEndLine、entryCode、readOnly。
- server/index.js 自定义分支响应同步删字段。
- src/main.jsx PluginCodeDialog：只保留「插件实现」（默认）与「入口函数」标签；footer 与 notice 文案更新；删除 relatedFiles 展示。
- 文档与截图：docs/plugin-center.md 收敛为两视图说明，删除 plugin-shared-module.png 与相关段落；README 同步。
- 测试收敛：plugin-sources.test.js 删共享模块断言；custom-plugins.test.js 删 fileCode/moduleFile 断言；e2e-api.mjs 删 fileCode/relatedFiles/sharedModule 断言（保留 snippet 差异断言）；check-plugin-ui.cjs 删「共享模块」tab 点击与相关断言。

### 5. 兼容性

- 未声明 capabilities 的现有插件按类型推断，内置插件行为不变。
- workflow.steps 结构与观测字段不变（UI、scheduler、publish-hardening 测试不动）。
- 主题/文章/发布链路的错误信息与状态机不变。
- API 移除的 source 字段（fileCode/moduleFile/sharedModule/relatedFiles）在本版本内无第三方消费方（本地单用户应用）。

## 测试计划

新增：

- server/plugin-context.test.js：context 形状（step/log/model 注入与缺省）、action×permission 校验（含越权失败）、审计写入（成功/失败）。
- server/agent-slots.test.js：findByCapability 槽位发现、validating 多 analyzer 合并 checks、collecting/publishing 槽位兜底、自定义 validate 插件进入质检段。
- server/plugin-registry.test.js 或既有 registry-branches.test.js 补 findByCapability 排序与启用过滤。

更新：plugin-sources.test.js、custom-plugins.test.js（manifest capabilities、model.use 时超时 120s 与 ctx.model 注入）、e2e-api.mjs、check-plugin-ui.cjs（两标签、无共享模块按钮）、README、docs/plugin-center.md。

验收（全绿后发布 0.3.0）：

- npm test（预计 370+）
- node scripts/e2e-api.mjs（预计 36+）
- npm run test:ui / test:ui:article / test:ui:plugins
- 打包 asar 校验 plugin-context.js 与新 UI 字符串；解包服务 /api/health = 0.3.0；能力槽位接口冒烟
- codesign verify；ZIP；提交

## 风险与对策

- agent.js 重构可能改变任务步骤观测面 → 保持步骤名称与顺序、先跑 agent 相关测试再全量。
- 自定义 validate 插件输出不可控 → checks 数组严格校验（name/status 白名单 passed/warning/failed、detail ≤200 字），非法项丢弃并写 warning 日志。
- model.use 超时放宽到 120s 增加等待面 → 仅声明该能力的插件生效；GUI 试运行沿用示例文章并保持 2s 判定（试运行不注入 model）。
