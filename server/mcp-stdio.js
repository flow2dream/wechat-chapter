#!/usr/bin/env node
// MCP stdio 入口：一行一条 JSON-RPC 消息，响应也按行写回 stdout。
// 日志一律走 stderr，避免污染协议流。
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMcpServer } from './mcp-server.js';
import { createApiRequest, mcpTools } from './mcp-tools.js';

const here = dirname(fileURLToPath(import.meta.url));
const version = (() => {
  try { return JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version ?? 'unknown'; }
  catch { return 'unknown'; }
})();
const baseUrl = process.env.WECHAT_MCP_API || process.env.GAOXU_API_BASE || `http://127.0.0.1:${process.env.PORT ?? 3001}`;
const server = createMcpServer({ tools: mcpTools, version });
const request = createApiRequest({ baseUrl, headers: process.env.WECHAT_MCP_AUTH ? { Authorization: process.env.WECHAT_MCP_AUTH } : {} });

const write = payload => process.stdout.write(`${JSON.stringify(payload)}\n`);

async function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  try {
    const response = await server.handle(message, { request });
    if (response) write(response);
  } catch (error) {
    write({ jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32603, message: error?.message ?? String(error) } });
  }
}

// 串行处理，保证响应顺序与请求顺序一致，客户端不用按 id 重排。
let queue = Promise.resolve();
const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });
reader.on('line', line => { queue = queue.then(() => handleLine(line)); });
reader.on('close', () => { queue.finally(() => process.exit(0)); });
process.stderr.write(`wechat-data-mcp ${version} → ${baseUrl}\n`);
