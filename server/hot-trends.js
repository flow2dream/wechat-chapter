/**
 * 热点趋势分析：基于历次选题研究抓取到的热点快照做对比。
 *
 * 设计：每次选题研究 setEvidence 收到热点列表时落一份快照（SQLite 表），
 * 趋势接口取最近两份快照对比，产出「新上榜 / 上升 / 下降 / 持续在榜」四组条目。
 * 热度值各平台量纲不同，只在同一平台内比较；名次缺失的条目只参与「在榜/新上榜」判断。
 */

const snapshotLimit = 40;
const titleKey = title => String(title ?? '').replace(/\s+/g, '').toLowerCase();

export function saveHotspotSnapshot({ store, hotspots, researchId = null, pluginId = null } = {}) {
  if (!Array.isArray(hotspots) || !hotspots.length) return null;
  // 没有可写存储时直接返回 null：快照没有被持久化，不该假装成功。
  if (typeof store?.saveHotspotSnapshot !== 'function') return null;
  const at = new Date().toISOString();
  const snapshot = {
    id: `hs-${at.replace(/[^0-9]/g, '')}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    researchId,
    pluginId,
    capturedAt: at,
    hotspots: hotspots.slice(0, 100).map(item => ({
      id: item.id, title: item.title, platform: item.platform ?? '',
      // Number(null) 是 0：RSS 条目没有名次，必须先判空再转换，否则会被当成第 0 名参与升降比较。
      rank: item.rank === null || item.rank === undefined || item.rank === '' ? null : (Number.isFinite(Number(item.rank)) ? Number(item.rank) : null),
      heat: String(item.heat ?? ''), url: item.url ?? '',
    })),
  };
  store?.saveHotspotSnapshot?.(snapshot);
  return snapshot;
}

function compareByPlatform(latest, previous) {
  const prevMap = new Map(previous.map(item => [titleKey(item.title), item]));
  const groups = { new: [], rising: [], falling: [], steady: [] };
  for (const item of latest) {
    const before = prevMap.get(titleKey(item.title));
    if (!before) { groups.new.push({ ...item, previousRank: null }); continue; }
    if (item.rank === null || before.rank === null) { groups.steady.push({ ...item, previousRank: before.rank }); continue; }
    if (item.rank < before.rank) groups.rising.push({ ...item, previousRank: before.rank, change: before.rank - item.rank });
    else if (item.rank > before.rank) groups.falling.push({ ...item, previousRank: before.rank, change: item.rank - before.rank });
    else groups.steady.push({ ...item, previousRank: before.rank });
  }
  return groups;
}

/**
 * 生成趋势报告。
 * @returns 最新两份快相的对比；不足两份时返回已有快照并注明无法对比。
 */
export function hotspotTrends(store) {
  const snapshots = store.hotspotSnapshots?.(snapshotLimit) ?? [];
  if (!snapshots.length) {
    return { snapshots: [], latest: null, previous: null, groups: null, note: '还没有热点快照；先在选题中心生成一次带热点抓取的选题，之后每次抓取都会留一份快照用于对比。' };
  }
  const latest = snapshots[0];
  const previous = snapshots[1] ?? null;
  if (!previous) {
    return { snapshots: snapshots.slice(0, 5), latest, previous: null, groups: null, note: `目前只有 ${snapshots.length} 份快照（${latest.capturedAt}），再生成一次选题即可对比趋势。` };
  }
  const groups = compareByPlatform(latest.hotspots, previous.hotspots);
  const summary = {
    newCount: groups.new.length,
    risingCount: groups.rising.length,
    fallingCount: groups.falling.length,
    steadyCount: groups.steady.length,
    latestAt: latest.capturedAt,
    previousAt: previous.capturedAt,
  };
  return {
    snapshots: snapshots.slice(0, 5),
    latest,
    previous,
    groups,
    summary,
    note: `对比 ${previous.capturedAt} 与 ${latest.capturedAt} 两次抓取：新上榜 ${summary.newCount}、上升 ${summary.risingCount}、下降 ${summary.fallingCount}、持平 ${summary.steadyCount}。`,
  };
}
