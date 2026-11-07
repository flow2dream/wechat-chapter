# 选题生成插件 API v1

选题中心通过现有 `PluginRegistry` 列举、启停和调用 `topic-generator` 插件。UI 从 `GET /api/topics/generators` 获取清单，向 `POST /api/topics/discover` 提交 `{ pluginId, start, end, prompt }`。不指定插件时使用第一个启用的生成器；不回退至已停用插件。启停状态使用现有 `plugin:<id>` 设置持久化。进行中的任务完成前不允许启动其他生成器；停用不取消已开始的任务。

现有实现：

- `topic-hot-reading`：热点＋阅读分析，使用百度官方热搜及本机阅读记录。
- `topic-reading`：阅读表现选题，仅使用本机阅读记录，不请求热榜。样本为空会明确失败。
- 旧 `topic-radar` 仍负责向文章工作流提供现有选题资料，不是生成器。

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
  - 热点：`{id,title,url,platform,rank,heat,fetchedAt}`；链接须为 HTTP(S)。
  - 文章：`{id,title,value,metric,mode,days,lastObservedAt,publishedAt}`；value 须为非负有限数字。
- `generateTopics({prompt,profile,existingTitles,evidence})`：使用已配置模型，记录模型名称。`evidence.requiresHotspots:false` 允许不引用热点。
- 返回 `recommendations` 最多 20 条：`{title,category,summary,angle,tags,score,reasoningSummary,verificationNotes,hotspotIds,articleIds}`。引用 ID 必须存在于本次 evidence。

宿主在插件执行结束后统一校验引用、标题精确去重并入库。requiresHotspots/Articles 为 true 时必须引用对应证据；存在文章样本时必须引用文章。未知引用会被拒绝，不能用模型虚构来源。宿主统一补全状态、时间、UUID 和插件归属，不接受插件覆盖这些字段。

任务与选题均保存插件 ID、名称、版本。历史记录展示当时插件信息，停用或升级不会改写旧记录。进度、输入、推荐摘要及筛除原因由统一界面展示；这不是模型内部思维过程。旧版没有插件字段的记录仍可查看。
