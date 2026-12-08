// App 前端自更新：只替换 Data 目录里的 App 静态页，不拉服务端代码、不重建容器、不重启进程。
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile as execFileCb } from 'node:child_process';
import { compareSemver, gitArgsForSafeDirectory } from './app-update.js';

const execFile = promisify(execFileCb);
const DEFAULT_FETCH_TIMEOUT_MS = 12_000;

export function readAppFrontendVersion(dir) {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, 'version.json'), 'utf8'));
    const version = String(parsed?.version ?? '').trim();
    return version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function dirReady(dir) {
  return Boolean(dir) && existsSync(join(dir, 'index.html')) && existsSync(join(dir, 'version.json'));
}

/** 数据目录里的已更新前端优先；镜像里带的那份只在更新或版本更高时使用。 */
export function resolveServedAppDir({ dataDir, bundledDir }) {
  const live = join(dataDir, 'app-frontend');
  const liveOk = dirReady(live);
  const bundledOk = dirReady(bundledDir);
  if (liveOk && bundledOk) {
    return compareSemver(readAppFrontendVersion(live), readAppFrontendVersion(bundledDir)) >= 0 ? live : bundledDir;
  }
  if (liveOk) return live;
  if (bundledOk) return bundledDir;
  return live;
}

async function fetchJson(url, { headers = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }
  return { response, json };
}

function versionFromJson(json, source) {
  const version = String(json?.version ?? '').trim();
  if (!version) throw new Error('远程 App 前端版本缺少 version');
  return { version, source };
}

/** 读取仓库里的 src/app/version.json。多个源取最高版本，避免 CDN 缓存旧文件。 */
export async function fetchRemoteAppFrontendVersion({
  repo,
  branch = 'main',
  token = '',
  fetchImpl = fetch,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
} = {}) {
  const ua = { 'User-Agent': 'wechat-data-console-app-frontend' };
  const apiHeaders = {
    ...ua,
    Accept: 'application/vnd.github.raw',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const errors = [];
  const candidates = [];
  const remember = async (label, run) => {
    try {
      const remote = await run();
      if (remote?.version) candidates.push(remote);
    } catch (error) {
      errors.push(`${label}: ${error.message || error}`);
    }
  };
  const cacheBust = `t=${Date.now()}`;
  const encodedBranch = encodeURIComponent(branch);
  const urls = [
    ['github-contents', `https://api.github.com/repos/${repo}/contents/src/app/version.json?ref=${encodedBranch}`, apiHeaders],
    ['raw.githubusercontent', `https://raw.githubusercontent.com/${repo}/${encodedBranch}/src/app/version.json?${cacheBust}`, ua],
    ['cdn.jsdelivr', `https://cdn.jsdelivr.net/gh/${repo}@${encodedBranch}/src/app/version.json`, ua],
    ['ghproxy-raw', `https://ghproxy.net/https://raw.githubusercontent.com/${repo}/${encodedBranch}/src/app/version.json?${cacheBust}`, ua],
  ];
  for (const [label, url, headers] of urls) {
    await remember(label, async () => {
      const { response, json } = await fetchJson(url, { headers, timeoutMs, fetchImpl });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return versionFromJson(json, label);
    });
  }
  if (!candidates.length) {
    throw new Error(`读取 App 前端版本失败。${errors.join('；')}`);
  }
  return candidates.reduce((best, item) => (compareSemver(best.version, item.version) < 0 ? item : best));
}

function runGit(workDir, args, { onLog } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', gitArgsForSafeDirectory(workDir, args), { cwd: workDir });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      const text = out.trim();
      if (text) onLog?.(text.slice(-2000));
      if (code === 0) resolve(text);
      else reject(new Error(text || `git ${args[0]} 退出 ${code}`));
    });
  });
}

