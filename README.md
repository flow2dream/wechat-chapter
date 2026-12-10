# 稿序数据台 · 微信公众号文章数据

纯 Web 服务，不再依赖 Electron。前端是 React + Vite，后端是 Node + Express + SQLite，公众号采集由服务端 Playwright Chromium 完成。它把公众号后台的文章、阅读量、阅读人数、点赞、分享、收藏等指标采集到本机 SQLite，提供筛选、趋势、快照对比，并通过 MCP 让 Agent 读取数据、提交待审核文章，以及按需拉取写稿 Skill 与进化记忆。

写作、选题、发布链路已移除，保留「待审核」：MCP 提交的 Markdown 文章和选题说明先进入待审核队列，用户可以在页面直接改标题、摘要、正文、选题说明和封面，确认后才会写入公众号草稿箱；正式发布仍在公众号后台人工完成。采集和查询不需要模型密钥；写草稿需要公众号 AppID 与 AppSecret。

当前界面主要页面：

| 分组 | 页面 | 作用 |
| --- | --- | --- |
| 数据 | 数据概览 / 文章列表 / 待审核 / 数据采集 / 图片素材 | 指标、审核、采集与素材 |
| Agent | 写稿 Skills / 进化记忆 | 查看线上 Skill，以及近作复盘落盘内容 |
| 接入 | 扫码登录 / 设置与 MCP / 运行日志 | 登录公众号后台、凭据、迁移与 MCP 配置。整包更新不在网页上操作 |

## 架构

- **Web 前端**：Vite 构建，浏览器直接访问 3001。
- **数据 API**：Express，SQLite 使用 Node 内置 `node:sqlite`（需要 Node 22+）。
- **采集器**：Playwright 启动持久化 Chromium，打开公众号后台，二维码回传到网页，扫码后会话保存在 `DATA_DIR/wechat-browser-profile`。
- **写稿约定**：仓库内 `skills/`；Agent 经 MCP `wechat_get_skill` 按需读取，不必本机落盘完整包。
- **进化记忆**：落在 `DATA_DIR/article-evolution/`，供换机迁移与 MCP 复用。
- **MCP**：stdio 与 Streamable HTTP 两种传输；查询只读；投稿进入待审核；近作记忆可写入数据盘。

没有 Electron、没有桌面安装包，也不需要本机图形界面。

## 本地启动

```bash
npm install
npm run browser:install      # 安装 Playwright Chromium
npm run build
cp .env.example .env         # 按需修改监听地址与草稿接口
npm start                    # http://127.0.0.1:3001
```

开发模式：

```bash
npm run dev                  # API 3001 + Vite 5173
```

## 服务器部署

服务器需要 Node 22+，并能访问 `mp.weixin.qq.com`。首次部署要安装 Chromium 系统依赖：

```bash
npm ci
npx playwright install --with-deps chromium
npm run build
HOST=0.0.0.0 PORT=3001 DATA_DIR=/srv/wechat-data npm start
```

`DATA_DIR` 必须使用持久卷，里面同时保存 `publisher.sqlite`、`article-media`、`article-evolution` 和浏览器登录态。不要放在容器临时层或部署时会被清空的目录。

### Docker

```bash
docker build -t wechat-data-console .
docker run -d --name wechat-data \
  -p 127.0.0.1:3001:3001 \
  -v /srv/wechat-data:/data \
  --shm-size=1g \
  --env-file .env \
  -e HOST=0.0.0.0 -e PORT=3001 -e DATA_DIR=/data \
  wechat-data-console
```

生产可用仓库内 `docker-compose.prod.yml`，通过 `IMAGE_TAG` 固定镜像版本（例如 `2.1.52`），并把宿主机目录挂到容器 `/data` 与 `/deploy`。镜像基于 `node:22-bookworm`，安装 Chromium 与系统依赖，首次构建体积较大。`--shm-size=1g` 用于避免 Chromium 共享内存不足。

## 访问控制

