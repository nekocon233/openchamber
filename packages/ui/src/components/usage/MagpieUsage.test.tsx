import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import type { QuotaAccount } from '@/types/quota';

const dom = new Window({ url: 'http://localhost' });
Object.assign(globalThis, {
  window: dom, document: dom.document, localStorage: dom.localStorage, Element: dom.Element, Node: dom.Node,
  HTMLElement: dom.HTMLElement, Event: dom.Event, CustomEvent: dom.CustomEvent,
  MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
});
const fetchFixture = spyOn(globalThis, 'fetch').mockImplementation(async input => {
  const url = new URL(input instanceof Request ? input.url : String(input), dom.location.href);
  return Response.json(url.pathname === '/api/fs/home' ? { home: '/fixture', chatsRoot: '/fixture/chats' } : {});
});
afterAll(() => { fetchFixture.mockRestore(); });
const { createRoot } = await import('react-dom/client');
const { MagpieUsage } = await import('./MagpieUsage');
const { I18nProvider } = await import('@/lib/i18n');
const { useQuotaStore } = await import('@/stores/useQuotaStore');
const window = { usedPercent: 20, remainingPercent: 80, windowSeconds: null, resetAt: null, resetAfterSeconds: null, resetAtFormatted: null, resetAfterFormatted: null };
const accounts: QuotaAccount[] = [
  { id: 'one', providerId: 'codex', providerName: 'Codex', accountLabel: 'work', planLabel: 'pro', sampledAt: 1, error: null,
    windows: {
      '5h': window,
      '7d': { ...window, usedPercent: 100, remainingPercent: 0 },
      credits: { ...window, usedPercent: 20, remainingPercent: 80, value: { kind: 'remaining', amount: 20, used: 5, unit: 'credits' } },
      wallet: { ...window, usedPercent: null, remainingPercent: null, value: { kind: 'remaining', amount: 12, unit: 'points' } },
      credits_balance: { ...window, usedPercent: null, remainingPercent: null, valueLabel: '¥0.00' },
    } },
  { id: 'two', providerId: 'vendor', providerName: 'Custom', accountLabel: 'personal', planLabel: null, sampledAt: null, error: 'vendor offline', windows: {} },
];
const roots: Array<ReturnType<typeof createRoot>> = [];
afterEach(async () => {
  await act(async () => { for (const root of roots.splice(0)) root.unmount(); });
  document.body.replaceChildren();
});

for (const compact of [false, true]) test(`switches percentage and counted Magpie windows between remaining and used while keeping wallet balances, compact=${compact}`, async () => {
  useQuotaStore.setState({ displayMode: 'remaining' });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<I18nProvider><MagpieUsage accounts={accounts} compact={compact} /></I18nProvider>));
  expect(container.textContent).toContain('Codex · work · pro');
  expect(container.textContent).toContain('80%');
  expect(container.textContent).toContain('0%');
  expect(container.textContent).toContain('20 credits');
  expect(container.textContent).toContain('12 points');
  expect(container.textContent).toContain('¥0.00');
  expect(container.textContent).toContain('Custom · personal');
  expect(container.textContent).toContain('vendor offline');
  expect(container.textContent).not.toContain('20%');
  expect(container.textContent).not.toContain('5 credits');
  if (!compact) expect([...container.querySelectorAll('[role="progressbar"]')].map(element => element.getAttribute('aria-valuenow'))).toEqual(['80', '0', '80']);

  await act(async () => useQuotaStore.setState({ displayMode: 'usage' }));
  expect(container.textContent).toContain('20%');
  expect(container.textContent).toContain('100%');
  expect(container.textContent).toContain('5 credits');
  expect(container.textContent).toContain('12 points');
  expect(container.textContent).toContain('¥0.00');
  expect(container.textContent).not.toContain('80%');
  expect(container.textContent).not.toContain('20 credits');
  if (!compact) expect([...container.querySelectorAll('[role="progressbar"]')].map(element => element.getAttribute('aria-valuenow'))).toEqual(['20', '100', '20']);
});

