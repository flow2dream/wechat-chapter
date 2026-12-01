import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function waitForLines(stream, count, timeoutMs = 5000) {
  return new Promise((resolveLines, reject) => {
    const lines = [];
    const timer = setTimeout(() => reject(new Error(`等待 ${count} 条响应超时，已收到：${lines.join(' | ')}`)), timeoutMs);
    stream.on('data', chunk => {
      for (const line of String(chunk).split('\n')) {
        if (!line.trim()) continue;
        lines.push(line);
        if (lines.length >= count) { clearTimeout(timer); resolveLines(lines); }
      }
    });
    stream.on('error', error => { clearTimeout(timer); reject(error); });
  });
}

test('stdio transport speaks newline-delimited MCP against a real API', async () => {
  const api = createServer((request, response) => {
    if (request.url.startsWith('/api/overview')) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ totalArticles: 3, publishedArticles: 3, metrics: { reads: { value: 2370, coverage: 3 } } }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise(done => api.listen(0, '127.0.0.1', done));
  const port = api.address().port;
  const child = spawn(process.execPath, ['server/mcp-stdio.js'], {
    cwd: projectRoot,
    env: { ...process.env, WECHAT_MCP_API: `http://127.0.0.1:${port}` },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const responses = waitForLines(child.stdout, 2);
  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'wechat_overview', arguments: { days: 30 } } })}\n`);
    const lines = await responses;
    const init = JSON.parse(lines[0]);
    const call = JSON.parse(lines[1]);
    assert.equal(init.id, 1);
    assert.equal(init.result.serverInfo.name, 'wechat-data');
    assert.equal(call.id, 2);
    assert.equal(call.result.isError, false);
    const overview = JSON.parse(call.result.content[0].text);
    assert.equal(overview.totalArticles, 3);
    assert.equal(overview.metrics.reads.value, 2370);
  } finally {
    child.kill();
    await new Promise(done => api.close(done));
  }
});
