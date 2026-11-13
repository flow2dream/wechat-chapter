# 插件中心：查看实现与编写自定义插件

插件中心位于侧栏「管理 → 插件中心」。它提供三类能力：查看内置插件的真实代码实现、编写并试运行本机自定义插件，以及让插件按声明能力接入 Agent 工作流。

所有插件调用都经过 `PluginRegistry.invoke()` → `createPluginContext()`：注册表按 `manifest.capabilities` 构造统一插件上下文，始终提供 `step` / `log`，仅声明 `model.use` 时注入受限 model facade，并按 action 校验声明权限、写入 `plugin.invoked` / `plugin.invoke_failed` 审计；工作流只按能力槽位发现插件，不再绑定具体插件 ID。

## 使用文档 / 开发文档导航

本文件是插件中心的使用文档，覆盖内置插件源码查看、自定义插件编写与试运行、持久化和插件 API。插件开发文档入口是应用内页面：侧栏「管理 → 插件开发」（hash 路由 `#plugin-guide`），插件中心工具栏的「开发指南」按钮也可进入。该页面内容静态写在前端，展示 manifest 契约、capabilities / actions / permissions 对照、统一插件 context、内置与自定义插件示例、Agent 能力槽位、插件 API、测试命令与安全边界。[文章插件](article-plugins.md)与[选题插件](topic-generator-plugins.md)两份 Markdown 文档保留为对应专题的深度说明。

![应用内插件开发指南](images/plugin-development-guide.png)

目录项使用前端按钮和 `scrollIntoView()` 做页内滚动，保持应用路由 `#plugin-guide`，避免页内锚点改写全局 hash 后跳回首页。

## 内置插件源码查看

每个插件行都有「查看代码」。源码查看器只有两个视图，弹窗默认打开「插件实现」：

- 「插件实现」按 `manifest.id` 从定义文件截取当前插件的专属代码块，显示源文件真实起止行号；
- 「入口函数」显示运行时 `execute` / `transform` 函数源码，行号从 1 开始；
- 展示源文件路径、只读状态和「复制代码」按钮；
- JavaScript 语法高亮：关键字、字符串、注释、数字、函数名、内置对象、运算符各有独立颜色。

默认视图按插件 ID 定位定义片段，每个插件看到的都是自己的代码。发布器插件只展示 [server/plugin-registry.js](../server/plugin-registry.js) 中的注册片段；`WechatPublisher` 类属于共享实现，不在源码查看器中展示。

高亮由轻量 tokenizer [src/plugin-syntax.js](../src/plugin-syntax.js) 生成，源码文本按 React 文本节点渲染，源码内容不会作为 HTML 执行。接口为 `GET /api/plugins/:id/source`，内置插件返回 `snippetCode`、`snippetStartLine`、`snippetEndLine`、`snippetFile`、`sourceFile` 与 `entryCode`；自定义插件的 `snippetCode` 与 `entryCode` 都是完整用户代码，并附当前 `manifest`。

![插件专属实现片段](images/plugin-source.png)

## 插件能力与 Agent 槽位

插件通过 `manifest.capabilities` 声明能力。插件中心编辑器提供三个勾选项，对应能力白名单：

- `article.transform`（默认勾选）：文章增强，入口为 `async transform(input, context)`；
- `content.validate`：Agent 质检，入口为 `async validate(input, context)`，声明的插件会进入 Agent 工作流的 validating 槽位，与内置 `content-quality` 一起执行内容质检；
- `model.use`：声明后插件上下文注入受限 `ctx.model`；自定义插件只暴露 `generateArticle`、`planArticle`、`refineArticle` 三个方法，内置配图链另受控使用 `articleJson`。

未声明 `capabilities` 的插件按类型推断能力；旧自定义插件记录缺少该字段时按 `['article.transform']` 读取，保持旧数据可用。保存与试运行都按所选能力验证：声明 `article.transform` 时代码必须定义 `transform`，声明 `content.validate` 时必须定义 `validate`；未声明的能力入口即使存在也不会被调用。

Agent 工作流按能力槽位发现插件，内置槽位包括：

- `source.discover`：选题来源采集（如 `topic-radar`）；
- `content.validate`：内容质检（如 `content-quality` 与声明该能力的自定义插件）；
- `publish.wechat`：公众号发布（如 `wechat-publisher`）。

## 自定义文章增强插件

