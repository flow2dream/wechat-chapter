import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticleEvolutionStore } from './article-evolution.js';
import { compareReadings, hasObservationConflict, matchSnapshot, sampleFingerprint } from './evolution-evidence.js';

const start = Date.parse('2026-01-30T00:00:00Z');
const hour = 3600000;
const at = h => new Date(start + h * hour).toISOString();
const putPredictions = (s, predictions) => writeFileSync(join(s.root(), 'predictions.json'), JSON.stringify({ predictions }));
const framework = { claim: '时间线-影响-动作高于问题-方案-清单', dimension: 'framework',
  subject: '时间线-影响-动作', reference: '问题-方案-清单', basis: '24h', operator: 'gt', minLift: 0.1 };

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'evolution-audit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = { cards: [], submissions: [], clock: 0, samples: new Map() };
  const open = (overrides = {}) => createArticleEvolutionStore(dir, { now: () => start + state.clock * hour,
    listPublished: () => ({ items: state.cards }), listSubmissions: () => state.submissions,
    getPublished: id => state.cards.find(row => row?.id === id), listSnapshots: id => state.samples.get(id) || [], ...overrides });
  const s = open();
  const add = (id, published, reads, note = '', title = '一篇文章', later = reads) => {
    state.cards.unshift({ id, publishedAt: at(published), title, reads: 50, note });
    state.samples.set(id, [{ capturedAt: at(published + 24), reads }, { capturedAt: at(published + 72), reads: later }]);
  };
  function pair(prefix, topic, reads, published = state.clock - 40) {
    reads.forEach((n,i) => add(`${prefix}-${i}`, published, n, `选题:${topic}；框架:${i < reads.length / 2 ? framework.subject : framework.reference}`));
  }
  const sync = () => s.savePublishedRecent({ fromLive: true, items: state.cards });
  return { s, state, add, pair, sync, open };
}

function withHistory(s, fn) {
  const db = new DatabaseSync(join(s.root(), 'history.sqlite'));
  try { return fn(db); } finally { db.close(); }
}

const flushNotifications = () => new Promise(resolve => setImmediate(resolve));
const filesOf = s => Object.fromEntries(readdirSync(s.root()).filter(name => name !== 'history.sqlite')
  .map(name => [name, readFileSync(join(s.root(), name), 'utf8')]));
const counts = s => withHistory(s, db => ['reviews','articles','results','changes'].map(table => db.prepare(`SELECT count(*) n FROM ${table}`).get().n));

test('复盘写入 SQLite 或最后一步替换日志失败时，恢复原文、删除新增文件、撤销假设和通知', async t => {
  const { s, open } = setup(t);
  const [h] = s.saveHypotheses([framework]);
  const input = { latestAnalysis:'重新审阅主组和对照组', points:[], hypotheses:[{ id:h.id,status:'supported' }] };
  await flushNotifications();
  const events = [];
  s.subscribe(event => events.push(event));
  const check = async (run, pattern) => {
    const files = filesOf(s), before = counts(s);
    assert.throws(run, pattern);
    await flushNotifications();
    assert.deepEqual(events, []);
    assert.deepEqual(filesOf(s), files);
    assert.deepEqual(counts(s), before);
    assert.equal(open().getMemory().hypotheses[0].status, 'pending');
  };
  withHistory(s, db => db.exec("CREATE TRIGGER refuse BEFORE INSERT ON reviews BEGIN SELECT RAISE(ABORT,'拒绝保存历史'); END"));
  await check(() => s.saveAnalysisBundle(input), /拒绝保存历史/);
  withHistory(s, db => db.exec('DROP TRIGGER refuse'));
  for (const existing of [false,true]) {
    if (existing) open().saveAnalysisBundle({ ...input, latestAnalysis:'原始复盘', hypotheses:[{ id:h.id,status:'pending' }] });
    const original = fs.renameSync;
    const replacement = t.mock.method(fs, 'renameSync', (from,to) => {
      if (to === join(s.root(),'evolution-log.md') && from.endsWith('.tmp')) throw new Error('模拟日志替换失败');
      return original(from,to);
    });
    syncBuiltinESMExports();
    try { await check(() => s.saveAnalysisBundle(input), /模拟日志替换失败/); }
    finally { replacement.mock.restore(); syncBuiltinESMExports(); }
  }
  s.saveAnalysisBundle(input);
  assert.equal(events.length,0);
  await flushNotifications();
  assert.equal(events.length,1);
  assert.equal(open().getMemory().reviews.length,2);
  assert.ok(!readdirSync(s.root()).some(name => /\.(tmp|bak)$/.test(name)));
});

