// 应用内「插件开发指南」的静态内容。纯数据模块，可被 node --test 直接导入。
// 所有示例与阈值以 0.3.x 插件运行时为准；前端只做文本渲染，不执行这些字符串。

export const PLUGIN_GUIDE_NAV = [
  { id: 'start', label: '快速开始' },
  { id: 'contract', label: 'Manifest 契约' },
  { id: 'capabilities', label: '能力与权限' },
  { id: 'context', label: '统一上下文' },
  { id: 'builtin', label: '内置插件' },
  { id: 'custom', label: '自定义插件' },
  { id: 'agent', label: 'Agent 槽位' },
  { id: 'api', label: 'API 与试运行' },
  { id: 'testing', label: '测试与排错' },
];

export const PLUGIN_GUIDE_TABLES = {
  fields: {
    columns: ['字段', '要求', '说明'],
    rows: [
      ['id', '唯一字符串', '注册表按 ID 查找插件；自定义插件 ID 以 custom- 开头。'],
      ['name / version / apiVersion', '必填', 'apiVersion 当前固定为 1；界面展示名称与版本。'],
      ['type', '六种类型之一', 'article-generator、article-enhancer、topic-generator、source、publisher、analyzer。'],
      ['description / configSchema / events / order', '建议填写', 'order 决定能力槽位与增强链的稳定顺序。'],
      ['actions', '字符串数组', 'registry.invoke 只接受已声明 action。'],
      ['permissions', '字符串数组', '按 action 默认表校验；缺失数组时由能力/action 推断。'],
      ['capabilities', '可选字符串数组', '按白名单声明；缺省时按 type 推断。'],
      ['topicGeneration', '选题生成器专用', 'topic-generator 必须声明 steps、requiresHotspots、requiresArticles。'],
    ],
  },
  capabilities: {
    columns: ['能力', '默认关联权限', '作用'],
    rows: [
      ['article.generate', 'model.generate', '生成整篇文章。'],
      ['article.transform', 'article.read、article.transform', '接收并改写已有文章。'],
      ['topic.generate', 'model.generate、wechat.metrics.read', '生成选题候选。'],
      ['source.discover', 'topic.read', '采集选题来源与引用。'],
      ['content.validate', 'content.read', '输出内容检查项。'],
      ['publish.wechat', '公众号草稿、发布、素材相关权限', '创建草稿、提交发布、查询状态。'],
      ['model.use', 'model.generate', '允许注册表注入受控模型 facade。'],
    ],
  },
  types: {
    columns: ['type', '推断 capabilities', '常用 action'],
    rows: [
      ['article-generator', 'article.generate、model.use', 'generate'],
      ['article-enhancer', 'article.transform、model.use', 'transform'],
      ['topic-generator', 'topic.generate', 'generate'],
      ['source', 'source.discover', 'discover'],
      ['publisher', 'publish.wechat', 'createDraft、submitPublish、queryPublishStatus 等'],
      ['analyzer', 'content.validate', 'validate'],
    ],
  },
  actions: {
    columns: ['action', '必需权限', '说明'],
    rows: [
      ['generate', 'model.generate', '生成文章或选题。'],
      ['transform', 'article.transform', '改写文章；content.validate 的 transform 回退路径需要 content.read。'],
      ['validate', 'content.read', '内容质检或发布前校验。'],
      ['discover', 'topic.read', '读取选题来源。'],
      ['createDraft', 'wechat.draft.write', '创建公众号草稿。'],
      ['submitPublish', 'wechat.publish', '提交正式发布。'],
      ['queryPublishStatus', 'wechat.publish', '查询发布状态。'],
      ['listDrafts', 'wechat.draft.read', '列出公众号草稿。'],
      ['deleteDraft', 'wechat.draft.delete', '删除公众号草稿。'],
      ['uploadCover', 'wechat.asset.write', '上传封面素材。'],
    ],
  },
  customCapabilities: {
    columns: ['能力', '入口函数', '返回值'],
    rows: [
      ['article.transform', 'transform(input, context)', '完整文章对象，至少含非空 title、digest、content。'],
      ['content.validate', 'validate(input, context)', '{ checks: [{ name, status, detail }] }。'],
      ['model.use', '任意已声明入口', 'context.model 提供 generateArticle、planArticle、refineArticle。'],
    ],
  },
  context: {
    columns: ['context 字段', '何时可用', '约束'],
    rows: [
      ['step(name, action)', '始终', '优先使用宿主传入的 step，否则直接执行 action。'],
      ['log(message)', '始终', '写入运行日志或 logger，截断到 300 字符。'],
      ['model', '仅 capabilities 含 model.use', '内置 facade 含 generateArticle、planArticle、refineArticle、articleJson；自定义沙箱只暴露前三个。'],
      ['readSnapshots / setEvidence / generateTopics', '选题宿主传入时', 'createPluginContext 保留宿主字段，供 topic-generator 专用链使用。'],
      ['workflowId / now / idempotencyKey / idempotent', '调用方传入时', '保留任务与幂等发布上下文。'],
    ],
  },
  slots: {
    columns: ['槽位', '发现的能力', '工作流行为'],
    rows: [
      ['采集', 'source.discover', '逐个调用 discover，取首个返回 sourceCount 的结果；全部不可用时宿主兜底。'],
      ['质检', 'content.validate', '执行全部 analyzer，清洗并合并 checks；每个插件写一条任务步骤。'],
      ['发布', 'publish.wechat', '取首个可用发布器；workflow.publication.pluginId 让草稿与正式发布复用同一渠道。'],
    ],
  },
  api: {
    columns: ['方法', '路径', '用途'],
    rows: [
      ['GET', '/api/plugins', '列出插件 manifest、启用状态与 capabilities。'],
      ['GET', '/api/plugins/:id/source', '查看内置插件专属片段/入口函数，或自定义插件完整代码与 manifest.capabilities。'],
      ['POST', '/api/plugins/custom/validate', '按 capabilities 用示例文章试运行代码。'],
      ['POST', '/api/plugins/custom', '校验并保存新自定义插件。'],
      ['PUT', '/api/plugins/custom/:id', '更新自定义插件并重新注册。'],
      ['DELETE', '/api/plugins/custom/:id', '删除自定义插件。'],
      ['PATCH', '/api/plugins/:id', '启用或停用插件。'],
    ],
  },
  errors: {
    columns: ['现象', '常见原因', '处理'],
    rows: [
      ['插件 X 未声明执行 action Y 所需权限 Z', 'manifest.permissions 缺少默认表权限，或 model.use 缺少 model.generate', '补齐权限数组；保留显式声明时不会自动追加。'],
      ['插件必须定义 async function transform / validate', '勾选能力与代码入口不一致', '补上对应函数，或取消未实现能力的勾选。'],
      ['插件执行超过 2 秒 / 120 秒（超时）', '异步操作超过预算', '缩短同步计算；model.use 放宽到 120 秒，试运行不会调用真实模型。'],
      ['validate 必须返回 { checks: [...] }', '返回值不是对象或 checks 不是数组', '返回 checks 数组，status 只用 passed、warning、failed。'],
      ['checks 项被丢弃', 'name / status / detail 不合规', 'name ≤ 60 字符、detail ≤ 200 字符，status 使用白名单值。'],
      ['Action not declared / Plugin unavailable', 'action 未写入 manifest.actions，或插件已停用', '检查 manifest、启停设置与注册表。'],
    ],
  },
};

