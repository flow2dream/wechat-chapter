# 验证报告 · 选题中心批量管理 · 2026-11-07

「稿序」微信公众号内容工作台 —— 选题中心批量化管理能力的测试与验证。范围限定现有本地单用户 MVP，不引入回收站/软删除，不改动选题生成链路。

- 仓库：`/Users/hai/Desktop/wechat-publish-system`
- 分支：`main`（基线提交 `8ab10bb`）
- 环境：macOS / Node v26.3.0 / Electron 42.11.18
- 结论：**全部通过**（`npm test` 247/247、`npm run build` 成功、`node scripts/e2e-api.mjs` 26/26，三项 exit 0）
- 环境受限跳过：**0 项**（本机 Electron 用 `--no-sandbox --disable-gpu` 加固后可真实启动）
- 本任务范围：只改测试文件与脚本（`server/*.test.js`、`scripts/`、`docs/`），未修改业务实现
- 发现的产品缺陷：**无**（测试过程中发现的 2 处断言偏差均为本报告作者对契约文案的误读，已在用例中按实际契约修正，见 §5）

---

## 1. 总览

| 层级 | 命令 | 结果 |
| --- | --- | --- |
| 单元 / 集成测试 | `npm test` | **passed** · 247 tests，247 pass，0 fail，0 skipped（基线 228，本任务 +19） |
| 生产构建 | `npm run build` | **passed** · `✓ built in 1.11s`（dist `index-Z0zYFmQT.js` 453.17 kB / `index-6M7nmXZ3.css` 109.56 kB） |
| API 端到端 | `node scripts/e2e-api.mjs` | **passed** · 26 项断言全通过（基线 19，本任务 +7） |
| 桌面 UI 检查 | `npm run test:ui` | **passed** · 真实 Electron 渲染，含批量管理交互与三档宽度 |
| 桌面 UI 检查（文章工作室） | `node scripts/check-article-ui.cjs` | 未在本任务改动范围内（既有脚本未修改） |

新增/扩展的测试资产：

- `server/topic-batch.test.js`：13 → **19** 条用例（+6）
- `scripts/e2e-api.mjs`：19 → **26** 项断言（+7），其中 6 项为批量专用分组
- `scripts/check-ui.cjs`：新增批量管理交互段落 + `topics-batch-{390,1024,1440}.png` 截图

覆盖率（`node --test --experimental-test-coverage`）：

| 文件 | 行 | 分支 | 函数 |
| --- | --- | --- | --- |
| `server/topic-batch.js`（批量生成核心） | **100.00%** | **100.00%** | **100.00%** |

---

## 2. 功能 → 用例 → 命令 → 结果

「结果」列 `passed` 为实测通过，`skipped` 为环境受限跳过，`未覆盖` 为自动化未触及并注明归属。

