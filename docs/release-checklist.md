# 发布清单（macOS 本地单用户 MVP）

> ⚠️ **本文档已过时，仅作历史留存。** 它描述的是旧版 **Electron 桌面版**打包流程（appId `cn.api.relaycore.wechat-publisher`、electron-builder、DMG 签名/公证）。当前 main 已不包含 Electron 桌面端代码与相关依赖，本文档里的命令、脚本（`build:desktop`、`dist:mac` 等）在当前仓库中不存在，**不要照此执行**。
>
> 当前实际在维护的移动端发布流程见 **[`android-release.md`](./android-release.md)**（Capacitor Android App：版本号、tag 规范、自动构建、自更新链路）。
>
> 本文件保留是因为其中记录的 Electron 经验（签名、公证、沙箱限制）在未来恢复桌面版时仍有参考价值；若确认不再做桌面版，可整体删除。

---

本文件记录「稿序」桌面版的打包、签名、公证与自动更新现状与待办。范围限定为 macOS 本地单用户 MVP：**不做** Windows / Linux 打包、**不做**多租户、插件沙箱与插件市场。

版本：`1.5.0`（`package.json` 的 `version` 与 `build.directories.output` 两处同步）。

当前发布产物：

- 应用目录：`release/v1.5.0/mac-arm64/稿序.app`
- 安装包：`release/v1.5.0/稿序-1.5.0-arm64-mac.dmg` / `.zip`

## 1. 打包

### 现有配置

| 项 | 值 |
| --- | --- |
| `build.appId` | `cn.api.relaycore.wechat-publisher` |
| `build.productName` | 稿序 |
| `build.asar` | `true` |
| `build.asarUnpack` | `server/**`（排除 `*.test.js`）、`dist/**`、`node_modules/**` |
| `build.files` | `dist/**`、`server/**`、`electron/**`、`package.json`、`node_modules/**`（均排除测试文件） |
| `build.mac.icon` | `assets/app.icns`（源脚本 `scripts/create-mac-icon.swift`） |
| `build.mac.target` | `dmg`、`zip` |
| `build.mac.category` | `public.app-category.productivity` |
| 输出目录 | `release/v1.5.0/` |

`asarUnpack` 与 `files` 都保留 `server/**`：服务端代码与 `node:sqlite` 原生模块必须在 asar 之外才能被 Node 子进程加载。测试文件通过 `!**/*.test.js` 排除，避免把用例打进安装包。

### 命令

```bash
npm run build:desktop   # vite build + electron-builder --mac dir → release/v1.5.0/mac-arm64/稿序.app
npm run dist:mac        # vite build + electron-builder --mac dmg zip → release/v1.5.0/*.dmg / *.zip
```

`--mac dir` 只产出可运行的 `.app` 目录，不打 DMG/ZIP，用于本地快速验证；`dist:mac` 才产出安装包与增量更新用的 blockmap。在本机受限沙箱内生成 ZIP 的可靠路径是 `--prepackaged <已产出的 .app> --mac zip`（不调用 hdiutil），输出目录用 `--config.directories.output=release/v1.5.0` 指定。

### 打包前检查

1. `npm test` 全绿（当前 459 条）。
2. `npm run build` 通过，`dist/` 为最新产物——`electron-builder` 直接拷 `dist/`，不会再跑一次 vite。
3. `node scripts/e2e-api.mjs` 全通过（42 项断言；真实 server 进程 + 临时 DATA_DIR，不联网）。
4. `package.json` 的 `version` 与 `build.directories.output` 版本号一致，`package-lock.json` 根 `version` 同步。
5. 桌面端凭据不写进仓库：`.env` 在 `.gitignore` 中，`data/`、`release/`、`dist/` 也已排除。
6. 启动验证须 `env -u ELECTRON_RUN_AS_NODE`，否则 Electron 二进制被当作 Node 执行而静默退出，产生「启动成功」的假阳性；成功判据是 `timeout` 返回 124（进程驻留）。判断命令成败时把输出重定向到文件后读 `$?`，管道接 `tail` / `head` 会吞掉退出码。

### 运行时数据位置

