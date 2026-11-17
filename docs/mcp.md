# MCP 接口

把稿序的 REST API 包成 MCP 工具，任何支持 MCP 的客户端（Claude Desktop、Codex、Hermes、自建 Agent）都能用一句话驱动选题、写作、草稿和发布，不需要打开界面。

## 前置

1. 先启动 API（`npm start`，或直接运行桌面应用）。默认监听 `http://127.0.0.1:3001`。
2. MCP 进程只是 HTTP 客户端，不直接读取 SQLite、也不持有公众号密钥——所有权限和审计仍走主服务。

## 配置

MCP 客户端配置里加一个 stdio server：

```json
{
  "mcpServers": {
    "gaoxu": {
      "command": "node",
      "args": ["/Users/hai/Desktop/wechat-publish-system/server/mcp-stdio.js"],
      "env": { "GAOXU_API_BASE": "http://127.0.0.1:3001" }
    }
  }
}
```

`GAOXU_API_BASE` 不填时默认 `http://127.0.0.1:${PORT:-3001}`。日志写 stderr，stdout 只走 JSON-RPC。

## 工具

| 工具 | 作用 | 关键参数 |
|---|---|---|
| `gaoxu_list_topics` | 列出选题库 | `limit` |
| `gaoxu_create_task` | 建任务：选题 → 写作 → 质检 → 草稿 | `prompt` 或 `topicId`，`articleOptions` |
| `gaoxu_list_tasks` | 按状态看任务 | `status`、`limit` |
| `gaoxu_get_task` | 读完整执行过程 | `taskId`、`includeStepDetails` |
| `gaoxu_approve_task` | 审批（approve/reject） | `taskId`、`decision`、`scheduledAt` |
| `gaoxu_reconcile_task` | 回查未知的发布结果（只查不重发） | `taskId` |
| `gaoxu_cancel_schedule` | 取消定时发布 | `taskId` |
| `gaoxu_list_articles` | 分页查文章库 | `query`、`status`、`limit`、`offset` |
| `gaoxu_get_article` | 读文章全文 | `articleId` |
| `gaoxu_get_account` | 账号类型与发布模式 | 无 |

`gaoxu_create_task` 立即返回任务 ID，用 `gaoxu_get_task` 轮询到 `awaiting_approval`（自动发布模式）或 `draft_ready`（仅草稿模式）即为本文生成完毕。

## 典型流程

```text
用户：把今天的热点写成公众号文章
Agent → gaoxu_list_topics {}
Agent → gaoxu_create_task {prompt:"围绕今天的 AI 热点写一篇 1200 字文章"}
Agent → gaoxu_get_task {taskId}  # 轮询
Agent → gaoxu_approve_task {taskId, decision:"approve"}   # 仅草稿模式下：停在草稿箱，提示用户去后台发布
```

## 行为边界

- `approve` 是真实的发布动作：自动发布模式会调用微信接口，仅草稿模式只确认草稿。订阅号一律仅草稿。
- 工具错误以 `isError: true` 返回，正文包含 `error`、`errcode`、`action`，Agent 可以照着 `action` 修复（例如 40164 会给出要加入白名单的 IP）。
- 没有删除文章、删除草稿、改设置的工具：这些破坏性操作留在界面里。
