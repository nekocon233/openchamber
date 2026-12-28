import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { Root } from 'react-dom/client';

const browser = new Window({ url: 'http://localhost/' });
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  Node: browser.Node,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  Event: browser.Event,
  CustomEvent: browser.CustomEvent,
  KeyboardEvent: browser.KeyboardEvent,
  MouseEvent: browser.MouseEvent,
  PointerEvent: browser.PointerEvent ?? browser.MouseEvent,
  MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

const originalFetch = globalThis.fetch;

const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useGuestsStore } = await import('@/lib/guests/store');
const { useUIStore } = await import('@/stores/useUIStore');
const { reloadReceivedPages, useReceivedPagesStore } = await import('@/components/chat/sharePages/received/receivedPagesStore');
const { reloadSentPages, useSentPagesStore } = await import('@/components/chat/sharePages/sentPagesStore');
const { MobileWorkspaceTabsSettings } = await import('./MobileWorkspaceTabsSettings');

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  globalThis.fetch = Object.assign(async () => Response.json({ pages: [] }), originalFetch);
  useGuestsStore.setState({ guests: [] });
  useUIStore.setState({ mobileWorkspaceTabOrder: [], mobileWorkspaceHiddenTabs: [] });
  useReceivedPagesStore.setState({ pages: [], waitingForAnswer: [], error: null, turnedOff: false });
  useSentPagesStore.setState({ pages: [], error: null, turnedOff: false });
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  container?.remove();
  container = null;
  useUIStore.setState({ mobileWorkspaceTabOrder: [], mobileWorkspaceHiddenTabs: [] });
  useReceivedPagesStore.setState({ pages: null, waitingForAnswer: [], error: null, turnedOff: false });
  useSentPagesStore.setState({ pages: null, error: null, turnedOff: false });
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await browser.happyDOM.close();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const mount = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <I18nProvider>
        <MobileWorkspaceTabsSettings />
      </I18nProvider>,
    );
  });
};

test('lists Shared pages in mobile workspace tab settings and toggles its visibility', async () => {
  await mount();

  const items = [...(container?.querySelectorAll('[data-settings-item^="layout.mobile-workspace-tabs."]') ?? [])];
  expect(items.map((el) => el.getAttribute('data-settings-item'))).toEqual([
    'layout.mobile-workspace-tabs.pages',
    'layout.mobile-workspace-tabs.changes',
    'layout.mobile-workspace-tabs.files',
    'layout.mobile-workspace-tabs.terminal',
    'layout.mobile-workspace-tabs.notes',
  ]);

  const pagesSwitch = container?.querySelector<HTMLElement>('[data-settings-item="layout.mobile-workspace-tabs.pages"] [role="switch"]');
  expect(pagesSwitch?.getAttribute('aria-checked')).toBe('true');

  await act(async () => {
    pagesSwitch?.click();
  });
  expect(useUIStore.getState().mobileWorkspaceHiddenTabs).toEqual(['pages']);
  expect(pagesSwitch?.getAttribute('aria-checked')).toBe('false');

  await act(async () => {
    pagesSwitch?.click();
  });
  expect(useUIStore.getState().mobileWorkspaceHiddenTabs).toEqual([]);
  expect(pagesSwitch?.getAttribute('aria-checked')).toBe('true');
});

test('omits Shared pages from mobile workspace tab settings when enterprise policy turns sharing off', async () => {
  let requests = 0;
  let resolveBoth!: () => void;
  const bothAnswered = new Promise<void>((resolve) => { resolveBoth = resolve; });
  globalThis.fetch = Object.assign(
    async () => {
      requests += 1;
      if (requests >= 2) resolveBoth();
      return Response.json({ error: 'Sharing is off', code: 'enterprise_mode' }, { status: 403 });
    },
    originalFetch,
  );

  await mount();
  await act(async () => {
    reloadReceivedPages();
    reloadSentPages();
    await bothAnswered;
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(useReceivedPagesStore.getState().turnedOff).toBe(true);
  expect(useSentPagesStore.getState().turnedOff).toBe(true);
  expect(container?.querySelector('[data-settings-item="layout.mobile-workspace-tabs.pages"]')).toBeNull();
  const items = [...(container?.querySelectorAll('[data-settings-item^="layout.mobile-workspace-tabs."]') ?? [])];
  expect(items.map((el) => el.getAttribute('data-settings-item'))).toEqual([
    'layout.mobile-workspace-tabs.changes',
    'layout.mobile-workspace-tabs.files',
    'layout.mobile-workspace-tabs.terminal',
    'layout.mobile-workspace-tabs.notes',
  ]);
});
