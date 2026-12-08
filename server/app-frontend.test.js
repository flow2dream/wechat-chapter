import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readAppFrontendVersion,
  resolveServedAppDir,
  fetchLatestAppRelease,
  pickReleaseAsset,
  safeApkFilename,
  openReleaseAsset,
  isCompleteZip,
  saveCompleteReleaseAsset,
  createAppFrontendService,
} from './app-frontend.js';

function writeFrontend(dir, version) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'version.json'), JSON.stringify({ version }));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>app</title>');
}

function releaseResponse(tag = 'v1.2.0', { zip = true } = {}) {
  const assets = [];
  if (zip) assets.push({ name: 'app-frontend.zip', browser_download_url: 'https://example.com/app-frontend.zip' });
  assets.push({ name: 'wechat-chapter.apk', browser_download_url: 'https://example.com/app.apk' });
  return new Response(JSON.stringify({
    tag_name: tag,
    name: `稿序 ${tag}`,
    html_url: `https://github.com/flow2dream/wechat-chapter/releases/tag/${tag}`,
    body: '来自 Release 的前端包',
    published_at: '2026-12-08T12:00:00Z',
    assets,
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

test('readAppFrontendVersion reads version.json and falls back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-ver-'));
  try {
    assert.equal(readAppFrontendVersion(dir), '0.0.0');
    writeFileSync(join(dir, 'version.json'), JSON.stringify({ version: '1.2.0' }));
    assert.equal(readAppFrontendVersion(dir), '1.2.0');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveServedAppDir prefers the newer of data copy and image copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-dir-'));
  try {
    const data = join(root, 'data');
    const bundled = join(root, 'dist-app');
    writeFrontend(join(data, 'app-frontend'), '1.0.0');
    writeFrontend(bundled, '1.1.0');
    assert.equal(resolveServedAppDir({ dataDir: data, bundledDir: bundled }), bundled);
    writeFrontend(join(data, 'app-frontend'), '1.2.0');
    assert.equal(resolveServedAppDir({ dataDir: data, bundledDir: bundled }), join(data, 'app-frontend'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pickReleaseAsset prefers the frontend zip', () => {
  const assets = [
    { name: 'notes.txt' },
    { name: 'wechat-chapter.apk' },
    { name: 'app-frontend.zip' },
  ];
  assert.equal(pickReleaseAsset(assets, /^app-frontend.*\.zip$/i).name, 'app-frontend.zip');
  assert.equal(pickReleaseAsset(assets, /\.apk$/i).name, 'wechat-chapter.apk');
});

test('fetchLatestAppRelease reads the latest GitHub release', async () => {
  const remote = await fetchLatestAppRelease({
    repo: 'flow2dream/wechat-chapter',
    fetchImpl: async () => releaseResponse('v2.1.68-android'),
  });
  assert.equal(remote.version, '2.1.68-android');
  assert.equal(remote.frontendZipName, 'app-frontend.zip');
  assert.equal(remote.apkUrl, 'https://example.com/app.apk');
  assert.equal(remote.source, 'github-release');
});

test('apply installs the release zip and refuses when already current', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-apply-'));
  try {
    const data = join(root, 'data');
    writeFrontend(join(root, 'dist-app'), '1.0.0');
    const service = createAppFrontendService({
      rootDir: root,
      dataDir: data,
      fetchImpl: async () => releaseResponse('v1.2.0'),
      extractZip: async ({ outDir }) => writeFrontend(outDir, '1.2.0'),
    });
    const updated = await service.apply();
    assert.equal(updated.version, '1.2.0');
    assert.equal(updated.source, 'data');
    assert.equal(updated.updateAvailable, false);
    assert.equal(updated.channel, 'github-release');
    assert.equal(readFileSync(join(data, 'app-frontend', 'version.json'), 'utf8').includes('1.2.0'), true);
    await assert.rejects(service.apply(), error => error.code === 'APP_FRONTEND_UP_TO_DATE');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('apply refuses a release that has no frontend zip', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-nozip-'));
  try {
    writeFrontend(join(root, 'dist-app'), '1.0.0');
    const service = createAppFrontendService({
      rootDir: root,
      dataDir: join(root, 'data'),
      fetchImpl: async () => releaseResponse('v9.0.0', { zip: false }),
      extractZip: async () => { throw new Error('should not extract'); },
    });
    await assert.rejects(service.apply(), error => error.code === 'APP_FRONTEND_NO_ASSET' && error.apkUrl.endsWith('.apk'));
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
    writeFrontend(join(root, 'dist-app'), '1.0.0');
    const service = createAppFrontendService({
      rootDir: root,
      dataDir: join(root, 'data'),
      fetchImpl: async () => {
        calls += 1;
        return releaseResponse('v2.1.68');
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
    writeFrontend(join(root, 'dist-app'), '1.0.0');
    const service = createAppFrontendService({
      rootDir: root,
      dataDir: join(root, 'data'),
      fetchImpl: async () => new Response(JSON.stringify({
        tag_name: 'v1.0.0',
        assets: [{ name: 'app-frontend.zip', browser_download_url: 'https://example.com/app.zip' }],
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
    writeFrontend(join(root, 'dist-app'), '1.0.0');
    const service = createAppFrontendService({
      rootDir: root,
      dataDir: join(root, 'data'),
      fetchImpl: async url => {
        if (String(url).includes('app.apk')) {
          assetCalls += 1;
          return new Response(TINY_ZIP, { status: 200, headers: { 'content-length': String(TINY_ZIP.length) } });
        }
        return releaseResponse('v2.1.68');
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

test('web console and app frontend do not share page modules', () => {
  const web = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/app/main.jsx', import.meta.url), 'utf8');
  assert.equal(web.includes('function UpdateSection'), false);
  assert.equal(web.includes('软件更新'), false);
  assert.equal(web.includes("from './app/"), false);
  assert.equal(web.includes('href="/download/android"'), true);
  assert.equal(app.includes('main.jsx'), false);
  assert.match(app, /GitHub Release/);
  assert.doesNotMatch(app, /styles\.css/);
});
