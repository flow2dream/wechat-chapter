# Android App 发布流程

手机 App 是「网站前端的独立移动端版本」（`src/app/` + Capacitor 壳），不是 React Native 或原生应用。后端跑在服务器上，App 只做远程控制台，通过 HTTPS 调用 `https://bangnote.cn` 的 API。

相关链路：

- App 登录态用 **Bearer token**（不是 cookie，绕开 Android WebView 拒收第三方 cookie 的限制）。
- App 内置**应用内自更新**：启动时读服务器 `/api/app-release` → 比对 GitHub Release 版本 → 有新版则下载 `/download/android` 拉起系统安装。
- 因此：发版 = 在 GitHub 打一个干净 semver 的 tag + 附 APK，App 会自动发现。

## 1. 版本号

App 的前端版本号在 [`src/app/version.json`](../src/app/version.json)：

```json
{ "version": "2.1.91" }
```

这个值决定：

1. App 启动时 `about` 页显示的版本。
2. App 与远端 Release 比较时的「当前版本」。
3. 构建 APK 时写入 `android/app/build.gradle` 的 `versionName` 与 `versionCode`（由 [`scripts/sync-android-version.mjs`](../scripts/sync-android-version.mjs) 在 `cap sync` 后自动同步，保证覆盖安装时 versionCode 单调递增）。

`versionCode` 算法：`major * 1_000_000 + minor * 1_000 + patch`，例如 `2.1.91 → 2001091`、`2.2.0 → 2002000`。每次发版只要版本号变大，versionCode 一定变大，Android 包管理器才允许覆盖安装。

> `package.json` 的 `version` 是网站/服务端版本，与 App 前端版本解耦，不必同步。

## 2. Tag 命名规范（重要）

**用于 App 更新的 Release，tag 必须是干净的 semver**，例如：

```
v2.1.91
v2.2.0
v3.0.0
```

服务端 [`app-frontend.js`](../server/app-frontend.js) 的 `releaseVersion` 会提取 tag 开头的数字段作为比较版本；App 前端 `compareVersion` 也能正确处理带后缀的 tag，但为了 App 内「可以更新到 2.1.91」的展示干净、避免歧义，**请只用 `v<major>.<minor>.<patch>`**，把渠道信息（debug / 渠道包）放到 Release 标题或文件名里，不要塞进 tag。

## 3. 自动发布（推荐）

工作流 [`.github/workflows/android-apk.yml`](../.github/workflows/android-apk.yml) 在推送 `v*` tag 时自动：构建 App 前端 → 生成 Android 工程 → 写 versionCode → 打 debug APK → 创建 GitHub Release 并上传。

步骤：

1. 改 `src/app/version.json` 到新版本（如 `2.1.91`）。
2. 提交并合并到 main。
3. 打 tag 并推送：

   ```bash
   git tag v2.1.91
   git push origin v2.1.91
   ```

4. 等 Actions 跑完，Release 页面会出现 `wechat-chapter-v2.1.91-debug.apk`。

> 也可以在 GitHub Actions 页面手动触发 `workflow_dispatch`，适合不带 tag 的测试构建（此时 tag 取 commit 短 SHA，不会被 App 当作更新版本）。

### Release 签名说明

当前构建的是 **debug 签名 APK**。为了让不同版本之间能互相覆盖安装，CI 复用一份**固定的 debug keystore**（仓库内 [`keystore/debug.keystore`](../keystore/debug.keystore)）：工作流在 `./gradlew assembleDebug` 之前把它复制到 `~/.android/debug.keystore`，AGP 检测到该文件已存在就不再自动生成新的调试签名，因此每次发版的签名证书都相同，包管理器才允许覆盖安装。

> ⚠️ 固定 keystore 之后，**第一次需要先在手机上卸载旧版再装新版**（旧版是另一把随机签名，无法覆盖）；这之后所有新版本都能正常覆盖更新。以后若更换 keystore，已安装用户同样需要卸载重装一次。
> ⚠️ debug 签名**不能上架应用商店**。正式对外分发请改用 release 签名（keystore 放到 GitHub Secrets，不要提交到仓库）：