**服务本身没有完整账号体系，不能直接暴露在公网。** 默认监听 `127.0.0.1`；远程使用时至少加一层 HTTPS 和访问认证。可以设置 `APP_PASSWORD`（或在设置页自定义）启用访问密码：浏览器进入登录页，不再弹系统账号框；MCP 仍使用 Basic Auth（用户名 `admin`）。访问密码在数据目录里只存 scrypt 哈希。登录令牌写在同一数据目录，服务更新后不用重新登录。连续 8 次密码错误会锁定约 15 分钟。也可以交给反向代理。Caddy 示例：

```caddyfile
wechat.example.com {
  basic_auth {
    admin $2a$14$替换为caddy hash-password生成的哈希
  }
  reverse_proxy 127.0.0.1:3001
}
```

设置 `APP_PASSWORD` 后，MCP HTTP 客户端也需要发送 `Authorization: Basic ...`；stdio 则把同一个头放进 `WECHAT_MCP_AUTH`。服务不会回显明文；设置页展示掩码预览，点击复制时弹出密码框以本地生成真实 Basic。也可以用 Nginx、Tailscale、VPN 或 SSH 隧道。登录态等同于公众号后台操作权限，泄露后对方可以读取文章数据并创建草稿。

服务器 IP 登录公众号后台可能触发微信风控。二维码能显示但扫码后无法进入后台时，先把服务放到住宅网络或常用登录环境的机器上验证，再迁移到服务器。

## 采集流程

1. 打开「扫码登录」，点击「打开登录页」。服务端 Chromium 会打开 `mp.weixin.qq.com`，二维码显示在网页中。
2. 用微信扫码并在手机上确认。登录成功后页面会自动更新，状态变为「已登录」。
3. 回到「数据采集」，确认内容类型与「最近 N 天」，点击「开始采集」或「更新数据」。
4. 采集在后台任务中执行，页面轮询进度；完成后列表自动刷新。
5. 「数据采集」页保留每次结果：发现、新增、更新、跳过条数与时间。

二维码过期时点「刷新二维码」重新生成。登录会话持久化在 `DATA_DIR`，服务重启后自动复用；点「退出登录」会删除浏览器配置目录。

「数据采集」里的**采集范围与定时**共用同一套「最近 N 天」配置：手动「更新数据」与定时任务都按该天数拉取（首次采集仍会拉全部历史）。默认最近 3 天（可用环境变量 `WECHAT_COLLECT_DAYS` 调整；`all` 表示不按天截断）。间隔支持 5 分钟到 7 天；保存后立即生效，写入本机设置，服务重启后继续使用。停留在「数据采集」页时，页面每 2.5 秒读取一次采集状态，自动显示当前阶段、页码、已发现与已保存数量，完成后给出提示。`WECHAT_COLLECT_INTERVAL_MINUTES` 只作为首次启动的默认值，页面保存过以后以页面值为准。

## 文件导入

「数据采集」页支持公众号后台导出的 CSV / XLSX。文件通过浏览器上传到后端，不需要桌面应用。

## 数据口径

- 阅读人数是**各篇文章人数相加，未跨文章去重**，不能当作账号去重 UV。
- 日数据只使用带统计日期的 `day:` 指标；累计数据是当天各篇最后一次累计读数之和，不是当天新增。
- 缺失指标保持为空，不补零、不推断。微信后台统计有更新延迟。
- 文章表只保存标题、作者、摘要、链接、发布时间与指标；不保存 Cookie、原始 HTML 或后台 token。登录 Cookie 只存在 `DATA_DIR/wechat-browser-profile`，不会写入 SQLite 或导出。链接会去掉 `chksm`、`token`、`scene` 等分享参数。

## 数据迁移

「设置与 MCP」→「数据迁移」用于换服务器或换机器：

