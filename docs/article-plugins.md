# 文章生成与增强插件

从选题卡片或任务输入进入「创作工作室」，先选排版样式、生成器和增强插件，再开始生成。内置六套样式：简洁阅读、杂志图文、实操教程、深度分析、资讯解读、故事随笔。编辑器预览与公众号草稿使用 `server/article-renderer.js`；微信客户端仍可能调整字体、外链和排版。

## 内置流程

- `article-structured`：规划大纲与配图说明，再生成正文。
- `article-editorial`：直接以编辑方式生成，可替换规划流程。
- `article-media`（顺序 20）：插入素材库中选中的图片。
- `article-imagegen`（25）：调用可选图片服务，生成一张主题插图并标注 AI 来源。
- `article-humanize`（30）：中文润色，减少空话与模板化句式，保护数字和链接，保留前后版本。不保证通过 AI 检测；事实和限定条件仍需人工审阅。
- `article-title`（40）：基于正文优化标题。

生成器只能选一个；增强插件可多选，按 `manifest.order` 排序执行。任务持久化保存输入选项、大纲、配图计划、步骤状态和插件归属。每一步增强完成后保存文章，后续失败也保留最近成功的草稿。润色等转换保留最近五次修改的前后版本；编辑器可查看最近一次并恢复，恢复后可继续查看上一版，修改需点击保存。

上传 PNG/JPEG（最大 8 MB）存入 `DATA_DIR/article-media`。图片说明和来源随图片保存。默认素材插入位置是开头及后续二级标题章节，编辑器可通过 Markdown 移动位置。文章配图默认启用 `article-illustration` 插件：`planImageSlots` 先让文章 agent 按小节决定配图类型、章节位置、检索词和来源优先级；类型包括真实照片、真实界面截图、流程/结构图、数据图表、时间线、概念插图与无需配图。模型不可用时按 `imageBriefs` 的关键词推断类型。

每个插图位按类型分流：
- 默认 `articleOptions.allowDrawn=false`：真实配图优先。`ensureSpecificQuery` 先把 `agent evaluation` 一类泛词改写为带热点原词或产品名的具体检索词；`discoverWebPages` 用该检索词搜索相关报道页，跟随 HTTP/JS/meta 跳转到真实页面，再提取页面原图；随后才尝试 Bing 图片搜索。找不到与正文主体对应的真实图片时，该位置留空。`findRealPhoto` 的通用实拍照片目录默认停用，只有 `ILLUSTRATION_PHOTO_CATALOG_ENABLED=1` 时启用。
- `photo` / `screenshot`：先抓取选题 `sources` 与 `evidence.hotspots` 指向的热点/证据页面，提取 `og:image`、`twitter:image` 和带 alt 的正文图片。`sourceImageAllowed` 会用 alt、图片文件名和页面标题确认类型，硬排除 logo、头像、二维码、图标、小图、占位图、教程封面、og-card 与推广图；通过硬约束的候选交给模型按当前小节选中并下载；模型把视频封面全部排除时，只允许相关性达标的来源页候选兜底。找不到合适真实图片就跳过该位置，不用生成图伪造现场。
- `articleOptions.allowDrawn=true`：`concept` / `diagram` / `chart` / `timeline` 不再先走泛化搜图，而是把文章标题、章节上下文、具体视觉 brief、检索词、文章样式和图片类型一起交给 `images/generations`；提示词强制单一主体、清晰构图、移动端可读，并禁止文字、logo、水印、海报、拼贴、虚构数据和泛化科技渐变。图片服务不可用时才由本地绘制对应类型的确定性示意图。真实照片与真实界面截图仍然只接受来源页或实拍图库，不用生成图伪造现场。
- 创作工作室的「找不到真实素材时允许绘制示意图」控制该开关；测试环境可用 `ILLUSTRATION_ALLOW_DRAWN=1`、`ILLUSTRATION_REAL_PHOTO_DISABLED=1` 固定走本地兜底。

下载沿用 `importMediaFromUrl` 的 HTTPS/逐跳内网校验/8MB/PNG-JPEG magic 校验；页面抓取也限制 HTTPS、跳转、1.5MB 和超时。图片插入到 `illustrationPlan` 指定的章节，没有合格图片时保留文字并记录跳过原因。已用图片键存入 `wechat.usedIllustrations`，跨文章去重。所有来源都写入本机素材库并出现在图片说明中，网络素材标注「发布前请核实授权」。用户已选本机素材时由 `article-media` 插图，`article-illustration` 不重复加图；`articleOptions.illustration:false` 可关闭自动配图。

