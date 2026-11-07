# 发布清单（macOS 本地单用户 MVP）

本文件记录「稿序」桌面版的打包、签名、公证与自动更新现状与待办。范围限定为 macOS 本地单用户 MVP：**不做** Windows / Linux 打包、**不做**多租户、插件沙箱与插件市场。

版本：`0.2.18`（`package.json` 的 `version` 与 `build.directories.output` 两处同步）。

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
| 输出目录 | `release/v0.2.18/` |

`asarUnpack` 与 `files` 都保留 `server/**`：服务端代码与 `node:sqlite` 原生模块必须在 asar 之外才能被 Node 子进程加载。测试文件通过 `!**/*.test.js` 排除，避免把用例打进安装包。

### 命令

```bash
npm run build:desktop   # vite build + electron-builder --mac dir → release/v0.2.18/mac-arm64/稿序.app
npm run dist:mac        # vite build + electron-builder --mac dmg zip → release/v0.2.18/*.dmg / *.zip
```

`--mac dir` 只产出可运行的 `.app` 目录，不打 DMG/ZIP，用于本地快速验证；`dist:mac` 才产出可分发的安装包与增量更新用的 blockmap。

### 打包前检查

1. `npm test` 全绿（当前 249 条）。
2. `npm run build` 通过，`dist/` 为最新产物——`electron-builder` 直接拷 `dist/`，不会再跑一次 vite。
3. `node scripts/e2e-api.mjs` 全通过（真实 server 进程 + 临时 DATA_DIR，不联网）。
4. `package.json` 的 `version` 与 `build.directories.output` 版本号一致，`package-lock.json` 根 `version` 同步。
5. 桌面端凭据不写进仓库：`.env` 在 `.gitignore` 中，`data/`、`release/`、`dist/` 也已排除。

### 运行时数据位置

- 桌面版：Electron 用户数据目录下的 `data/publisher.sqlite`；升级版本沿用同一目录，不迁移、不清空。
- 开发服务：仓库根目录 `data/publisher.sqlite`，可用 `DATA_DIR` 覆盖。
- 模型与公众号密钥通过 Electron `safeStorage` 加密存在用户数据目录，renderer 读不到明文。

## 2. 签名

**现状：未配置 Developer ID 签名；electron-builder 自动套用了本机钥匙串里的 `Apple Development` 证书。**

`package.json` 的 `build.mac` 中没有 `identity`、`hardenedRuntime`、`entitlements`、`entitlementsInherit`。但 electron-builder 默认会自动发现本机钥匙串中的签名证书，本次构建日志显示：

```
• signing  file=release/v0.2.17/mac-arm64/稿序.app platform=darwin type=distribution
  identityName=Apple Development: liuflow2dream@163.com (MVM7BV7U92) identityHash=C031F7FE9707BB338F8162E17C2A80C672001EAD
  provisioningProfile=none
```

`codesign -dv --verbose=2` 实测结果：

```
Identifier=cn.api.relaycore.wechat-publisher
Format=app bundle with Mach-O thin (arm64)
CodeDirectory ... flags=0x10000(runtime) hashes=3+7 location=embedded
Authority=Apple Development: liuflow2dream@163.com (MVM7BV7U92)
Authority=Apple Worldwide Developer Relations Certification Authority
Authority=Apple Root CA
TeamIdentifier=794SB682BZ
```

`codesign --verify --deep` 通过（`valid on disk` + `satisfies its Designated Requirement`）。

但这**不等于可分发**：

- `Apple Development` 证书只用于本机开发调试，不能用于对外分发；
- 没有 `Developer ID Application` 证书，Gatekeeper 在其他机器上仍会拦截；
- 未做公证，`spctl --assess` 不会通过。

另外，签名证书依赖构建机钥匙串：在 CI 或其他机器上构建时，要么显式配置证书，要么用 `CSC_IDENTITY_AUTO_DISCOVERY=false` 关闭自动发现以得到未签名产物。当前行为是「本机有证书就签、没有就不签」，属于隐式依赖，需要在正式发版前显式化。

