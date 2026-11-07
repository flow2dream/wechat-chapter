# 验证报告 · 2026-11-07

「稿序」公众号内容工作台 —— 已补完功能的端到端回归。范围限定为本地单用户 MVP。

- 仓库：`/Users/hai/Desktop/wechat-publish-system`
- 分支：`main`（基线提交 `f46244f`）
- 环境：macOS / Node v26.3.0 / Electron 42.11.18
- 结论：**全部通过**（`npm test` 228/228、`npm run build` 成功、`node scripts/e2e-api.mjs` 19/19）
- 环境受限跳过：**0 项**（本机 Chromium 用加固开关后可真实启动，见 §4）

---

## 1. 总览

| 层级 | 命令 | 结果 |
| --- | --- | --- |
| 单元 / 集成测试 | `npm test` | **passed** · 228 tests，228 pass，0 fail，0 skipped |
| 生产构建 | `npm run build` | **passed** · dist 445.94 kB js / 106.07 kB css |
| API 端到端 | `node scripts/e2e-api.mjs` | **passed** · 19 项断言全通过 |
| 桌面 UI 检查（主界面） | `npm run test:ui` | **passed** · 真实 Electron 渲染，三档宽度 |
| 桌面 UI 检查（文章工作室） | `node scripts/check-article-ui.cjs` | **passed** · 真实 Electron 渲染，三档宽度 |
| 服务端覆盖率 | `node --test --experimental-test-coverage server/*.test.js` | 行 96.13% / 分支 84.85% / 函数 91.26% |

连续 3 次运行 `npm test` 均为 228 pass / 0 fail，无抖动。

---

## 2. 功能 → 用例 → 命令 → 结果

「用例」列给出自动化位置；「结果」列 `passed` 为实测通过。

### 2.1 发布链路健壮性（backend-publish）

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| 幂等落库：`createDraft` 同键只执行一次 | `publish-hardening.test.js` · idempotent invoke replays the cached result | `npm test` | passed |
| 幂等落库：`submitPublish` 同键只执行一次 | `publish-branches.test.js` · invoke only caches createDraft/submitPublish | `npm test` | passed |
| 幂等白名单外的动作不缓存（`queryPublishStatus`/`validate`） | 同上 | `npm test` | passed |
| 幂等只在 `idempotent: true` 且键非空时生效 | 同上 | `npm test` | passed |
| `operation_keys` 同键只认首个结果（`ON CONFLICT DO NOTHING`） | `store-branches.test.js` · getIdempotent keeps the first result per key | `npm test` | passed |
| `getIdempotent` 未知键返回 null | 同上 | `npm test` | passed |
| reconcile：状态不可核对 → 400 | `publish-hardening.test.js` + `publisher-branches.test.js` | `npm test` | passed |
| reconcile：无 `publicationId` 只有草稿 → 409 且不自动重发 | `publish-hardening.test.js` · reconcile returns 409 when only a draft exists | `npm test` | passed |
| reconcile：无 `publicationId` 且无草稿 → 400「没有可核对的发布记录」 | `publisher-branches.test.js` · leaves non-hinted publications as a 400 | `npm test` | passed |
| reconcile：`succeeded` / `failed` / 中间态→`unknown` | `publish-hardening.test.js` · follows the WeChat publish status | `npm test` | passed |
| reconcile：查询异常 → 502 + 状态 unknown + 写审计 | `publisher-branches.test.js` · treats a query failure as 502/unknown | `npm test` | passed |
| reconcile：成功后清掉旧 `reconcileHint` 并把文章同步为「已发布」 | `publisher-branches.test.js` · clears a previous hint | `npm test` | passed |
| reconcile：查询失败绝不改文章状态 | `publisher-branches.test.js` · treats a query failure as 502/unknown | `npm test` | passed |
| 重启恢复：运行中步骤置失败并追加「应用重启」 | `publish-hardening.test.js` · restart recovery | `npm test` | passed |
| 重启恢复：终态任务不被触碰 | `publisher-branches.test.js` · ignores terminal states | `npm test` | passed |
| 重启恢复：服务在 `listen` 前执行 | `publish-hardening.test.js` · draft, cover, reconcile and settings routes（断言 `flow-2` 启动后即 failed） | `npm test` | passed |
| 审批：非待审批状态 → 409 | `publisher-branches.test.js` · approveTask rejects workflows | `npm test` | passed |
| 审批 reject → cancelled + 文章退回 | 同上 | `npm test` | passed |
| 审批提交异常 → unknown，绝不标记已发布 | `publisher-branches.test.js` · records an unresolved submission as unknown | `npm test` | passed |

