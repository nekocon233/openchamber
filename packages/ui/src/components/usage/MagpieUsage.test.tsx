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
      magpieTrend: { cycle: { start, reset }, matchesSnapshot: true,
        points: [{ at: start + duration * 0.35, left: 65 }, { at: sampledAt, left: 51 }] } } },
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
    expect(reading()).toContain('35% used · 35% at even pace');
    expect(reading()).not.toContain('now');
    await act(async () => slider?.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'End', bubbles: true })));
    expect(reading()).toContain('49% used · 52.3% at even pace now');
  } finally {
    clock.mockRestore();
  }
});
