# 稿序 Electron 桌面端与公众号后台读取设计

**日期：** 2026-11-01  
**状态：** 待用户审阅  
**范围：** 将现有 React/Vite + Express/SQLite 应用封装为 Electron 桌面应用，并在应用内提供经用户登录的微信公众号后台读取入口。

## 1. 目标

- 用户可从独立的“公众号后台”页面进入微信公众号后台并通过官方二维码登录。
- 首次扫码后，后续打开后台页面自动复用独立持久化 session；会话失效、验证码或风控出现时由用户重新处理。
- 登录会话保存在独立的 Electron 持久化 session 中；登录、验证码或会话过期时由用户完成确认。
- 用户可触发一次只读同步，采集后台当前页面明确可见的文章信息和阅读指标，或导入公众号后台导出的数据文件。
- 采集值保存到本地 SQLite，并带有来源、抓取时间和账号标识；不覆盖 Agent 生成的文章正文。
- 现有选题、文章、任务、插件、审批和审计界面继续工作。
- Electron 主窗口正常启动和退出时，负责本地 API 的启动、就绪检查和关闭。

## 2. 非目标

- 不调用或逆向微信未公开接口，不绕过扫码、验证码、登录过期或权限限制。
- 不自动发布、编辑、删除公众号内容，也不自动操作公众号后台的高风险按钮。
- 不承诺微信后台本身未提供或尚未更新的实时指标。
- 不自动填充微信密码、不绕过验证码或风控，也不做 SaaS 多账号授权；“自动登录”仅指首次扫码后的本机持久会话复用。
- 不将公众号登录 Cookie、token 或页面原始 HTML 写入业务 SQLite、日志或 renderer localStorage。

## 3. 方案选择

### 推荐：Electron WebContentsView

Electron 主窗口继续加载现有 React 工作区；“公众号后台”作为受限的 `WebContentsView` 视图呈现在主窗口内容区域。微信页面使用独立的持久化 session partition。用户在该视图手动扫码，应用只在用户触发同步时读取当前页可见内容或由用户选择的导出文件。

它提供最连贯的登录和工作区体验，同时保留 React 页面与微信后台的安全边界。跨进程只传经过校验的文章/指标结构，不把 WebContents 对象、Cookie 或任意 JavaScript 能力暴露给 renderer。

### 备选：受控 Chromium 侧车

沿用浏览器自动化启动独立 Chrome/Chromium 配置目录，主应用显示连接状态并从本地 bridge 获取结构化结果。隔离清晰、启动改造较小，但登录浏览器与内容工作台是两个窗口，操作体验不如嵌入视图。

### 不采用：iframe

公众号后台可能拒绝被 iframe 加载；即便页面能显示，跨域同源策略也不允许工作区读取页面 DOM，不能满足“登录后读取可见数据”的目标。

## 4. 组件与边界

```text
Electron Main
  ├─ App lifecycle / window / secure navigation policy
  ├─ Local API process lifecycle and health check
  ├─ WeChat WebContentsView (isolated persistent session)
  └─ Narrow IPC: open/close/login-state/read-visible-page/import-export
       ├─ Renderer: existing React workspace + WeChat content view
       └─ Express API: existing business APIs + validated sync endpoint
            └─ SQLite: existing entities + wechat content snapshots
```

- **Electron Main：** 创建主窗口、受限微信视图、IPC 白名单；拦截非允许导航并交由系统浏览器处理；启停本地 API。
- **Renderer：** 展示现有工作区、微信登录视图、登录状态、同步操作、同步结果和数据来源时间；不接触 session 凭据。
- **Local API：** 继续承载现有 Agent 与业务逻辑；只监听 loopback 地址，使用动态本地端口和一次性进程间令牌。
- **WeChat Reader：** 对允许的微信公众号后台页面执行只读 DOM 提取；DOM 选择器集中维护并带版本/页面类型；无法识别时要求用户使用官方导出，不尝试调用页面内部 API。
- **SQLite：** 新增独立的公众号采集快照实体，和 Agent 文章实体分开。

## 5. 登录与采集流程