export const PLUGIN_GUIDE_CODE = {
  manifest: String.raw`// 内置可信插件的最小 manifest：capabilities 可省略，由 type 推断。
const manifest = {
  id: 'my-enhancer', name: '我的增强器', version: '1.0.0', apiVersion: '1',
  type: 'article-enhancer',
  description: '在正文末尾加入来源提示',
  capabilities: ['article.transform', 'model.use'],
  permissions: ['article.read', 'article.transform', 'model.generate'],
  actions: ['transform'], events: ['article.generated'],
  configSchema: {}, order: 50,
};`,
  execute: String.raw`// execute 只接收已声明 action；context 由 PluginRegistry.invoke 统一构造。
async function execute(action, input, context) {
  const { article, options } = input;
  context.log('开始增强：' + options.styleId);
  return context.step('加入来源提示', async () => ({
    ...article,
    content: article.content + '\n\n> 本文由稿序本机生成。',
  }));
}`,
  custom: String.raw`// 自定义插件：勾选 article.transform 与 content.validate 时同时定义两个入口。
async function transform(input, context) {
  const { article, options } = input;
  context.log('样式：' + options.styleId);
  return { ...article, content: article.content + '\n\n> 自定义增强内容。' };
}

async function validate(input, context) {
  context.log('开始质检');
  return {
    checks: [
      { name: '标题长度', status: 'passed', detail: input.article.title },
      { name: '分段建议', status: 'warning', detail: '建议增加二级标题。' }
    ]
  };
}`,
  model: String.raw`// 勾选 model.use 后，自定义沙箱的 context.model 只提供三个受控方法。
async function transform(input, context) {
  const revised = await context.model.refineArticle(input.article, 'humanize');
  return {
    ...input.article,
    title: revised.title || input.article.title,
    content: revised.content || input.article.content,
  };
}`,
  api: String.raw`// 试运行：保存接口会在写入 SQLite 前执行同一组入口校验。
const response = await fetch('/api/plugins/custom/validate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    name: '试运行',
    code: sourceCode,
    capabilities: ['article.transform', 'content.validate'],
  }),
});
const result = await response.json();
// result.article 是 transform 输出；result.checks 是 validate 输出。`,
};