- 桌面版：Electron 用户数据目录下的 `data/publisher.sqlite`；升级版本沿用同一目录，不迁移、不清空。
- 开发服务：仓库根目录 `data/publisher.sqlite`，可用 `DATA_DIR` 覆盖。
- 模型与公众号密钥通过 Electron `safeStorage` 加密存在用户数据目录，renderer 读不到明文。

### 产物抽查

- `Contents/Resources/app.asar` + `app.asar.unpacked/server/`——`asarUnpack` 生效，服务端代码在 asar 之外，可被 Node 子进程加载。
- ZIP 内含 `_CodeSignature`；`codesign --verify --deep --strict` 以退出码 0 通过为准。
- `GET /api/health` 返回 `version`，应与 `package.json` 一致；验证打包产物时可用 `@electron/asar` 解出 app.asar 核对其中 `package.json` 的版本与服务端代码。
- 构建日志提示 `description is missed in the package.json` 与 `author is missed in the package.json`：不影响打包，正式发版前建议补 `description` / `author` / `build.mac.copyright`。
- 构建过程可能出现 `duplicate dependency references` 警告（`mime-types`、`debug`、`http-errors` 等），属于 npm 依赖树中的重复版本，electron-builder 已处理，不影响产物。

## 2. 签名

**现状：未配置 Developer ID 签名。** 可靠路径是 `CSC_IDENTITY_AUTO_DISCOVERY=false` 打包后补 ad-hoc 签名：

```bash
codesign --force --deep --sign - release/v1.5.0/mac-arm64/稿序.app
codesign --verify --deep --strict release/v1.5.0/mac-arm64/稿序.app
```

ad-hoc 签名产物 `TeamIdentifier=not set`，`Identifier=cn.api.relaycore.wechat-publisher`，只能本机运行，**不可分发**。

`--timestamp` 需要连接 Apple 时间戳服务器，离线或受限环境必失败，且会留下半签坏包（`codesign --verify` 返回 1）；因此先用 `CSC_IDENTITY_AUTO_DISCOVERY=false` 关闭自动发现，再统一补 ad-hoc 签名。

钥匙串里的 `Apple Development` 证书会被 electron-builder 自动发现并套用；该证书只用于本机开发调试。签名证书依赖构建机钥匙串：在 CI 或其他机器上构建时，要么显式配置证书，要么用 `CSC_IDENTITY_AUTO_DISCOVERY=false` 关闭自动发现以得到未签名产物。当前行为属于隐式依赖，需要在正式对外分发前显式化。

### 补齐签名要做的

1. 准备 Apple Developer Program 账号，导出 `Developer ID Application` 证书到钥匙串。
2. 显式配置 `build.mac.identity`（或用 `CSC_LINK` / `CSC_KEY_PASSWORD` 环境变量注入证书与密码，**不入仓库**）；CI 上用 `CSC_IDENTITY_AUTO_DISCOVERY=false` 明确跳过。
3. 打开 `build.mac.hardenedRuntime: true`，并补两份 entitlements：
   - `entitlements.mac.plist`：`com.apple.security.cs.allow-jit`（Chromium 需要）、`com.apple.security.cs.allow-unsigned-executable-memory`；
   - `entitlements.mac.inherit.plist`：同上，供子进程继承。
4. 在 `afterSign` 里接 `@electron/notarize`（该包已随 `app-builder-lib` 安装）。
5. 用 `spctl --assess --type execute -vv 稿序.app` 与 `codesign -dv --verbose=4` 验证。

## 3. 公证（notarization）

**现状：未做。** 没有 Apple ID / Team ID / App 专用密码凭据，`@electron/notarize` 无法生成提交参数。产物未提交 Apple 公证服务，未 staple 公证票据。

### 补齐公证要做的

在 `build.mac` 之外提供（**通过环境变量，不写进仓库**）：

| 变量 | 说明 |
| --- | --- |
| `APPLE_ID` | Apple 开发者账号邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | 该账号的 App 专用密码 |
| `APPLE_TEAM_ID` | 团队 ID |

流程：签名成功后 `xcrun notarytool submit <zip 或 dmg> --wait`，成功后 `xcrun stapler staple 稿序.app` 与 `xcrun stapler staple <安装包>`，再用 `spctl --assess` 与离线机器上的首次打开验证。

公证需要联网上传到 Apple，无法在离线环境或本机无凭据的情况下完成；**未公证的包不得对外分发**。

## 4. 自动更新