每次检索都会记录搜索页 URL、候选来源页、图片 URL、相关性分数、模型选择理由和拒绝原因。文章编辑器「配图来源与检索网页」、任务步骤「检索高相关配图」和「运行日志 → media → 配图检索」展示同一份报告；更早之前生成的文章没有这段历史数据，只能看到素材来源。设置 `ILLUSTRATION_OPEN_LIBRARY_ONLY=1` 后，仅允许 `preferredDomains` 中开放图库的官方 CDN。

公众号草稿创建前会调用微信 `media/uploadimg` 上传正文图片；如果微信拒绝图片或凭据缺失，保留本地文章并显示失败原因。微信正文只显示微信域名的图片，因此：

- 外部链接图片在创作工作室用「从链接导入」转存到本机素材库（仅公开 HTTPS、逐跳校验重定向、拒绝内网地址、8MB 上限、PNG/JPEG magic 校验）。
- 正文中仍留有外部图片 URL 时，创建草稿会明确报错并提示导入，不静默丢图。
- 微信图片 URL 按 `AppID:素材ID` 缓存，重复创建草稿不会重复上传同一张图。
- 封面按「文章指定 → 环境变量 → 已上传封面素材」依次兜底。

## 图片服务

桌面设置 → 模型与公众号凭据 → AI 配图服务。填写服务地址（例如以 `/v1` 结尾）、模型名和 API Key；凭据通过现有 Electron 加密配置保存，不返回明文密钥。也可通过 `IMAGE_BASE_URL`、`IMAGE_MODEL`、`IMAGE_API_KEY` 配置。

接口要求为 `POST {IMAGE_BASE_URL}/images/generations`，请求体固定带 `response_format: b64_json`、`model`、`size` 与 `n: 1`。三项凭据齐全时插件才可选，缺任何一项都不可选，上传素材也不依赖图片服务。

响应支持两种形态，按顺序判定：

1. `data[0].b64_json`：直接解码保存。仅接受能解码为 PNG/JPEG 的字节。
2. `data[0].url`：**本机下载分支**。服务只返回图片地址时，插件用本机 `fetch` 再取一次（`Accept: image/png, image/jpeg`，跟随重定向，60 秒超时），并校验：

- 地址必须是 `http(s)://`；相对路径、`file:` 等协议直接失败。
- 响应 `Content-Type` 去除参数后必须是 `image/png` 或 `image/jpeg`，其它类型（含缺失）都拒绝，不落盘。
- `Content-Length` 与实际字节数都不能超过 8 MB；空响应当失败处理。
- 下载失败、类型不符或超限时整步失败并给出可读原因，**不会写入半张图**，也不会退回 b64 分支。

两种形态都失败时抛「图片服务未返回 b64_json 或 url 图片，请检查图片接口配置」。来源标注区分：b64 记为 `AI 生成 · {IMAGE_MODEL}`，url 分支额外标注「服务返回图片地址已下载」，便于事后区分图片来源。

### 尺寸与张数

| 变量 | 缺省 | 规则 |
| --- | --- | --- |
| `IMAGE_SIZE` | `1024x1024` | 形如 `1024x1024` 的 `数字x数字`；不匹配则回落到缺省值 |
| `IMAGE_COUNT` | `1` | 正整数，上限 4；非法或 ≤0 视为 1 |

图片提示词会根据 `IMAGE_SIZE` 自动匹配方形、横向或竖向构图，不再出现提示词要求横图但接口请求方图的冲突。若图片服务支持横向尺寸，公众号正文通常可使用 `IMAGE_SIZE=1792x1024`；不支持时保留默认 `1024x1024` 也能正常工作。

`IMAGE_COUNT > 1` 时逐张调用图片接口（每次请求仍为 `n: 1`），按大纲 `imageBriefs` 顺序取配图说明；说明不够时重复使用第一条，没有大纲时用文章标题生成默认说明。多图插入时正文第一段前放第一张，其余依次插入后续 `##` 章节开头。任一张失败都会让整步失败，已保存的图片留在素材库中不删除，由用户自行清理。

## 开发新插件

这是项目内的开发者扩展接口，目前没有插件安装市场或第三方代码隔离沙箱。可信插件放入 `server/article-plugins/`，在 `createArticlePlugins()` 中注册；不需要改任务编排代码。内置插件与服务端同进程运行，属于随应用打包的可信代码。

