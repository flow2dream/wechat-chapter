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
 * Cumulative totals swing when the covered article set changes.
 * Break the polyline so a coverage swap does not read as a real crash.
 */
export function isCoverageBreak(previous, next) {
  if (!previous || !next) return false;
  const prevValue = Number(previous.value) || 0;
  const nextValue = Number(next.value) || 0;
  const prevCoverage = Number(previous.coverage) || 0;
  const nextCoverage = Number(next.coverage) || 0;
  if (prevCoverage === nextCoverage) return false;
  if (prevValue <= 0 || nextValue <= 0) return prevCoverage !== nextCoverage;
  const ratio = Math.min(prevValue, nextValue) / Math.max(prevValue, nextValue);
  return ratio < 0.45;
}

/** Split points into continuous segments; breaks become separate paths. */
export function splitTrendSegments(points) {
  if (!points.length) return [];
  const segments = [[points[0]]];
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1];
    const current = points[index];
    if (isCoverageBreak(previous, current)) segments.push([current]);
    else segments.at(-1).push(current);
  }
  return segments;
}