async function gitFetch(sourceDir, branch, { onLog, mirror = '' } = {}) {
  try {
    await runGit(sourceDir, ['fetch', 'origin', branch], { onLog });
  } catch (error) {
    if (!mirror) throw error;
    onLog?.(`git fetch 失败，改用镜像：${error.message || error}`);
    const remote = (await runGit(sourceDir, ['remote', 'get-url', 'origin'], { onLog })).trim();
    const mirrored = remote.replace(/^https:\/\/github\.com\//i, mirror.replace(/\/?$/, '/'));
    await runGit(sourceDir, ['fetch', mirrored, `${branch}:refs/remotes/origin/${branch}`], { onLog });
  }
}

/** 从已拉取的仓库打包 App 页面源码并 vite 构建，产物只含前端。 */
export async function buildAppFrontendFromGit({
  sourceDir,
  branch = 'main',
  outDir,
  nodeModulesDir,
  onLog,
  mirror = process.env.UPDATE_GIT_MIRROR || '',
  commandRunner = execFile,
} = {}) {
  const staging = join(tmpdir(), `app-frontend-src-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const tarPath = join(staging, 'src.tar');
  await mkdir(staging, { recursive: true });
  try {
    onLog?.('拉取 App 前端源码');
    await gitFetch(sourceDir, branch, { onLog, mirror });
    await runGit(sourceDir, [
      'archive', '--format=tar', '-o', tarPath, `origin/${branch}`,
      'src/app', 'src/lib/api-base.js', 'app.html', 'vite.config.js', 'package.json',
    ], { onLog });
    await commandRunner('tar', ['-xf', tarPath, '-C', staging], { cwd: staging });
    await symlink(nodeModulesDir, join(staging, 'node_modules'));
    onLog?.('构建 App 前端');
    await commandRunner('npx', ['vite', 'build', '--mode', 'capacitor', '--outDir', outDir, '--emptyOutDir'], {
      cwd: staging,
      env: { ...process.env },
      maxBuffer: 8 * 1024 * 1024,
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function fail(message, code) {
  return Object.assign(new Error(message), { code });
}

export function createAppFrontendService({
  rootDir,
  dataDir,
  sourceDir = process.env.UPDATE_SOURCE_DIR || '',
  repo = process.env.UPDATE_REPO || 'flow2dream/wechat-chapter',
  branch = process.env.UPDATE_BRANCH || 'main',
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  logger = null,
  fetchImpl = fetch,
  build = null,
} = {}) {
  const bundledDir = join(rootDir, 'dist-app');
  const gitDir = String(sourceDir || '').trim() || rootDir;
  const canApply = existsSync(join(gitDir, '.git'));
  let job = { status: 'idle', phase: '', error: '', checkedAt: null, finishedAt: null, remote: null };
  let running = false;

  const directory = () => resolveServedAppDir({ dataDir, bundledDir });
  const push = line => logger?.info?.('app-frontend', String(line ?? '').slice(0, 300));

  const snapshot = () => {
    const servedDir = directory();
    const version = dirReady(servedDir) ? readAppFrontendVersion(servedDir) : '0.0.0';
    const remote = job.remote;
    return {
      version,
      remote,
      updateAvailable: Boolean(remote?.version) && compareSemver(version, remote.version) < 0,
      source: servedDir === join(dataDir, 'app-frontend') ? 'data' : (dirReady(bundledDir) ? 'image' : 'missing'),
      canApply,
      reason: canApply ? '' : '没有可拉取的 git 仓库，无法只更新 App 前端。',
      repo,
      branch,
      job: { ...job },
    };
  };

  async function check() {
    job = { ...job, status: 'checking', phase: '正在检查 App 前端版本', error: '' };
    try {
      const remote = await fetchRemoteAppFrontendVersion({ repo, branch, token, fetchImpl });
      job = { ...job, status: 'idle', phase: '', remote, checkedAt: new Date().toISOString(), error: '' };
      return snapshot();
    } catch (error) {
      job = { ...job, status: 'error', phase: '', error: error.message || '检查失败' };
      throw error;
    }
  }

  async function apply() {
    if (running) throw fail('App 前端正在更新', 'APP_FRONTEND_BUSY');
    if (!canApply) throw fail(snapshot().reason, 'APP_FRONTEND_NO_GIT');
    running = true;
    job = { ...job, status: 'applying', phase: '检查远端版本', error: '', finishedAt: null };
    const nextDir = join(dataDir, 'app-frontend-next');
    try {
      const remote = await fetchRemoteAppFrontendVersion({ repo, branch, token, fetchImpl });
      job = { ...job, remote, phase: '准备构建' };
      const current = snapshot().version;
      if (compareSemver(current, remote.version) >= 0) {
        throw fail(`App 前端已是 v${current}`, 'APP_FRONTEND_UP_TO_DATE');
      }
      await rm(nextDir, { recursive: true, force: true });
      await mkdir(nextDir, { recursive: true });
      const runner = build || (options => buildAppFrontendFromGit({
        sourceDir: gitDir,
        branch,
        nodeModulesDir: join(rootDir, 'node_modules'),
        mirror: process.env.UPDATE_GIT_MIRROR || '',
        onLog: push,
        ...options,
      }));
      job = { ...job, phase: '构建 App 前端' };
      await runner({ sourceDir: gitDir, outDir: nextDir, nodeModulesDir: join(rootDir, 'node_modules'), onLog: push });
      if (!dirReady(nextDir)) throw fail('构建结果缺少 index.html 或 version.json', 'APP_FRONTEND_BUILD');
      const built = readAppFrontendVersion(nextDir);
      if (compareSemver(built, remote.version) < 0) {
        throw fail(`构建出版本 v${built}，低于远端 v${remote.version}`, 'APP_FRONTEND_BUILD');
      }
      const live = join(dataDir, 'app-frontend');
      const prev = join(dataDir, 'app-frontend-prev');
      await rm(prev, { recursive: true, force: true });
      if (existsSync(live)) await rename(live, prev);
      await rename(nextDir, live);
      await rm(prev, { recursive: true, force: true });
      job = { ...job, status: 'idle', phase: 'App 前端已更新', error: '', finishedAt: new Date().toISOString() };
      push(`App 前端已更新到 v${readAppFrontendVersion(live)}`);
      return snapshot();
    } catch (error) {
      await rm(nextDir, { recursive: true, force: true }).catch(() => {});
      job = { ...job, status: 'error', phase: '', error: error.message || '更新失败', finishedAt: new Date().toISOString() };
      throw error;
    } finally {
      running = false;
    }
  }

  return { directory, snapshot, check, apply };
}
