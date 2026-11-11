# 稿序 · 微信公众号 Agent 内容工作台

基于模块化单体、持久化 SQLite 工作流和插件注册表构建的首版 MVP。当前包含选题、文章、Agent 任务审批、插件管理、公众号设置和审计记录界面。

## 日常使用

- 工作台提供「开始写作」「继续编辑」「审核与发布」入口，优先展示待审核任务。
- 顶部搜索输入关键词后按回车进入文章库；`⌘ K` / `Ctrl K` 聚焦搜索，不会直接切换页面。
- 选题支持按匹配度或标题排序，忽略的选题收纳在「已忽略」分类中；文章库支持最近更新、标题和字数排序。
- 公众号内容可按类型和关键词筛选已采集记录；筛选不改变采集范围。
- 文章需要点击「保存修改」保存。编辑器显示真实保存状态，关闭未保存内容时可选择继续编辑或放弃修改。
- 任务页先显示进度、结果、失败原因和审批操作，详细执行过程可按需展开。

### 公众号统计与导航

公众号概览包含账号状态、已采集指标汇总、单篇文章累计趋势和阅读排行。趋势可选 7 天、30 天或全部（最近 500 次快照），按采集时间绘制，不代表每日新增；缺失值不补零，单次采集只显示数据点。阅读人数和阅读次数独立展示，人数汇总为各篇相加，不是跨文章去重人数。当前未识别的指标仍保留在文章的“全部采集指标”中。

内容列表支持搜索、分类、排序与每页 12 篇分页。设置固定在侧栏底部，中间菜单独立滚动。页面淡入、指标卡片悬停和折叠过渡支持系统“减少动态效果”偏好。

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

构建 macOS 本地应用目录运行 `npm run build:desktop`；生成 DMG/ZIP 安装包运行 `npm run dist:mac`，产物在 `release/v0.2.18/`。桌面版会启动本地 API，数据默认保存在 Electron 的用户数据目录。开发环境可从项目根目录 `.env` 读取凭据；打包版首次打开后可在“公众号设置”里直接填写，或用原生文件选择器导入本机 `.env`。模型和公众号密钥通过 Electron `safeStorage` 加密在系统用户数据目录中，renderer 不会读取回密钥内容。应用图标源为 `scripts/create-mac-icon.swift`，macOS 可运行 `swift scripts/create-mac-icon.swift` 重新生成 `assets/app.icns`。

公众号内容页支持选取 CSV、XLSX、XLS 导出文件导入。首个工作表/CSV 至少需要“文章标题”列；可选列包括作者、发布时间、文章链接、摘要，以及名称含阅读/分享/收藏/点赞/在看/送达的统计列。文件仅在本机解析，原始文件不上传或保存；文章和指标按账号、来源和采集时间记录。

公众号内容页的“开始采集”直接调用桌面采集器，不切换到后台页。已登录的持久会话在后台保持正常视口尺寸，采集时临时取消后台节流；若停在后台首页，会通过页面现有的只读菜单定位文章列表，默认读取已发表内容。界面显示连接、定位、等待列表、读取和保存进度。首次加载、登录信息异步渲染和文章列表加载均有等待上限；登录失效时留在内容页提示重新扫码，可通过独立“公众号后台”入口处理。页面地址和 Cookie 等会话信息不作为采集日志输出。

扫码或复用会话确认登录后，桌面端在同一个后台视图中直接打开“发表记录”（`/cgi-bin/appmsgpublish?sub=list`），使用当前已登录页面 URL 中的有效 token，不依赖收起菜单的结构。token 仅在主进程内用于页面导航，不写入配置、日志、数据库或返回给前端。无法从当前地址获得有效 token 时，才尝试展开后台现有菜单。直接加载后仍检查登录状态与页面标题，避免把登录页或错误页当作成功。同一次登录只触发一次；后续手动切换页面不会被反复拉回，再次登录后会重新定位。界面显示定位状态，失败时可以点击“重试打开发表记录”。采集等待正在进行的登录导航完成，并复用相同的直接打开页面逻辑。

