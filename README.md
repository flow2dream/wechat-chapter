# 稿序 · 微信公众号 Agent 内容工作台

基于模块化单体、持久化 SQLite 工作流和插件注册表构建的首版 MVP。当前包含选题、文章、Agent 任务审批、插件管理、公众号设置和审计记录界面。

## 本地运行

需要 Node.js 22.13+（使用内置 `node:sqlite`）。

```bash
npm install
npm run dev
```

打开 `http://localhost:5173`。API 默认运行在 `http://localhost:3001`。生产构建可运行：

```bash
npm run build
npm start
```

SQLite 数据库写入 `data/publisher.sqlite`。使用 `DATA_DIR` 可指定其他数据目录。

## 当前能力

- 从选题中心收藏、忽略选题，并让 Agent 生成公众号文章初稿。
- 工作流、文章、公众号设置和审计事件持久化到 SQLite。
- 查看任务的规划、选题、写作、质检和审批步骤。
- 审批后调用发布器接口并查询状态；当前内置发布器明确运行在演示模式，不会向真实公众号发布。
- 查看内置插件的声明权限，并启用或停用插件。
- 编辑文章元数据和 Markdown 正文，查看手机尺寸的公众号预览。

此版本是本地单用户 MVP：尚未接入登录和多租户权限；演示选题不是实时资讯采集；文章生成是可替换 Agent 接口下的本地示例生成器；尚无定时调度器、真实微信公众号 API、第三方插件沙箱或 Redis/Temporal worker。正式发布审批与外部写操作状态模型已预留，不能据此把演示模式视为真实发布能力。

## 插件边界

插件使用 `manifest` 声明 ID、版本、类型、权限、动作和配置 Schema。平台通过 `PluginRegistry.invoke()` 校验插件启用状态和动作白名单。内置插件在 API 进程中运行；这适用于可信内置实现，不等同于生产第三方插件沙箱。外部插件安装、进程/容器隔离、签名校验和 JSON-RPC runner 仍需单独实现。

## 微信接入边界

首版内置 `wechat-publisher` 是演示适配器。真实接入还需实现并验证 access token 管理、图片/封面上传、草稿接口、正式发布和状态查询。`WECHAT_APP_ID` 与 `WECHAT_APP_SECRET` 不会由设置 API 保存到数据库。正式发布始终要求审批；凭据配置并不代表真实接口已经启用。

## 模型接入

设置 `MODEL_BASE_URL`（兼容 Chat Completions 的 `/v1` 根地址）、`MODEL_API_KEY` 和 `MODEL_NAME` 后，文章初稿使用服务端模型网关。没有完整配置时使用本地示例生成器。模型密钥仅在服务端环境中读取。

## 验证

```bash
npm test
npm run build
```
