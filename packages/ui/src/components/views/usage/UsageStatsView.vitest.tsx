import React from 'react';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { UsageStats } from '@/lib/opencode/session-stats';
import type { Locale } from '@/lib/i18n';

const dom = new Window({ url: 'http://localhost' });
const originalGlobals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
  Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node, MutationObserver: dom.MutationObserver,
  ResizeObserver: dom.ResizeObserver, getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  Event: dom.Event, CustomEvent: dom.CustomEvent, KeyboardEvent: dom.KeyboardEvent,
})) {
  originalGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
// Imported stores may bootstrap directory information; this fixture uses only
// the cached report and never reaches a real server.
const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(async () => Response.json({ home: '/work', path: '/work' }), originalFetch);

const { createRoot } = await import('react-dom/client');
const { flushSync } = await import('react-dom');
const { I18nProvider, useI18nStore } = await import('@/lib/i18n');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { getRuntimeKey } = await import('@/lib/runtime-switch');
const { useUsageStatsStore, usageStatsKey, usageTokenKey } = await import('./usageStatsStore');
const { buildActivitySeries } = await import('./usageStatsModel');
const { UsageStatsView } = await import('./UsageStatsView');

const changeLocale = (locale: Locale) => new Promise<void>((resolve) => {
  const unsubscribe = useI18nStore.subscribe((state) => {
    if (state.locale === locale && state.loadingLocale === null) { unsubscribe(); resolve(); }
  });
  useI18nStore.getState().setLocale(locale);
  if (useI18nStore.getState().loadingLocale === null) { unsubscribe(); resolve(); }
});

const roots: ReturnType<typeof createRoot>[] = [];
const report = (): UsageStats => ({
  range: { from: Date.now() - 86_400_000, to: Date.now() }, sessions: 1, subagents: 0, prompts: 1, steps: 1,
  tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0,
  tools: { mode: 'none' }, activeDays: 1, streak: 1, activity: [], models: [],
  coverage: { tokens: { known: 0, missing: 1 }, cost: { known: 0, missing: 1 }, reasoning: { known: 0, missing: 1 }, failedSessions: 0, undated: 0 },
  sources: [{ source: 'deepseek', status: 'ok' }],
});

const render = async (stats: UsageStats) => {
  useProjectsStore.setState({ projects: [] });
  const key = usageStatsKey(getRuntimeKey(), { range: '30d', projectDirectory: null });
  useUsageStatsStore.setState({ entries: { [key]: { stats, fetchedAt: Date.now(), timeZone: 'UTC', loading: false, error: null } }, toolsRequested: false, toolEntries: {} });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  flushSync(() => root.render(<I18nProvider><UsageStatsView /></I18nProvider>));
  return container;
};

afterEach(async () => {
  flushSync(() => { for (const root of roots.splice(0)) root.unmount(); });
  document.body.replaceChildren();
  useUsageStatsStore.getState().reset();
  await changeLocale('en');
});

afterAll(async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  dom.happyDOM.cancelAsync();
  globalThis.fetch = originalFetch;
  for (const [name, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test('unknown native metrics never render a zero cost or token breakdown', async () => {
  const container = await render(report());
  expect(container.textContent).toContain('Unknown');
  expect(container.textContent).not.toContain('did not record');
  expect(container.textContent).not.toContain('$0.00');
  expect(container.textContent).not.toContain('In 0');
});

test('names incomplete AGY coverage without rendering it as zero usage', async () => {
  const stats = report();
  stats.sources = [{ source: 'antigravity', status: 'partial' }];
  const container = await render(stats);
  expect(container.textContent).toContain('Antigravity CLI');
  expect(container.textContent).toContain('Unknown');
});

test('a recorded zero stays zero', async () => {
  const stats = report();
  stats.coverage = undefined;
  stats.sources = [{ source: 'opencode', status: 'ok' }];
  const container = await render(stats);
  expect(container.textContent).toContain('$0.00');
  expect(container.textContent).not.toContain('Unknown');
});

test('a failed source cannot turn readable empty data into an authoritative empty screen', async () => {
  const stats = report();
  stats.steps = 0; stats.prompts = 0;
  stats.sources = [{ source: 'claude', status: 'error' }];
  const container = await render(stats);
  expect(container.textContent).toContain('Some statistics from Claude Code could not be read.');
  expect(container.textContent).not.toContain('No activity in this period');
});

test('source failures translate in place and follow RTL direction without missing-metric notices', async () => {
  const stats = report();
  stats.sources = [{ source: 'deepseek', status: 'partial' }];
  const container = await render(stats);
  expect(container.textContent).toContain('Some statistics from DeepSeek could not be read.');
  await changeLocale('zh-CN');
  flushSync(() => roots[0].render(<I18nProvider><UsageStatsView /></I18nProvider>));
  expect(container.textContent).toContain('无法读取 DeepSeek 的部分统计');
  expect(container.textContent).not.toContain('未记录');
  expect(container.textContent).not.toContain('未单独记录');
  await changeLocale('ar');
  flushSync(() => roots[0].render(<I18nProvider><UsageStatsView /></I18nProvider>));
  expect(document.documentElement.dir).toBe('rtl');
  expect(container.textContent).not.toContain('Some statistics');
  expect(container.textContent).not.toContain('did not record');
  expect(container.textContent).toContain('DeepSeek');
});

const tokenRecord = (total: number) => ({ input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total });

test('daily bars and keyboard tooltips show steps and tokens independently', async () => {
  const stats = report();
  stats.range = { from: new Date(2026, 9, 17).getTime(), to: new Date(2026, 9, 19).getTime() };
  stats.activity = [
    { date: '2026-10-17', steps: 1, tokens: null, tokensComplete: true },
    { date: '2026-10-18', steps: 100, tokens: null, tokensComplete: true },
  ];
  stats.coverage = undefined;
  stats.sources = [{ source: 'opencode', status: 'ok' }];
  const series = buildActivitySeries(stats);
  const runtime = getRuntimeKey();
  const tokenEntries = Object.fromEntries([
    [usageTokenKey(runtime, 'UTC', null, { from: series.bars[0]!.from, to: series.bars[0]!.to }), { tokens: tokenRecord(10_000), loading: false, error: null }],
    [usageTokenKey(runtime, 'UTC', null, { from: series.bars[1]!.from, to: series.bars[1]!.to }), { tokens: tokenRecord(1_000), loading: false, error: null }],
  ]);
  const container = await render(stats);
  useUsageStatsStore.setState({ tokenEntries });
  const chart = container.querySelector<HTMLElement>('[role="group"][aria-label="Daily activity"]')!;
  expect(chart).toBeTruthy();
  flushSync(() => chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
  expect(chart.querySelector('[aria-live]')?.textContent).toContain('steps: 1');
  flushSync(() => chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(chart.querySelector('[aria-live]')?.textContent).toContain('steps: 100');

  const tokensButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === 'Tokens');
  expect(tokensButton).toBeTruthy();
  flushSync(() => tokensButton!.click());
  expect(Array.from(chart.querySelectorAll<HTMLElement>('[style*="height"]'), (element) => element.style.height)).toEqual(['100%', '10%']);
  flushSync(() => chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
  expect(chart.querySelector('[aria-live]')?.textContent).toContain('tokens: 10K');
  flushSync(() => chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(chart.querySelector('[aria-live]')?.textContent).toContain('tokens: 1K');
});

test('failed token buckets and recorded zero have distinct accessible descriptions', async () => {
  const stats = report();
  stats.range = { from: new Date(2026, 9, 17).getTime(), to: new Date(2026, 9, 20).getTime() };
  stats.activity = [
    { date: '2026-10-17', steps: 1, tokens: null, tokensComplete: true },
    { date: '2026-10-18', steps: 1, tokens: null, tokensComplete: true },
    { date: '2026-10-19', steps: 1, tokens: null, tokensComplete: true },
  ];
  const series = buildActivitySeries(stats);
  const runtime = getRuntimeKey();
  const tokenEntries = Object.fromEntries([
    [usageTokenKey(runtime, 'UTC', null, { from: series.bars[0]!.from, to: series.bars[0]!.to }), { tokens: tokenRecord(10_000), loading: false, error: null }],
    [usageTokenKey(runtime, 'UTC', null, { from: series.bars[1]!.from, to: series.bars[1]!.to }), { tokens: null, loading: false, error: 'Unavailable' }],
    [usageTokenKey(runtime, 'UTC', null, { from: series.bars[2]!.from, to: series.bars[2]!.to }), { tokens: tokenRecord(0), loading: false, error: null }],
  ]);
  const container = await render(stats);
  useUsageStatsStore.setState({ tokenEntries });
  const tokensButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === 'Tokens');
  flushSync(() => tokensButton!.click());
  const chart = container.querySelector<HTMLElement>('[role="group"][aria-label="Daily activity"]')!;
  expect(chart.querySelectorAll('.border-dashed')).toHaveLength(1);
  expect(container.textContent).toContain("1 of 3 couldn't load");
  flushSync(() => chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
  expect(chart.querySelector('[aria-live]')?.textContent).toContain('tokens: 10K');
  flushSync(() => chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(chart.querySelector('[aria-live]')?.textContent).toContain('tokens unavailable');
  flushSync(() => chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
  expect(chart.querySelector('[aria-live]')?.textContent).toContain('tokens: 0');
});
