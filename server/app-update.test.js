import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareSemver,
  composeCliArgs,
  detectUpdateCapability,
  fetchRemoteVersion,
  gitArgsForSafeDirectory,
  readPackageVersion,
  createUpdateService,
} from './app-update.js';

test('compareSemver orders versions', () => {
  assert.equal(compareSemver('2.1.0', '2.1.1'), -1);
  assert.equal(compareSemver('2.2.0', '2.1.9'), 1);
  assert.equal(compareSemver('v2.1.0', '2.1.0'), 0);
  // 预发布 tag 低于同版本正式版，不能被当成更高版本。
  assert.equal(compareSemver('2.1.62-android-debug.2', '2.1.62'), -1);
  assert.equal(compareSemver('2.1.62', '2.1.62-android-debug.2'), 1);
  assert.equal(compareSemver('2.1.62-alpha.2', '2.1.62-alpha.10'), -1);
  assert.equal(compareSemver('2.1.62-beta', '2.1.62-alpha'), 1);
});

test('gitArgsForSafeDirectory prefixes -c safe.directory for Docker mounts', () => {
  assert.deepEqual(
    gitArgsForSafeDirectory('/deploy', ['rev-parse', '--is-inside-work-tree']),
    ['-c', 'safe.directory=/deploy', 'rev-parse', '--is-inside-work-tree'],
  );
});

test('composeCliArgs pins project name so /deploy cwd does not invent project deploy', () => {
  assert.deepEqual(
    composeCliArgs({
      composeFile: 'docker-compose.prod.yml',
      composeProject: 'wechat-data-console',
      command: ['up', '-d'],
    }),
    ['compose', '-p', 'wechat-data-console', '-f', 'docker-compose.prod.yml', 'up', '-d'],
  );
  assert.deepEqual(
    composeCliArgs({
      composeFile: 'docker-compose.prod.yml',
      composeProject: '',
      command: ['build'],
    }),
    ['compose', '-f', 'docker-compose.prod.yml', 'build'],
  );
});

