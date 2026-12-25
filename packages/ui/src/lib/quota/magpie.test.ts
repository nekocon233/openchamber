import { expect, test } from 'bun:test';
import { isHiddenMagpieWorkStatusWindow, magpieDisplayPercent, magpiePaceCycle, magpieQuotaComparison, magpieQuotaPaceDeadlines, magpieReferenceLeft, magpieWorkStatusPaceCycle, magpieWorkStatusTrend } from './magpie';

test('preserves small signed pace differences and exact equality', () => {
  const start = Date.parse('2026-11-21T10:00:00Z');
  const reset = start + 5 * 60 * 60_000;
  const at = start + (78 * 60 + 27) * 1_000;
  const pace = (left: number) => magpieQuotaComparison({ start, reset }, left, at)?.difference;
  expect(pace(73.84)).toBe(0.01);
  expect(pace(73.85)).toBe(0);
  expect(pace(73.86)).toBe(-0.01);
});

test('a fixed quota reading crosses even pace as time advances and expires at reset', () => {
  const start = Date.parse('2026-11-21T10:00:00Z');
  const day = 24 * 60 * 60_000;
  const reset = start + 7 * day;
  const at = start + day;
  const evenAt = start + 3.5 * day;
  const cycle = { start, reset };
  expect(magpieQuotaComparison(cycle, 50, at)?.difference).toBeGreaterThan(0);
  expect(magpieQuotaComparison(cycle, 50, start - day)).toEqual({ referenceLeft: 100, difference: 50 });
  expect(magpieQuotaComparison(cycle, 50, evenAt)).toEqual({ referenceLeft: 50, difference: 0 });
  expect(magpieQuotaComparison(cycle, 50, evenAt + 1)?.difference).toBeLessThan(0);
  expect(magpieQuotaComparison(cycle, 50, start + 5.25 * day)).toEqual({ referenceLeft: 25, difference: -25 });
  expect(magpieQuotaComparison(cycle, 50, reset)).toBeNull();
  expect(magpieQuotaPaceDeadlines(cycle, 50)).toEqual([evenAt, Math.floor(evenAt) + 1, reset]);
  expect(magpieQuotaPaceDeadlines(cycle, 0)).toEqual([reset]);
  expect(magpieQuotaComparison(null, 50, at)).toBeNull();
  expect(magpieQuotaPaceDeadlines(null, 50)).toEqual([]);
});

test('the pace cycle is the window length before its reset, read from the window and not from history', () => {
  const reset = Date.parse('2026-12-17T12:00:00Z');
  const week = 7 * 24 * 60 * 60_000;
  for (const name of ['7 days', '7 days · Fable', 'Claude & GPT · 7 days', '7d', '7 天']) {
    expect(magpiePaceCycle(name, { windowSeconds: null, resetAt: reset })).toEqual({ start: reset - week, reset });
  }
  expect(magpiePaceCycle('Gemini · 5 hours', { windowSeconds: null, resetAt: reset })).toEqual({ start: reset - 5 * 60 * 60_000, reset });
  expect(magpiePaceCycle('Session limit', { windowSeconds: 18_000, resetAt: reset })).toEqual({ start: reset - 18_000_000, reset });
  expect(magpiePaceCycle('7 days', { windowSeconds: null, resetAt: null })).toBeNull();
  expect(magpiePaceCycle('Monthly credits', { windowSeconds: null, resetAt: reset })).toBeNull();
  expect(magpiePaceCycle('Weekly', { windowSeconds: null, resetAt: reset })).toEqual({ start: reset - week, reset });
  expect(magpiePaceCycle('Daily', { windowSeconds: null, resetAt: reset })).toEqual({ start: reset - week / 7, reset });
  // A month names no length; the recorded cycle supplies one, ending at this reading's reset.
  const month = 30 * 24 * 60 * 60_000;
  const recorded = { cycle: { start: reset - month - 5_000, reset: reset - 5_000 }, points: [], matchesSnapshot: false };
  expect(magpiePaceCycle('Month', { windowSeconds: null, resetAt: reset, magpieTrend: recorded })).toEqual({ start: reset - month, reset });
  expect(magpiePaceCycle('Month', { windowSeconds: null, resetAt: reset })).toBeNull();
  // 29% used with 5.8 of 7 days gone is well behind an even week.
  const cycle = magpiePaceCycle('7 days', { windowSeconds: null, resetAt: reset });
  expect(magpieQuotaComparison(cycle, 71, reset - 1.2 * 24 * 60 * 60_000)?.difference).toBeCloseTo(17.142857 - 71, 5);
});

