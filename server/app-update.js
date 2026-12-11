// 软件自更新：对比远程 package.json 版本；git 部署可直接拉取重建，Docker 部署可走挂载源码 + compose 重建。
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile as execFileCb } from 'node:child_process';

const execFile = promisify(execFileCb);
const DEFAULT_FETCH_TIMEOUT_MS = 12_000;

function parseSemver(value) {
  const text = String(value ?? '0').trim().replace(/^v/i, '');
  // 构建元数据（+xxx）不参与比较；预发布段（-xxx）按 semver 规则低于正式版。
  const withoutBuild = text.split('+', 1)[0];
  const dash = withoutBuild.indexOf('-');
  const coreText = dash >= 0 ? withoutBuild.slice(0, dash) : withoutBuild;
  const prereleaseText = dash >= 0 ? withoutBuild.slice(dash + 1) : '';
  const core = coreText.split('.').map(part => {
    const number = Number.parseInt(part, 10);
    return Number.isFinite(number) ? number : 0;
  });
  while (core.length < 3) core.push(0);
  return {
    core: core.slice(0, 3),
    prerelease: prereleaseText ? prereleaseText.split('.') : [],
  };
}

function comparePrerelease(left, right) {
  // 没有预发布段的是正式版，优先级更高。
  if (!left.length && !right.length) return 0;
  if (!left.length) return 1;
  if (!right.length) return -1;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const diff = Number(a) - Number(b);
      if (diff) return diff < 0 ? -1 : 1;
    } else if (aNumeric) {
      return -1;
    } else if (bNumeric) {
      return 1;
    } else {
      const diff = a.localeCompare(b);
      if (diff) return diff < 0 ? -1 : 1;
    }
  }
  return 0;
}

export function compareSemver(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  for (let index = 0; index < 3; index += 1) {
    const diff = a.core[index] - b.core[index];
    if (diff) return diff < 0 ? -1 : 1;
  }
  return comparePrerelease(a.prerelease, b.prerelease);
}