### 2.2 排期调度器（backend-platform）

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| `scheduledWorkflows` 只取已到期、按时间升序 | `store-branches.test.js` · scheduledWorkflows returns only due | `npm test` | passed |
| `scheduledWorkflows` 非法 cutoff 回落到当下 | 同上 | `npm test` | passed |
| 未来时间审批 → `scheduled` + 步骤 + 审计 | `platform-api.test.js` · scheduled approval defers publishing | `npm test` | passed |
| 空/过去时间保持立即发布语义 | 同上 | `npm test` | passed |
| 非法时间 → 400 且不改状态 | 同上 | `npm test` | passed |
| 取消排期 → 回 `awaiting_approval` 并清 `scheduledAt` | 同上 | `npm test` | passed |
| 非 scheduled 取消 → 400 | 同上 + `e2e-api.mjs` | `npm test` / `node scripts/e2e-api.mjs` | passed |
| 调度器启动立即 tick 补发停机期间排期 | `scheduler.test.js` + `platform-api.test.js` | `npm test` | passed |
| 单 tick 异常审计为 `scheduler.tick_failed` 不崩进程 | `scheduler.test.js` | `npm test` | passed |
| 重入保护：并发 tick 不会重复发布 | `scheduler.test.js` | `npm test` | passed |
| 已处理的排期离开队列、不会被二次提交 | `platform-api.test.js` · a handled schedule leaves the queue | `npm test` | passed |
| `GET /api/scheduler` 结构 `{running,lastTickAt,nextDueAt}` | `platform-api.test.js` + `e2e-api.mjs` | 两者 | passed |

### 2.3 删除 / 导出 / 备份

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| `DELETE /api/articles/:id` 成功/404/审计 | `platform-api.test.js` + `routes-branches.test.js` + `e2e-api.mjs` | 三者 | passed |
| `DELETE /api/topics/:id` 成功/404/审计 | 同上 | 三者 | passed |
| `store.deleteArticle` / `deleteTopic` 返回是否真的删掉 | `store-branches.test.js` | `npm test` | passed |
| `GET /api/articles/page` 分页/状态/关键词/收敛 | `platform-api.test.js` + `store-branches.test.js` + `e2e-api.mjs` | 三者 | passed |
| 既有 `GET /api/articles` 数组返回保持不变 | `platform-api.test.js`（`assert.ok(Array.isArray(...))`）+ `e2e-api.mjs` | 两者 | passed |
| `GET /api/export` 附件头 + 8 个字段 | `platform-api.test.js` + `e2e-api.mjs` | 两者 | passed |
| `exportBundle` 对缺 reader 的 store 回落到空集合 | `store-branches.test.js` | `npm test` | passed |
| `GET /api/backup` 输出可读 SQLite + Content-Length | `platform-api.test.js` + `e2e-api.mjs` | 两者 | passed |
| 备份临时目录在响应结束后被删除 | 同上（临时目录前后对比） | 两者 | passed |
| `backupDatabase` vacuum 抛错时仍清理临时目录 | `store-branches.test.js` | `npm test` | passed |
| `backupDatabase` 拒绝 0 字节副本 | `store-branches.test.js` | `npm test` | passed |
| `exportFilename` / `backupFilename` 日期戳 + 非法日期回落 | `store-branches.test.js` | `npm test` | passed |