### 补齐签名要做的

1. 准备 Apple Developer Program 账号，导出 `Developer ID Application` 证书到钥匙串。
2. 显式配置 `build.mac.identity`（或用 `CSC_LINK` / `CSC_KEY_PASSWORD` 环境变量注入证书与密码，**不入仓库**）；CI 上用 `CSC_IDENTITY_AUTO_DISCOVERY=false` 明确跳过。
3. 打开 `build.mac.hardenedRuntime: true`，并补两份 entitlements：
   - `entitlements.mac.plist`：`com.apple.security.cs.allow-jit`（Chromium 需要）、`com.apple.security.cs.allow-unsigned-executable-memory`；
   - `entitlements.mac.inherit.plist`：同上，供子进程继承。
4. 在 `afterSign` 里接 `@electron/notarize`（该包已在 `node_modules/@electron/notarize` 中，随 `app-builder-lib` 安装）。
5. 用 `spctl --assess --type execute -vv 稿序.app` 与 `codesign -dv --verbose=4` 验证。

## 3. 公证（notarization）

**现状：未做。** 本次构建日志明确跳过：

```
• skipped macOS notarization  reason=`notarize` options were unable to be generated
```

原因是没有 Apple ID / Team ID / App 专用密码凭据，`@electron/notarize` 无法生成提交参数。产物未提交 Apple 公证服务，未 staple 公证票据。

### 补齐公证要做的

在 `build.mac` 之外提供（**通过环境变量，不写进仓库**）：

| 变量 | 说明 |
| --- | --- |
| `APPLE_ID` | Apple 开发者账号邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | 该账号的 App 专用密码 |
| `APPLE_TEAM_ID` | 团队 ID |

流程：签名成功后 `xcrun notarytool submit 稿序-0.2.17-arm64.dmg --wait`，成功后 `xcrun stapler staple 稿序.app` 与 `xcrun stapler staple 稿序-0.2.17-arm64.dmg`，再用 `spctl --assess` 与离线机器上的首次打开验证。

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
- `ui-smoke`：`npm run build` 后跑 `npm run test:ui` 与 `npm run test:ui:article`，失败时上传截图。

**CI 不打包、不签名、不公证**：这三个动作需要证书与 Apple 凭据，本版本不做，避免把密钥放进仓库或 fork 的 PR 构建里。

### Electron GUI 在 CI 上的处理

macOS runner 没有可靠的显示会话，Chromium 可能因进程沙箱或 GPU 被内核拒绝而直接 FATAL 退出。处理方式是**显式 skip，绝不伪报通过**：

- `scripts/electron-check-runner.cjs`：plain node 父进程用 `--no-sandbox --disable-gpu --disable-dev-shm-usage` 拉起 Electron 子进程；子进程退出码非 0 且输出命中 `sandbox initialization failed` / `GPU process isn't usable` 时，打印原因并 `exit 0`。
- `electron/wechat-navigation-browser.test.js`：同样只在子进程确实失败且输出命中环境特征时 `t.skip()`；能启动就真跑。
- 因此能力强时 GUI 检查真跑，能力缺失时以 skip 语义退出。CI 不会因为环境限制把流水线判红，也不会因为「跳过了」而宣称界面通过。

## 6. 环境限制

本节记录本次发布验证（0.2.17）在本机实测到的限制与结论。