- 导出包包含 `publisher.sqlite`、`article-media`、`article-evolution` 和 `manifest.json`，覆盖文章、指标、快照、采集记录、待审核、草稿记录、账号设置、运行日志、封面/正文图片，以及写稿近作记忆与复盘。
- 公众号 AppID/AppSecret 用 AES-256-GCM 保存在 `DATA_DIR/wechat-credentials.json`，权限 `0600`，不进入迁移包。解密密钥优先用环境变量 `APP_DATA_KEY`；未设置时写在 `DATA_DIR/.app-data-key`。
- 不包含公众号密钥、解密钥匙、访问密码、网页登录令牌、`DATA_DIR/wechat-browser-profile` 登录态、Chromium 配置，以及仓库内 `skills/`（Skill 随应用版本更新，Agent 经 MCP 读取线上约定）。
- 导入会覆盖当前 SQLite、文章素材与进化记忆；导入前自动备份到 `DATA_DIR/.migration-backups/<时间>`。旧版（v1）迁移包不含进化记忆时，导入后保留目标机现有 `article-evolution`。
- 导入在运行中的服务内完成，不需要重启；导入期间会暂停定时采集并关闭采集浏览器，完成后重新计时。
- 迁移包使用系统 `zip` / `unzip` 打包和解包；Docker 镜像已安装这两个工具，裸机部署需要自行安装。

## MCP 接入

MCP 读取本机数据 API，服务需要先运行。对外部署时把 `PUBLIC_BASE_URL` 设置为实际访问地址，界面会生成对应配置。

### Streamable HTTP

```json
{
  "mcpServers": {
    "wechat-data": {
      "type": "http",
      "url": "https://wechat.example.com/mcp"
    }
  }
}
```

### stdio

```json
{
  "mcpServers": {
    "wechat-data": {
      "command": "node",
      "args": ["/绝对路径/wechat-publish-system/server/mcp-stdio.js"],
      "env": { "WECHAT_MCP_API": "http://127.0.0.1:3001" }
    }
  }
}
```

### 工具

| 工具 | 用途 |
| --- | --- |
| `wechat_overview` | 文章数、指标汇总与覆盖率、最近采集、账号分布、趋势摘要 |
| `wechat_list_articles` | 分页查询文章；关键词、类型、最低阅读量筛选；按阅读/发布/采集时间排序 |
| `wechat_get_article` | 单篇全部指标、逐次快照与指标历史 |
| `wechat_top_articles` | 按阅读量取头部文章，可按最近 N 天过滤 |
| `wechat_trend` | 按天聚合的日数据与累计数据 |
| `wechat_list_sync_runs` | 最近采集记录 |
| `wechat_get_account` | 本地配置的账号名称、类型与定位 |
| `wechat_list_covers` / `wechat_upload_cover` | 列出 / 上传封面 |
| `wechat_upload_image` | 上传正文图片到本机素材库 |
| `wechat_list_skills` / `wechat_get_skill` | 列出 Skill；按需拉取 `SKILL.md` 或 references（写稿前先调用） |
| `wechat_list_rejected_feedback` | 最近拒稿原文与理由，供复盘 |
| `wechat_get_evolution_memory` | 读取近作快照、全局记忆、本轮复盘、最近 12 轮措辞观察，以及 `features` / `cohorts`（含 `featureCoverage`）/ `hypotheses`（含 `cohortEvidence`）/ `predictions`（含 `evaluation`）/ `aiSuggestions` / `predictionSummary` / `decisions` |
| `wechat_save_published_memory` | 近作快照写入 `article-evolution`，对照基准由服务端重算，并按 `note` 生成结构化特征与分组统计 |
| `wechat_save_evolution_analysis` | 本轮复盘覆盖写入；3 条措辞观察生成日志并只保留最近 12 轮 |
| `wechat_save_article_features` | 纠正单篇结构化特征：选题 / 角度 / 框架 / 开篇 / 结尾 / 标题句式 / 配图 / 强调 |
| `wechat_save_hypotheses` | 写入选题/框架假设台账，跨轮保留并按同 claim 合并 |
| `wechat_save_predictions` | 写前预测台账：登记预期 lift，发布后按 cohort 判定命中/未中 |
| `wechat_analyze_wording` | 提交前自检 AI 味：长句比例、过渡词、hedging、强调，返回 `aiSmell` 与修改清单 |
| `wechat_propose_standing_rule` | 提议一条全局记忆；证据充分（拒稿/连续出现 + 置信 ≥0.6）自动生效，否则待确认，人可在网页撤回 |
| `wechat_submit_draft` | 把文章提交到网页「待审核」，不直接写公众号草稿 |
| `wechat_upload_draft` | 旧工具名，兼容保留；行为改为提交待审核 |
| `wechat_list_submissions` / `wechat_get_submission` | 查看投稿列表 / 单篇全文 |
| `wechat_update_submission` / `wechat_delete_submission` | 修改或删除待审核/已拒绝投稿 |
| `wechat_list_drafts` | 已通过审核并写入公众号草稿箱的记录 |
| `wechat_publisher_status` | 公众号接口配置状态与封面是否就绪 |

