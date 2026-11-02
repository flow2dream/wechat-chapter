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

### Electron 桌面端

需要先安装依赖，并确保 Electron 平台二进制下载成功。开发时运行：

```bash
npm run dev:desktop
```

构建 macOS 本地应用目录运行 `npm run build:desktop`；生成 DMG/ZIP 安装包运行 `npm run dist:mac`，产物在 `release/v0.2.12/`。桌面版会启动本地 API，数据默认保存在 Electron 的用户数据目录。开发环境可从项目根目录 `.env` 读取凭据；打包版首次打开后可在“公众号设置”里直接填写，或用原生文件选择器导入本机 `.env`。模型和公众号密钥通过 Electron `safeStorage` 加密在系统用户数据目录中，renderer 不会读取回密钥内容。应用图标源为 `scripts/create-mac-icon.swift`，macOS 可运行 `swift scripts/create-mac-icon.swift` 重新生成 `assets/app.icns`。

公众号内容页支持选取 CSV、XLSX、XLS 导出文件导入。首个工作表/CSV 至少需要“文章标题”列；可选列包括作者、发布时间、文章链接、摘要，以及名称含阅读/分享/收藏/点赞/在看/送达的统计列。文件仅在本机解析，原始文件不上传或保存；文章和指标按账号、来源和采集时间记录。

SQLite 数据库写入 `data/publisher.sqlite`。使用 `DATA_DIR` 可指定其他数据目录。

## 当前能力

- 从选题中心收藏、忽略选题，并让 Agent 生成公众号文章初稿。
- 通过 RelayCore 模型生成可筛选、可收藏、可转文章的 AI 选题建议；建议明确标为待核实，不声称来自实时资讯。
- 工作流、文章、公众号设置和审计事件持久化到 SQLite。
- 查看任务的规划、选题、写作、质检和审批步骤。
- 配置公众号凭据和封面素材后，调用微信公众号官方接口创建草稿、审批发布并查询状态。
- 查看内置插件的声明权限，并启用或停用插件。
- 编辑文章元数据和 Markdown 正文，查看手机尺寸的公众号预览。
- 任务页面和选题/文章页面使用 hash 路由，刷新后保留当前页面；审批决定会同步文章库状态。
- Electron 桌面端提供隔离的公众号后台登录视图，可同步当前可见表格、导入公众号后台导出的 CSV/XLS/XLSX，并在设置页配置模型与公众号凭据。

此版本是本地单用户 MVP：尚未接入登录和多租户权限；AI 选题建议不是实时资讯采集；尚无定时调度器、第三方插件沙箱或 Redis/Temporal worker。公众号凭据缺失时，文章会保存到文章库并明确停在草稿就绪状态，不会伪造发布结果。

## 插件边界

插件使用 `manifest` 声明 ID、版本、类型、权限、动作和配置 Schema。平台通过 `PluginRegistry.invoke()` 校验插件启用状态和动作白名单。内置插件在 API 进程中运行；这适用于可信内置实现，不等同于生产第三方插件沙箱。外部插件安装、进程/容器隔离、签名校验和 JSON-RPC runner 仍需单独实现。

## 微信接入边界

内置 `wechat-publisher` 通过微信公众号官方接口管理 access token、创建草稿、提交发布和查询状态。需配置 `WECHAT_APP_ID`、`WECHAT_APP_SECRET` 与已上传的 `WECHAT_THUMB_MEDIA_ID`；凭据只从服务端环境变量读取。正式发布始终要求审批。

桌面端“公众号后台”使用独立的 Electron 持久化 session。首次使用由用户手动扫码，后续打开后台页会自动复用本机已保存会话；会话失效或出现验证码时需要用户重新处理。模型与公众号凭据在桌面设置页经系统安全存储加密；密钥不会回传 renderer。同步仅读取已登录后台中明确可见的表格/列表字段，或导入用户选择的 CSV/XLS/XLSX；不会读取 Cookie、保存页面原始 HTML、调用后台未公开接口或自动发布。数据记录包含来源页面和采集时间；微信后台统计有自身更新延迟，不能视为实时数据。

## 模型接入

设置 `MODEL_BASE_URL`（兼容 Chat Completions 的 `/v1` 根地址）、`MODEL_API_KEY` 和 `MODEL_NAME` 后，文章初稿使用服务端模型网关。当前开发者配置使用 RelayCore 与 `deepseek-v4.1-flash-1017`；模型密钥仅在服务端环境中读取，缺少配置时任务会明确失败。

## Agent 运行记录

创建任务后 API 立即返回任务 ID，工作流在后台持久执行。任务页每 1.2 秒读取 SQLite 最新状态，并展示计划、当前步骤、选题依据、模型与耗时、质量检查、工具输入/输出摘要及审批记录。模型只返回可展示的决策依据摘要，不返回隐藏的逐字思维过程。任何历史任务可以复制原始提示和选题创建一条关联的新运行；新运行独立记录，仍须单独审批。

## 验证

```bash
npm test
npm run build
```