test('Work Status hides only agy-cli Claude & GPT pool windows', () => {
  for (const name of ['Claude & GPT · 7 days', 'Claude & GPT · 5 hours', 'Claude & GPT · 5 hours · 2', 'Claude & GPT']) {
    expect(isHiddenMagpieWorkStatusWindow('agy-cli', name)).toBe(true);
  }
  for (const name of ['Gemini · 7 days', 'Gemini · 5 hours', 'credits_balance']) {
    expect(isHiddenMagpieWorkStatusWindow('agy-cli', name)).toBe(false);
  }
  expect(isHiddenMagpieWorkStatusWindow('claude', 'Claude & GPT · 7 days')).toBe(false);
  expect(isHiddenMagpieWorkStatusWindow('claude', '7 days')).toBe(false);
  expect(isHiddenMagpieWorkStatusWindow('codex', '5 hours')).toBe(false);
});

test('five-hour windows have no Work Status trend', () => {
  const magpieTrend = {
    points: [{ at: 7_000, left: 92 }],
    matchesSnapshot: false,
  };
  expect(magpieWorkStatusTrend('session', { windowSeconds: 18_000, magpieTrend })).toBeUndefined();
  expect(magpieWorkStatusTrend('Gemini · 5 hours', { windowSeconds: null, magpieTrend })).toBeUndefined();
  expect(magpieWorkStatusTrend('Claude & GPT · 5 hours · 2', { windowSeconds: null, magpieTrend: null })).toBeUndefined();
  expect(magpieWorkStatusTrend('Gemini · 7 days', { windowSeconds: null, magpieTrend })).toBe(magpieTrend);
  expect(magpieWorkStatusTrend('7d', { windowSeconds: 604_800, magpieTrend: null })).toBeNull();
});

test('the recorded cycle identifies a five-hour chart with a custom name', () => {
  const magpieTrend = {
    cycle: { start: 1_000, reset: 1_000 + 18_000_000 },
    points: [{ at: 1_000, left: 100 }],
    matchesSnapshot: true,
  };
  expect(magpieWorkStatusTrend('Session limit', { windowSeconds: null, magpieTrend })).toBeUndefined();
  const historicalTrend = { ...magpieTrend, matchesSnapshot: false };
  expect(magpieWorkStatusTrend('Session limit', {
    windowSeconds: null,
    magpieTrend: historicalTrend,
  })).toBeUndefined();
  const weeklyTrend = { ...historicalTrend, cycle: { start: 1_000, reset: 1_000 + 604_800_000 } };
  expect(magpieWorkStatusTrend('Session limit', {
    windowSeconds: null,
    magpieTrend: weeklyTrend,
  })).toBe(weeklyTrend);
});

test('Work Status gives no pace to a five-hour window however it is spelled', () => {
  const reset = Date.parse('2026-12-17T12:00:00Z');
  for (const name of ['5 hours', '5hours', '5 h', 'Gemini · 5-hours']) {
    expect(magpieWorkStatusPaceCycle(name, { windowSeconds: null, resetAt: reset })).toBeNull();
  }
  expect(magpieWorkStatusPaceCycle('Session limit', { windowSeconds: 18_000, resetAt: reset })).toBeNull();
  expect(magpieWorkStatusPaceCycle('7 days', { windowSeconds: null, resetAt: reset })).not.toBeNull();
});

test('the displayed reference and sample share the selected quota mode', () => {
  const cycle = { start: 0, reset: 1_000 };
  const reference = magpieReferenceLeft(cycle, 300);
  expect([79, reference].map(left => magpieDisplayPercent(left, true))).toEqual([79, 70]);
  expect([79, reference].map(left => magpieDisplayPercent(left, false))).toEqual([21, 30]);
  expect([100, 0].map(left => magpieDisplayPercent(left, true))).toEqual([100, 0]);
  expect([100, 0].map(left => magpieDisplayPercent(left, false))).toEqual([0, 100]);
});
