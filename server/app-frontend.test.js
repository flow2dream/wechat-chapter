import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readAppFrontendVersion,
  resolveServedAppDir,
  fetchRemoteAppFrontendVersion,
  createAppFrontendService,
} from './app-frontend.js';

function writeFrontend(dir, version) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'version.json'), JSON.stringify({ version }));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>app</title>');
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

test('fetchRemoteAppFrontendVersion keeps the highest version across mirrors', async () => {
  const fetchImpl = async url => {
    const value = String(url).includes('jsdelivr') ? '1.0.0' : '1.3.0';
    return new Response(JSON.stringify({ version: value }), { status: 200 });
  };
  const remote = await fetchRemoteAppFrontendVersion({
    repo: 'flow2dream/wechat-chapter',
    branch: 'main',
    fetchImpl,
  });
  assert.equal(remote.version, '1.3.0');
});

test('apply swaps only the app frontend directory and refuses when already current', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-apply-'));
  try {
    mkdirSync(join(root, '.git'));
    const data = join(root, 'data');
    writeFrontend(join(root, 'dist-app'), '1.0.0');
    const service = createAppFrontendService({
      rootDir: root,
      dataDir: data,
      sourceDir: root,
      fetchImpl: async () => new Response(JSON.stringify({ version: '1.1.0' }), { status: 200 }),
      build: async ({ outDir }) => writeFrontend(outDir, '1.1.0'),
    });
    const updated = await service.apply();
    assert.equal(updated.version, '1.1.0');
    assert.equal(updated.source, 'data');
    assert.equal(updated.updateAvailable, false);
    assert.equal(readFileSync(join(data, 'app-frontend', 'version.json'), 'utf8').includes('1.1.0'), true);
    await assert.rejects(service.apply(), error => error.code === 'APP_FRONTEND_UP_TO_DATE');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('apply refuses without a git checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-nogit-'));
  try {
    const service = createAppFrontendService({
      rootDir: root,
      dataDir: join(root, 'data'),
      sourceDir: root,
      fetchImpl: async () => new Response(JSON.stringify({ version: '9.0.0' }), { status: 200 }),
      build: async () => { throw new Error('should not build'); },
    });
    await assert.rejects(service.apply(), error => error.code === 'APP_FRONTEND_NO_GIT');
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
  assert.equal(app.includes('main.jsx'), false);
  assert.match(app, /更新前端/);
  assert.doesNotMatch(app, /styles\.css/);
});