**现状：没有实现。** 主进程未引入 `electron-updater` 或 `autoUpdater`，没有 `build.publish` 配置，没有更新源（GitHub Releases / 自建静态服务器都没有）。`release/*.blockmap` 是 `dist:mac` 生成增量包的副产物，目前没有被任何更新逻辑消费。

### 补齐自动更新要做的

1. 选定更新源并加 `build.publish`（例如 `provider: github` 或 `provider: generic, url: ...`）。
2. 引入 `electron-updater`，在主进程启动后调用 `checkForUpdatesAndNotify()`，处理 `update-downloaded` 事件提示重启。
3. 更新检查必须**可关闭**（本地 MVP 默认不发网络请求），并在设置页说明。
4. 断网、更新源不可达、下载中断都要有可读提示，不能阻塞应用启动。

## 5. CI

`.github/workflows/ci.yml` 两个作业（`macos-latest` + Node 22）：

- `test`：`npm ci` → node:sqlite 可用性检查 → `npm test` → `npm run build` → `node scripts/e2e-api.mjs`，失败时上传 `dist/` 与 npm 日志。
- `ui-smoke`：`npm run build` 后跑三项 GUI 检查（统计/导航、图文创作、插件中心），失败时上传截图。

**CI 不打包、不签名、不公证**：这三个动作需要证书与 Apple 凭据，避免把密钥放进仓库或 fork 的 PR 构建里。

### Electron GUI 在 CI 上的处理

macOS runner 没有可靠的显示会话，Chromium 可能因进程沙箱或 GPU 被内核拒绝而直接 FATAL 退出。处理方式是**显式 skip，绝不伪报通过**：

- `scripts/electron-check-runner.cjs`：plain node 父进程用 `--no-sandbox --disable-gpu --disable-dev-shm-usage` 拉起 Electron 子进程；子进程退出码非 0 且输出命中 `sandbox initialization failed` / `GPU process isn't usable` 时，打印原因并 `exit 0`。
- 各 GUI 检查脚本同样只在子进程确实失败且输出命中环境特征时按 skip 处理；能启动就真跑。
- 因此能力强时 GUI 检查真跑，能力缺失时以 skip 语义退出。CI 不会因为环境限制把流水线判红，也不会因为「跳过了」而宣称界面通过。

## 6. 环境限制与已知坑

本节记录在本机受限沙箱内实测到的限制与结论，适用于 1.x 的发布流程。

- **DMG 无法在本机受限沙箱生成**：`hdiutil create` 一律返回「操作不被允许」，最小用例 `hdiutil create -size 5m -fs HFS+ -volname probe probe.dmg` 即复现，与 electron-builder、证书、网络都无关。要在本机产出 DMG，需在**有完整磁盘权限的终端**（非受限沙箱）里执行 `npm run dist:mac` 的 `--mac dmg` 部分。1.1.0 打包时已在完整权限会话中直接用 `hdiutil` 生成 DMG，`hdiutil verify` 通过（见 8.1）。
- **ZIP 可以生成**：ZIP 目标不调用 hdiutil。用 `--prepackaged <已产出的 .app> --mac zip` 可避开重新打包，产物落在 `release/v1.5.0/`。
- **`ELECTRON_BUILDER_CACHE` 部分生效**：`downloadBuilderToolset()`（7zip、dmgbuild）会读它且要求绝对路径（`path.parse(env).root` 非空才采用），指向工作区可写目录即可成功下载解压；但它对 Electron 二进制下载那条路径不生效。
- **Electron 二进制下载**：默认走 `@electron/get` 下载缓存，受限环境可能遇到 600 秒超时或 `~/Library/Caches/electron` 写入 EPERM；用 `--config.electronDist=node_modules/electron/dist` 直接使用本机已安装的 Electron 可绕开下载。`--config.electronDist` 是命令行临时覆盖；若要固化需写进 `build.electronDist` 或用 `ELECTRON_OVERRIDE_DIST_PATH`。