test('近作归档和绑定后的首次冻结写入失败时可无损重试，不发送虚假通知', async t => {
  const { s, state, add, sync, open } = setup(t);
  const [p] = s.savePredictions([{claim:'本篇 24h 阅读高于基准 10'}]);
  add('first',1,20); state.clock = 30;
  await flushNotifications();
  const events = [];
  s.subscribe(e => events.push(e));
  const bind = () => s.savePredictions([{id:p.id,targetArticleId:'first'}]);
  for (const [table, run] of [['articles',sync],['results',bind]]) {
    const files = filesOf(s), before = counts(s);
    withHistory(s, db => db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'拒绝写入'); END`));
    assert.throws(run,/拒绝写入/);
    withHistory(s, db => db.exec('DROP TRIGGER refuse'));
    await flushNotifications();
    assert.deepEqual(events,[]);
    assert.deepEqual(filesOf(s),files);
    assert.deepEqual(counts(s),before);
    assert.equal(open().getMemory().predictions[0].targetArticleId,'');
  }
  sync(); bind();
  assert.equal(open().getMemory().predictionSummary.metrics.hits,1);
  await flushNotifications();
  assert.equal(events.length,1);
});

test('回传记忆最后一步读取失败时撤销台账、变更历史和本次冻结，修复后重试只通知一次', async t => {
  const { s, state, add, open } = setup(t);
  const [h] = s.saveHypotheses([framework]);
  const rule = s.addStandingRule({ text:'注明原始资料出处' });
  const [p] = s.savePredictions([{ claim:'本篇 24h 阅读高于基准 9' }]);
  add('story',1,15); state.clock = 2;
  s.savePredictions([{id:p.id, targetArticleId:'story'}]);
  await flushNotifications();
  const events = [];
  s.subscribe(event => events.push(event));
  // 成绩刚到冻结时间。决策台账在冻结之后才读取。
  state.clock = 30;
  const path = join(s.root(), 'decisions.json');
  writeFileSync(path, '{');
  const files = filesOf(s), before = counts(s);
  assert.equal(before[2], 0);
  const save = s.withMemory;
  const remove = () => save.deleteHypothesis(h.id);
  for (const run of [
    () => save.addStandingRule({ text:'自然段之间只留一个空行' }),
    () => save.updateStandingRule(rule.id, { text:'注明资料转载时间' }),
    () => save.deleteStandingRule(rule.id),
    () => save.saveArticleFeatures([{id:'story', topic:'企业应用'}]),
    () => save.saveHypotheses([{id:h.id, status:'supported'}]),
    remove,
    () => save.savePredictions([{claim:'本篇 72h 阅读高于基准 20'}]),
    () => save.resolvePrediction(p.id, 'confirmed', '核对原始记录'),
    () => save.deletePrediction(p.id, '停止追踪'),
  ]) {
    assert.throws(run, SyntaxError);
    await flushNotifications();
    assert.deepEqual(events, []);
    assert.deepEqual(filesOf(s), files);
    assert.deepEqual(counts(s), before);
  }
  writeFileSync(path, JSON.stringify({decisions:[]}));
  const { result, memory } = remove();
  assert.equal(result.deleted, true);
  assert.deepEqual(memory.hypotheses, []);
  assert.equal(memory.predictionSummary.metrics.hits, 1);
  assert.deepEqual(counts(s).slice(2), [1, before[3] + 1]);
  assert.equal(open().getMemory().predictions[0].originalResult.actualReads, 15);
  await flushNotifications();
  assert.deepEqual(events.map(e => e.areas), [['hypotheses']]);
});

test('首次冻结无法核验时保留位置，更正成绩单列，归档不使用缓存的命中结果', t => {
  const { s, state, add, open } = setup(t);
  const [p] = s.savePredictions([{ claim:'本篇 24h 阅读高于基准 9' }]);
  add('first', 2, 12); add('second', 3, 15); state.clock = 32;
  s.savePredictions([{ id:p.id, targetArticleId:'first' }]);
  s.savePredictions([{ id:p.id, targetArticleId:'second', reason:'查阅发表记录后更正' }]);
  const write = (id, data) => withHistory(s, db => db.prepare('UPDATE results SET data=? WHERE article=?').run(data, id));
  const raw = withHistory(s, db => JSON.parse(db.prepare('SELECT data FROM results WHERE article=?').get('first').data));
  const read = () => open().getMemory();
  assert.equal(read().predictionSummary.metrics.hits, 1);
  for (const change of [{threshold:9}, {operator:'lt'}, {expectedLift:0.2}, {basis:'72h'}, {baseline:10,threshold:11}, {ruleVersion:1},
    { ageHours:{} }, { snapshotId:[] }, { lift:'bad' }, { reason:{} }, null]) {
    write('first', change ? JSON.stringify({...raw,...change}) : '{');
    const m = read();
    assert.equal(m.skippedRecords.results, 1);
    assert.ok(m.predictions[0].originalResult.invalidResult);
    assert.equal(m.predictionSummary.metrics.verified, 0);
    assert.equal(m.predictionSummary.metrics.corrected.hits, 1);
  }
  write('second','null');
  assert.ok(read().predictions[0].evaluation.invalidBinding);
  assert.equal(read().predictionSummary.metrics.corrected.verified, 0);
  write('first', JSON.stringify(raw));
  s.deletePrediction(p.id, '结案归档');
  assert.equal(read().archivedPredictions[0].originalResult.suggestedStatus,'confirmed');
  write('first', '{}');
  assert.ok(read().archivedPredictions[0].originalResult.invalidResult);
});

test('损坏的复盘、文章和变更记录各自隔离，仍可核对相邻文章和保存新版本', t => {
  const { s, state, pair, sync, open } = setup(t);
  s.saveHypotheses([framework]);
  const [p] = s.savePredictions([{claim:'本篇 24h 阅读高于基准 9'}]);
  pair('a','企业应用',[19,19,19,9,9,9]); sync();
  for (let i = 0; i < 4; i++) s.saveLatestAnalysis(`复盘 ${i}`);
  const reviews = s.getMemory().reviews;
  withHistory(s, db => {
    db.prepare('UPDATE reviews SET samples=? WHERE id=?').run('{', reviews[0].id);
    db.prepare('UPDATE reviews SET evidence=? WHERE id=?').run('[null]', reviews[1].id);
    db.prepare('UPDATE reviews SET snapshot=? WHERE id=?').run('false', reviews[2].id);
    db.exec("UPDATE articles SET data='{' WHERE id='a-1'; UPDATE changes SET data='[' WHERE kind='prediction'");
  });
  const next = open();
  assert.equal(next.getMemory().skippedRecords.reviews, 3);
  assert.equal(next.getMemory().hypotheses[0].track.support, 1);
  assert.ok(next.review(reviews[0].id).invalid);
  assert.ok(next.predictionChanges(p.id)[0].invalid);
  assert.equal(next.articleProfile('a-0').reviews.length, 3);
  next.saveLatestAnalysis('新一轮');
  assert.equal(next.getMemory().reviews.length, 5);
  state.cards = []; state.clock = 200;
  next.refreshPublishedFromLive();
  assert.equal(next.articleProfile('a-0').article.id,'a-0');
});

test('回放按原始读数判定，不采纳错误的分组、重复文章或读数不符的复盘', t => {
  const { s, state, pair, sync } = setup(t);
  s.saveHypotheses([framework]);
  for (let i = 0; i < 2; i++) {
    state.clock = i * 180;
    pair(`batch${i}`,'企业应用',[18,18,18,9,9,9]); sync(); s.saveLatestAnalysis(`第 ${i} 轮`);
  }
  const id = s.getMemory().reviews[1].id;
  const original = s.review(id);
  for (const change of [
    r => { r.articleIds[0] = r.articleIds[1]; },
    r => { [r.articleIds, r.referenceArticleIds] = [r.referenceArticleIds, r.articleIds]; },
    r => { r.readings[0].reads++; }, r => { r.readings[0].label = '待定'; },
    (_, samples) => { samples.push(samples[0]); },
    r => { r.verdict = 'rejected'; },
  ]) {
    const { evidence, samples } = structuredClone(original);
    change(evidence[0], samples['24h']);
    withHistory(s, db => db.prepare('UPDATE reviews SET evidence=?, samples=? WHERE id=?').run(JSON.stringify(evidence), JSON.stringify(samples), id));
    const m = s.getMemory();
    const valid = evidence[0].verdict === 'rejected';
    const detail = s.review(id);
    assert.deepEqual(detail.evidence.map(r => r.verdict), valid ? ['supported'] : []);
    assert.equal(detail.invalid || detail.invalidEvidence,!valid);
    assert.equal(m.skippedRecords.reviews, valid ? 0 : 1);
    assert.equal(m.hypotheses[0].track.support, valid ? 2 : 1);
    assert.equal(m.advice.suggestions.length, valid ? 1 : 0);
  }
});

test('按题材隔离无效的分组、定义和重复证据，历史详情不依赖当前假设', t => {
  const { s, pair, sync } = setup(t);
  const [h] = s.saveHypotheses([framework]);
  for (const topic of ['企业应用','工具更新']) pair(topic,topic,[19,19,19,9,9,9]);
  sync(); s.saveLatestAnalysis('两组独立观察');
  const id = s.getMemory().reviews[0].id;
  const original = s.review(id);
  for (const mutate of [r => { r.dimension='opening'; }, r => { r.referenceMode='others'; },
    r => { r.reference='全组基准'; }, r => { r.readings[0].reads=0; }, (r, rows) => rows.push(r)]) {
    const rows = structuredClone(original.evidence);
    mutate(rows.find(r => r.topic === '企业应用'),rows);
    withHistory(s, db => db.prepare('UPDATE reviews SET evidence=? WHERE id=?').run(JSON.stringify(rows), id));
    const m = s.getMemory();
    assert.equal(m.skippedRecords.reviews,1);
    assert.deepEqual(m.hypotheses[0].track.topics.filter(t => t.activeSupport).map(t => t.topic),['工具更新']);
    assert.deepEqual(s.review(id).evidence.map(r => r.topic),['工具更新']);
  }
  s.deleteHypothesis(h.id);
  assert.deepEqual(s.review(id).evidence.map(r => r.verdict),['supported']);
  assert.equal(s.getMemory().skippedRecords.reviews,1);
});

test('缺少发布时间和维度的旧版记录通过文章档案回放，缺少对应档案则不猜测', t => {
  const { s, pair, sync } = setup(t);
  s.saveHypotheses([framework]);
  pair('old','工具更新',[19,19,19,9,9,9]); sync(); s.saveLatestAnalysis('旧记录');
  const id = s.getMemory().reviews[0].id;
  const { samples, snapshot, evidence:[fact] } = s.review(id);
  const { dimension, readings, referenceMode, topic, ...old } = fact;
  for (const sample of samples['24h']) delete sample.publishedAt;
  delete snapshot.fingerprints;
  snapshot.fingerprint = sampleFingerprint(samples['24h']);
  const evidence = [{ ...old, matchedTopics:[{ ...old, topic, usable:true }] }];
  withHistory(s, db => db.prepare('UPDATE reviews SET samples=?,snapshot=?,evidence=? WHERE id=?')
    .run(...[samples,snapshot,evidence].map(item => JSON.stringify(item)),id));
  assert.equal(s.review(id).evidence[0].dimension,dimension);
  assert.deepEqual(s.review(id).evidence[0].readings,readings);
  assert.equal(s.getMemory().hypotheses[0].track.activeSupport,1);
  withHistory(s, db => db.exec("DELETE FROM articles WHERE id='old-0'"));
  assert.deepEqual(s.review(id).evidence,[]);
  assert.equal(s.getMemory().hypotheses[0].track.activeSupport,0);
});

// 旧版只保存整条假设的结论和分题统计，没有逐篇读数或单独的题材结论。
function legacyReview(s) {
  s.saveLatestAnalysis('旧版逐题复核');
  const { reviews:[{ id }], hypotheses:[{ cohortEvidence: ev }] } = s.getMemory();
  const { samples, snapshot, evidence:[fact] } = s.review(id);
  for (const row of samples['24h']) delete row.publishedAt;
  delete snapshot.fingerprints;
  snapshot.fingerprint = sampleFingerprint(samples['24h']);
  const { dimension, topic, readings, referenceMode, count, referenceCount, ...definition } = fact;
  const legacy = { ...definition, articleIds: ev.articleIds, referenceArticleIds: ev.referenceArticleIds,
    medianReads: Math.round(ev.medianReads), baseline: Math.round(ev.baseline),
    matchedTopics: ev.matchedTopics?.map(({ topic, usable, count, referenceCount, medianReads, baseline, articleIds, referenceArticleIds }) =>
      ({ topic, usable, count, referenceCount, medianReads, baseline, articleIds, referenceArticleIds })) };
  return (mutate = () => {}) => {
    const row = structuredClone(legacy);
    mutate(row);
    withHistory(s, db => db.prepare('UPDATE reviews SET samples=?,snapshot=?,evidence=? WHERE id=?')
      .run(...[samples,snapshot,[row]].map(v => JSON.stringify(v)),id));
    return s.review(id);
  };
}

test('旧版分题损坏或缺失仅排除对应题材，正常的小组不报错，详情不返还未验证的分组', t => {
  const { s, pair, sync } = setup(t);
  s.saveHypotheses([framework]);
  for (const topic of ['工具更新','企业应用']) pair(topic,topic,[19,19,19,9,9,9]);
  pair('小组','模型发布',[15,9]); sync();
  const read = legacyReview(s);
  const good = read();
  assert.equal(good.invalidEvidence,false);
  assert.equal(good.evidence.length,2);
  for (const change of [(p) => { p.usable = 'false'; }, p => { p.usable = false; }, p => { p.referenceCount++; },
    p => { p.medianReads++; }, p => { p.articleIds = null; }, p => { p.topic = []; },
    (p,rows) => rows.push(p), (p,rows) => rows.splice(rows.indexOf(p),1)]) {
    const detail = read(({ matchedTopics }) => change(matchedTopics.find(p => p.topic === '企业应用'),matchedTopics));
    assert.equal(detail.invalidEvidence,true);
    assert.deepEqual(detail.evidence.map(r => r.topic),['工具更新']);
    assert.equal(Object.hasOwn(detail.evidence[0],'matchedTopics'),false);
    const m = s.getMemory();
    assert.equal(m.skippedRecords.reviews,1);
    assert.deepEqual(m.hypotheses[0].track.topics.filter(r => r.activeSupport).map(r => r.topic),['工具更新']);
  }
  assert.deepEqual(read(r => { r.matchedTopics = {}; }).evidence,[]);
});

test('旧版覆盖不足而待验证的选题，即使剩余读数高于对照也不追认支持', t => {
  const { s, pair, sync } = setup(t);
  s.saveHypotheses([{claim:'企业应用高于工具更新', basis:'24h'}]);
  pair('a','企业应用',[19,19,19]); pair('b','工具更新',[9,9,9]); sync();
  const read = legacyReview(s);
  assert.equal(read().evidence[0].verdict,'supported');
  const reason = '打标覆盖或同口径有效分类不足一半，先补标。';
  const detail = read(r => Object.assign(r,{verdict:'pending', reason}));
  assert.equal(detail.invalidEvidence,false);
  assert.equal(detail.evidence[0].reason,reason);
  assert.equal(detail.evidence[0].verdict,'pending');
  assert.deepEqual(detail.evidence[0].readings,[]);
  assert.equal(s.getMemory().hypotheses[0].track.activeSupport,0);
});

test('同文指定范围或次要读数改变时保存新快照，相同请求重试不重复保存，损坏正文不供回放', t => {
  const { s, state, pair, sync } = setup(t);
  s.saveHypotheses([framework]);
  pair('a','工具更新',[19,19,19,9,9,9],-100); sync();
  const save = days => s.saveLatestAnalysis('同一正文',{days, basis:'72h'});
  save(7); save(30); save(30);
  assert.equal(s.getMemory().reviews.length,2);
  state.samples.get('a-0')[0].reads++;
  assert.deepEqual(s.getMemory({ days:30, basis:'72h' }).reviewComparison.changedBases,['24h']);
  save(30); save(30);
  const m = s.getMemory({days:30,basis:'72h'});
  assert.equal(m.reviewComparison.changed,false);
  assert.equal(m.reviews.length,3);
  const id = m.reviews[0].id;
  withHistory(s, db => db.prepare('UPDATE reviews SET markdown=? WHERE id=?').run('破损正文',id));
  assert.ok(s.review(id).invalid);
  assert.deepEqual(s.review(id).evidence,[]);
  assert.equal(s.getMemory().reviewComparison.previous,null);
});

test('批量编辑按原始台账定位假设，重复提交或改名冲突不覆盖证据、复盘及历史', async t => {
  const { s, open } = setup(t);
  const first = { claim:'工具更新高于模型发布', dimension:'topic' };
  const second = { claim:'企业应用高于模型发布', dimension:'topic' };
  const fresh = { claim:'模型发布高于全组基准', dimension:'topic' };
  const [a,b] = s.saveHypotheses([first, second]);
  const edit = {id:a.id, status:'supported', evidenceArticleIds:['a1','a2']};
  const duplicate = {claim:`${first.claim}。`, status:'rejected'};
  const files = filesOf(s), before = counts(s);
  await flushNotifications();
  const events = [];
  s.subscribe(event => events.push(event));
  for (const rows of [[edit,{id:a.id,status:'rejected'}], [edit,duplicate], [duplicate,edit],
    [{id:a.id,claim:fresh.claim},duplicate], [fresh,{...fresh,status:'supported'}],
    [{id:a.id,claim:second.claim}], [fresh,{id:a.id,claim:fresh.claim}]]) {
    assert.throws(() => s.saveHypotheses(rows), /一次|同名/);
  }
  const input = {latestAnalysis:'核对样本及状态', points:[]};
  assert.throws(() => s.saveAnalysisBundle({...input,hypotheses:[edit,{id:b.id,status:'pending'},fresh,fresh]}), /一次|同名/);
  await flushNotifications();
  assert.deepEqual(events, []);
  assert.deepEqual(filesOf(s),files);
  assert.deepEqual(counts(s),before);
  const result = s.saveAnalysisBundle({...input,hypotheses:[edit,{...second,status:'pending'},fresh]});
  assert.equal(result.hypotheses.length,3);
  assert.deepEqual(open().getMemory().hypotheses.find(h=>h.id===a.id).evidenceArticleIds,edit.evidenceArticleIds);
});

test('历史同名假设不按顺序猜测，指定编号仍可独立复核及改名', t => {
  const { s, open } = setup(t);
  const [h] = s.saveHypotheses([framework]);
  const path = join(s.root(),'hypotheses.json');
  const rows = [h, {...h,id:'other',basis:'72h'}];
  writeFileSync(path, JSON.stringify({ hypotheses:rows }));
  const patch = {dimension:framework.dimension,claim:framework.claim,status:'supported'};
  assert.throws(() => s.saveHypotheses([patch]), /编号/);
  assert.deepEqual(JSON.parse(readFileSync(path)).hypotheses,rows);
  s.saveAnalysisBundle({latestAnalysis:'按两个时点分别复核',points:[],hypotheses:[
    {id:h.id,status:'supported'},{id:'other',status:'pending'}]});
  assert.equal(open().getMemory().hypotheses.find(h=>h.id==='other').status,'pending');
  s.saveHypotheses([{id:'other',claim:`${framework.claim}（72h）`}]);
  const changed = s.saveHypotheses([{...patch,status:'rejected'}]);
  assert.equal(changed.find(x=>x.id===h.id).status,'rejected');
  assert.equal(changed.find(x=>x.id==='other').status,'pending');
});

test('短规则同文不能重复登记，不同长句允许包含同一个短语', t => {
  const { s } = setup(t);
  const rule = s.addStandingRule({text:'少用感叹号'});
  assert.throws(() => s.addStandingRule({text:'少用感叹号。'}),/相近/);
  const other = s.addStandingRule({text:'短标题里少用感叹号'});
  assert.throws(() => s.updateStandingRule(other.id,{text:rule.text}),/相近/);
  assert.equal(s.getMemory().standingRules.length,2);
});

test('旧页面撤回已被作者确认的提议、人工记录或已撤回的决定时，规则和日志不变', async t => {
  const { s, open } = setup(t);
  const rule = s.addStandingRule({ text:'先写读者能采取的动作', source:'repeated' });
  const pending = open().getMemory().decisions[0];
  assert.equal(pending.canOverride, true);
  s.updateStandingRule(rule.id, { status:'active', preference:true });
  const other = s.addStandingRule({ text:'开篇交代费用上限', source:'rejection' });
  const { memory } = s.overrideDecision(other.decisionId);
  assert.equal(memory.standingRules.length, 1);
  assert.equal(memory.standingRules[0].applicable, true);
  assert.equal(memory.decisions.filter(d=>d.overridden).length, 1);
  assert.ok(memory.decisions.some(d=>d.action==='confirmed'));
  await flushNotifications();
  const events = [], files = filesOf(s), before = counts(s);
  s.subscribe(event => events.push(event));
  for (const decision of memory.decisions) {
    assert.equal(decision.canOverride, false);
    assert.throws(() => s.overrideDecision(decision.id), /撤回/);
  }
  await flushNotifications();
  assert.deepEqual(events, []);
  assert.deepEqual(filesOf(s), files);
  assert.deepEqual(counts(s), before);
  assert.equal(open().getMemory().standingRules[0].id, rule.id);
});

test('决策与规则必须相互对应，旧版自动生效规则撤回并重新启用后由作者管理', t => {
  const { s, open } = setup(t);
  const old = s.addStandingRule({ text:'首段直接说明日期', source:'repeated' });
  const other = s.addStandingRule({ text:'报价要写明有效期', source:'rejection' });
  const ledger = readFile(s,'decisions.json');
  const decision = ledger.decisions.find(d=>d.id===old.decisionId);
  decision.target.id = other.id;
  saveFile(s,'decisions.json',ledger);
  assert.throws(() => s.overrideDecision(decision.id), /撤回/);
  assert.equal(open().getMemory().standingRules.length,2);
  decision.target.id = old.id;
  decision.action = 'auto_active';
  saveFile(s,'decisions.json',ledger);
  saveFile(s,'standing-rules.json',{rules:[{...old,status:'active',autoActive:true},other]});
  assert.equal(s.getMemory().decisions.find(d=>d.id===decision.id).canOverride,true);
  s.overrideDecision(decision.id);
  s.updateStandingRule(old.id,{status:'active',preference:true});
  assert.throws(() => s.overrideDecision(decision.id), /撤回/);
  const restored = open().getMemory().standingRules.find(r=>r.id===old.id);
  assert.equal(restored.autoActive,false);
  assert.equal(restored.applicable,true);
});

test('更改假设条件默认撤下旧人工证据、信心值和历史晋级资格', t => {
  const { s, pair, sync } = setup(t);
  const [h] = s.saveHypotheses([{...framework,status:'supported',confidence:0.9,evidenceArticleIds:['a-0'],nextCheckAt:at(18)}]);
  pair('a','企业应用',[18,18,18,9,9,9]); sync(); s.saveLatestAnalysis('第一轮');
  const [updated] = s.saveHypotheses([{id:h.id, operator:'lt'}]);
  assert.equal(updated.status,'pending');
  assert.equal(updated.confidence,0.5);
  assert.deepEqual(updated.evidenceArticleIds,[]);
  assert.equal(updated.nextCheckAt,null);
  assert.equal(s.getMemory().hypotheses[0].track.support,0);
});

test('比较保留半次中位数，严格比较在相等时不能获得支持，容差界限可取等号', () => {
  const rows = (k, values) => values.map((reads,i) => ({id:k+i,reads}));
  const compare = (operator, threshold, left = [8,9,10,12]) => compareReadings({operator,threshold}, rows('a',left), rows('b',[9,9,10,10]));
  assert.equal(compare('gt',0).medianReads,9.5);
  assert.equal(compare('lt',0).baseline,9.5);
  for (const op of ['gt','lt']) assert.equal(compare(op,0).roundVerdict,'pending');
  for (const op of ['gte','lte']) assert.equal(compare(op,0).roundVerdict,'supported');
  assert.equal(compare('gte',1/19,[9,9,9]).roundVerdict,'supported');
  assert.equal(compare('lte',1/19,[10,10,10]).roundVerdict,'supported');
});

test('全组基准按文章编号双侧删除，副本不影响敏感性，单组重复样本不支持判断', () => {
  const rows = [5,10,20,5,5,10].map((reads,i) => ({id:`a${i}`,reads}));
  const condition = {operator:'gt',threshold:0.1};
  const result = compareReadings(condition,rows.slice(0,3),structuredClone(rows));
  const expected = rows.filter(row => {
    const keep = r => r.id !== row.id;
    return compareReadings(condition,rows.slice(0,3).filter(keep),rows.filter(keep),2).roundVerdict !== result.roundVerdict;
  }).map(r => r.id);
  assert.ok(expected.length > 0);
  assert.deepEqual(result.sensitiveIds.toSorted(),expected.toSorted());
  assert.equal(compareReadings(condition,[rows[0],rows[1],{...rows[1]}],rows).usable,false);
});

test('无基准预测从登记起就提示不可自动计分，关联、到期和人工判断不会补写目标', t => {
  const { s, state, add } = setup(t);
  const [p] = s.savePredictions([{claim:'本篇 24h 阅读高于基准'}]);
  const check = () => {
    const {predictions:[row], predictionSummary:{metrics}} = s.getMemory();
    assert.equal(row.baselineReads,null);
    assert.equal(row.targetReads,null);
    assert.equal(row.evaluation.blocker,'baseline');
    assert.match(row.evaluation.reason,/无法自动计分.*不能事后补写/);
    assert.equal(metrics.verified,0);
    assert.equal(metrics.corrected.verified,0);
  };
  check();
  add('a',1,99); state.clock = 2;
  s.savePredictions([{id:p.id,targetArticleId:'a'}]);
  check();
  state.clock = 28;
  s.resolvePrediction(p.id,'confirmed','按作者判断登记');
  check();
  assert.throws(() => s.savePredictions([{id:p.id,baselineReads:20}]),/事后/);
});

test('投稿采用需有明确映射和发表版特征，按文章去重、按时点分列，改稿和改假设不借用成绩', t => {
  const { s, state, add, sync, open } = setup(t);
  const hs = s.saveHypotheses([framework, { dimension: 'titleStyle', claim: '问句式高于直述式', subject: '问句式' },
    { dimension: 'topic', claim: '工具更新高于全组基准', subject: '工具更新' }]);
  const topic = hs.find(h => h.dimension === 'topic');
  const ps = s.savePredictions(['24h','72h'].map(basis => ({ dimension: 'topic', claim: `工具更新 ${basis} 阅读高于基准 9` })));
  const predictionLinks = ps.map(p => ({ predictionId: p.id, hypothesisId: topic.id }));
  assert.throws(() => s.submissionContext({ predictionLinks: [...predictionLinks, predictionLinks[0]] }), /一条预测/);
  assert.throws(() => s.submissionContext({ predictionLinks: [{ ...predictionLinks[0], hypothesisId: hs.find(h => h.dimension === 'framework').id }] }), /一条预测/);
  const evolution = s.submissionContext({ predictionLinks, title: '初稿？', hypothesisIds: hs.map(h => h.id) });
  state.submissions = [{ id: 'draft', status: 'uploaded', uploadedAt: at(1), article: { title: '成稿' }, evolution: { ...evolution, editedAt: at(0.5) } }];
  state.clock = 80;
  add('edited', 2, 12, '选题:工具更新；框架:问题-方案-清单', '成稿');
  sync();
  s.saveArticleFeatures([{ id: 'edited', titleStyle: '直述式' }]);
  s.savePredictions([{ id: ps[0].id, targetArticleId: 'edited' }]);
  const rows = () => open().getMemory().advice.outcomes;
  const byTopic = () => rows().find(row => row.id === topic.id);
  assert.equal(rows().length, 3);
  for (const r of rows().filter(r => r.id !== topic.id)) {
    assert.equal(r.withdrawn, 1);
    assert.equal(r.windows['24h'].hits + r.windows['72h'].hits, 0);
  }
  assert.equal(byTopic().retained, 1);
  assert.deepEqual(byTopic().windows, { '24h': { hits: 1, count: 1 }, '72h': { hits: 1, count: 1 } });
  assert.deepEqual(s.getMemory({ topic: '企业应用' }).advice.outcomes, []);
  state.submissions[0].status = 'rejected';
  assert.equal(byTopic().unknown, 1);
  state.submissions[0].status = 'uploaded';
  state.submissions[0].evolution.predictionLinks = [];
  assert.equal(byTopic().windows['24h'].count, 0);
  state.submissions[0].evolution.predictionLinks = predictionLinks;
  s.saveHypotheses([{ id: topic.id, minLift: 0.3 }]);
  assert.equal(byTopic().unknown, 1);
  assert.equal(byTopic().windows['24h'].count, 0);
});

test('同稿发表归属冲突时只记未知，调换关联顺序不能把投稿划给任何题材', t => {
  const { s, state, add, sync } = setup(t);
  const [h] = s.saveHypotheses([{ dimension:'topic', claim:'工具更新高于全组基准', subject:'工具更新' }]);
  const ps = s.savePredictions(['24h','72h'].map(basis => ({claim:`工具更新 ${basis} 阅读高于基准 9`})));
  const evolution = s.submissionContext({predictionLinks:ps.map(p => ({predictionId:p.id,hypothesisId:h.id}))});
  state.submissions = [{id:'draft',status:'uploaded',uploadedAt:at(1),evolution}];
  state.clock = 80;
  add('a',2,16,'选题:工具更新'); add('b',3,17,'选题:企业应用'); sync();
  putPredictions(s, ps.map((p,i) => ({...p,targetArticleId:i ? 'b' : 'a'})));
  for (let i=0; i<2; i++) {
    const [outcome] = s.getMemory().advice.outcomes;
    assert.equal(outcome.topic,'');
    assert.equal(outcome.unknown,1);
    assert.equal(outcome.retained + outcome.withdrawn,0);
    for (const topic of ['工具更新','企业应用']) assert.deepEqual(s.getMemory({topic}).advice.outcomes,[]);
    evolution.predictionIds.reverse();
    evolution.predictionLinks.reverse();
  }
});

test('旧投稿重复、未知或未绑定的映射不能选择性计分，其他假设和可区分的时点独立核对', t => {
  const { s, state, add, sync, open } = setup(t);
  const hs = s.saveHypotheses([framework, { dimension:'topic', claim:'工具更新高于全组基准', subject:'工具更新' }]);
  const topic = hs.find(h => h.dimension === 'topic'), style = hs.find(h => h.dimension === 'framework');
  const ps = s.savePredictions([{claim:'工具更新 24h 阅读高于基准 9'}, {claim:'工具更新 72h 阅读高于基准 9'},
    {dimension:'framework',claim:`${framework.subject} 24h 阅读高于基准 9`}, {claim:'工具更新 24h 阅读高于基准 30'}]);
  const other = ps.find(p => p.baselineReads === 30);
  const links = ps.filter(p => p !== other).map(p => ({predictionId:p.id, hypothesisId:p.dimension === 'topic' ? topic.id : style.id}));
  const evolution = s.submissionContext({predictionLinks:links,predictionIds:[other.id]});
  state.submissions = [{id:'draft',status:'uploaded',uploadedAt:at(1),evolution}];
  state.clock=80; add('a',2,16,`选题:工具更新；框架:${framework.subject}`); sync();
  s.savePredictions([{id:ps[0].id,targetArticleId:'a'}]);
  const check = (early,late) => {
    const rows = open().getMemory().advice.outcomes;
    const row = rows.find(r => r.id === topic.id);
    assert.equal(row.retained,1);
    assert.deepEqual(row.windows,{'24h':{hits:early,count:early},'72h':{hits:late,count:late}});
    assert.equal(rows.find(r => r.id === style.id).windows['24h'].hits,1);
  };
  check(1,1);
  const extra = {predictionId:other.id,hypothesisId:topic.id};
  evolution.predictionLinks = [...links,extra,extra];
  check(0,1);
  evolution.predictionLinks = [...links,{...extra,predictionId:'missing'}];
  check(0,0);
  evolution.predictionLinks = [...links,extra];
  putPredictions(s, s.getMemory().predictions.map(p => p.id === other.id ? {...p,targetArticleId:'',boundAt:null} : p));
  check(0,1);
  s.deletePrediction(other.id,'撤销旧预测');
  check(0,1);
  evolution.predictionLinks = links;
  check(1,1);
});

test('两轮累计阅读仅供初步比较，不能晋级策略或为后续定时观察增加支持轮次', t => {
  const { s, state, pair, sync, open } = setup(t);
  const [h] = s.saveHypotheses([{...framework,basis:''}]);
  const topic = '企业应用', reads = [18,18,18,9,9,9];
  for (let i=0; i<2; i++) {
    state.clock += 180;
    pair(`total${i}`,topic,reads);
    for (const card of state.cards) card.reads = state.samples.get(card.id)?.[0].reads ?? card.reads;
    state.samples.clear(); sync();
    s.saveLatestAnalysis(`累计阅读 ${i}`);
  }
  const memory = open().getMemory();
  assert.equal(memory.cohorts.basis,'total');
  assert.equal(memory.hypotheses[0].cohortEvidence.roundVerdict,'supported');
  assert.equal(memory.hypotheses[0].track.activeSupport,0);
  assert.equal(memory.hypotheses[0].track.repeated,false);
  assert.deepEqual(memory.advice.suggestions,[]);
  assert.equal(memory.reviews.length,2);
  for (const review of memory.reviews) {
    const [fact] = s.review(review.id).evidence;
    assert.equal(fact.verdict,'pending');
    assert.deepEqual(fact.readings,[]);
    assert.match(fact.reason,/累计阅读/);
  }
  assert.throws(() => s.addStandingRule({text:'考虑采用时间线框架',source:'repeated',hypothesisId:h.id,topic}),/累计阅读/);
  state.clock+=180; pair('timed',topic,reads); sync(); s.saveLatestAnalysis('首次定时复盘');
  const next = open().getMemory();
  assert.equal(next.cohorts.basis,'24h');
  assert.equal(next.hypotheses[0].track.activeSupport,1);
  assert.deepEqual(next.advice.suggestions,[]);
});

test('按题材分别判断、保留真实取样和反例，作者偏好不受数据策略暂停影响', t => {
  const { s, state, pair, add, sync } = setup(t);
  const [h] = s.saveHypotheses([framework]);
  for (let i = 0; i < 2; i++) {
    state.clock = i * 180;
    pair(`a${i}`, '企业应用', [18,18,18,9,9,9]);
    pair(`b${i}`, '工具更新', [9,9,9,9,9,9]);
    add(`extra${i}`, state.clock - 26, 110, '选题:硬件与采购；框架:时间线-影响-动作');
    sync();
    s.saveLatestAnalysis(`第 ${i} 轮`);
  }
  const memory = s.getMemory();
  const [fact] = s.review(memory.reviews[0].id).evidence;
  assert.equal(fact.observedAt, at(164));
  assert.equal(fact.articleIds.length, 3);
  assert.equal(fact.referenceArticleIds.length, 3);
  assert.equal(fact.readings.length, 6);
  assert.ok(fact.readings.every(r => !r.id.startsWith('extra') && r.capturedAt));
  assert.deepEqual(memory.advice.suggestions.map(row => row.topic), ['企业应用']);
  assert.equal(s.getMemory({ topic: '工具更新' }).advice.suggestions.length, 0);
  const rule = s.addStandingRule({ text: '考虑采用时间线框架', source: 'repeated', hypothesisId: h.id, topic: '企业应用' });
  s.updateStandingRule(rule.id, { status: 'active' });
  s.addStandingRule({ text: '开头写明项目名称' });
  const strategy = topic => s.getMemory({ topic }).standingRules.find(r => r.id === rule.id);
  assert.equal(strategy('企业应用').status, 'active');
  assert.equal(strategy('工具更新').status, 'review');
  state.clock += 180;
  pair('c', '企业应用', [5,5,5,14,14,14]);
  sync();
  s.saveLatestAnalysis('新反例');
  assert.equal(strategy('企业应用').status, 'review');
  assert.equal(s.getMemory().advice.suggestions.length, 0);
  state.clock += 91 * 24;
  assert.equal(strategy('企业应用').status, 'review');
  assert.equal(s.getMemory().standingRules[0].status, 'active');
});

test('策略按确认的 30 天和时点重新验证，切换视图或未选题材不改变作者决定', t => {
  const { s, state, pair, sync, open } = setup(t);
  const [h] = s.saveHypotheses([framework]);
  for (let i = 0; i < 2; i++) {
    pair(`batch${i}`, '企业应用', [18,18,18,9,9,9]);
    sync();
    s.saveLatestAnalysis(`样本 ${i}`, { days: 30 });
    state.clock += 180;
  }
  const fields = { text: '企业应用优先采用时间线', source: 'repeated', hypothesisId: h.id, topic: '企业应用', days: 30 };
  assert.throws(() => s.addStandingRule({ ...fields, basis: '72h' }), /时点/);
  assert.throws(() => s.addStandingRule({ ...fields, days: 12 }), /天数/);
  const rule = s.addStandingRule(fields);
  assert.throws(() => s.updateStandingRule(rule.id, { status: 'active' }, 'agent'), /作者/);
  s.updateStandingRule(rule.id, { status: 'active' });
  const check = topic => open().getMemory({ days: 7, basis: '72h', topic }).standingRules[0];
  assert.equal(check('企业应用').applicable, true);
  assert.equal(check('企业应用').basis, '24h');
  assert.equal(check('企业应用').days, 30);
  for (const topic of ['', '模型发布']) {
    const other = check(topic);
    assert.equal(other.decisionStatus, 'active');
    assert.equal(other.outOfScope, true);
    assert.equal(other.applicable, false);
    assert.equal(other.needsReview, false);
  }
  state.clock += 31 * 24;
  assert.equal(check('企业应用').needsReview, true);
  assert.equal(check('企业应用').applicable, false);
});

test('不同题材各支持一次不能合并晋级', t => {
  const { s, state, pair, sync } = setup(t);
  s.saveHypotheses([framework]);
  for (const topic of ['企业应用','工具更新']) {
    state.clock += 180;
    pair(topic, topic, [18,18,18,9,9,9]);
    sync();
    s.saveLatestAnalysis(topic);
  }
  assert.equal(s.getMemory().hypotheses[0].track.support, 1);
  assert.equal(s.getMemory().advice.suggestions.length, 0);
});

test('宽窗口扣除周报后能独立成立的反例只计一次，余量不足单列重叠反例', t => {
  const { s, state, pair, sync } = setup(t);
  s.saveHypotheses([framework]);
  pair('new','企业应用',[20,20,20,10,10,10]); sync();
  s.saveLatestAnalysis('本周',{days:7});
  pair('old','企业应用',[2,2,2,2,35,35,35,35],-240);
  s.savePublishedRecent({items:state.cards,days:30});
  s.saveLatestAnalysis('本月',{days:30});
  const track = () => s.getMemory({days:30}).hypotheses[0].track;
  assert.equal(track().activeSupport,1);
  assert.equal(track().activeAgainst,1);
  assert.equal(track().activeCounters.length,0);
  assert.ok(track().activeRounds.find(r => r.verdict==='rejected').articleIds.every(id => id.startsWith('old-')));
  // 同一批文章后续纠正读数，不可当第二轮，仍须保留与原结论冲突的提示。
  for(let i=0;i<6;i++) state.samples.get(`new-${i}`)[0].reads=i<3?2:35;
  s.saveLatestAnalysis('更正本周',{days:7});
  assert.equal(track().activeRounds.length,2);
  assert.ok(track().activeCounters.length || track().activeAgainst===2);
  assert.equal(track().repeated,false);
});

test('过期按每一篇采集时间扣除，重新计算剩余样本，新文章不能让旧证据续期', t => {
  const { s, state, pair, sync } = setup(t);
  s.saveHypotheses([framework]);
  pair('past','工具更新',[20,20,20,20,10,10,10,10],-145);
  pair('recent','工具更新',[2,2,2,35,35,35],-40); sync();
  s.saveLatestAnalysis('旧稿与新稿');
  const track = () => s.getMemory().hypotheses[0].track;
  assert.equal(track().support,1);
  state.clock=90*24-80;
  assert.equal(track().activeAgainst,1);
  assert.equal(track().activeSupport,0);
  assert.equal(track().activeRounds[0].articleIds.length,3);
  state.clock=90*24;
  assert.equal(track().stale,true);
  assert.equal(track().support,1);
  assert.equal(track().activeAgainst,0);
});

test('重复两次但移除单篇能改变判断时，不发布策略建议', t => {
  const { s, state, pair, sync } = setup(t);
  const [h] = s.saveHypotheses([framework]);
  for (const id of ['a','b']) {
    state.clock+=180; pair(id,'企业应用',[1,13,14,10,10,10]); sync(); s.saveLatestAnalysis(id);
  }
  const m=s.getMemory();
  assert.equal(m.hypotheses[0].track.activeSupport,2);
  assert.equal(m.hypotheses[0].track.sensitive,true);
  assert.equal(m.advice.suggestions.length,0);
  const rule=s.addStandingRule({text:'优先使用时间线框架',source:'repeated',hypothesisId:h.id,topic:'企业应用'});
  assert.throws(()=>s.updateStandingRule(rule.id,{status:'active'}),/独立样本/);
});

for (const order of [[7,30], [30,7], [30]]) test(`汇总与独立证据去重，保存次序 ${order}`, t => {
  const { s, state, pair, sync } = setup(t);
  s.saveHypotheses([framework]);
  pair('first', '企业应用', [18,18,18,9,9,9]);
  sync();
  s.saveLatestAnalysis('上周');
  state.clock += 180;
  pair('second', '企业应用', [18,18,18,9,9,9]);
  sync();
  for (const days of order) s.saveLatestAnalysis(`最近 ${days} 天`, { days });
  s.saveLatestAnalysis('再保存月报', { days: 30 });
  const { hypotheses, advice } = s.getMemory({ days: 30 });
  assert.equal(hypotheses[0].track.support, 2);
  assert.equal(advice.suggestions.length, 1);
});

test('全组包含主组，同题材其他文章明确排除主组，未知标题不归为直述式', t => {
  const { s, pair, sync } = setup(t);
  pair('a', '企业应用', [14,14,14,14,5,5,5]);
  sync();
  s.saveHypotheses(['baseline','others'].map(reference => ({ ...framework, claim: `比较时间线与${reference}`, reference })));
  const { hypotheses, features } = s.getMemory();
  const [all, other] = hypotheses.map(h => h.cohortEvidence);
  assert.equal(all.baseline, 14);
  assert.equal(all.suggestedStatus, 'pending');
  assert.equal(other.baseline, 5);
  assert.equal(other.lift, 1.8);
  assert.equal(other.suggestedStatus, 'supported');
  assert.ok(!features[0].titleStyle);
});

test('原始月报只读首次冻结记录，改绑、解除、归档需依据，重启仍可追溯', t => {
  const { s, state, add, open } = setup(t);
  const [p] = s.savePredictions([{ claim: '本篇 24h 阅读高于基准 9', expectedLift: 0.3 }]);
  add('a', 1, 9);
  add('b', 76, 12);
  state.clock = 2;
  const bind = (targetArticleId, reason) => s.savePredictions([{ id: p.id, targetArticleId, reason }]);
  bind('a');
  state.clock = 103;
  s.refreshPublishedFromLive();
  const score = () => open().getMemory().predictionSummary.metrics;
  const original = score().trend;
  assert.equal(score().accuracy, 0);
  assert.throws(() => bind(''), /原因|依据/);
  bind('', '文章关联有误');
  assert.equal(score().accuracy, 0);
  assert.throws(() => bind('b'), /原因|依据/);
  bind('b', '核对了发表时间');
  assert.deepEqual(score().trend, original);
  assert.equal(score().corrected.accuracy, 1);
  assert.equal(score().corrected.late, 1);
  assert.throws(() => s.deletePrediction(p.id), /原因|依据/);
  s.deletePrediction(p.id, '重复登记');
  assert.deepEqual(score().trend, original);
  assert.equal(score().registered, 1);
  assert.equal(score().archived, 1);
  assert.deepEqual(open().frozenObservations().map(r => [r.targetArticleId,r.actualReads]), [['a',9],['b',12]]);
  assert.equal(open().predictionChanges(p.id)[0].reason, '重复登记');
});

test('暂定读数不计分，精确窗口关闭后锁定，历史规则保留', t => {
  const { s, state, add } = setup(t);
  writeFileSync(join(s.root(), 'predictions.json'), JSON.stringify({ predictions: [0.3,0.4,0.3,0.3,0.3].map((expectedLift,i) =>
    ({id:`p${i}`, claim:'本篇 24h 阅读高于基准 9', expectedLift, createdAt: at(0)})) }));
  assert.deepEqual(s.getMemory().predictions.map(p => p.evaluation.threshold), [12,13,12,12,12]);
  add('a', 1, 11);
  state.clock = 2;
  s.savePredictions([{ id: 'p0', targetArticleId: 'a' }]);
  state.samples.set('a', [{capturedAt: at(24.5), reads:11}]);
  state.clock = 25;
  assert.equal(s.getMemory().predictionSummary.metrics.verified, 0);
  state.samples.get('a').push({capturedAt: at(25.1), reads:12});
  state.clock = 25.2;
  assert.equal(s.getMemory().predictionSummary.metrics.provisional, 1);
  state.clock = 26;
  s.refreshPublishedFromLive();
  assert.equal(s.getMemory().predictionSummary.metrics.hits, 1);
});

test('自然语言比较与结构化条件使用相同的对照、比较符和幅度', t => {
  const { s, pair, sync, open } = setup(t);
  pair('a','工具更新',[12,12,12,12,12,12]);
  pair('b','模型发布',[10,10,10,10,10,10]);
  sync();
  const comparisons = { '不少于':'gte', '至少':'gte', '>=':'gte', '不超过':'lte', '至多':'lte', '<=':'lte' };
  const claims = ['工具更新高于全组基准','工具更新高于基准','工具更新高于模型发布 30%',
    '工具更新比模型发布至少提升 30%', '工具更新高于模型发布 2.5%', '工具更新高于模型发布 25%',
    ...Object.keys(comparisons).map(op => `工具更新${op}模型发布`)];
  s.saveHypotheses([...claims.map(claim => ({ claim })),
    { dimension:'framework', claim:`${framework.subject}高于同题材其他文章` }]);
  const { hypotheses } = open().getMemory({basis:'24h'});
  const ev = claim => hypotheses.find(h => h.claim === claim)?.cohortEvidence;
  assert.equal(ev(claims[0]).referenceMode, 'baseline');
  assert.deepEqual(ev(claims[0]), ev(claims[1]));
  const others = ev(`${framework.subject}高于同题材其他文章`);
  assert.equal(others.referenceMode,'others');
  assert.equal(others.referenceCount,6);
  for (const [op,operator] of Object.entries(comparisons)) {
    const row = ev(`工具更新${op}模型发布`);
    assert.deepEqual([row.operator,row.reference,row.threshold,row.suggestedStatus],
      [operator,'模型发布',0,operator === 'gte' ? 'supported' : 'rejected'],op);
  }
  for (const [index, threshold] of [[2,0.3],[3,0.3],[4,0.025],[5,0.25]]) {
    const row = ev(claims[index]);
    assert.deepEqual([row.operator,row.threshold,row.suggestedStatus],['gt',threshold,threshold > 0.2 ? 'pending' : 'supported']);
  }
  const id = hypotheses.find(h => h.claim === claims[2]).id;
  s.saveHypotheses([{id,operator:'lt',minLift:0.15,reference:'baseline'}]);
  const patched = s.getMemory().hypotheses.find(h => h.id === id).cohortEvidence;
  assert.deepEqual([patched.operator,patched.threshold,patched.referenceMode],['lt',0.15,'baseline']);
});

test('更改比较方式必须明确重填已有百分比，局部写入和整轮复盘遵守相同规则', t => {
  const { s, open } = setup(t);
  const [{id}] = s.saveHypotheses([{ ...framework, minLift:0.2 }]);
  for (const minLift of [undefined, null, '']) {
    assert.throws(() => s.saveHypotheses([{id,operator:'gte',minLift}]),/重新填写/);
  }
  assert.throws(() => s.saveAnalysisBundle({ latestAnalysis:'调整条件', points:[],
    hypotheses:[{id,status:'pending',operator:'lte'}] }), /重新填写/);
  assert.equal(open().getMemory().reviews.length,0);
  assert.equal(s.saveHypotheses([{id,operator:'lt'}])[0].minLift,0.2);
  assert.equal(s.saveHypotheses([{id,operator:'lte',minLift:0}])[0].minLift,0);
  assert.throws(() => s.saveHypotheses([{id,operator:'gt'}]),/重新填写/);
  const inferred = s.saveHypotheses([{ claim:'工具更新高于全组基准 2.5%' }]).find(h => h.id !== id);
  assert.throws(() => s.saveHypotheses([{id:inferred.id,operator:'gte'}]),/重新填写/);
  assert.throws(() => s.saveHypotheses([{id:inferred.id,text:'工具更新不低于全组基准'}]),/重新填写/);
  s.saveHypotheses([{id:inferred.id,operator:'gte',minLift:0.01}]);
  assert.equal(open().getMemory().hypotheses.find(h => h.id === inferred.id).cohortEvidence.threshold,0.01);
});

test('分组判断遇到歧义目标不会自动得出结论', t => {
  const { s, pair, sync } = setup(t);
  pair('a','工具更新',[14,14,14]); pair('b','模型发布',[10,10,10]); sync();
  const claims = ['工具更新高于模型发布 10% 或 20%', '工具更新不低于模型发布且不高于基准',
    '工具更新不低于模型发布 20%', '工具更新高于模型发布 20 次','工具更新 24h 和 72h 高于模型发布',
    '工具更新高于模型发布但阅读下降','工具更新高于模型发布 10%-20%', '工具更新高于模型发布 10 到 20%'];
  s.saveHypotheses(claims.map(claim => ({claim})));
  for (const {claim,cohortEvidence:ev} of s.getMemory().hypotheses) {
    assert.equal(ev.suggestedStatus,'pending',claim);
    assert.equal(ev.reliable,false,claim);
    assert.ok(ev.reason);
  }
});

test('分组不把指定次数、其他观测时点、非阅读指标和否定句当成阅读涨幅', t => {
  const { s, pair, sync, open } = setup(t);
  pair('a','工具更新',[14,14,14]); pair('b','模型发布',[6,6,6]); sync();
  const claims = ['工具更新高于基准 100 次', '工具更新高于全组基准 100', '工具更新高于基准的 80%',
    '工具更新 48h 阅读高于模型发布','工具更新 24 小时及 48 小时阅读高于模型发布',
    '工具更新阅读时长高于模型发布','工具更新互动率高于模型发布','工具更新评论数高于模型发布',
    '工具更新阅读未超过模型发布','工具更新未比模型发布更高'];
  s.saveHypotheses(claims.map(claim => ({claim})));
  for (const { claim, cohortEvidence: ev } of open().getMemory().hypotheses) {
    assert.equal(ev.suggestedStatus, 'pending', claim);
    assert.equal(ev.reliable, false, claim);
    assert.ok(ev.reason, claim);
  }
  s.saveLatestAnalysis('本轮需要核对比较条件');
  assert.ok(open().getMemory().hypotheses.every(h => h.track.support === 0));
});

test('含糊否定不反转方向，不论两组谁高均不计入复盘、写前预测或投稿验证', t => {
  const { s, pair, sync, open } = setup(t);
  pair('a','工具更新',[14,14,14]); pair('b','模型发布',[6,6,6]); sync();
  const phrases = ['没有超过','不会高于','无法超过','不会明显优于','并未显著提升','不一定比','没能低于',
    '并不比','难以明显优于','并没有 下降','不见得更好','未必会比','不会比','不太可能超过','并非不低于'];
  const claims = phrases.flatMap(verb => ['工具更新','模型发布'].map((subject,i) => {
    const comparison = `${verb}${i ? '工具更新' : '模型发布'}${verb.endsWith('比') ? '更高' : ''}`;
    assert.throws(() => s.savePredictions([{claim:`本篇 24h 阅读${comparison}`,baselineReads:9}]),/方向/,verb);
    assert.throws(() => s.savePredictions([{claim:`${subject}${comparison}`}]),/方向/,verb);
    return {claim:`${subject}${comparison}`};
  }));
  s.saveHypotheses(claims);
  s.saveLatestAnalysis('否定语义需要明确比较条件');
  const m = open().getMemory();
  assert.equal(m.hypotheses.length,claims.length);
  assert.equal(m.predictions.length,0);
  for (const {claim,cohortEvidence:ev,track} of m.hypotheses) {
    assert.deepEqual([ev.suggestedStatus,ev.reliable,ev.blocker,track.support,track.against],['pending',false,'condition',0,0],claim);
  }
  const review = s.review(m.reviews[0].id);
  assert.equal(review.evidence.length,claims.length);
  assert.ok(review.evidence.every(row => row.verdict==='pending' && !row.readings.length && /方向/.test(row.reason)));
  const [p] = s.savePredictions([{claim:'工具更新 24h 阅读高于基准 9'}]);
  assert.throws(() => s.submissionContext({predictionLinks:[{predictionId:p.id,hypothesisId:m.hypotheses[0].id}]}),/一条预测/);
});

test('明确比较词允许相等，书名号里的否定句不会干扰正文', t => {
  const { s, pair, sync } = setup(t);
  pair('a','工具更新',[10,10,10]); pair('b','模型发布',[10,10,10]); sync();
  const title = '《新工具不会明显优于旧工具，阅读没有提升》';
  const comparisons = { 不低于:'gte', 不少于:'gte', 不超过:'lte', 不高于:'lte' };
  for (const [word,op] of Object.entries(comparisons)) {
    const claim = `${title}工具更新${word}模型发布`;
    s.saveHypotheses([{claim}]);
    const ev = s.getMemory().hypotheses.find(h=>h.claim===claim).cohortEvidence;
    assert.deepEqual([ev.operator,ev.threshold,ev.suggestedStatus],[op,0,'supported']);
    const timed = `${title}本篇 24h 阅读${word}基准 10`;
    const p = s.savePredictions([{claim:timed}]).find(p=>p.claim===timed);
    assert.deepEqual([p.operator,p.targetReads],[op,10]);
  }
});

test('写前预测拒绝无法验证的观测时点、指标、比例和方向，不留下部分登记', t => {
  const { s, pair, sync, open } = setup(t);
  pair('a','工具更新',[10,10,10]); sync();
  const valid = {claim:'《48h 阅读时长》本篇 24h 阅读高于基准 20%'};
  for (const claim of ['本篇 48h 阅读高于基准','本篇 24h 和 48h 阅读高于基准', '本篇 12.5 小时阅读高于基准',
    '本篇 24h 阅读时长提升','本篇 24h 互动率提升','本篇 24h 阅读未超过基准','本篇 24h 阅读高于基准的 80%']) {
    assert.throws(() => s.savePredictions([valid, {claim}]), /时点|目标|方向|次数|基准/, claim);
  }
  assert.deepEqual(open().getMemory().predictions, []);
  assert.equal(s.savePredictions([valid])[0].targetReads,12);
});

test('旧预测条件无法核验时保留首次成绩，重启或加备注不恢复当前计分、不产生第二份成绩', t => {
  const { s, state, add, open } = setup(t);
  const [p] = s.savePredictions([{claim:'本篇 24h 阅读高于基准 9'}]);
  add('a',1,12);
  state.clock = 30;
  s.savePredictions([{id:p.id, targetArticleId:'a'}]);
  const original = s.getMemory().predictions[0].originalResult;
  assert.equal(original.suggestedStatus,'confirmed');
  const file = readFile(s,'predictions.json');
  file.predictions[0].claim = '本篇 24h 阅读时长高于基准 9';
  saveFile(s,'predictions.json',file);
  const check = () => {
    const { predictions:[stored], skippedRecords, predictionSummary:{metrics} } = open().getMemory();
    assert.equal(skippedRecords.predictions,0);
    assert.deepEqual(stored.originalResult,original);
    assert.equal(stored.evaluation.blocker,'condition');
    assert.equal(stored.evaluation.reliable,false);
    assert.equal(stored.evaluation.suggestedStatus,'pending');
    assert.equal(metrics.hits,1);
    assert.equal(metrics.corrected.verified,0);
    assert.equal(metrics.conditionIssues,1);
    assert.equal(counts(s)[2],1);
  };
  check();
  open().savePredictions([{id:p.id,note:'指标需重新核对'}]);
  check();
});

test('旧否定预测保留冻结目标和首次成绩，可复核、解绑和归档，不能新绑或改绑', t => {
  const { s, state, add, open } = setup(t);
  const [{id}] = s.savePredictions([{claim:'本篇 24h 阅读高于基准 9'}]);
  add('a',1,12); add('b',2,8); state.clock=30;
  s.savePredictions([{id,targetArticleId:'a'}]);
  const original = s.getMemory().predictions[0].originalResult;
  const [saved] = readFile(s,'predictions.json').predictions;
  const legacy = {id:'v1',claim:'本篇 24h 阅读并未提升',basis:'24h',createdAt:at(0),baselineReads:9};
  putPredictions(s,[{...saved,claim:'本篇 24h 阅读不会明显优于基准 9'},legacy]);
  const read = () => open().getMemory();
  const check = () => {
    const m = read();
    assert.equal(m.skippedRecords.predictions,0);
    assert.equal(m.predictionSummary.metrics.conditionIssues,2);
    assert.equal(m.predictionSummary.metrics.corrected.verified,0);
    assert.equal(m.predictionSummary.metrics.hits,1);
    assert.equal(m.predictionSummary.pendingCount,0);
    const row = m.predictions.find(p => p.id===id);
    assert.deepEqual([row.operator,row.targetReads,row.originalResult],['gt',10,original]);
    assert.ok(m.predictions.every(p => !p.evaluation.reliable && p.evaluation.blocker==='condition'));
    assert.equal(counts(s)[2],1);
  };
  check();
  const bind = (id,targetArticleId) => open().savePredictions([{id,targetArticleId,reason:'核对发表记录'}]);
  assert.throws(()=>bind(id,'b'),/条件/);
  assert.throws(()=>bind(legacy.id,'a'),/条件/);
  open().resolvePrediction(id,'missed','人工核对原文');
  open().resolvePrediction(id,'pending','退回后解除旧关联');
  bind(id,'');
  assert.throws(()=>bind(id,'a'),/条件/);
  check();
  open().deletePrediction(id,'停止追踪');
  assert.deepEqual(read().archivedPredictions[0].originalResult,original);
});

test('人工改判或退回需要本次依据，待审核或已拒绝只允许退回，不改变快照成绩', t => {
  const { s, state, add, open } = setup(t);
  const [p,q] = s.savePredictions(['24h','72h'].map(basis=>({claim:`工具更新 ${basis} 阅读高于基准 9`})));
  const submission = {id:'draft',status:'uploaded',uploadedAt:at(1),evolution:s.submissionContext({predictionIds:[p.id,q.id]})};
  state.submissions=[submission];
  add('a',2,13); state.clock=80;
  s.savePredictions([{id:p.id,targetArticleId:'a',reason:'核对发表记录'}]);
  const resolve = (status,reason) => open().resolvePrediction(p.id,status,reason);
  const patch = (status,reason) => open().savePredictions([{id:q.id,note:'不应落盘'}, {id:p.id,status,reason}],'agent');
  const before = counts(s);
  assert.throws(() => resolve('confirmed'),/依据/);
  assert.throws(() => patch('missed','  '),/依据/);
  assert.deepEqual(counts(s),before);
  assert.equal(open().getMemory().predictions.find(r=>r.id===q.id).note,'');
  resolve('confirmed','按到期快照采纳建议');
  assert.throws(() => patch('missed'),/依据/);
  assert.throws(() => resolve('pending','\t'),/依据/);
  state.clock++;
  const result = patch('missed','另记作者复核结论').find(r=>r.id===p.id);
  assert.equal(result.resolvedAt,at(81));
  assert.equal(open().predictionChanges(p.id)[0].reason,'另记作者复核结论');
  for (const status of ['pending','rejected']) {
    submission.status = status;
    assert.throws(()=>resolve('confirmed','不能绕过审核'),/审核|拒绝/);
    if (status==='pending') resolve('pending','撤回旧判定');
    assert.throws(()=>patch('missed','不能绕过审核'),/审核|拒绝/);
    const m = open().getMemory();
    assert.equal(m.predictions.find(r=>r.id===p.id).status,'pending');
    assert.equal(m.predictionSummary.metrics.hits,2);
    assert.equal(m.predictionSummary.metrics.corrected.verified,0);
  }
  submission.status = 'uploaded';
  assert.equal(open().getMemory().predictionSummary.metrics.corrected.hits,2);
});

test('直接登记人工判定也要填依据，修改备注不清除依据、不生成新的判定时间', t => {
  const {s, open, state} = setup(t);
  const claim = '工具更新 24h 阅读高于基准 9';
  for (const status of ['confirmed','missed']) {
    assert.throws(() => s.savePredictions([{claim:'另一篇 72h 阅读高于基准 9'},{claim,status,reason:'  '}]), /依据/);
    assert.equal(open().getMemory().predictions.length, 0);
  }
  const [p] = s.savePredictions([{claim,status:'missed',reason:'人工核对原稿'}]);
  state.clock = 2;
  for (const patch of [{note:'已核对'}, {status:'missed',reason:''}]) {
    const [row] = open().savePredictions([{id:p.id,...patch}]);
    assert.equal(row.resolvedAt, at(0));
    assert.equal(row.reason, '人工核对原稿');
  }
  const m = open().getMemory();
  assert.equal(m.predictionSummary.metrics.unsupportedDecisions,1);
  assert.equal(m.predictionSummary.metrics.verified,0);
  assert.equal(open().predictionChanges(p.id).filter(row => row.reason === '人工核对原稿').length,1);
});

test('批量更新不能重复改写同一预测或抹掉复核依据，同文多轮须按编号更正', t => {
  const { s, open } = setup(t);
  const claim = '工具更新 24h 阅读高于基准 9';
  const [{id}] = s.savePredictions([{claim}]);
  const before = filesOf(s), changes = s.predictionChanges(id);
  for (const patch of [{id,reason:''},{claim,reason:'替换原依据'},{id,status:'pending',reason:'同时撤销'}]) {
    assert.throws(()=>open().savePredictions([{id,status:'confirmed',reason:'核对原稿'},patch]),/一次/);
    assert.deepEqual(filesOf(s),before);
    assert.deepEqual(open().predictionChanges(id),changes);
  }
  const fresh = {claim:'本篇 72h 阅读不低于基准 10'};
  assert.throws(()=>open().savePredictions([fresh,{...fresh,note:'重复登记'}]),/一次/);
  assert.deepEqual(filesOf(s),before);
  const next = s.savePredictions([{claim,newRound:true},{claim,newRound:true}]);
  assert.equal(next.length,3);
  assert.throws(()=>open().savePredictions([{claim,status:'missed',reason:'可能有多个同名判断'}]),/编号|id/);
  assert.equal(open().resolvePrediction(id,'missed','核对编号后确认').status,'missed');
  assert.equal(open().getMemory().predictions.filter(p=>p.status==='pending').length,2);
});

test('同稿异常条件不接收同步绑定，独立解绑不撤销正常时点的成绩', t => {
  const { s, state, add, open } = setup(t);
  const [p,q] = s.savePredictions(['24h','72h'].map(basis=>({claim:`工具更新 ${basis} 阅读高于基准 9`})));
  state.submissions=[{id:'draft',status:'uploaded',uploadedAt:at(1),evolution:s.submissionContext({predictionIds:[p.id,q.id]})}];
  add('a',2,13); add('b',3,14); state.clock=80;
  const invalid = {...p,claim:p.claim.replace('阅读高于','阅读时长高于')};
  putPredictions(s,[invalid,q]);
  const bind = (id,targetArticleId,reason) => open().savePredictions([{id,targetArticleId,reason}]);
  const row = id => open().getMemory().predictions.find(x=>x.id===id);
  assert.throws(()=>bind(p.id,'a'),/条件/);
  bind(q.id,'a');
  assert.equal(row(p.id).targetArticleId,'');
  assert.equal(row(q.id).evaluation.suggestedStatus,'confirmed');
  const file = readFile(s,'predictions.json');
  Object.assign(file.predictions.find(x=>x.id===p.id),{targetArticleId:'a',hadBinding:true,boundAt:at(5)});
  saveFile(s,'predictions.json',file);
  assert.throws(()=>bind(q.id,'b','更正发表记录'),/解除.*关联/);
  assert.equal(row(p.id).targetArticleId,'a');
  const changes = s.predictionChanges(q.id);
  bind(p.id,'','取消异常预测的关联');
  assert.deepEqual(open().predictionChanges(q.id),changes);
  assert.equal(row(q.id).targetArticleId,'a');
  assert.equal(row(q.id).evaluation.suggestedStatus,'confirmed');
  bind(q.id,'b','核对更正');
  assert.equal(row(p.id).targetArticleId,'');
  assert.equal(row(q.id).targetArticleId,'b');
  assert.equal(open().getMemory().predictionSummary.metrics.corrected.hits,1);
  saveFile(s,'predictions.json',file);
  open().savePredictions([{id:p.id,targetArticleId:'',reason:'单独撤销旧项'}, {id:q.id,targetArticleId:'b',reason:'核对有效时点'}]);
  assert.equal(open().predictionChanges(p.id)[0].reason,'单独撤销旧项');
  assert.equal(open().predictionChanges(q.id)[0].reason,'核对有效时点');
  assert.equal(row(p.id).targetArticleId,'');
  assert.equal(row(q.id).targetArticleId,'b');
});

test('旧版分组预测允许补注，修改原文不能绕过新登记的条件检查', t => {
  const { s, open } = setup(t);
  const [{id}] = s.savePredictions([{claim:'工具更新阅读高于模型发布'}]);
  for (const claim of ['工具更新 48h 阅读高于模型发布','工具更新阅读高于基准的 80%','工具更新高于基准 9 次']) {
    assert.throws(() => s.savePredictions([{id,text:claim}]),/时点|目标|相对幅度/);
    assert.throws(() => s.savePredictions([{claim}]),/时点|目标|相对幅度/);
    const original = readFile(s,'predictions.json');
    putPredictions(s,[{id:'old',claim,createdAt:at(0)},...original.predictions]);
    open().savePredictions([{id:'old',note:'待复核'}]);
    const p = open().getMemory().predictions.find(p => p.id === 'old');
    assert.equal(p.note,'待复核');
    assert.equal(p.evaluation.blocker,'condition');
    saveFile(s,'predictions.json',original);
  }
});

test('旧版以绝对基准作出的分组结论只保留原文，不能进入支持轮次或作为新投稿的验证依据', t => {
  const { s, pair, sync, open } = setup(t);
  pair('a','工具更新',[14,14,14]); pair('b','模型发布',[6,6,6]); sync();
  const [h] = s.saveHypotheses([{claim:'工具更新高于基准 100 次',basis:'24h'}]);
  s.saveLatestAnalysis('保留旧复盘的原文');
  const {reviews:[{id}]} = s.getMemory();
  const detail = s.review(id);
  assert.equal(detail.invalidEvidence,false);
  const [fact] = detail.evidence;
  assert.equal(fact.verdict,'pending');
  // 模拟旧代码采用全组中位数忽略 100 次的要求。沿用当时真实的定义指纹与逐篇读数。
  const samples = detail.samples['24h'];
  const legacy = {...fact,verdict:'supported',reason:null,articleIds:samples.filter(r => r.tags.topic === '工具更新').map(r => r.id),
    referenceArticleIds:samples.map(r => r.id),readings:samples.map(({id,reads,capturedAt,publishedAt,snapshotId,tags}) =>
      ({id,reads,capturedAt,publishedAt,snapshotId,topic:tags.topic,label:tags.topic}))};
  withHistory(s,db => db.prepare('UPDATE reviews SET evidence=? WHERE id=?').run(JSON.stringify([legacy]),id));
  const review = open().review(id);
  assert.equal(review.invalidEvidence,false);
  assert.equal(review.evidence[0].verdict,'pending');
  assert.match(review.evidence[0].reason,/相对幅度/);
  assert.deepEqual(review.evidence[0].readings,[]);
  assert.equal(open().getMemory().hypotheses[0].track.activeSupport,0);
  const [p] = s.savePredictions([{claim:'工具更新 24h 阅读高于基准 9'}]);
  const link = hypothesisId => open().submissionContext({predictionLinks:[{predictionId:p.id,hypothesisId}]});
  assert.throws(() => link(h.id),/一条预测/);
  assert.deepEqual(s.submissionContext({hypothesisIds:[h.id]}).hypothesisIds,[h.id]);
  const valid = s.saveHypotheses([{claim:'工具更新高于全组基准'}]).find(r => r.id !== h.id);
  assert.equal(link(valid.id).predictionLinks.length,1);
  putPredictions(s,[{...p,claim:'工具更新 24h 阅读未超过基准 9'}]);
  assert.throws(() => link(valid.id),/一条预测|条件/);
});

test('配图分组中的数量不属于目标阅读次数', t => {
  const { s, pair, state, sync } = setup(t);
  pair('a','工具更新',[14,14,14,6,6,6]);
  for (const item of state.cards) item.note += `；配图:${Number(item.id.slice(-1)) < 3 ? '1-2图' : '3图+'}`;
  sync();
  s.saveHypotheses([{ dimension:'visual', claim:'1-2图高于3图+' }, { dimension:'visual', claim:'3图+低于1-2图' }]);
  for (const { claim, cohortEvidence:ev } of s.getMemory().hypotheses) assert.equal(ev.suggestedStatus,'supported',claim);
});

test('定时预测不能把绝对目标次数当成与近作中位数对比，明确的基准与标题数字不受影响', t => {
  const { s, pair, sync, open } = setup(t);
  pair('a','工具更新',[9,9,9]); sync();
  for (const text of ['至少 100 次','超过 100','>=100 次','不低于100次','比基准高 10 次','增加 10 次',
    '高于基准 9 次，目标 100 次', '高于基准 9 次，基准 10 次']) {
    assert.throws(() => s.savePredictions([{claim:`本篇 24h 阅读${text}`}]),/基准|目标/,text);
  }
  s.savePredictions([{claim:'《2026 年 100 个案例》本篇 24h 阅读不少于基准 100 次'},
    {claim:'本篇 24h 阅读高于基准 20%'}, {claim:'本篇 24h 阅读较基准至少提升 20%'}]);
  const rows = open().getMemory().predictions;
  assert.deepEqual(rows.map(p=>p.targetReads).sort((a,b)=>a-b),[11,11,100]);
});

test('标题中的时点、方向、指标和题材不影响正文，整段全角数字与千分位按原值登记', t => {
  const { s, pair, sync, open } = setup(t);
  pair('a','工具更新',[12,12,12]); pair('b','模型发布',[8,8,8]); sync();
  const title = '《模型发布 72h 打开率下降 20%，低于基准 9 次》';
  const claim = `${title}工具更新 ２４ｈ 阅读高于模型发布 ２．５％`;
  s.saveHypotheses([{claim}]);
  const ev = open().getMemory().hypotheses[0].cohortEvidence;
  assert.deepEqual([ev.value,ev.reference,ev.operator,ev.basis,ev.threshold,ev.suggestedStatus],
    ['工具更新','模型发布','gt','24h',0.025,'supported']);
  for (const [text,goal] of [['不低于基准 １００ 次',100],['不低于基准 1,000',1000],
    ['不低于基准 １，２３４，５６７ 次',1234567],['高于基准 1,000.5 次',1001]]) {
    const claim = `${title}本篇 ２４ 小时 阅读${text}`;
    s.savePredictions([{claim}]);
    const p = open().getMemory().predictions.find(p => p.claim === claim);
    assert.deepEqual([p.basis,p.baselineSource,p.targetReads],['24h','claim',goal]);
  }
  for (const value of ['1,00','1,000,2','1,0 次']) {
    assert.throws(() => s.savePredictions([{claim:`本篇 24h 阅读高于基准 ${value}`}]),/基准|目标/);
  }
  const lifted = '本篇 24h 阅读较基准提升达到 20%';
  s.savePredictions([{claim:lifted}]);
  assert.equal(open().getMemory().predictions.find(p => p.claim === lifted).targetReads,12);
});

test('旧预测不可因全角数字解析变化而补写登记时没有的基准', t => {
  const { s, open } = setup(t);
  const old = {id:'old',claim:'本篇 24h 阅读高于基准 １００ 次',basis:'24h',baselineReads:null,createdAt:at(0)};
  putPredictions(s,[old]);
  const [p] = open().getMemory().predictions;
  assert.equal(p.baselineReads,null);
  assert.equal(p.evaluation.blocker,'baseline');
  assert.throws(() => s.savePredictions([{id:old.id,baselineReads:100}]),/事后/);
});

test('单篇阈值按原文、结构化幅度及严格比较符锁定，拒绝矛盾', t => {
  const { s } = setup(t);
  const register = (claim, extra = {}) => s.savePredictions([{ claim: `本篇 24h 阅读${claim}`, baselineReads: 9, newRound: true, ...extra }]);
  for (const [text, goal] of [['不低于基准 9',9], ['高于基准 9',10], ['高于基准 10%',10], ['不高于基准 9',9], ['低于基准 9',8]]) {
    register(text);
    const p = s.getMemory().predictions.find(p => p.claim.endsWith(text) && p.claim === `本篇 24h 阅读${text}`);
    assert.equal(p.evaluation.threshold, goal);
    assert.equal(p.targetReads, goal);
    assert.throws(() => s.savePredictions([{ id:p.id, operator:'bad' }]), /比较/);
  }
  assert.throws(() => register('高于基准 10%', { expectedLift: 0.2 }), /原文/);
  assert.throws(() => register('不高于基准 9', { operator: 'gt' }), /原文/);
  for (const claim of ['高于基准但下降','高于基准且不低于预期','提升 10% 到 20%','没有提升','达到预期','72h 高于基准','点赞增加','打开率提升']) {
    assert.throws(() => register(claim), /方向|目标|时点|次数/);
  }
});

test('错绑或错误时间线不计分，不引用投稿正文，首次结果保留且不依赖实时窗口', t => {
  const { s, state, add, sync, open } = setup(t);
  const [p] = s.savePredictions([{ claim: '本篇 24h 阅读高于基准 9' }]);
  const draft = { id:'s', status:'uploaded', uploadedAt:at(1), article:{ title:'成稿', content:'**强调**\n\n![图](x)' },
    evolution:{ predictionIds:[p.id], hypothesisIds:42, predictionLinks:{}, declarations:1 } };
  state.submissions = [draft, {id:'old', evolution:{ predictionIds:1 }}];
  state.clock = 30;
  add('a', 2, 12, '', '成稿');
  add('before', -1, 18);
  sync();
  assert.throws(() => s.savePredictions([{ id:p.id, targetArticleId:'before' }]), /时间/);
  const read = () => open().getMemory();
  const invalid = () => {
    const { predictions, predictionSummary, features } = read();
    assert.equal(predictions[0].evaluation.invalidBinding, true);
    assert.equal(predictions[0].evaluation.suggestedStatus,'pending');
    assert.equal(predictionSummary.metrics.corrected.verified, 0);
    assert.equal(predictionSummary.metrics.invalidBindings, 1);
    assert.equal(predictionSummary.pendingCount, 0);
    assert.equal(features.find(f => f.id === 'a').stats.images, undefined);
    assert.equal(open().articleProfile('a').features.sources.emphasis, undefined);
  };
  putPredictions(s, [{...p,targetArticleId:'before'}]);
  invalid();
  putPredictions(s, [{...p,targetArticleId:'a'}]);
  for (const uploadedAt of [null, at(3)]) { draft.uploadedAt = uploadedAt; invalid(); }
  draft.uploadedAt = at(1);
  assert.equal(read().features.find(f => f.id === 'a').stats.images, 1);
  const original = read().predictionSummary.metrics.trend;
  assert.equal(original[0].hits, 1);
  draft.status = 'rejected';
  invalid();
  assert.deepEqual(read().predictionSummary.metrics.trend, original);
  draft.status = 'uploaded';
  state.clock += 200;
  state.cards = [];
  state.samples.clear();
  assert.equal(read().predictionSummary.metrics.corrected.hits, 1);
});

test('多稿冲突对绑定、统计和正文取样的限制一致，不能靠调整投稿顺序解决', t => {
  const { s, state, add, sync } = setup(t);
  const [p,q] = s.savePredictions(['24h','72h'].map(basis => ({ claim:`本篇 ${basis} 阅读高于基准 9` })));
  const draft = (id,...predictionIds) => ({ id, status:'uploaded', uploadedAt:at(1), article:{content:'错绑的正文'}, evolution:{predictionIds} });
  state.clock = 80;
  add('a', 2, 11); add('b', 3, 15); sync();
  state.submissions = [draft('x',p.id), draft('y',p.id)];
  for (let i = 0; i < 2; i++) {
    state.submissions.reverse();
    const memory = s.getMemory();
    assert.equal(memory.predictionSummary.metrics.invalidBindings, 1);
    assert.equal(memory.predictions.find(row=>row.id===p.id).evaluation.submissionConflict, true);
    assert.throws(() => s.savePredictions([{id:p.id, targetArticleId:'a'}]), /多篇投稿/);
    assert.throws(() => s.resolvePrediction(p.id,'confirmed','核对原稿'), /多篇投稿/);
  }
  for (const [submissions, id] of [[[draft('x',p.id,q.id)], 'b'], [[draft('x',p.id),draft('y',q.id)], 'a']]) {
    state.submissions = submissions;
    putPredictions(s, [{...p,targetArticleId:'a'}, {...q,targetArticleId:id}]);
    const memory = s.getMemory();
    assert.equal(memory.predictionSummary.metrics.invalidBindings, 2);
    assert.equal(memory.predictionSummary.metrics.verified, 0);
    assert.ok(memory.features.every(f => f.stats.characters == null));
  }
});

test('缺失或重复编号的记录原样保留，修改与删除相邻记录不会使其恢复计分', t => {
  const { s, open } = setup(t);
  const raw = {claim:'本篇 24h 阅读高于基准 9'};
  const invalid = [null, raw, {id:'repeat', ...raw}, {id:'repeat', ...raw, status:'missed'}, {id:'invalid', ...raw, basis:'48h'}];
  putPredictions(s, invalid);
  const [p] = s.savePredictions([raw]);
  assert.equal(s.getMemory().skippedRecords.predictions, invalid.length);
  s.savePredictions([{id:p.id,note:'补注'}]);
  s.deletePrediction(p.id, '验证存档');
  assert.equal(open().getMemory().predictions.length, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(s.root(), 'predictions.json'))).predictions, invalid);
});

test('一个复盘使用同一份样本，逐个检查 pending，切换查看范围单列', t => {
  const { s, add, sync } = setup(t);
  for (let i = 0; i < 7; i++) add(String(i), i < 3 ? -100 : -300, 9, '选题:企业应用', '近期文章', 14);
  sync();
  const ids = s.saveHypotheses([framework, {claim:'工具更新高于模型发布'}]).map(h => ({ id:h.id, status:'pending' }));
  const input = { latestAnalysis: '本轮不下结论', points: [], days: 30, basis: '72h' };
  for (const hypotheses of [undefined, [], [ids[0]], [ids[1],ids[1]], ids.map(({id}) => ({id}))]) {
    assert.throws(() => s.saveAnalysisBundle({ ...input, hypotheses }), /待验证假设/);
  }
  const { memory } = s.saveAnalysisBundle({ ...input, hypotheses: ids });
  assert.equal(memory.cohorts.basis, '72h');
  assert.equal(memory.cohorts.basisCount, 7);
  assert.equal(memory.reviewComparison.changed, false);
  assert.match(memory.evolutionLog, /30 天.*7 篇.*14/);
  assert.match(memory.evolutionLog, /72h/);
  assert.equal(s.getMemory().reviewComparison.scopeChanged, true);
  assert.equal(s.getMemory().reviewComparison.changed, null);
});

const readFile = (s, name) => JSON.parse(readFileSync(join(s.root(), name), 'utf8'));
const saveFile = (s, name, data) => writeFileSync(join(s.root(), name), JSON.stringify(data));

test('跨归档重复的编号、未知规则版本与损坏的登记基准隔离，其他预测可以继续编辑', t => {
  const { s, add, sync, open } = setup(t);
  for (let i = 0; i < 4; i++) add(`a${i}`, -40, i + 10);
  sync();
  const [p] = s.savePredictions([{ claim:'本篇 24h 阅读高于基准' }]);
  assert.equal(p.baselineReads, 11.5);
  const archive = ['cross','twice','twice'].map(id => ({ ...p, id, archivedAt:at(1), archiveReason:'旧记录' }));
  const bad = [{ ...p, id:'cross' }, { ...p, id:'bad', ruleVersion:9 }, { ...p, id:'altered', baselineSamples:p.baselineSamples.slice(1) },
    { ...p, id:'repeat', baselineSamples:[...p.baselineSamples, p.baselineSamples[0]] }];
  saveFile(s, 'predictions.json', { predictions:[p,...bad], archive });
  const m = open().getMemory();
  assert.equal(m.skippedRecords.predictions, bad.length);
  assert.equal(m.skippedRecords.archive, archive.length);
  assert.equal(m.predictionSummary.metrics.registered, 1);
  open().savePredictions([{ id:p.id, note:'已经核实' }]);
  assert.deepEqual(readFile(s,'predictions.json').predictions.slice(1), bad);
  assert.deepEqual(readFile(s,'predictions.json').archive, archive);
  assert.equal(open().getMemory().predictions[0].note, '已经核实');
});

test('预测登记字段只读，异常样本和登记时间不作为基准，错位的绑定时间不计分', t => {
  const { s, state, add, sync, open } = setup(t);
  for (let i=0;i<3;i++) add(`old${i}`,-39,10);
  sync();
  const claim = '本篇 24h 阅读高于基准';
  const [p] = s.savePredictions([{ claim }]);
  const edits = { createdAt:at(-2), updatedAt:at(3), boundAt:at(1), hadBinding:true, taskId:'new', ruleVersion:1,
    baselineSource:'manual', baselineSamples:[], targetReads:1, resolvedAt:at(0), archivedAt:at(1), archiveReason:'无' };
  for (const [key,value] of Object.entries(edits)) {
    for (const input of [{ claim }, { id:p.id }]) assert.throws(() => s.savePredictions([{...input,[key]:value}]),/系统保存/);
  }
  s.savePredictions([{...p,note:'核对无误'}]);
  const samples = p.baselineSamples;
  const bad = [{ createdAt:null }, { baselineSource:'claim' }, { baselineSource:null },
    ...[{id:''},{capturedAt:at(1)},{snapshotId:[]},{id:samples[2].id}].map(patch => ({baselineSamples:[{...samples[0],...patch},...samples.slice(1)]}))];
  putPredictions(s,bad.map((patch,i) => ({...p,...patch,id:`bad${i}`})));
  assert.equal(open().getMemory().skippedRecords.predictions,bad.length);
  state.clock=30; add('a',2,16);
  for (const boundAt of [at(1),at(31)]) {
    putPredictions(s,[{...p,targetArticleId:'a',boundAt}]);
    const m = open().getMemory();
    assert.equal(m.predictionSummary.metrics.invalidBindings,1);
    assert.equal(m.predictionSummary.metrics.verified,0);
  }
});

test('归档保留发表归属，同稿更正和解除后旧关联不复活，归档成绩不算当前采用结果', t => {
  const { s, state, add, sync, open } = setup(t);
  const [h] = s.saveHypotheses([{ dimension:'topic',claim:'工具更新高于全组基准',subject:'工具更新' }]);
  const [p,q] = s.savePredictions(['24h','72h'].map(basis => ({ claim:`工具更新 ${basis} 阅读高于基准 9` })));
  const r = s.savePredictions([{claim:'另一篇 24h 阅读高于基准 9'}]).find(row => row.claim.startsWith('另一篇'));
  const first = s.submissionContext({predictionLinks:[p,q].map(row => ({predictionId:row.id,hypothesisId:h.id}))});
  state.submissions = [first,{predictionIds:[r.id]}].map((evolution,i) => ({id:`s${i}`,status:'uploaded',uploadedAt:at(1),evolution}));
  state.clock=80; add('a',2,16,'选题:工具更新'); add('b',3,17,'选题:企业应用'); sync();
  const bind = (id,targetArticleId,reason) => open().savePredictions([{id,targetArticleId,reason}]);
  const outcome = () => open().getMemory().advice.outcomes[0];
  bind(p.id,'a');
  s.deletePrediction(p.id,'取消第一项');
  assert.throws(() => bind(r.id,'a'),/另一篇投稿/);
  assert.equal(outcome().retained,1);
  assert.equal(outcome().windows['24h'].count,0);
  assert.equal(outcome().windows['72h'].hits,1);
  bind(q.id,'b','核对发表页');
  assert.equal(outcome().withdrawn,1);
  bind(q.id,'','撤销关联');
  assert.equal(outcome().unknown,1);
  bind(r.id,'a');
  bind(q.id,'b','重新确认');
  s.deletePrediction(q.id,'停止跟踪');
  assert.equal(outcome().withdrawn,1);
  assert.throws(() => bind(r.id,'b','核对关联'),/另一篇投稿/);
  assert.equal(open().getMemory().predictionSummary.metrics.corrected.verified,1);
});

test('异常时点单独解绑和归档不能撤销同稿已归档的正常发表归属', t => {
  const { s, state, add, sync, open } = setup(t);
  const [h] = s.saveHypotheses([{claim:'工具更新高于全组基准'}]);
  const [p,q] = s.savePredictions(['24h','72h'].map(basis=>({claim:`工具更新 ${basis} 阅读高于基准 9`})));
  const r = s.savePredictions([{claim:'新文章 24h 阅读高于基准 8'}]).find(row=>row.claim.startsWith('新文章'));
  const first = s.submissionContext({predictionLinks:[p,q].map(row=>({predictionId:row.id,hypothesisId:h.id}))});
  state.submissions = [first,{predictionIds:[r.id]}].map((evolution,i)=>({id:`s${i}`,status:'uploaded',uploadedAt:at(1),evolution}));
  state.clock=80; add('a',2,16,'选题:工具更新'); sync();
  s.savePredictions([{id:p.id,targetArticleId:'a'}]);
  const ledger = readFile(s,'predictions.json');
  ledger.predictions.find(row=>row.id===p.id).claim = '工具更新 24h 阅读时长高于基准 9';
  saveFile(s,'predictions.json',ledger);
  open().deletePrediction(q.id,'正常时点跟踪结束');
  const check = () => {
    const memory = open().getMemory();
    assert.equal(memory.advice.outcomes[0].retained,1);
    assert.equal(memory.predictionSummary.metrics.corrected.verified,0);
    assert.throws(()=>open().savePredictions([{id:r.id,targetArticleId:'a'}]),/另一篇投稿/);
  };
  check();
  open().savePredictions([{id:p.id,targetArticleId:'',reason:'单独解绑异常时点'}]);
  check();
  open().deletePrediction(p.id,'异常时点归档');
  check();
});

test('同刻同值稳定选择快照，最佳时刻冲突则等待，其他时刻的冲突不干扰', () => {
  const read = (rows,issues) => matchSnapshot(rows,at(-100),'24h',start,issues);
  const sample = { snapshotId:0, capturedAt:at(-76), reads:7 };
  for (const reverse of [true,false]) {
    const rows = [sample,{...sample,snapshotId:8}];
    if (reverse) rows.reverse();
    assert.equal(read(rows).snapshotId,0);
    const issues = {};
    rows[0] = {...rows[0],reads:8};
    assert.equal(read(rows,issues),null);
    assert.match(issues['24h'],/冲突/);
    const other = rows.map(r => ({...r,capturedAt:at(-77)}));
    assert.equal(read([sample,...other]).value,7);
    assert.equal(read([...other,sample]).value,7);
  }
});

test('空白快照编号不表示同一条观测，编号零仍然有效', () => {
  for (const snapshotId of ['', '  ', null, 0, '0']) {
    const frozen = {snapshotId, reliable:true, capturedAt:at(-76), actualReads:10};
    const snapshots = [{snapshotId, capturedAt:at(-75.8), reads:12}];
    const row = {item:{publishedAt:at(-100)}, snapshots};
    assert.equal(hasObservationConflict(row,'24h',frozen,start),snapshotId === 0 || snapshotId === '0');
    snapshots[0].capturedAt = frozen.capturedAt;
    assert.equal(hasObservationConflict(row,'24h',frozen,start),true);
  }
});

test('冻结后迟到的同刻冲突只暂停对应时点的当前成绩，恢复时不新增或覆盖原始月报', t => {
  const { s, state, add, open } = setup(t);
  const predictions = s.savePredictions(['24h','72h'].map(basis => ({ claim:`本篇 ${basis} 阅读高于基准 9` })));
  add('a',1,12);
  const rows = state.samples.get('a');
  Object.assign(rows[0], { snapshotId:'day-one', capturedAt:at(24.8) });
  state.clock=80;
  s.savePredictions(predictions.map(({id}) => ({id, targetArticleId:'a'})));
  const before = open().getMemory().predictionSummary.metrics;
  assert.equal(before.corrected.hits,2);
  const original = {...rows[0]};
  const check = () => {
    const m = open().getMemory(), scores = m.predictionSummary.metrics;
    const p = m.predictions.find(p => p.basis === '24h');
    assert.equal(scores.corrected.verified,1);
    assert.equal(scores.corrected.trend[0].basis,'72h');
    assert.equal(scores.observationConflicts,1);
    assert.equal(scores.invalidBindings,0);
    assert.equal(scores.verificationRate,0.5);
    assert.deepEqual(scores.trend,before.trend);
    assert.equal(p.originalResult.actualReads,12);
    assert.equal(p.originalResult.suggestedStatus,'confirmed');
    assert.equal(p.evaluation.suggestedStatus,'pending');
    assert.equal(p.evaluation.reliable,false);
    assert.equal(p.evaluation.observationConflict,true);
    assert.ok(p.evaluation.frozenAt);
    assert.match(p.evaluation.reason,/冲突/);
  };
  rows.push({...original, snapshotId:'late', reads:3});
  check();
  rows.push({snapshotId:'closer', capturedAt:at(25), reads:15});
  check(); // 更近的样本不能遮住原始时刻的冲突。
  rows.splice(2);
  rows[0] = {...original,reads:3};
  check();
  rows[0] = {...original,capturedAt:at(24.7)};
  check();
  rows[0] = original;
  assert.deepEqual(open().getMemory().predictionSummary.metrics,before);
  assert.deepEqual(open({ listSnapshots:()=>{throw Error('临时不可用');} }).getMemory().predictionSummary.metrics,before);
  assert.equal(counts(s)[2],2);
});

test('生效中的策略遇到同刻冲突停止推荐，保留作者决定，消除冲突后恢复', t => {
  const { s, state, pair, sync, open } = setup(t);
  const topic = '企业应用';
  const [h] = s.saveHypotheses([framework]);
  for (const id of ['a','b']) {
    state.clock += 180; pair(id,topic,[18,18,18,9,9,9]); sync(); s.saveLatestAnalysis(id);
  }
  const rule = s.addStandingRule({text:'先交代企业应用的时间线', source:'repeated', hypothesisId:h.id, topic});
  s.updateStandingRule(rule.id,{status:'active'});
  const preference = s.addStandingRule({text:'标题使用中文标点'});
  const check = expected => {
    const m = open().getMemory({topic});
    const strategy = m.standingRules.find(r => r.id === rule.id);
    assert.equal(strategy.decisionStatus,'active');
    assert.equal(strategy.applicable,expected);
    assert.equal(m.standingRules.find(r => r.id === preference.id).applicable,true);
    assert.equal(m.aiSuggestions.suggestedSupported,Number(expected));
    assert.equal(m.advice.suggestions.length,Number(expected));
    assert.equal(m.hypotheses[0].track.repeated,expected);
    assert.equal(m.reviews.length,2);
  };
  check(true);
  const rows = state.samples.get('b-0');
  rows.push({...rows[0], reads:3});
  check(false);
  rows.pop();
  check(true);
});

test('批量查询失败按篇回退，两次都失败不补累计、不自动登记、不冻结，恢复后只记一次', t => {
  const { s,state,add,open,sync } = setup(t);
  const [p] = s.savePredictions([{claim:'本篇 24h 阅读高于基准 7'}]);
  state.clock=3;
  for (let i=0;i<4;i++) add(String(i),2,12);
  sync(); s.savePredictions([{id:p.id,targetArticleId:'0'}]);
  state.clock=80;
  const fail = () => { throw new Error('采集失败'); };
  const broken = open({listSnapshotsBatch:fail,listSnapshots:fail});
  const m = broken.getMemory();
  assert.equal(m.cohorts.coverage.unknown,4);
  assert.equal(m.cohorts.coverage.totalFallback,0);
  assert.equal(m.predictionSummary.metrics.verified,0);
  assert.match(m.predictions[0].evaluation.reason,/读取快照失败/);
  assert.match(broken.articleProfile('0').issues['72h'],/失败/);
  assert.throws(() => broken.savePredictions([{claim:'下篇 72h 阅读高于基准'}]),/读取失败/);
  const calls = [];
  const recovered = open({listSnapshotsBatch:fail,listSnapshots:(id,{windows}) => {
    calls.push([id,windows]); return state.samples.get(id);
  }}).getMemory();
  assert.equal(calls.length,4);
  assert.ok(calls.every(([id,windows]) => windows.length===2 && windows.every(w=>w.id===id)));
  assert.equal(recovered.cohorts.truncated,false);
  assert.equal(recovered.predictionSummary.metrics.hits,1);
  assert.equal(s.getMemory().predictionSummary.metrics.hits,1);
  assert.equal(counts(s)[2],1);
});

for (const basis of ['24h','72h']) test(`${basis} 冲突只影响该时点，另一时点可以登记、比较和回放`, t => {
  const { s, state, pair, sync } = setup(t);
  const other = basis === '24h' ? '72h' : '24h';
  s.saveHypotheses([basis,other].map(key => ({...framework,claim:`${framework.claim}（${key}）`,basis:key})));
  pair('a','企业应用',[20,20,20,10,10,10],-100); sync();
  const rows = state.samples.get('a-0');
  rows.push({...rows[basis==='24h'?0:1], reads:123});
  assert.throws(() => s.savePredictions([{claim:`本篇 ${basis} 阅读高于基准`}]),/冲突/);
  const [p] = s.savePredictions([{claim:`本篇 ${other} 阅读高于基准`}]);
  assert.equal(p.baselineReads,15);
  for (const key of [other,basis]) {
    s.saveLatestAnalysis(`观察 ${key}`,{basis:key});
    const m=s.getMemory({basis:key});
    assert.equal(m.cohorts.truncated,key===basis);
    assert.equal(m.cohorts.incompleteList,false);
    assert.deepEqual(m.cohorts.incompleteBases,[basis,'total']);
    assert.equal(m.skippedRecords.reviews,0);
    assert.equal(m.reviewComparison.changed,false);
    assert.equal(m.hypotheses.find(h => h.basis===other).track.activeSupport,1);
    assert.equal(m.hypotheses.find(h => h.basis===basis).track.activeSupport,0);
    assert.deepEqual(s.review(m.reviews[0].id).evidence.filter(e=>e.verdict==='supported').map(e=>e.basis),[other]);
  }
});

test('非法规则不参与写作，更新相邻作者偏好时不覆盖原始数据', t => {
  const { s, open } = setup(t);
  const valid = s.addStandingRule({ text:'开头注明发布者' });
  const bad = [{ id:'dup' },{ id:'dup' },{ id:' ' },{ source:'broken' },{ status:'adopted' },
    { preference:'false' },{ evidence:[] },{ evidence:{ hypothesisId:{} } },{ evidence:{ rounds:'错误' } }]
    .map((patch, i) => ({ ...valid, id:`bad${i}`, ...patch }));
  saveFile(s,'standing-rules.json',{ rules:[...bad,valid] });
  assert.equal(open().getMemory().skippedRecords.rules, bad.length);
  s.updateStandingRule(valid.id,{ text:'先写发布机构与日期' });
  const m = open().getMemory();
  assert.deepEqual(m.advice.preferences,['先写发布机构与日期']);
  assert.deepEqual(readFile(s,'standing-rules.json').rules.slice(1),bad);
  for (const patch of [{ text:{} },{ source:'auto' },{ sourceNote:[] },{ days:30 }]) {
    assert.throws(() => s.addStandingRule({ text:'按文中数据绘制对照表', ...patch }));
  }
});

test('同时保存两个时点时，非主时点的读数篡改和嵌套字段错误都不能进入历史证据', t => {
  const { s, open, pair, sync } = setup(t);
  pair('a','企业应用',[18,18,18,9,9,9],-100); sync();
  s.saveHypotheses([framework]);
  s.saveLatestAnalysis('有效记录');
  s.saveLatestAnalysis('双时点复盘',{basis:'72h', points:['《一篇文章》「这意味着什么」补上具体影响']});
  const id = s.getMemory().reviews[0].id;
  const original = s.review(id);
  assert.ok(!original.invalid);
  assert.equal(original.snapshot.basis,'72h');
  assert.equal(original.evidence[0].basis,'24h');
  for (const mutate of [
    r => { r.samples['24h'][0].reads++; }, r => { r.samples['24h'][0].title = {}; },
    r => { r.samples['72h'][0].tags.topic = []; }, r => { r.snapshot.baseline++; }, r => { r.snapshot.at = 'bad'; },
    r => { r.wording.items[0].articleId = {}; }, r => { r.evidence[0].articleIds = 'a'; },
    r => { r.evidence[0].readings[0].label = {}; }, r => { r.evidence[0].lift = []; },
  ]) {
    const r = structuredClone(original);
    mutate(r);
    withHistory(s, db => db.prepare('UPDATE reviews SET samples=?,snapshot=?,wording=?,evidence=? WHERE id=?')
      .run(...[r.samples,r.snapshot,r.wording,r.evidence].map(v => JSON.stringify(v)), id));
    const m = open().getMemory();
    assert.equal(m.skippedRecords.reviews,1);
    assert.equal(m.reviews[1].invalid,false);
    assert.equal(m.hypotheses[0].track.support,1);
    assert.equal(m.reviewComparison.previous,null);
  }
});

test('损坏的上下文仅恢复正文对应的唯一快照，不能串用其他编号、同文不同范围的版本', t => {
  const { s, pair, sync, open } = setup(t);
  pair('a','企业应用',[18,18,18,9,9,9],-100); sync();
  const path = 'latest-analysis-context.json';
  s.saveLatestAnalysis('第一轮');
  const first = readFile(s,path);
  s.saveLatestAnalysis('单独核验',{ days:30, basis:'72h' });
  const context = readFile(s,path);
  for (const value of ['{', 'null', JSON.stringify({ ...context, snapshot:{ ...context.snapshot, count:{} } })]) {
    writeFileSync(join(s.root(),path),value);
    const memory = open().getMemory();
    assert.equal(memory.reviewComparison.previous.days,30);
    assert.equal(memory.reviewComparison.previous.basis,'72h');
    assert.equal(memory.skippedRecords.context,1);
    assert.equal(readFileSync(join(s.root(),path),'utf8'),value);
  }
  saveFile(s,path,{ ...context, reviewId:first.reviewId });
  assert.equal(open().getMemory().reviewComparison.previous,null);
  s.saveLatestAnalysis('单独核验',{ newReview:true, days:7, basis:'24h' });
  assert.equal(open().getMemory().skippedRecords.context,0);
  writeFileSync(join(s.root(),path),'{');
  assert.equal(open().getMemory().reviewComparison.previous,null);
});

test('异常的采集字段、历史文章和预测操作不传给界面', t => {
  const { s, state, add, sync, open } = setup(t);
  const [p] = s.savePredictions([{claim:'本篇 24h 阅读高于基准 9'}]);
  add('a',-35,10); add('b',-36,13); sync();
  const invalid = [{ capturedAt:[at(-11)],reads:10 }, { capturedAt:at(-11),reads:20,snapshotId:{} }];
  assert.equal(matchSnapshot(invalid,at(-35),'24h',start),null);
  // 最近一批文章会再次写入历史，先让两篇文章退出近作，再模拟归档损坏。
  state.clock += 180;
  state.cards = [];
  add('new',150,15); sync();
  withHistory(s, db => {
    db.prepare('UPDATE articles SET data=? WHERE id=?').run(JSON.stringify({id:'a',note:{}}),'a');
    db.prepare('UPDATE changes SET data=? WHERE target=?').run(JSON.stringify({id:p.id,actor:'human',status:'pending',reason:{}}),p.id);
  });
  assert.ok(open().predictionChanges(p.id)[0].invalid);
  assert.equal(open().articleProfile('b').article.id,'b');
  assert.equal(open().articleProfile('a'),null);
});

test('近作只展示 50 篇，验证窗口保留 60 篇及尾部备注，达到 200 篇时提示限制', t => {
  const { s, state, add, sync, open } = setup(t);
  for (let i = 0; i < 60; i++) add(`a${i}`,-120+i,10,`选题:企业应用；记录${i}`);
  sync();
  state.cards.forEach(c => { delete c.note; });
  open().refreshPublishedFromLive();
  for (const days of [7,30,90]) {
    const m = open().getMemory({ days, basis:'24h' });
    assert.equal(m.publishedRecent.items.length,50);
    assert.equal(m.cohorts.samples.length,60);
    assert.equal(m.cohorts.truncated,false);
    assert.ok(m.cohorts.samples.every(row => row.tags.topic === '企业应用'));
    assert.equal(open().articleProfile('a0').article.note,'选题:企业应用；记录0');
  }
  for (let i = 60; i < 202; i++) add(`a${i}`,-50,10);
  const { cohorts } = s.getMemory({days:30});
  assert.equal(cohorts.samples.length,200);
  assert.equal(cohorts.limitReached,true);
  assert.equal(cohorts.truncated,true);
});

test('离线只按已有天数验证，缩小范围剔除过期篇目，主动提示覆盖不足', t => {
  const { s, add, sync, open, state } = setup(t);
  add('old',-260,5); add('new',-40,9); sync();
  const read = days => open({ listPublished:undefined }).getMemory({ days }).cohorts;
  for (const days of [30,90]) {
    const m = read(days);
    assert.equal(m.days,7);
    assert.equal(m.requestedDays,days);
    assert.equal(m.truncated,true);
  }
  s.savePublishedRecent({ days:30, items:state.cards });
  assert.equal(read(30).basisCount,2);
  assert.deepEqual(read(7).samples.map(r => r.id),['new']);
});

test('达到 200 篇有准确总数时正常比较，总数缺失、矛盾或文章重复时报告覆盖不足', t => {
  const { state,add,open }=setup(t);
  for (let i=0;i<200;i++) add(`a${i}`,-38,10);
  const read = total => open({listPublished:()=>({items:state.cards,total})}).getMemory({basis:'24h'});
  for (const [total,limit,truncated] of [[200,false,false],[201,true,true],[undefined,true,true],[199,false,true],['200',true,true]]) {
    const m=read(total);
    assert.equal(m.cohorts.basisCount,200);
    assert.equal(m.cohorts.truncated,truncated);
    assert.equal(m.cohorts.limitReached,limit);
  }
  state.cards.splice(0,2,state.cards[2]);
  const m=read(199);
  assert.equal(m.cohorts.limitReached,false);
  assert.equal(m.cohorts.basisCount,197);
  assert.equal(m.skippedRecords.published,2);
  assert.equal(m.cohorts.truncated,true);
});

test('取样不完整时暂停数据策略与自动基准，允许手工基准和偏好，恢复后不将残缺复盘计入支持轮次', t => {
  const { s,state,pair,sync,open }=setup(t);
  const [h]=s.saveHypotheses([framework]);
  const topic='企业应用';
  for (const id of ['a','b']) {
    state.clock+=180; pair(id,topic,[18,18,18,9,9,9]); sync(); s.saveLatestAnalysis(id);
  }
  const rule=s.addStandingRule({text:'采用时间线框架',source:'repeated',hypothesisId:h.id,topic});
  const partial=open({listPublished:()=>({items:state.cards,total:state.cards.length+1})});
  assert.throws(()=>partial.updateStandingRule(rule.id,{status:'active'}),/取样不完整/);
  s.updateStandingRule(rule.id,{status:'active'});
  const offline=open({listPublished:undefined});
  const scoped=offline.getMemory({days:90,topic});
  assert.equal(scoped.cohorts.truncated,true);
  assert.equal(scoped.standingRules[0].applicable,true);
  state.clock+=180; pair('c',topic,[18,18,18,9,9,9]); sync();
  const claim='本篇 24h 阅读高于基准';
  assert.throws(()=>partial.savePredictions([{claim}]),/取样不完整/);
  partial.savePredictions([{claim,baselineReads:8}]);
  partial.addStandingRule({text:'标题不添加感叹号'});
  partial.saveLatestAnalysis('缺一篇');
  const m=partial.getMemory({topic});
  assert.equal(m.predictions[0].baselineSource,'manual');
  assert.equal(m.advice.suggestions.length,0);
  assert.deepEqual(m.advice.preferences,['标题不添加感叹号']);
  assert.equal(m.standingRules.find(r=>r.id===rule.id).applicable,false);
  assert.equal(m.aiSuggestions.suggestedCount,0);
  const recovered=open().getMemory({topic});
  assert.equal(recovered.hypotheses[0].track.activeSupport,2);
  assert.equal(recovered.standingRules.find(r=>r.id===rule.id).applicable,true);
  assert.equal(recovered.skippedRecords.reviews,0);
});

test('离线按上海自然日筛选，局部改备注保留原始日期、读数和未改文章', t=>{
  const {open}=setup(t);
  const offline=()=>open({listPublished:undefined});
  const items=[-152,-152.1,0,0.1,null].map((time,i)=>({id:String(i),title:`记录 ${i}`,reads:i+1,publishedAt:time==null?null:at(time)}));
  offline().savePublishedRecent({items,days:7});
  offline().savePublishedRecent({items:[{id:'0',note:'选题:企业应用'}]});
  const m=offline().getMemory();
  assert.deepEqual(m.publishedRecent.items.map(r=>r.id),['0','2','4']);
  assert.equal(m.publishedRecent.items[0].reads,1);
  assert.equal(m.publishedRecent.items[0].publishedAt,at(-152));
  assert.equal(m.publishedRecent.items[0].note,'选题:企业应用');
  assert.equal(m.cohorts.windows['24h'].due,1);
});

test('标题和编号指向同一篇时近作备注只更新一次，离线不会复制文章或丢失原始读数', t => {
  const { s, add, open, sync } = setup(t);
  const title = '本周订阅变化';
  add('story',-26,5,'旧备注',title); sync();
  const update = {title,note:'选题:企业应用'};
  const live = s.savePublishedRecent({fromLive:true,items:[update]});
  assert.equal(live.items[0].note,update.note);
  assert.throws(() => s.savePublishedRecent({items:[{title:'没有发表的文章',note:'不应保存'}]}),/没有找到/);
  const offline = open({listPublished:undefined});
  const next = offline.savePublishedRecent({items:[{title,note:'新备注'}]});
  assert.deepEqual(next.items,[{...live.items[0],note:'新备注'}]);
  for (const store of [s,offline]) {
    const before = filesOf(store);
    for (const batch of [[update,{id:'story',note:''}],[{id:'story',note:''},update]]) {
      assert.throws(()=>store.savePublishedRecent({items:batch}),/重复/);
      assert.deepEqual(filesOf(store),before);
    }
  }
  add('another',-28,6,'','本周订阅变化');
  assert.throws(()=>s.savePublishedRecent({items:[update]}),/编号/);
  s.savePublishedRecent({items:[{id:'another',note:'另一篇'}]});
  const rows = open().getMemory().publishedRecent.items;
  assert.equal(rows.find(r=>r.id==='story').note,'新备注');
  assert.equal(rows.find(r=>r.id==='another').note,'另一篇');
});

test('旧近作补齐编号保留标题下的读数和备注，明确清空时不从历史重新取回', t => {
  const { open } = setup(t);
  const offline = open({listPublished:undefined});
  const title = '只有标题的近作';
  offline.savePublishedRecent({items:[{title,reads:52,publishedAt:at(-26),note:'原有备注'}]});
  const saved = offline.savePublishedRecent({items:[{id:'story',title}]}).items;
  assert.equal(saved.length,1);
  assert.deepEqual([saved[0].id,saved[0].reads,saved[0].note],['story',52,'原有备注']);
  offline.savePublishedRecent({items:[{title,note:''}]});
  assert.equal(offline.getMemory().publishedRecent.items[0].note,'');
});

test('只有标题的手工标签按唯一文章编号接续，跨字段补标、撤回和重启不覆盖或复活旧值', t => {
  const { s, add, open, sync } = setup(t);
  const title = '模型的订阅配额';
  s.saveArticleFeatures([{title,topic:'企业应用',opening:'具体冲突'}]);
  add('story',-26,56,'选题:工具更新',title); sync();
  s.saveArticleFeatures([{id:'story',topic:'模型发布',angle:'教程方法'}],'agent');
  const first = open().getMemory().features[0];
  assert.equal(first.topic,'企业应用');
  assert.equal(first.sources.topic,'manual');
  assert.equal(first.angle,'教程方法');
  assert.equal(first.sources.angle,'agent');
  assert.equal(readFile(s,'article-features.json').items.length,1);
  s.saveArticleFeatures([{title,topic:null}]);
  assert.equal(open().getMemory().features[0].topic,'工具更新');
  s.saveArticleFeatures([{id:'story',opening:null,angle:null}]);
  assert.deepEqual(open().getMemory().features[0].overriddenFields,[]);
  assert.deepEqual(readFile(s,'article-features.json').items,[]);
});

test('旧库标题与编号两行按字段合并，重复目标和同名稿拒绝按标题猜测', t => {
  const { s, add, sync, open } = setup(t);
  const title = '产品价格变化';
  add('a',-26,65,'选题:工具更新',title); sync();
  saveFile(s,'article-features.json',{items:[{id:'a',angle:'权限边界',topic:'模型发布',sources:{topic:'agent'}},
    {title,topic:'企业应用',opening:'具体冲突'}]});
  const first = open().getMemory().features[0];
  assert.equal(first.topic,'企业应用');
  assert.equal(first.angle,'权限边界');
  assert.equal(first.opening,'冲突开场');
  const prior = filesOf(s);
  for (const batch of [[{id:'a',angle:null},{title,opening:null}],[{title,opening:null},{id:'a',angle:null}]]) {
    assert.throws(() => s.saveArticleFeatures(batch),/重复/);
    assert.deepEqual(filesOf(s),prior);
  }
  s.saveArticleFeatures([{id:'a',title,angle:null}]);
  assert.equal(readFile(s,'article-features.json').items.length,1);
  add('b',-28,68,'选题:工具更新',title); sync();
  assert.throws(() => s.saveArticleFeatures([{title,topic:'办公集成'}]),/编号/);
  s.saveArticleFeatures([{id:'b',title,topic:'办公集成'}]);
  const byId = new Map(open().getMemory().features.map(f=>[f.id,f]));
  assert.equal(byId.get('a').topic,'企业应用');
  assert.equal(byId.get('b').opening || '', '');
  assert.equal(byId.get('b').topic,'办公集成');
});

test('旧标签不随时间窗口漂移到另一篇同名文章，单篇详情与分组读法一致', t => {
  const { s, add, sync, open, state } = setup(t);
  const title = '同名的订阅调整';
  add('past',-24,23,'选题:模型发布',title); sync();
  saveFile(s,'article-features.json',{items:[{title,topic:'企业应用'}]});
  assert.equal(s.getMemory().features[0].topic,'企业应用');
  state.clock=24*120;
  add('now',state.clock-25,32,'选题:工具更新',title); sync();
  const current = open({listPublishedTitles:()=>state.cards});
  for (const days of [7,30,90]) assert.equal(current.getMemory({days}).features[0].topic,'工具更新');
  assert.equal(current.articleProfile('past').features.topic,'模型发布');
  assert.throws(() => current.saveArticleFeatures([{title,angle:'权限边界'}]),/编号/);
  current.saveArticleFeatures([{id:'now',title,angle:'教程方法'}]);
  assert.equal(current.getMemory().features[0].topic,'工具更新');
  assert.equal(current.getMemory().features[0].angle,'教程方法');
});

test('异常行占用的编号不接受假成功写入，自动刷新也不能把新行与异常原文写成重复记录', t => {
  const { s, add, sync } = setup(t);
  add('b',-28,23,'','最近一篇'); add('a',-26,51,'','另一篇'); sync();
  saveFile(s,'article-features.json',{items:[{id:'b',topic:{}}]});
  const old = readFile(s,'published-recent.json');
  old.items.find(item=>item.id==='b').reads=-1;
  saveFile(s,'published-recent.json',old);
  const before = filesOf(s);
  assert.throws(() => s.saveArticleFeatures([{id:'a',angle:'权限边界'},{id:'b',topic:'企业应用'}]),/冲突|异常/);
  assert.throws(() => s.savePublishedRecent({items:[{id:'b',note:'补充'}]}),/冲突|异常/);
  assert.deepEqual(filesOf(s),before);
  assert.equal(s.refreshPublishedFromLive().truncated,true);
  s.savePublishedRecent({items:[{id:'a',note:'已更正'}]});
  const after = readFile(s,'published-recent.json').items;
  assert.deepEqual(after.filter(item=>item.id==='b'),old.items.filter(item=>item.id==='b'));
  assert.equal(after.find(item=>item.id==='a').note,'已更正');
});

test('近作、特征和决策混入异常行，重启后仍能纠正其他文章并保留异常原文', t => {
  const { s, open, add, sync, state } = setup(t);
  add('a',-30,5,'原有备注'); sync();
  const broken = { 'published-recent.json':['items',[{id:'b',reads:-1},null]],
    'article-features.json':['items',[{id:'b',topic:{}}]], 'decisions.json':['decisions',[{id:'broken',actor:'unknown'}]] };
  for (const [path,[key,bad]] of Object.entries(broken)) {
    const rows = path === 'published-recent.json' ? readFile(s,path)[key] : [];
    saveFile(s,path,{ [key]:[...rows,...bad] });
  }
  state.cards.push(null);
  s.savePublishedRecent({items:[{id:'a',reads:20}]});
  s.saveArticleFeatures([{id:'a',topic:'工具更新'}]);
  s.addStandingRule({text:'按发布日期整理时间线',source:'repeated'});
  const m = open().getMemory();
  assert.equal(m.skippedRecords.features,1);
  assert.equal(m.skippedRecords.decisions,1);
  assert.equal(m.skippedRecords.published,3);
  assert.equal(m.features[0].topic,'工具更新');
  assert.equal(m.features[0].note,'原有备注');
  for (const [path,[key,bad]] of Object.entries(broken)) assert.deepEqual(readFile(s,path)[key].slice(-bad.length),bad);
  assert.throws(() => s.savePublishedRecent({ items:[{id:'bad', reads:-1}] }));
  assert.throws(() => s.saveArticleFeatures([{id:'a',topic:{}}]));
});

test('复盘参数无效时不更新任何假设、复盘或日志', t => {
  const { s, open } = setup(t);
  const [h] = s.saveHypotheses([framework]);
  const input = { latestAnalysis:'有新进展', points:[], hypotheses:[{id:h.id,status:'supported'}] };
  for (const patch of [{ latestAnalysis:{} },{ points:[{}] },{ points:[1] },{ logEntry:[] },{ apply:{} },{ topic:{} },
    { basis:'total' },{ days:14 },{ days:[30] }, { hypotheses:[{id:[h.id],status:'supported'}] }]) {
    assert.throws(() => s.saveAnalysisBundle({...input,...patch}));
  }
  assert.throws(() => s.saveLatestAnalysis({}));
  assert.throws(() => s.appendEvolutionLog({}));
  const next = open().getMemory();
  assert.equal(next.hypotheses[0].status,'pending');
  assert.equal(next.reviews.length,0);
  assert.equal(next.latestAnalysis,'');
  assert.equal(next.evolutionLog,'');
});
