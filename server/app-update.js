// 软件自更新：对比 GitHub 上的 package.json 版本，可在 git 部署下拉取并重建后重启。
// Docker / 无 .git 环境只支持检查，不执行就地更新。
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile as execFileCb } from 'node:child_process';

const execFile = promisify(execFileCb);

export function compareSemver(left, right) {
  const parse = value => String(value ?? '0').replace(/^v/i, '').split(/[.+-]/).map(part => {
    const number = Number.parseInt(part, 10);
    return Number.isFinite(number) ? number : 0;
  });
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export function readPackageVersion(rootDir) {
  try {
    return JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export function detectUpdateCapability(rootDir, env = process.env) {
  const docker = existsSync('/.dockerenv') || String(env.WECHAT_UPDATE_IN_DOCKER ?? '') === '1';
  const allowDocker = String(env.UPDATE_ALLOW_DOCKER ?? '').toLowerCase() === 'true';
  const git = existsSync(join(rootDir, '.git'));
  if (git && (!docker || allowDocker)) {
    return { mode: 'git', canApply: true, reason: '' };
  }
  if (docker) {
    return { mode: 'docker', canApply: false, reason: '当前是 Docker 部署，请重新构建镜像或挂载可写 git 仓库后再更新。' };
  }
  if (!git) {
    return { mode: 'unknown', canApply: false, reason: '未检测到 .git，无法就地拉取更新。请用 git clone 部署，或手动替换代码后重建。' };
  }
  return { mode: 'unknown', canApply: false, reason: '当前环境不支持自动更新。' };
}

export async function fetchRemoteVersion({ repo, branch, token = '' }) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'wechat-data-console-updater',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const releaseResponse = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
  if (releaseResponse.ok) {
    const release = await releaseResponse.json();
    const tag = String(release.tag_name ?? '').replace(/^v/i, '');
    if (tag) {
      return {
        version: tag,
        source: 'release',
        publishedAt: release.published_at ?? null,
        htmlUrl: release.html_url ?? `https://github.com/${repo}/releases`,
        sha: release.target_commitish ?? '',
      };
    }
  }

  const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/package.json`;
  const rawResponse = await fetch(rawUrl, { headers: { 'User-Agent': headers['User-Agent'] } });
  if (!rawResponse.ok) {
    throw new Error(`读取远程版本失败（HTTP ${rawResponse.status}）。请检查 UPDATE_REPO / 网络，或配置 GITHUB_TOKEN。`);
  }
  const pkg = await rawResponse.json();
  return {
    version: String(pkg.version ?? 'unknown'),
    source: 'branch',
    publishedAt: null,
    htmlUrl: `https://github.com/${repo}/tree/${branch}`,
    sha: '',
  };
}

async function runCommand(command, args, { cwd, onLog } = {}) {
  onLog?.(`$ ${command} ${args.join(' ')}`);
  const { stdout, stderr } = await execFile(command, args, {
    cwd,
    maxBuffer: 8 * 1024 * 1024,
    env: process.env,
  });
  const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
  if (combined) onLog?.(combined.slice(-4000));
  return combined;
}

export function createUpdateService({
  rootDir,
  store,
  logger = null,
  currentVersion,
  repo = process.env.UPDATE_REPO || 'flow2dream/wechat-chapter',
  branch = process.env.UPDATE_BRANCH || 'main',
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  checkHours = Number(process.env.UPDATE_CHECK_HOURS ?? 6),
  canStartUpdate = () => ({ ok: true }),
  restart = defaultRestart,
} = {}) {
  const capability = detectUpdateCapability(rootDir);
  let job = {
    status: 'idle',
    phase: '',
    checkedAt: null,
    startedAt: null,
    finishedAt: null,
    error: '',
    log: [],
    remote: null,
  };
  let timer = null;
  let running = false;

  const pushLog = line => {
    const text = String(line ?? '').trim();
    if (!text) return;
    job = { ...job, log: [...job.log.slice(-80), ...text.split('\n').slice(-20)] };
  };

  const snapshot = () => {
    const localVersion = currentVersion || readPackageVersion(rootDir);
    const autoApply = Boolean(store?.getSetting?.('app.update.autoApply', false));
    const remote = job.remote;
    const updateAvailable = remote?.version
      ? compareSemver(localVersion, remote.version) < 0
      : false;
    return {
      localVersion,
      remote,
      updateAvailable,
      autoApply,
      capability,
      repo,
      branch,
      checkHours: Number.isFinite(checkHours) && checkHours > 0 ? checkHours : 6,
      job: {
        status: job.status,
        phase: job.phase,
        checkedAt: job.checkedAt,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        error: job.error,
        log: job.log.slice(-40),
      },
    };
  };

  async function check({ quiet = false } = {}) {
    if (running && job.status === 'applying') {
      return snapshot();
    }
    job = {
      ...job,
      status: 'checking',
      phase: '正在检查远程版本',
      error: '',
      checkedAt: new Date().toISOString(),
    };
    try {
      const remote = await fetchRemoteVersion({ repo, branch, token });
      job = {
        ...job,
        status: 'idle',
        phase: '',
        remote,
        checkedAt: new Date().toISOString(),
      };
      if (!quiet) logger?.info?.('update', '已检查软件更新', `${readPackageVersion(rootDir)} → ${remote.version}`);
      return snapshot();
    } catch (error) {
      job = {
        ...job,
        status: 'error',
        phase: '',
        error: error.message || '检查更新失败',
        finishedAt: new Date().toISOString(),
      };
      if (!quiet) logger?.error?.('update', '检查更新失败', job.error);
      return snapshot();
    }
  }

  async function apply() {
    if (running) {
      const error = Object.assign(new Error('已有更新任务在进行中'), { code: 'UPDATE_BUSY' });
      throw error;
    }
    const gate = canStartUpdate();
    if (!gate?.ok) {
      const error = Object.assign(new Error(gate?.reason || '当前不能更新'), { code: 'UPDATE_BLOCKED' });
      throw error;
    }
    if (!capability.canApply) {
      const error = Object.assign(new Error(capability.reason || '当前环境不支持自动更新'), { code: 'UPDATE_UNSUPPORTED' });
      throw error;
    }

    running = true;
    job = {
      ...job,
      status: 'applying',
      phase: '准备更新',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: '',
      log: [],
    };

    try {
      await access(join(rootDir, 'package.json'));
      const status = await check({ quiet: true });
      if (!status.updateAvailable) {
        throw Object.assign(new Error('当前已是最新版本，无需更新'), { code: 'UPDATE_UP_TO_DATE' });
      }

      job = { ...job, phase: '拉取代码' };
      await runCommand('git', ['rev-parse', '--is-inside-work-tree'], { cwd: rootDir, onLog: pushLog });
      const dirty = await runCommand('git', ['status', '--porcelain'], { cwd: rootDir, onLog: pushLog });
      if (dirty.trim()) {
        throw new Error('工作区有未提交修改，已取消自动更新。请先清理或提交后再试。');
      }
      await runCommand('git', ['fetch', 'origin', branch], { cwd: rootDir, onLog: pushLog });
      await runCommand('git', ['merge', '--ff-only', `origin/${branch}`], { cwd: rootDir, onLog: pushLog });

      job = { ...job, phase: '安装依赖' };
      await runCommand('npm', ['ci'], { cwd: rootDir, onLog: pushLog });

      job = { ...job, phase: '构建前端' };
      await runCommand('npm', ['run', 'build'], { cwd: rootDir, onLog: pushLog });

      job = {
        ...job,
        status: 'restarting',
        phase: '即将重启服务',
        finishedAt: new Date().toISOString(),
      };
      logger?.info?.('update', '软件更新完成，准备重启', status.remote?.version || '');
      setTimeout(() => {
        try { restart(); }
        catch (error) {
          logger?.error?.('update', '重启失败', error.message);
        }
      }, 800);
      return snapshot();
    } catch (error) {
      job = {
        ...job,
        status: 'error',
        phase: '',
        error: error.message || '更新失败',
        finishedAt: new Date().toISOString(),
      };
      logger?.error?.('update', '软件更新失败', job.error);
      throw error;
    } finally {
      running = false;
    }
  }

  function setAutoApply(enabled) {
    store?.saveSetting?.('app.update.autoApply', Boolean(enabled));
    return snapshot();
  }

  async function maybeAutoApply() {
    if (!store?.getSetting?.('app.update.autoApply', false)) return;
    if (!capability.canApply) return;
    const gate = canStartUpdate();
    if (!gate?.ok) return;
    const status = await check({ quiet: true });
    if (status.updateAvailable) {
      logger?.info?.('update', '检测到新版本，开始自动更新', status.remote?.version || '');
      await apply().catch(() => {});
    }
  }

  function startAutoLoop() {
    const hours = Number.isFinite(checkHours) && checkHours > 0 ? checkHours : 6;
    const ms = hours * 60 * 60 * 1000;
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      maybeAutoApply().catch(() => {});
    }, ms);
    if (timer.unref) timer.unref();
    setTimeout(() => {
      maybeAutoApply().catch(() => {});
    }, 15_000).unref?.();
  }

  function stopAutoLoop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    status: snapshot,
    check,
    apply,
    setAutoApply,
    startAutoLoop,
    stopAutoLoop,
    maybeAutoApply,
  };
}

export function defaultRestart() {
  const args = process.argv.slice(1);
  const child = spawn(process.execPath, args, {
    cwd: process.cwd(),
    env: process.env,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  setTimeout(() => process.exit(0), 300);
}