常见失败原因（供对照排查）：

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `app-builder binary not found` / `ENOENT ... app-builder` | `node_modules/app-builder-bin` 缺失（可选依赖未安装） | `npm install` 或 `npm ci` 重新安装；离线环境需先准备好缓存 |
| 下载 `electron-v42.*-darwin-arm64.zip` 超时 | 无网络或代理不可用；Electron 二进制未缓存 | 设置 `ELECTRON_MIRROR`（镜像可用），或用 `--config.electronDist=node_modules/electron/dist` 直接用本机已安装的 Electron |
| `EPERM: operation not permitted, mkdir '~/Library/Caches/electron'` | `@electron/get` 的缓存根固定在家目录，受限沙箱不可写 | 用 `--config.electronDist` 绕开下载；或在可写环境/打包机上构建 |
| `hdiutil: create failed - 操作不被允许` | 受限沙箱禁止创建磁盘映像 | 在非沙箱终端产出 DMG；ZIP 目标不受影响 |
| 产物被自动签名但不是 Developer ID | 钥匙串里有 `Apple Development` 证书，electron-builder 自动发现并套用 | 想得到未签名产物时设 `CSC_IDENTITY_AUTO_DISCOVERY=false`；正式发版需显式配置 Developer ID |

## 7. 待办汇总

- [ ] 配置 Developer ID 证书与 `hardenedRuntime` + entitlements（签名）
- [ ] 接入 `@electron/notarize` 并用 `stapler` 固定公证结果（公证）
- [ ] 选定更新源、引入 `electron-updater`、界面上可关闭（自动更新）
- [ ] Windows / Linux 打包（本版本明确不做）
- [ ] 多租户与登录权限、第三方插件沙箱、插件市场（本版本明确不做）
- [ ] 打包机预置 Electron 与 app-builder 缓存，避免依赖网络（工程化改进）
- [x] 在非沙箱终端产出 DMG（1.1.0 已用 `hdiutil` 生成并 `verify` 通过，见 8.1）
- [ ] 取得 Developer ID 后重签名并公证（当前 ad-hoc 签名产物不可分发）
- [ ] 补 `package.json` 的 `description` / `author` 与 `build.mac.copyright`

## 8. 1.0.0 首发验收结果

1.0.0 首发已按以下流程验收与发布：

1. `npm run build` 通过。
2. `npm test` 383 / 383 通过；`node scripts/e2e-api.mjs` 34 / 34 通过。
3. 三项 Electron GUI 检查通过（`npm run test:ui`、`npm run test:ui:article`、`npm run test:ui:plugins`）。
4. 已打包 `release/v1.0.0/mac-arm64/稿序.app`，补 ad-hoc 签名并通过 `codesign --verify --deep --strict`。
5. 已用 `--prepackaged` 产出 `release/v1.0.0-dist/稿序-1.0.0-arm64-mac.zip`，`unzip -t` 校验通过。
6. 已用 `@electron/asar` 解包 app.asar，核对其中 `package.json` 版本为 1.0.0，解包服务 `GET /api/health` 返回 `version: "1.0.0"`；打包应用短时驻留检查通过。
7. 提交 Git：commit 信息写明 1.0.0 与产物路径，确认不含 `release/`、`dist/`、`.cache/`、`.env`。

DMG 受限于本机沙箱无法生成，作为待办保留（见第 6、7 节）。

## 8.1 1.1.0 验收结果

1.1.0 在 1.0.0 基础上完成以下验收：

1. `npm version 1.1.0 --no-git-tag-version`，`package.json` 的 `build.directories.output` 改为 `release/v1.1.0`；`npm run build` 通过。
2. `npm test` 418 / 418 通过；`npm run test:e2e` 34 / 34 通过；`npm run test:ui`、`npm run test:ui:article`、`npm run test:ui:plugins` 全部 PASS。GUI 检查新增 4 条断言：仅草稿任务横幅、设置页发布模式选择存在、订阅号固定 `draft_only`、该选择被禁用。
3. electron-builder 下载 Electron 超时，改用本机 Electron：`npx electron-builder --mac dir --config.electronDist=node_modules/electron/dist --config.directories.output=release/v1.1.0`，产出 `release/v1.1.0/mac-arm64/稿序.app`，签名身份 `Apple Development: liuflow2dream@163.com (MVM7BV7U92)`，跳过公证；`codesign --verify --deep --strict` 通过。
4. ZIP 由 `npx electron-builder --prepackaged release/v1.1.0/mac-arm64/稿序.app --mac dmg zip --config.directories.output=release/v1.1.0` 生成，`unzip -t` 返回 `No errors detected`。
5. DMG 目标因 dmg-builder 工具下载超时失败，改用系统 `hdiutil` 从已签名的 `稿序.app` 加 `/Applications` 符号链接生成拖拽式镜像：`hdiutil create -volname "稿序 1.1.0" -srcfolder <staging> -ov -format UDZO`，`hdiutil verify` 返回 `checksum VALID`，产物 166 MB。
6. `Info.plist` 的 `CFBundleShortVersionString` / `CFBundleVersion` 均为 `1.1.0`，`CFBundleIdentifier` 为 `cn.api.relaycore.wechat-publisher`；app.asar 内 `package.json` version 1.1.0、main `electron/main.mjs`；app.asar.unpacked/server 含 `wechat-errors.js`、`publish-mode.js`、`mcp-*.js`，未打入 `*.test.js`。
7. 打包应用直接启动后持续驻留超过 1 小时，无崩溃输出；随后由任务管理器终止。`timeout 12` 无法按预期返回，因为 Electron 主进程忽略 SIGTERM，需用 `SIGKILL` 或图形界面退出。