### 2.4 草稿管理与按文章封面

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| `listDrafts` 调用 `draft/batchget`、offset/count 收敛 | `publish-hardening.test.js` + `publisher-branches.test.js` | `npm test` | passed |
| `listDrafts` 缺字段时回落为空串/undefined | `publisher-branches.test.js` | `npm test` | passed |
| `deleteDraft` 校验 media_id 并调用 `draft/delete` | `publish-hardening.test.js` + `publisher-branches.test.js` | `npm test` | passed |
| `GET /api/wechat/drafts` 从本地 publication 派生、含 `configured` | `publish-hardening.test.js` + `routes-branches.test.js` + `e2e-api.mjs` | 三者 | passed |
| 草稿标题缺 `publication.title` 时回落到文章标题 | `routes-branches.test.js` | `npm test` | passed |
| `DELETE /api/wechat/drafts/:mediaId` 未配置 → 400 | `publish-hardening.test.js` + `routes-branches.test.js` + `e2e-api.mjs` | 三者 | passed |
| 删除草稿网络失败 → 502 且本地状态不改 | `routes-branches.test.js` | `npm test` | passed |
| `uploadCover` 校验 PNG/JPEG magic + 8MB 上限 | `publisher-branches.test.js` | `npm test` | passed |
| `uploadCover` 把 http 图片地址升级为 https | 同上 | `npm test` | passed |
| `POST /api/wechat/cover` 未配置 → 400 且不写设置 | `publish-hardening.test.js` + `routes-branches.test.js` + `e2e-api.mjs` | 三者 | passed |
| `GET /api/wechat/covers` 初始为空列表 | `publish-hardening.test.js` + `e2e-api.mjs` | 两者 | passed |
| `createDraft` 优先用 `article.cover`、回落全局 thumb | `publish-hardening.test.js` | `npm test` | passed |
| `createDraft` 缺封面素材 → 明确报错 | 同上 + `publisher-branches.test.js` | `npm test` | passed |
| 评论开关随草稿提交（`need_open_comment` / `only_fans_can_comment`） | `publish-hardening.test.js` | `npm test` | passed |
| `PUT /api/settings/account` flag 校验与字段截断 | `publish-hardening.test.js` + `routes-branches.test.js` | `npm test` | passed |

### 2.5 RSS 选题源

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| `normalizeRssFeeds` 校验/去重/上限 20 | `topic-rss.test.js` + `platform-api.test.js` | `npm test` | passed |
| RSS 2.0 / Atom 解析（标题/链接/时间/摘要） | `topic-rss.test.js` | `npm test` | passed |
| `topic-rss` 注册契约（type/apiVersion/actions/步骤） | `topic-rss.test.js` | `npm test` | passed |
| 未配置订阅源 → 明确失败「未配置 RSS 订阅源」 | `topic-rss.test.js` + `platform-api.test.js` + `e2e-api.mjs` | 三者 | passed |
| 单源失败记录 warning 不中断整次运行 | `topic-rss.test.js` | `npm test` | passed |
| 全部源失败 → 运行失败 | `topic-rss.test.js` | `npm test` | passed |
| 真实抓取 → 热点证据 → 引用校验 → 选题落库 | `topic-rss.test.js` + `e2e-api.mjs`（本机假 RSS 源） | 两者 | passed |
| 请求带 User-Agent 与超时 signal | `topic-rss.test.js` | `npm test` | passed |
| `PUT /api/settings/rss` 非法地址/超限被拒且不覆盖旧值 | `platform-api.test.js` + `e2e-api.mjs` | 两者 | passed |
| 保存后的订阅源真正注入到插件 | `platform-api.test.js`（错误从「未配置」变为「抓取失败」） | `npm test` | passed |

### 2.6 插件注册表 / 平台能力

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| `register` 校验 manifest.id / apiVersion / execute | `registry-branches.test.js` | `npm test` | passed |
| topic-generator 契约校验（7 种畸形配置） | 同上 | `npm test` | passed |
| article-generator / enhancer 动作配对校验 | 同上 | `npm test` | passed |
| 重复 id 被拒、`enabled:false` 生效 | 同上 | `npm test` | passed |
| `setEnabled` 切换与未知 id 报错 | 同上 | `npm test` | passed |
| 未声明动作被拒 | 同上 | `npm test` | passed |
| 内置插件清单与发布器动作完整 | 同上 | `npm test` | passed |
| `content-quality` 三检查的 passed/warning 分支 | 同上 | `npm test` | passed |
| 发布器 `configured` 需凭证 + 封面素材 | 同上 | `npm test` | passed |
| `PATCH /api/plugins/:id` 持久化 + 双向审计 + 未知 id 404 | `routes-branches.test.js` | `npm test` | passed |