查询工具只读。写操作限于：提交/修改/删除待审核投稿，把近作记忆写入数据盘，以及提议全局记忆（证据充分的由 AI 自动生效）。通过审核与写入草稿箱只能由用户在网页操作；全局记忆以 AI 自主提议并自动生效为主，用户只在不认可时在网页停用/删除（覆盖 AI 决策）。没有发布、群发、修改已发表文章或触发采集的 MCP 工具。

更完整的参数、返回字段与 Agent 使用示例见 [docs/mcp.md](docs/mcp.md)。

## HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 服务状态、版本与 MCP 地址 |
| GET | `/api/overview?days=30` | 数据总览 |
| GET | `/api/wechat/articles` | 文章列表：`q`、`pageType`、`sort`、`minReads`、`limit`、`offset` |
| GET | `/api/wechat/articles/:id` | 单篇详情与历史 |
| GET | `/api/wechat/trend?days=30` | 按天趋势，支持 `startDate`、`endDate` |
| GET | `/api/wechat/daily` | 原始按天数据 |
| GET | `/api/wechat/sync-runs?limit=50` | 采集记录 |
| POST | `/api/wechat/browser/open` | 启动 Chromium 并打开登录页 |
| POST | `/api/wechat/browser/reload` | 重新加载登录页、刷新二维码 |
| POST | `/api/wechat/browser/close` | 关闭 Chromium，保留登录态 |
| POST | `/api/wechat/browser/signout` | 删除浏览器配置目录并退出登录 |
| GET | `/api/wechat/browser/status` | 登录状态、采集任务进度、定时采集状态；`?ensure=1` 时未打开则自动启动会话并探测 |
| GET | `/api/wechat/browser/qr` | 当前登录二维码 PNG |
| GET | `/api/wechat/collect/schedule` | 定时采集开关、间隔、下次运行时间与最近结果 |
| PUT | `/api/wechat/collect/schedule` | 修改定时采集间隔，body：`intervalMinutes`（5–10080） |
| POST | `/api/wechat/collect` | 启动采集任务，body：`pageType`、`days` |
| POST | `/api/wechat/import?name=...&pageType=...&days=...` | 上传 CSV/XLSX，请求体为文件字节 |
| GET | `/api/media` | 本机图片素材列表 |
| POST | `/api/media` / `/api/media/import` | 上传 / 导入图片素材 |
| GET | `/api/settings/account` | 账号标签 |
| PUT | `/api/settings/account` | 保存账号名称、类型、定位（兼容旧接口） |
| GET | `/api/settings/wechat-credentials` | 公众号 AppID/AppSecret 配置状态 |
| POST | `/api/settings/wechat-credentials` | 保存公众号 AppID/AppSecret，只写入本机 |
| GET | `/api/export` | 导出数据 JSON |
| GET | `/api/backup` | 备份 SQLite |
| GET | `/api/migration/export` | 导出完整迁移包（SQLite + 素材 + 进化记忆） |
| POST | `/api/migration/import` | 导入迁移包，请求体为 zip 字节 |
| GET | `/api/logs` | 运行日志 |
| GET | `/api/wechat/publisher` | 公众号接口配置状态 |
| GET | `/api/wechat/covers` | 可用封面素材 |
| POST | `/api/wechat/cover` / `/api/wechat/covers/import` | 上传 / 导入封面 |
| GET | `/api/wechat/evolution` | 写稿进化记忆（含全局记忆、`cohorts`+`featureCoverage`、`hypotheses`、`predictions`、`aiSuggestions`、`predictionSummary`、`decisions`） |
| PUT | `/api/wechat/evolution/published-recent` | 覆盖近作快照 |
| PUT | `/api/wechat/evolution/analysis` | 写入本轮复盘，并生成最近 12 轮内的一节措辞观察 |
| PUT | `/api/wechat/evolution/predictions` | 写入/合并写前预测台账 |
| POST | `/api/wechat/evolution/predictions/:id/resolve` | 把一条预测标记为 `confirmed` / `missed` / `pending` |
| POST | `/api/wechat/evolution/wording-check` | 对正文做去 AI 味量化（纯统计，不落盘） |
| POST | `/api/wechat/evolution/standing-rules` | 新增一条全局记忆；`propose=true` 且证据充分时 AI 自动生效 |
| PATCH | `/api/wechat/evolution/standing-rules/:id` | 确认、停用或改写一条全局记忆（停用 AI 自动生效的规则会覆盖该 AI 决策） |
| DELETE | `/api/wechat/evolution/standing-rules/:id` | 删除一条全局记忆 |
| POST | `/api/wechat/evolution/decisions/:id/override` | 从「AI 决策」页一键撤回某条 AI 自主决策 |
| GET | `/api/skills` | Skill 列表 |
| GET | `/api/skills/:id` | Skill 元数据与文件列表 |
| GET | `/api/update` | 整包服务更新状态。网页控制台不再提供入口 |
| POST | `/api/update/check` | 检查远端服务版本 |
| POST | `/api/update/apply` | 整包更新（Docker / 部署目录），不会只换前端 |
| GET | `/download/android` | 下载最新正式 Release 里的完整 Android 安装包。半截文件不会下发。登录页和顶栏都指向这里。网站上没有 `/app` 页面 |
| GET | `/api/app-release` | 最近一次读到的正式 Release。界面在安装包里，服务器不托管 App 页面 |
| POST | `/api/app-release/check` | 读取 GitHub 最新正式 Release 的版本。有新版本时，App 打开 `/download/android` |
| GET | `/api/wechat/submissions?status=pending` | 待审核投稿列表与计数 |
| GET | `/api/wechat/submissions/:id` | 单篇投稿完整内容 |
| POST | `/api/wechat/submissions` | MCP/API 提交投稿 |
| PATCH | `/api/wechat/submissions/:id` | 修改待审核投稿 |
| POST | `/api/wechat/submissions/:id/approve` | 通过审核并写入公众号草稿箱 |
| POST | `/api/wechat/submissions/:id/reject` | 拒绝投稿，body：`note` |
| GET | `/api/wechat/drafts` | 已写入草稿箱的记录 |
| POST | `/api/wechat/drafts` | 创建公众号草稿 |
| DELETE | `/api/wechat/drafts/:mediaId` | 删除公众号草稿并标记本地记录 |
| POST | `/mcp` | MCP Streamable HTTP |

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址；公网部署改 `0.0.0.0` 并加认证 |
| `PORT` | `3001` | 服务端口 |
| `APP_PASSWORD` | 空 | 初始访问密码；浏览器用登录页，MCP 用 Basic Auth（`admin`）。也可在设置页修改。保存到数据目录后只留 scrypt 哈希 |
| `APP_DATA_KEY` | 空 | 凭据加密密钥，32 字节 base64 或 64 位十六进制。留空则自动生成 `DATA_DIR/.app-data-key`。设在环境变量后，只备份数据目录无法解密 AppSecret |
| `PUBLIC_BASE_URL` | 本机地址 | 对外地址，用于 MCP 配置展示 |
| `DATA_DIR` | `./data` | SQLite、素材、进化记忆与 Chromium 登录态目录 |
| `WECHAT_BROWSER_HEADLESS` | `true` | 本地调试可设 `false` |
| `WECHAT_COLLECT_INTERVAL_MINUTES` | `60` | 首次启动的默认采集间隔（分钟）；页面保存后以页面值为准，`0` 仅首次关闭 |
| `WECHAT_COLLECT_DAYS` | `3` | 定时自动更新只刷新最近 N 天发布的文章；`all` 表示不按天截断 |
| `WECHAT_COLLECT_LIMIT` | 空 | 定时采集最多保留最新 N 篇；默认不按篇数截断 |
| `WECHAT_COLLECT_PAGE_TYPE` | `published` | 定时采集页面：`published` / `drafts` / `analytics` |
| `WECHAT_COLLECT_RUN_ON_START` | `false` | 服务启动后是否立刻跑一次定时采集 |
| `WECHAT_BROWSER_PROBE_ON_START` | `true` | 服务启动后是否自动打开公众号后台并探测登录态；测试可设 `false` |
| `WECHAT_APP_ID` | 空 | 公众号 AppID 兜底值；设置页保存的值优先 |
| `WECHAT_APP_SECRET` | 空 | 公众号 AppSecret 兜底值；设置页保存的值优先 |
| `WECHAT_THUMB_MEDIA_ID` | 空 | 默认封面素材 ID；也可上传封面后自动保存 |
| `WECHAT_API_BASE` | 微信官方地址 | 测试时指向假微信 API |

