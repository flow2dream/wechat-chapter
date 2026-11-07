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

上传 PNG/JPEG（最大 8 MB）存入 `DATA_DIR/article-media`。图片说明和来源随图片保存。默认素材插入位置是开头及后续二级标题章节，编辑器可通过 Markdown 移动位置。公众号草稿创建前会调用微信 `media/uploadimg` 上传正文图片；如果微信拒绝图片或凭据缺失，保留本地文章并显示失败原因。

## 图片服务

桌面设置 → 模型与公众号凭据 → AI 配图服务。填写服务地址（例如以 `/v1` 结尾）、模型名和 API Key；凭据通过现有 Electron 加密配置保存，不返回明文密钥。也可通过 `IMAGE_BASE_URL`、`IMAGE_MODEL`、`IMAGE_API_KEY` 配置。

接口要求为 `POST {IMAGE_BASE_URL}/images/generations`，支持 `response_format: b64_json` 并返回 `data[0].b64_json`。仅支持返回 PNG/JPEG 字节的兼容服务；不下载服务返回的任意 URL。未配置时插件不可选，上传素材不依赖图片服务。

## 开发新插件

这是项目内的开发者扩展接口，目前没有插件安装市场或第三方代码隔离沙箱。可信插件放入 `server/article-plugins/`，在 `createArticlePlugins()` 中注册；不需要改任务编排代码。插件与服务端同进程运行，permissions 仅作声明。

```js
{
  manifest: {
    id: 'my-generator', name: '我的生成器', version: '1.0.0',
    apiVersion: '1', type: 'article-generator',
    description: '替换整篇文章生成流程', actions: ['generate'],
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

增强插件使用 `type: 'article-enhancer'`、`actions: ['transform']`，接收 `{article, options}`，返回 `{...article, content: newContent}`。可调用 `context.model` 和 `context.step(label, asyncAction)`。需保留文章已有元数据。`options` 包含 `styleId`、`generatorId`、`enhancerIds`、`mediaIds`，生成任务还传入 `prompt`。正文最大 100,000 字符；标题、摘要、正文均必须是非空字符串。图片引用使用素材库返回的 `/api/media/{id}/file`。

新生成器自动出现在创作工作室的下拉框；新增强插件自动出现在选择区及编辑器（素材配图由专用素材控件处理）。禁用插件会阻止后续调用。版本号与文章输出一起保存；重跑使用相同选项，但执行当前已注册的插件版本。

## 验证

`npm test` 覆盖插件顺序、替换生成器、失败保留草稿、渲染清理、图片上传与润色保护。`electron scripts/check-article-ui.cjs` 使用临时 SQLite 和本机模拟模型服务，验证样式选择、素材上传、生成、编辑、对比恢复及移动端布局，不使用真实账号或收费服务。

## 流式模型请求

正文生成、大纲规划、中文润色与标题优化向模型接口发送 `stream: true`，按 SSE 事件逐段接收并拼接 `delta.content`。推理字段不写入正文。收到正常结束标记后再解析 JSON、校验并保存；截断、异常或网络中断不会用半篇内容覆盖原文。页面仍在步骤完成后显示最终结果，此调整针对模型与本机服务之间的数据传输。

连续 120 秒没有收到数据时中止；有数据时重置空闲计时，单次请求最多 10 分钟。兼容服务若忽略流式参数、返回普通 JSON，仍能解析，但不具备持续传输的效果。上游在建立流式连接前返回 504 时仍会报错，不自动重复发起可能计费的请求。