点击「新建自定义插件」可以填写名称、说明、能力勾选和 JavaScript 代码。编辑器使用透明文本域叠在同字体、同行距的高亮层上，输入时实时显示代码颜色，光标、选择和滚动仍由文本域控制。默认代码模板同时包含 `transform` 与 `validate` 两个入口，未勾选对应能力时入口不会被调用。保存后插件会出现在「文章增强」分组，也会进入创作工作室的按需增强列表和文章编辑器工具栏；只声明 `content.validate` 的插件进入 Agent 质检槽位。

声明 `article.transform` 时代码必须定义：

```js
async function transform(input, context) {
  const { article, options } = input;
  context.log('正在处理：' + options.styleId);
  return {
    ...article,
    content: article.content + '\n\n> 自定义插件添加的内容。'
  };
}
```

声明 `content.validate` 时代码还需定义：

```js
async function validate(input, context) {
  return {
    checks: [
      { name: '示例检查', status: 'passed', detail: '正文结构正常。' }
    ]
  };
}
```

`input` 包含 `article`、`options`、`topic`。`transform` 返回值必须是完整文章对象，至少保留非空的 `title`、`digest`、`content`；`validate` 返回 `{ checks: [{ name, status, detail }] }`。`context` 提供 `step(name, action)` 和 `log(message)`；只有声明 `model.use` 时才会出现 `context.model`。

![自定义插件编辑器与试运行结果](images/plugin-editor.png)

## 保存前试运行

点击「试运行」会用内置示例文章按勾选的能力执行入口：声明 `article.transform` 时执行 `transform`，界面显示输出正文片段和 `context.log` 日志；声明 `content.validate` 时执行 `validate`，界面显示 checks 摘要（如「N 项检查：X 通过 / Y 建议」）与日志。保存接口会再次执行校验，校验失败的代码不会写入本机数据库。

自定义代码在本机 `node:vm` 上下文中运行。上下文禁用字符串代码生成和 WebAssembly，并显式移除 `require`、`process`、`global`、`globalThis`、`fetch`、`Buffer`、定时器等宿主对象。静态检查还会拒绝 `import`、`eval`、`Function`、`constructor`。同步代码超时 500ms，异步代码总超时 2s（声明 `model.use` 时放宽到 120s）；代码最长 40,000 字符，输入输出最长 200KB。

这套限制面向本机用户自己编写并确认的代码。`node:vm` 属于应用内隔离层，不能替代操作系统级沙箱；不要粘贴来源不明的代码。

## 持久化与生命周期

自定义插件记录保存在 SQLite `settings` 表的 `plugins.custom` 键中，`capabilities` 随记录一起持久化，启停状态使用 `plugin:<id>` 键。应用启动时重新注册所有已保存插件；编译失败的插件会跳过并保留记录，方便在界面中编辑修复。

接口：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/plugins/:id/source` | 查看内置或自定义插件源码；自定义分支返回完整 `manifest` |
| `POST` | `/api/plugins/custom/validate` | 按能力用示例文章试运行代码 |
| `POST` | `/api/plugins/custom` | 校验并保存新插件（含 `capabilities`） |
| `PUT` | `/api/plugins/custom/:id` | 更新自定义插件（含 `capabilities`） |
| `DELETE` | `/api/plugins/custom/:id` | 删除自定义插件 |
| `PATCH` | `/api/plugins/:id` | 启用或停用任意插件 |

每次创建、更新、删除都会写入审计日志；启停与插件中心其他操作共用同一审计格式。

## 验证

- `node --test server/custom-plugins.test.js`：沙箱、输出校验、capabilities 持久化、注册表与源码读取；
- `node --test server/plugin-sources.test.js`：按插件 ID 截取专属片段与真实行号；
- `node --test electron/plugin-syntax.test.js`：关键字、字符串、注释、跨行块注释、模板字符串、原文还原与行数上限；
- `node --test electron/plugin-guide.test.js`：应用内开发指南的章节、能力/action 表、代码示例与排错表；
- `node scripts/e2e-api.mjs`：不同插件源码片段差异、源码字段收敛、自定义能力试运行、创建、文章转换、启停、更新、删除的 API 闭环；
- `npm run test:ui:plugins`：Electron 界面检查，覆盖默认插件专属片段、不同插件片段差异、真实行号、无共享模块按钮、两个视图标签、应用内开发指南页与代码高亮、目录点击保持路由并滚动到目标章节、能力勾选默认值与回显、validate 试运行 checks 摘要、编辑器实时高亮、试运行结果、保存、删除和 390px 布局。