产物 SHA-256：

- `稿序-1.1.0-arm64-mac.dmg`：`da4d02a24e77027a1ae1be1f01bd2f0f4631f8c87e246ae73c0c794604924f70`
- `稿序-1.1.0-arm64-mac.zip`：`07f2f59ee7faedf1c349d746d969268a8d245cbbaf05ce927bb1183aa2aa5c16`

## 9. 启动降级经验

`loadDesktopConfig()` 在 `safeStorage.isEncryptionAvailable()` 为假时降级处理：抽出具名函数 `mergeSavedDesktopConfig()`（`electron/desktop-config.mjs`），钥匙串不可用、无法解密、格式无效三种失败情形都只产生 `warning` 并继续启动，警告通过 `desktop:config:get` 的 `warning` 字段传到设置页顶部；另加 `encryptionAvailable` 字段，为 false 时提示「当前无法加密保存新凭据」。**保存**路径仍严格拒绝（不明文落盘）。换签名后旧配置解不开也走同一降级路径，应用可正常启动进入设置页。

## 8.2 1.5.0 验收结果

1.5.0 在 1.1.0 基础上新增导出与分发、AI 痕迹检测、热点趋势、字幕/讲稿导入，并完成以下验收：

1. `npm test` 459 / 459 通过；`node scripts/e2e-api.mjs` 42 / 42 通过；`npm run build` 通过。
2. 三项 Electron GUI 检查（`test:ui`、`test:ui:article`、`test:ui:plugins`）真实执行通过；`test:ui:article` 覆盖 AI 痕迹面板、导出三标签、字幕导入与热点趋势面板。
3. 产物：`release/v1.5.0/mac-arm64/稿序.app` 与 `release/v1.5.0-dist/稿序-1.5.0-arm64-mac.zip`（`--prepackaged` 产出），`codesign --verify --deep --strict` 退出码 0，`unzip -t` 无错误。签名身份为 ad-hoc（`TeamIdentifier=not set`），仅限本机运行。
4. `Info.plist` 的 `CFBundleShortVersionString` / `CFBundleVersion` 均为 `1.5.0`；`app.asar.unpacked/server` 含 `ai-trace.js`、`export-formats.js`、`hot-trends.js`、`transcript-import.js`，测试文件未打入。
5. 打包服务实测：`/api/health` 返回 `version: "1.5.0"`，`/api/export/platforms`、`/api/hots/trends` 与插件 `ai-trace-check` 均在产物内可用。
6. 版本号读取修复：打包后服务从 `app.asar.unpacked/server` 启动，`package.json` 在 `app.asar` 内读不到，原实现会让 `/api/health` 显示 `unknown`。现由主进程注入 `APP_VERSION=app.getVersion()`，服务优先读该值；`server/platform-api.test.js` 有专项用例。
7. 打包应用的整窗启动驻留检查在本机受限沙箱内无法完成：应用数据目录在 `~/Library/Application Support`，沙箱写权限仅限工作区，SQLite 报 `attempt to write a readonly database`。验证打包内服务时改用可写的 `DATA_DIR`，服务正常监听并返回 1.5.0。开发/生产服务（`npm run dev` / `npm start`）使用工作区 `data/`，不受此限制。
