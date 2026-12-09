// 手机 App 的安装包发布信息。界面打进 APK，服务器只提供完整安装包，不托管 App 页面。
import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const DEFAULT_FETCH_TIMEOUT_MS = 12_000;

// 从 Release tag 提取用于比较和展示的 semver 主版本号。
// tag 常带渠道后缀（如 v2.1.91-android-debug），只取开头的数字段，避免后缀干扰版本比较，也让 App 里的「可以更新到 2.1.91」展示更干净。
export function releaseVersion(tag) {
  const raw = String(tag ?? '').trim().replace(/^v/i, '');
  const match = raw.match(/^(\d+(?:\.\d+){0,3})/);
  return match ? match[1] : raw;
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

// GitHub 安装包下载镜像前缀，按实测稳定性排序；下载时并发竞速取第一个成功的。
// gh-proxy.com 比 ghproxy.net 稳定——后者对刚发布的资源回源慢、易限流，会让下载挂起。
const APK_MIRROR_PREFIXES = [
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
];

function assetMirrors(url) {
  const raw = String(url || '').trim();
  if (!raw) return [];
  if (!/^https:\/\/(github\.com|api\.github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)\//i.test(raw)) {
    return [raw];
  }
  return [...APK_MIRROR_PREFIXES.map(prefix => `${prefix}${raw}`), raw];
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
        .then(() => fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) }))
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
  const apk = pickReleaseAsset(assets, /\.apk$/i);
  return {
    version,
    tag: String(release.tag_name),
    name: String(release.name || release.tag_name),
    htmlUrl: String(release.html_url || ''),
    notes: String(release.body || '').slice(0, 1200),
    publishedAt: release.published_at || null,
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

function fail(message, code, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

export function createAppFrontendService({
  dataDir,
  repo = process.env.UPDATE_REPO || 'flow2dream/wechat-chapter',
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  logger = null,
  fetchImpl = fetch,
} = {}) {
  let job = { error: '', checkedAt: null, remote: null };
  let packageCache = { at: 0, value: null };
  let cacheJob = null;
  const push = line => logger?.info?.('app-release', String(line ?? '').slice(0, 300));

  const snapshot = () => {
    const remote = job.remote;
    return {
      version: remote?.version || '',
      tag: remote?.tag || '',
      name: remote?.name || '',
      htmlUrl: remote?.htmlUrl || '',
      notes: remote?.notes || '',
      publishedAt: remote?.publishedAt || null,
      hasApk: Boolean(remote?.apkUrl),
      downloadPath: '/download/android',
      repo,
      channel: 'github-release',
      checkedAt: job.checkedAt,
      error: job.error,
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

  function apkCachePath(pack) {
    return join(dataDir, 'android-download', `${safeApkFilename(pack.tag).replace(/\.apk$/i, '')}-${pack.name}`);
  }

  // 只看磁盘缓存，不下载。命中返回文件信息，未命中返回 null。
  // 路由用它判断能否直接 response.download，避免被全量下载阻塞住首字节。
  async function androidCachedFile() {
    const pack = await androidPackage();
    const dest = apkCachePath(pack);
    try {
      if (await fileIsCompleteZip(dest)) return { path: dest, name: pack.name, tag: pack.tag };
    } catch { /* 还没有缓存 */ }
    return null;
  }

  // 返回第一份可读的上游响应（不读 body），交给路由直接流式转发，首字节即刻下发。
  async function openAndroidStream() {
    const pack = await androidPackage();
    const response = await openReleaseAsset(pack.mirrors, fetchImpl);
    return { response, name: pack.name, tag: pack.tag };
  }

  // 后台并发去重预热：把完整校验过的安装包落盘，下次请求直接命中缓存。
  // 失败只记日志，不抛错——预热是优化，不该影响当前请求。
  function ensureCached() {
    if (cacheJob) return cacheJob;
    cacheJob = (async () => {
      try {
        const pack = await androidPackage();
        const dest = apkCachePath(pack);
        try {
          if (await fileIsCompleteZip(dest)) return { path: dest, cached: true };
        } catch { /* 需要下载 */ }
        await saveCompleteReleaseAsset({ urls: pack.mirrors, destPath: dest, fetchImpl });
        return { path: dest, cached: false };
      } catch (error) {
        push(`预热安装包缓存失败：${error.message || error}`);
        return null;
      } finally {
        cacheJob = null;
      }
    })();
    return cacheJob;
  }

  async function androidFile() {
    const cached = await androidCachedFile();
    if (cached) return cached;
    const pack = await androidPackage();
    const dest = apkCachePath(pack);
    await saveCompleteReleaseAsset({ urls: pack.mirrors, destPath: dest, fetchImpl });
    return { path: dest, name: pack.name, tag: pack.tag };
  }

  async function check() {
    try {
      const remote = await fetchLatestAppRelease({ repo, token, fetchImpl });
      job = { remote, checkedAt: new Date().toISOString(), error: '' };
      push(`已读取 Release ${remote.tag}`);
      // 顺手把安装包元数据塞进缓存，并后台预热 APK：用户随后点「更新」时尽量命中缓存，秒下。
      if (remote.apkUrl) {
        packageCache = {
          at: Date.now(),
          value: {
            url: remote.apkUrl,
            name: safeApkFilename(remote.apkName),
            tag: remote.tag,
            mirrors: assetMirrors(remote.apkUrl),
          },
        };
        ensureCached();
      }
      return snapshot();
    } catch (error) {
      job = { ...job, error: error.message || '检查失败' };
      throw error;
    }
  }

  return { snapshot, check, androidPackage, androidFile, androidCachedFile, openAndroidStream, ensureCached };
}
