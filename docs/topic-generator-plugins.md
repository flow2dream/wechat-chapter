# 选题生成插件 API v1

选题中心通过现有 `PluginRegistry` 列举、启停和调用 `topic-generator` 插件。UI 从 `GET /api/topics/generators` 获取清单，向 `POST /api/topics/discover` 提交 `{ pluginId, start, end, prompt }`。不指定插件时使用第一个启用的生成器；不回退至已停用插件。启停状态使用现有 `plugin:<id>` 设置持久化。进行中的任务完成前不允许启动其他生成器；停用不取消已开始的任务。

现有实现：

- `topic-hot-reading`：热点＋阅读分析，使用微博热搜、抖音热榜及本机阅读记录。微博 `realtime` 里的付费推广位（`is_ad`，没有 `realpos`）在解析阶段丢弃：它们不是热搜条目，混入后既会造成排名断层，也会让模型产出蹭推广的选题。
- `topic-reading`：阅读表现选题，仅使用本机阅读记录，不请求热榜。样本为空会明确失败。
- `topic-rss`：RSS / Atom 订阅源选题，读取用户配置的订阅源条目，结合本机阅读记录生成选题。见下文「RSS 订阅源接入」。
- 旧 `topic-radar` 仍负责向文章工作流提供现有选题资料，不是生成器。

## RSS 订阅源接入（topic-rss）

### 配置

订阅源存在设置表 `rss.feeds`（字符串数组），只有一个真源。读写走设置页或 API：

```bash
# 读取（返回已规范化、已去重的地址）
curl http://localhost:3001/api/settings/rss

# 写入
curl -X PUT http://localhost:3001/api/settings/rss \
  -H 'Content-Type: application/json' \
  -d '{"feeds":["https://example.com/feed.xml","https://another.example.com/atom"]}'
```

规则（设置页与插件共用 `normalizeRssFeeds()`）：

- 只接受 `http` / `https`，其它协议在严格模式下报错 `RSS 订阅地址必须使用 http 或 https`。
- 空字符串、非字符串、无法解析的地址在严格模式下报错；非严格模式下静默丢弃。
- 按 `URL.href` 去重（末尾斜杠等规范化差异会被折叠）。
- 上限 20 条，超出时严格模式报 `RSS 订阅源最多 20 条`，非严格模式截断到前 20 条。

插件读取订阅源的优先级：宿主注入的 `readFeeds` > 注册表传入的设置读取器 > 注册表回传的 `store.getSetting('rss.feeds', [])`。三者都没有时返回空数组，插件直接失败并提示「未配置 RSS 订阅源，请在设置中填写」。

### 执行流程

`manifest.topicGeneration.steps` 为三步，宿主按声明顺序校验：

1. `feeds`：依次抓取每个订阅源（`User-Agent: GaoxuTopicBot/1.0`，`Accept` 同时声明 RSS/Atom，10 秒超时）。单个源失败只记入 `warnings` 不中断；全部失败或合并后没有可用条目时才失败。条目按 `url || title` 去重，最多 30 条，`platform` 记为 `RSS`，`rank`/`heat` 留空，保留 `publishedAt` 与摘要。
2. `reading`：与其它生成器共用 `analyzeReading()`，样本最多 40 篇。**RSS 条目同时作为可引用的文章证据**（`mode: 'RSS 订阅条目'`，`metric: '订阅来源'`，`value: 0`），因此新装工作区还没有公众号阅读数据时，`requiresArticles: true` 的引用校验依然能通过。
3. `generate`：调用宿主 `context.generateTopics`，`requiresHotspots: false`，允许不引用热点。

解析器为项目内自写的 RSS 2.0 / Atom 解析，不引入第三方依赖：`item` 与 `entry` 都映射到 `{title, url, publishedAt, description}`；缺链接的条目跳过；实体（含数字实体）解码；摘要保留纯文本。不解析任意外部脚本、不执行订阅源内容。

抓取是**本机直连**：订阅源地址会从用户机器直接请求，本机代理设置不参与；订阅源提供方能看到本机出口 IP。条目只作为模型输入，不发往订阅源之外的第三方，但**选中生成器时条目标题与摘要会随提示发往已配置的模型服务**。

### 与写插件的差异

- `permissions` 声明 `network:rss-feeds`；这是声明而非沙箱，插件与服务端同进程运行。
- 订阅源 URL 由用户提供，属于可信输入；插件不做域名白名单，也不拦截内网地址（本地单用户 MVP 的已知边界）。
- 历史记录同样保存插件 ID/名称/版本；`rss.feeds` 变更不会改写过去任务的输入快照。

