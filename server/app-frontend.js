// App 前端自更新：对照 GitHub Release，只下载其中的前端压缩包并替换静态页。
// 不拉服务端代码、不重建容器、不重启进程。
import { createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { execFile as execFileCb } from 'node:child_process';
import { compareSemver } from './app-update.js';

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

/** 数据目录里的已更新前端优先；镜像里带的那份只在版本更高时使用。 */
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

export function releaseVersion(tag) {
  return String(tag ?? '').trim().replace(/^v/i, '');
}

export function pickReleaseAsset(assets, pattern) {
  const list = Array.isArray(assets) ? assets : [];
  return list.find(asset => pattern.test(String(asset?.name ?? ''))) || null;
}

export function safeApkFilename(name) {
  const clean = String(name || 'wechat-chapter.apk').replace(/[^\w.\-]+/g, '-').replace(/^-+|-+$/g, '');
  const base = clean || 'wechat-chapter.apk';
  return base.toLowerCase().endsWith('.apk') ? base : `${base}.apk`;
}

function assetMirrors(url) {
  const raw = String(url || '').trim();
  if (!raw) return [];
  if (/^https:\/\/(github\.com|api\.github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)\//i.test(raw)) {
    return [`https://ghproxy.net/${raw}`, raw];
  }
  return [raw];
}

const ZIP_LOCAL = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_EOCD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

export function isCompleteZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) return false;
  if (!buffer.subarray(0, 4).equals(ZIP_LOCAL)) return false;
  const windowStart = Math.max(0, buffer.length - (65535 + 22));
  return buffer.lastIndexOf(ZIP_EOCD) >= windowStart;
}

async function fileIsCompleteZip(filePath) {
  const info = await stat(filePath);
  if (info.size < 22) return false;
  const handle = await open(filePath, 'r');
  try {
    const head = Buffer.alloc(4);
    await handle.read(head, 0, 4, 0);
    if (!head.equals(ZIP_LOCAL)) return false;
    const tailLen = Math.min(info.size, 65535 + 22);
    const tail = Buffer.alloc(tailLen);
    await handle.read(tail, 0, tailLen, info.size - tailLen);
    return tail.includes(ZIP_EOCD);
  } finally {
    await handle.close();
  }
}

/** 把安装包完整落到磁盘。半截文件和网页错误页都不算成功。 */
export async function saveCompleteReleaseAsset({ urls, destPath, fetchImpl = fetch } = {}) {
  const list = [...new Set((urls || []).map(url => String(url || '').trim()).filter(Boolean))];
  if (!list.length) throw new Error('安装包下载失败');
  await mkdir(dirname(destPath), { recursive: true });
  const errors = [];
  for (const url of list) {
    const partial = `${destPath}.partial`;
    try {
      const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
      if (!response?.ok || !response.body) {
        errors.push(`HTTP ${response?.status ?? '无响应'}`);
        continue;
      }
      const expected = Number(response.headers.get('content-length') || 0);
      await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
      const info = await stat(partial);
      if ((expected && info.size !== expected) || !(await fileIsCompleteZip(partial))) {
        errors.push('文件不完整');
        await rm(partial, { force: true });
        continue;
      }
      await rm(destPath, { force: true });
      await rename(partial, destPath);
      return { path: destPath, size: info.size };
    } catch (error) {
      await rm(partial, { force: true }).catch(() => {});
      errors.push(error?.message || '请求失败');
    }
  }
  throw new Error(errors.length ? `安装包下载失败（${errors.join('；')}）` : '安装包下载失败');
}

/** 同时尝试原地址和镜像，返回第一份可读的安装包响应。 */
export async function openReleaseAsset(urls, fetchImpl = fetch) {
  const list = [...new Set((urls || []).map(url => String(url || '').trim()).filter(Boolean))];
  if (!list.length) throw new Error('安装包下载失败');
  return new Promise((resolve, reject) => {
    let pending = list.length;
    const errors = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      if (pending > 0) return;
      settled = true;
      reject(new Error(errors.length ? `安装包下载失败（${errors.join('；')}）` : '安装包下载失败'));
    };
    for (const url of list) {
      Promise.resolve()
        .then(() => fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(60_000) }))
        .then(response => {
          if (settled) return;
          if (response?.ok && response.body) {
            settled = true;
            resolve(response);
            return;
          }
          errors.push(`HTTP ${response?.status ?? '无响应'}`);
          pending -= 1;
          finish();
        })
        .catch(error => {
          if (settled) return;
          errors.push(error?.message || '请求失败');
          pending -= 1;
          finish();
        });
    }
  });
}

