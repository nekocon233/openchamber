import React, { act } from 'react';
import { afterAll, afterEach, expect, jest, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { DesktopSettings } from '@/lib/settings/registry';

const browser = new Window({ url: 'https://runtime-a.test' });
let failHttp = false;
const defaultFetch: typeof fetch = Object.assign(
  async (input: RequestInfo | URL) => {
    if (String(input).includes('/api/config/settings') && failHttp) {
      return new Response('fail', { status: 500 });
    }
    return Response.json({ directory: '/workspace', project: { directory: '/workspace' }, data: [] });
  },
  { preconnect: () => {} },
);

const descriptors = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: browser, document: browser.document, navigator: browser.navigator,
  HTMLElement: browser.HTMLElement, Element: browser.Element, Event: browser.Event,
  CustomEvent: browser.CustomEvent,
  Node: browser.Node, Text: browser.Text, MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver, localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage, getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  fetch: defaultFetch,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { registerRuntimeAPIs } = await import('@/contexts/runtimeAPIRegistry');
const { createTestNativeAgentsAPI, createTestRuntimeAPIs } = await import('@/lib/native-agents/test-utils/runtime');
const { switchRuntimeEndpoint } = await import('@/lib/runtime-switch');
const { CodexConnectionsPage } = await import('./CodexConnectionsPage');

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;
let settingsWrites: Array<Partial<DesktopSettings>> = [];
let loadSettings: () => Promise<DesktopSettings> = async () => ({ codexBackgroundWakeupEnabled: false });
let saveSettings: (changes: Partial<DesktopSettings>) => Promise<DesktopSettings> = async (changes) => {
  settingsWrites.push(changes);
  return { codexBackgroundWakeupEnabled: Boolean(changes.codexBackgroundWakeupEnabled) };
};

const makeApis = () => {
  const base = createTestRuntimeAPIs(createTestNativeAgentsAPI({ listCodexConnections: async () => [] }));
  return Object.create(base, {
    settings: {
      value: {
        load: async () => ({ settings: await loadSettings(), source: 'web' as const }),
        save: async (changes: Partial<DesktopSettings>) => saveSettings(changes),
      },
      enumerable: true,
    },
  });
};

const renderPage = async (apis = makeApis()) => {
  if (!container) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  }
  registerRuntimeAPIs(apis);
  await act(async () => {
    root?.render(
      <RuntimeAPIContext.Provider value={apis}>
        <I18nProvider>
          <CodexConnectionsPage />
        </I18nProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
};

const flushMicrotasks = async () => {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
};

const advanceDebounce = async () => {
  await act(async () => {
    jest.advanceTimersByTime(200);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
};

const checkbox = () => {
  const node = container?.querySelector('[data-settings-item="providers.codex-background-wakeup"] button, [data-settings-item="providers.codex-background-wakeup"] [role="checkbox"], [data-settings-item="providers.codex-background-wakeup"] input');
  return node instanceof browser.HTMLElement || node instanceof HTMLElement ? node : null;
};

const isDisabled = () => Boolean(checkbox()?.hasAttribute('disabled') || checkbox()?.getAttribute('aria-disabled') === 'true');

afterEach(async () => {
  jest.useRealTimers();
  if (root) await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  failHttp = false;
  settingsWrites = [];
  loadSettings = async () => ({ codexBackgroundWakeupEnabled: false });
  saveSettings = async (changes) => {
    settingsWrites.push(changes);
    return { codexBackgroundWakeupEnabled: Boolean(changes.codexBackgroundWakeupEnabled) };
  };
  switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-a.test', runtimeKey: 'runtime-a' });
});

afterAll(() => {
  for (const [name, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test('loads the toggle and persists updates through settings', async () => {
  jest.useFakeTimers();
  switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-a.test', runtimeKey: 'runtime-a' });
  await renderPage();
  await flushMicrotasks();
  expect(checkbox()?.getAttribute('aria-checked')).toBe('false');

  await act(async () => { checkbox()?.click(); });
  await advanceDebounce();
  expect(settingsWrites.some((entry) => entry.codexBackgroundWakeupEnabled === true)).toBe(true);
  expect(checkbox()?.getAttribute('aria-checked')).toBe('true');
});

test('disables the toggle on load error and keeps retry available', async () => {
  switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-b.test', runtimeKey: 'runtime-b' });
  failHttp = true;
  loadSettings = async () => { throw new Error('load failed'); };
  await renderPage();
  await flushMicrotasks();
  expect(isDisabled()).toBe(true);
  expect(container?.textContent).toContain('Could not load this setting.');

  failHttp = false;
  loadSettings = async () => ({ codexBackgroundWakeupEnabled: true });
  const retry = [...(container?.querySelectorAll('button') ?? [])].find((button) => button.textContent?.trim() === 'Retry');
  await act(async () => { retry?.click(); });
  await flushMicrotasks();
  expect(checkbox()?.getAttribute('aria-checked')).toBe('true');
});

test('reverts the toggle without disabling when saving fails', async () => {
  jest.useFakeTimers();
  switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-c.test', runtimeKey: 'runtime-c' });
  await renderPage();
  await flushMicrotasks();
  failHttp = true;
  saveSettings = async () => { throw new Error('save failed'); };
  await act(async () => { checkbox()?.click(); });
  await advanceDebounce();
  expect(checkbox()?.getAttribute('aria-checked')).toBe('false');
  expect(isDisabled()).toBe(false);
});

test('clears saving lock across A -> B -> A runtime switches while a save is pending', async () => {
  jest.useFakeTimers();
  switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-d.test', runtimeKey: 'runtime-d' });
  const resolvers: Array<(value: DesktopSettings) => void> = [];
  saveSettings = () => new Promise((resolve) => { resolvers.push(resolve); });
  await renderPage();
  await flushMicrotasks();

  await act(async () => { checkbox()?.click(); });
  expect(isDisabled()).toBe(true);
  await advanceDebounce();

  switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-e.test', runtimeKey: 'runtime-e' });
  loadSettings = async () => ({ codexBackgroundWakeupEnabled: true });
  await renderPage();
  await flushMicrotasks();
  expect(isDisabled()).toBe(false);

  switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-d.test', runtimeKey: 'runtime-d' });
  await renderPage();
  await flushMicrotasks();
  await act(async () => {
    for (const resolve of resolvers) resolve({ codexBackgroundWakeupEnabled: true });
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
  expect(isDisabled()).toBe(false);
});