test('weekly rows compare the reading with an even week whether or not history matches it', async () => {
  const day = 24 * 60 * 60_000;
  const reset = Date.parse('2026-12-17T12:00:00Z');
  const clock = spyOn(Date, 'now');
  clock.mockReturnValue(reset - 1.2 * day);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  // Read 10 hours ago; history has a different reading, so it never matched.
  const stale = { cycle: { start: reset - 7 * day, reset }, matchesSnapshot: false, points: [{ at: reset - 2 * day, left: 75 }] };
  const weekly: QuotaAccount[] = [{
    id: 'claude', providerId: 'claude', providerName: 'Claude', accountLabel: null, planLabel: null, sampledAt: reset - 1.6 * day, error: null,
    windows: {
      '5 hours': { ...window, usedPercent: 60, remainingPercent: 40, resetAt: reset - day },
      '7 days': { ...window, usedPercent: 29, remainingPercent: 71, resetAt: reset },
      '7 days · Fable': { ...window, usedPercent: 95, remainingPercent: 5, resetAt: reset, magpieTrend: stale },
    },
  }];
  try {
    await act(async () => root.render(<I18nProvider><MagpieUsage accounts={weekly} compact trends="current" /></I18nProvider>));
    const rows = [...container.querySelectorAll('section > *')].slice(1).map(row => row.textContent ?? '');
    expect(rows).toHaveLength(3);
    expect(rows[0]).not.toContain('Fast');
    expect(rows[0]).not.toContain('Slow');
    expect(rows[1]).toContain('Slow');
    expect(rows[2]).toContain('Fast');
  } finally {
    clock.mockRestore();
  }
});

test('the trend opens with the current reference and keeps each selected sample historical', async () => {
  const start = Date.parse('2026-12-01T00:00:00Z');
  const duration = 7 * 24 * 60 * 60_000;
  const reset = start + duration;
  const sampledAt = start + duration * 0.488;
  const clock = spyOn(Date, 'now');
  clock.mockReturnValue(start + duration * 0.523);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const trendAccounts: QuotaAccount[] = [{
    id: 'weekly', providerId: 'claude', providerName: 'Claude Code', accountLabel: null, planLabel: null, sampledAt, error: null,
    windows: { '7d': { ...window, usedPercent: 49, remainingPercent: 51, resetAt: reset,
      magpieTrend: { cycle: { start: start - duration * 0.1, reset }, matchesSnapshot: true,
        points: [
          { at: start - duration * 0.05, left: 95 },
          { at: start + duration * 0.35, left: 65 },
          { at: sampledAt, left: 51 },
        ] } } },
  }];
  try {
    await act(async () => root.render(<I18nProvider><MagpieUsage accounts={trendAccounts} compact trends="current" /></I18nProvider>));
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="View quota trend"]');
    await act(async () => trigger?.click());
    const popup = document.querySelector('[data-magpie-quota-trend]');
    const slider = popup?.querySelector('[role="slider"]');
    const reading = () => slider?.getAttribute('aria-valuetext');
    expect(popup?.textContent).toContain('3.3% below even usage');
    expect(reading()).toContain('49% used · 52.3% at even pace now');
    await act(async () => slider?.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
    expect(reading()).toContain('5% used');
    expect(reading()).not.toContain('at even pace');
    expect(popup?.textContent).not.toContain('Cycle timing unknown');
    const olderPoint = Number(slider?.querySelector('circle')?.getAttribute('cx'));
    expect(olderPoint).toBeGreaterThan(0);
    expect(olderPoint).toBeLessThan(Number(slider?.querySelector('line[stroke-dasharray]')?.getAttribute('x1')));
    await act(async () => slider?.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(reading()).toContain('35% used · 35% at even pace');
    expect(reading()).not.toContain('now');
    await act(async () => slider?.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'End', bubbles: true })));
    expect(reading()).toContain('49% used · 52.3% at even pace now');
  } finally {
    clock.mockRestore();
  }
});

