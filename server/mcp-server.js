// 极简 MCP Server：实现 initialize / tools/list / tools/call / ping。
// 传输层（stdio 或测试）只负责收发 JSON-RPC 消息，这里保持纯函数。
const supportedVersions = ['2025-06-18', '2025-03-26', '2024-11-05'];

export function createMcpServer({ tools, version = 'unknown', name = 'wechat-data', instructions = '' } = {}) {
  if (!Array.isArray(tools) || !tools.length) throw new Error('createMcpServer 需要工具列表');
  const registry = new Map(tools.map(tool => [tool.name, tool]));

  async function callTool(params, { request } = {}) {
    const tool = registry.get(params?.name);
    if (!tool) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: `未知工具：${params?.name ?? ''}` }) }],
        isError: true,
      };
    }
    try {
      return await tool.handler(params?.arguments ?? {}, { request });
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            error: error?.message ?? String(error),
            ...(error?.errcode === null || error?.errcode === undefined ? {} : { errcode: error.errcode }),
            ...(error?.action ? { action: error.action } : {}),
          }),
        }],
        isError: true,
      };
    }
  }

  async function handle(message, context = {}) {
    const { id = null, method, params } = message ?? {};
    const respond = result => ({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') {
      const requested = params?.protocolVersion;
      return respond({
        protocolVersion: supportedVersions.includes(requested) ? requested : '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name, version },
        ...(instructions ? { instructions } : {}),
      });
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null;
    if (method === 'ping') return respond({});
    if (method === 'tools/list') {
      return respond({
        tools: tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
      });
    }
    if (method === 'tools/call') {
      // request 由传输层注入，工具定义不感知 HTTP 细节。
      return respond(await callTool(params, { request: context.request }));
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }

  return { handle, tools };
}
