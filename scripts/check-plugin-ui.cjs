// 环境适配放在最前面：受限环境下 Chromium 会直接 FATAL 退出，本脚本随后
// 以 skip 语义退出 0（见 electron-check-runner.cjs）。父进程会在这里终止。
require('./electron-check-runner.cjs')(__filename);

const { app, BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'gaoxu-plugin-ui-'));
const out = process.env.UI_SCREENSHOT_DIR || temporary;
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', path.join(temporary, 'profile'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  await app.whenReady();
  const socket = http.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(path.join(root, 'server/index.js'))});`], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DATA_DIR: path.join(temporary, 'data'),
      PORT: String(port), HOST: '127.0.0.1',
      MODEL_BASE_URL: '', MODEL_API_KEY: '', MODEL_NAME: '',
      WECHAT_APP_ID: '', WECHAT_APP_SECRET: '', WECHAT_THUMB_MEDIA_ID: '',
      SCHEDULER_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const win = new BrowserWindow({ width: 1440, height: 1100, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  const run = script => win.webContents.executeJavaScript(script, true);
  const click = async (text, selector = 'button') => {
    console.log('Click:', text);
    await run(`(()=>{const button=[...document.querySelectorAll(${JSON.stringify(selector)})].find(item=>item.textContent.includes(${JSON.stringify(text)}));if(!button)throw new Error('Missing button '+${JSON.stringify(text)});button.click();})()`);
    await pause(250);
  };
  const setValue = async (selector, value) => run(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw new Error('Missing field '+${JSON.stringify(selector)});const setter=Object.getOwnPropertyDescriptor(el.constructor.prototype,'value').set;setter.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const checkCapability = async id => run(`(()=>{const box=document.querySelector(${JSON.stringify(`[aria-label="插件能力 ${id}"]`)});if(!box)throw new Error('Missing capability ${id}');box.click();return true;})()`);
  const capabilityState = id => run(`(()=>{const box=document.querySelector(${JSON.stringify(`[aria-label="插件能力 ${id}"]`)});if(!box)throw new Error('Missing capability ${id}');return box.checked;})()`);
  const shot = async name => { await pause(180); fs.writeFileSync(path.join(out, name), (await win.webContents.capturePage()).toPNG()); };
  try {
    let ready = false;
    for (let index = 0; index < 100; index += 1) {
      try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) { ready = true; break; } } catch { /* 服务仍在启动 */ }
      await pause(100);
    }
    assert.equal(ready, true, `插件中心服务未启动：${output}`);
    await win.loadURL(`http://127.0.0.1:${port}/#plugins`);
    await pause(700);
    assert.ok(await run("document.body.innerText.includes('插件中心')"), '插件中心页面应加载');
    assert.equal(await run("Boolean(document.querySelector('.plugin-toolbar button'))"), true, '需提供新建自定义插件入口');
    assert.ok(await run("document.querySelectorAll('[aria-label$=\"代码\"]').length >= 2"), '内置插件需可查看代码');
    assert.equal(await run("(()=>{const item=document.querySelector('[title=\"插件开发\"]');if(!item)return false;item.scrollIntoView({block:'nearest'});return item.getBoundingClientRect().height>0;})()"), true, '侧栏管理区需提供插件开发入口');
    await shot('plugins-center-desktop.png');

    await click('开发指南', '[aria-label="打开插件开发指南"]');
    await pause(450);
    assert.ok(await run("document.body.innerText.includes('插件开发指南')"), '插件开发指南页应打开');
    assert.equal(await run("Boolean(document.querySelector('.plugin-guide'))"), true, '插件开发指南根容器需存在');
    assert.ok(await run("document.querySelectorAll('[data-guide-section]').length >= 7"), '开发指南需覆盖完整章节');
    assert.ok(await run("document.querySelectorAll('.plugin-guide-table').length > 0"), '开发指南需展示契约对照表');
    assert.ok(await run("document.querySelectorAll('.plugin-guide .plugin-code-lines .tok-keyword').length > 0"), '开发指南代码示例需渲染关键字颜色');
    assert.ok(await run("document.querySelectorAll('.plugin-guide .plugin-code-lines .tok-string').length > 0"), '开发指南代码示例需渲染字符串颜色');
    assert.ok(await run("document.querySelectorAll('.plugin-guide .plugin-code-lines .tok-comment').length > 0"), '开发指南代码示例需渲染注释颜色');
    assert.notEqual(await run("getComputedStyle(document.querySelector('.plugin-guide .tok-keyword')).color"), await run("getComputedStyle(document.querySelector('.plugin-guide .tok-plain')).color"), '开发指南关键字与普通文本颜色需不同');
    await run("document.querySelector('[data-guide-nav=\"testing\"]').click()");
    await pause(400);
    assert.equal(await run("window.location.hash"), '#plugin-guide', '目录点击后应保留插件开发页路由');
    assert.equal(await run("Boolean(document.querySelector('.plugin-guide'))"), true, '目录点击后应停留在插件开发指南页');
    assert.equal(await run("(()=>{const section=document.getElementById('guide-testing');const rect=section.getBoundingClientRect();return rect.top>=0&&rect.top<innerHeight;})()"), true, '目录点击后应滚动到测试与排错章节');
    await shot('plugins-development-guide.png');
    await win.setContentSize(390, 844);
    await pause(300);
    assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'), true, '插件开发指南在 390 宽度下不应横向溢出');
    await win.setContentSize(1440, 1100);
    await pause(250);
    await run("window.location.hash='plugins'");
    await pause(500);
    assert.ok(await run("document.body.innerText.includes('插件中心')"), '开发指南应可返回插件中心');

    await click('新建自定义插件', '.plugin-toolbar button');
    assert.equal(await run("Boolean(document.querySelector('.plugin-editor-modal'))"), true, '自定义插件编辑器应打开');
    const code = `// 语法高亮注释\nasync function transform(input, context) {\n  context.log('UI 自定义插件已执行');\n  return { ...input.article, content: input.article.content + '\\n\\n> UI 自定义段落' };\n}\n\nasync function validate(input, context) {\n  return { checks: [{ name: 'UI 示例检查', status: 'passed', detail: '正文结构正常。' }] };\n}`;
    assert.equal(await capabilityState('article.transform'), true, 'article.transform 应默认勾选');
    assert.equal(await capabilityState('content.validate'), false, 'content.validate 默认不勾选');
    assert.equal(await capabilityState('model.use'), false, 'model.use 默认不勾选');
    await checkCapability('content.validate');
    await checkCapability('model.use');
    assert.equal(await capabilityState('content.validate'), true, 'content.validate 勾选后应生效');
    assert.equal(await capabilityState('model.use'), true, 'model.use 勾选后应生效');
    await setValue('[aria-label="插件代码"]', code);
    await pause(200);
    assert.ok(await run("document.querySelectorAll('.plugin-code-highlight .tok-keyword').length > 0"), '编辑器需渲染关键字语法颜色');
    assert.ok(await run("document.querySelectorAll('.plugin-code-highlight .tok-string').length > 0"), '编辑器需渲染字符串语法颜色');
    assert.ok(await run("document.querySelectorAll('.plugin-code-highlight .tok-comment').length > 0"), '编辑器需渲染注释语法颜色');
    assert.notEqual(await run("getComputedStyle(document.querySelector('.plugin-code-highlight .tok-keyword')).color"), await run("getComputedStyle(document.querySelector('.plugin-code-highlight .tok-plain')).color"), '关键字与普通文本颜色需不同');
    await click('试运行');
    await pause(600);
    assert.equal(await run("Boolean(document.querySelector('.plugin-test-result'))"), true, '试运行通过需显示结果');
    assert.ok(await run("document.querySelector('.plugin-test-result').textContent.includes('UI 自定义段落')"), '试运行结果需显示正文变化');
    assert.equal(await run("(()=>{const rect=document.querySelector('.plugin-test-result').getBoundingClientRect();return rect.top>=0&&rect.bottom<=innerHeight;})()"), true, '试运行结果需在可见区域');
    assert.ok(await run("document.querySelector('.plugin-test-result').textContent.includes('项检查')"), '试运行结果需显示 checks 摘要');
    await shot('plugins-editor-test-run.png');
    await click('保存插件');
    await pause(700);
    assert.equal(await run("Boolean(document.querySelector('.plugin-editor-modal'))"), false, '保存后编辑器应关闭');
    assert.equal(await run("document.querySelectorAll('.custom-plugin-mark').length >= 1"), true, '插件列表需出现自定义插件');

    await click('查看代码', '[aria-label^="查看"]');
    await pause(600);
    assert.equal(await run("Boolean(document.querySelector('.plugin-code-modal'))"), true, '代码查看窗口应打开');
    assert.ok(await run("document.querySelector('.plugin-code-meta').textContent.includes('server/')"), '需显示内置源码路径');
    assert.ok(await run("document.querySelector('.plugin-code-meta').textContent.includes('按插件 ID 定位')"), '默认应展示插件专属片段');
    assert.equal(await run("document.querySelector('.plugin-code-tabs button.on').textContent.includes('插件实现')"), true, '默认标签应为插件实现');
    const firstLineNumber = await run("Number(document.querySelector('.plugin-code-line > span').textContent)");
    assert.ok(firstLineNumber > 1, '专属片段应从源文件真实行号开始');
    const firstSnippet = await run("document.querySelector('.plugin-code-lines').textContent");
    assert.ok(firstSnippet.includes('article-structured'), '默认片段应包含当前插件 ID');
    assert.ok(await run("document.querySelectorAll('.plugin-code-lines .tok-keyword').length > 0"), '专属片段需渲染关键字颜色');
    await shot('plugins-plugin-specific-source.png');
    assert.equal(await run("document.querySelectorAll('.plugin-code-tabs button').length"), 3, '源码弹窗应有「插件实现」「入口函数」与「复制代码」三个按钮');
    assert.equal(await run("[...document.querySelectorAll('.plugin-code-tabs button')].some(button => button.textContent.includes('共享模块'))"), false, '源码弹窗不应存在共享模块按钮');
    assert.equal(await run("[...document.querySelectorAll('.plugin-code-tabs button')].some(button => button.textContent.includes('完整代码'))"), false, '源码弹窗不应存在完整代码按钮');
    assert.ok(await run("document.body.innerText.includes('共享')") === false, '页面文案不应再出现共享字样');
    assert.ok(await run("document.querySelectorAll('.plugin-code-lines .tok-string').length > 0"), '默认插件实现片段需渲染字符串颜色');
    assert.notEqual(await run("getComputedStyle(document.querySelector('.plugin-code-lines .tok-keyword')).color"), await run("getComputedStyle(document.querySelector('.plugin-code-lines .tok-plain')).color"), '源码查看器关键字与普通文本颜色需不同');
    await shot('plugins-built-in-source.png');
    await click('入口函数', '.plugin-code-tabs button');
    await pause(250);
    assert.ok(await run("document.querySelector('.plugin-code-lines').textContent.includes('async')"), '入口函数视图需显示入口源码');
    assert.equal(await run("document.querySelector('.plugin-code-tabs button.on').textContent.includes('入口函数')"), true, '入口函数标签应处于激活状态');
    await run("document.querySelector('[aria-label=\"关闭代码查看\"]').click()");
    await pause(300);
    assert.equal(await run("Boolean(document.querySelector('.plugin-code-modal'))"), false, '查看第二个插件前应关闭旧弹窗');
    await run("document.querySelector('[aria-label=\"查看编辑式正文生成代码\"]').click()");
    await pause(700);
    assert.ok(await run("document.querySelector('.plugin-code-modal').textContent.includes('编辑式正文生成')"), '第二个弹窗应对应编辑式正文生成');
    const secondSnippet = await run("document.querySelector('.plugin-code-lines').textContent");
    assert.notEqual(firstSnippet, secondSnippet, '不同插件默认片段应不同');
    assert.ok(secondSnippet.includes('article-editorial'), '第二个插件应显示自己的专属片段');
    assert.ok(await run("Number(document.querySelector('.plugin-code-line > span').textContent)") > 1, '第二个插件也应从真实行号开始');
    await run("document.querySelector('[aria-label=\"关闭代码查看\"]').click()");
    await pause(250);

    await click('编辑代码', '[aria-label^="编辑"]');
    await pause(600);
    assert.equal(await run("Boolean(document.querySelector('.plugin-editor-modal'))"), true, '自定义插件应可重新编辑');
    assert.ok(await run("document.querySelector('[aria-label=\"插件代码\"]').value.includes('transform')"), '编辑器需加载已保存代码');
    assert.equal(await capabilityState('article.transform'), true, '重新编辑时 article.transform 应保持勾选');
    assert.equal(await capabilityState('content.validate'), true, '重新编辑时 content.validate 应从已保存能力回显');
    assert.equal(await capabilityState('model.use'), true, '重新编辑时 model.use 应从已保存能力回显');
    await click('删除插件', '.plugin-editor-actions button');
    assert.equal(await run("Boolean(document.querySelector('.confirm-dialog'))"), true, '删除插件需二次确认');
    await run("document.querySelector('.confirm-actions button[aria-label=\"删除插件\"]').click()");
    await pause(700);
    assert.equal(await run("document.querySelectorAll('.custom-plugin-mark').length"), 0, '确认删除后列表应移除自定义插件');
    await win.setContentSize(390, 844);
    await pause(300);
    assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'), true, '插件中心在 390 宽度下不应横向溢出');
    await shot('plugins-center-mobile.png');
    assert.deepEqual(errors, []);
    console.log('PLUGIN UI PASS: plugin-specific source snippets with real line numbers, no shared-module view, syntax colors, in-app development guide, TOC scroll without route change, capability checkboxes, validate checks summary, highlighted custom editor, sandbox test run, persistence, deletion, 390px layout. Screenshots: ' + out);
  } catch (error) {
    console.error(error);
    console.error(errors);
    console.error(await run('document.body.innerText'));
    console.error(output);
    process.exitCode = 1;
  } finally {
    win.destroy();
    child.kill();
    app.exit(process.exitCode || 0);
  }
})();
