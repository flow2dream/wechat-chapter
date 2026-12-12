/** Round axis step so Y labels stay readable (1 / 2 / 5 × 10ⁿ). */
export function niceStep(rough) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(rough, 1e-9)));
  const fraction = rough / magnitude;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * magnitude;
}

/** Build inclusive nice ticks and expand the domain to tick edges. */
export function niceScale(rawMin, rawMax, count = 4, { minSpan = 0 } = {}) {
  const floor = Math.min(rawMin, rawMax);
  let ceil = Math.max(rawMin, rawMax, floor + 1);
  if (minSpan > 0 && ceil - floor < minSpan) ceil = floor + minSpan;
  const step = niceStep((ceil - floor) / Math.max(1, count - 1));
  const yMin = Math.floor(floor / step) * step;
  let yMax = Math.ceil(ceil / step) * step;
  if (yMax <= yMin) yMax = yMin + step;
  const ticks = [];
  for (let value = yMin; value <= yMax + step * 0.001; value += step) ticks.push(Number(value.toPrecision(12)));
  return { yMin, yMax, ticks, step };
}

/**
 * 累计口径下，覆盖文章集合变化会让总数跳变，需要断开折线，避免被读成真实暴跌。
 * 只按「覆盖篇数」的变化幅度判断（超过 20% 才断），不再叠加数值比值——
 * 否则真实的大涨大跌也会被误标成覆盖变化。
 * 当天口径不按覆盖率断开。日期缺口由 splitTrendSegments 单独处理。
 */
export function isCoverageBreak(previous, next, mode = 'cumulative') {
  if (!previous || !next) return false;
  if (mode !== 'cumulative') return false;
  const prevCoverage = Number(previous.coverage) || 0;
  const nextCoverage = Number(next.coverage) || 0;
  if (prevCoverage === nextCoverage) return false;
  if (prevCoverage <= 0 || nextCoverage <= 0) return true;
  const change = Math.abs(nextCoverage - prevCoverage) / Math.max(prevCoverage, nextCoverage);
  return change > 0.2;
}

/** Split points into continuous segments; breaks become separate paths. */
export function splitTrendSegments(points, mode = 'cumulative') {
  if (!points.length) return [];
  const segments = [[points[0]]];
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1];
    const current = points[index];
    if (isCoverageBreak(previous, current, mode) || (mode === 'daily' && Date.parse(current.day) - Date.parse(previous.day) > 86_400_000)) segments.push([current]);
    else segments.at(-1).push(current);
  }
  return segments;
}