1. 生成 keystore：`keytool -genkey -v -keystore bangnote.jks -keyalg RSA -keysize 2048 -validity 10000 -alias bangnote`
2. 把 keystore 与密码以 GitHub Secrets 注入：`ANDROID_KEYSTORE`（base64）、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`
3. 在 workflow 里加一步把 keystore 解码写入 `android/app/bangnote.jks`，并在 `build.gradle` 的 `signingConfigs.release` 引用，任务改成 `assembleRelease`

在没有 release 签名之前，保持 debug 构建 + 固定 debug keystore 即可（个人使用，覆盖安装正常）。不要删除或更换 `keystore/debug.keystore`，否则已安装用户需要卸载重装。

## 4. 手动本地构建（备用）

当 CI 不可用或需要本地验证时：

```bash
# 1. 安装依赖（需要 Node 24+ 与 JDK 21；@capacitor/cli@9 要求 Node >=24）
npm ci

# 2. 构建 App 前端 + 生成 Android 工程 + 同步版本号
npm run sync:capacitor
# 等价于：build:capacitor → npx cap sync android → android:version

# 3. 打 debug APK
cd android && ./gradlew assembleDebug
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

需要 `ANDROID_HOME` 指向已安装的 Android SDK，且已装 `platforms;android-37.0` 与 `build-tools;36.1.0`（Capacitor 9 默认 compileSdk 37）。

## 5. 服务器端配置（让 App 能发现更新）

App 更新依赖服务器读 GitHub Release，服务器环境变量：

| 变量 | 说明 |
| --- | --- |
| `GITHUB_TOKEN`（或 `GH_TOKEN`） | 读 GitHub API 的凭据。公开仓库不配也能用，但未认证只有 60 次/小时，多设备频繁检查会撞限流；配置后提到 5000 次/小时。用只读 token 即可。 |
| `UPDATE_REPO` | 仓库路径，默认 `flow2dream/wechat-chapter`，fork 部署时改成自己的。 |
| `PUBLIC_BASE_URL` | 站点公网地址，决定 `/download/android` 给 App 的下载链接域名；生产应为 `https://bangnote.cn`。 |

服务器进程重启后会生效。`/api/app-release` 是最近一次检查结果（10 分钟缓存），`/api/app-release/check` 强制重新读取。

## 6. 验证清单

发版后按此核对：

- [ ] `src/app/version.json` 版本已 bump，提交已合入 main。
- [ ] tag 是干净 semver（`v2.1.91`），不是 `v2.1.91-android-debug`。
- [ ] Actions 构建成功，Release 有 `wechat-chapter-<tag>-debug.apk`。
- [ ] 服务器已配置 `GITHUB_TOKEN`，`curl https://bangnote.cn/api/app-release/check` 返回的 `version` 等于新版本。
- [ ] 手机装上新 APK，「更新」页显示「已是最新」；再故意把 `version.json` 改大一号发版测试，旧 APK 能提示更新并下载安装。
- [ ] 新 APK 首次输入访问密码登录后，杀掉进程重开仍保持登录（Bearer token 持久化正常）。

## 7. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| App 不提示更新 | 服务器没读到新 Release / tag 不规范 / 服务器版本 ≥ 客户端 | `curl /api/app-release/check` 看 `version`；确认 tag 干净 semver 且高于客户端 |
| 下载失败 401 | `/download/android` 不需要登录（公开），401 多半是 nginx/反代加了鉴权 | 反代不要拦 `/download/android` 与 `/api/app-release` |
| 装不上 / 提示版本回退 | versionCode 没递增（构建时没跑 `android:version`） | 确认用 `npm run sync:capacitor` 而不是只 `cap sync`；检查 `android/app/build.gradle` 的 versionCode |
| 检查更新报 GitHub 限流 | 没配 `GITHUB_TOKEN`，60 次/小时用完 | 服务器配只读 token，重启进程 |
| 内网/沙箱下载慢 | GitHub 直连不稳 | 服务器已内置 `ghproxy.net` 镜像兜底，无需额外配置 |