function describeRelease(release, source) {
  const version = releaseVersion(release?.tag_name);
  if (!version) throw new Error('Release 缺少 tag_name');
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const zip = pickReleaseAsset(assets, /^app-frontend.*\.zip$/i) || pickReleaseAsset(assets, /\.zip$/i);
  const apk = pickReleaseAsset(assets, /\.apk$/i);
  return {
    version,
    tag: String(release.tag_name),
    name: String(release.name || release.tag_name),
    htmlUrl: String(release.html_url || ''),
    notes: String(release.body || '').slice(0, 1200),
    publishedAt: release.published_at || null,
    frontendZipUrl: String(zip?.browser_download_url || ''),
    frontendZipName: String(zip?.name || ''),
    apkUrl: String(apk?.browser_download_url || ''),
    apkName: String(apk?.name || ''),
    source,
  };
}

async function fetchJson(url, { headers = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }
  return { response, json };
}

/** 读取仓库最新的正式 Release。GitHub API 失败时改走镜像。 */
export async function fetchLatestAppRelease({
  repo,
  token = '',
  fetchImpl = fetch,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
} = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'wechat-data-console-app-frontend',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const urls = [
    ['github-release', `https://api.github.com/repos/${repo}/releases/latest`],
    ['ghproxy-release', `https://ghproxy.net/https://api.github.com/repos/${repo}/releases/latest`],
  ];
  const errors = [];
  for (const [source, url] of urls) {
    try {
      const { response, json } = await fetchJson(url, { headers, timeoutMs, fetchImpl });
      if (response.status === 404) throw new Error('仓库没有正式 Release');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return describeRelease(json, source);
    } catch (error) {
      errors.push(`${source}: ${error.message || error}`);
    }
  }
  throw new Error(`读取 GitHub Release 失败。${errors.join('；')}`);
}

async function defaultExtractZip({ zipPath, outDir }) {
  await mkdir(outDir, { recursive: true });
  await execFile('unzip', ['-o', zipPath, '-d', outDir]);
}