### 2.1 后端批量状态变更 API（`POST /api/topics/batch`）

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| 批量收藏：全部命中 | `topic-batch.test.js` · batch collect marks every selected topic | `npm test` | passed |
| 批量收藏：经真实选题生成链路建 3 个后收藏 | `e2e-api.mjs` · 批量 collect：建 3 个选题后一次收藏 | `node scripts/e2e-api.mjs` | passed |
| 批量忽略：写入 `statusBeforeIgnore` | `topic-batch.test.js` · batch ignore remembers the previous status once | `npm test` | passed |
| 批量忽略：已是忽略态不被自身状态覆盖 | 同上（`ignored-saved` 保持 `已收藏`） | `npm test` | passed |
| 批量忽略：幂等（重复调用不重置标记） | 同上 | `npm test` | passed |
| 批量恢复：回退到记忆状态并清除标记 | `topic-batch.test.js` · batch restore returns each topic to its remembered status | `npm test` | passed |
| 批量恢复：`statusBeforeIgnore` 为空/缺失回落「待评估」 | 同上（`ignored-bare` / `ignored-empty`） | `npm test` | passed |
| **ignore→restore 反推原状态**（恢复后是「已收藏」而非「待评估」） | `e2e-api.mjs` · 批量 ignore 记住原状态，restore 后回到「已收藏」 | `node scripts/e2e-api.mjs` | passed |
| 批量删除：物理移除，列表不再包含 | `topic-batch.test.js` · batch delete removes topics physically | `npm test` | passed |
| 批量删除：重复删除记为 `failed` 而非 500 | 同上 | `npm test` | passed |
| 批量删除：端到端列表不再包含 | `e2e-api.mjs` · 批量 delete：列表不再包含 | `node scripts/e2e-api.mjs` | passed |
| 部分失败：混合 1 个不存在 id → `updated=2 / failed=1` | `e2e-api.mjs` · 批量部分失败 | `node scripts/e2e-api.mjs` | passed |
| 部分失败：其余 id 照常生效、未选中项不受影响 | 同上 | `node scripts/e2e-api.mjs` | passed |
| 部分失败：全部缺失仍 200 + `updated=[]` | `topic-batch.test.js` · batch operations succeed partially | `npm test` | passed |
| 事务性：`delete` 只删命中项，未命中的不计入 updated | `topic-batch.test.js` · batch delete…second attempt as failed | `npm test` | passed |
| 幂等：重复 collect 不报错 | `topic-batch.test.js` · batch ignore…stays idempotent | `npm test` | passed |

### 2.2 后端批量校验与上限

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| `ids=[]` → 400 | `e2e-api.mjs` · 批量校验 | `node scripts/e2e-api.mjs` | passed |
| `ids` 非数组（字符串） → 400 | 同上 | `node scripts/e2e-api.mjs` | passed |
| `ids` 超 200 → 400 | 同上 | `node scripts/e2e-api.mjs` | passed |
| 未知 action → 400 | 同上 | `node scripts/e2e-api.mjs` | passed |
| **上限边界**：200 可接受 / 201 拒绝（`tests pure boundary`） | `topic-batch.test.js` · 批量上限取边界值 | `npm test` | passed |
| **生成上限边界**：10 可接受 / 11 拒绝 | 同上 | `npm test` | passed |
| `ids` 含非字符串/空串/纯空格 → 400 | `topic-batch.test.js` · batch rejects malformed ids | `npm test` | passed |
| 无 body（缺 Content-Type）不 500 | 同上 | `npm test` | passed |
| 错误文案指向具体规则（逐条精确匹配） | `topic-batch.test.js` · 批量校验的错误文案指向具体规则 | `npm test` | passed |
| **校验顺序**：ids 规则先于 action 规则 | 同上（`archive + ids:[]` → 「请选择要批量操作的选题」） | `npm test` | passed |
| 校验失败不改数据 | `e2e-api.mjs` · 批量校验 / `topic-batch.test.js` | 两项命令 | passed |

### 2.3 审计写入

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| 四种 action 各写一条汇总审计（`topic.batch_<action>`） | `topic-batch.test.js` · 每个批量操作都只写一条带动作名的汇总审计 | `npm test` | passed |
| 审计字段：`targetId=batch` / `actor=workspace-owner` / `detail=批量X N 个选题` / 有 `id` 与合法 `createdAt` | 同上 | `npm test` | passed |
| 一条批量请求只对应一条审计（3 个选题不膨胀成 3 条） | `e2e-api.mjs` · 批量操作各写一条汇总审计 | `node scripts/e2e-api.mjs` | passed |
| 批量生成审计 `topic.batch_generated` | `topic-batch.test.js` · batch generate creates one workflow…audits once | `npm test` | passed |
| 生成 0 个任务时仍写审计（detail `批量创建 0 个写作任务`） | `topic-batch.test.js` · batch generate enforces its smaller id limit | `npm test` | passed |
| 校验失败不写审计 | `topic-batch.test.js` · batch rejects malformed ids | `npm test` | passed |