- **打包命令**：`npm run build:desktop`（等价 `npm run build && electron-builder --mac dir`）。
- **实际结果**：第一次因 Electron 二进制下载超时失败（600s）；改用镜像后下载成功但缓存目录 EPERM；最终用 `--config.electronDist=node_modules/electron/dist` 成功产出 `release/v0.2.17/mac-arm64/稿序.app`（344 MB，arm64）。详见「本次实测」。
- **未生成新安装包**：`build:desktop` 是 `--mac dir`，只产出 `.app` 目录，**没有生成 DMG/ZIP 安装包**；需要安装包要另行运行 `npm run dist:mac`（本任务未执行）。
- **不得声称已打包成功**：只有 `release/v0.2.17/mac-arm64/稿序.app` 真实存在且能启动时，才能说「已生成 .app」；只有 `release/v0.2.17/*.dmg` 存在时，才能说「已生成安装包」。本次属于前者，不属于后者。

常见失败原因（供对照排查）：

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `app-builder binary not found` / `ENOENT ... app-builder` | `node_modules/app-builder-bin` 缺失（可选依赖未安装） | `npm install` 或 `npm ci` 重新安装；离线环境需先准备好缓存 |
| 下载 `electron-v42.*-darwin-arm64.zip` 超时 | 无网络或代理不可用；Electron 二进制未缓存 | 设置 `ELECTRON_MIRROR`（镜像可用），或用 `--config.electronDist=node_modules/electron/dist` 直接用本机已安装的 Electron |
| `EPERM: operation not permitted, mkdir '~/Library/Caches/electron'` | `@electron/get` 的缓存根固定在家目录，受限沙箱不可写 | 用 `--config.electronDist` 绕开下载；或在可写环境/打包机上构建 |
| `hdiutil: create failed - Resource busy` | 已有挂载的 DMG 或磁盘映像残留 | `hdiutil info` 找到并 `hdiutil detach` 后重试（`--mac dir` 不受影响） |
| 产物被自动签名但不是 Developer ID | 钥匙串里有 `Apple Development` 证书，electron-builder 自动发现并套用 | 想得到未签名产物时设 `CSC_IDENTITY_AUTO_DISCOVERY=false`；正式发版需显式配置 Developer ID |

### 本次实测（0.2.17）

| 项 | 结果 |
| --- | --- |
| `npm run build`（vite） | **通过**。`dist/index.html` 0.47 kB、`dist/assets/index-CsDLwDVa.css` 106.07 kB、`dist/assets/index-DFMGozWQ.js` 445.94 kB（gzip 137.34 kB） |
| `npm test` | **通过**，228/228（228 pass / 0 fail / 0 skipped） |
| `node scripts/e2e-api.mjs` | **通过**，19/19 |
| `npm run build:desktop` | **第一次失败**，见下「失败 1」与「失败 2」；**改用 `--config.electronDist` 后成功** |
| 是否生成新产物 | **已生成**：`release/v0.2.17/mac-arm64/稿序.app`（344 MB，arm64），`CFBundleShortVersionString=0.2.17`、`CFBundleIdentifier=cn.api.relaycore.wechat-publisher` |
| 是否生成 DMG/ZIP 安装包 | **未生成**。`build:desktop` 是 `--mac dir`，只产出 `.app`；需要安装包要另外跑 `npm run dist:mac`（本任务未执行） |
| 签名 | electron-builder 自动套用本机 `Apple Development` 证书，`codesign --verify --deep` 通过；**不是 Developer ID，不可分发** |
| 公证 | **跳过**，日志 `skipped macOS notarization reason=notarize options were unable to be generated` |

#### 失败 1：默认走网络下载 Electron 二进制，600 秒超时

```
• packaging  platform=darwin arch=arm64 electron=42.11.18 appOutDir=release/v0.2.17/mac-arm64
• downloaded  label=electron progress=100%
⨯ Timeout awaiting 'request' for 600000ms  failedTask=build
  stackTrace=RequestError: Timeout awaiting 'request' for 600000ms
    at ClientRequest.<anonymous> (.../node_modules/got/dist/source/core/index.js:970:65)
```

electron-builder 26.x 不读本机 `node_modules/electron/dist`，而是走自己的 `@electron/get` 下载缓存；本机 `~/Library/Caches/electron` 不存在且默认源在 600 秒内没有完成请求。

