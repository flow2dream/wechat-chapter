#!/usr/bin/env node
/**
 * 轻量 API 冒烟：启动生产服务，检查健康检查、总览、文章列表与 MCP 发现。
 * 不依赖真实公众号或模型密钥。
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const probe = createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const { port } = probe.address();
await new Promise(resolve => probe.close(resolve));
const dataDir = mkdtempSync(join(tmpdir(), 'wechat-e2e-'));
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['--env-file-if-exists=.env', 'server/index.js'], {
  cwd: join(dirname(fileURLToPath(import.meta.url)), '..'),
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    DATA_DIR: dataDir,
    WECHAT_COLLECT_INTERVAL_MINUTES: '0',
    WECHAT_COLLECT_RUN_ON_START: 'false',
    WECHAT_BROWSER_PROBE_ON_START: 'false',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', chunk => { output += chunk; process.stdout.write(chunk); });
child.stderr.on('data', chunk => { output += chunk; process.stderr.write(chunk); });

const waitReady = async () => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`服务提前退出：${child.exitCode}\n${output}`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return response.json();
    } catch { /* retry */ }
    await delay(250);
  }
  throw new Error(`服务未在时限内就绪\n${output}`);
};

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

try {
  const health = await waitReady();
  assert(health?.ok === true, 'health.ok 应为 true');
  assert(health?.mcp?.http, 'health 应包含 MCP HTTP 地址');

  const overview = await (await fetch(`${base}/api/overview?days=30`)).json();
  assert(typeof overview?.totalArticles === 'number', 'overview.totalArticles 应为数字');

  const articles = await (await fetch(`${base}/api/wechat/articles?limit=5`)).json();
  assert(Array.isArray(articles?.items), 'articles.items 应为数组');
  assert(typeof articles?.total === 'number', 'articles.total 应为数字');

  const mcp = await (await fetch(`${base}/api/mcp`)).json();
  assert(Array.isArray(mcp?.tools) && mcp.tools.length > 0, 'mcp.tools 不应为空');

  const schedule = await (await fetch(`${base}/api/wechat/collect/schedule`)).json();
  assert('enabled' in schedule, 'collect schedule 应返回 enabled');

  console.log('API e2e OK');
} catch (error) {
  console.error(error.message || error);
  process.exitCode = 1;
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const closed = once(child, 'close');
    child.kill('SIGTERM');
    await closed;
  }
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
}