test('without a recorded cycle the reference line and readings use the same week, including a newer current reading', async () => {
  const day = 24 * 60 * 60_000;
  const reset = Date.parse('2026-12-20T07:00:00Z');
  const clock = spyOn(Date, 'now');
  clock.mockReturnValue(reset - 3.5 * day);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  // History never confirmed this cycle's start and stops a day before the reading.
  const points = [{ at: reset - 6 * day, left: 90 }, { at: reset - 4.5 * day, left: 70 }];
  const busy: QuotaAccount[] = [{
    id: 'busy', providerId: 'claude', providerName: 'Claude Code', accountLabel: null, planLabel: null, sampledAt: reset - 3.6 * day, error: null,
    windows: { '7 days': { ...window, usedPercent: 39, remainingPercent: 61, resetAt: reset, magpieTrend: { points, matchesSnapshot: false } } },
  }];
  try {
    await act(async () => root.render(<I18nProvider><MagpieUsage accounts={busy} compact trends="current" /></I18nProvider>));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="View quota trend"]')?.click());
    const popup = document.querySelector('[data-magpie-quota-trend]');
    const slider = popup?.querySelector('[role="slider"]');
    const dot = Number(popup?.querySelector('circle')?.getAttribute('cx'));
    expect(dot).toBeGreaterThan(0);
    expect(dot).toBeLessThanOrEqual(256);
    expect(slider?.getAttribute('aria-valuetext')).toContain('39% used · 50% at even pace now');
    expect(popup?.textContent).toContain('Reference usage');
    expect(slider?.querySelector('line[stroke-dasharray]')).toBeTruthy();
    await act(async () => slider?.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    expect(slider?.getAttribute('aria-valuetext')).toContain('30% used · 35.7% at even pace');
    clock.mockReturnValue(reset);
    await act(async () => root.render(<I18nProvider><MagpieUsage accounts={busy} compact trends="current" /></I18nProvider>));
    expect(slider?.getAttribute('aria-valuetext')).toContain('30% used · 35.7% at even pace');
    expect(slider?.querySelector('line[stroke-dasharray]')).toBeTruthy();
  } finally {
    clock.mockRestore();
  }
});

test('hides agy-cli Claude & GPT windows in Work Status while keeping them in Usage Settings', async () => {
  useQuotaStore.setState({ displayMode: 'usage' });
  const agyAccounts: QuotaAccount[] = [
    {
      id: 'agy', providerId: 'agy-cli', providerName: 'Antigravity (local agy CLI)', accountLabel: 'main', planLabel: 'Google AI Ultra',
      sampledAt: 1, error: null,
      windows: {
        'Gemini · 7 days': { ...window, usedPercent: 9, remainingPercent: 91 },
        'Gemini · 5 hours': { ...window, usedPercent: 12, remainingPercent: 88 },
        'Claude & GPT · 7 days': { ...window, usedPercent: 0, remainingPercent: 100 },
        'Claude & GPT · 5 hours': { ...window, usedPercent: 0, remainingPercent: 100 },
      },
    },
    {
      id: 'agy-only-hidden', providerId: 'agy-cli', providerName: 'Antigravity (local agy CLI)', accountLabel: 'secondary', planLabel: null,
      sampledAt: 1, error: null,
      windows: { 'Claude & GPT · 7 days': { ...window, usedPercent: 0, remainingPercent: 100 } },
    },
    {
      id: 'agy-hidden-with-error', providerId: 'agy-cli', providerName: 'Antigravity (local agy CLI)', accountLabel: 'renew', planLabel: null,
      sampledAt: 1, error: 'MAGPIE_AGY_SIGN_IN_RENEWAL',
      windows: { 'Claude & GPT · 7 days': { ...window, usedPercent: 0, remainingPercent: 100 } },
    },
    {
      id: 'claude', providerId: 'claude', providerName: 'Claude Code', accountLabel: 'pro', planLabel: null,
      sampledAt: 1, error: null,
      windows: { '7 days': { ...window, usedPercent: 15, remainingPercent: 85 } },
    },
  ];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);

  await act(async () => root.render(<I18nProvider><MagpieUsage accounts={agyAccounts} compact trends="current" /></I18nProvider>));
  expect(container.textContent).toContain('Gemini · Weekly');
  expect(container.textContent).toContain('Gemini · 5-Hour');
  expect(container.textContent).not.toContain('Claude & GPT');
  expect(container.textContent).not.toContain('secondary');
  expect(container.textContent).toContain('renew');
  expect(container.textContent).toContain('AGY sign-in needs renewing');
  expect(container.textContent).toContain('Claude Code · pro');

  await act(async () => root.render(<I18nProvider><MagpieUsage accounts={[agyAccounts[1]]} compact trends="current" /></I18nProvider>));
  expect(container.textContent).toBe('');

  await act(async () => root.render(<I18nProvider><MagpieUsage accounts={agyAccounts} /></I18nProvider>));
  expect(container.textContent).toContain('Gemini · 7 days');
  expect(container.textContent).toContain('Claude & GPT · 7 days');
  expect(container.textContent).toContain('Claude & GPT · 5 hours');
  expect(container.textContent).toContain('secondary');
});