#### 失败 2：下载缓存目录不可写（EPERM）

改用镜像 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 后下载成功，但写缓存时被拒：

```
• downloaded  label=electron progress=100%
⨯ EPERM: operation not permitted, mkdir '/Users/hai/Library/Caches/electron'  failedTask=build
```

`app-builder-lib/out/util/electronGet.js` 的 `getCacheDirectory()` 在 macOS 上硬编码 `~/Library/Caches/electron-builder`（`@electron/get` 的 `Cache` 又用 `env-paths('electron')` 得到 `~/Library/Caches/electron`）；`ELECTRON_BUILDER_CACHE` 只在 `allowEnvVarOverride: true` 时生效，而下载 Electron 的那条路径没有传该选项，所以设了也没用。当前会话的文件沙箱只允许写工作区与部分临时目录，家目录缓存不可写。

#### 成功路径

```bash
npx electron-builder --mac dir --config.electronDist=node_modules/electron/dist
```

日志关键行：

```
• using custom unpacked Electron distribution  electronDist=node_modules/electron/dist
• copying unpacked Electron  source=.../node_modules/electron/dist/Electron.app  destination=.../release/v0.2.17/mac-arm64/Electron.app
• signing  file=release/v0.2.17/mac-arm64/稿序.app platform=darwin type=distribution
  identityName=Apple Development: liuflow2dream@163.com (MVM7BV7U92)
• skipped macOS notarization  reason=`notarize` options were unable to be generated
```

结论：**打包链路本身可用**，卡点是「必须联网下载 Electron 二进制」与「缓存目录不可写」。工程化建议是把 `electronDist` 指向本机已安装的 Electron，或在打包机预置 `~/Library/Caches/electron` / 设置可写的 `ELECTRON_BUILDER_CACHE`（需 `allowEnvVarOverride` 生效的路径）。

注意：`--config.electronDist` 是**命令行临时覆盖**，没有写进 `package.json`，因此 `npm run build:desktop` 在干净环境仍会尝试联网下载。若要固化，需要改 `build.electronDist` 或用 `ELECTRON_OVERRIDE_DIST_PATH`。

#### 产物内容抽查

- `Contents/Resources/app.asar` + `app.asar.unpacked/server/`（含 `agent.js`、`article-media.js`、`article-pipeline.js`、`article-plugins/`、`article-renderer.js`、`article-styles.js`、`backup.js`、`domain.js` 等）——`asarUnpack` 生效，服务端代码在 asar 之外，可被 Node 子进程加载。
- `Contents/Resources/icon.icns` 存在。
- 打包过程日志提示 `description is missed in the package.json` 与 `author is missed in the package.json`：不影响打包，但会让 DMG 元信息与 `appId` 之外的信息缺失，正式发版前建议补 `description` / `author` / `build.mac.copyright`。
- 构建过程中还出现 `duplicate dependency references` 警告（`mime-types`、`debug`、`http-errors` 等），属于 npm 依赖树中的重复版本，electron-builder 已处理，不影响产物。

## 7. 待办汇总

- [ ] 配置 Developer ID 证书与 `hardenedRuntime` + entitlements（签名）
- [ ] 接入 `@electron/notarize` 并用 `stapler` 固定公证结果（公证）
- [ ] 选定更新源、引入 `electron-updater`、界面上可关闭（自动更新）
- [ ] Windows / Linux 打包（本版本明确不做）
- [ ] 多租户与登录权限、第三方插件沙箱、插件市场（本版本明确不做）
- [ ] 打包机预置 Electron 与 app-builder 缓存，避免依赖网络（工程化改进）
- [ ] 在非沙箱终端产出 DMG（`hdiutil` 在受限会话被禁，ZIP 已可用）
- [ ] 取得 Developer ID 后重签名并公证（当前仅 Apple Development，产物不可分发）
## 8. 本次实测（0.2.18）