每批采集结果在同一个 SQLite 事务中保存文章、指标快照和采集记录。以账号及规范化文章 URL 识别文章，忽略分享参数和 DOM 临时 ID；已有文章原位更新，新文章新增。同批重复观察合并保存，本次没读取到的字段与指标保留原值，较旧的导入不会覆盖较新的数据。每次指标快照仍可回溯；兼容旧版记录时保留原数据库 ID 和已有历史，不自动删除旧重复条目。内容页有记录后按钮显示“更新数据”，重启后从数据库加载。

开发服务的 SQLite 数据库写入 `data/publisher.sqlite`，使用 `DATA_DIR` 可指定其他数据目录。桌面端使用 Electron 用户数据目录下的 `data/publisher.sqlite`，升级版本继续使用同一数据目录。

## 当前能力

- 从选题中心收藏、忽略选题，并让 Agent 生成公众号文章初稿。
- 选题中心批量管理：可多选（含全选当前筛选结果）并批量收藏、忽略、恢复、删除，或按已选选题批量生成写作任务（单次最多 10 个）；部分失败时逐条列出原因。
- 通过 RelayCore 模型生成可筛选、可收藏、可转文章的 AI 选题建议；建议明确标为待核实，不声称来自实时资讯。
- 工作流、文章、公众号设置和审计事件持久化到 SQLite。
- 查看任务的规划、选题、写作、质检和审批步骤。
- 配置公众号凭据和封面素材后，调用微信公众号官方接口创建草稿、审批发布并查询状态。
- 查看内置插件的声明权限，并启用或停用插件。
- 编辑文章元数据和 Markdown 正文，查看手机尺寸的公众号预览。
- 任务页面和选题/文章页面使用 hash 路由，刷新后保留当前页面；审批决定会同步文章库状态。
- Electron 桌面端提供隔离的公众号后台登录视图，可同步当前可见表格、导入公众号后台导出的 CSV/XLS/XLSX，并在设置页配置模型与公众号凭据。
- 排期发布：审批时可指定未来的发布时间，任务转为「已排期」，由进程内调度器（默认 30 秒一次）在到期后提交；可取消排期，停机期间错过的排期在下次启动时补发并留痕。
- 发布结果未知可恢复：发布中、查询中或状态未知的任务可点「重新查询发布状态」按 `publish_id` 回查微信；只查不重发，草稿仍在时明确提示人工重新提交。
- 草稿管理：任务详情与文章编辑器显示公众号草稿 ID，可查询草稿列表并删除公众号草稿（本地 publication 状态同步为已删除）。
- 封面：文章可单独设置封面素材，支持上传 PNG/JPEG 到公众号素材库、从已上传封面中选用或清除；创建草稿优先使用文章封面，其次才是全局 `WECHAT_THUMB_MEDIA_ID`。
- 删除、导出与备份：文章与选题可按条删除；`/api/export` 导出 JSON 全量数据，`/api/backup` 用 `VACUUM INTO` 生成可下载的 SQLite 副本，临时文件在响应结束后清理。
- RSS 选题源：可配置最多 20 个 RSS / Atom 订阅源，作为第三种选题生成器（与原热搜、阅读表现并列），条目作为可引用证据参与选题。
- 图片服务兼容：除 `b64_json` 外也接受图片服务返回的 `url`（本机下载并校验类型与 8MB 上限），尺寸与张数可用 `IMAGE_SIZE`、`IMAGE_COUNT` 配置。
- 重启恢复：应用启动时把上次运行中未完成的工作流标记为中断（含步骤与审计），避免界面显示永远在跑的僵尸任务。

