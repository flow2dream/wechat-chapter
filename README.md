<h1 align="center"><img src="public/apple-touch-icon.png" width="36" height="36" alt="" align="absmiddle"> 稿序数据台</h1>

<p align="center">微信公众号数据采集、阅读分析、审稿与复盘</p>

<p align="center">
  <a href="https://bangnote.cn/">网页版</a> ·
  <a href="https://bangnote.cn/download/android">下载 APK</a> ·
  <a href="https://github.com/flow2dream/wechat-chapter/releases/latest">GitHub Release</a> ·
  <a href="docs/mcp.md">MCP 文档</a>
</p>

![稿序网页端的每日阅读趋势和 Android 端的单篇文章快照，图中为演示数据](docs/images/console-preview.png)

<p align="center"><sub>网页版阅读趋势与 Android 单篇快照，图中为演示数据。</sub></p>

一篇文章发表满 24 小时有多少次阅读？到 72 小时又涨了多少？稿序定时采集公众号后台的阅读、点赞、分享和收藏数据，把同一篇文章的多次采集串成一条曲线。你还可以让写稿 Agent 查阅历史数据和拒稿意见，把新稿交给你审核。

**使用**　[快速开始](#快速开始) · [采集统计](#采集与统计) · [进化记忆](#进化记忆) · [审稿](#投稿与审核) · [App](#android-客户端)<br>
**开发**　[MCP 接入](#mcp-接入) · [部署](#服务器部署) · [迁移](#数据迁移) · [测试](#开发与验证) · [HTTP API](#http-api)

## 快速开始

已有数据台访问权限的作者可以直接登录网页，跳到[首次导入](#首次导入)。**采集和查询数据无需模型密钥或公众号 AppSecret。**

要把数据保存在自己的电脑上，推荐使用 **Node.js 24 LTS**。服务端使用内置的 `node:sqlite`，也可用最新的 Node.js 22 LTS。

```bash
git clone https://github.com/flow2dream/wechat-chapter.git
cd wechat-chapter
npm ci
npm run browser:install
npm run build
npm start
```

启动后打开[本机数据台](http://127.0.0.1:3001)。定时采集由服务端执行，可以关闭网页，请保持服务运行。

### 首次导入

按已有的数据来源选择一种方式。

| 手头有什么 | 从哪里开始 |
| --- | --- |
| 公众号后台权限 | 在「扫码登录」用微信扫码并确认，再到「数据采集」选择「已发表文章」，点击「开始采集」。 |
| 后台导出的表格 | 在「数据采集」点击「导入」，选择 CSV、XLS 或 XLSX。导入文件无需扫码。 |
| 旧服务器的迁移包 | 在「设置与 MCP → 数据迁移」导入 ZIP。**导入会覆盖目标数据**，请先核对[迁移范围](#数据迁移)。 |

完成后，在「文章列表」点开一篇文章，检查发布时间和采集快照。下次采集完成后，回到同一篇文章查看两次读数的变化。

## 采集与统计

在「数据采集 → 采集范围与定时」设置天数和间隔。某类内容首次采集时，服务会尝试读取后台可见的全部历史。之后默认每 **60 分钟**更新最近 **4 个自然日**发表的文章，按北京时间计算。页面保存的设置优先于环境变量，间隔可选 5 分钟到 7 天。

采集记录会分别列出本轮读到发布时间、阅读次数、点赞和分享的篇数。真实的 0 算已采集，空白不算。浏览器读取已发表文章时，缺少这些字段会标为「部分完成」。在「文章列表」勾选「仅看待补采」可定位缺项。上次读到的数值标记为「历史」。发布时间未知时仅按首次采集时间辅助排序，不用它计算发表后的阅读增量。

- 可选「分层定时采集」。按当前间隔检查，每轮采近 24 小时，每小时扩至 72 小时，每 6 小时扩至 7 天，每天扩至 30 天。默认关闭，手动范围不变。
- 「补采单篇分析」读取微信内容分析当前列出的最多 10 篇，按同一账号、完整标题和北京时间发表日唯一匹配原文。阅读人数、收藏人数单列截止日，仅覆盖发表后 30 天内的统计，不计入实时累计值。

**为什么是 4 天？** 周一下午发表的文章，满 72 小时时已经是周四下午。如果只采集最近 3 个自然日，周四就会漏掉这篇文章。要验证 72 小时预测，建议至少保留 4 天的采集范围。

### 同一篇文章如何合并

稿序优先用同一账号下的原文链接识别文章，忽略分享时附加的跟踪参数。刚发表时，后台有时只显示标题和发布时间，稍后才补上链接。此时系统会核对标题、精确发布时间和已有的作者信息，只有能匹配到唯一原文时才归并。标题里的连续空格和不换行空格会统一处理。

- **同一轮**出现两张能确定属于同一篇的卡片，合并互补指标，只计一篇、保存一份快照。
- **不同轮**保留各自的读数。比如先读到 10 次、再读到 12 次，列表显示 12 次，详情保留两个时间点。
- **升级前已分成两条的记录**在能确定为同一篇时会自动归并。用任一旧编号都能查到合并后的历史，无需删除旧记录或重新采集。
- 遇到不同原文、作者冲突、只有日期或有多个候选时，系统不会仅凭同名合并。

### 如何看懂阅读趋势

| 指标 | 统计方式 |
| --- | --- |
| 阅读次数 | 每篇取最新有效的累计值，再按篇汇总。多次采集的累计值不会相加。 |
| 阅读人数 | 各篇人数相加。一位读者看过两篇就可能被计两次，不能当作全号独立读者数。 |
| 分享 | 取发表记录中分享箭头旁的数字。每篇只计一个最新累计值，不叠加同一篇的其他分享列。 |
| 当天 | 优先使用带统计日期的日数据。缺少当天阅读次数时，只有连续两天都有累计值且差额非负，才用差额估算并标注。阅读人数不做差。 |
| 累计 | 按采集日汇总各篇当天最后一次有效累计值，区间汇总取末次有效值。 |
| 缺失 | 空值表示尚未采到，对应指标只统计有数据的文章。实际读到的 `0` 会保留。 |

<details>
<summary>表格格式、历史快照和采集排查</summary>

- CSV 使用 UTF-8，Excel 文件读取首张工作表，单个文件上限 10 MB。表头需要有「文章标题」或「标题」等标题列。导入较早的文章前，先把采集范围切换到「全部历史」。
- 导入累计值时可参考下面的表头。导入逐日数据时，再加一列「统计日期」，按 `YYYY-MM-DD` 填写。带统计日期的行用于当天统计。

  ```csv
  文章标题,发表时间,文章链接,作者,阅读次数,阅读人数,点赞次数,分享,收藏次数
  ```

- 同一轮文件导入会先校验全部批次，再统一写入。采集记录的「更新」只统计显示指标发生变化的文章，读数没变也可以新增一份快照。展开已发表文章的采集记录可查看本轮有多少篇读到了分享，读到 0 也算，沿用旧值不算。
- 默认每天北京时间 00:10 起，调度器检查当天的整理任务是否完成。系统保留最近 8 天的逐次快照，更早的快照按文章和日期整合，另存符合条件的 24 小时和 72 小时读数。
- 微信后台可能延迟更新，扫码状态也可能过期。「刷新」重新读取已保存的数据，获取新读数请用「更新数据」。若失败，先检查「扫码登录」和「运行日志」。
- 服务端 Playwright 读取公众号后台的可见内容。首次全量受后台可见范围、翻页和采集上限约束，历史缺口可用导出表格补齐。

</details>

## 进化记忆

打开「进化记忆 → 选题与标题」，查看本地写稿 Agent 最近 24 小时提交的候选事件、标题取舍和相似文章。**热点由本地 Agent 查证**，稿序只保存随选题提交的依据。没有热度数据也可以选题。资讯稿把标题中的事实讲清楚即可，无最低字数和固定建议条数。审核和发布权限保持不变。

- **今日选题**　编辑试行权重为当日关注 30、新闻价值 25、读者兴趣 15、报道时机 5、首选标题 25。缺少热度、近作或时机依据时不计算总分。分数用于选稿，不能预测阅读次数。
- **标题与复盘**　对照来源原题、备选标题、投稿版、审核修改和实际发表版。可在投稿时用 `forecastPair` 对同一个 24h 目标记录两种判断。只比较归属明确、标题未变且成绩已冻结的稿件。作者在「写前预测」中核对改题、同名和同分钟的候选，填写同分钟上传顺序的核实依据。未发表标题不附成绩。
- **读者兴趣**　按上海自然日看近 7、14、30 天同题材文章在发表 24 小时的阅读中位数和高低样本。原有复盘仍可按 7、30 或 90 天查看，历史框架和写法对照留在详细分析里。

本地 Agent 通过 [写稿 Skill](skills/wechat-article/SKILL.md) 获取工作流程和[参数示例](skills/wechat-article/references/examples.md)。候选保留最近一天最多 100 条供选稿，已采用的版本随投稿保留。原有投稿无需补填，历史热度缺失保持未知。

| 阶段 | 在哪里看 | 可以回答的问题 |
| --- | --- | --- |
| 写前 | 选题与标题、写稿建议、全局记忆 | 这次选题有哪些作者偏好、拒稿提醒和可尝试的写法？ |
| 对照 | 近作快照、选题/框架、假设台账 | 同题材换一种开篇，发布满 24 小时的阅读中位数相差多少？哪些文章影响了结论？ |
| 预测 | 写前预测 | 当时的基准和目标是多少？绑定的发表版有没有达到目标？ |
| 复核 | AI 决策、本轮复盘、措辞观察 | 哪篇稿件采用了哪一版建议？后来出现了反例吗？ |

### 从一条建议追到原始证据

「AI 决策」根据已有的对照样本、预测成绩、复盘和审核记录推导建议，这一步在本地完成，无需调用外部模型。

展开「依据与执行记录」查看样本、实测时间、拒稿反馈和关联投稿。「变更历史」区分系统推导、写稿 Agent 的复核意见和作者处理记录。你可以暂停建议、恢复跟踪或调整后再试。**新提议的长期规则需要作者在「全局记忆」确认。**

<details>
<summary>查看示例 · 同一题材的两种文章框架，如何比较发布满 24 小时的表现？</summary>

![AI 决策中的两组文章、24 小时读数、阅读中位数和试验建议](docs/images/decision-evidence.png)

图中是用演示数据生成的决策。两组各有 3 篇文章，24 小时阅读中位数分别为 1,740 次和 1,210 次。这个差异值得在下一篇试验，但仅凭这 6 篇还无法确定是哪种写法带来了更多阅读。

</details>

**为什么还没有可执行建议？** 先看页面顶部的缺口提示。若已开启筛选，切回「全部类型」和「全部状态」。比较两种写法时，两组要属于同一题材，每组至少有 3 篇文章在同一时点有有效读数。样本不足时可能只会看到补样建议。可以在「近作快照 → 编辑标签」核对选题、角度、框架、开篇、结尾、标题句式、配图和强调。重复采集同一篇文章不会增加样本数。

**单篇预测如何计分？** 写前登记 24 小时或 72 小时的阅读目标并固定基准。发表后，核实并关联对应的已发表文章。服务选取距目标时刻最近、偏差不超过 1 小时的有效快照，观测窗口结束后冻结成绩。未到期、缺测、关联异常或读数冲突时暂不计分。分组均值和后来的累计阅读量都不能替代这篇文章当时的实测值。

## 投稿与审核

1. **投稿**　写稿 Agent 通过 MCP 提交标题、Markdown 正文和封面。正文插图先上传到素材库，未转存的外链图片可能被跳过。可附选题说明、写前预测及实际采用的建议。选题说明只供审稿时参考。
2. **审核**　在网页「待审核」或 App「审核」里预览稿件、换封面或填写拒绝原因。修改标题、摘要、正文和选题说明请用网页版。未配置公众号接口时仍可预览和拒绝。
3. **写入草稿**　在「设置与 MCP → 公众号接口」配置 AppID 和 AppSecret。审核通过后，服务把稿件写入微信草稿箱。**正式发表由作者在公众号后台完成。**
4. **复盘**　发表并采集后，把预测关联到发表版。下次写稿可以查阅当时的判断、审核意见和实际成绩。

> 从「已入微信草稿箱」退回待审核，或删除已上传的投稿时，服务会尝试删除对应的微信草稿。若微信侧删除失败，请到公众号后台核对。

## MCP 接入

先启动数据台。在「设置与 MCP」复制客户端配置，远程部署时先将 `PUBLIC_BASE_URL` 设为实际的 HTTPS 地址。启用访问密码后，HTTP 客户端使用 Basic 认证，用户名为 `admin`。配置中可能含有认证信息，请只保存在受信任的客户端。

本机未启用密码时，支持 Streamable HTTP 的客户端可以直接使用下列配置。

```json
{
  "mcpServers": {
    "wechat-data": {
      "type": "http",
      "url": "http://127.0.0.1:3001/mcp"
    }
  }
}
```

连接后，可以先问一个只读问题。

> 找出最近 30 天发布、阅读次数最高的 5 篇文章。列出每篇的发布时间和最近采集时间，标出缺失指标。再比较它们发布满 24 小时的阅读次数，缺少对应快照的单独列出。

写稿时，Agent 通过 `wechat_get_skill` 读取[写稿约定](skills/wechat-article/SKILL.md)，查阅拒稿反馈和进化记忆。复盘里的 `decisionFeedback` 表示计划怎样做，投稿里的 `decisionLinks` 记录实际采用或跳过了哪一版建议。两者可以分别回查。

<details>
<summary>使用本地 stdio 接入</summary>

把 `args` 中的文件名换成本机仓库的绝对路径。stdio 进程通过 `WECHAT_MCP_API` 访问已启动的服务。若服务要求认证，给该进程设置 `WECHAT_MCP_AUTH`，值为完整的 Basic 认证头内容，含 `Basic ` 前缀。

```json
{
  "mcpServers": {
    "wechat-data": {
      "command": "node",
      "args": ["/path/to/wechat-chapter/server/mcp-stdio.js"],
      "env": { "WECHAT_MCP_API": "http://127.0.0.1:3001" }
    }
  }
}
```

</details>

<details>
<summary>MCP 工具一览</summary>

| 工具 | 用途 |
| --- | --- |
| `wechat_get_account`、`wechat_overview` | 账号定位、指标覆盖、近期发布和采集概况 |
| `wechat_list_articles`、`wechat_top_articles`、`wechat_get_article` | 筛选文章、查询排行、按编号查看详情与历史 |
| `wechat_trend`、`wechat_list_sync_runs` | 按天查询趋势和最近采集记录 |
| `wechat_list_skills`、`wechat_get_skill` | 读取写稿约定、版本及参考文件 |
| `wechat_list_rejected_feedback` | 查阅拒稿原文、选题说明和审核意见 |
| `wechat_get_editorial` | 查看选题与 24h 读数，传 `view=history` 对照标题和两种写前判断 |
| `wechat_save_candidates` | 保存本地核实的候选事件和标题。将返回的候选 ID 填入投稿的 `candidateId` |
| `wechat_get_evolution_memory` | `view=brief` 获取写稿简报，`topic` 筛选题材，传 `decisionId`、`reviewId`、`articleId` 或 `predictionId` 查看相应记录 |
| `wechat_save_published_memory`、`wechat_save_article_features` | 刷新近作、补备注、按维度修正标签 |
| `wechat_save_evolution_analysis`、`wechat_save_hypotheses` | 保存复盘、措辞观察、决策反馈与可验证的假设 |
| `wechat_save_predictions` | 登记单篇目标，发表后按预测 `id` 关联 `targetArticleId` |
| `wechat_analyze_wording`、`wechat_propose_standing_rule` | 检查措辞、提议待确认的长期规则 |
| `wechat_list_covers`、`wechat_upload_cover`、`wechat_upload_image` | 查找封面、上传封面或正文图片 |
| `wechat_submit_draft`、`wechat_upload_draft` | 提交待审核稿件，后者为兼容旧名称。两者都要求封面 |
| `wechat_list_submissions`、`wechat_get_submission` | 查看审核队列和稿件全文 |
| `wechat_update_submission`、`wechat_delete_submission` | 修改待审核稿件或删除投稿。删除已上传投稿会尝试同步删除微信草稿 |
| `wechat_list_drafts`、`wechat_publisher_status` | 核对已上传的草稿和公众号接口配置状态 |

MCP 没有通过审核、正式发表、群发或启动采集的工具。详见 [MCP 参数和调用流程](docs/mcp.md)及[工具定义](server/mcp-tools.js)。

</details>

## Android 客户端

从 [GitHub Releases](https://github.com/flow2dream/wechat-chapter/releases/latest) 下载「稿序」APK。手机端提供概览、文章、审核、采集和进化五个入口，已安装的版本可从「概览 → 设置 → 检查更新」获取新包。

- **连接地址**　仓库提供的 APK 默认连接 `https://bangnote.cn`。自建服务可先用手机浏览器访问自己的站点。若要使用独立 App，在 `.env.capacitor.local` 设置 `VITE_API_BASE` 为自己的 HTTPS 地址，然后重新构建。
- **版本区别**　[服务端版本](package.json)和 [App 版本](src/app/version.json)独立。网页随服务部署更新，手机界面打包在 APK 内。新版 AI 决策的完整证据和处理操作可先在网页查看。
- **安装方式**　当前分发的是固定调试签名 APK，供个人安装。覆盖安装需要相同包名、兼容签名和递增版本号。应用商店分发需改用正式签名。

<details>
<summary>自行构建 APK</summary>

准备 Node.js 24、JDK 21 和 Android SDK。首次从源码构建要先生成 `android/` 工程。下列命令在仓库根目录执行。

```bash
npm ci
npm run build:capacitor
npx cap add android
npm run sync:capacitor
cd android
./gradlew assembleDebug
```

已有 `android/` 目录时，直接从仓库根目录执行 `npm run sync:capacitor` 再构建。Windows 使用 `gradlew.bat assembleDebug`。产物位于 `android/app/build/outputs/apk/debug/app-debug.apk`。

SDK 版本与打包步骤见 [Android 构建工作流](.github/workflows/android-apk.yml)，发版流程见 [Android 发布说明](docs/android-release.md)。

</details>

## 服务器部署

前端由 React 和 Vite 构建，Express 同时提供网页、数据 API 和 MCP。Playwright 在服务端运行 Chromium，采集时需要能访问 `mp.weixin.qq.com`。文章和历史指标使用 SQLite 存储。

**远程使用前先配置访问控制。** 稿序采用共享工作区，默认监听 `127.0.0.1:3001`。请用 HTTPS 反向代理或私有网络访问，并设置 `APP_PASSWORD` 或等效的认证措施。数据目录包含微信登录状态，应限制读写权限。

### Node.js

从 [.env.example](.env.example) 复制一份 `.env`，配置 `PUBLIC_BASE_URL`、`APP_PASSWORD` 和持久化的 `DATA_DIR`。Linux 服务器首次安装时，用下面的命令代替本机启动步骤中的依赖安装和构建。

```bash
npm ci
npx playwright install --with-deps chromium
npm run build
npm start
```

访问 `/api/health`，确认 `ok` 为 `true` 且 `service` 为 `wechat-data-api`。升级前备份数据和配置，更新代码、安装依赖、重新构建并重启服务。

### Docker

准备好 `.env` 和宿主机数据目录后，在仓库根目录执行。镜像内已安装 Chromium 与迁移工具。

```bash
docker build -t wechat-data-console:local .
docker run -d --name wechat-data --restart unless-stopped \
  -p 127.0.0.1:3001:3001 --shm-size=1g \
  -v /srv/wechat-data:/data --env-file .env \
  -e HOST=0.0.0.0 -e PORT=3001 -e DATA_DIR=/data \
  wechat-data-console:local
```

[生产 Compose 文件](docker-compose.prod.yml) 使用固定宿主机路径，并挂载了 Docker 套接字和宿主机仓库。使用前请核对挂载权限，按自己的环境设置 `PUBLIC_BASE_URL` 和 `IMAGE_TAG`。采用该配置时，在**宿主机**更新代码并运行 `docker compose -f docker-compose.prod.yml up -d --build`，容器内自更新已禁用。

<details>
<summary>环境变量与默认值</summary>

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST`、`PORT` | `127.0.0.1`、`3001` | 服务监听地址和端口 |
| `DATA_DIR` | `./data` | 持久化目录，容器示例使用 `/data` |
| `PUBLIC_BASE_URL` | `http://127.0.0.1:3001` | 对外访问地址，用于生成 MCP 配置等链接。默认端口跟随 `PORT` |
| `APP_PASSWORD` | 空 | 初始访问密码，可在「设置与 MCP」修改。页面保存的设置优先，密码以 scrypt 哈希保存 |
| `APP_DATA_KEY` | 自动生成 | 加密公众号凭据的 32 字节密钥，可用 Base64 或 64 位十六进制。留空时默认保存在 `DATA_DIR/.app-data-key` |
| `WECHAT_BROWSER_HEADLESS` | `true` | 服务器通常使用无头浏览器 |
| `WECHAT_BROWSER_PROBE_ON_START` | `true` | 启动时探测公众号登录状态 |
| `WECHAT_COLLECT_INTERVAL_MINUTES` | `60` | 初始间隔。未在页面保存间隔时，设为 `0` 可关闭定时采集 |
| `WECHAT_COLLECT_DAYS` | `4` | 最近 N 个自然日，`all` 表示全部历史 |
| `WECHAT_COLLECT_LIMIT` | 不限 | 定时采集按最新文章数限制，首次全量时忽略 |
| `WECHAT_COLLECT_PAGE_TYPE` | `published` | 可选 `published`、`drafts`、`analytics` |
| `WECHAT_COLLECT_RUN_ON_START` | `false` | 启用定时采集后，是否在服务启动时立即运行一次 |
| `WECHAT_COMPACT_HOUR`、`WECHAT_COMPACT_MINUTE` | `0`、`10` | 每日快照整理的目标时刻，时区为 `Asia/Shanghai` |
| `WECHAT_COMPACT_DISABLED` | `false` | 设为 `1` 关闭每日整理 |
| `WECHAT_APP_ID`、`WECHAT_APP_SECRET` | 空 | 公众号接口凭据，优先使用设置页保存的值 |
| `WECHAT_THUMB_MEDIA_ID` | 空 | 默认微信封面素材 ID |
| `WECHAT_API_BASE` | 微信官方接口 | 测试环境可替换接口地址 |

</details>

## 数据迁移

换机用「设置与 MCP → 数据迁移」导出 ZIP。**只备份 `publisher.sqlite` 会遗漏图片和进化记忆。**

| 数据 | 迁移方式 |
| --- | --- |
| 文章、指标、快照、采集记录、投稿、草稿记录、账号设置和日志 | 包含在 `publisher.sqlite` |
| 封面和正文图片 | 包含在 `article-media/` |
| 近作、规则、假设、预测、复盘与决策历史 | 包含在 `article-evolution/`，其中包含 `history.sqlite` |
| `.env`、访问密码、登录令牌、公众号接口凭据和解密密钥 | 不随迁移包导出，在目标环境单独配置 |
| 微信扫码登录状态 | 保留在原机 `wechat-browser-profile/`，新机器重新扫码 |
| 写稿 Skill | 随项目代码更新 |

导入会覆盖目标库、素材和进化记忆。先等采集结束，核对目标站点，再导入。系统会在 `DATA_DIR/.migration-backups/` 保留导入前的备份。旧版 v1 包不含进化记忆时，会保留目标机已有的记忆。迁移包上传上限为 250 MB，Windows 使用 `tar.exe`，其他系统需要 `zip` 和 `unzip`。

若要做完整灾备，请在停服后备份整个 `DATA_DIR` 和部署配置，在受控位置单独保存外部密钥。设置页保存的公众号凭据使用 AES-256-GCM 加密，恢复 `wechat-credentials.json` 时需要原来的解密密钥。

## 开发与验证

安装依赖后运行 `npm run dev`，打开 [Vite 开发页](http://127.0.0.1:5173)。Vite 将 `/api` 请求转发到本机 `3001` 端口。开发脚本会监听所有网卡，请在可信网络中使用。测试 MCP 时直接连接 `http://127.0.0.1:3001/mcp`。

| 命令 | 检查内容 |
| --- | --- |
| `npm test` | 采集、去重、统计、进化记忆、审核、迁移、MCP 和前端逻辑 |
| `npm run build` | 构建网页到 `dist/` |
| `node scripts/e2e-api.mjs` | 使用临时数据目录启动服务，检查 API、MCP 配置和进化记忆流程 |
| `npm run test:ui` | 重新构建网页和 App 前端，用 Playwright 和本地示例数据验证交互 |

[GitHub CI](.github/workflows/ci.yml) 在 Linux 上执行前三项。运行界面测试前先用 `npm run browser:install` 安装 Chromium，也可以设置 `PLAYWRIGHT_BROWSER_CHANNEL=chrome` 使用已安装的 Chrome。界面测试不会连接微信或线上数据台。

<details>
<summary>从哪里读代码</summary>

| 要了解的流程 | 源码入口 |
| --- | --- |
| 网页与手机端 | [网页入口](src/main.jsx) · [趋势图](src/WechatAnalytics.jsx) · [决策页](src/EvolutionDecisions.jsx) · [Android 前端](src/app/main.jsx) |
| 采集与导入 | [定时调度](server/collect-scheduler.js) · [浏览器采集](server/wechat-browser.js) · [表格解析](server/wechat/csv.mjs) |
| 文章识别与统计 | [采集校验](server/wechat-sync.js) · [SQLite 与历史归并](server/store.js) · [文章查询](server/wechat-data.js) · [逐日统计](server/wechat-daily.js) |
| 进化记忆 | [近作与复盘](server/article-evolution.js) · [证据与计分](server/evolution-evidence.js) · [建议生成](server/evolution-decisions.js) · [决策历史](server/evolution-decision-ledger.js) |
| 投稿与集成 | [审核](server/draft-review.js) · [草稿上传](server/draft-service.js) · [MCP 工具](server/mcp-tools.js) · [写稿 Skill](skills/wechat-article/SKILL.md) · [迁移包](server/migration.js) |

`docs/` 中关于 1.x 插件、选题和内容分发的文档仅供查阅历史版本。

</details>

## HTTP API

下表列出常用路由。`:id` 等参数替换为对应记录的编号。启用访问密码后，浏览器使用登录会话，脚本可使用 Basic 认证。请求字段和返回值见 [服务端路由](server/index.js)。

<details>
<summary>数据查询、扫码登录与采集</summary>

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 服务状态、版本与 MCP 地址 |
| GET | `/api/overview?days=30` | 文章总数、指标覆盖和趋势摘要 |
| GET | `/api/wechat/articles` | 用 `q`、`pageType`、`days`、`minReads` 筛选，按 `sort` 排序，用 `limit` 和 `offset` 分页 |
| GET | `/api/wechat/articles/:id` | 文章详情与历史，`historyLimit` 默认 60，最多 200 |
| GET | `/api/wechat/trend?days=30` | 查询趋势，也可传 `startDate` 和 `endDate` |
| GET | `/api/wechat/daily` | 逐日统计明细 |
| GET | `/api/wechat/sync-runs?limit=50` | 查看采集记录 |
| GET | `/api/wechat/browser/status` | 登录状态、采集进度和定时任务。传 `ensure=1` 可在浏览器未启动时打开并探测 |
| GET | `/api/wechat/browser/qr` | 登录二维码 PNG |
| POST | `/api/wechat/browser/open`、`/api/wechat/browser/reload` | 打开登录页或刷新二维码 |
| POST | `/api/wechat/browser/close`、`/api/wechat/browser/signout` | 前者关闭浏览器并保留登录状态，后者清除扫码登录状态 |
| GET、PUT | `/api/wechat/collect/schedule` | 查看定时任务，更新时提供 `intervalMinutes`，可同时传 `days` |
| POST | `/api/wechat/collect` | 按 `pageType`、`days` 和 `limit` 启动采集，返回 `202` 后查进度 |
| POST | `/api/wechat/import?name=articles.csv&pageType=published&days=all` | 请求体为 CSV、XLS 或 XLSX 文件字节，`name` 需包含正确扩展名 |

</details>

<details>
<summary>进化记忆、决策与预测</summary>

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/wechat/evolution` | 完整记忆，按 `days`、`basis`、`topic` 选择样本 |
| GET | `/api/wechat/evolution?view=brief&days=30&basis=24h` | 写稿建议、适用规则、待办和证据缺口 |
| GET | `/api/wechat/evolution/editorial` | 读取近期选题、标题修改、读者兴趣和预测对照 |
| POST | `/api/wechat/evolution/editorial/candidates` | 登记候选事件、标题和可选的本地热度依据 |
| GET | `/api/wechat/evolution/events` | 订阅记忆变更通知（SSE） |
| GET | `/api/wechat/evolution/reviews/:id`、`/api/wechat/evolution/articles/:id` | 阅读历史复盘或单篇文章档案 |
| PUT | `/api/wechat/evolution/published-recent` | 传 `fromLive=true` 刷新近作，`items` 可附备注 |
| PUT | `/api/wechat/evolution/analysis` | 保存复盘、措辞观察、假设和 `decisionFeedback` |
| PUT | `/api/wechat/evolution/features`、`/api/wechat/evolution/hypotheses` | 修正文章标签或保存假设 |
| DELETE | `/api/wechat/evolution/hypotheses/:id` | 删除假设 |
| PUT | `/api/wechat/evolution/predictions` | 登记预测或关联发表版 |
| GET | `/api/wechat/evolution/predictions/:id/changes` | 回查更正记录 |
| POST | `/api/wechat/evolution/predictions/:id/resolve` | 人工复核预测，提交 `status` 和 `reason` |
| DELETE | `/api/wechat/evolution/predictions/:id` | 归档预测，填写 `reason` |
| POST | `/api/wechat/evolution/wording-check` | 检查正文措辞，不保存正文 |
| POST | `/api/wechat/evolution/standing-rules` | 添加规则，`propose=true` 提交待确认的提议 |
| PATCH、DELETE | `/api/wechat/evolution/standing-rules/:id` | 确认、停用、修改或删除规则 |
| GET | `/api/wechat/evolution/decisions/:id/history` | 查看决策的历次版本 |
| POST | `/api/wechat/evolution/decisions/:id/review` | 处理指定版本的决策，版本已变化时返回 `409` |
| POST | `/api/wechat/evolution/decisions/:id/override` | 撤回仍允许撤回的旧规则提议，保留历史和已确认规则 |

</details>

<details>
<summary>投稿、审核、微信草稿与图片</summary>

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET、POST | `/api/wechat/submissions` | 查询投稿或提交待审核稿件，查询可传 `status=pending` |
| GET、PATCH、DELETE | `/api/wechat/submissions/:id` | 查看、修改或删除投稿，只有待审核的稿件可编辑 |
| POST | `/api/wechat/submissions/:id/approve` | 通过并写入微信草稿箱，建议传 `expectedUpdatedAt` 核对所审版本 |
| POST | `/api/wechat/submissions/:id/reject` | 拒绝投稿，可传 `note` 说明原因 |
| POST | `/api/wechat/submissions/:id/reopen` | 退回待审核，已上传的稿件会尝试同步删除微信草稿 |
| GET、POST | `/api/wechat/drafts` | 查看草稿记录，或直接创建微信草稿。需要审核流程时请使用投稿接口 |
| DELETE | `/api/wechat/drafts/:mediaId` | 删除微信草稿并更新本地记录 |
| GET | `/api/wechat/publisher`、`/api/wechat/covers` | 查看草稿接口状态或封面库 |
| POST | `/api/wechat/cover`、`/api/wechat/covers/import` | 上传或导入封面 |
| GET、POST | `/api/media` | 查看或上传正文图片 |
| POST | `/api/media/import` | 导入图片 |
| GET | `/api/media/:id/file` | 读取图片文件 |
| PATCH、DELETE | `/api/media/:id` | 修改或删除素材 |

</details>

<details>
<summary>设置、迁移、MCP 和版本更新</summary>

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET、PUT | `/api/settings/account` | 读取或保存账号名称、类型和定位 |
| GET、POST | `/api/settings/wechat-credentials` | 查看公众号接口配置状态或保存凭据 |
| GET | `/api/logs` | 查询运行日志 |
| GET | `/api/export`、`/api/backup` | 导出 JSON 或下载主数据库备份 |
| GET | `/api/migration/export` | 下载包含素材和进化记忆的迁移包 |
| POST | `/api/migration/import` | 上传 ZIP 文件字节并覆盖目标数据 |
| GET | `/api/skills`、`/api/skills/:id` | 查看写稿 Skill 列表、元数据和文件目录 |
| GET | `/api/mcp` | 获取客户端配置和工具定义 |
| POST | `/mcp` | 通过 Streamable HTTP 发送 JSON-RPC 请求 |
| GET | `/api/update` | 查看服务端更新状态和当前部署方式是否支持更新 |
| POST | `/api/update/check`、`/api/update/apply` | 检查或应用服务更新。使用仓库内的 Compose 配置时请在宿主机更新 |
| GET | `/api/app-release` | 查看最近一次读取的 Android Release 信息 |
| POST | `/api/app-release/check` | 检查 GitHub 最新正式 Release |
| GET | `/download/android` | 下载正式 Release 的 APK，手机端界面位于安装包内 |

</details>
