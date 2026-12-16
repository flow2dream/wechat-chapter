import { randomUUID } from 'node:crypto';
import { publicationCutoff } from '../src/wechat-range.js';

export const weights = { heat:30, news:25, interest:15, timing:5, headline:25 };
const day = 86400000;
const fail = message => { throw Object.assign(new Error(message), { code:'INVALID_DRAFT' }); };
const text = (s,max) => typeof s === 'string' && s.trim() && s.trim().length <= max ? s.trim() : fail('文字为空或超过 ' + max + ' 字');
const timestamp = s => typeof s === 'string' && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/.test(s) ? Date.parse(s) : NaN;
const key = title => title.replace(/[\s#＃]+/g,'').toLowerCase();
function references(ids, rows, max) {
  if (!Array.isArray(ids) || ids.length > max || new Set(ids).size !== ids.length) fail('引用数量超限或重复');
  return ids.map(id => rows.find(r => r.id === id) || fail('引用已过期或不存在，请重新读取热点和近作'));
}

function safeLink(url) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch { return false; }
}

// 只保存本地 Agent 已观察到的证据，不请求外部链接，不从品牌名推断热度。
function localSignals(values = [], now) {
  if (!Array.isArray(values) || values.length > 8) fail('每个事件最多 8 条热点依据');
  return values.map(raw => {
    const platform = text(raw?.platform,50);
    const title = text(raw.title,180);
    const url = text(raw.url,1500);
    const at = timestamp(raw.observedAt);
    if (!safeLink(url) || !Number.isFinite(at) || at > now || now - at > day) fail('请提供最近一天的热点链接与真实观察时间');
    if (raw.rank != null && (!Number.isInteger(raw.rank) || raw.rank < 1)) fail('榜单名次从 1 开始，无排名请留空');
    const signal = { platform, title, url, observedAt:new Date(at).toISOString(), rank:raw.rank ?? null };
    if (raw.previousRank != null || raw.previousAt != null) {
      const prev = timestamp(raw.previousAt);
      if (!raw.rank || !Number.isInteger(raw.previousRank) || raw.previousRank < 1 || !(prev < at)) fail('趋势需要两次同平台同事件的有效排名和时间');
      Object.assign(signal, {previousAt:new Date(prev).toISOString(), previousRank:raw.previousRank, change:raw.previousRank-raw.rank});
    }
    return signal;
  });
}

// 同时固定本轮证据和编辑评分，缺失维度不补零。
export function shortlist(input, samples, now = Date.now()) {
  if (!Array.isArray(input?.items) || !input.items.length || input.items.length > 10) fail('请提供 1 至 10 个具体事件');
  const seen = new Set();
  return input.items.map(item => {
    const event = text(item?.event,180);
    const sourceTitle = text(item.sourceTitle,200);
    const sourceUrl = text(item.sourceUrl,1500);
    if (!safeLink(sourceUrl)) fail('需要可核对的新闻来源链接');
    const disclosed = item.disclosedAt == null ? null : timestamp(item.disclosedAt);
    if (disclosed != null && (!Number.isFinite(disclosed) || disclosed > now)) fail('请核对披露时间，后续进展填新事实的披露时间');
    if (!Array.isArray(item.titles) || !item.titles.length || item.titles.length > 5) fail('每个事件提供 1 至 5 个候选标题');
    const titles = item.titles.map(t => text(t,64));
    if (new Set(titles.map(key)).size !== titles.length) fail('候选标题重复');
    const matched = localSignals(item.signals,now);
    if (new Set(matched.map(h => key(h.platform))).size !== matched.length) fail('同一平台只保留最近一次观测，可另填前一次排名');
    for (const id of [key(event), ...new Set(matched.map(h => 'signal:' + key(h.title)))]) {
      if (seen.has(id)) fail('请合并同一事件及其备选标题');
      seen.add(id);
    }
    const similar = references(item.articleIds ?? [], samples, 8).map(({id,title,reads}) => ({id,title,reads}));
    const scores = {};
    for (const [field,max] of Object.entries(weights)) {
      const value = item.scores?.[field];
      if ((field === 'heat' && !matched.length) || (field === 'interest' && !similar.length) || (field === 'timing' && disclosed == null)) {
        scores[field] = null;
        continue;
      }
      if (!Number.isFinite(value) || value < 0 || value > max) fail(field + ' 评分需在 0 至 ' + max + ' 之间');
      scores[field] = value;
    }
    const values = Object.values(scores);
    const total = values.includes(null) ? null : Math.round(values.reduce((a,b) => a+b,0)*10)/10;
    return { id:randomUUID(), createdAt:new Date(now).toISOString(), event, sourceUrl, sourceTitle,
      disclosedAt:disclosed == null ? null : new Date(disclosed).toISOString(), titles, reason:text(item.reason,400), scores, total, similar,
      signals:matched };
  });
}

export function attachEditorial(task, input, candidates, now = Date.now()) {
  if (input.candidateId == null && input.forecastPair == null) return task;
  const candidate = candidates.find(c => c.id === input.candidateId);
  if (!candidate || now - Date.parse(candidate.createdAt) >= day) fail('选题不存在或已超过一天，请重新核实');
  const title = text(input.title,64);
  if (!candidate.titles.includes(title)) fail('投稿标题不在候选中，请重新确认选题和标题');
  const pair = input.forecastPair;
  let forecastPair = null;
  if (pair != null) {
    if (!candidate.signals.length || !task?.predictionIds?.includes(pair.predictionId) ||
        typeof pair.history !== 'boolean' || typeof pair.withHeat !== 'boolean') fail('双份预测需要真实热点、同稿 24h 预测 ID 和两个达标判断');
    forecastPair = { predictionId:pair.predictionId, history:pair.history, withHeat:pair.withHeat };
  }
  const base = task || { taskId:randomUUID(), originalTitle:title, predictionIds:[], hypothesisIds:[] };
  return { ...base, candidate, forecastPair, recordedAt:new Date(now).toISOString() };
}

export function readerInterests(samples, now = Date.now()) {
  return [7,14,30].map(days => {
    const cutoff = publicationCutoff(days,now);
    const rows = samples.filter(s => Date.parse(s.publishedAt) >= cutoff && Date.parse(s.publishedAt) <= now);
    const topics = new Map();
    for (const row of rows) {
      const topic = row.tags?.topic || '未分类';
      if (!topics.has(topic)) topics.set(topic, []);
      topics.get(topic).push(row);
    }
    return { days, count:rows.length, groups:[...topics].map(([topic,items]) => {
      items.sort((a,b) => b.reads - a.reads);
      const n = items.length;
      return { topic, count:n, median:(items[Math.floor(n/2)].reads + items[Math.floor((n-1)/2)].reads)/2,
        examples:(n > 1 ? [items[0],items[n-1]] : [items[0]]).map(({id,title,reads}) => ({id,title,reads})) };
    }).sort((a,b) => b.count-a.count) };
  });
}

export function editorialHistory(tasks, predictions, observations) {
  const byId = new Map(predictions.map(p => [p.id,p]));
  const summary = { registered:0, scored:0, different:0, historyWins:0, heatWins:0, bothCorrect:0 };
  const articles = [];
  for (const s of tasks) {
    const e = s.evolution;
    if (!e?.originalTitle) continue;
    const { candidate, forecastPair:pair } = e;
    const linked = (Array.isArray(e.predictionIds) ? e.predictionIds : []).map(id => byId.get(id)).filter(p => p?.submission?.id === s.id && !p.evaluation.invalidBinding);
    const bound = linked.find(p => p.targetArticleId);
    const p = pair ? linked.find(p => p.id === pair.predictionId) : bound || linked[0];
    const item = s.status === 'uploaded' && bound ? observations.get(bound.targetArticleId)?.item : null;
    const ev = p?.evaluation;
    let verdict = null;
    if (pair) {
      summary.registered++;
      // 标题变化或登记时间不清只排除这组对照，保留普通预测。
      if (item && item.title === e.originalTitle && s.article?.title === e.originalTitle && !e.titleEdits?.length && Date.parse(e.recordedAt) <= Date.parse(item.publishedAt)
          && p?.targetArticleId === item.id && p.basis === '24h' && ev.frozenAt && ev.reliable && ['confirmed','missed'].includes(ev.suggestedStatus)) {
        summary.scored++;
        const actual = ev.suggestedStatus === 'confirmed';
        if (pair.history !== pair.withHeat) {
          summary.different++;
          if (pair.history === actual) { summary.historyWins++; verdict = '仅历史判断正确'; }
          else { summary.heatWins++; verdict = '仅结合热度判断正确'; }
        } else if (pair.history === actual) { summary.bothCorrect++; verdict = '均正确'; }
        else verdict = '均未命中';
      } else verdict = item && (item.title !== e.originalTitle || s.article?.title !== e.originalTitle || e.titleEdits?.length) ? '标题变化，不计入对照' : '待核实或缺少有效成绩';
    }
    const results = linked.filter(r => item && r.targetArticleId === item.id && r.evaluation.reliable && r.evaluation.frozenAt)
      .map(r => ({ basis:r.basis, reads:r.evaluation.actualReads }));
    articles.push({ id:s.id, status:s.status, originalTitle:e.originalTitle, editedTitle:s.article?.title,
      edits:e.titleEdits || [], publishedTitle:item?.title, publishedAt:item?.publishedAt, articleId:item?.id,
      candidate, pair, verdict, threshold:ev?.threshold, direction:ev?.direction, results,
      recordedAt:e.recordedAt });
  }
  return { articles:articles.slice(0,100), summary };
}
