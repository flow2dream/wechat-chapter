#!/usr/bin/env node
/**
 * 轻量 API 冒烟：启动生产服务，检查健康检查、总览、文章列表与 MCP 发现。
 * 不依赖真实公众号或模型密钥。
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const probe = createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const { port } = probe.address();
await new Promise(resolve => probe.close(resolve));
const dataDir = mkdtempSync(join(tmpdir(), 'wechat-e2e-'));
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['--env-file-if-exists=.env', 'server/index.js'], {
  cwd: join(dirname(fileURLToPath(import.meta.url)), '..'),
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    DATA_DIR: dataDir,
    WECHAT_COLLECT_INTERVAL_MINUTES: '0',
    WECHAT_COLLECT_RUN_ON_START: 'false',
    WECHAT_BROWSER_PROBE_ON_START: 'false',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', chunk => { output += chunk; process.stdout.write(chunk); });
child.stderr.on('data', chunk => { output += chunk; process.stderr.write(chunk); });

const waitReady = async () => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`服务提前退出：${child.exitCode}\n${output}`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return response.json();
    } catch { /* retry */ }
    await delay(250);
  }
  throw new Error(`服务未在时限内就绪\n${output}`);
};

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

try {
  const health = await waitReady();
  assert(health?.ok === true, 'health.ok 应为 true');
  assert(health?.mcp?.http, 'health 应包含 MCP HTTP 地址');

  const overview = await (await fetch(`${base}/api/overview?days=30`)).json();
  assert(typeof overview?.totalArticles === 'number', 'overview.totalArticles 应为数字');

  const articles = await (await fetch(`${base}/api/wechat/articles?limit=5`)).json();
  assert(Array.isArray(articles?.items), 'articles.items 应为数组');
  assert(typeof articles?.total === 'number', 'articles.total 应为数字');

  const mcp = await (await fetch(`${base}/api/mcp`)).json();
  assert(Array.isArray(mcp?.tools) && mcp.tools.length > 0, 'mcp.tools 不应为空');

  const schedule = await (await fetch(`${base}/api/wechat/collect/schedule`)).json();
  assert('enabled' in schedule, 'collect schedule 应返回 enabled');

  const evolution = async (method, path, body, status = 200) => {
    const response = await fetch(`${base}/api/wechat/evolution${path}`, {
      method, headers: { 'Content-Type':'application/json' }, body: JSON.stringify(body),
    });
    const data = await response.json();
    assert(response.status === status, `${method} ${path} 预期 ${status}，实际 ${response.status} ${data.error ?? ''}`);
    return data;
  };
  const { hypotheses } = await evolution('PUT','/hypotheses',{ hypotheses:[
    { dimension:'topic', claim:'企业应用高于工具更新', basis:'24h' }, { dimension:'topic', claim:'模型发布高于全组基准 2.5%' },
  ] });
  const reviewed = hypotheses.map(({ id }) => ({ id, status:'pending' }));
  const input = { latestAnalysis:'样本不足，继续观察', points:[], days:30, basis:'72h', hypotheses:reviewed };
  const same = hypotheses[0];
  await evolution('PUT','/hypotheses',{ hypotheses:[{id:same.id,status:'supported'},
    {dimension:same.dimension,claim:same.claim,status:'rejected'}] },400);
  const newClaim = { dimension:'topic',claim:'工具更新高于模型发布' };
  await evolution('PUT','/analysis',{ ...input,hypotheses:[...reviewed,newClaim,newClaim] },400);
  const afterConflict = await evolution('GET','');
  assert(afterConflict.hypotheses.length === 2 && afterConflict.hypotheses.every(h=>h.status==='pending')
    && !afterConflict.reviews.length,'冲突批次不能留下状态修改、新假设或复盘');
  await evolution('PUT','/latest-analysis',{ markdown:input.latestAnalysis },400);
  await evolution('PUT','/analysis',{ ...input, hypotheses:reviewed.slice(1) },400);
  await evolution('PUT','/analysis',{ ...input, apply:{} },400);
  const { memory } = await evolution('PUT','/analysis',input);
  assert(memory.reviews.length === 1 && memory.cohorts.days === 30 && memory.cohorts.basis === '72h', '复盘需使用指定范围');
  const comparison = memory.hypotheses.find(h => h.claim.startsWith('模型发布')).cohortEvidence;
  assert(comparison.referenceMode === 'baseline' && comparison.thresholdSource === 'claim' && comparison.threshold === 0.025, '全组对照和小数百分比应正确识别');
  const patch = { id:hypotheses.find(h => h.claim.startsWith('模型发布')).id, operator:'gte' };
  await evolution('PUT','/hypotheses',{ hypotheses:[patch] },400);
  const saved = await evolution('PUT','/hypotheses',{ hypotheses:[{...patch,minLift:0}] });
  assert(saved.hypotheses.find(h => h.id === patch.id).minLift === 0, '明确填写 0 时应允许切换比较方式');
  await evolution('PUT','/hypotheses',{ hypotheses:[{id:patch.id,operator:'gt'}] },400);
  const review = await evolution('GET',`/reviews/${memory.reviews[0].id}`);
  assert(!review.invalid && review.wording.items.length === 0, '无新观察时不生成措辞记录');
  const rule = { text:'先写明企业应用场景', source:'repeated', propose:true, days:30,
    hypothesisId:hypotheses.find(h => h.basis === '24h').id };
  await evolution('POST','/standing-rules',{ ...rule, basis:'72h' },400);
  const proposal = await evolution('POST','/standing-rules',{ ...rule, basis:'24h' },201);
  assert(proposal.rule.days === 30 && proposal.rule.status === 'proposed', 'AI 策略应保留范围并等待确认');
  await evolution('PATCH',`/standing-rules/${proposal.rule.id}`,{ status:'active' },400);
  const proposed = await evolution('POST','/standing-rules',{ text:'价格数字写明币种',source:'repeated' },201);
  const undo = `/decisions/${proposed.rule.decisionId}/override`;
  assert(proposed.memory.decisions.find(d=>d.id===proposed.rule.decisionId)?.canOverride,'新提议应当可以撤回');
  const accepted = await evolution('PATCH',`/standing-rules/${proposed.rule.id}`,{status:'active',preference:true});
  const stale = await evolution('POST',undo,{actor:'human'},400);
  assert(stale.code==='DECISION_NOT_REVERSIBLE','旧页面不能撤回已被作者采纳的规则');
  const retained = await evolution('GET','');
  assert(retained.standingRules.find(r=>r.id===proposed.rule.id)?.applicable
    && retained.decisions.length===accepted.memory.decisions.length,'拒绝旧操作后应保留已确认的规则和决策日志');
  const disposable = await evolution('POST','/standing-rules',{ text:'结尾给出操作步骤',source:'rejection' },201);
  const undoPending = `/decisions/${disposable.rule.decisionId}/override`;
  const undone = await evolution('POST',undoPending,{actor:'human'});
  assert(undone.overridden && !undone.memory.standingRules.some(r=>r.id===disposable.rule.id),'可撤回待定提议');
  await evolution('POST',undoPending,{actor:'human'},400);
  await evolution('POST','/standing-rules',{ text:'开头不要使用空泛的评价' },201);
  await evolution('PUT','/predictions',{ predictions:[{ claim:'本篇 24h 阅读至少 100 次' }] },400);
  const unsupported = await evolution('PUT','/predictions',{ predictions:[{ claim:'本篇 24h 阅读高于基准 10',status:'confirmed' }] },400);
  assert(/依据/.test(unsupported.error), '初次登记人工判定也应要求填写复核依据');
  for (const claim of ['本篇 48h 阅读高于基准','本篇 24h 阅读未超过基准','本篇 24h 阅读时长高于基准','本篇 24h 阅读高于基准的 80%',
    '本篇 24h 阅读并未显著提升','工具更新没有超过模型发布']) {
    await evolution('PUT','/predictions',{ predictions:[{ claim }] },400);
  }
  const { predictions:[prediction] } = await evolution('PUT','/predictions',{ predictions:[{ claim:'《72h 打开率下降》本篇 ２４ｈ 阅读高于基准 1,000 次' }] });
  assert(prediction.basis === '24h' && prediction.baselineReads === 1000 && prediction.targetReads === 1001, '时点、指标和千分位均应按正文识别');
  const duplicate = await evolution('PUT','/predictions',{ predictions:[{id:prediction.id,status:'confirmed',reason:'本次复核'}, {claim:prediction.claim,reason:''}] },400);
  assert(/一次/.test(duplicate.error) && (await evolution('GET','')).predictions[0].status === 'pending', '批内重复更新应整批拒绝并保留原状态');
  const brief = await evolution('GET','?view=brief');
  for (const query of ['?days=14','?basis=total','?days=7&days=30']) await evolution('GET',query,undefined,400);
  const scoped = await evolution('GET','?view=brief&days=30&basis=72h');
  assert(scoped.days === 30 && scoped.requestedDays === 30 && scoped.basis === '72h' && scoped.truncated === false
    && scoped.limitReached === false && typeof scoped.collectionWarning === 'string', '简报应带上真实范围和覆盖异常');
  await evolution('PUT','/predictions',{ predictions:[{id:prediction.id,boundAt:'2026-01-01T00:00:00Z'}] },400);
  assert(brief.standingRules.length === 2 && brief.standingRules.every(r => r.applicable)
    && brief.standingRules.some(r => r.id === proposed.rule.id) && !brief.standingRules.some(r => r.id === proposal.rule.id),
    '简报保留人工新增和确认的两条偏好，排除仍待确认的提议');
  assert(brief.tasks.length === 1 && brief.predictionSummary.pendingCount === 1 && !brief.bindingIssues.length, '待办和摘要应一致');
  assert(brief.observationIssues.length === 0 && brief.predictionSummary.metrics.observationConflicts === 0, '未关联的预测不能算作读数冲突');
  assert(brief.conditionIssues.length === 0 && brief.predictionSummary.metrics.conditionIssues === 0, '正常条件不应误报');
  assert(Object.values(brief.skippedRecords).every(n => n === 0), '正常复盘不应出现异常记录');
  const ledger = join(dataDir, 'article-evolution', 'predictions.json');
  const old = JSON.parse(readFileSync(ledger,'utf8'));
  old.predictions[0].claim = old.predictions[0].claim.replace('阅读高于','阅读时长高于');
  writeFileSync(ledger, JSON.stringify(old));
  const paused = await evolution('GET','?view=brief');
  assert(paused.conditionIssues.length === 1 && paused.conditionIssues[0].id === prediction.id && /阅读次数/.test(paused.conditionIssues[0].reason)
    && paused.predictionSummary.metrics.conditionIssues === 1 && paused.tasks.length === 0 && paused.predictionSummary.unlinkedCount === 0,
    '旧预测条件不适用时应提示原因，不再要求关联文章');
  const path = `/predictions/${prediction.id}`;
  const denied = await evolution('PUT','/predictions',{predictions:[{id:prediction.id,targetArticleId:'new'}]},400);
  assert(/条件/.test(denied.error),'旧条件异常的预测不能直接关联');
  await evolution('POST',`${path}/resolve`,{status:'missed'},400);
  await evolution('POST',`${path}/resolve`,{status:'missed',reason:'人工核对旧原文'});
  await evolution('PUT','/predictions',{predictions:[{id:prediction.id,status:'pending'}]},400);
  await evolution('POST',`${path}/resolve`,{status:'pending',reason:'存档前撤回'});
  await evolution('DELETE',path,{},400);
  await evolution('DELETE',path,{ reason:'本次取消投稿' });
  const { changes } = await evolution('GET',`${path}/changes`);
  assert(changes[0].reason === '本次取消投稿' && changes[0].action === 'archive', '归档应记录原因');
  assert((await evolution('GET','?view=brief')).tasks.length === 0, '归档后不再列入待办');

  // 这些修改本身不依赖预测，只有在回传整份记忆时才会读到故障。
  const rulesPath = join(dataDir, 'article-evolution', 'standing-rules.json');
  const featuresPath = join(dataDir, 'article-evolution', 'article-features.json');
  const previousRules = readFileSync(rulesPath), previousLedger = readFileSync(ledger);
  const preference = { text: '引用原话时在段末注明出处' };
  const features = { items: [{ id: 'story', topic: '企业应用' }] };
  try {
    writeFileSync(ledger, '{');
    await evolution('POST', '/standing-rules', preference, 400);
    await evolution('PUT', '/features', features, 400);
    assert(readFileSync(rulesPath).equals(previousRules), '回传记忆失败时，规则文件应保持原样');
    assert(!existsSync(featuresPath), '回传记忆失败时，不能遗留新建的特征文件');
  } finally { writeFileSync(ledger, previousLedger); }
  assert(!(await evolution('GET', '')).standingRules.some(row => row.text === preference.text), '失败的规则不应生效');
  const retry = await evolution('POST', '/standing-rules', preference, 201);
  assert(retry.memory.standingRules.filter(row => row.text === preference.text).length === 1, '重试后只应存在一条规则');
  assert((await evolution('PUT', '/features', features)).features[0].id === 'story', '修复台账后可重新保存特征');
  const validFeatures = readFileSync(featuresPath);
  const brokenFeatures = JSON.stringify({ items:[{id:'story',topic:{}}] });
  try {
    writeFileSync(featuresPath, brokenFeatures);
    await evolution('PUT','/features',features,400);
    assert(readFileSync(featuresPath,'utf8')===brokenFeatures,'损坏的同编号记录应原样保留');
  } finally { writeFileSync(featuresPath,validFeatures); }

  // 临时数据目录中的审核队列，不连接公众号。先拒绝一份无预测稿，再由下一稿声明采用。
  const submit = async (suffix,body,status) => {
    const response = await fetch(`${base}/api/wechat/submissions${suffix}`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    });
    const data = await response.json();
    assert(response.status===status,`投稿操作失败 ${response.status} ${data.error || ''}`);
    return data;
  };
  const article = {title:'计量方法',content:'正文中的计量对象',cover:'local-cover'};
  const first = await submit('',article,201);
  await submit(`/${first.submissionId}/reject`,{note:'单位需要解释'},200);
  const action = (await evolution('GET','?view=brief')).advice.decisions.actions.find(i=>i.type==='rejection');
  assert(action?.version,'拒稿应自动进入简报');
  const endpoint = `/decisions/${action.id}`;
  const controls = {version:action.version,action:'pause',reason:'核实出处'};
  const frozen = await evolution('POST',`${endpoint}/review`,controls);
  await evolution('POST',`${endpoint}/review`,controls,409);
  const declaration = {decisionId:action.id,version:action.version,choice:'adopt',reason:'首段写明单位'};
  await submit('',{...article,decisionLinks:[declaration]},400);
  const version = frozen.memory.decisionCenter.items.find(i=>i.id===action.id).version;
  const resumed = await evolution('POST',`${endpoint}/review`,{...controls,version,action:'resume'});
  declaration.version = resumed.memory.advice.decisions.actions.find(i=>i.id===action.id).version;
  const second = await submit('',{...article,decisionLinks:[declaration]},201);
  const record = (await evolution('GET',`${endpoint}/history`)).versions;
  assert(record.length===4 && record[0].executions[0]?.id===second.submissionId,'投稿及人工操作应保留四个不同版本');
  assert(!JSON.stringify(record).includes(article.content),'决策记录不能含投稿正文');
  // 本地 Agent 提交一条没有热度数据的短讯。选题记录随投稿保留，网页改题不覆盖原题。
  const candidate = { event:'平台下月关闭免费版', sourceTitle:'停服公告', sourceUrl:'https://example.org/news',
    disclosedAt:new Date(Date.now()-3600000).toISOString(), titles:['示例平台下月关闭免费版'],
    reason:'公告明确了停服日期', scores:{news:21,timing:4,headline:20} };
  await evolution('POST','/editorial/candidates',{items:[candidate,candidate]},400);
  const {candidates} = await evolution('POST','/editorial/candidates',{items:[candidate]},201);
  const board = await evolution('GET','/editorial');
  assert(board.candidates[0].total===null && board.candidates[0].id===candidates[0].id,'缺热度仍可保存，不补零');
  const news = await submit('',{title:candidate.titles[0],candidateId:candidates[0].id,content:'平台宣布下月关闭免费版。',cover:'local-cover'},201);
  const edited = await fetch(base+'/api/wechat/submissions/'+news.submissionId,{
    method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'修订后的标题'}) });
  assert(edited.ok, '应能在待审核页修改短讯标题');
  const trace = (await evolution('GET','/editorial')).articles.find(a=>a.id===news.submissionId);
  assert(trace.originalTitle===candidate.titles[0] && trace.edits[0]?.title==='修订后的标题' && trace.results.length===0,
    '待审核稿必须保留原始标题与改题记录，不附加发表成绩');
  console.log('API e2e OK');
} catch (error) {
  console.error(error.message || error);
  process.exitCode = 1;
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const closed = once(child, 'close');
    child.kill('SIGTERM');
    await closed;
  }
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
}