function fail(message, code, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

export function createAppFrontendService({
  rootDir,
  dataDir,
  repo = process.env.UPDATE_REPO || 'flow2dream/wechat-chapter',
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  logger = null,
  fetchImpl = fetch,
  extractZip = null,
} = {}) {
  const bundledDir = join(rootDir, 'dist-app');
  let job = { status: 'idle', phase: '', error: '', checkedAt: null, finishedAt: null, remote: null };
  let running = false;
  let packageCache = { at: 0, value: null };

  const directory = () => resolveServedAppDir({ dataDir, bundledDir });
  const push = line => logger?.info?.('app-frontend', String(line ?? '').slice(0, 300));

  const snapshot = () => {
    const servedDir = directory();
    const version = dirReady(servedDir) ? readAppFrontendVersion(servedDir) : '0.0.0';
    const remote = job.remote;
    const updateAvailable = Boolean(remote?.version) && compareSemver(version, remote.version) < 0;
    const canApply = Boolean(updateAvailable && remote?.frontendZipUrl);
    return {
      version,
      remote,
      updateAvailable,
      source: servedDir === join(dataDir, 'app-frontend') ? 'data' : (dirReady(bundledDir) ? 'image' : 'missing'),
      canApply,
      reason: remote && updateAvailable && !remote.frontendZipUrl
        ? '这个 Release 没有 app-frontend.zip，只能下载安装包。'
        : '',
      repo,
      channel: 'github-release',
      job: { ...job },
    };
  };

  async function androidPackage() {
    const freshFor = 10 * 60 * 1000;
    if (packageCache.value && Date.now() - packageCache.at < freshFor) return packageCache.value;
    const remote = await fetchLatestAppRelease({ repo, token, fetchImpl });
    if (!remote.apkUrl) throw fail('最新 Release 没有 Android 安装包', 'APP_DOWNLOAD_MISSING');
    const value = {
      url: remote.apkUrl,
      name: safeApkFilename(remote.apkName),
      tag: remote.tag,
      mirrors: assetMirrors(remote.apkUrl),
    };
    packageCache = { at: Date.now(), value };
    return value;
  }

  async function androidFile() {
    const pack = await androidPackage();
    const dest = join(dataDir, 'android-download', `${safeApkFilename(pack.tag).replace(/\.apk$/i, '')}-${pack.name}`);
    try {
      if (await fileIsCompleteZip(dest)) return { path: dest, name: pack.name, tag: pack.tag };
    } catch { /* 还没有缓存 */ }
    await saveCompleteReleaseAsset({ urls: pack.mirrors, destPath: dest, fetchImpl });
    return { path: dest, name: pack.name, tag: pack.tag };
  }

  async function check() {
    job = { ...job, status: 'checking', phase: '正在读取 GitHub Release', error: '' };
    try {
      const remote = await fetchLatestAppRelease({ repo, token, fetchImpl });
      job = { ...job, status: 'idle', phase: '', remote, checkedAt: new Date().toISOString(), error: '' };
      return snapshot();
    } catch (error) {
      job = { ...job, status: 'error', phase: '', error: error.message || '检查失败' };
      throw error;
    }
  }

  async function apply() {
    if (running) throw fail('App 前端正在更新', 'APP_FRONTEND_BUSY');
    running = true;
    job = { ...job, status: 'applying', phase: '读取 GitHub Release', error: '', finishedAt: null };
    const nextDir = join(dataDir, 'app-frontend-next');
    const zipPath = join(tmpdir(), `app-frontend-${Date.now()}.zip`);
    try {
      const remote = await fetchLatestAppRelease({ repo, token, fetchImpl });
      job = { ...job, remote, phase: '下载 Release 前端包' };
      const current = snapshot().version;
      if (compareSemver(current, remote.version) >= 0) {
        throw fail(`App 前端已是 v${current}`, 'APP_FRONTEND_UP_TO_DATE');
      }
      if (!remote.frontendZipUrl) {
        throw fail('这个 Release 没有 app-frontend.zip', 'APP_FRONTEND_NO_ASSET', { apkUrl: remote.apkUrl });
      }
      await rm(nextDir, { recursive: true, force: true });
      await mkdir(nextDir, { recursive: true });
      if (extractZip) {
        await extractZip({ url: remote.frontendZipUrl, outDir: nextDir, remote });
      } else {
        const response = await fetchImpl(remote.frontendZipUrl, { signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw fail(`下载失败 HTTP ${response.status}`, 'APP_FRONTEND_BUILD');
        const bytes = Buffer.from(await response.arrayBuffer());
        writeFileSync(zipPath, bytes);
        await defaultExtractZip({ zipPath, outDir: nextDir });
      }
      if (!dirReady(nextDir)) throw fail('Release 压缩包缺少 index.html 或 version.json', 'APP_FRONTEND_BUILD');
      const built = readAppFrontendVersion(nextDir);
      if (compareSemver(built, remote.version) < 0) {
        throw fail(`压缩包版本 v${built}，低于 Release v${remote.version}`, 'APP_FRONTEND_BUILD');
      }
      const live = join(dataDir, 'app-frontend');
      const prev = join(dataDir, 'app-frontend-prev');
      await rm(prev, { recursive: true, force: true });
      if (existsSync(live)) await rename(live, prev);
      await rename(nextDir, live);
      await rm(prev, { recursive: true, force: true });
      job = { ...job, status: 'idle', phase: 'App 前端已更新', error: '', finishedAt: new Date().toISOString() };
      push(`App 前端已按 Release ${remote.tag} 更新到 v${readAppFrontendVersion(live)}`);
      return snapshot();
    } catch (error) {
      await rm(nextDir, { recursive: true, force: true }).catch(() => {});
      job = { ...job, status: 'error', phase: '', error: error.message || '更新失败', finishedAt: new Date().toISOString() };
      throw error;
    } finally {
      running = false;
      await rm(zipPath, { force: true }).catch(() => {});
    }
  }

  return { directory, snapshot, check, apply, androidPackage, androidFile };
}