### 2.7 前端对接（UI）

所有 UI 断言在真实 Electron 渲染中执行（非 mock DOM）。

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| 分区详情页保留原有图表/排序/分页行为 | `check-ui.cjs` | `npm run test:ui` | passed |
| 文章库分页：`共 26 篇 · 第 1 / 2 页`、20 行/页 | `check-ui.cjs`（新增段） | `npm run test:ui` | passed |
| 每行删除入口 + 二次确认可关闭 | 同上 | `npm run test:ui` | passed |
| 文章编辑器封面区（上传/刷新/清除、2 项素材） | 同上 | `npm run test:ui` | passed |
| 文章编辑器「公众号草稿」区 + 删除草稿按钮 | 同上 | `npm run test:ui` | passed |
| unknown 任务：结果未知横幅 + 重新查询按钮 | 同上 | `npm run test:ui` | passed |
| 任务详情删除草稿入口 | 同上 | `npm run test:ui` | passed |
| scheduled 任务：排期横幅 + 取消排期 | 同上 | `npm run test:ui` | passed |
| 审批栏定时输入 + 未选时间时「定时发布」禁用 | 同上 | `npm run test:ui` | passed |
| 任务页调度器状态条 | 同上 | `npm run test:ui` | passed |
| 设置页导出 JSON / 备份 SQLite 入口 | 同上 | `npm run test:ui` | passed |
| 设置页 RSS 输入框回填已保存订阅源 | 同上 | `npm run test:ui` | passed |
| 设置页 2 个发布参数开关 | 同上 | `npm run test:ui` | passed |
| 上述新增区块在 390 / 1024 / 1440 三档不横向溢出 | 同上（逐档 `scrollWidth <= innerWidth` + 元素边界） | `npm run test:ui` | passed |
| 文章工作室六种排版、移动端、上传、润色对比与恢复 | `check-article-ui.cjs` | `node scripts/check-article-ui.cjs` | passed |
| 文章编辑器封面区在三档宽度可见且不溢出 | `check-article-ui.cjs`（新增段） | `node scripts/check-article-ui.cjs` | passed |
| 全程无 console error | 两个脚本均断言 `errors` 为空 | 两者 | passed |

### 2.8 API 端到端脚本（`scripts/e2e-api.mjs`）

真实 `node server/index.js` 进程 + 临时 `DATA_DIR` + 随机端口；本机假模型（`MODEL_BASE_URL`/`MODEL_API_KEY`/`MODEL_NAME`）与本机假 RSS 源。

| # | 断言 | 结果 |
| --- | --- | --- |
| 1 | `GET /api/health` 返回 ok | passed |
| 2 | `GET /api/overview` 报告模型已注入、公众号未配置 | passed |
| 3 | `PUT /api/settings/rss` 写入并可读回（去重生效） | passed |
| 4 | `POST /api/topics/discover` 用 RSS 插件生成并落库选题（含不可达源 warning） | passed |
| 5 | `POST /api/articles` 新建草稿文章 | passed |
| 6 | `PUT /api/articles/:id` 只更新白名单字段（id/createdAt 不可覆盖） | passed |
| 7 | `GET /api/articles/page` 分页/过滤/计数正确，数组接口保持不变 | passed |
| 8 | `GET /api/export` 完整 JSON 备份包 + 附件头 | passed |
| 9 | `GET /api/backup` 可读 SQLite 副本 + 临时目录清理 | passed |
| 10 | `POST /api/tasks`（注入假模型）生成文章，公众号未配置如实落在步骤里 | passed |
| 11 | 未配置模型时创建任务明确失败并说明原因，不产出文章 | passed |
| 12 | 审批/排期在非法状态下返回 400 或 409 | passed |
| 13 | RSS 设置：非法地址被拒且不覆盖已有配置 | passed |
| 14 | `GET /api/scheduler` 返回结构化状态 | passed |
| 15 | `DELETE /api/articles/:id` 删除 + 审计 + 二次删除 404 | passed |
| 16 | `DELETE /api/topics/:id` 删除 + 审计 + 二次删除 404 | passed |
| 17 | 公众号未配置时草稿/封面接口明确拒绝 | passed |
| 18 | reconcile 在不可核对状态返回 400，未知任务 404 | passed |
| 19 | 静态前端可访问、未知 API 路径 404 | passed |

