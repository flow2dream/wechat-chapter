import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { WECHAT_COLLECTION_PAGE_STATE_SCRIPT, wechatCollectionNavigationScript } from './wechat-navigation.mjs';

if (process.versions.electron) {
  const { app, BrowserWindow } = electron;
  app.setPath('userData', process.env.WECHAT_NAV_TEST_PROFILE);
  void app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { backgroundThrottling: false } });
  try {
    // Real Chromium layout: no accessible text on the compact header icon, a
    // transformed offscreen sidebar, official span/title menus and badge text.
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`
      <style>
      .icon_top_menu { position:fixed; left:30px; top:20px; width:40px; height:40px; }
      nav { position:fixed; left:0; top:80px; width:220px; transform:translateX(-240px); }
      .open { transform:none; }
      .weui-desktop-menu__link { display:block; padding:12px; }
      .menu-fold .weui-desktop-sub-menu { display:none; }
      h1 { margin-left:250px; }
      </style>
      <i class="icon_top_menu" onclick="document.querySelector('nav').classList.add('open'); this.style.display='none'; window.actions.push('global')"></i>
      <nav id="js_index_menu"><div class="weui-desktop-menu__item menu-fold">
        <span class="weui-desktop-menu__link" title="内容管理" onclick="this.parentElement.classList.toggle('menu-fold'); window.actions.push('parent')">内容管理 <b>2</b></span>
        <ul class="weui-desktop-sub-menu"><li><a class="weui-desktop-menu__link" title="发表记录" href="javascript:;" onclick="window.actions.push('records'); setTimeout(() => { document.querySelector('h1').textContent='发表记录'; }, 80)">发表记录 <b>3</b></a></li></ul>
      </div></nav><h1>首页</h1><script>window.actions=[]</script>
    `));
    const attempted = [];
    for (let i = 0; i < 8; i += 1) {
      const result = await window.webContents.executeJavaScript(wechatCollectionNavigationScript('published', attempted));
      if (result.moved) attempted.push(result.label);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.deepEqual(await window.webContents.executeJavaScript('window.actions'), ['global', 'parent', 'records']);
    assert.ok((await window.webContents.executeJavaScript(WECHAT_COLLECTION_PAGE_STATE_SCRIPT)).headings.includes('发表记录'));

    // Content in a visible same-origin frame is navigable too. Inaccessible
    // frames are never required and no page globals are invoked by the helper.
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<iframe style="width:800px;height:500px" srcdoc="<button title='发表记录' onclick='this.outerHTML=&quot;&lt;h1&gt;发表记录&lt;/h1&gt;&quot;'>发表记录</button>"></iframe>`));
    const result = await window.webContents.executeJavaScript(wechatCollectionNavigationScript('published'));
    assert.equal(result.label, '发表记录');
    assert.ok((await window.webContents.executeJavaScript(WECHAT_COLLECTION_PAGE_STATE_SCRIPT)).headings.includes('发表记录'));
    console.log('WECHAT_NAV_BROWSER_OK');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(process.exitCode || 0);
  }
  });
} else {
  test('hidden Chromium view opens a collapsed WeChat navigation and supports visible same-origin frames', { timeout: 30_000 }, async t => {
    const profile = await mkdtemp(join(tmpdir(), 'wechat-navigation-test-'));
    try {
      // Hidden test window: GPU 与进程沙箱对本用例没有价值，但二者在受限环境
      // （无桌面会话 / 内核拒绝 sandbox / CI 容器）会让 Chromium 直接 FATAL 退出。
      // 显式关闭后仍能真实执行渲染与脚本，只有真的起不来时才 skip。
      const child = spawn(electron, [fileURLToPath(import.meta.url), ...HEADLESS_SWITCHES], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '', WECHAT_NAV_TEST_PROFILE: profile },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      const timer = setTimeout(() => child.kill(), 25_000);
      try {
        const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
        // 无头 CI / 受限沙箱里 Chromium 可能连进程都起不来（sandbox 或 GPU 被内核拒绝）。
        // 这不是断言失败，而是环境能力缺失：显式 skip 并打印原因，不伪报通过。
        // 只有在子进程确实失败且输出命中环境特征时才跳过；能启动就必须真跑。
        const sandboxFailure = findSandboxFailure(output);
        if (code !== 0 && sandboxFailure) {
          t.skip(`Chromium 无法在本机启动：${sandboxFailure}（本机沙箱/显示环境受限，非断言失败；真机桌面会话下会实际执行）`);
          return;
        }
        assert.equal(code, 0, output);
        assert.match(output, /WECHAT_NAV_BROWSER_OK/);
      } finally { clearTimeout(timer); }
    } finally { await rm(profile, { recursive: true, force: true }); }
  });
}

// 环境特征：内核拒绝 Chromium 沙箱，或 GPU 进程不可用导致浏览器 FATAL 退出。
const SANDBOX_FAILURE_PATTERNS = [
  /sandbox initialization failed: ([^\n]+)/i,
  /GPU process isn't usable/i,
];

// 隐藏窗口测试不需要 GPU 与进程沙箱；开启它们只会在受限环境下把用例整片打挂。
const HEADLESS_SWITCHES = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'];

function findSandboxFailure(output) {
  const text = String(output ?? '');
  for (const pattern of SANDBOX_FAILURE_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[0].replace(/\s+/g, ' ').trim();
  }
  return '';
}