结论先行：`.app` 与 **ZIP 已产出并可用**；**DMG 无法在当前环境生成**（`hdiutil` 被禁）；签名仍为 ad-hoc，不可分发。

| 项 | 结果 |
| --- | --- |
| `npm test` | **通过**，249/249（0 fail / 0 skipped） |
| `npm run build` | **通过**，`dist/assets/index-CnlodG0K.js` 453.69 kB、`index-6M7nmXZ3.css` 109.56 kB |
| `.app` | **已生成** `release/v0.2.18/mac-arm64/稿序.app`（355 MB，arm64，`CFBundleShortVersionString=0.2.18`） |
| ZIP | **已生成并校验** `release/v0.2.18-dist/稿序-0.2.18-arm64-mac.zip`（119 MB，5390 文件，含 `_CodeSignature`） |
| DMG | **未生成**，`dmgbuild` 内 `hdiutil create` 被拒（见下） |
| 签名 | ad-hoc（`codesign --force --deep --sign -`），`codesign --verify --deep --strict` **退出码 0**；`Identifier=cn.api.relaycore.wechat-publisher`，`TeamIdentifier=not set` |
| 公证 | 未做（无 Developer ID） |
| 启动验证 | 进程驻留至超时（`EXIT=124`），**登录崩溃已修复**（见下） |

### 缓存变量部分生效（修正 0.2.17 的结论）

0.2.17 记录称「`ELECTRON_BUILDER_CACHE` 在该路径不生效」。本次实测：它**对 builder toolset 生效**，对 Electron 二进制下载不生效。
`app-builder-lib/out/util/electronGet.js` 的 `downloadBuilderToolset()` 调用 `getCacheDirectory({ allowEnvVarOverride: true })`，因此指向工作区可写目录后，`7zip` 与 `dmgbuild` 的下载/解压成功落到 `.cache/electron-builder/`。
需要绝对路径，且 `path.parse(env).root` 非空才采用。

```bash
ELECTRON_BUILDER_CACHE="$PWD/.cache/electron-builder" \
CSC_IDENTITY_AUTO_DISCOVERY=false \
npx electron-builder --mac dmg zip --prepackaged "release/v0.2.18/mac-arm64/稿序.app" \
  --config.directories.output=release/v0.2.18-dist
```

### DMG 失败：hdiutil 被沙箱禁止

```
hdiutil: create failed - 操作不被允许
dmgbuild process failed 1
```

独立复现（最小用例）：`hdiutil create -size 5m -fs HFS+ -volname probe probe.dmg` → `HDIUTIL_EXIT=1`，同样报「操作不被允许」。即当前会话不能创建任何磁盘映像，与 electron-builder、证书、网络都无关。ZIP 目标不受影响（不调用 hdiutil），已成功。

要在本机产出 DMG，需在**有完整磁盘权限的终端**（非受限沙箱）里执行同一命令；`--mac dmg` 在那边应当直接可用。

### 顺带修复：钥匙串不可用导致应用无法启动

0.2.18 之前的 `loadDesktopConfig()` 在 `safeStorage.isEncryptionAvailable()` 为假时直接 `throw`，`whenReady().catch` 弹错误框并 `app.quit()`——用户连设置页都进不去。同理解密失败（换签名后旧配置解不开）也会中断启动。

改为降级：抽出具名函数 `mergeSavedDesktopConfig()`（`electron/desktop-config.mjs`），三种失败情形（钥匙串不可用 / 无法解密 / 格式无效）都只产生 `warning` 并继续启动，警告通过 `desktop:config:get` 的 `warning` 字段传到设置页顶部；另加 `encryptionAvailable` 字段，为 false 时提示「当前无法加密保存新凭据」。**保存**路径仍严格拒绝（不能明文落盘）。

新增 2 条单测覆盖四种降级分支与字段合并白名单。启动日志复验：不再出现 `Desktop startup failed: 系统安全存储不可用`。