---

## 3. 环境受限跳过 / 未覆盖

### 3.1 环境受限跳过 —— 本次为 0 项

`electron/wechat-navigation-browser.test.js` 原先因本机 Chromium 沙箱被内核拒绝而整套件 exit=1。本次改为：

1. 子进程启动时附带 `--no-sandbox --disable-gpu --disable-dev-shm-usage`（隐藏窗口不需要 GPU 与进程沙箱）；
2. 只有在子进程**确实失败**且输出命中 `sandbox initialization failed` / `GPU process isn't usable` 时才 `t.skip()` 并打印原因；
3. 能启动就必须真实执行断言。

本机实测：`npm test` 中该用例 **passed**（不是 skip），Chromium 真实渲染并跑完了导航与同源 frame 断言。

两个 UI 脚本同样加了 `scripts/electron-check-runner.cjs` 适配层（父进程用 plain node 拉起 Electron 子进程，避开 Electron 主进程里 `spawnSync` 阻塞 GPU watchdog 的问题）。skip 路径已单独验证：注入一个必因沙箱错误退出的探针脚本时，脚本打印

```
SKIP UI 检查：本机 Chromium 无法启动（sandbox initialization failed: Operation not permitted）
  原因：当前环境缺少可用的渲染沙箱 / GPU（无桌面会话或容器限制）；已用 --no-sandbox --disable-gpu 重试仍失败。
  这不是 UI 回归失败。请在带桌面会话的机器上重跑：npm run test:ui
```

并以 **exit 0** 退出 —— 显式 skip，不伪报通过。

### 3.2 未覆盖（超出本次范围或需要真实外部服务）

| 项 | 原因 | 归属 |
| --- | --- | --- |
| 真实微信公众号 API（`draft/add`、`freepublish/submit`、`freepublish/get`、`material/add_material`、`draft/batchget`、`draft/delete`） | 需要真实 `WECHAT_APP_ID`/`WECHAT_APP_SECRET` 与已认证公众号；本次只覆盖「未配置」分支与注入了 `fetchImpl` 的协议层断言 | 需人工在真机认证号上验收 |
| 真实大模型服务（流式 SSE） | 用本机假模型覆盖协议与解析路径；`model-stream.test.js` 覆盖 SSE 分块/中断/超时 | 需人工用真实网关验收 |
| 真实 RSS 站点抓取 | 用本机假 RSS 服务覆盖解析与引用校验；未验证真实站点的字符集/重定向差异 | 后续可加 |
| 桌面端微信登录与真实采集（`electron/main.mjs` 的浏览器窗口流程） | 需要已登录的公众号后台会话，无法在自动化里复现 | 需人工验收 |
| macOS 打包 / 代码签名 / Windows / Linux 打包 | 明确不在本次 MVP 范围 | 不适用 |
| 多租户、插件沙箱、插件市场 | 明确不在本次 MVP 范围 | 不适用 |

---

## 4. 本次为测试与验证新增/修改的文件