`permissions` 是 manifest 中的声明数组，`PluginRegistry.invoke()` 按 action 默认表校验：action `generate` 需要 `model.generate`，action `transform` 需要 `article.transform`；声明 `model.use` 能力还额外要求 `model.generate`。缺少所需权限时调用抛出「插件 X 未声明执行 action Y 所需权限 Z」。这套校验与自定义插件沙箱同属应用内约束，运行边界是应用进程本身。

`manifest.capabilities` 可选，未声明时按插件 type 推断：`article-generator` 推断为 `['article.generate', 'model.use']`，`article-enhancer` 推断为 `['article.transform', 'model.use']`。`PluginRegistry.findByCapability()` 返回启用且声明该能力的插件，按 `manifest.order` 稳定排序，Agent 工作流按能力槽位发现插件。

```js
{
  manifest: {
    id: 'my-generator', name: '我的生成器', version: '1.0.0',
    apiVersion: '1', type: 'article-generator',
    description: '替换整篇文章生成流程', actions: ['generate'],
    capabilities: ['article.generate', 'model.use'],
    permissions: ['model.generate'], events: [], configSchema: {},
  },
  async execute(action, { topic, profile, options }, context) {
    return context.step('自定义写作', async () => ({
      title: '标题', digest: '摘要', content: 'Markdown 正文',
      reasoningSummary: '简短编辑依据，不是内部思考过程',
    }));
  },
}
```

所有插件调用统一经过 `PluginRegistry.invoke()` 构造上下文：`context.step` 与 `context.log` 始终可用；只有声明 `model.use` 能力时才注入受限 `context.model`，包含 `generateArticle`、`planArticle`、`refineArticle`、`articleJson` 四个方法，内置配图链使用 `articleJson`，其余模型能力不暴露。

增强插件使用 `type: 'article-enhancer'`、`actions: ['transform']`、`capabilities: ['article.transform', 'model.use']`，接收 `{article, options}`，返回 `{...article, content: newContent}`。可调用 `context.model` 和 `context.step(label, asyncAction)`。需保留文章已有元数据。`options` 包含 `styleId`、`generatorId`、`enhancerIds`、`mediaIds`，生成任务还传入 `prompt`。正文最大 100,000 字符；标题、摘要、正文均必须是非空字符串。图片引用使用素材库返回的 `/api/media/{id}/file`。

创作工作室自动选用最合适的生成器，不再提供生成器下拉框；新增强插件自动出现在选择区及编辑器（素材配图由专用素材控件处理）。插件中心可查看内置实现源码，也可以新增 `article-enhancer` 类型的本机自定义插件；自定义代码在受限上下文中执行，保存前必须用示例文章试运行，详见 [插件中心说明](plugin-center.md)。禁用插件会阻止后续调用。版本号与文章输出一起保存；重跑使用相同选项，但执行当前已注册的插件版本。

### 应用内开发指南

应用内的开发文档入口是侧栏「管理 → 插件开发」（hash 路由 `#plugin-guide`），插件中心工具栏的「开发指南」按钮也可进入。页面内容静态写在前端，展示 manifest 契约、capabilities / actions / permissions 对照、统一插件 context、内置与自定义插件示例、Agent 能力槽位、插件 API、测试命令与安全边界。本 Markdown 文档保留为文章生成与增强插件的专题深度说明，页面内容独立维护。

## 验证

`npm test` 覆盖插件顺序、替换生成器、失败保留草稿、渲染清理、图片上传与润色保护。`electron scripts/check-article-ui.cjs` 使用临时 SQLite 和本机模拟模型服务，验证样式选择、素材上传、生成、编辑、对比恢复及移动端布局；`node scripts/check-plugin-ui.cjs` 验证内置源码查看、自定义插件试运行和保存删除。两者不使用真实账号或收费服务。

## 流式模型请求

正文生成、大纲规划、中文润色与标题优化向模型接口发送 `stream: true`，按 SSE 事件逐段接收并拼接 `delta.content`。推理字段不写入正文。收到正常结束标记后再解析 JSON、校验并保存；截断、异常或网络中断不会用半篇内容覆盖原文。页面仍在步骤完成后显示最终结果，此调整针对模型与本机服务之间的数据传输。

连续 120 秒没有收到数据时中止；有数据时重置空闲计时，单次请求最多 10 分钟。兼容服务若忽略流式参数、返回普通 JSON，仍能解析，但不具备持续传输的效果。上游在建立流式连接前返回 504 时仍会报错，不自动重复发起可能计费的请求。
