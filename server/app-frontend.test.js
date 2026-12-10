import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  fetchLatestAppRelease,
  pickReleaseAsset,
  releaseVersion,
  safeApkFilename,
  openReleaseAsset,
  isCompleteZip,
  saveCompleteReleaseAsset,
  createAppFrontendService,
} from './app-frontend.js';

function releaseResponse(tag = 'v1.2.0', { zip = true } = {}) {
  const assets = [];
  if (zip) assets.push({ name: 'app-frontend.zip', browser_download_url: 'https://example.com/app-frontend.zip' });
  assets.push({ name: 'wechat-chapter.apk', browser_download_url: 'https://example.com/app.apk' });
  return new Response(JSON.stringify({
    tag_name: tag,
    name: `稿序 ${tag}`,
    html_url: `https://github.com/flow2dream/wechat-chapter/releases/tag/${tag}`,
    body: '安装包',
    published_at: '2026-12-08T12:00:00Z',
    assets,
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

test('releaseVersion strips channel suffixes for clean comparison', () => {
  assert.equal(releaseVersion('v2.1.72'), '2.1.72');
  assert.equal(releaseVersion('2.1.72'), '2.1.72');
  assert.equal(releaseVersion('v2.1.91-android-debug'), '2.1.91');
  assert.equal(releaseVersion('v2.1.62-android-debug.2'), '2.1.62');
  assert.equal(releaseVersion('android-debug'), 'android-debug');
  assert.equal(releaseVersion(''), '');
});

test('pickReleaseAsset selects the android package', () => {
  const assets = [
    { name: 'notes.txt' },
    { name: 'wechat-chapter.apk' },
    { name: 'app-frontend.zip' },
  ];
  assert.equal(pickReleaseAsset(assets, /\.apk$/i).name, 'wechat-chapter.apk');
});

test('fetchLatestAppRelease reads the apk and ignores a frontend zip', async () => {
  const remote = await fetchLatestAppRelease({
    repo: 'flow2dream/wechat-chapter',
    fetchImpl: async () => releaseResponse('v2.1.72'),
  });
  assert.equal(remote.version, '2.1.72');
  assert.equal(remote.apkName, 'wechat-chapter.apk');
  assert.equal(remote.apkUrl, 'https://example.com/app.apk');
  assert.equal(remote.frontendZipUrl, undefined);
  assert.equal(remote.source, 'github-release');
});

test('check reports the latest release without downloading a page bundle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-check-'));
  const seen = [];
  try {
    const service = createAppFrontendService({
      dataDir: join(root, 'data'),
      fetchImpl: async url => {
        seen.push(String(url));
        return releaseResponse('v2.1.72');
      },
    });
    const result = await service.check();
    assert.equal(result.version, '2.1.72');
    assert.equal(result.tag, 'v2.1.72');
    assert.equal(result.hasApk, true);
    assert.equal(result.downloadPath, '/download/android');
    assert.equal(result.channel, 'github-release');
    assert.equal(service.apply, undefined);
    assert.equal(seen.some(url => url.includes('.zip')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('safeApkFilename keeps a downloadable apk name', () => {
  assert.equal(safeApkFilename('wechat-chapter.apk'), 'wechat-chapter.apk');
  assert.equal(safeApkFilename('稿序 app.apk'), 'app.apk');
  assert.equal(safeApkFilename(''), 'wechat-chapter.apk');
});

test('androidPackage remembers the latest release apk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-apk-'));
  let calls = 0;
  try {
    const service = createAppFrontendService({
      dataDir: join(root, 'data'),
      fetchImpl: async () => {
        calls += 1;
        return releaseResponse('v2.1.72');
      },
    });
    const first = await service.androidPackage();
    const second = await service.androidPackage();
    assert.equal(first.name, 'wechat-chapter.apk');
    assert.equal(first.url, 'https://example.com/app.apk');
    assert.deepEqual(second, first);
    assert.equal(calls, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('androidPackage refuses a release without an apk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-noapk-'));
  try {
    const service = createAppFrontendService({
      dataDir: join(root, 'data'),
      fetchImpl: async () => new Response(JSON.stringify({
        tag_name: 'v1.0.0',
        assets: [{ name: 'notes.txt', browser_download_url: 'https://example.com/notes.txt' }],
      }), { status: 200 }),
    });
    await assert.rejects(service.androidPackage(), error => error.code === 'APP_DOWNLOAD_MISSING');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const TINY_ZIP = Buffer.from('UEsDBBQAAAAAALxpiF2sKpPYAgAAAAIAAAAFAAAAYS50eHRoaVBLAQIUAxQAAAAAALxpiF2sKpPYAgAAAAIAAAAFAAAAAAAAAAAAAACAAQAAAABhLnR4dFBLBQYAAAAAAQABADMAAAAlAAAAAAA=', 'base64');

test('isCompleteZip rejects a truncated apk', () => {
  assert.equal(isCompleteZip(TINY_ZIP), true);
  assert.equal(isCompleteZip(TINY_ZIP.subarray(0, 20)), false);
});

test('saveCompleteReleaseAsset skips a partial file and keeps a complete apk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'apk-save-'));
  const dest = join(dir, 'app.apk');
  try {
    const saved = await saveCompleteReleaseAsset({
      urls: ['https://example.com/partial.apk', 'https://example.com/app.apk'],
      destPath: dest,
      fetchImpl: async url => {
        const body = String(url).includes('partial') ? TINY_ZIP.subarray(0, 20) : TINY_ZIP;
        return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } });
      },
    });
    assert.equal(saved.size, TINY_ZIP.length);
    assert.equal(isCompleteZip(readFileSync(dest)), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('androidFile serves the cached complete apk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'apk-file-'));
  let assetCalls = 0;
  try {
    const service = createAppFrontendService({
      dataDir: join(root, 'data'),
      fetchImpl: async url => {
        if (String(url).includes('app.apk')) {
          assetCalls += 1;
          return new Response(TINY_ZIP, { status: 200, headers: { 'content-length': String(TINY_ZIP.length) } });
        }
        return releaseResponse('v2.1.72');
      },
    });
    const first = await service.androidFile();
    const second = await service.androidFile();
    assert.equal(first.name, 'wechat-chapter.apk');
    assert.equal(second.path, first.path);
    assert.equal(assetCalls, 1);
    assert.equal(isCompleteZip(readFileSync(first.path)), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('openReleaseAsset uses the next mirror when the first download fails', async () => {
  const response = await openReleaseAsset(
    ['https://example.com/missing.apk', 'https://example.com/app.apk'],
    async url => {
      if (String(url).includes('missing')) return new Response('no', { status: 404 });
      return new Response('apk-bytes', { status: 200 });
    },
  );
  assert.equal(await response.text(), 'apk-bytes');
});

test('androidPackage mirrors github apk urls through gh-proxy.com first', async () => {
  const root = mkdtempSync(join(tmpdir(), 'apk-mirror-'));
  try {
    const service = createAppFrontendService({
      dataDir: join(root, 'data'),
      fetchImpl: async () => new Response(JSON.stringify({
        tag_name: 'v2.1.91',
        name: 'v2.1.91',
        assets: [{ name: 'wechat-chapter.apk', browser_download_url: 'https://github.com/flow2dream/wechat-chapter/releases/download/v2.1.91/wechat-chapter.apk' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    });
    const pack = await service.androidPackage();
    assert.ok(pack.mirrors[0].startsWith('https://gh-proxy.com/'));
    assert.ok(pack.mirrors.some(m => m.startsWith('https://ghproxy.net/')));
    assert.ok(pack.mirrors.includes('https://github.com/flow2dream/wechat-chapter/releases/download/v2.1.91/wechat-chapter.apk'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('androidCachedFile is null on a cold cache and resolves after ensureCached', async () => {
  const root = mkdtempSync(join(tmpdir(), 'apk-cold-'));
  try {
    const service = createAppFrontendService({
      dataDir: join(root, 'data'),
      fetchImpl: async url => {
        if (String(url).includes('app.apk')) {
          return new Response(TINY_ZIP, { status: 200, headers: { 'content-length': String(TINY_ZIP.length) } });
        }
        return releaseResponse('v2.1.72');
      },
    });
    assert.equal(await service.androidCachedFile(), null);
    const warmed = await service.ensureCached();
    assert.ok(warmed?.path);
    const cached = await service.androidCachedFile();
    assert.ok(cached);
    assert.equal(cached.name, 'wechat-chapter.apk');
    assert.equal(isCompleteZip(readFileSync(cached.path)), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ensureCached deduplicates concurrent warm-up downloads', async () => {
  const root = mkdtempSync(join(tmpdir(), 'apk-dedup-'));
  let downloads = 0;
  let gate;
  const gatePromise = new Promise(resolve => { gate = resolve; });
  try {
    const service = createAppFrontendService({
      dataDir: join(root, 'data'),
      fetchImpl: async url => {
        if (String(url).includes('app.apk')) {
          downloads += 1;
          await gatePromise;
          return new Response(TINY_ZIP, { status: 200, headers: { 'content-length': String(TINY_ZIP.length) } });
        }
        return releaseResponse('v2.1.72');
      },
    });
    const a = service.ensureCached();
    const b = service.ensureCached();
    await new Promise(resolve => setTimeout(resolve, 20));
    gate();
    await Promise.all([a, b]);
    assert.equal(downloads, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('openAndroidStream returns the upstream response without buffering the body', async () => {
  const root = mkdtempSync(join(tmpdir(), 'apk-stream-'));
  try {
    const service = createAppFrontendService({
      dataDir: join(root, 'data'),
      fetchImpl: async url => {
        if (String(url).includes('app.apk')) {
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(TINY_ZIP);
              controller.close();
            },
          });
          return new Response(body, { status: 200, headers: { 'content-length': String(TINY_ZIP.length) } });
        }
        return releaseResponse('v2.1.72');
      },
    });
    const { response, name } = await service.openAndroidStream();
    assert.equal(name, 'wechat-chapter.apk');
    assert.equal(response.status, 200);
    // body 未被消费：路由才能把它原样 pipe 给客户端，首字节立即下发。
    assert.equal(response.body?.locked, false);
    const bytes = await response.arrayBuffer();
    assert.equal(Buffer.from(bytes).equals(TINY_ZIP), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('web console and app frontend do not share page modules', () => {
  const web = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/app/main.jsx', import.meta.url), 'utf8');
  assert.equal(web.includes('function UpdateSection'), false);
  assert.equal(web.includes('软件更新'), false);
  assert.equal(web.includes("from './app/"), false);
  assert.equal(web.includes('href="/download/android"'), true);
  assert.equal(app.includes('main.jsx'), false);
  assert.match(app, /GitHub Release/);
  assert.match(app, /installApk/);
  assert.match(app, /'更新'/);
  const installer = readFileSync(new URL('../plugins/apk-install/android/src/main/java/cn/bangnote/apkinstall/ApkInstallPlugin.java', import.meta.url), 'utf8');
  assert.match(installer, /bangnote\.cn/);
  assert.match(installer, /\/download\/android/);
  assert.match(installer, /ZIP_EOCD/);
  assert.doesNotMatch(app, /下载安装包/);
  assert.doesNotMatch(app, /styles\.css/);
  assert.doesNotMatch(app, /\/app\//);
  assert.doesNotMatch(app, /app-frontend/);
  const server = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  assert.equal(server.includes('/api/app-frontend'), false);
  assert.match(server, /没有这个页面/);
});

test('evolution memory uses SSE changes with a 30 second fallback', () => {
  const source = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('function EvolutionMemoryPage');
  const end = source.indexOf('\nfunction ', start + 1);
  const page = source.slice(start, end);
  assert.match(source, /<EvolutionMemoryPage notify=\{setToast\} active=\{page === 'evolution'\}/);
  assert.match(page, /new EventSource\('\/api\/wechat\/evolution\/events'\)/);
  assert.match(page, /eventSource\.onmessage = \(\) => \{ requestRefresh\(\); \}/);
  assert.match(page, /window\.setTimeout\(requestRefresh, 30_000\)/);
  assert.doesNotMatch(page, /setTimeout\(tick, 5000\)/);
  assert.match(page, /document\.visibilityState !== 'visible'/);
  assert.match(page, /ruleBusy \|\| featureEditingId/);
  assert.match(page, /if \(!silent\) setLoading\(false\)/);
});

test('mobile evolution page uses SSE with absolute url, bearer query token and a 30 second fallback', () => {
  const source = readFileSync(new URL('../src/app/main.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('function EvolutionPage');
  const end = source.indexOf('\nfunction ', start + 1);
  const page = source.slice(start, end);
  assert.match(source, /<EvolutionPage active=/);
  assert.match(page, /new EventSource\(/);
  assert.match(page, /resolveApiUrl\('\/api\/wechat\/evolution\/events'\)/);
  assert.match(page, /\?token=\$\{encodeURIComponent\(token\)\}/);
  assert.match(page, /window\.setTimeout\(requestRefresh, 30_000\)/);
  assert.match(page, /document\.visibilityState !== 'visible'/);
  assert.match(page, /busy \|\| editingId/);
  assert.match(page, /load\(\{ silent: true \}\)/);
});