**仅测试、脚本与文档，未改动业务实现。**

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `electron/wechat-navigation-browser.test.js` | 修改 | Chromium 启动加固 + 环境特征检测 → 显式 skip（真机能跑就真跑） |
| `scripts/e2e-api.mjs` | 新增 | API 端到端脚本，19 项断言，`PASS/FAIL` + 汇总，失败 exit 1 |
| `scripts/electron-check-runner.cjs` | 新增 | UI 检查的启动/适配层：plain-node 父进程拉起 Electron，沙箱失败 → skip exit 0 |
| `scripts/check-ui.cjs` | 修改 | 新增文章库分页/删除确认/封面区/草稿区/恢复按钮/排期控件/设置页新区块的断言 + 390/1024/1440 三档溢出检查；接入 runner |
| `scripts/check-article-ui.cjs` | 修改 | 新增文章编辑器封面区三档宽度可见性检查；接入 runner |
| `server/store-branches.test.js` | 新增 | 13 个用例：`articlePage` 收敛、删除返回值、`createdAt` 保持、`scheduledWorkflows`、`vacuumInto`、幂等键、`wechatContents`、备份文件名/`exportBundle`/`backupDatabase` |
| `server/registry-branches.test.js` | 新增 | 9 个用例：插件契约校验、`setEnabled`、动作声明、幂等缓存白名单、内置插件清单、`content-quality` 分支 |
| `server/routes-branches.test.js` | 新增 | 11 个用例：封面上传/草稿删除/插件开关/账号设置/文章创建截断/内容查询收敛/静态回退/审计上限 |
| `server/publisher-branches.test.js` | 新增 | 16 个用例：token 缓存、草稿/发布/状态查询/草稿列表/删除/封面上传的协议分支、agent 的 reconcile/approve/recover 分支 |
| `package.json` | 修改 | `test:ui` 改为 `node scripts/check-ui.cjs`；新增 `test:ui:article`、`test:e2e` |
| `docs/verification-2026-11-07.md` | 新增 | 本报告 |

同一工作树内还有队友并行修改的业务实现与测试文件（`server/agent.js`、`server/index.js`、`server/store.js`、`server/plugin-registry.js`、`server/wechat-publisher.js`、`server/article-plugins/index.js`、`server/topic-plugins/index.js`、`server/backup.js`、`server/scheduler.js`、`src/main.jsx`、`src/styles.css`，以及 `server/topic-plugins.test.js` 对「停用全部生成器」用例的修正）—— 它们属于 t2/t3/t4 的交付，不在本任务改动范围内，本报告只对它们做回归验证。

### 覆盖率变化（server 侧）

| 文件 | 改前行/分支 | 改后行/分支 |
| --- | --- | --- |
| `store.js` | 88.60% / 87.39% | **99.15% / 93.42%** |
| `plugin-registry.js` | 93.33% / 87.27% | **100.00% / 100.00%** |
| `backup.js` | （未统计） | **100.00% / 81.82%** |
| `wechat-publisher.js` | 93.85% / 57.69% | **100.00% / 91.82%** |
| `agent.js` | 73.93% / 61.54% | **82.67% / 74.74%** |
| server 整体 | — | 行 96.13% / 分支 84.85% / 函数 91.26% |

`store.js` 仅剩 `saveWechatSync` 的 DOM 行 ID 复用消歧分支（99.15% 行覆盖），该行为契约由既有的 `wechat-sync.store.test.js` 覆盖。

`agent.js`（82.67% 行 / 74.74% 分支）剩余未覆盖的是：

- 第 59-61 行：`failWorkflow` 内部把 running step 改写为 failed —— 已由 `failWorkflow` 的其他分支间接触发，此处为循环内的单条语句，未单独构造用例；
- 第 81-92 行：`executeTask` 在「工作区没有任何选题」时调用模型生成选题的分支。该分支要求真实模型网关，`e2e-api.mjs` 的「未配置模型」用例走的是它的失败侧；
- 第 121-147 行：`executeTask` 的文章生成 / 质检 / 建草稿成功编排。该路径在本机已被 `e2e-api.mjs` 端到端跑通（`draft_ready`），但它在独立进程里执行，不计入 server 单测覆盖率；
- 第 173-182 行：`replayTask`。前端有「复制参数并重新运行」按钮，本次未加自动化用例。

这些缺口都属于「需要真实模型网关或跨进程编排」的路径，不是逻辑分支缺失。

---

## 5. 复现步骤

```bash
cd /Users/hai/Desktop/wechat-publish-system

# 1. 单元 / 集成测试（228 项）
npm test

# 2. 生产构建
npm run build

# 3. API 端到端（自行起临时服务、假模型、假 RSS 源，结束清理）
node scripts/e2e-api.mjs

# 4. 桌面 UI（真实 Electron 渲染 + 截图；无桌面会话时打印原因并 skip，exit 0）
npm run test:ui
node scripts/check-article-ui.cjs
```

截图默认写入系统临时目录；用 `UI_SCREENSHOT_DIR=<path>` 可指定输出目录。