import test from 'node:test';
import assert from 'node:assert/strict';
import { isCoverageBreak, niceScale, niceStep, splitTrendSegments } from './wechat-chart.js';

test('niceStep snaps to 1-2-5 decades', () => {
  assert.equal(niceStep(300), 500);
  assert.equal(niceStep(1200), 2000);
  assert.equal(niceStep(40), 50);
});

test('niceScale yields round ticks instead of awkward thirds', () => {
  const scale = niceScale(0, 3047, 4);
  assert.ok(scale.ticks.every(value => Number.isInteger(value) || value % 1 === 0 || Number.isFinite(value)));
  assert.ok(scale.ticks.at(-1) >= 3047);
  assert.ok(scale.ticks.every(value => value % scale.step === 0 || Math.abs(value % scale.step) < 1e-9));
  assert.ok(!scale.ticks.includes(1016));
});

test('niceScale honors minSpan for nearly flat series', () => {
  const scale = niceScale(0, 60, 4, { minSpan: 20 });
  assert.ok(scale.yMax - scale.yMin >= 20);
  assert.ok(scale.yMax >= 60);
});

test('coverage break detects article-set swaps that crash the total', () => {
  assert.equal(isCoverageBreak({ value: 2500, coverage: 3 }, { value: 63, coverage: 10 }), true);
  assert.equal(isCoverageBreak({ value: 100, coverage: 5 }, { value: 110, coverage: 5 }), false);
  assert.equal(isCoverageBreak({ value: 100, coverage: 5 }, { value: 120, coverage: 6 }), false);
});

test('coverage break ignores small coverage shifts and daily mode', () => {
  // 覆盖篇数只变 1 篇（5→6，约 17%）不算大幅变化。
  assert.equal(isCoverageBreak({ value: 900, coverage: 5 }, { value: 100, coverage: 6 }), false);
  // 当天口径是真实日增量，覆盖变化不影响数值，不应断线。
  assert.equal(isCoverageBreak({ value: 10, coverage: 1 }, { value: 2, coverage: 2 }, 'daily'), false);
});

test('splitTrendSegments opens a new path after a coverage break', () => {
  const points = [
    { day: '2026-12-01', value: 2500, coverage: 3 },
    { day: '2026-12-02', value: 2520, coverage: 3 },
    { day: '2026-12-03', value: 2550, coverage: 3 },
    { day: '2026-12-04', value: 63, coverage: 10 },
  ];
  const segments = splitTrendSegments(points);
  assert.equal(segments.length, 2);
  assert.deepEqual(segments[0].map(point => point.day), ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.deepEqual(segments[1].map(point => point.day), ['2026-12-04']);
});