### 2.4 批量生成写作任务（`POST /api/topics/batch/generate`）

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| 每个选题建一个 workflow，`created` 顺序与 ids 一致 | `topic-batch.test.js` · batch generate creates one workflow per topic | `npm test` | passed |
| `articleOptions` 非法（样式不存在） → 400 且零任务 | `e2e-api.mjs` · 批量 generate / `topic-batch.test.js` | 两项命令 | passed |
| 生成器类型不符 → 400 且零任务 | `topic-batch.test.js` · batch generate validates article options | `npm test` | passed |
| 参数校验先于任何任务创建 | 同上 + `e2e-api.mjs`（`created` 之前断言 `/api/tasks` 为 0） | 两项命令 | passed |
| 未传 `articleOptions` 套用默认样式与生成器 | `topic-batch.test.js` · 批量生成在未传 articleOptions 时套用默认 | `npm test` | passed |
| **未配模型时仍创建任务**，workflow 绑定正确 `topicId` | `e2e-api.mjs` · 批量 generate：超限与非法参数…未配模型仍建任务 | `node scripts/e2e-api.mjs` | passed |
| 未配模型任务在后台如实失败、不产出文章 | 同上（`status=failed`、`result=null`、`/api/articles` 为 0） | `node scripts/e2e-api.mjs` | passed |
| **串行性**：任意时刻在飞的 `createTask` ≤ 1 | `topic-batch.test.js` · never has two createTask calls in flight | `npm test` | passed |
| 串行性：单条失败后继续且不并发 | `topic-batch.test.js` · keeps going after one createTask throws | `npm test` | passed |
| `workflowId` 两种形状（`workflow.id` / 扁平 `id`）与缺失落 `null` | `topic-batch.test.js` · falls back across the workflowId shapes | `npm test` | passed |
| 连续两次调用状态隔离 | `topic-batch.test.js` · repeated calls do not leak state | `npm test` | passed |
| 空选择不读取选题、不调用 createTask | `topic-batch.test.js` · generateBatchTopics 面对空选择 | `npm test` | passed |
| 无消息异常回退通用原因（`创建写作任务失败`） | `topic-batch.test.js` · 对无消息异常回退 | `npm test` | passed |
| 模型真实产出文章正文 | —— | —— | **未覆盖** · 归属：真实模型调用（`server/agent.js` 侧由 `article-studio.test.js` 等既有用例覆盖，不在批量链路范围） |

### 2.5 前端多选 UI 与浮动操作栏（`scripts/check-ui.cjs`）

