# 插件中心：查看实现与编写自定义插件

插件中心位于侧栏「管理 → 插件中心」。它提供两类能力：查看内置插件的真实代码实现，以及在软件里编写、试运行、保存和管理本机自定义文章增强插件。

## 内置插件源码查看

每个插件行都有「查看代码」。弹窗显示：

- 入口函数：`execute`（或自定义插件的 `transform`）的实际函数源码；
- 完整实现文件：对应的 `server/*.js` 源文件，带行号；
- 源文件路径和只读状态；
- 「复制代码」按钮；
- JavaScript 语法高亮：关键字、字符串、注释、数字、函数名、内置对象、运算符各有独立颜色。

高亮由轻量 tokenizer [src/plugin-syntax.js](../src/plugin-syntax.js) 生成，源码文本按 React 文本节点渲染，源码内容不会作为 HTML 执行。

内置实现按类型映射到 [server/article-plugins/index.js](../server/article-plugins/index.js)、[server/topic-plugins/index.js](../server/topic-plugins/index.js)、[server/wechat-publisher.js](../server/wechat-publisher.js) 或 [server/plugin-registry.js](../server/plugin-registry.js)。接口为 `GET /api/plugins/:id/source`。

![内置插件源码查看](images/plugin-source.png)

## 自定义文章增强插件

点击「新建自定义插件」可以填写名称、说明和 JavaScript 代码。编辑器使用透明文本域叠在同字体、同行距的高亮层上，输入时实时显示代码颜色，光标、选择和滚动仍由文本域控制。保存后插件会出现在「文章增强」分组，也会进入创作工作室的按需增强列表和文章编辑器工具栏。

代码必须定义：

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

`input` 包含 `article`、`options`、`topic`。返回值必须是完整文章对象，至少保留非空的 `title`、`digest`、`content`。`context` 只提供 `step(name, action)` 和 `log(message)`。

![自定义插件编辑器与试运行结果](images/plugin-editor.png)

## 保存前试运行

点击「试运行」会用内置示例文章执行一次 `transform`。界面显示输出正文片段和 `context.log` 日志。保存接口会再次执行校验，校验失败的代码不会写入本机数据库。

自定义代码在本机 `node:vm` 上下文中运行。上下文禁用字符串代码生成和 WebAssembly，并显式移除 `require`、`process`、`global`、`globalThis`、`fetch`、`Buffer`、定时器等宿主对象。静态检查还会拒绝 `import`、`eval`、`Function`、`constructor`。同步代码超时 500ms，异步代码总超时 2s；代码最长 40,000 字符，输入输出最长 200KB。

这套限制面向本机用户自己编写并确认的代码。`node:vm` 属于应用内隔离层，不能替代操作系统级沙箱；不要粘贴来源不明的代码。

## 持久化与生命周期

自定义插件记录保存在 SQLite `settings` 表的 `plugins.custom` 键中，启停状态使用 `plugin:<id>` 键。应用启动时重新注册所有已保存插件；编译失败的插件会跳过并保留记录，方便在界面中编辑修复。

接口：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/plugins/:id/source` | 查看内置或自定义插件源码 |
| `POST` | `/api/plugins/custom/validate` | 用示例文章试运行代码 |
| `POST` | `/api/plugins/custom` | 校验并保存新插件 |
| `PUT` | `/api/plugins/custom/:id` | 更新自定义插件 |
| `DELETE` | `/api/plugins/custom/:id` | 删除自定义插件 |
| `PATCH` | `/api/plugins/:id` | 启用或停用任意插件 |

每次创建、更新、删除都会写入审计日志；启停与插件中心其他操作共用同一审计格式。

## 验证

- `node --test server/custom-plugins.test.js`：沙箱、输出校验、持久化、注册表与源码读取；
- `node --test electron/plugin-syntax.test.js`：关键字、字符串、注释、跨行块注释、模板字符串、原文还原与行数上限；
- `node scripts/e2e-api.mjs`：源码查看、试运行、创建、文章转换、启停、更新、删除的 API 闭环；
- `npm run test:ui:plugins`：Electron 界面检查，覆盖源码弹窗语法颜色、编辑器实时高亮、试运行结果、保存、删除和 390px 布局。