## 开发接入

新增服务器模块并在 `createBuiltInPlugins()` 中 `registry.register(plugin)`，重新构建应用即可出现在插件中心和选题选择器。无需修改选题 API 或前端判断分支。当前不支持上传或安装任意第三方脚本；插件为可信服务器代码，permissions 是声明而非沙箱隔离。

```js
export const plugin = {
  manifest: {
    id: 'my-topic-generator', name: '自定义选题', version: '1.0.0',
    apiVersion: '1', type: 'topic-generator',
    description: '根据本机阅读记录生成选题',
    actions: ['generate'], permissions: ['wechat.metrics.read', 'model.generate'],
    events: ['topic.discovered'], configSchema: {},
    topicGeneration: {
      steps: [{ id: 'reading', label: '整理文章证据' }, { id: 'generate', label: '生成候选' }],
      requiresHotspots: false, requiresArticles: true,
    },
  },
  async execute(action, input, context) {
    // input: { range: {start,end}, prompt, profile, existingTitles }
    // context.readSnapshots() 返回采集快照；需按 range 分析，不把累计数当新增。
    // 用 context.setEvidence 保存实际输入，随后 context.generateTopics 调用已配置模型。
    // 各步骤必须依声明顺序 await context.step(id, async () => { ... })。
    // 返回 { recommendations: [...] }，具体示例参见 server/topic-plugins/index.js。
  },
};
```

## Context 与输出

- `step(id, work)`：记录实际开始、完成、失败时间；不能跳步、重复步骤。最多 10 个步骤，`host-validate` 为宿主保留 ID。
- `readSnapshots()`：读取本机文章快照，不包含公众号登录凭据。
- `setEvidence({hotspots, articles, articleCount, warnings})`：持久化透明输入，可分次更新。热点与文章各最多 100 条，ID 唯一。
  - 热点：`{id,title,url,platform,rank,heat,fetchedAt}`；链接须为 HTTP(S)。`rank` 允许为 `null`（RSS 条目、榜单结构变化时没有名次），界面在这种情况下只显示平台与标题，不显示名次。
  - 文章：`{id,title,value,metric,mode,days,lastObservedAt,publishedAt}`；value 须为非负有限数字。
- `generateTopics({prompt,profile,existingTitles,evidence})`：使用已配置模型，记录模型名称。`evidence.requiresHotspots:false` 允许不引用热点。
- 返回 `recommendations` 最多 20 条：`{title,category,summary,angle,tags,score,reasoningSummary,verificationNotes,hotspotIds,articleIds}`。引用 ID 必须存在于本次 evidence。

宿主在插件执行结束后统一校验引用、标题精确去重并入库。

引用校验对写法容错：证据 ID、名次（`#1`、`1`）、平台+名次（`weibo#1`、`微博热搜#1`、`微博热搜-1`）、证据标题都能确定性映射回证据 ID；同一写法命中多条证据时视为歧义并按未知处理，不做近似猜测。`hotspotIds` / `articleIds` 传单个字符串也接受。

整批候选都因引用无法匹配被拒时，宿主会自动重新生成（最多 3 次，累计超过 150 秒即停），并在 `run.generationRetry` 里记录当前重试轮次。每次模型调用写入 `run.modelAttempts`（`attempt`、`ok`、`durationMs`、`error`、`modelOutput`），失败界面逐次显示；提前中止的流式响应也保留已收到的正文。选题生成使用 `response_format=json_schema` 严格约束顶层 `topics` 与每个候选的必备字段，统一一条系统提示（字段、引用、重试纠错合并），首次温度 0.3、重试 0.15；网关返回前检查热点与阅读样本引用，缺失或 ID 不存在时直接带原因重试。三次都没通过时错误信息给出候选数量、重试次数，被拒条目在 `rejected[].cited` 中保留模型实际写的引用，便于判断是模型漂移还是输入问题。只要有候选通过校验就正常入库，其余记为 `rejected`。requiresHotspots/Articles 为 true 时必须引用对应证据；存在文章样本时必须引用文章。未知引用会被拒绝，不能用模型虚构来源。宿主统一补全状态、时间、UUID 和插件归属，不接受插件覆盖这些字段。

任务与选题均保存插件 ID、名称、版本。历史记录展示当时插件信息，停用或升级不会改写旧记录。进度、输入、推荐摘要及筛除原因由统一界面展示；这不是模型内部思维过程。旧版没有插件字段的记录仍可查看。