export const PLUGIN_GUIDE_SECTIONS = [
  {
    id: 'start', eyebrow: '01 / START', title: '快速开始',
    lead: '按信任边界选择扩展方式：内置可信代码、应用内自定义代码，或声明能力后接入 Agent 工作流。',
    blocks: [
      { type: 'cards', items: [
        { tag: '可信服务器代码', title: '内置插件', text: '在 server/ 下写模块并注册到 createBuiltInPlugins，与服务端同进程运行。' },
        { tag: '应用内沙箱', title: '自定义插件', text: '在插件中心勾选能力，编写 transform / validate，试运行通过后保存到本机 SQLite。' },
        { tag: '能力槽位', title: 'Agent 扩展', text: '用 capabilities 让插件进入选题采集、内容质检或发布渠道槽位。' },
      ] },
      { type: 'steps', items: ['确认扩展目标与 type', '声明 actions、permissions、capabilities', '实现 execute 或自定义入口', '试运行 / 单测 / e2e / GUI 回归', '打包并验证 app.asar'] },
      { type: 'note', title: '信任边界', text: '内置插件是可信服务器代码；自定义插件运行在 node:vm 应用内隔离层。两者都不构成操作系统级沙箱。', tone: 'warning' },
    ],
  },
  {
    id: 'contract', eyebrow: '02 / CONTRACT', title: 'Manifest 契约',
    lead: 'PluginRegistry.register 会校验基础字段、topic-generator / article 插件契约，并补齐 capabilities 与缺省 permissions。',
    blocks: [
      { type: 'table', table: 'fields', caption: 'manifest 字段' },
      { type: 'code', code: 'manifest', caption: '最小内置插件 manifest' },
      { type: 'paragraph', text: '显式 permissions 数组会按默认表校验；缺少数组时由 capabilities 与 actions 推断。capabilities 含 model.use 时还必须声明 model.generate。' },
    ],
  },
  {
    id: 'capabilities', eyebrow: '03 / CAPABILITIES', title: '能力与权限',
    lead: 'capabilities 描述插件能做什么；actions 描述可被调用的方法；permissions 是 action 执行前的默认表校验依据。',
    blocks: [
      { type: 'table', table: 'capabilities', caption: '能力白名单（7 项）' },
      { type: 'table', table: 'types', caption: 'type 到默认能力的映射' },
      { type: 'table', table: 'actions', caption: 'action 到必需权限的映射' },
      { type: 'note', title: '发现顺序', text: 'findByCapability 返回已启用插件，按 manifest.order 稳定排序。旧插件未声明 capabilities 时按 type 推断。', tone: 'info' },
    ],
  },
  {
    id: 'context', eyebrow: '04 / CONTEXT', title: '统一上下文',
    lead: '所有调用都经过 PluginRegistry.invoke：createPluginContext 统一注入 step / log，并只在声明 model.use 时注入受控 model。',
    blocks: [
      { type: 'table', table: 'context', caption: 'execute 可见的 context' },
      { type: 'code', code: 'execute', caption: '内置 execute 示例' },
      { type: 'paragraph', text: '调用成功后写 plugin.invoked，失败写 plugin.invoke_failed；审计只记录插件 ID、名称、action 与错误摘要。' },
    ],
  },
  {
    id: 'builtin', eyebrow: '05 / BUILT-IN', title: '内置可信插件',
    lead: '内置插件适合访问本机素材、公众号接口、RSS 与模型网关。新增模块后在 createBuiltInPlugins 中注册即可。',
    blocks: [
      { type: 'list', items: [
        'article-generator / article-enhancer：进入 generateWithPlugins 链，按 options 与 order 执行。',
        'topic-generator：专用链保留 readSnapshots、setEvidence、generateTopics，并校验 topicGeneration.steps。',
        'source / analyzer / publisher：由 Agent 按能力槽位发现，工作流不再绑定具体插件 ID。',
      ] },
      { type: 'paragraph', text: '内置模型的 facade 包含 generateArticle、planArticle、refineArticle、articleJson；generateTopics 等更宽能力不会注入。插件中心的源码查看器只显示插件专属实现片段与入口函数。' },
      { type: 'note', title: '源码可读', text: 'GET /api/plugins/:id/source 返回 snippetCode、真实行号与 entryCode。发布器只展示注册片段，共享实现类不在界面中展示。', tone: 'info' },
    ],
  },
  {
    id: 'custom', eyebrow: '06 / CUSTOM', title: '自定义插件',
    lead: '应用内编辑器保存 name、description、code 与 capabilities；旧记录缺少 capabilities 时按 article.transform 兼容。',
    blocks: [
      { type: 'table', table: 'customCapabilities', caption: '自定义插件可用能力' },
      { type: 'code', code: 'custom', caption: 'transform + validate 双入口' },
      { type: 'code', code: 'model', caption: 'model.use 受控调用' },
      { type: 'paragraph', text: 'transform 返回完整文章；validate 返回 checks。checks 的 name ≤ 60 字符、detail ≤ 200 字符，status 只允许 passed、warning、failed，非法项会被丢弃。' },
      { type: 'note', title: '沙箱预算', text: '静态检查拒绝 require、process、global、fetch、import、eval、Function、constructor 等。代码 40KB、输入输出 200KB、同步 500ms；异步默认 2s，声明 model.use 时 120s。', tone: 'warning' },
    ],
  },
  {
    id: 'agent', eyebrow: '07 / AGENT SLOTS', title: 'Agent 槽位',
    lead: 'Agent 工作流按能力发现插件，插件无需调用 agent.runTool，也不需要让模型做 function calling。',
    blocks: [
      { type: 'table', table: 'slots', caption: '三个工作流槽位' },
      { type: 'flow', items: ['planning', 'collecting → source.discover', 'drafting → 文章插件链', 'validating → content.validate', 'publishing → publish.wechat'] },
      { type: 'paragraph', text: '多个 analyzer 的 checks 会合并进 workflow.result.quality；publication.pluginId 让 submitPublish 与 queryPublishStatus 复用创建草稿的发布渠道。' },
    ],
  },
  {
    id: 'api', eyebrow: '08 / API', title: 'API 与试运行',
    lead: '插件中心通过本机 API 读取源码、试运行代码并管理自定义插件记录。',
    blocks: [
      { type: 'table', table: 'api', caption: '插件中心 API' },
      { type: 'code', code: 'api', caption: '试运行请求示例' },
      { type: 'paragraph', text: '试运行按勾选能力调用示例文章：transform 输出 result.article，validate 输出 result.checks。model.use 试运行使用无网络模型桩，保存接口会再次校验。' },
    ],
  },
  {
    id: 'testing', eyebrow: '09 / QA', title: '测试与排错',
    lead: '代码改动完成后按项目发布节奏执行构建、回归、GUI 检查、打包签名与提交。',
    blocks: [
      { type: 'steps', items: [
        'npm run build：验证 Vite 产物。',
        'npm test：server/*.test.js 与 electron/*.test.js。',
        'node scripts/e2e-api.mjs：真实本机服务与临时 SQLite。',
        'npm run test:ui:plugins：源码查看器、能力勾选、开发指南页与 390px 布局。',
        'electron-builder → codesign → ZIP → git commit。',
      ] },
      { type: 'table', table: 'errors', caption: '常见错误' },
      { type: 'note', title: '安全提醒', text: '只运行自己编写并确认的自定义代码。node:vm 是应用内隔离层，不替代操作系统级沙箱；不要粘贴来源不明代码。', tone: 'warning' },
    ],
  },
];
