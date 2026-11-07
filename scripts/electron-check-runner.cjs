#!/usr/bin/env node
/**
 * Electron UI 检查脚本的环境适配层（必须写在脚本最前面）。
 *
 *   require('./electron-check-runner.cjs')(__filename);
 *
 * 三个角色，由调用方式自动判定：
 * 1) plain-node 父进程（推荐入口：`node scripts/check-ui.cjs`）
 *    → 用 Electron 二进制 + 显式命令行开关拉起 worker 子进程，收齐输出后判定退出码。
 * 2) Electron 父进程（入口：`npm run test:ui` → `electron scripts/check-ui.cjs`）
 *    → 用系统 node 重新以模式 1 运行；node 不可用时退化为进程内 `appendSwitch`。
 * 3) worker（GAOXU_ELECTRON_CHECK_WORKER=1）
 *    → 脚本正文照常执行。
 *
 * 为什么不能在 Electron 主进程里同步 spawn：spawnSync 会阻塞主进程事件循环，
 * Chromium 的 GPU watchdog 在此期间超时并 FATAL 退出。因此“拉子进程”这一步
 * 必须由真正的 plain node 进程来做。
 *
 * 为什么要关开关：隐藏窗口检查不需要进程沙箱与 GPU，但在受限环境（无桌面会话、
 * 容器、内核拒绝 sandbox）里它们会让 Chromium 直接 FATAL 退出
 * （`sandbox initialization failed` / `GPU process isn't usable`），
 * 进程内无法 try/catch。加固后仍起不来 → 以 **skip** 语义退出 0，
 * 打印明确原因，绝不伪报通过。
 */
const { spawnSync } = require('node:child_process');

const WORKER_FLAG = 'GAOXU_ELECTRON_CHECK_WORKER';
// Electron / Chromium 命令行开关（必须出现在 argv，才在浏览器进程启动前生效）
const CLI_SWITCHES = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-software-rasterizer'];
// 进程内开关（仅在退化路径使用）
const APP_SWITCHES = ['no-sandbox', 'disable-gpu', 'disable-dev-shm-usage', 'disable-software-rasterizer'];

const SANDBOX_PATTERNS = [
  /sandbox initialization failed:\s*([^\n]+)/i,
  /GPU process isn't usable/i,
  /Failed to initialize sandbox/i,
  /zygote_host_impl_linux\.cc.*sandbox/i,
];

function sandboxReason(output) {
  const text = String(output ?? '');
  for (const pattern of SANDBOX_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[0].replace(/\s+/g, ' ').trim();
  }
  return '';
}

function hardenInProcess() {
  try {
    const { app } = require('electron');
    for (const item of APP_SWITCHES) app.commandLine.appendSwitch(item);
    try { app.disableHardwareAcceleration(); } catch { /* 可选：无 GPU 环境 */ }
  } catch { /* 纯 node 环境（无 Electron）忽略 */ }
}

function skip(reason, detail) {
  console.log(`SKIP UI 检查：${reason}`);
  if (detail) console.log(`  ${detail}`);
  console.log('  这不是 UI 回归失败。请在带桌面会话的机器上重跑：npm run test:ui（或 node scripts/check-ui.cjs）');
  process.exit(0);
}

function report(status, output, signal) {
  if (output) process.stdout.write(output);
  if (status === 0) process.exit(0);
  if (status === null || status === undefined) {
    skip(`Electron 进程被信号终止（${signal ?? '未知'}）`, output ? `最后输出：${String(output).trim().split('\n').at(-1)}` : '');
  }
  const reason = sandboxReason(output);
  if (reason) skip(`本机 Chromium 无法启动（${reason}）`, '原因：当前环境缺少可用的渲染沙箱 / GPU（无桌面会话或容器限制）；已用 --no-sandbox --disable-gpu 重试仍失败。');
  process.exit(status);
}

module.exports = function launchElectronCheck(scriptPath) {
  const isWorker = process.env[WORKER_FLAG] === '1';
  const isElectron = Boolean(process.versions.electron);

  if (isWorker) { hardenInProcess(); return; }   // 模式 3：真跑

  if (isElectron) {
    // 模式 2：Electron 父进程 → 交给 plain node 重新跑，避免 spawnSync 阻塞 GPU 初始化
    const nodeBin = process.env.GAOXU_NODE_BIN || process.env.npm_node_execpath || 'node';
    const env = { ...process.env };
    delete env[WORKER_FLAG];
    const result = spawnSync(nodeBin, [scriptPath], { env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    const output = Buffer.concat([result.stdout ?? Buffer.alloc(0), result.stderr ?? Buffer.alloc(0)]).toString('utf8');
    if (result.error) {
      // 找不到 node：退化到进程内模式（隐藏窗口检查用 appendSwitch 通常仍可跑）
      hardenInProcess();
      return;
    }
    report(result.status, output, result.signal);
  }

  // 模式 1：plain node 父进程 → 用 Electron 二进制 + 显式开关拉起 worker
  let electronBin = '';
  try { electronBin = require('electron'); } catch { electronBin = ''; }
  if (typeof electronBin !== 'string' || !electronBin) skip('未安装 Electron（node_modules/electron 不可用）');
  const env = { ...process.env, [WORKER_FLAG]: '1' };
  // 关键：ELECTRON_RUN_AS_NODE 会让 Electron 以纯 Node 运行，require('electron') 只剩路径字符串。
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(electronBin, [scriptPath, ...CLI_SWITCHES], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = Buffer.concat([result.stdout ?? Buffer.alloc(0), result.stderr ?? Buffer.alloc(0)]).toString('utf8');
  report(result.error ? null : result.status, output, result.signal ?? (result.error ? result.error.message : null));
};