| 功能 | 用例（断言名） | 命令 | 结果 |
| --- | --- | --- | --- |
| 每张卡片有复选框且可点选 | 每个选题卡片都要有多选复选框 / 卡片选中后需高亮 | `npm run test:ui` | passed |
| 选中后浮动操作栏出现（`role=toolbar`、`aria-label=批量操作`） | 选中后需出现浮动操作栏 | `npm run test:ui` | passed |
| 计数文案「已选 N / 共 M」 | 计数断言（1/3、3/3、0/3、2/3） | `npm run test:ui` | passed |
| 全选当前结果生效 | 全选当前结果应选中全部可见卡片 | `npm run test:ui` | passed |
| **全选只作用于当前筛选**（筛选外项目不被选中） | 全选不得越过筛选边界选中第 3 个选题 | `npm run test:ui` | passed |
| 筛选外已选项提示「其中 N 个在当前筛选外」 | 操作栏需提示筛选外的已选项数量 | `npm run test:ui` | passed |
| 清除选择生效、操作栏消失 | 清除选择后操作栏消失 | `npm run test:ui` | passed |
| 批量收藏请求体（`action` + `ids`） | 批量收藏请求体断言 | `npm run test:ui` | passed |
| 成功 toast / 结果区文案 | 已收藏 2 个选题 | `npm run test:ui` | passed |
| 操作完成后清空选择 | 批量操作成功后清空选择 | `npm run test:ui` | passed |
| 部分失败：结果区「成功 2 个，失败 1 个」+ 失败明细（id + 原因） | 部分失败需在结果区说明 / 失败明细需列出… | `npm run test:ui` | passed |
| 部分失败：toast 同步失败数量 | toast 需同步部分失败结果 | `npm run test:ui` | passed |
| 批量删除：二次确认 + 不可撤销文案 | 批量删除需二次确认 / 确认文案需说明不可撤销 | `npm run test:ui` | passed |
| 批量删除：取消保留、确认移除 | 取消删除不得移除选题 / 删除后只应剩下 1 个 | `npm run test:ui` | passed |
| 批量生成：复用创作工作室、标题「批量为 N 个选题生成文章」 | 标题断言 ×2 | `npm run test:ui` | passed |
| 批量生成请求体（`ids` + `articleOptions`） | 批量生成需提交所选 ids / articleOptions | `npm run test:ui` | passed |
| 批量生成结果文案 + 「查看任务」入口 | 已创建 2 个写作任务 / 跳转任务页 | `npm run test:ui` | passed |
| 三档宽度（390 / 1024 / 1440）操作栏与卡片不越界 | 操作栏越界 / 第 N 张选题卡片越界 / 文档横向溢出 | `npm run test:ui` | passed |
| 全程无 console error | `assert.deepEqual(errors,[])` | `npm run test:ui` | passed |
| Shift+点击区间选择 | —— | —— | **未覆盖** · 归属：UI 交互（Electron 注入合成 `shiftKey` 事件不可靠；该分支由 t2 手工冒烟覆盖，如需固化建议改用 React 层单测） |
| Esc 清除选择（页面容器 + document 双通道） | —— | —— | **未覆盖** · 归属：UI 交互（同上，键盘事件在隐藏窗口下的派发不稳定） |
| 深色主题下的新样式表现 | —— | —— | **不适用** · 应用本身没有深色主题开关 |

### 2.6 环境受限跳过机制

| 功能 | 用例 | 命令 | 结果 |
| --- | --- | --- | --- |
| Electron 无法启动时明确 skip 并 exit 0 | `scripts/electron-check-runner.cjs` 的 `skip()` 路径（未安装 Electron / 被信号终止 / `sandbox initialization failed` / `GPU process isn't usable`） | `npm run test:ui` | 本机未触发（真实启动成功）；机制保持有效，且 skip 路径**不会**打印 `UI PASS` |
| 本次是否出现跳过 | 汇总输出 | `npm run test:ui` | **skipped 0 项** |

---

## 3. 变异验证（测试是否真的能抓住回归）

只对业务实现做临时变异，验证后立即还原（`sha256sum -c` 校验一致），业务实现无残留改动。

| # | 变异 | 预期红 | 实测 |
| --- | --- | --- | --- |
| 1 | `topic-batch.js` 串行 `for await` → `Promise.all` 并发 | 串行性用例 | **3 条失败** |
| 2 | `index.js` ignore 不写 `statusBeforeIgnore` | 忽略/恢复用例 | **1 条失败** |
| 3 | `index.js` 逐条写审计（而非一条汇总） | 审计用例 | **3 条失败** |
| 4 | `index.js` 上限 `>` 改 `>=`（200 变不可接受） | 上限边界用例 | **1 条失败** |
| 5 | `index.js` restore 不 `delete statusBeforeIgnore` | 恢复用例 | **1 条失败** |
| 6 | `index.js` action 校验提前到 ids 校验之前 | 校验顺序用例 | **1 条失败** |
| 7 | `src/main.jsx` 「全选当前结果」改 `topics`（越过筛选） | UI 筛选边界断言 | **1 条失败** |

第 7 项首次变异**未被捕获**（当时三个 fixture 全部可见，`searched === topics`），补了「筛选后全选」断言后重跑变异即变红 —— 该断言是为闭合这个盲区而新增的。

---

## 4. 复现命令

```bash
npm test                      # 247/247，exit 0
npm run build                 # ✓ built，exit 0
node scripts/e2e-api.mjs      # 26/26，exit 0
npm run test:ui               # Electron 渲染检查（含批量 UI + 三档宽度），exit 0
```