## 目录

```text
server/
  index.js             数据 API、静态页面、采集与 MCP 路由
  wechat-browser.js    Playwright 持久化会话、扫码登录、采集任务
  collect-scheduler.js 定时采集调度、防重入与最近结果
  migration.js         迁移包导出/导入、校验与自动备份
  article-evolution.js 写稿近作记忆与复盘落盘
  skills.js            Skill 列表、按需读取与打包下载
  app-update.js        Docker / 部署目录一键更新（网页不再提供入口）
  app-frontend.js      读取 GitHub Release 里的 Android 安装包，不托管 App 页面
  wechat/              页面解析、导航、CSV、链接规范化、注入脚本
  draft-service.js     草稿校验、外链图片处理与上传
  wechat-data.js       文章/指标/趋势查询与统计口径
  mcp-tools.js         MCP 工具定义
  mcp-server.js        JSON-RPC 核心
  mcp-stdio.js         stdio 传输
  mcp-http.js          Streamable HTTP 传输
  store.js             SQLite 读写
  wechat-sync.js       采集载荷校验
skills/
  wechat-article/      线上写稿约定（经 MCP 拉取）
src/
  main.jsx             数据工作台
  WechatAnalytics.jsx  趋势分析
docs/
  mcp.md               MCP 参数与示例
Dockerfile
docker-compose.prod.yml
```

`docs/` 下与写作、选题、插件、发布相关的旧文档属于 1.x 历史资料，不再对应当前版本。

## 验证

```bash
npm test          # 数据聚合、API、MCP、采集器状态、投稿审核与草稿上传
npm run build     # 前端构建
```

测试覆盖指标取最新累计值、筛选/排序/分页、总览与趋势口径、单篇历史、HTTP MCP 调用、stdio 传输、CSV/XLSX 导入、采集器登录检测与任务失败状态，以及草稿参数校验、外链图片剥离、草稿上传/列表/删除，MCP 投稿 → 待审核 → 通过写入 / 拒绝不写入，以及迁移包含进化记忆的导入导出。

## 已知限制

- 公众号没有提供逐篇阅读量的公开 API，只能读取后台页面；微信改版后页面选择器需要同步更新。
- 服务端无头 Chromium 可能被微信风控拦截，尤其数据中心 IP；先在本机验证登录与采集。
- 二维码有时效，过期后需要手动刷新。
- 采集任务最长约 2 分钟；超时会在任务状态中报错，已完成批次不会回滚。
- 服务没有内置账号体系，公网部署必须放在反向代理认证之后。