test('detectUpdateCapability recognizes git and docker modes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-cap-'));
  try {
    assert.equal(detectUpdateCapability(dir, {}).mode, 'unknown');
    mkdirSync(join(dir, '.git'));
    assert.equal(detectUpdateCapability(dir, {}).canApply, true);
    assert.equal(detectUpdateCapability(dir, { WECHAT_UPDATE_IN_DOCKER: '1' }).canApply, false);
    assert.equal(detectUpdateCapability(dir, { WECHAT_UPDATE_IN_DOCKER: '1', UPDATE_ALLOW_DOCKER: 'true' }).canApply, true);
    writeFileSync(join(dir, 'docker-compose.prod.yml'), 'services: {}\n');
    const compose = detectUpdateCapability('/app', {
      WECHAT_UPDATE_IN_DOCKER: '1',
      UPDATE_SOURCE_DIR: dir,
      UPDATE_COMPOSE_FILE: 'docker-compose.prod.yml',
      DOCKER_HOST: 'unix:///var/run/docker.sock',
    });
    assert.equal(compose.mode, 'docker-compose');
    assert.equal(compose.canApply, false);
    assert.match(compose.reason, /宿主机|502/);
    assert.equal(compose.composeProject, 'wechat-data-console');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Docker Compose 部署不在容器内自更新，避免 force-recreate 杀掉自己', () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-docker-guard-'));
  try {
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'docker-compose.prod.yml'), 'services: {}\n');
    const base = {
      WECHAT_UPDATE_IN_DOCKER: '1',
      UPDATE_SOURCE_DIR: dir,
      DOCKER_HOST: 'unix:///var/run/docker.sock',
    };
    // UPDATE_ALLOW_DOCKER 只放行 git 自重启，不应重新打开容器自重建。
    for (const env of [base, { ...base, UPDATE_ALLOW_DOCKER: 'true' }]) {
      const capability = detectUpdateCapability('/app', env);
      assert.equal(capability.mode, 'docker-compose');
      assert.equal(capability.canApply, false);
      assert.match(capability.reason, /宿主机/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchRemoteVersion falls back across mirrors when GitHub fails', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    if (String(url).includes('api.github.com')) {
      throw new Error('fetch failed');
    }
    if (String(url).includes('raw.githubusercontent.com')) {
      return new Response('nope', { status: 502 });
    }
    if (String(url).includes('cdn.jsdelivr.net')) {
      return new Response(JSON.stringify({ name: 'wechat-data-console', version: '2.1.1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected ${url}`);
  };
  const remote = await fetchRemoteVersion({
    repo: 'flow2dream/wechat-chapter',
    branch: 'main',
    fetchImpl,
  });
  assert.equal(remote.version, '2.1.1');
  assert.match(remote.source, /jsdelivr/);
  assert.ok(calls.some(url => url.includes('api.github.com')));
  assert.ok(calls.some(url => url.includes('cdn.jsdelivr.net')));
});

test('fetchRemoteVersion picks the newest version when some mirrors are stale', async () => {
  const fetchImpl = async url => {
    const text = String(url);
    if (text.includes('/releases/latest')) {
      return new Response('{"message":"Not Found"}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    if (text.includes('/contents/package.json')) {
      return new Response(JSON.stringify({ version: '2.1.2' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (text.includes('raw.githubusercontent.com')) {
      return new Response(JSON.stringify({ version: '2.1.1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (text.includes('cdn.jsdelivr.net')) {
      return new Response(JSON.stringify({ version: '2.1.0' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (text.includes('fastly.jsdelivr.net') || text.includes('ghproxy.net')) {
      return new Response('nope', { status: 502 });
    }
    throw new Error(`unexpected ${url}`);
  };
  const remote = await fetchRemoteVersion({
    repo: 'flow2dream/wechat-chapter',
    branch: 'main',
    fetchImpl,
  });
  assert.equal(remote.version, '2.1.2');
  assert.equal(remote.source, 'github-contents');
});

test('createUpdateService tracks autoApply setting and up-to-date apply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-svc-'));
  const settings = new Map();
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', version: '9.9.9' }));
  mkdirSync(join(dir, '.git'));
  const service = createUpdateService({
    rootDir: dir,
    currentVersion: '9.9.9',
    store: {
      getSetting: (key, fallback) => (settings.has(key) ? settings.get(key) : fallback),
      saveSetting: (key, value) => settings.set(key, value),
    },
    repo: 'flow2dream/wechat-chapter',
    branch: 'main',
    restart: () => {},
    fetchImpl: async () => new Response(JSON.stringify({ version: '9.9.9' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  });
  assert.equal(service.status().autoApply, false);
  assert.equal(service.setAutoApply(true).autoApply, true);
  assert.equal(readPackageVersion(dir), '9.9.9');

  const checked = await service.check();
  assert.equal(checked.remote?.version, '9.9.9');
  await assert.rejects(() => service.apply(), error => error.code === 'UPDATE_UP_TO_DATE' || /最新版本/.test(error.message));
  rmSync(dir, { recursive: true, force: true });
});

test('apply returns applying snapshot immediately instead of blocking on rebuild', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-async-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }));
    mkdirSync(join(dir, '.git'));
    const service = createUpdateService({
      rootDir: dir,
      currentVersion: '1.0.0',
      store: {
        getSetting: (_key, fallback) => fallback,
        saveSetting: () => {},
      },
      repo: 'flow2dream/wechat-chapter',
      branch: 'main',
      restart: () => {},
      fetchImpl: async () => new Response(JSON.stringify({ version: '1.0.1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    const started = Date.now();
    const snapshot = await service.apply();
    assert.ok(Date.now() - started < 3000, 'apply should return quickly');
    assert.equal(snapshot.job.status, 'applying');
    assert.equal(snapshot.updateAvailable, true);
    // 后台会因假 .git 失败；等它落到 error，确认不会一直卡死。
    const deadline = Date.now() + 5000;
    let latest = service.status();
    while (Date.now() < deadline && latest.job.status === 'applying') {
      await new Promise(resolve => setTimeout(resolve, 50));
      latest = service.status();
    }
    assert.equal(latest.job.status, 'error');
    assert.match(String(latest.job.error || ''), /./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
