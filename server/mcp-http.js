// MCP Streamable HTTP 传输：POST /mcp 收 JSON-RPC，按请求头返回 JSON 或 SSE。
// 无状态实现，不发放 session id；查询工具只读，草稿上传只创建草稿。
import { createMcpServer } from './mcp-server.js';
import { createApiRequest, mcpTools } from './mcp-tools.js';

const instructions = [
  '本服务读取已采集的微信公众号文章数据，并可把生成好的文章提交到网页待审核队列。',
  '提交审核是唯一写操作：用户在网页通过后才写入公众号草稿箱，不发布、不群发、不修改已有文章。',
  '数据由服务端浏览器采集或文件导入后写入 SQLite；微信后台统计存在更新延迟。',
  '先调用 wechat_overview 看整体，再用 wechat_list_articles 找文章，最后用 wechat_get_article 看单篇指标与历史。',
  '上传前可调用 wechat_publisher_status 检查接口；正文用 Markdown，外链图片会被跳过。',
  '阅读人数是各篇文章人数相加，未跨文章去重；缺失指标不会补零。',
].join('\n');

export function createMcpHttpHandler({ baseUrl, version = 'unknown', headers = {} }) {
  const server = createMcpServer({ tools: mcpTools, version, instructions });
  const request = createApiRequest({ baseUrl, headers });

  return async function handleMcpRequest(req, res) {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'DELETE') return res.status(204).end();
    if (req.method !== 'POST') {
      return res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'MCP 端点只接受 POST JSON-RPC；需要持续事件流请使用 stdio 传输。' } });
    }
    const payload = req.body;
    if (!payload || (typeof payload !== 'object')) {
      return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: '请求体必须是 JSON-RPC 对象或数组' } });
    }
    try {
      if (Array.isArray(payload)) {
        const responses = [];
        for (const message of payload) {
          const response = await server.handle(message, { request });
          if (response) responses.push(response);
        }
        if (!responses.length) return res.status(202).end();
        return res.json(responses);
      }
      const response = await server.handle(payload, { request });
      if (!response) return res.status(202).end();
      const accepts = String(req.get('accept') ?? '');
      if (accepts.includes('text/event-stream') && !accepts.includes('application/json')) {
        res.set('Content-Type', 'text/event-stream; charset=utf-8');
        return res.send(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
      }
      return res.json(response);
    } catch (error) {
      return res.status(500).json({ jsonrpc: '2.0', id: payload?.id ?? null, error: { code: -32603, message: error?.message ?? String(error) } });
    }
  };
}

export { mcpTools };