此版本是本地单用户 MVP，本轮不做：多租户与登录权限、第三方插件沙箱（外部插件安装与进程隔离）、插件市场、Windows / Linux 打包与发布、macOS Developer ID 签名与公证（打包时会自动套用本机钥匙串里的开发证书，但不可分发）、自动更新。AI 选题建议不是实时资讯采集；没有 Redis/Temporal 之类的分布式 worker，调度器运行在 API 进程内。公众号凭据缺失时，文章会保存到文章库并明确停在草稿就绪状态，不会伪造发布结果。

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
npm test              # 单测 + 集成（node --test server/*.test.js electron/*.test.js）
npm run build         # 生产构建
npm run test:e2e      # API 端到端（真实 server 进程 + 临时 DATA_DIR + 随机端口）
npm run test:ui       # Electron GUI 检查：公众号统计与导航
npm run test:ui:article  # Electron GUI 检查：图文创作工作室
```

`npm test` 目前 289 条用例全绿。`scripts/e2e-api.mjs` 用 29 项断言走通主链路：健康检查 → RSS 抓取生成选题 → 文章增改 → 分页 → 列表摘要 → 写入校验 → 导出/备份 → 创建任务（未配置模型必须明确失败）→ 审批非法状态 400/409 → 删除 → RSS 设置读写 → 调度器状态 → 草稿/封面未配置拒绝 → reconcile → 批量选题（收藏/忽略/恢复/删除、部分失败、参数校验、汇总审计、批量生成）→ 静态回退。脚本不联网：模型与 RSS 用本机假服务，公众号凭据留空走「未配置」分支，发布链路明确失败而不伪造成功。

`npm run test:ui` 使用隔离的 Electron 页面和演示数据验证公众号统计界面：9 次快照、单次快照、空数据、指标切换、键盘查看快照、分页、失败重试，以及 390 / 1024 / 1440 宽度的布局；同时覆盖文章库分页与删除、编辑器封面与草稿区、unknown 横幅与重新查询、排期横幅与取消、设置页导出/备份/RSS/发布参数开关，以及选题中心多选、全选当前筛选、浮动操作栏、批量收藏/删除/生成与三档宽度无横向溢出。测试不会读取正式数据库；截图输出到临时目录，也可通过 `UI_SCREENSHOT_DIR` 指定保存目录。GUI 检查在缺少显示会话或 Chromium 沙箱受限的环境（含 CI runner）中会打印原因并以 skip 语义退出 0，绝不伪报通过。

CI 配置见 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)：macOS runner + Node 22，依次跑 `npm ci` → `npm test` → `npm run build` → `node scripts/e2e-api.mjs`，GUI 检查单独一个作业，环境不满足时自动跳过。

### 排期发布与发布结果恢复

审批时可以只选「立即发布」，也可以填一个未来时间点走「定时发布」。选了未来时间任务转为 `scheduled`，写入 `publication.scheduledAt` 与一条「已排期」步骤，同时记 `publication.scheduled` 审计；此时不会发布。进程内调度器默认每 30 秒检查一次到期任务（`SCHEDULER_INTERVAL_MS` 可调，`SCHEDULER_DISABLED=1` 关闭），到期后走与人工审批相同的发布流程。启动时的第一次 tick 会补发停机期间错过的排期，并写「补发已到期排期」步骤与 `publication.schedule_recovered` 审计。取消排期把任务放回待审批并清掉计划时间。单次 tick 的异常记为 `scheduler.tick_failed` 审计，不会让进程崩溃，任务保持 `scheduled` 等下一轮重试。

发布过程中如果出现网络中断、超时或微信返回中间态，任务会落到 `publishing` / `reconciling` / `unknown`。这几种状态页面显示「重新查询发布状态」，调用 `POST /api/tasks/:id/reconcile`：

- 有 `publicationId` 时按 `publish_id` 调 `freepublish/get` 回查，把结果落成 succeeded / failed / unknown（`publishing` 等中间态一律归 unknown，因为此时无法确认最终结果）。查询本身出错时状态置 unknown 并返回 502，同样写 `publication.reconciled` 审计。
- 只有 `draftId` 没有 `publicationId` 时**不会自动重发**，返回 409 并提示「草稿仍在，可人工重新提交发布」。
- 其它状态（不是上面三种）返回 400 并带出当前状态。

创建草稿与提交发布都带幂等键（`draftIdempotencyKey` / `publishIdempotencyKey`），落库在 `operation_keys` 表，同键只认第一次的结果：重放同一个任务不会产生第二篇草稿或第二次提交。

### 草稿、封面、删除与备份

- `GET /api/wechat/drafts` 列本地记录过的草稿（从 `workflows.publication` 派生）与 `configured` 状态；`DELETE /api/wechat/drafts/:mediaId` 调用微信 `draft/delete`，成功后把对应 publication 标为 `deleted` 并写 `wechat.draft_deleted` 审计。公众号未配置时返回 400，不会假装删除成功。
- `POST /api/wechat/cover`（原生 PNG/JPEG body，8 MB 上限，`?name=` 命名）上传封面素材到微信素材库，本地在设置 `wechat.covers` 中保留最近 50 条；`GET /api/wechat/covers` 供编辑器选择。文章创建草稿时优先用 `article.cover`，没有再回落到全局 `WECHAT_THUMB_MEDIA_ID`。
- `DELETE /api/articles/:id` 与 `DELETE /api/topics/:id` 按条删除并写 `article.deleted` / `topic.deleted` 审计；`GET /api/articles/page?limit&offset&q&status` 提供分页（`limit` 上限 100），原有返回数组的 `GET /api/articles` 保持不变。

### 列表摘要与写入校验

文章和任务的列表不再整包传输正文：

- `GET /api/articles/summary` 返回 `{items, statuses}`，每项只含 `id / title / author / digest / status / cover / contentLength / createdAt / updatedAt`；`GET /api/articles/page` 的 `items` 同样只带摘要，字数由 `contentLength` 给出。`GET /api/articles` 仍返回完整数组，仅用于导出与兼容路径。
- `GET /api/tasks/summary` 返回 `{items, awaitingApproval}`，每项只含 `id / kind / prompt / status / stepCount / articleId / replayOf / scheduledAt / publicationStatus / createdAt / updatedAt`，不带 `steps` 与 `inputSnapshot`。
- 前端据此轮询：工作台与任务页每 1.2 秒只拉摘要，正文与执行步骤在打开编辑器或任务详情时按 ID 单独读取。

写入侧统一走 `server/article-patch.js`：

- 文章状态只接受 `草稿 / 待审核 / 退回修改 / 已发布`，其它值返回 400 并说明「文章状态无效」。
- 标题、作者、摘要分别截断到 64 / 80 / 120 字；正文上限 100000 字，超限返回 400 并提示拆分，不做静默截断。
- `PUT /api/articles/:id` 只接受白名单字段，`id` 与 `createdAt` 不能被请求体覆盖；未知字段忽略。
- `GET /api/export` 下载 `gaoxu-export-<date>.json`（选题、文章、工作流、设置、公众号内容、选题研究）；`GET /api/backup` 下载 `gaoxu-backup-<date>.sqlite`，用 `VACUUM INTO` 生成临时副本，响应结束后删除临时目录。备份是数据库快照，导出是可读 JSON，两者都不包含环境变量里的密钥。

### 重启恢复

应用启动时、开始监听端口之前，会把上次运行中未走完的工作流（`planning` / `collecting` / `drafting` / `validating` / `publishing` / `reconciling`）标记为失败：运行中的步骤改成 failed 并追加「应用重启，任务已中断，请复制参数重新运行」，工作流丢一条「应用重启」步骤并写 `workflow.interrupted` 审计。这样界面不会留下永远在跑的僵尸任务，也不会重复提交发布。

### 有依据的选题生成

选题中心的“综合生成选题”会聚合并读取微博热搜与抖音热榜，并结合所选日期范围的本机文章阅读快照与账号定位，调用已配置的模型服务。默认分析最近 10 天；标题和汇总读数会发往模型服务，登录凭据不会作为模型输入。热点抓取失败会停止任务，不会生成模拟热榜。微博 `realtime` 中的付费推广位（`is_ad`）在解析阶段丢弃，避免排名断层与蹭推广的选题。

每次任务的步骤状态、耗时、模型名称、输入热点和阅读样本、推荐理由及被筛除标题保存在 `topic_research` 中。模型返回的结构不符合约定时，错误信息会带上具体原因（JSON 解析失败 / 顶层数组缺闭合 / 缺少 topics 数组并列出实际字段）与原文预览，同时在 `modelOutput` 里保留模型原始返回，页面可展开查看，便于判断该调整补充方向还是直接重试。页面提供最近 30 次记录；重启时未完成任务会标记为中断。热点最多 30 条、文章样本最多 40 篇；同一文章同一天只取最新日数据，优先采用日数据，累计读数仅用于背景参考，不能推断区间新增或读者因果偏好。人数未跨文章、跨日去重。

模型输出必须引用本次输入中的热点 ID；有阅读样本时也必须引用有效文章 ID。最终标题与选题库、已采集文章作精确去重。引用校验不等于新闻事实核验或语义去重，采用前仍需核实榜单所指报道。热搜来源为微博与抖音，百度热搜仍保留解析能力但默认不启用。

### 可切换选题插件

选题中心现可选择「热点＋阅读分析」「阅读表现选题」或「RSS 订阅源选题」，插件中心的“选题生成”分组可控制启停。所有插件共享进度、引用校验、标题去重和历史记录。现有热搜流程已迁入 `server/topic-plugins/index.js`，后续新增生成器通过注册表接入，无需修改页面。开发接口、输入输出和权限边界见 [选题生成插件接口](docs/topic-generator-plugins.md)；RSS 订阅源的配置方式（设置表 `rss.feeds`、最多 20 条、单源失败只记 warning）见同一文档的「RSS 订阅源接入」一节。

### 批量选题管理

选题中心支持多选管理：勾选卡片左上角复选框，或用 Shift+点击按区间选择；「全选当前结果」只作用于当前筛选或搜索结果，切换筛选后已选项保留，操作栏会提示其中多少个在当前筛选之外。选中后出现浮动操作栏，可批量收藏、忽略、恢复、删除，或「生成文章」——批量生成复用图文创作工作室的样式与插件选项，一次最多 10 个选题，超出时按钮禁用。

批量操作按选中集合逐条执行，返回成功与失败两部分：全部成功时提示「已收藏 N 个选题」等结果；部分失败时提示「成功 N 个，失败 M 个」，并在操作栏下展开失败明细（选题 ID 与原因），不影响未选中选题。删除仍是直接删除，不引入回收站；批量生成只创建写作任务，不改动选题生成链路。四类状态变更加一次批量生成各写一条汇总审计（`topic.batch_<action>`、`topic.batch_generated`，`targetId=batch`），接口为 `POST /api/topics/batch` 与 `POST /api/topics/batch/generate`。功能验证见 [批量选题验证记录](docs/verification-topic-batch.md)。

### 图文创作工作室

文章生成前可选择六套排版样式、可替换的生成器与配图/润色/标题增强插件。编辑器支持素材上传、统一公众号预览、中文润色前后对比与恢复。可选图片服务在桌面设置中配置；无图片服务也可以上传配图。图片服务除 `b64_json` 外也接受返回 `url`（本机下载并校验 PNG/JPEG 与 8MB 上限），尺寸与张数用 `IMAGE_SIZE` / `IMAGE_COUNT` 控制。插件开发与执行规则见 [文章插件说明](docs/article-plugins.md)。界面验证：`node scripts/check-article-ui.cjs`。

## 发布工程

打包、签名、公证与自动更新的现状与待办见 [发布清单](docs/release-checklist.md)。要点：当前只做 macOS；`npm run build:desktop` 产出 `release/v0.2.18/mac-arm64/稿序.app`，`npm run dist:mac` 才产出 DMG/ZIP；未配置 Developer ID 签名与公证（electron-builder 会自动套用本机钥匙串里的 Apple Development 证书，但那不可分发）；未实现自动更新。