1. Electron 启动时创建隔离的持久化 session，renderer 不获得 Node 权限。
2. 用户打开独立的“公众号后台”页面，主进程只允许微信官方后台域名导航；首次登录二维码由用户本人扫描。
3. 登录完成后，UI 显示已登录状态；后续进入该页面时复用持久化 session。session 只由 Electron 管理，退出登录由用户显式触发。
4. 用户切换到“公众号内容”页面查看采集结果，或返回后台页打开已发表内容/数据分析页面后开始同步。
5. 主进程在当前 WebContentsView 执行只读提取，验证页面来源、字段类型和长度后，仅通过窄 IPC 发送结构化条目。
6. Express 校验本地进程令牌和 payload，将文章标识、标题、链接、指标、指标口径、页面来源与 `capturedAt` upsert 到 SQLite。
7. UI 展示最近同步时间、成功/跳过/失败数量和每项数据来源。重复同步按公众号文章 ID/链接和指标日期去重。
8. 如果后台提供官方 CSV/XLSX 导出，提供本地导入通道；导入文件由用户选择，解析结果进入同一校验/upsert 流程。

采集页面按实际后台能力逐步支持。数据分析页与文章底部展示的计数可能采用不同口径；每条指标必须记录来源页面、指标名称、统计日期（若有）和采集时间，不把它们合并成一个无来源的“阅读量”。

## 6. 安全要求

- `nodeIntegration: false`、`contextIsolation: true`、renderer sandbox 开启。
- 微信页面放在独立 session partition，不与应用 renderer 共享 cookie、storage 或权限。
- 不将 AppSecret 或微信 session 数据注入 renderer。
- 主进程 IPC 使用固定方法、参数 schema 和来源校验；不得暴露通用 `executeJavaScript` 或任意 IPC 通道给 renderer。
- 只允许微信后台必要域名；外部链接交由系统浏览器；禁止未经确认的文件上传和发布操作。
- 本地 API 仅监听 `127.0.0.1`；端口动态分配；IPC bridge 校验随机进程令牌。
- 页面提取只读取可见 DOM 字段；不记录完整 DOM、Cookie、二维码或个人敏感数据。
- SQLite 新表保存最小必要的文章元数据和指标，不保存登录凭据。

## 7. 服务生命周期与构建

- 开发模式继续使用 Vite dev server，并由 Electron 连接本地 API。
- 桌面生产模式由 Electron 启动本地 API，在健康检查通过后加载由 Vite 构建的 UI；API 退出或异常时展示可操作错误。
- 应用数据目录迁移到 `app.getPath('userData')` 下；现有 `DATA_DIR` 机制继续支持开发和测试。
- 包装配置将 Electron 主进程、预加载脚本、服务端代码和 renderer 构建产物纳入安装包；禁止把 `.env`、数据库或测试用户数据打入安装包。
- 首阶段验证 macOS 开发运行和打包；其他平台的安装包配置在基础桌面流程稳定后扩展。

## 8. 失败处理

- 登录失效：停止同步并显示需要重新扫码，不自动刷新或重放用户凭据。
- 页面结构变化：提取器返回“页面格式变化/未识别”，不猜测字段、不写入部分错误数据；允许用户导入后台导出文件。
- 数据为空：区分“页面没有记录”“页面未加载完成”“选择的日期范围无数据”。
- API 不可用：主窗口保留工作区错误页，提供重试/退出，不静默打开不安全的外网 API。
- 重复同步：幂等更新原记录并追加同步运行记录；保留先前快照以供比较。
- 指标不可得或延迟：显示“暂无统计/最近更新时间”，不显示为 0，也不推断为实时。

## 9. 验收标准

- Electron 可启动现有工作区，旧 Web 开发模式和 npm test/build 仍可使用。
- 微信后台通过隔离视图打开，用户扫码后页面会话在应用重启后按浏览器 session 行为保留。
- 非微信来源不能进入嵌入视图；renderer 无 Node.js、Cookie 或任意主进程调用能力。
- 可从一个明确支持的后台页面读取可见文章/指标，保存来源和采集时间；同一页重复同步不产生重复条目。
- 页面结构不匹配时给出错误且数据库不写入错误记录。
- 可导入一份用户手动从微信后台导出的文件，并得到同格式结构化条目。
- 正式发布、登录凭据保存、外部 API 写操作均不会被同步流程触发。

## 10. 待实现的阶段

1. Electron 壳、服务启停、安全 IPC、userData 存储和打包脚本。
2. 内嵌公众号后台登录视图与登录态展示。
3. 单一后台页面的只读 DOM 提取器和本地快照持久化。
4. 后台导出文件导入、采集记录 UI、增量同步和页面选择器兼容性测试。