export function readPackageVersion(rootDir) {
  try {
    return JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export function composeCliArgs({ composeFile, composeProject, command }) {
  const args = ['compose'];
  const project = String(composeProject ?? '').trim();
  if (project) args.push('-p', project);
  args.push('-f', composeFile, ...command);
  return args;
}

export function detectUpdateCapability(rootDir, env = process.env) {
  const docker = existsSync('/.dockerenv') || String(env.WECHAT_UPDATE_IN_DOCKER ?? '') === '1';
  const allowDocker = String(env.UPDATE_ALLOW_DOCKER ?? '').toLowerCase() === 'true';
  const sourceDir = String(env.UPDATE_SOURCE_DIR ?? '').trim();
  const composeFile = String(env.UPDATE_COMPOSE_FILE ?? 'docker-compose.prod.yml').trim() || 'docker-compose.prod.yml';
  const composeProject = String(env.UPDATE_COMPOSE_PROJECT ?? 'wechat-data-console').trim() || 'wechat-data-console';
  const dockerSock = String(env.DOCKER_HOST ?? '').trim() || (existsSync('/var/run/docker.sock') ? 'unix:///var/run/docker.sock' : '');
  const gitRoot = sourceDir || rootDir;
  const git = existsSync(join(gitRoot, '.git'));

  if (docker && sourceDir && git && dockerSock && existsSync(join(sourceDir, composeFile))) {
    // 不能在容器内重建自己：docker compose up --force-recreate 会先杀掉正在执行更新的
    // 容器，更新进程随之中断，反向代理直接 502。Docker 部署请在宿主机执行 compose。
    return {
      mode: 'docker-compose',
      canApply: false,
      reason: 'Docker 容器内不能自动更新：重建会终止正在执行更新的容器并导致 502。请在宿主机执行 docker compose up -d --build。',
      sourceDir,
      composeFile,
      composeProject,
    };
  }
  if (git && (!docker || allowDocker)) {
    return { mode: 'git', canApply: true, reason: '', sourceDir: gitRoot };
  }
  if (docker) {
    return {
      mode: 'docker',
      canApply: false,
      reason: '当前是 Docker 部署。请挂载宿主机 git 目录到 UPDATE_SOURCE_DIR，并挂载 docker.sock 后即可一键更新。',
      sourceDir: sourceDir || '',
      composeFile,
      composeProject,
    };
  }
  if (!git) {
    return { mode: 'unknown', canApply: false, reason: '未检测到 .git，无法就地拉取更新。请用 git clone 部署，或手动替换代码后重建。' };
  }
  return { mode: 'unknown', canApply: false, reason: '当前环境不支持自动更新。' };
}

async function fetchJson(url, { headers = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }
  return { response, text, json };
}

function packageFromJson(pkg, { source, htmlUrl }) {
  const version = String(pkg?.version ?? '').trim();
  if (!version) throw new Error('远程 package.json 缺少 version');
  return {
    version,
    source,
    publishedAt: null,
    htmlUrl,
    sha: '',
  };
}

/** 国内网络下 GitHub 不稳定：按候选源依次尝试，并汇总失败原因。 */
export async function fetchRemoteVersion({
  repo,
  branch,
  token = '',
  fetchImpl = fetch,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
} = {}) {
  const ua = { 'User-Agent': 'wechat-data-console-updater' };
  const apiHeaders = {
    ...ua,
    Accept: 'application/vnd.github+json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const errors = [];
  const trySource = async (label, run) => {
    try {
      return await run();
    } catch (error) {
      errors.push(`${label}: ${error.message || error}`);
      return null;
    }
  };

  const candidates = [];
  const remember = remote => {
    if (remote?.version) candidates.push(remote);
    return remote;
  };

  remember(await trySource('github-release', async () => {
    const { response, json } = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: apiHeaders,
      timeoutMs,
      fetchImpl,
    });
    if (response.status === 404) throw new Error('仓库没有 latest release');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const tag = String(json?.tag_name ?? '').replace(/^v/i, '');
    if (!tag) throw new Error('release 缺少 tag_name');
    return {
      version: tag,
      source: 'release',
      publishedAt: json.published_at ?? null,
      htmlUrl: json.html_url ?? `https://github.com/${repo}/releases`,
      sha: json.target_commitish ?? '',
    };
  }));

  // Contents API 通常比 raw / jsDelivr 更新鲜，优先尝试；国内偶发 raw/CDN 仍返回旧 package.json。
  remember(await trySource('github-contents', async () => {
    const { response, json } = await fetchJson(
      `https://api.github.com/repos/${repo}/contents/package.json?ref=${encodeURIComponent(branch)}`,
      {
        headers: {
          ...apiHeaders,
          Accept: 'application/vnd.github.raw',
          'Cache-Control': 'no-cache',
        },
        timeoutMs,
        fetchImpl,
      },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return packageFromJson(json, {
      source: 'github-contents',
      htmlUrl: `https://github.com/${repo}/tree/${branch}`,
    });
  }));

  const cacheBust = `t=${Date.now()}`;
  const packageUrls = [
    ['raw.githubusercontent', `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/package.json?${cacheBust}`],
    ['cdn.jsdelivr', `https://cdn.jsdelivr.net/gh/${repo}@${encodeURIComponent(branch)}/package.json`],
    ['fastly.jsdelivr', `https://fastly.jsdelivr.net/gh/${repo}@${encodeURIComponent(branch)}/package.json`],
    ['ghproxy-raw', `https://ghproxy.net/https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/package.json?${cacheBust}`],
  ];

  for (const [label, url] of packageUrls) {
    remember(await trySource(label, async () => {
      const { response, json } = await fetchJson(url, {
        headers: { ...ua, 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
        timeoutMs,
        fetchImpl,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return packageFromJson(json, {
        source: label === 'raw.githubusercontent' ? 'branch' : `mirror:${label}`,
        htmlUrl: `https://github.com/${repo}/tree/${branch}`,
      });
    }));
  }

  if (!candidates.length) {
    throw new Error(`读取远程版本失败（已尝试多个源）。${errors.join('；')}。可配置 GITHUB_TOKEN，或检查服务器出网。`);
  }

  // 取各源里最高的 semver，避免命中仍缓存旧版本的 raw / jsDelivr 后误判「已是最新」。
  return candidates.reduce((best, item) => (compareSemver(best.version, item.version) < 0 ? item : best));
}

async function runCommand(command, args, { cwd, onLog, env = process.env } = {}) {
  onLog?.(`$ ${command} ${args.join(' ')}`);
  const { stdout, stderr } = await execFile(command, args, {
    cwd,
    maxBuffer: 8 * 1024 * 1024,
    env,
  });
  const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
  if (combined) onLog?.(combined.slice(-4000));
  return combined;
}

/** Docker 挂载的宿主机仓库常与容器用户 UID 不一致，Git 会报 dubious ownership。 */
export function gitArgsForSafeDirectory(workDir, args) {
  return ['-c', `safe.directory=${workDir}`, ...args];
}

async function runGit(workDir, args, options = {}) {
  return runCommand('git', gitArgsForSafeDirectory(workDir, args), { cwd: workDir, ...options });
}

async function ensureGitSafeDirectory(workDir, { onLog } = {}) {
  // 写入容器内全局配置，兼容后续未带 -c 的 git 调用；失败不阻断（仍有 -c 兜底）。
  try {
    await runCommand('git', ['config', '--global', '--add', 'safe.directory', workDir], { onLog });
  } catch (error) {
    onLog?.(`标记 safe.directory 失败（将继续用 -c 兜底）：${error.message || error}`);
  }
}

async function gitFetchWithMirror(cwd, branch, { onLog, mirror = process.env.UPDATE_GIT_MIRROR || '' } = {}) {
  try {
    await runGit(cwd, ['fetch', 'origin', branch], { onLog });
    return;
  } catch (error) {
    const firstError = error.message || String(error);
    onLog?.(`git fetch 失败：${firstError}`);
    if (!mirror) throw error;
    onLog?.(`改用 git 镜像重试：${mirror}`);
    const remote = (await runGit(cwd, ['remote', 'get-url', 'origin'], { onLog })).trim();
    const mirrored = remote.replace(/^https:\/\/github\.com\//i, mirror.replace(/\/?$/, '/'));
    await runGit(cwd, ['fetch', mirrored, `${branch}:refs/remotes/origin/${branch}`], { onLog });
  }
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
  fetchImpl = fetch,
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
  let applyPromise = null;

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
      const remote = await fetchRemoteVersion({ repo, branch, token, fetchImpl });
      job = {
        ...job,
        status: 'idle',
        phase: '',
        remote,
        checkedAt: new Date().toISOString(),
      };
      if (!quiet) logger?.info?.('update', '已检查软件更新', `${readPackageVersion(rootDir)} → ${remote.version} · ${remote.source}`);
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

  async function applyGitUpdate(workDir) {
    await access(join(workDir, 'package.json'));
    job = { ...job, phase: '拉取代码' };
    await ensureGitSafeDirectory(workDir, { onLog: pushLog });
    await runGit(workDir, ['rev-parse', '--is-inside-work-tree'], { onLog: pushLog });
    const dirty = await runGit(workDir, ['status', '--porcelain'], { onLog: pushLog });
    // Docker 源码目录常有 compose/部署文件改动；仅拦截会挡住 merge 的受跟踪修改。
    const blocked = dirty
      .split('\n')
      .map(line => line.trimEnd())
      .filter(Boolean)
      .filter(line => !line.startsWith('??'));
    if (blocked.length) {
      throw new Error(`工作区有未提交修改，已取消自动更新：\n${blocked.slice(0, 8).join('\n')}`);
    }
    await gitFetchWithMirror(workDir, branch, { onLog: pushLog });
    await runGit(workDir, ['merge', '--ff-only', `origin/${branch}`], { onLog: pushLog });
  }

  async function runApplyJob(status) {
    try {
      if (capability.mode === 'docker-compose') {
        const workDir = capability.sourceDir;
        await applyGitUpdate(workDir);
        job = { ...job, phase: '重建 Docker 镜像' };
        const imageTag = status.remote?.version || readPackageVersion(workDir);
        const composeEnv = { ...process.env, IMAGE_TAG: imageTag };
        const composeOpts = {
          composeFile: capability.composeFile,
          composeProject: capability.composeProject,
        };
        await runCommand('docker', composeCliArgs({ ...composeOpts, command: ['build'] }), {
          cwd: workDir,
          onLog: pushLog,
          env: composeEnv,
        });
        job = { ...job, phase: '切换到新容器' };
        // force-recreate：避免旧容器名占用导致新容器停在 Created，站点直接挂掉。
        await runCommand(
          'docker',
          composeCliArgs({ ...composeOpts, command: ['up', '-d', '--remove-orphans', '--force-recreate'] }),
          {
            cwd: workDir,
            onLog: pushLog,
            env: composeEnv,
          },
        );
        job = {
          ...job,
          status: 'restarting',
          phase: '容器已切换，服务即将就绪',
          finishedAt: new Date().toISOString(),
        };
        logger?.info?.('update', 'Docker 更新完成', status.remote?.version || '');
        return;
      }

      await applyGitUpdate(rootDir);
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
    } catch (error) {
      let message = error.message || '更新失败';
      if (/dubious ownership/i.test(message) && !/safe\.directory/.test(message)) {
        message += '。可在容器内执行：git config --global --add safe.directory /deploy';
      }
      job = {
        ...job,
        status: 'error',
        phase: '',
        error: message,
        finishedAt: new Date().toISOString(),
      };
      logger?.error?.('update', '软件更新失败', job.error);
    } finally {
      running = false;
    }
  }

  async function apply() {
    if (running) {
      throw Object.assign(new Error('已有更新任务在进行中'), { code: 'UPDATE_BUSY' });
    }
    const gate = canStartUpdate();
    if (!gate?.ok) {
      throw Object.assign(new Error(gate?.reason || '当前不能更新'), { code: 'UPDATE_BLOCKED' });
    }
    if (!capability.canApply) {
      throw Object.assign(new Error(capability.reason || '当前环境不支持自动更新'), { code: 'UPDATE_UNSUPPORTED' });
    }

    // 先同步检查版本，避免无更新时也进后台任务。
    const status = await check({ quiet: true });
    if (!status.updateAvailable) {
      throw Object.assign(new Error('当前已是最新版本，无需更新'), { code: 'UPDATE_UP_TO_DATE' });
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
      remote: status.remote,
    };

    // Docker 重建可能数分钟；若同步等待，反代会 502，前端只会看到「请求失败」。
    applyPromise = runApplyJob(status);
    return snapshot();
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
      if (applyPromise) await applyPromise.catch(() => {});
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
