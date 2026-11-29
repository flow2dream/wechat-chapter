// 1.2.0 后插件中心移除，固定功能直接进入软件流程。
require('./electron-check-runner.cjs')(__filename);
const { app, BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'gaoxu-feature-ui-'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  await app.whenReady();
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(path.join(root, 'server/index.js'))});`], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DATA_DIR: path.join(temporary, 'data'), PORT: String(port), HOST: '127.0.0.1', SCHEDULER_DISABLED: '1', MODEL_BASE_URL: '', MODEL_API_KEY: '', MODEL_NAME: '', WECHAT_APP_ID: '', WECHAT_APP_SECRET: '', WECHAT_THUMB_MEDIA_ID: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const win = new BrowserWindow({ width: 1440, height: 1100, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  const run = script => win.webContents.executeJavaScript(script, true);
  try {
    let ready = false;
    for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) { ready = true; break; } } catch {} await pause(100); }
    assert.equal(ready, true, `功能服务未启动：${output}`);
    await win.loadURL(`http://127.0.0.1:${port}/#home`);
    await pause(800);
    assert.equal(await run("document.body.innerText.includes('插件中心')"), false, '侧栏不应显示插件中心');
    assert.equal(await run("document.body.innerText.includes('插件开发')"), false, '侧栏不应显示插件开发');
    assert.equal(await run("document.querySelectorAll('[aria-label*=\"插件\"]').length"), 0, '工作区不应暴露插件控件');
    const features = await run("fetch('/api/features').then(r=>r.json())");
    assert.ok(features.some(item => item.manifest.id === 'article-humanize'), '固定功能列表应包含中文润色');
    assert.ok(features.some(item => item.manifest.id === 'ai-trace-check'), '固定功能列表应包含 AI 痕迹检测');
    assert.equal(await run("(async()=>{const response=await fetch('/api/plugins/custom',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});return response.status;})()"), 410, '自定义功能安装接口应关闭');
    assert.deepEqual(errors, []);
    console.log('FEATURE UI PASS: plugin management UI removed, fixed feature API and disabled custom installation verified.');
  } catch (error) {
    console.error(error);
    console.error(errors);
    console.error(output);
    process.exitCode = 1;
  } finally { win.destroy(); child.kill(); app.exit(process.exitCode || 0); }
})();