`scripts/e2e-api.mjs` 的批量断言分组（每个断言打印 `PASS/FAIL <name>`）：

```
PASS 批量 collect：建 3 个选题后一次收藏，列表状态变为已收藏
PASS 批量 ignore 记住原状态，restore 后回到「已收藏」而不是「待评估」
PASS 批量部分失败：混入 1 个不存在 id 返回 updated=2 / failed=1 且其余照常生效
PASS 批量校验：ids=[] / 非数组 / 超 200 均 400 且不改数据
PASS 批量操作各写一条汇总审计（targetId=batch，actor=workspace-owner）
PASS 批量 delete：列表不再包含，重复删除记为 failed 而不是 500
PASS 批量 generate：超限与非法参数 400 且零任务，未配模型仍建任务并落对 topicId
```

UI 检查会输出 `topics-batch-{390,1024,1440}.png` 截图到临时目录（可用 `UI_SCREENSHOT_DIR` 指定）。

---

## 5. 测试过程中的观察（非产品缺陷）

1. `scripts/e2e-api.mjs` 的假模型对每次选题请求返回**相同标题**，而选题生成链路有「标题去重」，因此无法建出 3 个选题。已在假模型侧给标题加递增序号（测试夹具改动，不涉及业务实现）。
2. 批量删除的 `detail` 在「重复删除」场景下会是 `批量删除 0 个选题`；审计按 `created_at DESC` 返回，原断言用下标取值会取到最后一次。已改为按 `detail` 定位。
3. UI 检查脚本首次报「复选框 2 !== 3」，原因是同一 `#topics` hash 导航不会重新挂载 React。已在脚本内改用变化的 query 强制真实加载。
4. 批量删除结果文案实际为「已删除 N 个」，与「已收藏 N 个选题」不同（只有 collect 追加「选题」二字）。用例已按实际契约断言。

---

## 6. 未覆盖项汇总与归属

| 未覆盖项 | 归属 | 说明 |
| --- | --- | --- |
| 真实模型生成文章正文（批量链路） | 真实模型调用 | 本脚本用假模型 + 「未配模型」两个极端分支；真实产出由既有 `article-studio.test.js` / `server/*.test.js` 覆盖 |
| 真实公众号接口（草稿/发布） | 外部服务 | 未配 `WECHAT_APP_ID`，走「未配置」分支；见 `docs/verification-2026-11-07.md` |
| Shift+点击区间选择 | UI 交互 | Electron 隐藏窗口下合成 `shiftKey` 事件不稳定；t2 已手工冒烟，建议后续用 React 组件层单测固化 |
| Esc 清除选择的键盘通道 | UI 交互 | 同上 |
| 批量操作进行中的 spinner / `aria-busy` 视觉态 | UI 交互 | 需要可控的慢响应夹具；功能分支本身已由请求体断言覆盖 |
| 深色主题下的新样式 | 不适用 | 应用无深色主题开关 |

---

## 7. 结论

批量管理功能（4 种状态/删除操作 + 批量生成 + 前端多选与浮动操作栏）在以下三层均通过：

- **单测**：`server/topic-batch.js` 行/分支/函数 **100%**；batch 路由的每个分支（含审计、上限边界、校验顺序、默认参数、串行性）均有对应用例。
- **端到端**：真实 server 进程 + 真实选题生成链路，覆盖「建 3 个 → collect → ignore → restore → 部分失败 → 校验 → delete」完整闭环，以及生成链路的上限/参数/未配模型分支。
- **UI**：真实 Electron 渲染，覆盖复选框、浮动操作栏、全选（含筛选边界）、清除、计数、部分失败明细、删除二次确认、批量生成，并在 390/1024/1440 三档确认无横向溢出、全程无 console error。

三项必跑命令 `npm test`、`npm run build`、`node scripts/e2e-api.mjs` 全部 exit 0，环境受限跳过 0 项。**未发现产品缺陷。**